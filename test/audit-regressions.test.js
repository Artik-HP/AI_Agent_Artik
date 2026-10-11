import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import { Pool } from "pg";
import * as memory from "../src/memory.js";
import * as projects from "../src/projects.js";
import { dbTransaction, closeDatabase } from "../src/database.js";
import { analyzeCodebase } from "../src/tools/codeAnalyzer.js";
import { analyzeResults } from "../src/resultAnalyzer.js";

function startWorker(t) {
  const script = `
    import * as memory from ${JSON.stringify(new URL("../src/memory.js", import.meta.url).href)};
    import * as projects from ${JSON.stringify(new URL("../src/projects.js", import.meta.url).href)};
    process.on('message', async ({ id, operation, args }) => {
      try {
        const result = await (operation === 'save' || operation === 'getAll' ? memory : projects)[operation](...args);
        process.send({ id, result });
      } catch (error) { process.send({ id, error: error.message }); }
    });
    process.send({ ready: true });
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    cwd: process.cwd(), env: { ...process.env, DATABASE_URL: "" },
    stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true
  });
  let errors = "";
  child.stderr.on("data", data => { errors += data; });
  const pending = new Map();
  let nextId = 0;
  let readyResolve;
  let readyReject;
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  child.on("message", message => {
    if (message.ready) return readyResolve();
    const request = pending.get(message.id);
    if (!request) return;
    pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error));
    else request.resolve(message.result);
  });
  child.on("error", error => {
    readyReject(error);
    for (const request of pending.values()) request.reject(error);
  });
  child.on("exit", code => {
    const error = new Error(`Рабочий процесс завершился: ${code}. ${errors}`);
    readyReject(error);
    for (const request of pending.values()) request.reject(error);
  });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise(resolve => child.once("exit", resolve));
    child.kill();
    await exited;
  });
  return {
    ready,
    async run(operation, ...args) {
      await ready;
      const id = nextId++;
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject });
        child.send({ id, operation, args });
      });
    }
  };
}

test("separate processes preserve memory and projects without stale JSON overwrites", { timeout: 15000 }, async t => {
  const a = startWorker(t);
  const b = startWorker(t);
  await Promise.all([a.ready, b.ready]);
  await Promise.all([a.run("save", "fact A", "shared"), b.run("save", "fact B", "shared")]);
  assert.deepEqual((await a.run("getAll", "shared")).sort(), ["fact A", "fact B"]);
  assert.deepEqual((await memory.getAll("shared")).sort(), ["fact A", "fact B"]);
  const created = await Promise.all([a.run("createProject", "shared", "Demo"), b.run("createProject", "shared", "demo")]);
  assert.equal(created.filter(result => result.created).length, 1);
  await Promise.all([a.run("addProjectTask", "shared", "Demo", "task A"), b.run("addProjectTask", "shared", "demo", "task B")]);
  const list = await projects.listProjects("shared");
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].tasks.map(task => task.text).sort(), ["task A", "task B"]);
});

test("parallel project calls create one project and detached reads cannot mutate storage", async () => {
  const results = await Promise.all(Array.from({ length: 8 }, () => projects.createProject("parallel", "Demo")));
  assert.equal(results.filter(result => result.created).length, 1);
  const list = await projects.listProjects("parallel");
  list[0].tasks.push({ text: "unsaved", done: false });
  assert.deepEqual((await projects.getProject("parallel", "Demo")).tasks, []);
});

test("failed atomic replacement and corrupt input leave original data intact", async t => {
  await memory.save("original", "failure");
  const file = path.join(process.cwd(), "memory.json");
  const original = fs.readFileSync(file, "utf8");
  const rename = t.mock.method(fsp, "rename", async () => { throw new Error("test write failure"); });
  await assert.rejects(memory.save("lost", "failure"), /test write failure/);
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.equal(fs.existsSync(`${file}.lock`), false);
  assert.equal(fs.readdirSync(process.cwd()).some(name => name.startsWith("memory.json.") && name.endsWith(".tmp")), false);
  rename.mock.restore();
  await memory.save("next", "failure");
  assert.deepEqual(await memory.getAll("failure"), ["original", "next"]);
  const good = fs.readFileSync(file, "utf8");
  fs.writeFileSync(file, "{broken");
  try {
    await assert.rejects(memory.save("new", "failure"), /Не удалось прочитать хранилище/);
    assert.equal(fs.readFileSync(file, "utf8"), "{broken");
  } finally {
    fs.writeFileSync(file, good);
  }
});

test("database transaction uses one client and rolls back failures before releasing it", async t => {
  process.env.DATABASE_URL = "postgresql://test:test@localhost/test";
  const calls = [];
  const client = {
    async query(sql) { calls.push(sql); return { rows: [] }; },
    release(error) { calls.push(error ? "discard" : "release"); }
  };
  t.mock.method(Pool.prototype, "connect", async () => client);
  t.mock.method(Pool.prototype, "end", async () => {});
  t.after(async () => { await closeDatabase(); delete process.env.DATABASE_URL; });
  assert.equal(await dbTransaction(async connection => {
    assert.equal(connection, client);
    await connection.query("work");
    return 42;
  }), 42);
  assert.deepEqual(calls, ["BEGIN", "work", "COMMIT", "release"]);
  calls.length = 0;
  await assert.rejects(dbTransaction(async () => { throw new Error("failed work"); }), /failed work/);
  assert.deepEqual(calls, ["BEGIN", "ROLLBACK", "release"]);
  calls.length = 0;
  client.query = async sql => {
    calls.push(sql);
    if (sql === "ROLLBACK") throw new Error("failed rollback");
    return { rows: [] };
  };
  await assert.rejects(dbTransaction(async () => { throw new Error("original failure"); }), /original failure/);
  assert.deepEqual(calls, ["BEGIN", "ROLLBACK", "discard"]);
});

test("database project writes lock before reading and preserve parallel tasks and fields", async t => {
  process.env.DATABASE_URL = "postgresql://test:test@localhost/test";
  let row = null;
  let lockTail = Promise.resolve();
  let commits = 0;
  t.mock.method(Pool.prototype, "query", async sql => {
    assert.doesNotMatch(sql, /(?:SELECT \*|INSERT INTO|UPDATE|DELETE FROM) projects/, "Запись проекта должна использовать клиент транзакции");
    return { rows: [] };
  });
  t.mock.method(Pool.prototype, "connect", async () => {
    let releaseLock;
    let inTransaction = false;
    return {
      async query(sql, params = []) {
        if (sql === "BEGIN") { inTransaction = true; return { rows: [] }; }
        if (sql.includes("pg_advisory_xact_lock")) {
          assert.equal(inTransaction, true);
          assert.deepEqual(params, ["database-parallel"]);
          const previous = lockTail;
          lockTail = new Promise(resolve => { releaseLock = resolve; });
          await previous;
          return { rows: [] };
        }
        if (sql === "COMMIT" || sql === "ROLLBACK") {
          if (sql === "COMMIT") commits++;
          releaseLock?.();
          inTransaction = false;
          return { rows: [] };
        }
        assert.equal(inTransaction, true);
        assert.ok(releaseLock, "Блокировка должна быть получена до чтения проекта");
        // Даём другому запросу возможность прочитать старое состояние,
        // если защита от параллельной записи когда-либо исчезнет.
        await new Promise(resolve => setImmediate(resolve));
        if (sql.startsWith("SELECT *")) return { rows: row ? [structuredClone(row)] : [] };
        if (sql.includes("INSERT INTO projects")) {
          row = { id: 1, name: params[1], stack: "", status: params[2], tasks: [] };
        } else if (sql.includes("UPDATE projects")) {
          assert.equal(params[1], row.id);
          row = { ...row, stack: params[2], status: params[3], tasks: JSON.parse(params[4]) };
        } else if (sql.includes("DELETE FROM projects")) {
          const existed = Boolean(row);
          row = null;
          return { rows: [], rowCount: Number(existed) };
        } else {
          assert.fail(`Неожиданный запрос: ${sql}`);
        }
        return { rows: [structuredClone(row)], rowCount: 1 };
      },
      release() { assert.equal(inTransaction, false); }
    };
  });
  t.mock.method(Pool.prototype, "end", async () => {});
  t.after(async () => { await closeDatabase(); delete process.env.DATABASE_URL; });
  const created = await Promise.all([
    projects.createProject("database-parallel", "Demo"),
    projects.createProject("database-parallel", "demo")
  ]);
  assert.equal(created.filter(result => result.created).length, 1);
  await Promise.all([
    projects.addProjectTask("database-parallel", "Demo", "task A"),
    projects.addProjectTask("database-parallel", "Demo", "task B"),
    projects.setProjectStack("database-parallel", "Demo", "Node.js"),
    projects.setProjectStatus("database-parallel", "Demo", "готов")
  ]);
  assert.deepEqual(row.tasks.map(task => task.text).sort(), ["task A", "task B"]);
  assert.equal(row.stack, "Node.js");
  assert.equal(row.status, "готов");
  assert.equal(await projects.deleteProject("database-parallel", "Demo"), true);
  assert.equal(row, null);
  await projects.clearProjects("database-parallel");
  assert.equal(commits, 8);
});

test("codebase snapshot distributes its budget across late files and browser sources", async () => {
  fs.mkdirSync("src", { recursive: true });
  for (let index = 0; index < 30; index++) {
    fs.writeFileSync(`src/file-${String(index).padStart(2, "0")}.js`, `${"// sample line\n".repeat(1000)}// end-marker-${index}\n`);
  }
  fs.writeFileSync("src/single-line.js", `${"x".repeat(20000)}tail-marker`);
  fs.writeFileSync("src/web.js", "// web source\n");
  const snapshot = await analyzeCodebase();
  const found = Number(snapshot.match(/Files found: (\d+)/)[1]);
  const included = Number(snapshot.match(/Files included: (\d+)/)[1]);
  assert.equal(included, found);
  assert.match(snapshot, /FILE: src\/file-29\.js/);
  assert.match(snapshot, /end-marker-29/);
  assert.match(snapshot, /tail-marker/);
  assert.match(snapshot, /FILE: public\/app\.js/);
  assert.match(snapshot, /FILE: src\/web\.js/);
  assert.match(snapshot, /\[OMITTED CODE\]/);
  assert.match(snapshot, /Do not claim a full audit from excerpts/);
  const excerpt = /\[EXCERPT chars (\d+)-(\d+)\]/g;
  for (const match of snapshot.matchAll(excerpt)) assert.ok(Number(match[1]) <= Number(match[2]));
});

test("codebase analysis tells the model to distinguish evidence and incomplete excerpts", async t => {
  process.env.OPENROUTER_API_KEY = "test";
  process.env.MODEL_DEFAULT = "test";
  t.after(() => { delete process.env.OPENROUTER_API_KEY; });
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const prompt = JSON.parse(options.body).messages[0].content;
    assert.match(prompt, /Truncated/);
    assert.match(prompt, /Не выдавай предположения за ошибки/);
    return { ok: true, json: async () => ({ choices: [{ message: { content: "Ограниченный обзор" } }] }) };
  });
  assert.equal(await analyzeResults("проверь проект", "codebase", "partial snapshot"), "Ограниченный обзор");
});

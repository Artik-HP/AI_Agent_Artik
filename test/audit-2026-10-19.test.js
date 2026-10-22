import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import test from "node:test";
import xlsx from "xlsx";
import * as users from "../src/botUsers.js";
import { assertDataDirWritable } from "../src/utils/dataDir.js";
import { runExcelTool } from "../src/tools/excel/excelTool.js";
import { applyTableStep } from "../src/tools/excel/tableOperations.js";
import { getDocumentReply, getImageReply } from "../src/utils/replyFiles.js";
import { readFileTool } from "../src/tools/fileReader.js";
import { writeFileTool } from "../src/tools/fileWriter.js";
import projectTree from "../src/tools/projectTree.js";
import { readSpreadsheetFile, existsInProject } from "../src/tools/excel/reader.js";
import { readJsonStore, updateJsonStore } from "../src/utils/jsonStore.js";

function userWorker(t) {
  const child = spawn(process.execPath, ["--input-type=module", "-e", `
    import * as users from ${JSON.stringify(new URL("../src/botUsers.js", import.meta.url).href)};
    process.on("message", async ({ operation, args }) => {
      try { process.send({ result: await users[operation](...args) }); }
      catch (error) { process.send({ error: error.message }); }
    });
    process.send({ ready: true });
  `], { cwd: process.cwd(), env: process.env, stdio: ["ignore", "ignore", "pipe", "ipc"], windowsHide: true });
  const ready = new Promise((resolve, reject) => {
    child.once("message", resolve);
    child.once("error", reject);
    child.once("exit", code => reject(new Error(`User worker exited: ${code}`)));
  });
  t.after(async () => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = new Promise(resolve => child.once("exit", resolve));
    child.kill();
    await exited;
  });
  return { ready, async run(operation, ...args) {
    await ready;
    return new Promise((resolve, reject) => {
      child.once("message", message => message.error ? reject(new Error(message.error)) : resolve(message.result));
      child.send({ operation, args });
    });
  } };
}

test("registrations survive separate processes and revocation is visible without restart", { timeout: 15000 }, async t => {
  const a = userWorker(t), b = userWorker(t);
  await Promise.all([a.ready, b.ready]);
  await Promise.all([a.run("registerUser", "1001", "alice"), b.run("registerUser", "1002", "bob")]);
  assert.equal(await a.run("isRegistered", "1002"), true);
  assert.equal(await b.run("isRegistered", "1001"), true);
  const saved = JSON.parse(fs.readFileSync("bot_users.json", "utf8"));
  assert.equal(saved["1001"].username, "alice");
  assert.equal(saved["1002"].username, "bob");
  await a.run("removeUser", "1002");
  assert.equal(await b.run("isRegistered", "1002"), false);
  assert.equal(await users.isRegistered("1001"), true);
});

test("registration preserves disabled access and corrupt records are not overwritten", async () => {
  const original = { username: "old", role: "user", isActive: false, createdAt: "2020-01-01T00:00:00.000Z" };
  fs.writeFileSync("bot_users.json", JSON.stringify({ "2001": original }));
  await users.registerUser("2001", "new");
  assert.equal(await users.isRegistered("2001"), false);
  assert.deepEqual(JSON.parse(fs.readFileSync("bot_users.json", "utf8"))["2001"], { ...original, username: "new" });
  for (const corrupt of ['{"bad":[]}', '{"bad":{"isActive":"false"}}', "{broken", " "]) {
    fs.writeFileSync("bot_users.json", corrupt);
    await assert.rejects(users.registerUser("2002", "new"), /хранилище/);
    assert.equal(fs.readFileSync("bot_users.json", "utf8"), corrupt);
  }
  fs.writeFileSync("bot_users.json", "{}");
});

test("failed registration replacement preserves the original file and releases its lock", async t => {
  fs.writeFileSync("bot_users.json", "{}");
  await users.registerUser("3001", "original");
  const before = fs.readFileSync("bot_users.json", "utf8");
  t.mock.method(fsp, "rename", async () => { throw new Error("simulated write failure"); });
  await assert.rejects(users.registerUser("3002", "new"), /simulated write failure/);
  assert.equal(fs.readFileSync("bot_users.json", "utf8"), before);
  assert.equal(fs.existsSync("bot_users.json.lock"), false);
  assert.equal(fs.readdirSync(".").some(name => name.startsWith("bot_users.json.") && name.endsWith(".tmp")), false);
});

test("startup writable probe preserves existing files and leaves no probe behind", () => {
  fs.writeFileSync(".write-check", "existing user data");
  const before = fs.readdirSync(".").sort();
  assertDataDirWritable();
  assert.equal(fs.readFileSync(".write-check", "utf8"), "existing user data");
  assert.deepEqual(fs.readdirSync(".").sort(), before);
});

function fixture(name, rows, origin = "A1") {
  fs.mkdirSync("data", { recursive: true });
  const file = `data/${name}.xlsx`, book = xlsx.utils.book_new();
  const sheet = xlsx.utils.aoa_to_sheet(rows, { origin });
  const end = xlsx.utils.decode_range(sheet["!ref"]).e;
  sheet["!ref"] = xlsx.utils.encode_range({ s: xlsx.utils.decode_cell(origin), e: end });
  xlsx.utils.book_append_sheet(book, sheet, "Товары");
  xlsx.writeFile(book, file);
  return file;
}

test("table commands honor explicit files and stop on missing files instead of using remembered uploads", async () => {
  const file = fixture("explicit", [["Артикул", "Остаток"], ["0001", 0], ["0002", 3]]);
  const remembered = fixture("remembered", [["Артикул", "Остаток"], ["wrong", 99]]);
  const query = '/excel сортировка column="Остаток" type=number';
  const reply = await runExcelTool({ query, files: [file], memories: [remembered] });
  const document = getDocumentReply(reply);
  assert.ok(document, reply);
  const book = xlsx.readFile(document.filePath);
  const rows = xlsx.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].Артикул, "0001");
  assert.equal(rows[0].Остаток, 0);
  const missing = await runExcelTool({ query, files: ["data/missing.xlsx"], memories: [remembered] });
  assert.match(missing, /Файл не найден/);
  assert.equal(getDocumentReply(missing), null);
});

test("header parameter uses Excel row numbers even when used cells start below row one", async () => {
  const file = fixture("offset", [["Артикул", "Остаток"], ["0001", 0]], "C4");
  const reply = await runExcelTool(`/excel сортировка column="Остаток" header=4 ${file}`);
  const document = getDocumentReply(reply);
  assert.ok(document, reply);
  const book = xlsx.readFile(document.filePath);
  assert.equal(xlsx.utils.sheet_to_json(book.Sheets[book.SheetNames[0]])[0].Артикул, "0001");
});

test("pivot rejects excessive width before reading values to build the result", () => {
  let reads = 0;
  const rows = Array.from({ length: 500 }, (_, i) => ({ row: "same", column: `c${i}`, get value() { reads++; return 1; } }));
  assert.throws(() => applyTableStep({ headers: ["row", "column", "value"], rows }, { op: "pivot", row: "row", column: "column", value: "value" }), /слишком большой/);
  assert.equal(reads, 0, "The width limit must be checked before constructing pivot cells");
});

test("aggregates reject numeric overflow instead of exporting Infinity or NaN", () => {
  const table = { headers: ["key", "value"], rows: [{ key: "a", value: 1e308 }, { key: "a", value: 1e308 }] };
  assert.throws(() => applyTableStep(table, { op: "group", columns: "key", value: "value" }), /числовой диапазон/);
  assert.throws(() => applyTableStep(table, { op: "abc", key: "key", value: "value" }), /числовой диапазон/);
});

test("CSV export escapes formula-like column names as well as data values", async () => {
  const file = fixture("formula-header", [["=1+1", "Артикул"], ["@test", "0001"]]);
  const reply = await runExcelTool(`/excel экспорт format=csv ${file}`);
  const document = getDocumentReply(reply);
  assert.ok(document, reply);
  const csv = fs.readFileSync(document.filePath, "utf8");
  assert.match(csv, /^\uFEFF'=1\+1;Артикул/);
  assert.match(csv, /'@test;0001/);
});

test("blank memory and project files are treated as damaged data rather than first run", async () => {
  for (const file of ["blank-memory.json", "blank-projects.json"]) {
    fs.writeFileSync(file, " \n");
    await assert.rejects(readJsonStore(file), /хранилище/);
    await assert.rejects(updateJsonStore(file, store => { store.test = ["new"]; }), /хранилище/);
    assert.equal(fs.readFileSync(file, "utf8"), " \n");
  }
});

test("pivot rejects excessive cell count before aggregating the output", () => {
  const rows = Array.from({ length: 10000 }, (_, i) => ({ row: `r${i}`, column: `c${i % 400}`, value: "not a number" }));
  assert.throws(() => applyTableStep({ headers: ["row", "column", "value"], rows }, { op: "pivot", row: "row", column: "column", value: "value" }), /слишком большой/);
});

test("file and spreadsheet tools reject junctions leading outside their root", async t => {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "artik-audit-outside-"));
  assert.equal(path.dirname(outside), os.tmpdir());
  assert.ok(path.basename(outside).startsWith("artik-audit-outside-"));
  const link = path.resolve("outside-link");
  t.after(() => {
    if (fs.existsSync(link)) fs.unlinkSync(link);
    fs.rmSync(outside, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(outside, "fixture.txt"), "synthetic outside data");
  fs.writeFileSync(path.join(outside, "stock.csv"), "sku;stock\n0001;2\n");
  fs.symlinkSync(outside, link, "junction");
  assert.match(await readFileTool("outside-link/fixture.txt"), /Нельзя читать файлы вне проекта/);
  assert.match(await writeFileTool({ filePath: "outside-link/new/note.txt", content: "blocked" }), /Нельзя писать файлы вне проекта/);
  assert.equal(fs.existsSync(path.join(outside, "new")), false);
  assert.match(await projectTree.run("outside-link"), /Нельзя смотреть папки вне проекта/);
  assert.equal(existsInProject("outside-link/stock.csv"), false);
  assert.throws(() => readSpreadsheetFile("outside-link/stock.csv"), /Нельзя читать таблицы вне проекта/);
  assert.equal(getDocumentReply(`Excel-файл: ${path.join(outside, "stock.csv")}`), null);
  assert.equal(getDocumentReply("Excel-файл: outside-link/stock.csv"), null);
  assert.equal(getImageReply(`Картинка-файл:\n${path.join(outside, "fixture.txt")}`), null);
  assert.equal(getImageReply("Картинка-файл:\noutside-link/fixture.txt"), null);
});

test("internal directory links remain usable and retain environment-file restrictions", async t => {
  fs.mkdirSync("internal", { recursive: true });
  fs.writeFileSync("internal/notes.txt", "safe notes");
  fs.writeFileSync("internal/.env", "SYNTHETIC=private");
  const link = path.resolve("inside-link");
  fs.symlinkSync(path.resolve("internal"), link, "junction");
  t.after(() => fs.unlinkSync(link));
  assert.match(await readFileTool("inside-link/notes.txt"), /safe notes/);
  assert.match(await writeFileTool({ filePath: "inside-link/sub/new.txt", content: "new notes" }), /Файл записан/);
  assert.equal(fs.readFileSync("internal/sub/new.txt", "utf8"), "new notes");
  assert.match(await readFileTool("inside-link/.env"), /Нельзя читать файлы с переменными/);
  assert.match(await writeFileTool({ filePath: "inside-link/.env", content: "blocked" }), /Нельзя перезаписывать файлы с переменными/);
  assert.equal(fs.readFileSync("internal/.env", "utf8"), "SYNTHETIC=private");
});

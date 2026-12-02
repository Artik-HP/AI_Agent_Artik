import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { spawn } from "node:child_process";
import ExcelJS from "exceljs";
import xlsx from "xlsx";
import { applyEditPlan, formatEditResult } from "../src/tools/excel/editor.js";

function fixture(name) {
  fs.mkdirSync("data", { recursive: true });
  const file = `data/${name}`;
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([
    ["Артикул", "Цена"], ["A1", 12], ["A2", 13]
  ]), "Товары");
  xlsx.writeFile(book, file);
  return file;
}

const edit = (file, matchValue = "A1", setValue = 20) => ({
  file, matchColumn: "Артикул", matchValue, setColumn: "Цена", setValue
});
const price = (file, row = 0) => {
  const book = xlsx.readFile(file);
  return Number(xlsx.utils.sheet_to_json(book.Sheets[book.SheetNames[0]])[row].Цена);
};

for (const extension of ["xlsx", "xls", "csv"]) {
  test(`interrupted ${extension} writes preserve the original and report no applied edits`, async t => {
    const file = fixture(`сбой записи с пробелами.${extension}`), before = fs.readFileSync(file);
    const names = fs.readdirSync("data").sort();
    const writeFile = fs.writeFileSync;
    t.mock.method(fs, "writeFileSync", (target, _data, options) => {
      writeFile(target, Buffer.from("partial output"), options);
      throw new Error("synthetic disk write failure");
    });
    // Моделируем обрыв XLSX-потока старого writer и синхронной записи нового.
    t.mock.method(Object.getPrototypeOf(new ExcelJS.Workbook().xlsx), "writeFile", async target => {
      fs.writeFileSync(target, Buffer.from("partial output"));
    });
    let result, failure;
    try { result = await applyEditPlan([edit(file)]); }
    catch (error) { failure = error; }
    assert.deepEqual(fs.readFileSync(file), before, "Неудачная запись не должна менять исходник");
    assert.ifError(failure);
    assert.equal(result.applied.length, 0);
    assert.equal(result.skipped.length, 1);
    assert.match(result.skipped[0].reason, /synthetic disk write failure/);
    assert.deepEqual(fs.readFileSync(result.skipped[0].backupPath), before);
    assert.ok(formatEditResult(result).includes(result.skipped[0].backupPath));
    assert.deepEqual(fs.readdirSync("data").sort(), names, "Временные файлы должны удаляться");
  });
}

test("a corrupt file does not hide earlier commits or prevent later files in the batch", async () => {
  const first = fixture("пакет первый.xlsx"), broken = "data/повреждённый.xlsx", last = fixture("пакет последний.csv");
  fs.writeFileSync(broken, "synthetic corrupt XLSX");
  const result = await applyEditPlan([edit(first), edit(broken), edit(last)]);
  assert.deepEqual(result.applied.map(item => item.edit.file), [first, last]);
  assert.equal(result.skipped.length, 1);
  assert.equal(result.skipped[0].edit.file, broken);
  assert.equal(price(first), 20);
  assert.equal(price(last), 20);
  assert.equal(fs.readFileSync(broken, "utf8"), "synthetic corrupt XLSX");
  const reply = formatEditResult(result);
  assert.match(reply, /Изменено:[^]*Пропущено:/);
  for (const item of result.applied) assert.ok(reply.includes(item.backupPath));
});

test("failed replacement preserves source and backup and a later retry can succeed", async t => {
  const file = fixture("занятая книга.xlsx"), before = fs.readFileSync(file);
  const names = fs.readdirSync("data").sort();
  const rename = t.mock.method(fs, "renameSync", () => { throw new Error("synthetic EBUSY"); });
  const failed = await applyEditPlan([edit(file)]);
  assert.equal(failed.applied.length, 0);
  assert.match(failed.skipped[0].reason, /synthetic EBUSY/);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.readFileSync(failed.skipped[0].backupPath), before);
  assert.deepEqual(fs.readdirSync("data").sort(), names);
  rename.mock.restore();
  const retried = await applyEditPlan([edit(file)]);
  assert.equal(retried.applied.length, 1);
  assert.equal(price(file), 20);
});

test("edits without matches do not create backups or rewrite the source", async () => {
  const file = fixture("без совпадений.xlsx"), before = fs.readFileSync(file);
  const backups = fs.existsSync("backups") ? fs.readdirSync("backups").sort() : [];
  const result = await applyEditPlan([edit(file, "MISSING")]);
  assert.equal(result.applied.length, 0);
  assert.match(result.skipped[0].reason, /совпадений не найдено/);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.existsSync("backups") ? fs.readdirSync("backups").sort() : [], backups);
});

test("concurrent edits keep the file queue usable after a failed write", async t => {
  const file = fixture("очередь после отказа.xlsx"), writeFile = fs.writeFileSync;
  let fail = true;
  t.mock.method(fs, "writeFileSync", (target, data, options) => {
    if (fail) {
      fail = false;
      writeFile(target, Buffer.from("partial output"), options);
      throw new Error("synthetic first write failure");
    }
    return writeFile(target, data, options);
  });
  const [failed, completed] = await Promise.all([
    applyEditPlan([edit(file, "A1", 100)]), applyEditPlan([edit(file, "A2", 200)])
  ]);
  assert.equal(failed.applied.length, 0);
  assert.equal(completed.applied.length, 1);
  assert.equal(price(file), 12);
  assert.equal(price(file, 1), 200);
  assert.equal(fs.readdirSync(path.dirname(file)).some(name => name.startsWith(".artik-edit-")), false);
});

test("an existing temporary name is never overwritten or removed", async t => {
  const file = fixture("коллизия.xlsx"), before = fs.readFileSync(file), open = fs.openSync;
  let collision;
  const mockedOpen = t.mock.method(fs, "openSync", (target, flags, ...args) => {
    if (String(target).includes(".artik-edit-") && flags === "wx") {
      collision = String(target);
      fs.writeFileSync(target, "synthetic unrelated data");
    }
    return open(target, flags, ...args);
  });
  const result = await applyEditPlan([edit(file)]);
  assert.equal(result.applied.length, 0);
  assert.match(result.skipped[0].reason, /EEXIST/);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.equal(fs.readFileSync(collision, "utf8"), "synthetic unrelated data");
  mockedOpen.mock.restore();
  fs.rmSync(collision);
});

test("cleanup failure reports the remaining temporary file without claiming a commit", async t => {
  const file = fixture("отказ очистки.xlsx"), before = fs.readFileSync(file);
  const remove = fs.rmSync;
  t.mock.method(fs, "renameSync", () => { throw new Error("synthetic replacement failure"); });
  const mockedRemove = t.mock.method(fs, "rmSync", target => {
    if (String(target).includes(".artik-edit-")) throw new Error("synthetic cleanup failure");
    return remove(target);
  });
  const result = await applyEditPlan([edit(file)]);
  assert.equal(result.applied.length, 0);
  assert.match(result.skipped[0].reason, /synthetic replacement failure[^]*не удалось удалить временный файл[^]*synthetic cleanup failure/);
  assert.deepEqual(fs.readFileSync(file), before);
  const remaining = fs.readdirSync("data").filter(name => name.startsWith(".artik-edit-"));
  assert.equal(remaining.length, 1);
  assert.ok(formatEditResult(result).includes(remaining[0]));
  mockedRemove.mock.restore();
  fs.rmSync(path.join("data", remaining[0]));
});

test("internal directory aliases share the edit queue and preserve the link", async () => {
  fs.mkdirSync("data/real", { recursive: true });
  fs.symlinkSync(path.resolve("data/real"), "data/alias", process.platform === "win32" ? "junction" : "dir");
  const file = fixture("real/остатки.xlsx");
  const alias = "data/alias/остатки.xlsx";
  const results = await Promise.all([
    applyEditPlan([edit(file, "A1", 100)]), applyEditPlan([edit(alias, "A2", 200)])
  ]);
  assert.ok(results.every(result => result.applied.length === 1));
  assert.equal(price(file), 100);
  assert.equal(price(file, 1), 200);
  assert.equal(fs.lstatSync("data/alias").isSymbolicLink(), true);
});

test("CLI reports a failed edit and processes a retry using an isolated provider stub", async t => {
  const file = fixture("правка CLI.xlsx");
  const plan = { edits: [edit(file, "A1", 0)] };
  const script = `
    import fs from "node:fs";
    process.env.OPENROUTER_API_KEY = "synthetic-test-key";
    process.env.MODEL_DEFAULT = "synthetic-test-model";
    process.env.DISABLE_WEB_SERVER = "1";
    globalThis.fetch = async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: ${JSON.stringify(JSON.stringify(plan))} } }] }) });
    const rename = fs.renameSync;
    let fail = true;
    fs.renameSync = (...args) => {
      if (fail) { fail = false; throw new Error("synthetic CLI EBUSY"); }
      return rename(...args);
    };
    await import(${JSON.stringify(new URL("../index.js", import.meta.url).href)});
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    cwd: process.cwd(), env: { ...process.env }, windowsHide: true
  });
  t.after(() => child.kill());
  let output = "";
  child.stdout.on("data", data => { output += data; });
  child.stderr.on("data", data => { output += data; });
  const completion = new Promise((resolve, reject) => {
    const timeout = setTimeout(() => { child.kill(); reject(new Error(`CLI timeout: ${output}`)); }, 15000);
    child.on("error", error => { clearTimeout(timeout); reject(error); });
    child.on("close", code => { clearTimeout(timeout); resolve(code); });
  });
  const command = `/excel поменяй цену артикула A1 на 0 в "${file}"`;
  child.stdin.end(`${command}\n${command}\nexit\n`);
  assert.equal(await completion, 0, output);
  assert.match(output, /Агент:[^]*Пропущено:[^]*synthetic CLI EBUSY[^]*Бэкап:[^]*Агент: Изменено:/);
  assert.equal(price(file), 0);
});

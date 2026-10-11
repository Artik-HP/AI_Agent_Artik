import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import ExcelJS from "exceljs";
import Agent from "../src/agent.js";
import { resolveFiles } from "../src/tools/excel/shared.js";
import excelTool from "../src/tools/excel/excelTool.js";
import { parseSheetOperations } from "../src/tools/excel/sheets.js";
import { applyEditPlan, buildEditPlan } from "../src/tools/excel/editor.js";
import { getCell, parseNumber, COLUMN_ALIASES } from "../src/tools/excel/search.js";
import { prepareSalesOrder } from "../src/tools/excel/salesOrder.js";
import { Pool } from "pg";
import { dbQuery, closeDatabase } from "../src/database.js";

test("file and page reading take priority over keywords in their paths", async () => {
  delete process.env.OPENROUTER_API_KEY;
  fs.writeFileSync("test/видео.txt", "Содержимое файла");
  const agent = new Agent("read-paths");
  assert.match(await agent.process("прочитай файл test/видео.txt"), /Содержимое файла/);
  await assert.rejects(agent.process("прочитай http://127.0.0.1/youtube"), /Нельзя/);
});

test("explicit workbook selection excludes remembered files and never falls back on a typo", async () => {
  fs.writeFileSync("test/selected.csv", "Артикул,Название,Остаток\nA1,selected,1\n");
  fs.writeFileSync("test/old.csv", "Артикул,Название,Остаток\nB1,old,99\n");
  const request = { query: "аналитика test/selected.csv", memories: ["Excel файл загружен: test/old.csv"], files: [], chatId: "selection" };
  assert.deepEqual(resolveFiles(request), ["test/selected.csv"]);
  assert.deepEqual(resolveFiles({ ...request, query: "аналитика test/missing.csv" }), []);
  assert.match(await excelTool.run(request), /Файлов: 1/);
  assert.match(await excelTool.run({ ...request, query: "аналитика test/missing.csv" }), /Не нашёл/);
});

test("sheet commands strip complete spreadsheet paths with spaces", () => {
  assert.deepEqual(parseSheetOperations('создай лист Т9 "test/мой файл.xlsx"'), [{ kind: "create", name: "Т9" }]);
  assert.deepEqual(parseSheetOperations("переименуй лист Т1 в Т2 test/мой файл.xlsx"), [{ kind: "rename", name: "Т1", target: "Т2" }]);
});

test("editing finds real headers below a report title and compares displayed formula values", async t => {
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Товары");
  sheet.addRow(["Остатки за период"]);
  sheet.addRow([]);
  sheet.addRow(["Артикул", "Цена"]);
  sheet.addRow(["A1", 12]);
  sheet.addRow([{ formula: '"A2"', result: "A2" }, 13]);
  await book.xlsx.writeFile("test/report.xlsx");
  process.env.OPENROUTER_API_KEY = "test";
  process.env.MODEL_DEFAULT = "test";
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.match(body.messages[1].content, /колонки: артикул, цена/);
    assert.doesNotMatch(body.messages[1].content, /Остатки за период/);
    return { ok: true, json: async () => ({ choices: [{ message: { content: '{"edits":[]}' } }] }) };
  });
  await buildEditPlan({ query: "поменяй цену в test/report.xlsx", memories: [] });
  const result = await applyEditPlan([
    { file: "test/report.xlsx", matchColumn: "Артикул", matchValue: "A1", setColumn: "Цена", setValue: 20 },
    { file: "test/report.xlsx", matchColumn: "Артикул", matchValue: "A2", setColumn: "Цена", setValue: 30 }
  ]);
  assert.equal(result.applied.length, 2, JSON.stringify(result.skipped));
  const updated = new ExcelJS.Workbook();
  await updated.xlsx.readFile("test/report.xlsx");
  assert.equal(updated.worksheets[0].getCell("B4").value, 20);
  assert.equal(updated.worksheets[0].getCell("B5").value, 30);
  assert.equal(updated.worksheets[0].getCell("A1").value, "Остатки за период");
});

test("discussing image edits does not execute the edit command", async t => {
  process.env.OPENROUTER_API_KEY = "test";
  process.env.MODEL_DEFAULT = "test";
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(body.modalities, undefined, "Обсуждение не должно запускать генерацию изображения");
    return { ok: true, json: async () => ({ choices: [{ message: { content: body.messages[0].content.includes("роутер") ? '{"tool":"none","input":""}' : "Объяснение" } }] }) };
  });
  const agent = new Agent("edit-discussion");
  fs.writeFileSync("test/image.png", "test");
  agent.lastImagePath = "test/image.png";
  assert.equal(await agent.process("Объясни команду «измени картинку: добавь закат»"), "Объяснение");
  assert.equal(await agent.process("Не измени картинку, просто объясни её"), "Объяснение");
});

test("spreadsheet numbers preserve zero and both decimal separator conventions", () => {
  assert.equal(getCell({ Остаток: 0 }, COLUMN_ALIASES.stock), "0");
  assert.equal(parseNumber("1.234,56"), 1234.56);
  assert.equal(parseNumber("1,234.56"), 1234.56);
  assert.equal(parseNumber("1.234.567,89"), 1234567.89);
  assert.equal(parseNumber("3,5"), 3.5);
  assert.equal(parseNumber("1.234"), 1.234);
});

test("an explicitly missing sales report never produces an order from old uploads", async () => {
  const result = await prepareSalesOrder({ query: "замовлення test/does-not-exist.xlsx", memories: ["Excel файл загружен: test/old.csv"], chatId: "missing-report" });
  assert.equal(result.status, "needs_file");
});

test("an idle database connection error is handled and subsequent queries still work", async t => {
  process.env.DATABASE_URL = "postgresql://test:test@localhost/test";
  let pool;
  t.mock.method(Pool.prototype, "query", async function () { pool = this; return { rows: [{ value: 1 }] }; });
  t.mock.method(Pool.prototype, "end", async () => {});
  t.after(async () => { await closeDatabase(); delete process.env.DATABASE_URL; });
  await dbQuery("SELECT 1");
  assert.doesNotThrow(() => pool.emit("error", new Error("idle connection disconnected")));
  assert.equal((await dbQuery("SELECT 1")).rows[0].value, 1);
});

import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import xlsx from "xlsx";
import { chooseTool } from "../src/routerAgent.js";
import { buildEditPlan, applyEditPlan } from "../src/tools/excel/editor.js";
import { runExcelTool } from "../src/tools/excel/excelTool.js";
import { getDocumentReply } from "../src/utils/replyFiles.js";

test("router accepts the complete JSON code block returned by the configured model", async t => {
  process.env.OPENROUTER_API_KEY = "synthetic-test-key";
  process.env.MODEL_ROUTER = "synthetic-router";
  let content;
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => ({ choices: [{ message: { content } }] }) }));
  for (const wrapped of [
    '```json\n{\n  "tool": "weather",\n  "input": "Луцке"\n}\n```',
    ' \n```JSON\r\n{"tool":"weather","input":"Луцке"}\r\n```\n ',
    '```\n{"tool":"weather","input":"Луцке"}\n```'
  ]) {
    content = wrapped;
    assert.deepEqual(await chooseTool("Какая погода в Луцке?"), { tool: "weather", input: "Луцке" });
  }
});

test("router still rejects prose, extra blocks, invalid schemas and unregistered tools", async t => {
  process.env.OPENROUTER_API_KEY = "synthetic-test-key";
  process.env.MODEL_ROUTER = "synthetic-router";
  let content;
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => ({ choices: [{ message: { content } }] }) }));
  for (const invalid of [
    'Use this: ```json\n{"tool":"weather","input":"Луцк"}\n```',
    '```json\n{"tool":"weather","input":"Луцк"}\n```\nMore text',
    '```json\n{"tool":"weather","input":"Луцк"}\n```\n```json\n{}\n```',
    '```javascript\n{"tool":"weather","input":"Луцк"}\n```',
    '```json\n{"tool":"fileWriter","input":"x"}\n```',
    '```json\n{"tool":"weather","input":42}\n```',
    '```json\nnull\n```',
    '```json\n[]\n```',
    '```json\n{broken}\n```'
  ]) {
    content = invalid;
    assert.deepEqual(await chooseTool("test"), { tool: "none", input: "" });
  }
});

function fixture() {
  fs.mkdirSync("data", { recursive: true });
  const file = "data/model-json.xlsx";
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet([["Артикул", "Остаток", "Цена"], ["0001", 0, 10], ["0002", 3, 20]]), "Товары");
  xlsx.writeFile(workbook, file);
  return file;
}

test("AI table instruction accepts fenced plans while preserving schema and source files", async t => {
  process.env.OPENROUTER_API_KEY = "synthetic-test-key";
  process.env.MODEL_DEFAULT = "synthetic-model";
  const file = fixture(), before = fs.readFileSync(file);
  let content = '```json\n{"steps":[{"op":"filter","column":"Остаток","operator":">","value":0}]}\n```';
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => ({ choices: [{ message: { content } }] }) }));
  const reply = await runExcelTool({ query: "/excel инструкция Оставь положительный остаток", files: [file], memories: [] });
  const document = getDocumentReply(reply);
  assert.ok(document, reply);
  const workbook = xlsx.readFile(document.filePath);
  assert.deepEqual(xlsx.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]]).map(row => row.Артикул), ["0002"]);
  content = '```json\n{"steps":[{"op":"fileWriter","file":".env"}]}\n```';
  assert.match(await runExcelTool({ query: "/excel инструкция тест", files: [file], memories: [] }), /Неизвестная операция/);
  assert.deepEqual(fs.readFileSync(file), before);
  const manual = await runExcelTool({ query: '/excel цепочка ```json\n{"steps":[{"op":"export"}]}\n```', files: [file], memories: [] });
  assert.match(manual, /Некорректный JSON плана/);
});

test("AI cell edit accepts a fenced plan and edits the intended synthetic row", async t => {
  process.env.OPENROUTER_API_KEY = "synthetic-test-key";
  process.env.MODEL_DEFAULT = "synthetic-model";
  const file = fixture();
  const edit = { file, sheet: "Товары", matchColumn: "артикул", matchValue: "0001", setColumn: "цена", setValue: 15 };
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: "```json\n" + JSON.stringify({ edits: [edit] }) + "\n```" } }] }) }));
  const plan = await buildEditPlan({ query: `Поменяй цену 0001 на 15 в ${file}`, memories: [] });
  assert.deepEqual(plan.edits, [edit]);
  await applyEditPlan(plan.edits);
  const workbook = xlsx.readFile(file);
  const rows = xlsx.utils.sheet_to_json(workbook.Sheets.Товары);
  assert.equal(Number(rows[0].Цена), 15);
  assert.equal(rows[0].Артикул, "0001");
  assert.equal(rows[1].Цена, 20);
});

test("fenced cell-edit plans cannot select a different file or embed prose", async t => {
  process.env.OPENROUTER_API_KEY = "synthetic-test-key";
  process.env.MODEL_DEFAULT = "synthetic-model";
  const file = fixture();
  const edit = { file: "data/not-selected.xlsx", sheet: "Товары", matchColumn: "артикул", matchValue: "0001", setColumn: "цена", setValue: 15 };
  let content = "```json\n" + JSON.stringify({ edits: [edit] }) + "\n```";
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => ({ choices: [{ message: { content } }] }) }));
  assert.deepEqual(await buildEditPlan({ query: `Измени цену в ${file}`, memories: [] }), { edits: [] });
  content = 'Explanation\n```json\n{"edits":[]}\n```';
  assert.deepEqual(await buildEditPlan({ query: `Измени цену в ${file}`, memories: [] }), { edits: [] });
});

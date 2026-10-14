import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import xlsx from "xlsx";
import { applyTableStep, runTableOperation, hasTableOperation } from "../src/tools/excel/tableOperations.js";
import { TABLE_ACTIONS } from "../src/tools/excel/operationCatalog.js";
import { runExcelTool } from "../src/tools/excel/excelTool.js";
import { getDocumentReply } from "../src/utils/replyFiles.js";
import Agent, { shouldUseExcelTool } from "../src/agent.js";
import { EXCEL_ACTIONS } from "../src/telegram.js";

const table = {
  headers: ["Артикул", "Магазин", "Остаток", "Цена", "Название"],
  rows: [
    { Артикул: "0001", Магазин: "Т1", Остаток: 10, Цена: "1,50", Название: "  Товар   А\t" },
    { Артикул: "0001", Магазин: "Т2", Остаток: 0, Цена: 2, Название: "Товар А" },
    { Артикул: "0002", Магазин: "Т1", Остаток: 4, Цена: 3, Название: "Товар Б" },
    { Артикул: "0002", Магазин: "Т3", Остаток: 2, Цена: 3, Название: "Товар Б" }
  ]
};
const apply = step => applyTableStep(structuredClone(table), step);

function fixture(name, data = table) {
  fs.mkdirSync("data", { recursive: true });
  const file = `data/${name}.xlsx`;
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([data.headers, ...data.rows.map(row => data.headers.map(key => row[key] ?? ""))]), "Товары");
  xlsx.writeFile(book, file);
  return file;
}
const request = query => ({ query, memories: [], chatId: "test" });
const resultRows = reply => {
  const document = getDocumentReply(reply);
  assert.ok(document, reply);
  const book = xlsx.readFile(document.filePath);
  return xlsx.utils.sheet_to_json(book.Sheets[book.SheetNames[0]], { defval: "" });
};

test("filter handles numbers, zero, blank, text and AND/OR without ignoring invalid conditions", () => {
  assert.equal(apply({ op: "filter", column: "Остаток", operator: ">", value: 3 }).rows.length, 2);
  assert.equal(apply({ op: "filter", column: "Остаток", operator: "=", value: 0 }).rows.length, 1);
  assert.equal(apply({ op: "filter", column: "Название", operator: "contains", value: "товар" }).rows.length, 4);
  assert.equal(apply({ op: "filter", column: "Остаток", operator: "empty" }).rows.length, 0);
  assert.equal(apply({ op: "filter", where: [{ column: "Магазин", operator: "=", value: "Т1" }, { column: "Остаток", operator: ">", value: 5 }] }).rows.length, 1);
  assert.equal(apply({ op: "filter", logic: "or", where: [{ column: "Магазин", operator: "=", value: "Т2" }, { column: "Остаток", operator: ">", value: 5 }] }).rows.length, 2);
  assert.throws(() => apply({ op: "filter", column: "Цена", operator: "regex", value: "x" }), /operator/);
  assert.throws(() => apply({ op: "filter", where: [{ column: "Цена", operator: ">", value: 1, typo: true }] }), /Условие/);
});

test("sorting, cleanup and duplicate reporting preserve identifiers and numeric zero", () => {
  assert.deepEqual(apply({ op: "sort", column: "Остаток", type: "number", order: "desc" }).rows.map(row => row.Остаток), [10, 4, 2, 0]);
  assert.equal(apply({ op: "clean", columns: "Название", case: "lower" }).rows[0].Название, "товар а");
  assert.equal(apply({ op: "clean" }).rows[1].Остаток, 0);
  assert.equal(apply({ op: "dedup", columns: "Артикул" }).rows.length, 2);
  assert.equal(apply({ op: "duplicates", columns: "Артикул" }).rows.length, 4);
  assert.equal(apply({ op: "dedup", columns: "Артикул,Магазин" }).rows.length, 4);
  const blanks = { headers: ["id"], rows: [{ id: "" }, { id: "" }, { id: "a" }, { id: "a" }] };
  assert.equal(applyTableStep(blanks, { op: "dedup", columns: "id" }).rows.length, 3);
});

test("append aligns headers and lookup preserves unmatched rows and refuses duplicate right keys", () => {
  const right = { headers: ["Артикул", "Поставщик"], rows: [{ Артикул: "0001", Поставщик: "П1" }] };
  const appended = applyTableStep(table, { op: "append" }, [right]);
  assert.equal(appended.rows.length, 5);
  assert.equal(appended.rows.at(-1).Остаток, "");
  const joined = applyTableStep(table, { op: "join", key: "Артикул" }, [right]);
  assert.equal(joined.rows[0].Поставщик, "П1");
  assert.equal(joined.rows[2].Поставщик, "");
  assert.equal(applyTableStep(table, { op: "join", key: "Артикул", how: "inner" }, [right]).rows.length, 2);
  assert.throws(() => applyTableStep(table, { op: "join", key: "Артикул" }, [table]), /Повторный ключ/);
});

test("comparison distinguishes additions removals and cell changes", () => {
  const before = { headers: ["id", "qty"], rows: [{ id: "a", qty: 0 }, { id: "b", qty: 3 }] };
  const after = { headers: ["id", "qty"], rows: [{ id: "a", qty: 1 }, { id: "c", qty: 5 }] };
  assert.deepEqual(applyTableStep(before, { op: "compare", key: "id" }, [after]).rows.map(row => row.Статус), ["Изменено", "Удалено", "Добавлено"]);
});

test("group pivot unpivot and ABC calculate from real numeric values", () => {
  const group = apply({ op: "group", columns: "Артикул", value: "Остаток", agg: "sum" });
  assert.deepEqual(group.rows.map(row => row.Итог), [10, 6]);
  assert.equal(apply({ op: "group", columns: "Магазин", agg: "count" }).rows[0].Итог, 2);
  const pivot = apply({ op: "pivot", row: "Артикул", column: "Магазин", value: "Остаток" });
  assert.equal(pivot.rows[0].Т1, 10);
  assert.equal(pivot.rows[0].Т3, 0);
  assert.equal(applyTableStep(pivot, { op: "unpivot", columns: "Т1,Т2,Т3" }).rows.length, 6);
  assert.equal(apply({ op: "group", columns: "Магазин", value: "Остаток", agg: "avg" }).rows[0].Итог, 7);
  for (const agg of ["min", "max"]) assert.ok(apply({ op: "group", columns: "Артикул", value: "Цена", agg }).rows.length);
  const abc = apply({ op: "abc", key: "Артикул", value: "Остаток" });
  assert.equal(abc.rows[0].Вклад, 10);
  assert.equal(abc.rows.at(-1)["Накопленная доля %"], 100);
  assert.equal(applyTableStep({ headers: ["id", "v"], rows: [{ id: "a", v: 90 }, { id: "b", v: 10 }, { id: "c", v: 0 }] }, { op: "abc", key: "id", value: "v" }).rows[2]["Класс ABC"], "C");
});

test("column selection rename calculation replacement fill and validation reject silent overwrites", () => {
  assert.deepEqual(apply({ op: "select", columns: "Цена,Артикул" }).headers, ["Цена", "Артикул"]);
  assert.equal(apply({ op: "rename", column: "Цена", name: "РРЦ" }).rows[0].РРЦ, "1,50");
  assert.throws(() => apply({ op: "rename", column: "Цена", name: "Остаток" }), /уже существует/);
  assert.equal(apply({ op: "calculate", name: "Сумма", left: "Остаток", right: "Цена", operator: "*" }).rows[0].Сумма, 15);
  assert.equal(apply({ op: "calculate", name: "Сумма", left: "Цена", right: 2, operator: "+" }).rows[0].Сумма, 3.5);
  assert.throws(() => apply({ op: "calculate", name: "Сумма", left: "Цена", right: 0, operator: "/" }), /Деление на ноль/);
  assert.equal(apply({ op: "replace", column: "Магазин", from: "Т1", to: "Т01" }).rows[0].Магазин, "Т01");
  const source = { headers: ["id", "value"], rows: [{ id: "a", value: 0 }, { id: "b", value: "" }, { id: "", value: -2 }, { id: "d", value: "ошибка" }] };
  assert.equal(applyTableStep(source, { op: "fill", column: "value", mode: "down" }).rows[1].value, 0);
  assert.equal(applyTableStep(source, { op: "fill", column: "value", value: 42 }).rows[1].value, 42);
  const errors = applyTableStep(source, { op: "validate", required: "id", nonnegative: "value" });
  assert.equal(errors.rows.length, 3);
  assert.match(errors.rows[1]["Ошибки проверки"], /отрицательное/);
});

test("flexible transfer respects stock reserve shared SKU cap recipients and conditions", () => {
  const step = { op: "transfer", sku: "Артикул", point: "Магазин", stock: "Остаток", from: "Т1", to: "Т2,Т3", reserve: 2, qty: 5 };
  const result = apply(step);
  assert.deepEqual(result.rows.filter(row => row.Артикул === "0001").map(row => row.Количество), [3, 2]);
  assert.equal(result.rows.filter(row => row.Артикул === "0002").reduce((sum, row) => sum + row.Количество, 0), 2);
  assert.equal(apply({ ...step, where: [{ column: "Цена", operator: ">", value: 2 }] }).rows.length, 2);
  assert.throws(() => apply({ ...step, to: "Т1" }), /пересечений/);
  assert.throws(() => apply({ ...step, to: "Т99" }), /отсутствует/);
  assert.throws(() => apply({ ...step, qty: 1.5 }), /целое/);
  assert.throws(() => apply({ ...step, where: null }), /where/);
  const several = structuredClone(table); several.rows[1].Остаток = 10;
  const shared = applyTableStep(several, { ...step, from: "Т1,Т2", to: "Т3", qty: 12 });
  assert.equal(shared.rows.filter(row => row.Артикул === "0001").reduce((sum, row) => sum + row.Количество, 0), 12);
  assert.equal(table.rows[0].Остаток, 10);
});

test("file commands pipeline split and UTF-8 CSV preserve source files and leading zeros", async () => {
  const file = fixture("товары"), original = fs.readFileSync(file);
  const filter = await runExcelTool(request(`/excel фильтр строк column="Остаток" op=">" value=3 "${file}"`));
  assert.equal(resultRows(filter).length, 2);
  const plan = { steps: [{ op: "filter", column: "Остаток", operator: ">", value: 0 }, { op: "calculate", name: "Сумма", left: "Остаток", right: "Цена", operator: "*" }, { op: "sort", column: "Сумма", type: "number", order: "desc" }] };
  assert.equal(resultRows(await runExcelTool(request(`/excel цепочка ${JSON.stringify(plan)} "${file}"`)))[0].Сумма, 15);
  const split = getDocumentReply(await runTableOperation(request(`/excel разделить по колонке column="Магазин" "${file}"`)));
  assert.equal(xlsx.readFile(split.filePath).SheetNames.length, 3);
  const csv = getDocumentReply(await runExcelTool(request(`/excel экспорт format=csv delimiter=";" "${file}"`)));
  assert.ok(csv.filePath.endsWith(".csv"));
  const content = fs.readFileSync(csv.filePath, "utf8");
  assert.ok(content.startsWith("\uFEFF"));
  assert.match(content, /Артикул;Магазин/);
  assert.match(content, /0001/);
  const imported = resultRows(await runExcelTool(request(`/excel сортировка column="Остаток" type=number "${csv.filePath}"`)));
  assert.equal(imported[0].Артикул, "0001");
  assert.equal(imported[0].Остаток, "0");
  assert.deepEqual(fs.readFileSync(file), original);
});

test("explicit missing files, unknown parameters and ambiguous instructions never fall back to other operations", async () => {
  const file = fixture("known");
  assert.match(await runTableOperation({ ...request('/excel экспорт "data/missing.csv"'), memories: [`Excel файл загружен: ${file}`] }), /Файл не найден/);
  assert.match(await runTableOperation(request(`/excel сортировка column="Цена" typo=1 "${file}"`)), /Неизвестные параметры/);
  assert.match(await runTableOperation(request(`/excel сортировка column="Цена" и ещё кое-что "${file}"`)), /Не понял параметры/);
  assert.match(await runTableOperation(request(`/excel объединить файлы "${file}"`)), /минимум два/);
  assert.match(await runTableOperation(request(`/excel цепочка {"steps":[{"op":"export"},{"op":"clean"}]} "${file}"`)), /последним/);
  assert.match(await runTableOperation(request(`/excel цепочка {"steps":[{"op":"eval","code":"process.exit()"}]} "${file}"`)), /Неизвестная операция/);
  assert.match(await runTableOperation(request(`/excel цепочка {"steps":[{"op":"replace","column":"Цена","from":3,"to":{"formula":"1+1"}}]} "${file}"`)), /простым значением/);
});

test("all catalog commands route locally and have matching Telegram buttons descriptions and examples", async () => {
  for (const action of TABLE_ACTIONS) {
    assert.ok(hasTableOperation(action.example), action.id);
    assert.ok(shouldUseExcelTool(action.example.toLowerCase()), action.id);
    assert.ok(EXCEL_ACTIONS.some(item => item.id === action.id), action.id);
    assert.ok(action.description.length > 30);
    assert.ok(action.hint.join("\n").length < 3900);
    assert.ok(Buffer.byteLength(`xl:${action.id}`) < 64);
  }
  const file = fixture("agent");
  const agent = new Agent("table-local");
  assert.equal(resultRows(await agent.process(`/excel сортировка column="Остаток" type=number "${file}"`))[0].Остаток, 0);
  assert.match(await agent.process("/excel"), /Гибкий перенос/);
});

test("natural instruction uses the same validated execution and rejects invalid AI plans", async t => {
  const file = fixture("instruction");
  process.env.OPENROUTER_API_KEY = "test";
  process.env.MODEL_DEFAULT = "test-model";
  let response = { steps: [{ op: "filter", column: "Остаток", operator: ">", value: 5 }] };
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(response) } }] }) }));
  assert.equal(resultRows(await runTableOperation(request(`/excel инструкция Оставь остаток больше 5 "${file}"`))).length, 1);
  response = { steps: [{ op: "writeFile", path: "evil" }] };
  assert.match(await runTableOperation(request(`/excel инструкция test "${file}"`)), /Неизвестная операция/);
  response = { error: "Уточни получателя переноса" };
  assert.match(await runTableOperation(request(`/excel инструкция test "${file}"`)), /Уточни получателя/);
  delete process.env.OPENROUTER_API_KEY;
});

test("CSV export escapes formula-looking strings and multi-file commands create downloadable reports", async () => {
  const left = fixture("left", { headers: ["id", "value"], rows: [{ id: "001", value: "=HYPERLINK(\"evil\")" }] });
  const right = fixture("right", { headers: ["id", "price"], rows: [{ id: "001", price: 0 }] });
  const exported = getDocumentReply(await runTableOperation(request(`/excel экспорт format=csv "${left}"`)));
  assert.match(fs.readFileSync(exported.filePath, "utf8"), /'=HYPERLINK/);
  assert.equal(resultRows(await runTableOperation(request(`/excel объединить файлы "${left}" "${right}"`))).length, 2);
  assert.equal(resultRows(await runTableOperation(request(`/excel сопоставить key=id "${left}" "${right}"`)))[0].price, 0);
  assert.equal(resultRows(await runTableOperation(request(`/excel сверить файлы key=id "${left}" "${right}"`))).length, 2);
  assert.equal(path.extname(exported.fileName), ".csv");
});

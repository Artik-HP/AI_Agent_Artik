import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import xlsx from "xlsx";
import { applyTableStep, runTableOperation, hasTableOperation } from "../src/tools/excel/tableOperations.js";
import { MOVEMENT_ACTIONS, TABLE_ACTIONS, TRANSFER_ACTIONS } from "../src/tools/excel/operationCatalog.js";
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

test("column preview uses the chosen workbook, sheet and header without writing", async () => {
  const file = fixture("проанализируй проект");
  const book = xlsx.readFile(file);
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([
    ["Отчёт"], [], ["Код товара", "Цена"], ["0001", 5]
  ]), "Другой лист");
  xlsx.writeFile(book, file);
  const before = fs.readFileSync(file);
  const agent = new Agent();
  assert.ok((await agent.process("/files")).includes(file));
  const preview = await agent.process(`/excel колонки sheet="Другой лист" header=3 "${file}"`);
  assert.match(preview, /Другой лист"\. Строка заголовков: 3\. Колонок: 2\.\n1\. "Код товара"\n2\. "Цена"/);
  assert.equal(getDocumentReply(preview), null);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.match(await agent.process('/excel колонки "data/не существует.xlsx"'), /Файл не найден/);
});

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

test("lookup and comparison use ordered composite keys and preserve existing single-column output", async () => {
  const other = {
    headers: ["Код.csv", "Точка", "Остаток"],
    rows: [
      { "Код.csv": "0001", Точка: "Т1", Остаток: 11 },
      { "Код.csv": "0001", Точка: "Т2", Остаток: 0 },
      { "Код.csv": "0002", Точка: "Т1", Остаток: 4 },
      { "Код.csv": "0003", Точка: "Т3", Остаток: 2 }
    ]
  };
  const first = fixture("сверка-старая"), second = fixture("сверка новая", other);
  const agent = new Agent("composite-keys");
  const keys = 'columns="Артикул,Магазин" columns2="Код.csv,Точка"';
  const compared = resultRows(await agent.process(`/excel сверить файлы ${keys} ${first} "${second}"`));
  assert.deepEqual(compared.filter(row => row.Колонка === "Остаток").map(row => [row.Ключ, row.Было, row.Стало]), [
    ['["0001","Т1"]', 10, 11]
  ]);
  assert.deepEqual(compared.filter(row => row.Статус !== "Изменено").map(row => [row.Ключ, row.Статус]), [
    ['["0002","Т3"]', "Удалено"], ['["0003","Т3"]', "Добавлено"]
  ]);
  const joined = resultRows(await agent.process(`/excel сопоставить ${keys} "${first}" "${second}"`));
  assert.deepEqual(joined.map(row => row["Остаток (2)"]), [11, 0, 4, ""]);
  assert.ok(joined.every(row => !Object.hasOwn(row, "Код.csv") && !Object.hasOwn(row, "Точка")));
  const inner = applyTableStep(table, { op: "join", columns: ["Артикул", "Магазин"], columns2: ["Код.csv", "Точка"], how: "inner" }, [other]);
  assert.equal(inner.rows.length, 3);
  assert.throws(() => applyTableStep(table, { op: "join", columns: "Артикул,Магазин", columns2: "Точка" }, [other]), /одинаковое число/);
  assert.throws(() => applyTableStep(table, { op: "join", key: "Артикул", columns: "Артикул,Магазин" }, [other]), /либо columns/);
  assert.throws(() => applyTableStep(table, { op: "compare", columns: "Артикул", columns2: "Код.csv" }, [other]), /Повторный ключ/);
  const before = { headers: ["ID", "Цена"], rows: [{ ID: "0001", Цена: 1 }] };
  const after = { headers: ["Код", "Цена"], rows: [{ Код: "0001", Цена: 2 }] };
  assert.deepEqual(applyTableStep(before, { op: "compare", key: "ID", key2: "Код" }, [after]).rows, [
    { Ключ: "0001", Статус: "Изменено", Колонка: "Цена", Было: 1, Стало: 2 }
  ]);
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

const movementHeaders = ["Артикул", "Магазин", "Остаток", "Резерв", "Норма", "Продажи", "Категория", "Годен до"];
const transferTable = {
  headers: movementHeaders,
  rows: [
    ["0001", "Т1", 12, 3, 8, 0, "Уходовая  косметика", "2027-01-31"],
    ["0001", "Т5", 10, 3, 8, 1, "Уходовая  косметика", "01.02.2027"],
    ["0001", "Т2", 0, 0, 7, 9, "Уходовая  косметика", ""],
    ["0001", "Т3", "", 0, 9, 3, "Уходовая  косметика", ""],
    ["0002", "Т1", 14, 4, 8, "", "Гигиена", "2027-02-01"],
    ["0002", "Т3", 1, 0, 6, 12, "Гигиена", ""],
    ["0003", "Т1", 16, 4, 8, 0, "Уходовая косметика", "2027-01-10"],
    ["0003", "Т2", 2, 0, 6, 4, "Уходовая косметика", ""]
  ].map(row => Object.fromEntries(row.map((item, i) => [movementHeaders[i], item])))
};
const movement = rows => rows.map(row => [row.Артикул, row["Со склада"], row["На склад"], row.Количество]);
const stockPlan = { op: "transfer", from: "Т1,Т5", to: "Т2,Т3", include: "0001" };

test("reserved stock and receiver capacity are accounted for cumulatively across donors", () => {
  const plan = { ...stockPlan, reservecolumn: "Резерв", targetcolumn: "Норма", target: 8, qty: 14, min: 2, lot: 2, routecap: 6, details: "yes" };
  const result = applyTableStep(transferTable, plan);
  assert.deepEqual(movement(result.rows), [
    ["0001", "Т1", "Т2", 4], ["0001", "Т1", "Т3", 4],
    ["0001", "Т5", "Т2", 2], ["0001", "Т5", "Т3", 4]
  ]);
  assert.deepEqual(result.rows.map(row => row["Остаток получателя после"]), [4, 4, 6, 8]);
  assert.deepEqual(result.rows.map(row => row["Остаток отправителя после"]), [8, 4, 8, 4]);
  assert.deepEqual(result.rows.map(row => row["Норма получателя"]), [7, 8, 7, 8]);
  assert.deepEqual(movement(applyTableStep(transferTable, { ...stockPlan, strategy: "largest", targetcolumn: "Норма", qty: 4 }).rows), [["0001", "Т1", "Т3", 4]]);
  assert.deepEqual(movement(applyTableStep(transferTable, { ...stockPlan, by: "Продажи", order: "asc", sourceby: "Продажи", qty: 4 }).rows), [["0001", "Т5", "Т3", 4]]);
  assert.deepEqual(movement(applyTableStep(transferTable, { ...stockPlan, target: 6, lot: 3, min: 5, qty: 9 }).rows), [["0001", "Т1", "Т2", 6]]);
  assert.throws(() => applyTableStep(transferTable, { ...stockPlan, recipient: "missing", by: "Продажи" }), /отсутствующей строки/);
  assert.throws(() => applyTableStep(transferTable, { ...stockPlan, include: " , " }), /непустой список/);
});

test("conditions distinguish zero, blank and missing stock and combine independent sides", async () => {
  const file = fixture("условия  переноса", transferTable), original = fs.readFileSync(file);
  const run = (command, args = "") => runExcelTool(request(`/excel перенос ${command} from="Т1" to="Т2,Т3" target=3 ${args} "${file}"`));
  assert.deepEqual(movement(resultRows(await run("в пустые"))), [["0001", "Т1", "Т3", 3]]);
  assert.deepEqual(movement(resultRows(await run("в нулевые"))), [["0001", "Т1", "Т2", 3]]);
  assert.deepEqual(movement(resultRows(await run("в отсутствующие"))), [["0002", "Т1", "Т2", 3], ["0003", "Т1", "Т3", 3]]);
  assert.deepEqual(movement(resultRows(await run("в пустые и нулевые"))), [["0001", "Т1", "Т2", 3], ["0001", "Т1", "Т3", 3]]);
  const where = [
    { column: "Остаток", operator: "col>", value: "Норма" },
    { logic: "or", conditions: [{ column: "Категория", operator: "=", value: "Уходовая  косметика" }, { column: "Продажи", operator: "num=", value: 1 }] }
  ];
  const answer = await runExcelTool(request(`/excel гибкий перенос from="Т1,Т5" to="Т2,Т3" target=3 where='${JSON.stringify(where)}' receivecolumn="Продажи" receiveop=between receivevalue="5,10" "${file}"`));
  assert.deepEqual(movement(resultRows(answer)), [["0001", "Т1", "Т2", 3]]);
  assert.deepEqual(fs.readFileSync(file), original);
});

test("transfer keeps condition values that look like paths and preserves apostrophes", async () => {
  const source = structuredClone(transferTable);
  source.rows[0].Категория = "П'ятниця.xlsx";
  const file = fixture("имя data=plan", source);
  const query = '/excel гибкий перенос from=Т1 to=Т2 sourcecolumn="Категория" sourcevalue="П\'ятниця.xlsx" qty=1';
  assert.deepEqual(movement(resultRows(await runExcelTool(request(`${query} "${file}"`)))), [["0001", "Т1", "Т2", 1]]);
  const where = JSON.stringify([{ column: "Категория", operator: "=", value: source.rows[0].Категория }]).replace("'", "\\'");
  const json = `/excel гибкий перенос from=Т1 to=Т2 where='${where}' qty=1 "${file}"`;
  assert.deepEqual(movement(resultRows(await runExcelTool(request(json)))), [["0001", "Т1", "Т2", 1]]);
});

test("all 27 transfer examples open workbooks, including multiple files and sheet layouts", async () => {
  const file = fixture("все сценарии", transferTable);
  const sender = fixture("склад", { ...transferTable, rows: transferTable.rows.filter(row => row.Магазин === "Т1") });
  const recipient = "data/приём.csv";
  fs.writeFileSync(recipient, [transferTable.headers, ...transferTable.rows.filter(row => row.Магазин !== "Т1").map(row => transferTable.headers.map(key => row[key]))].map(row => row.join(";")).join("\n"), "utf8");
  const sheetFile = "data/два листа.xlsx", book = xlsx.utils.book_new();
  for (const [name, rows, title] of [
    ["Отправители", transferTable.rows.filter(row => row.Магазин === "Т1"), []],
    ["Получатели", transferTable.rows.filter(row => row.Магазин !== "Т1"), [["Отчёт о запасах"], []]]
  ]) {
    xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([...title, transferTable.headers, ...rows.map(row => transferTable.headers.map(key => row[key]))]), name);
  }
  xlsx.writeFile(book, sheetFile);
  const original = [file, sender, recipient, sheetFile].map(name => fs.readFileSync(name));
  assert.equal(TRANSFER_ACTIONS.length, 27);
  for (const action of TRANSFER_ACTIONS) {
    assert.ok(hasTableOperation(action.example), action.example);
    assert.ok(EXCEL_ACTIONS.some(item => item.id === action.id), action.id);
    let query = `${action.example} "${file}"`;
    if (action.id === "move_files") query = action.example.replace('"data/отправители.xlsx" "data/получатели.csv"', `"${sender}" "${recipient}"`);
    if (action.id === "move_sheets") query = `${action.example} toheader=3 "${sheetFile}"`;
    const rows = resultRows(await runExcelTool(request(query)));
    assert.ok(rows.length, action.example);
  }
  assert.deepEqual([file, sender, recipient, sheetFile].map(name => fs.readFileSync(name)), original);
  assert.match(await runExcelTool(request("/excel переносы")), /перенос по двум условиям/);
});

test("date conditions accept Excel date serials in both epochs and reject impossible dates", async () => {
  for (const date1904 of [false, true]) {
    const file = `data/эпоха-${date1904}.xlsx`, book = xlsx.utils.book_new();
    book.Workbook = { WBProps: { date1904 } };
    const date = Date.UTC(2027, 0, 31);
    const serial = (date - Date.UTC(date1904 ? 1904 : 1899, date1904 ? 0 : 11, date1904 ? 1 : 30)) / 86400000;
    const sheet = xlsx.utils.aoa_to_sheet([
      ["Артикул", "Магазин", "Остаток", "Годен до"], ["0001", "Т1", 8, serial], ["0001", "Т2", 0], ["0002", "Т1", 8, serial + 1]
    ]);
    sheet.D2.z = "dd.mm.yyyy";
    sheet.D4.z = "dd.mm.yyyy";
    xlsx.utils.book_append_sheet(book, sheet, "Товары");
    xlsx.writeFile(book, file);
    const command = '/excel перенос по сроку from="Т1" to="Т2" sourcecolumn="Годен до"';
    const valid = await runExcelTool(request(`${command} sourcevalue=31.01.2027 "${file}"`));
    assert.deepEqual(movement(resultRows(valid)), [["0001", "Т1", "Т2", 8]]);
    const invalid = await runExcelTool(request(`${command} sourcevalue=31.02.2027 "${file}"`));
    assert.match(invalid, /Некорректная дата/);
    assert.equal(getDocumentReply(invalid), null);
  }
});

test("movement tools audit, transform, compare and reconcile actual XLSX plans", async () => {
  const headers = ["Со склада", "На склад", "Артикул", "Количество"];
  const plan = (name, values) => fixture(name, { headers, rows: values.map(row => Object.fromEntries(row.map((value, i) => [headers[i], value]))) });
  const left = plan("план 1", [["Т1", "Т2", "0001", 7], ["Т1", "Т2", "0001", 2], ["Т3", "Т2", "0002", 5]]);
  const right = plan("план 2", [["Т1", "Т2", "0001", 4], ["Т2", "Т3", "0003", 1]]);
  const broken = plan("план с ошибками", [["Т1", "Т1", "0001", 0], ["Т1", "Т2", "0001", 2], ["Т1", "Т2", "0001", 3]]);
  const inventory = fixture("остатки плана", transferTable);
  const price = fixture("цены плана", { headers: ["Артикул", "Цена"], rows: [{ Артикул: "0001", Цена: 12.5 }] });
  const run = command => runExcelTool(request("/excel " + command));
  const chosen = resultRows(await run(`отобрать переносы from=Т1 include=0001 min=3 "${left}"`));
  assert.deepEqual(movement(chosen), [["0001", "Т1", "Т2", 7]]);
  assert.deepEqual(resultRows(await run(`проверить перенос "${broken}"`)).map(row => row["Строка данных"]), [1, 3]);
  assert.deepEqual(movement(resultRows(await run(`объединить переносы "${left}" "${right}"`)))[0], ["0001", "Т1", "Т2", 13]);
  assert.deepEqual(resultRows(await run(`сверить переносы "${left}" "${right}"`)).map(row => [row.Разница, row.Статус]), [[-5, "Изменено"], [-5, "Удалено"], [1, "Добавлено"]]);
  assert.deepEqual(movement(resultRows(await run(`развернуть перенос "${right}"`)))[0], ["0001", "Т2", "Т1", 4]);
  assert.deepEqual(movement(resultRows(await run(`заменить склад в переносе old=Т2 new=Т4 side=target "${left}"`)))[0], ["0001", "Т1", "Т4", 9]);
  assert.deepEqual(movement(resultRows(await run(`разделить перенос target=Т2 to=Т4,Т5 "${right}"`))).slice(0, 2), [["0001", "Т1", "Т4", 2], ["0001", "Т1", "Т5", 2]]);
  assert.deepEqual(movement(resultRows(await run(`скорректировать перенос factor=0.8 lot=3 cap=6 "${left}"`))), [["0001", "Т1", "Т2", 3], ["0002", "Т3", "Т2", 3]]);
  assert.equal(resultRows(await run(`итоги переноса by=target "${left}"`))[0].Количество, 14);
  assert.equal(resultRows(await run(`сальдо переноса "${left}"`)).find(row => row.Магазин === "Т1").Изменение, -9);
  assert.equal(resultRows(await run(`остатки после переноса "${left}" "${inventory}"`)).find(row => row.Магазин === "Т1")["Остаток после"], 3);
  const priced = resultRows(await run(`стоимость переноса "${left}" "${price}"`));
  assert.equal(priced[0].Стоимость, 87.5);
  assert.equal(priced[2].Статус, "Цена не найдена");
  for (const [command, sheets] of [["сборка переноса", 2], ["приёмка переноса", 1], ["листы маршрутов", 2]]) {
    const document = getDocumentReply(await run(`${command} "${left}"`));
    assert.equal(xlsx.readFile(document.filePath).SheetNames.length, sheets);
  }
  for (const action of MOVEMENT_ACTIONS) assert.ok(hasTableOperation(action.example), action.id);
});

test("natural transfer drafts infer sheets and headers, run no export until applied and pin inputs", async t => {
  const report = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(report, xlsx.utils.aoa_to_sheet([["Служебный лист"]]), "Описание");
  xlsx.utils.book_append_sheet(report, xlsx.utils.aoa_to_sheet([["Складской отчёт"], [], ["Артикул", "Магазин", "Остаток", "Продажи"], ["0001", "Т1", 12, 0], ["0001", "Т2", 1, 5]]), "Остатки.xlsx");
  const file = "data/черновик.xlsx";
  fs.mkdirSync("data", { recursive: true });
  xlsx.writeFile(report, file);
  const step = { op: "transfer", from: ["Т1"], to: ["Т2"], target: 6, reserve: 2, where: [{ column: "Продажи", operator: "num=", value: 0 }] };
  let response = { inputs: [{ file: 1, sheet: "Остатки.xlsx", header: 3 }], steps: [step] };
  process.env.OPENROUTER_API_KEY = "test";
  process.env.MODEL_EXCEL = "spreadsheet-planner";
  const call = t.mock.method(globalThis, "fetch", async (_url, options) => {
    const sent = JSON.parse(options.body);
    assert.equal(sent.model, "spreadsheet-planner");
    const metadata = JSON.parse(sent.messages.at(-1).content);
    assert.deepEqual(metadata.files[0].sheets[1].headers, [{ row: 3, columns: ["Артикул", "Магазин", "Остаток", "Продажи"] }]);
    assert.ok(!JSON.stringify(metadata.files).includes("0001"));
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(response) } }] }) };
  });
  t.after(() => { delete process.env.OPENROUTER_API_KEY; delete process.env.MODEL_EXCEL; });
  const query = `/excel план переноса Перенеси из Т1 в Т2 товары без продаж "${file}"`;
  const before = fs.readdirSync("exports").length;
  const draft = await runExcelTool(request(query));
  assert.match(draft, /Проверил черновик[^]*Откуда Т1 → куда Т2[^]*0001 · 5/);
  assert.equal(fs.readdirSync("exports").length, before);
  const command = draft.split("\n").at(-1);
  assert.deepEqual(movement(resultRows(await runExcelTool(request(command)))), [["0001", "Т1", "Т2", 5]]);
  assert.equal(call.mock.callCount(), 1);
  response = { error: "До какого остатка пополнять Т2?" };
  assert.match(await runExcelTool(request(query)), /^Нужно уточнение.*пополнять Т2/);
  response = { inputs: [{ file: 2, sheet: "Невыбранный лист" }], steps: [step] };
  assert.match(await runExcelTool(request(query)), /только номера переданных файлов/);
  response = { steps: [{ ...step, to: "Т999" }], sheet: "Остатки.xlsx", header: 3 };
  assert.match(await runExcelTool(request(query)), /Т999.*отсутствует/);
  fs.appendFileSync(file, Buffer.from([0]));
  assert.match(await runExcelTool(request(command)), /Файл изменился после проверки/);
  assert.equal(fs.readdirSync("exports").length, before + 1);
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

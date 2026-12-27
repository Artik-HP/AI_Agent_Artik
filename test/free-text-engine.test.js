import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import xlsx from "xlsx";
import Agent, { continuesTableTask, looksLikeTableTask } from "../src/agent.js";
import * as memory from "../src/memory.js";
import { askModel } from "../src/model.js";
import { applyEditPlan } from "../src/tools/excel/editor.js";
import { applyTableStep } from "../src/tools/excel/tableOperations.js";
import { parseTablePhrase } from "../src/tools/excel/tablePhrase.js";
import { isTransferPhrase, parseTransferPhrase } from "../src/tools/excel/transferPhrase.js";
import { getDocumentReply } from "../src/utils/replyFiles.js";

const STOCK = [
  ["Артикул", "Магазин", "Остаток", "Продажи", "Цена"],
  ["0001", "Т1", 12, 0, 100], ["0001", "Т2", 1, 6, 100], ["0001", "Т3", 4, 2, 100],
  ["SO2", "Т1", 9, 3, 50], ["SO2", "Т2", 0, 4, 50], ["SO2", "Т3", 1, 5, 50]
];
/** Выгрузка 1С: пустой заголовок названия и строки-склады над товарами. */
const REPORT = [
  ["Місце зберігання", "", "Начало", "Приход", "Расход", "Отчет о розничных продажах", "Продажа покупателю", "Конец"],
  ["Номенклатура.Артикул", "Номенклатура"],
  ["Toppers 01 Lviv", "", 20, 0, 2, 2, 0, 18],
  ["0001", "Гель", 12, "", "", "", "", 12],
  ["SO2", "Крем", 6, 0, 2, 2, 0, 4],
  ["SO2", "Крем", 2, 0, 0, 0, 0, 2],
  ["SO3", "Пересорт", 0, 0, 1, 1, 0, -1],
  ["Toppers 02 Lviv", "", 3, 0, 5, 5, 0, 1],
  ["0001", "Гель", 3, 0, 2, 2, 0, 1],
  ["SO2", "Крем", 3, 0, 3, 3, 0, ""]
];

function book(name, rows) {
  fs.mkdirSync("data", { recursive: true });
  const file = `data/${name}.xlsx`, workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet(rows), "TDSheet");
  xlsx.writeFile(workbook, file);
  return file;
}
function rowsOf(reply) {
  const document = getDocumentReply(reply);
  assert.ok(document, reply);
  const workbook = xlsx.readFile(document.filePath);
  return xlsx.utils.sheet_to_json(workbook.Sheets[workbook.SheetNames[0]], { defval: "" });
}
const moves = reply => rowsOf(reply).map(row => [row.Артикул, row["Со склада"], row["На склад"], row.Количество]);

async function chat(id, ...files) {
  for (const file of files) await memory.save(`Excel файл загружен: ${file}`, id);
  return new Agent(id);
}
/** Подменяет модель очередью ответов и возвращает отправленные запросы. */
function mockModel(t, ...answers) {
  const sent = [];
  process.env.OPENROUTER_API_KEY = "test";
  process.env.MODEL_DEFAULT = "test";
  t.mock.method(globalThis, "fetch", async (_url, options) => {
    sent.push(JSON.parse(options.body).messages);
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    return { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: JSON.stringify(answer) } }] }) };
  });
  t.after(() => { delete process.env.OPENROUTER_API_KEY; delete process.env.MODEL_DEFAULT; });
  return sent;
}

test("phrase parser understands every word or refuses", () => {
  assert.deepEqual(parseTransferPhrase("Перенеси из т1 в Toppers 2 товары без продаж, оставь 2 шт, пополни до 8."), {
    op: "transfer", reserve: 2, target: 8, where: [{ column: "Продажи", operator: "num=", value: 0 }], from: ["Т1"], to: ["Т2"]
  });
  assert.deepEqual(parseTransferPhrase("отвези со всех магазинов на Т5 кроме Т2 где остаток > 3"), {
    op: "transfer", where: [{ column: "Остаток", operator: ">", value: 3 }], from: "*", skip: ["Т2"], to: ["Т5"]
  });
  assert.deepEqual(parseTransferPhrase("перекинь с Т1 на Т2 и Т3 5 шт SO3206"), {
    op: "transfer", from: ["Т1"], to: ["Т2", "Т3"], qty: 5, include: ["SO3206"]
  });
  assert.deepEqual(parseTransferPhrase("перенеси с Т1 на Т2 артикулы 0001, 0002 упаковками по 6"), {
    op: "transfer", lot: 6, from: ["Т1"], to: ["Т2"], include: ["0001", "0002"]
  });
  for (const phrase of [
    "перенеси с Т1 на Т2 только с коротким сроком",
    "перенеси с Т1 на Т2 не трогая новинки",
    "перенеси с Т1 на Т2 5 шт A1, B2",
    "перенеси с Т1 на Т2 оставь 2, оставь 5",
    "перенеси всё на Т2",
    "расскажи про Т1 и Т2"
  ]) assert.equal(parseTransferPhrase(phrase), null, phrase);
  assert.equal(isTransferPhrase("отправь мне прогноз погоды"), false);
});

test("without AI a phrase still becomes a checked draft, and «да» creates the file", async () => {
  const agent = await chat("offline", book("offline", STOCK));
  const draft = await agent.process("Перенеси с т1 на т2 товары без продаж, оставь 2, пополни до 8");
  assert.match(draft, /встроенный движок[^]*Откуда Т1 → куда Т2[^]*Ответь «да»/);
  assert.deepEqual(moves(await agent.process("Да, создавай")), [["0001", "Т1", "Т2", 7]]);
  assert.equal(agent.excelDraft, null);
  assert.match(await agent.process("Перенеси с Т1 на Т2 товары с коротким сроком, оставь 2"), /OPENROUTER_API_KEY[^]*Без AI понимаю/);
});

test("conditions unknown to the old criteria command are not silently dropped", async () => {
  const agent = await chat("criteria", book("criteria", STOCK));
  assert.match(await agent.process("перенеси с Т1 на Т2 где остаток>3 оставь 5 шт"), /резерв 5/);
  assert.deepEqual(moves(await agent.process("да")), [["0001", "Т1", "Т2", 7], ["SO2", "Т1", "Т2", 4]]);
});

test("cancel, unrelated messages and refinements of a draft", async t => {
  const step = { op: "transfer", from: ["Т1"], to: ["Т2"], target: 8 };
  const sent = mockModel(t, { steps: [step] }, { steps: [{ ...step, reserve: 5 }] });
  const agent = await chat("refine", book("refine", STOCK));
  await agent.process("перенеси с Т1 на Т2 и пополни до 8 шт");
  assert.equal(await agent.answerDraft("не понимаю промисы", "не понимаю промисы"), null);
  assert.equal(await agent.answerDraft("поменяй артикул A1 на B1 в таблице", "поменяй артикул a1 на b1 в таблице"), null);
  assert.match(await agent.process("теперь оставь 5 штук"), /резерв 5/);
  assert.match(JSON.parse(sent[1][1].content).instruction, /пополни до 8 шт\nУточнение: теперь оставь 5 штук/);
  assert.match(await agent.process("отмена"), /отменён/);
  assert.equal(agent.excelDraft, null);
});

test("a clarifying question is answered by the next message and does not capture other topics", async t => {
  const sent = mockModel(t, { error: "До какого остатка пополнять?" }, { steps: [{ op: "transfer", from: "Т1", to: "Т2", target: 4 }] });
  const agent = await chat("question", book("question", STOCK));
  assert.match(await agent.process("перенеси с Т1 на Т2 артикул SO2"), /^Нужно уточнение/);
  assert.equal(await agent.answerDraft("какая погода?", "какая погода?"), null);
  assert.equal(agent.excelDraft, null);
  agent.excelDraft = { task: "перенеси с Т1 на Т2", command: null, kind: "план переноса" };
  assert.match(await agent.process("до 4"), /Проверил черновик/);
  assert.match(JSON.parse(sent.at(-1)[1].content).instruction, /Уточнение: до 4$/);
});

test("invalid AI plans are returned for repair without leaking table rows", async t => {
  const sent = mockModel(t,
    { steps: [{ op: "sort", column: "Стоимость" }] },
    { steps: [{ op: "calculate", name: "Стоимость", left: "Остаток", operator: "*", right: "Цена" }, { op: "sort", column: "Стоимость", type: "number", order: "desc", limit: 1 }] }
  );
  const agent = await chat("repair", book("repair", STOCK));
  const rows = rowsOf(await agent.process("посчитай стоимость остатка и покажи самый дорогой товар"));
  assert.deepEqual(rows.map(row => [row.Артикул, row.Стоимость]), [["0001", 1200]]);
  assert.equal(sent.length, 2);
  assert.match(sent[1].at(-1).content, /Колонка «Стоимость» отсутствует/);
  assert.ok(!JSON.stringify(sent).includes("0001"));
});

test("1C reports work with free text, inspections and transfers", async t => {
  const sent = mockModel(t, { steps: [{ op: "group", columns: "Магазин", value: ["Остаток", "Продажи"] }] });
  const agent = await chat("report", book("report", REPORT));
  assert.match(await agent.process("/excel колонки"), /1\. "Магазин"\n2\. "Артикул"\n3\. "Название"\n4\. "Остаток"\n5\. "Продажи"/);
  const totals = rowsOf(await agent.process("посчитай остатки и продажи по магазинам"));
  assert.deepEqual(totals.map(row => [row.Магазин, row.Остаток, row.Продажи]), [["Т1", 17, 3], ["Т2", 1, 5]]);
  const file = JSON.parse(sent[0][1].content).files[0];
  assert.equal(file.sheets[0].kind, "report");
  assert.ok(!JSON.stringify(sent).includes("Toppers 01 Lviv"));
  // Две строки SO2 в Т1 складываются, пустые продажи считаются нулём, минус не возим.
  const plan = 'from="Toppers 1" to=т2 target=5';
  assert.deepEqual(moves(await agent.process(`/excel гибкий перенос ${plan}`)), [["0001", "Т1", "Т2", 4], ["SO2", "Т1", "Т2", 5]]);
  assert.deepEqual(moves(await agent.process(`/excel перенос без продаж sourcecolumn="Продажи" ${plan}`)), [["0001", "Т1", "Т2", 4]]);
});

test("stores from several uploads are joined and an older copy of a store is skipped", async t => {
  const old = book("old", REPORT);
  const fresh = book("fresh", [REPORT[0], REPORT[1], ["Toppers 01 Lviv", "", 9, 0, 0, 0, 0, 9], ["0001", "Гель", 9, 0, 0, 0, 0, 9]]);
  const past = new Date(Date.now() - 86_400_000);
  fs.utimesSync(old, past, past);
  mockModel(t, { inputs: [{ file: 1 }, { file: 2 }], steps: [{ op: "append" }, { op: "transfer", from: "Т1", to: "Т2", details: "yes" }] });
  const agent = await chat("several", old, fresh);
  assert.match(await agent.process("перенеси с Т1 на Т2 артикул 0001"), /Т1: есть в более свежей выгрузке/);
  assert.deepEqual(moves(await agent.process("да")), [["0001", "Т1", "Т2", 9]]);
});

test("plan commands and «этот план» continue with the last result", async () => {
  const agent = await chat("continue", book("continue", STOCK));
  await agent.process("/excel гибкий перенос from=Т1 to=Т2,Т3 target=6 reserve=2");
  assert.equal(rowsOf(await agent.process("/excel итоги переноса by=source"))[0].Количество, 14);
  assert.match(agent.addLastResult("раздели этот план по складам", []), /exports\/table-/);
  const upload = book("later", STOCK), later = new Date(Date.now() + 60_000);
  fs.utimesSync(upload, later, later);
  assert.equal(agent.addLastResult("/excel итоги переноса", [`Excel файл загружен: ${upload}`]), "/excel итоги переноса");
});

test("plans with the bot's own «Кол-во» column are accepted", async () => {
  const file = book("own-plan", [["Со склада", "На склад", "Артикул", "Кол-во"], ["Т1", "Т2", "0001", 3]]);
  const agent = new Agent("own-plan");
  assert.equal(rowsOf(await agent.process(`/excel итоги переноса by=target "${file}"`))[0].Количество, 3);
  assert.equal(rowsOf(await agent.process(`/excel отобрать переносы from=t1 "${file}"`)).length, 1);
});

test("transfers from and to all stores honour skip and explain empty plans", async () => {
  const agent = await chat("all", book("all", STOCK));
  assert.deepEqual(new Set(moves(await agent.process("/excel гибкий перенос from=* to=Т2 skip=Т3")).map(row => row[1])), new Set(["Т1"]));
  assert.match(await agent.process("/excel гибкий перенос from=* to=*"), /конкретный магазин/);
  assert.match(await agent.process("/excel гибкий перенос from=Т1 to=Т2 target=1 include=0001"), /уже заполнены до нормы/);
  assert.match(await agent.process("/excel гибкий перенос from=Т1 to=Т2 include=NOPE"), /Артикулов нет в таблице: NOPE/);
  assert.equal(moves(await agent.process("/excel гибкий перенос from=Т1 to=Т2 include=so2")).length, 1);
});

test("extended table steps keep old defaults", () => {
  const table = { headers: ["Артикул", "Цена", "Склад"], rows: [{ Артикул: "A-1", Цена: 1.005, Склад: "Т1" }, { Артикул: "A-2", Цена: 20, Склад: "Т2" }] };
  const apply = step => applyTableStep(structuredClone(table), step);
  assert.deepEqual(apply({ op: "calculate", name: "Цена", left: "Цена", operator: "*", right: 1.1, round: 2, overwrite: "yes", where: [{ column: "Магазин", value: "t2" }] }).rows.map(row => row.Цена), [1.005, 22]);
  assert.throws(() => apply({ op: "calculate", name: "Цена", left: "Цена", operator: "*", right: 2 }), /уже существует/);
  assert.equal(apply({ op: "calculate", name: "X", left: "Цена", operator: "*", right: 1, round: 2 }).rows[0].X, 1.01);
  assert.deepEqual(apply({ op: "select", columns: "Склад", mode: "drop" }).headers, ["Артикул", "Цена"]);
  assert.equal(apply({ op: "replace", column: "Артикул", from: "A-", to: "$&", mode: "contains" }).rows[0].Артикул, "$&1");
  assert.equal(apply({ op: "replace", column: "Артикул", from: "A-", to: "B" }).rows[0].Артикул, "A-1");
  assert.throws(() => apply({ op: "sort", column: "Цена", limit: 0 }), /limit/);
});

test("cell edits keep numbers numeric, change by amount and never guess text", async () => {
  const file = book("edit", STOCK);
  const edit = { file, matchColumn: "Артикул", setColumn: "Цена" };
  const read = () => { const workbook = xlsx.readFile(file); return xlsx.utils.sheet_to_json(workbook.Sheets.TDSheet); };
  await applyEditPlan([{ ...edit, matchValue: "0001", setValue: "120" }]);
  assert.strictEqual(read()[0].Цена, 120);
  await applyEditPlan([{ ...edit, matchValue: "so2", setValue: 1.1, mode: "multiply" }]);
  assert.strictEqual(read()[3].Цена, 55);
  const bad = await applyEditPlan([{ ...edit, setColumn: "Магазин", matchValue: "0001", setValue: 5, mode: "add" }]);
  assert.match(bad.skipped[0].reason, /нужны числа/);
  assert.equal(read()[0].Магазин, "Т1");
});

test("a question with a condition filters rows instead of planning a transfer", async t => {
  mockModel(t, { steps: [{ op: "filter", column: "Остаток", operator: "<", value: 3 }] });
  const agent = await chat("filter", book("filter-question", STOCK));
  assert.equal(rowsOf(await agent.process("какие товары заканчиваются, остаток меньше 3")).length, 3);
});

test("table wording is routed only for table tasks", () => {
  for (const phrase of ["топ 5 товаров по продажам", "сколько всего остатков", "какие товары заканчиваются, остаток меньше 3", "отсортируй товары по цене", "удали дубли по артикулу", "теперь посчитай остатки по магазинам", "объедини таблицы"]) assert.ok(looksLikeTableTask(phrase), phrase);
  for (const phrase of ["какой магазин лучше", "топ 5 фильмов", "сколько весит товар", "отсортируй массив строк", "напиши функцию для таблицы", "как посчитать остаток от деления", "сделай сайт магазина на html", "расскажи про магазин"]) assert.equal(looksLikeTableTask(phrase), false, phrase);
});

test("temporary model failures are retried once", async t => {
  process.env.OPENROUTER_API_KEY = "test";
  t.after(() => { delete process.env.OPENROUTER_API_KEY; });
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => ++calls === 1
    ? { ok: false, status: 429, json: async () => ({ error: { message: "busy" } }) }
    : { ok: true, status: 200, json: async () => ({ choices: [{ message: { content: "ок" } }] }) });
  assert.equal(await askModel([], "test"), "ок");
  assert.equal(calls, 2);
});

test("table phrases are parsed locally only when every word is understood", () => {
  const table = { headers: ["Артикул", "Магазин", "Остаток", "Продажи", "Цена", "Бренд"], numeric: new Set(["Остаток", "Продажи", "Цена"]) };
  const parse = phrase => parseTablePhrase(phrase, table);
  assert.deepEqual(parse("посчитай продажи по магазинам и покажи топ 3"), [
    { op: "group", value: ["Продажи"], columns: ["Магазин"], agg: "sum" },
    { op: "sort", column: "Продажи", type: "number", order: "desc", limit: 3 }
  ]);
  assert.deepEqual(parse("какие товары заканчиваются, остаток меньше 3"), [{ op: "filter", where: [{ column: "Остаток", operator: "<", value: 3 }] }]);
  // Условие изменения не должно выбрасывать остальные строки.
  assert.deepEqual(parse("снизь цену на 5,5% где остаток не меньше 10"), [{
    op: "calculate", name: "Цена", left: "Цена", operator: "*", right: 0.945, round: 2, overwrite: "yes",
    where: [{ column: "Остаток", operator: ">=", value: 10 }]
  }]);
  for (const phrase of [
    "удали строки где остаток меньше 3", "отсортируй по цене кроме т1", "посчитай остатки по магазинам без т1",
    "остаток больше 3 или продажи меньше 2", "покажи новинки где остаток больше 3", "покажи остатки", "по убыванию",
    "посчитай остатки и продажи по магазинам и покажи топ 3", "посчитай бренды по магазинам"
  ]) assert.equal(parse(phrase), null, phrase);
});

test("without AI ordinary table tasks answer in the chat and can be continued", async () => {
  const agent = await chat("local", book("local", STOCK));
  const totals = await agent.process("посчитай остатки по магазинам");
  assert.match(totals, /встроенный движок[^]*1\. Т1 · 21\n2\. Т2 · 1\n3\. Т3 · 5[^]*сумма · Остаток · по Магазин/);
  const sorted = await agent.process("теперь отсортируй по остатку по убыванию");
  assert.deepEqual(rowsOf(sorted).map(row => row.Остаток), [21, 5, 1]);
  assert.match(sorted, /Источники\nexports\//);
  // Колонки «Продажи» в прошлом итоге нет — берётся исходный файл.
  assert.deepEqual(rowsOf(await agent.process("теперь посчитай продажи по магазинам")).map(row => row.Продажи), [3, 10, 7]);
  assert.match(await agent.process("сколько всего остатков в таблице"), /Ответ\nОстаток: 27/);
  assert.match(await agent.process("отсортируй товары по важности"), /Без AI понимаю/);
});

test("the model gets the previous task and result headers, but not rows", async t => {
  const sent = mockModel(t,
    { steps: [{ op: "group", columns: "Магазин", value: "Остаток" }] },
    { inputs: [{ file: 2 }], steps: [{ op: "sort", column: "Итог", type: "number", order: "desc", limit: 1 }] }
  );
  const agent = await chat("previous", book("previous", STOCK));
  await agent.process("посчитай остатки по магазинам");
  assert.match(await agent.process("а теперь только топ 1"), /Магазин: Т1\nИтог: 21/);
  const request = JSON.parse(sent[1][1].content);
  assert.equal(request.previousTask, "посчитай остатки по магазинам");
  assert.deepEqual(request.files.map(file => Boolean(file.previousResult)), [false, true]);
  assert.ok(!JSON.stringify(sent).includes("SO2"));
});

test("AI plans find values in another case, explain misses and survive blanks", async t => {
  const rows = [["Артикул", "Бренд", "Остаток", "Продажи"], ["A1", "PJUR", 10, 0], ["A2", "Pjur", 6, 2], ["A3", "Durex", 4, ""]];
  const sent = mockModel(t,
    { steps: [{ op: "filter", column: "Бренд", value: "pjur" }] },
    { steps: [{ op: "filter", column: "Бренд", value: "дюрекс" }] },
    { steps: [{ op: "filter", column: "Бренд", value: "durexx" }] },
    { steps: [{ op: "calculate", name: "Запас", left: "Остаток", operator: "/", right: "Продажи" }] },
    { steps: [{ op: "group", value: "Продажи" }] }
  );
  const agent = await chat("values", book("values", rows));
  const ask = async phrase => { agent.lastExcelFile = null; return agent.process("/excel инструкция " + phrase); };
  assert.equal(rowsOf(await ask("покажи бренд pjur")).length, 2);
  assert.match(await ask("покажи бренд дюрекс"), /нет значения «дюрекс»\.\n[^]*не подошла ни одна строка/);
  assert.match(await ask("покажи бренд durexx"), /Похожие: Durex/);
  const ratio = await ask("раздели остаток на продажи");
  assert.deepEqual(rowsOf(ratio).map(row => row.Запас), ["", 3, ""]);
  assert.match(ratio, /Строк без расчёта[^\n]*: 2\./);
  assert.match(await ask("сколько всего продаж"), /Пустые ячейки не учтены в расчёте: 1\.[^]*Итог: 2/);
  assert.ok(!JSON.stringify(sent).includes("PJUR"));
});

test("ready-made commands keep strict blanks and exact values", () => {
  const table = { headers: ["Бренд", "Остаток"], rows: [{ Бренд: "PJUR", Остаток: "" }, { Бренд: "PJUR", Остаток: 2 }] };
  assert.throws(() => applyTableStep(table, { op: "group", columns: "Бренд", value: "Остаток" }), /Ожидалось число/);
  assert.throws(() => applyTableStep(table, { op: "calculate", name: "X", left: 1, operator: "/", right: "Остаток" }), /Ожидалось число/);
  assert.equal(applyTableStep(table, { op: "filter", column: "Бренд", value: "pjur" }).rows.length, 0);
  assert.deepEqual(applyTableStep(table, { op: "group", value: "Бренд", agg: "unique" }).rows, [{ Итог: 1 }]);
  assert.deepEqual(applyTableStep({ headers: ["A"], rows: [] }, { op: "group", agg: "count" }).rows, [{ Итог: 0 }]);
});

test("continuations capture only table wording", () => {
  for (const phrase of ["теперь по убыванию", "теперь оставь только самый дорогой", "а теперь топ 3", "из них только т1 и магазин т2", "ещё удали дубли"]) assert.ok(continuesTableTask(phrase), phrase);
  for (const phrase of ["теперь расскажи про магазин", "теперь посчитай 2+2", "ещё одну картинку", "по убыванию", "теперь напиши код сортировки товаров"]) assert.equal(continuesTableTask(phrase), false, phrase);
});

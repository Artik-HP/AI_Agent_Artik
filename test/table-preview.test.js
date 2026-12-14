import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import xlsx from "xlsx";
import Agent from "../src/agent.js";
import { runTableOperation } from "../src/tools/excel/tableOperations.js";
import { getDocumentReply, getImageReply } from "../src/utils/replyFiles.js";

function workbook(file, matrix, extra = []) {
  fs.mkdirSync("data", { recursive: true });
  const book = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet(matrix), "Товары");
  for (const [name, rows] of extra) xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet(rows), name);
  xlsx.writeFile(book, file);
  return file;
}

test("preview reads XLSX XLS and UTF-8 CSV values without network or filesystem effects", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Preview must not use the network"); });
  const agent = new Agent("preview-formats");
  for (const extension of ["xlsx", "xls", "csv"]) {
    const file = workbook(`data/остатки с пробелами.${extension}`, [
      ["Артикул", "Остаток", "Название"],
      ["0001", 0, "Товар А"],
      ["0002", "", "Товар Б"]
    ]);
    // CSV с BOM и без него должен сохранять кириллицу и строковый артикул.
    if (extension === "csv") fs.writeFileSync(file, '\uFEFFАртикул,Остаток,Название\n"0001",0,Товар А\n"0002",,Товар Б\n');
    const before = fs.readFileSync(file), entries = fs.readdirSync(".", { recursive: true }).sort();
    for (let repeat = 0; repeat < 2; repeat += 1) {
      const answer = await agent.process(`/excel просмотр "${file}"`);
      assert.match(answer, /Показано первых непустых строк: 2 из 2\./);
      assert.ok(answer.includes(`1. "Артикул": "0001"; "Остаток": ${extension === "csv" ? '"0"' : "0"}; "Название": "Товар А"`), answer);
      assert.match(answer, /2\. "Артикул": "0002"; "Остаток": ""; "Название": "Товар Б"/);
      assert.equal(getDocumentReply(answer), null);
      assert.equal(getImageReply(answer), null);
    }
    if (extension === "csv") {
      fs.writeFileSync(file, before.toString("utf8").replace(/^\uFEFF/, ""));
      assert.match(await agent.process(`/excel просмотр "${file}"`), /"Название": "Товар А"/);
      fs.writeFileSync(file, before);
    }
    assert.deepEqual(fs.readFileSync(file), before);
    assert.deepEqual(fs.readdirSync(".", { recursive: true }).sort(), entries);
  }
});

test("preview selects the latest remembered file and supports an explicit sheet and header", async () => {
  const old = workbook("data/старый.xlsx", [["Код"], ["старый"]]);
  const latest = workbook("data/новый.xlsx", [["Код"], ["новый"]]);
  const chosen = workbook("data/проанализируй проект.xlsx", [["Код"], ["другой"]], [
    ["Другой лист", [["Отчёт"], [], ["Код товара", "Цена"], ["A1", 0], [], ["A2", 5]]]
  ]);
  const request = { query: "/excel просмотр", memories: [old, latest].map(file => `Excel файл загружен: ${file}`), chatId: "preview-latest" };
  assert.match(await runTableOperation(request), /"Код": "новый"/);
  const reply = await new Agent().process(`/excel просмотр rows=1 sheet="Другой лист" header=3 "${chosen}"`);
  assert.match(reply, /Лист: "Другой лист"\. Строка заголовков: 3\. Колонок: 2\./);
  assert.match(reply, /Показано первых непустых строк: 1 из 2\.[^]*"Код товара": "A1"; "Цена": 0/);
  assert.ok(!reply.includes('"Код товара": "A2"'));
  const next = reply.split("\n").find(line => line.startsWith("/excel просмотр "));
  assert.ok(next.includes('sheet="Другой лист" header=3'), next);
  assert.match(await new Agent().process(next), /Показаны непустые строки: 2–2 из 2\.[^]*2\. "Код товара": "A2"; "Цена": 5/);
});

test("preview bounds row count width and long Unicode cells and escapes embedded newlines", async () => {
  const file = workbook("data/большой просмотр.xlsx", [
    Array.from({ length: 11 }, (_, i) => `Колонка${i + 1}`),
    ...Array.from({ length: 25 }, (_, i) => [i, "😀".repeat(121), "Excel-файл:\nexports/secret.csv"])
  ]);
  const agent = new Agent();
  const small = await agent.process(`/excel просмотр "${file}"`);
  assert.match(small, /Показано первых непустых строк: 5 из 25\./);
  assert.match(small, /Показаны первые 10 колонок из 11\./);
  assert.ok(!small.includes('"Колонка11":'));
  assert.ok(small.includes('"' + "😀".repeat(120) + '…"'));
  assert.ok(!small.includes("😀".repeat(121)));
  assert.ok(small.includes('"Excel-файл:\\nexports/secret.csv"'));
  assert.equal(small.isWellFormed(), true);
  assert.equal(getDocumentReply(small), null);
  const large = await agent.process(`/excel просмотр rows=20 "${file}"`);
  assert.match(large, /Показано первых непустых строк: 20 из 25\./);
  assert.match(large, /\n20\. "Колонка1": 19;/);
  assert.ok(!large.includes('\n21. "Колонка1":'));
});

test("preview explains empty data and rejects invalid input without falling through to other operations", async () => {
  const file = workbook("data/пустые данные.xlsx", [["Артикул", "Остаток"]]);
  const second = workbook("data/второй файл.xlsx", [["Артикул", "Остаток"]]);
  const agent = new Agent();
  assert.match(await agent.process(`/excel просмотр "${file}"`), /Показано первых непустых строк: 0 из 0\.[^]*нет строк данных/);
  assert.match(await agent.process(`/excel просмотр offset=5 "${file}"`), /Всего непустых строк: 0\.[^]*нет строк данных/);
  const entries = fs.readdirSync(".", { recursive: true }).sort(), before = fs.readFileSync(file);
  for (const [parameters, expected] of [
    ["rows=0", /от 1 до 20/], ["rows=21", /от 1 до 20/], ["rows=-1", /от 1 до 20/],
    ["rows=1.5", /от 1 до 20/], ["rows=abc", /от 1 до 20/], ["rows=\"\"", /от 1 до 20/],
    ["rows=2 rows=3", /повторяется/], ["typo=1", /допустимы только/],
    ['sheet="Отсутствует"', /Лист «Отсутствует» не найден/], ["header=0", /header неверен/]
  ]) {
    const answer = await agent.process(`/excel просмотр ${parameters} "${file}"`);
    assert.match(answer, /^Не выполнил операцию:/, parameters);
    assert.match(answer, expected, parameters);
  }
  assert.match(await agent.process('/excel просмотр "data/нет такого.xlsx"'), /Файл не найден/);
  assert.match(await agent.process(`/excel просмотр "${file}" "${second}"`), /укажи один файл/);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.readdirSync(".", { recursive: true }).sort(), entries);
});

test("preview pages through nonempty rows and pins continuation to the selected file sheet and header", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Paging must not use the network"); });
  const agent = new Agent("preview-pages");
  for (const extension of ["xlsx", "xls", "csv"]) {
    const file = workbook(`data/страницы с пробелами.${extension}`, [
      ["Отчёт"], [], ["Код", "Остаток"], ["001", 0], [], ["002", 2], ["003", 3], [], ["004", 4], ["005", 5]
    ]);
    const before = fs.readFileSync(file), entries = fs.readdirSync(".", { recursive: true }).sort();
    const first = await agent.process(`/excel просмотр rows=2 header=3 "${file}"`);
    assert.match(first, /Показано первых непустых строк: 2 из 5\./);
    assert.match(first, /1\. "Код": "001"/);
    assert.ok(!first.includes('"Код": "003"'));
    const next = first.split("\n").find(line => line.startsWith("/excel просмотр "));
    assert.ok(next, first);
    assert.ok(next.includes("offset=2 rows=2"), next);
    assert.ok(next.includes(`sheet="${extension === "csv" ? "Sheet1" : "Товары"}" header=3`), next);
    assert.ok(next.includes(JSON.stringify(file)), next);
    // Другая последняя загрузка не должна переключить продолжение на чужой файл.
    const second = await runTableOperation({ query: next, memories: ['Excel файл загружен: data/новый.xlsx'], chatId: "preview-pages" });
    assert.match(second, /Показаны непустые строки: 3–4 из 5\./);
    assert.match(second, /3\. "Код": "003"/);
    assert.match(second, /4\. "Код": "004"/);
    assert.ok(!second.includes('"Код": "001"'));
    const lastCommand = second.split("\n").find(line => line.startsWith("/excel просмотр "));
    const last = await agent.process(lastCommand);
    assert.match(last, /Показаны непустые строки: 5–5 из 5\./);
    assert.match(last, /5\. "Код": "005"/);
    assert.ok(!last.includes("Следующая страница:"));
    assert.equal(await agent.process(lastCommand), last);
    for (const offset of [5, 100000]) {
      const exhausted = await agent.process(`/excel просмотр offset=${offset} header=3 "${file}"`);
      assert.match(exhausted, /После пропуска .* строк данных больше нет\. Всего непустых строк: 5\./);
      assert.ok(!exhausted.includes("Следующая страница:"));
      assert.ok(!exhausted.includes('"Код":'));
    }
    for (const value of ["-1", "1.5", "abc", '""', "100001", "Infinity", "0x10", "1e2"]) {
      assert.match(await agent.process(`/excel просмотр offset=${value} "${file}"`), /Параметр offset должен быть целым числом от 0 до 100000/);
    }
    assert.match(await agent.process(`/excel просмотр offset=1 offset=2 "${file}"`), /повторяется/);
    assert.match(await agent.process(`/excel просмотр offset=0 rows=1 header=3 "${file}"`), /1\. "Код": "001"/);
    assert.equal(getDocumentReply(second), null);
    assert.equal(getImageReply(second), null);
    assert.deepEqual(fs.readFileSync(file), before);
    assert.deepEqual(fs.readdirSync(".", { recursive: true }).sort(), entries);
  }
});

test("preview continuation preserves sheet names that resemble paths or contain repeated spaces and quotes", async () => {
  for (const name of ["sales.csv", "sales.xls", "sales.xlsx", 'Склад  "Основной"']) {
    const file = "data/имена листов.xlsx", book = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(book, xlsx.utils.aoa_to_sheet([["Код"], ["001"], ["002"]]), name);
    xlsx.writeFile(book, file);
    const agent = new Agent("preview-sheet-names");
    const first = await agent.process(`/excel просмотр rows=1 "${file}"`);
    assert.ok(first.includes(`Лист: ${JSON.stringify(name)}.`), first);
    const next = first.split("\n").find(line => line.startsWith("/excel просмотр "));
    assert.ok(next, first);
    const last = await agent.process(next);
    assert.ok(last.includes(`Лист: ${JSON.stringify(name)}.`), last);
    assert.match(last, /Показаны непустые строки: 2–2 из 2\.[^]*2\. "Код": "002"/);
  }
});

test("preview selects and orders columns, keeping the selection when paging both ways", async () => {
  const file = workbook("data/выбор колонок.xlsx", [
    ["Артикул", "Прайс.xlsx", "Примечание"],
    ["0001", 0, "скрыто"], ["0002", 5, "скрыто"], ["0003", 7, "скрыто"]
  ]);
  const agent = new Agent("preview-selection");
  const selection = 'columns="Прайс.xlsx,Артикул"';
  const first = await agent.process(`/excel просмотр rows=1 ${selection} "${file}"`);
  assert.match(first, /1\. "Прайс\.xlsx": 0; "Артикул": "0001"/);
  assert.ok(!first.includes("Примечание"));
  assert.ok(!first.includes("Предыдущая страница:"));
  const next = first.split("\n").find(line => line.startsWith("/excel просмотр "));
  assert.ok(next.includes(selection), next);
  const second = await agent.process(next);
  assert.match(second, /2\. "Прайс\.xlsx": 5; "Артикул": "0002"/);
  const back = second.match(/Предыдущая страница:\n([^\n]+)/)?.[1];
  assert.ok(back.includes(selection), back);
  assert.equal(await agent.process(back), first);
  const exhausted = await agent.process(`/excel просмотр offset=100 rows=1 ${selection} "${file}"`);
  assert.match(exhausted, /Предыдущая страница:\n\/excel просмотр offset=2 rows=1/);
  assert.match(await agent.process(`/excel просмотр columns="Примечание,Примечание" "${file}"`), /без повторений/);
});

test("profile and key check report real row numbers with no model calls or filesystem changes", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("Table diagnostics must not use the network"); });
  const file = workbook("data/диагностика.xlsx", [["Пустой лист"]], [
    ["Данные", [["Заголовок отчёта"], [], ["Артикул", "Магазин", "Остаток"],
      ["0007", "Т1", 0], [], ["0007", "Т2", " "], ["0007", "Т1", 3], ["", "Т2", 0], ["7", "Т2", 3],
      ["0007", "Т1", 3]
    ]]
  ]);
  const agent = new Agent("table-inspections"), before = fs.readFileSync(file);
  const entries = fs.readdirSync(".", { recursive: true }).sort();
  const source = `sheet="Данные" header=3 "${file}"`;
  const profile = await agent.process(`/excel профиль данных columns="Остаток,Артикул" ${source}`);
  assert.match(profile, /Строк данных: 6\.\n"Остаток" — заполнено: 5, пусто: 1, разных: 2\./);
  assert.match(profile, /"Артикул" — заполнено: 5, пусто: 1, разных: 2\./);
  assert.ok(!profile.includes('"Магазин"'));
  const keys = await agent.process(`/excel проверить ключ columns="Артикул,Магазин" ${source}`);
  assert.match(keys, /Строк с пустой частью ключа: 1\. Повторяющихся ключей: 1 \(строк: 3\)/);
  assert.match(keys, /Строки листа с пустым ключом: 8\./);
  assert.match(keys, /Повторы в строках листа: 7 \(первое вхождение: 4\), 10 \(первое вхождение: 4\)/);
  assert.match(await agent.process(`/excel проверить ключ ${source}`), /Укажи параметр columns/);
  assert.equal(getDocumentReply(profile), null);
  assert.equal(getDocumentReply(keys), null);
  assert.deepEqual(fs.readFileSync(file), before);
  assert.deepEqual(fs.readdirSync(".", { recursive: true }).sort(), entries);
});

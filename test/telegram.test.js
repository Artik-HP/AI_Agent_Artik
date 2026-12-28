import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { Telegram } from "telegraf";
import { registerUser } from "../src/botUsers.js";

const { createTelegramBot, processUpdatesInBackground, EXCEL_ACTIONS, CRITERIA_PRESETS } = await import("../src/telegram.js");

test("Telegram handlers are open without registration and process commands documents audio and buttons", async t => {
  const calls = [];
  t.mock.method(Telegram.prototype, "callApi", async (method, payload) => {
    calls.push({ method, payload });
    if (method === "getFile") return { file_path: "test.csv" };
    return { message_id: calls.length, chat: { id: payload.chat_id }, text: payload.text };
  });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).includes("transcriptions")) {
      return { ok: true, json: async () => ({ text: "calc 3+4" }) };
    }
    if (String(url).endsWith("/chat/completions")) {
      const { messages } = JSON.parse(options.body);
      assert.match(messages[0].content, /Ты AI_Agent_Artik[^]*архитектор программных систем/);
      assert.equal(messages.at(-1).content, "Как устроена очередь?");
      return { ok: true, json: async () => ({ choices: [{ message: { content: "Ответ архитектора" } }] }) };
    }
    return { ok: true, arrayBuffer: async () => Buffer.from("Артикул,Название,Остаток\nA1,pjur test,5\n") };
  });
  const bot = createTelegramBot("123:test");
  bot.botInfo = { id: 123, is_bot: true, first_name: "Test", username: "test_bot" };
  let seq = 0;
  const message = fields => bot.handleUpdate({ update_id: ++seq, message: {
    message_id: seq, date: 1791586800, from: { id: 777, is_bot: false, first_name: "Test" },
    chat: { id: 777, type: "private" }, ...fields
  } });
  await message({ text: "/start", entities: [{ type: "bot_command", offset: 0, length: 6 }] });
  assert.ok(!/код|приватный/i.test(calls.at(-1).payload.text));
  assert.ok(calls.at(-1).payload.reply_markup.keyboard.flat().includes("📊 Перенос Excel"));
  assert.ok(!calls.at(-1).payload.reply_markup.keyboard.flat().some(label => /фан/i.test(label)));
  await message({ text: "/transfers@test_bot" });
  assert.ok(calls.at(-1).payload.reply_markup.inline_keyboard.some(row => row[0].callback_data === "xl:move_shortage"));
  await message({ text: "calc 2+2" });
  assert.equal(calls.at(-1).payload.text, "4");
  await message({ text: "/help@test_bot" });
  assert.match(calls.at(-1).payload.text, /Информация/);
  const beforeOtherBot = calls.length;
  await message({ text: "/help@other_bot" });
  assert.equal(calls.length, beforeOtherBot);
  await message({ text: "Агент: coder" });
  assert.match(calls.at(-1).payload.text, /переключён: coder/);
  process.env.OPENROUTER_API_KEY = "test";
  process.env.MODEL_DEFAULT = "test";
  await message({ text: "/architect Как устроена очередь?" });
  assert.equal(calls.at(-1).payload.text, "Ответ архитектора");
  await message({ text: "/справка" });
  assert.ok(!calls.at(-1).payload.text.includes("Файл справки не найден"));
  await message({ document: { file_id: "doc", file_unique_id: "doc", file_name: "товары.csv" } });
  assert.match(calls.at(-1).payload.text, /Файл получил/);
  assert.equal(fs.readdirSync("data/telegram/777").length, 1);
  await message({ text: "/files@test_bot" });
  assert.match(calls.at(-1).payload.text, /Загрузки этого чата[^]*товары\.csv/);
  await message({ text: "/excel колонки" });
  assert.match(calls.at(-1).payload.text, /Строка заголовков: 1[^]*3\. "Остаток"/);
  await message({ text: "/excel просмотр rows=1" });
  assert.match(calls.at(-1).payload.text, /Показано первых непустых строк: 1 из 1\.[^]*"Артикул": "A1"[^]*"Остаток": "5"/);
  await message({ text: "/excel аналитика" });
  assert.match(calls.at(-1).payload.text, /Строк: 1/);
  const helpStart = calls.length;
  await message({ text: "/excel" });
  const helpParts = calls.slice(helpStart).filter(call => call.method === "sendMessage");
  assert.ok(helpParts.length > 1);
  assert.ok(helpParts.every(call => call.payload.text.length <= 3900));
  assert.match(helpParts.map(call => call.payload.text).join(""), /Задача своими словами/);
  await message({ text: '/excel экспорт format=csv delimiter=";"' });
  const csvDocument = calls.findLast(call => call.method === "sendDocument");
  assert.ok(csvDocument, "CSV result must be attached as a Telegram document");
  assert.match(csvDocument.payload.document.filename, /\.csv$/);
  await message({ voice: { file_id: "voice", file_unique_id: "voice", duration: 1, mime_type: "audio/ogg" } });
  assert.equal(calls.at(-1).payload.text, "7");
  for (const action of [...EXCEL_ACTIONS.map(item => `xl:${item.id}`), ...CRITERIA_PRESETS.map(item => `crit:${item.id}`)]) {
    const start = calls.length;
    await bot.handleUpdate({ update_id: ++seq, callback_query: {
      id: String(seq), from: { id: 777, is_bot: false, first_name: "Test" }, chat_instance: "test", data: action,
      message: { message_id: 1, date: 1791586800, chat: { id: 777, type: "private" }, text: "menu" }
    } });
    assert.ok(calls.slice(start).some(call => call.method === "answerCallbackQuery"), action);
    assert.ok(calls.slice(start).some(call => ["sendMessage", "sendDocument"].includes(call.method)), action);
  }
});

test("Telegram refuses work in groups and returns a transfer workbook in private", async t => {
  await registerUser(780, "test");
  const calls = [];
  t.mock.method(Telegram.prototype, "callApi", async (method, payload) => {
    calls.push({ method, payload });
    if (method === "getFile") return { file_path: "reserve.csv" };
    return { message_id: calls.length, chat: { id: payload.chat_id }, text: payload.text };
  });
  t.mock.method(globalThis, "fetch", async url => {
    assert.ok(String(url).includes("/file/bot"), `Unexpected request: ${url}`);
    return { ok: true, arrayBuffer: async () => Buffer.from("Артикул,Магазин,Остаток\n0001,Т1,15\n0001,Т2,2\n") };
  });
  const bot = createTelegramBot("123:test");
  bot.botInfo = { id: 123, is_bot: true, first_name: "Test", username: "test_bot" };
  const user = { id: 780, is_bot: false, first_name: "Test" };
  let seq = 30000;
  const message = (fields, chat = { id: 780, type: "private" }, from = user) => bot.handleUpdate({
    update_id: ++seq, message: { message_id: seq, date: 1791586800, from, chat, ...fields }
  });
  const document = { file_id: "reserve", file_unique_id: "reserve", file_name: "остатки.csv" };
  const group = { id: -780, type: "supergroup" };
  await message({ text: "/start", entities: [{ type: "bot_command", offset: 0, length: 6 }] }, group);
  assert.match(calls.at(-1).payload.text, /личный чат/);
  await message({ document }, group);
  assert.equal(calls.filter(call => call.method === "getFile").length, 0);
  await message({ document });
  assert.ok(calls.at(-1).payload.reply_markup.inline_keyboard.some(row => row[0].callback_data === "xl:move_catalog"));
  await bot.handleUpdate({ update_id: ++seq, callback_query: {
    id: String(seq), from: user, chat_instance: "test", data: "xl:move_catalog",
    message: { message_id: 1, date: 1791586800, chat: { id: 780, type: "private" }, text: "menu" }
  } });
  assert.ok(calls.at(-1).payload.reply_markup.inline_keyboard.some(row => row[0].callback_data === "xl:move_rebalance"));
  await message({ text: '/excel перенос дефицита from="Т1" to="Т2" target=6 reserve=2' });
  assert.match(calls.findLast(call => call.method === "sendDocument").payload.document.filename, /\.xlsx$/);
});

test("old Telegram keyboards are replaced or removed without calling the model", async t => {
  await registerUser(782, "test");
  const calls = [];
  t.mock.method(Telegram.prototype, "callApi", async (method, payload) => {
    calls.push({ method, payload });
    return { message_id: calls.length, chat: { id: payload.chat_id } };
  });
  const fetch = t.mock.method(globalThis, "fetch", async () => assert.fail("Legacy buttons must not call the model"));
  const bot = createTelegramBot("123:test");
  bot.botInfo = { id: 123, is_bot: true, first_name: "Test", username: "test_bot" };
  let seq = 35000;
  const message = (id, text) => bot.handleUpdate({ update_id: ++seq, message: {
    message_id: seq, date: 1791586800, from: { id, is_bot: false, first_name: "Test" }, chat: { id, type: "private" }, text
  } });
  for (const text of ["🎮 Фан", "/fun@test_bot", "/daily"]) {
    await message(782, text);
    assert.match(calls.at(-1).payload.text, /Фан-режим отключён/);
    assert.ok(calls.at(-1).payload.reply_markup.keyboard.flat().includes("📊 Перенос Excel"));
    assert.ok(!calls.at(-1).payload.reply_markup.keyboard.flat().includes("🎮 Фан"));
  }
  await message(783, "🎮 Фан");
  assert.ok(calls.at(-1).payload.reply_markup.keyboard.flat().includes("📊 Перенос Excel"));
  await bot.handleUpdate({ update_id: ++seq, callback_query: {
    id: String(seq), from: { id: 782, is_bot: false, first_name: "Test" }, chat_instance: "test", data: "f:legacy",
    message: { message_id: 1, date: 1791586800, chat: { id: 782, type: "private" }, text: "old menu" }
  } });
  assert.ok(calls.some(call => call.method === "answerCallbackQuery"));
  assert.deepEqual(calls.findLast(call => call.method === "editMessageReplyMarkup").payload.reply_markup.inline_keyboard, []);
  assert.ok(calls.at(-1).payload.reply_markup.keyboard.flat().includes("📊 Перенос Excel"));
  assert.equal(fetch.mock.callCount(), 0);
});

test("Telegram previews the next page of an uploaded table without a model request", async t => {
  await registerUser(779, "test");
  const replies = [];
  t.mock.method(Telegram.prototype, "callApi", async (method, payload) => {
    if (method === "getFile") return { file_path: "pages.csv" };
    if (method === "sendMessage") replies.push(payload.text);
    return { message_id: replies.length, chat: { id: 779 }, text: payload.text };
  });
  t.mock.method(globalThis, "fetch", async url => {
    assert.ok(String(url).includes("/file/bot"), `Unexpected request: ${url}`);
    return { ok: true, arrayBuffer: async () => Buffer.from("Артикул,Остаток\nA1,1\nA2,0\n") };
  });
  const bot = createTelegramBot("123:test");
  bot.botInfo = { id: 123, is_bot: true, first_name: "Test", username: "test_bot" };
  let seq = 20000;
  const message = fields => bot.handleUpdate({ update_id: ++seq, message: {
    message_id: seq, date: 1791586800, from: { id: 779, is_bot: false, first_name: "Test" },
    chat: { id: 779, type: "private" }, ...fields
  } });
  await message({ document: { file_id: "pages", file_unique_id: "pages", file_name: "страницы.csv" } });
  await message({ text: "/excel просмотр rows=1" });
  const next = replies.at(-1).split("\n").find(line => line.startsWith("/excel просмотр "));
  assert.ok(next, replies.at(-1));
  await message({ text: next });
  assert.match(replies.at(-1), /Показаны непустые строки: 2–2 из 2\.[^]*2\. "Артикул": "A2"; "Остаток": "0"/);
  assert.ok(!replies.at(-1).includes("Следующая страница:"));
  const back = replies.at(-1).match(/Предыдущая страница:\n([^\n]+)/)?.[1];
  await message({ text: back });
  assert.match(replies.at(-1), /1\. "Артикул": "A1"; "Остаток": "1"/);
  await message({ text: '/excel профиль данных columns="Остаток"' });
  assert.match(replies.at(-1), /"Остаток" — заполнено: 2, пусто: 0, разных: 2/);
  await message({ text: '/excel проверить ключ columns="Артикул"' });
  assert.match(replies.at(-1), /Ключ заполнен и уникален/);
});

test("long speech transcripts are split before sending to Telegram", async t => {
  await registerUser(777, "test");
  process.env.OPENROUTER_API_KEY = "test";
  const transcript = `/base64 ${"😀".repeat(2500)}`;
  const replies = [];
  t.mock.method(Telegram.prototype, "callApi", async (method, payload) => {
    if (method === "getFile") return { file_path: "voice.ogg" };
    if (method === "sendMessage") {
      assert.ok(payload.text.length <= 4096, "Telegram rejects messages longer than 4096 characters");
      replies.push(payload.text);
    }
    return { message_id: replies.length, chat: { id: 777 }, text: payload.text };
  });
  t.mock.method(globalThis, "fetch", async url => String(url).includes("transcriptions")
    ? { ok: true, json: async () => ({ text: transcript }) }
    : { ok: true, arrayBuffer: async () => Buffer.from("test audio") });
  const bot = createTelegramBot("123:test");
  bot.botInfo = { id: 123, is_bot: true, first_name: "Test", username: "test_bot" };
  await bot.handleUpdate({ update_id: 10000, message: {
    message_id: 10000, date: 1791586800, from: { id: 777, is_bot: false, first_name: "Test" },
    chat: { id: 777, type: "private" }, voice: { file_id: "long", file_unique_id: "long", duration: 30, mime_type: "audio/ogg" }
  } });
  assert.equal(replies[0], "Распознаю голос...");
  assert.equal(replies.slice(1).join(""), `Распознал: ${transcript}${Buffer.from("😀".repeat(2500)).toString("base64")}`);
});

test("Telegram reports failed edits and allows a successful retry without losing the source", async t => {
  await registerUser(778, "test");
  process.env.OPENROUTER_API_KEY = "test";
  process.env.MODEL_DEFAULT = "test";
  const file = "data/telegram/778/остатки.csv";
  fs.mkdirSync("data/telegram/778", { recursive: true });
  fs.writeFileSync(file, "Артикул,Цена\nA1,12\n");
  const before = fs.readFileSync(file), replies = [];
  t.mock.method(Telegram.prototype, "callApi", async (_method, payload) => {
    if (payload.text) replies.push(payload.text);
    return { message_id: replies.length, chat: { id: 778 }, text: payload.text };
  });
  t.mock.method(globalThis, "fetch", async () => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({
    edits: [{ file, matchColumn: "Артикул", matchValue: "A1", setColumn: "Цена", setValue: 0 }]
  }) } }] }) }));
  const bot = createTelegramBot("123:test");
  bot.botInfo = { id: 123, is_bot: true, first_name: "Test", username: "test_bot" };
  let sequence = 20000;
  const send = text => bot.handleUpdate({ update_id: ++sequence, message: {
    message_id: sequence, date: 1791586800, from: { id: 778, is_bot: false, first_name: "Test" },
    chat: { id: 778, type: "private" }, text
  } });
  const rename = t.mock.method(fs, "renameSync", () => { throw new Error("synthetic EBUSY"); });
  await send(`/excel поменяй цену A1 на 0 в "${file}"`);
  assert.match(replies.at(-1), /Пропущено:[^]*synthetic EBUSY[^]*Бэкап:/);
  assert.ok(!replies.at(-1).includes("Изменено:"));
  assert.deepEqual(fs.readFileSync(file), before);
  rename.mock.restore();
  await send(`/excel поменяй цену A1 на 0 в "${file}"`);
  assert.match(replies.at(-1), /Изменено:[^]*Цена="0"/);
  assert.match(fs.readFileSync(file, "utf8"), /A1,0/);
  await send("calc 2+2");
  assert.equal(replies.at(-1), "4");
});

test("a transfer draft is confirmed with a button and stale buttons do nothing", async t => {
  delete process.env.OPENROUTER_API_KEY;
  const calls = [];
  t.mock.method(Telegram.prototype, "callApi", async (method, payload) => {
    calls.push({ method, payload });
    if (method === "getFile") return { file_path: "stock.csv" };
    return { message_id: calls.length, chat: { id: payload.chat_id }, text: payload.text };
  });
  t.mock.method(globalThis, "fetch", async () => ({
    ok: true, arrayBuffer: async () => Buffer.from("Артикул,Магазин,Остаток\nA1,Т1,9\nA1,Т2,1\n")
  }));
  const bot = createTelegramBot("123:test");
  bot.botInfo = { id: 123, is_bot: true, first_name: "Test", username: "test_bot" };
  let seq = 50000;
  const from = { id: 791, is_bot: false, first_name: "Test" }, chat = { id: 791, type: "private" };
  const message = fields => bot.handleUpdate({ update_id: ++seq, message: {
    message_id: seq, date: 1791586800, from, chat, ...fields
  } });
  const press = data => bot.handleUpdate({ update_id: ++seq, callback_query: {
    id: String(seq), from, chat_instance: "test", data,
    message: { message_id: 1, date: 1791586800, chat, text: "draft" }
  } });
  const documents = () => calls.filter(call => call.method === "sendDocument").length;
  await message({ document: { file_id: "stock", file_unique_id: "stock", file_name: "остатки.csv" } });
  await message({ text: "перекинь с Т1 на Т2, оставь 2, пополни до 5" });
  const button = calls.findLast(call => call.payload.reply_markup?.inline_keyboard)?.payload.reply_markup.inline_keyboard.flat()
    .find(item => item.callback_data?.startsWith("draft:"));
  assert.ok(button, JSON.stringify(calls.at(-1)));
  assert.ok(!calls.some(call => /цепочка \{/.test(call.payload.text || "")));
  await press("draft:0000000000000000");
  assert.equal(documents(), 0);
  await press(button.callback_data);
  assert.equal(documents(), 1);
});

test("a slow task blocks neither polling nor other chats and keeps the order inside its chat", async t => {
  process.env.OPENROUTER_API_KEY = "test";
  process.env.MODEL_DEFAULT = "test";
  const calls = [], batches = [], polls = [];
  let seq = 60000, releaseModel;
  const modelAnswer = new Promise(resolve => { releaseModel = resolve; });
  t.mock.method(Telegram.prototype, "callApi", async (method, payload, options) => {
    calls.push({ method, payload });
    if (method === "getMe") return { id: 123, is_bot: true, first_name: "Test", username: "test_bot" };
    if (method === "getUpdates") {
      if (payload.limit === 1) return []; // подтверждение offset при остановке
      polls.push(payload.offset);
      if (batches.length) return batches.shift();
      return await new Promise((resolve, reject) => {
        const wait = setInterval(() => { if (batches.length) { clearInterval(wait); resolve(batches.shift()); } }, 5);
        options?.signal?.addEventListener("abort", () => {
          clearInterval(wait);
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }));
        });
      });
    }
    if (method === "answerCallbackQuery" && !payload.text?.startsWith("Закончу")) {
      throw new Error("400: Bad Request: query is too old and response timeout expired or query ID is invalid");
    }
    return { message_id: calls.length, chat: { id: payload?.chat_id }, text: payload?.text };
  });
  t.mock.method(globalThis, "fetch", async () => {
    await modelAnswer;
    return { ok: true, json: async () => ({ choices: [{ message: { content: "Долгий ответ" } }] }) };
  });
  const from = id => ({ id, is_bot: false, first_name: "Test" }), chat = id => ({ id, type: "private" });
  const text = (id, value) => ({ update_id: ++seq, message: { message_id: seq, date: 1791586800, from: from(id), chat: chat(id), text: value } });
  const sent = id => calls.filter(call => call.method === "sendMessage" && call.payload.chat_id === id).map(call => call.payload.text);
  const until = async (check, label) => {
    for (let i = 0; i < 400; i++) { if (check()) return; await new Promise(resolve => setTimeout(resolve, 5)); }
    assert.fail(label);
  };

  const bot = createTelegramBot("123:test");
  assert.ok(bot.options.handlerTimeout > 3 * 2 * 120000, "limit must exceed three planner attempts with a retry");
  processUpdatesInBackground(bot);
  const launched = bot.launch();
  try {
    batches.push([text(801, "/architect Долгий вопрос")]);
    await until(() => polls.length >= 2, "polling must continue while the task runs");
    batches.push([
      text(801, "calc 2+2"),
      { update_id: ++seq, callback_query: { id: "cb", from: from(801), chat_instance: "test", data: "xl:missing",
        message: { message_id: 1, date: 1791586800, chat: chat(801), text: "menu" } } },
      text(802, "calc 3+4")
    ]);
    await until(() => sent(802).includes("7"), "another chat must get its answer");
    assert.deepEqual(sent(801), []);
    assert.ok(calls.some(call => call.method === "answerCallbackQuery" && /Закончу/.test(call.payload.text)));
    releaseModel();
    await until(() => sent(801).length === 3, "queued messages must be answered");
    assert.equal(sent(801)[0], "Долгий ответ");
    assert.equal(sent(801)[1], "4");
    assert.match(sent(801)[2], /Такой кнопки больше нет/);
  } finally {
    releaseModel();
    bot.stop();
    await launched;
  }
});

test("a task over the limit is reported to the user instead of silence", async t => {
  process.env.OPENROUTER_API_KEY = "test";
  process.env.MODEL_DEFAULT = "test";
  const calls = [];
  let releaseModel;
  const modelAnswer = new Promise(resolve => { releaseModel = resolve; });
  t.mock.method(Telegram.prototype, "callApi", async (method, payload) => {
    calls.push({ method, payload });
    return { message_id: calls.length, chat: { id: payload.chat_id }, text: payload.text };
  });
  t.mock.method(globalThis, "fetch", async () => {
    await modelAnswer;
    return { ok: true, json: async () => ({ choices: [{ message: { content: "Готово" } }] }) };
  });
  const bot = createTelegramBot("123:test");
  bot.botInfo = { id: 123, is_bot: true, first_name: "Test", username: "test_bot" };
  bot.options.handlerTimeout = 50;
  await bot.handleUpdate({ update_id: 70000, message: { message_id: 1, date: 1791586800, text: "/architect Вопрос",
    from: { id: 803, is_bot: false, first_name: "Test" }, chat: { id: 803, type: "private" } } });
  assert.match(calls.at(-1).payload.text, /дольше 15 минут/);
  releaseModel();
  for (let i = 0; i < 200 && calls.at(-1).payload.text !== "Готово"; i++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(calls.at(-1).payload.text, "Готово");
});

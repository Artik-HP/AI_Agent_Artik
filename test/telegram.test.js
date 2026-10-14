import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { Telegram } from "telegraf";
import { registerUser } from "../src/botUsers.js";

process.env.REGISTRATION_CODE = "test-access";
const { createTelegramBot, EXCEL_ACTIONS, CRITERIA_PRESETS } = await import("../src/telegram.js");

test("Telegram handlers enforce registration and process commands documents audio and buttons", async t => {
  const calls = [];
  t.mock.method(Telegram.prototype, "callApi", async (method, payload) => {
    calls.push({ method, payload });
    if (method === "getFile") return { file_path: "test.csv" };
    return { message_id: calls.length, chat: { id: payload.chat_id }, text: payload.text };
  });
  t.mock.method(globalThis, "fetch", async url => String(url).includes("transcriptions")
    ? { ok: true, json: async () => ({ text: "calc 3+4" }) }
    : { ok: true, arrayBuffer: async () => Buffer.from("Артикул,Название,Остаток\nA1,pjur test,5\n") });
  const bot = createTelegramBot("123:test");
  bot.botInfo = { id: 123, is_bot: true, first_name: "Test", username: "test_bot" };
  let seq = 0;
  const message = fields => bot.handleUpdate({ update_id: ++seq, message: {
    message_id: seq, date: 1791586800, from: { id: 777, is_bot: false, first_name: "Test" },
    chat: { id: 777, type: "private" }, ...fields
  } });
  await message({ text: "/whoami" });
  assert.match(calls.at(-1).payload.text, /приватный/);
  await message({ text: "/start wrong", entities: [{ type: "bot_command", offset: 0, length: 6 }] });
  assert.equal(calls.at(-1).payload.text, "Код неверный.");
  await message({ text: "/start test-access", entities: [{ type: "bot_command", offset: 0, length: 6 }] });
  assert.match(calls.at(-1).payload.text, /доступ открыт/);
  await message({ text: "calc 2+2" });
  assert.equal(calls.at(-1).payload.text, "4");
  await message({ text: "/help@test_bot" });
  assert.match(calls.at(-1).payload.text, /Информация/);
  const beforeOtherBot = calls.length;
  await message({ text: "/help@other_bot" });
  assert.equal(calls.length, beforeOtherBot);
  await message({ text: "Агент: coder" });
  assert.match(calls.at(-1).payload.text, /переключён: coder/);
  await message({ text: "/справка" });
  assert.ok(!calls.at(-1).payload.text.includes("Файл справки не найден"));
  await message({ document: { file_id: "doc", file_unique_id: "doc", file_name: "товары.csv" } });
  assert.match(calls.at(-1).payload.text, /Файл получил/);
  assert.equal(fs.readdirSync("data/telegram/777").length, 1);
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
  process.env.OPENROUTER_API_KEY = "test";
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
  await message({ text: "/testlong" });
  const parts = calls.filter(call => call.method === "sendMessage" && /^A+$/.test(call.payload.text));
  assert.equal(parts.map(call => call.payload.text).join("").length, 10000);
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

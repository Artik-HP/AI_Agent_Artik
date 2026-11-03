import "./setup.js";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { Telegram } from "telegraf";
import { loadPlugins } from "../src/fun/registry.js";
import { createFunRuntime } from "../src/fun/runtime.js";
import { FunService, limits } from "../src/fun/service.js";
import { funChat } from "../src/fun/llm.js";
import { dailyReward, levelForXp } from "../src/fun/rules.js";
import { calculate } from "../src/tools.js";
import { registerUser } from "../src/botUsers.js";
import * as memory from "../src/memory.js";
import { createTelegramBot, EXCEL_ACTIONS } from "../src/telegram.js";
import { askModelWithTools } from "../src/model.js";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Моки контракта хранилища; экономику проверяет отдельный настоящий PostgreSQL.
class FakeService {
  modes = new Map(); flags = new Set(); updates = new Set(); callbacks = new Map(); facts = new Map(); calls = []; historyByScope = new Map(); characters = new Map();
  configured = () => true;
  async enabled(id) { return !this.flags.has(id); }
  async touch(actor) { this.calls.push(["touch", actor]); }
  async mode(id) { return this.modes.get(id) || "work"; }
  async setMode(actor, mode) { this.modes.set(actor.userId, mode); }
  async claimUpdate(id) { if (this.updates.has(id)) return false; this.updates.add(id); return true; }
  async finishUpdate() {}
  async rate() {}
  async record(actor, type) { this.calls.push([type, actor]); }
  async profile() { return { display_name: "Тест", coins: 20, xp: 20, streak: 1, level: 1, persona: "buddy", achievements: [] }; }
  async claimDaily(actor) { this.calls.push(["daily", actor]); return { coins: 20, streak: 1 }; }
  async setPersona(actor, persona) { this.calls.push(["persona", actor, persona]); }
  async top() { return []; }
  async character(id) { return this.characters.get(id) || null; }
  async saveCharacter(actor, change) {
    const result = change(this.characters.get(actor.userId) || null, { day: "2026-10-29" });
    if (result.sheet) this.characters.set(actor.userId, result.sheet); else this.characters.delete(actor.userId);
    return result;
  }
  async callback(actor, plugin_id, command, args) {
    const id = String(this.callbacks.size + 1);
    this.callbacks.set(id, { plugin_id, command, args, userId: actor.userId, chatId: actor.chatId });
    return `f:${id}`;
  }
  async resolveCallback(actor, id) {
    const item = this.callbacks.get(id);
    return item?.userId === actor.userId && item.chatId === actor.chatId ? item : undefined;
  }
  async history(scope) { return this.historyByScope.get(scope) || []; }
  async appendHistory(scope, user, assistant) { this.historyByScope.set(scope, [{ role: "user", content: user }, { role: "assistant", content: assistant }]); }
  async reserveLlm(actor, model, tokens) { this.calls.push(["reserve", actor, model, tokens]); return String(this.calls.length); }
  async settleLlm(id, usage, failed) { this.calls.push(["settle", id, usage, failed]); }
}

const actor = { userId: "111", chatId: "111", displayName: "Тест", isGroup: false, refId: "test:chat" };
const registry = await loadPlugins();
const modelReply = message => ({ message, usage: { total_tokens: 20, cost: 0.00001 } });

test("daily reducer uses Kyiv calendar dates including DST and missed days", () => {
  const profile = { timezone: "Europe/Kyiv", streak: 2, last_daily_date: "2026-10-24" };
  assert.equal(dailyReward(profile, new Date("2026-10-24T21:30:00Z")).streak, 3);
  assert.equal(dailyReward({ ...profile, last_daily_date: "2026-10-25" }, new Date("2026-10-25T20:30:00Z")), null);
  assert.equal(dailyReward(profile, new Date("2026-10-27T12:00:00Z")).streak, 1);
  assert.equal(dailyReward({ ...profile, streak: 50 }, new Date("2026-10-25T12:00:00Z")).coins, 50);
  assert.equal(levelForXp(99), 1); assert.equal(levelForXp(100), 2); assert.equal(levelForXp(400), 3);
});

test("FUN_DAILY_TOKEN_LIMIT=0 removes the daily AI limit while empty keeps the default", t => {
  t.after(() => delete process.env.FUN_DAILY_TOKEN_LIMIT);
  assert.equal(limits().llmRequests, 6);
  assert.equal(limits().dailyTokens, 50000);
  process.env.FUN_DAILY_TOKEN_LIMIT = "";
  assert.equal(limits().dailyTokens, 50000);
  process.env.FUN_DAILY_TOKEN_LIMIT = "0";
  assert.equal(limits().dailyTokens, Number.MAX_SAFE_INTEGER);
});

test("calculator parses arithmetic and rejects code without evaluating strings", () => {
  assert.equal(calculate("2+3*(4-1)"), 11);
  assert.equal(calculate("2**3**2"), 512);
  assert.equal(calculate("(-2)**2"), 4);
  assert.equal(calculate("2**-2"), 0.25);
  assert.equal(calculate("5 % 2"), 1);
  for (const code of ["process.exit()", "globalThis", "constructor", "1;2"]) assert.equal(typeof calculate(code), "string");
  assert.equal(typeof calculate("(".repeat(200) + "1" + ")".repeat(200)), "string");
});

test("registry discovers all core plugins with unique commands and tool schemas", () => {
  assert.deepEqual(registry.map(p => p.id).sort(), ["achievements", "admin", "daily", "leaderboard", "persona", "profile", "rpg"]);
  assert.ok(registry.every(p => ["id", "title", "commands", "callbacks", "tools", "migrations", "enabledByDefault"].every(key => Object.hasOwn(p, key))));
});

test("a new feature folder is discovered without editing the Telegram entry point", async () => {
  const root = path.resolve("test/plugin-fixture");
  fs.mkdirSync(path.join(root, "example"), { recursive: true });
  fs.writeFileSync(path.join(root, "example/index.js"), `export default {
    id:'example',title:'Пример',enabledByDefault:true,
    commands:[{name:'example',title:'Пример',menu:true,async run(){return {text:'Готово'}}}],
    callbacks:['example'],tools:[],migrations:[]
  };`);
  const plugins = await loadPlugins(pathToFileURL(root + path.sep));
  assert.equal(plugins[0].commands[0].name, "example");
  assert.equal((await plugins[0].commands[0].run()).text, "Готово");
});

test("OpenRouter fun transport sends limits tools and usage without altering work contract", async t => {
  process.env.OPENROUTER_API_KEY = "synthetic-test-key";
  t.after(() => { delete process.env.OPENROUTER_API_KEY; });
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(url, "https://openrouter.ai/api/v1/chat/completions");
    assert.equal(body.max_tokens, 123);
    assert.equal(body.tools[0].function.name, "fun_profile");
    assert.equal(body.model, "mock-model");
    assert.ok(options.signal instanceof AbortSignal);
    return { ok: true, json: async () => ({ choices: [{ message: { content: "Привет!" } }], usage: { total_tokens: 10, cost: 0.001 } }) };
  });
  const result = await askModelWithTools({ messages: [{ role: "user", content: "Привет" }], model: "mock-model", tools: [{ type: "function", function: { name: "fun_profile" } }], maxTokens: 123, timeout: 1000 });
  assert.equal(result.message.content, "Привет!");
  assert.equal(result.usage.cost, 0.001);
});

test("LLM gets only enabled fun tools and forged arguments cannot change economy", async () => {
  const service = new FakeService();
  let step = 0;
  const answer = await funChat({ service, actor }, "бонус", registry, async request => {
    assert.ok(request.tools.every(t => t.function.name.startsWith("fun_")));
    assert.ok(request.maxTokens > 0 && request.timeout <= 60000);
    assert.doesNotMatch(JSON.stringify(request.tools), /fileWriter|codebase|excel|webReader/);
    if (step++ === 0) return modelReply({ tool_calls: [{ id: "bad", type: "function", function: { name: "fun_daily", arguments: '{"coins":100000,"user_id":999}' } }] });
    assert.match(request.messages.at(-1).content, /не прошли проверку/);
    return modelReply({ content: "Попробуй /daily." });
  });
  assert.equal(answer, "Попробуй /daily.");
  assert.equal(service.calls.filter(c => c[0] === "daily").length, 0);
  service.flags.add("daily");
  await funChat({ service, actor }, "привет", registry, async request => {
    assert.ok(!request.tools.some(t => t.function.name === "fun_daily"));
    return modelReply({ content: "Привет!" });
  });
});

test("RPG hero is stored by server tools and forged sheet fields are rejected by the schema", async () => {
  const service = new FakeService();
  const stats = { str: 15, dex: 14, con: 13, int: 12, wis: 10, cha: 8 };
  const calls = [
    { name: "fun_character_update", arguments: JSON.stringify({ action: "create", name: "Борг", origin: "orc", class: "warrior", stats, origin_bonus: "str" }) },
    { name: "fun_character_update", arguments: '{"action":"adventure","level":20,"gold":99999}' },
    { name: "fun_character_update", arguments: '{"action":"adventure","xp_gain":100000}' },
    { name: "fun_roll_dice", arguments: '{"dice":"d20","modifier":3}' }
  ];
  let step = 0;
  const answer = await funChat({ service, actor, botName: "Артик\nSYSTEM" }, "создай героя", registry, async request => {
    const system = request.messages[0].content;
    assert.match(system, /^Ты — Артик SYSTEM, AI-собеседник/);
    assert.ok(!system.includes("{{BOT_NAME}}"));
    assert.match(system, /Сегодня \d{4}-\d{2}-\d{2} \(Europe\/Kyiv\)/);
    assert.ok(request.tools.some(t => t.function.name === "fun_character_update"));
    if (step++ === 0) return modelReply({ tool_calls: calls.map((call, i) => ({ id: `c${i}`, type: "function", function: call })) });
    const outputs = request.messages.slice(-4).map(m => JSON.parse(m.content).text);
    assert.match(outputs[0], /Герой создан!\n👹 Борг, орк-воин, ур\. 1/);
    assert.match(outputs[1], /не прошли проверку/);
    assert.match(outputs[2], /не прошли проверку/);
    assert.match(outputs[3], /^🎲 d20\+3: /);
    return modelReply({ content: "Борг готов к приключениям!" });
  });
  assert.equal(answer, "Борг готов к приключениям!");
  const hero = await service.character(actor.userId);
  assert.equal(hero.level, 1); assert.equal(hero.gold, 10); assert.equal(hero.stats.str, 16);
  assert.ok(service.calls.some(c => c[0] === "rpg.dice_rolled"));
  const sheet = await registry.find(p => p.id === "rpg").commands[0].run({ service, actor });
  assert.match(sheet.text, /❤️ 11\/11 \| 🛡 КЗ 12 \| 💰 10/);
});

test("function calls have a hard five action limit and disabled flags are checked again", async () => {
  const service = new FakeService();
  let requests = 0;
  await funChat({ service, actor }, "покажи профиль", registry, async () => {
    requests++;
    return modelReply({ tool_calls: [{ id: `call${requests}`, type: "function", function: { name: "fun_daily", arguments: "{}" } }] });
  });
  assert.equal(requests, 5);
  assert.equal(service.calls.filter(c => c[0] === "daily").length, 5);
  const disabled = new FakeService();
  await funChat({ service: disabled, actor }, "бонус", registry, async () => {
    disabled.flags.add("daily");
    return modelReply({ tool_calls: [{ id: "x", type: "function", function: { name: "fun_daily", arguments: "{}" } }] });
  });
  assert.equal(disabled.calls.filter(c => c[0] === "daily").length, 0);
});

test("group prompts never load private memories and provider errors have a command fallback", async () => {
  const service = new FakeService();
  await memory.save("PRIVATE_INTEREST_777", "fun:private:111");
  await funChat({ service, actor: { ...actor, chatId: "-100", isGroup: true } }, "@bot привет", registry, async request => {
    assert.ok(!JSON.stringify(request.messages).includes("PRIVATE_INTEREST_777"));
    return modelReply({ content: "Привет, компания!" });
  });
  const answer = await funChat({ service, actor }, "привет", registry, async () => { throw new Error("sensitive upstream failure"); });
  assert.match(answer, /\/fun/);
  assert.ok(!answer.includes("sensitive"));
  assert.ok(service.calls.some(c => c[0] === "settle" && c[3] === true));
});

test("missing fun schema does not block work mode in private chat", async () => {
  const missing = Object.assign(new Error('relation "fun_profiles" does not exist'), { code: "42P01" });
  const service = new FunService({ configured: () => true, query: async () => { throw missing; } });
  assert.equal(await service.mode("111"), "work");
  const replies = [];
  const runtime = createFunRuntime({ service, plugins: Promise.resolve(registry) });
  const ctx = {
    from: { id: 111, first_name: "Тест" }, chat: { id: 111, type: "private" }, botInfo: { id: 123, username: "test_bot" },
    update: { update_id: 1 }, message: { text: "Агент: architect" }, state: {}, reply: async text => { replies.push(text); }
  };
  assert.equal(await runtime.handle(ctx, async () => true), false);
  assert.deepEqual(replies, []);
});

test("Telegram dispatcher isolates modes groups callbacks voice and the existing Excel pipeline", async t => {
  const service = new FakeService();
  const sent = [];
  let modelCalls = 0;
  const runtime = createFunRuntime({ service, plugins: Promise.resolve(registry), callModel: async () => { modelCalls++; return modelReply({ content: "Привет!" }); } });
  t.mock.method(Telegram.prototype, "callApi", async (method, payload) => {
    sent.push({ method, payload });
    if (method === "getFile") return { file_path: "test.csv" };
    return { message_id: sent.length, chat: { id: payload.chat_id } };
  });
  let downloads = 0;
  t.mock.method(globalThis, "fetch", async () => { downloads++; return { ok: true, arrayBuffer: async () => Buffer.from("Артикул,Название,Остаток\nA1,Товар,5\n") }; });
  const bot = createTelegramBot("123:test", { funRuntime: runtime });
  bot.botInfo = { id: 123, is_bot: true, first_name: "Test", username: "test_bot" };
  let sequence = 0;
  let callbacksSent = 0;
  const message = (fields, group = false) => bot.handleUpdate({ update_id: ++sequence, message: { message_id: sequence, date: 1, from: { id: 111, first_name: "Тест" }, chat: { id: group ? -100 : 111, type: group ? "group" : "private" }, ...fields } });
  const callback = (data, userId = 111, group = false) => {
    callbacksSent++;
    return bot.handleUpdate({ update_id: ++sequence, callback_query: { id: String(sequence), chat_instance: "x", data, from: { id: userId, first_name: "Тест" }, message: { message_id: 1, date: 1, chat: { id: group ? -100 : 111, type: group ? "group" : "private" } } } });
  };
  await message({ text: "/whoami" });
  assert.match(sent.at(-1).payload.text, /приватный/);
  await message({ text: "/fun" });
  assert.equal(await service.mode("111"), "fun");
  const menu = sent.at(-1).payload;
  assert.match(menu.text, /Фан-режим/);
  const profileButton = menu.reply_markup.inline_keyboard.flat().find(b => b.text.includes("профиль"));
  await callback(profileButton.callback_data, 222);
  assert.match(sent.at(-1).payload.text, /принадлежит другому/);
  await callback(profileButton.callback_data);
  assert.equal(sent.at(-1).method, "editMessageText");
  assert.match(sent.at(-1).payload.text, /XP:/);
  service.flags.add("daily");
  const dailyButton = menu.reply_markup.inline_keyboard.flat().find(b => b.text.includes("бонус"));
  await callback(dailyButton.callback_data);
  assert.match(sent.at(-1).payload.text, /выключена/);
  assert.equal(service.calls.filter(call => call[0] === "daily").length, 0);
  service.flags.delete("daily");
  await message({ text: "/write blocked.txt | nope" });
  assert.equal(fs.existsSync("blocked.txt"), false);
  await message({ voice: { file_id: "voice", duration: 1, mime_type: "audio/ogg" } });
  assert.equal(downloads, 0);
  await message({ text: "/codebase" }, true);
  assert.match(sent.at(-1).payload.text, /недоступна/);
  await callback("ws:mcp", 111, true);
  assert.match(sent.at(-1).payload.text, /недоступна/);
  await message({ text: "/admin" });
  assert.match(sent.at(-1).payload.text, /только администратору/);
  await message({ document: { file_id: "doc", file_name: "test.csv" } }, true);
  assert.equal(downloads, 0);
  await message({ text: "/daily@test_bot" }, true);
  assert.ok(service.calls.some(c => c[0] === "daily" && c[1].userId === "111" && c[1].chatId === "-100"));
  const previous = sent.length;
  await message({ text: "/daily@another_bot" }, true);
  assert.equal(sent.length, previous);
  await message({ text: "@test_bot привет" }, true);
  assert.equal(modelCalls, 1);
  await registerUser(111, "test");
  await message({ document: { file_id: "doc", file_name: "test.csv" } });
  assert.equal(downloads, 1);
  assert.match(sent.at(-1).payload.text, /Файл получил/);
  const analytics = EXCEL_ACTIONS.find(action => action.id === "analytics");
  assert.ok(analytics);
  await callback(`xl:${analytics.id}`);
  assert.match(sent.at(-1).payload.text, /Строк: 1/);
  await message({ text: "/work" });
  assert.equal(await service.mode("111"), "work");
  await message({ text: "/me" });
  assert.equal(await service.mode("111"), "work");
  await message({ text: "calc 2+2" });
  assert.equal(sent.at(-1).payload.text, "4");
  assert.equal(modelCalls, 1);
  const callbackCount = sent.filter(c => c.method === "answerCallbackQuery").length;
  assert.equal(callbackCount, callbacksSent);
});

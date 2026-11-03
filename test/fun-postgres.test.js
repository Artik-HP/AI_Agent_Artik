import "./setup.js";
import test from "node:test";
import assert from "node:assert/strict";
import { Pool } from "pg";
import { Telegram } from "telegraf";
import { migrate, migrationFiles } from "../src/fun/migrations.js";
import { FunService } from "../src/fun/service.js";
import { createFunRuntime } from "../src/fun/runtime.js";
import { createTelegramBot } from "../src/telegram.js";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { execFileSync } from "node:child_process";

test("fun core on real isolated PostgreSQL: migrations economy Telegram and recovery", { skip: !process.env.FUN_TEST_DATABASE_URL }, async t => {
  const url = new URL(process.env.FUN_TEST_DATABASE_URL);
  assert.ok(["127.0.0.1", "localhost"].includes(url.hostname) && url.pathname === "/fun_test", "Интеграция допускает только локальную одноразовую fun_test");
  const pool = new Pool({ connectionString: url.href, max: 5 });
  t.after(() => pool.end());
  const transaction = async run => {
    const client = await pool.connect();
    try { await client.query("BEGIN"); const result = await run(client); await client.query("COMMIT"); return result; }
    catch (error) { await client.query("ROLLBACK"); throw error; }
    finally { client.release(); }
  };
  const query = (sql, args) => pool.query(sql, args);
  const files = await migrationFiles();
  // Старые таблицы и память принимаются миграцией без потери записей.
  await query("CREATE TABLE memories(id SERIAL PRIMARY KEY,chat_id TEXT NOT NULL,content TEXT NOT NULL)");
  await query("INSERT INTO memories(chat_id,content) VALUES('old','protected work fact')");
  await t.test("migrations are atomic repeatable and preserve existing data", async () => {
    assert.deepEqual(await migrate(transaction, files), ["001_existing_schema.sql", "002_fun_core.sql", "rpg/001_characters.sql"]);
    assert.deepEqual(await migrate(transaction, files), []);
    const windowsCopy = pathToFileURL(path.join(process.cwd(), "windows-migration.sql"));
    fs.writeFileSync(windowsCopy, fs.readFileSync(files[0].url, "utf8").replace(/\r?\n/g, "\r\n"));
    assert.deepEqual(await migrate(transaction, [{ id: files[0].id, url: windowsCopy }]), []);
    assert.equal((await query("SELECT content FROM memories WHERE chat_id='old'")).rows[0].content, "protected work fact");
    const bad = pathToFileURL(path.join(process.cwd(), "failed.sql"));
    fs.writeFileSync(bad, "CREATE TABLE rolled_back_test(id integer); SELECT missing_column FROM rolled_back_test;");
    await assert.rejects(migrate(transaction, [{ id: "003_failure.sql", url: bad }]));
    assert.equal((await query("SELECT to_regclass('rolled_back_test') AS name")).rows[0].name, null);
    assert.equal((await query("SELECT count(*) FROM schema_migrations WHERE id='003_failure.sql'")).rows[0].count, "0");
  });
  let now = new Date("2026-10-29T10:00:00Z");
  const service = new FunService({ query, transaction, configured: () => true, now: () => now });
  const actor = { userId: "1001", chatId: "1001", displayName: "Тест", isGroup: false, refId: "test:1" };
  await service.touch(actor);
  await t.test("concurrent daily and replay grant coins XP and achievements once", async () => {
    const rewards = await Promise.all(Array.from({ length: 6 }, () => service.claimDaily(actor)));
    assert.equal(rewards.filter(Boolean).length, 1);
    const p = await service.profile(actor.userId);
    assert.equal(p.coins, 20); assert.equal(p.xp, 20); assert.equal(p.streak, 1);
    assert.equal(p.achievements.filter(a => a.id === "daily_first").length, 1);
    assert.equal((await query("SELECT count(*) FROM coin_ledger WHERE user_id=$1", [actor.userId])).rows[0].count, "1");
  });
  await t.test("two simultaneous debits cannot spend the same balance", async () => {
    const outcomes = await Promise.allSettled([service.changeCoins(actor.userId, -15, "test.debit", "debit:a"), service.changeCoins(actor.userId, -15, "test.debit", "debit:b")]);
    assert.equal(outcomes.filter(o => o.status === "fulfilled").length, 1);
    assert.equal((await service.profile(actor.userId)).coins, 5);
    const ledger = await query("SELECT count(*) AS count,sum(delta) AS balance FROM coin_ledger WHERE user_id=$1", [actor.userId]);
    assert.equal(ledger.rows[0].count, "2"); assert.equal(ledger.rows[0].balance, "5");
  });
  await t.test("replayed operation is idempotent and ledger refuses changes", async () => {
    await service.changeCoins(actor.userId, 7, "test.credit", "credit:a");
    assert.equal(await service.changeCoins(actor.userId, 7, "test.credit", "credit:a"), false);
    await assert.rejects(service.changeCoins(actor.userId, 8, "test.credit", "credit:a"), /уже использован/);
    await assert.rejects(query("DELETE FROM coin_ledger"), /append-only/);
    assert.equal((await service.profile(actor.userId)).coins, 12);
  });
  await t.test("streak grows across days and resets after a missed day without a fine", async () => {
    now = new Date("2026-10-30T10:00:00Z");
    assert.equal((await service.claimDaily(actor)).coins, 25);
    now = new Date("2026-11-01T10:00:00Z");
    assert.equal((await service.claimDaily(actor)).coins, 20);
    assert.equal((await service.profile(actor.userId)).streak, 1);
  });
  await t.test("RPG sheet updates serialize per user, replay once and survive in PostgreSQL", async () => {
    const rpg = (await import("../src/fun/plugins/rpg/rules.js")).applyCharacterAction;
    const at = refId => ({ ...actor, refId });
    const stats = { str: 8, dex: 15, con: 13, int: 12, wis: 10, cha: 14 };
    await service.saveCharacter(at("rpg:create"), (sheet, context) => rpg(sheet, { action: "create", name: "Лира", origin: "elf", class: "rogue", stats, origin_bonus: "dex" }, context));
    await assert.rejects(service.saveCharacter(at("rpg:again"), (sheet, context) => rpg(sheet, { action: "create", name: "Дубль", origin: "elf", class: "rogue", stats, origin_bonus: "dex" }, context)), /уже есть/);
    await Promise.all(Array.from({ length: 5 }, (_, i) => service.saveCharacter(at(`rpg:gold:${i}`), (sheet, context) => rpg(sheet, { action: "adventure", gold_change: 7 }, context))));
    const replay = await service.saveCharacter(at("rpg:gold:0"), (sheet, context) => rpg(sheet, { action: "adventure", gold_change: 7 }, context));
    assert.equal(replay.replayed, true);
    const sheet = await service.character(actor.userId);
    assert.equal(sheet.name, "Лира"); assert.equal(sheet.gold, 45);
    assert.equal((await query("SELECT count(*) FROM fun_events WHERE user_id=$1 AND type LIKE 'rpg.%'", [actor.userId])).rows[0].count, "6");
    assert.equal(await service.enabled("rpg", actor.chatId), true);
    await service.saveCharacter(at("rpg:retire"), (current, context) => rpg(current, { action: "retire" }, context));
    assert.equal(await service.character(actor.userId), null);
  });
  await t.test("concurrent budget reservations enforce one daily token limit", async () => {
    process.env.FUN_DAILY_TOKEN_LIMIT = "100";
    const results = await Promise.allSettled([service.reserveLlm(actor, "mock", 75), service.reserveLlm(actor, "mock", 75)]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    const id = results.find(r => r.status === "fulfilled").value;
    await service.settleLlm(id, { total_tokens: 25, cost: 0.0001 });
    await service.settleLlm(id, { total_tokens: 25, cost: 0.0001 });
    const row = (await query("SELECT * FROM fun_usage_days WHERE user_id=$1", [actor.userId])).rows[0];
    assert.equal(row.used_tokens, "25"); assert.equal(row.reserved_tokens, "0");
    delete process.env.FUN_DAILY_TOKEN_LIMIT;
  });
  await t.test("state callbacks flags and update receipts survive a new service instance", async () => {
    await service.setMode(actor, "fun");
    const token = await service.callback(actor, "daily", "daily");
    const fresh = new FunService({ query, transaction, configured: () => true });
    assert.equal(await fresh.mode(actor.userId), "fun");
    const output = execFileSync(process.execPath, ["--input-type=module", "-e", `
      import { FunService } from ${JSON.stringify(new URL("../src/fun/service.js", import.meta.url).href)};
      import { closeDatabase } from ${JSON.stringify(new URL("../src/database.js", import.meta.url).href)};
      try {
        const service = new FunService();
        console.log('RESTORED ' + JSON.stringify({ mode: await service.mode('1001'), coins: (await service.profile('1001')).coins }));
      } finally { await closeDatabase(); }
    `], { encoding: "utf8", windowsHide: true, timeout: 10000,
      env: { ...process.env, DATABASE_URL: url.href, DATABASE_SSL: "disable", OPENROUTER_API_KEY: "", TELEGRAM_BOT_TOKEN: "" } });
    const restored = JSON.parse(output.split(/\r?\n/).find(line => line.startsWith("RESTORED ")).slice(9));
    assert.equal(restored.mode, "fun");
    assert.equal(restored.coins, (await service.profile(actor.userId)).coins);
    assert.equal((await fresh.resolveCallback(actor, token.slice(2))).command, "daily");
    assert.equal(await fresh.resolveCallback({ ...actor, userId: "1002" }, token.slice(2)), undefined);
    assert.equal(await fresh.claimUpdate("restart:update"), true);
    await fresh.finishUpdate("restart:update");
    assert.equal(await service.claimUpdate("restart:update"), false);
    await fresh.setFlag("daily", false);
    assert.equal(await service.enabled("daily", actor.chatId), false);
    await fresh.setFlag("daily", true);
    await fresh.setFlag("groups", false);
    await fresh.setFlag("groups", true, "-100");
    assert.equal(await fresh.enabled("groups", "-100"), false, "Глобальный запрет имеет приоритет");
    await fresh.setFlag("groups", true);
    const stats = await fresh.adminStats();
    assert.ok(Number(stats.activity.dau) >= 1);
    assert.equal(Number(stats.costs.usd), 0.0001);
  });
  await t.test("Telegram fun menu profile callback group policy and work files use the real core", async () => {
    const sent = [];
    t.mock.method(Telegram.prototype, "callApi", async (method, payload) => { sent.push({ method, payload }); return { message_id: sent.length, chat: { id: payload.chat_id } }; });
    const runtime = createFunRuntime({ service });
    const bot = createTelegramBot("123:test", { funRuntime: runtime });
    bot.botInfo = { id: 123, is_bot: true, username: "test_bot", first_name: "Test" };
    let sequence = 100;
    const send = (text, group = false) => bot.handleUpdate({ update_id: ++sequence, message: { message_id: sequence, date: 1, from: { id: 1001, first_name: "Тест" }, chat: { id: group ? -100 : 1001, type: group ? "group" : "private" }, text } });
    await send("/fun");
    const menu = sent.at(-1).payload;
    assert.match(menu.text, /Фан-режим/);
    const button = menu.reply_markup.inline_keyboard.flat().find(b => b.text.includes("профиль"));
    assert.ok(Buffer.byteLength(button.callback_data) <= 64);
    await bot.handleUpdate({ update_id: ++sequence, callback_query: { id: "cb", data: button.callback_data, chat_instance: "x", from: { id: 1001, first_name: "Тест" }, message: { message_id: 1, date: 1, chat: { id: 1001, type: "private" } } } });
    assert.equal(sent.at(-1).method, "editMessageText");
    assert.match(sent.at(-1).payload.text, /XP:/);
    await send("/write should-not-exist.txt | blocked", true);
    assert.match(sent.at(-1).payload.text, /недоступна/);
    assert.equal(fs.existsSync("should-not-exist.txt"), false);
    await bot.handleUpdate({ update_id: ++sequence, message: { message_id: sequence, date: 1, from: { id: 1001, first_name: "Тест" }, chat: { id: -100, type: "group" }, document: { file_id: "x", file_name: "test.csv" } } });
    assert.match(sent.at(-1).payload.text, /зарегистрированной личке/);
    assert.ok(sent.some(call => call.method === "answerCallbackQuery"));
    assert.equal((await query("SELECT count(*) FROM memories WHERE chat_id='old'")).rows[0].count, "1");
  });
});

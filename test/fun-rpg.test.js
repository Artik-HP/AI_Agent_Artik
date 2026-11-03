import "./setup.js";
import test from "node:test";
import assert from "node:assert/strict";
import { applyCharacterAction, formatSheet, rollDice } from "../src/fun/plugins/rpg/rules.js";

// Детерминированная «случайность»: очередь значений, затем минимум.
const queue = (...values) => (min) => values.length ? values.shift() : min;
const stats = { str: 8, dex: 15, con: 13, int: 12, wis: 10, cha: 14 };
const create = { action: "create", name: "Лира", origin: "elf", class: "rogue", stats, origin_bonus: "dex" };
const day = "2026-10-29";
const hero = () => applyCharacterAction(null, create, { day }).sheet;
const act = (sheet, input, rand = queue(), today = day) => applyCharacterAction(sheet, input, { day: today, rand });

test("dice are rolled by the server with advantage, modifiers and natural results", () => {
  assert.equal(rollDice({ dice: "d20", mode: "advantage", modifier: 3 }, queue(7, 14)).total, 17);
  assert.equal(rollDice({ dice: "d20", mode: "disadvantage" }, queue(7, 14)).total, 7);
  const sum = rollDice({ dice: "d6", count: 2, modifier: -1 }, queue(4, 2));
  assert.equal(sum.total, 5);
  assert.equal(sum.text, "🎲 2d6-1: 4 + 2 − 1 = 5");
  assert.match(rollDice({ dice: "d20" }, queue(20)).text, /критический успех/);
  assert.match(rollDice({ dice: "d20" }, queue(1)).text, /критический провал/);
  assert.throws(() => rollDice({ dice: "d6", count: 2, mode: "advantage" }), /только у одного d20/);
});

test("creation enforces the standard array and the server computes HP and starter kit", () => {
  const sheet = hero();
  assert.equal(sheet.stats.dex, 16);
  assert.equal(sheet.maxHp, 11);
  assert.equal(sheet.level, 1);
  assert.deepEqual(sheet.items.map(i => i.name), ["кинжал"]);
  assert.throws(() => applyCharacterAction(null, { ...create, stats: { ...stats, str: 15 } }, { day }), /15, 14, 13, 12, 10, 8/);
  assert.throws(() => applyCharacterAction(null, { ...create, stats: undefined }, { day }), /stats/);
  assert.throws(() => applyCharacterAction(sheet, create, { day }), /уже есть/);
  assert.throws(() => applyCharacterAction(null, { action: "adventure", xp_gain: 10 }, { day }), /сначала action=create/);
  assert.equal(formatSheet(sheet).split("\n")[2], "СИЛ 8 (−1) ЛОВ 16 (+3) ВЫН 13 (+1) ИНТ 12 (+1) МДР 10 (0) ХАР 14 (+2)");
  assert.match(formatSheet(sheet), /^🧝 Лира, эльф-плут, ур\. 1 \(XP 0\/100\)\n❤️ 11\/11 \| 🛡 КЗ 13 \| 💰 10/);
});

test("level ups, HP growth and milestones are computed on the server", () => {
  let sheet = act(hero(), { action: "adventure", xp_gain: 100 }, queue(5)).sheet;
  assert.equal(sheet.level, 2); assert.equal(sheet.xp, 0); assert.equal(sheet.maxHp, 17);
  sheet = act(sheet, { action: "adventure", xp_gain: 200 }, queue(1)).sheet;
  assert.equal(sheet.level, 3); assert.equal(sheet.pending.abilities, 1);
  assert.throws(() => act(sheet, { action: "level_choice", improve: ["str", "dex"] }), /каждом 4-м уровне/);
  const ability = act(sheet, { action: "level_choice", ability: "Удар из тени" }).sheet;
  assert.deepEqual(ability.abilities, ["Удар из тени"]);
  assert.equal(ability.pending.abilities, 0);
});

test("daily XP cap grants only the remainder and resets on the next day", () => {
  let result = act(hero(), { action: "adventure", xp_gain: 200 });
  result = act(result.sheet, { action: "adventure", xp_gain: 200 });
  result = act(result.sheet, { action: "adventure", xp_gain: 200 });
  assert.match(result.text, /начислено 100 из 200/);
  assert.equal(result.sheet.xpDay.gained, 500);
  const tomorrow = act(result.sheet, { action: "adventure", xp_gain: 50 }, queue(), "2026-10-30").sheet;
  assert.equal(tomorrow.xpDay.gained, 50);
});

test("changes are all-or-nothing: gold, backpack and stat caps reject the whole update", () => {
  const sheet = hero();
  assert.throws(() => act(sheet, { action: "adventure", gold_change: -11, add_items: [{ name: "щит" }] }), /Не хватает золота/);
  assert.equal(sheet.items.length, 1);
  assert.equal(sheet.gold, 10);
  let full = sheet;
  for (const size of [5, 5, 5, 4]) full = act(full, { action: "adventure", add_items: Array.from({ length: size }, (_, j) => ({ name: `камень ${full.items.length + j}` })) }).sheet;
  assert.equal(full.items.length, 20);
  assert.throws(() => act(full, { action: "adventure", add_items: [{ name: "лишний" }] }), /не больше 20/);
  const potions = act(sheet, { action: "adventure", add_items: [{ name: "Зелье лечения", qty: 2 }] }).sheet;
  const used = act(potions, { action: "adventure", remove_items: [{ name: "зелье лечения" }], hp_change: 6 }).sheet;
  assert.equal(used.items.find(i => i.name === "Зелье лечения").qty, 1);
  assert.throws(() => act(used, { action: "adventure", remove_items: [{ name: "меч +10" }] }), /нет: меч \+10/);
  const strong = { ...structuredClone(sheet), level: 4, pending: { improvements: 1, abilities: 0 }, stats: { ...sheet.stats, cha: 20 } };
  assert.throws(() => act(strong, { action: "level_choice", improve: ["cha", "str"] }), /ХАР уже 20/);
  assert.equal(act(strong, { action: "level_choice", perk: "Скупердяй" }).sheet.perks[0], "Скупердяй");
});

test("knockout restores HP in the tavern and costs a tenth of the gold", () => {
  const rich = act(hero(), { action: "adventure", gold_change: 90 }).sheet;
  const result = act(rich, { action: "adventure", hp_change: -100 });
  assert.equal(result.sheet.hp, result.sheet.maxHp);
  assert.equal(result.sheet.gold, 90);
  assert.equal(result.sheet.knockouts, 1);
  assert.match(result.text, /таверне/);
});

test("real deeds are capped at three per day and ten points raise a stat", () => {
  let sheet = hero();
  for (let i = 0; i < 3; i++) sheet = act(sheet, { action: "real_deed", deed_stat: "wis" }).sheet;
  assert.equal(sheet.xp, 30);
  assert.throws(() => act(sheet, { action: "real_deed", deed_stat: "wis" }), /дневной максимум/);
  sheet = { ...sheet, points: { ...sheet.points, wis: 9 } };
  const raised = act(sheet, { action: "real_deed", deed_stat: "wis" }, queue(), "2026-10-30");
  assert.equal(raised.sheet.stats.wis, 11);
  assert.equal(raised.sheet.points.wis, 0);
  assert.equal(act(raised.sheet, { action: "retire" }).sheet, null);
});

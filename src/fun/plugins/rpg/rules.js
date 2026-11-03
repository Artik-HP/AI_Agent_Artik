import { randomInt } from "node:crypto";
import { FunError } from "../../errors.js";

export const statIds = ["str", "dex", "con", "int", "wis", "cha"];
const statNames = { str: "СИЛ", dex: "ЛОВ", con: "ВЫН", int: "ИНТ", wis: "МДР", cha: "ХАР" };
export const origins = { human: ["человек", "🧑"], elf: ["эльф", "🧝"], dwarf: ["дварф", "🧔"], orc: ["орк", "👹"], halfling: ["полурослик", "🧒"] };
export const classes = { warrior: ["воин", "меч"], rogue: ["плут", "кинжал"], mage: ["маг", "посох"], cleric: ["жрец", "булава"], ranger: ["следопыт", "лук"], bard: ["бард", "рапира"], alchemist: ["алхимик", "набор алхимика"] };
export const rarities = ["обычный", "необычный", "редкий", "эпический", "легендарный"];
export const dice = ["d4", "d6", "d8", "d10", "d12", "d20", "d100"];
export const rpgLimits = { maxLevel: 20, maxStat: 20, backpack: 20, dailyXp: 500, dailyDeeds: 3, maxGold: 1000000 };

/** Случайность только серверная; в тестах подменяется детерминированной. */
export const serverRandom = (min, max) => randomInt(min, max + 1);
export const modifier = value => Math.floor((value - 10) / 2);
const signed = value => value > 0 ? `+${value}` : value < 0 ? `−${-value}` : "0";
const clean = (text, max) => String(text).replace(/[\r\n\p{C}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, max);
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

export function rollDice({ dice: die, count = 1, modifier: bonus = 0, mode = "normal" }, rand = serverRandom) {
  const sides = Number(die.slice(1));
  if (mode !== "normal" && (sides !== 20 || count !== 1)) throw new FunError("Преимущество и помеха бывают только у одного d20.");
  let rolls = Array.from({ length: count }, () => rand(1, sides));
  let detail = "";
  if (mode !== "normal") {
    const pair = [rolls[0], rand(1, 20)];
    rolls = [mode === "advantage" ? Math.max(...pair) : Math.min(...pair)];
    detail = ` (${mode === "advantage" ? "преимущество" : "помеха"}: ${pair.join(" и ")})`;
  }
  const total = rolls.reduce((sum, value) => sum + value, 0) + bonus;
  const label = `${count > 1 ? count : ""}${die}${bonus ? (bonus > 0 ? `+${bonus}` : bonus) : ""}`;
  const math = count === 1 && !bonus ? `${total}` : `${rolls.join(" + ")}${bonus > 0 ? ` + ${bonus}` : bonus < 0 ? ` − ${-bonus}` : ""} = ${total}`;
  const natural = sides === 20 && count === 1 ? { 20: " — натуральная 20, критический успех!", 1: " — натуральная 1, критический провал." }[rolls[0]] || "" : "";
  return { total, rolls, text: `🎲 ${label}${detail}: ${math}${natural}` };
}

function requireFields(input, fields) {
  const missing = fields.filter(field => input[field] === undefined);
  if (missing.length) throw new FunError(`Для action=${input.action} нужны поля: ${missing.join(", ")}.`);
}

function createCharacter(input) {
  requireFields(input, ["name", "origin", "class", "stats", "origin_bonus"]);
  const name = clean(input.name, 40);
  if (!name) throw new FunError("У героя должно быть имя.");
  if (statIds.map(id => input.stats[id]).sort((a, b) => a - b).join() !== "8,10,12,13,14,15") throw new FunError("Характеристики раскладываются из 15, 14, 13, 12, 10, 8 — каждое значение ровно один раз.");
  const stats = { ...input.stats, [input.origin_bonus]: input.stats[input.origin_bonus] + 1 };
  const maxHp = Math.max(1, 10 + modifier(stats.con));
  return {
    v: 1, name, origin: input.origin, class: input.class, trait: input.trait ? clean(input.trait, 80) : "",
    level: 1, xp: 0, hp: maxHp, maxHp, armor: 0, gold: 10, stats,
    points: Object.fromEntries(statIds.map(id => [id, 0])),
    items: [{ name: classes[input.class][1], qty: 1, rarity: "обычный" }], abilities: [], perks: [],
    pending: { improvements: 0, abilities: 0 }, xpDay: { day: "", gained: 0 }, deeds: { day: "", count: 0 }, knockouts: 0
  };
}

/** Уровни, HP за уровень и награды за рубежи считает сервер, а не модель. */
function gainXp(sheet, amount, rand, notes) {
  if (sheet.level >= rpgLimits.maxLevel) return;
  sheet.xp += amount;
  while (sheet.level < rpgLimits.maxLevel && sheet.xp >= 100 * sheet.level) {
    sheet.xp -= 100 * sheet.level;
    sheet.level++;
    const hp = Math.max(1, rand(1, 8) + modifier(sheet.stats.con));
    sheet.maxHp += hp;
    sheet.hp += hp;
    notes.push(`🎉 Уровень ${sheet.level}! Максимум HP +${hp}.`);
    if (sheet.level % 4 === 0) { sheet.pending.improvements++; notes.push("Доступно: +1 к двум характеристикам или перк (action=level_choice)."); }
    if ([3, 6, 10].includes(sheet.level)) { sheet.pending.abilities++; notes.push("Доступно новое умение класса (action=level_choice, поле ability)."); }
  }
  if (sheet.level >= rpgLimits.maxLevel) sheet.xp = 0;
}

function adventure(sheet, input, { day, rand }, notes) {
  if (!["hp_change", "xp_gain", "gold_change", "add_items", "remove_items", "armor_bonus"].some(field => input[field] !== undefined)) throw new FunError("Нечего менять: укажи hp_change, xp_gain, gold_change, add_items, remove_items или armor_bonus.");
  if (input.gold_change) {
    if (sheet.gold + input.gold_change < 0) throw new FunError(`Не хватает золота: в кошельке ${sheet.gold}.`);
    sheet.gold = Math.min(rpgLimits.maxGold, sheet.gold + input.gold_change);
  }
  for (const item of input.remove_items || []) {
    const owned = sheet.items.find(entry => same(entry.name, clean(item.name, 60)));
    const qty = item.qty || 1;
    if (!owned || owned.qty < qty) throw new FunError(`В рюкзаке нет: ${clean(item.name, 60)}${qty > 1 ? ` ×${qty}` : ""}.`);
    owned.qty -= qty;
    if (!owned.qty) sheet.items.splice(sheet.items.indexOf(owned), 1);
  }
  for (const item of input.add_items || []) {
    const name = clean(item.name, 60);
    if (!name) throw new FunError("У предмета должно быть название.");
    const owned = sheet.items.find(entry => same(entry.name, name));
    if (owned) owned.qty = Math.min(99, owned.qty + (item.qty || 1));
    else sheet.items.push({ name, qty: item.qty || 1, rarity: item.rarity || "обычный" });
  }
  if (sheet.items.length > rpgLimits.backpack) throw new FunError(`В рюкзаке не больше ${rpgLimits.backpack} предметов — сначала что-то продай или выбрось.`);
  if (input.armor_bonus !== undefined) sheet.armor = input.armor_bonus;
  if (input.hp_change) {
    sheet.hp = Math.min(sheet.maxHp, Math.max(0, sheet.hp + input.hp_change));
    if (!sheet.hp) {
      const lost = Math.floor(sheet.gold / 10);
      sheet.gold -= lost;
      sheet.hp = sheet.maxHp;
      sheet.knockouts++;
      notes.push(`💫 Нокаут! ${sheet.name} приходит в себя в таверне с полным HP, но без ${lost} золота.`);
    }
  }
  if (input.xp_gain) {
    const today = sheet.xpDay.day === day ? sheet.xpDay.gained : 0;
    const granted = Math.min(input.xp_gain, rpgLimits.dailyXp - today);
    if (granted < input.xp_gain) notes.push(`Дневной лимит опыта героя — ${rpgLimits.dailyXp} XP: начислено ${granted} из ${input.xp_gain}.`);
    sheet.xpDay = { day, gained: today + granted };
    if (granted > 0) gainXp(sheet, granted, rand, notes);
  }
}

function levelChoice(sheet, input, notes) {
  if (!input.improve && !input.perk && !input.ability) throw new FunError("Укажи improve (две характеристики), perk или ability.");
  if (input.improve && input.perk) throw new FunError("Выбирают что-то одно: +1 к двум характеристикам или перк.");
  if (input.improve || input.perk) {
    if (!sheet.pending.improvements) throw new FunError("Сейчас нет доступного улучшения: оно даётся на каждом 4-м уровне.");
    sheet.pending.improvements--;
    if (input.perk) {
      sheet.perks.push(clean(input.perk, 80));
      notes.push(`Новый перк: ${clean(input.perk, 80)}.`);
    } else for (const id of input.improve) {
      if (sheet.stats[id] >= rpgLimits.maxStat) throw new FunError(`${statNames[id]} уже ${rpgLimits.maxStat} — выше нельзя.`);
      sheet.stats[id]++;
    }
  }
  if (input.ability) {
    if (!sheet.pending.abilities) throw new FunError("Новое умение открывается на 3, 6 и 10 уровнях.");
    sheet.pending.abilities--;
    sheet.abilities.push(clean(input.ability, 80));
    notes.push(`Новое умение: ${clean(input.ability, 80)}.`);
  }
}

function realDeed(sheet, input, { day, rand }, notes) {
  requireFields(input, ["deed_stat"]);
  const id = input.deed_stat;
  const count = sheet.deeds.day === day ? sheet.deeds.count : 0;
  if (count >= rpgLimits.dailyDeeds) throw new FunError(`Сегодня уже засчитано ${rpgLimits.dailyDeeds} реальных дела — это дневной максимум. Завтра продолжим 💪`);
  sheet.deeds = { day, count: count + 1 };
  sheet.points[id]++;
  notes.push(`💪 Реальное дело засчитано (${count + 1}/${rpgLimits.dailyDeeds} за день): +10 XP и очко в ${statNames[id]} (${sheet.points[id]}/10).`);
  if (sheet.points[id] >= 10) {
    sheet.points[id] = 0;
    if (sheet.stats[id] < rpgLimits.maxStat) { sheet.stats[id]++; notes.push(`${statNames[id]} растёт до ${sheet.stats[id]}!`); }
  }
  gainXp(sheet, 10, rand, notes);
}

/** Чистый редьюсер листа: всё или ничего, любая ошибка отменяет изменение целиком. */
export function applyCharacterAction(current, input, { day, rand = serverRandom }) {
  if (input.action === "create") {
    if (current) throw new FunError(`Герой уже есть: ${current.name}. Начать заново можно через action=retire по просьбе игрока.`);
    const sheet = createCharacter(input);
    return { sheet, event: "rpg.character_created", data: { class: sheet.class, origin: sheet.origin }, text: `Герой создан!\n${formatSheet(sheet)}` };
  }
  if (!current) throw new FunError("Героя ещё нет — сначала action=create.");
  if (input.action === "retire") return { sheet: null, event: "rpg.character_retired", data: { level: current.level }, text: `${current.name} уходит на покой. Можно создать нового героя.` };
  const sheet = structuredClone(current);
  const notes = [];
  if (input.action === "adventure") adventure(sheet, input, { day, rand }, notes);
  else if (input.action === "level_choice") levelChoice(sheet, input, notes);
  else if (input.action === "real_deed") realDeed(sheet, input, { day, rand }, notes);
  else throw new FunError("Неизвестное действие с героем.");
  return { sheet, event: `rpg.${input.action}`, data: { level: sheet.level }, text: [...notes, formatSheet(sheet)].join("\n") };
}

export function formatSheet(sheet) {
  const [originName, emoji] = origins[sheet.origin];
  const progress = sheet.level >= rpgLimits.maxLevel ? "макс." : `XP ${sheet.xp}/${100 * sheet.level}`;
  const lines = [
    `${emoji} ${sheet.name}, ${originName}-${classes[sheet.class][0]}, ур. ${sheet.level} (${progress})`,
    `❤️ ${sheet.hp}/${sheet.maxHp} | 🛡 КЗ ${10 + modifier(sheet.stats.dex) + sheet.armor} | 💰 ${sheet.gold}`,
    statIds.map(id => `${statNames[id]} ${sheet.stats[id]} (${signed(modifier(sheet.stats[id]))})`).join(" "),
    `🎒 ${sheet.items.map(item => item.qty > 1 ? `${item.name} ×${item.qty}` : item.name).join(", ") || "пусто"}`
  ];
  if (sheet.abilities.length || sheet.perks.length) lines.push(`✨ ${[...sheet.abilities, ...sheet.perks].join(", ")}`);
  if (sheet.trait) lines.push(`🎭 ${sheet.trait}`);
  if (sheet.pending.improvements || sheet.pending.abilities) lines.push(`⬆️ Ждёт выбора: ${[sheet.pending.improvements && "улучшение", sheet.pending.abilities && "умение"].filter(Boolean).join(", ")}`);
  return lines.join("\n");
}

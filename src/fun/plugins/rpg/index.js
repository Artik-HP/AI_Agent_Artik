import { z } from "zod";
import { applyCharacterAction, classes, dice, formatSheet, origins, rarities, rollDice, statIds } from "./rules.js";

const stat = z.enum(statIds);
const value = z.number().int().min(8).max(15);
const item = z.object({ name: z.string().min(1).max(60), qty: z.number().int().min(1).max(20).optional(), rarity: z.enum(rarities).optional() }).strict();

async function hero({ service, actor }) {
  const sheet = await service.character(actor.userId);
  return { text: sheet ? formatSheet(sheet) : "🧝 Героя пока нет.\nНапиши мне «создать персонажа» — соберём вместе: имя, происхождение и класс." };
}

async function roll({ service, actor }, args) {
  const result = rollDice(args);
  await service.record(actor, "rpg.dice_rolled", { dice: args.dice, count: args.count || 1, total: result.total });
  return { text: args.reason ? `${result.text} (${args.reason})` : result.text };
}

async function update({ service, actor }, args) {
  const result = await service.saveCharacter(actor, (sheet, context) => applyCharacterAction(sheet, args, context));
  return { text: result.replayed ? "Это действие уже применено." : result.text };
}

// Схемы плоские, без anyOf: так их принимает больше провайдеров function calling.
const updateSchema = z.object({
  action: z.enum(["create", "adventure", "level_choice", "real_deed", "retire"]).describe("create — новый герой; adventure — итог сцены; level_choice — выбор на новом уровне; real_deed — реальное дело игрока; retire — удалить героя по просьбе игрока"),
  name: z.string().min(1).max(40).optional(),
  origin: z.enum(Object.keys(origins)).optional(),
  class: z.enum(Object.keys(classes)).optional(),
  stats: z.object({ str: value, dex: value, con: value, int: value, wis: value, cha: value }).strict().optional().describe("create: 15, 14, 13, 12, 10, 8 по одному разу"),
  origin_bonus: stat.optional().describe("create: +1 от происхождения"),
  trait: z.string().max(80).optional(),
  hp_change: z.number().int().min(-100).max(100).optional().describe("урон отрицательный, лечение положительное"),
  xp_gain: z.number().int().min(0).max(200).optional(),
  gold_change: z.number().int().min(-500).max(200).optional(),
  add_items: z.array(item).max(5).optional(),
  remove_items: z.array(item).max(5).optional(),
  armor_bonus: z.number().int().min(0).max(6).optional().describe("бонус надетой брони к КЗ"),
  improve: z.array(stat).min(2).max(2).optional().describe("level_choice: +1 к двум характеристикам"),
  perk: z.string().min(1).max(80).optional(),
  ability: z.string().min(1).max(80).optional(),
  deed_stat: stat.optional().describe("real_deed: str/con — тренировка, int — учёба, wis — прогулка/сон, cha — люди")
}).strict();

export default {
  id: "rpg", title: "🧝 RPG-герой", enabledByDefault: true,
  commands: [{ name: "hero", title: "🧝 Мой герой", menu: true, run: hero }],
  callbacks: ["hero"], migrations: ["001_characters.sql"],
  tools: [
    { name: "fun_roll_dice", description: "Честный серверный бросок кубиков. Для преимущества/помехи — один d20.", run: roll,
      schema: z.object({ dice: z.enum(dice), count: z.number().int().min(1).max(10).optional(), modifier: z.number().int().min(-20).max(20).optional(), mode: z.enum(["normal", "advantage", "disadvantage"]).optional(), reason: z.string().max(80).optional() }).strict() },
    { name: "fun_character_get", description: "Лист RPG-героя текущего игрока с сервера.", schema: z.object({}).strict(), run: hero },
    { name: "fun_character_update", description: "Изменить лист RPG-героя текущего игрока. Уровни, HP за уровень, нокаут и лимиты считает сервер; ответ — новый лист.", schema: updateSchema, run: update }
  ]
};

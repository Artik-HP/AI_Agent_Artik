import { FunService } from "./service.js";
import { loadPlugins } from "./registry.js";
import { funChat } from "./llm.js";
import { FunError, unavailable } from "./errors.js";
import { logError } from "../utils/logger.js";

const workNotice = "Рабочие функции доступны только в зарегистрированной личке. Отправь файл боту лично; /work вернёт рабочий режим.";
const blocked = "Эта рабочая команда недоступна в фан-режиме. В личке переключись через /work.";

export function isFunAdmin(userId) {
  return String(process.env.FUN_ADMIN_USER_IDS || "").split(",").some(id => id.trim() === String(userId));
}

export async function funBotCommands() {
  return [{ command: "fun", description: "Фан-режим и меню" }, { command: "work", description: "Вернуться к работе в личке" },
    ...(await loadPlugins()).flatMap(plugin => plugin.commands.filter(command => command.name !== "admin").map(command => ({ command: command.name, description: command.title })))];
}

async function answerCallback(ctx) {
  if (ctx.callbackQuery && !ctx.state.funAnswered) {
    ctx.state.funAnswered = true;
    await ctx.answerCbQuery().catch(() => {});
  }
}

function actorFor(ctx) {
  const userId = String(ctx.from?.id || "");
  const chatId = String(ctx.chat?.id || "");
  if (!/^\d+$/.test(userId) || BigInt(userId) <= 0n || !/^-?\d+$/.test(chatId) || ctx.from?.is_bot) return null;
  return {
    userId, chatId, isGroup: ctx.chat.type !== "private", threadId: ctx.message?.message_thread_id || ctx.callbackQuery?.message?.message_thread_id,
    displayName: String(ctx.from.first_name || ctx.from.username || "Игрок").replace(/[\r\n\p{C}]/gu, " ").slice(0, 60),
    refId: `tg:${ctx.botInfo.id}:${ctx.update.update_id}`
  };
}

export function createFunRuntime({ service = new FunService(), plugins = loadPlugins(), callModel } = {}) {
  const queues = new Map();

  async function show(ctx, actor, result, pluginId = "__core", isMenu = false) {
    const buttons = [];
    for (const row of result.buttons || []) {
      const converted = [];
      for (const button of row) converted.push({ text: button.title, callback_data: await service.callback(actor, button.pluginId || pluginId, button.command, button.args || "") });
      buttons.push(converted);
    }
    if (!isMenu) buttons.push([{ text: "🎮 Меню", callback_data: await service.callback(actor, "__core", "fun") }]);
    const extra = { reply_markup: { inline_keyboard: buttons } };
    if (ctx.callbackQuery?.message && ctx.editMessageText) {
      try { await ctx.editMessageText(result.text.slice(0, 3900), extra); }
      catch (error) {
        if (!String(error.message).includes("message is not modified")) await ctx.reply(result.text.slice(0, 3900), extra);
      }
    } else await ctx.reply(result.text.slice(0, 3900), extra);
  }

  async function menu(actor, registry) {
    const choices = [];
    for (const plugin of registry) if (await service.enabled(plugin.id, actor.chatId, plugin.enabledByDefault)) {
      for (const command of plugin.commands.filter(item => item.menu)) choices.push({ title: command.title, pluginId: plugin.id, command: command.name });
    }
    const buttons = [];
    for (let i = 0; i < choices.length; i += 2) buttons.push(choices.slice(i, i + 2));
    if (!actor.isGroup) buttons.push([{ title: "💼 Рабочий режим", command: "work" }]);
    return { text: "🎮 Фан-режим\nПрофиль, бонусы, рейтинг, RPG-герой и характер бота — выбирай. Квест, викторину или мини-игру — просто попроси сообщением.\nВ личке можно написать «запомни люблю космос». /work — вернуться к делам.", buttons };
  }

  async function execute(ctx, actor, command, args, registry, plugin, text) {
    if (command === "admin" && (actor.isGroup || !isFunAdmin(actor.userId))) {
      await answerCallback(ctx);
      await ctx.reply("Админка доступна только администратору в личке.");
      return;
    }
    if (command !== "work" && command !== "admin") {
      if (!await service.enabled("core", actor.chatId) || (actor.isGroup && !await service.enabled("groups", actor.chatId))) throw new FunError("Фан-функции выключены администратором.");
      if (plugin && !await service.enabled(plugin.id, actor.chatId, plugin.enabledByDefault)) throw new FunError("Эта фича временно выключена.");
    }
    await service.touch(actor);
    if (!await service.claimUpdate(actor.refId)) return;
    try {
      await service.rate(actor);
      const api = { service, actor, botName: ctx.botInfo?.first_name, featureIds: ["core", "groups", ...registry.map(item => item.id)] };
      if (command === "work") {
        await service.setMode(actor, "work");
        await ctx.reply("💼 Рабочий режим включён. Excel, файлы и рабочие команды снова здесь.");
      } else if (command === "fun") {
        if (!actor.isGroup) await service.setMode(actor, "fun");
        await service.record(actor, "menu.opened");
        await show(ctx, actor, await menu(actor, registry), "__core", true);
      } else if (plugin) {
        const handler = plugin.commands.find(item => item.name === command);
        if ((handler.validate && !handler.validate(args)) || (!handler.validate && command !== "admin" && args)) throw new FunError(`Проверь аргументы /${command}.`);
        const result = await handler.run(api, args);
        await show(ctx, actor, result, plugin.id);
      } else {
        const answer = await funChat(api, text, registry, callModel);
        await show(ctx, actor, { text: answer });
      }
    } finally {
      await service.finishUpdate(actor.refId);
    }
  }

  async function handle(ctx, workAllowed) {
    const actor = actorFor(ctx);
    if (!actor) { await answerCallback(ctx); return true; }
    const raw = String(ctx.message?.text || "");
    const addressed = raw.match(/^\/[\p{L}\p{N}_-]+@([A-Za-z0-9_]+)(?=\s|$)/u)?.[1];
    if (addressed && addressed.toLowerCase() !== ctx.botInfo.username.toLowerCase()) return true;
    const text = raw === "🎮 Фан" ? "/fun" : raw.replace(/^(\/[\p{L}\p{N}_-]+)@[A-Za-z0-9_]+(?=\s|$)/u, "$1").trim();
    const match = text.match(/^\/([a-z]+)(?:\s+([\s\S]*))?$/i);
    let command = match?.[1]?.toLowerCase();
    let args = match?.[2]?.trim() || "";
    const data = ctx.callbackQuery?.data || "";
    if (ctx.message?.document) {
      if (!actor.isGroup && await workAllowed(actor.userId)) return false;
      await ctx.reply(workNotice);
      return true;
    }
    if (command === "start" && !actor.isGroup) return false;
    if (command === "start" && actor.isGroup) {
      if (args) { await ctx.reply("Код регистрации вводи только в личке с ботом."); return true; }
      command = "fun";
    }
    if (command === "work" && (actor.isGroup || !await workAllowed(actor.userId))) { await answerCallback(ctx); await ctx.reply(workNotice); return true; }
    if (/^(xl|crit):/.test(data) && !actor.isGroup && await workAllowed(actor.userId)) return false;
    const registry = await plugins;
    let plugin = registry.find(item => item.commands.some(handler => handler.name === command));
    if (data.startsWith("f:")) {
      await answerCallback(ctx);
      const action = await service.resolveCallback(actor, data.slice(2));
      if (!action) throw new FunError("Кнопка устарела или принадлежит другому игроку. Открой /fun.");
      command = action.command;
      args = action.args;
      plugin = registry.find(item => item.id === action.plugin_id && item.callbacks.includes(command));
      if (action.plugin_id !== "__core" && !plugin) throw new FunError("Кнопка больше не поддерживается. Открой /fun.");
      if (command === "work" && (actor.isGroup || !await workAllowed(actor.userId))) throw new FunError(workNotice);
    } else if (!plugin && !["fun", "work"].includes(command)) {
      const mode = actor.isGroup ? "fun" : await service.mode(actor.userId);
      if (mode === "work") {
        if (await workAllowed(actor.userId)) return false;
        await answerCallback(ctx);
        await ctx.reply("Этот бот приватный для рабочих задач. Напиши /start код-регистрации или /fun для развлечений.");
        return true;
      }
      if (ctx.callbackQuery || text.startsWith("/")) { await answerCallback(ctx); await ctx.reply(blocked); return true; }
      if (!text) { await ctx.reply("В фан-режиме пока принимаю текст и кнопки. Для рабочих файлов используй личку."); return true; }
      if (actor.isGroup && ctx.message?.reply_to_message?.from?.id !== ctx.botInfo.id && !raw.toLowerCase().includes(`@${ctx.botInfo.username.toLowerCase()}`)) return true;
    }
    await answerCallback(ctx);
    if (command === "work" && !service.configured()) {
      await ctx.reply("💼 Рабочий режим включён.");
      return true;
    }
    await execute(ctx, actor, command, args, registry, plugin, text);
    return true;
  }

  return {
    service,
    /** Один обработчик владеет сообщением; очередь отдельно для лички и каждой темы группы. */
    async handle(ctx, workAllowed) {
      const actor = actorFor(ctx);
      const key = actor?.isGroup ? `group:${actor.chatId}:${actor.threadId || 0}` : `private:${actor?.userId}`;
      const previous = queues.get(key) || Promise.resolve();
      const task = previous.catch(() => {}).then(async () => {
        try { return await handle(ctx, workAllowed); }
        catch (error) {
          await answerCallback(ctx);
          if (!(error instanceof FunError)) logError("Ошибка фан-режима:", error);
          await ctx.reply(error instanceof FunError ? error.message : unavailable().message).catch(() => {});
          return true;
        }
      });
      queues.set(key, task);
      try { return await task; } finally { if (queues.get(key) === task) queues.delete(key); }
    }
  };
}

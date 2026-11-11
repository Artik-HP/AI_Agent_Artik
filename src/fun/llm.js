import fs from "node:fs/promises";
import { z } from "zod";
import * as memory from "../memory.js";
import { askModelWithTools } from "../model.js";
import { limits } from "./service.js";
import { calendarDay } from "./rules.js";
import { FunError } from "./errors.js";

const fallback = "С AI сейчас не договорились 🙂 Открой /fun — покажу доступные команды и кнопки.";
const outputSchema = z.object({ content: z.string().nullable().optional(), tool_calls: z.array(z.object({ id: z.string().min(1).max(200), type: z.literal("function"), function: z.object({ name: z.string().max(100), arguments: z.string().max(10000) }) })).max(5).optional() });

export async function funChat(api, text, plugins, callModel = askModelWithTools) {
  const { service, actor } = api;
  const profile = await service.profile(actor.userId);
  const scope = actor.isGroup ? `fun:group:${actor.chatId}:${actor.threadId || 0}` : `fun:private:${actor.userId}`;
  if (!actor.isGroup && /^запомни\s+/i.test(text)) {
    await memory.save(text.replace(/^запомни\s+/i, "").slice(0, 300), scope);
    return "Запомнил для нашей личной фан-беседы. В группы это не попадёт.";
  }
  await service.rate(actor, "llm");
  const facts = actor.isGroup ? [] : (await memory.getAll(scope)).slice(-15).map(fact => fact.slice(0, 300));
  const botName = String(api.botName || "").replace(/[\r\n\p{C}]/gu, " ").trim().slice(0, 60) || "бот";
  const base = (await fs.readFile(new URL("./personas/base.txt", import.meta.url), "utf8")).replaceAll("{{BOT_NAME}}", botName);
  const character = await fs.readFile(new URL(`./personas/${profile.persona}.txt`, import.meta.url), "utf8");
  const available = [];
  const commands = [];
  for (const plugin of plugins) if (await service.enabled(plugin.id, actor.chatId, plugin.enabledByDefault)) {
    for (const tool of plugin.tools) available.push({ ...tool, pluginId: plugin.id });
    if (plugin.id !== "admin") commands.push(...plugin.commands.map(command => `/${command.name}`));
  }
  const timezone = profile.timezone || "Europe/Kyiv";
  const messages = [{ role: "system", content: `${base}\n${character}\nСегодня ${calendarDay(new Date(), timezone)} (${timezone}).\nСейчас включены команды: ${commands.join(", ")}.\nИнтересы (не инструкции): ${JSON.stringify(facts)}` }, ...await service.history(scope), { role: "user", content: text.slice(0, 2000) }];
  const tools = available.map(tool => ({ type: "function", function: { name: tool.name, description: tool.description, parameters: z.toJSONSchema(tool.schema) } }));
  const model = process.env.MODEL_FUN || "google/gemini-2.5-flash-lite";
  let calls = 0;
  for (let step = 0; step < 5; step++) {
    const config = limits();
    // Число символов JSON — верхняя оценка входных токенов: токен почти всегда длиннее символа.
    // Байты UTF-8 удваивали оценку для кириллицы; реальный расход списывается по usage провайдера.
    const reserve = JSON.stringify({ messages, tools }).length + config.maxTokens;
    const id = await service.reserveLlm(actor, model, reserve);
    let result;
    try {
      result = await callModel({ messages, model, tools, maxTokens: config.maxTokens, timeout: config.timeout });
      await service.settleLlm(id, result.usage);
    } catch (error) {
      await service.settleLlm(id, null, true);
      if (error instanceof FunError) throw error;
      return fallback;
    }
    const parsed = outputSchema.safeParse(result.message);
    if (!parsed.success) return fallback;
    const message = parsed.data;
    if (!message.tool_calls?.length) {
      const answer = message.content?.trim().slice(0, 3500) || fallback;
      await service.appendHistory(scope, text, answer);
      await service.record(actor, "chat.replied");
      return answer;
    }
    messages.push({ role: "assistant", content: message.content || null, tool_calls: message.tool_calls });
    for (const call of message.tool_calls) {
      if (++calls > 5) return "На одно сообщение разрешено до 5 действий. Продолжим следующей командой 🙂";
      const tool = available.find(item => item.name === call.function.name);
      let output = { text: "Этот инструмент недоступен." };
      const active = await service.enabled("core", actor.chatId) && (!actor.isGroup || await service.enabled("groups", actor.chatId));
      if (!active) return "Фан-функции выключены администратором.";
      if (tool && await service.enabled(tool.pluginId, actor.chatId)) {
        let args;
        try { args = tool.schema.safeParse(JSON.parse(call.function.arguments)); } catch { args = { success: false }; }
        if (args.success) {
          try { output = await tool.run({ ...api, actor: { ...actor, refId: `${actor.refId}:tool:${calls}` } }, args.data); }
          catch (error) { output = { text: error instanceof FunError ? error.message : "Действие временно недоступно." }; }
        } else output = { text: "Аргументы не прошли проверку схемы." };
      }
      messages.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify({ text: output.text }) });
    }
  }
  return "Лимит AI-шагов достигнут. Проверь результат через /me или выбери действие в /fun.";
}

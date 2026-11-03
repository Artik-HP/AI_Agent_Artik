import { z } from "zod";

export const personas = { buddy: "🙂 Свой человек", professor: "🧠 Ироничный профессор", captain: "🚀 Капитан", cat: "🐈 Кот-философ" };
async function persona({ service, actor }, args = "") {
  if (args) await service.setPersona(actor, args);
  const current = (await service.profile(actor.userId)).persona;
  return { text: `${args ? "Характер выбран" : "Характер бота"}: ${personas[current]}.\nМеняется только фан-режим.`, buttons: Object.entries(personas).map(([id, title]) => [{ title, command: "persona", args: id }]) };
}
export default {
  id: "persona", title: "🎭 Характер бота", enabledByDefault: true,
  commands: [{ name: "persona", title: "🎭 Характер бота", menu: true, run: persona, validate: args => !args || Object.hasOwn(personas, args) }], callbacks: ["persona"], migrations: [],
  tools: [{ name: "fun_persona", description: "Выбрать характер фан-бота по явной просьбе пользователя.", schema: z.object({ persona: z.enum(["buddy", "professor", "captain", "cat"]) }).strict(), run: (api, args) => persona(api, args.persona) }]
};

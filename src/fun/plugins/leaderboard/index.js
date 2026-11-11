import { z } from "zod";

async function top(api, args = "") {
  const local = args === "chat" || (api.actor.isGroup && args !== "global");
  const rows = await api.service.top(api.actor, local);
  return { text: `🏆 ${local ? "Рейтинг этого чата" : "Общий рейтинг"}\n${rows.map((p, i) => `${i + 1}. ${p.display_name} — ${p.xp} XP, ур. ${p.level}`).join("\n") || "Пока пусто. Самое время начать!"}`, buttons: [[{ title: "🌍 Общий", command: "top", args: "global" }, { title: "👥 Этот чат", command: "top", args: "chat" }]] };
}

export default {
  id: "leaderboard", title: "🏆 Рейтинг", enabledByDefault: true,
  commands: [{ name: "top", title: "🏆 Рейтинг", menu: true, run: top, validate: args => ["", "chat", "global"].includes(args) }], callbacks: ["top"], migrations: [],
  tools: [{ name: "fun_top", description: "Рейтинг по XP в текущем чате или общий.", schema: z.object({ scope: z.enum(["chat", "global"]) }).strict(), run: (api, args) => top(api, args.scope) }]
};

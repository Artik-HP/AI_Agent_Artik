import { achievementRules } from "./rules.js";

export default {
  id: "achievements", title: "🏅 Ачивки", enabledByDefault: true,
  commands: [{ name: "achievements", title: "🏅 Ачивки", menu: true, async run({ service, actor }) {
    const owned = new Set((await service.profile(actor.userId)).achievements.map(a => a.id));
    return { text: `🏅 Коллекция достижений\n${achievementRules.map(a => `${owned.has(a.id) ? "✅" : "▫️"} ${a.title}`).join("\n")}` };
  } }], callbacks: ["achievements"], tools: [], migrations: []
};

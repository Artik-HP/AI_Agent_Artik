import { z } from "zod";

async function profile({ service, actor }) {
  const p = await service.profile(actor.userId);
  return { text: `👤 ${p.display_name}\nУровень: ${p.level} · XP: ${p.xp}\nМонеты: ${p.coins} 🪙 · Стрик: ${p.streak}\nПерсонаж: ${p.persona}\nАчивки (${p.achievements.length}/14): ${p.achievements.map(a => a.title).join(", ") || "всё впереди"}\nМонеты только игровые: купить или вывести их нельзя.` };
}

export default {
  id: "profile", title: "👤 Мой профиль", enabledByDefault: true,
  commands: [{ name: "me", title: "👤 Мой профиль", menu: true, run: profile }],
  callbacks: ["me"], migrations: [],
  tools: [{ name: "fun_profile", description: "Показать настоящие XP, уровень, монеты и ачивки текущего пользователя.", schema: z.object({}).strict(), run: profile }]
};

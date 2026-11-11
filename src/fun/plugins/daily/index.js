import { z } from "zod";

async function daily({ service, actor }) {
  const reward = await service.claimDaily(actor);
  return { text: reward ? `🎁 +${reward.coins} монет и +20 XP! Стрик: ${reward.streak}.\nЗавтра будет ещё повод заглянуть.` : "Сегодняшний бонус уже у тебя 🙂 Следующий — после полуночи по твоему часовому поясу." };
}

export default {
  id: "daily", title: "🎁 Ежедневный бонус", enabledByDefault: true,
  commands: [{ name: "daily", title: "🎁 Забрать бонус", menu: true, run: daily }], callbacks: ["daily"], migrations: [],
  tools: [{ name: "fun_daily", description: "Забрать ежедневный бонус. Сумму, XP и право на награду вычисляет сервер.", schema: z.object({}).strict(), run: daily }]
};

export default {
  id: "admin", title: "Администрирование", enabledByDefault: true,
  commands: [{ name: "admin", title: "Администрирование", async run({ service, actor, featureIds }, args = "") {
    if (args) {
      const match = args.match(/^(on|off) ([a-z][a-z0-9_-]*)(?: (-?\d+))?$/);
      if (!match || !featureIds.includes(match[2]) || match[2] === "admin") return { text: "Формат: /admin on|off <фича> [chat_id]. Фичи: " + featureIds.filter(id => id !== "admin").join(", ") };
      await service.setFlag(match[2], match[1] === "on", match[3] || "0");
      await service.record(actor, "admin.flag_changed", { feature: match[2], enabled: match[1] === "on", chatId: match[3] || "0" });
    }
    const { activity, features, costs, flags } = await service.adminStats();
    return { text: `📊 Фан-режим\nАктивные: день ${activity.dau}, неделя ${activity.wau}\nLLM сегодня (UTC): $${Number(costs.usd).toFixed(6)}; запросов без точной стоимости: ${costs.unknown}\nТоп: ${features.map(f => `${f.feature}: ${f.uses}`).join(", ") || "нет данных"}\nФлаги:\n${flags.map(f => `${f.enabled ? "✅" : "⛔"} ${f.feature_id} (${f.chat_id === "0" ? "везде" : f.chat_id})`).join("\n")}\n/admin off daily — выключить бонус без деплоя.` };
  } }], callbacks: [], tools: [], migrations: []
};

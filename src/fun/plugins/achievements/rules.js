export const achievementRules = [
  ["hello", "Человек обнаружен", p => (p.stats["profile.created"] || 0) >= 1],
  ["daily_first", "Зашёл за печенькой", p => (p.stats["daily.claimed"] || 0) >= 1],
  ["streak_3", "Уже почти привычка", p => p.streak >= 3],
  ["streak_7", "Неделя без пропажи", p => p.streak >= 7],
  ["streak_14", "Бот начал узнавать шаги", p => p.streak >= 14],
  ["streak_30", "Местный житель", p => p.streak >= 30],
  ["xp_100", "Опытный зависатель", p => p.xp >= 100],
  ["xp_500", "Профессор досуга", p => p.xp >= 500],
  ["coins_100", "Копилка зазвенела", p => p.coins >= 100],
  ["coins_500", "Виртуальный магнат", p => p.coins >= 500],
  ["persona", "Режиссёр характера", p => (p.stats["persona.changed"] || 0) >= 1],
  ["company", "Пришёл с компанией", p => (p.stats["group.visited"] || 0) >= 1],
  ["top", "Просто посмотреть рейтинг", p => (p.stats["leaderboard.viewed"] || 0) >= 1],
  ["chat", "Разговор завязался", p => (p.stats["chat.replied"] || 0) >= 1]
].map(([id, title, check]) => ({ id, title, check }));

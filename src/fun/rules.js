export function levelForXp(xp) {
  return 1 + Math.floor(Math.sqrt(xp / 100));
}

export function calendarDay(now, timezone = "Europe/Kyiv") {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const get = type => parts.find(part => part.type === type).value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Чистый редьюсер ежедневной награды: сутки календарные, сумма задаётся сервером. */
export function dailyReward(profile, now = new Date()) {
  const today = calendarDay(now, profile.timezone);
  const previous = profile.last_daily_date;
  if (previous === today || (previous && previous > today)) return null;
  const distance = previous ? (Date.parse(today) - Date.parse(previous)) / 86400000 : Infinity;
  const streak = distance === 1 ? profile.streak + 1 : 1;
  return { day: today, streak, coins: 20 + Math.min(streak - 1, 6) * 5 };
}

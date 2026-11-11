import { levelForXp } from "./rules.js";
import { achievementRules } from "./plugins/achievements/rules.js";

/** Подписчики работают в транзакции события; квитанции защищают от повторных наград. */
const subscriptions = [
  { id: "xp", async run(client, event, profile) {
    const xp = event.type === "daily.claimed" ? 20 : 0;
    profile.xp += xp;
    profile.level = levelForXp(profile.xp);
    await client.query("UPDATE fun_profiles SET xp=$2, level=$3 WHERE user_id=$1", [profile.user_id, profile.xp, profile.level]);
  } },
  { id: "achievements", async run(client, event, profile) {
    const flags = (await client.query("SELECT enabled FROM feature_flags WHERE feature_id='achievements' AND chat_id IN(0,$1)", [event.chat_id])).rows;
    if (flags.some(flag => !flag.enabled)) return;
    for (const rule of achievementRules) {
      if (rule.check(profile)) await client.query("INSERT INTO user_achievements(user_id,achievement_id) VALUES($1,$2) ON CONFLICT DO NOTHING", [profile.user_id, rule.id]);
    }
  } }
];

export async function emitEvent(client, { userId, chatId, type, refId, data = {} }) {
  const event = (await client.query(`INSERT INTO fun_events(user_id,chat_id,type,ref_id,data)
    VALUES($1,$2,$3,$4,$5) ON CONFLICT(ref_id) DO NOTHING RETURNING *`, [userId, chatId, type, refId, JSON.stringify(data)])).rows[0];
  if (!event) return false;
  const profile = (await client.query("SELECT * FROM fun_profiles WHERE user_id=$1 FOR UPDATE", [userId])).rows[0];
  profile.xp = Number(profile.xp);
  profile.coins = Number(profile.coins);
  profile.stats[type] = (profile.stats[type] || 0) + 1;
  await client.query("UPDATE fun_profiles SET stats=$2 WHERE user_id=$1", [userId, JSON.stringify(profile.stats)]);
  for (const subscriber of subscriptions) {
    const receipt = await client.query("INSERT INTO fun_event_effects(event_id,consumer) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING event_id", [event.id, subscriber.id]);
    if (receipt.rowCount) await subscriber.run(client, event, profile);
  }
  return true;
}

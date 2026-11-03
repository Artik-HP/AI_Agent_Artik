import { randomBytes, randomUUID } from "node:crypto";
import { dbQuery, dbTransaction, isDatabaseConfigured } from "../database.js";
import { emitEvent } from "./events.js";
import { calendarDay, dailyReward } from "./rules.js";
import { FunError, unavailable } from "./errors.js";
import { logError } from "../utils/logger.js";

let missingSchemaLogged = false;
const profileSql = "SELECT p.*, to_char(last_daily_date,'YYYY-MM-DD') AS last_daily_date FROM fun_profiles p WHERE user_id=$1";
const numericProfile = row => row && ({ ...row, coins: Number(row.coins), xp: Number(row.xp) });

export function limits() {
  const integer = (key, fallback, max) => {
    const value = Number(process.env[key]);
    return Number.isSafeInteger(value) && value > 0 ? Math.min(value, max) : fallback;
  };
  return {
    requests: integer("FUN_REQUESTS_PER_MINUTE", 20, 120),
    llmRequests: integer("FUN_LLM_REQUESTS_PER_MINUTE", 6, 20),
    // Явный 0 снимает дневной лимит; пустая строка тоже даёт Number()=0, поэтому сравниваем текст.
    dailyTokens: process.env.FUN_DAILY_TOKEN_LIMIT?.trim() === "0" ? Number.MAX_SAFE_INTEGER : integer("FUN_DAILY_TOKEN_LIMIT", 50000, 1000000),
    maxTokens: integer("FUN_MAX_TOKENS", 500, 2000),
    timeout: integer("FUN_LLM_TIMEOUT_MS", 30000, 60000)
  };
}

/** Все идентификаторы и суммы поступают от сервера; модель не выбирает владельца операции. */
export class FunService {
  constructor({ query = dbQuery, transaction = dbTransaction, configured = isDatabaseConfigured, now = () => new Date() } = {}) {
    this.query = query;
    this.transaction = transaction;
    this.configured = configured;
    this.now = now;
  }

  async enabled(id, chatId, fallback = true) {
    if (!this.configured()) throw unavailable();
    const { rows } = await this.query("SELECT chat_id,enabled FROM feature_flags WHERE feature_id=$1 AND chat_id IN (0,$2)", [id, chatId]);
    return rows.length ? rows.every(row => row.enabled) : fallback;
  }

  async touch(ctx) {
    return this.transaction(async client => {
      const created = await client.query("INSERT INTO fun_profiles(user_id,display_name) VALUES($1,$2) ON CONFLICT DO NOTHING RETURNING user_id", [ctx.userId, ctx.displayName]);
      await client.query("SELECT user_id FROM fun_profiles WHERE user_id=$1 FOR UPDATE", [ctx.userId]);
      await client.query("UPDATE fun_profiles SET display_name=$2 WHERE user_id=$1", [ctx.userId, ctx.displayName]);
      if (created.rowCount) await emitEvent(client, { ...ctx, type: "profile.created", refId: `profile:${ctx.userId}` });
      if (ctx.isGroup) {
        await client.query("INSERT INTO fun_chat_members(chat_id,user_id) VALUES($1,$2) ON CONFLICT(chat_id,user_id) DO UPDATE SET last_seen_at=now()", [ctx.chatId, ctx.userId]);
        await emitEvent(client, { ...ctx, type: "group.visited", refId: `${ctx.refId}:group` });
      }
    });
  }

  async mode(userId) {
    if (!this.configured()) return "work";
    try {
      const row = (await this.query("SELECT mode FROM fun_profiles WHERE user_id=$1", [userId])).rows[0];
      return row?.mode || "work";
    } catch (error) {
      // Без схемы фан-режима (не выполнен npm run migrate) пользователь не может быть в фане — рабочий режим не блокируем.
      // Сбои соединения пробрасываем: по ним нельзя понять, в каком режиме пользователь.
      if (error?.code !== "42P01") throw error;
      if (!missingSchemaLogged) logError("Таблицы фан-режима не найдены, выполни npm run migrate:", error);
      missingSchemaLogged = true;
      return "work";
    }
  }

  async setMode(ctx, mode) {
    if (!["fun", "work"].includes(mode)) throw new FunError("Неизвестный режим.");
    await this.transaction(async client => {
      await client.query("UPDATE fun_profiles SET mode=$2 WHERE user_id=$1", [ctx.userId, mode]);
      await emitEvent(client, { ...ctx, type: "mode.changed", refId: `${ctx.refId}:mode`, data: { mode } });
    });
  }

  async profile(userId) {
    const profile = numericProfile((await this.query(profileSql, [userId])).rows[0]);
    if (!profile) throw unavailable();
    profile.achievements = (await this.query("SELECT a.id,a.title FROM user_achievements ua JOIN achievements a ON a.id=ua.achievement_id WHERE ua.user_id=$1 ORDER BY ua.created_at,a.id", [userId])).rows;
    return profile;
  }

  async record(ctx, type, data = {}) {
    return this.transaction(client => emitEvent(client, { ...ctx, type, refId: `${ctx.refId}:${type}`, data }));
  }

  async changeCoins(userId, delta, reason, refId, client) {
    if (!Number.isSafeInteger(delta) || delta === 0 || Math.abs(delta) > 1000000000 || !/^[a-z][a-z._:-]{0,70}$/.test(reason) || typeof refId !== "string" || !refId || refId.length > 200) throw new FunError("Некорректная операция с монетами.");
    if (!client) return this.transaction(connection => this.changeCoins(userId, delta, reason, refId, connection));
    const inserted = await client.query("INSERT INTO coin_ledger(user_id,delta,reason,ref_id) VALUES($1,$2,$3,$4) ON CONFLICT(user_id,ref_id) DO NOTHING RETURNING id", [userId, delta, reason, refId]);
    if (!inserted.rowCount) {
      const previous = (await client.query("SELECT delta,reason FROM coin_ledger WHERE user_id=$1 AND ref_id=$2", [userId, refId])).rows[0];
      if (Number(previous.delta) !== delta || previous.reason !== reason) throw new FunError("Идентификатор операции уже использован.");
      return false;
    }
    const updated = await client.query("UPDATE fun_profiles SET coins=coins+$2 WHERE user_id=$1 AND coins+$2 BETWEEN 0 AND 9007199254740991 RETURNING coins", [userId, delta]);
    if (!updated.rowCount) throw new FunError("Недостаточно монет или достигнут лимит баланса.");
    return true;
  }

  async claimDaily(ctx) {
    return this.transaction(async client => {
      const profile = numericProfile((await client.query(`${profileSql} FOR UPDATE`, [ctx.userId])).rows[0]);
      const reward = dailyReward(profile, this.now());
      if (!reward) return null;
      await this.changeCoins(ctx.userId, reward.coins, "daily", `daily:${reward.day}`, client);
      await client.query("UPDATE fun_profiles SET streak=$2,last_daily_date=$3,last_daily_at=$4 WHERE user_id=$1", [ctx.userId, reward.streak, reward.day, this.now()]);
      await emitEvent(client, { ...ctx, type: "daily.claimed", refId: `daily:${ctx.userId}:${reward.day}`, data: reward });
      return reward;
    });
  }

  async setPersona(ctx, persona) {
    if (!["buddy", "professor", "captain", "cat"].includes(persona)) throw new FunError("Такого персонажа нет.");
    await this.transaction(async client => {
      await client.query("UPDATE fun_profiles SET persona=$2 WHERE user_id=$1", [ctx.userId, persona]);
      await emitEvent(client, { ...ctx, type: "persona.changed", refId: `${ctx.refId}:persona`, data: { persona } });
    });
  }

  async character(userId) {
    return (await this.query("SELECT sheet FROM fun_characters WHERE user_id=$1", [userId])).rows[0]?.sheet || null;
  }

  /** Лист меняет чистый редьюсер под блокировкой профиля; повтор того же refId ничего не меняет. */
  async saveCharacter(ctx, change) {
    return this.transaction(async client => {
      const profile = (await client.query("SELECT timezone FROM fun_profiles WHERE user_id=$1 FOR UPDATE", [ctx.userId])).rows[0];
      if (!profile) throw unavailable();
      const sheet = (await client.query("SELECT sheet FROM fun_characters WHERE user_id=$1", [ctx.userId])).rows[0]?.sheet || null;
      const refId = `${ctx.refId}:rpg`;
      if ((await client.query("SELECT 1 FROM fun_events WHERE ref_id=$1", [refId])).rowCount) return { sheet, replayed: true };
      const result = change(sheet, { day: calendarDay(this.now(), profile.timezone) });
      if (result.sheet) await client.query("INSERT INTO fun_characters(user_id,sheet) VALUES($1,$2) ON CONFLICT(user_id) DO UPDATE SET sheet=EXCLUDED.sheet,updated_at=now()", [ctx.userId, JSON.stringify(result.sheet)]);
      else await client.query("DELETE FROM fun_characters WHERE user_id=$1", [ctx.userId]);
      await emitEvent(client, { ...ctx, type: result.event, refId, data: result.data });
      return result;
    });
  }

  async top(ctx, local = false) {
    await this.record(ctx, "leaderboard.viewed");
    const { rows } = await this.query(`SELECT p.display_name,p.xp,p.level FROM fun_profiles p
      WHERE NOT $2::boolean OR EXISTS(SELECT 1 FROM fun_chat_members m WHERE m.user_id=p.user_id AND m.chat_id=$1)
      ORDER BY p.xp DESC,p.created_at,p.user_id LIMIT 10`, [ctx.chatId, local]);
    return rows;
  }

  async rate(ctx, kind = "all") {
    const maximum = kind === "llm" ? limits().llmRequests : limits().requests;
    return this.transaction(async client => {
      await client.query("DELETE FROM fun_rate_limits WHERE user_id=$1 AND bucket < now()-interval '2 minutes'", [ctx.userId]);
      const result = await client.query(`INSERT INTO fun_rate_limits(user_id,kind,bucket,count) VALUES($1,$2,date_trunc('minute',now()),1)
        ON CONFLICT(user_id,kind,bucket) DO UPDATE SET count=fun_rate_limits.count+1 WHERE fun_rate_limits.count < $3 RETURNING count`, [ctx.userId, kind, maximum]);
      if (!result.rowCount) throw new FunError("Минутку передохнём 🙂 Лимит запросов обновится в следующую минуту.");
    });
  }

  async claimUpdate(refId) {
    const result = await this.query(`INSERT INTO fun_updates(id,expires_at) VALUES($1,now()+interval '3 minutes')
      ON CONFLICT(id) DO UPDATE SET expires_at=EXCLUDED.expires_at WHERE fun_updates.status='processing' AND fun_updates.expires_at<now() RETURNING id`, [refId]);
    return Boolean(result.rowCount);
  }

  async finishUpdate(refId) {
    await this.query("UPDATE fun_updates SET status='done' WHERE id=$1", [refId]);
  }

  async callback(ctx, pluginId, command, args = "") {
    const id = randomBytes(12).toString("base64url");
    await this.query("INSERT INTO fun_callbacks(id,user_id,chat_id,plugin_id,command,args,expires_at) VALUES($1,$2,$3,$4,$5,$6,now()+interval '1 day')", [id, ctx.userId, ctx.chatId, pluginId, command, args]);
    return `f:${id}`;
  }

  async resolveCallback(ctx, id) {
    return (await this.query("SELECT * FROM fun_callbacks WHERE id=$1 AND user_id=$2 AND chat_id=$3 AND expires_at>now()", [id, ctx.userId, ctx.chatId])).rows[0];
  }

  async history(scope) {
    return (await this.query("SELECT history FROM fun_conversations WHERE scope=$1", [scope])).rows[0]?.history || [];
  }

  async appendHistory(scope, user, assistant) {
    await this.transaction(async client => {
      await client.query("INSERT INTO fun_conversations(scope) VALUES($1) ON CONFLICT DO NOTHING", [scope]);
      const row = (await client.query("SELECT history FROM fun_conversations WHERE scope=$1 FOR UPDATE", [scope])).rows[0];
      const history = [...row.history, { role: "user", content: user.slice(0, 2000) }, { role: "assistant", content: assistant.slice(0, 3000) }].slice(-10);
      await client.query("UPDATE fun_conversations SET history=$2 WHERE scope=$1", [scope, JSON.stringify(history)]);
    });
  }

  async reserveLlm(ctx, model, tokens) {
    const id = randomUUID();
    const day = this.now().toISOString().slice(0, 10);
    await this.transaction(async client => {
      await client.query("INSERT INTO fun_usage_days(user_id,day) VALUES($1,$2) ON CONFLICT DO NOTHING", [ctx.userId, day]);
      const result = await client.query(`UPDATE fun_usage_days SET reserved_tokens=reserved_tokens+$3 WHERE user_id=$1 AND day=$2
        AND used_tokens+reserved_tokens+$3 <= $4 RETURNING user_id`, [ctx.userId, day, tokens, limits().dailyTokens]);
      if (!result.rowCount) throw new FunError("Дневной лимит AI закончился. Доступные команды и кнопки — в /fun.");
      await client.query("INSERT INTO fun_llm_requests(id,user_id,chat_id,day,model,reserved_tokens) VALUES($1,$2,$3,$4,$5,$6)", [id, ctx.userId, ctx.chatId, day, model, tokens]);
    });
    return id;
  }

  async settleLlm(id, usage, failed = false) {
    await this.transaction(async client => {
      const request = (await client.query("SELECT * FROM fun_llm_requests WHERE id=$1 FOR UPDATE", [id])).rows[0];
      if (!request || request.status !== "reserved") return;
      // Неопределённый расход считается по полному резерву; сбой не даёт бесплатных повторов.
      const reported = usage?.total_tokens;
      const tokens = Number.isSafeInteger(reported) && reported >= 0 ? reported : request.reserved_tokens;
      const cost = typeof usage?.cost === "number" && Number.isFinite(usage.cost) && usage.cost >= 0 ? usage.cost : null;
      await client.query("UPDATE fun_llm_requests SET status=$2,used_tokens=$3,cost_usd=$4,completed_at=now() WHERE id=$1", [id, failed ? "failed" : "complete", tokens, cost]);
      await client.query("UPDATE fun_usage_days SET reserved_tokens=reserved_tokens-$3,used_tokens=used_tokens+$4,cost_usd=cost_usd+$5 WHERE user_id=$1 AND day=$2", [request.user_id, request.day, request.reserved_tokens, tokens, cost || 0]);
    });
  }

  async adminStats() {
    const activity = (await this.query("SELECT count(DISTINCT user_id) FILTER(WHERE created_at>now()-interval '1 day') AS dau,count(DISTINCT user_id) AS wau FROM fun_events WHERE created_at>now()-interval '7 days'")).rows[0];
    const features = (await this.query("SELECT split_part(type,'.',1) AS feature,count(*) AS uses FROM fun_events WHERE created_at>now()-interval '1 day' GROUP BY 1 ORDER BY 2 DESC LIMIT 5")).rows;
    const costs = (await this.query("SELECT coalesce(sum(cost_usd),0) AS usd,count(*) FILTER(WHERE cost_usd IS NULL) AS unknown FROM fun_llm_requests WHERE created_at>=date_trunc('day',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'")).rows[0];
    const flags = (await this.query("SELECT * FROM feature_flags ORDER BY feature_id,chat_id")).rows;
    return { activity, features, costs, flags };
  }

  async setFlag(id, enabled, chatId = "0") {
    await this.query("INSERT INTO feature_flags(feature_id,chat_id,enabled) VALUES($1,$2,$3) ON CONFLICT(feature_id,chat_id) DO UPDATE SET enabled=EXCLUDED.enabled,updated_at=now()", [id, chatId, enabled]);
  }
}

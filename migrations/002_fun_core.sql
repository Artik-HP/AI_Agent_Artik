CREATE TABLE fun_profiles (
  user_id BIGINT PRIMARY KEY CHECK(user_id > 0),
  display_name TEXT NOT NULL,
  mode TEXT NOT NULL DEFAULT 'work' CHECK(mode IN ('work','fun')),
  persona TEXT NOT NULL DEFAULT 'buddy' CHECK(persona IN ('buddy','professor','captain','cat')),
  timezone TEXT NOT NULL DEFAULT 'Europe/Kyiv',
  xp BIGINT NOT NULL DEFAULT 0 CHECK(xp BETWEEN 0 AND 9007199254740991),
  level INTEGER NOT NULL DEFAULT 1 CHECK(level > 0),
  coins BIGINT NOT NULL DEFAULT 0 CHECK(coins BETWEEN 0 AND 9007199254740991),
  streak INTEGER NOT NULL DEFAULT 0 CHECK(streak >= 0),
  last_daily_at TIMESTAMPTZ,
  last_daily_date DATE,
  stats JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE coin_ledger (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES fun_profiles(user_id),
  delta BIGINT NOT NULL CHECK(delta <> 0),
  reason TEXT NOT NULL,
  ref_id TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE(user_id,ref_id)
);
CREATE FUNCTION fun_ledger_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'coin_ledger is append-only'; END $$;
CREATE TRIGGER fun_ledger_no_changes BEFORE UPDATE OR DELETE ON coin_ledger FOR EACH ROW EXECUTE FUNCTION fun_ledger_immutable();
CREATE TRIGGER fun_ledger_no_truncate BEFORE TRUNCATE ON coin_ledger FOR EACH STATEMENT EXECUTE FUNCTION fun_ledger_immutable();
CREATE TABLE achievements(id TEXT PRIMARY KEY, title TEXT NOT NULL);
INSERT INTO achievements(id,title) VALUES
 ('hello','Человек обнаружен'),('daily_first','Зашёл за печенькой'),
 ('streak_3','Уже почти привычка'),('streak_7','Неделя без пропажи'),
 ('streak_14','Бот начал узнавать шаги'),('streak_30','Местный житель'),
 ('xp_100','Опытный зависатель'),('xp_500','Профессор досуга'),
 ('coins_100','Копилка зазвенела'),('coins_500','Виртуальный магнат'),
 ('persona','Режиссёр характера'),('company','Пришёл с компанией'),
 ('top','Просто посмотреть рейтинг'),('chat','Разговор завязался');
CREATE TABLE user_achievements(
 user_id BIGINT NOT NULL REFERENCES fun_profiles(user_id), achievement_id TEXT NOT NULL REFERENCES achievements(id),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(user_id,achievement_id)
);
CREATE TABLE fun_chat_members(
 chat_id BIGINT NOT NULL, user_id BIGINT NOT NULL REFERENCES fun_profiles(user_id),
 last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(chat_id,user_id)
);
CREATE TABLE feature_flags(
 feature_id TEXT NOT NULL, chat_id BIGINT NOT NULL DEFAULT 0, enabled BOOLEAN NOT NULL,
 updated_at TIMESTAMPTZ NOT NULL DEFAULT now(), PRIMARY KEY(feature_id,chat_id)
);
INSERT INTO feature_flags(feature_id,enabled) VALUES
 ('core',true),('groups',true),('profile',true),('daily',true),('leaderboard',true),('persona',true),('achievements',true),('admin',true);
CREATE TABLE fun_events(
 id BIGSERIAL PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES fun_profiles(user_id), chat_id BIGINT NOT NULL,
 type TEXT NOT NULL, ref_id TEXT NOT NULL UNIQUE, data JSONB NOT NULL DEFAULT '{}', created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX fun_events_date_type ON fun_events(created_at,type);
CREATE TABLE fun_event_effects(
 event_id BIGINT NOT NULL REFERENCES fun_events(id), consumer TEXT NOT NULL, PRIMARY KEY(event_id,consumer)
);
CREATE TABLE fun_callbacks(
 id TEXT PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES fun_profiles(user_id), chat_id BIGINT NOT NULL,
 plugin_id TEXT NOT NULL, command TEXT NOT NULL, args TEXT NOT NULL DEFAULT '', expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX fun_callbacks_expiry ON fun_callbacks(expires_at);
CREATE TABLE fun_updates(
 id TEXT PRIMARY KEY, status TEXT NOT NULL DEFAULT 'processing' CHECK(status IN ('processing','done')),
 expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE fun_rate_limits(
 user_id BIGINT NOT NULL REFERENCES fun_profiles(user_id), kind TEXT NOT NULL,
 bucket TIMESTAMPTZ NOT NULL, count INTEGER NOT NULL, PRIMARY KEY(user_id,kind,bucket)
);
CREATE TABLE fun_usage_days(
 user_id BIGINT NOT NULL REFERENCES fun_profiles(user_id), day DATE NOT NULL,
 used_tokens BIGINT NOT NULL DEFAULT 0 CHECK(used_tokens>=0), reserved_tokens BIGINT NOT NULL DEFAULT 0 CHECK(reserved_tokens>=0),
 cost_usd NUMERIC(18,8) NOT NULL DEFAULT 0, PRIMARY KEY(user_id,day)
);
CREATE TABLE fun_llm_requests(
 id UUID PRIMARY KEY, user_id BIGINT NOT NULL REFERENCES fun_profiles(user_id), chat_id BIGINT NOT NULL,
 day DATE NOT NULL, model TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'reserved',
 reserved_tokens INTEGER NOT NULL, used_tokens INTEGER, cost_usd NUMERIC(18,8),
 created_at TIMESTAMPTZ NOT NULL DEFAULT now(), completed_at TIMESTAMPTZ
);
CREATE INDEX fun_llm_requests_date ON fun_llm_requests(created_at);
CREATE TABLE fun_conversations(scope TEXT PRIMARY KEY, history JSONB NOT NULL DEFAULT '[]');

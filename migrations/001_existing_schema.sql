-- Исходная схема: принятие существующих таблиц без удаления данных.
CREATE TABLE IF NOT EXISTS memories (
id SERIAL PRIMARY KEY,
chat_id TEXT NOT NULL,
content TEXT NOT NULL,
importance INTEGER DEFAULT 1,
created_at TIMESTAMPTZ DEFAULT NOW()
);

ALTER TABLE memories
ADD COLUMN IF NOT EXISTS importance INTEGER DEFAULT 1;

ALTER TABLE memories
ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();

CREATE INDEX IF NOT EXISTS memories_chat_created_idx
ON memories (chat_id, created_at, id);

CREATE TABLE IF NOT EXISTS projects (
id SERIAL PRIMARY KEY,
chat_id TEXT NOT NULL,
name TEXT NOT NULL,
stack TEXT NOT NULL DEFAULT '',
status TEXT NOT NULL DEFAULT 'новый',
tasks JSONB NOT NULL DEFAULT '[]',
created_at TIMESTAMPTZ DEFAULT NOW(),
updated_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS projects_chat_idx
ON projects (chat_id, name);

CREATE TABLE IF NOT EXISTS bot_users (
telegram_id BIGINT PRIMARY KEY,
username TEXT,
role TEXT NOT NULL DEFAULT 'user',
is_active BOOLEAN NOT NULL DEFAULT true,
created_at TIMESTAMPTZ DEFAULT NOW()
);

DO $$
BEGIN
    IF to_regclass('public.memory') IS NOT NULL THEN
        INSERT INTO memories (chat_id, content, created_at)
        SELECT old_memory.chat_id,
               old_memory.content,
               old_memory.created_at
        FROM memory AS old_memory
        WHERE NOT EXISTS (
            SELECT 1
            FROM memories
            WHERE memories.chat_id = old_memory.chat_id
              AND memories.content = old_memory.content
              AND memories.created_at = old_memory.created_at
        );
    END IF;
END $$;

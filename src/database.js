import { Pool } from "pg";

import { logError, logInfo } from "./utils/logger.js";

/** @type {Pool | null} */
let db = null;
/** @type {Promise<boolean> | null} */
let initPromise = null;

export function isDatabaseConfigured() {
    return Boolean(process.env.DATABASE_URL?.trim());
}

/**
 * @returns {boolean | import("tls").ConnectionOptions}
 */
function getSslConfig() {
    const sslMode = String(process.env.DATABASE_SSL || "").trim().toLowerCase();

    if (["disable", "false", "0", "no"].includes(sslMode)) {
        return false;
    }

    if (["require", "true", "1", "yes"].includes(sslMode)) {
        return {
            rejectUnauthorized: false
        };
    }

    const databaseUrl = process.env.DATABASE_URL || "";
    const urlSslMode = getUrlSslMode(databaseUrl);

    if (["disable", "allow"].includes(urlSslMode)) {
        return false;
    }

    if (["prefer", "require", "verify-ca", "verify-full"].includes(urlSslMode)) {
        return {
            rejectUnauthorized: false
        };
    }

    if (
        databaseUrl.includes(".neon.tech") ||
        /[?&]sslmode=(require|verify-ca|verify-full)/i.test(databaseUrl)
    ) {
        return {
            rejectUnauthorized: false
        };
    }

    return false;
}

/**
 * @param {string} databaseUrl
 * @returns {string}
 */
function getUrlSslMode(databaseUrl) {
    try {
        return String(new URL(databaseUrl).searchParams.get("sslmode") || "")
            .trim()
            .toLowerCase();
    } catch {
        return "";
    }
}

/**
 * @param {string} databaseUrl
 * @returns {string}
 */
function getPoolConnectionString(databaseUrl) {
    try {
        const url = new URL(databaseUrl);
        url.searchParams.delete("sslmode");
        return url.toString();
    } catch {
        return databaseUrl;
    }
}

/**
 * @param {string | undefined} value
 * @param {number} fallback
 * @returns {number}
 */
function getPositiveNumber(value, fallback) {
    const number = Number(value);

    if (!Number.isFinite(number) || number <= 0) {
        return fallback;
    }

    return Math.floor(number);
}

/**
 * @returns {Pool}
 */
function getDatabasePool() {
    if (!isDatabaseConfigured()) {
        throw new Error("DATABASE_URL не указан. PostgreSQL не настроен.");
    }

    if (!db) {
        const databaseUrl = process.env.DATABASE_URL || "";
        const isNeonPooler = databaseUrl.includes("-pooler.");
        const defaultMax = isNeonPooler ? 1 : 5;

        db = new Pool({
            connectionString: getPoolConnectionString(databaseUrl),
            ssl: getSslConfig(),
            max: getPositiveNumber(process.env.DATABASE_POOL_MAX, defaultMax),
            idleTimeoutMillis: getPositiveNumber(
                process.env.DATABASE_IDLE_TIMEOUT_MS,
                30000
            ),
            connectionTimeoutMillis: getPositiveNumber(
                process.env.DATABASE_CONNECTION_TIMEOUT_MS,
                10000
            )
        });
        db.on("error", error => {
            logError("Соединение PostgreSQL в пуле потеряно; следующий запрос создаст новое:", error);
        });
    }

    return db;
}

/**
 * @returns {Promise<{enabled: boolean, provider: string, message: string}>}
 */
export async function getDatabaseStatus() {
    if (!isDatabaseConfigured()) {
        return {
            enabled: false,
            provider: "memory.json",
            message: "PostgreSQL не настроен. Используется memory.json."
        };
    }

    try {
        await initDatabase();

        return {
            enabled: true,
            provider: "Neon PostgreSQL",
            message: "PostgreSQL подключён. Долговременная память хранится в таблице memories."
        };
    } catch (error) {
        const message = error instanceof Error ? error.message : String(error);

        return {
            enabled: true,
            provider: "Neon PostgreSQL",
            message: `PostgreSQL настроен, но подключение не прошло: ${message}`
        };
    }
}

export function getDatabaseConfig() {
    return {
        enabled: isDatabaseConfigured(),
        provider: "Neon PostgreSQL",
        ssl: Boolean(getSslConfig())
    };
}

/**
 * Выполнить SQL-запрос
 * @param {string} sql
 * @param {Array<any>} params
 */
export async function dbQuery(sql, params = []) {
    return getDatabasePool().query(sql, params);
}

/**
 * Все запросы транзакции выполняются на одном соединении, включая pool max=1.
 * @template T
 * @param {(client: import("pg").PoolClient) => Promise<T>} run
 * @returns {Promise<T>}
 */
export async function dbTransaction(run) {
    const client = await getDatabasePool().connect();
    let releaseError;
    try {
        await client.query("BEGIN");
        const result = await run(client);
        await client.query("COMMIT");
        return result;
    } catch (error) {
        try {
            await client.query("ROLLBACK");
        } catch (rollbackError) {
            releaseError = rollbackError;
        }
        throw error;
    } finally {
        client.release(releaseError);
    }
}

/**
 * Проверить подключение и создать таблицы
 */
export async function initDatabase() {
    if (!isDatabaseConfigured()) {
        logInfo("⚠ DATABASE_URL не указан. Используется memory.json");
        return false;
    }

    if (initPromise) {
        return initPromise;
    }

    initPromise = (async () => {
        try {
            const pool = getDatabasePool();

            await pool.query("SELECT NOW();");

            logInfo("✅ PostgreSQL подключён.");

            await pool.query(`
                CREATE TABLE IF NOT EXISTS memories (
                id SERIAL PRIMARY KEY,
                chat_id TEXT NOT NULL,
                content TEXT NOT NULL,
                importance INTEGER DEFAULT 1,
                created_at TIMESTAMPTZ DEFAULT NOW()
            );
            `);

            await pool.query(`
                ALTER TABLE memories
                ADD COLUMN IF NOT EXISTS importance INTEGER DEFAULT 1;
            `);

            await pool.query(`
                ALTER TABLE memories
                ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
            `);

            await pool.query(`
                CREATE INDEX IF NOT EXISTS memories_chat_created_idx
                ON memories (chat_id, created_at, id);
            `);

            await pool.query(`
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
            `);

            await pool.query(`
                CREATE INDEX IF NOT EXISTS projects_chat_idx
                ON projects (chat_id, name);
            `);

            await pool.query(`
                CREATE TABLE IF NOT EXISTS bot_users (
                telegram_id BIGINT PRIMARY KEY,
                username TEXT,
                role TEXT NOT NULL DEFAULT 'user',
                is_active BOOLEAN NOT NULL DEFAULT true,
                created_at TIMESTAMPTZ DEFAULT NOW()
            );
            `);

            await pool.query(`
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
            `);

            logInfo("✅ Таблицы готовы.");

            return true;
        } catch (err) {
            initPromise = null;

            logError("❌ Ошибка PostgreSQL", err);

            throw err;
        }
    })();

    return initPromise;
}

export async function closeDatabase() {
    if (!db) {
        return;
    }

    await db.end();
    db = null;
    initPromise = null;
    logInfo("🔌 PostgreSQL отключён.");
}


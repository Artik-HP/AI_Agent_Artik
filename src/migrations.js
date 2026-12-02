import fs from "node:fs/promises";
import { createHash } from "node:crypto";

export async function migrationFiles() {
  const root = new URL("../migrations/", import.meta.url);
  const entries = await fs.readdir(root, { withFileTypes: true });
  return entries.filter(entry => entry.isFile() && /^\d+.*\.sql$/.test(entry.name))
    .map(entry => entry.name).sort().map(name => ({ id: name, url: new URL(name, root) }));
}

/** Одна транзакция и transaction-level lock совместимы с PgBouncer Neon. */
export async function migrate(transaction, files) {
  const migrations = files || await migrationFiles();
  return transaction(async client => {
    await client.query("SELECT pg_advisory_xact_lock(718240291)");
    await client.query("CREATE TABLE IF NOT EXISTS schema_migrations(id TEXT PRIMARY KEY, checksum TEXT NOT NULL, applied_at TIMESTAMPTZ NOT NULL DEFAULT now())");
    const applied = [];
    for (const file of migrations) {
      const sql = (await fs.readFile(file.url, "utf8")).replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
      const checksum = createHash("sha256").update(sql).digest("hex");
      const old = (await client.query("SELECT checksum FROM schema_migrations WHERE id=$1", [file.id])).rows[0];
      if (old && old.checksum !== checksum) throw new Error(`Изменена применённая миграция: ${file.id}`);
      if (old) continue;
      await client.query(sql);
      await client.query("INSERT INTO schema_migrations(id,checksum) VALUES($1,$2)", [file.id, checksum]);
      applied.push(file.id);
    }
    return applied;
  });
}

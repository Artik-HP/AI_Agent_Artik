import { DatabaseSync, backup } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";

export const schema = `
CREATE TABLE stores(id TEXT PRIMARY KEY, name TEXT NOT NULL, address TEXT NOT NULL, contact TEXT NOT NULL, active INTEGER NOT NULL CHECK(active IN (0,1)));
CREATE TABLE suppliers(id TEXT PRIMARY KEY, name TEXT NOT NULL, contact TEXT NOT NULL);
CREATE TABLE categories(name TEXT PRIMARY KEY);
CREATE TABLE products(id TEXT PRIMARY KEY, sku TEXT NOT NULL UNIQUE, barcode TEXT, name TEXT NOT NULL, category TEXT REFERENCES categories(name), brand TEXT NOT NULL, description TEXT NOT NULL, unit TEXT NOT NULL CHECK(unit IN ('pcs','kg','l')), cost INTEGER NOT NULL CHECK(cost>=0), price INTEGER NOT NULL CHECK(price>=0), minimum INTEGER NOT NULL CHECK(minimum>=0), supplier TEXT REFERENCES suppliers(id), active INTEGER NOT NULL CHECK(active IN(0,1)), tax INTEGER NOT NULL, created TEXT NOT NULL, updated TEXT NOT NULL);
CREATE UNIQUE INDEX product_barcode ON products(barcode) WHERE barcode IS NOT NULL;
CREATE INDEX product_name ON products(name);
CREATE INDEX product_category ON products(category);
CREATE TABLE balances(store TEXT NOT NULL REFERENCES stores(id), product TEXT NOT NULL REFERENCES products(id), qty INTEGER NOT NULL CHECK(qty>=0), value INTEGER NOT NULL CHECK(value>=0), PRIMARY KEY(store,product));
CREATE TABLE store_prices(store TEXT REFERENCES stores(id), product TEXT REFERENCES products(id), price INTEGER NOT NULL CHECK(price>=0), PRIMARY KEY(store,product));
CREATE TABLE documents(id TEXT PRIMARY KEY, kind TEXT NOT NULL, store TEXT NOT NULL REFERENCES stores(id), target TEXT REFERENCES stores(id), status TEXT NOT NULL, created TEXT NOT NULL, total INTEGER NOT NULL, cost INTEGER NOT NULL, discount INTEGER NOT NULL, note TEXT NOT NULL, reference TEXT REFERENCES documents(id), fingerprint TEXT NOT NULL);
CREATE INDEX documents_period ON documents(created,store,kind);
CREATE TABLE lines(id TEXT PRIMARY KEY, document TEXT NOT NULL REFERENCES documents(id), product TEXT NOT NULL REFERENCES products(id), qty INTEGER NOT NULL CHECK(qty>0), amount INTEGER NOT NULL CHECK(amount>=0), cost INTEGER NOT NULL CHECK(cost>=0), discount INTEGER NOT NULL CHECK(discount>=0), source TEXT REFERENCES lines(id));
CREATE INDEX lines_doc ON lines(document);
CREATE INDEX lines_product ON lines(product);
CREATE INDEX lines_source ON lines(source);
CREATE TABLE movements(id INTEGER PRIMARY KEY, document TEXT NOT NULL REFERENCES documents(id), store TEXT NOT NULL REFERENCES stores(id), product TEXT NOT NULL REFERENCES products(id), qty INTEGER NOT NULL, value INTEGER NOT NULL);
CREATE INDEX movements_stock ON movements(store,product);
CREATE TABLE imports(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL UNIQUE, created TEXT NOT NULL, count INTEGER NOT NULL);
CREATE TABLE templates(name TEXT PRIMARY KEY, mapping TEXT NOT NULL);
CREATE TABLE audit(id INTEGER PRIMARY KEY, created TEXT NOT NULL, action TEXT NOT NULL, entity TEXT NOT NULL, details TEXT NOT NULL);
CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT NOT NULL);
PRAGMA user_version=1;`;

export class Database {
  db: DatabaseSync;
  constructor(public file: string) {
    if (file !== ":memory:")
      fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec(
      "PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;",
    );
    const version = this.one<{ user_version: number }>(
      "PRAGMA user_version",
    )?.user_version;
    if (version === 0) this.transaction(() => this.db.exec(schema));
    else if (version !== 1) {
      this.close();
      throw new Error("Версия базы несовместима с приложением");
    }
  }
  all<T>(sql: string, ...params: (string | number | null)[]): T[] {
    return this.db.prepare(sql).all(...params) as unknown as T[];
  }
  one<T>(sql: string, ...params: (string | number | null)[]): T | undefined {
    return this.all<T>(sql, ...params)[0];
  }
  run(sql: string, ...params: (string | number | null)[]) {
    return this.db.prepare(sql).run(...params);
  }
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  async transactionAsync<T>(fn: () => Promise<T>): Promise<T> {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = await fn();
      this.db.exec("COMMIT");
      return value;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }
  async backupTo(file: string) {
    if (
      path.resolve(file).toLowerCase() === path.resolve(this.file).toLowerCase()
    )
      throw new Error("Нельзя перезаписать рабочую базу");
    await backup(this.db, file);
    Database.verify(file);
  }
  static async snapshotFile(source: string, target: string) {
    const db = new DatabaseSync(source, { readOnly: true });
    try {
      await backup(db, target);
    } finally {
      db.close();
    }
    Database.verify(target);
  }
  static verify(file: string) {
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      const check = db.prepare("PRAGMA integrity_check").get() as {
        integrity_check: string;
      };
      const version = db.prepare("PRAGMA user_version").get() as {
        user_version: number;
      };
      if (
        check.integrity_check !== "ok" ||
        version.user_version !== 1 ||
        db.prepare("PRAGMA foreign_key_check").all().length
      )
        throw new Error("Резервная копия повреждена или имеет другую версию");
      // Reject different constraints and unexpected triggers in imported databases.
      const expected = new Database(":memory:");
      try {
        const query =
          "SELECT type,name,sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type,name";
        if (
          JSON.stringify(db.prepare(query).all()) !==
          JSON.stringify(expected.db.prepare(query).all())
        )
          throw new Error("Структура резервной копии несовместима");
      } finally {
        expected.close();
      }
      const broken = db
        .prepare(
          `SELECT b.store FROM balances b LEFT JOIN (SELECT store,product,SUM(qty) q,SUM(value) v FROM movements GROUP BY store,product) m ON m.store=b.store AND m.product=b.product WHERE b.qty<>COALESCE(m.q,0) OR b.value<>COALESCE(m.v,0) LIMIT 1`,
        )
        .get();
      if (broken)
        throw new Error("Остатки резервной копии не соответствуют журналу");
      if (
        db
          .prepare(
            "SELECT m.store FROM movements m LEFT JOIN balances b ON b.store=m.store AND b.product=m.product WHERE b.store IS NULL LIMIT 1",
          )
          .get()
      )
        throw new Error("В копии отсутствуют остатки журнала");
    } finally {
      db.close();
    }
  }
  close() {
    this.db.close();
  }
}

import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import {
  actions,
  type Action,
  type Snapshot,
  type Product,
  type Store,
  type Supplier,
  type Document,
  type Audit,
} from "../shared/contracts.js";
import { brand } from "../shared/brand.js";
import { Database } from "./database.js";
import { Ledger } from "./ledger.js";
import { Analytics } from "./analytics.js";
import { ExcelEngine } from "./excel.js";

export class Service {
  db!: Database;
  ledger!: Ledger;
  analytics!: Analytics;
  excel!: ExcelEngine;
  demo = false;
  constructor(public directory: string) {
    this.open();
  }
  open() {
    this.db = new Database(
      path.join(this.directory, this.demo ? "demo.sqlite" : "storeflow.sqlite"),
    );
    this.db.run(
      "INSERT OR IGNORE INTO settings VALUES(?,?)",
      "dataKind",
      this.demo ? "demo" : "real",
    );
    this.ledger = new Ledger(this.db);
    this.analytics = new Analytics(this.db);
    this.excel = new ExcelEngine(this.ledger);
  }
  snapshot(input: unknown): Snapshot {
    const p = actions.snapshot.parse(input);
    const pattern = "%" + p.search + "%";
    const filter =
      "(name LIKE ? OR sku LIKE ? OR barcode LIKE ?) AND (?='' OR category=?)";
    const args = [pattern, pattern, pattern, p.category, p.category];
    const products = this.db
      .all<Product>(
        `SELECT * FROM products WHERE ${filter} ORDER BY ${p.sort},id LIMIT 100 OFFSET ?`,
        ...args,
        p.page * 100,
      )
      .map((p) => ({
        ...p,
        barcode: p.barcode ?? "",
        category: p.category ?? "",
        active: Boolean(p.active),
      }));
    return {
      brand,
      demo: this.demo,
      products,
      productCount: this.db.one<{ n: number }>(
        `SELECT COUNT(*) n FROM products WHERE ${filter}`,
        ...args,
      )!.n,
      stores: this.db.all<Store>("SELECT * FROM stores ORDER BY name"),
      suppliers: this.db.all<Supplier>("SELECT * FROM suppliers ORDER BY name"),
      balances: this.ledger.balances(p.store),
      documents: this.db.all<Document>(
        "SELECT * FROM documents WHERE (? IS NULL OR store=? OR target=?) AND created>=? AND created<=? ORDER BY created DESC LIMIT 200",
        p.store ?? null,
        p.store ?? null,
        p.store ?? null,
        p.from ?? "0000",
        p.to ?? "9999",
      ),
      audit: this.db.all<Audit>(
        "SELECT * FROM audit ORDER BY id DESC LIMIT 200",
      ),
      metrics: this.analytics.metrics(p),
      settings: Object.fromEntries(
        this.db
          .all<{ key: string; value: string }>("SELECT * FROM settings")
          .map((r) => [r.key, r.value]),
      ),
      imports: this.db.all(
        "SELECT id,created,count FROM imports ORDER BY created DESC LIMIT 100",
      ),
      templates: this.db.all("SELECT * FROM templates"),
    };
  }
  async execute(
    action: Action,
    input: unknown,
    file?: string,
    secondary?: string,
  ): Promise<unknown> {
    // Revalidate at the service boundary even when Electron already checked the payload.
    const schema = actions[action];
    if (!schema) throw new Error("Неизвестная операция");
    schema.parse(input);
    switch (action) {
      case "snapshot":
        return this.snapshot(input);
      case "productSave":
        return this.ledger.saveProduct(actions.productSave.parse(input));
      case "bulkPrice": {
        const p = actions.bulkPrice.parse(input);
        this.ledger.bulkPrice(p.ids, p.price);
        return null;
      }
      case "storeSave":
        return this.ledger.saveStore(actions.storeSave.parse(input));
      case "supplierSave":
        return this.ledger.saveSupplier(actions.supplierSave.parse(input));
      case "post":
        return this.ledger.post(actions.post.parse(input));
      case "returnSale":
        return this.ledger.returnSale(actions.returnSale.parse(input));
      case "receiveTransfer":
        return this.ledger.receiveTransfer(
          actions.receiveTransfer.parse(input).id,
        );
      case "lines":
        return this.ledger.lines(actions.lines.parse(input).id);
      case "settings": {
        const settings = actions.settings.parse(input);
        const old =
          this.db.one<{ value: string }>(
            "SELECT value FROM settings WHERE key='currency'",
          )?.value ?? "UAH";
        if (
          settings.currency !== old &&
          this.db.one("SELECT id FROM documents LIMIT 1")
        )
          throw new Error(
            "Валюту учёта нельзя менять после проведения документов",
          );
        this.db.transaction(() => {
          for (const [key, value] of Object.entries(settings))
            this.db.run(
              "INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
              key,
              value,
            );
        });
        return null;
      }
      case "cancel":
        this.excel.cancelled = true;
        return null;
      case "excelOpen":
        return file ? this.excel.open(file) : null;
      case "excelValidate":
        return this.excel.plan(actions.excelValidate.parse(input)).validation;
      case "excelCommit":
        return this.excel.commitAsync(actions.excelCommit.parse(input));
      case "excelEdit":
        return this.excel.edit(actions.excelEdit.parse(input));
      case "excelRows": {
        const p = actions.excelRows.parse(input);
        const { sheet } = this.excel.getSheet(p.token, p.sheet);
        return {
          headers: sheet.headers,
          rows: sheet.rows.slice(p.offset, p.offset + 20),
          count: sheet.rows.length,
          offset: p.offset,
        };
      }
      case "excelAppend":
        return this.excel.append(actions.excelAppend.parse(input));
      case "excelExport": {
        if (!file) return null;
        const r = this.excel.transform(actions.excelExport.parse(input));
        await this.excel.write(file, r.headers, r.rows);
        return file;
      }
      case "excelCombine": {
        if (!file || !secondary) return null;
        const p = actions.excelCombine.parse(input);
        const second = await this.excel.open(secondary);
        const sheet = this.excel.getSheet(
          second.token,
          second.sheets[0].name,
        ).sheet;
        const r = this.excel.combine(p, sheet);
        await this.excel.write(file, r.headers, r.rows);
        return file;
      }
      case "templateSave": {
        const p = actions.templateSave.parse(input);
        this.db.run(
          "INSERT INTO templates VALUES(?,?) ON CONFLICT(name) DO UPDATE SET mapping=excluded.mapping",
          p.name,
          JSON.stringify(p.mapping),
        );
        return null;
      }
      case "export": {
        if (!file) return null;
        const p = actions.export.parse(input);
        const r = this.analytics.report(p.report, p);
        await this.excel.write(file, r.headers, r.rows);
        return file;
      }
      case "excelSave": {
        if (!file) return null;
        const p = actions.excelSave.parse(input);
        await this.excel.write(file, p.headers, p.rows);
        return file;
      }
      case "backup":
        if (!file) return null;
        if (
          path.dirname(path.resolve(file)).toLowerCase() ===
            path.resolve(this.directory).toLowerCase() &&
          ["storeflow.sqlite", "demo.sqlite"].includes(
            path.basename(file).toLowerCase(),
          )
        )
          throw new Error("Нельзя перезаписать базу приложения");
        await this.db.backupTo(file);
        this.db.run(
          "INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
          "lastBackup",
          new Date().toISOString(),
        );
        return file;
      case "restore":
        if (!file) return null;
        return this.restore(file);
      case "backups": {
        const dir = path.join(this.directory, "backups");
        return fs.existsSync(dir)
          ? fs.readdirSync(dir).filter((s) => s.endsWith(".sqlite"))
          : [];
      }
      case "demo": {
        const enabled = actions.demo.parse(input).enabled;
        if (enabled !== this.demo) {
          this.db.close();
          this.demo = enabled;
          this.open();
          if (enabled && !this.db.one("SELECT id FROM stores LIMIT 1"))
            this.seedDemo();
        }
        return null;
      }
      case "demoReset": {
        if (!this.demo) throw new Error("Можно очистить только демо-базу");
        const dir = path.join(this.directory, "backups");
        fs.mkdirSync(dir, { recursive: true });
        await this.db.backupTo(
          path.join(dir, "demo-before-reset-" + Date.now() + ".sqlite"),
        );
        this.db.close();
        const file = path.join(this.directory, "demo.sqlite");
        fs.renameSync(file, file + ".previous-" + randomUUID());
        this.open();
        this.seedDemo();
        return null;
      }
      case "assistant": {
        const p = actions.assistant.parse(input);
        const m = this.analytics.metrics(p);
        return `Локальная сводка. Выручка: ${(m.revenue / 100).toFixed(2)}. Валовая прибыль: ${(m.grossProfit / 100).toFixed(2)}. Продаж: ${m.sales}. Низких остатков по точкам: ${m.low}. Лидеры: ${m.top.map((r) => r.name).join(", ") || "данных нет"}. Запрос: ${p.query}. Внешний AI не подключён.`;
      }
    }
  }
  async restore(file: string) {
    Database.verify(file);
    const dir = path.join(this.directory, "backups");
    fs.mkdirSync(dir, { recursive: true });
    const rollback = path.join(dir, `before-restore-${Date.now()}.sqlite`);
    await this.db.backupTo(rollback);
    const target = this.db.file;
    const staged = target + ".restore-" + randomUUID();
    await Database.snapshotFile(file, staged);
    const checked = new Database(staged);
    try {
      if (
        checked.one<{ value: string }>(
          "SELECT value FROM settings WHERE key='dataKind'",
        )?.value !== (this.demo ? "demo" : "real")
      )
        throw new Error("Демо-копия и рабочая база несовместимы");
    } finally {
      checked.close();
    }
    this.db.close();
    const previous = target + ".previous-" + randomUUID();
    try {
      fs.renameSync(target, previous);
      fs.renameSync(staged, target);
      this.open();
      this.ledger.audit("backup.restore", target, { rollback });
    } catch (e) {
      if (fs.existsSync(previous)) {
        if (fs.existsSync(target))
          fs.renameSync(target, target + ".failed-" + randomUUID());
        fs.renameSync(previous, target);
      }
      this.open();
      throw e;
    }
    // Keep both original and online backup; restoration never destroys the recovery path.
    return rollback;
  }
  async automaticBackup() {
    const auto = this.db.one<{ value: string }>(
      "SELECT value FROM settings WHERE key='autoBackup'",
    )?.value;
    const last = this.db.one<{ value: string }>(
      "SELECT value FROM settings WHERE key='lastAutoBackup'",
    )?.value;
    if (auto !== "daily" || last === new Date().toISOString().slice(0, 10))
      return;
    const dir = path.join(this.directory, "backups");
    fs.mkdirSync(dir, { recursive: true });
    await this.db.backupTo(
      path.join(
        dir,
        `${this.demo ? "demo" : "storeflow"}-${Date.now()}.sqlite`,
      ),
    );
    this.db.run(
      "INSERT INTO settings VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      "lastAutoBackup",
      new Date().toISOString().slice(0, 10),
    );
  }
  seedDemo() {
    const stores = ["Центр • ДЕМО", "Подол • ДЕМО", "Левый берег • ДЕМО"].map(
      (name) =>
        this.ledger.saveStore({
          name,
          address: "Вымышленный адрес",
          contact: "",
          active: true,
        }),
    );
    const supplier = this.ledger.saveSupplier({
      name: "Учебный поставщик • ДЕМО",
      contact: "",
    });
    const categories = ["Бакалея", "Напитки", "Дом"];
    const products = Array.from({ length: 36 }, (_, i) =>
      this.ledger.saveProduct({
        sku: "DEMO-" + String(i + 1).padStart(3, "0"),
        name:
          ["Чай", "Кофе", "Крупа", "Сок", "Мыло", "Салфетки"][i % 6] +
          " • вариант " +
          (i + 1),
        category: categories[i % 3],
        cost: 2500 + i * 130,
        price: 4500 + i * 170,
        minimum: 5000,
        supplier: supplier.id,
      }),
    );
    for (let s = 0; s < stores.length; s++) {
      this.ledger.post({
        id: randomUUID(),
        kind: "receipt",
        store: stores[s].id,
        lines: products.map((p, i) => ({
          product: p.id,
          qty: (20 + i + s * 3) * 1000,
          price: p.cost,
        })),
      });
      for (let day = 1; day <= 14; day++) {
        const date = new Date();
        date.setDate(date.getDate() - day);
        const sale = this.ledger.post({
          id: randomUUID(),
          kind: "sale",
          store: stores[s].id,
          created: date.toISOString(),
          lines: [{ product: products[day + s].id, qty: 1000 }],
          discount: 100,
        });
        if (day === 3)
          this.ledger.returnSale({
            id: randomUUID(),
            sale: sale.id,
            lines: [{ line: this.ledger.lines(sale.id)[0].id, qty: 1000 }],
          });
      }
    }
    const transfer = this.ledger.post({
      id: randomUUID(),
      kind: "transfer",
      store: stores[0].id,
      target: stores[1].id,
      lines: [{ product: products[0].id, qty: 3000 }],
    });
    this.ledger.receiveTransfer(transfer.id);
  }
}

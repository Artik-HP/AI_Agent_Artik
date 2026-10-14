import { describe, it, expect, afterEach } from "vitest";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Database } from "../src/core/database";
import { Ledger } from "../src/core/ledger";
import { Analytics } from "../src/core/analytics";
import { Service } from "../src/core/service";
import { scaled, mulDiv } from "../src/core/numbers";

const open: Database[] = [];
const dirs: string[] = [];
afterEach(() => {
  for (const db of open.splice(0)) {
    try {
      db.close();
    } catch {
      /* Closed by restoration. */
    }
  }
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true });
});
function setup() {
  const db = new Database(":memory:");
  open.push(db);
  const l = new Ledger(db);
  const s = l.saveStore({
    name: "Точка",
    address: "",
    contact: "",
    active: true,
  });
  const p = l.saveProduct({ sku: "Ч-1", name: "Чай", cost: 1000, price: 2000 });
  const receipt = l.post({
    id: randomUUID(),
    kind: "receipt",
    store: s.id,
    lines: [{ product: p.id, qty: 10000 }],
  });
  return { db, l, s, p, receipt, a: new Analytics(db) };
}
describe("Exact fixed point arithmetic", () => {
  it.each([
    ["1.234,56", 123456],
    ["1,234.56", 123456],
    ["0", 0],
    ["1 000,01", 100001],
    ["12,5", 1250],
  ])("parses %s", (value, n) => expect(scaled(value, 2)).toBe(n));
  it("rejects precision loss, negative, NaN and overflow", () => {
    for (const v of ["0.001", "-1", "abc", "99999999999999999999"])
      expect(() => scaled(v, 2)).toThrow();
    expect(scaled("0.001", 3)).toBe(1);
  });
  it("rounds half up without floating point", () => {
    expect(mulDiv(1, 500, 1000)).toBe(1);
    expect(mulDiv(123456789, 987654, 1000)).toBe(121932591483);
  });
});
describe("Catalogue", () => {
  it("creates updates searches and archives without deleting history", () => {
    const { l, p, db } = setup();
    l.saveProduct({ ...p, name: "Новый чай", active: false });
    expect(
      db.one<{ name: string }>("SELECT name FROM products WHERE sku=?", p.sku)
        ?.name,
    ).toBe("Новый чай");
    expect(l.product(p.id).active).toBe(false);
    expect(
      l.lines(
        db.one<{ id: string }>("SELECT id FROM documents WHERE kind='receipt'")!
          .id,
      ),
    ).toHaveLength(1);
  });
  it("enforces SKU and barcode uniqueness", () => {
    const { l, p } = setup();
    expect(() => l.saveProduct({ sku: p.sku, name: "Дубликат" })).toThrow();
    l.saveProduct({ ...p, barcode: "00123" });
    expect(() =>
      l.saveProduct({ sku: "другой", name: "Другой", barcode: "00123" }),
    ).toThrow();
  });
  it("bulk updates all or rolls back every price", () => {
    const { l, p } = setup();
    expect(() => l.bulkPrice([p.id, randomUUID()], 5000)).toThrow();
    expect(l.product(p.id).price).toBe(2000);
    l.bulkPrice([p.id], 5000);
    expect(l.product(p.id).price).toBe(5000);
  });
  it("preserves measurement units with history", () => {
    const { l, p } = setup();
    expect(() => l.saveProduct({ ...p, unit: "kg" })).toThrow();
  });
});
describe("Inventory and finances", () => {
  it("sale is atomic with stock and margin", () => {
    const { l, p, s, a } = setup();
    l.post({
      id: randomUUID(),
      kind: "sale",
      store: s.id,
      lines: [{ product: p.id, qty: 3000 }],
      discount: 100,
    });
    expect(l.balance(s.id, p.id)).toEqual({ qty: 7000, value: 7000 });
    expect(a.metrics()).toMatchObject({
      revenue: 5900,
      cost: 3000,
      grossProfit: 2900,
      sales: 1,
      discounts: 100,
      inventory: 7000,
    });
  });
  it("partial returns conserve every kopeck and original cost", () => {
    const { l, p, s, a } = setup();
    const sale = l.post({
      id: randomUUID(),
      kind: "sale",
      store: s.id,
      lines: [{ product: p.id, qty: 3000 }],
      discount: 1,
    });
    const line = l.lines(sale.id)[0];
    l.saveProduct({ ...p, cost: 99000 });
    for (let i = 0; i < 3; i++)
      l.returnSale({
        id: randomUUID(),
        sale: sale.id,
        lines: [{ line: line.id, qty: 1000 }],
      });
    expect(l.balance(s.id, p.id)).toEqual({ qty: 10000, value: 10000 });
    expect(a.metrics()).toMatchObject({
      revenue: 0,
      cost: 0,
      grossProfit: 0,
      returns: 3,
      discounts: 0,
    });
    expect(() =>
      l.returnSale({
        id: randomUUID(),
        sale: sale.id,
        lines: [{ line: line.id, qty: 1000 }],
      }),
    ).toThrow();
  });
  it("rejects zero or fractional piece return", () => {
    const { l, p, s } = setup();
    const sale = l.post({
      id: randomUUID(),
      kind: "sale",
      store: s.id,
      lines: [{ product: p.id, qty: 1000 }],
    });
    const line = l.lines(sale.id)[0];
    expect(() =>
      l.returnSale({
        id: randomUUID(),
        sale: sale.id,
        lines: [{ line: line.id, qty: 500 }],
      }),
    ).toThrow();
    expect(() =>
      l.returnSale({
        id: randomUUID(),
        sale: sale.id,
        lines: [{ line: line.id, qty: 0 }],
      }),
    ).toThrow();
  });
  it("protects against repeat posting and conflicting reuse", () => {
    const { l, p, s } = setup();
    const payload = {
      id: randomUUID(),
      kind: "sale" as const,
      store: s.id,
      lines: [{ product: p.id, qty: 1000 }],
    };
    l.post(payload);
    l.post(payload);
    expect(l.balance(s.id, p.id).qty).toBe(9000);
    expect(() => l.post({ ...payload, discount: 1 })).toThrow();
  });
  it("prevents negative stock and rolls back multi-line failure", () => {
    const { l, p, s, db } = setup();
    const other = l.saveProduct({ sku: "другое", name: "Другое" });
    const before = db.one<{ n: number }>("SELECT COUNT(*) n FROM documents")!.n;
    expect(() =>
      l.post({
        id: randomUUID(),
        kind: "sale",
        store: s.id,
        lines: [
          { product: p.id, qty: 1000 },
          { product: other.id, qty: 1000 },
        ],
      }),
    ).toThrow();
    expect(l.balance(s.id, p.id).qty).toBe(10000);
    expect(db.one<{ n: number }>("SELECT COUNT(*) n FROM documents")!.n).toBe(
      before,
    );
  });
  it("rolls back a failure during the second journal insert", () => {
    const { l, p, s, db } = setup();
    const other = l.saveProduct({ sku: "ещё", name: "Ещё" });
    l.post({
      id: randomUUID(),
      kind: "receipt",
      store: s.id,
      lines: [{ product: other.id, qty: 1000 }],
    });
    db.db.exec(
      `CREATE TRIGGER fail_write BEFORE INSERT ON movements WHEN NEW.product='${other.id}' BEGIN SELECT RAISE(ABORT,'disk error simulation'); END;`,
    );
    expect(() =>
      l.post({
        id: randomUUID(),
        kind: "sale",
        store: s.id,
        lines: [
          { product: p.id, qty: 1000 },
          { product: other.id, qty: 1000 },
        ],
      }),
    ).toThrow();
    expect(l.balance(s.id, p.id).qty).toBe(10000);
  });
  it("calculates weighted cost at each receipt and preserves it in sale", () => {
    const { l, p, s } = setup();
    l.post({
      id: randomUUID(),
      kind: "receipt",
      store: s.id,
      lines: [{ product: p.id, qty: 10000, price: 2000 }],
    });
    const sale = l.post({
      id: randomUUID(),
      kind: "sale",
      store: s.id,
      lines: [{ product: p.id, qty: 1000 }],
    });
    expect(sale.cost).toBe(1500);
    l.saveProduct({ ...p, cost: 50000 });
    expect(l.document(sale.id).cost).toBe(1500);
  });
  it("supports inventory adjustment to zero with a reason", () => {
    const { l, p, s } = setup();
    l.post({
      id: randomUUID(),
      kind: "adjustment",
      store: s.id,
      note: "Пересчёт",
      lines: [{ product: p.id, qty: 0 }],
    });
    expect(l.balance(s.id, p.id)).toEqual({ qty: 0, value: 0 });
  });
  it("writes off and returns goods to supplier", () => {
    const { l, p, s } = setup();
    l.post({
      id: randomUUID(),
      kind: "writeoff",
      store: s.id,
      lines: [{ product: p.id, qty: 1000 }],
    });
    l.post({
      id: randomUUID(),
      kind: "supplierReturn",
      store: s.id,
      lines: [{ product: p.id, qty: 1000 }],
    });
    expect(l.balance(s.id, p.id)).toEqual({ qty: 8000, value: 8000 });
  });
  it("holds transfers in transit and confirms receipt once", () => {
    const { l, p, s, a } = setup();
    const target = l.saveStore({
      name: "Вторая",
      address: "",
      contact: "",
      active: true,
    });
    const transfer = l.post({
      id: randomUUID(),
      kind: "transfer",
      store: s.id,
      target: target.id,
      lines: [{ product: p.id, qty: 4000 }],
    });
    expect(transfer.status).toBe("transit");
    expect(l.balance(target.id, p.id).qty).toBe(0);
    l.receiveTransfer(transfer.id);
    l.receiveTransfer(transfer.id);
    expect(l.balance(s.id, p.id)).toEqual({ qty: 6000, value: 6000 });
    expect(l.balance(target.id, p.id)).toEqual({ qty: 4000, value: 4000 });
    expect(a.metrics().revenue).toBe(0);
  });
  it("rejects duplicated product positions and excessive discounts", () => {
    const { l, p, s } = setup();
    expect(() =>
      l.post({
        id: randomUUID(),
        kind: "sale",
        store: s.id,
        lines: [
          { product: p.id, qty: 1000 },
          { product: p.id, qty: 1000 },
        ],
      }),
    ).toThrow();
    expect(() =>
      l.post({
        id: randomUUID(),
        kind: "sale",
        store: s.id,
        discount: 2001,
        lines: [{ product: p.id, qty: 1000 }],
      }),
    ).toThrow();
  });
  it("supports fractional weight and exact remaining inventory value", () => {
    const { l, s } = setup();
    const weight = l.saveProduct({
      sku: "Вес",
      name: "Крупа",
      unit: "kg",
      cost: 333,
      price: 777,
    });
    l.post({
      id: randomUUID(),
      kind: "receipt",
      store: s.id,
      lines: [{ product: weight.id, qty: 1500 }],
    });
    const sale = l.post({
      id: randomUUID(),
      kind: "sale",
      store: s.id,
      lines: [{ product: weight.id, qty: 1500 }],
    });
    expect(sale.cost).toBe(500);
    expect(sale.total).toBe(1166);
    expect(l.balance(s.id, weight.id)).toEqual({ qty: 0, value: 0 });
  });
  it("filters period and stores using saved document totals", () => {
    const { l, p, s, a } = setup();
    l.post({
      id: randomUUID(),
      kind: "sale",
      store: s.id,
      created: "2026-01-05T10:00:00.000Z",
      lines: [{ product: p.id, qty: 1000 }],
    });
    expect(a.metrics({ from: "2026-02-01T00:00:00.000Z" }).sales).toBe(0);
    expect(
      a.metrics({ store: s.id, to: "2026-01-31T23:59:59.999Z" }).revenue,
    ).toBe(2000);
    expect(a.report("profit", { store: s.id }).rows[0]).toEqual([
      "2026-01-05",
      20,
      10,
    ]);
  });
});
describe("Persistence and backups", () => {
  it("migrates and persists after restart", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-"));
    dirs.push(dir);
    const file = path.join(dir, "данные.sqlite");
    const db = new Database(file);
    const ledger = new Ledger(db);
    const product = ledger.saveProduct({ sku: "A", name: "Товар" });
    db.close();
    const second = new Database(file);
    open.push(second);
    expect(new Ledger(second).product(product.id).name).toBe("Товар");
    expect(
      second.one<{ user_version: number }>("PRAGMA user_version")?.user_version,
    ).toBe(1);
  });
  it("backs up an open WAL database, restores and keeps recovery copy", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-"));
    dirs.push(dir);
    const svc = new Service(dir);
    const p = svc.ledger.saveProduct({ sku: "A", name: "До" });
    const copy = path.join(dir, "копия.sqlite");
    await svc.db.backupTo(copy);
    svc.ledger.saveProduct({ ...p, name: "После" });
    const rollback = await svc.restore(copy);
    open.push(svc.db);
    expect(svc.ledger.product(p.id).name).toBe("До");
    expect(fs.existsSync(rollback)).toBe(true);
    Database.verify(rollback);
  });
  it("rejects corrupt backup without replacing working data", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-"));
    dirs.push(dir);
    const svc = new Service(dir);
    open.push(svc.db);
    const p = svc.ledger.saveProduct({ sku: "A", name: "Сохранить" });
    const file = path.join(dir, "bad.sqlite");
    fs.writeFileSync(file, "bad");
    await expect(svc.restore(file)).rejects.toThrow();
    expect(svc.ledger.product(p.id).name).toBe("Сохранить");
  });
  it("foreign keys reject orphan rows", () => {
    const { db } = setup();
    expect(() =>
      db.run(
        "INSERT INTO balances VALUES(?,?,?,?)",
        randomUUID(),
        randomUUID(),
        1000,
        1,
      ),
    ).toThrow();
  });
  it("demo is isolated from real catalogue", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-"));
    dirs.push(dir);
    const svc = new Service(dir);
    svc.demo = true;
    svc.db.close();
    svc.open();
    svc.seedDemo();
    expect(svc.snapshot({}).stores).toHaveLength(3);
    expect(svc.snapshot({}).products).toHaveLength(36);
    svc.db.close();
    svc.demo = false;
    svc.open();
    open.push(svc.db);
    expect(svc.snapshot({}).products).toHaveLength(0);
  });
});

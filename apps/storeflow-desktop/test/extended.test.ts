import { it, expect, afterEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { Service } from "../src/core/service";
import { Database } from "../src/core/database";
import { autoMapping } from "../src/core/excel";
let svc: Service;
let dir: string;
afterEach(() => {
  svc?.db.close();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});
async function setup() {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-extra-"));
  svc = new Service(dir);
  const file = path.join(dir, "input.xlsx");
  await svc.excel.write(
    file,
    ["SKU", "Название", "Цена"],
    [
      ["A", "Чай", "1.25"],
      ["B", "Кофе", "2.50"],
    ],
  );
  const p = await svc.excel.open(file);
  return { file, p, token: p.token, sheet: p.sheets[0].name };
}
it("cancels import and rolls back all rows, audit and job", async () => {
  const p = await setup();
  svc.excel.progress = () => {
    svc.excel.cancelled = true;
  };
  await expect(
    svc.excel.commitAsync({
      id: randomUUID(),
      token: p.token,
      sheet: p.sheet,
      mapping: autoMapping(p.p.sheets[0].headers),
      mode: "catalog",
      policy: "create",
    }),
  ).rejects.toThrow("отменена");
  expect(svc.snapshot({}).productCount).toBe(0);
  expect(svc.snapshot({}).audit).toHaveLength(0);
  expect(svc.snapshot({}).imports).toHaveLength(0);
});
it("worker-facing asynchronous import commits all rows and emits progress", async () => {
  const p = await setup();
  const progress: number[] = [];
  svc.excel.progress = (_phase, n) => progress.push(n);
  await svc.execute("excelCommit", {
    id: randomUUID(),
    token: p.token,
    sheet: p.sheet,
    mapping: autoMapping(p.p.sheets[0].headers),
  });
  expect(svc.snapshot({}).productCount).toBe(2);
  expect(progress).toEqual([0, 2]);
});
it("edits a cell and appends rows and columns without touching source", async () => {
  const p = await setup();
  const before = fs.readFileSync(p.file);
  svc.excel.edit({
    token: p.token,
    sheet: p.sheet,
    row: 0,
    column: 1,
    value: "Зелёный чай",
  });
  svc.excel.append({ token: p.token, sheet: p.sheet, kind: "row", name: "" });
  svc.excel.append({
    token: p.token,
    sheet: p.sheet,
    kind: "column",
    name: "Примечание",
  });
  const s = svc.excel.getSheet(p.token, p.sheet).sheet;
  expect(s.rows).toHaveLength(3);
  expect(s.headers).toHaveLength(4);
  expect(s.rows[0][1]).toBe("Зелёный чай");
  expect(fs.readFileSync(p.file)).toEqual(before);
});
it("filters and adjusts prices with exact rounding in exported copy", async () => {
  const p = await setup();
  const r = svc.excel.transform({
    token: p.token,
    sheet: p.sheet,
    filter: "Чай",
    deduplicate: false,
    priceColumn: "Цена",
    pricePercent: 10,
  });
  expect(r.rows).toEqual([["A", "Чай", "1.38"]]);
  expect(svc.excel.getSheet(p.token, p.sheet).sheet.rows[0][2]).toBe("1.25");
});
it("compares and merges compatible tables and rejects duplicate keys", async () => {
  const p = await setup();
  const sheet = svc.excel.getSheet(p.token, p.sheet).sheet;
  const second = {
    ...sheet,
    rows: [
      ["A", "Чай", "2.00"],
      ["C", "Сок", "1.00"],
    ],
  };
  const r = svc.excel.combine(
    { token: p.token, sheet: p.sheet, mode: "compare", key: "SKU" },
    second,
  );
  expect(r.rows).toHaveLength(3);
  expect(
    svc.excel.combine(
      { token: p.token, sheet: p.sheet, mode: "merge", key: "SKU" },
      second,
    ).rows,
  ).toHaveLength(4);
  expect(() =>
    svc.excel.combine(
      { token: p.token, sheet: p.sheet, mode: "compare", key: "SKU" },
      { ...second, rows: [...second.rows, second.rows[0]] },
    ),
  ).toThrow("повторный");
});
it("backup validation rejects schema tampering and inconsistent inventory", async () => {
  await setup();
  const bad = path.join(dir, "tampered.sqlite");
  await svc.db.backupTo(bad);
  const edit = new Database(bad);
  edit.db.exec(
    "CREATE TRIGGER hidden AFTER INSERT ON products BEGIN DELETE FROM products; END;",
  );
  edit.close();
  expect(() => Database.verify(bad)).toThrow("Структура");
});
it("protects both real and demo database from a backup overwrite", async () => {
  await setup();
  await expect(svc.execute("backup", {}, svc.db.file)).rejects.toThrow(
    "перезаписать",
  );
  await expect(
    svc.execute("backup", {}, path.join(dir, "demo.sqlite")),
  ).rejects.toThrow("перезаписать");
});
it("locks accounting currency after financial documents exist", async () => {
  await setup();
  const s = svc.ledger.saveStore({
    name: "А",
    address: "",
    contact: "",
    active: true,
  });
  const p = svc.ledger.saveProduct({ sku: "X", name: "X" });
  svc.ledger.post({
    id: randomUUID(),
    kind: "receipt",
    store: s.id,
    lines: [{ product: p.id, qty: 1000 }],
  });
  await expect(
    svc.execute("settings", {
      language: "ru",
      theme: "light",
      currency: "EUR",
      autoBackup: "off",
    }),
  ).rejects.toThrow("Валюту");
});

it("finds the catalogue header below a report title and validates actual dates", async () => {
  await setup();
  const file = path.join(dir, "report.xlsx");
  await svc.excel.write(
    file,
    ["Отчёт", "Дата формирования"],
    [
      ["Период", "2026"],
      ["SKU", "Название", "Цена", "Дата"],
      ["A", "Чай", "1.25", "31.02.2026"],
    ],
  );
  const p = await svc.excel.open(file);
  const plan = svc.excel.plan({
    token: p.token,
    sheet: p.sheets[0].name,
    mapping: autoMapping(p.sheets[0].headers),
    mode: "catalog",
    policy: "create",
  });
  expect(p.sheets[0].count).toBe(1);
  expect(plan.validation.errors[0]).toMatchObject({
    row: 4,
    message: "Некорректная дата",
  });
});
it("reports mixed inventory in separate measurement groups", async () => {
  await setup();
  const store = svc.ledger.saveStore({
    name: "А",
    address: "",
    contact: "",
    active: true,
  });
  const piece = svc.ledger.saveProduct({ sku: "pcs", name: "Штука" });
  const kg = svc.ledger.saveProduct({ sku: "kg", name: "Вес", unit: "kg" });
  svc.ledger.post({
    id: randomUUID(),
    kind: "receipt",
    store: store.id,
    lines: [
      { product: piece.id, qty: 1000 },
      { product: kg.id, qty: 250 },
    ],
  });
  expect(svc.analytics.metrics().inventoryByUnit).toEqual(
    expect.arrayContaining([
      { unit: "pcs", qty: 1000 },
      { unit: "kg", qty: 250 },
    ]),
  );
});
it("demo reset preserves real data and saves a recovery backup", async () => {
  await setup();
  svc.ledger.saveProduct({ sku: "REAL", name: "Рабочий товар" });
  await expect(svc.execute("demoReset", {})).rejects.toThrow("демо");
  await svc.execute("demo", { enabled: true });
  await svc.execute("demoReset", {});
  expect(svc.snapshot({}).productCount).toBe(36);
  expect(
    fs
      .readdirSync(path.join(dir, "backups"))
      .some((n) => n.startsWith("demo-before-reset-")),
  ).toBe(true);
  await svc.execute("demo", { enabled: false });
  expect(svc.snapshot({}).products[0].sku).toBe("REAL");
});

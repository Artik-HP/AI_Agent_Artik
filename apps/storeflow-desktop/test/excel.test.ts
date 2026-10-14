import { it, expect, afterEach } from "vitest";
import ExcelJS from "exceljs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Service } from "../src/core/service";
import { autoMapping } from "../src/core/excel";
const dirs: string[] = [];
const services: Service[] = [];
afterEach(() => {
  for (const s of services.splice(0)) s.db.close();
  for (const d of dirs.splice(0))
    fs.rmSync(d, { recursive: true, force: true });
});
async function setup(
  rows: (string | number)[][],
  headers = ["Артикул", "Название", "Цена", "Количество"],
) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sf-xl-"));
  dirs.push(dir);
  const svc = new Service(dir);
  services.push(svc);
  const file = path.join(dir, "Каталог.xlsx");
  await svc.excel.write(file, headers, rows);
  return { svc, file, dir };
}
async function input(svc: Service, file: string) {
  const preview = await svc.excel.open(file);
  return {
    token: preview.token,
    sheet: preview.sheets[0].name,
    mapping: autoMapping(preview.sheets[0].headers),
    mode: "catalog" as const,
    policy: "create" as const,
  };
}
it("imports 500 products with a preview and persists Cyrillic and leading zero SKU", async () => {
  const { svc, file } = await setup(
    Array.from({ length: 500 }, (_, i) => [
      String(i).padStart(6, "0"),
      "Товар " + i,
      "1.234,56",
      0,
    ]),
  );
  const p = await input(svc, file);
  const plan = svc.excel.plan(p);
  expect(plan.validation).toMatchObject({
    creates: 500,
    updates: 0,
    errors: [],
  });
  expect(svc.snapshot({}).productCount).toBe(0);
  svc.excel.commit({ ...p, id: randomUUID() });
  expect(svc.snapshot({}).productCount).toBe(500);
  expect(
    svc.ledger.db.one<{ price: number }>(
      "SELECT price FROM products WHERE sku=?",
      "000000",
    )!.price,
  ).toBe(123456);
});
it("rejects corrupt and empty XLSX", async () => {
  const { svc, dir } = await setup([]);
  const empty = path.join(dir, "empty.xlsx");
  const book = new ExcelJS.Workbook();
  book.addWorksheet("Пустой");
  await book.xlsx.writeFile(empty);
  await expect(svc.excel.open(empty)).rejects.toThrow();
  fs.writeFileSync(empty, "bad");
  await expect(svc.excel.open(empty)).rejects.toThrow();
});
it("rejects missing required mapping", async () => {
  const { svc, file } = await setup([["A", "Чай", 1, 1]]);
  const p = await input(svc, file);
  expect(() => svc.excel.plan({ ...p, mapping: { sku: "Нет" } })).toThrow();
});
it("collects duplicate and invalid price errors without writing", async () => {
  const { svc, file } = await setup([
    ["A", "Чай", 1, 1],
    ["A", "Другой", 2, 1],
    ["B", "Сок", "-1", 1],
    ["C", "Сок", "0.001", 1],
  ]);
  const p = await input(svc, file);
  expect(svc.excel.plan(p).validation.errors).toHaveLength(3);
  expect(() => svc.excel.commit({ ...p, id: randomUUID() })).toThrow();
  expect(svc.snapshot({}).productCount).toBe(0);
});
it("blocks repeated import by checksum and requires explicit updates", async () => {
  const { svc, file } = await setup([["A", "Чай", 1, 1]]);
  const p = await input(svc, file);
  svc.excel.commit({ ...p, id: randomUUID() });
  expect(() => svc.excel.commit({ ...p, id: randomUUID() })).toThrow();
  expect(
    svc.excel.plan({ ...p, policy: "create" }).validation.errors,
  ).toHaveLength(1);
  const update = { ...p, policy: "update" as const };
  expect(svc.excel.plan(update).validation.updates).toBe(1);
  svc.excel.commit({ ...update, id: randomUUID() });
});
it("stock import is an audited transactional inventory count", async () => {
  const { svc, file } = await setup([["A", "Чай", 1, 3]]);
  const p = await input(svc, file);
  svc.excel.commit({ ...p, id: randomUUID() });
  const store = svc.ledger.saveStore({
    name: "Точка",
    address: "",
    contact: "",
    active: true,
  });
  svc.excel.commit({ ...p, id: randomUUID(), mode: "stock", store: store.id });
  expect(svc.snapshot({ store: store.id }).balances[0].qty).toBe(3000);
});
it("failed sales batch rolls back prior rows and import job", async () => {
  const { svc, file } = await setup([
    ["A", "Чай", 1, 1],
    ["B", "Сок", 2, 1],
  ]);
  const p = await input(svc, file);
  svc.excel.commit({ ...p, id: randomUUID() });
  const store = svc.ledger.saveStore({
    name: "Точка",
    address: "",
    contact: "",
    active: true,
  });
  const a = svc.ledger.db.one<{ id: string }>(
    "SELECT id FROM products WHERE sku=?",
    "A",
  )!.id;
  svc.ledger.post({
    id: randomUUID(),
    kind: "receipt",
    store: store.id,
    lines: [{ product: a, qty: 2000 }],
  });
  expect(() =>
    svc.excel.commit({
      ...p,
      id: randomUUID(),
      mode: "sales",
      store: store.id,
    }),
  ).toThrow();
  expect(svc.ledger.balance(store.id, a).qty).toBe(2000);
  expect(svc.snapshot({}).metrics.sales).toBe(0);
});
it("exports strings safely and round trips Cyrillic", async () => {
  const { svc, file } = await setup([
    ["001", "Чай", 1, 1],
    ['=HYPERLINK("bad")', "Название", 0, 0],
  ]);
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(file);
  expect(book.worksheets[0].getCell("A3").type).toBe(ExcelJS.ValueType.String);
  expect(book.worksheets[0].getCell("B2").text).toBe("Чай");
  expect((await svc.excel.open(file)).sheets[0].rows[0][0]).toBe("001");
});
it("does not execute formulas and rejects a formula without cached value", async () => {
  const { svc, file } = await setup([["A", "Чай", 1, 1]]);
  const book = new ExcelJS.Workbook();
  await book.xlsx.readFile(file);
  book.worksheets[0].getCell("C2").value = { formula: "1+2" };
  await book.xlsx.writeFile(file);
  await expect(svc.excel.open(file)).rejects.toThrow("Формула");
});
it("invalid barcode collision is reported before confirmation", async () => {
  const { svc, file } = await setup(
    [
      ["A", "Чай", "111"],
      ["B", "Сок", "111"],
    ],
    ["SKU", "Название", "Штрихкод"],
  );
  const p = await input(svc, file);
  expect(svc.excel.plan(p).validation.errors).toHaveLength(1);
});

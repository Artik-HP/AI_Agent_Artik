import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { Service } from "../src/core/service";
import { autoMapping } from "../src/core/excel";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "storeflow-load-"));
const svc = new Service(dir);
const results: Record<string, number> = {};
async function measure(name: string, fn: () => unknown | Promise<unknown>) {
  const start = performance.now();
  await fn();
  results[name] = Math.round(performance.now() - start);
  console.log(name + ": " + results[name] + " ms");
}
try {
  for (const count of [10000, 50000]) {
    const file = path.join(dir, `catalog-${count}.xlsx`);
    await measure(`xlsx_write_${count}`, () =>
      svc.excel.write(
        file,
        ["SKU", "Название", "Цена", "Закупочная цена"],
        Array.from({ length: count }, (_, i) => [
          "LOAD-" + i,
          "Товар " + i,
          100,
          50,
        ]),
      ),
    );
    let token = "";
    let sheet = "";
    let mapping = {};
    await measure(`xlsx_read_${count}`, async () => {
      const p = await svc.excel.open(file);
      token = p.token;
      sheet = p.sheets[0].name;
      mapping = autoMapping(p.sheets[0].headers);
    });
    await measure(`import_${count}`, () =>
      svc.excel.commit({
        id: randomUUID(),
        token,
        sheet,
        mapping,
        mode: "catalog",
        policy: "update",
      }),
    );
    await measure(`snapshot_${count}`, () => {
      const s = svc.snapshot({});
      if (s.productCount !== count || s.products.length !== 100)
        throw new Error("Ошибка пагинации");
    });
  }
  const stores = ["А", "Б", "В"].map((name) =>
    svc.ledger.saveStore({ name, address: "", contact: "", active: true }),
  );
  const product = svc.snapshot({}).products[0];
  svc.ledger.post({
    id: randomUUID(),
    kind: "receipt",
    store: stores[0].id,
    lines: [{ product: product.id, qty: 100000000, price: 5000 }],
  });
  await measure("post_20000_sales", () => {
    for (let i = 0; i < 20000; i++)
      svc.ledger.post({
        id: randomUUID(),
        kind: "sale",
        store: stores[0].id,
        lines: [{ product: product.id, qty: 1000 }],
      });
  });
  await measure("network_metrics_50000_products_20000_sales", () => {
    const m = svc.analytics.metrics({});
    if (m.sales !== 20000) throw new Error("Неверное число продаж");
  });
  await measure("report_50000", async () => {
    const report = svc.analytics.report("catalog", {});
    if (report.rows.length !== 50000) throw new Error("Неполный отчёт");
    await svc.excel.write(
      path.join(dir, "report.xlsx"),
      report.headers,
      report.rows,
    );
  });
  results.rss_mb = Math.round(process.memoryUsage().rss / 1024 / 1024);
  fs.writeFileSync(
    "load-results.json",
    JSON.stringify(
      { date: new Date().toISOString(), platform: process.platform, results },
      null,
      2,
    ),
  );
} finally {
  svc.db.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

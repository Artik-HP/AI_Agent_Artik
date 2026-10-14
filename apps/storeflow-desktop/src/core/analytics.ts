import type { Metrics, Period } from "../shared/contracts.js";
import { Database } from "./database.js";

export class Analytics {
  constructor(public db: Database) {}
  metrics(p: Period = {}): Metrics {
    const params = [
      p.store ?? null,
      p.store ?? null,
      p.from ?? "0000",
      p.to ?? "9999",
    ];
    const where =
      "(? IS NULL OR d.store=?) AND d.created>=? AND d.created<=? AND d.kind IN ('sale','return')";
    const m = this.db.one<{
      revenue: number;
      cost: number;
      sales: number;
      returns: number;
      discounts: number;
      refunds: number;
    }>(
      `SELECT COALESCE(SUM(CASE WHEN kind='sale' THEN total ELSE -total END),0) revenue,COALESCE(SUM(CASE WHEN kind='sale' THEN cost ELSE -cost END),0) cost,COUNT(CASE WHEN kind='sale' THEN 1 END) sales,COUNT(CASE WHEN kind='return' THEN 1 END) returns,COALESCE(SUM(CASE WHEN kind='sale' THEN discount ELSE -discount END),0) discounts,COALESCE(SUM(CASE WHEN kind='return' THEN total ELSE 0 END),0) refunds FROM documents d WHERE ${where}`,
      ...params,
    )!;
    const stock = this.db.one<{ inventory: number; inventoryValue: number }>(
      `SELECT COALESCE(SUM(qty),0) inventory,COALESCE(SUM(value),0) inventoryValue FROM balances WHERE (? IS NULL OR store=?)`,
      p.store ?? null,
      p.store ?? null,
    )!;
    const low = this.db.one<{ n: number }>(
      `SELECT COUNT(*) n FROM products p CROSS JOIN stores s LEFT JOIN balances b ON b.product=p.id AND b.store=s.id WHERE p.active=1 AND s.active=1 AND (? IS NULL OR s.id=?) AND COALESCE(b.qty,0)<=p.minimum`,
      p.store ?? null,
      p.store ?? null,
    )!.n;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    return {
      inventoryByUnit: this.db.all(
        `SELECT p.unit,SUM(b.qty) qty FROM balances b JOIN products p ON p.id=b.product WHERE (? IS NULL OR b.store=?) GROUP BY p.unit`,
        p.store ?? null,
        p.store ?? null,
      ),
      ...m,
      ...stock,
      grossProfit: m.revenue - m.cost,
      average: m.sales ? Math.round((m.revenue + m.refunds) / m.sales) : 0,
      low,
      products: this.db.one<{ n: number }>(
        "SELECT COUNT(*) n FROM products WHERE active=1",
      )!.n,
      stores: this.db.one<{ n: number }>(
        "SELECT COUNT(*) n FROM stores WHERE active=1",
      )!.n,
      today: this.db.one<{ n: number }>(
        `SELECT COALESCE(SUM(CASE WHEN kind='sale' THEN total ELSE -total END),0) n FROM documents d WHERE kind IN('sale','return') AND created>=? AND (? IS NULL OR store=?)`,
        today.toISOString(),
        p.store ?? null,
        p.store ?? null,
      )!.n,
      daily: this.db.all(
        `SELECT date(d.created,'localtime') day,SUM(CASE WHEN kind='sale' THEN total ELSE -total END) revenue,SUM(CASE WHEN kind='sale' THEN total-cost ELSE cost-total END) profit FROM documents d WHERE ${where} GROUP BY day ORDER BY day`,
        ...params,
      ),
      byStore: this.db.all(
        `SELECT s.name,SUM(CASE WHEN d.kind='sale' THEN d.total ELSE -d.total END) revenue,SUM(CASE WHEN d.kind='sale' THEN d.total-d.cost ELSE d.cost-d.total END) profit FROM documents d JOIN stores s ON s.id=d.store WHERE ${where} GROUP BY s.id ORDER BY revenue DESC`,
        ...params,
      ),
      top: this.db.all(
        `SELECT p.name,SUM(CASE WHEN d.kind='sale' THEN l.qty ELSE -l.qty END) qty,SUM(CASE WHEN d.kind='sale' THEN l.amount ELSE -l.amount END) revenue FROM lines l JOIN documents d ON d.id=l.document JOIN products p ON p.id=l.product WHERE ${where} GROUP BY p.id ORDER BY revenue DESC LIMIT 10`,
        ...params,
      ),
      categories: this.db.all(
        `SELECT COALESCE(p.category,'—') name,SUM(CASE WHEN d.kind='sale' THEN l.amount ELSE -l.amount END) revenue FROM lines l JOIN documents d ON d.id=l.document JOIN products p ON p.id=l.product WHERE ${where} GROUP BY p.category ORDER BY revenue DESC`,
        ...params,
      ),
    };
  }
  report(
    kind: string,
    p: Period,
  ): { headers: string[]; rows: (string | number)[][] } {
    const store = p.store ?? null;
    const dates = [store, store, p.from ?? "0000", p.to ?? "9999"];
    if (kind === "catalog")
      return {
        headers: [
          "SKU",
          "Название",
          "Штрихкод",
          "Категория",
          "Единица",
          "Закупочная цена",
          "Розничная цена",
          "Минимум",
          "Активен",
        ],
        rows: this.db
          .all<{
            sku: string;
            name: string;
            barcode: string;
            category: string;
            unit: string;
            cost: number;
            price: number;
            minimum: number;
            active: number;
          }>("SELECT * FROM products ORDER BY name")
          .map((r) => [
            r.sku,
            r.name,
            r.barcode ?? "",
            r.category ?? "",
            r.unit,
            r.cost / 100,
            r.price / 100,
            r.minimum / 1000,
            r.active,
          ]),
      };
    if (["stock", "low", "unsold"].includes(kind)) {
      const extra =
        kind === "low"
          ? "AND COALESCE(b.qty,0)<=p.minimum"
          : kind === "unsold"
            ? `AND NOT EXISTS(SELECT 1 FROM lines l JOIN documents d ON d.id=l.document WHERE l.product=p.id AND d.kind='sale' AND d.store=s.id AND d.created>=? AND d.created<=?)`
            : "";
      const params: (string | null)[] = [store, store];
      if (kind === "unsold") params.push(p.from ?? "0000", p.to ?? "9999");
      const rows = this.db.all<{
        name: string;
        sku: string;
        store: string;
        qty: number;
        value: number;
        unit: string;
      }>(
        `SELECT p.name,p.sku,p.unit,s.name store,COALESCE(b.qty,0) qty,COALESCE(b.value,0) value FROM products p CROSS JOIN stores s LEFT JOIN balances b ON b.product=p.id AND b.store=s.id WHERE p.active=1 AND s.active=1 AND (? IS NULL OR s.id=?) ${extra} ORDER BY p.name`,
        ...params,
      );
      return {
        headers: ["Магазин", "SKU", "Товар", "Единица", "Остаток", "Стоимость"],
        rows: rows.map((r) => [
          r.store,
          r.sku,
          r.name,
          r.unit,
          r.qty / 1000,
          r.value / 100,
        ]),
      };
    }
    if (kind === "stores" || kind === "categories") {
      const m = this.metrics(p);
      const rows = kind === "stores" ? m.byStore : m.categories;
      return {
        headers: ["Название", "Выручка"],
        rows: rows.map((r) => [r.name, r.revenue / 100]),
      };
    }
    if (kind === "profit") {
      const m = this.metrics(p);
      return {
        headers: ["Дата (местное время)", "Выручка", "Валовая прибыль"],
        rows: m.daily.map((r) => [r.day, r.revenue / 100, r.profit / 100]),
      };
    }
    if (kind === "prices")
      return {
        headers: ["Дата UTC", "Товар", "Изменение"],
        rows: this.db
          .all<{ created: string; entity: string; details: string }>(
            `SELECT * FROM audit WHERE action='product.update' AND created>=? AND created<=?`,
            p.from ?? "0000",
            p.to ?? "9999",
          )
          .map((r) => [r.created, r.entity, r.details]),
      };
    if (kind === "movements") {
      const rows = this.db.all<{
        created: string;
        id: string;
        kind: string;
        store: string;
        sku: string;
        name: string;
        qty: number;
        value: number;
      }>(
        `SELECT d.created,d.id,d.kind,s.name store,p.sku,p.name,m.qty,m.value FROM movements m JOIN documents d ON d.id=m.document JOIN products p ON p.id=m.product JOIN stores s ON s.id=m.store WHERE (? IS NULL OR m.store=?) AND d.created>=? AND d.created<=? ORDER BY m.id`,
        ...dates,
      );
      return {
        headers: [
          "Дата UTC",
          "Документ",
          "Операция",
          "Магазин",
          "SKU",
          "Товар",
          "Движение количества",
          "Движение стоимости",
        ],
        rows: rows.map((r) => [
          r.created,
          r.id,
          r.kind,
          r.store,
          r.sku,
          r.name,
          r.qty / 1000,
          r.value / 100,
        ]),
      };
    }
    const kinds: Record<string, string> = {
      sales: "sale",
      returns: "return",
      receipts: "receipt",
      transfers: "transfer",
      adjustments: "adjustment",
    };
    const filter = kinds[kind];
    const rows = this.db.all<{
      created: string;
      id: string;
      kind: string;
      store: string;
      sku: string;
      name: string;
      qty: number;
      amount: number;
      cost: number;
      status: string;
    }>(
      `SELECT d.created,d.id,d.kind,s.name store,p.sku,p.name,l.qty,l.amount,l.cost,d.status FROM lines l JOIN documents d ON d.id=l.document JOIN products p ON p.id=l.product JOIN stores s ON s.id=d.store WHERE (? IS NULL OR d.store=?) AND d.created>=? AND d.created<=? ${filter ? "AND d.kind=?" : ""} ORDER BY d.created`,
      ...dates,
      ...(filter ? [filter] : []),
    );
    return {
      headers: [
        "Дата UTC",
        "Документ",
        "Операция",
        "Магазин",
        "SKU",
        "Товар",
        "Количество",
        "Сумма",
        "Себестоимость",
        "Статус",
      ],
      rows: rows.map((r) => [
        r.created,
        r.id,
        r.kind,
        r.store,
        r.sku,
        r.name,
        r.qty / 1000,
        r.amount / 100,
        r.cost / 100,
        r.status,
      ]),
    };
  }
}

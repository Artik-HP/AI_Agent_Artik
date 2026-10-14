import { randomUUID, createHash } from "node:crypto";
import {
  actions,
  productSchema,
  type Product,
  type ProductInput,
  type Store,
  type Supplier,
  type Balance,
  type Document,
  type Line,
} from "../shared/contracts.js";
import { Database } from "./database.js";
import { add, mulDiv } from "./numbers.js";
import type { z } from "zod";

export function fingerprint(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}
export class Ledger {
  constructor(public db: Database) {}
  audit(action: string, entity: string, details: unknown) {
    this.db.run(
      "INSERT INTO audit(created,action,entity,details) VALUES(?,?,?,?)",
      new Date().toISOString(),
      action,
      entity,
      JSON.stringify(details),
    );
  }
  product(id: string): Product {
    const p = this.db.one<Product>("SELECT * FROM products WHERE id=?", id);
    if (!p) throw new Error("Товар не найден");
    return {
      ...p,
      barcode: p.barcode ?? "",
      category: p.category ?? "",
      active: Boolean(p.active),
    };
  }
  saveProduct(input: ProductInput): Product {
    return this.db.transaction(() => this.saveProductInside(input));
  }
  saveProductInside(input: ProductInput): Product {
    const p = productSchema.parse(input);
    const id = p.id ?? randomUUID();
    const now = new Date().toISOString();
    if (p.id) {
      const old = this.product(p.id);
      if (
        old.unit !== p.unit &&
        this.db.one("SELECT id FROM lines WHERE product=? LIMIT 1", id)
      )
        throw new Error("Нельзя менять единицу измерения товара с историей");
    }
    if (p.category)
      this.db.run(
        "INSERT OR IGNORE INTO categories(name) VALUES(?)",
        p.category,
      );
    this.db.run(
      `INSERT INTO products VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET sku=excluded.sku,barcode=excluded.barcode,name=excluded.name,category=excluded.category,brand=excluded.brand,description=excluded.description,unit=excluded.unit,cost=excluded.cost,price=excluded.price,minimum=excluded.minimum,supplier=excluded.supplier,active=excluded.active,tax=excluded.tax,updated=excluded.updated`,
      id,
      p.sku,
      p.barcode || null,
      p.name,
      p.category || null,
      p.brand,
      p.description,
      p.unit,
      p.cost,
      p.price,
      p.minimum,
      p.supplier,
      Number(p.active),
      p.tax,
      now,
      now,
    );
    this.audit(p.id ? "product.update" : "product.create", id, p);
    return this.product(id);
  }
  bulkPrice(ids: string[], price: number) {
    this.db.transaction(() => {
      for (const id of ids) {
        const p = this.product(id);
        this.saveProductInside({ ...p, price });
      }
    });
  }
  saveStore(input: z.infer<typeof actions.storeSave>): Store {
    const id = input.id ?? randomUUID();
    this.db.transaction(() => {
      this.db.run(
        "INSERT INTO stores VALUES(?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,address=excluded.address,contact=excluded.contact,active=excluded.active",
        id,
        input.name,
        input.address,
        input.contact,
        Number(input.active),
      );
      this.audit("store.save", id, input);
    });
    return this.db.one<Store>("SELECT * FROM stores WHERE id=?", id)!;
  }
  saveSupplier(input: z.infer<typeof actions.supplierSave>): Supplier {
    const id = input.id ?? randomUUID();
    this.db.transaction(() => {
      this.db.run(
        "INSERT INTO suppliers VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,contact=excluded.contact",
        id,
        input.name,
        input.contact,
      );
      this.audit("supplier.save", id, input);
    });
    return this.db.one<Supplier>("SELECT * FROM suppliers WHERE id=?", id)!;
  }
  checkStore(id: string) {
    if (!this.db.one("SELECT id FROM stores WHERE id=? AND active=1", id))
      throw new Error("Выберите активный магазин");
  }
  balance(store: string, product: string) {
    return (
      this.db.one<{ qty: number; value: number }>(
        "SELECT qty,value FROM balances WHERE store=? AND product=?",
        store,
        product,
      ) ?? { qty: 0, value: 0 }
    );
  }
  move(
    doc: string,
    store: string,
    product: string,
    qty: number,
    value: number,
  ) {
    const current = this.balance(store, product);
    const nextQty = add(current.qty, qty);
    const nextValue = add(current.value, value);
    if (nextQty < 0 || nextValue < 0 || (nextQty === 0 && nextValue !== 0))
      throw new Error("Недостаточно товара или некорректная стоимость остатка");
    this.db.run(
      "INSERT INTO movements(document,store,product,qty,value) VALUES(?,?,?,?,?)",
      doc,
      store,
      product,
      qty,
      value,
    );
    this.db.run(
      "INSERT INTO balances VALUES(?,?,?,?) ON CONFLICT(store,product) DO UPDATE SET qty=excluded.qty,value=excluded.value",
      store,
      product,
      nextQty,
      nextValue,
    );
  }
  document(id: string): Document {
    const doc = this.db.one<Document>("SELECT * FROM documents WHERE id=?", id);
    if (!doc) throw new Error("Документ не найден");
    return doc;
  }
  lines(id: string): Line[] {
    return this.db.all<Line>(
      `SELECT l.*,p.name,p.sku,p.unit,COALESCE((SELECT SUM(r.qty) FROM lines r WHERE r.source=l.id),0) returned FROM lines l JOIN products p ON p.id=l.product WHERE l.document=?`,
      id,
    );
  }
  post(input: z.input<typeof actions.post>): Document {
    const p = actions.post.parse(input);
    return this.db.transaction(() => this.postInside(p));
  }
  postInside(p: z.infer<typeof actions.post>): Document {
    const hash = fingerprint(p);
    const existing = this.db.one<{ fingerprint: string }>(
      "SELECT fingerprint FROM documents WHERE id=?",
      p.id,
    );
    if (existing) {
      if (existing.fingerprint !== hash)
        throw new Error(
          "Идентификатор операции уже использован с другими данными",
        );
      return this.document(p.id);
    }
    this.checkStore(p.store);
    if (p.kind === "transfer") {
      if (!p.target || p.target === p.store)
        throw new Error("Магазины перемещения должны отличаться");
      this.checkStore(p.target);
    }
    if (new Set(p.lines.map((l) => l.product)).size !== p.lines.length)
      throw new Error("Объедините повторяющиеся товары в одну позицию");
    if (p.kind !== "sale" && (p.discount || p.lines.some((l) => l.discount)))
      throw new Error("Скидки доступны только для продажи");
    if (p.kind === "adjustment" && !p.note.trim())
      throw new Error("Для инвентаризации нужна причина корректировки");
    const lines = p.lines.map((l) => {
      const product = this.product(l.product);
      if (!product.active)
        throw new Error("Товар архивирован: " + product.name);
      if (product.unit === "pcs" && l.qty % 1000 !== 0)
        throw new Error("Штучный товар требует целого количества");
      const current = this.balance(p.store, l.product);
      const diff = p.kind === "adjustment" ? l.qty - current.qty : l.qty;
      if (p.kind !== "adjustment" && l.qty === 0)
        throw new Error("Количество должно быть положительным");
      const outgoing =
        ["sale", "writeoff", "supplierReturn", "transfer"].includes(p.kind) ||
        diff < 0;
      const quantity = p.kind === "adjustment" ? Math.abs(diff) : l.qty;
      if (outgoing && quantity > current.qty)
        throw new Error("Недостаточно товара: " + product.name);
      const cost = outgoing
        ? quantity === current.qty
          ? current.value
          : mulDiv(current.value, quantity, current.qty)
        : mulDiv(l.price ?? product.cost, quantity, 1000);
      const storePrice = this.db.one<{ price: number }>(
        "SELECT price FROM store_prices WHERE store=? AND product=?",
        p.store,
        l.product,
      )?.price;
      const gross =
        p.kind === "sale"
          ? mulDiv(l.price ?? storePrice ?? product.price, l.qty, 1000)
          : 0;
      if (l.discount > gross) throw new Error("Скидка превышает сумму позиции");
      return {
        ...l,
        quantity,
        diff,
        outgoing,
        cost,
        amount: gross - l.discount,
      };
    });
    const subtotal = lines.reduce((s, l) => add(s, l.amount), 0);
    if (p.discount > subtotal)
      throw new Error("Скидка превышает сумму документа");
    let prefix = 0;
    let assigned = 0;
    for (const line of lines) {
      prefix = add(prefix, line.amount);
      const cumulative = subtotal ? mulDiv(p.discount, prefix, subtotal) : 0;
      const share = cumulative - assigned;
      assigned = cumulative;
      line.amount -= share;
      line.discount += share;
    }
    const total = subtotal - p.discount;
    const cost = lines.reduce((s, l) => add(s, l.cost), 0);
    const discount = lines.reduce((s, l) => add(s, l.discount), 0);
    this.db.run(
      "INSERT INTO documents VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
      p.id,
      p.kind,
      p.store,
      p.target ?? null,
      p.kind === "transfer" ? "transit" : "posted",
      p.created ?? new Date().toISOString(),
      total,
      cost,
      discount,
      p.note,
      null,
      hash,
    );
    for (const l of lines) {
      if (!l.quantity) continue;
      this.db.run(
        "INSERT INTO lines VALUES(?,?,?,?,?,?,?,?)",
        randomUUID(),
        p.id,
        l.product,
        l.quantity,
        l.amount,
        l.cost,
        l.discount,
        null,
      );
      this.move(
        p.id,
        p.store,
        l.product,
        l.outgoing ? -l.quantity : l.quantity,
        l.outgoing ? -l.cost : l.cost,
      );
    }
    this.audit("document." + p.kind, p.id, p);
    return this.document(p.id);
  }
  returnSale(input: z.input<typeof actions.returnSale>): Document {
    const p = actions.returnSale.parse(input);
    return this.db.transaction(() => {
      const hash = fingerprint(p);
      const existing = this.db.one<{ fingerprint: string }>(
        "SELECT fingerprint FROM documents WHERE id=?",
        p.id,
      );
      if (existing) {
        if (existing.fingerprint !== hash)
          throw new Error("Идентификатор возврата занят");
        return this.document(p.id);
      }
      const sale = this.document(p.sale);
      if (sale.kind !== "sale")
        throw new Error("Возврат должен ссылаться на продажу");
      if (new Set(p.lines.map((l) => l.line)).size !== p.lines.length)
        throw new Error("Повторная позиция возврата");
      const items = this.lines(p.sale);
      const lines = p.lines.map((l) => {
        const original = items.find((i) => i.id === l.line);
        if (!original || original.returned + l.qty > original.qty)
          throw new Error("Количество возврата превышает проданное");
        if (original.unit === "pcs" && l.qty % 1000)
          throw new Error("Штучный товар требует целого количества");
        // Difference of cumulative allocations preserves every original kopeck across partial returns.
        const allocation = (value: number) =>
          mulDiv(value, original.returned + l.qty, original.qty) -
          mulDiv(value, original.returned, original.qty);
        return {
          ...l,
          product: original.product,
          amount: allocation(original.amount),
          cost: allocation(original.cost),
          discount: allocation(original.discount),
        };
      });
      const sum = (key: "amount" | "cost" | "discount") =>
        lines.reduce((s, l) => add(s, l[key]), 0);
      this.db.run(
        "INSERT INTO documents VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
        p.id,
        "return",
        sale.store,
        null,
        "posted",
        new Date().toISOString(),
        sum("amount"),
        sum("cost"),
        sum("discount"),
        "Возврат продажи",
        p.sale,
        hash,
      );
      for (const l of lines) {
        this.db.run(
          "INSERT INTO lines VALUES(?,?,?,?,?,?,?,?)",
          randomUUID(),
          p.id,
          l.product,
          l.qty,
          l.amount,
          l.cost,
          l.discount,
          l.line,
        );
        this.move(p.id, sale.store, l.product, l.qty, l.cost);
      }
      this.audit("document.return", p.id, p);
      return this.document(p.id);
    });
  }
  receiveTransfer(id: string) {
    return this.db.transaction(() => {
      const doc = this.document(id);
      if (doc.kind !== "transfer" || !doc.target)
        throw new Error("Это не перемещение");
      if (doc.status === "received") return doc;
      this.checkStore(doc.target);
      for (const l of this.lines(id))
        this.move(id, doc.target, l.product, l.qty, l.cost);
      this.db.run("UPDATE documents SET status='received' WHERE id=?", id);
      this.audit("transfer.receive", id, {});
      return this.document(id);
    });
  }
  balances(store?: string): Balance[] {
    return this.db.all<Balance>(
      `SELECT b.*,p.name,p.sku,p.unit,p.minimum,s.name storeName FROM balances b JOIN products p ON p.id=b.product JOIN stores s ON s.id=b.store WHERE (? IS NULL OR b.store=?) ORDER BY p.name LIMIT 1000`,
      store ?? null,
      store ?? null,
    );
  }
}

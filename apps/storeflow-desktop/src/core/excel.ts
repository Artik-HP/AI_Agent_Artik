import ExcelJS from "exceljs";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID, createHash } from "node:crypto";
import yauzl from "yauzl";
import { setImmediate } from "node:timers/promises";
import type { z } from "zod";
import {
  actions,
  type ExcelSheet,
  type Preview,
  type Validation,
  type ProductInput,
  type Mapping,
} from "../shared/contracts.js";
import { normalizeHeader, scaled, mulDiv } from "./numbers.js";
import { Ledger, fingerprint } from "./ledger.js";

type ImportInput = z.infer<typeof actions.excelValidate>;
type Planned = {
  product: ProductInput;
  qty: number;
  price: number;
  created?: string;
};
const aliases: Record<string, string[]> = {
  sku: ["sku", "артикул", "код"],
  name: ["название", "наименование", "назва", "найменування"],
  barcode: ["штрихкод", "штрих код"],
  category: ["категория", "категорія"],
  price: ["цена", "ціна", "розничная цена", "роздрібна ціна"],
  cost: ["закупочная цена", "закупівельна ціна", "себестоимость"],
  quantity: ["количество", "кількість", "остаток", "залишок"],
  unit: ["единица", "одиниця", "единица измерения"],
  supplier: ["поставщик", "постачальник"],
  date: ["дата", "date"],
};
export function autoMapping(headers: string[]): Mapping {
  return Object.fromEntries(
    Object.entries(aliases).map(([key, names]) => [
      key,
      headers.find((h) => names.includes(normalizeHeader(h))) ?? "",
    ]),
  );
}
export class ExcelEngine {
  files = new Map<
    string,
    { hash: string; fileName: string; sheets: ExcelSheet[] }
  >();
  cancelled = false;
  progress: (phase: string, completed: number, total: number) => void =
    () => {};
  constructor(public ledger: Ledger) {}
  async open(file: string): Promise<Preview> {
    this.cancelled = false;
    this.progress("read", 0, 1);
    if (path.extname(file).toLowerCase() !== ".xlsx")
      throw new Error("Поддерживается формат XLSX");
    const stat = await fs.stat(file);
    if (stat.size > 30 * 1024 * 1024)
      throw new Error("Максимальный размер книги — 30 МБ");
    const data = await fs.readFile(file);
    if (data.length < 4 || data[0] !== 0x50 || data[1] !== 0x4b)
      throw new Error("Повреждённый XLSX");
    await new Promise<void>((resolve, reject) => {
      yauzl.fromBuffer(data, { lazyEntries: true }, (error, zip) => {
        if (error || !zip) {
          reject(new Error("Повреждённый XLSX"));
          return;
        }
        let expanded = 0;
        let count = 0;
        zip.on("error", reject);
        zip.on("entry", (entry: yauzl.Entry) => {
          expanded += entry.uncompressedSize;
          count++;
          if (expanded > 200 * 1024 * 1024 || count > 10000) {
            zip.close();
            reject(new Error("Превышен безопасный размер распакованной книги"));
          } else zip.readEntry();
        });
        zip.on("end", resolve);
        zip.readEntry();
      });
    });
    const book = new ExcelJS.Workbook();
    try {
      await book.xlsx.load(
        data as unknown as Parameters<typeof book.xlsx.load>[0],
      );
    } catch {
      throw new Error(
        "Не удалось прочитать XLSX: файл повреждён или зашифрован",
      );
    }
    if (this.cancelled) throw new Error("Операция отменена");
    const sheets: ExcelSheet[] = book.worksheets.map((ws) => {
      const rowCount = ws.rowCount;
      const columnCount = ws.columnCount;
      if (rowCount > 50030 || columnCount > 100)
        throw new Error("Лимит: 50 000 строк и 100 столбцов");
      let headerRow = 0;
      let fallbackRow = 0;
      for (let i = 1; i <= Math.min(rowCount, 30); i++) {
        const row = ws.getRow(i);
        const labels = Array.from({ length: columnCount }, (_, j) =>
          row.getCell(j + 1).text.trim(),
        );
        if (labels.filter(Boolean).length >= 2) {
          fallbackRow ||= i;
          const mapping = autoMapping(labels);
          if (mapping.sku && mapping.name) {
            headerRow = i;
            break;
          }
        }
      }
      headerRow ||= fallbackRow;
      if (!headerRow) return { name: ws.name, headers: [], rows: [] };
      const headers = Array.from(
        { length: columnCount },
        (_, j) =>
          ws
            .getRow(headerRow)
            .getCell(j + 1)
            .text.trim() || `Колонка ${j + 1}`,
      );
      if (new Set(headers).size !== headers.length)
        throw new Error("Повторяющиеся заголовки в листе " + ws.name);
      const rows: string[][] = [];
      for (let i = headerRow + 1; i <= rowCount; i++) {
        const cells = Array.from({ length: columnCount }, (_, j) => {
          const cell = ws.getRow(i).getCell(j + 1);
          if (cell.isMerged)
            throw new Error(
              "Объединённые ячейки данных требуют разделения в исходной книге",
            );
          if (
            cell.type === ExcelJS.ValueType.Formula &&
            cell.result === undefined
          )
            throw new Error("Формула без сохранённого результата");
          const v =
            cell.type === ExcelJS.ValueType.Formula ? cell.result : cell.value;
          const text = v instanceof Date ? v.toISOString() : cell.text;
          if (text.length > 10000)
            throw new Error("Слишком длинное значение ячейки");
          return text;
        });
        if (cells.some((c) => c.trim())) rows.push(cells);
        if (rows.length > 50000) throw new Error("Лимит: 50 000 строк данных");
      }
      return { name: ws.name, headers, rows, headerRow };
    });
    if (!sheets.some((s) => s.rows.length))
      throw new Error("В книге нет строк данных");
    const token = randomUUID();
    if (this.files.size >= 3)
      this.files.delete(this.files.keys().next().value!);
    this.files.set(token, {
      hash: createHash("sha256").update(data).digest("hex"),
      fileName: path.basename(file),
      sheets,
    });
    this.progress("read", 1, 1);
    return {
      token,
      fileName: path.basename(file),
      sheets: sheets.map((s) => ({
        ...s,
        count: s.rows.length,
        rows: s.rows.slice(0, 20),
      })),
    };
  }
  plan(p: ImportInput): {
    validation: Validation;
    records: Planned[];
    hash: string;
  } {
    const file = this.files.get(p.token);
    if (!file) throw new Error("Выберите файл повторно");
    const sheet = file.sheets.find((s) => s.name === p.sheet);
    if (!sheet) throw new Error("Лист не найден");
    const hash = fingerprint({
      file: file.hash,
      sheet: p.sheet,
      mapping: p.mapping,
      mode: p.mode,
      store: p.store,
      policy: p.policy,
    });
    const validation: Validation = {
      creates: 0,
      updates: 0,
      errors: [],
      count: sheet.rows.length,
      duplicate: Boolean(
        this.ledger.db.one("SELECT id FROM imports WHERE fingerprint=?", hash),
      ),
    };
    if (p.mode !== "catalog") {
      if (!p.store) throw new Error("Выберите магазин");
      this.ledger.checkStore(p.store);
    }
    const records: Planned[] = [];
    const seen = new Set<string>();
    const barcodes = new Set<string>();
    const required =
      p.mode === "catalog" ? ["sku", "name"] : ["sku", "quantity"];
    for (const field of required)
      if (!p.mapping[field] || !sheet.headers.includes(p.mapping[field]))
        throw new Error("Не сопоставлено обязательное поле: " + field);
    for (let i = 0; i < sheet.rows.length; i++) {
      try {
        const row = sheet.rows[i];
        const read = (field: string) => {
          const col = sheet.headers.indexOf(p.mapping[field]);
          return col >= 0 ? (row[col]?.trim() ?? "") : "";
        };
        const sku = read("sku");
        if (!sku) throw new Error("Пустой SKU");
        if (seen.has(sku)) throw new Error("Повторный SKU");
        seen.add(sku);
        const existing = this.ledger.db.one<{ id: string }>(
          "SELECT id FROM products WHERE sku=?",
          sku,
        );
        const old = existing ? this.ledger.product(existing.id) : undefined;
        if (p.mode !== "catalog" && !old)
          throw new Error("Товар отсутствует в каталоге");
        if (p.mode === "catalog" && existing && p.policy === "create")
          throw new Error(
            "SKU уже существует; выберите подтверждённое обновление",
          );
        const barcode = read("barcode") || old?.barcode || "";
        if (
          barcode &&
          (barcodes.has(barcode) ||
            this.ledger.db.one(
              "SELECT id FROM products WHERE barcode=? AND id<>?",
              barcode,
              old?.id ?? "",
            ))
        )
          throw new Error("Конфликт штрихкода");
        if (barcode) barcodes.add(barcode);
        const unitText = read("unit");
        const units: Record<string, "pcs" | "kg" | "l"> = {
          pcs: "pcs",
          шт: "pcs",
          "шт.": "pcs",
          kg: "kg",
          кг: "kg",
          l: "l",
          л: "l",
        };
        const unit = unitText
          ? units[unitText.toLowerCase()]
          : (old?.unit ?? "pcs");
        if (!unit) throw new Error("Неизвестная единица измерения");
        const product: ProductInput = {
          ...old,
          sku,
          name: read("name") || old?.name || "",
          barcode,
          category: read("category") || old?.category || "",
          unit,
          price: read("price") ? scaled(read("price"), 2) : (old?.price ?? 0),
          cost: read("cost") ? scaled(read("cost"), 2) : (old?.cost ?? 0),
        };
        const supplier = read("supplier");
        if (supplier) {
          const found = this.ledger.db.one<{ id: string }>(
            "SELECT id FROM suppliers WHERE name=?",
            supplier,
          );
          if (!found) throw new Error("Поставщик не найден: " + supplier);
          product.supplier = found.id;
        }
        const checked = actions.productSave.parse(product);
        if (
          old &&
          old.unit !== unit &&
          this.ledger.db.one(
            "SELECT id FROM lines WHERE product=? LIMIT 1",
            old.id,
          )
        )
          throw new Error("Нельзя менять единицу измерения товара с историей");
        const qty = read("quantity") ? scaled(read("quantity"), 3) : 0;
        if (qty > 1_000_000_000) throw new Error("Слишком большое количество");
        if (unit === "pcs" && qty % 1000)
          throw new Error("Штучный товар требует целого количества");
        if (p.mode === "sales" && qty === 0)
          throw new Error("Количество продажи должно быть положительным");
        let created: string | undefined;
        const date = read("date");
        if (date) {
          const match =
            date.match(/^(\d{2})[./](\d{2})[./](\d{4})$/) ||
            date.match(/^(\d{4})-(\d{2})-(\d{2})$/);
          if (match) {
            const year = Number(match[1].length === 4 ? match[1] : match[3]);
            const month = Number(match[2]);
            const day = Number(match[1].length === 4 ? match[3] : match[1]);
            const d = new Date(year, month - 1, day);
            if (
              d.getFullYear() !== year ||
              d.getMonth() !== month - 1 ||
              d.getDate() !== day
            )
              throw new Error("Некорректная дата");
            created = d.toISOString();
          } else {
            if (
              !/^\d{4}-\d{2}-\d{2}T.+(Z|[+-]\d{2}:\d{2})$/.test(date) ||
              Number.isNaN(Date.parse(date))
            )
              throw new Error(
                "Дата: ДД.ММ.ГГГГ, ГГГГ-ММ-ДД или ISO с часовым поясом",
              );
            created = new Date(date).toISOString();
          }
        }
        records.push({ product: checked, qty, price: checked.price, created });
        if (existing) validation.updates++;
        else validation.creates++;
      } catch (e) {
        validation.errors.push({
          row: i + (sheet.headerRow ?? 1) + 1,
          message: e instanceof Error ? e.message : "Ошибка строки",
        });
      }
    }
    return { validation, records, hash };
  }
  commit(p: z.infer<typeof actions.excelCommit>): string {
    const plan = this.plan(p);
    if (plan.validation.duplicate) throw new Error("Этот импорт уже проведён");
    if (plan.validation.errors.length)
      throw new Error("Исправьте ошибки перед импортом");
    return this.ledger.db.transaction(() => {
      for (const record of plan.records) {
        this.applyRecord(record, p);
      }
      this.finishImport(p, plan.hash, plan.records.length);
      return `Импортировано: ${plan.records.length}`;
    });
  }
  async commitAsync(p: z.infer<typeof actions.excelCommit>): Promise<string> {
    this.cancelled = false;
    const plan = this.plan(p);
    if (plan.validation.duplicate) throw new Error("Этот импорт уже проведён");
    if (plan.validation.errors.length)
      throw new Error("Исправьте ошибки перед импортом");
    return this.ledger.db.transactionAsync(async () => {
      for (let i = 0; i < plan.records.length; i++) {
        if (this.cancelled)
          throw new Error("Операция отменена; изменения откачены");
        const record = plan.records[i];
        this.applyRecord(record, p);
        if (i % 250 === 0) {
          this.progress("import", i, plan.records.length);
          await setImmediate();
        }
      }
      this.finishImport(p, plan.hash, plan.records.length);
      this.progress("import", plan.records.length, plan.records.length);
      return `Импортировано: ${plan.records.length}`;
    });
  }
  applyRecord(record: Planned, p: z.infer<typeof actions.excelCommit>) {
    const product =
      p.mode === "catalog"
        ? this.ledger.saveProductInside(record.product)
        : this.ledger.product(record.product.id!);
    if (p.mode !== "catalog")
      this.ledger.postInside(
        actions.post.parse({
          id: randomUUID(),
          kind: p.mode === "stock" ? "adjustment" : "sale",
          store: p.store,
          created: record.created,
          note: "Импорт " + p.id,
          lines: [
            {
              product: product.id,
              qty: record.qty,
              price: p.mode === "stock" ? product.cost : record.price,
            },
          ],
        }),
      );
  }
  finishImport(
    p: z.infer<typeof actions.excelCommit>,
    hash: string,
    count: number,
  ) {
    this.ledger.db.run(
      "INSERT INTO imports VALUES(?,?,?,?)",
      p.id,
      hash,
      new Date().toISOString(),
      count,
    );
    this.ledger.audit("import.commit", p.id, { mode: p.mode, count });
  }
  getSheet(token: string, name: string) {
    const file = this.files.get(token);
    const sheet = file?.sheets.find((s) => s.name === name);
    if (!file || !sheet) throw new Error("Выберите файл и лист повторно");
    return { file, sheet };
  }
  preview(token: string): Preview {
    const file = this.files.get(token)!;
    return {
      token,
      fileName: file.fileName,
      sheets: file.sheets.map((s) => ({
        ...s,
        count: s.rows.length,
        rows: s.rows.slice(0, 20),
      })),
    };
  }
  edit(p: z.infer<typeof actions.excelEdit>) {
    const { file, sheet } = this.getSheet(p.token, p.sheet);
    if (!sheet.rows[p.row] || p.column >= sheet.headers.length)
      throw new Error("Ячейка вне таблицы");
    sheet.rows[p.row][p.column] = p.value;
    file.hash = fingerprint(file.sheets);
    return this.preview(p.token);
  }
  append(p: z.infer<typeof actions.excelAppend>) {
    const { file, sheet } = this.getSheet(p.token, p.sheet);
    if (p.kind === "row") {
      if (sheet.rows.length >= 50000) throw new Error("Лимит строк");
      sheet.rows.push(sheet.headers.map(() => ""));
    } else {
      if (
        sheet.headers.length >= 100 ||
        !p.name ||
        sheet.headers.includes(p.name)
      )
        throw new Error("Укажите уникальное название столбца");
      sheet.headers.push(p.name);
      sheet.rows.forEach((r) => r.push(""));
    }
    file.hash = fingerprint(file.sheets);
    return this.preview(p.token);
  }
  transform(p: z.infer<typeof actions.excelExport>) {
    const { sheet } = this.getSheet(p.token, p.sheet);
    let rows = sheet.rows
      .filter(
        (r) =>
          !p.filter ||
          r.some((v) => normalizeHeader(v).includes(normalizeHeader(p.filter))),
      )
      .map((r) => [...r]);
    if (p.deduplicate) {
      const seen = new Set<string>();
      rows = rows.filter((r) => {
        const key = JSON.stringify(r);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    if (p.pricePercent) {
      const col = sheet.headers.indexOf(p.priceColumn);
      if (col < 0) throw new Error("Выберите колонку цены");
      rows.forEach((r) => {
        r[col] = (
          mulDiv(scaled(r[col], 2), 100 + p.pricePercent, 100) / 100
        ).toFixed(2);
      });
    }
    return { headers: sheet.headers, rows };
  }
  combine(p: z.infer<typeof actions.excelCombine>, second: ExcelSheet) {
    const { sheet } = this.getSheet(p.token, p.sheet);
    if (JSON.stringify(sheet.headers) !== JSON.stringify(second.headers))
      throw new Error(
        "Для объединения заголовки и порядок столбцов должны совпадать",
      );
    if (p.mode === "merge") {
      if (sheet.rows.length + second.rows.length > 50000)
        throw new Error("Лимит строк");
      return { headers: sheet.headers, rows: [...sheet.rows, ...second.rows] };
    }
    const key = sheet.headers.indexOf(p.key);
    if (key < 0) throw new Error("Колонка ключа не найдена");
    const map = (rows: string[][]) => {
      const m = new Map<string, string[]>();
      for (const row of rows) {
        if (!row[key] || m.has(row[key]))
          throw new Error("Пустой или повторный ключ сравнения");
        m.set(row[key], row);
      }
      return m;
    };
    const a = map(sheet.rows),
      b = map(second.rows);
    const rows: string[][] = [];
    for (const id of new Set([...a.keys(), ...b.keys()])) {
      const left = a.get(id),
        right = b.get(id);
      if (JSON.stringify(left) !== JSON.stringify(right))
        rows.push([
          id,
          left ? "Изменён / удалён" : "Добавлен",
          JSON.stringify(left ?? []),
          JSON.stringify(right ?? []),
        ]);
    }
    return {
      headers: [p.key, "Изменение", "Первая таблица", "Вторая таблица"],
      rows,
    };
  }
  async write(file: string, headers: string[], rows: (string | number)[][]) {
    const book = new ExcelJS.Workbook();
    book.creator = "StoreFlow";
    const sheet = book.addWorksheet("StoreFlow");
    sheet.addRow(headers);
    sheet.addRows(rows);
    sheet.getRow(1).font = { bold: true, color: { argb: "FFFFFFFF" } };
    sheet.getRow(1).fill = {
      type: "pattern",
      pattern: "solid",
      fgColor: { argb: "FF205E58" },
    };
    sheet.views = [{ state: "frozen", ySplit: 1 }];
    sheet.autoFilter = { from: "A1", to: { row: 1, column: headers.length } };
    sheet.columns.forEach((c) => {
      c.width = 24;
    });
    // Strings stay strings in XLSX; no untrusted cell is converted to a formula.
    const temp = file + "." + randomUUID() + ".tmp";
    try {
      await book.xlsx.writeFile(temp);
      await fs.rename(temp, file);
    } finally {
      await fs.rm(temp, { force: true });
    }
  }
}

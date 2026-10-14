import { z } from "zod";

const id = z.string().uuid();
const text = z.string().trim().min(1).max(300);
const amount = z.number().int().min(0).max(1_000_000_000);
const qty = z.number().int().min(0).max(1_000_000_000);
export const productSchema = z.object({
  id: id.optional(),
  sku: text,
  name: text,
  barcode: z.string().trim().max(100).default(""),
  category: z.string().max(150).default(""),
  brand: z.string().max(150).default(""),
  description: z.string().max(3000).default(""),
  unit: z.enum(["pcs", "kg", "l"]).default("pcs"),
  cost: amount.default(0),
  price: amount.default(0),
  minimum: amount.default(0),
  supplier: id.nullable().default(null),
  active: z.boolean().default(true),
  tax: z.number().int().min(0).max(10000).default(0),
});
export type ProductInput = z.input<typeof productSchema>;
export type Product = z.output<typeof productSchema> & {
  id: string;
  created: string;
  updated: string;
};
export type Store = {
  id: string;
  name: string;
  address: string;
  contact: string;
  active: number;
};
export type Supplier = { id: string; name: string; contact: string };
export type Balance = {
  store: string;
  product: string;
  qty: number;
  value: number;
  name: string;
  sku: string;
  unit: string;
  minimum: number;
  storeName: string;
};
export type Document = {
  id: string;
  kind: string;
  store: string;
  target: string | null;
  status: string;
  created: string;
  total: number;
  cost: number;
  discount: number;
  note: string;
  reference: string | null;
};
export type Line = {
  id: string;
  document: string;
  product: string;
  qty: number;
  amount: number;
  cost: number;
  discount: number;
  source: string | null;
  name: string;
  sku: string;
  unit: string;
  returned: number;
};
export type Audit = {
  id: number;
  created: string;
  action: string;
  entity: string;
  details: string;
};
export type Period = { store?: string; from?: string; to?: string };
export type Metrics = {
  inventoryByUnit: { unit: string; qty: number }[];
  revenue: number;
  cost: number;
  grossProfit: number;
  sales: number;
  returns: number;
  discounts: number;
  refunds: number;
  average: number;
  inventory: number;
  inventoryValue: number;
  low: number;
  products: number;
  stores: number;
  today: number;
  daily: { day: string; revenue: number; profit: number }[];
  byStore: { name: string; revenue: number; profit: number }[];
  top: { name: string; qty: number; revenue: number }[];
  categories: { name: string; revenue: number }[];
};
export type Snapshot = {
  brand: {
    name: string;
    fullName: string;
    developer: string;
    logo: string;
    version: string;
  };
  demo: boolean;
  products: Product[];
  productCount: number;
  stores: Store[];
  suppliers: Supplier[];
  balances: Balance[];
  documents: Document[];
  audit: Audit[];
  metrics: Metrics;
  settings: Record<string, string>;
  imports: { id: string; created: string; count: number }[];
  templates: { name: string; mapping: string }[];
};
export type Mapping = Record<string, string>;
export type ExcelSheet = {
  name: string;
  headers: string[];
  rows: string[][];
  headerRow?: number;
};
export type Preview = {
  token: string;
  fileName: string;
  sheets: {
    name: string;
    headers: string[];
    count: number;
    rows: string[][];
  }[];
};
export type Validation = {
  creates: number;
  updates: number;
  errors: { row: number; message: string }[];
  count: number;
  duplicate: boolean;
};
export const actions = {
  snapshot: z.object({
    search: z.string().max(300).default(""),
    page: z.number().int().min(0).max(10000).default(0),
    category: z.string().max(150).default(""),
    sort: z.enum(["name", "price", "sku"]).default("name"),
    store: id.optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
  }),
  productSave: productSchema,
  bulkPrice: z.object({ ids: z.array(id).min(1).max(1000), price: amount }),
  storeSave: z.object({
    id: id.optional(),
    name: text,
    address: z.string().max(500).default(""),
    contact: z.string().max(300).default(""),
    active: z.boolean().default(true),
  }),
  supplierSave: z.object({
    id: id.optional(),
    name: text,
    contact: z.string().max(300).default(""),
  }),
  post: z.object({
    id,
    kind: z.enum([
      "receipt",
      "sale",
      "writeoff",
      "supplierReturn",
      "adjustment",
      "transfer",
    ]),
    store: id,
    target: id.optional(),
    note: z.string().max(2000).default(""),
    discount: amount.default(0),
    lines: z
      .array(
        z.object({
          product: id,
          qty,
          price: amount.optional(),
          discount: amount.default(0),
        }),
      )
      .min(1)
      .max(500),
    created: z.string().datetime().optional(),
  }),
  returnSale: z.object({
    id,
    sale: id,
    lines: z
      .array(z.object({ line: id, qty: qty.refine((v) => v > 0) }))
      .min(1)
      .max(500),
  }),
  receiveTransfer: z.object({ id }),
  lines: z.object({ id }),
  settings: z.object({
    language: z.enum(["ru", "uk"]),
    theme: z.enum(["light", "dark"]),
    currency: z.enum(["UAH", "RUB", "EUR", "USD"]),
    autoBackup: z.enum(["off", "daily"]),
  }),
  excelOpen: z.object({}),
  cancel: z.object({}),
  excelEdit: z.object({
    token: id,
    sheet: text,
    row: z.number().int().min(0).max(50000),
    column: z.number().int().min(0).max(99),
    value: z.string().max(10000),
  }),
  excelRows: z.object({
    token: id,
    sheet: text,
    offset: z.number().int().min(0).max(50000).default(0),
  }),
  excelAppend: z.object({
    token: id,
    sheet: text,
    kind: z.enum(["row", "column"]),
    name: z.string().max(300).default(""),
  }),
  excelExport: z.object({
    token: id,
    sheet: text,
    filter: z.string().max(300).default(""),
    deduplicate: z.boolean().default(false),
    priceColumn: z.string().max(300).default(""),
    pricePercent: z.number().int().min(-100).max(1000).default(0),
  }),
  excelCombine: z.object({
    token: id,
    sheet: text,
    mode: z.enum(["merge", "compare"]),
    key: text,
  }),
  excelValidate: z.object({
    token: id,
    sheet: text,
    mapping: z.record(z.string(), z.string()),
    store: id.optional(),
    mode: z.enum(["catalog", "stock", "sales"]).default("catalog"),
    policy: z.enum(["create", "update"]).default("create"),
  }),
  excelCommit: z.object({
    token: id,
    sheet: text,
    mapping: z.record(z.string(), z.string()),
    store: id.optional(),
    mode: z.enum(["catalog", "stock", "sales"]).default("catalog"),
    policy: z.enum(["create", "update"]).default("create"),
    id,
  }),
  templateSave: z.object({
    name: text,
    mapping: z.record(z.string(), z.string()),
  }),
  export: z.object({
    report: z.enum([
      "catalog",
      "stock",
      "sales",
      "movements",
      "low",
      "unsold",
      "stores",
      "categories",
      "profit",
      "returns",
      "prices",
      "receipts",
      "transfers",
      "adjustments",
    ]),
    store: id.optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
  }),
  excelSave: z.object({
    headers: z.array(z.string().max(300)).min(1).max(100),
    rows: z.array(z.array(z.string().max(10000))).max(50000),
  }),
  backup: z.object({}),
  restore: z.object({}),
  backups: z.object({}),
  demo: z.object({ enabled: z.boolean() }),
  assistant: z.object({
    query: text,
    store: id.optional(),
    from: z.string().datetime().optional(),
    to: z.string().datetime().optional(),
  }),
  demoReset: z.object({}),
};
export type Action = keyof typeof actions;
export type ApiResult =
  | Snapshot
  | Product
  | Store
  | Supplier
  | Document
  | Line[]
  | Preview
  | Validation
  | string
  | string[]
  | null;
export type Progress = { phase: string; completed: number; total: number };
export interface Bridge {
  call<T = ApiResult>(action: Action, input?: unknown): Promise<T>;
  onProgress(callback: (progress: Progress) => void): () => void;
}
declare global {
  interface Window {
    storeflow: Bridge;
  }
}

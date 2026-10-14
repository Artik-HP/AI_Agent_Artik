import { useState, type FormEvent } from "react";
import type {
  Product,
  Store,
  Supplier,
  Line,
  Document,
  ProductInput,
} from "../shared/contracts";
import type { Key } from "./i18n";
import { scaled, mulDiv } from "../core/numbers";
import { useUI, Field, Modal } from "./ui";

export function ProductForm({
  product,
  close,
}: {
  product?: Product;
  close: () => void;
}) {
  const [error, setError] = useState("");
  const { t, data, act, busy } = useUI();
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const value = (k: string) => String(f.get(k) ?? "");
    const input: ProductInput = {
      id: product?.id,
      sku: value("sku"),
      name: value("name"),
      barcode: value("barcode"),
      category: value("category"),
      brand: value("brand"),
      description: value("description"),
      unit: value("unit") as Product["unit"],
      cost: scaled(value("cost"), 2),
      price: scaled(value("price"), 2),
      minimum: scaled(value("minimum"), 3),
      supplier: value("supplier") || null,
      tax: scaled(value("tax"), 2),
      active: f.get("active") === "on",
    };
    await act("productSave", input);
    close();
  }
  return (
    <Modal title={product ? t("edit") : t("newProduct")} close={close}>
      <form
        onSubmit={(e) => {
          void save(e).catch((e) =>
            setError(e instanceof Error ? e.message : String(e)),
          );
        }}
      >
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <Field label={t("active")}>
          <input
            type="checkbox"
            name="active"
            defaultChecked={product?.active ?? true}
          />
        </Field>
        <div className="form-grid">
          {(["sku", "name", "barcode", "category", "brand"] as const).map(
            (k) => (
              <Field key={k} label={t(k)}>
                <input
                  name={k}
                  defaultValue={product?.[k] ?? ""}
                  required={k === "sku" || k === "name"}
                  maxLength={300}
                />
              </Field>
            ),
          )}
          <Field label={t("unit")}>
            <select name="unit" defaultValue={product?.unit ?? "pcs"}>
              {(["pcs", "kg", "l"] as const).map((k) => (
                <option key={k} value={k}>
                  {t(k)}
                </option>
              ))}
            </select>
          </Field>
          {(["cost", "price", "minimum", "tax"] as const).map((k) => (
            <Field key={k} label={t(k)}>
              <input
                name={k}
                inputMode="decimal"
                defaultValue={String(
                  (product?.[k] ?? 0) / (k === "minimum" ? 1000 : 100),
                )}
                required
              />
            </Field>
          ))}
          <Field label={t("supplier")}>
            <select name="supplier" defaultValue={product?.supplier ?? ""}>
              <option value="">—</option>
              {data.suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t("description")}>
            <textarea
              name="description"
              defaultValue={product?.description ?? ""}
            />
          </Field>
        </div>
        <div className="modal-actions">
          <button type="button" onClick={close}>
            {t("cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {t("save")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function EntityForm({
  kind,
  entity,
  close,
}: {
  kind: "store" | "supplier";
  entity?: Store | Supplier;
  close: () => void;
}) {
  const [error, setError] = useState("");
  const { t, act, busy } = useUI();
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const input = {
      id: entity?.id,
      name: String(f.get("name")),
      contact: String(f.get("contact")),
      address: String(f.get("address") ?? ""),
      active: f.get("active") === "on",
    };
    await act(kind === "store" ? "storeSave" : "supplierSave", input);
    close();
  }
  return (
    <Modal
      title={
        entity ? t("edit") : t(kind === "store" ? "newStore" : "newSupplier")
      }
      close={close}
    >
      <form
        onSubmit={(e) => {
          void save(e).catch((e) =>
            setError(e instanceof Error ? e.message : String(e)),
          );
        }}
      >
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <Field label={t("name")}>
          <input name="name" defaultValue={entity?.name ?? ""} required />
        </Field>
        {kind === "store" && (
          <Field label={t("active")}>
            <input
              name="active"
              type="checkbox"
              defaultChecked={
                entity && "active" in entity ? Boolean(entity.active) : true
              }
            />
          </Field>
        )}
        {kind === "store" && (
          <Field label={t("address")}>
            <input
              name="address"
              defaultValue={entity && "address" in entity ? entity.address : ""}
            />
          </Field>
        )}
        <Field label={t("contact")}>
          <input name="contact" defaultValue={entity?.contact ?? ""} />
        </Field>
        <div className="modal-actions">
          <button type="button" onClick={close}>
            {t("cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {t("save")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
type FormLine = {
  key: string;
  product: string;
  qty: string;
  price: string;
  discount: string;
};
export function DocumentForm({
  sale,
  store,
  close,
}: {
  sale: boolean;
  store: string;
  close: () => void;
}) {
  const [error, setError] = useState("");
  const { data, t, act, busy, confirm, money } = useUI();
  const [kind, setKind] = useState(sale ? "sale" : "receipt");
  const [lines, setLines] = useState<FormLine[]>([
    {
      key: crypto.randomUUID(),
      product: "",
      qty: "1",
      price: "",
      discount: "0",
    },
  ]);
  const [discount, setDiscount] = useState("0");
  const [docId] = useState(crypto.randomUUID());
  function update(index: number, patch: Partial<FormLine>) {
    setLines((prev) =>
      prev.map((l, i) => (i === index ? { ...l, ...patch } : l)),
    );
  }
  let total = 0;
  try {
    total =
      lines.reduce(
        (sum, l) =>
          sum +
          mulDiv(scaled(l.price || "0", 2), scaled(l.qty, 3), 1000) -
          scaled(l.discount, 2),
        0,
      ) - scaled(discount, 2);
  } catch {
    /* Invalid draft stays editable. */
  }
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const input = {
      id: docId,
      kind,
      store: String(f.get("store")),
      target: String(f.get("target") || "") || undefined,
      note: String(f.get("note") ?? ""),
      discount: sale ? scaled(discount, 2) : 0,
      lines: lines.map((l) => ({
        product: l.product,
        qty: scaled(l.qty, 3),
        price: l.price ? scaled(l.price, 2) : undefined,
        discount: sale ? scaled(l.discount, 2) : 0,
      })),
    };
    if (!(await confirm(t("confirmPost")))) return;
    await act("post", input);
    close();
  }
  return (
    <Modal title={t(sale ? "newSale" : "stockOperation")} close={close}>
      <form
        onSubmit={(e) => {
          void save(e).catch((e) =>
            setError(e instanceof Error ? e.message : String(e)),
          );
        }}
      >
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <div className="form-grid">
          <Field label={t("store")}>
            <select name="store" defaultValue={store} required>
              <option value="">{t("selectStore")}</option>
              {data.stores
                .filter((s) => s.active)
                .map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
            </select>
          </Field>
          {!sale && (
            <Field label={t("operation")}>
              <select value={kind} onChange={(e) => setKind(e.target.value)}>
                {(
                  [
                    "receipt",
                    "writeoff",
                    "supplierReturn",
                    "adjustment",
                    "transfer",
                  ] as const
                ).map((k) => (
                  <option key={k} value={k}>
                    {t(k)}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {kind === "transfer" && (
            <Field label={t("target")}>
              <select name="target" required>
                <option value="">—</option>
                {data.stores
                  .filter((s) => s.active)
                  .map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
              </select>
            </Field>
          )}
          <Field label={t("note")}>
            <input name="note" required={kind === "adjustment"} />
          </Field>
        </div>
        <div className="document-lines">
          {lines.map((line, i) => (
            <div className="doc-line" key={line.key}>
              <Field label={t("products")}>
                <select
                  required
                  value={line.product}
                  onChange={(e) => {
                    const p = data.products.find(
                      (p) => p.id === e.target.value,
                    );
                    update(i, {
                      product: e.target.value,
                      price: p ? String((sale ? p.price : p.cost) / 100) : "",
                    });
                  }}
                >
                  <option value="">—</option>
                  {data.products
                    .filter((p) => p.active)
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.sku} · {p.name}
                      </option>
                    ))}
                </select>
              </Field>
              <Field label={t("quantity")}>
                <input
                  required
                  value={line.qty}
                  onChange={(e) => update(i, { qty: e.target.value })}
                />
              </Field>
              {(sale || kind === "receipt" || kind === "adjustment") && (
                <Field label={t(sale ? "price" : "cost")}>
                  <input
                    value={line.price}
                    onChange={(e) => update(i, { price: e.target.value })}
                  />
                </Field>
              )}
              {sale && (
                <Field label={t("discount")}>
                  <input
                    value={line.discount}
                    onChange={(e) => update(i, { discount: e.target.value })}
                  />
                </Field>
              )}
              <button
                type="button"
                disabled={lines.length === 1}
                onClick={() =>
                  setLines((prev) => prev.filter((_, j) => j !== i))
                }
              >
                {t("remove")}
              </button>
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={() =>
            setLines((prev) => [
              ...prev,
              {
                key: crypto.randomUUID(),
                product: "",
                qty: "1",
                price: "",
                discount: "0",
              },
            ])
          }
        >
          {t("addLine")}
        </button>
        {sale && (
          <div className="sale-total">
            <Field label={t("discount")}>
              <input
                value={discount}
                onChange={(e) => setDiscount(e.target.value)}
              />
            </Field>
            <strong>
              {t("total")}: {money(total)}
            </strong>
          </div>
        )}
        <div className="modal-actions">
          <button type="button" onClick={close}>
            {t("cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {t("post")}
          </button>
        </div>
      </form>
    </Modal>
  );
}
export function ReturnForm({
  doc,
  lines,
  close,
}: {
  doc: Document;
  lines: Line[];
  close: () => void;
}) {
  const [error, setError] = useState("");
  const { t, act, busy, confirm, quantity } = useUI();
  const [id] = useState(crypto.randomUUID());
  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const selected = lines
      .map((l) => ({
        line: l.id,
        qty: scaled(String(form.get(l.id) || "0"), 3),
      }))
      .filter((l) => l.qty > 0);
    if (!(await confirm(t("confirmPost")))) return;
    await act("returnSale", { id, sale: doc.id, lines: selected });
    close();
  }
  return (
    <Modal title={t("returnItems")} close={close}>
      <form
        onSubmit={(e) => {
          void save(e).catch((e) =>
            setError(e instanceof Error ? e.message : String(e)),
          );
        }}
      >
        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        {lines.map((l) => (
          <Field
            key={l.id}
            label={`${l.name} · ${quantity(l.qty - l.returned)} ${t(l.unit as Key)}`}
          >
            <input
              name={l.id}
              defaultValue="0"
              disabled={l.returned === l.qty}
            />
          </Field>
        ))}
        <div className="modal-actions">
          <button type="button" onClick={close}>
            {t("cancel")}
          </button>
          <button className="primary" disabled={busy}>
            {t("post")}
          </button>
        </div>
      </form>
    </Modal>
  );
}

import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  LayoutDashboard,
  Package,
  Warehouse,
  ShoppingBag,
  Store as StoreIcon,
  Truck,
  FileSpreadsheet,
  ChartNoAxesCombined,
  Files,
  History,
  Sparkles,
  Settings,
  Search,
  Bell,
  Sun,
  Moon,
  ChevronRight,
  ArrowUpRight,
} from "lucide-react";
import type {
  Action,
  Snapshot,
  Product,
  Store,
  Supplier,
  Line,
} from "../shared/contracts";
import { ru, uk, type Key } from "./i18n";
import { Context, Field, Modal, Table } from "./ui";
import { ProductForm, EntityForm, DocumentForm, ReturnForm } from "./Forms";
import { Dashboard } from "./Dashboard";
import { ExcelPage } from "./Excel";
import { scaled } from "../core/numbers";

const nav = [
  ["home", LayoutDashboard],
  ["products", Package],
  ["stock", Warehouse],
  ["sales", ShoppingBag],
  ["stores", StoreIcon],
  ["suppliers", Truck],
  ["excel", FileSpreadsheet],
  ["analytics", ChartNoAxesCombined],
  ["reports", Files],
  ["history", History],
  ["assistant", Sparkles],
  ["settings", Settings],
] as const;
export function App() {
  const [progress, setProgress] = useState<{
    phase: string;
    completed: number;
    total: number;
  } | null>(null);
  useEffect(() => window.storeflow.onProgress(setProgress), []);
  const [data, setData] = useState<Snapshot | null>(null);
  const [section, setSection] = useState<Key>("home");
  useEffect(() => {
    window.scrollTo(0, 0);
  }, [section]);
  const [store, setStore] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const [category, setCategory] = useState("");
  const [sort, setSort] = useState("name");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [modal, setModal] = useState<ReactNode | null>(null);
  const [lang, setLang] = useState<"ru" | "uk">("ru");
  const [theme, setTheme] = useState("light");
  const [selected, setSelected] = useState<string[]>([]);
  const [notification, setNotification] = useState(false);
  const [confirmation, setConfirmation] = useState<{
    message: string;
    resolve: (v: boolean) => void;
  } | null>(null);
  const t = useCallback((k: Key) => (lang === "uk" ? uk : ru)[k], [lang]);
  const currency = data?.settings.currency ?? "UAH";
  const money = (v: number) =>
    new Intl.NumberFormat(lang === "uk" ? "uk-UA" : "ru-RU", {
      style: "currency",
      currency,
    }).format(v / 100);
  const quantity = (v: number) =>
    new Intl.NumberFormat(lang === "uk" ? "uk-UA" : "ru-RU", {
      maximumFractionDigits: 3,
    }).format(v / 1000);
  const period = {
    store: store || undefined,
    from: from ? new Date(from + "T00:00:00").toISOString() : undefined,
    to: to ? new Date(to + "T23:59:59.999").toISOString() : undefined,
  };
  const refresh = useCallback(async () => {
    const result = await window.storeflow.call<Snapshot>("snapshot", {
      search,
      page,
      category,
      sort,
      store: store || undefined,
      from: from ? new Date(from + "T00:00:00").toISOString() : undefined,
      to: to ? new Date(to + "T23:59:59.999").toISOString() : undefined,
    });
    setData(result);
    setLang(result.settings.language === "uk" ? "uk" : "ru");
    setTheme(result.settings.theme ?? "light");
  }, [search, page, category, sort, store, from, to]);
  useEffect(() => {
    let valid = true;
    const timer = setTimeout(() => {
      if (valid) void refresh().catch((e) => setError(String(e)));
    }, 150);
    return () => {
      valid = false;
      clearTimeout(timer);
    };
  }, [refresh]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.lang = lang;
  }, [theme, lang]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(""), 4500);
    return () => clearTimeout(timer);
  }, [notice]);
  const act = async <T,>(action: Action, input: unknown = {}): Promise<T> => {
    setBusy(true);
    setProgress(null);
    setError("");
    try {
      const value = await window.storeflow.call<T>(action, input);
      if (
        ![
          "snapshot",
          "lines",
          "excelValidate",
          "excelOpen",
          "backups",
        ].includes(action)
      ) {
        await refresh();
        if (value !== null) setNotice(t("success"));
      }
      return value;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      throw e;
    } finally {
      setBusy(false);
      setProgress(null);
    }
  };
  const confirm = (message: string) =>
    new Promise<boolean>((resolve) => setConfirmation({ message, resolve }));
  const close = () => setModal(null);
  async function changeSettings(patch: Record<string, string>) {
    await act("settings", {
      language: lang,
      theme,
      currency,
      autoBackup: data?.settings.autoBackup ?? "off",
      ...patch,
    });
  }
  const safe = (fn: () => Promise<unknown>) => {
    void fn().catch((e) =>
      setError(e instanceof Error ? e.message : String(e)),
    );
  };
  function preset(n: number | "month" | "today" | "yesterday" | "all") {
    if (n === "all") {
      setFrom("");
      setTo("");
      return;
    }
    const now = new Date();
    if (n === "yesterday") now.setDate(now.getDate() - 1);
    const start = new Date(now);
    if (typeof n === "number") start.setDate(start.getDate() - n + 1);
    if (n === "month") start.setDate(1);
    const local = (d: Date) =>
      `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    setFrom(local(start));
    setTo(local(now));
  }
  if (!data)
    return (
      <div className="boot">
        <h1>StoreFlow</h1>
        <p>{error || t("loading")}</p>
      </div>
    );
  const documents = data.documents.filter((d) =>
    section === "sales" ? d.kind === "sale" || d.kind === "return" : true,
  );
  const editProduct = (product?: Product) =>
    setModal(<ProductForm product={product} close={close} />);
  const editEntity = (kind: "store" | "supplier", entity?: Store | Supplier) =>
    setModal(<EntityForm kind={kind} entity={entity} close={close} />);
  const exportReport = (report: string) =>
    safe(() => act("export", { report, ...period }));
  let content: ReactNode;
  switch (section) {
    case "home":
    case "analytics":
      content = <Dashboard extended={section === "analytics"} />;
      break;
    case "products":
      content = (
        <>
          <div className="toolbar">
            <button className="primary" onClick={() => editProduct()}>
              {t("newProduct")}
            </button>
            <button onClick={() => exportReport("catalog")}>
              {t("export")}
            </button>
            <select
              aria-label={t("category")}
              value={category}
              onChange={(e) => {
                setCategory(e.target.value);
                setPage(0);
              }}
            >
              <option value="">{t("allCategories")}</option>
              {Array.from(new Set(data.products.map((p) => p.category)))
                .filter(Boolean)
                .map((c) => (
                  <option key={c}>{c}</option>
                ))}
            </select>
            <select
              aria-label={t("select")}
              value={sort}
              onChange={(e) => setSort(e.target.value)}
            >
              {(["name", "price", "sku"] as const).map((k) => (
                <option key={k} value={k}>
                  {t(k)}
                </option>
              ))}
            </select>
            <button
              disabled={!selected.length || busy}
              onClick={() =>
                setModal(
                  <PriceForm
                    ids={selected}
                    close={() => {
                      setSelected([]);
                      close();
                    }}
                  />,
                )
              }
            >
              {t("bulkPrice")} ({selected.length})
            </button>
          </div>
          <section className="panel no-padding">
            <Table
              headers={[
                t("select"),
                t("sku"),
                t("name"),
                t("category"),
                t("price"),
                t("cost"),
                t("status"),
                t("actions"),
              ]}
              rows={data.products.map((p) => [
                <input
                  type="checkbox"
                  aria-label={p.sku}
                  checked={selected.includes(p.id)}
                  onChange={(e) =>
                    setSelected((s) =>
                      e.target.checked
                        ? [...s, p.id]
                        : s.filter((id) => id !== p.id),
                    )
                  }
                />,
                <code>{p.sku}</code>,
                <strong>{p.name}</strong>,
                p.category,
                money(p.price),
                money(p.cost),
                <span className={"badge " + (p.active ? "green" : "")}>
                  {t(p.active ? "active" : "archived")}
                </span>,
                <div className="row-actions">
                  <button onClick={() => editProduct(p)}>{t("edit")}</button>
                  <button
                    disabled={!p.active || busy}
                    onClick={() =>
                      safe(async () => {
                        if (await confirm(t("confirmArchive")))
                          await act("productSave", { ...p, active: false });
                      })
                    }
                  >
                    {t("archive")}
                  </button>
                </div>,
              ])}
            />
          </section>
          <div className="pagination">
            <span>
              {data.productCount} · {t("page")} {page + 1}
            </span>
            <button disabled={!page} onClick={() => setPage((p) => p - 1)}>
              {t("previous")}
            </button>
            <button
              disabled={(page + 1) * 100 >= data.productCount}
              onClick={() => setPage((p) => p + 1)}
            >
              {t("next")}
            </button>
          </div>
        </>
      );
      break;
    case "stores":
    case "suppliers": {
      const kind = section === "stores" ? "store" : "supplier";
      const entities = section === "stores" ? data.stores : data.suppliers;
      content = (
        <>
          <div className="toolbar">
            <button className="primary" onClick={() => editEntity(kind)}>
              {t(kind === "store" ? "newStore" : "newSupplier")}
            </button>
          </div>
          <div className="entity-grid">
            {entities.map((e) => (
              <article className="panel entity" key={e.id}>
                <span className="entity-icon">{e.name[0]}</span>
                <h2>{e.name}</h2>
                {"address" in e && <p>{String(e.address || "—")}</p>}
                <p>{e.contact || "—"}</p>
                <button onClick={() => editEntity(kind, e)}>
                  {t("edit")} <ChevronRight size={14} />
                </button>
              </article>
            ))}
          </div>
          {!entities.length && (
            <div className="empty">
              <h3>{t("empty")}</h3>
              <p>{t("emptyHint")}</p>
            </div>
          )}
        </>
      );
      break;
    }
    case "stock":
      content = (
        <>
          <div className="toolbar">
            <button
              className="primary"
              onClick={() =>
                setModal(
                  <DocumentForm sale={false} store={store} close={close} />,
                )
              }
            >
              {t("stockOperation")}
            </button>
            <button onClick={() => exportReport("stock")}>{t("export")}</button>
          </div>
          <section className="panel no-padding">
            <Table
              headers={[
                t("store"),
                t("sku"),
                t("name"),
                t("quantity"),
                t("value"),
                t("status"),
              ]}
              rows={data.balances.map((b) => [
                b.storeName,
                b.sku,
                b.name,
                quantity(b.qty) + " " + t(b.unit as Key),
                money(b.value),
                b.qty <= b.minimum ? (
                  <span className="badge amber">{t("low")}</span>
                ) : (
                  "—"
                ),
              ])}
            />
          </section>
          <section className="panel">
            <h2>{t("transfers")}</h2>
            <Table
              headers={[
                t("date"),
                t("store"),
                t("target"),
                t("status"),
                t("actions"),
              ]}
              rows={data.documents
                .filter((d) => d.kind === "transfer")
                .map((d) => [
                  new Date(d.created).toLocaleString(),
                  data.stores.find((s) => s.id === d.store)?.name,
                  data.stores.find((s) => s.id === d.target)?.name,
                  t(d.status as Key),
                  d.status === "transit" ? (
                    <button
                      disabled={busy}
                      onClick={() =>
                        safe(async () => {
                          if (await confirm(t("receive")))
                            await act("receiveTransfer", { id: d.id });
                        })
                      }
                    >
                      {t("receive")}
                    </button>
                  ) : (
                    "—"
                  ),
                ])}
            />
          </section>
        </>
      );
      break;
    case "sales":
      content = (
        <>
          <div className="toolbar">
            <button
              className="primary"
              onClick={() =>
                setModal(<DocumentForm sale store={store} close={close} />)
              }
            >
              {t("newSale")}
            </button>
            <button onClick={() => exportReport("sales")}>{t("export")}</button>
          </div>
          <section className="panel no-padding">
            <Table
              headers={[
                t("date"),
                t("operation"),
                t("store"),
                t("total"),
                t("discount"),
                t("actions"),
              ]}
              rows={documents.map((d) => [
                new Date(d.created).toLocaleString(),
                <>
                  <span className="badge">{t(d.kind as Key)}</span>{" "}
                  <code>{d.id.slice(0, 8)}</code>
                </>,
                data.stores.find((s) => s.id === d.store)?.name,
                money(d.total),
                money(d.discount),
                d.kind === "sale" ? (
                  <button
                    onClick={() =>
                      safe(async () => {
                        const lines = await act<Line[]>("lines", { id: d.id });
                        setModal(
                          <ReturnForm doc={d} lines={lines} close={close} />,
                        );
                      })
                    }
                  >
                    {t("returnItems")}
                  </button>
                ) : (
                  "—"
                ),
              ])}
            />
          </section>
        </>
      );
      break;
    case "excel":
      content = <ExcelPage key={store + data.demo} store={store} />;
      break;
    case "reports":
      content = (
        <div className="report-grid">
          {(
            [
              "sales",
              "stores",
              "categories",
              "profit",
              "stock",
              "movements",
              "returns",
              "low",
              "unsold",
              "prices",
              "receipts",
              "transfers",
              "adjustments",
              "catalog",
            ] as const
          ).map((k) => (
            <button
              className="panel report-card"
              key={k}
              onClick={() => exportReport(k)}
              disabled={busy}
            >
              <FileSpreadsheet size={24} />
              <strong>{t(k)}</strong>
              <span>
                {t("export")} <ArrowUpRight size={15} />
              </span>
            </button>
          ))}
        </div>
      );
      break;
    case "history":
      content = (
        <section className="panel no-padding">
          <Table
            headers={[t("date"), t("operation"), t("name"), t("description")]}
            rows={data.audit.map((a) => [
              new Date(a.created).toLocaleString(),
              a.action,
              a.entity.slice(0, 8),
              <details>
                <summary>{t("description")}</summary>
                <pre>{JSON.stringify(JSON.parse(a.details), null, 2)}</pre>
              </details>,
            ])}
          />
        </section>
      );
      break;
    case "assistant":
      content = <Assistant period={period} />;
      break;
    case "settings":
      content = (
        <>
          <section className="panel settings-panel">
            <h2>{t("settings")}</h2>
            <div className="form-grid">
              <Field label={t("language")}>
                <select
                  value={lang}
                  onChange={(e) =>
                    safe(() => changeSettings({ language: e.target.value }))
                  }
                >
                  <option value="ru">Русский</option>
                  <option value="uk">Українська</option>
                </select>
              </Field>
              <Field label={t("theme")}>
                <select
                  value={theme}
                  onChange={(e) =>
                    safe(() => changeSettings({ theme: e.target.value }))
                  }
                >
                  <option value="light">{t("light")}</option>
                  <option value="dark">{t("dark")}</option>
                </select>
              </Field>
              <Field label={t("currency")}>
                <select
                  value={currency}
                  onChange={(e) =>
                    safe(() => changeSettings({ currency: e.target.value }))
                  }
                >
                  {["UAH", "RUB", "EUR", "USD"].map((c) => (
                    <option key={c}>{c}</option>
                  ))}
                </select>
              </Field>
              <Field label={t("autoBackup")}>
                <select
                  value={data.settings.autoBackup ?? "off"}
                  onChange={(e) =>
                    safe(() => changeSettings({ autoBackup: e.target.value }))
                  }
                >
                  <option value="off">{t("off")}</option>
                  <option value="daily">{t("daily")}</option>
                </select>
              </Field>
            </div>
          </section>
          <section className="panel">
            <h2>{t("backup")}</h2>
            <p>{t("backupInfo")}</p>
            <p>
              {t("lastBackup")}:{" "}
              {data.settings.lastBackup
                ? new Date(data.settings.lastBackup).toLocaleString()
                : "—"}
            </p>
            <div className="toolbar">
              <button
                className="primary"
                disabled={busy}
                onClick={() => safe(() => act("backup"))}
              >
                {t("backup")}
              </button>
              <button
                disabled={busy}
                onClick={() => safe(() => act("restore"))}
              >
                {t("restore")}
              </button>
              <button
                onClick={() =>
                  safe(async () => {
                    const copies = await act<string[]>("backups");
                    setModal(
                      <Modal title={t("backups")} close={close}>
                        <ul>
                          {copies.map((c) => (
                            <li key={c}>{c}</li>
                          ))}
                        </ul>
                      </Modal>,
                    );
                  })
                }
              >
                {t("backups")}
              </button>
            </div>
          </section>
          <section className="panel">
            <h2>{t("demo")}</h2>
            <p>{t("demoHint")}</p>
            <button
              disabled={busy}
              onClick={() =>
                safe(async () => {
                  setStore("");
                  setSearch("");
                  setPage(0);
                  await act("demo", { enabled: !data.demo });
                })
              }
            >
              {t(data.demo ? "exitDemo" : "startDemo")}
            </button>
            {data.demo && (
              <button
                disabled={busy}
                onClick={() =>
                  safe(async () => {
                    if (await confirm(t("resetDemoConfirm")))
                      await act("demoReset");
                  })
                }
              >
                {t("resetDemo")}
              </button>
            )}
          </section>
          <p className="footnote">
            {data.brand.fullName} · {data.brand.version} ·{" "}
            {data.brand.developer}
          </p>
        </>
      );
      break;
    default:
      content = null;
  }
  return (
    <Context.Provider
      value={{ data, t, money, quantity, act, refresh, busy, confirm }}
    >
      <div className="app">
        <aside className="sidebar">
          <div className="brand">
            <div className="brand-mark">{data.brand.logo}</div>
            <div>
              <strong>{data.brand.name}</strong>
              <small>Business Manager</small>
            </div>
          </div>
          <div className="workspace">
            <span className="workspace-dot" />
            <span>{t(data.demo ? "demo" : "real")}</span>
          </div>
          <nav aria-label={t("select")}>
            {nav.map(([key, Icon]) => (
              <button
                key={key}
                className={section === key ? "active" : ""}
                onClick={() => {
                  setSection(key);
                  setPage(0);
                  setSelected([]);
                  setNotification(false);
                  safe(() => refresh());
                }}
              >
                <Icon size={19} />
                <span>{t(key)}</span>
                {section === key && <span className="nav-dot" />}
              </button>
            ))}
          </nav>
          <div className="sidebar-bottom">
            <span className="online-dot" />
            {t("offline")}
            <small>v{data.brand.version}</small>
          </div>
        </aside>
        <div className="shell">
          <header>
            <div className="breadcrumb">
              {data.brand.name}
              <ChevronRight size={14} />
              <b>{t(section)}</b>
            </div>
            <div className="header-controls">
              <select
                aria-label={t("store")}
                value={store}
                onChange={(e) => setStore(e.target.value)}
              >
                <option value="">{t("network")}</option>
                {data.stores.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
              <button
                className="icon-button"
                aria-label={t("theme")}
                onClick={() =>
                  safe(() =>
                    changeSettings({
                      theme: theme === "light" ? "dark" : "light",
                    }),
                  )
                }
              >
                {theme === "light" ? <Moon size={19} /> : <Sun size={19} />}
              </button>
              <button
                className="icon-button"
                aria-label={t("notifications")}
                onClick={() => setNotification((v) => !v)}
              >
                <Bell size={19} />
                {data.metrics.low > 0 && <i />}
              </button>
            </div>
          </header>
          <main>
            <div className="page-heading">
              <div>
                <p className="eyebrow">
                  {t("network")} / {data.demo ? t("demo") : t("real")}
                </p>
                <h1>{t(section)}</h1>
              </div>
              <div className="search-box">
                <Search size={18} />
                <input
                  aria-label={t("search")}
                  placeholder={t("search")}
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(0);
                  }}
                />
              </div>
            </div>
            {data.demo && <div className="demo-banner">{t("demoHint")}</div>}
            {notification && (
              <div className="notice">
                {data.metrics.low
                  ? `${t("low")}: ${data.metrics.low}`
                  : t("noNotifications")}
              </div>
            )}
            {["home", "analytics", "sales", "reports", "stock"].includes(
              section,
            ) && (
              <div className="period">
                <button onClick={() => preset("all")}>{t("allTime")}</button>
                <button onClick={() => preset("today")}>{t("today")}</button>
                <button onClick={() => preset("yesterday")}>
                  {t("yesterday")}
                </button>
                <button onClick={() => preset(7)}>{t("days7")}</button>
                <button onClick={() => preset(30)}>{t("days30")}</button>
                <button onClick={() => preset("month")}>{t("month")}</button>
                <label>
                  {t("from")}{" "}
                  <input
                    type="date"
                    value={from}
                    onChange={(e) => setFrom(e.target.value)}
                  />
                </label>
                <label>
                  {t("to")}{" "}
                  <input
                    type="date"
                    value={to}
                    onChange={(e) => setTo(e.target.value)}
                  />
                </label>
              </div>
            )}
            {error && (
              <div className="error-banner" role="alert">
                <span>
                  {t("error")}: {error}
                </span>
                <button onClick={() => setError("")} aria-label={t("close")}>
                  ×
                </button>
              </div>
            )}
            {notice && (
              <div className="toast" role="status">
                ✓ {notice}
              </div>
            )}
            {busy && (
              <div className="busy" role="status">
                {t("loading")}{" "}
                {progress ? `${progress.completed} / ${progress.total}` : ""}{" "}
                <button
                  onClick={() => safe(() => window.storeflow.call("cancel"))}
                >
                  {t("cancel")}
                </button>
              </div>
            )}
            {content}
          </main>
        </div>
      </div>
      {modal}
      {confirmation && (
        <Modal
          title={t("confirm")}
          close={() => {
            confirmation.resolve(false);
            setConfirmation(null);
          }}
        >
          <p>{confirmation.message}</p>
          <div className="modal-actions">
            <button
              onClick={() => {
                confirmation.resolve(false);
                setConfirmation(null);
              }}
            >
              {t("cancel")}
            </button>
            <button
              className="primary"
              autoFocus
              onClick={() => {
                confirmation.resolve(true);
                setConfirmation(null);
              }}
            >
              {t("confirm")}
            </button>
          </div>
        </Modal>
      )}
    </Context.Provider>
  );
}
function PriceForm({ ids, close }: { ids: string[]; close: () => void }) {
  const [price, setPrice] = useState("0");
  const [error, setError] = useState("");
  return (
    <PriceInner
      ids={ids}
      close={close}
      price={price}
      setPrice={setPrice}
      error={error}
      setError={setError}
    />
  );
}
import { useUI } from "./ui";
function PriceInner({
  ids,
  close,
  price,
  setPrice,
  error,
  setError,
}: {
  ids: string[];
  close: () => void;
  price: string;
  setPrice: (v: string) => void;
  error: string;
  setError: (v: string) => void;
}) {
  const { t, act, busy } = useUI();
  return (
    <Modal title={t("bulkPrice")} close={close}>
      <Field label={t("changePrices")}>
        <input value={price} onChange={(e) => setPrice(e.target.value)} />
      </Field>
      {error && <p role="alert">{error}</p>}
      <div className="modal-actions">
        <button
          disabled={busy}
          className="primary"
          onClick={() => {
            void (async () => {
              await act("bulkPrice", { ids, price: scaled(price, 2) });
              close();
            })().catch((e) => setError(String(e)));
          }}
        >
          {t("save")}
        </button>
      </div>
    </Modal>
  );
}
function Assistant({
  period,
}: {
  period: { store?: string; from?: string; to?: string };
}) {
  const { t, act, busy } = useUI();
  const [query, setQuery] = useState("");
  const [result, setResult] = useState("");
  return (
    <section className="panel assistant-panel">
      <Sparkles size={32} />
      <h2>{t("localAssistant")}</h2>
      <p>{t("assistantInfo")}</p>
      <Field label={t("query")}>
        <textarea value={query} onChange={(e) => setQuery(e.target.value)} />
      </Field>
      <button
        className="primary"
        disabled={!query || busy}
        onClick={() => {
          void act<string>("assistant", { query, ...period })
            .then(setResult)
            .catch(() => {});
        }}
      >
        {t("ask")}
      </button>
      {result && <div className="assistant-answer">{result}</div>}
    </section>
  );
}

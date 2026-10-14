import { useState } from "react";
import { Workbook } from "./Workbook";
import type { Preview, Validation, Mapping } from "../shared/contracts";
import type { Key } from "./i18n";
import { useUI, Table, Field, Modal } from "./ui";
// Same dictionary as the engine; these are suggestions, never implicit writes.
import { normalizeHeader } from "../core/numbers";
const labels: Record<string, string[]> = {
  sku: ["sku", "артикул", "код"],
  name: ["название", "наименование", "назва", "найменування"],
  price: ["цена", "ціна", "розничная цена"],
  cost: ["закупочная цена", "закупівельна ціна"],
  quantity: ["количество", "кількість", "остаток", "залишок"],
  barcode: ["штрихкод"],
  category: ["категория", "категорія"],
  unit: ["единица", "одиниця"],
  supplier: ["поставщик", "постачальник"],
  date: ["дата", "date"],
};
export function ExcelPage({ store }: { store: string }) {
  const { t, act, data, busy, confirm } = useUI();
  const [preview, setPreview] = useState<Preview | null>(null);
  const [sheetName, setSheet] = useState("");
  const [mapping, setMapping] = useState<Mapping>({});
  const [validation, setValidation] = useState<Validation | null>(null);
  const [mode, setMode] = useState("catalog");
  const [policy, setPolicy] = useState("create");
  const [message, setMessage] = useState("");
  const [template, setTemplate] = useState("");
  const [scratch, setScratch] = useState(false);
  const [headers, setHeaders] = useState("SKU\tНазвание\tЦена");
  const [rows, setRows] = useState("");
  const [editor, setEditor] = useState(false);
  const sheet = preview?.sheets.find((s) => s.name === sheetName);
  function chooseSheet(p: Preview, name: string) {
    setSheet(name);
    const s = p.sheets.find((s) => s.name === name)!;
    setMapping(
      Object.fromEntries(
        Object.entries(labels).map(([k, names]) => [
          k,
          s.headers.find((h) => names.includes(normalizeHeader(h))) ?? "",
        ]),
      ),
    );
    setValidation(null);
  }
  async function open() {
    const p = await act<Preview | null>("excelOpen");
    if (p) {
      setPreview(p);
      chooseSheet(p, p.sheets[0].name);
      setMessage("");
    }
  }
  const input = {
    token: preview?.token,
    sheet: sheetName,
    mapping,
    mode,
    policy,
    store: store || undefined,
  };
  return (
    <>
      <div className="toolbar">
        <button
          className="primary"
          onClick={() => {
            void open().catch(() => {});
          }}
          disabled={busy}
        >
          {t("openExcel")}
        </button>
        <button onClick={() => setScratch(true)}>{t("newWorkbook")}</button>
      </div>
      <div className="steps">
        {(
          ["preview", "mapping", "validation", "confirm", "result"] as const
        ).map((k, i) => (
          <span
            key={k}
            className={
              (i === 0 && preview) ||
              (i === 1 && preview) ||
              (i === 2 && validation) ||
              (i === 4 && message)
                ? "done"
                : ""
            }
          >
            {i + 1}. {t(k)}
          </span>
        ))}
      </div>
      {preview && sheet ? (
        <>
          <section className="panel">
            <button onClick={() => setEditor(true)}>{t("editWorkbook")}</button>
            <div className="panel-heading">
              <h2>{preview.fileName}</h2>
              <span>
                {sheet.count} {t("rows")}
              </span>
            </div>
            <div className="form-grid">
              <Field label={t("sheet")}>
                <select
                  value={sheetName}
                  onChange={(e) => chooseSheet(preview, e.target.value)}
                >
                  {preview.sheets.map((s) => (
                    <option key={s.name}>{s.name}</option>
                  ))}
                </select>
              </Field>
              <Field label={t("operation")}>
                <select
                  value={mode}
                  onChange={(e) => {
                    setMode(e.target.value);
                    setValidation(null);
                  }}
                >
                  <option value="catalog">{t("catalog")}</option>
                  <option value="stock">{t("stockImport")}</option>
                  <option value="sales">{t("salesImport")}</option>
                </select>
              </Field>
              <Field label={t("status")}>
                <select
                  value={policy}
                  onChange={(e) => {
                    setPolicy(e.target.value);
                    setValidation(null);
                  }}
                >
                  <option value="create">{t("createOnly")}</option>
                  <option value="update">{t("updateConfirmed")}</option>
                </select>
              </Field>
              <Field label={t("template")}>
                <select
                  defaultValue=""
                  onChange={(e) => {
                    const temp = data.templates.find(
                      (s) => s.name === e.target.value,
                    );
                    if (temp) {
                      setMapping(JSON.parse(temp.mapping));
                      setValidation(null);
                    }
                  }}
                >
                  <option value="">—</option>
                  {data.templates.map((s) => (
                    <option key={s.name}>{s.name}</option>
                  ))}
                </select>
              </Field>
            </div>
            <Table headers={sheet.headers} rows={sheet.rows} />
          </section>
          <section className="panel">
            <h2>{t("mapping")}</h2>
            <div className="mapping-grid">
              {Object.keys(labels).map((k) => (
                <Field key={k} label={t(k as Key)}>
                  <select
                    value={mapping[k] ?? ""}
                    onChange={(e) => {
                      setMapping({ ...mapping, [k]: e.target.value });
                      setValidation(null);
                    }}
                  >
                    <option value="">—</option>
                    {sheet.headers.map((h) => (
                      <option key={h}>{h}</option>
                    ))}
                  </select>
                </Field>
              ))}
            </div>
            <div className="toolbar">
              <input
                aria-label={t("template")}
                placeholder={t("template")}
                value={template}
                onChange={(e) => setTemplate(e.target.value)}
              />
              <button
                disabled={!template || busy}
                onClick={() => {
                  void act("templateSave", { name: template, mapping }).catch(
                    () => {},
                  );
                }}
              >
                {t("saveTemplate")}
              </button>
              <button
                className="primary"
                disabled={busy}
                onClick={() => {
                  void act<Validation>("excelValidate", input)
                    .then(setValidation)
                    .catch(() => {});
                }}
              >
                {t("validate")}
              </button>
            </div>
          </section>
          {validation && (
            <section className="panel">
              <h2>{t("validation")}</h2>
              <p>
                {t("creates")}: {validation.creates} · {t("updates")}:{" "}
                {validation.updates} · {t("errors")}: {validation.errors.length}
              </p>
              {validation.duplicate && (
                <p className="error-text">{t("duplicate")}</p>
              )}
              {validation.errors.length ? (
                <Table
                  headers={["#", t("errors")]}
                  rows={validation.errors
                    .slice(0, 100)
                    .map((r) => [r.row, r.message])}
                />
              ) : (
                <p>{t("noErrors")}</p>
              )}
              <div className="toolbar">
                {!!validation.errors.length && (
                  <button
                    onClick={() => {
                      void act("excelSave", {
                        headers: ["Строка", "Ошибка"],
                        rows: validation.errors.map((r) => [
                          String(r.row),
                          r.message,
                        ]),
                      }).catch(() => {});
                    }}
                  >
                    {t("export")}
                  </button>
                )}
                <button
                  className="primary"
                  disabled={
                    busy || !!validation.errors.length || validation.duplicate
                  }
                  onClick={() => {
                    void (async () => {
                      if (!(await confirm(t("commit")))) return;
                      const result = await act<string>("excelCommit", {
                        ...input,
                        id: crypto.randomUUID(),
                      });
                      setMessage(result);
                      setValidation(null);
                    })().catch(() => {});
                  }}
                >
                  {t("commit")}
                </button>
              </div>
            </section>
          )}
        </>
      ) : (
        <div className="empty">
          <div className="empty-icon">▤</div>
          <h3>{t("openExcel")}</h3>
          <p>XLSX · 50 000 {t("rows")} · 30 МБ</p>
        </div>
      )}
      {message && <div className="notice">{message}</div>}
      <section className="panel">
        <h2>{t("history")}</h2>
        <Table
          headers={[t("date"), t("operation"), t("quantity")]}
          rows={data.imports.map((i) => [
            new Date(i.created).toLocaleString(),
            i.id.slice(0, 8),
            i.count,
          ])}
        />
      </section>
      {editor && preview && (
        <Workbook
          preview={preview}
          sheet={sheetName}
          change={(p) => {
            setPreview(p);
            setValidation(null);
          }}
          close={() => setEditor(false)}
        />
      )}{" "}
      {scratch && (
        <Modal title={t("newWorkbook")} close={() => setScratch(false)}>
          <Field label={t("headers")}>
            <textarea
              value={headers}
              onChange={(e) => setHeaders(e.target.value)}
            />
          </Field>
          <Field label={t("dataRows")}>
            <textarea
              rows={10}
              value={rows}
              onChange={(e) => setRows(e.target.value)}
            />
          </Field>
          <div className="modal-actions">
            <button
              className="primary"
              onClick={() => {
                void act("excelSave", {
                  headers: headers.split("\t"),
                  rows: rows
                    .split("\n")
                    .filter(Boolean)
                    .map((r) => r.split("\t")),
                })
                  .then(() => setScratch(false))
                  .catch(() => {});
              }}
            >
              {t("save")}
            </button>
          </div>
        </Modal>
      )}
    </>
  );
}

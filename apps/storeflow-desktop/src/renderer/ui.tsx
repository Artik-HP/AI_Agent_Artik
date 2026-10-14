import {
  createContext,
  useContext,
  useEffect,
  useRef,
  cloneElement,
  isValidElement,
  type ReactNode,
  type ReactElement,
} from "react";
import type { Snapshot, Action } from "../shared/contracts";
import type { Key } from "./i18n";
export type UIContext = {
  data: Snapshot;
  t: (key: Key) => string;
  money: (v: number) => string;
  quantity: (v: number) => string;
  act: <T = unknown>(action: Action, input?: unknown) => Promise<T>;
  refresh: () => Promise<void>;
  busy: boolean;
  confirm: (message: string) => Promise<boolean>;
};
export const Context = createContext<UIContext | null>(null);
export function useUI() {
  const ctx = useContext(Context);
  if (!ctx) throw new Error("Missing UI context");
  return ctx;
}
export function Field({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <label className="field">
      <span>{label}</span>
      {isValidElement(children)
        ? cloneElement(children as ReactElement<{ "aria-label"?: string }>, {
            "aria-label": label,
          })
        : children}
    </label>
  );
}
export function Modal({
  title,
  children,
  close,
}: {
  title: string;
  children: ReactNode;
  close: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const old = document.activeElement;
    ref.current?.showModal();
    return () => {
      if (old instanceof HTMLElement) old.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault();
        close();
      }}
      aria-label={title}
    >
      <div className="modal-head">
        <h2>{title}</h2>
        <button type="button" onClick={close} aria-label="×">
          ×
        </button>
      </div>
      {children}
    </dialog>
  );
}
export function Empty() {
  const { t } = useUI();
  return (
    <div className="empty">
      <div className="empty-icon">↗</div>
      <h3>{t("empty")}</h3>
      <p>{t("emptyHint")}</p>
    </div>
  );
}
export function Table({
  headers,
  rows,
}: {
  headers: string[];
  rows: ReactNode[][];
}) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {headers.map((h, i) => (
              <th key={i}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((c, j) => (
                <td key={j}>{c}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {!rows.length && <Empty />}
    </div>
  );
}

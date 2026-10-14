import {
  test,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ExcelJS from "exceljs";
import { randomUUID } from "node:crypto";
import type { Snapshot } from "../../src/shared/contracts";
let app: ElectronApplication;
let page: Page;
let dir: string;
test.beforeEach(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "storeflow-ui-"));
  const env: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
    STOREFLOW_TEST_DATA: dir,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({
    args: process.env.STOREFLOW_PACKAGED_EXE ? ["--verify"] : ["."],
    executablePath: process.env.STOREFLOW_PACKAGED_EXE,
    env,
  });
  page = await app.firstWindow();
  await expect(
    page.getByRole("heading", { name: "Главная", exact: true }),
  ).toBeVisible();
});
test.afterEach(async () => {
  await app?.close();
  if (dir) fs.rmSync(dir, { recursive: true, force: true });
});
const nav = (name: string) =>
  page.locator("nav").getByRole("button", { name, exact: true }).click();
async function entity(kind: "Магазины" | "Товары", name: string) {
  await nav(kind);
  await page
    .getByRole("button", {
      name: kind === "Магазины" ? "Добавить магазин" : "Добавить товар",
    })
    .click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Название", { exact: true }).fill(name);
  if (kind === "Товары") {
    await dialog.getByLabel("Артикул", { exact: true }).fill("SKU-1");
    await dialog.getByLabel("Закупочная цена", { exact: true }).fill("10");
    await dialog.getByLabel("Розничная цена", { exact: true }).fill("20");
  }
  await dialog.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(dialog).not.toBeVisible();
}
async function mockFile(file: string) {
  await app.evaluate(({ dialog }, file) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [file],
    });
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: file });
    dialog.showMessageBox = async () => ({
      response: 1,
      checkboxChecked: false,
    });
  }, file);
}
test("navigation, empty states, themes, Ukrainian and independent demo", async () => {
  for (const label of [
    "Товары",
    "Склады и остатки",
    "Продажи",
    "Магазины",
    "Поставщики",
    "Excel",
    "Аналитика",
    "Отчёты",
    "История операций",
    "AI-помощник",
    "Настройки",
  ]) {
    await nav(label);
    await expect(
      page.getByRole("heading", { name: label, exact: true }).first(),
    ).toBeVisible();
  }
  await page.getByLabel("Тема", { exact: true }).last().selectOption("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByLabel("Язык", { exact: true }).selectOption("uk");
  await expect(
    page.getByRole("heading", { name: "Налаштування", exact: true }).first(),
  ).toBeVisible();
  await page.getByLabel("Мова", { exact: true }).selectOption("ru");
  await page.getByRole("button", { name: "Открыть демо", exact: true }).click();
  await expect(
    page
      .locator(".workspace")
      .getByText("Демонстрационные данные", { exact: true }),
  ).toBeVisible();
  await page
    .getByRole("combobox", { name: "Тема", exact: true })
    .selectOption("dark");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(
    page
      .getByText("Вымышленные данные для презентации. Отдельная база.")
      .first(),
  ).toBeVisible();
  await nav("Главная");
  await expect(
    page.getByRole("heading", { name: "Динамика выручки" }),
  ).toBeVisible();
  await expect(
    page.getByRole("img", { name: "Динамика выручки" }),
  ).toBeVisible();
  await expect(page.locator(".busy")).not.toBeVisible();
  await page.screenshot({
    path: "docs/screenshots/demo-dark.png",
    fullPage: false,
  });
  await nav("Настройки");
  await page.getByRole("button", { name: "Вернуться к рабочей базе" }).click();
  await nav("Товары");
  await expect(
    page.getByRole("heading", { name: "Пока нет данных" }),
  ).toBeVisible();
});
test("shop acceptance: preview 500 products, receipt, sale, return, export and restore", async () => {
  await entity("Магазины", "Тестовая точка");
  const book = new ExcelJS.Workbook();
  const ws = book.addWorksheet("Каталог");
  ws.addRow(["SKU", "Название", "Цена", "Закупочная цена"]);
  for (let i = 0; i < 500; i++) ws.addRow(["SKU-" + i, "Товар " + i, 20, 10]);
  const file = path.join(dir, "каталог 500.xlsx");
  await book.xlsx.writeFile(file);
  await mockFile(file);
  await nav("Excel");
  await page.getByRole("button", { name: "Выбрать XLSX" }).click();
  await expect(page.getByText("500 строк", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Проверить без записи" }).click();
  await expect(
    page.getByText("Создать: 500 · Обновить: 0 · Ошибки: 0"),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Подтвердить импорт", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Подтверждение" })
    .getByRole("button", { name: "Подтверждение" })
    .click();
  await expect(page.getByText("Импортировано: 500")).toBeVisible();
  await nav("Товары");
  await expect(page.getByText("500 · Страница 1")).toBeVisible();
  await nav("Склады и остатки");
  await page
    .getByRole("button", { name: "Складская операция", exact: true })
    .click();
  let dialog = page.getByRole("dialog", { name: "Складская операция" });
  await dialog
    .getByLabel("Магазин", { exact: true })
    .selectOption({ label: "Тестовая точка" });
  await dialog
    .getByLabel("Товары", { exact: true })
    .selectOption({ label: "SKU-0 · Товар 0" });
  await dialog.getByLabel("Количество", { exact: true }).fill("10");
  await dialog.getByRole("button", { name: "Провести", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Подтверждение" })
    .getByRole("button", { name: "Подтверждение" })
    .click();
  await expect(dialog).not.toBeVisible();
  await expect(
    page.getByRole("cell", { name: "10 шт", exact: true }),
  ).toBeVisible();
  await nav("Продажи");
  await page
    .getByRole("button", { name: "Новая продажа", exact: true })
    .click();
  dialog = page.getByRole("dialog", { name: "Новая продажа" });
  await dialog
    .getByLabel("Магазин", { exact: true })
    .selectOption({ label: "Тестовая точка" });
  await dialog
    .getByLabel("Товары", { exact: true })
    .selectOption({ label: "SKU-0 · Товар 0" });
  await dialog.getByLabel("Количество", { exact: true }).fill("3");
  await dialog.getByRole("button", { name: "Провести", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Подтверждение" })
    .getByRole("button", { name: "Подтверждение" })
    .click();
  await expect(dialog).not.toBeVisible();
  await page.getByRole("button", { name: "Вернуть товары" }).click();
  dialog = page.getByRole("dialog", { name: "Вернуть товары" });
  await dialog.locator("input").fill("1");
  await dialog.getByRole("button", { name: "Провести", exact: true }).click();
  await page
    .getByRole("dialog", { name: "Подтверждение" })
    .getByRole("button", { name: "Подтверждение" })
    .click();
  await expect(dialog).not.toBeVisible();
  const state = await page.evaluate(() =>
    window.storeflow.call<Snapshot>("snapshot", {}),
  );
  expect(state.metrics.revenue).toBe(4000);
  expect(state.metrics.grossProfit).toBe(2000);
  expect(state.balances[0].qty).toBe(8000);
  const report = path.join(dir, "отчёт.xlsx");
  await mockFile(report);
  await nav("Отчёты");
  await page
    .getByRole("button", { name: "Валовая прибыль Экспорт XLSX" })
    .click();
  await expect.poll(() => fs.existsSync(report)).toBe(true);
  const read = new ExcelJS.Workbook();
  await read.xlsx.readFile(report);
  expect(read.worksheets[0].getRow(2).getCell(2).value).toBe(40);
  const copy = path.join(dir, "резерв.sqlite");
  await mockFile(copy);
  await nav("Настройки");
  await page
    .getByRole("button", { name: "Создать резервную копию", exact: true })
    .click();
  await expect.poll(() => fs.existsSync(copy)).toBe(true);
  await entity("Магазины", "После копии");
  await mockFile(copy);
  await nav("Настройки");
  await page
    .getByRole("button", { name: "Восстановить копию", exact: true })
    .click();
  await expect
    .poll(
      async () =>
        (
          await page.evaluate(() =>
            window.storeflow.call<Snapshot>("snapshot", {}),
          )
        ).stores.length,
    )
    .toBe(1);
  await nav("Главная");
  await page.screenshot({
    path: "docs/screenshots/acceptance.png",
    fullPage: true,
  });
});
test("network transfer, error feedback and IPC boundary", async () => {
  await entity("Магазины", "Первая");
  await entity("Магазины", "Вторая");
  await entity("Товары", "Чай");
  const state = await page.evaluate(() =>
    window.storeflow.call<Snapshot>("snapshot", {}),
  );
  const [first, second] = state.stores;
  const product = state.products[0];
  const invoke = async (action: "post" | "receiveTransfer", input: unknown) =>
    page.evaluate(({ action, input }) => window.storeflow.call(action, input), {
      action,
      input,
    });
  await invoke("post", {
    id: randomUUID(),
    kind: "receipt",
    store: first.id,
    lines: [{ product: product.id, qty: 10000 }],
  });
  const transfer = randomUUID();
  await invoke("post", {
    id: transfer,
    kind: "transfer",
    store: first.id,
    target: second.id,
    lines: [{ product: product.id, qty: 3000 }],
  });
  await nav("Склады и остатки");
  await page
    .getByRole("button", { name: "Подтвердить получение", exact: true })
    .click();
  await page
    .getByRole("dialog", { name: "Подтверждение" })
    .getByRole("button", { name: "Подтверждение" })
    .click();
  await expect(
    page.getByRole("cell", { name: "Получен", exact: true }),
  ).toBeVisible();
  const result = await page.evaluate(() =>
    window.storeflow.call<Snapshot>("snapshot", {}),
  );
  expect(result.balances.map((b) => b.qty).sort()).toEqual([3000, 7000]);
  expect(
    await page.evaluate(() => ({
      node: typeof Reflect.get(window, "require"),
      bridge: Object.keys(window.storeflow),
    })),
  ).toEqual({ node: "undefined", bridge: ["call", "onProgress"] });
  await expect(
    page.evaluate(() => window.storeflow.call("post", {})),
  ).rejects.toThrow();
  const wc = await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    return (
      win.webContents as unknown as {
        getLastWebPreferences: () => Record<string, unknown>;
      }
    ).getLastWebPreferences();
  });
  expect(wc.contextIsolation).toBe(true);
  expect(wc.nodeIntegration).toBe(false);
  expect(wc.sandbox).toBe(true);
  await nav("Товары");
  await page.getByRole("button", { name: "Добавить товар" }).click();
  const dlg = page.getByRole("dialog");
  await dlg.getByLabel("Название", { exact: true }).fill("Дубликат");
  await dlg.getByLabel("Артикул", { exact: true }).fill("SKU-1");
  await dlg.getByRole("button", { name: "Сохранить", exact: true }).click();
  await expect(dlg).toBeVisible();
  await dlg.getByRole("button", { name: "Отмена" }).click();
  await expect(page.getByRole("alert")).toContainText("уже существует");
});
test("persistence after relaunch and 125% rendering at 1024px", async () => {
  await entity("Магазины", "Сохранённая точка");
  await entity("Товары", "Сохранённый чай");
  await app.close();
  const env: Record<string, string> = {
    ...Object.fromEntries(
      Object.entries(process.env).filter(
        (entry): entry is [string, string] => entry[1] !== undefined,
      ),
    ),
    STOREFLOW_TEST_DATA: dir,
  };
  delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({
    args: process.env.STOREFLOW_PACKAGED_EXE ? ["--verify"] : ["."],
    executablePath: process.env.STOREFLOW_PACKAGED_EXE,
    env,
  });
  page = await app.firstWindow();
  await expect(
    page.getByRole("heading", { name: "Главная", exact: true }),
  ).toBeVisible();
  await nav("Товары");
  await expect(
    page.getByRole("cell", { name: "Сохранённый чай", exact: true }),
  ).toBeVisible();
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    w.setSize(1024, 768);
    w.webContents.setZoomFactor(1.25);
  });
  await page.screenshot({ path: "docs/screenshots/scaling.png" });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});

test("workbook editor corrects cells, appends columns and exports an independent copy", async () => {
  const original = path.join(dir, "исходник.xlsx");
  const output = path.join(dir, "новая копия.xlsx");
  const book = new ExcelJS.Workbook();
  const sheet = book.addWorksheet("Лист");
  sheet.addRow(["SKU", "Название", "Цена"]);
  sheet.addRow(["A", "Чай", 10]);
  await book.xlsx.writeFile(original);
  const before = fs.readFileSync(original);
  await app.evaluate(
    ({ dialog }, { original, output }) => {
      dialog.showOpenDialog = async () => ({
        canceled: false,
        filePaths: [original],
      });
      dialog.showSaveDialog = async () => ({
        canceled: false,
        filePath: output,
      });
    },
    { original, output },
  );
  await nav("Excel");
  await page.getByRole("button", { name: "Выбрать XLSX" }).click();
  await page.getByRole("button", { name: "Редактор таблицы" }).click();
  const editor = page.getByRole("dialog", { name: "Редактор таблицы" });
  await editor.getByLabel("2 · Название", { exact: true }).fill("Зелёный чай");
  await editor.getByRole("heading", { name: "Экспорт XLSX" }).click();
  await expect(editor.getByLabel("2 · Название", { exact: true })).toHaveValue(
    "Зелёный чай",
  );
  await editor
    .getByLabel("Добавить столбец", { exact: true })
    .fill("Примечание");
  await editor
    .getByRole("button", { name: "Добавить столбец", exact: true })
    .click();
  await expect(
    editor.getByRole("columnheader", { name: "Примечание" }),
  ).toBeVisible();
  await editor
    .getByLabel("Розничная цена", { exact: true })
    .selectOption("Цена");
  await editor.getByLabel("Изменение цены, %", { exact: true }).fill("10");
  await editor
    .getByRole("button", { name: "Экспорт XLSX", exact: true })
    .click();
  await expect.poll(() => fs.existsSync(output)).toBe(true);
  const result = new ExcelJS.Workbook();
  await result.xlsx.readFile(output);
  expect(result.worksheets[0].getCell("B2").value).toBe("Зелёный чай");
  expect(result.worksheets[0].getCell("C2").value).toBe("11.00");
  expect(fs.readFileSync(original)).toEqual(before);
});

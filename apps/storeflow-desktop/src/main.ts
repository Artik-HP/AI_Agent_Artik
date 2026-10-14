import { app, BrowserWindow, ipcMain, dialog, session, Menu } from "electron";
import { Worker } from "node:worker_threads";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath, pathToFileURL } from "node:url";
import { actions, type Action, type Progress } from "./shared/contracts.js";
import { brand } from "./shared/brand.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const smoke = process.argv.includes("--smoke");
if (smoke)
  app.setPath(
    "userData",
    fs.mkdtempSync(path.join(os.tmpdir(), "storeflow-smoke-")),
  );
else if (
  (!app.isPackaged || process.argv.includes("--verify")) &&
  process.env.STOREFLOW_TEST_DATA
)
  app.setPath("userData", process.env.STOREFLOW_TEST_DATA);
let win: BrowserWindow;
let worker: Worker;
let requestId = 0;
const pending = new Map<
  number,
  { resolve: (v: unknown) => void; reject: (e: Error) => void }
>();
function callWorker(
  action: Action | "auto",
  input: unknown = {},
  file?: string,
  secondary?: string,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = ++requestId;
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, action, input, file, secondary });
  });
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app
    .whenReady()
    .then(async () => {
      Menu.setApplicationMenu(null);
      const url = pathToFileURL(path.join(here, "../renderer/index.html")).href;
      worker = new Worker(path.join(here, "core/worker.js"), {
        workerData: { directory: app.getPath("userData") },
      });
      worker.on(
        "message",
        (message: {
          id: number;
          data: unknown;
          error?: string;
          progress?: Progress;
        }) => {
          if (message.progress) {
            if (win && !win.isDestroyed())
              win.webContents.send("storeflow:progress", message.progress);
            return;
          }
          const p = pending.get(message.id);
          if (!p) return;
          pending.delete(message.id);
          if (message.error) p.reject(new Error(message.error));
          else p.resolve(message.data);
        },
      );
      worker.on("error", (e) => {
        for (const p of pending.values()) p.reject(e);
        pending.clear();
        dialog.showErrorBox(brand.name, "Ошибка базы данных: " + e.message);
      });
      session.defaultSession.setPermissionRequestHandler(
        (_wc, _permission, callback) => callback(false),
      );
      session.defaultSession.setPermissionCheckHandler(() => false);
      win = new BrowserWindow({
        width: 1440,
        height: 920,
        minWidth: 950,
        minHeight: 650,
        title: brand.fullName,
        backgroundColor: "#f5f7f9",
        icon: path.join(here, "../../", brand.icon),
        webPreferences: {
          preload: path.join(here, "preload.cjs"),
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webSecurity: true,
          devTools: !app.isPackaged,
        },
      });
      win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
      win.webContents.on("will-navigate", (event, target) => {
        if (target !== url) event.preventDefault();
      });
      win.webContents.on("will-attach-webview", (event) =>
        event.preventDefault(),
      );
      ipcMain.handle(
        "storeflow:call",
        async (event, action: unknown, input: unknown) => {
          if (
            event.sender !== win.webContents ||
            event.senderFrame !== win.webContents.mainFrame ||
            event.senderFrame.url !== url
          )
            throw new Error("Недопустимый источник запроса");
          if (typeof action !== "string" || !Object.hasOwn(actions, action))
            throw new Error("Неизвестная операция");
          const key = action as Action;
          const result = actions[key].safeParse(input ?? {});
          if (!result.success)
            throw new Error(
              "Проверьте заполнение полей: " +
                result.error.issues.map((i) => i.path.join(".")).join(", "),
            );
          const parsed = result.data;
          let file: string | undefined;
          let secondary: string | undefined;
          if (
            key === "excelOpen" ||
            key === "restore" ||
            key === "excelCombine"
          ) {
            const result = await dialog.showOpenDialog(win, {
              properties: ["openFile"],
              filters: [
                key === "restore"
                  ? { name: "SQLite", extensions: ["sqlite"] }
                  : { name: "Excel", extensions: ["xlsx"] },
              ],
            });
            if (result.canceled) return null;
            if (key === "excelCombine") secondary = result.filePaths[0];
            else file = result.filePaths[0];
            if (key === "restore") {
              const confirmation = await dialog.showMessageBox(win, {
                type: "warning",
                buttons: ["Отмена", "Восстановить"],
                defaultId: 0,
                cancelId: 0,
                title: "Восстановление базы",
                message:
                  "Текущая база будет заменена. Перед восстановлением будет создана безопасная копия.",
              });
              if (confirmation.response !== 1) return null;
            }
          }
          if (
            key === "backup" ||
            key === "export" ||
            key === "excelSave" ||
            key === "excelExport" ||
            key === "excelCombine"
          ) {
            const result = await dialog.showSaveDialog(win, {
              defaultPath:
                key === "backup"
                  ? "StoreFlow-backup.sqlite"
                  : "StoreFlow-report.xlsx",
              filters: [
                key === "backup"
                  ? { name: "SQLite", extensions: ["sqlite"] }
                  : { name: "Excel", extensions: ["xlsx"] },
              ],
            });
            if (result.canceled) return null;
            file = result.filePath;
            if (
              key === "backup" &&
              file &&
              path.resolve(file) ===
                path.join(app.getPath("userData"), "storeflow.sqlite")
            )
              throw new Error("Нельзя перезаписать рабочую базу");
          }
          try {
            return await callWorker(key, parsed, file, secondary);
          } catch (e) {
            const message = e instanceof Error ? e.message : "Ошибка операции";
            fs.appendFileSync(
              path.join(app.getPath("userData"), "errors.log"),
              new Date().toISOString() + " " + key + " " + message + "\n",
            );
            if (message.includes("UNIQUE constraint"))
              throw new Error("SKU или штрихкод уже существует");
            throw new Error(message);
          }
        },
      );
      await win.loadURL(url);
      if (smoke) {
        await callWorker("snapshot", {});
        await new Promise((resolve) => setTimeout(resolve, 1200));
        const pic = await win.webContents.capturePage();
        const output = path.join(app.getPath("userData"), "smoke.png");
        fs.writeFileSync(output, pic.toPNG());
        fs.writeFileSync(
          path.join(app.getPath("userData"), "smoke.json"),
          JSON.stringify({
            ok: true,
            runId: process.env.STOREFLOW_SMOKE_RUN_ID ?? "",
            platform: process.platform,
            versions: process.versions,
            screenshot: output,
          }),
        );
        console.log("STOREFLOW_SMOKE " + output);
        app.quit();
      } else {
        void callWorker("auto").catch((e) => console.error("Backup:", e));
        const timer = setInterval(
          () => {
            void callWorker("auto").catch((e) => console.error("Backup:", e));
          },
          60 * 60 * 1000,
        );
        timer.unref();
      }
    })
    .catch((e) => {
      dialog.showErrorBox(brand.name, String(e));
      app.exit(1);
    });
}
app.on("window-all-closed", () => app.quit());
app.on("before-quit", () => {
  if (worker) void worker.terminate();
});

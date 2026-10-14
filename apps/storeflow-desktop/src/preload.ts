import { contextBridge, ipcRenderer } from "electron";
import type { Action, Progress } from "./shared/contracts.js";
contextBridge.exposeInMainWorld(
  "storeflow",
  Object.freeze({
    call: (action: Action, input: unknown = {}) =>
      ipcRenderer.invoke("storeflow:call", action, input),
    onProgress: (callback: (progress: Progress) => void) => {
      const listener = (_event: unknown, progress: Progress) =>
        callback(progress);
      ipcRenderer.on("storeflow:progress", listener);
      return () => ipcRenderer.removeListener("storeflow:progress", listener);
    },
  }),
);

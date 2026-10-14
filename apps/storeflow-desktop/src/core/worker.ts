import { parentPort, workerData } from "node:worker_threads";
import { Service } from "./service.js";
import type { Action } from "../shared/contracts.js";
const service = new Service(workerData.directory);
service.excel.progress = (phase, completed, total) =>
  parentPort!.postMessage({ progress: { phase, completed, total } });
let queue = Promise.resolve();
parentPort!.on(
  "message",
  (message: {
    id: number;
    action: Action | "auto";
    input: unknown;
    file?: string;
    secondary?: string;
  }) => {
    if (message.action === "cancel") {
      service.excel.cancelled = true;
      parentPort!.postMessage({ id: message.id, data: null });
      return;
    }
    queue = queue.then(async () => {
      try {
        service.excel.progress = (phase, completed, total) =>
          parentPort!.postMessage({ progress: { phase, completed, total } });
        const data =
          message.action === "auto"
            ? await service.automaticBackup()
            : await service.execute(
                message.action,
                message.input,
                message.file,
                message.secondary,
              );
        parentPort!.postMessage({ id: message.id, data });
      } catch (e) {
        parentPort!.postMessage({
          id: message.id,
          error: e instanceof Error ? e.message : "Ошибка операции",
        });
      }
    });
  },
);

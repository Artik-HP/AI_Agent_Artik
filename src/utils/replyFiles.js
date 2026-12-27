import fs from "node:fs";
import path from "node:path";
import { dataRoot } from "./dataDir.js";
import { isPathInsideRoot } from "./containedPath.js";

/**
 * Картинку рисует OpenRouter и отдаёт её как base64 — drawImage.js decode-ит
 * и сохраняет файл в exports/, а сюда прилетает готовый путь сентинел-строкой
 * "Картинка-файл:". Общее для Telegram и веб-интерфейса: оба должны достать
 * из текстового ответа агента путь к файлу, который нужно прикрепить.
 * @param {string} answer
 * @returns {{filePath: string, caption: string}|null}
 */
export function getImageReply(answer) {
  const match = answer.match(/^Картинка-файл:\n(.+)$/m);

  if (!match) {
    return null;
  }

  const filePath = path.resolve(dataRoot(), String(match[1]).trim());

  if (!isPathInsideRoot(dataRoot(), filePath) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return null;
  }

  return {
    filePath,
    caption: answer
      .replace(/^Картинка-файл:\n.+$/m, "Картинка готова.")
      .slice(0, 1000)
  };
}

/**
 * Excel-инструменты отдают готовый файл той же сентинел-строкой
 * ("Excel-файл:") — см. getImageReply.
 * @param {string} answer
 * @returns {{filePath: string, fileName: string, caption: string}|null}
 */
export function getDocumentReply(answer) {
  const match = answer.match(/^Excel-файл:[ \t]*(.+\.(?:xlsx|csv))\s*$/m);

  if (!match) {
    return null;
  }

  const filePath = path.resolve(dataRoot(), String(match[1]).trim());

  if (!isPathInsideRoot(dataRoot(), filePath) || !fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
    return null;
  }

  return {
    filePath,
    fileName: path.basename(filePath),
    caption: answer
      .replace(/^Excel-файл:[ \t]*.+\.(?:xlsx|csv)\s*$/m, "Excel/CSV-файл прикреплён.")
      .slice(0, 1000)
  };
}

/**
 * Черновик переноса: текст для человека отдельно от длинной JSON-команды.
 * @param {string} answer
 * @returns {{text: string, command: string}|null}
 */
export function getDraftReply(answer) {
  const match = answer.startsWith("Проверил черновик на загруженных данных.") &&
    answer.match(/\nКоманда для создания файла\n(\/excel цепочка [^\r\n]+)$/);

  return match ? { text: answer.slice(0, match.index), command: match[1] } : null;
}

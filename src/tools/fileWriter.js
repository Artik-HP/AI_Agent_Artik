import fs from "node:fs";
import path from "node:path";
import { isPathInsideRoot } from "../utils/containedPath.js";

const SAFE_ROOT = process.cwd();

export async function writeFileTool(input) {
  const { filePath, content } = input || {};

  if (typeof filePath !== "string" || !filePath.trim() || typeof content !== "string") {
    return "Нужно указать filePath и content.";
  }

  const fullPath = path.resolve(SAFE_ROOT, filePath);

  if (!isPathInsideRoot(SAFE_ROOT, fullPath)) {
    return "Нельзя писать файлы вне проекта.";
  }

  if (/^\.env(\..*)?$/i.test(path.basename(fullPath)) ||
      fs.existsSync(fullPath) && /^\.env(\..*)?$/i.test(path.basename(fs.realpathSync(fullPath)))) {
    return "Нельзя перезаписывать файлы с переменными окружения (.env*) — там секреты.";
  }

  fs.mkdirSync(path.dirname(fullPath), {
    recursive: true
  });

  fs.writeFileSync(fullPath, content, "utf8");

  return `Файл записан: ${filePath}`;
}

export default {
  async run(input) {
    return await writeFileTool(input);
  }
};

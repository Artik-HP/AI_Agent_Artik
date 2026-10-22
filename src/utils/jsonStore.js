import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import lockfile from "proper-lockfile";

/**
 * Читает актуальный JSON, а не копию, загруженную при старте процесса.
 * @template T
 * @param {string} filePath
 * @param {(value: unknown) => boolean} [validateValue]
 * @returns {Promise<Record<string, T>>}
 */
export async function readJsonStore(filePath, validateValue = Array.isArray) {
  let raw;
  try {
    raw = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return {};
    throw error;
  }

  try {
    const store = JSON.parse(raw);
    if (!store || typeof store !== "object" || Array.isArray(store) ||
        Object.values(store).some(value => !validateValue(value))) {
      throw new Error("неверная структура записей");
    }
    return store;
  } catch (error) {
    throw new Error(`Не удалось прочитать хранилище ${filePath}: ${error.message}`, { cause: error });
  }
}

/**
 * Блокировка действует между CLI, Telegram и веб-процессами. Под ней заново
 * читаем файл и заменяем его готовым JSON через rename в том же каталоге:
 * ошибка записи не оставляет исходный файл пустым или частично записанным.
 * @template T, R
 * @param {string} filePath
 * @param {(store: Record<string, T>) => R} mutate
 * @param {(value: unknown) => boolean} [validateValue]
 * @returns {Promise<R>}
 */
export async function updateJsonStore(filePath, mutate, validateValue = Array.isArray) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const release = await lockfile.lock(filePath, {
    realpath: false,
    retries: { retries: 200, factor: 1, minTimeout: 100, maxTimeout: 100 }
  }).catch(error => {
    throw new Error(`Не удалось заблокировать хранилище ${filePath}: ${error.message}`, { cause: error });
  });
  const temporaryPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;

  try {
    const store = await readJsonStore(filePath, validateValue);
    const result = mutate(store);
    const file = await fs.open(temporaryPath, "wx", 0o600);
    try {
      await file.writeFile(JSON.stringify(store, null, 2), "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await fs.rename(temporaryPath, filePath);
    return result;
  } finally {
    try {
      await fs.rm(temporaryPath, { force: true });
    } finally {
      await release();
    }
  }
}

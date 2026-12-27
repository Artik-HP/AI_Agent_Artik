import fs from "node:fs";
import path from "node:path";

import ExcelJS from "exceljs";
import xlsx from "xlsx";
import { randomUUID } from "node:crypto";

import {
  existsInProject,
  extractSpreadsheetPaths,
  loadWorkbooks,
  normalizeHeader,
  readSheetMatrices,
  readSpreadsheetFile,
  resolveProjectPath
} from "./reader.js";
import { askModel } from "../../model.js";
import { parseModelJson } from "../../utils/modelJson.js";
import { dataPath } from "../../utils/dataDir.js";
import { normalizeInput, resolveFiles } from "./shared.js";
import { COLUMN_ALIASES } from "./search.js";

const BACKUP_DIR = "backups";

const EDIT_SYSTEM_PROMPT = `
Ты помощник, который превращает запрос пользователя на редактирование Excel/CSV в строгий JSON-план изменений.

Тебе дадут список файлов и их реальные заголовки колонок (уже нормализованные).
Верни ТОЛЬКО валидный JSON без пояснений и markdown, формата:

{
  "edits": [
    {
      "file": "относительный путь к файлу, ровно как в списке",
      "sheet": "название листа, ровно как в списке",
      "matchColumn": "заголовок колонки, по которой ищем строку (например 'артикул')",
      "matchValue": "значение, которое ищем в этой колонке",
      "setColumn": "заголовок колонки, которую меняем",
      "setValue": "новое значение",
      "mode": "set — записать setValue, add — прибавить к числу, multiply — умножить число"
    }
  ]
}

Правила:
- Используй ТОЛЬКО заголовки колонок из предоставленного списка.
- Если пользователь не указал, по какой колонке искать строку — выбери наиболее подходящую (артикул, sku, штрихкод).
- mode по умолчанию set. «Увеличь на 5» — add и 5, «уменьши на 5» — add и -5, «подними на 10%» — multiply и 1.1, «снизь на 10%» — multiply и 0.9.
- Числа в setValue пиши числом, артикулы и штрихкоды — строкой с ведущими нулями.
- Несколько строк или колонок — несколько элементов edits.
- Если данных недостаточно, чтобы однозначно определить edit — верни {"edits": []}.
- Никогда не выдумывай файлы, листы или колонки, которых нет в списке.
`;

/**
 * @param {import("./reader.js").ExcelWorkbook[]} workbooks
 * @returns {string}
 */
function describeWorkbooksForModel(workbooks) {
  return workbooks
    .map(workbook => {
      const sheets = readSheetMatrices(workbook.filePath)
        .map(sheet => {
          const aliases = Object.values(COLUMN_ALIASES).flat().map(normalizeHeader);
          const candidates = sheet.rows.slice(0, 30).map(row => ({
            headers: row.map(normalizeHeader),
            score: row.filter(cell => aliases.some(alias => {
              const value = normalizeHeader(cell);
              return value === alias || (alias.length > 3 && value.includes(alias));
            })).length
          }));
          candidates.sort((a, b) => b.score - a.score);
          const headers = candidates[0]?.headers || [];
          return `  - Лист "${sheet.name}", колонки: ${headers.join(", ")}`;
        })
        .join("\n");

      return `Файл: ${workbook.relativePath}\n${sheets}`;
    })
    .join("\n\n");
}

/**
 * @param {{ query: string, memories: string[] }} request
 * @returns {Promise<{ edits: object[] }>}
 */
export async function buildEditPlan(request) {
  const explicit = extractSpreadsheetPaths(request.query);
  const targetFiles = explicit.length > 0
    ? explicit.filter(existsInProject)
    : resolveFiles(normalizeInput(request));

  if (targetFiles.length === 0) {
    return { edits: [] };
  }

  const workbooks = loadWorkbooks(targetFiles);

  const response = await askModel([
    { role: "system", content: EDIT_SYSTEM_PROMPT },
    {
      role: "user",
      content: `Запрос пользователя:\n${request.query}\n\nДоступные файлы:\n${describeWorkbooksForModel(workbooks)}`
    }
  ]);

  let plan;

  try {
    plan = parseModelJson(response);
  } catch {
    plan = { edits: [] };
  }

  return { edits: Array.isArray(plan?.edits) ? plan.edits.filter(edit => {
    if (!edit || typeof edit !== "object" || typeof edit.file !== "string") return false;
    try {
      return targetFiles.some(file => resolveProjectPath(file) === resolveProjectPath(edit.file));
    } catch {
      return false;
    }
  }) : [] };
}

/**
 * @param {ExcelJS.Worksheet} worksheet
 * @param {EditPlanItem} edit
 * @returns {{ columns: Map<string, number>, rowNumber: number }}
 */
function mapHeadersToColumns(worksheet, edit) {
  for (let rowNumber = 1; rowNumber <= Math.min(worksheet.rowCount, 30); rowNumber++) {
    const map = new Map();
    worksheet.getRow(rowNumber).eachCell((cell, colNumber) => {
      if (cell.text) map.set(normalizeHeader(cell.text), colNumber);
    });
    if (map.has(normalizeHeader(edit.matchColumn)) && map.has(normalizeHeader(edit.setColumn))) {
      return { columns: map, rowNumber };
    }
  }
  return { columns: new Map(), rowNumber: 0 };
}

/**
 * @param {string} filePath
 * @returns {string}
 */
/**
 * Очередь по пути файла: без нехеё два одновременных редактирования одной
 * книги читали бы один и тот же снимок и при записи затирали правки друг
 * друга (последняя запись побеждает). Только один процесс (см. deploy/ —
 * PM2 fork-режим и systemd Type=simple), поэтому память процесса как
 * состояние очереди безопасна, отдельная блокировка на диске не нужна.
 * @type {Map<string, Promise<unknown>>}
 */
const fileLocks = new Map();

/**
 * @template T
 * @param {string} filePath
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export function withFileLock(filePath, fn) {
  const previous = fileLocks.get(filePath) || Promise.resolve();
  const queued = previous.then(fn, fn);

  // Хвост очереди не должен запомнить отказ — иначе следующая операция с
  // этим же файлом сразу же провалилась бы чужой ошибкой.
  const tail = queued.catch(() => {});

  fileLocks.set(filePath, tail);

  // Убираем запись после завершения — иначе Map растёт без ограничения на
  // долгоживущем процессе (у загруженных книг обычно уникальные пути с
  // таймштампом, так что записи не переиспользуются). Удаляем, только если
  // с тех пор не встала новая операция в очередь на этот же путь — иначе
  // сотрём чужой, ещё актуальный хвост.
  tail.finally(() => {
    if (fileLocks.get(filePath) === tail) {
      fileLocks.delete(filePath);
    }
  });

  return queued;
}

/**
 * Каждая правка добавляет файл в backups/, но ничего оттуда не убирает —
 * на реальном обороте (много правок в день) каталог рос бы неограниченно.
 * Чистим только по возрасту, не по числу файлов: так не потерять недавний
 * бэкап только из-за всплеска правок за один день.
 * @param {string} backupDir
 * @returns {void}
 */
function pruneOldBackups(backupDir) {
  // Number(...) || 30 пропустил бы отрицательное значение (оно truthy) —
  // тогда cutoff уехал бы в будущее и первая же чистка стёрла бы вообще
  // все бэкапы, включая только что созданный. Та же проверка, что уже
  // используется для лимитов запросов в utils/rateLimit.js.
  const rawMaxAgeDays = Number(process.env.BACKUP_RETENTION_DAYS);
  const maxAgeDays = Number.isFinite(rawMaxAgeDays) && rawMaxAgeDays > 0
    ? rawMaxAgeDays
    : 30;
  const cutoff = Date.now() - maxAgeDays * 24 * 60 * 60 * 1000;

  let entries;

  try {
    entries = fs.readdirSync(backupDir, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith(".bak")) {
      continue;
    }

    const entryPath = path.join(backupDir, entry.name);

    try {
      if (fs.statSync(entryPath).mtimeMs < cutoff) {
        fs.rmSync(entryPath, { force: true });
      }
    } catch {
      // Файл уже удалён параллельно или недоступен — не повод падать.
    }
  }
}

function backupFile(filePath) {
  const backupDir = dataPath(BACKUP_DIR);
  fs.mkdirSync(backupDir, { recursive: true });

  const timestamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "");
  const backupPath = path.join(backupDir, `${path.basename(filePath)}.${timestamp}.${randomUUID()}.bak`);

  fs.copyFileSync(filePath, backupPath);
  pruneOldBackups(backupDir);

  return backupPath;
}

/**
 * @typedef {{
 *   file?: string,
 *   sheet?: string,
 *   matchColumn?: string,
 *   matchValue?: string,
 *   setColumn?: string,
 *   setValue?: unknown,
 *   mode?: string,
 *   reason?: string
 * }} EditPlanItem
 */

/**
 * @typedef {{
 *   edit: EditPlanItem,
 *   rowsChanged: number,
 *   backupPath: string
 * }} AppliedEditResult
 */

/**
 * @typedef {{
 *   edit: EditPlanItem,
 *   reason: string,
 *   backupPath?: string
 * }} SkippedEditResult
 */

/**
 * Новое значение ячейки. Число, присланное моделью как текст «120», остаётся
 * числом, если числом была ячейка: иначе сумма по колонке его не увидит.
 * @param {unknown} current
 * @param {EditPlanItem} edit
 * @returns {unknown} null — прибавить или умножить нельзя
 */
function nextCellValue(current, edit) {
  const raw = edit.setValue;
  const number = typeof raw === "string" && /^-?(?:0|[1-9]\d*)(?:[.,]\d+)?$/.test(raw.trim())
    ? Number(raw.trim().replace(",", "."))
    : raw;

  if (!edit.mode || edit.mode === "set") {
    return typeof current === "number" && typeof number === "number" ? number : raw;
  }

  const base = typeof current === "string" && current.trim() ? Number(current.trim().replace(",", ".")) : current;

  if (!["add", "multiply"].includes(edit.mode) || typeof base !== "number" || !Number.isFinite(base) || typeof number !== "number") {
    return null;
  }

  const result = edit.mode === "add" ? base + number : base * number;

  return Math.round(result * 100) / 100;
}

/**
 * @param {EditPlanItem[]} edits
 * @returns {Promise<{ applied: AppliedEditResult[], skipped: SkippedEditResult[] }>}
 */
export async function applyEditPlan(edits) {
  /** @type {AppliedEditResult[]} */
  const applied = [];
  /** @type {SkippedEditResult[]} */
  const skipped = [];
  const editsByFile = new Map();

  for (const edit of edits) {
    if (!edit || !edit.file || !edit.matchColumn || !edit.setColumn ||
        edit.matchValue == null || edit.setValue == null) {
      skipped.push({ edit, reason: "неполные данные в плане" });
      continue;
    }

    if (!editsByFile.has(edit.file)) {
      editsByFile.set(edit.file, []);
    }

    editsByFile.get(edit.file).push(edit);
  }

  for (const [file, fileEdits] of editsByFile) {
    const fileSkipped = [];
    let backupPath;

    try {
      const fullPath = resolveProjectPath(file);
      if (!fs.existsSync(fullPath)) {
        for (const edit of fileEdits) skipped.push({ edit, reason: "файл не найден" });
        continue;
      }
      // Одна очередь и одна цель публикации даже для внутренних симлинков.
      const targetPath = fs.realpathSync(fullPath);
      await withFileLock(targetPath, async () => {
        const workbook = new ExcelJS.Workbook();
        const extension = path.extname(fullPath).toLowerCase();
        if (extension === ".csv" || extension === ".xls") {
          const source = readSpreadsheetFile(fullPath);
          await workbook.xlsx.load(xlsx.write(source, { type: "buffer", bookType: "xlsx" }));
        } else {
          await workbook.xlsx.readFile(fullPath);
        }

        const pending = [];

        for (const edit of fileEdits) {
          const worksheet = edit.sheet
            ? workbook.getWorksheet(edit.sheet)
            : workbook.worksheets[0];

          if (!worksheet) {
            fileSkipped.push({ edit, reason: `лист "${edit.sheet}" не найден` });
            continue;
          }

          const { columns: headerMap, rowNumber: headerRowNumber } = mapHeadersToColumns(worksheet, edit);
          const matchCol = headerMap.get(normalizeHeader(edit.matchColumn));
          const setCol = headerMap.get(normalizeHeader(edit.setColumn));

          if (!matchCol || !setCol) {
            fileSkipped.push({ edit, reason: "колонка не найдена в файле" });
            continue;
          }

          let rowsChanged = 0;

          const wanted = String(edit.matchValue).trim();
          const found = { exact: [], loose: [] };

          worksheet.eachRow((row, rowNumber) => {
            if (rowNumber <= headerRowNumber) return;

            const cellValue = row.getCell(matchCol).text.trim();

            if (cellValue === wanted) found.exact.push(row);
            else if (cellValue.toLowerCase() === wanted.toLowerCase()) found.loose.push(row);
          });

          // «so3206» находит «SO3206», но только если точного артикула нет.
          const rows = found.exact.length > 0 ? found.exact : found.loose;
          const values = rows.map(row => nextCellValue(row.getCell(setCol).value, edit));

          if (values.some(value => value === null)) {
            fileSkipped.push({ edit, reason: "для изменения на величину нужны числа в ячейке и в запросе" });
            continue;
          }

          rows.forEach((row, index) => {
            row.getCell(setCol).value = values[index];
            rowsChanged++;
          });

          if (rowsChanged > 0) {
            pending.push({ edit, rowsChanged });
          } else {
            fileSkipped.push({ edit, reason: "совпадений не найдено" });
          }
        }

        if (pending.length > 0) {
          let output = await workbook.xlsx.writeBuffer();
          if (extension === ".csv" || extension === ".xls") {
            const updated = xlsx.read(output, { type: "buffer" });
            output = xlsx.write(updated, { type: "buffer", bookType: extension === ".csv" ? "csv" : "biff8" });
          }
          backupPath = backupFile(fullPath);
          // Короткое уникальное имя не превышает лимит даже у длинного исходника.
          const temporaryPath = path.join(path.dirname(targetPath), `.artik-edit-${randomUUID()}${extension}`);
          let temporaryOwned = false;
          try {
            const descriptor = fs.openSync(temporaryPath, "wx", fs.statSync(targetPath).mode & 0o777);
            temporaryOwned = true;
            try {
              fs.writeFileSync(descriptor, output);
              fs.fsyncSync(descriptor);
            } finally {
              fs.closeSync(descriptor);
            }
            fs.renameSync(temporaryPath, targetPath);
            temporaryOwned = false;
          } catch (error) {
            if (temporaryOwned) {
              try { fs.rmSync(temporaryPath); }
              catch (cleanupError) {
                throw new Error(`${error.message}; не удалось удалить временный файл ${temporaryPath}: ${cleanupError.message}`, { cause: cleanupError });
              }
            }
            throw error;
          }
          // Правка становится применённой только после успешной замены файла.
          applied.push(...pending.map(item => ({ ...item, backupPath })));
        }
      });
    } catch (error) {
      const reason = `не удалось применить изменения: ${error instanceof Error ? error.message : String(error)}`;
      for (const edit of fileEdits) {
        if (!fileSkipped.some(item => item.edit === edit)) {
          fileSkipped.push({ edit, reason, ...(backupPath ? { backupPath } : {}) });
        }
      }
    }
    skipped.push(...fileSkipped);
  }

  return { applied, skipped };
}

/**
 * @param {{ applied: AppliedEditResult[], skipped: SkippedEditResult[] }} result
 * @returns {string}
 */
export function formatEditResult(result) {
  const lines = [];

  if (result.applied.length > 0) {
    lines.push("Изменено:");
    for (const item of result.applied) {
      lines.push(
        `- ${item.edit.file}: ${item.edit.matchColumn}="${item.edit.matchValue}" → ${item.edit.setColumn}${{ add: " прибавить ", multiply: " умножить на " }[item.edit.mode] || "="}"${item.edit.setValue}" (строк: ${item.rowsChanged})`
      );
    }
  }

  if (result.skipped.length > 0) {
    lines.push("\nПропущено:");
    for (const item of result.skipped) {
      lines.push(`- ${JSON.stringify(item.edit)}: ${item.reason}`);
    }
  }

  const backups = [...new Set([...result.applied, ...result.skipped].map(item => item.backupPath).filter(Boolean))];
  if (backups.length === 1) lines.push(`\nБэкап: ${backups[0]}`);
  else if (backups.length > 1) lines.push(`\nБэкапы:\n${backups.map(file => `- ${file}`).join("\n")}`);

  if (result.applied.length === 0 && result.skipped.length === 0) {
    return "Не нашёл, что менять. Уточни файл, колонку-ориентир и значения.";
  }

  return lines.join("\n");
}

/**
 * @param {{ query: string, memories: string[] }} request
 * @returns {Promise<string>}
 */
export async function runEdit(request) {
  const { edits } = await buildEditPlan(request);

  if (edits.length === 0) {
    return "Не понял, что именно менять. Укажи файл, колонку-ориентир (например артикул) и что на что менять.";
  }

  const result = await applyEditPlan(edits);

  return formatEditResult(result);
}

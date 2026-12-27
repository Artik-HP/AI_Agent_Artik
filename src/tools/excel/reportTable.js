import path from "node:path";

import { NORMALIZED_MOVEMENT_LABELS } from "./columns.js";
import { looksLikeSectionRow, normalizeHeader, sheetPointName } from "./reader.js";
import { normalizePointCode, rememberPointName } from "./points.js";

/**
 * Отчёт движения 1С/BAS как обычная таблица «одна строка — товар в магазине».
 *
 * У выгрузки нет заголовка у колонки названия, а магазин записан не колонкой,
 * а строкой-складом над своими товарами. Поэтому фильтры, сводные, цепочки и
 * гибкий перенос такие файлы не открывали вовсе. Здесь меняется только форма:
 * числа и пустые ячейки остаются как в файле.
 */

/** Поле отчёта → название колонки, которым пользуются команды. */
const FIELD_NAMES = {
  end: "Остаток",
  retailSales: "Продажи",
  buyerSales: "Опт",
  start: "Начало",
  receipt: "Приход",
  expense: "Расход"
};

const text = value => String(value ?? "").trim();

/**
 * @param {unknown[]} header
 * @returns {{ index: number, name: string }[]|null} null — это не отчёт движения
 */
export function reportColumns(header) {
  if (!Array.isArray(header) || text(header[1])) return null;

  const normalized = Array.from(header, normalizeHeader);
  const found = Object.entries(FIELD_NAMES).flatMap(([field, name]) => {
    const labels = NORMALIZED_MOVEMENT_LABELS[field];
    const index = normalized.findIndex((value, i) => i > 1 && labels.some(label => value.includes(label)));
    return index === -1 ? [] : [{ index, name }];
  });

  if (!["Остаток", "Начало"].every(name => found.some(item => item.name === name))) return null;

  const used = new Set(["магазин", "артикул", "название", ...found.map(item => normalizeHeader(item.name))]);
  const taken = new Set(found.map(item => item.index));
  const extra = [];
  for (let index = 2; index < header.length; index++) {
    const name = text(header[index]);
    if (!name || taken.has(index) || used.has(normalizeHeader(name))) continue;
    used.add(normalizeHeader(name));
    extra.push({ index, name });
  }
  return [...found, ...extra];
}

/** @param {{ index: number, name: string }[]} columns */
export function reportHeaders(columns) {
  return ["Магазин", "Артикул", "Название", ...columns.map(item => item.name)];
}

/**
 * Магазин отчёта, в котором нет строк-складов: имя вкладки или начало имени
 * файла. Telegram и веб дописывают к имени время и UUID — их убираем.
 */
function defaultPoint(file, sheetName, sheetCount) {
  const base = path.basename(file)
    .replace(/^\d{6,}-/, "")
    .replace(/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}-/i, "")
    .replace(/\.[^.]+$/, "");
  const point = sheetPointName(sheetName, sheetCount) || base.match(/^[\p{L}]+\s*\d+/u)?.[0] || base;
  return normalizePointCode(point) || point;
}

/**
 * @param {unknown[][]} matrix строки листа, первая — шапка отчёта
 * @param {{ index: number, name: string }[]} columns
 * @param {{ file: string, sheetName: string, sheetCount: number }} source
 * @returns {{ headers: string[], rows: Record<string, unknown>[], indexes: number[] }}
 */
export function flattenReport(matrix, columns, source) {
  let point = defaultPoint(source.file, source.sheetName, source.sheetCount);
  const rows = [], indexes = [];

  for (let index = 1; index < matrix.length; index++) {
    const row = matrix[index];
    if (looksLikeSectionRow(row)) {
      point = rememberPointName(row[0]) || text(row[0]);
      continue;
    }
    const sku = text(row[0]), name = text(row[1]);
    if (!sku || !name || /^номенклатура(?:[.\s]|$)/i.test(sku)) continue;
    rows.push({
      Магазин: point, Артикул: sku, Название: name,
      ...Object.fromEntries(columns.map(item => [item.name, row[item.index] ?? ""]))
    });
    indexes.push(index);
  }
  return { headers: reportHeaders(columns), rows, indexes };
}

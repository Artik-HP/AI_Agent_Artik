import { normalizeHeader } from "./reader.js";

/**
 * Словарь заголовков отчёта движения товара (выгрузка 1С/BAS): одно поле —
 * все его написания, русские и украинские. Раньше этот список жил двумя
 * копиями — плоским объектом в salesOrder.js и шестью массивами в
 * deadStock.js — и расходился бы при каждой правке.
 *
 * Здесь лежит ТОЛЬКО словарь. Правила сопоставления у модулей разные
 * (salesOrder сканирует первые пять строк и сверяет вхождение в обе стороны,
 * deadStock — одну строку заголовков и только в одну), поэтому их не сводим:
 * это была бы смена поведения.
 */
export const MOVEMENT_LABELS = {
  start: ["начало", "початок"],
  receipt: ["приход", "прихід"],
  expense: ["расход", "розхід", "витрата"],
  retailSales: [
    "отчет о розничных продажах",
    "звіт про роздрібні продажі",
    "розничных продаж",
    "роздрібних продаж"
  ],
  buyerSales: ["продажа покупателю", "продаж покупцю"],
  end: ["конец", "кінець"]
};

/**
 * Те же метки, прогнанные через normalizeHeader. Нужны модулям, которые
 * сравнивают уже нормализованные заголовки и не хотят делать это на каждой
 * строке заново.
 * @type {Record<keyof typeof MOVEMENT_LABELS, string[]>}
 */
export const NORMALIZED_MOVEMENT_LABELS = Object.fromEntries(
  Object.entries(MOVEMENT_LABELS).map(([field, labels]) => [
    field,
    labels.map(normalizeHeader)
  ])
);

/**
 * Взаимозаменяемые названия колонок обычных таблиц. Точное совпадение всегда
 * главнее; синоним работает, только если подходит ровно одна колонка файла.
 */
const COLUMN_SYNONYMS = [
  ["артикул", "sku", "код", "код товара", "article", "номенклатура артикул"],
  ["магазин", "склад", "точка", "торговая точка", "место хранения", "місце зберігання", "store"],
  ["остаток", "остатки", "залишок", "залишки", "конец", "кінець", "наличие", "stock"],
  ["продажи", "продажі", "продано", "розница", "розничные продажи", "отчет о розничных продажах", "sales"],
  ["опт", "продажа покупателю", "продаж покупцю", "оптовые продажи"],
  ["название", "наименование", "назва", "товар", "номенклатура", "name"],
  ["цена", "ціна", "price"],
  ["категория", "категорія", "группа", "category"],
  ["количество", "кол во", "кількість", "к сть", "qty"],
  ["со склада", "откуда", "отправитель", "зі складу"],
  ["на склад", "куда", "получатель"]
].map(names => names.map(normalizeHeader));

/**
 * @param {string[]} headers
 * @param {unknown} name
 * @returns {string[]} подходящие колонки; ровно одна — однозначный ответ
 */
export function matchHeaders(headers, name) {
  const wanted = normalizeHeader(String(name ?? ""));
  const exact = headers.filter(header => normalizeHeader(header) === wanted);
  if (exact.length) return exact;
  const synonyms = COLUMN_SYNONYMS.find(names => names.includes(wanted));
  return synonyms ? headers.filter(header => synonyms.includes(normalizeHeader(header))) : [];
}

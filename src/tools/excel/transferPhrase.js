import { normalizePointCode, parseDestinationPoints, parseSourcePoints } from "./points.js";

/**
 * Разбор фразы о переносе без AI — запасной путь, когда модель недоступна.
 *
 * Правило одно: каждое слово фразы должно быть понято. Распознанные куски
 * вырезаются, и если после них осталось что-то содержательное, возвращается
 * null. Потерянное условие («только с коротким сроком») увезло бы лишний товар,
 * поэтому отказ здесь лучше приблизительного плана.
 */

const VERBS = /(?:^|\s)(?:перенеси|перенести|перемести|переместить|перебрось|перекинь|отвези|вывези|довези|завези|закинь|отправь|распредели)(?=\s|$)/iu;
const PIECES = "(?:\\s*(?:шт(?:ук[аиу]?)?\\.?|единиц[аыу]?))?";
const POINT = "(?:(?:toppers|топперс|топерс|хохо|xoxo|hoho)\\s*\\d{1,3}|[тtхx]\\s*-?\\s*\\d{1,3})(?![\\p{L}\\p{N}])";
const POINTS = `${POINT}(?:\\s*(?:,|и|та)\\s*${POINT})*`;
const PLACE = "(?:(?:магазин|склад|точк)[\\p{L}]*\\s+)?";
const SKU = "(?=[\\p{L}\\p{N}_./-]*\\d)[\\p{L}\\p{N}][\\p{L}\\p{N}_./-]*";
const NOISE = /(?:^|\s)(?:пожалуйста|товары?|товаров|вс[её]|весь|и|а|но|по|там|где|у\s+которых|котор(?:ые|ых|ый)|каждого|каждый|артикула|артикулов|позици[ийяю])(?=\s|$)/giu;
const SIGNS = {
  "меньше": "<", "менее": "<", "больше": ">", "более": ">", "равен": "num=", "равны": "num=", "равно": "num=", "=": "num=", "не меньше": ">=", "не больше": "<="
};
const COLUMNS = [["остат", "Остаток"], ["продаж", "Продажи"]];

/**
 * @param {string} query текст задачи без путей к файлам
 * @returns {Record<string, unknown>|null} шаг transfer для движка таблиц
 */
export function parseTransferPhrase(query) {
  let rest = ` ${String(query || "").replace(/[!?;]|\.(?=\s|$)/g, " ").replace(/\s+/g, " ").trim()} `;
  if (!VERBS.test(rest)) return null;

  /** @type {Record<string, unknown>} */
  const step = { op: "transfer" };
  let conflict = false;
  const set = (name, value) => {
    if (Object.hasOwn(step, name)) conflict = true;
    step[name] = value;
  };
  /** Вырезает все совпадения и передаёт их обработчику. */
  const take = (source, handle) => {
    rest = rest.replace(new RegExp(`(?<![\\p{L}\\p{N}])${source}(?![\\p{L}\\p{N}])`, "giu"), (...match) => {
      handle(match);
      return " ";
    });
  };
  const codes = value => value.match(new RegExp(POINT, "giu")).map(normalizePointCode);

  rest = rest.replace(VERBS, " ");
  take("(?:оставь|оставить|оставив|сохрани|с\\s+резервом|резерв)(?:\\s+(?:минимум|не\\s+меньше|резерв|у\\s+отправителя|на\\s+складе|по|в\\s+" + POINT + "))*\\s+(\\d+)" + PIECES + "(?:\\s+(?:у\\s+отправителя|на\\s+складе|каждого(?:\\s+артикула)?))?", match => set("reserve", Number(match[1])));
  take(`(?:пополни|пополнить|дополни|доведи)?(?:\\s*${POINT})?\\s*до\\s+(\\d+)${PIECES}`, match => set("target", Number(match[1])));
  take(`(?:упаковками|партиями|пачками|кратно)\\s+(?:по\\s+)?(\\d+)${PIECES}`, match => set("lot", Number(match[1])));
  take(`(?:не\\s+больше|не\\s+более|максимум)\\s+(\\d+)${PIECES}`, match => set("qty", Number(match[1])));
  take("(\\d{1,3})\\s*%(?:\\s+(?:от\\s+)?(?:остатка|излишка))?", match => set("share", Number(match[1])));
  take("(?:без\\s+(?:розничных\\s+)?продаж|(?:которые\\s+)?не\\s+прода[юе]тся|непроданн\\p{L}*)", () => {
    step.where = [...(step.where ?? []), { column: "Продажи", operator: "num=", value: 0 }];
  });
  take("(остат|продаж)\\p{L}*\\s*(<=|>=|<|>|=|не\\s+меньше|не\\s+больше|меньше|менее|больше|более|равен|равны|равно)\\s*(\\d+(?:[.,]\\d+)?)" + PIECES, match => {
    const sign = match[2].toLowerCase().replace(/\s+/g, " ");
    step.where = [...(step.where ?? []), {
      column: COLUMNS.find(([stem]) => stem === match[1].toLowerCase())[1],
      operator: SIGNS[sign] ?? sign, value: Number(match[3].replace(",", "."))
    }];
  });
  take("(?:с\\s+)?(?:покажи|показать)\\s+остатки(?:\\s+до\\s+и\\s+после)?", () => set("details", "yes"));

  take(`(?:со?|из|від)\\s+всех(?:\\s+(?:магазинов|складов|точек))?`, () => set("from", "*"));
  take(`(?:на|в|во|по)\\s+(?:все|остальные|все\\s+остальные)(?:\\s+(?:магазины|склады|точки))?`, () => set("to", "*"));
  take(`(?:кроме|без|крім)\\s+${PLACE}(${POINTS})`, match => set("skip", codes(match[1])));
  take(`(?:со?|из|від|з)\\s+${PLACE}(${POINTS})`, match => set("from", codes(match[1])));
  take(`(?:на|в)\\s+${PLACE}(${POINTS})`, match => set("to", codes(match[1])));

  const skus = [];
  take(`(\\d+)\\s*шт(?:ук[аиу]?)?\\.?`, match => set("qty", Number(match[1])));
  take(`(?:кроме\\s+)(?:артикул(?:а|ов)?\\s+)?(${SKU}(?:\\s*,\\s*${SKU})*)`, match => set("exclude", match[1].split(",").map(item => item.trim())));
  // Голое число без слова «артикул» может быть и количеством — не угадываем.
  take(`артикул(?:а|ы|ов)?\\s+(${SKU}(?:\\s*(?:,|и)\\s*${SKU})*)`, match => skus.push(...match[1].split(/\s*(?:,|\sи\s)\s*/u)));
  take("((?=[\\p{L}\\p{N}_-]*\\p{L})(?=[\\p{L}\\p{N}_-]*\\d)[\\p{L}\\p{N}][\\p{L}\\p{N}_-]*)", match => skus.push(match[1]));
  if (skus.length) set("include", skus);

  // Совпадения по соседству делят пробел, поэтому одного прохода мало.
  rest = rest.replace(/[,:()«»"]/g, " ").replace(NOISE, " ").replace(NOISE, " ").trim();
  if (rest || conflict || !step.from || !step.to || step.from === "*" && step.to === "*") return null;
  if (step.skip && step.from !== "*" && step.to !== "*") return null;
  // «5 шт A1, B2» — непонятно, по пять каждого или на двоих.
  return skus.length > 1 && step.qty !== undefined ? null : step;
}

/** Фраза с глаголом переноса и магазинами с обеих сторон. */
export function isTransferPhrase(query) {
  const value = String(query || "");
  const everywhere = /(?:^|\s)(?:со?|из|на|в|во|по)\s+все(?:х|\s+остальные)?(?=\s|$)/iu.test(value);
  const from = parseSourcePoints(value).length, to = parseDestinationPoints(value).length;
  return VERBS.test(value) && Boolean(from && to || (from || to) && everywhere);
}

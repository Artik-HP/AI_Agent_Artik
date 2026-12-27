import { matchHeaders } from "./columns.js";
import { normalizePointCode } from "./points.js";
import { normalizeHeader } from "./reader.js";

/**
 * Разбор обычных фраз о таблице без AI: отбор, сортировка, топ, итоги, дубли,
 * колонки, изменение на процент. Правило то же, что в transferPhrase.js:
 * понято каждое слово, иначе null. Непонятое условие дало бы неверный отчёт.
 */

const POINT = "(?:(?:toppers|топперс|топерс|хохо|xoxo|hoho)\\s*\\d{1,3}|[тtхx]\\s*-?\\s*\\d{1,3})(?![\\p{L}\\p{N}])";
const STORE = "(?:магазин|склад|точк)\\p{L}*";
const REMOVE = "(?:удали|удалить|убери|убрать)";
const COLUMN_WORD = "(?:колон\\p{L}*|столб\\p{L}*)";
const SHOW = "покажи|показать|выведи|вывести|найди|найти|отбери|отобрать|отфильтруй|отфильтровать|выбери|выбрать|оставь|оставить|какие|дай";
const NOISE = "(?:в|из)\\s+(?:таблиц|файл)\\p{L}*|пожалуйста|мне|товар\\p{L}*|строк\\p{L}*|позици\\p{L}*|все|всё|всех|и|а|только|где|у\\s+которых|которые|с|со|там|таблиц\\p{L}*|потом|затем";
const NUMBER = "(\\d+(?:[.,]\\d+)?)";
const SIGNS = {
  "меньше": "<", "менее": "<", "ниже": "<", "больше": ">", "более": ">", "выше": ">", "не меньше": ">=", "от": ">=",
  "не больше": "<=", "до": "<=", "равен": "num=", "равна": "num=", "равны": "num=", "равно": "num=", "=": "num="
};
/** Слова, которыми называют обычные колонки, даже если заголовок другой. */
const COMMON = ["остаток", "продажи", "магазин", "склад", "точка", "артикул", "товар", "название", "цена", "категория", "количество"];

const toNumber = value => Number(value.replace(",", "."));
const escape = value => value.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");

/** «Остаток» → «остат\p{L}*»: подходит «остатки», «остатку», «остатков». */
function wordForms(name) {
  return normalizeHeader(name).split(/\s+/).filter(Boolean).map(word => {
    if (!/^\p{L}+$/u.test(word) || word.length < 4) return escape(word);
    return escape(word.slice(0, word.length < 6 ? -1 : -2)) + "\\p{L}*";
  }).join("\\s+");
}

/**
 * @param {string} query текст задачи без путей к файлам
 * @param {{ headers: string[], numeric: Set<string> }} table numeric — колонки, где только числа
 * @returns {Record<string, unknown>[]|null} шаги движка таблиц
 */
export function parseTablePhrase(query, { headers, numeric }) {
  let rest = ` ${String(query || "").replace(/[!?;]|\.(?=\s|$)/g, " ").replace(/\s+/g, " ").trim()} `;
  const names = headers.map(header => ({ form: wordForms(header), header }));
  for (const word of COMMON) {
    const found = matchHeaders(headers, word);
    if (found.length === 1) names.push({ form: wordForms(word), header: found[0] });
  }
  if (!names.length) return null;

  let failed = false;
  const COL = `(?:${names.map(item => item.form).sort((a, b) => b.length - a.length).join("|")})(?![\\p{L}\\p{N}])`;
  const COLS = `${COL}(?:\\s*(?:,|\\sи\\s)\\s*${COL})*`;
  const columnOf = fragment => {
    const value = fragment.trim();
    const exact = headers.filter(header => normalizeHeader(header) === normalizeHeader(value));
    const found = exact.length ? exact
      : [...new Set(names.filter(item => new RegExp(`^${item.form}$`, "iu").test(value)).map(item => item.header))];
    if (found.length !== 1) failed = true;
    return found[0];
  };
  const columnsOf = fragment => fragment.split(/\s*,\s*|\s+и\s+/iu).map(columnOf);
  const numberColumn = fragment => {
    const name = columnOf(fragment);
    if (!numeric.has(name)) failed = true;
    return name;
  };
  const take = (source, handle) => {
    rest = rest.replace(new RegExp(`(?<![\\p{L}\\p{N}])${source}(?![\\p{L}\\p{N}])`, "giu"), (...match) => {
      handle(match);
      return " ";
    });
  };
  /** @type {Record<string, any>} */
  const parts = {};
  const set = (name, value) => {
    if (Object.hasOwn(parts, name)) failed = true;
    parts[name] = value;
  };
  const where = [];

  take("(?:по\\s+)?(убывани[юя]|возрастани[юя])", match => set("order", /^убыв/iu.test(match[1]) ? "desc" : "asc"));
  take(`(?:(?:в|во|из|для|по)\\s+(?:${STORE}\\s+)?|${STORE}\\s+)(${POINT}(?:\\s*(?:,|и)\\s*${POINT})*)`, match => {
    const codes = match[1].match(new RegExp(POINT, "giu")).map(normalizePointCode);
    where.push({ column: columnOf("магазин"), operator: "in", value: codes });
  });
  take("(?:без\\s+(?:розничных\\s+)?продаж|(?:которые\\s+)?не\\s+прода[юе]тся)", () => {
    where.push({ column: numberColumn("продажи"), operator: "num=", value: 0 });
  });
  take(`(${COL})\\s*(<=|>=|<|>|=|не\\s+меньше|не\\s+больше|меньше|менее|ниже|больше|более|выше|равен|равна|равны|равно|от|до)\\s*${NUMBER}(?:\\s*(?:шт\\p{L}*|грн|руб\\p{L}*))?`, match => {
    const sign = match[2].toLowerCase().replace(/\s+/g, " ");
    where.push({ column: numberColumn(match[1]), operator: SIGNS[sign] ?? sign, value: toNumber(match[3]) });
  });
  take(`(${COL})\\s*(?:=|:|равн\\p{L}*)?\\s*["«]([^"»]+)["»]`, match => where.push({ column: columnOf(match[1]), operator: "=", value: match[2].trim() }));

  take(`(подними|поднять|увеличь|увеличить|повысь|снизь|снизить|уменьши|уменьшить|понизь)\\s+(${COL})\\s+на\\s+${NUMBER}\\s*%`, match => {
    const change = toNumber(match[3]) / 100 * (/^(?:сн|ум|пон)/iu.test(match[1]) ? -1 : 1);
    set("change", { name: numberColumn(match[2]), factor: Number((1 + change).toFixed(6)) });
  });
  take(`${REMOVE}\\s+(?:все\\s+)?(?:дубл\\p{L}*|повтор\\p{L}*)(?:\\s+строк\\p{L}*)?(?:\\s+по\\s+(${COLS}))?`, match => set("dedup", match[1] ? columnsOf(match[1]) : headers));
  take(`${REMOVE}\\s+${COLUMN_WORD}\\s+(${COLS})`, match => set("drop", columnsOf(match[1])));
  take(`(?:оставь|покажи|выведи)\\s+(?:только\\s+)?${COLUMN_WORD}\\s+(${COLS})`, match => set("keep", columnsOf(match[1])));
  take(`(?:раздели|разделить|разбей|разнеси)(?:\\s+(?:таблицу|файл|товары|их))?(?:\\s+(?:на|по)\\s+(?:отдельн\\p{L}*\\s+)?лист\\p{L}*)?\\s+по\\s+(${COL})`, match => set("split", columnOf(match[1])));
  take(`(?:отсортируй|отсортировать|сортируй|упорядочь)(?:\\s+(?:их|вс[её]|таблицу|товары|строки|результат))?\\s+по\\s+(${COL})`, match => set("sort", columnOf(match[1])));
  take(`топ[\\s-]*(\\d{1,5})(?:\\s+(?:товар|строк|позици|артикул|магазин)\\p{L}*)?\\s+по\\s+(${COL})`, match => {
    set("limit", Number(match[1]));
    set("sort", numberColumn(match[2]));
    parts.top = true;
  });
  take("топ[\\s-]*(\\d{1,5})", match => {
    set("limit", Number(match[1]));
    parts.top = true;
  });
  const total = (verb, kind, values, keys) => {
    if (!keys && /^(?:покажи|выведи)/iu.test(verb)) failed = true;
    set("group", {
      value: columnsOf(values), columns: keys ? columnsOf(keys) : [],
      agg: /^средн/iu.test(kind) ? "avg" : /^мин/iu.test(kind) ? "min" : /^макс/iu.test(kind) ? "max" : "sum"
    });
  };
  take(`(посчитай|посчитать|подсчитай|рассчитай|сложи|просуммируй|покажи|выведи|сколько)\\s+(?:всего\\s+)?(?:(сумм\\p{L}*|общ\\p{L}*|средн\\p{L}*|минимальн\\p{L}*|максимальн\\p{L}*)\\s+)?(${COLS})(?:\\s+по\\s+(?:каждому\\s+|всем\\s+)?(${COLS}))?`,
    match => total(match[1], match[2] ?? "", match[3], match[4]));

  if (parts.group?.value.some(name => !numeric.has(name))) failed = true;
  // «Покажи» само по себе ничего не выбирает: ему нужно условие или топ.
  if (where.length || parts.top) take(`(?:${SHOW})`, () => {});
  if (where.some(rule => rule.column === matchHeaders(headers, "остаток")[0] && rule.operator.startsWith("<"))) take("заканчива\\p{L}*", () => {});
  for (let pass = 0; pass < 2; pass++) take(`(?:${NOISE})`, () => {});
  if (failed || rest.replace(/[,:()]/g, " ").trim()) return null;

  const steps = [];
  // «Снизь цену, где остаток больше 10» меняет часть строк, но остальные не удаляет.
  if (parts.change) steps.push({
    op: "calculate", name: parts.change.name, left: parts.change.name, operator: "*", right: parts.change.factor,
    round: 2, overwrite: "yes", ...(where.length ? { where } : {})
  });
  else if (where.length) steps.push({ op: "filter", where });
  if (parts.change && where.length && (parts.group || parts.top)) return null;
  if (parts.dedup) steps.push({ op: "dedup", columns: parts.dedup });
  if (parts.group) steps.push({ op: "group", ...parts.group });
  if (parts.sort || parts.top || parts.order) {
    // Топ по двум показателям сразу неоднозначен.
    const name = parts.sort ?? (parts.group?.value.length === 1 ? parts.group.value[0] : undefined);
    if (!name || parts.group && ![...parts.group.value, ...parts.group.columns].includes(name)) return null;
    steps.push({
      op: "sort", column: name, type: numeric.has(name) ? "number" : "text",
      order: parts.order ?? (parts.top ? "desc" : "asc"), ...(parts.top ? { limit: parts.limit } : {})
    });
  }
  if (parts.keep && parts.drop) return null;
  if (parts.keep) steps.push({ op: "select", columns: parts.keep });
  if (parts.drop) steps.push({ op: "select", columns: parts.drop, mode: "drop" });
  if (parts.split) steps.push({ op: "split", column: parts.split });
  return steps.length ? steps : null;
}

/** Похоже ли сообщение на задачу для parseTablePhrase: колонки ещё не известны. */
export function isTablePhrase(query) {
  return new RegExp(`(?:^|\\s)(?:${SHOW}|${REMOVE}|топ|посчита|подсчита|рассчита|сложи|просуммир|сколько|отсортир|сортир|упоряд|раздел|разбей|разнеси|подним|поднять|увелич|повысь|сниз|уменьш|понизь)`, "iu").test(String(query || ""));
}

import { matchPoint } from "./points.js";

export const MOVEMENT_FIELDS = {
  movementAudit: [], movementMerge: [], movementCompare: [], movementReverse: [],
  movementSummary: ["by"], movementAdjust: ["factor", "lot", "round", "min", "cap"],
  movementSelect: ["from", "to", "include", "exclude", "min", "max"],
  movementBalance: ["sku", "point", "stock"], movementPrice: ["sku", "price"],
  movementPick: [], movementReceive: [], movementRouteSheets: [],
  movementReroute: ["old", "new", "side"], movementFanout: ["target", "to"], movementNet: []
};

export const MOVEMENT_MULTI = ["movementMerge", "movementCompare", "movementBalance", "movementPrice"];

const LABELS = ["Со склада", "На склад", "Артикул", "Количество"];
const identity = row => JSON.stringify([row.from, row.to, row.sku]);
const present = value => value != null && String(value).trim() !== "";
const list = value => new Set(value === undefined ? [] : (Array.isArray(value) ? value : String(value).split(",")).map(item => item.trim()).filter(Boolean));

function integer(value, number, min = 0) {
  const result = number(value);
  if (!Number.isSafeInteger(result) || result < min) throw new Error(`Ожидалось целое число не меньше ${min}.`);
  return result;
}

function sum(a, b) {
  const result = a + b;
  if (!Number.isSafeInteger(result)) throw new Error("Сумма количеств выходит за допустимый диапазон.");
  return result;
}

function movementRows(table, helpers, audit = false) {
  const { column, number } = helpers;
  const [fromKey, toKey, skuKey, qtyKey] = LABELS.map(label => column(table, label));
  const records = [], errors = [], seen = new Set();
  for (const [index, row] of table.rows.entries()) {
    const from = String(row[fromKey] ?? "").trim(), to = String(row[toKey] ?? "").trim(), sku = String(row[skuKey] ?? "").trim();
    const issues = [];
    if (!from || !to || !sku) issues.push("Пустой склад или артикул");
    if (from && from === to) issues.push("Отправитель совпадает с получателем");
    let qty;
    try { qty = integer(row[qtyKey], number, 1); }
    catch { issues.push("Количество должно быть положительным целым числом"); }
    const record = { from, to, sku, qty };
    const key = identity(record);
    if (audit && seen.has(key) && from && to && sku) issues.push("Повтор маршрута и артикула");
    seen.add(key);
    if (issues.length) {
      if (!audit) throw new Error(`Строка данных ${index + 1}. ${issues.join(". ")}. Проверь книгу командой /excel проверить перенос.`);
      errors.push([row[fromKey], row[toKey], row[skuKey], row[qtyKey], index + 1, issues.join(". ")]);
    } else records.push(record);
  }
  return audit ? errors : records;
}

function report(headers, rows) {
  return { headers, rows: rows.map(values => Object.fromEntries(headers.map((name, index) => [name, values[index]]))) };
}

function canonical(records) {
  return report(LABELS, records.map(record => [record.from, record.to, record.sku, record.qty]));
}

function consolidated(records) {
  const keys = new Map();
  for (const record of records) {
    const key = identity(record);
    const existing = keys.get(key);
    keys.set(key, existing ? { ...existing, qty: sum(existing.qty, record.qty) } : record);
  }
  return keys;
}

export function applyMovementOperation(table, step, sources, helpers) {
  const { choice, number, column } = helpers;
  const op = step.op;
  if (op === "movementAudit") return report([...LABELS, "Строка данных", "Проблема"], movementRows(table, helpers, true));
  const records = movementRows(table, helpers);
  // Склад из команды может быть записан иначе, чем в плане: «т1» вместо «Т1».
  const points = new Set(records.flatMap(row => [row.from, row.to]));
  const known = name => matchPoint(name, points) ?? name;
  if (op === "movementReverse") return canonical(records.map(row => ({ ...row, from: row.to, to: row.from })));
  if (["movementPick", "movementReceive", "movementRouteSheets"].includes(op)) return canonical([...consolidated(records).values()]);
  if (op === "movementReroute") {
    const old = known(String(step.old ?? "").trim()), replacement = String(step.new ?? "").trim();
    const side = choice(step.side, "both", ["source", "target", "both"], "side");
    if (!old || !replacement || old === replacement) throw new Error("Укажи два разных склада в old и new.");
    const updated = records.map(row => {
      const from = side !== "target" && row.from === old ? replacement : row.from;
      const to = side !== "source" && row.to === old ? replacement : row.to;
      if (from === to) throw new Error("Замена создаёт маршрут со склада на тот же склад.");
      return { ...row, from, to };
    });
    if (updated.every((row, i) => row.from === records[i].from && row.to === records[i].to)) throw new Error("Исходный склад отсутствует на выбранной стороне маршрута.");
    return canonical([...consolidated(updated).values()]);
  }
  if (op === "movementFanout") {
    const target = known(String(step.target ?? "").trim()), destinations = [...list(step.to)];
    if (!target || !destinations.length || destinations.length > 100) throw new Error("Укажи исходного получателя target и до 100 новых складов в to.");
    if (!records.some(row => row.to === target)) throw new Error("Получатель target отсутствует в плане.");
    const distributed = [];
    for (const row of records) {
      if (row.to !== target) { distributed.push(row); continue; }
      if (destinations.includes(row.from)) throw new Error("Распределение создаёт маршрут со склада на тот же склад.");
      destinations.forEach((to, i) => {
        const qty = Math.floor(row.qty / destinations.length) + Number(i < row.qty % destinations.length);
        if (qty) distributed.push({ ...row, to, qty });
      });
      if (distributed.length > 100000) throw new Error("Распределение превысило 100 000 строк.");
    }
    return canonical([...consolidated(distributed).values()]);
  }
  if (op === "movementMerge") {
    if (!sources.length) throw new Error("Укажи два или больше планов перемещения.");
    return canonical([...consolidated([records, ...sources.map(source => movementRows(source, helpers))].flat()).values()]);
  }
  if (op === "movementCompare") {
    if (sources.length !== 1) throw new Error("Укажи два плана. Первый — старый, второй — новый.");
    const old = consolidated(records), current = consolidated(movementRows(sources[0], helpers));
    const changes = [];
    for (const key of new Set([...old.keys(), ...current.keys()])) {
      const before = old.get(key), after = current.get(key);
      if (before?.qty === after?.qty) continue;
      const { from, to, sku } = after ?? before;
      changes.push([from, to, sku, before?.qty ?? 0, after?.qty ?? 0, (after?.qty ?? 0) - (before?.qty ?? 0), !before ? "Добавлено" : !after ? "Удалено" : "Изменено"]);
    }
    return report([...LABELS.slice(0, 3), "Было", "Стало", "Разница", "Статус"], changes);
  }
  if (op === "movementSummary") {
    const by = choice(step.by, "route", ["route", "source", "target", "sku"], "by");
    const keys = { route: ["Со склада", "На склад"], source: ["Со склада"], target: ["На склад"], sku: ["Артикул"] }[by];
    const groups = new Map();
    for (const row of records) {
      const values = { route: [row.from, row.to], source: [row.from], target: [row.to], sku: [row.sku] }[by];
      const key = JSON.stringify(values);
      if (!groups.has(key)) groups.set(key, { values, qty: 0, skus: new Set(), lines: 0 });
      const group = groups.get(key);
      group.qty = sum(group.qty, row.qty);
      group.skus.add(row.sku);
      group.lines++;
    }
    return report([...keys, "Количество", "Уникальных артикулов", "Строк плана"], [...groups.values()].map(group => [...group.values, group.qty, group.skus.size, group.lines]));
  }
  if (op === "movementAdjust") {
    const factor = number(step.factor ?? 1), lot = integer(step.lot ?? 1, number, 1), min = integer(step.min ?? 1, number, 1);
    const cap = step.cap === undefined ? Infinity : integer(step.cap, number);
    const round = choice(step.round, "down", ["down", "up", "nearest"], "round");
    if (factor < 0 || min > cap) throw new Error("Укажи factor ≥ 0 и min ≤ cap.");
    const rounding = { down: Math.floor, up: Math.ceil, nearest: Math.round }[round];
    return canonical(records.flatMap(row => {
      const qty = Math.min(rounding(row.qty * factor / lot), Math.floor(cap / lot)) * lot;
      if (!Number.isSafeInteger(qty)) throw new Error("Скорректированное количество выходит за допустимый диапазон.");
      return qty >= min ? [{ ...row, qty }] : [];
    }));
  }
  if (op === "movementSelect") {
    const from = new Set([...list(step.from)].map(known)), to = new Set([...list(step.to)].map(known)), include = list(step.include), exclude = list(step.exclude);
    if (["from", "to", "include", "exclude"].some((key, i) => step[key] !== undefined && ![from, to, include, exclude][i].size)) throw new Error("Укажи непустой список складов или артикулов.");
    const min = integer(step.min ?? 1, number, 1), max = step.max === undefined ? Infinity : integer(step.max, number, min);
    return canonical(records.filter(row => (!from.size || from.has(row.from)) && (!to.size || to.has(row.to)) && (!include.size || include.has(row.sku)) && !exclude.has(row.sku) && row.qty >= min && row.qty <= max));
  }
  if (op === "movementNet") return report(["Магазин", "Артикул", "Вывоз", "Ввоз", "Изменение"], [...movementFlow(records).values()].map(entry => [entry.point, entry.sku, entry.sent, entry.received, entry.received - entry.sent]));
  if (sources.length !== 1) throw new Error("Первым укажи план, вторым — справочник остатков или цен.");
  const source = sources[0], skuKey = column(source, step.sku ?? "Артикул");
  if (op === "movementPrice") {
    const priceKey = column(source, step.price ?? "Цена"), prices = new Map();
    for (const row of source.rows) {
      const sku = String(row[skuKey] ?? "").trim(), price = number(row[priceKey]);
      if (!sku || price < 0 || prices.has(sku)) throw new Error("Прайс требует уникальные непустые артикулы и неотрицательные цены.");
      prices.set(sku, price);
    }
    return report([...LABELS, "Цена", "Стоимость", "Статус"], records.map(({ from, to, sku, qty }) => {
      const price = prices.get(sku);
      const total = price === undefined ? "" : Math.round(price * qty * 100) / 100;
      if (total !== "" && !Number.isSafeInteger(Math.round(total * 100))) throw new Error("Стоимость выходит за допустимый диапазон.");
      return [from, to, sku, qty, price ?? "", total, price === undefined ? "Цена не найдена" : ""];
    }));
  }
  const pointKey = column(source, step.point ?? "Магазин"), stockKey = column(source, step.stock ?? "Остаток"), stock = new Map();
  for (const row of source.rows) {
    const sku = String(row[skuKey] ?? "").trim(), point = String(row[pointKey] ?? "").trim(), key = JSON.stringify([point, sku]);
    if (!sku || !point || stock.has(key)) throw new Error("В остатках нужна одна строка на непустую пару склад–артикул.");
    const quantity = present(row[stockKey]) ? number(row[stockKey]) : null;
    if (quantity !== null && (quantity < 0 || quantity > Number.MAX_SAFE_INTEGER)) throw new Error("Недопустимый остаток в справочнике.");
    stock.set(key, quantity);
  }
  return report(["Магазин", "Артикул", "Остаток до", "Вывоз", "Ввоз", "Остаток после", "Статус"], [...movementFlow(records).entries()].map(([key, entry]) => {
    const start = stock.get(key), { point, sku, sent, received } = entry;
    const final = start == null ? "" : start - sent + received;
    if (final !== "" && Math.abs(final) > Number.MAX_SAFE_INTEGER) throw new Error("Прогнозный остаток выходит за допустимый диапазон.");
    return [point, sku, start ?? "", sent, received, final, start == null ? "Нет исходного остатка" : sent > start ? "Вывоз превышает исходный остаток" : ""];
  }));
}

function movementFlow(records) {
  const flow = new Map();
  for (const row of records) {
    for (const [point, role] of [[row.from, "sent"], [row.to, "received"]]) {
      const key = JSON.stringify([point, row.sku]);
      if (!flow.has(key)) flow.set(key, { point, sku: row.sku, sent: 0, received: 0 });
      const entry = flow.get(key);
      entry[role] = sum(entry[role], row.qty);
    }
  }
  return flow;
}

// Адаптация normalizeHeader и правил локальных чисел Excel-модуля AI_Agent_Artik.
export function normalizeHeader(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replaceAll("ё", "е")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}
export function scaled(value: string, digits: number): number {
  let s = value.trim().replace(/[\s\u00a0\u202f]/g, "");
  const comma = s.lastIndexOf(",");
  const dot = s.lastIndexOf(".");
  if (comma >= 0 && dot >= 0)
    s =
      comma > dot
        ? s.replaceAll(".", "").replace(",", ".")
        : s.replaceAll(",", "");
  else if (comma >= 0)
    s =
      (s.match(/,/g)?.length ?? 0) > 1
        ? s.replaceAll(",", "")
        : s.replace(",", ".");
  if (!/^\d+(\.\d+)?$/.test(s))
    throw new Error("Некорректное неотрицательное число: " + value);
  const [whole, part = ""] = s.split(".");
  if (part.length > digits && /[1-9]/.test(part.slice(digits)))
    throw new Error(`Допускается ${digits} знаков после запятой`);
  return safe(
    BigInt(whole) * 10n ** BigInt(digits) +
      BigInt(part.slice(0, digits).padEnd(digits, "0")),
  );
}
export function safe(value: bigint): number {
  if (
    value > BigInt(Number.MAX_SAFE_INTEGER) ||
    value < BigInt(Number.MIN_SAFE_INTEGER)
  )
    throw new Error("Слишком большое значение");
  return Number(value);
}
export function mulDiv(a: number, b: number, d: number): number {
  if (![a, b, d].every(Number.isSafeInteger) || a < 0 || b < 0 || d <= 0)
    throw new Error("Некорректные параметры расчёта");
  return safe((BigInt(a) * BigInt(b) + BigInt(Math.floor(d / 2))) / BigInt(d));
}
export function add(a: number, b: number): number {
  return safe(BigInt(a) + BigInt(b));
}

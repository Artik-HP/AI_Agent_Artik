/**
 * Разбивает длинный текст на части.
 *
 * @param {string} text
 * @param {number} maxLength
 * @returns {string[]}
 */
export function splitMessage(
  text,
  maxLength = 3900
) {
  if (!Number.isInteger(maxLength) || maxLength < 2) {
    throw new RangeError("Длина части сообщения должна быть целым числом не меньше 2.");
  }
  const chunks = [];

  let current = String(text || "");

  while (current.length > maxLength) {
    let splitIndex =
      current.lastIndexOf("\n", maxLength);

    if (splitIndex < 1) {
      splitIndex = maxLength;
    }

    // Не разрезаем UTF-16 пару внутри эмодзи.
    if (/[\uD800-\uDBFF]/.test(current[splitIndex - 1]) && /[\uDC00-\uDFFF]/.test(current[splitIndex])) {
      splitIndex--;
    }

    chunks.push(
      current.slice(0, splitIndex)
    );

    current =
      current.slice(splitIndex);
  }

  if (current.length > 0) {
    chunks.push(current);
  }

  return chunks;
}

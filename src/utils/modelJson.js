/**
 * Разбирает JSON модели, допуская один полный Markdown-блок json.
 * Пояснения снаружи блока и дополнительные блоки не извлекаются из текста.
 * Проверка схемы остаётся у вызывающего инструмента.
 * @param {string} content
 * @returns {unknown}
 */
export function parseModelJson(content) {
  const value = content.trim();
  const block = value.match(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i);
  return JSON.parse(block ? block[1] : value);
}

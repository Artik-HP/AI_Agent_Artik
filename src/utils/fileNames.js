/**
 * Приводит имя файла к безопасному виду. Кроме символов, запрещённых в путях
 * (`<>:"/\|?*`), убираем `,` и `;` — дальше по коду extractSpreadsheetPaths
 * трактует их как разделители списка файлов, и запятая в имени превращается
 * в ложный путь вида «_хвост_после_запятой.xlsx». Общее для Telegram и
 * веб-загрузок — оба сохраняют присланный файл под этим именем на диск.
 * @param {string} value
 * @returns {string}
 */
export function sanitizeFileName(value) {
  const sanitized = String(value || "table.xlsx")
    .replace(/[<>:"/\\|?*,;]/g, "_")
    .split("")
    .filter(char => char.charCodeAt(0) >= 32)
    .join("");
  const extension = sanitized.match(/\.(?:xlsx|xls|csv)$/i)?.[0] ?? "";
  const stem = sanitized.slice(0, sanitized.length - extension.length);
  let shortened = "";
  let bytes = Buffer.byteLength(extension);
  for (const char of stem) {
    bytes += Buffer.byteLength(char);
    // Перед именем добавляются дата и UUID; весь компонент должен влезать
    // и в лимит файловых систем, которые считают байты, а не символы.
    if (shortened.length + char.length + extension.length > 120 || bytes > 200) break;
    shortened += char;
  }
  return shortened + extension;
}

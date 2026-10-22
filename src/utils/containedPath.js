import fs from "node:fs";
import path from "node:path";

function contains(root, target) {
  const relative = path.relative(root, target);
  return relative === "" || relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

// Для нового файла проверяем ближайшего существующего предка. lstat
// отличает отсутствующий путь от сломанной ссылки: последнюю не разрешаем.
function realPathWithMissingTail(target) {
  let existing = target;
  const tail = [];
  while (true) {
    try {
      fs.lstatSync(existing);
      break;
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      const parent = path.dirname(existing);
      if (parent === existing) throw error;
      tail.unshift(path.basename(existing));
      existing = parent;
    }
  }
  return path.resolve(fs.realpathSync(existing), ...tail);
}

/**
 * Проверяет и написанный путь, и фактическую цель ссылок/junction.
 * Поддерживает новые файлы и ещё не созданный DATA_DIR.
 * @param {string} root
 * @param {string} target
 * @returns {boolean}
 */
export function isPathInsideRoot(root, target) {
  const base = path.resolve(root), absolute = path.resolve(target);
  if (!contains(base, absolute)) return false;
  try {
    return contains(realPathWithMissingTail(base), realPathWithMissingTail(absolute));
  } catch {
    return false;
  }
}

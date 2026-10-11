import fs from "node:fs";
import path from "node:path";

function findProjectRoot(startDir = process.cwd()) {
  let currentDir = path.resolve(startDir);

  while (true) {
    if (fs.existsSync(path.join(currentDir, "package.json"))) {
      return currentDir;
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return currentDir;
    }

    currentDir = parentDir;
  }
}

const PROJECT_ROOT = findProjectRoot();

const INCLUDE_DIRS = ["src", "public", "test"];
const ROOT_FILES = [
  "AGENTS.md",
  "index.js",
  "package.json",
  "README.md",
  "config.yaml",
  "ecosystem.config.cjs",
  "jsconfig.json",
  "eslint.config.js"
];

const EXCLUDED_DIRS = new Set([
  ".git",
  ".next",
  "build",
  "coverage",
  "dist",
  "node_modules",
  "tmp"
]);

const SOURCE_EXTENSIONS = new Set([
  ".cjs",
  ".css",
  ".html",
  ".js",
  ".json",
  ".jsx",
  ".md",
  ".mjs",
  ".ts",
  ".tsx",
  ".yaml"
]);

const MAX_FILE_CHARS = 8000;
const MAX_TOTAL_CHARS = 70000;

/**
 * @typedef {Object} CodeFile
 * @property {string} absolutePath
 * @property {string} relativePath
 */

/**
 * @param {string} absolutePath
 * @returns {string}
 */
function toProjectPath(absolutePath) {
  return path
    .relative(PROJECT_ROOT, absolutePath)
    .split(path.sep)
    .join("/");
}

/**
 * @param {string} filePath
 * @returns {boolean}
 */
function isSourceFile(filePath) {
  return SOURCE_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

/**
 * @param {string} dir
 * @param {CodeFile[]} result
 * @returns {CodeFile[]}
 */
function collectFromDir(dir, result = []) {
  if (!fs.existsSync(dir)) {
    return result;
  }

  const entries = fs.readdirSync(dir, {
    withFileTypes: true
  });

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);

    if (entry.isDirectory()) {
      if (!EXCLUDED_DIRS.has(entry.name)) {
        collectFromDir(fullPath, result);
      }

      continue;
    }

    if (entry.isFile() && isSourceFile(fullPath)) {
      result.push({
        absolutePath: fullPath,
        relativePath: toProjectPath(fullPath)
      });
    }
  }

  return result;
}

/**
 * @returns {CodeFile[]}
 */
function collectFiles() {
  const files = [];

  for (const file of ROOT_FILES) {
    const absolutePath = path.join(PROJECT_ROOT, file);

    if (fs.existsSync(absolutePath) && isSourceFile(absolutePath)) {
      files.push({
        absolutePath,
        relativePath: toProjectPath(absolutePath)
      });
    }
  }

  for (const dir of INCLUDE_DIRS) {
    collectFromDir(path.join(PROJECT_ROOT, dir), files);
  }

  return files.sort((first, second) =>
    first.relativePath.localeCompare(second.relativePath)
  );
}

/**
 * @param {CodeFile[]} files
 * @returns {string}
 */
function formatTree(files) {
  return files
    .map(file => `- ${file.relativePath}`)
    .join("\n");
}

export async function analyzeCodebase() {
  const files = collectFiles();
  const sections = [];
  const includedFiles = [];
  const truncatedFiles = [];
  const sources = files.map(file => ({
    ...file,
    rawCode: fs.readFileSync(file.absolutePath, "utf8"),
    budget: 0,
    // Тесты тоже видны, но основной бюджет отдаём работающему приложению.
    weight: /^(?:index\.js|src\/(?:agent|telegram|web|memory|projects|database|routerAgent)\.js|src\/tools\/index\.js)$/.test(file.relativePath)
      ? 4 : file.relativePath.startsWith("test/") ? 0.5 : 1
  }));
  let remainingChars = MAX_TOTAL_CHARS;
  let pending = sources.filter(file => file.rawCode.length > 0);

  // Распределяем бюджет между всеми файлами. Алфавитный порядок больше не
  // позволяет README и первым src-файлам вытеснить инструменты и веб-слой.
  while (remainingChars > 0 && pending.length) {
    const totalWeight = pending.reduce((sum, file) => sum + file.weight, 0);
    const available = remainingChars;
    for (const file of pending) {
      const extra = Math.min(
        Math.max(1, Math.floor(available * file.weight / totalWeight)),
        Math.min(MAX_FILE_CHARS, file.rawCode.length) - file.budget,
        remainingChars
      );
      file.budget += extra;
      remainingChars -= extra;
    }
    pending = pending.filter(file => file.budget < Math.min(MAX_FILE_CHARS, file.rawCode.length));
  }

  for (const file of sources) {
    if (!file.budget && file.rawCode.length) {
      truncatedFiles.push(`${file.relativePath} (not included: total limit)`);
      continue;
    }
    let code = file.rawCode;
    if (file.rawCode.length > file.budget) {
      truncatedFiles.push(`${file.relativePath} (excerpts: ${file.budget}/${file.rawCode.length} chars)`);
      // Берём фрагменты из начала, середины и конца, а не только шапку файла.
      const excerpts = [];
      let used = 0;
      const count = Math.min(4, file.budget);
      for (let index = 0; index < count; index++) {
        const size = Math.floor((file.budget - used) / (count - index));
        const offset = count === 1 ? 0 : Math.floor(index * (file.rawCode.length - size) / (count - 1));
        const nextLine = file.rawCode.indexOf("\n", offset) + 1;
        const start = index > 0 && index < count - 1 && nextLine > offset &&
          nextLine - offset < size / 4 && nextLine + size <= file.rawCode.length ? nextLine : offset;
        const end = start + size;
        excerpts.push(`[EXCERPT chars ${start + 1}-${Math.min(end, file.rawCode.length)}]\n${file.rawCode.slice(start, end)}`);
        used += size;
      }
      code = excerpts.join("\n\n[OMITTED CODE]\n\n");
    }
    sections.push(`FILE: ${file.relativePath}\n\n${code}\n\n========================`);
    includedFiles.push(file.relativePath);
  }

  return `CODEBASE SNAPSHOT
Root: ${PROJECT_ROOT}
Files found: ${files.length}
Files included: ${includedFiles.length}
Limits: ${MAX_FILE_CHARS} chars per file, ${MAX_TOTAL_CHARS} chars total
Truncated: ${truncatedFiles.length ? truncatedFiles.join(", ") : "no"}
Coverage: files marked as excerpts are incomplete. Missing code is not evidence that a function or check does not exist. Do not claim a full audit from excerpts.

FILE TREE:
${formatTree(files)}

SOURCE FILES:
${sections.join("\n\n")}`;
}

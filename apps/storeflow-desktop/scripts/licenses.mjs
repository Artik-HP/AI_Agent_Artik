import fs from "node:fs";
import path from "node:path";
const lock = JSON.parse(fs.readFileSync("package-lock.json", "utf8"));
const entries = new Map();
for (const [directory, entry] of Object.entries(lock.packages)) {
  if (!directory || entry.dev || !directory.includes("node_modules")) continue;
  const file = path.join(directory, "package.json");
  if (!fs.existsSync(file)) continue;
  const pkg = JSON.parse(fs.readFileSync(file, "utf8"));
  const key = pkg.name + "@" + pkg.version;
  if (entries.has(key)) continue;
  const candidates = fs
    .readdirSync(directory)
    .filter((f) => /^licen[cs]e(?:[.-]|$)|^copying$/i.test(f));
  const notices = candidates
    .filter((f) => fs.statSync(path.join(directory, f)).isFile())
    .map((f) => fs.readFileSync(path.join(directory, f), "utf8"))
    .join("\n");
  entries.set(key, {
    name: pkg.name,
    version: pkg.version,
    license:
      typeof pkg.license === "string"
        ? pkg.license
        : JSON.stringify(pkg.license),
    notices,
  });
}
const sorted = Array.from(entries.values()).sort((a, b) =>
  a.name.localeCompare(b.name),
);
fs.writeFileSync(
  "docs/THIRD_PARTY_LICENSES.md",
  `# Сторонние компоненты\n\nПолучено из установленного package-lock.json и package.json пакетов.\nПриложение принадлежит владельцу проекта; license UNLICENSED запрещает несанкционированную публикацию исходников.\nExcelJS, React, Zod, Vite, TypeScript, Vitest, Electron — MIT; Lucide — ISC.\nSQLite — public domain. Для JSZip (MIT OR GPL-3.0-or-later) используется вариант MIT.\nElectron включает Chromium и Node.js; их уведомления находятся в LICENSE и LICENSES.chromium.html дистрибутива.\nПолные доступные тексты лицензий runtime-библиотек сохранены в THIRD_PARTY_NOTICES.txt и упакованы в приложение.\nИнструменты разработки: electron-builder MIT, Playwright Apache-2.0, ESLint MIT, Prettier MIT.\n\n| Компонент | Версия | Лицензия по пакету |\n| --- | --- | --- |\n` +
    sorted
      .map((p) => `| ${p.name} | ${p.version} | ${p.license ?? "Не указана"} |`)
      .join("\n") +
    "\n",
);
fs.writeFileSync(
  "docs/THIRD_PARTY_NOTICES.txt",
  sorted
    .map(
      (p) =>
        `===== ${p.name}@${p.version} (${p.license}) =====\n${p.notices || "See the LICENSE file shipped in this package."}`,
    )
    .join("\n\n"),
);
console.log("Runtime components: " + sorted.length);
if (sorted.some((p) => !p.license)) throw new Error("Missing license metadata");

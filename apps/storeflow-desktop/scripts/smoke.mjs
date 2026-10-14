import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
const exe = process.argv[2];
if (!exe) throw new Error("Укажите полный путь к EXE");
const before = new Set(
  fs.readdirSync(os.tmpdir()).filter((s) => s.startsWith("storeflow-smoke-")),
);
const runId = randomUUID();
const env = { ...process.env, STOREFLOW_SMOKE_RUN_ID: runId };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(exe, ["--smoke"], {
  env,
  windowsHide: true,
  stdio: "pipe",
});
let output = "";
child.stdout.on("data", (d) => (output += d));
child.stderr.on("data", (d) => (output += d));
const code = await new Promise((resolve, reject) => {
  child.on("error", reject);
  child.on("exit", resolve);
});
if (code !== 0) throw new Error("EXE exit " + code + " " + output);
let result;
for (let i = 0; i < 100; i++) {
  const dirs = fs
    .readdirSync(os.tmpdir())
    .filter((s) => s.startsWith("storeflow-smoke-") && !before.has(s));
  for (const dir of dirs) {
    const file = path.join(os.tmpdir(), dir, "smoke.json");
    if (fs.existsSync(file)) {
      const candidate = JSON.parse(fs.readFileSync(file, "utf8"));
      if (candidate.runId === runId) result = candidate;
    }
  }
  if (result) break;
  await new Promise((resolve) => setTimeout(resolve, 200));
}
if (!result?.ok) throw new Error("Нет подтверждения запуска: " + output);
console.log(JSON.stringify({ exe, ...result }, null, 2));
fs.mkdirSync("docs/screenshots", { recursive: true });
fs.copyFileSync(
  result.screenshot,
  "docs/screenshots/packaged-" +
    (path.basename(exe).includes("Portable") ? "portable" : "installed") +
    ".png",
);

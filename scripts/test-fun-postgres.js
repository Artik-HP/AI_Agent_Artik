import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawn, execFile } from "node:child_process";
import { promisify } from "node:util";
import { randomBytes } from "node:crypto";
import { Pool } from "pg";

const root = fs.mkdtempSync(path.join(os.tmpdir(), "artik-fun-pg-"));
const listener = net.createServer();
await new Promise((resolve, reject) => { listener.once("error", reject); listener.listen(0, "127.0.0.1", resolve); });
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
const password = randomBytes(16).toString("hex");
const execute = promisify(execFile);
const platform = process.platform === "win32" ? "windows" : process.platform;
const binaries = await import(`@embedded-postgres/${platform}-${process.arch}`);
// Windows initdb не понимает путь к своим библиотекам в кириллице при UTF8.
const native = path.dirname(path.dirname(binaries.initdb));
const copied = path.join(root, "native");
fs.cpSync(native, copied, { recursive: true });
const binary = name => path.join(copied, "bin", `${name}${process.platform === "win32" ? ".exe" : ""}`);
const data = path.join(root, "db");
const pwfile = path.join(root, "password");
fs.writeFileSync(pwfile, password, { mode: 0o600 });
let server;
try {
  await execute(binary("initdb"), ["-D", data, "-U", "postgres", "--auth=scram-sha-256", `--pwfile=${pwfile}`, "--locale=C", "--encoding=UTF8"], { cwd: root, windowsHide: true });
  server = spawn(binary("postgres"), ["-D", data, "-h", "127.0.0.1", "-p", String(port)], { cwd: root, windowsHide: true, stdio: ["ignore", "ignore", "pipe"] });
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Таймаут старта PostgreSQL")), 20000);
    server.once("error", error => { clearTimeout(timer); reject(error); });
    server.once("exit", code => { clearTimeout(timer); reject(new Error(`PostgreSQL завершился: ${code}`)); });
    server.stderr.on("data", chunk => { if (chunk.toString().includes("ready to accept connections")) { clearTimeout(timer); resolve(); } });
  });
  const admin = new Pool({ host: "127.0.0.1", port, user: "postgres", password, database: "postgres" });
  try { await admin.query("CREATE DATABASE fun_test"); } finally { await admin.end(); }
  const child = spawn(process.execPath, ["--test", "test/fun-postgres.test.js"], {
    stdio: "inherit", windowsHide: true,
    env: { ...process.env, DATABASE_URL: "", TELEGRAM_BOT_TOKEN: "", OPENROUTER_API_KEY: "", FUN_TEST_DATABASE_URL: `postgresql://postgres:${password}@127.0.0.1:${port}/fun_test` }
  });
  process.exitCode = await new Promise((resolve, reject) => { child.once("error", reject); child.once("exit", code => resolve(code ?? 1)); });
} catch (error) {
  console.error("Изолированный PostgreSQL не запущен:", error.message);
  process.exitCode = 1;
} finally {
  if (server) await execute(binary("pg_ctl"), ["-D", data, "-m", "fast", "-w", "stop"], { cwd: root, windowsHide: true });
  // Удаление разрешено только внутри собственного каталога временного кластера.
  if (path.dirname(root) === os.tmpdir() && path.basename(root).startsWith("artik-fun-pg-")) fs.rmSync(root, { recursive: true, force: true });
}

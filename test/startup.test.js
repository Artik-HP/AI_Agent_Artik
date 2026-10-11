import "./setup.js";
import assert from "node:assert/strict";
import net from "node:net";
import test from "node:test";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("../index.js", import.meta.url));

async function launch(args, input) {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await new Promise(resolve => probe.once("listening", resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [entry, ...args], { cwd: process.cwd(), env: { ...process.env, PORT: String(port) }, windowsHide: true });
    let output = "";
    child.stdout.on("data", data => { output += data; });
    child.stderr.on("data", data => { output += data; });
    const timeout = setTimeout(() => { child.kill(); reject(new Error("Процесс не завершился за 10 секунд")); }, 10000);
    child.on("error", error => { clearTimeout(timeout); reject(error); });
    child.on("exit", code => { clearTimeout(timeout); resolve({ code, output }); });
    child.stdin.end(input);
  });
}

test("CLI executes piped commands and closes its HTTP server on exit", async () => {
  const result = await launch([], "calc 2+2\nexit\n");
  assert.equal(result.code, 0, result.output);
  assert.match(result.output, /Агент: 4/);
});

test("missing Telegram token causes a failed exit without a lingering healthy server", async () => {
  const result = await launch(["--telegram"], "");
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /TELEGRAM_BOT_TOKEN не найден/);
});

test("closed stdin in a process manager keeps the web server available", async t => {
  const probe = net.createServer().listen(0, "127.0.0.1");
  await new Promise(resolve => probe.once("listening", resolve));
  const port = probe.address().port;
  await new Promise(resolve => probe.close(resolve));
  const child = spawn(process.execPath, [entry], { cwd: process.cwd(), env: { ...process.env, PORT: String(port) }, windowsHide: true });
  t.after(() => child.kill());
  child.stdin.end();
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error("Веб-сервер не запустился")), 10000);
    child.on("exit", () => { clearTimeout(timeout); reject(new Error("Веб-сервер завершился вместе со stdin")); });
    child.stdout.on("data", data => {
      if (String(data).includes("Веб-интерфейс")) { clearTimeout(timeout); resolve(); }
    });
  });
  await new Promise(resolve => setTimeout(resolve, 100));
  assert.equal(child.exitCode, null);
  const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200);
});

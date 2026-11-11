import "./setup.js";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import xlsx from "xlsx";

process.env.DATA_DIR = path.resolve("storage");
process.env.WEB_APP_PASSWORD = "test-password";
process.env.WEB_APP_USERNAME = "test-user";
const { createWebApp } = await import("../src/web.js");
const { discoverChatFiles } = await import("../src/tools/excel/shared.js");

test("browser login protects the app and rejects forged sessions", async t => {
  const server = createWebApp().listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = (pathname, options) => fetch(base + pathname, { redirect: "manual", ...options });
  const login = (password, headers) => request("/login", {
    method: "POST",
    headers,
    body: new URLSearchParams({ username: "test-user", password })
  });

  const redirect = await request("/", { headers: { Accept: "text/html" } });
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get("location"), "/login");
  const form = await request("/login");
  assert.equal(form.headers.get("cache-control"), "no-store");
  assert.match(await form.text(), /<form method="post" action="\/login">/);
  assert.equal((await request("/api/quick-actions")).status, 401);
  assert.equal((await request("/files/example.xlsx")).status, 401);

  const denied = await login("wrong");
  assert.equal(denied.status, 401);
  assert.equal(denied.headers.get("set-cookie"), null);
  const accepted = await login("test-password", { "X-Forwarded-Proto": "https" });
  assert.equal(accepted.status, 303);
  assert.equal(accepted.headers.get("location"), "/");
  const authCookie = accepted.headers.get("set-cookie");
  assert.match(authCookie, /^artik_auth=/);
  assert.match(authCookie, /; HttpOnly\b/);
  assert.match(authCookie, /; Secure\b/);
  assert.match(authCookie, /; SameSite=Lax\b/);
  const cookie = authCookie.split(";")[0];
  assert.equal((await request("/", { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await request("/api/quick-actions", { headers: { Cookie: cookie } })).status, 200);
  const forged = cookie.replace(/\d+\./, `${Math.floor(Date.now() / 1000) + 60}.`);
  assert.equal((await request("/api/quick-actions", { headers: { Cookie: forged } })).status, 401);

  for (let attempt = 0; attempt < 10; attempt += 1) {
    assert.equal((await login("wrong")).status, 401);
  }
  const limited = await login("wrong");
  assert.equal(limited.status, 429);
  assert.ok(Number(limited.headers.get("retry-after")) > 0);
});

test("HTTP upload chat reports images and session isolation work on a separate DATA_DIR", async t => {
  const server = createWebApp().listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = `Basic ${Buffer.from("test-user:test-password").toString("base64")}`;
  const request = (url, body, cookie = "") => fetch(base + url, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: auth, "Content-Type": "application/json", Cookie: cookie },
    body: body === undefined ? undefined : JSON.stringify(body)
  });
  assert.equal((await fetch(base + "/health")).status, 200);
  assert.equal((await fetch(base + "/")).status, 401);
  assert.equal((await request("/")).status, 200);
  assert.ok((await (await request("/api/quick-actions")).json()).actions.length > 10);
  const actions = (await (await request("/api/quick-actions")).json()).actions.filter(action => action.id.startsWith("table_"));
  assert.equal(actions.length, 23);
  assert.ok(actions.every(action => action.description && action.demo && action.example && action.hint));
  const upload = await request("/api/upload", {
    filename: "товары.csv", contentBase64: Buffer.from("Артикул,Название,Остаток,Цена\nA1,pjur test,5,12\nA2,other,0,4\n").toString("base64")
  });
  assert.equal(upload.status, 200);
  const cookie = upload.headers.get("set-cookie").split(";")[0];
  const owner = `web:${cookie.split("=")[1]}`;
  const uploaded = discoverChatFiles(owner);
  assert.equal(uploaded.length, 1);
  assert.ok(fs.existsSync(path.join(process.env.DATA_DIR, uploaded[0])));
  assert.deepEqual(discoverChatFiles("web:stranger"), []);
  assert.deepEqual(discoverChatFiles("telegram-stranger"), []);
  const analytics = await (await request("/api/chat", { message: "/excel аналитика" }, cookie)).json();
  assert.match(analytics.reply, /Строк: 2/);
  const calculated = await (await request("/api/chat", { message: '/excel расчёт name="Стоимость" left="Остаток" op="*" right="Цена"' }, cookie)).json();
  assert.ok(calculated.file, JSON.stringify(calculated));
  assert.match(calculated.reply, /План:/);
  const calculatedBook = xlsx.read(Buffer.from(await (await request(calculated.file.url)).arrayBuffer()), { type: "buffer" });
  assert.equal(xlsx.utils.sheet_to_json(calculatedBook.Sheets[calculatedBook.SheetNames[0]])[0].Стоимость, 60);
  const csv = await (await request("/api/chat", { message: '/excel экспорт format=csv delimiter=";"' }, cookie)).json();
  assert.ok(csv.file.name.endsWith(".csv"), JSON.stringify(csv));
  const csvDownload = await request(csv.file.url);
  assert.equal(csvDownload.status, 200);
  assert.match(await csvDownload.text(), /Артикул;Название;Остаток;Цена/);
  const filtered = await (await request("/api/chat", { message: "оставь только pjur" }, cookie)).json();
  assert.ok(filtered.file, JSON.stringify(filtered));
  const download = await request(filtered.file.url);
  assert.equal(download.status, 200);
  const workbook = xlsx.read(Buffer.from(await download.arrayBuffer()), { type: "buffer" });
  assert.ok(workbook.SheetNames.length);
  const second = await (await request("/api/chat", { message: "оставь только pjur" }, cookie)).json();
  assert.notEqual(second.file.url, filtered.file.url);
  assert.equal((await request("/api/upload", { filename: "bad.csv", contentBase64: "%%%bad%%%" })).status, 400);
  assert.equal((await request("/api/upload", { filename: "bad.exe", contentBase64: "YWJj" })).status, 400);
  assert.equal((await request("/api/chat", { message: "" })).status, 400);
  const malformed = await fetch(base + "/api/chat", { method: "POST", headers: { Authorization: auth, "Content-Type": "application/json" }, body: "{" });
  assert.equal(malformed.status, 400);
  assert.match((await malformed.json()).error, /JSON/);
  const injected = await request("/api/chat", { message: "/whoami" }, "artik_sid=evil");
  assert.ok(injected.headers.get("set-cookie"));
  process.env.OPENROUTER_API_KEY = "test";
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, options) => String(url).startsWith("https://openrouter.ai/")
    ? { ok: true, json: async () => ({ choices: [{ message: { images: [{ image_url: { url: "data:image/png;base64,aW1hZ2U=" } }] } }] }) }
    : realFetch(url, options));
  const image = await (await request("/api/chat", { message: "/draw кот" }, cookie)).json();
  assert.ok(image.image);
  assert.equal(await (await request(image.image.url)).text(), "image");
  const stranger = await (await request("/api/chat", { message: "/editimage снег" })).json();
  assert.match(stranger.reply, /Сначала нарисуй/);
});

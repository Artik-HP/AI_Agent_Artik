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
  assert.equal(actions.length, 25);
  assert.ok(actions.every(action => action.description && action.demo && action.example && action.hint));
  const upload = await request("/api/upload", {
    filename: `товары ${"ё".repeat(130)}.csv`, contentBase64: Buffer.from("Артикул,Название,Остаток,Цена\nA1,pjur test,5,12\nA2,other,0,4\n").toString("base64")
  });
  assert.equal(upload.status, 200);
  const cookie = upload.headers.get("set-cookie").split(";")[0];
  const owner = `web:${cookie.split("=")[1]}`;
  const uploaded = discoverChatFiles(owner);
  assert.equal(uploaded.length, 1);
  assert.match(uploaded[0], /товары .+\.csv$/);
  assert.ok(Buffer.byteLength(path.basename(uploaded[0])) <= 255);
  assert.ok(fs.existsSync(path.join(process.env.DATA_DIR, uploaded[0])));
  assert.deepEqual(discoverChatFiles("web:stranger"), []);
  assert.deepEqual(discoverChatFiles("telegram-stranger"), []);
  const listed = await (await request("/api/chat", { message: "/files" }, cookie)).json();
  assert.ok(listed.reply.includes(uploaded[0]));
  const noUploads = await (await request("/api/chat", { message: "/files" })).json();
  assert.match(noUploads.reply, /нет загруженных таблиц/);
  assert.ok(!noUploads.reply.includes(uploaded[0]));
  const headers = await (await request("/api/chat", { message: `/excel колонки "${uploaded[0]}"` }, cookie)).json();
  assert.match(headers.reply, /Колонок: 4[^]*4\. "Цена"/);
  assert.equal(headers.file, undefined);
  const previewAction = (await (await request("/api/quick-actions")).json()).actions.find(action => action.id === "preview");
  assert.equal(previewAction.phrase, "/excel просмотр");
  const preview = await (await request("/api/chat", { message: `${previewAction.phrase} rows=1` }, cookie)).json();
  assert.match(preview.reply, /Показано первых непустых строк: 1 из 2\.[^]*"Артикул": "A1"[^]*"Остаток": "5"/);
  assert.equal(preview.file, undefined);
  const nextCommand = preview.reply.split("\n").find(line => line.startsWith("/excel просмотр "));
  const nextPage = await (await request("/api/chat", { message: nextCommand }, cookie)).json();
  assert.match(nextPage.reply, /Показаны непустые строки: 2–2 из 2\.[^]*2\. "Артикул": "A2"[^]*"Остаток": "0"/);
  assert.equal(nextPage.file, undefined);
  assert.ok(!nextPage.reply.includes("Следующая страница:"));
  const profileAction = actions.find(action => action.id === "table_profile");
  const profile = await (await request("/api/chat", { message: profileAction.example }, cookie)).json();
  assert.match(profile.reply, /"Остаток" — заполнено: 2, пусто: 0, разных: 2/);
  assert.equal(profile.file, undefined);
  assert.ok(actions.some(action => action.id === "table_keyCheck"));
  const keyCheck = await (await request("/api/chat", { message: '/excel проверить ключ columns="Остаток,Артикул"' }, cookie)).json();
  assert.match(keyCheck.reply, /Ключ заполнен и уникален/);
  const previewStranger = await (await request("/api/chat", { message: "/excel просмотр" })).json();
  assert.match(previewStranger.reply, /Сначала загрузи/);
  assert.ok(!previewStranger.reply.includes(uploaded[0]));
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
  process.env.MODEL_DEFAULT = "test";
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (!String(url).startsWith("https://openrouter.ai/")) return realFetch(url, options);
    const { messages, modalities } = JSON.parse(options.body);
    if (modalities) {
      return { ok: true, json: async () => ({ choices: [{ message: { images: [{ image_url: { url: "data:image/png;base64,aW1hZ2U=" } }] } }] }) };
    }
    assert.match(messages[0].content, /Ты AI_Agent_Artik[^]*наставник по JavaScript/);
    assert.ok(!messages[0].content.includes(uploaded[0]));
    assert.deepEqual(JSON.parse(messages.at(-1).content), {
      request: "Как устроен event loop?",
      memory: [`Excel файл загружен: ${uploaded[0]}`]
    });
    return { ok: true, json: async () => ({ choices: [{ message: { content: "Ответ наставника" } }] }) };
  });
  const coded = await (await request("/api/chat", { message: "/coder Как устроен event loop?" }, cookie)).json();
  assert.equal(coded.reply, "Ответ наставника");
  const image = await (await request("/api/chat", { message: "/draw кот" }, cookie)).json();
  assert.ok(image.image);
  assert.equal(await (await request(image.image.url)).text(), "image");
  const stranger = await (await request("/api/chat", { message: "/editimage снег" })).json();
  assert.match(stranger.reply, /Сначала нарисуй/);
});

test("web catalog exposes transfer presets and the browser session can download a calculated plan", async t => {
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
  const catalog = await (await request("/api/quick-actions")).json();
  const moves = catalog.actions.filter(action => action.id.startsWith("move_") && action.id !== "move_draft");
  assert.equal(moves.length, 27);
  assert.equal(catalog.actions.filter(action => action.id.startsWith("plan_")).length, 15);
  assert.ok(moves.every(action => action.description && action.demo && action.example && action.hint));
  const upload = await request("/api/upload", {
    filename: "остатки.csv",
    contentBase64: Buffer.from("Артикул,Магазин,Остаток\n0001,Т1,15\n0001,Т2,2\n").toString("base64")
  });
  assert.equal(upload.status, 200);
  const cookie = upload.headers.get("set-cookie").split(";")[0];
  const result = await (await request("/api/chat", { message: '/excel перенос дефицита from=Т1 to=Т2 target=6 details=yes' }, cookie)).json();
  assert.ok(result.file, JSON.stringify(result));
  const downloaded = await request(result.file.url, undefined, cookie);
  assert.equal(downloaded.status, 200);
  const book = xlsx.read(Buffer.from(await downloaded.arrayBuffer()));
  const [row] = xlsx.utils.sheet_to_json(book.Sheets[book.SheetNames[0]]);
  assert.deepEqual([row.Артикул, row.Количество, row["Остаток получателя после"]], ["0001", 4, 6]);

  process.env.OPENROUTER_API_KEY = "test";
  process.env.MODEL_EXCEL = "test";
  t.after(() => { delete process.env.OPENROUTER_API_KEY; delete process.env.MODEL_EXCEL; });
  const realFetch = globalThis.fetch;
  let plan = { error: "До какого остатка пополнить Т2?" };
  const model = t.mock.method(globalThis, "fetch", async (url, options) => {
    if (!String(url).startsWith("https://openrouter.ai/")) return realFetch(url, options);
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(plan) } }] }) };
  });
  const exportsDir = path.join(process.env.DATA_DIR, "exports");
  const before = fs.readdirSync(exportsDir).length;
  const describe = async message => (await request("/api/chat", { message }, cookie)).json();
  const question = await describe("Перенеси из Т1 в Т2 товар, оставь резерв 2 штуки.");
  assert.equal(question.clarifyDraft, true);
  assert.match(question.reply, /До какого остатка/);
  plan = { steps: [{ op: "transfer", from: "Т1", to: "Т2", target: 6, reserve: 2 }] };
  const draft = await describe("/excel план переноса Перенеси из Т1 в Т2 товар, оставь резерв 2 штуки. Пополни Т2 до 6.");
  assert.match(draft.draftCommand, /^\/excel цепочка /);
  assert.equal(draft.file, undefined);
  assert.equal(fs.readdirSync(exportsDir).length, before);
  const executed = await describe(draft.draftCommand);
  assert.ok(executed.file);
  assert.equal(fs.readdirSync(exportsDir).length, before + 1);
  assert.equal(model.mock.calls.filter(call => String(call.arguments[0]).startsWith("https://openrouter.ai/")).length, 2);
});

test("web chat reports an edit replacement failure and a retry through the same session", async t => {
  const server = createWebApp().listen(0, "127.0.0.1");
  await new Promise(resolve => server.once("listening", resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  const auth = `Basic ${Buffer.from("test-user:test-password").toString("base64")}`;
  const request = (url, body, cookie = "") => fetch(base + url, {
    method: "POST", headers: { Authorization: auth, "Content-Type": "application/json", Cookie: cookie }, body: JSON.stringify(body)
  });
  const upload = await request("/api/upload", { filename: "остатки.csv", contentBase64: Buffer.from("Артикул,Цена\nA1,12\n").toString("base64") });
  assert.equal(upload.status, 200);
  const cookie = upload.headers.get("set-cookie").split(";")[0];
  const file = discoverChatFiles(`web:${cookie.split("=")[1]}`)[0];
  const full = path.resolve(process.env.DATA_DIR, file), before = fs.readFileSync(full);
  process.env.OPENROUTER_API_KEY = "test";
  process.env.MODEL_DEFAULT = "test";
  const realFetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (!String(url).startsWith("https://openrouter.ai/")) return realFetch(url, options);
    return { ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify({
      edits: [{ file, matchColumn: "Артикул", matchValue: "A1", setColumn: "Цена", setValue: 0 }]
    }) } }] }) };
  });
  const rename = t.mock.method(fs, "renameSync", () => { throw new Error("synthetic EBUSY"); });
  const failed = await request("/api/chat", { message: `/excel поменяй цену A1 на 0 в "${file}"` }, cookie);
  assert.equal(failed.status, 200);
  const reply = (await failed.json()).reply;
  assert.match(reply, /Пропущено:[^]*synthetic EBUSY[^]*Бэкап:/);
  assert.ok(!reply.includes("Изменено:"));
  assert.deepEqual(fs.readFileSync(full), before);
  rename.mock.restore();
  const completed = await request("/api/chat", { message: `/excel поменяй цену A1 на 0 в "${file}"` }, cookie);
  assert.equal(completed.status, 200);
  assert.match((await completed.json()).reply, /Изменено:[^]*Цена="0"/);
  assert.match(fs.readFileSync(full, "utf8"), /A1,0/);
});

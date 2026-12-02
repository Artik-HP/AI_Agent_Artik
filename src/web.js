import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import express from "express";

import Agent from "./agent.js";
import { hasDescribedTransfer } from "./tools/excel/excelTool.js";
import * as memory from "./memory.js";
import { CRITERIA_PRESETS, EXCEL_ACTIONS } from "./telegram.js";
import { sanitizeFileName } from "./utils/fileNames.js";
import { logError } from "./utils/logger.js";
import { getDocumentReply, getImageReply } from "./utils/replyFiles.js";
import { dataPath, dataRoot } from "./utils/dataDir.js";

const SESSION_COOKIE = "artik_sid";
const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 30;
const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;
const WEB_APP_URL = String(process.env.WEB_APP_URL || "").trim().replace(/\/+$/, "");
const WEB_APP_USERNAME = String(process.env.WEB_APP_USERNAME || "artik");
const WEB_APP_PASSWORD = String(process.env.WEB_APP_PASSWORD || "");
const EXPORTS_DIR = dataPath("exports");
const UPLOAD_ROOT = dataPath("data", "web");
const PUBLIC_DIR = path.resolve(process.cwd(), "public");
const SPREADSHEET_EXTENSIONS = new Set([".csv", ".xls", ".xlsx"]);
const AUTH_COOKIE = "artik_auth";
const AUTH_TTL_SECONDS = 7 * 24 * 60 * 60;
const AUTH_SIGNING_KEY = crypto.randomBytes(32);
const LOGIN_LIMIT = 10;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const MAX_LOGIN_CLIENTS = 1024;

function loginPage(failed = false) {
  return `<!doctype html>
<html lang="ru">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Вход · AI Agent Artik</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 20px; background: #0b1020; color: #eef2ff; font: 16px system-ui, sans-serif; }
    main { width: min(100%, 390px); padding: 28px; border: 1px solid #334155; border-radius: 20px; background: #172033; }
    h1 { margin: 0 0 24px; font-size: 26px; }
    label { display: block; margin: 16px 0 6px; }
    input, button { width: 100%; border-radius: 10px; padding: 12px; font: inherit; }
    input { border: 1px solid #64748b; background: #0b1020; color: #eef2ff; }
    button { margin-top: 24px; border: 0; background: #67e8f9; color: #08202c; font-weight: 600; cursor: pointer; }
    :focus-visible { outline: 2px solid #67e8f9; outline-offset: 2px; }
    [role="alert"] { color: #fca5a5; }
  </style>
</head>
<body><main>
  <h1>Вход в AI Agent Artik</h1>
  ${failed ? '<p role="alert">Неверный логин или пароль.</p>' : ""}
  <form method="post" action="/login">
    <label for="username">Логин</label>
    <input id="username" name="username" autocomplete="username" required>
    <label for="password">Пароль</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required>
    <button type="submit">Войти</button>
  </form>
</main></body>
</html>`;
}

function credentialsMatch(username, password) {
  if (username !== WEB_APP_USERNAME || typeof password !== "string") return false;

  const expected = Buffer.from(WEB_APP_PASSWORD);
  const actual = Buffer.from(password);
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

function signAuthToken(token) {
  return crypto.createHmac("sha256", AUTH_SIGNING_KEY).update(token).digest();
}

function hasAuthCookie(req) {
  const cookie = String(req.headers.cookie || "");
  const match = cookie.match(/(?:^|;\s*)artik_auth=(\d+\.[a-f0-9]{32})\.([a-f0-9]{64})(?:;|$)/);
  if (!match || Number(match[1].split(".")[0]) <= Math.floor(Date.now() / 1000)) return false;

  return crypto.timingSafeEqual(Buffer.from(match[2], "hex"), signAuthToken(match[1]));
}

/**
 * Одна сессия браузера — один Agent, как в Telegram один чат — один Agent.
 * Префикс "web:" не даёт id сессии случайно совпасть с Telegram chat_id.
 * @type {Map<string, Agent>}
 */
const sessions = new Map();

/**
 * @param {string} sessionId
 * @returns {string}
 */
function toChatId(sessionId) {
  return `web:${sessionId}`;
}

/**
 * @param {string} sessionId
 * @returns {Agent}
 */
function getSessionAgent(sessionId) {
  if (!sessions.has(sessionId)) {
    sessions.set(sessionId, new Agent(toChatId(sessionId)));
  }

  return /** @type {Agent} */ (sessions.get(sessionId));
}

/**
 * @param {import("express").Request} req
 * @returns {string|null}
 */
function readSessionCookie(req) {
  const header = String(req.headers.cookie || "");
  const match = header.match(/(?:^|;\s*)artik_sid=([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})(?:;|$)/i);

  return match ? match[1] : null;
}

/**
 * Достаёт id сессии из cookie или заводит новую — так же, как Telegram
 * получает chatId из апдейта: один раз на первое сообщение.
 * @param {import("express").Request} req
 * @param {import("express").Response} res
 * @returns {string}
 */
function ensureSession(req, res) {
  const existing = readSessionCookie(req);

  if (existing) {
    return existing;
  }

  const sessionId = crypto.randomUUID();

  res.setHeader(
    "Set-Cookie",
    `${SESSION_COOKIE}=${sessionId}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${SESSION_MAX_AGE_SECONDS}`
  );

  return sessionId;
}

/**
 * Превращает текстовый ответ агента в JSON для фронтенда: те же
 * сентинел-строки ("Excel-файл:", "Картинка-файл:"), что понимает Telegram,
 * тут становятся ссылкой на скачивание вместо файла в чат.
 * @param {string} answer
 * @returns {{reply: string, file?: {name: string, url: string}, image?: {url: string}}}
 */
function formatAnswer(answer, message) {
  const text = String(answer);
  if (/^(?:\/excel\s+)?план переноса(?:\s|$)/i.test(message) || hasDescribedTransfer(message)) {
    const draft = text.match(/\nКоманда для создания файла\n(\/excel цепочка [^\r\n]+)$/);
    if (draft && text.startsWith("Проверил черновик на загруженных данных.")) {
      return { reply: text.slice(0, draft.index), draftCommand: draft[1] };
    }
    if (text.startsWith("Нужно уточнение. ")) return { reply: text, clarifyDraft: true };
  }
  const document = getDocumentReply(text);

  if (document) {
    return {
      reply: text.replace(/^Excel-файл:[ \t]*.+\.(?:xlsx|csv)\s*$/m, "Excel/CSV-файл готов к скачиванию."),
      file: {
        name: document.fileName,
        url: `/files/${encodeURIComponent(document.fileName)}`
      }
    };
  }

  const image = getImageReply(text);

  if (image) {
    const fileName = path.basename(image.filePath);

    return {
      reply: image.caption,
      image: {
        url: `/files/${encodeURIComponent(fileName)}`
      }
    };
  }

  return { reply: text };
}

/**
 * @returns {import("express").Express}
 */
export function createWebApp() {
  const app = express();

  app.disable("x-powered-by");
  app.set("trust proxy", "loopback");

  app.use((req, res, next) => {
    if (req.path === "/health") {
      next();
      return;
    }

    if (WEB_APP_URL.startsWith("https://")) {
      const forwardedProtocol = String(req.headers["x-forwarded-proto"] || "")
        .split(",")[0]
        .trim();
      const protocol = forwardedProtocol || req.protocol;

      if (protocol !== "https") {
        res.redirect(308, `${WEB_APP_URL}${req.originalUrl}`);
        return;
      }
    }

    if (!WEB_APP_PASSWORD) {
      if (process.env.NODE_ENV === "production") {
        res.status(503).type("text/plain").send("Веб-интерфейс не настроен: задай WEB_APP_PASSWORD.");
        return;
      }

      next();
      return;
    }

    if (req.path === "/login" && (req.method === "GET" || req.method === "POST")) {
      res.setHeader("Cache-Control", "no-store");
      next();
      return;
    }

    if (hasAuthCookie(req)) {
      next();
      return;
    }

    const authorization = String(req.headers.authorization || "");
    const match = authorization.match(/^Basic\s+(.+)$/i);
    let suppliedUsername = "";
    let suppliedPassword = "";

    if (match) {
      const credentials = Buffer.from(match[1], "base64").toString("utf8");
      const separatorIndex = credentials.indexOf(":");

      if (separatorIndex >= 0) {
        suppliedUsername = credentials.slice(0, separatorIndex);
        suppliedPassword = credentials.slice(separatorIndex + 1);
      }
    }

    if (credentialsMatch(suppliedUsername, suppliedPassword)) {
      next();
      return;
    }

    if (req.method === "GET" && (req.path === "/" || req.path === "/index.html")) {
      res.vary("Accept");
      if (/(?:^|,)\s*text\/html\b/i.test(req.get("accept") || "")) {
        res.redirect(302, "/login");
        return;
      }
    }

    res.setHeader("WWW-Authenticate", 'Basic realm="AI Agent Artik", charset="UTF-8"');
    res.status(401).type("text/plain").send("Нужен пароль для веб-интерфейса.");
  });

  if (WEB_APP_PASSWORD) {
    const attempts = new Map();
    app.get("/login", (req, res) => res.type("html").send(loginPage()));
    app.post("/login", express.urlencoded({ extended: false, limit: "4kb" }), (req, res) => {
      const now = Date.now();
      for (const [ip, attempt] of attempts) {
        if (attempt.until <= now) attempts.delete(ip);
      }
      const ip = req.ip || req.socket.remoteAddress;
      const attempt = attempts.get(ip);
      if (attempt?.count >= LOGIN_LIMIT) {
        res.setHeader("Retry-After", Math.ceil((attempt.until - now) / 1000));
        res.status(429).type("text/plain").send("Слишком много попыток входа. Попробуй позже.");
        return;
      }

      if (!credentialsMatch(req.body?.username, req.body?.password)) {
        if (attempt) {
          attempt.count += 1;
        } else {
          if (attempts.size >= MAX_LOGIN_CLIENTS) attempts.delete(attempts.keys().next().value);
          attempts.set(ip, { count: 1, until: now + LOGIN_WINDOW_MS });
        }
        res.status(401).type("html").send(loginPage(true));
        return;
      }

      attempts.delete(ip);
      const expires = Math.floor(now / 1000) + AUTH_TTL_SECONDS;
      const token = `${expires}.${crypto.randomBytes(16).toString("hex")}`;
      res.cookie(AUTH_COOKIE, `${token}.${signAuthToken(token).toString("hex")}`, {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production" || req.secure || WEB_APP_URL.startsWith("https://"),
        maxAge: AUTH_TTL_SECONDS * 1000
      });
      res.redirect(303, "/");
    });
  }

  app.use(express.json({ limit: "20mb" }));
  app.use(express.static(PUBLIC_DIR));

  app.get("/health", (req, res) => {
    res.type("text/plain").send("AI Agent Artik Bot is alive 🚀");
  });

  app.get("/api/quick-actions", (req, res) => {
    res.json({
      actions: EXCEL_ACTIONS.map(action => ({
        id: action.id,
        label: action.label,
        phrase: action.phrase || null,
        hint: action.hint || null,
        description: action.description || null,
        demo: action.demo || null,
        example: action.example || null,
        menu: action.menu || null
      })),
      criteria: CRITERIA_PRESETS
    });
  });

  app.post("/api/chat", async (req, res) => {
    const sessionId = ensureSession(req, res);
    const message = String(req.body?.message || "").trim();

    if (!message) {
      res.status(400).json({ error: "Пустое сообщение." });
      return;
    }

    try {
      const agent = getSessionAgent(sessionId);
      const answer = await agent.process(message);

      res.json(formatAnswer(String(answer), message));
    } catch (error) {
      logError("Ошибка веб-чата:", error);
      res.status(500).json({
        error: "Что-то сломалось на сервере. Попробуй ещё раз."
      });
    }
  });

  app.post("/api/upload", async (req, res) => {
    const sessionId = ensureSession(req, res);
    const body = req.body || {};
    const originalName = String(body.filename || "");
    const contentBase64 = String(body.contentBase64 || "");

    if (!SPREADSHEET_EXTENSIONS.has(path.extname(originalName).toLowerCase())) {
      res.status(400).json({
        error: "Принимаю только Excel/CSV: .xlsx, .xls или .csv."
      });
      return;
    }

    let buffer;

    if (!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(contentBase64)) {
      res.status(400).json({ error: "Некорректное содержимое Base64." });
      return;
    }

    try {
      buffer = Buffer.from(contentBase64, "base64");
    } catch {
      res.status(400).json({ error: "Не смог прочитать файл." });
      return;
    }

    if (buffer.length === 0 || buffer.length > MAX_UPLOAD_BYTES) {
      res.status(413).json({ error: "Файл пустой или больше 15 МБ." });
      return;
    }

    try {
      const uploadDir = path.join(UPLOAD_ROOT, sessionId);

      fs.mkdirSync(uploadDir, { recursive: true });

      const fileName = `${Date.now()}-${crypto.randomUUID()}-${sanitizeFileName(originalName)}`;
      const filePath = path.join(uploadDir, fileName);

      fs.writeFileSync(filePath, buffer);

      const projectPath = path
        .relative(dataRoot(), filePath)
        .split(path.sep)
        .join("/");

      await memory.save(
        `Excel файл загружен: ${projectPath}`,
        toChatId(sessionId)
      );

      res.json({
        path: projectPath,
        message: `Файл получен: ${projectPath}. Выбери действие ниже или напиши, что сделать.`
      });
    } catch (error) {
      logError("Ошибка веб-загрузки файла:", error);
      res.status(500).json({ error: "Не удалось сохранить файл." });
    }
  });

  // Отдаём только то, что бот сам сформировал в exports/ — ни листинга,
  // ни вложенных путей: имя файла проверяем от выхода за пределы каталога.
  app.get("/files/:filename", (req, res) => {
    const fileName = req.params.filename;

    if (!fileName || /[\\/]/.test(fileName) || fileName.includes("..")) {
      res.status(400).send("Некорректное имя файла.");
      return;
    }

    const filePath = path.join(EXPORTS_DIR, fileName);

    if (!filePath.startsWith(EXPORTS_DIR + path.sep) || !fs.existsSync(filePath)) {
      res.status(404).send("Файл не найден или уже удалён.");
      return;
    }

    res.download(filePath, fileName);
  });

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    const status = error.status === 413 ? 413 : error.status === 400 ? 400 : 500;
    res.status(status).json({ error: status === 413
      ? "Запрос слишком большой. Максимальный размер файла — 15 МБ."
      : status === 400 ? "Некорректный JSON в запросе." : "Ошибка сервера." });
  });

  return app;
}

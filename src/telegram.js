import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import { Markup, Telegraf } from "telegraf";
import Agent from "./agent.js";
import * as memory from "./memory.js";
import {
  detectAudioFormat,
  transcribeAudio
} from "./tools/speech.js";
import { editImage, formatImageResult } from "./tools/drawImage.js";
import { splitMessage }
  from "./utils/splitMessage.js";
import { getDocumentReply, getDraftReply, getImageReply } from "./utils/replyFiles.js";
import { dataPath, dataRoot } from "./utils/dataDir.js";
import { sanitizeFileName } from "./utils/fileNames.js";
import { logError, logInfo } from "./utils/logger.js";
import { describeRunningCode } from "./version.js";
import { DRAFT_ACTION, MOVEMENT_ACTIONS, TABLE_ACTIONS, TRANSFER_ACTIONS } from "./tools/excel/operationCatalog.js";

const agents = new Map();

/**
 * Сколько ждать одну задачу. Стандартных 90 секунд Telegraf мало: один запрос
 * к модели ждёт до 120, картинка до 180, а план по таблице повторяется до трёх раз.
 */
const HANDLER_TIMEOUT_MS = 15 * 60 * 1000;
/** «печатает…» живёт в Telegram секунд пять, поэтому обновляем чуть чаще. */
const TYPING_INTERVAL_MS = 4500;

const GUIDE_FILE_PATH = process.env.GUIDE_FILE_PATH || (
  process.platform === "win32" && fs.existsSync("D:/telegram excel/Справка — команды Telegram Excel.txt")
    ? "D:/telegram excel/Справка — команды Telegram Excel.txt"
    : path.resolve("docs", "telegram-excel-guide.txt")
);
const SPREADSHEET_EXTENSIONS = new Set([
  ".csv",
  ".xls",
  ".xlsx"
]);

/** Фраза, которую понимает agent.process как запрос на замовлення Т1. */
const SUPPLIER_ORDER_PHRASE = "Подготовь заказ поставщику.";

/**
 * Та же команда заказа, но суженная до закупаемых категорий. Признак сужения
 * для salesOrder — название категории в тексте, поэтому фраза их называет.
 */
const SUPPLIER_ORDER_CATEGORIES_PHRASE =
  "Подготовь заказ поставщику только по презервативам и лубрикантам.";

/** Фраза, которую agent.process маршрутизирует в отчёт по непроданному. */
const DEAD_STOCK_PHRASE = "Собери непроданное за период.";

/**
 * Шаблон просит назвать склад-источник — без него бот не знает, из какого
 * магазина везём, и вернёт список известных точек.
 */
const TRANSFER_TEMPLATE_PHRASE = "Шаблон перемещения.";

/** Фраза, которую agent.process маршрутизирует в документ перемещения. */
const TRANSFER_PHRASE = "Собери документ перемещения.";

/** Фраза для маршрутизации в перемещение по нулевым продажам. */
const REDISTRIBUTE_PHRASE = "Перемещение по нулевым продажам.";

/** Префикс callback_data пресетов условия. Ограничение Telegram — 64 байта. */
const CRITERIA_PREFIX = "crit:";

/**
 * Готовые условия переноса. Кнопка не может нести произвольный порог, поэтому
 * держим набор частых, а редкие пользователь пишет текстом.
 * @type {{ id: string, label: string, phrase: string }[]}
 */
export const CRITERIA_PRESETS = [
  {
    id: "st20",
    label: "Реализация < 20%",
    phrase: "Перенеси где реализация<20%"
  },
  {
    id: "st40",
    label: "Реализация < 40%",
    phrase: "Перенеси где реализация<40%"
  },
  {
    id: "sales3",
    label: "Продаж < 3 шт",
    phrase: "Перенеси где продаж<3"
  },
  {
    id: "days60",
    label: "Запас > 60 дней",
    phrase: "Перенеси где запас>60"
  },
  {
    id: "stock10",
    label: "Остаток > 10 и реализация < 40%",
    phrase: "Перенеси где остаток>10 реализация<40%"
  }
];

/** Префикс callback_data кнопок Excel-меню. Ограничение Telegram — 64 байта. */
const EXCEL_PREFIX = "xl:";

/** Кнопка подтверждения черновика; дальше идёт отпечаток его команды. */
const DRAFT_PREFIX = "draft:";

/** @param {string} command */
const draftId = command => crypto.createHash("sha256").update(command).digest("hex").slice(0, 16);

/**
 * Всё, что бот умеет делать с Excel, одним списком: подпись кнопки и фраза,
 * которую понимает agent.process.
 *
 * Раньше на каждую кнопку была своя константа и свой почти одинаковый
 * обработчик — семь копий одной функции. Из-за этого половина возможностей
 * бота (листы, аналитика, поиск, фильтр) кнопок так и не получила: добавить
 * их стоило дороже, чем сказать пользователю «напиши текстом».
 *
 * `phrase` — действие выполняется сразу. `hint` — действию нужен текст от
 * человека (что искать, что оставить), поэтому кнопка объясняет формат.
 * `menu` — кнопка открывает второй уровень (пороги переноса).
 * @type {{ id: string, label: string, phrase?: string, hint?: string[], menu?: string, notice?: string }[]}
 */
export const EXCEL_ACTIONS = [
  ...TABLE_ACTIONS,
  DRAFT_ACTION,
  ...TRANSFER_ACTIONS,
  ...MOVEMENT_ACTIONS,
  {
    id: "order",
    label: "📦 Заказ поставщику",
    phrase: SUPPLIER_ORDER_PHRASE,
    notice: "Готовлю заказ..."
  },
  {
    id: "order_categories",
    label: "🧴 Заказ: презервативы+лубриканты",
    phrase: SUPPLIER_ORDER_CATEGORIES_PHRASE,
    notice: "Готовлю заказ по категориям..."
  },
  {
    id: "dead_stock",
    label: "🗂 Непроданное",
    phrase: DEAD_STOCK_PHRASE,
    notice: "Собираю непроданное..."
  },
  {
    id: "redistribute",
    label: "♻️ Развезти по продажам",
    phrase: REDISTRIBUTE_PHRASE,
    notice: "Считаю перемещение..."
  },
  {
    id: "criteria",
    label: "🎯 Перенос по условию",
    menu: "criteria"
  },
  {
    id: "opening_transfer",
    label: "📦 Перенос из начала",
    hint: [
      "Отправитель: «Отчет о розничных продажах» пустой, «Конец» заполнен; переносится всё «Начало».",
      "Получатель: «Отчет о розничных продажах» заполнен, «Конец» пустой. Товар целиком уходит одному получателю с наибольшими розничными продажами. Исходный файл бот не изменяет.",
      "Формат: «Перенеси с Т1, Т5 и Т2 на Т3 и Т4 товары из начала. Не переноси, если заполнен приход или отчет о розничных продажах».",
      "Список после «с» задаёт магазины-источники, список после «на» — магазины-получатели. Можно указать одну точку, несколько или пропустить список.",
      "Пример: «Перенеси из начала с Т1, Т5 на Т2 и Т3; приход и розничные продажи должны быть пустыми; конец у получателя пустой».",
      "Файл возьми последний присланный или укажи имя файла в той же команде."
    ]
  },
  {
    id: "transfer",
    label: "🔀 Перемещение из книги",
    phrase: TRANSFER_PHRASE,
    notice: "Разбираю книгу перемещения..."
  },
  {
    id: "transfer_template",
    label: "📄 Шаблон перемещения",
    phrase: TRANSFER_TEMPLATE_PHRASE,
    notice: "Собираю шаблон..."
  },
  {
    id: "sheets",
    label: "📑 Листы книги",
    phrase: "Покажи листы.",
    notice: "Смотрю листы..."
  },
  {
    id: "columns",
    label: "🔤 Колонки таблицы",
    phrase: "/excel колонки",
    notice: "Смотрю заголовки..."
  },
  {
    id: "preview",
    label: "👀 Просмотр строк",
    phrase: "/excel просмотр",
    notice: "Смотрю первые строки..."
  },
  {
    id: "uploaded_files",
    label: "📎 Загруженные таблицы",
    phrase: "/excel файлы"
  },
  {
    id: "analytics",
    label: "📊 Аналитика",
    phrase: "Аналитика по excel-файлу.",
    notice: "Считаю сводку..."
  },
  {
    id: "search",
    label: "🔎 Найти товар",
    hint: [
      "Что найти? Напиши: «найди PJ10050 в таблице».",
      "Ищу по всем колонкам последней присланной таблицы."
    ]
  },
  {
    id: "filter",
    label: "✂️ Оставить только…",
    hint: [
      "Что оставить? Напиши: «оставь только pjur».",
      "Вырежу из файла все строки, кроме тех, где это есть в названии.",
      "Исходный файл не меняю — пришлю новый."
    ]
  },
  {
    id: "help",
    label: "📖 Команды и примеры",
    // «/excel» без аргументов — это и есть справка Excel-модуля.
    phrase: "/excel",
    notice: "Показываю команды..."
  },
  {
    id: "text_transfer",
    label: "✍️ Перемещение сообщением",
    hint: [
      "Напиши маршрут и позиции — Excel не нужен:",
      "",
      "Т10 на Т1: SO3206 12, PJ10440 2",
      "Т10 на Х2: BIO_2005 1",
      "",
      "Количество можно не писать. Коды точек — как удобно: т10, T10, Х2."
    ]
  }
];

/**
 * Меню Excel: по две кнопки в ряд — так подписи целиком видны и на телефоне.
 * @returns {ReturnType<typeof Markup.inlineKeyboard>}
 */
function excelKeyboard() {
  /** @type {ReturnType<typeof Markup.button.callback>[][]} */
  const rows = [];

  for (const action of EXCEL_ACTIONS.filter(action => !/^(move_|plan_)/.test(action.id))) {
    const button = Markup.button.callback(
      action.label,
      EXCEL_PREFIX + action.id
    );
    const lastRow = rows[rows.length - 1];

    if (lastRow && lastRow.length < 2) {
      lastRow.push(button);
      continue;
    }

    rows.push([button]);
  }

  return Markup.inlineKeyboard([
    [Markup.button.callback("Перенос по складам и магазинам", EXCEL_PREFIX + "move_catalog")],
    ...rows
  ]);
}

async function replyTransferMenu(ctx) {
  const buttons = TRANSFER_ACTIONS.map(action => [Markup.button.callback(action.label, EXCEL_PREFIX + action.id)]);
  buttons.unshift(
    [Markup.button.callback(DRAFT_ACTION.label, EXCEL_PREFIX + DRAFT_ACTION.id)],
    [Markup.button.callback("Гибкий перенос", EXCEL_PREFIX + "table_transfer"), Markup.button.callback("Готовые планы", EXCEL_PREFIX + "plan_catalog")]
  );
  await ctx.reply("Выбери сценарий переноса. Примеры и все параметры доступны по команде /excel переносы.", Markup.inlineKeyboard(buttons));
}

const MAIN_KEYBOARD = Markup.keyboard([
  [
    "Агент: default",
    "Агент: coder",
    "Агент: architect"
  ],
  [
    "🌐 Веб-поиск",
    "Нарисовать картинку"
  ],
  [
    "Команды",
    "🖥 Веб-версия",
    "📊 Перенос Excel"
  ]
]).resize();

const BUTTON_COMMANDS = new Map([
  ["Агент: default", "/agent default"],
  ["Агент: coder", "/agent coder"],
  ["Агент: architect", "/agent architect"],
  ["🌐 Веб-поиск", "/websearch"],
  ["Нарисовать картинку", "/draw"],
  ["Команды", "/commands"],
  ["📊 Перенос Excel", "/transfers"],
  ["🖥 Веб-версия", "/webapp"]
]);

const RETIRED_KEYBOARD_LABEL = /^(?:🎮\s*)?фан(?:[- ]режим)?$/iu;
const RETIRED_MODE_COMMAND = /^\/(?:fun|work|me|daily|top|achievements|persona|hero|admin)(?:\s|$)/i;

/**
 * Публичный адрес веб-интерфейса для кнопки в Telegram. `WEB_APP_URL` —
 * явная настройка; `RENDER_EXTERNAL_URL` Render подставляет сам для любого
 * web-сервиса, отдельно указывать на Render ничего не нужно. Без ни одной
 * из них показать рабочую ссылку нечем — localhost с телефона не откроется.
 * @returns {string|null}
 */
export function resolveWebAppUrl() {
  const url = process.env.WEB_APP_URL || process.env.RENDER_EXTERNAL_URL;

  return url ? url.trim().replace(/\/+$/, "") : null;
}

/** Префикс callback_data кнопок-примеров веб-поиска. */
const WEBSEARCH_PREFIX = "ws:";

/**
 * Примеры запросов в меню веб-поиска — показывают, что можно спросить,
 * не заставляя придумывать формулировку с нуля.
 * @type {{ id: string, label: string, query: string }[]}
 */
const WEBSEARCH_EXAMPLES = [
  {
    id: "mcp",
    label: "Что такое MCP?",
    query: "Что такое MCP?"
  },
  {
    id: "openai_news",
    label: "Последние новости OpenAI",
    query: "Последние новости OpenAI"
  }
];

/**
 * @returns {ReturnType<typeof Markup.inlineKeyboard>}
 */
function webSearchKeyboard() {
  return Markup.inlineKeyboard(
    WEBSEARCH_EXAMPLES.map(example => [
      Markup.button.callback(example.label, WEBSEARCH_PREFIX + example.id)
    ])
  );
}

/**
 * Подписи стадий прогресса веб-поиска — их видит пользователь, пока
 * progress-сообщение редактируется через ctx.telegram.editMessageText.
 * @type {Record<"search"|"analyze", string>}
 */
const WEBSEARCH_STAGE_LABELS = {
  search: "🔎 Ищу в интернете...",
  analyze: "🧠 Анализирую результаты..."
};

/**
 * Меню команд Telegram — выпадающий список по кнопке «/» в поле ввода.
 * Ограничения Bot API: имя без слэша, только a-z, 0-9 и «_», до 32 символов;
 * описание до 256 символов; не больше 100 команд. Аргументы команд
 * («/agent default», «/context clear») Telegram в меню не показывает,
 * поэтому здесь только базовые имена.
 * @type {{ command: string, description: string }[]}
 */
const BOT_COMMANDS = [
  { command: "start", description: "Запустить бота" },
  { command: "help", description: "Список всех команд" },
  { command: "commands", description: "Список всех команд" },
  { command: "tools", description: "Список инструментов" },
  { command: "agents", description: "Список агентов" },
  { command: "agent", description: "Текущий режим агента или смена: /agent coder" },
  { command: "coder", description: "JavaScript-наставник" },
  { command: "architect", description: "Архитектор AI-агентов" },
  { command: "excel", description: "Excel/CSV: переносы, поиск, аналитика и закупки" },
  { command: "transfers", description: "Открыть меню переноса между складами и магазинами" },
  { command: "files", description: "Список таблиц, загруженных в этот чат" },
  { command: "draw", description: "Нарисовать картинку по описанию" },
  { command: "editimage", description: "Отредактировать последнюю картинку" },
  { command: "search", description: "Поиск в интернете" },
  { command: "websearch", description: "Веб-поиск с примерами и стадиями" },
  { command: "news", description: "Последние новости по теме" },
  { command: "weather", description: "Погода в городе" },
  { command: "youtube", description: "Поиск видео на YouTube" },
  { command: "codebase", description: "Проанализировать кодовую базу проекта" },
  { command: "write", description: "Записать текст в файл: /write путь | текст" },
  { command: "memory", description: "Показать долгую память" },
  { command: "history", description: "Память с номерами записей" },
  { command: "remember", description: "Сохранить последнее сообщение в память" },
  { command: "forget", description: "Удалить запись из памяти по номеру или тексту" },
  { command: "clear", description: "Очистить память" },
  { command: "context", description: "История текущего диалога" }
];

/**
 * @param {string | number | undefined} chatId
 */
function getAgent(chatId) {
  if (!agents.has(chatId)) {
    const agentId = chatId !== undefined ? String(chatId) : undefined;
    agents.set(chatId, new Agent(agentId));
  }

  return agents.get(chatId);
}

/**
 * @param {import("telegraf").Context} ctx
 * @param {string} answer
 */
async function replyInParts(ctx, answer) {
  const parts = splitMessage(answer, 3900);

  for (const [index, part] of parts.entries()) {
    if (index === 0) {
      await ctx.reply(part, MAIN_KEYBOARD);
      continue;
    }

    await ctx.reply(part);
  }
}

/**
 * @param {string} text
 * @returns {string}
 */
function normalizeTelegramText(text) {
  return BUTTON_COMMANDS.get(text) || text.replace(/^(\/[\p{L}\p{N}_-]+)@[A-Za-z0-9_]+(?=\s|$)/u, "$1");
}

/**
 * @param {string|undefined} fileName
 * @returns {boolean}
 */
function isSpreadsheetDocument(fileName) {
  return SPREADSHEET_EXTENSIONS.has(
    path.extname(String(fileName || "")).toLowerCase()
  );
}

export { sanitizeFileName };

/**
 * Обрыв связи, который лечится повтором, а не разбором причины.
 * @param {unknown} error
 * @returns {boolean}
 */
function isTransientNetworkError(error) {
  const code = error && typeof error === "object"
    ? String(/** @type {{ code?: unknown }} */ (error).code || "")
    : "";
  const message = error instanceof Error ? error.message : String(error);

  return /ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|socket hang up/i
    .test(`${code} ${message}`);
}

/**
 * @param {import("telegraf").Context} ctx
 * @param {string} answer
 */
async function replyAgentAnswer(ctx, answer) {
  const draft = getDraftReply(answer);

  if (draft) {
    // JSON-команда занимает экран и человеку не нужна: её заменяет кнопка.
    await replyInParts(ctx, draft.text);
    await ctx.reply("Создать Excel по этому плану?", Markup.inlineKeyboard([
      [Markup.button.callback("Создать Excel", DRAFT_PREFIX + draftId(draft.command))]
    ]));
    return;
  }

  const documentReply = getDocumentReply(answer);

  if (documentReply) {
    // Один повтор на обрыв связи. Telegram рвёт соединение на середине
    // загрузки книги (ECONNRESET, socket hang up) — это дрожание канала, а не
    // испорченный файл, и вторая попытка обычно проходит. Без повтора человек
    // вместо книги получал текст с путём к файлу внутри сервера.
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      try {
        await ctx.replyWithDocument(
          {
            source: documentReply.filePath,
            filename: documentReply.fileName
          },
          {
            caption: documentReply.caption,
            ...MAIN_KEYBOARD
          }
        );
        if (answer.length > 1000 && /^План:/m.test(answer)) {
          try {
            await replyInParts(ctx, answer.replace(/^Excel-файл:[ \t]*.+\.(?:xlsx|csv)\s*$/m, "Excel/CSV-файл прикреплён."));
          } catch (error) {
            logError("Не отправился полный план операций:", error);
          }
        }
        return;
      } catch (error) {
        logError(`Не отправился документ (попытка ${attempt}):`, error);

        if (attempt === 2 || !isTransientNetworkError(error)) {
          break;
        }

        await new Promise(resolve => setTimeout(resolve, 1500));
      }
    }
  }

  const imageReply = getImageReply(answer);

  if (!imageReply) {
    await replyInParts(ctx, answer);
    return;
  }

  try {
    await ctx.replyWithPhoto(
      {
        source: imageReply.filePath
      },
      {
        caption: imageReply.caption,
        ...MAIN_KEYBOARD
      }
    );
  } catch (error) {
    logError("Telegram image reply error:", error);
    await replyInParts(ctx, answer);
  }
}

/**
 * @param {string} fileId
 * @param {import("telegraf").Context} ctx
 * @returns {Promise<Buffer>}
 */
async function downloadTelegramFile(fileId, ctx) {
  const fileLink = await ctx.telegram.getFileLink(fileId);
  const response = await fetch(fileLink, { signal: AbortSignal.timeout(30000) });

  if (!response.ok) {
    throw new Error(
      `Не удалось скачать файл из Telegram: ${response.status}`
    );
  }

  const arrayBuffer = await response.arrayBuffer();
  return Buffer.from(arrayBuffer);
}

/**
 * @param {import("telegraf").Context} ctx
 */
async function handleTextMessage(ctx) {
  const chatId = ctx.chat?.id;
  const rawText = (ctx.message && 'text' in ctx.message ? ctx.message.text : undefined) ?? "";
  const addressedBot = rawText.match(/^\/[\p{L}\p{N}_-]+@([A-Za-z0-9_]+)(?=\s|$)/u)?.[1];
  if (addressedBot && addressedBot.toLowerCase() !== String(ctx.me).toLowerCase()) return;
  const userText = normalizeTelegramText(rawText);

  try {
    if (userText.trim().toLowerCase() === "/transfers") {
      await replyTransferMenu(ctx);
      return;
    }
    const replyToPhoto = ctx.message && "reply_to_message" in ctx.message
      ? ctx.message.reply_to_message?.photo
      : undefined;

    // Ответ на фото инструкцией — редактирование, а не обычный чат.
    // Слэш-команды в реплае (мало ли человек ответил на фото "/help")
    // пропускаем дальше, к обычной обработке команд.
    if (replyToPhoto && replyToPhoto.length > 0 && userText.trim() && !userText.trim().startsWith("/")) {
      await handleImageEditReply(ctx, replyToPhoto, userText.trim());
      return;
    }

    if (userText.trim().toLowerCase() === "/webapp") {
      const webAppUrl = resolveWebAppUrl();

      if (!webAppUrl) {
        await ctx.reply(
          [
            "Веб-интерфейс задеплоен, но я не знаю его публичный адрес.",
            "Задай переменную окружения WEB_APP_URL — и кнопка заработает.",
            "На Render она обычно не нужна: адрес там подставляется сам (RENDER_EXTERNAL_URL)."
          ].join("\n")
        );
        return;
      }

      await ctx.reply(
        "🖥 Тот же агент, что и здесь, но в браузере — чат, кнопки быстрых действий, загрузка и скачивание Excel-файлов.",
        Markup.inlineKeyboard([
          Markup.button.url("Открыть веб-интерфейс", webAppUrl)
        ])
      );
      return;
    }

    if (userText.trim().toLowerCase() === "/websearch") {
      await ctx.reply(
        [
          "🌐 Веб-поиск: ищу в интернете и разбираю ответ через анализатор.",
          "",
          "Выбери пример — покажу стадии поиска прямо в этом чате."
        ].join("\n"),
        webSearchKeyboard()
      );
      return;
    }

    if (userText.trim().toLowerCase() === "/справка") {
      if (!fs.existsSync(GUIDE_FILE_PATH)) {
        await ctx.reply("Файл справки не найден. Проверь: " + GUIDE_FILE_PATH);
        return;
      }

      const guideText = await fs.promises.readFile(GUIDE_FILE_PATH, "utf8");
      await replyInParts(ctx, guideText.trim() || "Файл справки пуст.");
      return;
    }

    // «печатает…» на весь Bot API живёт секунд пять — на длинных операциях
    // (Excel, рисование) индикатор погаснет раньше ответа. Это лучше, чем
    // ничего: первые секунды ожидания перестают выглядеть как зависание.
    await ctx.sendChatAction("typing").catch(() => {});

    const agent = getAgent(chatId);
    const answer = await agent.process(userText);

    await replyAgentAnswer(ctx, answer);
  } catch (error) {
    await handleTelegramError(ctx, error);
  }
}

/**
 * Редактирует картинку, на которую ответил пользователь: берёт самый
 * большой размер фото, скачивает его байты у Telegram и отправляет модели
 * вместе с текстом инструкции. Работает для любой картинки в чате, не
 * только сгенерированной ботом — источник тут просто буфер байт.
 * @param {import("telegraf").Context} ctx
 * @param {Array<{ file_id: string }>} photoSizes
 * @param {string} instruction
 */
async function handleImageEditReply(ctx, photoSizes, instruction) {
  const chatId = ctx.chat?.id;

  try {
    await ctx.sendChatAction("upload_photo").catch(() => {});

    const largestPhoto = photoSizes[photoSizes.length - 1];
    const imageBuffer = await downloadTelegramFile(largestPhoto.file_id, ctx);

    const result = await editImage(instruction, imageBuffer, "image/jpeg");

    if (result.ok && result.filePath) {
      getAgent(chatId).lastImagePath = result.filePath;
    }

    await replyAgentAnswer(ctx, formatImageResult(result));
  } catch (error) {
    await handleTelegramError(ctx, error);
  }
}

/**
 * @param {import("telegraf").Context} ctx
 */
async function handleSpeechMessage(ctx) {
  const message = ctx.message;
  const audio = (message && 'voice' in message ? message.voice : undefined) || (message && 'audio' in message ? message.audio : undefined);
  const chatId = ctx.chat?.id;

  if (!audio) {
    return;
  }

  try {
    await ctx.reply("Распознаю голос...");

    const audioBuffer = await downloadTelegramFile(audio.file_id, ctx);
    const text = await transcribeAudio(audioBuffer, {
      format: detectAudioFormat(audio.mime_type, 'file_name' in audio && typeof audio.file_name === 'string' ? audio.file_name : undefined),
      language: process.env.OPENROUTER_STT_LANGUAGE || process.env.STT_LANGUAGE
    });

    const agent = getAgent(chatId);
    const answer = await agent.process(text);

    await replyInParts(ctx, `Распознал: ${text}`);
    await replyAgentAnswer(ctx, answer);
  } catch (error) {
    await handleTelegramError(ctx, error);
  }
}

/**
 * @param {import("telegraf").Context} ctx
 */
async function handleDocumentMessage(ctx) {
  const message = ctx.message;
  const document = message && "document" in message
    ? message.document
    : null;
  const chatId = ctx.chat?.id;

  if (!document) {
    return;
  }

  const originalFileName = document.file_name || "table.xlsx";

  if (!isSpreadsheetDocument(originalFileName)) {
    await ctx.reply(
      "Сейчас я принимаю Excel/CSV-файлы: .xlsx, .xls или .csv."
    );
    return;
  }

  try {
    const fileBuffer = await downloadTelegramFile(document.file_id, ctx);
    const uploadDir = dataPath(
      "data",
      "telegram",
      String(chatId || "default")
    );
    const fileName = `${Date.now()}-${crypto.randomUUID()}-${sanitizeFileName(originalFileName)}`;
    const filePath = path.join(uploadDir, fileName);

    fs.mkdirSync(uploadDir, {
      recursive: true
    });
    fs.writeFileSync(filePath, new Uint8Array(fileBuffer));

    // Тот же корень, что reader.js использует для resolveProjectPath —
    // иначе относительный путь, который агент запомнит и покажет здесь,
    // не совпадёт с тем, что Excel-модуль потом ищет при DATA_DIR != cwd.
    const projectPath = path
      .relative(dataRoot(), filePath)
      .split(path.sep)
      .join("/");

    await memory.save(
      `Excel файл загружен: ${projectPath}`,
      chatId
    );

    await ctx.reply(
      [
        `✅ Файл получил: ${projectPath}`,
        "",
        "Выбери, что с ним сделать — или напиши словами.",
        "Файлы накапливаются: отчёты по разным точкам считаются вместе. Список: /files."
      ].join("\n"),
      excelKeyboard()
    );
  } catch (error) {
    await handleTelegramError(ctx, error);
  }
}

/**
 * Обработчик всех кнопок Excel-меню: находит действие в реестре и выполняет
 * его — фразой агенту, подсказкой или вторым уровнем меню.
 * @param {import("telegraf").Context} ctx
 */
async function handleExcelAction(ctx) {
  const chatId = ctx.chat?.id;
  const id = String(
    (ctx.match && Array.isArray(ctx.match) ? ctx.match[1] : undefined) || ""
  );
  const action = EXCEL_ACTIONS.find(item => item.id === id);

  try {
    if (id === "move_catalog") {
      await ctx.answerCbQuery();
      await replyTransferMenu(ctx);
      return;
    }
    if (id === "plan_catalog") {
      await ctx.answerCbQuery();
      await ctx.reply("Выбери, что сделать с готовым планом.", Markup.inlineKeyboard(MOVEMENT_ACTIONS.map(item => [Markup.button.callback(item.label, EXCEL_PREFIX + item.id)])));
      return;
    }
    if (!action) {
      await ctx.answerCbQuery("Такой кнопки больше нет — открой меню заново.");

      return;
    }

    if (action.menu === "criteria") {
      await handleCriteriaMenuAction(ctx);

      return;
    }

    if (action.hint) {
      await ctx.answerCbQuery();
      await ctx.reply(action.hint.join("\n"), MAIN_KEYBOARD);

      return;
    }

    await ctx.answerCbQuery(action.notice || "Считаю...");

    const agent = getAgent(chatId);
    const answer = await agent.process(action.phrase);

    await replyAgentAnswer(ctx, answer);
  } catch (error) {
    await handleTelegramError(ctx, error);
  }
}

/**
 * Кнопка под черновиком. Старая кнопка не должна запускать более новый план,
 * поэтому отпечаток сверяется с черновиком, который ждёт ответа.
 * @param {import("telegraf").Context} ctx
 */
async function handleDraftAction(ctx) {
  try {
    const agent = getAgent(ctx.chat?.id);
    const command = agent.excelDraft?.command;

    if (!command || draftId(command) !== String(/** @type {any} */ (ctx).match?.[1] || "")) {
      await ctx.answerCbQuery("Этот черновик уже неактуален. Опиши перенос ещё раз.");
      return;
    }

    await ctx.answerCbQuery("Создаю файл...");
    await replyAgentAnswer(ctx, await agent.process(command));
  } catch (error) {
    await handleTelegramError(ctx, error);
  }
}

/**
 * Кнопка «Перенос по условию»: показывает второй ряд кнопок с готовыми
 * порогами. Одной кнопкой произвольный порог не передать, поэтому меню
 * двухуровневое, а редкие условия пользователь пишет текстом.
 * @param {import("telegraf").Context} ctx
 */
async function handleCriteriaMenuAction(ctx) {
  try {
    await ctx.answerCbQuery("Выбери условие");

    await ctx.reply(
      [
        "По какому условию вывозить товар?",
        "",
        "Считаю по всем точкам сразу. Товар едет туда, где он продаётся и",
        "скоро кончится; везу столько, сколько получателю нужно, остальное",
        "остаётся на месте.",
        "",
        "Свой порог — текстом: «перенеси где реализация<15%».",
        "",
        "Маршрут задаётся полностью:",
        "• откуда: «перенеси с Т1, Т7 и Т9 где реализация<20%»",
        "• куда: «перенеси с Т1 на Т9 и Т10 где остаток>3»",
        "• исключить магазин: «… кроме Т5»",
        "Названия понимаю любые: «с т1», «с Toppers 1», «на ХОХО 2».",
        "",
        "Условия можно совмещать: «перенеси с Т1 где остаток>10 реализация<40%».",
        "Если период не виден в имени файла — допиши «период=30»."
      ].join("\n"),
      Markup.inlineKeyboard(
        CRITERIA_PRESETS.map(preset => [
          Markup.button.callback(preset.label, CRITERIA_PREFIX + preset.id)
        ])
      )
    );
  } catch (error) {
    await handleTelegramError(ctx, error);
  }
}

/**
 * Кнопка конкретного условия из меню переноса.
 * @param {import("telegraf").Context} ctx
 */
async function handleCriteriaPresetAction(ctx) {
  const chatId = ctx.chat?.id;

  try {
    const match = /** @type {RegExpExecArray|undefined} */ (
      /** @type {unknown} */ (ctx.match)
    );
    const preset = CRITERIA_PRESETS.find(item => item.id === String(match?.[1] || ""));

    if (!preset) {
      await ctx.answerCbQuery("Не знаю такое условие");
      return;
    }

    await ctx.answerCbQuery(`Считаю: ${preset.label}`);

    const agent = getAgent(chatId);
    const answer = await agent.process(preset.phrase);

    await replyAgentAnswer(ctx, answer);
  } catch (error) {
    await handleTelegramError(ctx, error);
  }
}

/**
 * Выполняет веб-поиск с индикатором стадий: одно сообщение бот редактирует
 * через «Поиск в интернете» → «Анализ» → финальный ответ, вместо трёх
 * отдельных сообщений, которые засоряют чат.
 * @param {import("telegraf").Context} ctx
 * @param {string | number | undefined} chatId
 * @param {string} query
 */
async function runWebSearchWithProgress(ctx, chatId, query) {
  const progressMessage = await ctx.reply(`🔎 Ищу: «${query}»...`);

  const editProgress = async text => {
    try {
      await ctx.telegram.editMessageText(
        ctx.chat.id,
        progressMessage.message_id,
        undefined,
        text
      );
    } catch (error) {
      // "message is not modified" — стадия наступила раньше, чем успело
      // прийти обновление, текст уже совпадает. Не повод ронять поиск.
      const message = error instanceof Error ? error.message : String(error);

      if (!message.includes("message is not modified")) {
        throw error;
      }
    }
  };

  try {
    const agent = getAgent(chatId);
    const answer = await agent.webSearchWithAnalysis(
      query,
      stage => editProgress(WEBSEARCH_STAGE_LABELS[stage])
    );

    const parts = splitMessage(answer, 3900);

    await editProgress(parts[0]);

    for (const part of parts.slice(1)) {
      await ctx.reply(part);
    }
  } catch (error) {
    await handleTelegramError(ctx, error);
  }
}

/**
 * Кнопка примера из меню веб-поиска: запускает поиск с индикатором стадий.
 * @param {import("telegraf").Context} ctx
 */
async function handleWebSearchExampleAction(ctx) {
  const chatId = ctx.chat?.id;
  const id = String(
    (ctx.match && Array.isArray(ctx.match) ? ctx.match[1] : undefined) || ""
  );
  const example = WEBSEARCH_EXAMPLES.find(item => item.id === id);

  try {
    if (!example) {
      await ctx.answerCbQuery("Такой кнопки больше нет — открой меню заново.");
      return;
    }

    await ctx.answerCbQuery(`Ищу: ${example.label}`);
    await runWebSearchWithProgress(ctx, chatId, example.query);
  } catch (error) {
    await handleTelegramError(ctx, error);
  }
}

/**
 * @param {import("telegraf").Context} ctx
 * @param {unknown} error
 */
async function handleTelegramError(ctx, error) {
  logError("Ошибка обработчика Telegram:", error);

  const message = error instanceof Error ? error.message : String(error);

  // Раньше здесь был голый ctx.reply. Текст ошибки бывает длиннее лимита
  // Telegram (4096 символов) — например, со стеком ExcelJS или списком путей;
  // reply падал внутри catch, reject уходил наверх необработанным и убивал
  // процесс. Бот исчезал молча ровно в тот момент, когда что-то сломалось.
  try {
    await ctx.reply(splitMessage(`Ошибка: ${message}`, 3900)[0]);
  } catch (replyError) {
    logError("Не смог отправить сообщение об ошибке:", replyError);
  }
}

/**
 * Регистрирует меню команд на серверах Telegram.
 * Сбой не должен ронять бота: без меню он полностью работоспособен,
 * команды по-прежнему можно набирать вручную. Один невалидный элемент
 * списка отклоняет весь запрос, поэтому ошибку пишем в лог явно.
 * @param {import("telegraf").Telegraf} bot
 * @returns {Promise<void>}
 */
async function registerBotCommands(bot) {
  try {
    await Promise.all([
      bot.telegram.deleteMyCommands(),
      bot.telegram.deleteMyCommands({ scope: { type: "all_group_chats" } }),
      bot.telegram.setMyCommands(BOT_COMMANDS, { scope: { type: "all_private_chats" } })
    ]);

    logInfo(
      "Меню команд зарегистрировано:",
      BOT_COMMANDS.length
    );
  } catch (error) {
    const message =
      error instanceof Error ? error.message : String(error);

    logError(
      "Не удалось зарегистрировать меню команд:",
      message
    );
  }
}

const WELCOME_MESSAGE = [
  "<b>AI Agent Artik — рабочий ассистент</b>",
  "",
  "Загрузи Excel или CSV, чтобы подготовить перенос товаров, сверить выгрузки или рассчитать закупку.",
  "",
  "<b>Быстрый старт:</b>",
  "📊 /transfers — сценарии переноса между складами и магазинами",
  "🌐 кнопка «Веб-поиск» ниже — поиск в интернете с разбором ответа",
  "🖥 кнопка «Веб-версия» ниже — тот же агент в браузере",
  "💬 всё остальное — обычный вопрос, отвечу как ассистент",
  "",
  "/commands — полный список команд"
].join("\n");

/**
 * Отвязывает опрос Telegram от выполнения задач. Telegraf не запрашивает новые
 * сообщения, пока не закончит текущие, и одна долгая задача останавливала бота
 * для всех. Внутри чата порядок сохраняется: файл обрабатывается раньше
 * присланного следом вопроса о нём.
 * @param {import("telegraf").Telegraf} bot
 */
export function processUpdatesInBackground(bot) {
  const handleUpdate = bot.handleUpdate.bind(bot);
  /** @type {Map<number | undefined, Promise<void>>} */
  const queues = new Map();

  bot.handleUpdate = async update => {
    const callback = "callback_query" in update ? update.callback_query : undefined;
    const message = callback?.message ?? ("message" in update ? update.message : undefined);
    const chatId = message?.chat.id;
    const previous = queues.get(chatId);

    // Нажатие нужно подтвердить за секунды, а очередь может идти минуты.
    if (previous && callback) {
      bot.telegram.answerCbQuery(callback.id, "Закончу предыдущую задачу и займусь этой.").catch(() => {});
    }

    const current = (previous ?? Promise.resolve()).then(async () => {
      const typing = setInterval(() => {
        if (chatId !== undefined) bot.telegram.sendChatAction(chatId, "typing").catch(() => {});
      }, TYPING_INTERVAL_MS);

      try {
        await handleUpdate(update);
      } catch (error) {
        logError("Ошибка обработки сообщения Telegram:", error);
      } finally {
        clearInterval(typing);
        if (queues.get(chatId) === current) queues.delete(chatId);
      }
    });

    queues.set(chatId, current);
  };
}

export function createTelegramBot(token = process.env.TELEGRAM_BOT_TOKEN) {

  if (!token) {
    throw new Error(
      "TELEGRAM_BOT_TOKEN не найден"
    );
  }

  const bot = new Telegraf(token, { handlerTimeout: HANDLER_TIMEOUT_MS });

  // Проверка до всех обработчиков, в том числе загрузок, аудио и старых кнопок.
  bot.use(async (ctx, next) => {
    if (!ctx.from || ctx.from.is_bot || !ctx.chat) return;
    if (ctx.callbackQuery) {
      const answerCbQuery = ctx.answerCbQuery.bind(ctx);
      // Кнопка могла дождаться очереди, когда подтверждать её уже поздно:
      // это не повод отменять действие, а текст подсказки шлём сообщением.
      ctx.answerCbQuery = async (text, extra) => {
        try {
          return await answerCbQuery(text, extra);
        } catch (error) {
          if (!/query is too old|query ID is invalid/i.test(String(error?.message))) throw error;
          if (text) await ctx.reply(text);
          return true;
        }
      };
    }
    const raw = ctx.message?.text?.trim() ?? "";
    const addressed = raw.match(/^\/[\p{L}\p{N}_-]+@([A-Za-z0-9_]+)(?=\s|$)/u)?.[1];
    if (addressed && addressed.toLowerCase() !== ctx.me.toLowerCase()) return;
    const text = normalizeTelegramText(raw);
    const start = /^\/start(?:\s|$)/i.test(text);
    if (ctx.chat.type !== "private") {
      if (ctx.callbackQuery) await ctx.answerCbQuery("Рабочие команды доступны в личке.");
      else if (start) await ctx.reply("Открой личный чат с ботом и отправь /start.");
      return;
    }
    try {
      if (start) return await next();
      const retiredCallback = ctx.callbackQuery && "data" in ctx.callbackQuery && ctx.callbackQuery.data.startsWith("f:");
      if (retiredCallback || RETIRED_KEYBOARD_LABEL.test(text) || RETIRED_MODE_COMMAND.test(text)) {
        if (retiredCallback) {
          await ctx.answerCbQuery().catch(() => {});
          await ctx.editMessageReplyMarkup({ inline_keyboard: [] }).catch(() => {});
        }
        return await ctx.reply("Фан-режим отключён. Для Excel выбери «Перенос Excel» или отправь /excel.", MAIN_KEYBOARD);
      }
      return await next();
    } catch (error) {
      await handleTelegramError(ctx, error);
    }
  });

  bot.start(async ctx => {
    try {
      return await ctx.reply(WELCOME_MESSAGE, {
        parse_mode: "HTML",
        ...MAIN_KEYBOARD
      });
    } catch (error) {
      await handleTelegramError(ctx, error);
    }
  });

  bot.action(new RegExp(`^${CRITERIA_PREFIX}(.+)$`), handleCriteriaPresetAction);
  bot.action(new RegExp(`^${EXCEL_PREFIX}(.+)$`), handleExcelAction);
  bot.action(new RegExp(`^${DRAFT_PREFIX}([0-9a-f]{16})$`), handleDraftAction);
  bot.action(new RegExp(`^${WEBSEARCH_PREFIX}(.+)$`), handleWebSearchExampleAction);
  bot.on("text", handleTextMessage);
  bot.on("voice", handleSpeechMessage);
  bot.on("audio", handleSpeechMessage);
  bot.on("document", handleDocumentMessage);
  bot.on("callback_query", ctx => ctx.answerCbQuery("Кнопка устарела. Открой меню заново."));

  // Последний рубеж: всё, что просочилось мимо try/catch обработчиков.
  // Без него Telegraf пробрасывает ошибку дальше, она становится
  // необработанным reject-ом — то есть смертью процесса.
  bot.catch(async (error, ctx) => {
    logError(`Необработанная ошибка Telegraf (${ctx.updateType}):`, error);
    // Telegraf только перестал ждать: сама задача продолжается и пришлёт ответ.
    if (error instanceof Error && error.name === "TimeoutError") {
      await ctx.reply("Задача идёт дольше 15 минут. Пришлю ответ, если она закончится. Можно повторить запрос короче.")
        .catch(replyError => logError("Не смог сообщить о долгой задаче:", replyError));
    }
  });

  return bot;
}

export async function startTelegramBot() {
  const bot = createTelegramBot();
  processUpdatesInBackground(bot);
  process.once("SIGINT", () => bot.stop("SIGINT"));
  process.once("SIGTERM", () => bot.stop("SIGTERM"));
  await registerBotCommands(bot);

  // bot.launch() в Telegraf 4 резолвится только когда бота остановили, поэтому
  // его НЕ ждём: иначе startTelegramBot никогда не возвращается, а строка
  // «бот запущен» никогда не печатается — что и происходило.
  bot.launch().catch(error => {
    // 409 значит, что тот же токен уже кто-то опрашивает: обычно это второй,
    // забытый экземпляр бота. Пока их двое, Telegram отдаёт сообщения то
    // одному, то другому, и бот отвечает по-разному на одну и ту же кнопку.
    if (String(error?.message || "").includes("409")) {
      logError(
        "Бот уже запущен где-то ещё (409 Conflict). Останови лишний экземпляр:" +
        " pm2 delete ai-agent-artik или закрой второе окно с npm run telegram."
      );
    } else {
      logError("Telegram polling упал:", error);
    }

    process.exit(1);
  });

  logInfo(`Telegram bot started. Код: ${describeRunningCode()}`);
}

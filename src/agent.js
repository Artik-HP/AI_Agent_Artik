// @ts-nocheck
import fs from "node:fs";
import path from "node:path";

import defaultAgent from "./agents/default.js";
import coder from "./agents/coder.js";
import architect from "./agents/architect.js";
import { WORK_CHAT_SYSTEM_PROMPT } from "./agents/systemPrompt.js";
import { getNews } from "./tools/news.js";
import { getWeather } from "./tools/weather.js";
import { searchYouTube } from "./tools/youtube.js";
import { analyzeResults } from "./resultAnalyzer.js";
import { searchWeb } from "./tools/search.js";
import { tools, listTools } from "./tools/index.js";// tools — модуль инструментов
import { chooseTool } from "./routerAgent.js";
import * as memory from "./memory.js";
import { askModel } from "./model.js";
import { describeRunningCode } from "./version.js";
import { getDatabaseStatus } from "./database.js";
import { hasSheetIntent } from "./tools/excel/sheets.js";
import { hasDescribedTransfer, shouldEditExcel } from "./tools/excel/excelTool.js";
import { shouldTransferOpeningStock } from "./tools/excel/openingStockTransfer.js";
import { hasTableOperation } from "./tools/excel/tableOperations.js";
import { isTransferPhrase } from "./tools/excel/transferPhrase.js";
import { MOVEMENT_ACTIONS } from "./tools/excel/operationCatalog.js";
import { MOVEMENT_MULTI } from "./tools/excel/movementOperations.js";
import { existsInProject, extractSpreadsheetPaths, sortByRecency, toProjectPath } from "./tools/excel/reader.js";
import { discoverChatFiles, discoverUploadedFiles } from "./tools/excel/shared.js";
import { getDocumentReply, getDraftReply } from "./utils/replyFiles.js";
import { drawImage, editImage, formatImageResult } from "./tools/drawImage.js";
const MODELS = {
  default: process.env.MODEL_DEFAULT || process.env.OPENROUTER_MODEL,
  coder: process.env.MODEL_CODER,
  architect: process.env.MODEL_ARCHITECT
};

/**
 * Тип ролей агентов
 * @typedef {Record<string, string>} AgentRoles
 */
const MEMORY_COMMANDS = /** @type {Set<string>} */ (
  new Set([
    "что ты помнишь",
    "что ты помниш",
    "память"
  ])
);

/**
 * @param {string} lower
 * @returns {boolean}
 */
function shouldAnalyzeCodebase(lower) {
  return (
    lower === "/codebase" ||
    lower.startsWith("/codebase ") ||
    lower === "/analyze-codebase" ||
    lower.startsWith("/analyze-codebase ") ||
    lower.includes("codebase analyzer") ||
    lower.includes("проанализируй проект") ||
    lower.includes("проанализируй мой проект") ||
    lower.includes("проанализировать проект") ||
    lower.includes("проанализировать мой проект") ||
    lower.includes("анализ проекта") ||
    lower.includes("анализ кодовой базы") ||
    lower.includes("проанализируй кодовую базу") ||
    lower.includes("ревью проекта") ||
    lower.includes("найди ошибки в проекте")
  );
}

/**
 * @param {string} lower
 * @returns {boolean}
 */
export function shouldUseExcelTool(lower) {
  return (
    lower === "/excel" ||
    lower.startsWith("/excel ") ||
    hasTableOperation(lower) ||
    hasDescribedTransfer(lower) ||
    isTransferPhrase(lower) ||
    lower === "/purchase-order" ||
    lower.startsWith("/purchase-order ") ||
    shouldTransferOpeningStock(lower) ||
    lower.includes("замовлення") ||
    lower.includes("заказ т1") ||
    lower.includes("заказ t1") ||
    lower.includes("заказ по отчету") ||
    lower.includes("заказ по отчёту") ||
    lower.includes("отчет о розничных продажах") ||
    lower.includes("подготовь заказ поставщику") ||
    lower.includes("сформируй заказ поставщику") ||
    lower.includes("создай заказ поставщику") ||
    lower.includes("заказ поставщику") ||
    // «заказ только презервативы и лубриканты» — тоже заказ, хотя слова
    // «поставщику» в нём нет. Раньше такая фраза попадала в Excel только через
    // LLM-роутер, то есть через раз.
    (/зака[зж]|замовлення/i.test(lower) &&
      /презерватив|лубрикант|змазк|смазк|весь\s+товар|категори/i.test(lower)) ||
    lower.includes("непродан") ||
    lower.includes("не продал") ||
    lower.includes("неликвид") ||
    lower.includes("нераспродан") ||
    lower.includes("что не продалось") ||
    lower.includes("оставь только") ||
    lower.includes("оставить только") ||
    lower.includes("удали всё кроме") ||
    lower.includes("удали все кроме") ||
    lower.includes("keep only") ||
    /перем[іие]щ/i.test(lower) ||
    /перераспредел|развез|разброса|раскида/i.test(lower) ||
    /перенес|вывез|вывоз/i.test(lower) ||
    /(?:реализац|реалізац|продаж|остат|залиш|запас)[\p{L}]*\s*(?:<=|>=|<|>)\s*\d/u.test(lower) ||
    lower.includes("перекинь") ||
    lower.includes("документ перемещения") ||
    // «Т10 на Т1: SO3206 12» — перемещение текстом: слова «перемещение»
    // в нём нет, а Excel-инструмент нужен.
    /^\s*[\p{L}]\s*\d{1,3}\s*(?:на|->|→)\s*[\p{L}]\s*\d{1,3}\s*:/iu.test(lower) ||
    hasSheetIntent(lower) ||
    shouldEditExcel(lower) ||
    (
      (
        lower.includes("excel") ||
        lower.includes("csv") ||
        lower.includes("таблиц") ||
        lower.includes("остатк") ||
        lower.includes("прайс") ||
        // «найди артикул PJ10050» и «поиск по книге» — тоже про таблицу, а не
        // про интернет. Без этих слов такой запрос уходил в веб-поиск, и бот
        // пересказывал описание товара вместо строки из файла.
        lower.includes("артикул") ||
        lower.includes("книге") ||
        lower.includes("книгу") ||
        lower.includes("выгрузк")
      ) &&
      (
        lower.includes("поставщик") ||
        lower.includes("закуп") ||
        lower.includes("аналит") ||
        lower.includes("отчет") ||
        lower.includes("отчёт") ||
        lower.includes("найди") ||
        lower.includes("поиск")
      )
    )
  );
}

/**
 * Просьба обработать таблицу обычными словами: «отсортируй товары по цене»,
 * «посчитай остатки по магазинам». Проверяется, только если в чате есть
 * загруженная таблица, — иначе те же слова чаще относятся к коду или тексту.
 * @param {string} lower
 * @returns {boolean}
 */
export function looksLikeTableTask(lower) {
  // Вопрос с числовым условием по колонке: «какие товары заканчиваются, остаток меньше 3».
  if (/^(?:как(?:ие|ой|ая|ое)|сколько|где|что)\s/u.test(lower) &&
      /(?:остат|продаж|цен[аыу]?(?=\s)|количеств|кол-во)[\p{L}]*\s+(?:меньше|менее|больше|более|не меньше|не больше|равн[\p{L}]*|от|до)\s+\d/u.test(lower)) return true;
  if (/^(?:покажи\s+|дай\s+)?топ[\s-]*\d+\s[^]*по\s+(?:продаж|остат|цен|выручк|количеств)/u.test(lower)) return true;
  if (/^сколько\s[^]*(?:остат|продаж|товар|артикул)/u.test(lower) && /всего|таблиц|файл|магазин|склад|точк/u.test(lower)) return true;
  return /^(?:(?:пожалуйста|а|и|теперь|можешь|нужно|надо)[,\s]+)*(?:отсортир|сортир|отфильтр|отбер|выбер|сгруппир|объедин|сопостав|сравни|сверь|сверить|посчита|подсчита|рассчита|раздел|разбе|удали|убер|добавь|переимену|замени|заполни|очист|округли|подними|увелич|уменьш|снизь|покажи|выведи|выгрузи|составь|сделай|собери|найди|постро)[\p{L}]*(?=\s)/u.test(lower) &&
    /таблиц|excel|csv|колон[кц]|столб|строк[аиу]?(?=\s|$)|дубл|остат|артикул|магазин|склад|товар|цен[ауые]|прода[жн]|выручк|категори|сводн|abc/u.test(lower) &&
    !/код[а-я]*(?=\s|$)|функци|скрипт|html|css|javascript|sql|массив|регуляр|интернет|новост|видео|картинк|рецепт|проект|https?:/u.test(lower);
}

/**
 * Короткое продолжение сразу после результата Excel: «теперь по убыванию», «из них топ 3».
 * @param {string} lower
 */
export function continuesTableTask(lower) {
  return /^(?:(?:а|и)\s+)?(?:теперь|потом|затем|ещё|еще|(?:из|среди)\s+них)(?=[\s,])/u.test(lower) &&
    /убыван|возрастан|сам(?:ый|ая|ое|ые|ых)\s|(?:^|\s)топ[\s-]*\d|магазин|склад|точк|артикул|товар|остат|продаж|цен[ауые]|категори|колон|столб|строк|дубл|итог/u.test(lower) &&
    !/расскажи|объясни|напиши|нарисуй|почему|зачем|функци|скрипт|код(?=\s|$)/u.test(lower);
}

/** Ответ на черновик переноса. */
const CONFIRM_DRAFT = /^(?:да|ага|ок(?:ей)?|верно|давай|подтверждаю|выполняй|выполни|сделай|создай|создавай|сохрани|так)(?:[,\s]+(?:да|всё|все|верно|создай|создавай|сделай|давай|файл|excel|план))*[.!]*$/u;
const CANCEL_DRAFT = /^(?:нет|отмена|отмени|отменить|не надо|не нужно)[.!]*$/u;
const CHANGE_DRAFT = /^(?:а|и|но|теперь|только|ещё|еще|лучше|вместо|не|без|кроме|оставь|оставить|убери|убрать|добавь|измени|поменяй|замени|увеличь|уменьши|пополни|возьми|исключи|пусть|максимум|минимум)(?=[\s,])/u;
const DRAFT_TOPIC = /\d|магазин|склад|точк|артикул|товар|остат|резерв|норм|продаж|упаков|парти|лимит|штук|категори|колонк|строк|получател|отправител/u;
/** Новый вопрос, а не ответ на уточнение. */
const NEW_QUESTION = /\?$|^(?:как(?:ой|ая|ое|ие)?|что|кто|почему|зачем|когда|расскажи|объясни|привет|спасибо|нарисуй|найди|запомни|calc)(?=[\s,]|$)/u;
/** Ссылка на файл, который бот прислал последним. */
const LAST_RESULT = /(?:эт(?:от|ого|им|ом)|последн\p{L}+|получ\p{L}+|готов\p{L}+)\s+(?:план|файл|результат|отч[её]т|таблиц)|(?:из|в|по)\s+(?:этого\s+)?результат/u;
const PLAN_COMMANDS = MOVEMENT_ACTIONS.filter(action => !MOVEMENT_MULTI.includes(action.op)).map(action => action.command);

/**
 * Осторожно с «проект»: слово частое и в обычной речи («обсудим мой
 * проект»). Ловим только команды — явные /project(s) и фразы, которые
 * начинаются с «проект»/«покажи проект», а не любое упоминание где-то в
 * середине сообщения.
 * @param {string} lower
 * @returns {boolean}
 */
export function shouldUseProjectManager(lower) {
  if (
    lower === "/project" || lower.startsWith("/project ") ||
    lower === "/projects" || lower.startsWith("/projects")
  ) {
    return true;
  }

  if (
    lower.includes("покажи проекты") ||
    lower.includes("мои проекты") ||
    lower.includes("список проектов") ||
    lower.includes("все проекты")
  ) {
    return true;
  }

  if (/(?:созда[йть]+|нов(?:ый|ая))\s+проект\s+\S/u.test(lower)) {
    return true;
  }

  if (/удали(?:ть)?\s+проект\s+\S/u.test(lower)) {
    return true;
  }

  // «проект <название>» и «покажи проект <название>» — команда должна
  // начинаться с этих слов целиком, а не встречаться где-то в фразе.
  return /^(?:покажи\s+)?проект\s+\S/u.test(lower);
}

/** Однозначные глаголы рисования — объект («картинку») после них не нужен. */
const DRAW_VERBS = ["нарисуй", "нарисуйте", "нарисовать", "draw"];

/**
 * Многозначные глаголы общего действия. «Сделай» и «создай» участвуют и в
 * других командах («сделай заказ поставщику»), поэтому распознаём их как
 * рисование, только если рядом явно стоит «картинку»/«изображение».
 */
const DRAW_VERBS_WITH_OBJECT = [
  "сгенерируй",
  "сгенерировать",
  "создай",
  "создать",
  "сделай",
  "сделать"
];

const DRAW_OBJECTS = ["картинку", "изображение", "фото", "рисунок"];

/**
 * Ищет word как отдельный токен (не часть другого слова) в lowerText.
 * `\bслово\b` тут не подходит: граница \b в JS-регулярках считается только
 * на стыке с [A-Za-z0-9_], а кириллица в \w не входит — обычный \b её не
 * ловит и совпадает где попало. Поэтому границу проверяем вручную.
 * @param {string} lowerText
 * @param {string} word
 * @returns {{start: number, end: number}|null}
 */
function findStandaloneWord(lowerText, word) {
  const isLetterOrDigit = (/** @type {string} */ char) =>
    /[a-zа-яё0-9]/i.test(char);

  let fromIndex = 0;

  while (fromIndex <= lowerText.length) {
    const index = lowerText.indexOf(word, fromIndex);

    if (index === -1) {
      return null;
    }

    const before = index > 0 ? lowerText[index - 1] : "";
    const after = index + word.length < lowerText.length
      ? lowerText[index + word.length]
      : "";

    if (!isLetterOrDigit(before) && !isLetterOrDigit(after)) {
      return { start: index, end: index + word.length };
    }

    fromIndex = index + word.length;
  }

  return null;
}

/**
 * @param {string} lowerText
 * @param {string[]} words
 * @returns {{start: number, end: number}|null}
 */
function findEarliestStandaloneWord(lowerText, words) {
  return words
    .map(word => findStandaloneWord(lowerText, word))
    .filter(Boolean)
    .sort((a, b) => a.start - b.start)[0] || null;
}

/**
 * Срезает ведущее «картинку»/«изображение» и т.п. из остатка фразы — так
 * «нарисуй картинку дракона» и «нарисуй дракона» дают один и тот же промпт.
 * @param {string} remainder
 * @param {string} lowerRemainder
 * @returns {string}
 */
/**
 * Срезает ведущую пунктуацию и пробелы («, пожалуйста, » после глагола),
 * не трогая сам текст описания. `\p{L}`/`\p{N}` с флагом `u` корректно
 * распознают кириллицу как буквы — в отличие от `\w`.
 * @param {string} value
 * @returns {string}
 */
function stripLeadingPunctuation(value) {
  return value.replace(/^[^\p{L}\p{N}]+/u, "");
}

function stripLeadingObjectWord(remainder, lowerRemainder) {
  for (const object of DRAW_OBJECTS) {
    if (lowerRemainder === object) {
      return "";
    }

    if (lowerRemainder.startsWith(`${object} `)) {
      return stripLeadingPunctuation(remainder.slice(object.length));
    }
  }

  return remainder;
}

/**
 * Достаёт описание картинки из свободной фразы. Раньше глагол рисования
 * ловился только в самом начале сообщения точным префиксом — «нарисуй,
 * пожалуйста, дракона» (запятая) или «слушай, нарисуй дракона» (глагол не
 * первый) не совпадали ни с чем и улетали в LLM-роутер. А там всего один
 * пример на инструмент draw («нарисуй кота-программиста»), и слабая модель
 * роутера иногда повторяет этот пример буквально вместо реального запроса —
 * отсюда кот вместо того, что просил пользователь. Прямое правило теперь
 * ищет глагол как отдельное слово где угодно в сообщении, а не только в
 * начале, и не зависит от LLM.
 * @param {string} text
 * @param {string} lower
 * @returns {string|null}
 */
function isDrawingDiscussion(lower) {
  return /^(?:пожалуйста[,\s]+)?(?:не\s+(?:рисуй|нарисуй|рисовать|генерируй|создавай)|объясни|расскажи|что\s+(?:значит|означает)|как\s+(?:работает|использовать))(?=[\s,:.!?]|$)/iu.test(lower);
}

function extractDrawPrompt(text, lower) {
  const slashCommands = [
    "/draw",
    "/image",
    "/picture"
  ];

  for (const command of slashCommands) {
    if (lower === command) {
      return "";
    }

    if (lower.startsWith(`${command} `)) {
      return text.slice(command.length).trim();
    }
  }

  if (isDrawingDiscussion(lower)) {
    return null;
  }

  // Автоматически выполняем только команду с допустимым вступлением.
  // Глагол внутри цитаты или объяснения должен разбирать обычный диалог.
  const isCommandPrefix = start => /^(?:(?:пожалуйста|слушай|можешь|можете|ты|вы|мне)[,\s]*)*$/iu
    .test(lower.slice(0, start));
  const verbMatch = findEarliestStandaloneWord(lower, DRAW_VERBS);

  if (verbMatch && isCommandPrefix(verbMatch.start)) {
    return stripLeadingObjectWord(
      stripLeadingPunctuation(text.slice(verbMatch.end)),
      stripLeadingPunctuation(lower.slice(verbMatch.end))
    );
  }

  const genericVerbMatch = findEarliestStandaloneWord(lower, DRAW_VERBS_WITH_OBJECT);

  if (genericVerbMatch && isCommandPrefix(genericVerbMatch.start)) {
    // Объект должен стоять рядом с глаголом (в пределах короткого окна), а
    // не где угодно в сообщении — иначе «сделай заказ, там ещё рисунок на
    // упаковке» тоже сочли бы рисованием.
    const window = lower.slice(genericVerbMatch.end, genericVerbMatch.end + 30);
    const hasObjectNearby = DRAW_OBJECTS.some(object =>
      findStandaloneWord(window, object)
    );

    if (hasObjectNearby) {
      return stripLeadingObjectWord(
        stripLeadingPunctuation(text.slice(genericVerbMatch.end)),
        stripLeadingPunctuation(lower.slice(genericVerbMatch.end))
      );
    }
  }

  return null;
}

/**
 * Многозначные глаголы редактирования — сами по себе означают что угодно,
 * поэтому засчитываем их только вместе с DRAW_OBJECTS рядом, как и
 * DRAW_VERBS_WITH_OBJECT выше.
 */
const EDIT_VERBS_WITH_OBJECT = [
  "измени",
  "изменить",
  "отредактируй",
  "отредактировать",
  "улучши",
  "улучшить",
  "поправь",
  "поправить"
];

/**
 * Достаёт инструкцию редактирования из свободной фразы — тот же подход, что
 * extractDrawPrompt: глагол как отдельное слово плюс объект «картинку»/
 * «фото» рядом, без обращения к LLM-роутеру.
 * @param {string} text
 * @param {string} lower
 * @returns {string|null}
 */
function extractEditImagePrompt(text, lower) {
  const slashCommands = [
    "/editimage",
    "/edit"
  ];

  for (const command of slashCommands) {
    if (lower === command) {
      return "";
    }

    if (lower.startsWith(`${command} `)) {
      return text.slice(command.length).trim();
    }
  }

  const verbMatch = findEarliestStandaloneWord(lower, EDIT_VERBS_WITH_OBJECT);

  if (!verbMatch || !/^(?:(?:пожалуйста|слушай|можешь|можете|ты|вы|мне)[,\s]*)*$/iu.test(lower.slice(0, verbMatch.start))) {
    return null;
  }

  const window = lower.slice(verbMatch.end, verbMatch.end + 30);
  const hasObjectNearby = DRAW_OBJECTS.some(object =>
    findStandaloneWord(window, object)
  );

  if (!hasObjectNearby) {
    return null;
  }

  return stripLeadingObjectWord(
    stripLeadingPunctuation(text.slice(verbMatch.end)),
    stripLeadingPunctuation(lower.slice(verbMatch.end))
  );
}

const AGENTS = /** @type {AgentRoles} */ ({
  default: defaultAgent.systemPrompt,
  coder: coder.systemPrompt,
  architect: architect.systemPrompt
});

/**
 * Список команд одним плоским блоком читался тяжело — 34 строки подряд без
 * разделения. Группировка по смыслу ничего не убирает и не добавляет, только
 * упорядочивает. Обычный текст без Markdown/HTML: этот же блок идёт и в CLI,
 * где теги вроде <b> показались бы буквально.
 */
const HELP_SECTIONS = [
  {
    title: "🤖 Агент",
    lines: [
      "/agents — список агентов",
      "/agent — текущий режим",
      "/agent default|coder|architect — сменить режим",
      "/coder [вопрос] — разовый вопрос JavaScript-наставнику",
      "/architect [вопрос] — разовый вопрос архитектору",
      "/model — модель текущего режима"
    ]
  },
  {
    title: "💬 Память и диалог",
    lines: [
      "запомни [текст] / память — сохранить и показать память",
      "/history — память с номерами записей",
      "/remember — сохранить последнее сообщение",
      "/forget [номер или текст] — удалить запись",
      "/clear — очистить память",
      "/context / /context clear — история текущего диалога"
    ]
  },
  {
    title: "📁 Проекты",
    lines: [
      "/projects — список проектов",
      "создай проект [название] — завести проект",
      "проект [название] — карточка проекта",
      "проект [название] стек: ... — задать стек",
      "проект [название] статус: ... — задать статус",
      "проект [название] задача: ... — добавить задачу",
      "проект [название] готово: ... — отметить задачу",
      "удали проект [название] — удалить проект"
    ]
  },
  {
    title: "🎨 Картинки",
    lines: [
      "/draw [описание] — нарисовать картинку",
      "/editimage [что изменить] — отредактировать последнюю картинку"
    ]
  },
  {
    title: "📊 Excel/CSV",
    lines: [
      "/excel — справка по модулю: поиск, аналитика, заказ, редактирование",
      "/files — список файлов для работы с Excel/CSV",
      "/excel колонки — заголовки выбранной таблицы",
      "/excel просмотр — первые строки выбранной таблицы без изменения файла",
      "/excel профиль данных — заполненность и число разных значений по колонкам",
      "/excel проверить ключ — пустые и повторяющиеся ключи по выбранным колонкам",
      "/excel переносы — сценарии и параметры переноса товаров между складами и магазинами",
      "/excel перенос из начала — план перемещения товаров без розничных продаж в магазины с продажами и пустым Концом"
    ]
  },
  {
    title: "🌐 Интернет",
    lines: [
      "/search [запрос] — поиск в интернете",
      "/news [тема] — последние новости",
      "/youtube [запрос] — поиск видео",
      "/weather [город] — погода"
    ]
  },
  {
    title: "🛠 Утилиты",
    lines: [
      "calc [выражение] — калькулятор",
      "время — текущее время",
      "/uuid — сгенерировать UUID",
      "/random — случайное целое число от 1 до 100",
      "/base64 [текст] — закодировать в Base64",
      "/write путь | текст — записать файл проекта"
    ]
  },
  {
    title: "ℹ️ Информация",
    lines: [
      "/tools — список инструментов",
      "/commands / /help — этот список",
      "/whoami — Chat ID",
      "/stats — статистика чата",
      "/db — статус подключения PostgreSQL",
      "/codebase — анализ кодовой базы проекта"
    ]
  }
];

const HELP_TEXT = HELP_SECTIONS
  .map(section => `${section.title}\n${section.lines.join("\n")}`)
  .join("\n\n");

class Agent {
  /**
   * @type {Message[]}
   */
  conversationHistory;
constructor(chatId = "default") {
  this.chatId = String(chatId);
  this.conversationHistory = [];
  this.currentAgent = "default";
  // currentAgent — текущий режим агента
  /** Путь к последней картинке этого чата — цель для «измени картинку». */
  this.lastImagePath = null;
  /**
   * Черновик переноса или вопрос по задаче, который ждёт «да», правки или ответа на вопрос.
   * @type {{ task: string, command: string|null, kind: string }|null}
   */
  this.excelDraft = null;
  /** Последняя книга, которую бот сделал в этом чате. */
  this.lastExcelFile = null;
  /** Задача, которая создала lastExcelFile: контекст для «теперь…». */
  this.lastExcelTask = "";
  /** Прошлый ответ был результатом Excel, и короткое «теперь по убыванию» относится к нему. */
  this.excelTurn = false;
}

  /**
   * @param {string|undefined} message
   * @returns {Promise<string>}
   */
  async process(message) {
    const answer = (this.pendingProcess || Promise.resolve())
      .then(() => this.processMessage(message));
    this.pendingProcess = answer.catch(() => {});
    return answer;
  }

  async processMessage(message) {
    const text = String(message || "").trim();
    const lower = text.toLowerCase();
    
    if (!text) {
      return "Напиши команду или вопрос.";
    }

    if (lower !== "/remember") this.lastUserMessage = text;

    const afterExcel = this.excelTurn;
    this.excelTurn = false;

    const draftAnswer = await this.answerDraft(text, lower);
    if (draftAnswer !== null) return draftAnswer;

    // Явная команда имеет приоритет над словами внутри её аргументов.
    if (/^\/(?:coder|architect)(?:\s|$)/i.test(text)) {
      return this.askAi(text);
    }
    if (lower === "/write" || lower.startsWith("/write ")) {
      const [filePath, ...parts] = text.slice(6).trim().split("|");
      if (!filePath?.trim() || parts.length === 0) {
        return "Формат: /write путь/файл.js | содержимое файла";
      }
      return String(await tools.fileWriter.run({ filePath: filePath.trim(), content: parts.join("|").trim() }));
    }
    if (lower === "/base64" || lower.startsWith("/base64 ")) {
      return tools.base64.run(text.slice(7).trim());
    }
    if (/^\/(?:youtube|yt)(?:\s|$)/i.test(text)) {
      return searchYouTube(text.replace(/^\/(?:youtube|yt)\s*/i, ""));
    }
    if (lower === "/search" || lower.startsWith("/search ")) {
      return this.search(text.slice(7).trim());
    }
    if (lower === "/files" || /^\/excel\s+файлы$/i.test(text)) {
      return String(await tools.excel.run({ query: "/excel файлы", chatId: this.chatId }));
    }
    if (/^\/(?:excel|purchase-order)(?:\s|$)/i.test(text)) {
      return this.runExcel(text);
    }
    if (lower === "/news") return getNews("");

    if (
      lower === "/help" ||
      lower === "/commands" ||
      lower === "команды"
    ) {
      return HELP_TEXT;
    }

    if (lower === "/tools") {
  return listTools();
    }

    if (lower === "/model") {
  return (
    MODELS[this.currentAgent] ||
    MODELS.default || "Модель не настроена: задай MODEL_DEFAULT или OPENROUTER_MODEL."
  );
}

    if (lower === "/agents") {
      return [
        "Доступные агенты:",
        "/agent default — обычный агент",
        "/coder — JavaScript-наставник",
        "/architect — архитектор AI-агентов"
      ].join("\n");
    }

    if (lower === "/clear") {
      await memory.clear(this.chatId);
      return "Память очищена.";
    }

if (lower === "/context") {
  if (this.conversationHistory.length === 0) {
    return "Контекст пока пуст.";
  }

  return this.conversationHistory
    .map(item =>
      `${item.role}: ${item.content}`
    )
    .join("\n\n");
}

    if (lower === "/context clear") {
      this.conversationHistory = [];
      return "История текущего диалога очищена.";
    }

if (lower === "/memory") {
  const memories = await memory.getAll(this.chatId);

  if (memories.length === 0) {
    return "Память пуста.";
  }

  return memories.join("\n");
}

if (lower === "/memory search" || lower.startsWith("/memory search ")) {
  const query = text.slice(14).trim().toLowerCase();
  if (!query) return "Напиши текст для поиска в памяти.";

  const memories = await memory.getAll(this.chatId);

  const found = memories.flatMap((item, index) =>
    item.toLowerCase().includes(query) ? [`${index + 1}. ${item}`] : []
  );

  if (found.length === 0) {
    return "В памяти ничего не найдено.";
  }

  return found.join("\n");
}

    if (lower === "/history") {
      return this.history();
    }

    if (lower.startsWith("/news ")) {
  const topic = text.slice(6).trim();

      return await getNews(topic);
    }

    if (lower === "/weather" || lower.startsWith("/weather ")) {
      return await this.weather(text.slice(8).trim());
    }

    if (lower === "/remember") {
      return this.rememberLastMessage();
    }

    if (lower === "/forget" || lower.startsWith("/forget ")) {
      return this.forget(text);
    }

    if (lower === "запомни" || lower.startsWith("запомни ")) {
      return this.remember(text.slice(8).trim());
    }

    if (
      lower.startsWith("меня зовут ") ||
      lower.startsWith("моё имя ") ||
      lower.startsWith("мое имя ")
    ) {
      await memory.save(text, this.chatId);
      return `Запомнил: ${text}`;
    }

    if (MEMORY_COMMANDS.has(lower)) {
      return this.recall();
    }

    if (/^\/?calc(?:\s|$)/i.test(text)) {
  return await this.calculate(
    text.replace(/^\/?calc\s*/i, "")
  );
}
    if (/^(?:\/time|время|который час|сколько времени)[.!?]*$/i.test(lower)) {
      return await tools.time.run();    }

if (lower === "/uuid") {
  return await tools.uuid.run();
}

if (lower === "/random") {
  return await tools.random.run();
}

    if (lower === "/whoami") {
      return `Твой Chat ID: ${this.chatId}`;
    }

    if (lower === "/stats") {
  const memories = await memory.getAll(this.chatId);

  return [
    `Chat ID: ${this.chatId}`,
    `Память: ${memories.length}`,
    `История: ${this.conversationHistory.length}`,
    `Код: ${describeRunningCode()}`
  ].join("\n");
}

if (lower === "/db" || lower === "/database") {
  const status = await getDatabaseStatus();

  return status.message;
}

if (lower === "/agent") {
  return `Текущий агент: ${this.currentAgent}`;
}

const drawPrompt = extractDrawPrompt(text, lower);

if (drawPrompt !== null) {
  return await this.drawNewImage(drawPrompt);
}

const editImagePrompt = extractEditImagePrompt(text, lower);

if (editImagePrompt !== null) {
  return await this.editLastImage(editImagePrompt);
}

if (shouldAnalyzeCodebase(lower)) {
  const tool = tools.codebase;

  if (!tool) {
    return `Инструмент "codebase" не найден.`;
  }

  const toolResult = await tool.run();

  return await analyzeResults(
    text,
    "codebase",
    String(toolResult)
  );
}

// «Теперь оставь только самый дорогой» старый фильтр искал бы в названиях.
if (afterExcel && continuesTableTask(lower) && /убыван|возрастан|топ[\s-]*\d|сам(?:ый|ая|ое|ые|ых)\s/u.test(lower) && !isTransferPhrase(lower)) {
  return this.runExcel(`/excel инструкция ${text}`);
}

if (shouldUseExcelTool(lower)) {
  return this.runExcel(text);
}

if (shouldUseProjectManager(lower)) {
  return String(await tools.projects.run({
    query: text,
    chatId: this.chatId
  }));
}

if (looksLikeTableTask(lower) && await this.hasSpreadsheet(text)) {
  return this.runExcel(text);
}

if (afterExcel && continuesTableTask(lower)) {
  return this.runExcel(`/excel инструкция ${text}`);
}

if (lower.startsWith("/agent ")) {
  const mode = text.slice(7).trim().toLowerCase();

  if (!AGENTS[mode]) {
    return [
      "Такого агента нет.",
      "Доступные режимы:",
      "/agent default",
      "/agent coder",
      "/agent architect"
    ].join("\n");
  }

  this.currentAgent = mode;

  return `Режим агента переключён: ${mode}`;
}

if (lower === "weather" || lower.startsWith("weather ")) {
  return await this.weather(text.slice(8).trim());
}

const urlMatch = text.match(/https?:\/\/\S+/i);

if (
  urlMatch &&
  (
    lower.includes("прочитай") ||
    lower.includes("открой") ||
    lower.includes("проанализируй") ||
    lower.includes("сделай конспект") ||
    lower.includes("сайт") ||
    lower.includes("страниц")
  )
) {
  const url = urlMatch[0];

  const tool = tools.webReader;

  if (!tool) {
    return `Инструмент "webReader" не найден.`;
  }

  const toolResult = await tool.run(url);

  return await analyzeResults(
    text,
    "webReader",
    String(toolResult)
  );
}
if (
  lower.startsWith("прочитай файл ") ||
  lower.startsWith("открой файл ") ||
  lower.startsWith("покажи файл ")
) {
  const filePath = text
    .replace(/^прочитай файл\s+/i, "")
    .replace(/^открой файл\s+/i, "")
    .replace(/^покажи файл\s+/i, "")
    .trim();

  const toolResult = await tools.fileReader.run(filePath);

  return await analyzeResults(
    text,
    "fileReader",
    String(toolResult)
  );
}

if (
  lower.includes("структура проекта") ||
  lower.includes("покажи проект") ||
  lower.includes("дерево проекта") ||
  lower.includes("project tree")
) {
  const toolResult = await tools.projectTree.run(".");

  return await analyzeResults(
    text,
    "projectTree",
    String(toolResult)
  );
}

if (
  lower.includes("youtube") ||
  lower.includes("ютуб") ||
  lower.includes("видео")
) {
  return await tools.youtube.run(text);
}

if (
  lower.includes("найди") ||
  lower.includes("поиск") ||
  lower.includes("что такое")
) {
  return await tools.search.run(text);
}

const route = await chooseTool(text);

    if (route?.tool === "draw") {
      if (isDrawingDiscussion(lower)) {
        return await this.askAi(text);
      }
      return await this.drawNewImage(route.input || text);
    }

    if (route && route.tool && route.tool !== "none") {
      // Роутер пересказывает фразу и теряет условия — движку нужен оригинал.
      if (route.tool === "excel") return this.runExcel(text);

      const tool = tools[route.tool];

      if (!tool) {
        return `Инструмент "${route.tool}" не найден.`;
      }

let toolInput = route.input;

if (route.tool === "projects") {
  toolInput = {
    query: route.input || text,
    chatId: this.chatId
  };
}
const toolResult = await tool.run(toolInput);

if (route.tool === "projects") {
  return String(toolResult);
}

return await analyzeResults(
  text,
  route.tool,
  String(toolResult)
);    }

    return await this.askAi(text);
  }

  /** @param {string} query */
  async runExcel(query) {
    const memories = await memory.getAll(this.chatId);
    const answer = String(await tools.excel.run({
      query: this.addLastResult(query, memories),
      memories,
      chatId: this.chatId,
      previous: this.previousResult(memories)
    }));
    const document = getDocumentReply(answer);

    const [, mode, task] = query.replace(/^\/excel\s+/i, "").match(/^(план переноса|инструкция)?\s*([^]*)$/i);
    const draft = getDraftReply(answer);
    const kind = mode?.toLowerCase() ?? (draft || isTransferPhrase(task) || hasDescribedTransfer(task) ? "план переноса" : "инструкция");
    if (document) {
      this.lastExcelFile = toProjectPath(document.filePath);
      this.lastExcelTask = task;
      this.excelTurn = true;
    }
    this.excelDraft = draft || answer.startsWith("Нужно уточнение. ")
      ? { task, command: draft?.command ?? null, kind } : null;
    return answer;
  }

  /**
   * «Да», правка или ответ на вопрос по черновику переноса. null — сообщение
   * не про черновик, его разбирают обычные команды.
   * @param {string} text
   * @param {string} lower
   * @returns {Promise<string|null>}
   */
  async answerDraft(text, lower) {
    const draft = this.excelDraft;
    if (!draft || lower.startsWith("/")) return null;
    if (CANCEL_DRAFT.test(lower)) {
      this.excelDraft = null;
      return "Черновик переноса отменён. Файл не создан.";
    }
    if (draft.command && CONFIRM_DRAFT.test(lower)) return this.runExcel(draft.command);

    const isFollowUp = draft.command
      ? CHANGE_DRAFT.test(lower) && DRAFT_TOPIC.test(lower) && !NEW_QUESTION.test(lower) && !isTransferPhrase(lower) && !shouldEditExcel(lower)
      : text.length <= 300 && !NEW_QUESTION.test(lower) && !isTransferPhrase(lower);
    if (!isFollowUp) {
      // Вопрос без ответа не должен перехватывать весь дальнейший разговор.
      if (!draft.command) this.excelDraft = null;
      return null;
    }
    return this.runExcel(`/excel ${draft.kind} ${draft.task}\nУточнение: ${text}`);
  }

  /**
   * Прошлый результат для движка. Загрузка новее него начинает новую работу.
   * @param {string[]} memories
   */
  previousResult(memories) {
    const file = this.lastExcelFile;
    if (!file || !existsInProject(file)) return null;
    const uploads = memories.flatMap(item => extractSpreadsheetPaths(item)).filter(existsInProject);
    return sortByRecency([file, ...uploads])[0] === file ? { file, task: this.lastExcelTask } : null;
  }

  /** @param {string} text */
  async hasSpreadsheet(text) {
    return [text, ...await memory.getAll(this.chatId)].some(item => extractSpreadsheetPaths(item).some(existsInProject)) ||
      (this.chatId === "default" ? discoverChatFiles() : discoverUploadedFiles(this.chatId)).length > 0;
  }

  /**
   * Подставляет последнюю книгу бота в «раздели этот план» и в команды
   * готового плана. Файл, загруженный позже неё, важнее.
   * @param {string} query
   * @param {string[]} memories
   */
  addLastResult(query, memories) {
    const last = this.lastExcelFile;
    if (!last || !existsInProject(last) || extractSpreadsheetPaths(query).length) return query;
    const lower = query.toLowerCase().replace(/^\/excel\s+/, "");
    if (LAST_RESULT.test(lower)) return `${query} "${last}"`;
    if (!PLAN_COMMANDS.some(command => lower === command || lower.startsWith(command + " "))) return query;
    const uploads = memories.flatMap(item => extractSpreadsheetPaths(item)).filter(existsInProject);
    return sortByRecency([last, ...uploads])[0] === last ? `${query} "${last}"` : query;
  }
  /**
   * @param {string} city
   * @returns {Promise<string>}
   */
  async weather(city) {
    const result = await getWeather(city);
    return String(result ?? "Не удалось получить погоду.");
  }


  async askAi(text) {
    let agentRole = AGENTS[this.currentAgent] || AGENTS.default;
    let cleanText = text;
    let selectedModel = MODELS[this.currentAgent] || MODELS.default;

    if (/^\/coder(?:\s|$)/i.test(text)) {
      agentRole = AGENTS.coder;
      cleanText = text.slice(6).trim();
      selectedModel =
        MODELS.coder ||
        selectedModel;
    }

    if (/^\/architect(?:\s|$)/i.test(text)) {
      agentRole = AGENTS.architect;
      cleanText = text.slice(10).trim();
      selectedModel =
        MODELS.architect ||
        selectedModel;
    }

    if (!cleanText) return "Напиши вопрос после команды.";

    const memories = await memory.getAll(this.chatId);
    const userContent = memories.length
      ? JSON.stringify({ request: cleanText, memory: memories })
      : cleanText;

    const messages = /** @type {Message[]} */ ([
      {
        role: "system",
        content: `${WORK_CHAT_SYSTEM_PROMPT}\n\n${agentRole}`
      },

      ...this.conversationHistory,
      { role: "user", content: userContent }
    ]);

    const answer = await askModel(
      messages,
      selectedModel
    );

    this.recordTurn(cleanText, answer);
    return answer;
  }

  /** @param {string} request @param {string} answer */
  recordTurn(request, answer) {
    this.conversationHistory.push(
      { role: "user", content: request },
      { role: "assistant", content: answer }
    );
    if (this.conversationHistory.length > 100) {
      this.conversationHistory = this.conversationHistory.slice(-100);
    }
  }

  /**
 * @param {string} query
 * @returns {Promise<string>}
 */
async search(query) {
    // search — исследовательский режим

    if (!query) {
      return "Напиши запрос.";
    }

    const answer = await searchWeb(query);

    this.recordTurn(`/search ${query}`, answer);
    return answer;
  }

  /**
   * Веб-поиск с разбором через Ranker/Analyzer — тот же двухшаговый конвейер,
   * что webReader уже использует (сырой результат инструмента → LLM убирает
   * мусор и выбирает главное). У search() выше этого шага нет: он отдаёт
   * сырой форматированный ответ Tavily как есть.
   * @param {string} query
   * @param {(stage: "search"|"analyze") => void|Promise<void>} [onProgress]
   * @returns {Promise<string>}
   */
  async webSearchWithAnalysis(query, onProgress) {
    if (!query) {
      return "Напиши запрос.";
    }

    if (onProgress) {
      await onProgress("search");
    }

    const rawResult = await searchWeb(query);

    if (onProgress) {
      await onProgress("analyze");
    }

    const answer = await analyzeResults(query, "search", rawResult);

    this.recordTurn(`/search ${query}`, answer);
    return answer;
  }

  /**
   * Рисует картинку с нуля и запоминает файл как «последнюю картинку» этого
   * чата — на неё будет ссылаться следующая просьба отредактировать.
   * @param {string} prompt
   * @returns {Promise<string>}
   */
  async drawNewImage(prompt) {
    const result = await drawImage(prompt);

    if (result.ok && result.filePath) {
      this.lastImagePath = result.filePath;
    }

    return formatImageResult(result);
  }

  /**
   * Редактирует последнюю нарисованную в этом чате картинку. Источник —
   * файл из exports/, а не Telegram-ссылка: для картинок, на которые
   * человек отвечает реплаем в самом Telegram, есть отдельный путь в
   * telegram.js (там источник — скачанное фото, а не то, что нарисовал бот).
   * @param {string} instruction
   * @returns {Promise<string>}
   */
  async editLastImage(instruction) {
    if (!this.lastImagePath || !fs.existsSync(this.lastImagePath)) {
      return "Сначала нарисуй картинку — редактировать пока нечего.";
    }

    const imageBuffer = fs.readFileSync(this.lastImagePath);
    const mimeType = `image/${path.extname(this.lastImagePath).slice(1) || "png"}`;
    const result = await editImage(instruction, imageBuffer, mimeType);

    if (result.ok && result.filePath) {
      this.lastImagePath = result.filePath;
    }

    return formatImageResult(result);
  }

  /**
   * @param {string} text
   * @returns {string}
   */

  async remember(text) {
    if (!text) {
      return "Напиши, что именно запомнить.";
    }

    await memory.save(text, this.chatId);
    return "Запомнил: " + text;
  }

  /**
   * @returns {string}
   */
  async recall() {
    const all = await memory.getAll(this.chatId);

    if (all.length === 0) {
      return "Пока ничего не помню. Мозг чистый, как новая база данных.";
    }

    return all.join("\n");
  }

  /**
   * @returns {string}
   */
  async history() {
    const all = await memory.getAll(this.chatId);

    if (all.length === 0) {
      return "Память пустая.";
    }

    return all.map((item, index) => `${index + 1}. ${item}`).join("\n");
  }

  /**
   * @param {string} text
   * @returns {string}
   */
  async forget(text) {
    const value = text.slice(7).trim();

    if (!value) {
      return "Укажи номер или текст. Например: /forget 2";
    }

    if (/^\d+$/.test(value)) {
      const number = Number(value);
      const success = await memory.remove(number - 1, this.chatId);

      if (!success) {
        return "Запись с таким номером не найдена.";
      }

      return `Удалил запись №${number}`;
    }

    const success = await memory.removeByText(value, this.chatId);

    if (!success) {
      return "Такой записи не найдено.";
    }

    return `Удалил: ${value}`;
  }

  /**
   * @returns {string}
   */
  async rememberLastMessage() {
  // rememberLastMessage — сохранить последнее сообщение пользователя из истории

  const lastUserMessage = this.lastUserMessage ? { content: this.lastUserMessage } : [...this.conversationHistory]
    // создаём копию истории

    .reverse()
    // переворачиваем массив, чтобы искать с конца

    .find(message => message.role === "user");
    // ищем последнее сообщение пользователя

  if (!lastUserMessage) {
    return "Пока нечего запоминать.";
  }

await memory.save(
  lastUserMessage.content,
  this.chatId
);  // сохраняем текст в долговременную память

  return `Запомнил: ${lastUserMessage.content}`;
}

  /**
   * @param {string} expression
   * @returns {Promise<string>}
   */
  async calculate(expression) {
    const result = await tools.calc.run(expression);
    return String(result);
  }

}

export default Agent;

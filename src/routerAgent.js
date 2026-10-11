import { askModel } from "./model.js";

const DEFAULT_ROUTE = {
  tool: "none",
  input: ""
};

const ROUTER_SYSTEM_PROMPT = `
Ты роутер инструментов AI-агента.

Верни только валидный JSON без пояснений:
{
  "tool": "название_инструмента",
  "input": "строка_входа"
}

Доступные инструменты:

weather
- погода
- температура
- прогноз

youtube
- видео
- youtube
- ютуб
- ролик

codebase
- codebase analyzer
- анализ проекта
- анализ кодовой базы
- ревью проекта
- структура проекта
- найди ошибки в проекте
- архитектура проекта

search
- поиск информации
- новости
- что такое
- найти в интернете

webReader
- пользователь прислал URL и просит прочитать, открыть, разобрать,
  проанализировать или сделать конспект страницы

draw
- нарисовать картинку
- сгенерировать изображение
- создать картинку по описанию
  Вызывай только по прямой просьбе создать изображение. Обсуждение команды,
  цитата с примером и запрет рисовать не являются просьбой: верни tool none.

excel
- Excel
- CSV
- таблица
- остатки
- прайс поставщика
- подготовь заказ поставщику
- сформируй заказ поставщику
- закупка
- аналитика по таблицам
- перенос из начала / перемещение из начала — товары без розничных продаж в магазины с пустым Концом
- изменить, поменять, исправить, обновить значение в Excel/CSV-файле
  (например артикул, цену, штрихкод в конкретной строке)

projects
- создай проект, новый проект
- покажи проект, карточка проекта
- мои проекты, список проектов
- задай стек/статус/задачу проекту
- отметь задачу проекта выполненной
- удали проект

Важно про input: всегда бери его из сообщения пользователя. Никогда не
копируй текст из примеров ниже — они показывают только формат ответа, а не
готовый вариант input.

Примеры:

Пользователь: нарисуй кота-программиста
Ответ: {"tool":"draw","input":"кота-программиста"}

Пользователь: сгенерируй изображение горного заката над озером
Ответ: {"tool":"draw","input":"горный закат над озером"}

Пользователь: хочу картинку дракона в стиле киберпанк
Ответ: {"tool":"draw","input":"дракон в стиле киберпанк"}

Пользователь: прочитай https://nodejs.org/en
Ответ: {"tool":"webReader","input":"https://nodejs.org/en"}

Пользователь: какая погода в Луцке
Ответ: {"tool":"weather","input":"Луцк"}

Пользователь: проанализируй проект
Ответ: {"tool":"codebase","input":""}

Пользователь: подготовь заказ поставщику
Ответ: {"tool":"excel","input":"подготовь заказ поставщику"}

Пользователь: поменяй артикул A123 на B456 в data/ostatki.xlsx
Ответ: {"tool":"excel","input":"поменяй артикул A123 на B456 в data/ostatki.xlsx"}

Пользователь: создай проект Telegram Shop Bot
Ответ: {"tool":"projects","input":"создай проект Telegram Shop Bot"}

Если инструмент не нужен:
{"tool":"none","input":""}
`;

/**
 * @param {string} text
 * @returns {Promise<{tool:string,input:string}>}
 */
export async function chooseTool(text) {
  const response = await askModel([
    {
      role: "system",
      content: ROUTER_SYSTEM_PROMPT
    },
    {
      role: "user",
      content: text
    }
  ], process.env.MODEL_ROUTER);

  try {
    const route = JSON.parse(response);
    if (!route || typeof route !== "object" || Array.isArray(route) ||
        typeof route.tool !== "string" || typeof route.input !== "string" ||
        !["none", "weather", "youtube", "codebase", "search", "webReader", "draw", "excel", "projects"].includes(route.tool)) {
      return { ...DEFAULT_ROUTE };
    }
    return { tool: route.tool, input: route.input };
  } catch {
    return { ...DEFAULT_ROUTE };
  }
}

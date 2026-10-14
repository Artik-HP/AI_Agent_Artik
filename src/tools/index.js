import * as basicTools from "../tools.js";
// импортируем старые инструменты: getTime, calculate
import fileWriter from "./fileWriter.js";
import { getWeather } from "./weather.js";
// импортируем погоду
import projectTree from "./projectTree.js";
import { searchWeb } from "./search.js";
// импортируем интернет-поиск
import fileReader from "./fileReader.js";
import { searchYouTube } from "./youtube.js";
// импортируем YouTube
import { analyzeCodebase } from "./codeAnalyzer.js";
import webReader from "./webReader.js";
import drawImage from "./drawImage.js";
import excelTool from "./excel/excelTool.js";
import projectManager from "./projectManager.js";




/**
 * @typedef {Object} Tool
 * @property {string} description
 * @property {(input?: string) => Promise<unknown>} run
 */

/**
 * @typedef {Object.<string, Tool>} ToolsMap
 */

/** @type {ToolsMap} */
export const tools = {
  time: {
    description: "Показывает текущее время",
    run: async () => basicTools.getTime()
  },

  calc: {
    description: "Считает математическое выражение",
    run: async input => String(basicTools.calculate(input))
  },

  weather: {
    description: "Показывает погоду по городу",
    run: async input => getWeather(input ?? "")
  },

uuid: {
  description: "Генерирует UUID",
  run: async () => basicTools.generateUuid()
},

random: {
  description: "Случайное число от 1 до 100",
  run: async () => String(basicTools.randomNumber())
},

base64: {
  description: "Кодирует текст в Base64",
  run: async input => basicTools.encodeBase64(input ?? "")
},

  search: {
    description: "Ищет информацию в интернете",
    run: async input => searchWeb(input ?? "")
  },

projectTree: {
  description: "Показывает структуру проекта",
  run: async input => projectTree.run(input ?? ".")
},

webReader: {
  description: "Читает содержимое веб-страницы",
  run: async input => webReader.run(input ?? "")
},

fileWriter: {
  description: "Создаёт или перезаписывает файл проекта",
  run: async input => fileWriter.run(input)
},

youtube: {
  description: "Ищет видео на YouTube",
  run: async input => searchYouTube(input ?? "")
},

fileReader: {
  description: "Читает файл проекта",
  run: async input => fileReader.run(input ?? "")
},

codebase: {
  description: "Читает и анализирует код проекта",
  run: async () => analyzeCodebase()
},

draw: {
  description: "Генерирует картинку по текстовому описанию",
  run: async input => drawImage.run(input ?? "")
},

excel: {
  description: "Работает с Excel/CSV: закупки, перемещения, фильтры, очистка, дубли, объединение и сверка файлов, сводные таблицы, расчёты, ABC, экспорт и цепочки операций; /excel — описания и примеры",
  run: async input => excelTool.run(input)
},

projects: {
  description: "Запоминает проекты: название, стек, задачи, статус",
  run: async input => projectManager.run(input)
},
};

export function listTools() {
  const commands = {
    time: "время", calc: "calc", fileWriter: "/write",
    fileReader: "прочитай файл", projectTree: "структура проекта", webReader: "прочитай сайт"
  };
  return Object.entries(tools)
    .map(([name, tool]) => `${commands[name] || `/${name}`} — ${tool.description}`)
    .join("\n")};

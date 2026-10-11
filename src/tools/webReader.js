import * as cheerio from "cheerio";
import { publicUrlDispatcher } from "../utils/publicUrl.js";

export async function readWebPage(url) {
  let target = new URL(url);
  const signal = AbortSignal.timeout(30000);
  let html;
  for (let hop = 0; hop <= 5; hop++) {
    const dispatcher = await publicUrlDispatcher(target);
    try {
      const response = await fetch(target, { signal, dispatcher, redirect: "manual" });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const location = response.headers.get("location");
        await response.body?.cancel();
        if (!location || hop === 5) throw new Error("Слишком много перенаправлений или отсутствует адрес перехода.");
        target = new URL(location, target);
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel();
        return `Не удалось открыть страницу: ${response.status}`;
      }
      if (response.body?.getReader) {
        const reader = response.body.getReader();
        const chunks = [];
        let size = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.length;
          if (size > 2 * 1024 * 1024) {
            await reader.cancel();
            throw new Error("Страница больше 2 МБ. Укажи ссылку на отдельную статью.");
          }
          chunks.push(Buffer.from(value));
        }
        html = Buffer.concat(chunks).toString("utf8");
      } else {
        html = await response.text();
      }
      break;
    } finally {
      await dispatcher.close();
    }
  }

  const $ = cheerio.load(html);

  $("script").remove();
  $("style").remove();

  const text = $("body")
    .text()
    .replace(/\s+/g, " ")
    .trim();

  return text.slice(0, 12000);
}

export default {
  async run(url) {
    return await readWebPage(url);
  }
};

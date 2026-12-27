import "dotenv/config";
// автоматически загружает .env

/**
 * @typedef {Object} ChatMessage
 * @property {"system"|"user"|"assistant"} role
 * @property {string} content
 */

/**
 * @typedef {Object} OpenRouterChoice
 * @property {{content: string}} message
 */

/**
 * @typedef {Object} OpenRouterResponse
 * @property {OpenRouterChoice[]} choices
 * @property {{message: string}} [error]
 */

/** Модель не ответила: нет ключа, сети, лимита или самого ответа. */
export class ModelUnavailableError extends Error {}

/** Временные отказы OpenRouter: перегрузка и сбой провайдера модели. */
const RETRY_STATUSES = new Set([429, 502, 503, 504]);
const RETRY_DELAY_MS = 1000;

/**
 * Отправляет сообщения в OpenRouter. Временный отказ повторяет один раз.
 *
 * @param {ChatMessage[]} messages
 * @param {string} [selectedModel]
 * @returns {Promise<string>}
 */
export async function askModel(messages, selectedModel) {
  const apiKey = process.env.OPENROUTER_API_KEY;

  const model =
    selectedModel ||
    process.env.MODEL_DEFAULT ||
    process.env.OPENROUTER_MODEL;

  if (!apiKey) {
    throw new ModelUnavailableError("OPENROUTER_API_KEY не найден в .env");
  }

  if (!model) {
    throw new ModelUnavailableError("Модель не найдена в .env");
  }

  const send = () => fetch(
    "https://openrouter.ai/api/v1/chat/completions",
    {
      method: "POST",
      signal: AbortSignal.timeout(120000),

      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },

      body: JSON.stringify({
        model,
        messages
      })
    }
  );
  let response;

  try {
    response = await send();

    if (RETRY_STATUSES.has(response.status)) {
      await new Promise(resolve => setTimeout(resolve, RETRY_DELAY_MS));
      response = await send();
    }
  } catch (error) {
    throw new ModelUnavailableError(
      error?.name === "TimeoutError" ? "Модель не ответила за две минуты" : `Нет связи с сервисом моделей: ${error?.message}`,
      { cause: error }
    );
  }

  /** @type {OpenRouterResponse} */
  const data = await response.json().catch(() => null);

  if (response.status === 402) {
    throw new ModelUnavailableError("На счёте OpenRouter не хватает средств для этого запроса");
  }

  if (!response.ok) {
    throw new ModelUnavailableError(
      data?.error?.message ||
      `Ошибка API: ${response.status}`
    );
  }

  const answer =
    data?.choices?.[0]?.message?.content;

  if (typeof answer !== "string" || !answer.trim()) {
    throw new ModelUnavailableError(
      "Модель не вернула ответ."
    );
  }

  return answer;
}

/**
 * @typedef {Object} ImageResponseMessage
 * @property {string} [content]
 * @property {Array<{ image_url?: { url?: string } }>} [images]
 */

/**
 * Как askModel, но просит модель вернуть картинку через OpenRouter
 * (`modalities: ["image", "text"]`). Картинка приходит в message.images как
 * data-URL, а не в content, поэтому здесь возвращается весь message, а не
 * только текст.
 *
 * @param {ChatMessage[]} messages
 * @param {string} [selectedModel]
 * @returns {Promise<ImageResponseMessage>}
 */
export async function askModelForImage(messages, selectedModel) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  const model = selectedModel || process.env.IMAGE_MODEL || "google/gemini-2.5-flash-image";

  if (!apiKey) {
    throw new Error("OPENROUTER_API_KEY не найден в .env");
  }

  const response = await fetch(
    "https://openrouter.ai/api/v1/chat/completions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Authorization": `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        modalities: ["image", "text"],
        messages
      }),
      signal: AbortSignal.timeout(180000)
    }
  );

  /** @type {{ choices?: { message?: ImageResponseMessage }[], error?: { message?: string } }} */
  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(
      data?.error?.message ||
      `Ошибка API: ${response.status}`
    );
  }

  const message = data?.choices?.[0]?.message;

  if (!message) {
    throw new Error("Модель не вернула ответ.");
  }

  return message;
}

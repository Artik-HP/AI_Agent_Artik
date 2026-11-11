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

/**
 * Отправляет сообщения в OpenRouter.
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
    throw new Error("OPENROUTER_API_KEY не найден в .env");
  }

  if (!model) {
    throw new Error("Модель не найдена в .env");
  }

  // дальше fetch...
  const response = await fetch(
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

  /** @type {OpenRouterResponse} */
  const data = await response.json().catch(() => null);

  if (!response.ok) {
    throw new Error(
      data?.error?.message ||
      `Ошибка API: ${response.status}`
    );
  }

  const answer =
    data?.choices?.[0]?.message?.content;

  if (typeof answer !== "string" || !answer.trim()) {
    throw new Error(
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

/** Отдельный ограниченный контракт для фан-режима; рабочие вызовы не меняются. */
export async function askModelWithTools({ messages, model, tools, maxTokens, timeout }) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  if (!apiKey) throw new Error("OPENROUTER_API_KEY не настроен");
  const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST", signal: AbortSignal.timeout(timeout),
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({ model, messages, max_tokens: maxTokens, ...(tools.length ? { tools, tool_choice: "auto" } : {}) })
  });
  const data = await response.json().catch(() => null);
  if (!response.ok || data?.error) {
    const error = new Error("Ошибка провайдера фан-режима");
    error.toolsUnsupported = [400, 404, 422].includes(response.status) && /tool|function|parameter/i.test(data?.error?.message || "");
    throw error;
  }
  if (!data?.choices?.[0]?.message) throw new Error("Провайдер не вернул сообщение");
  return { message: data.choices[0].message, usage: data.usage };
}

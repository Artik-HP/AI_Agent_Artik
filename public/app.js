(() => {
  const chatLog = document.getElementById("chatLog");
  const composer = document.getElementById("composer");
  const messageInput = document.getElementById("messageInput");
  const sendButton = document.getElementById("sendButton");
  const attachButton = document.getElementById("attachButton");
  const fileInput = document.getElementById("fileInput");
  const quickActions = document.getElementById("quickActions");
  const agentModeLabel = document.getElementById("agentModeLabel");
  const modeButtons = [...document.querySelectorAll(".mode-btn")];
  const functions = document.getElementById("excelFunctions");
  const excelSearch = document.getElementById("excelSearch");
  const requestStatus = document.getElementById("requestStatus");
  const categoryButtons = [...document.querySelectorAll(".category-btn")];
  let activeCategory = "all";
  let busy = false;

  // Только представление: команды и примеры приходят из прежнего API.
  const ACTION_UI = {
    analytics: ["analytics", "chart-no-axes-combined", "Общая картина остатков и данных в таблице."],
    order: ["goods", "package", "Подготовь заказ поставщику по остаткам и прайсу."],
    order_categories: ["goods", "package-search", "Заказ презервативов и лубрикантов по категориям.", "Заказ по категориям"],
    dead_stock: ["goods", "archive", "Найди товары, которые не продались."],
    redistribute: ["goods", "recycle", "Подготовь развозку товаров с учётом продаж."],
    criteria: ["goods", "target", "Перемещение по реализации, продажам или запасу."],
    opening_transfer: ["goods", "truck", "Перенеси остатки из «Начала» в подходящие магазины."],
    transfer: ["goods", "file-output", "Подготовь документы по книге перемещения."],
    transfer_template: ["goods", "file-spreadsheet", "Создай шаблон для подготовки перемещения."],
    sheets: ["structure", "list", "Посмотри, какие листы есть в загруженной книге."],
    search: ["analytics", "search", "Найди нужный товар в таблице."],
    filter: ["clean", "scissors", "Оставь в таблице только нужные товары."],
    help: ["automation", "book-open", "Открой справку по командам и примерам."],
    text_transfer: ["goods", "pen-line", "Опиши перемещение товаров обычным сообщением."],
    table_filter: ["clean", "filter", "Отбери строки по значениям и условиям."],
    table_sort: ["structure", "arrow-down-wide-narrow", "Расположи строки в нужном порядке."],
    table_dedup: ["clean", "copy-minus", "Оставь одну строку для каждого ключа."],
    table_duplicates: ["analytics", "scan-search", "Найди все повторяющиеся записи."],
    table_clean: ["clean", "eraser", "Убери лишние пробелы и приведи текст к единому виду."],
    table_append: ["structure", "files", "Собери несколько файлов в одну таблицу."],
    table_join: ["structure", "link", "Добавь данные из второго файла по общему ключу."],
    table_compare: ["analytics", "git-compare-arrows", "Узнай, какие данные изменились между файлами."],
    table_group: ["analytics", "chart-no-axes-combined", "Посчитай итоговые показатели по группам."],
    table_pivot: ["analytics", "table2", "Собери наглядную сводную по строкам и колонкам."],
    table_unpivot: ["structure", "rows3", "Преобразуй колонки в пары показателей и значений."],
    table_select: ["structure", "columns3", "Оставь нужные колонки в выбранном порядке."],
    table_rename: ["structure", "pencil", "Измени название колонки в результирующем файле."],
    table_calculate: ["analytics", "calculator", "Добавь расчёт стоимости или другого показателя."],
    table_replace: ["clean", "replace", "Замени конкретное значение в выбранной колонке."],
    table_fill: ["clean", "arrow-down-to-line", "Заполни пропуски значением или данными сверху."],
    table_split: ["structure", "split", "Раздели таблицу на листы по магазинам или поставщикам."],
    table_validate: ["clean", "shield-check", "Проверь обязательные поля и корректность чисел."],
    table_abc: ["analytics", "chart-pie", "Выдели товары с наибольшим вкладом в результат."],
    table_transfer: ["goods", "truck", "Настрой источники, получателей, резерв и лимиты."],
    table_export: ["structure", "save", "Сохрани результат в формате Excel или CSV."],
    table_pipeline: ["automation", "workflow", "Выполни несколько операций последовательно."],
    table_instruction: ["automation", "message-square", "Опиши задачу — AI составит план обработки."]
  };

  /** @param {string} name @returns {HTMLImageElement} */
  function icon(name) {
    const image = document.createElement("img");
    image.className = "icon";
    image.src = `/assets/icons/${name}.svg`;
    image.alt = "";
    return image;
  }

  /** @param {string} state @param {string} text */
  function setStatus(state, text) {
    requestStatus.dataset.state = state;
    requestStatus.textContent = text;
  }

  /** @param {boolean} value */
  function setBusy(value) {
    busy = value;
    document.querySelectorAll(".mode-btn, .action-button, .example-button, .preset-button, #sendButton, #attachButton, #heroUploadButton")
      .forEach(button => { button.disabled = value; });
    composer.setAttribute("aria-busy", String(value));
  }

  function focusComposer() {
    composer.scrollIntoView({ behavior: "auto", block: "center" });
    messageInput.focus({ preventScroll: true });
  }

  const MODE_TITLES = {
    default: "Режим: обычный",
    coder: "Режим: программист",
    architect: "Режим: архитектор"
  };

  /**
   * @param {"bot"|"user"} role
   * @param {string} text
   * @param {{file?: {name: string, url: string}, image?: {url: string}}} [extra]
   * @returns {HTMLDivElement}
   */
  function addBubble(role, text, extra) {
    const bubble = document.createElement("div");

    bubble.className = `bubble ${role}`;

    const textEl = document.createElement("div");

    textEl.className = "bubble-text";
    textEl.textContent = text;
    bubble.appendChild(textEl);

    if (extra?.image) {
      const img = document.createElement("img");

      img.src = extra.image.url;
      img.alt = "Сгенерированная картинка";
      img.className = "bubble-image";
      bubble.appendChild(img);
      const download = document.createElement("a");
      download.href = extra.image.url;
      download.download = "";
      download.className = "file-card";
      download.append(icon("download"), document.createTextNode("Скачать изображение"));
      bubble.appendChild(download);
    }

    if (extra?.file) {
      const link = document.createElement("a");

      link.href = extra.file.url;
      link.className = "file-card";
      link.download = extra.file.name;
      link.innerHTML = `
        <img class="icon" src="/assets/icons/file-spreadsheet.svg" alt="">
        <span class="file-name">${escapeHtml(extra.file.name)}</span>
        <span class="file-action">Скачать</span><img class="icon" src="/assets/icons/download.svg" alt="">
      `;
      bubble.appendChild(link);
    }

    chatLog.appendChild(bubble);
    chatLog.scrollTop = chatLog.scrollHeight;

    return bubble;
  }

  /**
   * @param {string} value
   * @returns {string}
   */
  function escapeHtml(value) {
    const div = document.createElement("div");

    div.textContent = value;

    return div.innerHTML;
  }

  function showTyping() {
    const bubble = document.createElement("div");

    bubble.className = "bubble bot typing";
    bubble.setAttribute("aria-label", "Агент готовит ответ");
    bubble.innerHTML = "<span></span><span></span><span></span>";
    bubble.id = "typingBubble";
    chatLog.appendChild(bubble);
    chatLog.scrollTop = chatLog.scrollHeight;
  }

  function hideTyping() {
    document.getElementById("typingBubble")?.remove();
  }

  /**
   * @param {string} message
   * @param {HTMLButtonElement} [source]
   */
  async function sendMessage(message, source = sendButton) {
    if (busy || !message.trim()) {
      return;
    }

    setBusy(true);
    source.dataset.state = "loading";
    setStatus("loading", "Агент готовит ответ…");
    addBubble("user", message);
    messageInput.value = "";
    autoResize();
    showTyping();

    try {
      const response = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message })
      });
      const data = await response.json();

      hideTyping();

      if (!response.ok) {
        addBubble("bot", data.error || "Что-то пошло не так.").classList.add("error");
        source.dataset.state = "error";
        setStatus("error", "Не удалось выполнить запрос. Попробуй ещё раз.");
        if (!messageInput.value) messageInput.value = message;
        autoResize();
        return;
      }

      addBubble("bot", data.reply, { file: data.file, image: data.image });
      source.dataset.state = "success";
      setStatus("success", "Ответ получен");

      if (/^Режим агента переключён: (\w+)/.test(data.reply)) {
        const mode = data.reply.match(/^Режим агента переключён: (\w+)/)[1];

        setActiveMode(mode);
      }
    } catch {
      hideTyping();
      addBubble("bot", "Не достучался до сервера. Проверь соединение и попробуй ещё раз.").classList.add("error");
      source.dataset.state = "error";
      setStatus("error", "Нет соединения. Сообщение сохранено для повторной отправки.");
      if (!messageInput.value) messageInput.value = message;
      autoResize();
    } finally {
      setBusy(false);
      focusComposer();
    }
  }

  /**
   * @param {string} mode
   */
  function setActiveMode(mode) {
    modeButtons.forEach(button => {
      button.classList.toggle("active", button.dataset.mode === mode);
      button.setAttribute("aria-pressed", String(button.dataset.mode === mode));
    });
    agentModeLabel.textContent = MODE_TITLES[mode] || `Режим: ${mode}`;
  }

  function autoResize() {
    messageInput.style.height = "auto";
    messageInput.style.height = `${Math.min(messageInput.scrollHeight, 140)}px`;
  }

  composer.addEventListener("submit", event => {
    event.preventDefault();
    sendMessage(messageInput.value);
  });

  messageInput.addEventListener("input", autoResize);
  messageInput.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      sendMessage(messageInput.value);
    }
  });

  modeButtons.forEach(button => {
    button.addEventListener("click", () => {
      sendMessage(`/agent ${button.dataset.mode}`, button);
    });
  });

  attachButton.addEventListener("click", () => fileInput.click());
  document.getElementById("heroUploadButton").addEventListener("click", () => fileInput.click());
  document.getElementById("heroCatalogButton").addEventListener("click", () => {
    const catalog = document.getElementById("excelCatalog");
    catalog.scrollIntoView({ behavior: "auto", block: "start" });
    document.getElementById("excelSearch").focus();
  });

  fileInput.addEventListener("change", async () => {
    const file = fileInput.files?.[0];

    if (busy || !file) {
      fileInput.value = "";
      return;
    }

    setBusy(true);
    setStatus("loading", "Загружаю таблицу…");
    document.getElementById("heroUploadButton").dataset.state = "loading";
    addBubble("user", `📎 ${file.name}`);
    showTyping();

    try {
      const contentBase64 = await fileToBase64(file);
      const response = await fetch("/api/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, contentBase64 })
      });
      const data = await response.json();

      hideTyping();
      const bubble = addBubble("bot", response.ok ? data.message : (data.error || "Не удалось загрузить файл."));
      if (!response.ok) bubble.classList.add("error");
      const state = response.ok ? "success" : "error";
      document.getElementById("heroUploadButton").dataset.state = state;
      setStatus(state, response.ok ? `Файл загружен: ${file.name}` : (data.error || "Не удалось загрузить файл."));
    } catch {
      hideTyping();
      addBubble("bot", "Не удалось загрузить файл. Проверь соединение и попробуй ещё раз.").classList.add("error");
      document.getElementById("heroUploadButton").dataset.state = "error";
      setStatus("error", "Не удалось загрузить файл");
    } finally {
      setBusy(false);
      fileInput.value = "";
      focusComposer();
    }
  });

  /**
   * @param {File} file
   * @returns {Promise<string>}
   */
  function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();

      reader.onload = () => {
        const result = String(reader.result || "");

        resolve(result.slice(result.indexOf(",") + 1));
      };
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  /** @param {object} action @returns {HTMLButtonElement} */
  function renderChip(action) {
    const chip = document.createElement("button");
    const ui = ACTION_UI[action.id] || ["automation", "sparkles", action.description || "Открой действие в диалоге."];
    chip.type = "button";
    chip.className = "action-button";
    chip.dataset.action = action.id;
    chip.disabled = busy;
    const badge = document.createElement("span");
    badge.className = "action-icon";
    badge.appendChild(icon(ui[1]));
    const label = document.createElement("span");
    label.textContent = ui[3] || action.label.replace(/^[^\p{L}\p{N}]+/u, "");
    const arrow = icon("arrow-up-right");
    arrow.classList.add("action-arrow");
    chip.append(badge, label, arrow);
    chip.title = action.description || action.label;
    chip.addEventListener("click", () => {
      if (busy) return;
      if (action.menu === "criteria") {
        const presets = document.getElementById("criteriaPresets");
        presets.hidden = !presets.hidden;
        chip.setAttribute("aria-expanded", String(!presets.hidden));
        return;
      }
      if (action.hint) {
        addBubble("bot", action.hint.join("\n"));
        if (action.example) {
          messageInput.value = action.example;
          autoResize();
        }
        chip.dataset.state = "success";
        setStatus("success", action.example ? "Пример вставлен. Измени параметры и отправь." : "Подсказка открыта в диалоге");
        focusComposer();
        return;
      }
      if (action.phrase) sendMessage(action.phrase, chip);
    });
    return chip;
  }

  /** @param {object} action @param {object[]} criteria @returns {HTMLElement} */
  function renderFunction(action, criteria) {
    const ui = ACTION_UI[action.id] || ["automation", "sparkles", action.description || "Открой действие в диалоге."];
    const card = document.createElement("article");
    card.className = "excel-function";
    if (["order", "analytics", "table_instruction"].includes(action.id)) card.classList.add("featured-function");
    card.dataset.category = ui[0];
    card.dataset.search = [action.label, ui[3], action.description, ui[2], action.example, ...(action.hint || []), ...(action.menu === "criteria" ? criteria.map(preset => preset.label) : [])].join(" ").toLocaleLowerCase("ru");
    const button = renderChip(action);
    const caption = document.createElement("p");
    caption.className = "card-caption";
    caption.textContent = ui[2];
    const kind = document.createElement("span");
    kind.className = "action-kind";
    kind.append(icon(action.hint ? "pencil" : action.menu ? "list" : "play"), document.createTextNode(action.hint ? "Настроить в диалоге" : action.menu ? "Выбрать условие" : "Запустить действие"));
    card.append(button, caption, kind);

    if (action.description) {
      const details = document.createElement("details");
      details.className = "function-details";
      const summary = document.createElement("summary");
      summary.append(document.createTextNode("Как работает · пример"), icon("chevron-down"));
      const description = document.createElement("p");
      description.textContent = action.description;
      const demo = document.createElement("p");
      demo.textContent = "Как работает: " + action.demo;
      const example = document.createElement("code");
      example.textContent = action.example;
      const insert = document.createElement("button");
      insert.type = "button";
      insert.className = "example-button";
      insert.textContent = "Вставить пример";
      insert.disabled = busy;
      insert.addEventListener("click", () => button.click());
      details.append(summary, description, demo, example, insert);
      card.appendChild(details);
    }
    if (action.menu === "criteria") {
      button.setAttribute("aria-expanded", "false");
      button.setAttribute("aria-controls", "criteriaPresets");
      const presets = document.createElement("div");
      presets.id = "criteriaPresets";
      presets.className = "criteria-presets";
      presets.hidden = true;
      criteria.forEach(preset => {
        const presetButton = document.createElement("button");
        presetButton.type = "button";
        presetButton.className = "button button-secondary preset-button";
        presetButton.dataset.preset = preset.id;
        presetButton.textContent = preset.label;
        presetButton.disabled = busy;
        presetButton.addEventListener("click", () => sendMessage(preset.phrase, presetButton));
        presets.appendChild(presetButton);
      });
      card.appendChild(presets);
    }
    return card;
  }

  function filterFunctions() {
    const query = excelSearch.value.toLocaleLowerCase("ru").trim();
    const cards = [...functions.querySelectorAll("article")];
    cards.forEach(card => {
      card.hidden = (activeCategory !== "all" && card.dataset.category !== activeCategory) || !card.dataset.search.includes(query);
    });
    const visible = cards.filter(card => !card.hidden).length;
    document.getElementById("catalogCount").textContent = "Показано " + visible + " из " + cards.length + " функций";
    document.getElementById("excelEmptyState").hidden = visible > 0 || cards.length === 0;
  }

  categoryButtons.forEach(button => {
    button.addEventListener("click", () => {
      activeCategory = button.dataset.category;
      categoryButtons.forEach(item => {
        const active = item === button;
        item.classList.toggle("active", active);
        item.setAttribute("aria-pressed", String(active));
      });
      filterFunctions();
    });
  });
  excelSearch.addEventListener("input", filterFunctions);
  document.getElementById("resetSearchButton").addEventListener("click", () => {
    excelSearch.value = "";
    categoryButtons[0].click();
    excelSearch.focus();
  });
  document.getElementById("retryActionsButton").addEventListener("click", loadQuickActions);

  async function loadQuickActions() {
    const retry = document.getElementById("retryActionsButton");
    const error = document.getElementById("catalogError");
    retry.disabled = true;
    error.hidden = true;
    functions.setAttribute("aria-busy", "true");
    document.getElementById("catalogCount").textContent = "Загрузка функций…";
    try {
      const response = await fetch("/api/quick-actions");
      if (!response.ok) throw new Error("Не удалось загрузить каталог");
      const data = await response.json();
      if (!Array.isArray(data.actions) || !Array.isArray(data.criteria)) throw new Error("Некорректный каталог");
      const cards = data.actions.map(action => ({ action, card: renderFunction(action, data.criteria) }));
      functions.querySelectorAll("article").forEach(card => card.remove());
      cards.filter(item => !item.action.description).forEach(item => quickActions.appendChild(item.card));
      cards.filter(item => item.action.description).forEach(item => functions.appendChild(item.card));
      filterFunctions();
    } catch {
      error.hidden = false;
      document.getElementById("excelEmptyState").hidden = true;
      document.getElementById("catalogCount").textContent = "Каталог недоступен";
    } finally {
      functions.setAttribute("aria-busy", "false");
      retry.disabled = false;
    }
  }

  loadQuickActions();
})();

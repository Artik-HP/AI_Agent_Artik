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
  let selectedPlan = null;
  const uploadPaths = [];

  // Только представление: команды и примеры приходят из прежнего API.
  const ACTION_UI = {
    analytics: ["analytics", "chart-no-axes-combined", "Общая картина остатков и данных в таблице."],
    order: ["goods", "package", "Подготовь заказ поставщику по остаткам и прайсу."],
    order_categories: ["goods", "package-search", "Заказ презервативов и лубрикантов по категориям.", "Заказ по категориям"],
    dead_stock: ["goods", "archive", "Найди товары, которые не продались."],
    redistribute: ["goods", "recycle", "Подготовь развозку товаров с учётом продаж."],
    criteria: ["transfers", "target", "Перемещение по реализации, продажам или запасу."],
    opening_transfer: ["transfers", "truck", "Перенеси остатки из «Начала» в подходящие магазины."],
    transfer: ["plans", "file-output", "Подготовь документы по книге перемещения."],
    transfer_template: ["plans", "file-spreadsheet", "Создай шаблон для подготовки перемещения."],
    sheets: ["structure", "list", "Посмотри, какие листы есть в загруженной книге."],
    columns: ["structure", "columns3", "Узнай названия колонок перед настройкой операции."],
    preview: ["structure", "table2", "Посмотри первые строки и значения перед обработкой таблицы."],
    uploaded_files: ["structure", "files", "Найди путь к одной из последних загрузок в этом чате."],
    search: ["analytics", "search", "Найди нужный товар в таблице."],
    filter: ["clean", "scissors", "Оставь в таблице только нужные товары."],
    help: ["automation", "book-open", "Открой справку по командам и примерам."],
    text_transfer: ["transfers", "pen-line", "Опиши перемещение товаров обычным сообщением."],
    table_filter: ["clean", "filter", "Отбери строки по значениям и условиям."],
    table_sort: ["structure", "arrow-down-wide-narrow", "Расположи строки в нужном порядке."],
    table_dedup: ["clean", "copy-minus", "Оставь одну строку для каждого ключа."],
    table_duplicates: ["analytics", "scan-search", "Найди все повторяющиеся записи."],
    table_profile: ["analytics", "chart-no-axes-combined", "Проверь заполненность и число разных значений по колонкам."],
    table_keyCheck: ["clean", "shield-check", "Найди пустые и повторяющиеся ключи перед сверкой."],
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
    table_transfer: ["transfers", "truck", "Настрой источники, получателей, резерв и лимиты."],
    table_export: ["structure", "save", "Сохрани результат в формате Excel или CSV."],
    table_pipeline: ["automation", "workflow", "Выполни несколько операций последовательно."],
    table_instruction: ["automation", "message-square", "Опиши задачу — AI составит план обработки."]
  };

  function actionPresentation(action) {
    if (action.id === "move_draft") return ["transfers", "message-square", action.description];
    if (action.id.startsWith("move_")) return ["transfers", "truck", action.description];
    if (action.id.startsWith("plan_")) return ["plans", "file-spreadsheet", action.description];
    return ACTION_UI[action.id] || ["automation", "sparkles", action.description || "Открой действие в диалоге."];
  }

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
   * @param {{file?: {name: string, url: string}, image?: {url: string}, draftCommand?: string, clarification?: string, uploadPath?: string}} [extra]
   * @returns {HTMLDivElement}
   */
  function addBubble(role, text, extra) {
    const bubble = document.createElement("div");

    bubble.className = `bubble ${role}`;

    const textEl = document.createElement("div");

    textEl.className = "bubble-text";
    textEl.textContent = text;
    bubble.appendChild(textEl);

    if (extra?.draftCommand || extra?.clarification) {
      const apply = document.createElement("button");
      apply.type = "button";
      apply.className = "button button-secondary draft-action";
      apply.textContent = extra.draftCommand ? "Создать Excel по плану" : "Уточнить описание";
      apply.addEventListener("click", () => {
        if (extra.draftCommand) sendMessage(extra.draftCommand, apply, "Создать Excel по проверенному плану");
        else {
          messageInput.value = extra.clarification + "\nУточнение: ";
          autoResize();
          focusComposer();
          messageInput.setSelectionRange(messageInput.value.length, messageInput.value.length);
        }
      });
      bubble.appendChild(apply);
    }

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
      addFileAction(bubble, "Работать с этой книгой", () => {
        selectedPlan = "exports/" + extra.file.name;
        excelSearch.value = "";
        categoryButtons.find(button => button.dataset.category === "plans").click();
        document.getElementById("heroCatalogButton").click();
        setStatus("success", "Книга выбрана для операций с планом");
      });
    }

    if (extra?.uploadPath) addFileAction(bubble, "Вставить ссылку на файл", () => {
      const quoted = JSON.stringify(extra.uploadPath);
      const placeholder = /"data\/[^"\n]+\.(?:xlsx|xls|csv)"/i;
      if (placeholder.test(messageInput.value)) messageInput.value = messageInput.value.replace(placeholder, () => quoted);
      else if (!messageInput.value.includes(quoted)) messageInput.value = (messageInput.value.trimEnd() + " " + quoted).trimStart();
      autoResize();
      focusComposer();
    });

    chatLog.appendChild(bubble);
    chatLog.scrollTop = chatLog.scrollHeight;

    return bubble;
  }

  function addFileAction(bubble, label, handler) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "button button-secondary draft-action";
    button.textContent = label;
    button.addEventListener("click", handler);
    bubble.appendChild(button);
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
   * @param {string} [displayText]
   */
  async function sendMessage(message, source = sendButton, displayText = message) {
    if (busy || !message.trim()) {
      return;
    }

    setBusy(true);
    source.dataset.state = "loading";
    setStatus("loading", "Агент готовит ответ…");
    addBubble("user", displayText);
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

      const draftPrefix = /^\/excel\s+план переноса(?:\s|$)/i;
      addBubble("bot", data.reply, {
        file: data.file, image: data.image, draftCommand: data.draftCommand,
        clarification: data.clarifyDraft ? (draftPrefix.test(message) ? message : "/excel план переноса " + message) : undefined
      });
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

  document.getElementById("draftTransferButton").addEventListener("click", () => {
    const prefix = "/excel план переноса ";
    if (!/^\/excel\s+план переноса(?:\s|$)/i.test(messageInput.value)) messageInput.value = prefix + messageInput.value;
    messageInput.placeholder = "Откуда, куда и при каких условиях перенести товар?";
    autoResize();
    focusComposer();
    messageInput.setSelectionRange(messageInput.value.length, messageInput.value.length);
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
    const files = [...(fileInput.files || [])];

    if (busy || !files.length) {
      fileInput.value = "";
      return;
    }

    setBusy(true);
    if (files.length > 12) {
      setBusy(false);
      fileInput.value = "";
      setStatus("error", "Выбери до 12 файлов за один раз.");
      return;
    }
    setStatus("loading", "Загружаю таблицы…");
    document.getElementById("heroUploadButton").dataset.state = "loading";
    addBubble("user", files.map(file => "📎 " + file.name).join("\n"));
    showTyping();

    let uploaded = 0;
    try {
      for (const file of files) {
        if (await uploadTable(file)) uploaded++;
      }
      const state = uploaded === files.length ? "success" : "error";
      document.getElementById("heroUploadButton").dataset.state = state;
      setStatus(state, `Загружено ${uploaded} из ${files.length} файлов`);
    } finally {
      hideTyping();
      setBusy(false);
      fileInput.value = "";
      focusComposer();
    }
  });

  async function uploadTable(file) {
    try {
      const contentBase64 = await fileToBase64(file);
      const response = await fetch("/api/upload", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ filename: file.name, contentBase64 })
      });
      const data = await response.json();
      if (response.ok) {
        uploadPaths.push(data.path);
        if (uploadPaths.length > 12) uploadPaths.shift();
        addBubble("bot", data.message, { uploadPath: data.path });
        return true;
      }
      addBubble("bot", `${file.name} · ${data.error || "Не удалось загрузить файл."}`).classList.add("error");
    } catch {
      addBubble("bot", `${file.name} · Не удалось загрузить файл. Проверь соединение.`).classList.add("error");
    }
    return false;
  }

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
    const ui = actionPresentation(action);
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
          if (action.id.startsWith("plan_") && selectedPlan) {
            const placeholder = /"data\/[^"\n]+\.(?:xlsx|xls|csv)"/i;
            const input = JSON.stringify(selectedPlan);
            if (placeholder.test(messageInput.value)) {
              messageInput.value = messageInput.value.replace(placeholder, () => input);
              if (uploadPaths.length === 1) messageInput.value = messageInput.value.replace(placeholder, () => JSON.stringify(uploadPaths[0]));
            } else messageInput.value += " " + input;
          }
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
    const ui = actionPresentation(action);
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

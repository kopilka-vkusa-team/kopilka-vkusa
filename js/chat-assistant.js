const READY_QUESTIONS = [
  "Как составить меню?",
  "Как пользоваться каталогом?",
  "Как считается корзина?",
  "Как уложиться в бюджет?",
  "Что приготовить?",
];

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function normalize(text) {
  return text.toLocaleLowerCase("ru-RU").replaceAll("ё", "е").trim();
}

export function initChatAssistant({ catalog }) {
  if (document.getElementById("chat-assistant")) {
    return;
  }

  const recipes = catalog?.recipes ?? [];
  const recipeNames = new Map(
    recipes.map((recipe) => [normalize(recipe.name), recipe.name])
  );

  const root = document.createElement("aside");
  root.id = "chat-assistant";
  root.className = "chat-assistant";
  root.setAttribute("aria-label", "Помощник Копилки вкуса");
  root.innerHTML = `
    <button class="chat-toggle" type="button" aria-label="Открыть помощника" aria-expanded="false">
      <span class="chat-toggle-icon" aria-hidden="true">КВ</span>
      <span class="chat-toggle-copy"><strong>Помощник</strong><small>Копилки вкуса</small></span>
    </button>
    <section class="chat-panel" aria-label="Диалог с помощником" hidden>
      <header class="chat-header">
        <div><span class="chat-status-dot" aria-hidden="true"></span><strong>Помощник Копилки вкуса</strong></div>
        <button class="chat-close" type="button" aria-label="Закрыть чат">×</button>
      </header>
      <div class="chat-messages" role="log" aria-live="polite">
        <div class="chat-message assistant">
          <span>Здравствуйте! Я помогу разобраться в меню, бюджете и каталоге. Чем помочь?</span>
        </div>
      </div>
      <div class="chat-suggestions" aria-label="Готовые вопросы"></div>
      <form class="chat-form">
        <label class="sr-only" for="chat-input">Вопрос помощнику</label>
        <input id="chat-input" type="text" maxlength="240" placeholder="Напишите вопрос…" autocomplete="off">
        <button type="submit" aria-label="Отправить вопрос">→</button>
      </form>
    </section>`;
  document.body.append(root);

  const toggle = root.querySelector(".chat-toggle");
  const panel = root.querySelector(".chat-panel");
  const close = root.querySelector(".chat-close");
  const form = root.querySelector(".chat-form");
  const input = root.querySelector("#chat-input");
  const messages = root.querySelector(".chat-messages");
  const suggestions = root.querySelector(".chat-suggestions");

  function setOpen(open) {
    panel.hidden = !open;
    toggle.setAttribute("aria-expanded", String(open));
    toggle.setAttribute("aria-label", open ? "Свернуть помощника" : "Открыть помощника");
    if (open) {
      requestAnimationFrame(() => input.focus());
    }
  }

  function addMessage(text, role) {
    const message = document.createElement("div");
    message.className = `chat-message ${role}`;
    const bubble = document.createElement("span");
    bubble.innerHTML = escapeHtml(text).replaceAll("\n", "<br>");
    message.append(bubble);
    messages.append(message);
    messages.scrollTop = messages.scrollHeight;
  }

  function recipeIdeas() {
    const representative = [
      "завтрак",
      "обед",
      "ужин",
    ].map((mealType) => {
      const map = { завтрак: "breakfast", обед: "lunch", ужин: "dinner" };
      const recipe = recipes.find((item) => item.mealType === map[mealType]);
      return recipe ? `${mealType}: ${recipe.name}` : null;
    }).filter(Boolean);

    if (representative.length === 0) {
      return "Сейчас в загруженном каталоге нет рецептов для предложения.";
    }
    return `В каталоге есть такие варианты:\n${representative.join("\n")}`;
  }

  function answer(question) {
    const text = normalize(question);

    if (/привет|здравствуй|добрый/.test(text)) {
      return "Здравствуйте! Я могу объяснить составление меню, работу каталога, расчёт корзины и дать советы по планированию.";
    }
    if (/меню|план|собрать|составить/.test(text)) {
      return "Укажите бюджет на человека в день, число людей и дней, затем нажмите «Собрать мой план». Меню появится в разделе «Меню на период» ниже — страница прокрутится к нему автоматически.";
    }
    if (/каталог|продукт|поиск|найти/.test(text)) {
      return "В каталоге можно искать продукт по названию. Карточка показывает магазины, доступную упаковку и демонстрационную или импортированную цену.";
    }
    if (/корзина|стоим|касс|остат|упаков/.test(text)) {
      return "Сервис объединяет ингредиенты меню, учитывает запасы дома и округляет покупки до целых упаковок. Отдельно показаны сумма на кассе, стоимость использованного количества и стоимость остатков.";
    }
    if (/бюджет|дешев|эконом|сэконом/.test(text)) {
      return "Для экономии используйте запасы, сравните три сценария и обратите внимание на смешанную корзину: для каждого продукта выбирается вариант с минимальной суммой на кассе.";
    }
    if (/готов|блюд|рецепт|приготов|иде/.test(text) || recipeNames.has(text)) {
      return recipeIdeas();
    }
    if (/питани|совет|здоров|разнообраз/.test(text)) {
      return "Старайтесь сочетать основные блюда с овощами, белковыми продуктами и цельными источниками углеводов. Планируйте 2–3 повтора базовых продуктов, чтобы сократить стоимость упаковок.";
    }
    if (/что это|сервис|работа|помощ/.test(text)) {
      return "«Копилка вкуса» помогает составить меню на несколько дней, учесть продукты дома и сравнить стоимость покупок в доступных сценариях.";
    }

    return "Я пока могу ответить только по меню, каталогу, расчёту корзины, бюджету, блюдам и базовым советам по планированию питания. Более сложный вопрос я не могу определить без внешнего ИИ-сервиса.";
  }

  function ask(question) {
    addMessage(question, "user");
    input.value = "";
    window.setTimeout(() => addMessage(answer(question), "assistant"), 160);
  }

  suggestions.innerHTML = READY_QUESTIONS
    .map((question) => `<button type="button" data-question="${escapeHtml(question)}">${escapeHtml(question)}</button>`)
    .join("");

  toggle.addEventListener("click", () => setOpen(panel.hidden));
  close.addEventListener("click", () => setOpen(false));
  suggestions.addEventListener("click", (event) => {
    const button = event.target.closest("[data-question]");
    if (button) {
      ask(button.dataset.question);
    }
  });
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const question = input.value.trim();
    if (question) {
      ask(question);
    }
  });
}

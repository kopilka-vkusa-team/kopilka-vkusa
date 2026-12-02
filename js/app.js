import { loadCatalog } from "./catalog.js";
import { calculateBudget } from "./budget-calculator.js";
import { generateMenu, replaceMeal } from "./menu-generator.js";
import { comparePrices } from "./price-comparator.js";
import { aggregateIngredients } from "./product-optimizer.js";
import {
  assertPriceFeedFileSize,
  applyImportedPriceFeeds,
  loadImportedPriceFeeds,
  parsePriceFeed,
  saveImportedPriceFeed,
} from "./price-importer.js";
import { createDefaultState, loadState, saveState } from "./storage.js";
import { formatQuantity, quantityToBase, unitLabel, unitOptionsFor } from "./units.js";
import { initChatAssistant } from "./chat-assistant.js";
import { initRecipeGallery } from "./recipe-gallery.js";

const elements = {
  planForm: document.getElementById("plan-form"),
  dailyBudget: document.getElementById("daily-budget"),
  people: document.getElementById("people"),
  days: document.getElementById("days"),
  appStatus: document.getElementById("app-status"),
  appError: document.getElementById("app-error"),
  catalogStatus: document.getElementById("catalog-status"),
  productSearch: document.getElementById("product-search"),
  productGrid: document.getElementById("product-grid"),
  generateMenu: document.getElementById("generate-menu"),
  menuSummary: document.getElementById("menu-summary"),
  menuGrid: document.getElementById("menu-grid"),
  pantryForm: document.getElementById("pantry-form"),
  pantryProduct: document.getElementById("pantry-product"),
  pantryQuantity: document.getElementById("pantry-quantity"),
  pantryUnit: document.getElementById("pantry-unit"),
  pantryList: document.getElementById("pantry-list"),
  budgetLimit: document.getElementById("budget-limit"),
  budgetPeriodLabel: document.getElementById("budget-period-label"),
  budgetProgress: document.getElementById("budget-progress"),
  budgetProgressLabel: document.getElementById("budget-progress-label"),
  budgetFeedback: document.getElementById("budget-feedback"),
  scenarioGrid: document.getElementById("scenario-grid"),
  comparisonBody: document.getElementById("comparison-body"),
  shoppingBody: document.getElementById("shopping-body"),
  priceFeedFile: document.getElementById("price-feed-file"),
  priceImportStatus: document.getElementById("price-import-status"),
};

const MEALS = [
  { id: "breakfast", name: "Завтрак" },
  { id: "lunch", name: "Обед" },
  { id: "dinner", name: "Ужин" },
];
const CURRENCY_FORMATTER = new Intl.NumberFormat("ru-RU", {
  style: "currency",
  currency: "RUB",
  maximumFractionDigits: 2,
});
const RU_PLURAL_RULES = new Intl.PluralRules("ru-RU");
const PLURAL_WORDS = {
  people: { one: "человек", few: "человека", many: "человек", other: "человек" },
  days: { one: "день", few: "дня", many: "дней", other: "дней" },
};
let state = createDefaultState();
let baseCatalog = null;
let catalog = null;
let savedStateLoadFailed = false;

function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

function showError(message) {
  elements.appError.textContent = message;
  elements.appError.hidden = false;
}

function clearError() {
  elements.appError.textContent = "";
  elements.appError.hidden = true;
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function money(value) {
  if (!Number.isFinite(value) || value < 0) {
    throw new Error("Не удалось отобразить некорректную сумму.");
  }
  return CURRENCY_FORMATTER.format(value);
}

function plural(value, kind) {
  const category = RU_PLURAL_RULES.select(value);
  return PLURAL_WORDS[kind][category] || PLURAL_WORDS[kind].other;
}

function inputState(stateToDisplay) {
  elements.dailyBudget.value = String(stateToDisplay.settings.dailyBudgetPerPerson);
  elements.people.value = String(stateToDisplay.settings.people);
  elements.days.value = String(stateToDisplay.settings.days);
}

function persist(nextState) {
  saveState(nextState);
  state = nextState;
  savedStateLoadFailed = false;
}

function isMenuUsable(menuDays) {
  if (!catalog || !Array.isArray(menuDays) || menuDays.length !== state.settings.days) {
    return false;
  }
  const recipesById = new Map(catalog.recipes.map((recipe) => [recipe.id, recipe]));
  return menuDays.every((menuDay, index) => {
    if (menuDay.day !== index + 1 || !menuDay.meals) {
      return false;
    }
    return MEALS.every(({ id }) => {
      const recipe = recipesById.get(menuDay.meals[id]);
      return recipe && recipe.mealType === id;
    });
  });
}

function offerSourceLabel(offer) {
  if (!offer || !offer.source || offer.source.kind !== "import") {
    return "Демо";
  }
  const date = new Intl.DateTimeFormat("ru-RU", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(offer.source.observedAt));
  return `${offer.source.name} · ${offer.source.region} · ${date}`;
}

function renderProductCatalog() {
  if (!catalog) {
    return;
  }
  const query = elements.productSearch.value.trim().toLocaleLowerCase("ru-RU");
  const storesById = new Map(catalog.stores.map((store) => [store.id, store]));
  const products = catalog.products.filter((product) =>
    product.name.toLocaleLowerCase("ru-RU").includes(query)
  );
  if (products.length === 0) {
    elements.productGrid.innerHTML = '<p class="empty-state">Продукты не найдены. Попробуйте другой запрос.</p>';
    return;
  }
  elements.productGrid.innerHTML = products
    .map((product) => {
      const unitLabel = product.baseUnit === "g" ? "г" : product.baseUnit === "ml" ? "мл" : "шт";
      const offers = product.offers
        .map((offer) => {
          const store = storesById.get(offer.storeId);
          if (!store) {
            throw new Error(`Для продукта "${product.name}" отсутствует магазин "${offer.storeId}".`);
          }
          return `
            <div class="product-offer">
              <div class="product-offer-label">
                <span>${escapeHtml(store.name)}</span>
                <small>${escapeHtml(formatQuantity(offer.packageQuantity, offer.packageUnit))} · ${escapeHtml(offerSourceLabel(offer))}</small>
              </div>
              <strong>${money(offer.price)}</strong>
            </div>`;
        })
        .join("");
      return `
        <article class="product-card">
          <div class="product-card-heading">
            <span class="product-symbol" aria-hidden="true">${unitLabel}</span>
            <span class="product-card-note">${product.offers.length} предложений</span>
          </div>
          <h3>${escapeHtml(product.name)}</h3>
          <div class="product-offers">${offers}</div>
        </article>`;
    })
    .join("");
}

function renderMenu() {
  if (!catalog || !Array.isArray(state.menu)) {
    return;
  }
  const recipesById = new Map(catalog.recipes.map((recipe) => [recipe.id, recipe]));
  elements.menuGrid.innerHTML = state.menu
    .map((menuDay) => {
      const mealCards = MEALS.map(({ id: mealType, name: mealName }) => {
        const recipe = recipesById.get(menuDay.meals[mealType]);
        const options = catalog.recipes
          .filter((item) => item.mealType === mealType)
          .map(
            (item) =>
              `<option value="${escapeHtml(item.id)}"${item.id === recipe.id ? " selected" : ""}>${escapeHtml(item.name)}</option>`
          )
          .join("");
        const ingredients = recipe.ingredients
          .map((ingredient) => {
            const product = catalog.products.find((item) => item.id === ingredient.productId);
            const quantity = quantityToBase(
              ingredient.quantity,
              ingredient.unit,
              product.baseUnit
            ) * (state.settings.people / recipe.servings);
            return `<li>${escapeHtml(product.name)} — ${escapeHtml(formatQuantity(quantity, product.baseUnit))}</li>`;
          })
          .join("");
        const steps = recipe.instructions
          .map((step) => `<li>${escapeHtml(step)}</li>`)
          .join("");

        return `
          <article class="meal-card">
            <div class="meal-card-heading">
              <span class="meal-label">${mealName}</span>
              <label class="sr-only" for="meal-${menuDay.day}-${mealType}">Заменить блюдо: ${mealName}, день ${menuDay.day}</label>
              <select id="meal-${menuDay.day}-${mealType}" data-menu-day="${menuDay.day}" data-meal-type="${mealType}" aria-label="Заменить блюдо: ${mealName}, день ${menuDay.day}">${options}</select>
            </div>
            <h4>${escapeHtml(recipe.name)}</h4>
            <p class="recipe-meta">${recipe.prepMinutes} мин. · на ${state.settings.people} ${plural(state.settings.people, "people")}</p>
            <details class="recipe-details">
              <summary>Ингредиенты и рецепт</summary>
              <ul>${ingredients}</ul>
              <ol>${steps}</ol>
            </details>
          </article>`;
      }).join("");

      return `
        <article class="day-card">
          <div class="day-heading"><h3>День ${String(menuDay.day).padStart(2, "0")}</h3><span>3 приёма пищи</span></div>
          <div class="meal-grid">${mealCards}</div>
        </article>`;
    })
    .join("");
}

function renderPantry() {
  if (!catalog) {
    return;
  }
  const productsById = new Map(catalog.products.map((product) => [product.id, product]));
  const selectedProductId = elements.pantryProduct.value;
  elements.pantryProduct.innerHTML = catalog.products
    .map(
      (product) =>
        `<option value="${escapeHtml(product.id)}">${escapeHtml(product.name)}</option>`
    )
    .join("");
  if (productsById.has(selectedProductId)) {
    elements.pantryProduct.value = selectedProductId;
  }
  updatePantryUnitOptions();

  if (state.pantry.length === 0) {
    elements.pantryList.innerHTML = '<li class="empty-state">Пока ничего не добавлено.</li>';
    return;
  }
  elements.pantryList.innerHTML = state.pantry
    .map((stock) => {
      const product = productsById.get(stock.productId);
      if (!product) {
        return `
          <li class="pantry-row">
            <div><span class="pantry-row-name">Неизвестный продукт</span><span class="pantry-row-amount">${escapeHtml(stock.productId)}</span></div>
            <button class="icon-button" type="button" data-remove-stock="${escapeHtml(stock.productId)}" aria-label="Удалить неизвестный продукт из запасов">×</button>
          </li>`;
      }
      const quantity = quantityToBase(stock.quantity, stock.unit, product.baseUnit);
      return `
        <li class="pantry-row">
          <div><span class="pantry-row-name">${escapeHtml(product.name)}</span><span class="pantry-row-amount">${escapeHtml(formatQuantity(quantity, product.baseUnit))}</span></div>
          <button class="icon-button" type="button" data-remove-stock="${escapeHtml(product.id)}" aria-label="Удалить ${escapeHtml(product.name)} из запасов">×</button>
        </li>`;
    })
    .join("");
}

function updatePantryUnitOptions() {
  if (!catalog) {
    return;
  }
  const product = catalog.products.find((item) => item.id === elements.pantryProduct.value);
  if (!product) {
    return;
  }
  const previousUnit = elements.pantryUnit.value;
  elements.pantryUnit.innerHTML = unitOptionsFor(product.baseUnit)
    .map((unit) => `<option value="${unit}">${unitLabel(unit)}</option>`)
    .join("");
  if (unitOptionsFor(product.baseUnit).includes(previousUnit)) {
    elements.pantryUnit.value = previousUnit;
  }
}

function renderBudget(scenarios, summary) {
  const mixed = scenarios.find((scenario) => scenario.id === "mixed");
  const mixedBudget = summary.scenarios.find((scenario) => scenario.id === "mixed");
  elements.budgetLimit.textContent = money(summary.budgetLimit);
  elements.budgetPeriodLabel.textContent =
    `${state.settings.people} ${plural(state.settings.people, "people")} · ${state.settings.days} ${plural(state.settings.days, "days")}`;
  elements.budgetProgress.max = String(summary.budgetLimit);
  elements.budgetProgress.value = String(Math.min(mixed.checkout, summary.budgetLimit));
  elements.budgetProgressLabel.textContent =
    `${money(mixed.checkout)} из ${money(summary.budgetLimit)}`;
  if (mixedBudget.withinBudget) {
    elements.budgetFeedback.textContent = `В пределах бюджета, осталось ${money(mixedBudget.remainingBudget)}.`;
  } else {
    elements.budgetFeedback.textContent = `Превышение бюджета: ${money(mixedBudget.overspend)}.`;
  }
}

function renderScenarios(scenarios, summary) {
  const minimumCheckout = Math.min(...scenarios.map((scenario) => scenario.checkout));
  const maximumCheckout = Math.max(...scenarios.map((scenario) => scenario.checkout));
  const budgetById = new Map(summary.scenarios.map((scenario) => [scenario.id, scenario]));
  elements.scenarioGrid.innerHTML = scenarios
    .map((scenario) => {
      const budget = budgetById.get(scenario.id);
      const isBest = scenario.checkout === minimumCheckout;
      const savings =
        scenario.savingsVsMostExpensive > 0
          ? `Экономия ${money(scenario.savingsVsMostExpensive)}`
          : maximumCheckout === minimumCheckout
            ? "Одинаковая сумма"
            : "Самый дорогой вариант";
      return `
        <article class="scenario-card${isBest ? " is-best" : ""}">
          <h3>${escapeHtml(scenario.name)}${isBest ? " · выгоднее" : ""}</h3>
          <strong class="scenario-checkout">${money(scenario.checkout)}</strong>
          <span class="scenario-label">сумма на кассе</span>
          <div class="scenario-stats">
            <div class="scenario-stat"><span>Использовано из корзины</span><strong>${money(scenario.usedCost)}</strong></div>
            <div class="scenario-stat"><span>Стоимость остатков</span><strong>${money(scenario.leftoverCost)}</strong></div>
            <div class="scenario-stat"><span>На человека в день</span><strong>${money(budget.cashPerPersonPerDay)}</strong></div>
          </div>
          <span class="budget-tag${budget.withinBudget ? "" : " over"}">${budget.withinBudget ? "В бюджете" : `Выше на ${money(budget.overspend)}`}</span>
          <span class="savings-tag">${savings}</span>
        </article>`;
    })
    .join("");

  elements.comparisonBody.innerHTML = summary.scenarios
    .map(
      (scenario) => `
        <tr>
          <td><strong>${escapeHtml(scenario.name)}</strong></td>
          <td>${money(scenario.checkout)}</td>
          <td>${money(scenario.usedCost)}</td>
          <td>${money(scenario.leftoverCost)}</td>
          <td>${money(scenario.savingsVsMostExpensive)}</td>
          <td>${scenario.withinBudget ? "В бюджете" : `+${money(scenario.overspend)}`}</td>
        </tr>`
    )
    .join("");
}

function renderShoppingList(mixedScenario) {
  elements.shoppingBody.innerHTML = mixedScenario.items
    .map((item) => {
      const packages =
        item.packageCount > 0
          ? `${item.packageCount} × ${formatQuantity(item.packageQuantity, item.baseUnit)}`
          : "—";
      const source = item.offer ? offerSourceLabel(item.offer) : "домашний запас";
      return `
        <tr>
          <td><strong>${escapeHtml(item.productName)}</strong><small class="cell-subtitle">${escapeHtml(source)}</small></td>
          <td>${formatQuantity(item.requiredQuantity, item.baseUnit)}</td>
          <td>${formatQuantity(item.pantryUsed, item.baseUnit)}</td>
          <td>${formatQuantity(item.purchaseQuantity, item.baseUnit)}</td>
          <td>${escapeHtml(packages)}</td>
          <td>${escapeHtml(item.storeName)}</td>
          <td>${formatQuantity(item.leftoverQuantity, item.baseUnit)}</td>
        </tr>`;
    })
    .join("");
}

function recalculate() {
  if (!catalog || !isMenuUsable(state.menu)) {
    return;
  }
  try {
    renderMenu();
    renderPantry();
    const shoppingList = aggregateIngredients({
      menuDays: state.menu,
      recipes: catalog.recipes,
      products: catalog.products,
      people: state.settings.people,
      pantry: state.pantry,
    });
    const scenarios = comparePrices({
      shoppingList,
      products: catalog.products,
      stores: catalog.stores,
    });
    const summary = calculateBudget({
      dailyBudgetPerPerson: state.settings.dailyBudgetPerPerson,
      people: state.settings.people,
      days: state.settings.days,
      scenarios,
    });

    renderBudget(scenarios, summary);
    renderScenarios(scenarios, summary);
    renderShoppingList(scenarios.find((scenario) => scenario.id === "mixed"));
  } catch (error) {
    elements.scenarioGrid.replaceChildren();
    elements.comparisonBody.replaceChildren();
    elements.shoppingBody.replaceChildren();
    elements.budgetFeedback.textContent = "Не удалось рассчитать бюджет и список покупок.";
    throw error;
  }
}

function generateAndSaveMenu({ persistChanges = true } = {}) {
  if (!catalog) {
    throw new Error("Каталог ещё загружается. Попробуйте через несколько секунд.");
  }
  const generated = generateMenu({
    recipes: catalog.recipes,
    products: catalog.products,
    people: state.settings.people,
    days: state.settings.days,
    dailyBudgetPerPerson: state.settings.dailyBudgetPerPerson,
  });
  const nextState = { ...state, menu: generated.days };
  if (persistChanges) {
    persist(nextState);
  } else {
    state = nextState;
  }
  elements.menuSummary.textContent = generated.canMeetDailyBudget
    ? `Меню составлено на ${state.settings.days} ${plural(state.settings.days, "days")}. Подбор учитывает дневной бюджет и стоимость ингредиентов; проверьте сумму корзины с учётом упаковок.`
    : `Даже минимальная оценка ингредиентов превышает дневной бюджет. Меню составлено по наиболее доступным рецептам; проверьте сравнение корзин.`;
  recalculate();
}

function populatePriceStatus(feeds) {
  if (feeds.length === 0) {
    elements.priceImportStatus.textContent = "Для всех предложений используются демонстрационные цены.";
    return;
  }
  elements.priceImportStatus.textContent = feeds
    .map((feed) => {
      const store = catalog.stores.find((item) => item.id === feed.storeId);
      const date = new Intl.DateTimeFormat("ru-RU", {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(feed.capturedAt));
      return `${store.name}: ${feed.sourceName}, ${feed.offers.length} позиций · ${feed.region} · ${date}.`;
    })
    .join(" ");
}

elements.planForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!elements.planForm.reportValidity()) {
    return;
  }
  const nextSettings = {
    dailyBudgetPerPerson: Number(elements.dailyBudget.value),
    people: Number(elements.people.value),
    days: Number(elements.days.value),
  };
  if (
    !Number.isFinite(nextSettings.dailyBudgetPerPerson) ||
    nextSettings.dailyBudgetPerPerson <= 0 ||
    !Number.isSafeInteger(nextSettings.people) ||
    nextSettings.people <= 0 ||
    !Number.isSafeInteger(nextSettings.days) ||
    nextSettings.days <= 0 ||
    nextSettings.days > 31
  ) {
    showError("Введите положительный бюджет, целое число людей и от 1 до 31 дня.");
    return;
  }

  try {
    const nextState = { ...state, settings: nextSettings, menu: null };
    persist(nextState);
    generateAndSaveMenu();
    elements.appStatus.innerHTML =
      '<strong class="plan-ready">Ваш план питания готов!</strong><span>Ваше меню составлено. Результат находится ниже.</span>';
    elements.menuSummary.textContent =
      "Ваше меню составлено. Результат находится ниже.";
    clearError();
    requestAnimationFrame(() => {
      const menuSection = document.getElementById("menu");
      const previousScrollBehavior = document.documentElement.style.scrollBehavior;
      document.documentElement.style.scrollBehavior = "auto";
      menuSection.scrollIntoView({ block: "start" });
      document.documentElement.style.scrollBehavior = previousScrollBehavior;
    });
  } catch (error) {
    showError(`Не удалось обновить план: ${messageOf(error)}`);
  }
});

elements.generateMenu.addEventListener("click", () => {
  try {
    generateAndSaveMenu();
    elements.appStatus.textContent = "Меню составлено заново.";
    clearError();
  } catch (error) {
    showError(`Не удалось составить меню: ${messageOf(error)}`);
  }
});

elements.menuGrid.addEventListener("change", (event) => {
  const select = event.target.closest("[data-menu-day][data-meal-type]");
  if (!select || !catalog) {
    return;
  }
  try {
    const menu = replaceMeal(state.menu, {
      day: Number(select.dataset.menuDay),
      mealType: select.dataset.mealType,
      recipeId: select.value,
      recipes: catalog.recipes,
    });
    const nextState = { ...state, menu };
    persist(nextState);
    recalculate();
    elements.appStatus.textContent = "Блюдо заменено.";
    clearError();
  } catch (error) {
    showError(`Не удалось заменить блюдо: ${messageOf(error)}`);
  }
});

elements.productSearch.addEventListener("input", renderProductCatalog);

elements.pantryProduct.addEventListener("change", updatePantryUnitOptions);
elements.pantryForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!elements.pantryForm.reportValidity() || !catalog) {
    return;
  }
  const product = catalog.products.find((item) => item.id === elements.pantryProduct.value);
  if (!product) {
    showError("Выбранный продукт отсутствует в каталоге.");
    return;
  }
  try {
    const quantity = Number(elements.pantryQuantity.value);
    const unit = elements.pantryUnit.value;
    quantityToBase(quantity, unit, product.baseUnit);
    const pantry = [
      ...state.pantry.filter((item) => item.productId !== product.id),
      { productId: product.id, quantity, unit },
    ];
    persist({ ...state, pantry });
    elements.pantryQuantity.value = "";
    recalculate();
    elements.appStatus.textContent = `Запас «${product.name}» сохранён.`;
    clearError();
  } catch (error) {
    showError(`Не удалось сохранить домашний запас: ${messageOf(error)}`);
  }
});

elements.pantryList.addEventListener("click", (event) => {
  const button = event.target.closest("[data-remove-stock]");
  if (!button) {
    return;
  }
  const productId = button.dataset.removeStock;
  try {
    persist({
      ...state,
      pantry: state.pantry.filter((item) => item.productId !== productId),
    });
    recalculate();
    elements.appStatus.textContent = "Продукт удалён из домашних запасов.";
    clearError();
  } catch (error) {
    showError(`Не удалось удалить домашний запас: ${messageOf(error)}`);
  }
});

elements.priceFeedFile.addEventListener("change", async () => {
  const file = elements.priceFeedFile.files[0];
  if (!file || !baseCatalog) {
    return;
  }
  try {
    assertPriceFeedFileSize(file.size);
    const feed = parsePriceFeed(await file.text(), baseCatalog);
    const feeds = saveImportedPriceFeed(feed, baseCatalog);
    catalog = applyImportedPriceFeeds(baseCatalog, feeds);
    populatePriceStatus(feeds);
    renderProductCatalog();
    recalculate();
    elements.appStatus.textContent = "Прайс проверен и сохранён в этом браузере.";
    clearError();
  } catch (error) {
    showError(`Не удалось импортировать прайс: ${messageOf(error)}`);
  } finally {
    elements.priceFeedFile.value = "";
  }
});

function restoreSavedState() {
  inputState(state);
  try {
    state = loadState();
    inputState(state);
  } catch (error) {
    showError(`Не удалось загрузить сохранённые данные: ${messageOf(error)}`);
    savedStateLoadFailed = true;
  }
}

async function initialize() {
  restoreSavedState();
  try {
    baseCatalog = await loadCatalog();
  } catch (error) {
    elements.catalogStatus.textContent = `Не удалось загрузить каталог: ${messageOf(error)}`;
    showError(`Ошибка загрузки каталога: ${messageOf(error)}`);
    return;
  }

  let feeds = [];
  try {
    feeds = loadImportedPriceFeeds(baseCatalog);
  } catch (error) {
    elements.priceImportStatus.textContent = "Не удалось прочитать сохранённые импорты.";
    showError(`Ошибка сохранённых прайсов: ${messageOf(error)}`);
  }
  catalog = applyImportedPriceFeeds(baseCatalog, feeds);
  initChatAssistant({ catalog });
  initRecipeGallery();
  renderProductCatalog();
  elements.catalogStatus.textContent =
    `${catalog.products.length} продуктов · ${catalog.recipes.length} рецептов. Базовые цены демонстрационные; импортированные предложения помечены отдельно.`;
  populatePriceStatus(feeds);

  if (!isMenuUsable(state.menu)) {
    if (state.menu !== null) {
      elements.appStatus.textContent = "Сохранённое меню устарело; сформирован новый план.";
    }
    try {
      generateAndSaveMenu({ persistChanges: !savedStateLoadFailed });
    } catch (error) {
      showError(`Не удалось составить меню: ${messageOf(error)}`);
    }
  } else {
    elements.menuSummary.textContent =
      `Сохранённое меню на ${state.settings.days} ${plural(state.settings.days, "days")}. ` +
      "Изменяйте блюда в карточках, чтобы пересчитать корзину.";
    try {
      recalculate();
    } catch (error) {
      showError(`Не удалось рассчитать покупки: ${messageOf(error)}`);
    }
  }
}

await initialize();

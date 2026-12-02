const DISHES = [
  { name: "Борщ", category: "soups", categoryName: "Супы", time: 90, description: "Нарежьте свёклу, капусту, картофель и морковь. Варите овощи в бульоне до мягкости, добавьте томат и зелень." },
  { name: "Щи", category: "soups", categoryName: "Супы", time: 75, description: "Нашинкуйте капусту, нарежьте картофель и морковь. Варите их в бульоне до мягкости, затем добавьте зелень." },
  { name: "Гороховый суп", category: "soups", categoryName: "Супы", time: 80, description: "Заранее замочите горох и варите его до мягкости с картофелем и морковью. Добавьте обжаренный лук и приправьте по вкусу." },
  { name: "Картофель с котлетами", category: "mains", categoryName: "Основные блюда", time: 50, description: "Отварите картофель и подайте его с зеленью или маслом. Котлеты из мясного фарша с луком обжарьте до румяной корочки и готовности." },
  { name: "Плов", category: "mains", categoryName: "Основные блюда", time: 70, description: "Обжарьте мясо с луком и морковью, добавьте специи. Засыпьте промытый рис, влейте воду и томите под крышкой до готовности." },
  { name: "Тефтели", category: "mains", categoryName: "Основные блюда", time: 45, description: "Смешайте фарш с рисом или сухарями и сформируйте небольшие шарики. Потушите их в томатном соусе до полной готовности." },
  { name: "Курица с овощами", category: "mains", categoryName: "Основные блюда", time: 40, description: "Нарежьте курицу и овощи, добавьте соль и специи. Обжарьте кусочки, затем тушите под крышкой до готовности." },
  { name: "Оливье", category: "salads", categoryName: "Салаты", time: 45, description: "Отварите картофель, морковь и яйца, затем полностью остудите. Нарежьте кубиками с огурцами и горошком, заправьте по вкусу." },
  { name: "Салат «Цезарь»", category: "salads", categoryName: "Салаты", time: 25, description: "Обжарьте куриное филе и нарежьте его, листья салата промойте и обсушите. Добавьте сухарики, сыр и заправку перед подачей." },
  { name: "Овощные салаты", category: "salads", categoryName: "Салаты", time: 15, description: "Нарежьте свежие помидоры, огурцы и зелень. Заправьте маслом или лёгким соусом и перемешайте перед подачей." },
  { name: "Рис с зеленью", category: "sides", categoryName: "Гарниры", time: 25, description: "Промойте рис и варите в подсоленной воде до мягкости. Слейте лишнюю воду, добавьте немного масла и свежую зелень." },
  { name: "Сырники", category: "desserts", categoryName: "Десерты", time: 25, description: "Смешайте творог с яйцом и небольшим количеством муки, сформируйте лепёшки. Обжарьте с двух сторон до золотистой корочки." },
  { name: "Блины", category: "desserts", categoryName: "Десерты", time: 35, description: "Смешайте муку, молоко и яйца в жидкое тесто и дайте ему немного постоять. Выпекайте тонкие блины на слегка смазанной сковороде." },
  { name: "Запеканка", category: "desserts", categoryName: "Десерты", time: 55, description: "Смешайте творог с яйцом, сахаром и манкой, добавьте изюм. Выложите массу в форму и запекайте до золотистой поверхности." },
];

function createDishCard(dish) {
  const card = document.createElement("article");
  card.className = "recipe-gallery-card";
  card.dataset.category = dish.category;

  const body = document.createElement("div");
  body.className = "recipe-gallery-body";
  const category = document.createElement("span");
  category.className = "recipe-gallery-category";
  category.textContent = dish.categoryName;
  const title = document.createElement("h3");
  title.textContent = dish.name;
  const description = document.createElement("p");
  description.textContent = dish.description;
  const time = document.createElement("span");
  time.className = "recipe-gallery-time";
  time.textContent = `${dish.time} минут`;
  body.append(category, title, description, time);
  card.append(body);
  return card;
}

export function initRecipeGallery() {
  const grid = document.getElementById("recipe-gallery-grid");
  if (!grid) return;

  const filters = document.querySelector(".recipe-filters");
  grid.replaceChildren(...DISHES.map(createDishCard));
  filters?.addEventListener("click", (event) => {
    const button = event.target.closest("[data-recipe-filter]");
    if (!button) return;

    filters.querySelectorAll("[data-recipe-filter]").forEach((filter) => {
      const active = filter === button;
      filter.classList.toggle("is-active", active);
      filter.setAttribute("aria-pressed", String(active));
    });

    const selected = button.dataset.recipeFilter;
    grid.querySelectorAll(".recipe-gallery-card").forEach((card) => {
      card.hidden = selected !== "all" && card.dataset.category !== selected;
    });
  });
}

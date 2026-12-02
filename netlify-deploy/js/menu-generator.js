import { quantityToBase } from "./units.js";

const MEAL_TYPES = ["breakfast", "lunch", "dinner"];

function assertPositiveNumber(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} должно быть конечным числом больше нуля.`);
  }
}

function indexProducts(products) {
  return new Map(products.map((product) => [product.id, product]));
}

function recipeCostPerPerson(recipe, productsById) {
  assertPositiveNumber(recipe.servings, `Порции рецепта "${recipe.name}"`);
  let cost = 0;
  for (const ingredient of recipe.ingredients) {
    const product = productsById.get(ingredient.productId);
    if (!product) {
      throw new Error(`В рецепте "${recipe.name}" отсутствует продукт "${ingredient.productId}".`);
    }
    if (!Number.isFinite(ingredient.quantity) || ingredient.quantity <= 0) {
      throw new Error(`В рецепте "${recipe.name}" найдено некорректное количество ингредиента.`);
    }
    if (!Array.isArray(product.offers) || product.offers.length === 0) {
      throw new Error(`Для продукта "${product.name}" отсутствуют цены.`);
    }
    const ingredientQuantity = quantityToBase(
      ingredient.quantity,
      ingredient.unit,
      product.baseUnit
    );
    let bestUnitPrice = Infinity;
    for (const offer of product.offers) {
      const packageQuantity = quantityToBase(
        offer.packageQuantity,
        offer.packageUnit,
        product.baseUnit
      );
      assertPositiveNumber(offer.price, `Цена "${product.name}"`);
      bestUnitPrice = Math.min(bestUnitPrice, offer.price / packageQuantity);
    }
    if (!Number.isFinite(bestUnitPrice)) {
      throw new Error(`Для продукта "${product.name}" не удалось определить цену.`);
    }
    cost += (ingredientQuantity / recipe.servings) * bestUnitPrice;
  }
  if (!Number.isFinite(cost)) {
    throw new Error(`Не удалось рассчитать стоимость рецепта "${recipe.name}".`);
  }
  return cost;
}

function buildDailyCombinations(recipesByMeal, recipeCosts) {
  const combinations = [];
  for (const breakfast of recipesByMeal.breakfast) {
    for (const lunch of recipesByMeal.lunch) {
      for (const dinner of recipesByMeal.dinner) {
        const recipeIds = [breakfast.id, lunch.id, dinner.id];
        combinations.push({
          meals: { breakfast: breakfast.id, lunch: lunch.id, dinner: dinner.id },
          costPerPerson: recipeIds.reduce((total, id) => total + recipeCosts.get(id), 0),
          recipeIds,
        });
        if (!Number.isFinite(combinations[combinations.length - 1].costPerPerson)) {
          throw new Error("Стоимость комбинации меню выходит за допустимые числовые пределы.");
        }
      }
    }
  }
  return combinations;
}

export function generateMenu({ recipes, products, people, days, dailyBudgetPerPerson }) {
  assertPositiveNumber(people, "Количество людей");
  assertPositiveNumber(days, "Количество дней");
  assertPositiveNumber(dailyBudgetPerPerson, "Бюджет на человека в день");
  if (!Number.isSafeInteger(people) || !Number.isSafeInteger(days)) {
    throw new Error("Количество людей и дней должно быть целым числом.");
  }
  if (days > 31) {
    throw new Error("Меню можно составить максимум на 31 день.");
  }
  if (!Array.isArray(recipes) || !Array.isArray(products)) {
    throw new Error("Для генерации меню нужны массивы рецептов и продуктов.");
  }

  const productsById = indexProducts(products);
  const recipesByMeal = Object.fromEntries(MEAL_TYPES.map((meal) => [meal, []]));
  const recipeCosts = new Map();
  for (const recipe of recipes) {
    if (!recipesByMeal[recipe.mealType]) {
      throw new Error(`Неизвестный тип приёма пищи у рецепта "${recipe.name}".`);
    }
    recipesByMeal[recipe.mealType].push(recipe);
    recipeCosts.set(recipe.id, recipeCostPerPerson(recipe, productsById));
  }
  for (const mealType of MEAL_TYPES) {
    if (recipesByMeal[mealType].length === 0) {
      throw new Error(`Нельзя составить меню: нет рецептов для "${mealType}".`);
    }
  }

  const combinations = buildDailyCombinations(recipesByMeal, recipeCosts);
  const counts = new Map();
  let previousRecipeIds = new Set();
  let estimatedCostPerPerson = 0;
  const menuDays = [];
  const leastCostPerDay = Math.min(...combinations.map((combination) => combination.costPerPerson));
  const canMeetDailyBudget = leastCostPerDay <= dailyBudgetPerPerson;
  const repetitionPenalty = Math.max(0.01, Math.min(dailyBudgetPerPerson * 0.04, leastCostPerDay * 0.35));

  for (let day = 1; day <= days; day += 1) {
    const affordableCombinations = combinations.filter(
      (combination) => combination.costPerPerson <= dailyBudgetPerPerson
    );
    const candidates = affordableCombinations.length > 0 ? affordableCombinations : combinations;
    const selected = candidates
      .map((combination) => {
        const repeatedScore = combination.recipeIds.reduce(
          (total, id) => total + (counts.get(id) || 0) * repetitionPenalty,
          0
        );
        const yesterdayScore = combination.recipeIds.reduce(
          (total, id) => total + (previousRecipeIds.has(id) ? repetitionPenalty : 0),
          0
        );
        return {
          ...combination,
          score: combination.costPerPerson + repeatedScore + yesterdayScore,
        };
      })
      .sort((left, right) => left.score - right.score || left.costPerPerson - right.costPerPerson)[0];

    for (const recipeId of selected.recipeIds) {
      counts.set(recipeId, (counts.get(recipeId) || 0) + 1);
    }
    previousRecipeIds = new Set(selected.recipeIds);
    estimatedCostPerPerson += selected.costPerPerson;
    menuDays.push({ day, meals: selected.meals });
  }

  const estimatedUsedCost = estimatedCostPerPerson * people;
  if (!Number.isFinite(estimatedUsedCost)) {
    throw new Error("Стоимость меню выходит за допустимые числовые пределы.");
  }
  return {
    days: menuDays,
    estimatedUsedCost,
    estimatedCostPerPerson,
    canMeetDailyBudget,
  };
}

export function replaceMeal(menuDays, { day, mealType, recipeId, recipes }) {
  if (!MEAL_TYPES.includes(mealType)) {
    throw new Error(`Неизвестный тип приёма пищи "${mealType}".`);
  }
  const recipe = recipes.find((item) => item.id === recipeId);
  if (!recipe || recipe.mealType !== mealType) {
    throw new Error("Выбранный рецепт не подходит для этого приёма пищи.");
  }
  if (!Number.isInteger(day) || day < 1) {
    throw new Error("Номер дня должен быть целым числом больше нуля.");
  }
  let found = false;
  const updatedDays = menuDays.map((menuDay) => {
    if (menuDay.day !== day) {
      return menuDay;
    }
    found = true;
    return {
      ...menuDay,
      meals: { ...menuDay.meals, [mealType]: recipeId },
    };
  });
  if (!found) {
    throw new Error(`В меню отсутствует день ${day}.`);
  }
  return updatedDays;
}

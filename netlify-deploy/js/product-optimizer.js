import { quantityToBase, roundQuantity } from "./units.js";

const MEAL_TYPES = ["breakfast", "lunch", "dinner"];

function assertPositiveInteger(value, label) {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`${label} должно быть целым числом больше нуля.`);
  }
}

function assertPositiveQuantity(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label} должно быть конечным числом больше нуля.`);
  }
}

export function aggregateIngredients({ menuDays, recipes, products, people, pantry = [] }) {
  assertPositiveInteger(people, "Количество людей");
  if (!Array.isArray(menuDays) || menuDays.length === 0) {
    throw new Error("Сначала сформируйте меню.");
  }
  if (!Array.isArray(recipes) || !Array.isArray(products) || !Array.isArray(pantry)) {
    throw new Error("Меню, каталог и домашние запасы должны быть массивами.");
  }

  const productsById = new Map(products.map((product) => [product.id, product]));
  const recipesById = new Map(recipes.map((recipe) => [recipe.id, recipe]));
  const totals = new Map();
  for (const product of products) {
    if (!Array.isArray(product.offers) || product.offers.length === 0) {
      throw new Error(`У продукта "${product.name}" отсутствуют цены.`);
    }
  }

  for (const menuDay of menuDays) {
    if (!menuDay.meals || typeof menuDay.meals !== "object") {
      throw new Error(`В меню на день ${menuDay.day} отсутствуют приёмы пищи.`);
    }
    for (const mealType of MEAL_TYPES) {
      const recipeId = menuDay.meals[mealType];
      const recipe = recipesById.get(recipeId);
      if (!recipe || recipe.mealType !== mealType) {
        throw new Error(`Для дня ${menuDay.day} не найден рецепт для "${mealType}".`);
      }
      assertPositiveQuantity(recipe.servings, `Порции рецепта "${recipe.name}"`);
      for (const ingredient of recipe.ingredients) {
        const product = productsById.get(ingredient.productId);
        if (!product) {
          throw new Error(
            `В рецепте "${recipe.name}" отсутствует продукт "${ingredient.productId}".`
          );
        }
        assertPositiveQuantity(ingredient.quantity, `Количество "${product.name}" в рецепте`);
        const ingredientQuantity = quantityToBase(
          ingredient.quantity,
          ingredient.unit,
          product.baseUnit
        );
        const plannedAmount = (ingredientQuantity * people) / recipe.servings;
        if (!Number.isFinite(plannedAmount) || plannedAmount <= 0) {
          throw new Error(`Количество "${product.name}" выходит за допустимые числовые пределы.`);
        }
        const plannedQuantity = roundQuantity(plannedAmount);
        const current = totals.get(product.id) || {
          product,
          requiredQuantity: 0,
          pantryQuantity: 0,
        };
        current.requiredQuantity = roundQuantity(current.requiredQuantity + plannedQuantity);
        if (!Number.isFinite(current.requiredQuantity)) {
          throw new Error(`Общее количество "${product.name}" выходит за допустимые пределы.`);
        }
        totals.set(product.id, current);
      }
    }
  }

  for (const stock of pantry) {
    const product = productsById.get(stock.productId);
    if (!product) {
      throw new Error(`В домашних запасах отсутствует продукт "${stock.productId}".`);
    }
    assertPositiveQuantity(stock.quantity, `Домашний запас "${product.name}"`);
    const stockQuantity = quantityToBase(stock.quantity, stock.unit, product.baseUnit);
    const current = totals.get(product.id);
    if (current) {
      current.pantryQuantity = roundQuantity(current.pantryQuantity + stockQuantity);
      if (!Number.isFinite(current.pantryQuantity)) {
        throw new Error(`Домашний запас "${product.name}" выходит за допустимые пределы.`);
      }
    }
  }

  return [...totals.values()]
    .map(({ product, requiredQuantity, pantryQuantity }) => {
      const pantryUsed = roundQuantity(Math.min(requiredQuantity, pantryQuantity));
      return {
        productId: product.id,
        productName: product.name,
        baseUnit: product.baseUnit,
        requiredQuantity,
        pantryQuantity,
        pantryUsed,
        purchaseQuantity: roundQuantity(Math.max(0, requiredQuantity - pantryUsed)),
      };
    })
    .sort((left, right) => left.productName.localeCompare(right.productName, "ru"));
}

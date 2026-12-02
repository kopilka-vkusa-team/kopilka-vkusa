import { areCompatibleUnits, isSupportedUnit, quantityToBase } from "./units.js";

const REQUIRED_STORE_IDS = new Set(["pyaterochka", "magnit"]);
const REQUIRED_MEAL_TYPES = new Set(["breakfast", "lunch", "dinner"]);

function assertRecord(value, label) {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label}: ожидался объект.`);
  }
}

function assertNonEmptyString(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`${label}: значение должно быть непустой строкой.`);
  }
}

function assertPositiveNumber(value, label) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
    throw new Error(`${label}: значение должно быть конечным числом больше нуля.`);
  }
}

function assertUnit(value, label) {
  if (!isSupportedUnit(value)) {
    throw new Error(`${label}: неизвестная единица измерения "${value}".`);
  }
}

function assertUniqueIds(items, label) {
  const ids = new Set();
  for (const item of items) {
    assertNonEmptyString(item.id, `${label}.id`);
    if (ids.has(item.id)) {
      throw new Error(`${label}: повторяется id "${item.id}".`);
    }
    ids.add(item.id);
  }
  return ids;
}

export function validateCatalogData(productsData, recipesData) {
  assertRecord(productsData, "Каталог продуктов");
  assertRecord(recipesData, "Каталог рецептов");
  if (productsData.schemaVersion !== 1 || recipesData.schemaVersion !== 1) {
    throw new Error("Неподдерживаемая версия схемы каталога или рецептов.");
  }
  if (productsData.currency !== "RUB") {
    throw new Error('Для демонстрационного каталога ожидается валюта "RUB".');
  }
  assertNonEmptyString(productsData.priceNotice, "products.priceNotice");
  assertRecord(productsData.priceSource, "products.priceSource");
  if (productsData.priceSource.kind !== "demo") {
    throw new Error("Базовый каталог должен быть явно помечен как демонстрационный.");
  }
  assertNonEmptyString(productsData.priceSource.label, "products.priceSource.label");

  if (!Array.isArray(productsData.stores) || !Array.isArray(productsData.products)) {
    throw new Error("Каталог продуктов должен содержать массивы stores и products.");
  }
  if (!Array.isArray(recipesData.recipes)) {
    throw new Error("Каталог рецептов должен содержать массив recipes.");
  }
  if (productsData.products.length === 0 || recipesData.recipes.length === 0) {
    throw new Error("Каталог должен содержать продукты и рецепты.");
  }

  const storeIds = assertUniqueIds(productsData.stores, "Магазины");
  if (
    storeIds.size !== REQUIRED_STORE_IDS.size ||
    [...REQUIRED_STORE_IDS].some((id) => !storeIds.has(id))
  ) {
    throw new Error("В каталоге должны быть магазины Пятёрочка и Магнит.");
  }
  for (const store of productsData.stores) {
    assertNonEmptyString(store.name, `Магазин ${store.id}.name`);
  }

  const productIds = assertUniqueIds(productsData.products, "Продукты");
  const productsById = new Map();
  for (const product of productsData.products) {
    assertNonEmptyString(product.name, `Продукт ${product.id}.name`);
    if (!["g", "ml", "pcs"].includes(product.baseUnit)) {
      throw new Error(`Продукт "${product.id}" должен использовать базовую единицу g, ml или pcs.`);
    }
    if (!Array.isArray(product.offers) || product.offers.length === 0) {
      throw new Error(`У продукта "${product.id}" отсутствуют предложения с ценами.`);
    }

    const offeredStoreIds = new Set();
    const offerKeys = new Set();
    for (const offer of product.offers) {
      assertRecord(offer, `Предложение продукта ${product.id}`);
      if (!storeIds.has(offer.storeId)) {
        throw new Error(`У продукта "${product.id}" указан неизвестный магазин.`);
      }
      assertPositiveNumber(offer.packageQuantity, `Упаковка ${product.id}.packageQuantity`);
      assertUnit(offer.packageUnit, `Упаковка ${product.id}.packageUnit`);
      if (!areCompatibleUnits(offer.packageUnit, product.baseUnit)) {
        throw new Error(`Единица упаковки продукта "${product.id}" несовместима с baseUnit.`);
      }
      assertPositiveNumber(offer.price, `Цена продукта ${product.id} в ${offer.storeId}`);
      const basePackageQuantity = quantityToBase(
        offer.packageQuantity,
        offer.packageUnit,
        product.baseUnit
      );
      const offerKey = `${offer.storeId}:${basePackageQuantity}:${product.baseUnit}`;
      if (offerKeys.has(offerKey)) {
        throw new Error(`У продукта "${product.id}" повторяется вариант упаковки ${offerKey}.`);
      }
      offerKeys.add(offerKey);
      offeredStoreIds.add(offer.storeId);
    }

    for (const storeId of REQUIRED_STORE_IDS) {
      if (!offeredStoreIds.has(storeId)) {
        throw new Error(`Для продукта "${product.id}" отсутствует цена в магазине ${storeId}.`);
      }
    }
    productsById.set(product.id, product);
  }

  assertUniqueIds(recipesData.recipes, "Рецепты");
  const foundMealTypes = new Set();
  for (const recipe of recipesData.recipes) {
    assertNonEmptyString(recipe.name, `Рецепт ${recipe.id}.name`);
    if (!REQUIRED_MEAL_TYPES.has(recipe.mealType)) {
      throw new Error(`У рецепта "${recipe.id}" неизвестный тип приёма пищи.`);
    }
    foundMealTypes.add(recipe.mealType);
    assertPositiveNumber(recipe.servings, `Рецепт ${recipe.id}.servings`);
    assertPositiveNumber(recipe.prepMinutes, `Рецепт ${recipe.id}.prepMinutes`);
    if (!Array.isArray(recipe.instructions) || recipe.instructions.length === 0) {
      throw new Error(`У рецепта "${recipe.id}" отсутствуют шаги приготовления.`);
    }
    for (const instruction of recipe.instructions) {
      assertNonEmptyString(instruction, `Шаг приготовления рецепта ${recipe.id}`);
    }
    if (!Array.isArray(recipe.ingredients) || recipe.ingredients.length === 0) {
      throw new Error(`У рецепта "${recipe.id}" нет ингредиентов.`);
    }
    for (const ingredient of recipe.ingredients) {
      assertRecord(ingredient, `Ингредиент рецепта ${recipe.id}`);
      assertPositiveNumber(ingredient.quantity, `Ингредиент ${recipe.id}.quantity`);
      assertUnit(ingredient.unit, `Ингредиент ${recipe.id}.unit`);
      if (!productIds.has(ingredient.productId)) {
        throw new Error(
          `В рецепте "${recipe.id}" указан отсутствующий продукт "${ingredient.productId}".`
        );
      }
      const product = productsById.get(ingredient.productId);
      if (!areCompatibleUnits(ingredient.unit, product.baseUnit)) {
        throw new Error(
          `Единица ингредиента "${ingredient.productId}" в рецепте "${recipe.id}" ` +
            "несовместима с базовой единицей продукта."
        );
      }
    }
  }
  for (const mealType of REQUIRED_MEAL_TYPES) {
    if (!foundMealTypes.has(mealType)) {
      throw new Error(`В каталоге нет рецептов для приёма пищи "${mealType}".`);
    }
  }

  return {
    schemaVersion: 1,
    currency: productsData.currency,
    priceNotice: productsData.priceNotice,
    priceSource: productsData.priceSource,
    stores: productsData.stores,
    products: productsData.products,
    recipes: recipesData.recipes,
  };
}

async function fetchJson(url, label) {
  let response;
  try {
    response = await fetch(url);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${label}: не удалось загрузить ${url.pathname}. Откройте приложение через HTTP(S), ` +
        `а не как локальный file:// файл. (${detail})`
    );
  }
  if (!response.ok) {
    throw new Error(`${label}: сервер вернул HTTP ${response.status}.`);
  }
  try {
    return await response.json();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${label}: не удалось прочитать JSON (${detail}).`);
  }
}

export async function loadCatalog() {
  const productsUrl = new URL("../data/products.json", import.meta.url);
  const recipesUrl = new URL("../data/recipes.json", import.meta.url);
  const [productsData, recipesData] = await Promise.all([
    fetchJson(productsUrl, "Каталог продуктов"),
    fetchJson(recipesUrl, "Каталог рецептов"),
  ]);
  return validateCatalogData(productsData, recipesData);
}

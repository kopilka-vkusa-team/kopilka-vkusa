import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { calculateBudget } from "../js/budget-calculator.js";
import { validateCatalogData } from "../js/catalog.js";
import { comparePrices } from "../js/price-comparator.js";
import { aggregateIngredients } from "../js/product-optimizer.js";
import {
  applyImportedPriceFeeds,
  assertPriceFeedFileSize,
  loadImportedPriceFeeds,
  MAX_PRICE_FEED_BYTES,
  parsePriceFeed,
  PRICE_FEEDS_KEY,
  saveImportedPriceFeed,
} from "../js/price-importer.js";
import { createDefaultState, loadState, saveState, STORAGE_KEY } from "../js/storage.js";
import { quantityToBase } from "../js/units.js";

const productsData = JSON.parse(
  await readFile(new URL("../data/products.json", import.meta.url), "utf8")
);
const recipesData = JSON.parse(
  await readFile(new URL("../data/recipes.json", import.meta.url), "utf8")
);
const catalog = validateCatalogData(productsData, recipesData);

function makeFeed(overrides = {}) {
  return {
    schemaVersion: 1,
    storeId: "magnit",
    currency: "RUB",
    sourceName: "Тестовый источник",
    region: "Тестовый регион",
    capturedAt: "2026-11-29T12:00:00+03:00",
    offers: [
      {
        productId: "rice",
        packageQuantity: 1,
        packageUnit: "kg",
        price: 100,
      },
    ],
    ...overrides,
  };
}

function makeStorage(initial = {}, { getError, setError } = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem(key) {
      if (getError) {
        throw getError;
      }
      return values.has(key) ? values.get(key) : null;
    },
    setItem(key, value) {
      if (setError) {
        throw setError;
      }
      values.set(key, String(value));
    },
  };
}

async function withStorage(storage, callback) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    value: storage,
  });
  try {
    return await callback();
  } finally {
    if (descriptor) {
      Object.defineProperty(globalThis, "localStorage", descriptor);
    } else {
      delete globalThis.localStorage;
    }
  }
}

test("ingredients scale by people, servings, and days before home stock is deducted", () => {
  const products = [
    {
      id: "rice",
      name: "Рис",
      baseUnit: "g",
      offers: [
        { storeId: "pyaterochka", packageQuantity: 500, packageUnit: "g", price: 10 },
        { storeId: "magnit", packageQuantity: 1000, packageUnit: "g", price: 15 },
      ],
    },
  ];
  const recipes = [
    { id: "breakfast", mealType: "breakfast", name: "Завтрак", servings: 2, ingredients: [{ productId: "rice", quantity: 200, unit: "g" }] },
    { id: "lunch", mealType: "lunch", name: "Обед", servings: 2, ingredients: [{ productId: "rice", quantity: 100, unit: "g" }] },
    { id: "dinner", mealType: "dinner", name: "Ужин", servings: 2, ingredients: [{ productId: "rice", quantity: 50, unit: "g" }] },
  ];
  const menuDays = [1, 2].map((day) => ({
    day,
    meals: { breakfast: "breakfast", lunch: "lunch", dinner: "dinner" },
  }));

  const [rice] = aggregateIngredients({
    menuDays,
    recipes,
    products,
    people: 3,
    pantry: [{ productId: "rice", quantity: 0.5, unit: "kg" }],
  });

  assert.equal(rice.requiredQuantity, 1050);
  assert.equal(rice.pantryQuantity, 500);
  assert.equal(rice.pantryUsed, 500);
  assert.equal(rice.purchaseQuantity, 550);
});

test("home stock greater than recipe demand results in no purchase", () => {
  const [rice] = aggregateIngredients({
    menuDays: [{ day: 1, meals: { breakfast: "b", lunch: "l", dinner: "d" } }],
    recipes: [
      { id: "b", mealType: "breakfast", name: "З", servings: 1, ingredients: [{ productId: "rice", quantity: 100, unit: "g" }] },
      { id: "l", mealType: "lunch", name: "О", servings: 1, ingredients: [{ productId: "rice", quantity: 100, unit: "g" }] },
      { id: "d", mealType: "dinner", name: "У", servings: 1, ingredients: [{ productId: "rice", quantity: 100, unit: "g" }] },
    ],
    products: [{
      id: "rice",
      name: "Рис",
      baseUnit: "g",
      offers: [{ storeId: "pyaterochka" }],
    }],
    people: 1,
    pantry: [{ productId: "rice", quantity: 1, unit: "kg" }],
  });

  assert.equal(rice.requiredQuantity, 300);
  assert.equal(rice.pantryUsed, 300);
  assert.equal(rice.purchaseQuantity, 0);
});

test("ingredient aggregation rejects stock in an incompatible unit", () => {
  const product = {
    id: "rice",
    name: "Рис",
    baseUnit: "g",
    offers: [{ storeId: "pyaterochka" }],
  };
  assert.throws(
    () =>
      aggregateIngredients({
        menuDays: [{ day: 1, meals: { breakfast: "b", lunch: "l", dinner: "d" } }],
        recipes: [
          { id: "b", mealType: "breakfast", name: "З", servings: 1, ingredients: [{ productId: "rice", quantity: 1, unit: "g" }] },
          { id: "l", mealType: "lunch", name: "О", servings: 1, ingredients: [{ productId: "rice", quantity: 1, unit: "g" }] },
          { id: "d", mealType: "dinner", name: "У", servings: 1, ingredients: [{ productId: "rice", quantity: 1, unit: "g" }] },
        ],
        products: [product],
        people: 1,
        pantry: [{ productId: "rice", quantity: 1, unit: "l" }],
      }),
    /нельзя преобразовать/
  );
});

test("positive quantities that round to zero in base units are rejected", () => {
  assert.throws(() => quantityToBase(0.0001, "g", "g"), /слишком мало/);
  assert.equal(quantityToBase(0, "g", "g", { allowZero: true }), 0);
});

test("package counts round up and used plus leftover value reconciles to checkout", () => {
  const product = {
    id: "sugar",
    name: "Сахар",
    baseUnit: "g",
    offers: [
      { storeId: "pyaterochka", packageQuantity: 2, packageUnit: "g", price: 0.05 },
      { storeId: "magnit", packageQuantity: 2, packageUnit: "g", price: 0.1 },
    ],
  };
  const scenarios = comparePrices({
    shoppingList: [{
      productId: "sugar",
      productName: "Сахар",
      baseUnit: "g",
      requiredQuantity: 1,
      pantryQuantity: 0,
      pantryUsed: 0,
      purchaseQuantity: 1,
    }],
    products: [product],
    stores: [
      { id: "pyaterochka", name: "Пятёрочка" },
      { id: "magnit", name: "Магнит" },
    ],
  });

  for (const scenario of scenarios) {
    assert.equal(scenario.items[0].packageCount, 1);
    assert.equal(
      Math.round((scenario.usedCost + scenario.leftoverCost) * 100),
      Math.round(scenario.checkout * 100)
    );
  }
  assert.equal(scenarios[0].checkout, 0.05);
  assert.equal(scenarios[0].usedCost, 0.03);
  assert.equal(scenarios[0].leftoverCost, 0.02);
});

test("quantities larger than one package round up to whole packages", () => {
  const scenarios = comparePrices({
    shoppingList: [{
      productId: "rice",
      productName: "Рис",
      baseUnit: "g",
      requiredQuantity: 550,
      pantryQuantity: 0,
      pantryUsed: 0,
      purchaseQuantity: 550,
    }],
    products: [{
      id: "rice",
      name: "Рис",
      baseUnit: "g",
      offers: [
        { storeId: "pyaterochka", packageQuantity: 500, packageUnit: "g", price: 10 },
        { storeId: "magnit", packageQuantity: 1000, packageUnit: "g", price: 15 },
      ],
    }],
    stores: [
      { id: "pyaterochka", name: "Пятёрочка" },
      { id: "magnit", name: "Магнит" },
    ],
  });

  assert.equal(scenarios[0].items[0].packageCount, 2);
  assert.equal(scenarios[0].items[0].purchasedQuantity, 1000);
  assert.equal(scenarios[0].items[0].leftoverQuantity, 450);
});

test("mixed basket minimizes checkout and breaks ties by lower leftover cost", () => {
  const products = [
    {
      id: "rice",
      name: "Рис",
      baseUnit: "g",
      offers: [
        { storeId: "pyaterochka", packageQuantity: 500, packageUnit: "g", price: 10 },
        { storeId: "magnit", packageQuantity: 1000, packageUnit: "g", price: 5 },
      ],
    },
    {
      id: "beans",
      name: "Фасоль",
      baseUnit: "g",
      offers: [
        { storeId: "pyaterochka", packageQuantity: 500, packageUnit: "g", price: 5 },
        { storeId: "magnit", packageQuantity: 1000, packageUnit: "g", price: 5 },
      ],
    },
  ];
  const shoppingList = products.map((product) => ({
    productId: product.id,
    productName: product.name,
    baseUnit: product.baseUnit,
    requiredQuantity: 500,
    pantryQuantity: 0,
    pantryUsed: 0,
    purchaseQuantity: 500,
  }));
  const scenarios = comparePrices({
    shoppingList,
    products,
    stores: [
      { id: "pyaterochka", name: "Пятёрочка" },
      { id: "magnit", name: "Магнит" },
    ],
  });
  const mixed = scenarios.find((scenario) => scenario.id === "mixed");

  assert.equal(mixed.items.find((item) => item.productId === "rice").storeId, "magnit");
  assert.equal(mixed.items.find((item) => item.productId === "beans").storeId, "pyaterochka");
});

test("negative shopping quantity is rejected", () => {
  assert.throws(
    () =>
      comparePrices({
        shoppingList: [{
          productId: "rice",
          productName: "Рис",
          baseUnit: "g",
          requiredQuantity: 0,
          pantryQuantity: 0,
          pantryUsed: 0,
          purchaseQuantity: -1,
        }],
        products: [{
          id: "rice",
          name: "Рис",
          baseUnit: "g",
          offers: [{ storeId: "pyaterochka", packageQuantity: 1, packageUnit: "g", price: 1 }],
        }],
        stores: [
          { id: "pyaterochka", name: "Пятёрочка" },
          { id: "magnit", name: "Магнит" },
        ],
      }),
    /больше нуля/
  );
});

test("budget uses person-days and checkout values", () => {
  const [scenario] = calculateBudget({
    dailyBudgetPerPerson: 100,
    people: 2,
    days: 3,
    scenarios: [{ name: "Тест", checkout: 450 }],
  }).scenarios;

  assert.equal(scenario.budgetLimit, 600);
  assert.equal(scenario.overspend, 0);
  assert.equal(scenario.cashPerPersonPerDay, 75);
  assert.equal(scenario.withinBudget, true);
  assert.throws(
    () => calculateBudget({ dailyBudgetPerPerson: 0, people: 1, days: 1, scenarios: [] }),
    /больше нуля/
  );
});

test("missing LocalStorage data returns defaults without writing", async () => {
  const storage = makeStorage();
  await withStorage(storage, () => {
    assert.deepEqual(loadState(), createDefaultState());
    assert.equal(storage.values.has(STORAGE_KEY), false);
  });
});

test("corrupt and incompatible saved state is rejected without modifying stored data", async () => {
  for (const serialized of [
    "{broken",
    JSON.stringify({ ...createDefaultState(), schemaVersion: 2 }),
  ]) {
    const storage = makeStorage({ [STORAGE_KEY]: serialized });
    await withStorage(storage, () => {
      assert.throws(() => loadState());
      assert.equal(storage.values.get(STORAGE_KEY), serialized);
    });
  }
});

test("unavailable and full LocalStorage reports errors without replacing existing values", async () => {
  await withStorage(
    makeStorage({}, { getError: new Error("blocked") }),
    () => assert.throws(() => loadState(), /LocalStorage/)
  );

  const original = JSON.stringify(createDefaultState());
  const storage = makeStorage(
    { [STORAGE_KEY]: original },
    { setError: new Error("quota exceeded") }
  );
  await withStorage(storage, () => {
    assert.throws(() => saveState(createDefaultState()), /LocalStorage недоступен или переполнен/);
    assert.equal(storage.values.get(STORAGE_KEY), original);
  });
});

test("empty or malformed price files are rejected", () => {
  assert.throws(() => parsePriceFeed("", catalog), /корректным JSON/);
  assert.throws(() => parsePriceFeed("{", catalog), /корректным JSON/);
});

test("price feed validation rejects unknown products, invalid prices, dates, and units", () => {
  const invalidFeeds = [
    makeFeed({ offers: [{ productId: "unknown", packageQuantity: 1, packageUnit: "kg", price: 1 }] }),
    makeFeed({ offers: [{ productId: "rice", packageQuantity: 1, packageUnit: "kg", price: 0 }] }),
    makeFeed({ offers: [{ productId: "rice", packageQuantity: 1, packageUnit: "kg", price: -1 }] }),
    makeFeed({ capturedAt: "2026-02-30T12:00:00Z" }),
    makeFeed({ offers: [{ productId: "rice", packageQuantity: 1, packageUnit: "l", price: 1 }] }),
    makeFeed({ offers: [{ productId: "rice", packageQuantity: 0.0001, packageUnit: "g", price: 1 }] }),
  ];

  for (const feed of invalidFeeds) {
    assert.throws(() => parsePriceFeed(JSON.stringify(feed), catalog));
  }
});

test("price feed size limit accepts the boundary and rejects larger files", () => {
  assert.doesNotThrow(() => assertPriceFeedFileSize(MAX_PRICE_FEED_BYTES));
  assert.throws(() => assertPriceFeedFileSize(MAX_PRICE_FEED_BYTES + 1), /1 МБ/);
  assert.throws(() => assertPriceFeedFileSize(-1), /размер файла/);
});

test("reimport replaces only that store's feed; invalid import leaves stored prices unchanged", async () => {
  const oldFeed = { ...makeFeed(), sourceName: "Старый источник" };
  const serializedBefore = JSON.stringify([oldFeed]);
  const storage = makeStorage({ [PRICE_FEEDS_KEY]: serializedBefore });

  await withStorage(storage, () => {
    const updated = saveImportedPriceFeed(makeFeed({ sourceName: "Новый источник" }), catalog);
    assert.equal(updated.length, 1);
    assert.equal(updated[0].sourceName, "Новый источник");

    const serializedAfterValid = storage.values.get(PRICE_FEEDS_KEY);
    assert.throws(
      () =>
        saveImportedPriceFeed(
          makeFeed({
            offers: [{ productId: "unknown", packageQuantity: 1, packageUnit: "kg", price: 1 }],
          }),
          catalog
        )
    );
    assert.equal(storage.values.get(PRICE_FEEDS_KEY), serializedAfterValid);
  });
});

test("invalid saved price feed is preserved and blocks overwriting until repaired", async () => {
  const original = "{broken";
  const storage = makeStorage({ [PRICE_FEEDS_KEY]: original });
  await withStorage(storage, () => {
    assert.throws(() => loadImportedPriceFeeds(catalog));
    assert.throws(() => saveImportedPriceFeed(makeFeed(), catalog));
    assert.equal(storage.values.get(PRICE_FEEDS_KEY), original);
  });
});

test("quota failure while importing a price feed preserves the previous feed", async () => {
  const original = JSON.stringify([makeFeed()]);
  const storage = makeStorage(
    { [PRICE_FEEDS_KEY]: original },
    { setError: new Error("quota exceeded") }
  );
  await withStorage(storage, () => {
    assert.throws(
      () => saveImportedPriceFeed(makeFeed({ sourceName: "Следующий источник" }), catalog),
      /LocalStorage/
    );
    assert.equal(storage.values.get(PRICE_FEEDS_KEY), original);
  });
});

test("imported offers replace the matching store and keep the other store's offers", () => {
  const feed = parsePriceFeed(JSON.stringify(makeFeed()), catalog);
  const updatedCatalog = applyImportedPriceFeeds(catalog, [feed]);
  const rice = updatedCatalog.products.find((product) => product.id === "rice");

  assert.equal(rice.offers.filter((offer) => offer.storeId === "magnit").length, 1);
  assert.equal(rice.offers.find((offer) => offer.storeId === "magnit").price, 100);
  assert.equal(rice.offers.some((offer) => offer.storeId === "pyaterochka"), true);
  assert.notEqual(updatedCatalog, catalog);
});

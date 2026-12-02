import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { fileURLToPath } from "node:url";
import {
  acquireMigrationLock,
  assertMigrationTarget,
  createClient,
  releaseMigrationLock,
  sanitizedErrorMessage,
} from "./db-safety.mjs";

const ROOT = new URL("../", import.meta.url);
const EXPECTED_PRODUCTS_HASH = "def87ecce3186b134437366761ee25d24d5a89f6d3d3514f4005a809a0f30df1";
const EXPECTED_RECIPES_HASH = "8665b293f6d8d42cc6cfe154b38f0ea4003044e5d9e0e4e6e95414291502ebcf";
const EXPECTED_COUNTS = Object.freeze({ products: 81, offers: 162, recipes: 44, ingredients: 217, steps: 168 });
const CITY_ID = "00000000-0000-5000-8000-000000000001";
const DEMO_SET_ID = "00000000-0000-5000-8000-000000000002";
const DEMO_SET_KEY = "initial-demo-catalog-v1";

function uuidFor(key) {
  const bytes = createHash("sha1").update(`kopilka-v1:${key}`).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function decimalToMilli(value, label) {
  const text = String(value);
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,3}))?$/.exec(text);
  if (!match) {
    throw new Error(`${label} must be a positive decimal with at most 3 places`);
  }
  const fractional = (match[2] ?? "").padEnd(3, "0");
  const milli = BigInt(match[1]) * 1000n + BigInt(fractional || "0");
  if (milli <= 0n) {
    throw new Error(`${label} must be positive`);
  }
  return milli;
}

function milliToDecimal(value) {
  const whole = value / 1000n;
  const fraction = String(value % 1000n).padStart(3, "0");
  return `${whole}.${fraction}`;
}

function moneyToDecimal(value, label) {
  const text = String(value);
  const match = /^(0|[1-9]\d*)(?:\.(\d{1,2}))?$/.exec(text);
  if (!match) {
    throw new Error(`${label} must be a plain RUB amount with at most 2 decimal places`);
  }
  const cents = BigInt(match[1]) * 100n + BigInt((match[2] ?? "").padEnd(2, "0") || "0");
  if (cents <= 0n || cents > 100000000n) {
    throw new Error(`${label} is outside the allowed package-price range`);
  }
  return `${match[1]}.${(match[2] ?? "").padEnd(2, "0")}`;
}

function baseQuantity(product, offer) {
  const raw = decimalToMilli(offer.packageQuantity, `Package quantity for ${product.id}`);
  const factor =
    (product.baseUnit === "g" && offer.packageUnit === "g") ||
    (product.baseUnit === "ml" && offer.packageUnit === "ml") ||
    (product.baseUnit === "pcs" && offer.packageUnit === "pcs")
      ? 1n
      : (product.baseUnit === "g" && offer.packageUnit === "kg") ||
          (product.baseUnit === "ml" && offer.packageUnit === "l")
        ? 1000n
        : null;
  if (factor === null) {
    throw new Error(`Incompatible package unit ${offer.packageUnit} for ${product.id}/${product.baseUnit}`);
  }
  return milliToDecimal(raw * factor);
}

export function assertEqual(actual, expected, label) {
  if (!isDeepStrictEqual(actual, expected)) {
    throw new Error(`${label} does not match the immutable demo catalog`);
  }
}

function compareById(left, right) {
  return left.id < right.id ? -1 : left.id > right.id ? 1 : 0;
}

async function loadSources() {
  const productBytes = await readFile(fileURLToPath(new URL("data/products.json", ROOT)));
  const recipeBytes = await readFile(fileURLToPath(new URL("data/recipes.json", ROOT)));
  const productHash = createHash("sha256").update(productBytes).digest("hex");
  const recipeHash = createHash("sha256").update(recipeBytes).digest("hex");
  assertEqual(productHash, EXPECTED_PRODUCTS_HASH, "products.json SHA-256");
  assertEqual(recipeHash, EXPECTED_RECIPES_HASH, "recipes.json SHA-256");

  const productData = JSON.parse(productBytes.toString("utf8"));
  const recipeData = JSON.parse(recipeBytes.toString("utf8"));
  if (
    productData.schemaVersion !== 1 ||
    productData.priceSource?.kind !== "demo" ||
    productData.currency !== "RUB" ||
    recipeData.schemaVersion !== 1
  ) {
    throw new Error("Unsupported catalog schema or non-demo source data");
  }
  if (
    productData.products.length !== EXPECTED_COUNTS.products ||
    recipeData.recipes.length !== EXPECTED_COUNTS.recipes ||
    productData.products.reduce((count, product) => count + product.offers.length, 0) !==
      EXPECTED_COUNTS.offers ||
    recipeData.recipes.reduce((count, recipe) => count + recipe.ingredients.length, 0) !==
      EXPECTED_COUNTS.ingredients ||
    recipeData.recipes.reduce((count, recipe) => count + recipe.instructions.length, 0) !==
      EXPECTED_COUNTS.steps
  ) {
    throw new Error("Catalog row counts differ from the approved seed manifest");
  }

  const productIds = productData.products.map((product) => product.id);
  const recipeIds = recipeData.recipes.map((recipe) => recipe.id);
  if (new Set(productIds).size !== EXPECTED_COUNTS.products) {
    throw new Error("Duplicate product IDs in source catalog");
  }
  if (new Set(recipeIds).size !== EXPECTED_COUNTS.recipes) {
    throw new Error("Duplicate recipe IDs in source catalog");
  }
  const productIdSet = new Set(productIds);
  for (const recipe of recipeData.recipes) {
    if (!Array.isArray(recipe.instructions) || recipe.instructions.length === 0) {
      throw new Error(`Recipe ${recipe.id} has no preparation instructions`);
    }
    for (const ingredient of recipe.ingredients) {
      if (!productIdSet.has(ingredient.productId)) {
        throw new Error(`Recipe ${recipe.id} references unknown product ${ingredient.productId}`);
      }
      if (!["g", "kg", "ml", "l", "pcs"].includes(ingredient.unit)) {
        throw new Error(`Recipe ${recipe.id} has unsupported unit ${ingredient.unit}`);
      }
    }
  }

  return {
    productData,
    recipeData,
    manifest: { products: productHash, recipes: recipeHash },
  };
}

async function insertAndAssert(client, sql, values, verifySql, verifyValues, expected, label) {
  await client.query(sql, values);
  const result = await client.query(verifySql, verifyValues);
  assertEqual(result.rows, expected, label);
}

export async function seedDemoCatalog(client, options = {}) {
  const { productData, recipeData, manifest } = await loadSources();
  const products = productData.products;
  const recipes = recipeData.recipes;
  const productIds = new Set(products.map((product) => product.id));
  const expectedPackages = new Map();
  const expectedOffers = [];

  await client.query(
    `INSERT INTO kopilka.cities (id, slug, name, country_code, timezone)
     VALUES ($1, 'moscow', 'Москва', 'RU', 'Europe/Moscow')
     ON CONFLICT DO NOTHING`,
    [CITY_ID]
  );
  await insertAndAssert(
    client,
    `INSERT INTO kopilka.stores (id, slug, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    ["pyaterochka", "pyaterochka", "Пятёрочка"],
    "SELECT id, slug, name FROM kopilka.stores WHERE id = $1",
    ["pyaterochka"],
    [{ id: "pyaterochka", slug: "pyaterochka", name: "Пятёрочка" }],
    "Pyaterochka seed row"
  );
  await insertAndAssert(
    client,
    `INSERT INTO kopilka.stores (id, slug, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
    ["magnit", "magnit", "Магнит"],
    "SELECT id, slug, name FROM kopilka.stores WHERE id = $1",
    ["magnit"],
    [{ id: "magnit", slug: "magnit", name: "Магнит" }],
    "Magnit seed row"
  );
  const city = await client.query(
    "SELECT id, slug, name, country_code, timezone FROM kopilka.cities WHERE id = $1",
    [CITY_ID]
  );
  assertEqual(city.rows, [{
    id: CITY_ID,
    slug: "moscow",
    name: "Москва",
    country_code: "RU",
    timezone: "Europe/Moscow",
  }], "Moscow reference row");

  const sourceManifest = JSON.stringify(manifest);
  await client.query(
    `INSERT INTO kopilka.demo_price_sets (id, set_key, label, currency, source_manifest)
     VALUES ($1, $2, $3, 'RUB', $4::jsonb) ON CONFLICT DO NOTHING`,
    [DEMO_SET_ID, DEMO_SET_KEY, productData.priceSource.label, sourceManifest]
  );
  const setRow = await client.query(
    `SELECT id, set_key, label, currency, source_manifest, is_active
     FROM kopilka.demo_price_sets WHERE id = $1`,
    [DEMO_SET_ID]
  );
  assertEqual(setRow.rows, [{
    id: DEMO_SET_ID,
    set_key: DEMO_SET_KEY,
    label: productData.priceSource.label,
    currency: "RUB",
    source_manifest: manifest,
    is_active: true,
  }], "Demo price set");

  await client.query(
    `INSERT INTO kopilka.price_sources (id, source_kind, label)
     VALUES ('user-upload', 'personal', 'Пользовательский импорт (не проверено)')
     ON CONFLICT DO NOTHING`
  );
  const sourceRow = await client.query(
    `SELECT id, source_kind, label FROM kopilka.price_sources WHERE id = 'user-upload'`
  );
  assertEqual(sourceRow.rows, [{
    id: "user-upload",
    source_kind: "personal",
    label: "Пользовательский импорт (не проверено)",
  }], "Personal upload source");

  for (const product of products) {
    await client.query(
      `INSERT INTO kopilka.products (id, name, base_unit)
       VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
      [product.id, product.name, product.baseUnit]
    );
    const stored = await client.query(
      "SELECT id, name, base_unit, is_active FROM kopilka.products WHERE id = $1",
      [product.id]
    );
    assertEqual(stored.rows, [{
      id: product.id,
      name: product.name,
      base_unit: product.baseUnit,
      is_active: true,
    }], `Product ${product.id}`);
    if (options.afterProduct) {
    await options.afterProduct(product);
    }

    for (const offer of product.offers) {
      if (!productData.stores.some((store) => store.id === offer.storeId)) {
        throw new Error(`Product ${product.id} references unknown store ${offer.storeId}`);
      }
      const quantity = String(offer.packageQuantity);
      const packageKey = `${product.id}:${quantity}:${offer.packageUnit}`;
      const packageId = uuidFor(`package:${packageKey}`);
      const packageBaseQuantity = baseQuantity(product, offer);
      const expectedPackage = {
        id: packageId,
        product_id: product.id,
        package_quantity: `${milliToDecimal(decimalToMilli(offer.packageQuantity, packageKey))}`,
        package_unit: offer.packageUnit,
        base_quantity: packageBaseQuantity,
      };
      expectedPackages.set(packageKey, expectedPackage);
      await client.query(
        `INSERT INTO kopilka.product_packages
           (id, product_id, package_quantity, package_unit, base_quantity)
         VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [
          packageId,
          product.id,
          expectedPackage.package_quantity,
          offer.packageUnit,
          packageBaseQuantity,
        ]
      );
      const packageRow = await client.query(
        `SELECT id, product_id, package_quantity::text, package_unit, base_quantity::text
         FROM kopilka.product_packages WHERE id = $1`,
        [packageId]
      );
      assertEqual(packageRow.rows, [expectedPackage], `Package ${packageKey}`);

      const offerId = uuidFor(`offer:${offer.storeId}:${product.id}:${packageId}`);
      await client.query(
        `INSERT INTO kopilka.store_offers (id, store_id, product_id, package_id)
         VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
        [offerId, offer.storeId, product.id, packageId]
      );
      const offerRow = await client.query(
        `SELECT id, store_id, product_id, package_id, is_active
         FROM kopilka.store_offers WHERE id = $1`,
        [offerId]
      );
      assertEqual(offerRow.rows, [{
        id: offerId,
        store_id: offer.storeId,
        product_id: product.id,
        package_id: packageId,
        is_active: true,
      }], `Store offer ${offerId}`);

      const itemId = uuidFor(`demo-price:${offerId}`);
      const price = moneyToDecimal(offer.price, `Demo price ${product.id}/${offer.storeId}`);
      await client.query(
        `INSERT INTO kopilka.demo_price_set_items
           (id, set_id, store_offer_id, store_id, product_id, package_id,
            price, package_quantity, package_unit)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT DO NOTHING`,
        [
          itemId,
          DEMO_SET_ID,
          offerId,
          offer.storeId,
          product.id,
          packageId,
          price,
          expectedPackage.package_quantity,
          offer.packageUnit,
        ]
      );
      const priceRow = await client.query(
        `SELECT id, set_id, store_offer_id, store_id, product_id, package_id,
                price::text, package_quantity::text, package_unit
         FROM kopilka.demo_price_set_items WHERE id = $1`,
        [itemId]
      );
      assertEqual(priceRow.rows, [{
        id: itemId,
        set_id: DEMO_SET_ID,
        store_offer_id: offerId,
        store_id: offer.storeId,
        product_id: product.id,
        package_id: packageId,
        price,
        package_quantity: expectedPackage.package_quantity,
        package_unit: offer.packageUnit,
      }], `Demo price ${itemId}`);
      expectedOffers.push({ id: offerId, itemId, storeId: offer.storeId, productId: product.id });
    }
  }

  for (const recipe of recipes) {
    await client.query(
      `INSERT INTO kopilka.recipes (id) VALUES ($1) ON CONFLICT DO NOTHING`,
      [recipe.id]
    );
    const recipeId = uuidFor(`recipe-version:${recipe.id}:1`);
    await client.query(
      `INSERT INTO kopilka.recipe_versions
         (id, recipe_id, version_number, name, meal_type, servings, prep_minutes)
       VALUES ($1, $2, 1, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
      [recipeId, recipe.id, recipe.name, recipe.mealType, recipe.servings, recipe.prepMinutes]
    );
    const versionResult = await client.query(
      `SELECT id, recipe_id, version_number, name, meal_type, servings, prep_minutes, status
       FROM kopilka.recipe_versions WHERE id = $1`,
      [recipeId]
    );
    const version = versionResult.rows[0];
    if (
      !version ||
      version.recipe_id !== recipe.id ||
      version.version_number !== 1 ||
      version.name !== recipe.name ||
      version.meal_type !== recipe.mealType ||
      version.servings !== recipe.servings ||
      version.prep_minutes !== recipe.prepMinutes ||
      !["draft", "published"].includes(version.status)
    ) {
      throw new Error(`Recipe version ${recipe.id}/1 conflicts with seed source`);
    }

    if (version.status === "draft") {
      for (let index = 0; index < recipe.ingredients.length; index += 1) {
        const ingredient = recipe.ingredients[index];
        if (!productIds.has(ingredient.productId)) {
          throw new Error(`Recipe ${recipe.id} references unknown product ${ingredient.productId}`);
        }
        await client.query(
          `INSERT INTO kopilka.recipe_ingredients
             (id, recipe_version_id, product_id, quantity, unit, position)
           VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT DO NOTHING`,
          [
            uuidFor(`ingredient:${recipe.id}:1:${index + 1}`),
            recipeId,
            ingredient.productId,
            String(ingredient.quantity),
            ingredient.unit,
            index + 1,
          ]
        );
      }
      for (let index = 0; index < recipe.instructions.length; index += 1) {
        await client.query(
          `INSERT INTO kopilka.recipe_steps (id, recipe_version_id, step_number, instruction)
           VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
          [
            uuidFor(`step:${recipe.id}:1:${index + 1}`),
            recipeId,
            index + 1,
            recipe.instructions[index],
          ]
        );
      }
      await client.query(
        `UPDATE kopilka.recipe_versions
         SET status = 'published', published_at = COALESCE(published_at, now())
         WHERE id = $1 AND status = 'draft'`,
        [recipeId]
      );
    }
  }

  const expectedPackageIds = [...expectedPackages.values()].map((row) => row.id).sort();
  const actualPackageIds = (await client.query(
    "SELECT id FROM kopilka.product_packages ORDER BY id"
  )).rows.map((row) => row.id);
  assertEqual(actualPackageIds, expectedPackageIds, "Complete product package ID set");

  const expectedOfferIds = expectedOffers.map((row) => row.id).sort();
  const actualOfferIds = (await client.query(
    "SELECT id FROM kopilka.store_offers ORDER BY id"
  )).rows.map((row) => row.id);
  assertEqual(actualOfferIds, expectedOfferIds, "Complete store offer ID set");

  const actualProductIds = (await client.query(
    "SELECT id FROM kopilka.products ORDER BY id"
  )).rows.map((row) => row.id);
  assertEqual(actualProductIds, [...productIds].sort(), "Complete product ID set");

  const expectedRecipeVersionIds = recipes.map((recipe) =>
    uuidFor(`recipe-version:${recipe.id}:1`)
  ).sort();
  const actualRecipeIds = (await client.query(
    "SELECT id FROM kopilka.recipes ORDER BY id"
  )).rows.map((row) => row.id);
  assertEqual(actualRecipeIds, recipes.map((recipe) => recipe.id).sort(), "Complete recipe ID set");
  const versions = await client.query(
    `SELECT id FROM kopilka.recipe_versions
     WHERE status = 'published' ORDER BY id`
  );
  assertEqual(
    versions.rows.map((row) => row.id),
    expectedRecipeVersionIds,
    "Complete published recipe version ID set"
  );

  const expectedIngredientIds = recipes.flatMap((recipe) =>
    recipe.ingredients.map((_, index) => uuidFor(`ingredient:${recipe.id}:1:${index + 1}`))
  ).sort();
  const actualIngredientIds = (await client.query(
    "SELECT id FROM kopilka.recipe_ingredients ORDER BY id"
  )).rows.map((row) => row.id);
  assertEqual(actualIngredientIds, expectedIngredientIds, "Complete recipe ingredient ID set");
  const expectedIngredients = recipes.flatMap((recipe) => {
    const recipeVersionId = uuidFor(`recipe-version:${recipe.id}:1`);
    return recipe.ingredients.map((ingredient, index) => ({
      id: uuidFor(`ingredient:${recipe.id}:1:${index + 1}`),
      recipe_version_id: recipeVersionId,
      product_id: ingredient.productId,
      quantity: milliToDecimal(decimalToMilli(ingredient.quantity, `Ingredient ${recipe.id}`)),
      unit: ingredient.unit,
      position: index + 1,
    }));
  }).sort(compareById);
  const actualIngredients = (await client.query(
    `SELECT id, recipe_version_id, product_id, quantity::text, unit, position
     FROM kopilka.recipe_ingredients ORDER BY id`
  )).rows;
  assertEqual(actualIngredients, expectedIngredients, "Complete recipe ingredient content");

  const expectedStepIds = recipes.flatMap((recipe) =>
    recipe.instructions.map((_, index) => uuidFor(`step:${recipe.id}:1:${index + 1}`))
  ).sort();
  const actualStepIds = (await client.query(
    "SELECT id FROM kopilka.recipe_steps ORDER BY id"
  )).rows.map((row) => row.id);
  assertEqual(actualStepIds, expectedStepIds, "Complete recipe step ID set");
  const expectedSteps = recipes.flatMap((recipe) => {
    const recipeVersionId = uuidFor(`recipe-version:${recipe.id}:1`);
    return recipe.instructions.map((instruction, index) => ({
      id: uuidFor(`step:${recipe.id}:1:${index + 1}`),
      recipe_version_id: recipeVersionId,
      step_number: index + 1,
      instruction,
    }));
  }).sort(compareById);
  const actualSteps = (await client.query(
    `SELECT id, recipe_version_id, step_number, instruction
     FROM kopilka.recipe_steps ORDER BY id`
  )).rows;
  assertEqual(actualSteps, expectedSteps, "Complete recipe step content");

  const actualRecipeStates = (await client.query(
    "SELECT id, is_active FROM kopilka.recipes"
  )).rows.sort(compareById);
  const expectedRecipeStates = recipes.map((recipe) => ({
    id: recipe.id,
    is_active: true,
  })).sort(compareById);
  assertEqual(actualRecipeStates, expectedRecipeStates, "Complete active recipe ID set");

  const expectedDemoItemIds = expectedOffers.map((offer) => offer.itemId).sort();
  const actualDemoItemIds = (await client.query(
    "SELECT id FROM kopilka.demo_price_set_items ORDER BY id"
  )).rows.map((row) => row.id);
  assertEqual(actualDemoItemIds, expectedDemoItemIds, "Complete demo price item ID set");

  const counts = await client.query(`
    SELECT
      (SELECT count(*)::integer FROM kopilka.products) AS products,
      (SELECT count(*)::integer FROM kopilka.store_offers) AS offers,
      (SELECT count(*)::integer FROM kopilka.recipes) AS recipes,
      (SELECT count(*)::integer FROM kopilka.recipe_ingredients) AS ingredients,
      (SELECT count(*)::integer FROM kopilka.recipe_steps) AS steps,
      (SELECT count(*)::integer FROM kopilka.demo_price_set_items) AS demo_prices
  `);
  assertEqual(counts.rows, [{
    products: EXPECTED_COUNTS.products,
    offers: EXPECTED_COUNTS.offers,
    recipes: EXPECTED_COUNTS.recipes,
    ingredients: EXPECTED_COUNTS.ingredients,
    steps: EXPECTED_COUNTS.steps,
    demo_prices: EXPECTED_COUNTS.offers,
  }], "Catalog row counts");

  return { ...EXPECTED_COUNTS, demoPrices: EXPECTED_COUNTS.offers };
}

async function seedFromCommandLine() {
  const client = createClient();
  let connected = false;
  let lockHeld = false;
  try {
    await client.connect();
    connected = true;
    await assertMigrationTarget(client);
    await acquireMigrationLock(client);
    lockHeld = true;
    const migration = await client.query(
      `SELECT 1 FROM kopilka.schema_migrations
       WHERE migration_id = '0009_seed_demo_catalog'`
    );
    if (migration.rowCount !== 1) {
      throw new Error("Apply the canonical migrations before running the standalone seed command");
    }
    await client.query("BEGIN");
    try {
      await seedDemoCatalog(client);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    }
  } finally {
    if (lockHeld) {
      await releaseMigrationLock(client);
    }
    if (connected) {
      await client.end();
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await seedFromCommandLine();
  } catch (error) {
    console.error(`Seed failed: ${sanitizedErrorMessage(error)}`);
    process.exitCode = 1;
  }
}

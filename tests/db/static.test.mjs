import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

const migrationsDirectory = fileURLToPath(new URL("../../db/migrations/", import.meta.url));

test("migration files match the canonical ledger in dependency order", async () => {
  const names = (await readdir(migrationsDirectory)).filter((name) => name.endsWith(".sql")).sort();
  assert.deepEqual(names, [
    "0001_geography_stores.sql",
    "0002_products_packages_offers.sql",
    "0003_recipes_versions.sql",
    "0004_app_users.sql",
    "0005_user_planning.sql",
    "0006_pricing.sql",
    "0007_carts.sql",
    "0008_integrity_security.sql",
    "0009_seed_demo_catalog.sql",
  ]);
});

test("seed code uses BigInt cents and does not calculate money through Number", async () => {
  const seed = await readFile(new URL("../../scripts/seed-demo-catalog.mjs", import.meta.url), "utf8");
  assert.match(seed, /BigInt\(/);
  assert.match(seed, /moneyToDecimal/);
  assert.doesNotMatch(seed, /Number\(|Math\.round|parseFloat/);
});

test("security migration enables and forces RLS on user-owned tables", async () => {
  const sql = await readFile(
    new URL("../../db/migrations/0008_integrity_security.sql", import.meta.url),
    "utf8"
  );
  for (const table of [
    "app_users", "user_settings", "user_stock", "user_menus", "user_menu_meals",
    "price_import_batches", "price_import_rows", "user_price_history",
    "shopping_carts", "shopping_cart_items", "cart_scenarios", "cart_scenario_items",
  ]) {
    assert.match(sql, new RegExp(`ALTER TABLE kopilka\\.${table} ENABLE ROW LEVEL SECURITY`));
    assert.match(sql, new RegExp(`ALTER TABLE kopilka\\.${table} FORCE ROW LEVEL SECURITY`));
  }
  assert.doesNotMatch(sql, /CREATE ROLE\s+\w+\s+LOGIN/i);
});

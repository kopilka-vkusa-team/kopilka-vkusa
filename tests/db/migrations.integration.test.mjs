import assert from "node:assert/strict";
import { Client } from "pg";
import test from "node:test";
import {
  loadMigrationFiles,
  runMigrations,
} from "../../scripts/migrate.mjs";
import { seedDemoCatalog } from "../../scripts/seed-demo-catalog.mjs";
import {
  assertIntegrationAdminTarget,
  assertMigrationTarget,
  validateIntegrationConnections,
} from "../../scripts/db-safety.mjs";

const migrationUrl = process.env.TEST_DATABASE_URL;
const adminUrl = process.env.TEST_ADMIN_DATABASE_URL;
const rollbackUrl = process.env.TEST_ROLLBACK_DATABASE_URL;
const enabled = Boolean(migrationUrl && adminUrl);
const hasAnyTestUrl = Boolean(migrationUrl || adminUrl || rollbackUrl);
const required = process.env.REQUIRE_POSTGRES_TESTS === "1";
const moscowId = "00000000-0000-5000-8000-000000000001";
const userA = "10000000-0000-5000-8000-000000000001";
const userB = "10000000-0000-5000-8000-000000000002";

function decimalToCents(value) {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
}

function centsToDecimal(value) {
  return `${value / 100n}.${String(value % 100n).padStart(2, "0")}`;
}

function quantityToMilli(value) {
  const [whole, fraction = ""] = value.split(".");
  return BigInt(whole) * 1000n + BigInt(fraction.padEnd(3, "0") || "0");
}

function usedCost(price, requestedMilli, packageMilli) {
  const checkout = decimalToCents(price);
  const used = (checkout * BigInt(requestedMilli) * 2n + BigInt(packageMilli)) /
    (2n * BigInt(packageMilli));
  return { used: centsToDecimal(used), leftover: centsToDecimal(checkout - used) };
}

async function expectDatabaseFailure(client, callback) {
  await client.query("SAVEPOINT expected_failure");
  let failure;
  try {
    await callback();
  } catch (error) {
    failure = error;
  }
  await client.query("ROLLBACK TO SAVEPOINT expected_failure");
  await client.query("RELEASE SAVEPOINT expected_failure");
  assert.ok(failure, "Expected PostgreSQL to reject the operation; no error was raised");
  const details = {
    name: failure.name ?? typeof failure,
    message: failure.message ?? String(failure),
    code: failure.code ?? null,
  };
  assert.ok(
    typeof failure.code === "string" &&
      /^[0-9A-Z]{5}$/.test(failure.code) &&
      typeof failure.severity === "string",
    `Expected a PostgreSQL server error with SQLSTATE; received ${JSON.stringify(details)}`
  );
  return failure;
}

async function expectApplicationFailure(client, callback) {
  await client.query("SAVEPOINT expected_application_failure");
  let failure;
  try {
    await callback();
  } catch (error) {
    failure = error;
  }
  await client.query("ROLLBACK TO SAVEPOINT expected_application_failure");
  await client.query("RELEASE SAVEPOINT expected_application_failure");
  assert.ok(failure, "Expected application code to reject the operation; no error was raised");
  const details = {
    name: failure.name ?? typeof failure,
    message: failure.message ?? String(failure),
    code: failure.code ?? null,
  };
  assert.ok(
    failure instanceof Error &&
      !(typeof failure.code === "string" && /^[0-9A-Z]{5}$/.test(failure.code)),
    `Expected an application error without a PostgreSQL SQLSTATE; received ${JSON.stringify(details)}`
  );
  return failure;
}

async function withRuntimeUser(client, userId, callback) {
  await client.query("SAVEPOINT runtime_user");
  try {
    await client.query("SET LOCAL ROLE api_runtime");
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    await callback();
    await client.query("SET LOCAL ROLE catalog_moderator");
    await client.query("RELEASE SAVEPOINT runtime_user");
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT runtime_user");
    await client.query("RELEASE SAVEPOINT runtime_user");
    throw error;
  }
}

async function withMigrationOwner(connectionString, callback, expectedDatabase) {
  const client = new Client({ connectionString });
  let connected = false;
  try {
    await client.connect();
    connected = true;
    await assertMigrationTarget(client, expectedDatabase);
    return await callback(client);
  } finally {
    if (connected) {
      await client.end();
    }
  }
}

async function assertSeedRollbackOnIsolatedDatabase(url, expectedTarget) {
  const client = new Client({ connectionString: url });
  let transactionOpen = false;
  try {
    await client.connect();
    const target = await assertMigrationTarget(
      client,
      "kopilka_vkusa_seed_rollback_test"
    );
    assert.equal(target.server_address, expectedTarget.server_address);
    assert.equal(target.server_port, expectedTarget.server_port);
    const schema = await client.query("SELECT to_regnamespace('kopilka') IS NOT NULL AS exists");
    assert.equal(schema.rows[0].exists, false, "Rollback test database must not contain schema kopilka");

    await client.query("BEGIN");
    transactionOpen = true;
    await client.query("CREATE SCHEMA kopilka AUTHORIZATION kopilka_owner");
    const migrations = await loadMigrationFiles();
    let injectedFailureObserved = false;
    for (const migration of migrations) {
      await client.query(migration.sql);
      if (migration.id === "0009_seed_demo_catalog") {
        await assert.rejects(
          seedDemoCatalog(client, {
            async afterProduct(product) {
              const inserted = await client.query(
                "SELECT 1 FROM kopilka.products WHERE id = $1",
                [product.id]
              );
              assert.equal(inserted.rowCount, 1, "Seed must insert a product before failure");
              injectedFailureObserved = true;
              throw new Error("injected isolated seed failure");
            },
          }),
          /injected isolated seed failure/
        );
        break;
      }
    }
    assert.equal(injectedFailureObserved, true);
    await client.query("ROLLBACK");
    transactionOpen = false;
    const rolledBack = await client.query(
      "SELECT to_regnamespace('kopilka') IS NULL AS removed_by_rollback"
    );
    assert.equal(rolledBack.rows[0].removed_by_rollback, true);
  } finally {
    if (transactionOpen) {
      await client.query("ROLLBACK");
    }
    await client.end();
  }
}

test("PostgreSQL 18 migrations, seed, constraints and access controls", {
  skip: !enabled && !required && !hasAnyTestUrl
    ? "Set TEST_DATABASE_URL and TEST_ADMIN_DATABASE_URL for PostgreSQL integration tests"
    : false,
}, async (t) => {
  assert.ok(migrationUrl && adminUrl, "Both TEST_DATABASE_URL and TEST_ADMIN_DATABASE_URL are required");
  assert.ok(!required || rollbackUrl, "TEST_ROLLBACK_DATABASE_URL is required for mandatory DB tests");
  const configuredTargets = validateIntegrationConnections({
    migrationUrl,
    adminUrl,
    rollbackUrl,
  });
  const admin = new Client({ connectionString: adminUrl });
  await admin.connect();
  let transactionOpen = false;
  try {
    const adminTarget = await assertIntegrationAdminTarget(admin);
    await admin.query("SET ROLE catalog_moderator");
    await admin.query("SET ROLE api_runtime");
    await admin.query("SET ROLE catalog_moderator");
    const migrationProbe = new Client({ connectionString: migrationUrl });
    let migrationTarget;
    try {
      await migrationProbe.connect();
      migrationTarget = await assertMigrationTarget(migrationProbe);
    } finally {
      await migrationProbe.end();
    }
    assert.equal(migrationTarget.server_address, adminTarget.server_address);
    assert.equal(migrationTarget.server_port, adminTarget.server_port);
    assert.equal(configuredTargets.admin.database, configuredTargets.migration.database);

    const firstRun = await runMigrations({ connectionString: migrationUrl });
    assert.equal(firstRun.serverAddress, adminTarget.server_address);
    assert.equal(firstRun.serverPort, adminTarget.server_port);
    const firstLedger = await withMigrationOwner(
      migrationUrl,
      (owner) => owner.query(
        "SELECT migration_id FROM kopilka.schema_migrations ORDER BY migration_id"
      )
    );
    assert.equal(firstLedger.rowCount, 9);
    const secondRun = await runMigrations({ connectionString: migrationUrl });
    assert.equal(secondRun.serverAddress, adminTarget.server_address);
    assert.equal(secondRun.serverPort, adminTarget.server_port);
    const secondLedger = await withMigrationOwner(
      migrationUrl,
      (owner) => owner.query(
        "SELECT migration_id FROM kopilka.schema_migrations ORDER BY migration_id"
      )
    );
    assert.deepEqual(secondLedger.rows, firstLedger.rows);

    const seededCounts = await withMigrationOwner(
      migrationUrl,
      (owner) => owner.query(`
        SELECT
          (SELECT count(*)::integer FROM kopilka.products) AS products,
          (SELECT count(*)::integer FROM kopilka.store_offers) AS offers,
          (SELECT count(*)::integer FROM kopilka.recipes) AS recipes,
          (SELECT count(*)::integer FROM kopilka.recipe_versions WHERE status = 'published') AS versions,
          (SELECT count(*)::integer FROM kopilka.recipe_ingredients) AS ingredients,
          (SELECT count(*)::integer FROM kopilka.recipe_steps) AS steps,
          (SELECT count(*)::integer FROM kopilka.demo_price_set_items) AS demo_prices,
          (SELECT count(*)::integer FROM kopilka.price_history) AS verified_prices
      `)
    );
    assert.deepEqual(seededCounts.rows[0], {
      products: 81,
      offers: 162,
      recipes: 44,
      versions: 44,
      ingredients: 217,
      steps: 168,
      demo_prices: 162,
      verified_prices: 0,
    });

    await admin.query("BEGIN");
    transactionOpen = true;
    await withRuntimeUser(admin, userA, async () => {
      await admin.query("INSERT INTO kopilka.app_users (id) VALUES ($1)", [userA]);
      await admin.query(
        `INSERT INTO kopilka.user_stock (user_id, product_id, quantity, unit)
         VALUES ($1, 'rice', 100, 'g')`,
        [userA]
      );
      const personalPrices = await admin.query(
        "SELECT count(*)::integer AS count FROM kopilka.user_price_history"
      );
      assert.equal(personalPrices.rows[0].count, 0);
    });
    await withRuntimeUser(admin, userB, async () => {
      await admin.query("INSERT INTO kopilka.app_users (id) VALUES ($1)", [userB]);
      await admin.query(
        `INSERT INTO kopilka.user_stock (user_id, product_id, quantity, unit)
         VALUES ($1, 'rice', 200, 'g')`,
        [userB]
      );
    });
    await admin.query("SELECT set_config('app.user_id', '', true)");

    await t.test("RLS denies missing context and isolates users", async () => {
      await admin.query("SET LOCAL ROLE api_runtime");
      const hidden = await admin.query("SELECT id FROM kopilka.app_users ORDER BY id");
      assert.deepEqual(hidden.rows, []);
      await admin.query("SELECT set_config('app.user_id', $1, true)", [userA]);
      const visible = await admin.query("SELECT id FROM kopilka.app_users ORDER BY id");
      assert.deepEqual(visible.rows, [{ id: userA }]);
      const visibleStock = await admin.query(
        "SELECT user_id FROM kopilka.user_stock WHERE product_id = 'rice'"
      );
      assert.deepEqual(visibleStock.rows, [{ user_id: userA }]);
      const failedWrite = await expectDatabaseFailure(admin, () =>
        admin.query(
          `INSERT INTO kopilka.user_settings (user_id, daily_budget_per_person, people, days)
           VALUES ($1, 100, 1, 1)`,
          [userB]
        )
      );
      assert.equal(failedWrite.code, "42501");
      await admin.query("SET LOCAL ROLE catalog_moderator");
    });

    await t.test("schema separates prices and requires verified provenance", async () => {
      const demoColumns = await admin.query(`
        SELECT column_name FROM information_schema.columns
        WHERE table_schema = 'kopilka' AND table_name = 'demo_price_set_items'
          AND column_name IN ('city_id', 'observed_at')
      `);
      assert.deepEqual(demoColumns.rows, []);
      const verifiedNullability = await admin.query(`
        SELECT column_name, is_nullable FROM information_schema.columns
        WHERE table_schema = 'kopilka' AND table_name = 'price_history'
          AND column_name IN ('city_id', 'observed_at')
        ORDER BY column_name
      `);
      assert.deepEqual(verifiedNullability.rows, [
        { column_name: "city_id", is_nullable: "NO" },
        { column_name: "observed_at", is_nullable: "NO" },
      ]);
      await admin.query("SET LOCAL ROLE api_runtime");
      const personalOwner = await admin.query(`
        SELECT is_nullable FROM information_schema.columns
        WHERE table_schema = 'kopilka' AND table_name = 'user_price_history'
          AND column_name = 'owner_user_id'
      `);
      assert.equal(personalOwner.rows[0].is_nullable, "NO");
      await admin.query("SET LOCAL ROLE catalog_moderator");
      assert.equal((await admin.query("SELECT verified_freshness::text FROM kopilka.pricing_policy WHERE singleton")).rows[0].verified_freshness, "24:00:00");
    });

    await t.test("runtime, worker, and moderator privileges stay separated", async () => {
      const privileges = await admin.query(`
        SELECT
          has_table_privilege('api_runtime', 'kopilka.products', 'UPDATE') AS runtime_catalog_update,
          has_table_privilege('api_runtime', 'kopilka.user_stock', 'INSERT') AS runtime_stock_insert,
          has_table_privilege('api_worker', 'kopilka.products', 'UPDATE') AS worker_catalog_update,
          has_table_privilege('api_worker', 'kopilka.price_history', 'INSERT') AS worker_verified_insert,
          has_table_privilege('catalog_moderator', 'kopilka.products', 'UPDATE') AS moderator_catalog_update,
          has_table_privilege('catalog_moderator', 'kopilka.price_import_rows', 'UPDATE') AS moderator_import_review,
          has_table_privilege('catalog_moderator', 'kopilka.recipe_ingredients', 'DELETE') AS moderator_draft_cleanup,
          has_schema_privilege('api_runtime', 'kopilka', 'CREATE') AS runtime_schema_create
      `);
      assert.deepEqual(privileges.rows[0], {
        runtime_catalog_update: false,
        runtime_stock_insert: true,
        worker_catalog_update: false,
        worker_verified_insert: false,
        moderator_catalog_update: true,
        moderator_import_review: true,
        moderator_draft_cleanup: true,
        runtime_schema_create: false,
      });
    });

    await t.test("package, recipe and numeric constraints reject invalid writes", async () => {
      const ricePackage = await admin.query(
        "SELECT id FROM kopilka.product_packages WHERE product_id = 'rice' LIMIT 1"
      );
      const error = await expectDatabaseFailure(admin, () =>
        admin.query(
          `INSERT INTO kopilka.store_offers (id, store_id, product_id, package_id)
           VALUES ('20000000-0000-5000-8000-000000000001', 'magnit', 'chicken-breast', $1)`,
          [ricePackage.rows[0].id]
        )
      );
      assert.equal(error.code, "23503");

      const usedPackage = await admin.query(
        `SELECT p.id FROM kopilka.product_packages p
         JOIN kopilka.store_offers o ON o.package_id = p.id
         WHERE p.product_id = 'rice' LIMIT 1`
      );
      const packageError = await expectDatabaseFailure(admin, () =>
        admin.query(
          "UPDATE kopilka.product_packages SET package_quantity = package_quantity + 1 WHERE id = $1",
          [usedPackage.rows[0].id]
        )
      );
      assert.equal(packageError.code, "23514");

      const published = await admin.query(
        "SELECT id FROM kopilka.recipe_versions WHERE status = 'published' LIMIT 1"
      );
      const recipeError = await expectDatabaseFailure(admin, () =>
        admin.query("UPDATE kopilka.recipe_versions SET name = 'изменено' WHERE id = $1", [
          published.rows[0].id,
        ])
      );
      assert.equal(recipeError.code, "23514");

      const limitError = await expectDatabaseFailure(admin, () =>
        withRuntimeUser(admin, userA, () => admin.query(
          `INSERT INTO kopilka.user_settings
             (user_id, daily_budget_per_person, people, days)
           VALUES ($1, 100000.01, 1, 1)`,
          [userA]
        ))
      );
      assert.equal(limitError.code, "23514");
    });

    await t.test("all composite foreign keys target an exact unique key", async () => {
      const invalid = await admin.query(`
        SELECT child.conname
        FROM pg_constraint child
        WHERE child.contype = 'f'
          AND array_length(child.conkey, 1) > 1
          AND NOT EXISTS (
            SELECT 1
            FROM pg_constraint parent
            WHERE parent.conrelid = child.confrelid
              AND parent.contype IN ('p', 'u')
              AND parent.conkey = child.confkey
          )
        ORDER BY child.conname
      `);
      assert.deepEqual(invalid.rows, []);
    });

    await t.test("private prices are owner-bound and cannot enter another user's cart", async () => {
      const offer = (await admin.query(`
        SELECT o.id AS offer_id, o.store_id, o.product_id, o.package_id,
               p.package_quantity::text, p.package_unit, p.base_quantity::text
        FROM kopilka.store_offers o
        JOIN kopilka.product_packages p ON p.id = o.package_id
        WHERE o.product_id = 'rice' AND o.store_id = 'magnit'
        LIMIT 1
      `)).rows[0];
      await admin.query("SET LOCAL ROLE catalog_moderator");
      await admin.query(
        `INSERT INTO kopilka.price_sources (id, source_kind, label)
         VALUES ('it-personal', 'personal', 'Integration-only personal source')`
      );
      await withRuntimeUser(admin, userA, async () => {
      const batchId = "40000000-0000-5000-8000-000000000001";
      await admin.query(
        `INSERT INTO kopilka.price_import_batches
           (id, source_id, source_kind, owner_user_id, store_id, city_id, rows_total)
         VALUES ($1, 'it-personal', 'personal', $2, $3, $4, 1)`,
        [batchId, userA, offer.store_id, moscowId]
      );
      const personalRowId = "40000000-0000-5000-8000-000000000007";
      await admin.query(
        `INSERT INTO kopilka.price_import_rows
           (id, batch_id, owner_user_id, source_kind, row_number, raw_payload, validation_status)
         VALUES ($1, $2, $3, 'personal', 1, '{}'::jsonb, 'accepted')`,
        [personalRowId, batchId, userA]
      );
      await admin.query(
        `UPDATE kopilka.price_import_batches
         SET status = 'validated', accepted_rows = 1 WHERE id = $1`,
        [batchId]
      );
      const priceId = "40000000-0000-5000-8000-000000000002";
      await admin.query(
        `INSERT INTO kopilka.user_price_history
           (id, batch_id, import_row_id, owner_user_id, source_id, store_offer_id, store_id,
            product_id, city_id, package_id, price, package_quantity, package_unit)
         VALUES ($1, $2, $3, $4, 'it-personal', $5, $6, $7, $8, $9,
                 100, $10, $11)`,
        [
          priceId, batchId, personalRowId, userA, offer.offer_id, offer.store_id,
          offer.product_id, moscowId, offer.package_id, offer.package_quantity, offer.package_unit,
        ]
      );
      const privateRows = await admin.query(
        "SELECT owner_user_id FROM kopilka.user_price_history WHERE id = $1",
        [priceId]
      );
      assert.deepEqual(privateRows.rows, [{ owner_user_id: userA }]);
      });

      const cartId = "40000000-0000-5000-8000-000000000003";
      const scenarioId = "40000000-0000-5000-8000-000000000004";
      const cartItemId = "40000000-0000-5000-8000-000000000005";
      await withRuntimeUser(admin, userB, async () => {
      await admin.query(
        `INSERT INTO kopilka.shopping_carts
           (id, user_id, city_id, pricing_mode, people, days, daily_budget_per_person)
         VALUES ($1, $2, $3, 'personal', 1, 1, 100)`,
        [cartId, userB, moscowId]
      );
      await admin.query(
        `INSERT INTO kopilka.shopping_cart_items
           (id, cart_id, user_id, product_id, required_quantity, pantry_quantity,
            purchase_quantity, unit, product_name_snapshot)
         VALUES ($1, $2, $3, 'rice', 1, 0, 1, 'g', 'Рис')`,
        [cartItemId, cartId, userB]
      );
      await admin.query(
        `INSERT INTO kopilka.cart_scenarios
           (id, cart_id, user_id, city_id, scenario_type)
         VALUES ($1, $2, $3, $4, 'mixed')`,
        [scenarioId, cartId, userB, moscowId]
      );
      const crossOwner = await expectDatabaseFailure(admin, () =>
        admin.query(
          `INSERT INTO kopilka.cart_scenario_items
             (id, scenario_id, cart_id, user_id, city_id, cart_item_id, product_id,
              store_offer_id, store_id, package_id, price_kind, user_price_history_id,
              package_count, purchase_quantity, package_quantity, package_unit,
              package_price, checkout_cost, used_cost, leftover_cost)
           VALUES ('40000000-0000-5000-8000-000000000006', $1, $2, $3, $4, $5,
                   'rice', $6, $7, $8, 'personal', $9, 1, 1, $10, $11, 100, 100, 0, 100)`,
          [
            scenarioId, cartId, userB, moscowId, cartItemId, offer.offer_id,
            offer.store_id, offer.package_id, priceId, offer.package_quantity, offer.package_unit,
          ]
        )
      );
      assert.equal(crossOwner.code, "23514");
      assert.match(crossOwner.message, /Selected price and package snapshot do not match/);
      });
    });

    await t.test("verified batch is atomic and stale prices cannot be selected", async () => {
      const offer = (await admin.query(`
        SELECT o.id AS offer_id, o.store_id, o.product_id, o.package_id,
               p.package_quantity::text, p.package_unit, p.base_quantity::text
        FROM kopilka.store_offers o
        JOIN kopilka.product_packages p ON p.id = o.package_id
        WHERE o.product_id = 'rice' AND o.store_id = 'magnit'
        LIMIT 1
      `)).rows[0];
      await admin.query("SET LOCAL ROLE catalog_moderator");
      await admin.query(
        `INSERT INTO kopilka.price_sources (id, source_kind, label)
         VALUES ('it-shared', 'shared', 'Integration-only reviewed source')`
      );
      const batchId = "50000000-0000-5000-8000-000000000001";
      await admin.query(
        `INSERT INTO kopilka.price_import_batches
           (id, source_id, source_kind, store_id, city_id, rows_total)
         VALUES ($1, 'it-shared', 'shared', $2, $3, 1)`,
        [batchId, offer.store_id, moscowId]
      );
      await admin.query(
        `INSERT INTO kopilka.price_import_rows
           (id, batch_id, source_kind, row_number, raw_payload, validation_status)
         VALUES ('50000000-0000-5000-8000-000000000002', $1, 'shared', 1, '{}'::jsonb, 'accepted')`,
        [batchId]
      );
      await admin.query(
        `UPDATE kopilka.price_import_batches
         SET status = 'validated', accepted_rows = 1 WHERE id = $1`,
        [batchId]
      );
      await admin.query(
        "UPDATE kopilka.price_import_batches SET status = 'publishing' WHERE id = $1",
        [batchId]
      );
      const stalePriceId = "50000000-0000-5000-8000-000000000003";
      await admin.query(
        `INSERT INTO kopilka.price_history
           (id, batch_id, import_row_id, source_id, store_offer_id, store_id, product_id, city_id,
            package_id, price, package_quantity, package_unit, observed_at)
         VALUES ($1, $2, $3, 'it-shared', $4, $5, $6, $7, $8,
                 100, $9, $10, now() - interval '25 hours')`,
        [
          stalePriceId, batchId, "50000000-0000-5000-8000-000000000002",
          offer.offer_id, offer.store_id, offer.product_id, moscowId,
          offer.package_id, offer.package_quantity, offer.package_unit,
        ]
      );
      await admin.query(
        "UPDATE kopilka.price_import_batches SET status = 'published' WHERE id = $1",
        [batchId]
      );

      const rejectedBatch = "50000000-0000-5000-8000-000000000011";
      await admin.query(
        `INSERT INTO kopilka.price_import_batches
           (id, source_id, source_kind, store_id, city_id, rows_total)
         VALUES ($1, 'it-shared', 'shared', $2, $3, 1)`,
        [rejectedBatch, offer.store_id, moscowId]
      );
      await admin.query(
        `INSERT INTO kopilka.price_import_rows
           (id, batch_id, source_kind, row_number, raw_payload, validation_status)
         VALUES ('50000000-0000-5000-8000-000000000012', $1, 'shared', 1, '{}'::jsonb, 'rejected')`,
        [rejectedBatch]
      );
      await admin.query(
        `UPDATE kopilka.price_import_batches
         SET status = 'validated', rejected_rows = 1 WHERE id = $1`,
        [rejectedBatch]
      );
      await admin.query(
        "UPDATE kopilka.price_import_batches SET status = 'publishing' WHERE id = $1",
        [rejectedBatch]
      );
      const partialPublish = await expectDatabaseFailure(admin, () =>
        admin.query(
          "UPDATE kopilka.price_import_batches SET status = 'published' WHERE id = $1",
          [rejectedBatch]
        )
      );
      assert.equal(partialPublish.code, "23514");
      await admin.query(
        "UPDATE kopilka.price_import_batches SET status = 'rejected' WHERE id = $1",
        [rejectedBatch]
      );

      await withRuntimeUser(admin, userA, async () => {
      const cartId = "50000000-0000-5000-8000-000000000021";
      const scenarioId = "50000000-0000-5000-8000-000000000022";
      const cartItemId = "50000000-0000-5000-8000-000000000023";
      await admin.query(
        `INSERT INTO kopilka.shopping_carts
           (id, user_id, city_id, pricing_mode, people, days, daily_budget_per_person)
         VALUES ($1, $2, $3, 'verified', 1, 1, 100)`,
        [cartId, userA, moscowId]
      );
      await admin.query(
        `INSERT INTO kopilka.shopping_cart_items
           (id, cart_id, user_id, product_id, required_quantity, pantry_quantity,
            purchase_quantity, unit, product_name_snapshot)
         VALUES ($1, $2, $3, 'rice', 1, 0, 1, 'g', 'Рис')`,
        [cartItemId, cartId, userA]
      );
      await admin.query(
        `INSERT INTO kopilka.cart_scenarios
           (id, cart_id, user_id, city_id, scenario_type)
         VALUES ($1, $2, $3, $4, 'magnit')`,
        [scenarioId, cartId, userA, moscowId]
      );
      const staleSelection = await expectDatabaseFailure(admin, () =>
        admin.query(
          `INSERT INTO kopilka.cart_scenario_items
             (id, scenario_id, cart_id, user_id, city_id, cart_item_id, product_id,
              store_offer_id, store_id, package_id, price_kind, price_history_id,
              package_count, purchase_quantity, package_quantity, package_unit,
              package_price, checkout_cost, used_cost, leftover_cost)
           VALUES ('50000000-0000-5000-8000-000000000024', $1, $2, $3, $4, $5,
                   'rice', $6, $7, $8, 'verified', $9, 1, 1, $10, $11, 100, 100, 0.13, 99.87)`,
          [
            scenarioId, cartId, userA, moscowId, cartItemId, offer.offer_id,
            offer.store_id, offer.package_id, stalePriceId, offer.package_quantity, offer.package_unit,
          ]
        )
      );
      assert.equal(staleSelection.code, "23514");
      });

      const demoOffer = (await admin.query(`
        SELECT d.id AS demo_id, d.price::text,
               p.base_quantity::text
        FROM kopilka.demo_price_set_items d
        JOIN kopilka.product_packages p ON p.id = d.package_id
        WHERE d.store_offer_id = $1
      `, [offer.offer_id])).rows[0];
      const packageMilli = quantityToMilli(demoOffer.base_quantity);
      const costs = usedCost(demoOffer.price, packageMilli, packageMilli);
      const demoCart = "50000000-0000-5000-8000-000000000031";
      const demoScenario = "50000000-0000-5000-8000-000000000032";
      const demoCartItem = "50000000-0000-5000-8000-000000000033";
      await withRuntimeUser(admin, userA, async () => {
      await admin.query(
        `INSERT INTO kopilka.shopping_carts
           (id, user_id, city_id, pricing_mode, people, days, daily_budget_per_person)
         VALUES ($1, $2, $3, 'demo', 1, 1, 100)`,
        [demoCart, userA, moscowId]
      );
      await admin.query(
        `INSERT INTO kopilka.shopping_cart_items
           (id, cart_id, user_id, product_id, required_quantity, pantry_quantity,
            purchase_quantity, unit, product_name_snapshot)
         VALUES ($1, $2, $3, 'rice', $4, 0, $4, 'g', 'Рис')`,
        [demoCartItem, demoCart, userA, demoOffer.base_quantity]
      );
      await admin.query(
        `INSERT INTO kopilka.cart_scenarios
           (id, cart_id, user_id, city_id, scenario_type)
         VALUES ($1, $2, $3, $4, 'mixed')`,
        [demoScenario, demoCart, userA, moscowId]
      );
      await admin.query(
        `INSERT INTO kopilka.cart_scenario_items
           (id, scenario_id, cart_id, user_id, city_id, cart_item_id, product_id,
            store_offer_id, store_id, package_id, price_kind, demo_price_set_item_id,
            package_count, purchase_quantity, package_quantity, package_unit,
            package_price, checkout_cost, used_cost, leftover_cost)
         VALUES ('50000000-0000-5000-8000-000000000035', $1, $2, $3, $4, $5, 'rice',
                 $6, $7, $8, 'demo', $9, 1, $10, $11, $12, $13, $13, $14, $15)`,
        [
          demoScenario, demoCart, userA, moscowId, demoCartItem, offer.offer_id,
          offer.store_id, offer.package_id, demoOffer.demo_id, demoOffer.base_quantity,
          offer.package_quantity, offer.package_unit, demoOffer.price, costs.used, costs.leftover,
        ]
      );
      const zeroPurchaseItem = "50000000-0000-5000-8000-000000000036";
      await admin.query(
        `INSERT INTO kopilka.shopping_cart_items
           (id, cart_id, user_id, product_id, required_quantity, pantry_quantity,
            purchase_quantity, unit, product_name_snapshot)
         VALUES ($1, $2, $3, 'milk', 0, 0, 0, 'ml', 'Молоко')`,
        [zeroPurchaseItem, demoCart, userA]
      );
      await admin.query(
        `INSERT INTO kopilka.cart_scenario_items
           (id, scenario_id, cart_id, user_id, city_id, cart_item_id, product_id,
            purchase_quantity)
         VALUES ('50000000-0000-5000-8000-000000000037', $1, $2, $3, $4, $5, 'milk', 0)`,
        [demoScenario, demoCart, userA, moscowId, zeroPurchaseItem]
      );
      await admin.query(
        `UPDATE kopilka.cart_scenarios
         SET checkout_total = $2, used_cost = $3, leftover_cost = $4
         WHERE id = $1`,
        [demoScenario, demoOffer.price, costs.used, costs.leftover]
      );
      const multipleSources = await expectDatabaseFailure(admin, () =>
        admin.query(
          `INSERT INTO kopilka.cart_scenario_items
             (id, scenario_id, cart_id, user_id, city_id, cart_item_id, product_id,
              store_offer_id, store_id, package_id, price_kind, demo_price_set_item_id,
              price_history_id, package_count, purchase_quantity, package_quantity,
              package_unit, package_price, checkout_cost, used_cost, leftover_cost)
           VALUES ('50000000-0000-5000-8000-000000000034', $1, $2, $3, $4, $5, 'rice',
                   $6, $7, $8, 'demo', $9, $10, 1, $16, $11, $12, $13, $13, $14, $15)`,
          [
            demoScenario, demoCart, userA, moscowId, demoCartItem, offer.offer_id,
            offer.store_id, offer.package_id, demoOffer.demo_id, stalePriceId,
            offer.package_quantity, offer.package_unit, demoOffer.price, costs.used, costs.leftover,
            demoOffer.base_quantity,
          ]
        )
      );
      assert.equal(multipleSources.code, "23514");
      assert.equal(multipleSources.constraint, "cart_scenario_items_check");
      assert.match(multipleSources.message, /violates check constraint "cart_scenario_items_check"/);

      const wrongPricingMode = await expectDatabaseFailure(admin, () =>
        admin.query(
          `INSERT INTO kopilka.cart_scenario_items
             (id, scenario_id, cart_id, user_id, city_id, cart_item_id, product_id,
              store_offer_id, store_id, package_id, price_kind, price_history_id,
              package_count, purchase_quantity, package_quantity, package_unit,
              package_price, checkout_cost, used_cost, leftover_cost)
           VALUES ('50000000-0000-5000-8000-000000000038', $1, $2, $3, $4, $5, 'rice',
                   $6, $7, $8, 'verified', $9, 1, $10, $11, $12, 100, 100, 100, 0)`,
          [
            demoScenario, demoCart, userA, moscowId, demoCartItem, offer.offer_id,
            offer.store_id, offer.package_id, stalePriceId, demoOffer.base_quantity,
            offer.package_quantity, offer.package_unit,
          ]
        )
      );
      assert.equal(wrongPricingMode.code, "23514");
      });
    });

    await t.test("deleting a menu preserves an existing cart snapshot", async () => {
      const menuId = "60000000-0000-5000-8000-000000000001";
      const cartId = "60000000-0000-5000-8000-000000000002";
      await withRuntimeUser(admin, userA, async () => {
      await admin.query(
        `INSERT INTO kopilka.user_menus
           (id, user_id, city_id, people, days, daily_budget_per_person)
         VALUES ($1, $2, $3, 1, 1, 100)`,
        [menuId, userA, moscowId]
      );
      await admin.query(
        `INSERT INTO kopilka.shopping_carts
           (id, user_id, source_menu_id, city_id, pricing_mode, people, days,
            daily_budget_per_person)
         VALUES ($1, $2, $3, $4, 'demo', 1, 1, 100)`,
        [cartId, userA, menuId, moscowId]
      );
      await admin.query("DELETE FROM kopilka.user_menus WHERE id = $1", [menuId]);
      const cart = await admin.query(
        "SELECT id, source_menu_id FROM kopilka.shopping_carts WHERE id = $1",
        [cartId]
      );
      assert.deepEqual(cart.rows, [{ id: cartId, source_menu_id: null }]);
      });
    });

    await t.test("scenario source rules reject zero/multiple sources and wrong mode/store", async () => {
      const offer = await admin.query(`
        SELECT o.id AS offer_id, o.store_id, o.product_id, o.package_id,
               p.package_quantity::text, p.package_unit, p.base_quantity::text,
               d.id AS demo_id, d.price::text
        FROM kopilka.store_offers o
        JOIN kopilka.product_packages p ON p.id = o.package_id
        JOIN kopilka.demo_price_set_items d ON d.store_offer_id = o.id
        WHERE o.product_id = 'rice' AND o.store_id = 'magnit'
        LIMIT 1
      `);
      const item = offer.rows[0];
      const cartId = "30000000-0000-5000-8000-000000000001";
      const scenarioId = "30000000-0000-5000-8000-000000000002";
      const cartItemId = "30000000-0000-5000-8000-000000000003";
      await withRuntimeUser(admin, userA, async () => {
      await admin.query(
        `INSERT INTO kopilka.shopping_carts
           (id, user_id, city_id, pricing_mode, people, days, daily_budget_per_person)
         VALUES ($1, $2, $3, 'verified', 1, 1, 100)`,
        [cartId, userA, moscowId]
      );
      await admin.query(
        `INSERT INTO kopilka.shopping_cart_items
           (id, cart_id, user_id, product_id, required_quantity, pantry_quantity,
            purchase_quantity, unit, product_name_snapshot)
         VALUES ($1, $2, $3, 'rice', 1, 0, 1, 'g', 'Рис')`,
        [cartItemId, cartId, userA]
      );
      await admin.query(
        `INSERT INTO kopilka.cart_scenarios
           (id, cart_id, user_id, city_id, scenario_type)
         VALUES ($1, $2, $3, $4, 'magnit')`,
        [scenarioId, cartId, userA, moscowId]
      );

      const modeError = await expectDatabaseFailure(admin, () =>
        admin.query(
          `INSERT INTO kopilka.cart_scenario_items
             (id, scenario_id, cart_id, user_id, city_id, cart_item_id, product_id,
              store_offer_id, store_id, package_id, price_kind, demo_price_set_item_id,
              package_count, purchase_quantity, package_quantity, package_unit,
              package_price, checkout_cost, used_cost, leftover_cost)
           VALUES ('30000000-0000-5000-8000-000000000004', $1, $2, $3, $4, $5, 'rice',
                   $6, $7, $8, 'demo', $9, 1, 1, $10, $11, $12, $12, 0, $12)`,
          [
            scenarioId, cartId, userA, moscowId, cartItemId, item.offer_id, item.store_id,
            item.package_id, item.demo_id, item.package_quantity, item.package_unit, item.price,
          ]
        )
      );
      assert.equal(modeError.code, "23514");

      const wrongStoreCart = "30000000-0000-5000-8000-000000000021";
      const wrongStoreScenario = "30000000-0000-5000-8000-000000000022";
      const wrongStoreItem = "30000000-0000-5000-8000-000000000023";
      await admin.query(
        `INSERT INTO kopilka.shopping_carts
           (id, user_id, city_id, pricing_mode, people, days, daily_budget_per_person)
         VALUES ($1, $2, $3, 'demo', 1, 1, 100)`,
        [wrongStoreCart, userA, moscowId]
      );
      await admin.query(
        `INSERT INTO kopilka.shopping_cart_items
           (id, cart_id, user_id, product_id, required_quantity, pantry_quantity,
            purchase_quantity, unit, product_name_snapshot)
         VALUES ($1, $2, $3, 'rice', 1, 0, 1, 'g', 'Рис')`,
        [wrongStoreItem, wrongStoreCart, userA]
      );
      await admin.query(
        `INSERT INTO kopilka.cart_scenarios
           (id, cart_id, user_id, city_id, scenario_type)
         VALUES ($1, $2, $3, $4, 'pyaterochka')`,
        [wrongStoreScenario, wrongStoreCart, userA, moscowId]
      );
      const wrongStore = await expectDatabaseFailure(admin, () =>
        admin.query(
          `INSERT INTO kopilka.cart_scenario_items
             (id, scenario_id, cart_id, user_id, city_id, cart_item_id, product_id,
              store_offer_id, store_id, package_id, price_kind, demo_price_set_item_id,
              package_count, purchase_quantity, package_quantity, package_unit,
              package_price, checkout_cost, used_cost, leftover_cost)
           VALUES ('30000000-0000-5000-8000-000000000024', $1, $2, $3, $4, $5, 'rice',
                   $6, $7, $8, 'demo', $9, 1, 1, $10, $11, $12, $12, 0, $12)`,
          [
            wrongStoreScenario, wrongStoreCart, userA, moscowId, wrongStoreItem,
            item.offer_id, item.store_id, item.package_id, item.demo_id,
            item.package_quantity, item.package_unit, item.price,
          ]
        )
      );
      assert.equal(wrongStore.code, "23514");

      const secondCartId = "30000000-0000-5000-8000-000000000011";
      const secondScenarioId = "30000000-0000-5000-8000-000000000012";
      const zeroItemId = "30000000-0000-5000-8000-000000000013";
      await admin.query(
        `INSERT INTO kopilka.shopping_carts
           (id, user_id, city_id, pricing_mode, people, days, daily_budget_per_person)
         VALUES ($1, $2, $3, 'demo', 1, 1, 100)`,
        [secondCartId, userA, moscowId]
      );
      await admin.query(
        `INSERT INTO kopilka.shopping_cart_items
           (id, cart_id, user_id, product_id, required_quantity, pantry_quantity,
            purchase_quantity, unit, product_name_snapshot)
         VALUES ($1, $2, $3, 'rice', 0, 0, 0, 'g', 'Рис')`,
        [zeroItemId, secondCartId, userA]
      );
      await admin.query(
        `INSERT INTO kopilka.cart_scenarios
           (id, cart_id, user_id, city_id, scenario_type)
         VALUES ($1, $2, $3, $4, 'mixed')`,
        [secondScenarioId, secondCartId, userA, moscowId]
      );
      const zeroSourceError = await expectDatabaseFailure(admin, () =>
        admin.query(
          `INSERT INTO kopilka.cart_scenario_items
             (id, scenario_id, cart_id, user_id, city_id, cart_item_id, product_id,
              demo_price_set_item_id, package_count, purchase_quantity)
           VALUES ('30000000-0000-5000-8000-000000000014', $1, $2, $3, $4, $5,
                   'rice', $6, 0, 0)`,
          [secondScenarioId, secondCartId, userA, moscowId, zeroItemId, item.demo_id]
        )
      );
      assert.ok(["23514", "23503"].includes(zeroSourceError.code));
      const totals = await admin.query(
        "SELECT count(*)::integer AS count FROM kopilka.cart_scenario_items WHERE scenario_id = $1",
        [secondScenarioId]
      );
      assert.equal(totals.rows[0].count, 0);
      });
    });

    await t.test("runtime grants and source isolation are least-privilege", async () => {
      const privileges = await admin.query(`
        SELECT
          has_table_privilege('api_runtime', 'kopilka.products', 'UPDATE') AS runtime_updates_catalog,
          has_table_privilege('api_runtime', 'kopilka.price_history', 'INSERT') AS runtime_publishes_prices,
          has_table_privilege('api_runtime', 'kopilka.user_price_history', 'INSERT') AS runtime_adds_personal_prices,
          has_table_privilege('api_worker', 'kopilka.products', 'UPDATE') AS worker_updates_catalog,
          has_table_privilege('catalog_moderator', 'kopilka.price_history', 'INSERT') AS moderator_publishes
      `);
      assert.deepEqual(privileges.rows[0], {
        runtime_updates_catalog: false,
        runtime_publishes_prices: false,
        runtime_adds_personal_prices: true,
        worker_updates_catalog: false,
        moderator_publishes: true,
      });
    });

    await t.test("seed is idempotent and a forced seed failure rolls back", async () => {
      await withMigrationOwner(migrationUrl, async (owner) => {
        await owner.query("BEGIN");
        let ownerTransactionOpen = true;
        try {
          const before = await owner.query("SELECT count(*)::integer AS count FROM kopilka.products");
          const seedError = await expectApplicationFailure(owner, () =>
            seedDemoCatalog(owner, {
              afterProduct() {
                throw new Error("injected seed failure");
              },
            })
          );
          assert.match(seedError.message, /injected seed failure/);
          const afterFailure = await owner.query("SELECT count(*)::integer AS count FROM kopilka.products");
          assert.deepEqual(afterFailure.rows, before.rows);
          const result = await seedDemoCatalog(owner);
          assert.deepEqual(result, {
            products: 81,
            offers: 162,
            recipes: 44,
            ingredients: 217,
            steps: 168,
            demoPrices: 162,
          });

          await owner.query("SAVEPOINT seed_mismatch");
          await owner.query(
            "UPDATE kopilka.products SET name = name || ' (test mismatch)' WHERE id = 'rice'"
          );
          const mismatch = await expectApplicationFailure(owner, () => seedDemoCatalog(owner));
          assert.match(mismatch.message, /Product rice/);
          const unchanged = await owner.query(
            "SELECT name FROM kopilka.products WHERE id = 'rice'"
          );
          assert.match(unchanged.rows[0].name, /\(test mismatch\)$/);
          await owner.query("ROLLBACK TO SAVEPOINT seed_mismatch");
          await owner.query("RELEASE SAVEPOINT seed_mismatch");
          await owner.query("SET CONSTRAINTS ALL IMMEDIATE");
          await owner.query("ROLLBACK");
          ownerTransactionOpen = false;
        } finally {
          if (ownerTransactionOpen) {
            await owner.query("ROLLBACK");
          }
        }
      });
    });

    await admin.query("SET CONSTRAINTS ALL IMMEDIATE");
    await admin.query("ROLLBACK");
    transactionOpen = false;

    await t.test("seed rollback removes real inserts in an isolated database", {
      skip: !rollbackUrl && !required
        ? "Set TEST_ROLLBACK_DATABASE_URL for isolated PostgreSQL seed rollback coverage"
        : false,
    }, async () => {
      assert.ok(rollbackUrl, "TEST_ROLLBACK_DATABASE_URL is required");
      await assertSeedRollbackOnIsolatedDatabase(rollbackUrl, adminTarget);
    });

    await t.test("transaction-local RLS context does not survive connection transaction", async () => {
      await admin.query("BEGIN");
      await admin.query("SET LOCAL ROLE api_runtime");
      await admin.query("SELECT set_config('app.user_id', $1, true)", [userA]);
      assert.equal(
        (await admin.query("SELECT kopilka.current_app_user_id()::text AS user_id")).rows[0].user_id,
        userA
      );
      await admin.query("COMMIT");
      await admin.query("BEGIN");
      await admin.query("SET LOCAL ROLE api_runtime");
      assert.equal(
        (await admin.query("SELECT kopilka.current_app_user_id()::text AS user_id")).rows[0].user_id,
        null
      );
      await admin.query("ROLLBACK");
    });
  } finally {
    if (transactionOpen) {
      await admin.query("ROLLBACK");
    }
    await admin.end();
  }
});

import assert from "node:assert/strict";
import test from "node:test";
import {
  applyMigration,
  assertContinuousMigrationLedger,
  assertMigrationChecksum,
  loadMigrationFiles,
  runMigrations,
} from "../../scripts/migrate.mjs";
import {
  assertIntegrationAdminTarget,
  parseLocalPostgresUrl,
  validateIntegrationConnections,
} from "../../scripts/db-safety.mjs";
import { chooseMixedOffer, kopecksToMoney, moneyToKopecks } from "../../server/money.mjs";

test("migration checksum mismatch is explicit", () => {
  assert.throws(
    () => assertMigrationChecksum("expected", "actual", "0001_example"),
    /Checksum mismatch for migration 0001_example/
  );
});

test("migration ledger must be an exact continuous prefix before applying", async () => {
  const migrations = await loadMigrationFiles();
  assert.doesNotThrow(() =>
    assertContinuousMigrationLedger(migrations, migrations.slice(0, 3).map((migration) => ({
      migration_id: migration.id,
      checksum: migration.checksum,
    })))
  );
  assert.throws(
    () => assertContinuousMigrationLedger(migrations, [
      { migration_id: migrations[0].id, checksum: migrations[0].checksum },
      { migration_id: migrations[2].id, checksum: migrations[2].checksum },
    ]),
    /continuous prefix/
  );
  assert.throws(
    () => assertContinuousMigrationLedger(migrations, [
      { migration_id: "9999_unknown", checksum: "a".repeat(64) },
    ]),
    /continuous prefix/
  );
  assert.throws(
    () => assertContinuousMigrationLedger(migrations, [
      { migration_id: migrations[0].id, checksum: "a".repeat(64) },
    ]),
    /Checksum mismatch/
  );
});

test("test database URLs are rejected before connecting unless targets are local and exact", async () => {
  const validMigration = "postgresql://kopilka_migrator@localhost:5432/kopilka_vkusa_test";
  const validAdmin = "postgresql://kopilka_test_harness@127.0.0.1:5432/kopilka_vkusa_test";
  assert.doesNotThrow(() => validateIntegrationConnections({
    migrationUrl: validMigration,
    adminUrl: validAdmin,
  }));
  assert.throws(
    () => parseLocalPostgresUrl(
      "postgresql://kopilka_migrator@example.com:5432/kopilka_vkusa_test",
      "TEST_DATABASE_URL",
      "kopilka_vkusa_test",
      "kopilka_migrator"
    ),
    /localhost or 127\.0\.0\.1/
  );
  assert.throws(
    () => parseLocalPostgresUrl(
      "postgresql://kopilka_migrator@localhost:5433/kopilka_vkusa_test",
      "TEST_DATABASE_URL",
      "kopilka_vkusa_test",
      "kopilka_migrator"
    ),
    /port 5432/
  );
  assert.throws(
    () => parseLocalPostgresUrl(
      "postgresql://kopilka_migrator@localhost:5432/postgres",
      "TEST_DATABASE_URL",
      "kopilka_vkusa_test",
      "kopilka_migrator"
    ),
    /database kopilka_vkusa_test/
  );
  assert.throws(
    () => validateIntegrationConnections({
      migrationUrl: validMigration,
      adminUrl: "postgresql://test_harness@localhost:5432/other_test",
    }),
    /database kopilka_vkusa_test/
  );
  assert.throws(
    () => validateIntegrationConnections({
      migrationUrl: validMigration,
      adminUrl: "postgresql://api_runtime@localhost:5432/kopilka_vkusa_test",
    }),
    /separate test-harness/
  );
  assert.throws(
    () => validateIntegrationConnections({
      migrationUrl: validMigration,
      adminUrl: validAdmin,
      rollbackUrl: "postgresql://kopilka_migrator@localhost:5432/kopilka_vkusa_test",
    }),
    /database kopilka_vkusa_seed_rollback_test/
  );
  assert.doesNotThrow(() => validateIntegrationConnections({
    migrationUrl: validMigration,
    adminUrl: validAdmin,
    rollbackUrl: "postgresql://kopilka_migrator@localhost:5432/kopilka_vkusa_seed_rollback_test",
  }));
  assert.throws(
    () => validateIntegrationConnections({
      migrationUrl: validMigration,
      adminUrl: validAdmin,
      rollbackUrl: "postgresql://kopilka_test_harness@localhost:5432/kopilka_vkusa_seed_rollback_test",
    }),
    /unexpected PostgreSQL login role/
  );

  let connectCalled = false;
  const unopenedClient = {
    async connect() {
      connectCalled = true;
    },
    async end() {},
  };
  await assert.rejects(
    runMigrations({
      connectionString: "postgresql://kopilka_migrator@example.com:5432/kopilka_vkusa_test",
      client: unopenedClient,
    }),
    /localhost or 127\.0\.0\.1/
  );
  assert.equal(connectCalled, false, "Invalid target URL must be rejected before connecting");
});

test("test harness accepts only loopback endpoint forms on port 5432", async () => {
  const target = {
    database_name: "kopilka_vkusa_test",
    login_role: "kopilka_test_harness",
    version_num: 180007,
    server_address: "127.0.0.1",
    server_port: 5432,
    rolcanlogin: true,
    rolsuper: false,
    rolcreatedb: false,
    rolcreaterole: false,
    rolreplication: false,
    rolbypassrls: false,
    rolinherit: false,
    can_set_owner: false,
    can_set_runtime: true,
    can_set_moderator: true,
    memberships_are_minimal: true,
  };
  const client = {
    async query() {
      return { rows: [target] };
    },
  };
  assert.deepEqual(await assertIntegrationAdminTarget(client), target);
  for (const server_address of ["127.0.0.1", "127.0.0.1/32", "::1", "::1/128"]) {
    const addressClient = {
      async query() {
        return { rows: [{ ...target, server_address }] };
      },
    };
    assert.equal(
      (await assertIntegrationAdminTarget(addressClient)).server_address,
      server_address
    );
  }
  for (const server_port of [5432, "5432"]) {
    const portClient = {
      async query() {
        return { rows: [{ ...target, server_port }] };
      },
    };
    assert.equal((await assertIntegrationAdminTarget(portClient)).server_port, server_port);
  }
  for (const invalidEndpoint of [
    { server_address: "192.168.1.10", server_port: 5432 },
    { server_address: "127.0.0.2", server_port: 5432 },
    { server_address: "127.0.0.1/24", server_port: 5432 },
    { server_address: "::ffff:127.0.0.1", server_port: 5432 },
    { server_address: "127.0.0.1", server_port: "5433" },
    { server_address: "127.0.0.1", server_port: 5433 },
  ]) {
    await assert.rejects(
      assertIntegrationAdminTarget({
        async query() {
          return { rows: [{ ...target, ...invalidEndpoint }] };
        },
      }),
      /not to the required local PostgreSQL endpoint/
    );
  }

  await assert.rejects(
    assertIntegrationAdminTarget({
      async query() {
        return { rows: [{ ...target, can_set_moderator: false }] };
      },
    }),
    /SET ROLE access only to api_runtime and catalog_moderator/
  );
  await assert.rejects(
    assertIntegrationAdminTarget({
      async query() {
        return { rows: [{ ...target, login_role: "api_runtime" }] };
      },
    }),
    /kopilka_test_harness/
  );
  await assert.rejects(
    assertIntegrationAdminTarget({
      async query() {
        return { rows: [{ ...target, rolbypassrls: true }] };
      },
    }),
    /non-privileged kopilka_test_harness/
  );
  await assert.rejects(
    assertIntegrationAdminTarget({
      async query() {
        return { rows: [{ ...target, memberships_are_minimal: false }] };
      },
    }),
    /non-privileged kopilka_test_harness/
  );
});

test("failed seed rolls back the migration transaction and does not record ledger entry", async () => {
  const statements = [];
  const client = {
    async query(sql) {
      statements.push(sql);
      return { rows: [], rowCount: 0 };
    },
  };
  await assert.rejects(
    applyMigration(
      client,
      {
        id: "0009_seed_demo_catalog",
        sql: "SELECT 1",
        checksum: "a".repeat(64),
      },
      async () => {
        throw new Error("seed failed");
      }
    ),
    /seed failed/
  );
  assert.deepEqual(statements, ["BEGIN", "SELECT 1", "ROLLBACK"]);
});

test("money strings round-trip through exact integer kopecks", () => {
  assert.equal(moneyToKopecks("31000000.00"), 3100000000n);
  assert.equal(kopecksToMoney(3100000000n), "31000000.00");
  assert.throws(() => moneyToKopecks(1.25), /canonical decimal string/);
  assert.throws(() => moneyToKopecks("1.234"), /canonical decimal string/);
});

test("mixed offer selection is deterministic by checkout, leftovers, then stable IDs", () => {
  const candidates = [
    {
      storeId: "pyaterochka",
      storeOfferId: "offer-b",
      packageBaseQuantity: "1000",
      packagePrice: "5.00",
    },
    {
      storeId: "magnit",
      storeOfferId: "offer-a",
      packageBaseQuantity: "500",
      packagePrice: "5.00",
    },
  ];
  const selected = chooseMixedOffer({ purchaseQuantity: "500", candidates });
  assert.equal(selected.storeId, "magnit");
  assert.equal(selected.storeOfferId, "offer-a");
  assert.equal(selected.checkout, "5.00");
  assert.equal(selected.usedCost, "5.00");
  assert.equal(selected.leftoverCost, "0.00");
  assert.deepEqual(
    chooseMixedOffer({ purchaseQuantity: "500", candidates: [...candidates].reverse() }),
    selected
  );
  const stableTie = chooseMixedOffer({
    purchaseQuantity: "500",
    candidates: [
      { storeId: "pyaterochka", storeOfferId: "offer-a", packageBaseQuantity: "500", packagePrice: "5.00" },
      { storeId: "magnit", storeOfferId: "offer-z", packageBaseQuantity: "500", packagePrice: "5.00" },
      { storeId: "magnit", storeOfferId: "offer-a", packageBaseQuantity: "500", packagePrice: "5.00" },
    ],
  });
  assert.equal(stableTie.storeId, "magnit");
  assert.equal(stableTie.storeOfferId, "offer-a");
});

test("mixed offer selection applies half-up and enforces package and checkout limits", () => {
  const selected = chooseMixedOffer({
    purchaseQuantity: "1",
    candidates: [{
      storeId: "magnit",
      storeOfferId: "tie",
      packageBaseQuantity: "2",
      packagePrice: "0.05",
    }],
  });
  assert.equal(selected.usedCost, "0.03");
  assert.equal(selected.leftoverCost, "0.02");
  assert.throws(() => chooseMixedOffer({
    purchaseQuantity: "10000001",
    candidates: [{
      storeId: "magnit",
      storeOfferId: "too-many-packages",
      packageBaseQuantity: "1",
      packagePrice: "1.00",
    }],
  }), /Package count/);
});

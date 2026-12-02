import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  acquireMigrationLock,
  assertMigrationTarget,
  createClient,
  EXPECTED_DATABASE,
  releaseMigrationLock,
  sanitizedErrorMessage,
  validateMigrationConnection,
} from "./db-safety.mjs";
import { seedDemoCatalog } from "./seed-demo-catalog.mjs";

const MIGRATIONS_DIRECTORY = fileURLToPath(new URL("../db/migrations/", import.meta.url));
const EXPECTED_MIGRATIONS = [
  "0001_geography_stores.sql",
  "0002_products_packages_offers.sql",
  "0003_recipes_versions.sql",
  "0004_app_users.sql",
  "0005_user_planning.sql",
  "0006_pricing.sql",
  "0007_carts.sql",
  "0008_integrity_security.sql",
  "0009_seed_demo_catalog.sql",
];

export function assertMigrationChecksum(expected, actual, id) {
  if (expected !== actual) {
    throw new Error(`Checksum mismatch for migration ${id}`);
  }
}

export function assertContinuousMigrationLedger(migrations, appliedRows) {
  if (appliedRows.length > migrations.length) {
    throw new Error("Migration ledger contains more entries than the canonical ledger");
  }
  for (let index = 0; index < appliedRows.length; index += 1) {
    const expected = migrations[index];
    const applied = appliedRows[index];
    if (!expected || applied.migration_id !== expected.id) {
      throw new Error(`Migration ledger is not a continuous prefix at entry ${index + 1}`);
    }
    assertMigrationChecksum(applied.checksum, expected.checksum, expected.id);
  }
}

export async function loadMigrationFiles(directory = MIGRATIONS_DIRECTORY) {
  const filenames = (await readdir(directory)).filter((name) => name.endsWith(".sql")).sort();
  if (JSON.stringify(filenames) !== JSON.stringify(EXPECTED_MIGRATIONS)) {
    throw new Error("Migration directory must contain exactly the canonical 0001-0009 ledger");
  }

  return Promise.all(
    filenames.map(async (filename) => {
      const sql = await readFile(path.join(directory, filename), "utf8");
      const id = filename.slice(0, -4);
      const hash = createHash("sha256");
      hash.update(filename);
      hash.update("\0");
      hash.update(sql);
      if (id === "0009_seed_demo_catalog") {
        for (const relativePath of [
          "scripts/seed-demo-catalog.mjs",
          "data/products.json",
          "data/recipes.json",
        ]) {
          hash.update("\0");
          hash.update(relativePath);
          hash.update("\0");
          hash.update(await readFile(fileURLToPath(new URL(`../${relativePath}`, import.meta.url))));
        }
      }
      return { id, filename, sql, checksum: hash.digest("hex") };
    })
  );
}

async function ensureLedger(client) {
  await client.query(`
    CREATE TABLE IF NOT EXISTS kopilka.schema_migrations (
      migration_id text PRIMARY KEY,
      checksum char(64) NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'),
      applied_at timestamptz NOT NULL DEFAULT now()
    )
  `);
}

async function assertSchemaPreflight(client) {
  const { rows } = await client.query(`
    SELECT n.oid AS schema_oid,
           pg_get_userbyid(n.nspowner) AS schema_owner,
           c.oid AS ledger_oid,
           c.relkind AS ledger_kind,
           pg_get_userbyid(c.relowner) AS ledger_owner
    FROM pg_namespace n
    LEFT JOIN pg_class c
      ON c.relnamespace = n.oid AND c.relname = 'schema_migrations'
    WHERE n.nspname = 'kopilka'
  `);
  const schema = rows[0];
  if (!schema) {
    throw new Error("Required schema kopilka does not exist");
  }
  if (schema.schema_owner !== "kopilka_owner") {
    throw new Error("Schema kopilka must be owned by kopilka_owner");
  }
  if (schema.ledger_oid) {
    if (schema.ledger_kind !== "r" || schema.ledger_owner !== "kopilka_owner") {
      throw new Error("Migration ledger must be a kopilka_owner-owned table");
    }
    const ownership = await client.query(`
      SELECT
        EXISTS (
          SELECT 1 FROM pg_class
          WHERE relnamespace = $1 AND relowner <> (
            SELECT oid FROM pg_roles WHERE rolname = 'kopilka_owner'
          )
        ) OR EXISTS (
          SELECT 1 FROM pg_proc
          WHERE pronamespace = $1 AND proowner <> (
            SELECT oid FROM pg_roles WHERE rolname = 'kopilka_owner'
          )
        ) OR EXISTS (
          SELECT 1 FROM pg_type
          WHERE typnamespace = $1 AND typowner <> (
            SELECT oid FROM pg_roles WHERE rolname = 'kopilka_owner'
          )
        ) OR EXISTS (
          SELECT 1 FROM pg_collation
          WHERE collnamespace = $1 AND collowner <> (
            SELECT oid FROM pg_roles WHERE rolname = 'kopilka_owner'
          )
        ) OR EXISTS (
          SELECT 1 FROM pg_conversion
          WHERE connamespace = $1 AND conowner <> (
            SELECT oid FROM pg_roles WHERE rolname = 'kopilka_owner'
          )
        ) OR EXISTS (
          SELECT 1 FROM pg_operator
          WHERE oprnamespace = $1 AND oprowner <> (
            SELECT oid FROM pg_roles WHERE rolname = 'kopilka_owner'
          )
        ) AS has_foreign_owned_objects
    `, [schema.schema_oid]);
    if (ownership.rows[0].has_foreign_owned_objects) {
      throw new Error("Schema kopilka contains objects not owned by kopilka_owner");
    }
    return true;
  }

  const occupied = await client.query(`
    SELECT
      EXISTS (SELECT 1 FROM pg_class WHERE relnamespace = $1) OR
      EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace = $1) OR
      EXISTS (SELECT 1 FROM pg_type WHERE typnamespace = $1) OR
      EXISTS (SELECT 1 FROM pg_collation WHERE collnamespace = $1) OR
      EXISTS (SELECT 1 FROM pg_conversion WHERE connamespace = $1) OR
      EXISTS (SELECT 1 FROM pg_operator WHERE oprnamespace = $1) OR
      EXISTS (SELECT 1 FROM pg_opclass WHERE opcnamespace = $1) OR
      EXISTS (SELECT 1 FROM pg_opfamily WHERE opfnamespace = $1) AS occupied
  `, [schema.schema_oid]);
  if (occupied.rows[0].occupied) {
    throw new Error("Schema kopilka is not empty and has no migration ledger; refusing to proceed");
  }
  return false;
}

export async function applyMigration(
  client,
  migration,
  seed = seedDemoCatalog,
  { initializeLedger = false } = {}
) {
  await client.query("BEGIN");
  try {
    if (initializeLedger) {
      await ensureLedger(client);
    }
    await client.query(migration.sql);
    if (migration.id === "0009_seed_demo_catalog") {
      await seed(client);
    }
    await client.query(
      "INSERT INTO kopilka.schema_migrations (migration_id, checksum) VALUES ($1, $2)",
      [migration.id, migration.checksum]
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

export async function runMigrations(options = {}) {
  const { connectionString } = options;
  const targetConfig = validateMigrationConnection(connectionString);
  const migrations = await loadMigrationFiles();
  const client = options.client ?? createClient(connectionString);
  let lockHeld = false;
  try {
    await client.connect();
    const actualTarget = await assertMigrationTarget(client);
    await acquireMigrationLock(client);
    lockHeld = true;
    if (targetConfig.database !== EXPECTED_DATABASE) {
      throw new Error(`Refusing database ${targetConfig.database}`);
    }
    const hasLedger = await assertSchemaPreflight(client);
    const existing = hasLedger
      ? await client.query(
          "SELECT migration_id, checksum FROM kopilka.schema_migrations ORDER BY migration_id"
        )
      : { rows: [] };
    assertContinuousMigrationLedger(migrations, existing.rows);

    for (let index = existing.rows.length; index < migrations.length; index += 1) {
      const migration = migrations[index];
      await applyMigration(client, migration, seedDemoCatalog, {
        initializeLedger: !hasLedger && index === 0,
      });
      console.log(`Applied ${migration.id}`);
    }
    return {
      applied: migrations.map(({ id }) => id),
      count: migrations.length,
      serverAddress: actualTarget.server_address,
      serverPort: actualTarget.server_port,
    };
  } finally {
    if (lockHeld) {
      try {
        await releaseMigrationLock(client);
      } finally {
        await client.end();
      }
    } else {
      await client.end();
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await runMigrations();
  } catch (error) {
    console.error(`Migration failed: ${sanitizedErrorMessage(error)}`);
    process.exitCode = 1;
  }
}

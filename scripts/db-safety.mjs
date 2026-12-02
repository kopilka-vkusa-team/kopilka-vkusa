import { Client } from "pg";

export const EXPECTED_DATABASE = "kopilka_vkusa_test";
export const ROLLBACK_TEST_DATABASE = "kopilka_vkusa_seed_rollback_test";
export const MIGRATION_ROLE = "kopilka_migrator";
export const OWNER_ROLE = "kopilka_owner";
export const TEST_HARNESS_ROLE = "kopilka_test_harness";
export const MIGRATION_LOCK = [184721, 9001];
export const LOOPBACK_PORT = 5432;
const APPLICATION_ROLES = new Set([
  MIGRATION_ROLE,
  OWNER_ROLE,
  "api_runtime",
  "api_worker",
  "catalog_moderator",
]);

function assertTargetParts({ host, port, database, user }, label, expectedDatabase, expectedUser) {
  const normalizedHost = String(host ?? "").toLowerCase();
  const normalizedPort = Number(port || LOOPBACK_PORT);
  if (normalizedHost !== "localhost" && normalizedHost !== "127.0.0.1") {
    throw new Error(`${label} must use localhost or 127.0.0.1`);
  }
  if (normalizedPort !== LOOPBACK_PORT) {
    throw new Error(`${label} must use port ${LOOPBACK_PORT}`);
  }
  if (database === "postgres" || database !== expectedDatabase) {
    throw new Error(`${label} must use database ${expectedDatabase}`);
  }
  if (!user || (expectedUser && user !== expectedUser)) {
    throw new Error(`${label} has an unexpected PostgreSQL login role`);
  }
  return {
    host: "loopback",
    port: normalizedPort,
    database,
    user,
  };
}

function hasExpectedLocalEndpoint(serverAddress, serverPort) {
  const normalizedPort = typeof serverPort === "number"
    ? serverPort
    : typeof serverPort === "string" && /^\d+$/.test(serverPort)
      ? Number(serverPort)
      : Number.NaN;
  return ["127.0.0.1", "127.0.0.1/32", "::1", "::1/128"].includes(serverAddress) &&
    Number.isInteger(normalizedPort) &&
    normalizedPort === LOOPBACK_PORT;
}

export function parseLocalPostgresUrl(connectionString, label, expectedDatabase, expectedUser) {
  let url;
  try {
    url = new URL(connectionString);
  } catch {
    throw new Error(`${label} must be a PostgreSQL URL`);
  }
  if (
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.search ||
    url.hash
  ) {
    throw new Error(`${label} must be a plain PostgreSQL URL without query overrides`);
  }
  let database;
  let user;
  try {
    database = decodeURIComponent(url.pathname.slice(1));
    user = decodeURIComponent(url.username);
  } catch {
    throw new Error(`${label} contains invalid URL encoding`);
  }
  if (database.includes("/") || !url.hostname) {
    throw new Error(`${label} must identify exactly one database and host`);
  }
  return assertTargetParts(
    { host: url.hostname, port: url.port || LOOPBACK_PORT, database, user },
    label,
    expectedDatabase,
    expectedUser
  );
}

export function validateSameLocalServer(left, right, label) {
  if (
    left.host !== right.host ||
    left.port !== right.port ||
    left.database !== right.database
  ) {
    throw new Error(`${label} must point to the same local server and database`);
  }
}

export function validateSameLocalEndpoint(left, right, label) {
  if (left.host !== right.host || left.port !== right.port) {
    throw new Error(`${label} must point to the same local PostgreSQL server`);
  }
}

export function validateIntegrationConnections({ migrationUrl, adminUrl, rollbackUrl }) {
  const migration = parseLocalPostgresUrl(
    migrationUrl,
    "TEST_DATABASE_URL",
    EXPECTED_DATABASE,
    MIGRATION_ROLE
  );
  const admin = parseLocalPostgresUrl(
    adminUrl,
    "TEST_ADMIN_DATABASE_URL",
    EXPECTED_DATABASE
  );
  if (APPLICATION_ROLES.has(admin.user)) {
    throw new Error("TEST_ADMIN_DATABASE_URL must use a separate test-harness login role");
  }
  validateSameLocalServer(migration, admin, "TEST_DATABASE_URL and TEST_ADMIN_DATABASE_URL");

  let rollback;
  if (rollbackUrl) {
    rollback = parseLocalPostgresUrl(
      rollbackUrl,
      "TEST_ROLLBACK_DATABASE_URL",
      ROLLBACK_TEST_DATABASE,
      MIGRATION_ROLE
    );
    validateSameLocalEndpoint(migration, rollback, "TEST_ROLLBACK_DATABASE_URL");
  }
  return { migration, admin, rollback };
}

export function validateMigrationConnection(connectionString) {
  const configuredUrl = connectionString ?? process.env.DATABASE_URL;
  if (configuredUrl) {
    return parseLocalPostgresUrl(
      configuredUrl,
      "Migration connection",
      EXPECTED_DATABASE,
      MIGRATION_ROLE
    );
  }
  if (process.env.PGHOSTADDR || process.env.PGSERVICE || process.env.PGSERVICEFILE) {
    throw new Error("Migration connection must not use PGHOSTADDR or PostgreSQL service files");
  }
  return assertTargetParts({
    host: process.env.PGHOST || "localhost",
    port: process.env.PGPORT || LOOPBACK_PORT,
    database: process.env.PGDATABASE,
    user: process.env.PGUSER,
  }, "Migration connection", EXPECTED_DATABASE, MIGRATION_ROLE);
}

export function createClient(connectionString = process.env.DATABASE_URL) {
  return connectionString
    ? new Client({ connectionString })
    : new Client();
}

export async function assertIntegrationAdminTarget(client, expectedDatabase = EXPECTED_DATABASE) {
  const { rows } = await client.query(`
    SELECT current_database() AS database_name,
           session_user AS login_role,
           current_setting('server_version_num')::integer AS version_num,
           inet_server_addr()::text AS server_address,
           inet_server_port() AS server_port,
           r.rolcanlogin,
           r.rolsuper,
           r.rolcreatedb,
           r.rolcreaterole,
           r.rolreplication,
           r.rolbypassrls,
           r.rolinherit,
           pg_has_role(session_user, $1, 'SET') AS can_set_owner,
           pg_has_role(session_user, $2, 'SET') AS can_set_runtime,
           pg_has_role(session_user, $3, 'SET') AS can_set_moderator,
           (
             SELECT count(*) = 2 AND NOT EXISTS (
               SELECT 1
               FROM pg_auth_members m
               JOIN pg_roles granted_role ON granted_role.oid = m.roleid
               WHERE m.member = r.oid
                 AND (
                   granted_role.rolname NOT IN ('api_runtime', 'catalog_moderator') OR
                   NOT m.set_option OR m.inherit_option OR m.admin_option
                 )
             )
             FROM pg_auth_members m
             WHERE m.member = r.oid
           ) AS memberships_are_minimal
    FROM pg_roles r
    WHERE r.rolname = session_user
  `, [OWNER_ROLE, "api_runtime", "catalog_moderator"]);
  const target = rows[0];
  if (!target || target.database_name !== expectedDatabase) {
    throw new Error(`Test harness must connect to ${expectedDatabase}`);
  }
  if (target.version_num < 180000 || target.version_num >= 190000) {
    throw new Error(`PostgreSQL 18 is required; server_version_num is ${target.version_num}`);
  }
  if (!hasExpectedLocalEndpoint(target.server_address, target.server_port)) {
    throw new Error("Test harness connection is not to the required local PostgreSQL endpoint");
  }
  if (
    target.login_role !== TEST_HARNESS_ROLE ||
    APPLICATION_ROLES.has(target.login_role) ||
    !target.rolcanlogin ||
    target.rolsuper ||
    target.rolcreatedb ||
    target.rolcreaterole ||
    target.rolreplication ||
    target.rolbypassrls ||
    target.rolinherit ||
    target.can_set_owner ||
    !target.can_set_runtime ||
    !target.can_set_moderator ||
    !target.memberships_are_minimal
  ) {
    throw new Error(
      `TEST_ADMIN_DATABASE_URL requires non-privileged ${TEST_HARNESS_ROLE} with SET ROLE access only to api_runtime and catalog_moderator`
    );
  }
  return target;
}

export async function assertMigrationTarget(client, expectedDatabase = EXPECTED_DATABASE) {
  const { rows } = await client.query(`
    SELECT current_database() AS database_name,
           session_user AS login_role,
           current_setting('server_version_num')::integer AS version_num,
           inet_server_addr()::text AS server_address,
           inet_server_port() AS server_port
  `);
  const target = rows[0];
  if (target.database_name !== expectedDatabase) {
    throw new Error(`Refusing database ${target.database_name}; expected ${expectedDatabase}`);
  }
  if (target.login_role !== MIGRATION_ROLE) {
    throw new Error(`Migration connection must use ${MIGRATION_ROLE}, not ${target.login_role}`);
  }
  if (target.version_num < 180000 || target.version_num >= 190000) {
    throw new Error(`PostgreSQL 18 is required; server_version_num is ${target.version_num}`);
  }
  if (!hasExpectedLocalEndpoint(target.server_address, target.server_port)) {
    throw new Error("PostgreSQL server address is not the required local endpoint");
  }
  const privileges = await client.query(`
    SELECT r.rolcanlogin, r.rolsuper, r.rolcreatedb, r.rolcreaterole,
           r.rolreplication, r.rolbypassrls, r.rolinherit,
           m.set_option, m.inherit_option, m.admin_option
    FROM pg_roles r
    LEFT JOIN pg_auth_members m
      ON m.member = r.oid
     AND m.roleid = (SELECT oid FROM pg_roles WHERE rolname = $1)
    WHERE r.rolname = session_user
  `, [OWNER_ROLE]);
  const migrationRole = privileges.rows[0];
  if (
    !migrationRole ||
    !migrationRole.rolcanlogin ||
    migrationRole.rolsuper ||
    migrationRole.rolcreatedb ||
    migrationRole.rolcreaterole ||
    migrationRole.rolreplication ||
    migrationRole.rolbypassrls ||
    migrationRole.rolinherit ||
    migrationRole.set_option !== true ||
    migrationRole.inherit_option !== false ||
    migrationRole.admin_option !== false
  ) {
    throw new Error("Migration role must be NOINHERIT, non-admin, and have SET-only owner membership");
  }

  await client.query(`SET ROLE ${OWNER_ROLE}`);
  const role = await client.query("SELECT current_user AS role_name");
  if (role.rows[0].role_name !== OWNER_ROLE) {
    throw new Error(`SET ROLE did not switch to ${OWNER_ROLE}`);
  }
  return target;
}

export async function acquireMigrationLock(client) {
  await client.query("SELECT pg_advisory_lock($1, $2)", MIGRATION_LOCK);
}

export async function releaseMigrationLock(client) {
  await client.query("SELECT pg_advisory_unlock($1, $2)", MIGRATION_LOCK);
}

export function sanitizedErrorMessage(error) {
  return String(error?.message ?? error).replace(
    /(postgres(?:ql)?:\/\/[^:\s/]+):[^@\s/]+@/gi,
    "$1:[redacted]@"
  );
}

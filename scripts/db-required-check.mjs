import { spawnSync } from "node:child_process";

const requiredVariables = [
  "TEST_DATABASE_URL",
  "TEST_ADMIN_DATABASE_URL",
  "TEST_ROLLBACK_DATABASE_URL",
];
const missing = requiredVariables.filter((name) => !process.env[name]);

if (missing.length > 0) {
  console.error(`Required PostgreSQL integration variables are missing: ${missing.join(", ")}`);
  process.exitCode = 1;
} else {
  const result = spawnSync(
    process.execPath,
    [
      "--test",
      "tests/db/runner-unit.test.mjs",
      "tests/db/migrations.integration.test.mjs",
    ],
    {
      env: { ...process.env, REQUIRE_POSTGRES_TESTS: "1" },
      stdio: "inherit",
    }
  );
  if (result.error) {
    throw result.error;
  }
  process.exitCode = result.status ?? 1;
}

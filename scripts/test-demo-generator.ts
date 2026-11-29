import {
  assertDemoGeneratorSafeToRun,
  validateLocalTestAppOrigin,
  validateTestDatabaseEnv,
} from "../src/lib/test-db-guard";

/**
 * Disabled by default: sending POST /api/demo-data to a local Next.js server
 * cannot safely proceed until BOTH the script and the running Next.js server
 * are independently verified to target the same isolated test database without
 * exposing database credentials or weakening authentication.
 */
async function run() {
  validateTestDatabaseEnv(process.env);
  validateLocalTestAppOrigin(process.argv, process.env);
  assertDemoGeneratorSafeToRun(process.argv, process.env);
}

run().catch((e) => {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
});

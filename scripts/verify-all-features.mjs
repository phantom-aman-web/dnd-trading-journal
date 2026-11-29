import {
  assertApiE2eHarnessSafeToRun,
  resolveExplicitSyntheticSeedEmail,
  validateLocalTestAppOrigin,
  validateTestDatabaseEnv,
} from "../src/lib/test-db-guard";

/**
 * Disabled by default: sending POST requests to /api/auth, /api/no-trades,
 * /api/strategies, /api/dictionary, and /api/archive cannot safely proceed
 * until BOTH the script environment and the running Next.js server are
 * independently verified to target the same isolated test database without
 * exposing database credentials or weakening authentication.
 */
async function main() {
  validateTestDatabaseEnv(process.env);
  validateLocalTestAppOrigin(process.argv, process.env);
  resolveExplicitSyntheticSeedEmail(process.argv, process.env);
  assertApiE2eHarnessSafeToRun(process.argv, process.env);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});

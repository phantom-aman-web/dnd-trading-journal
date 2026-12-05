import { spawnSync } from "child_process";
import fs from "fs";
import path from "path";
import {
  DB_DEPENDENT_TEST_FILES,
  buildValidatedChildTestEnv,
  isDbDependentTestFile,
  parseDotEnvContent,
} from "../src/lib/test-db-guard";

const OFFLINE_TEST_FILES = [
  "src/lib/accounts-currency.test.ts",
  "src/lib/analytics-honesty.test.ts",
  "src/lib/backup-safety.test.ts",
  "src/lib/behavioral-engine.test.ts",
  "src/lib/broker-csv-mappings.test.ts",
  "src/lib/checklist-adherence.test.ts",
  "src/lib/confirm-dialog.test.ts",
  "src/lib/duration-analytics.test.ts",
  "src/lib/evidence-modal.test.ts",
  "src/lib/filter-presets.test.ts",
  "src/lib/financial-engine.test.ts",
  "src/lib/financial-oracle.test.ts",
  "src/lib/global-search-domains.test.ts",
  "src/lib/import-and-sync.test.ts",
  "src/lib/initial-risk-repair.test.ts",
  "src/lib/instrument-catalog.test.ts",
  "src/lib/offline-sync.test.ts",
  "src/lib/onboarding-and-walkthrough.test.ts",
  "src/lib/optimistic-mutations.test.ts",
  "src/lib/optimistic.test.ts",
  "src/lib/phase1-4-acceptance-deep.test.ts",
  "src/lib/phase1-hardening.test.ts",
  "src/lib/phase2-workflow.test.ts",
  "src/lib/phase3-analytics.test.ts",
  "src/lib/phase4-secondary-workflows.test.ts",
  "src/lib/phase5-workspace-widgets.test.ts",
  "src/lib/population.test.ts",
  "src/lib/prop-firm-engine.test.ts",
  "src/lib/prop-lifecycle.test.ts",
  "src/lib/prop-phase-isolation.test.ts",
  "src/lib/prop-reconciliation.test.ts",
  "src/lib/prop-rules/rulebook-engine.test.ts",
  "src/lib/prop-simulator.test.ts",
  "src/lib/refresh-stability.test.ts",
  "src/lib/report-builder-formatting.test.ts",
  "src/lib/strategy-comparison.test.ts",
  "src/lib/strategy-custom-fields.test.ts",
  "src/lib/strategy-management.test.ts",
  "src/lib/terminal-theme.test.ts",
  "src/lib/test-db-guard.test.ts",
  "src/lib/trade-form-risk.test.ts",
  "src/lib/trade-outcome.test.ts",
  "src/lib/trading-session.test.ts",
  "src/lib/trades-filtering.test.ts",
  "src/lib/trades-log-tabs.test.ts",
  "src/lib/trades-pagination-search.test.ts",
  "src/lib/ux-architecture.test.ts",
  "src/lib/view-state.test.ts",
  "src/lib/watchlist-outcomes.test.ts",
  "src/lib/xlsx-importer.test.ts",
  "src/lib/telegram/advanced-templates.test.ts",
  "src/lib/telegram/encryption.test.ts",
  "src/lib/telegram/formatter.test.ts",
  "src/lib/telegram/multi-image-publishing.test.ts",
  "src/lib/telegram/telegram-integration.test.ts",
] as const;

type SuiteStatus = "PASS" | "FAIL" | "BLOCKED";

interface SuiteResult {
  file: string;
  category: "offline" | "db-dependent";
  status: SuiteStatus;
  ran: boolean;
  passCount: number;
  failCount: number;
  expectCount: number;
  durationMs: number;
  reason?: string;
}

const args = process.argv.slice(2);
const offlineOnly = args.includes("--offline") || args.includes("--offline-only");
const dbOnly = args.includes("--db") || args.includes("--db-only");
const envFileArg = args.find((a) => a.startsWith("--env-file="));
const envFilePath = envFileArg ? envFileArg.slice("--env-file=".length) : null;

if (offlineOnly && dbOnly) {
  console.error("[run-all-tests] Cannot combine --offline and --db flags.");
  process.exit(1);
}

let explicitEnvOverrides: Record<string, string> = {};
if (envFilePath) {
  const resolved = path.resolve(process.cwd(), envFilePath);
  if (!fs.existsSync(resolved)) {
    console.error(`[run-all-tests] Specified --env-file does not exist: ${envFilePath}`);
    process.exit(1);
  }
  explicitEnvOverrides = parseDotEnvContent(fs.readFileSync(resolved, "utf-8"));
}

const targetFiles: string[] = dbOnly
  ? [...DB_DEPENDENT_TEST_FILES]
  : [...OFFLINE_TEST_FILES, ...DB_DEPENDENT_TEST_FILES];

let validatedDbEnv: Record<string, string | undefined> | null = null;
let dbBlockReason: string | null = null;

if (!offlineOnly) {
  try {
    const validated = buildValidatedChildTestEnv(process.env, explicitEnvOverrides);
    validatedDbEnv = validated.env;
    console.log(
      `[run-all-tests] Isolated DB environment verified (${validated.validation.hostname}/${validated.validation.database}; ${validated.validation.isolationBasis}).`
    );
  } catch (err) {
    dbBlockReason = err instanceof Error ? err.message : String(err);
    console.error(`[run-all-tests] DB-dependent tests BLOCKED: ${dbBlockReason}`);
    if (dbOnly) {
      process.exit(1);
    }
  }
} else {
  dbBlockReason = "Skipped DB-dependent suites (--offline mode requested).";
}

const results: SuiteResult[] = [];
let totalPass = 0;
let totalFail = 0;
let totalExpect = 0;

console.log(`Starting sequential test run for ${targetFiles.length} test files...\n`);

for (const file of targetFiles) {
  const isDbFile = isDbDependentTestFile(file);
  const category: "offline" | "db-dependent" = isDbFile ? "db-dependent" : "offline";

  if (isDbFile && !validatedDbEnv) {
    results.push({
      file,
      category,
      status: "BLOCKED",
      ran: false,
      passCount: 0,
      failCount: 0,
      expectCount: 0,
      durationMs: 0,
      reason: dbBlockReason || "Isolated test database environment not validated.",
    });
    console.log(`[BLOCKED] ${file} -> ${dbBlockReason}`);
    continue;
  }

  const start = Date.now();
  const bunArgs = isDbFile && envFilePath ? ["test", `--env-file=${envFilePath}`, file] : ["test", file];
  const childEnv = isDbFile && validatedDbEnv ? validatedDbEnv : process.env;

  const proc = spawnSync("bun", bunArgs, {
    encoding: "utf-8",
    env: childEnv as NodeJS.ProcessEnv,
  });
  const duration = Date.now() - start;
  const stdout = (proc.stdout || "") + (proc.stderr || "");

  const passMatch = stdout.match(/(\d+)\s+pass/);
  const failMatch = stdout.match(/(\d+)\s+fail/);
  const expectMatch = stdout.match(/(\d+)\s+expect\(\)/);

  const passes = passMatch ? parseInt(passMatch[1], 10) : 0;
  const fails = failMatch ? parseInt(failMatch[1], 10) : 0;
  const expects = expectMatch ? parseInt(expectMatch[1], 10) : 0;

  totalPass += passes;
  totalFail += fails;
  totalExpect += expects;

  const isSuccess = proc.status === 0 && fails === 0;
  const status: SuiteStatus = isSuccess ? "PASS" : "FAIL";

  results.push({
    file,
    category,
    status,
    ran: true,
    passCount: passes,
    failCount: fails,
    expectCount: expects,
    durationMs: duration,
  });

  console.log(
    `[${status}] ${file} -> ${passes} pass, ${fails} fail, ${expects} expect (${(duration / 1000).toFixed(2)}s)`
  );
  if (!isSuccess) {
    console.error(stdout);
  }
}

const ranSuites = results.filter((r) => r.ran);
const passedSuites = results.filter((r) => r.status === "PASS");
const failedSuites = results.filter((r) => r.status === "FAIL");
const blockedSuites = results.filter((r) => r.status === "BLOCKED");

console.log("\n==========================================");
console.log(`TOTAL CONFIGURED SUITES: ${results.length}`);
console.log(`RAN SUITES:     ${ranSuites.length}`);
console.log(`PASSED SUITES:  ${passedSuites.length}`);
console.log(`FAILED SUITES:  ${failedSuites.length}`);
console.log(`BLOCKED SUITES: ${blockedSuites.length}`);
console.log(`TOTAL TESTS:    ${totalPass + totalFail}`);
console.log(`TOTAL PASSES:   ${totalPass}`);
console.log(`TOTAL FAILS:    ${totalFail}`);
console.log(`TOTAL EXPECTS:  ${totalExpect}`);
console.log("==========================================");

fs.writeFileSync(
  "test-results-final.json",
  JSON.stringify(
    {
      timestamp: new Date().toISOString(),
      mode: offlineOnly ? "offline" : dbOnly ? "db-only" : "full",
      totalSuites: results.length,
      ranSuites: ranSuites.length,
      passedSuites: passedSuites.length,
      failedSuites: failedSuites.length,
      blockedSuites: blockedSuites.length,
      totalPass,
      totalFail,
      totalExpect,
      suites: results,
    },
    null,
    2
  )
);

const blockedWithoutOfflineFlag = !offlineOnly && blockedSuites.length > 0;
if (totalFail > 0 || failedSuites.length > 0 || blockedWithoutOfflineFlag) {
  process.exit(1);
}
process.exit(0);

/**
 * Hard fail-closed safety guard for database-mutating tests and helper scripts.
 *
 * Ensures destructive tests, seeders, and QA utilities CANNOT execute against
 * the shared Supabase PostgreSQL database (`trgmcnjnggtuhwdwhhjc`) even if Bun
 * auto-loads `.env` or `NODE_ENV=test` is set.
 *
 * Never logs or throws raw connection strings, passwords, or secrets.
 */

export const SHARED_SUPABASE_PROJECT_REF = "trgmcnjnggtuhwdwhhjc";
export const SHARED_SUPABASE_POOLER_HOST = "aws-1-eu-west-1.pooler.supabase.com";

/**
 * Sentinel user emails present in the shared Supabase database that must NEVER
 * exist in an isolated test database.
 */
export const SHARED_DB_SENTINEL_EMAILS = [
  "bijisterbosch@gmail.com",
  "ayfokruleul1@gmail.com",
  "trader@alphapips.io",
  "phantom@aman.com",
  "audit_tester@alphapips.internal",
] as const;

export const DB_DEPENDENT_TEST_FILES = [
  "src/lib/economic-calendar-json.test.ts",
  "src/lib/economic-calendar-weekly-bulk.test.ts",
  "src/lib/multi-user-isolation.test.ts",
  "src/lib/mt5/mt5-integration.test.ts",
  "src/lib/trade-idempotency.test.ts",
  "src/lib/user-data-deletion.test.ts",
  "src/lib/ux-bootstrap-db.test.ts",
  "src/lib/telegram/custom-composer.test.ts",
  "src/lib/telegram/news-alert-scheduler.test.ts",
  "src/lib/telegram/realworld-multi-image.test.ts",
  "src/lib/telegram/webhook.test.ts",
  "src/lib/telegram/worker-auth.test.ts",
] as const;

export interface ParsedDbTarget {
  hostname: string;
  database: string;
  projectRef: string | null;
}

export interface TestDbValidationResult {
  hostname: string;
  database: string;
  projectRef: string | null;
  isolationBasis: string;
}

export interface SentinelUserClient {
  user: {
    count: (args: {
      where: { email: { in: string[] } };
    }) => Promise<number>;
  };
}

export interface SeedUserLookupClient extends SentinelUserClient {
  user: SentinelUserClient["user"] & {
    findUnique: (args: {
      where: { email: string };
      select?: { id: boolean; email: boolean; name: boolean };
    }) => Promise<{ id: string; email: string; name: string | null } | null>;
  };
}

export interface AccountLookupClient extends SeedUserLookupClient {
  tradingAccount: {
    findUnique: (args: {
      where: { id: string };
      select?: { id: boolean; userId: boolean; name: boolean };
    }) => Promise<{ id: string; userId: string; name: string } | null>;
  };
}

function parsePostgresUrl(rawUrl: string, label: string): ParsedDbTarget {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`[test-db-guard] ${label} is not a valid URL.`);
  }

  if (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") {
    throw new Error(
      `[test-db-guard] ${label} must use postgresql:// or postgres:// (received ${parsed.protocol}).`
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) {
    throw new Error(`[test-db-guard] ${label} is missing a database hostname.`);
  }

  const database = parsed.pathname.replace(/^\/+/, "");
  if (!database) {
    throw new Error(`[test-db-guard] ${label} is missing a database name.`);
  }

  let projectRef: string | null = null;
  const decodedUser = decodeURIComponent(parsed.username || "");
  const poolerUserMatch = /^postgres\.([a-z0-9-]+)$/i.exec(decodedUser);
  if (poolerUserMatch) {
    projectRef = poolerUserMatch[1].toLowerCase();
  }

  const directHostMatch = /^db\.([a-z0-9-]+)\.supabase\.co$/i.exec(hostname);
  if (directHostMatch) {
    projectRef = directHostMatch[1].toLowerCase();
  }

  return { hostname, database, projectRef };
}

function containsSharedProjectRef(value: string | undefined): boolean {
  return Boolean(value && value.toLowerCase().includes(SHARED_SUPABASE_PROJECT_REF));
}

function isLocalhost(hostname: string): boolean {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
}

function hasExplicitTestDbName(database: string): boolean {
  return /(^|[_-])(test|qa|branch)([_-]|$)|test|qa|branch/i.test(database);
}

/**
 * Pure environment and URL validation for isolated test database execution.
 * Fails closed unless multiple independent isolation checks pass.
 */
export function validateTestDatabaseEnv(
  env: Record<string, string | undefined> = process.env
): TestDbValidationResult {
  if (env.ALPHAPIPS_ISOLATED_TEST_DB !== "true") {
    throw new Error(
      '[test-db-guard] Refusing to run database-mutating operation: ALPHAPIPS_ISOLATED_TEST_DB must be set to "true" (for example via `--env-file=.env.test`).'
    );
  }

  const databaseUrl = env.DATABASE_URL?.trim();
  if (!databaseUrl) {
    throw new Error("[test-db-guard] Refusing to run: DATABASE_URL is not set.");
  }

  const directUrl = env.DIRECT_URL?.trim();
  const projectUrl = env.PROJECT_URL?.trim();
  const supabaseProjectUrl = env.SUPABASE_PROJECT_URL?.trim();

  if (
    containsSharedProjectRef(databaseUrl) ||
    containsSharedProjectRef(directUrl) ||
    containsSharedProjectRef(projectUrl) ||
    containsSharedProjectRef(supabaseProjectUrl)
  ) {
    throw new Error(
      `[test-db-guard] Refusing to run: detected shared Supabase project reference (${SHARED_SUPABASE_PROJECT_REF}) in environment configuration.`
    );
  }

  const primary = parsePostgresUrl(databaseUrl, "DATABASE_URL");
  const direct = directUrl ? parsePostgresUrl(directUrl, "DIRECT_URL") : null;

  if (
    primary.projectRef === SHARED_SUPABASE_PROJECT_REF ||
    direct?.projectRef === SHARED_SUPABASE_PROJECT_REF
  ) {
    throw new Error(
      `[test-db-guard] Refusing to run: parsed shared Supabase project reference (${SHARED_SUPABASE_PROJECT_REF}).`
    );
  }

  const approvedHost = env.ALPHAPIPS_TEST_DB_HOST?.trim().toLowerCase() || null;
  const approvedRef = env.ALPHAPIPS_TEST_PROJECT_REF?.trim().toLowerCase() || null;

  if (approvedRef) {
    if (approvedRef === SHARED_SUPABASE_PROJECT_REF) {
      throw new Error(
        `[test-db-guard] Refusing to run: ALPHAPIPS_TEST_PROJECT_REF cannot be the shared project (${SHARED_SUPABASE_PROJECT_REF}).`
      );
    }
    if (primary.projectRef && primary.projectRef !== approvedRef) {
      throw new Error(
        `[test-db-guard] Refusing to run: DATABASE_URL project ref (${primary.projectRef}) does not match ALPHAPIPS_TEST_PROJECT_REF (${approvedRef}).`
      );
    }
    if (!primary.projectRef && !isLocalhost(primary.hostname)) {
      throw new Error(
        "[test-db-guard] Refusing to run: ALPHAPIPS_TEST_PROJECT_REF is set, but DATABASE_URL does not carry a matching Supabase project reference."
      );
    }
    if (direct?.projectRef && direct.projectRef !== approvedRef) {
      throw new Error(
        `[test-db-guard] Refusing to run: DIRECT_URL project ref (${direct.projectRef}) does not match ALPHAPIPS_TEST_PROJECT_REF (${approvedRef}).`
      );
    }
    if (projectUrl && !projectUrl.toLowerCase().includes(approvedRef)) {
      throw new Error(
        `[test-db-guard] Refusing to run: PROJECT_URL does not match ALPHAPIPS_TEST_PROJECT_REF (${approvedRef}).`
      );
    }
  }

  if (approvedHost && primary.hostname !== approvedHost) {
    throw new Error(
      `[test-db-guard] Refusing to run: DATABASE_URL host (${primary.hostname}) does not match ALPHAPIPS_TEST_DB_HOST (${approvedHost}).`
    );
  }

  let isolationBasis: string | null = null;
  if (isLocalhost(primary.hostname)) {
    isolationBasis = `loopback host (${primary.hostname})`;
  } else if (approvedRef && primary.projectRef === approvedRef) {
    isolationBasis = `approved Supabase project ref (${approvedRef})`;
  } else if (
    approvedHost &&
    primary.hostname === approvedHost &&
    primary.hostname !== SHARED_SUPABASE_POOLER_HOST
  ) {
    isolationBasis = `approved non-shared host (${approvedHost})`;
  } else if (
    hasExplicitTestDbName(primary.database) &&
    primary.hostname !== SHARED_SUPABASE_POOLER_HOST
  ) {
    isolationBasis = `explicit test database name (${primary.database}) on non-shared host (${primary.hostname})`;
  }

  if (!isolationBasis) {
    throw new Error(
      `[test-db-guard] Refusing to run: DATABASE_URL target (host=${primary.hostname}, db=${primary.database}) is not positively identified as an isolated test database. Set ALPHAPIPS_TEST_PROJECT_REF (for a Supabase test project/branch) or ALPHAPIPS_TEST_DB_HOST, or use a local test PostgreSQL instance.`
    );
  }

  return {
    hostname: primary.hostname,
    database: primary.database,
    projectRef: primary.projectRef,
    isolationBasis,
  };
}

function classifyDatabaseProbeError(error: unknown, targetLabel: string): string {
  const errObj = error as { code?: string; message?: string } | null;
  const code = errObj?.code || "";
  const message = error instanceof Error ? error.message : String(error);
  const lower = message.toLowerCase();

  if (
    code === "P2021" ||
    code === "42P01" ||
    lower.includes("does not exist in the current database") ||
    (lower.includes("relation") && lower.includes("does not exist"))
  ) {
    return `[test-db-guard] Fail-closed: test database schema is missing on ${targetLabel}. Push the Prisma schema to the isolated test database first.`;
  }

  if (
    code === "P1001" ||
    code === "P1003" ||
    lower.includes("econnrefused") ||
    lower.includes("enotfound") ||
    lower.includes("can't reach database server") ||
    (lower.includes("database") && lower.includes("does not exist"))
  ) {
    return `[test-db-guard] Fail-closed: isolated test database ${targetLabel} is not provisioned or unreachable (${code || "connection error"}).`;
  }

  return `[test-db-guard] Fail-closed: unable to verify sentinel users on ${targetLabel} (${code || "query error"}).`;
}

/**
 * Full fail-closed guard: validates env/URLs and performs a read-only sentinel
 * check against `User` to ensure shared production/QA records are absent.
 */
export async function assertIsolatedTestDatabase(
  prismaClient: SentinelUserClient,
  env: Record<string, string | undefined> = process.env
): Promise<TestDbValidationResult> {
  const validated = validateTestDatabaseEnv(env);
  const targetLabel = `${validated.hostname}/${validated.database}`;

  let sentinelMatches: number;
  try {
    sentinelMatches = await prismaClient.user.count({
      where: {
        email: {
          in: [...SHARED_DB_SENTINEL_EMAILS],
        },
      },
    });
  } catch (error) {
    throw new Error(classifyDatabaseProbeError(error, targetLabel));
  }

  if (sentinelMatches > 0) {
    throw new Error(
      `[test-db-guard] Refusing to run: found ${sentinelMatches} shared-database sentinel user(s) on ${targetLabel}.`
    );
  }

  return validated;
}

/**
 * Validates that a target email is explicitly provided and represents a
 * synthetic test account rather than a shared/production user.
 */
export function resolveExplicitSyntheticSeedEmail(
  argv: string[],
  env: Record<string, string | undefined> = process.env
): string {
  const cliArg = argv.find((arg) => arg.startsWith("--user-email="));
  const rawEmail = (
    cliArg
      ? cliArg.slice("--user-email=".length)
      : env.ALPHAPIPS_TEST_USER_EMAIL || env.ALPHAPIPS_TEST_SEED_EMAIL
  )
    ?.trim()
    .toLowerCase();

  if (!rawEmail) {
    throw new Error(
      "[seed-guard] Refusing to proceed: no explicit synthetic test user specified. Provide ALPHAPIPS_TEST_USER_EMAIL (or ALPHAPIPS_TEST_SEED_EMAIL) or --user-email=<synthetic-email>."
    );
  }

  if (
    (SHARED_DB_SENTINEL_EMAILS as readonly string[]).includes(rawEmail) ||
    rawEmail === "test@gmail.com"
  ) {
    throw new Error(
      `[seed-guard] Refusing to proceed: "${rawEmail}" is a protected/shared account email.`
    );
  }

  const isSyntheticDomain =
    rawEmail.endsWith("@alphapips-test.internal") ||
    rawEmail.endsWith("@example.com");
  const hasSyntheticPrefix = /^(test[-_.]|seed[-_.]|qa[-_.])/i.test(rawEmail);

  if (!isSyntheticDomain && !hasSyntheticPrefix) {
    throw new Error(
      `[seed-guard] Refusing to proceed: "${rawEmail}" is not a recognized synthetic test user (use @alphapips-test.internal, @example.com, or a test_/seed_/qa_ prefix).`
    );
  }

  return rawEmail;
}

/**
 * Verifies the isolated DB, ensures the explicit synthetic user exists (no
 * `findFirst()` fallback), and returns the verified user record.
 */
export async function assertSeedTestUser(
  prismaClient: SeedUserLookupClient,
  argv: string[],
  env: Record<string, string | undefined> = process.env
): Promise<{
  dbInfo: TestDbValidationResult;
  user: { id: string; email: string; name: string | null };
}> {
  const targetEmail = resolveExplicitSyntheticSeedEmail(argv, env);
  const dbInfo = await assertIsolatedTestDatabase(prismaClient, env);

  const user = await prismaClient.user.findUnique({
    where: { email: targetEmail },
    select: { id: true, email: true, name: true },
  });

  if (!user) {
    throw new Error(
      `[seed-guard] Refusing to proceed: explicit synthetic test user "${targetEmail}" does not exist on ${dbInfo.hostname}/${dbInfo.database}. Create that synthetic user in the isolated test database first; arbitrary user fallback is disabled.`
    );
  }

  return { dbInfo, user };
}

/**
 * Resolves an explicit target account ID (no hardcoded IDs) and verifies it
 * belongs to the verified synthetic test user on the isolated DB.
 */
export async function assertAccountOwnedBySyntheticUser(
  prismaClient: AccountLookupClient,
  argv: string[],
  env: Record<string, string | undefined> = process.env
): Promise<{
  dbInfo: TestDbValidationResult;
  user: { id: string; email: string; name: string | null };
  account: { id: string; userId: string; name: string };
}> {
  const cliAccountArg = argv.find((arg) => arg.startsWith("--account-id="));
  const accountId = (
    cliAccountArg
      ? cliAccountArg.slice("--account-id=".length)
      : env.ALPHAPIPS_TEST_ACCOUNT_ID
  )?.trim();

  if (!accountId) {
    throw new Error(
      "[account-guard] Refusing to proceed: no explicit test account specified. Provide ALPHAPIPS_TEST_ACCOUNT_ID or --account-id=<id> (hardcoded account IDs are disabled)."
    );
  }

  const { dbInfo, user } = await assertSeedTestUser(prismaClient, argv, env);

  const account = await prismaClient.tradingAccount.findUnique({
    where: { id: accountId },
    select: { id: true, userId: true, name: true },
  });

  if (!account) {
    throw new Error(
      `[account-guard] Refusing to proceed: account "${accountId}" was not found on ${dbInfo.hostname}/${dbInfo.database}.`
    );
  }

  if (account.userId !== user.id) {
    throw new Error(
      `[account-guard] Refusing to proceed: account "${accountId}" does not belong to synthetic user ${user.email} (${user.id}).`
    );
  }

  return { dbInfo, user, account };
}

/**
 * Verifies that every trade in a target batch is explicitly tagged/marked as a
 * synthetic test fixture before allowing mutation.
 */
export function assertSyntheticTradeFixtures(
  trades: Array<{ id: string; tagsJson: string | null; notes: string | null }>
): void {
  if (trades.length === 0) {
    throw new Error(
      "[fixture-guard] Refusing to proceed: no target synthetic trades found for the specified account."
    );
  }

  const allowedTags = new Set([
    "synthetic_sample",
    "demo",
    "apex_repair_isolation",
    "test_fixture",
  ]);

  for (const t of trades) {
    let tags: string[] = [];
    try {
      const parsed = JSON.parse(t.tagsJson || "[]");
      if (Array.isArray(parsed)) {
        tags = parsed.map((v) => String(v));
      }
    } catch {
      tags = [];
    }

    const hasSyntheticTag = tags.some((tag) => allowedTags.has(tag));
    const hasSyntheticNote = Boolean(
      t.notes && t.notes.includes("SYNTHETIC_SAMPLE_RECORD")
    );

    if (!hasSyntheticTag && !hasSyntheticNote) {
      throw new Error(
        `[fixture-guard] Refusing to mutate trade "${t.id}": record is not explicitly identified as a synthetic fixture.`
      );
    }
  }
}

/**
 * Validates that an HTTP target origin for test/demo scripts is an explicitly
 * configured local test server (never production or remote hosts).
 */
export function validateLocalTestAppOrigin(
  argv: string[],
  env: Record<string, string | undefined> = process.env
): string {
  const cliOrigin = argv.find((arg) => arg.startsWith("--app-url="));
  const rawOrigin = (
    cliOrigin ? cliOrigin.slice("--app-url=".length) : env.ALPHAPIPS_TEST_APP_URL
  )?.trim();

  if (!rawOrigin) {
    throw new Error(
      "[app-guard] Refusing to send HTTP mutation: ALPHAPIPS_TEST_APP_URL (or --app-url=http://127.0.0.1:3000) is required."
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(rawOrigin);
  } catch {
    throw new Error("[app-guard] Refusing to send HTTP mutation: ALPHAPIPS_TEST_APP_URL is not a valid URL.");
  }

  if (parsed.protocol !== "http:") {
    throw new Error(
      `[app-guard] Refusing to send HTTP mutation: target origin must use http:// local test server (received ${parsed.protocol}).`
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (host !== "localhost" && host !== "127.0.0.1") {
    throw new Error(
      `[app-guard] Refusing to send HTTP mutation: host "${host}" is not an approved local test server (localhost or 127.0.0.1 only).`
    );
  }

  return parsed.origin;
}

/**
 * Fails closed for HTTP demo-data generators unless BOTH the local script DB
 * and the running Next.js server DB identity are independently verified.
 */
export function assertDemoGeneratorSafeToRun(
  argv: string[],
  env: Record<string, string | undefined> = process.env
): never {
  validateTestDatabaseEnv(env);
  validateLocalTestAppOrigin(argv, env);
  resolveExplicitSyntheticSeedEmail(argv, env);

  throw new Error(
    "[demo-generator-disabled] Refusing to POST /api/demo-data: the running Next.js server does not expose a verified isolated-database identity check (and doing so publicly would disclose DB metadata). Start the app explicitly with `--env-file=.env.test` and use an authenticated test-only harness; this standalone generator remains disabled by default."
  );
}

/**
 * Fails closed for standalone API E2E harnesses (e.g. verify-all-features.mjs)
 * unless BOTH the local script DB and the running Next.js server DB identity
 * are independently verified.
 */
export function assertApiE2eHarnessSafeToRun(
  argv: string[],
  env: Record<string, string | undefined> = process.env
): never {
  validateTestDatabaseEnv(env);
  validateLocalTestAppOrigin(argv, env);
  resolveExplicitSyntheticSeedEmail(argv, env);

  throw new Error(
    "[api-e2e-disabled] Refusing to send API mutation requests (/api/auth, /api/no-trades, /api/strategies, /api/dictionary, /api/archive): the running Next.js server does not expose a verified isolated-database identity check (and doing so publicly would disclose DB metadata). Start the app explicitly with `--env-file=.env.test` and verify server isolation before enabling."
  );
}

/**
 * Parses `.env`-style key=value content without executing shell expansion.
 */
export function parseDotEnvContent(content: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eqIndex = line.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = line.slice(0, eqIndex).trim();
    let value = line.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

export function isDbDependentTestFile(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, "/");
  return (DB_DEPENDENT_TEST_FILES as readonly string[]).includes(normalized);
}

/**
 * Builds and validates the exact child environment for running DB-dependent tests
 * so child processes cannot silently fall back to root `.env`.
 */
export function buildValidatedChildTestEnv(
  baseEnv: Record<string, string | undefined>,
  explicitEnvOverrides: Record<string, string> = {}
): { env: Record<string, string | undefined>; validation: TestDbValidationResult } {
  const merged: Record<string, string | undefined> = {
    ...baseEnv,
    ...explicitEnvOverrides,
  };
  const validation = validateTestDatabaseEnv(merged);
  return { env: merged, validation };
}

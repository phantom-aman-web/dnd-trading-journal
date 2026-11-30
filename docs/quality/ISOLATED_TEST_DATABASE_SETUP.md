# AlphaPips — Isolated Test Database Setup & Safety Guide

This document defines the requirements, configuration, safety guards, and execution steps required to run AlphaPips' **57 configured test suites** (**48 offline suites / 446 tests** + **9 database-mutating suites / 60 tests**) safely with the isolated local PostgreSQL 17 test database (`alphapips_test`) instead of the shared Supabase database.

---

## 1. Current Database Architecture & Risks

From inspection of `prisma/schema.prisma`, `src/lib/db.ts`, `package.json`, `scripts/ensure-neon-env.mjs`, `scripts/seed-test-trades.ts`, and `scripts/run-all-tests.ts`:

- **ORM & Provider:** Prisma (`provider = "postgresql"` in `prisma/schema.prisma`) using:
  - `url = env("DATABASE_URL")` (pooled connection via Supabase transaction/session pooler `aws-1-eu-west-1.pooler.supabase.com` in the shared `.env`).
  - `directUrl = env("DIRECT_URL")` (direct PostgreSQL connection).
- **Schema Synchronization:** There is **no `prisma/migrations/` directory** in this repository. Schema changes are applied using `prisma db push` (`"db:push": "prisma db push --accept-data-loss"` and `"db:generate": "prisma generate"` in `package.json`).
- **Connection Handling (`src/lib/db.ts`):** Reads `process.env.DATABASE_URL` directly (throwing if it does not start with `postgresql://`) and appends `connect_timeout=30&pool_timeout=30` when missing.
- **Environment Variable Names (from `.env` and `src/lib/`):**
  - Database & Supabase: `PROJECT_URL`, `DATABASE_URL`, `DIRECT_URL`, `PUBLISHABLE_KEY`, `SECRET_KEY`, `SERVICE_ROLE_KEY`, `PUBLIC_ANON`
  - Application & Security: `SESSION_SECRET`, `STORAGE_SECRET`, `TELEGRAM_TOKEN_ENCRYPTION_KEY`, `TELEGRAM_WORKER_SECRET`
- **Why Accidental Shared-DB Execution Happened Previously:**
  - `bun test` automatically loads `.env` in the project root unless overridden with `--env-file=.env.test` or explicit process environment variables.
  - `scripts/run-all-tests.ts` spawns `bun test <file>` with `env: process.env`, inheriting `.env` if no override is provided.
  - `scripts/ensure-neon-env.mjs` passes silently whenever `.env` already contains a `postgresql://` URL, even when that URL points to the shared Supabase project (`trgmcnjnggtuhwdwhhjc`).
  - `scripts/seed-test-trades.ts` creates `new PrismaClient()` using `DATABASE_URL` from `.env` and falls back from `test@example.com` to `prisma.user.findFirst()`.

---

## 2. Recommended Isolation Architecture

Choose **one** of the following isolated PostgreSQL targets (ranked from closest production parity to fastest local CI):

1. **Dedicated Supabase Test Project or Supabase Database Branch (Recommended for Supabase Parity):**
   - Create a separate Supabase project (e.g. `alphapips-qa-test`) or a Supabase persistent/ephemeral database branch with a **distinct project reference** (`<TEST_PROJECT_REF> !== trgmcnjnggtuhwdwhhjc`).
   - Do **not** clone/seed production user rows into this test database; start from an empty schema pushed via Prisma.
2. **Dedicated Local PostgreSQL 17 (Active Verified Setup):**
   - Local PostgreSQL `17.12-2` (`PostgreSQL.PostgreSQL.17`, service `postgresql-x64-17`, data directory `C:\Program Files\PostgreSQL\17\data`) bound strictly to `127.0.0.1:5432` (`scram-sha-256`) with isolated database `alphapips_test` and least-privilege role `alphapips_test_role`.

---

## 3. Environment Configuration (`.env.test`)

Create a local, gitignored `.env.test` file (never commit secrets or overwrite `.env`). Use the exact variable names expected by AlphaPips and `src/lib/test-db-guard.ts`:

```env
# Required multi-layer test DB guard variables
ALPHAPIPS_ISOLATED_TEST_DB=true
ALPHAPIPS_TEST_PROJECT_REF=<your-isolated-supabase-project-ref>
# Optional when using a custom non-localhost PostgreSQL host:
# ALPHAPIPS_TEST_DB_HOST=<your-isolated-db-host>

# Isolated Supabase / PostgreSQL connection strings
PROJECT_URL=https://<your-isolated-supabase-project-ref>.supabase.co
DATABASE_URL=postgresql://postgres.<your-isolated-supabase-project-ref>:<PASSWORD>@<POOLER_HOST>:6543/postgres?pgbouncer=true
DIRECT_URL=postgresql://postgres:<PASSWORD>@db.<your-isolated-supabase-project-ref>.supabase.co:5432/postgres

# Isolated app secrets for test execution (use dummy/test-only keys)
SESSION_SECRET=<test-only-session-secret>
STORAGE_SECRET=<test-only-storage-secret>
TELEGRAM_TOKEN_ENCRYPTION_KEY=<test-only-32-byte-hex-or-base64-key>
TELEGRAM_WORKER_SECRET=<test-only-worker-secret>
```

> **Note:** For the active local PostgreSQL 17 test instance, `.env.test` sets `ALPHAPIPS_ISOLATED_TEST_DB="true"`, `ALPHAPIPS_TEST_DB_HOST="127.0.0.1"`, points both `DATABASE_URL` and `DIRECT_URL` to `postgresql://alphapips_test_role:<PASSWORD>@127.0.0.1:5432/alphapips_test` (using the least-privilege test role, not `postgres`), leaves `ALPHAPIPS_TEST_PROJECT_REF=""`, and sets empty overrides for `.env` Supabase/key names (`PROJECT_URL=""`, etc.).

---

## 4. Schema Push & Fixture Seeding

> **CRITICAL WARNING:** `prisma db push` must **ONLY** be executed against a newly provisioned isolated test database **after** the target host, database name, and project reference in `.env.test` have been independently verified. Never run `prisma db push` against `.env` or the shared Supabase database (`trgmcnjnggtuhwdwhhjc`).

Because the project has no `prisma/migrations/` directory, push the Prisma schema to the empty isolated database using `.env.test`:

```powershell
# 1. Verify .env.test passes the isolation guard BEFORE pushing schema
bun --env-file=.env.test -e "import { validateTestDatabaseEnv } from './src/lib/test-db-guard'; console.log(validateTestDatabaseEnv(process.env));"

# 2. Push schema ONLY to the verified isolated test database
# NOTE: Do NOT use `bun --env-file=.env.test x prisma db push` because `bun x` drops `--env-file` and falls back to `.env`.
bun --env-file=.env.test ./node_modules/prisma/build/index.js db push --schema=prisma/schema.prisma --skip-generate

# 3. Ensure Prisma Client is generated
bun run db:generate
```

### Seeding Synthetic Fixtures (`scripts/seed-test-trades.ts`)

`scripts/seed-test-trades.ts` is protected by `validateTestDatabaseEnv()`, `resolveExplicitSyntheticSeedEmail()`, and `assertSeedTestUser()`. Arbitrary `prisma.user.findFirst()` fallback has been removed.

- **Required Isolation Settings:** `.env.test` with `ALPHAPIPS_ISOLATED_TEST_DB=true` and an approved isolated `DATABASE_URL` / `ALPHAPIPS_TEST_PROJECT_REF`.
- **Required Test-User Configuration:** You must explicitly specify a synthetic test user via `ALPHAPIPS_TEST_SEED_EMAIL=<email>` or `--user-email=<email>` (using `@alphapips-test.internal`, `@example.com`, or a `test_`/`seed_`/`qa_` prefix, and never a protected/shared email). That synthetic user must already exist in the isolated database.

```powershell
# Safe synthetic fixture seeding against .env.test
bun --env-file=.env.test run scripts/seed-test-trades.ts --user-email=seed_trader_1@alphapips-test.internal
```

---

## 5. Hard Fail-Closed Safety Guard (`src/lib/test-db-guard.ts`)

All **9 database-mutating test files** call `await assertIsolatedTestDatabase(db)` in `beforeAll` before performing any database writes or deletions (including top-level `beforeAll` in `src/lib/telegram/webhook.test.ts`).

The guard enforces **multiple independent checks** and fails closed before any mutation if any check fails:
1. **Explicit Opt-In:** `ALPHAPIPS_ISOLATED_TEST_DB` must equal `"true"` (`NODE_ENV=test` alone is rejected).
2. **Shared Project Ref Blocklist:** Fails immediately if `trgmcnjnggtuhwdwhhjc` appears anywhere in `DATABASE_URL`, `DIRECT_URL`, `PROJECT_URL`, or `SUPABASE_PROJECT_URL`.
3. **URL & Host/Ref Consistency:** Parses `DATABASE_URL` (and `DIRECT_URL` if set), validates `postgresql://` / `postgres://`, rejects `aws-1-eu-west-1.pooler.supabase.com` without an approved non-shared `ALPHAPIPS_TEST_PROJECT_REF`, and verifies `ALPHAPIPS_TEST_PROJECT_REF` / `ALPHAPIPS_TEST_DB_HOST` match the parsed target.
4. **Live Read-Only Sentinel & Schema Check:** Queries `db.user.count()` for pre-existing shared-database sentinel emails (`bijisterbosch@gmail.com`, `ayfokruleul1@gmail.com`, `trader@alphapips.io`, `phantom@aman.com`, `audit_tester@alphapips.internal`). Fails closed if `count > 0`, if the schema is missing (`P2021`), or if the DB is unprovisioned/unreachable (`P1001`/`ECONNREFUSED`).

### What Happens When a Safety Check Fails

- **Test files & `seed-test-trades.ts`:** Immediately throw a `[test-db-guard]` or `[seed-guard]` error and exit non-zero before executing any `create`, `update`, `delete`, or `findFirst` fallback. No credentials or connection strings are printed.
- **`scripts/run-all-tests.ts`:** Refuses to spawn child processes for DB-dependent test files, marks all 9 DB-dependent suites as `BLOCKED` in the console summary and `test-results-final.json`, and exits with code `1` (unless `--offline` was explicitly requested).

### Blocked Test Files Protected by the Guard (9 files / 60 tests)

| # | Test File | Tests |
|---|---|---:|
| 1 | `src/lib/economic-calendar-json.test.ts` | 4 |
| 2 | `src/lib/economic-calendar-weekly-bulk.test.ts` | 12 |
| 3 | `src/lib/multi-user-isolation.test.ts` | 2 |
| 4 | `src/lib/trade-idempotency.test.ts` | 8 |
| 5 | `src/lib/user-data-deletion.test.ts` | 3 |
| 6 | `src/lib/telegram/custom-composer.test.ts` | 7 |
| 7 | `src/lib/telegram/news-alert-scheduler.test.ts` | 3 |
| 8 | `src/lib/telegram/realworld-multi-image.test.ts` | 4 |
| 9 | `src/lib/telegram/webhook.test.ts` | 17 |
| **Total** | **9 files** | **60** |

---

## 6. Safe Execution & Verification Commands

```powershell
# 1. Run guard & script-safety unit tests (offline)
bun test src/lib/test-db-guard.test.ts

# 2. Run all 48 offline test suites safely (marks all 9 DB suites BLOCKED, exits 0 if offline pass)
bun run scripts/run-all-tests.ts --offline

# 3. Confirm target database isolation before running DB tests (prints host/db/isolationBasis only)
bun --env-file=.env.test -e "import { db } from './src/lib/db'; import { assertIsolatedTestDatabase } from './src/lib/test-db-guard'; console.log(await assertIsolatedTestDatabase(db)); await db.$disconnect();"

# 4. Create an explicit synthetic test user in the isolated DB (never exposes secrets/cookies)
bun --env-file=.env.test run scripts/get-session.ts --user-email=qa_user_1@alphapips-test.internal --create

# 5. Seed synthetic trades ONLY for that explicit synthetic user
bun --env-file=.env.test run scripts/seed-test-trades.ts --user-email=qa_user_1@alphapips-test.internal

# 6. Run read-only Prop Challenge QA verification scoped to that synthetic user
bun --env-file=.env.test run scripts/verify-existing-challenges.ts --user-email=qa_user_1@alphapips-test.internal

# 7. Run ONLY the 9 DB-dependent suites strictly against .env.test
bun --env-file=.env.test run scripts/run-all-tests.ts --db

# 8. Run full suite (offline + DB-dependent) strictly against .env.test
bun --env-file=.env.test run scripts/run-all-tests.ts --all
```

> **Demo Data Generator (`scripts/test-demo-generator.ts`):** Disabled by default (`[demo-generator-disabled]`). Note also that launching Next.js with `bun --env-file=.env.test ./node_modules/next/dist/bin/next dev` fails inside Turbopack workers (`node: --env-file= is not allowed in NODE_OPTIONS`); load `.env.test` into process env cleanly and launch `node ./node_modules/next/dist/bin/next dev -p 3100 -H 127.0.0.1` instead (as verified against local PostgreSQL 17 `127.0.0.1:5432/alphapips_test` with role `alphapips_test_role`).

---

## 7. Complete Repository-Wide Database & Environment Script Inventory

| Script / Suite | Classification | Database Access | Mutation Capability | Safety Guard | Can Access Shared DB? | Safe Without Isolated Config? | Status |
|---|---|---|---|---|---|---|---|
| 9 DB-dependent test files (60 tests) | Test suites | Read & Write | Create, Update, Delete | `assertIsolatedTestDatabase(db)` in `beforeAll` | No (fails closed) | **No** (`BLOCKED` in runner) | **Protected** |
| `scripts/run-all-tests.ts` | Test runner | Spawns DB suites | Indirect via DB suites | `buildValidatedChildTestEnv` | No (fails closed) | **Yes with `--offline`** (`--db` blocked) | **Protected** |
| `scripts/seed-test-trades.ts` | DB-mutating | Read & Write | Create accounts, strategies, trades | `validateTestDatabaseEnv` + `assertSeedTestUser` | No (fails closed) | **No** (fails closed) | **Protected** |
| `scripts/verify-acceptance-deep.mjs` | DB-mutating | Read & Write | Create, Update, Delete strategies/trades | `validateTestDatabaseEnv` + `assertSeedTestUser` | No (fails closed) | **No** (fails closed) | **Protected** |
| `scripts/isolate-synthetic-apex-trades.ts` | DB-mutating | Read & Write | Update trades, create audit events | `assertAccountOwnedBySyntheticUser` + `assertSyntheticTradeFixtures` | No (fails closed) | **No** (fails closed) | **Protected** |
| `scripts/get-session.ts` & `scripts/get-session.mjs` | DB-mutating (conditional) | Read & conditional Write | Create explicit synthetic user | `validateTestDatabaseEnv` + `assertIsolatedTestDatabase` + explicit synthetic email | No (fails closed) | **No** (fails closed) | **Protected** |
| `scripts/verify-existing-challenges.ts` | Read-only QA | Read-only | None | `assertSeedTestUser` (scoped to synthetic user) | No (fails closed) | **No** (fails closed) | **Protected (Read-Only)** |
| `scripts/test-demo-generator.ts` | API-mutating | Indirect via HTTP `POST /api/demo-data` | Create demo account/trades | `assertDemoGeneratorSafeToRun` | No (disabled) | **No** (disabled) | **Disabled by default** |
| `scripts/verify-all-features.mjs` | API-mutating | Indirect via HTTP `POST` (`/api/auth`, `/api/no-trades`, `/api/strategies`, `/api/dictionary`, `/api/archive`) | Create/archive user records | `assertApiE2eHarnessSafeToRun` | No (disabled) | **No** (disabled) | **Disabled by default** |
| `scripts/ensure-neon-env.mjs` | Env-management | None | Edits `.env` only when authorized | Requires `ALPHAPIPS_ALLOW_ENV_REPAIR=true` + `.env.backup.*` | N/A | **Yes** (exits 0 if `.env` valid) | **Protected** |
| `clear.js` (repo root) | DB-mutating | Read & Write | `trade.deleteMany({})` | Inline env + `trgmcnjnggtuhwdwhhjc` blocklist + sentinel check | No (fails closed) | **No** (fails closed) | **Protected** |
| `seed_30_days.js` (repo root) | DB-mutating | Read & Write | Create accounts, strategies, 60 trades | Inline env + blocklist + sentinel + explicit synthetic user | No (fails closed) | **No** (fails closed) | **Protected** |
| `inspect-trade.ts` (repo root) | Read-only QA | Read-only | None | `assertSeedTestUser` (scoped to synthetic user) | No (fails closed) | **No** (fails closed) | **Protected (Read-Only)** |
| 11 DB `check_*.js` scripts (`check_accounts.js`, `check_accs.js`, `check_adh.js`, `check_db.js`, `check_def.js`, `check_eq.js`, `check_manual.js`, `check_tr.js`, `check_tr2.js`, `check_tr3.js`, `check_trades.js`) | Read-only QA | Read-only | None | `openGuardedDiagnosticSession` (`scripts/diagnostic-guard.cjs`, scoped to synthetic user) | No (fails closed) | **No** (fails closed) | **Protected (Read-Only)** |
| `check_metrics.ts` (repo root) | Offline pure computation | None | None | Pure function (`computeAggregateMetrics` on static fixture) | No | **Yes** (no DB access) | **Safe (Offline)** |

> Never run `bun test` on the 9 DB-dependent files without `--env-file=.env.test` (or explicit isolated env vars). If `.env` is loaded by mistake, `assertIsolatedTestDatabase(db)` and `scripts/run-all-tests.ts` will fail closed before any write occurs.

---

## 7. Shared Database Leftover Synthetic Test Users & Safe Cleanup Plan (Read-Only Inventory)

A read-only audit of the shared Supabase database identified **17 leftover synthetic test user records** created during earlier test runs.

- **Preserved / Excluded Accounts (DO NOT DELETE):**
  - Pre-existing accounts (5): `bijisterbosch@gmail.com`, `test@example.com`, `ayfokruleul1@gmail.com`, `trader@alphapips.io`, `phantom@aman.com`
  - QA tenant: `audit_tester@alphapips.internal` (`cmx1swehf0000whdkagb502sa`)
  - Manual user demo-data account: `test@gmail.com` (`cmx2325hk001kwhmcwbfio4le`, created `2026-11-29T16:58:18.822Z`, 85 dependent records)

### 17 Synthetic Test Users Identified for Cleanup

| # | User ID | Email | Name | Created At (UTC) | Dependent Records |
|---:|---|---|---|---|---|
| 1 | `cmwi6dmv30000whv8qo2o3kz3` | `test-idem-a-1794767744968@alphapips-test.internal` | `Idem Test User A` | `2026-11-15T18:35:49.887Z` | `tradeIdempotency: 1` |
| 2 | `cmwi6dnol0001whv8dzvtga57` | `test-idem-b-1794767744968@alphapips-test.internal` | `Idem Test User B` | `2026-11-15T18:35:50.949Z` | none |
| 3 | `cmwkeiai30000whg4e4afvz9y` | `test-user-a-1794902335108@alphapips-test.internal` | `Test User Alpha` | `2026-11-17T07:58:56.428Z` | none |
| 4 | `test_tg_pub_1795199234383_dsfi` | `test_tg_pub_1795199234383_dsfi@example.com` | `Telegram Multi-Image Verifier` | `2026-11-20T18:27:16.147Z` | `strategies: 1` |
| 5 | `test_tg_pub_1795302580294_i9uu` | `test_tg_pub_1795302580294_i9uu@example.com` | `Telegram Multi-Image Verifier` | `2026-11-21T23:09:40.298Z` | `accounts: 1, trades: 1, strategies: 1, media: 4, telegramIntegrations: 1` |
| 6 | `cmx0r6km9000awhuk5b4rutrw` | `test-idem-a-1795891081242@alphapips-test.internal` | `Idem Test User A` | `2026-11-28T18:38:03.489Z` | `accounts: 1, trades: 5, tradeIdempotency: 7` |
| 7 | `cmx0r6l5l000bwhukrd8as9jo` | `test-idem-b-1795891081242@alphapips-test.internal` | `Idem Test User B` | `2026-11-28T18:38:04.185Z` | `accounts: 1` |
| 8 | `test_del_a_1795891742159_m53b` | `test_del_a_1795891742159_m53b@example.com` | `Delete Test User A` | `2026-11-28T18:49:05.031Z` | `accounts: 2, instruments: 1, checklists: 1, tags: 1, goals: 1, imports: 1, backups: 1, auditEvents: 1, notifications: 1, legalAcceptances: 1, filterPresets: 1, telegramDeliveries: 1, userSettings: 1, tradeIdempotency: 1` |
| 9 | `test_del_b_1795891742159_qwuq` | `test_del_b_1795891742159_qwuq@example.com` | `Untouched User B` | `2026-11-28T18:49:05.031Z` | `accounts: 1, trades: 1, economicCalendarEvents: 1` |
| 10 | `test_del_b_1795891850484_i1qe` | `test_del_b_1795891850484_i1qe@example.com` | `Untouched User B` | `2026-11-28T18:50:51.748Z` | `accounts: 1, trades: 1, economicCalendarEvents: 1` |
| 11 | `test_del_a_1795891850484_d92h` | `test_del_a_1795891850484_d92h@example.com` | `Delete Test User A` | `2026-11-28T18:50:51.748Z` | `accounts: 1, legalAcceptances: 1, media: 1, userSettings: 1` |
| 12 | `test_del_b_1795892024457_hvq1` | `test_del_b_1795892024457_hvq1@example.com` | `Untouched User B` | `2026-11-28T18:53:47.231Z` | `accounts: 1, trades: 1, economicCalendarEvents: 1` |
| 13 | `test_del_a_1795892024457_tfww` | `test_del_a_1795892024457_tfww@example.com` | `Delete Test User A` | `2026-11-28T18:53:47.231Z` | `legalAcceptances: 1, userSettings: 1` |
| 14 | `test_del_a_1795892205157_riux` | `test_del_a_1795892205157_riux@example.com` | `Delete Test User A` | `2026-11-28T18:56:47.434Z` | `accounts: 1, legalAcceptances: 1, media: 1, userSettings: 1` |
| 15 | `test_del_b_1795892205157_0t59` | `test_del_b_1795892205157_0t59@example.com` | `Untouched User B` | `2026-11-28T18:56:47.434Z` | `accounts: 1, trades: 1, economicCalendarEvents: 1` |
| 16 | `test_news_1795893026656_7p8n` | `test_news_1795893026656_7p8n@example.com` | `News Alert Trader` | `2026-11-28T19:10:27.992Z` | none |
| 17 | `test_news_1795944115676_k8dm` | `test_news_1795944115676_k8dm@example.com` | `News Alert Trader` | `2026-11-29T09:21:55.677Z` | `telegramIntegrations: 1, economicCalendarEvents: 3` |

### Safe Cleanup Plan (Not Yet Executed — Pending Explicit User Authorization)

1. **Snapshot First:** Export a pre-cleanup JSON/SQL backup of the exact 17 user IDs and their dependent rows.
2. **Explicit ID Allowlist Only:** Delete strictly by the exact 17 `userId` values above (never by wildcard email/name patterns that could touch `test@example.com` or `test@gmail.com`).
3. **Use `deleteUserAccountData(userId)` or Ordered Transactional Cleanup:** Run inside a single verification-checked script that asserts `targetEmail` is in the 17-email allowlist before deleting dependent child tables (`tradeIdempotency`, `telegramDeliveries`, `telegramIntegrations`, `economicCalendarEvents`, `trades`, `accounts`, `media`, `strategies`, `userSettings`, etc.) and finally `User`.
4. **Post-Cleanup Verification:** Re-run the read-only user count check to confirm all 5 pre-existing accounts, `audit_tester@alphapips.internal`, and `test@gmail.com` remain completely intact.

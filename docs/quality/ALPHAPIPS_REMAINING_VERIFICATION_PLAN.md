# AlphaPips — Remaining Verification Environment Preparation & Execution Plan

**Date:** `2026-11-29`  
**Audit Reference:** [ALPHAPIPS_FINAL_FINANCIAL_ACCURACY_SIGNOFF.md](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/ALPHAPIPS_FINAL_FINANCIAL_ACCURACY_SIGNOFF.md)  
**Isolation Spec:** [ISOLATED_TEST_DATABASE_SETUP.md](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/ISOLATED_TEST_DATABASE_SETUP.md)  
**Status:** **PREPARED / PARTIALLY VERIFIED** — All offline tests (`48/48` suites, `445/445` tests, `2,672` assertions), TypeScript, ESLint, and public multi-theme browser checks PASS; DB-dependent tests (`9` suites / `60` tests) and authenticated AppShell verification remain cleanly **BLOCKED** pending user authorization of an isolated PostgreSQL target.

---

## 1. Completed vs Prepared vs Requires User Action

| Workstream | Current State | Evidence / Artifact |
| :--- | :--- | :--- |
| Offline test suite (`48` suites, `445` tests, `2,672` expects) | **COMPLETED** | [test-results-final.json](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/test-results-final.json) (`OFFLINE_EXIT=0`) |
| TypeScript (`tsc --noEmit`) & ESLint (`bun run lint`) | **COMPLETED** | `TSC_EXIT=0`, `LINT_EXIT=0` (`0` errors, `4` pre-existing warnings) |
| Database safety guard fail-closed verification (`--db` without `.env.test`) | **COMPLETED** | `DB_GUARD_EXIT=1` via [test-db-guard.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/test-db-guard.ts) |
| `FIN-019`–`FIN-021` helper extraction, broker-sync cache invalidation & independent regression tests | **COMPLETED** | [instrument-bridge.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/instrument-bridge.ts), [close-trade-modal.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/close-trade-modal.tsx), [risk-calculator-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/risk-calculator-view.tsx), [broker-sync/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/broker-sync/route.ts), [financial-oracle.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/financial-oracle.test.ts) (`516` oracle expects) |
| Public Landing & Auth browser verification (3 themes) | **COMPLETED** | Headless Chrome screenshots in [docs/quality/financial-analytics-evidence/](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/) |
| Provisioning discovery, `.env.test` template, 9-suite DB plan & AppShell walkthrough protocol | **PREPARED** | This document (`ALPHAPIPS_REMAINING_VERIFICATION_PLAN.md`) |
| Install local PostgreSQL / Docker OR provision isolated Supabase test DB & write `.env.test` | **REQUIRES USER ACTION** | Awaiting user authorization of Option A, B, or C (§3) |
| Execute 9 DB suites (`60` tests) + authenticated AppShell Chrome walkthrough | **BLOCKED (READY ONCE DB AUTHORIZED)** | Unblocks immediately after `.env.test` + `prisma db push` |

---

## 2. Host Environment & Safety Boundary Findings

Verified read-only on this Windows host (no system software installed, `.env` untouched, shared Supabase project `trgmcnjnggtuhwdwhhjc` untouched):

- **PostgreSQL / Container Runtimes Present:** None (`docker`, `psql`, `pg_ctl`, `initdb`, `podman`, `choco`, `scoop`, and `WSL` are all absent; `C:\Program Files\PostgreSQL` does not exist; port `5432` is not listening).
- **Available Windows Package Manager (`winget`) IDs:**
  - `PostgreSQL.PostgreSQL.17` (`17.12-2`)
  - `PostgreSQL.PostgreSQL.18` (`18.7-2`)
  - `Docker.DockerDesktop` (`4.100.1`)
- **Plugin / Cloud CLI Connections:** `list_plugin_accounts` reports no connected external cloud/plugin accounts.
- **Gitignore Verification:** Line 34 of [.gitignore](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/.gitignore) specifies `.env*`, ensuring `.env.test` will never be tracked or committed.
- **Safety Boundaries Preserved:**
  - Shared `.env` and live dev server (`PID 26724` connected to `.env`) were never used for mutating/authenticated verification.
  - None of the 17 pre-existing synthetic users in shared Supabase were touched or deleted.
  - No fake credentials or dummy `.env.test` files were written.

---

## 3. Ranked Isolated PostgreSQL Provisioning Options & `.env.test` Template

Choose **one** option below to authorize setup:

### Option A (Recommended): Local PostgreSQL 17 via `winget`
Lowest overhead on Windows (no Hyper-V / WSL VM required, instant start, zero cloud quota cost).

1. **User-authorized install:**
   ```powershell
   winget install --id PostgreSQL.PostgreSQL.17 --exact
   ```
2. **Create isolated database (`alphapips_test`) on `127.0.0.1:5432`:**
   ```powershell
   psql -U postgres -h 127.0.0.1 -p 5432 -c "CREATE DATABASE alphapips_test;"
   ```
3. **Populate gitignored `.env.test`** (replacing `<TEST_DB_PASSWORD>` locally):
   ```dotenv
   ALPHAPIPS_ISOLATED_TEST_DB="true"
   ALPHAPIPS_TEST_DB_HOST="127.0.0.1"
   DATABASE_URL="postgresql://postgres:<TEST_DB_PASSWORD>@127.0.0.1:5432/alphapips_test"
   DIRECT_URL="postgresql://postgres:<TEST_DB_PASSWORD>@127.0.0.1:5432/alphapips_test"
   ```

### Option B: Docker Desktop (`Docker.DockerDesktop` `4.100.1`) + Ephemeral Postgres Container
Best reproducibility and instant teardown (`docker rm -v`), requires Windows virtualization / WSL2.

1. **User-authorized install & container launch:**
   ```powershell
   winget install --id Docker.DockerDesktop --exact
   docker run --name alphapips-test-pg -e POSTGRES_PASSWORD=<TEST_DB_PASSWORD> -e POSTGRES_DB=alphapips_test -p 127.0.0.1:5432:5432 -d postgres:16
   ```
2. **`.env.test` matches Option A** (`127.0.0.1:5432/alphapips_test` + `ALPHAPIPS_ISOLATED_TEST_DB="true"`).

### Option C: Dedicated Isolated Supabase Cloud Test Project or Disposable Postgres DB
Zero local installs; requires user creating a separate project/database with a **different** project ref from `trgmcnjnggtuhwdwhhjc`.

1. **Populate gitignored `.env.test`** (replacing `<TEST_PROJECT_REF>` and `<TEST_DB_PASSWORD>`):
   ```dotenv
   ALPHAPIPS_ISOLATED_TEST_DB="true"
   ALPHAPIPS_TEST_PROJECT_REF="<TEST_PROJECT_REF>"
   DATABASE_URL="postgresql://postgres.<TEST_PROJECT_REF>:<TEST_DB_PASSWORD>@aws-0-us-east-1.pooler.supabase.com:6543/postgres?pgbouncer=true"
   DIRECT_URL="postgresql://postgres.<TEST_PROJECT_REF>:<TEST_DB_PASSWORD>@aws-0-us-east-1.pooler.supabase.com:5432/postgres"
   ```
   *(Guard enforces `<TEST_PROJECT_REF> !== "trgmcnjnggtuhwdwhhjc"` and rejects localhost mismatches / sentinel shared emails).*

### Post-Provisioning Schema Push & Guard Verification Commands
Once `.env.test` is populated:
```powershell
bun --env-file=.env.test -e "import { validateTestDatabaseEnv } from './src/lib/test-db-guard'; console.log(validateTestDatabaseEnv());"
bun x dotenv -e .env.test -- bun x prisma db push --schema=prisma/schema.prisma
```
*(Or set `DATABASE_URL` / `DIRECT_URL` from `.env.test` in an isolated shell before running `bun x prisma db push --schema=prisma/schema.prisma`, never against `.env`.)*

---

## 4. Exact Execution Plan for All 9 Blocked Database-Dependent Suites (`60` Tests)

All `9` database-dependent files already call `await assertIsolatedTestDatabase(db)` in `beforeAll(...)` before inserting rows, mock external HTTP/Telegram requests via `globalThis.fetch` or `sender` DI, and clean up created test rows in `afterAll` / `afterEach`:

| # | Test File | Tests | Synthetic Users Created | Key Tables Mutated | External Network Mocking | Cleanup Hook |
| :-: | :--- | :-: | :--- | :--- | :--- | :--- |
| 1 | [economic-calendar-json.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/economic-calendar-json.test.ts) | `4` | `test_ffjson_a_<ts>`, `test_ffjson_b_<ts>` | `User`, `UserSettings`, `EconomicCalendarImportBatch`, `EconomicCalendarEvent` | None (`106`-event JSON fixture) | `afterAll` deletes events, batches, settings, users |
| 2 | [economic-calendar-weekly-bulk.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/economic-calendar-weekly-bulk.test.ts) | `12` | `ecocal_bulk_a_<suffix>`, `ecocal_bulk_b_<suffix>` | `User`, `UserSettings`, `TradingAccount`, `PropChallenge`, `Trade`, `EconomicCalendarImportBatch`, `EconomicCalendarEvent`, `TelegramNewsAlertDelivery` | None (in-process bulk replace) | `afterAll` cascade deletes synthetic `User` rows |
| 3 | [multi-user-isolation.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/multi-user-isolation.test.ts) | `2` | `test-user-a-<ts>@alphapips-test.internal`, `test-user-b-<ts>@alphapips-test.internal` | `User`, `TradingAccount`, `Trade`, `Backup` | None | `afterAll` deletes trade, account, backup, both users |
| 4 | [trade-idempotency.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/trade-idempotency.test.ts) | `8` | `test-idem-a-<ts>@alphapips-test.internal`, `test-idem-b-<ts>@alphapips-test.internal` | `User`, `TradingAccount`, `Trade`, `TradeIdempotency` (`ensureIdempotencyTable`) | None | `afterAll` deletes trades, idempotency keys, accounts, users |
| 5 | [user-data-deletion.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/user-data-deletion.test.ts) | `3` | `test_del_a_<ts>`, `test_del_b_<ts>` | `User` + all `45+` owned tables (`TradingAccount`, `Strategy*`, `Trade*`, `PropChallenge`, `Telegram*`, `EconomicCalendar*`, etc.) | Stubbed `storageDeleter` & `webhookDeleter` callbacks | `afterAll` invokes `deleteUserAccountData` on both users |
| 6 | [custom-composer.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/telegram/custom-composer.test.ts) | `7` | `testUserId`, `otherUserId` | `User`, `TradingAccount`, `Strategy`, `Trade`, `TradeMedia`, `TelegramIntegration`, `TelegramPublishingSettings`, `TelegramTradePost`, `TelegramDelivery` | `globalThis.fetch` intercepts `api.telegram.org` (`sendMediaGroup`, etc.) | `afterAll` restores `globalThis.fetch`, deletes temp files & DB rows |
| 7 | [news-alert-scheduler.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/telegram/news-alert-scheduler.test.ts) | `3` | `test_news_<ts>` | `User`, `TelegramIntegration`, `TelegramNewsAlertSettings`, `EconomicCalendarEvent`, `TelegramNewsAlertDelivery` | Injected mock `sender` callback (no network / no real Telegram) | `afterAll` invokes `deleteUserAccountData` |
| 8 | [realworld-multi-image.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/telegram/realworld-multi-image.test.ts) | `4` | `testUserId` | `User`, `TradingAccount`, `Strategy`, `Trade`, `TradeMedia`, `TelegramIntegration`, `TelegramPublishingSettings`, `TelegramDelivery` | `globalThis.fetch` intercepts `api.telegram.org` | `afterAll` restores `globalThis.fetch` & deletes rows |
| 9 | [webhook.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/telegram/webhook.test.ts) | `17` | Ephemeral per-test user | `User`, `TelegramIntegration` (+ temp env `TELEGRAM_WEBHOOK_BASE_URL` / `VERCEL_*`) | `globalThis.fetch` intercepts Telegram webhook calls | `afterEach` restores `process.env` & deletes user/integration rows |
| **Total** | **9 DB-dependent suites** | **60** | — | — | **Zero real Telegram messages** | **Full teardown in all suites** |

**Exact Guarded Execution Command (after `.env.test` + `prisma db push`):**
```powershell
bun --env-file=.env.test run scripts/run-all-tests.ts --all
```
*(Or `bun --env-file=.env.test run scripts/run-all-tests.ts --db` to execute the 9 DB suites specifically.)*

---

## 5. `FIN-019`–`FIN-021` Regression Hardening & Test Count Reconciliation

### Code Improvements Completed in This Phase
1. **Pure Helper Extraction ([instrument-bridge.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/instrument-bridge.ts)):**
   - Exported `buildCustomFxRates(fromCurrency, toCurrency, overrideRateInput)` — enforces valid positive finite numeric overrides and returns `undefined` cleanly on `""`, `"0"`, negative numbers, `NaN`, `Infinity`, or matching currencies.
   - Exported `estimateCloseExitPreview(...)` — computes Decimal.js `ROUND_HALF_EVEN` native & quote→account converted P&L (`estimatedPnlCents`) aligned identically with backend `calculateTradeMetrics`.
2. **UI Binding Cleanups ([close-trade-modal.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/close-trade-modal.tsx), [risk-calculator-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/risk-calculator-view.tsx)):**
   - `CloseTradeModal` renders `formatSignedCents(summary.estimatedPnlCents, summary.accountCurrency).text` instead of hardcoding `$` for `EUR`/`GBP`/`JPY` accounts.
   - `RiskCalculatorView` binds its badge to `Boolean(customRates)` rather than raw string truthiness so `"0"` or negative overrides do not claim `"Manual Rate"`.
3. **Broker-Sync Cache Invalidation ([broker-sync/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/broker-sync/route.ts)):**
   - When `report.newImportedTrades > 0`, invalidates `dashboard:${user.id}`, `analytics:${user.id}`, `trades:${user.id}`, and `accounts:${user.id}` so synchronized broker trades update server-cached balances and analytics immediately.
4. **Independent Oracle Tests (`REGRESSION-FIN-019`, `FIN-020`, `FIN-021` in [financial-oracle.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/financial-oracle.test.ts)):**
   - Verified `USDJPY`, `EURGBP`, and `GER40` non-USD conversion against the independent Decimal.js oracle + `accounts:${userId}` cache invalidation, symmetric signed half-even `toCents` midpoints (`±1.005`, `±1.015`, `-12.345`), `CloseTradeModal` vs `calculateTradeMetrics` exact cent parity, multi-currency `buildCustomFxRates` round-trips, and invalid override fallbacks.

### Reconciled Test Count Lineage
| Milestone | Offline Suites | Oracle Tests / Expects | Offline Tests | Total Expects | DB Suites / Tests | Source |
| :--- | :---: | :---: | :---: | :---: | :---: | :--- |
| Prior Baseline (pre-`FIN-021` `eurGbpOverride` tweak) | `48` | `7` / `442` | `442` | `2,598` | `9` / `60` | Previous `task-1834` |
| Initial `FIN-021` commit (`eurGbpOverride` `+2` asserts) | `48` | `7` / `444` | `442` | `2,600` | `9` / `60` | Prior [test-results-final.json](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/test-results-final.json) |
| **Current Verified State (`FIN-019`–`FIN-021` regression expansion)** | **`48`** | **`10` / `516`** | **`445`** | **`2,672`** | **`9` / `60`** | Latest [test-results-final.json](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/test-results-final.json) (`2026-11-29T21:03:14.887Z`) |

Total configured & on-disk test files remain **57** (`48` offline + `9` DB-dependent).

---

## 6. Authenticated AppShell Browser Walkthrough & Financial Reconciliation Plan

Once `.env.test` is active and pushed, run an **isolated** dev/test Next.js server against `.env.test` on a test port (e.g., port `3100`, leaving default port `3000` / `.env` completely untouched):

1. **Seed Isolated Synthetic User & Multi-Currency Fixture:**
   - Execute guarded seed against `.env.test` with an explicit synthetic account (`test-ui-auditor@alphapips-test.internal`), creating USD & EUR accounts, closed + open + partial trades (`EURUSD`, `USDJPY`, `EURGBP`, `NQ`, `XAUUSD`), commissions/swaps, and a Prop challenge.
2. **Sign In & Verify Core Chrome Shell (`http://localhost:3100`):**
   - Authenticate via UI form (`/api/auth`) as the synthetic test user; confirm transition from `landing` to `AppShell` (`dashboard`), `0` uncaught `pageerror`s, `0` failed `4xx`/`5xx` requests, and zero `NaN` / `undefined` DOM text.
3. **Walkthrough All Primary `ALL_APP_VIEWS` Views (Defined in [nav-store.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/nav-store.ts)):**
   - **Dashboard (`dashboard`):** Check KPI cards (`Net P&L`, `Net Profit Factor`, `Win Rate`, `Expectancy`), `Drawdown Monitor` widget, `Daily Risk Limit` widget, and `Quick Risk Calculator` widget against `/api/dashboard` & `/api/analytics`.
   - **Trades Log (`tradesLog`) & Trade Detail (`tradeDetail`):** Confirm paginated table totals match `/api/trades`, open `CloseTradeModal` on an open `USDJPY`/`EURGBP` trade, inspect live FX `Est. P&L` & currency symbol (`formatSignedCents`), submit close, and verify updated balance persists on `/api/accounts`.
   - **New Trade (`tradeNew`):** Verify lot/contract step enforcement, risk amount in account currency, and non-USD quote currency conversion hint.
   - **Calendar (`calendar`), Playbooks (`setups`), Accounts (`accounts`), Prop Challenges (`propChallenges`):** Verify currency grouping (`aggregateAccountsByCurrency`), trailing HWM / daily loss reset boundary, and NY `17:00` cycle display.
   - **Analytics (`analytics`):** Inspect Overview, Time Metrics, Behavioral, **Drawdown Analytics** (`DrawdownAnalyticsTab`), **Symbol / Strategy Breakdown**, and **Report Builder** CSV export row parity against `/api/analytics`.
   - **Risk Calculator (`riskCalculator`):** Test `USDJPY` with static benchmark vs manual `154` override (`Manual Rate` badge), verify invalid `"0"` keeps `"Static Benchmark Model"`, verify reverse conversion on non-USD account.
   - **Secondary Views (`tradingTodo`, `archived`, `settings`, `backup`, `noTrades`):** Confirm clean render and theme switching.
4. **Theme & Viewport Matrix:**
   - Capture desktop (`1440×900`) and mobile (`390×844`) screenshots across all 3 themes (`nordic`, `sleek-terminal`, `slate-contrast`) into `docs/quality/financial-analytics-evidence/` after clearing `overflowX === false`.

---

## 7. Exact Authorization Needed to Unblock Final Sign-Off

Please confirm which PostgreSQL target you authorize for the isolated test database:
1. **Option A (Recommended):** Authorize installing `PostgreSQL.PostgreSQL.17` via `winget`, creating local `alphapips_test` on `127.0.0.1:5432`, writing gitignored `.env.test`, pushing `prisma/schema.prisma`, and executing all `9` DB suites + the authenticated AppShell walkthrough on `localhost:3100`.
2. **Option B:** Authorize installing `Docker.DockerDesktop` via `winget` and launching an ephemeral `postgres:16` test container on `127.0.0.1:5432`.
3. **Option C:** Provide `.env.test` connection settings for a separate isolated Supabase cloud test project or external disposable Postgres database you create.

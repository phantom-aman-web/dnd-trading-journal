# AlphaPips — Remaining Verification Environment Preparation & Execution Plan

**Date:** `2026-11-30`  
**Audit Reference:** [ALPHAPIPS_FINAL_FINANCIAL_ACCURACY_SIGNOFF.md](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/ALPHAPIPS_FINAL_FINANCIAL_ACCURACY_SIGNOFF.md)  
**Isolation Spec:** [ISOLATED_TEST_DATABASE_SETUP.md](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/ISOLATED_TEST_DATABASE_SETUP.md)  
**Status:** **VERIFIED / EXECUTED** — Local PostgreSQL 17 (`127.0.0.1:5432/alphapips_test`) is installed and isolated, gitignored `.env.test` is active, Prisma schema (`51` tables / `152` indexes) is pushed solely to `alphapips_test`, all `57/57` test suites (`506/506` tests, `3,123` assertions, including all `9` previously blocked DB suites / `60` tests) PASS, `tsc` & `eslint` PASS, and authenticated AppShell browser walkthrough against `http://127.0.0.1:3100` (`alphapips_test`) PASSED with `0` console/page/API errors.

---

## 1. Completed vs Verified Execution Matrix

| Workstream | Current State | Evidence / Artifact |
| :--- | :--- | :--- |
| PostgreSQL 17 (`PostgreSQL.PostgreSQL.17`, `17.12-2`) installed via WinGet & bound to `127.0.0.1:5432` | **COMPLETED** | Service `postgresql-x64-17` `Running`, `postgres (PostgreSQL) 17.12`, `C:\Program Files\PostgreSQL\17\data`, `listen_addresses = '127.0.0.1'`, `scram-sha-256` |
| Isolated DB `alphapips_test` + dedicated role `alphapips_test_role` + gitignored `.env.test` | **COMPLETED** | Owns `alphapips_test` (`rolsuper=f`, `rolcreatedb=f`, `rolcreaterole=f`), denied connect on `postgres` (`EXIT=2`); `.env` (`11/18/2026 10:04:52 PM`) & shared Supabase untouched |
| Prisma schema push (`51` tables, `152` indexes) & DB safety guard verification | **COMPLETED** | `FAIL_CLOSED_EXIT=1` without `.env.test`; `validateTestDatabaseEnv` & `assertIsolatedTestDatabase` pass on `127.0.0.1/alphapips_test`; `PRISMA_PUSH_EXIT=0` via `bun --env-file=.env.test ./node_modules/prisma/build/index.js db push` |
| Complete test suite (`--all`: `48` offline + `9` DB suites = `57` suites / `505` tests / `3,072` assertions) | **COMPLETED** | [test-results-final.json](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/test-results-final.json) (`ALL_EXIT=0`, `0` failed, `0` blocked) |
| TypeScript (`tsc --noEmit`), ESLint (`bun run lint`), & Independent Oracle (`525` assertions) | **COMPLETED** | `TSC_EXIT=0`, `LINT_EXIT=0` (`0` errors, `4` pre-existing warnings), `ORACLE_EXIT=0` (`10 pass, 0 fail, 525 expect`) |
| `FIN-019`–`FIN-021` helpers, exit-cost deduction in `CloseTradeModal`, broker-sync cache invalidation & multi-pair bidirectional FX tests | **COMPLETED** | [instrument-bridge.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/instrument-bridge.ts), [close-trade-modal.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/close-trade-modal.tsx), [risk-calculator-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/risk-calculator-view.tsx), [broker-sync/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/broker-sync/route.ts), [financial-oracle.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/financial-oracle.test.ts) |
| Public + Authenticated AppShell Chrome walkthrough on `http://127.0.0.1:3100` (`alphapips_test`) | **COMPLETED** | Screenshots `auth-*.png` in [docs/quality/financial-analytics-evidence/](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/); `0` console/page/API errors, exact live financial parity |

---

## 2. Historical Pre-Installation Host State vs Current Verified Status

### Current Verified Environment Status (Active)
- **PostgreSQL 17 Server:** `PostgreSQL.PostgreSQL.17` (`17.12-2`, WinGet SHA256 + Authenticode `EnterpriseDB Corporation` verified) installed in `C:\Program Files\PostgreSQL\17`; Windows service `postgresql-x64-17` is `Running` (`Automatic`).
- **Network & Auth Isolation:** `listen_addresses = '127.0.0.1'`, listening strictly on `127.0.0.1:5432` with `scram-sha-256` on `127.0.0.1/32` and `::1/128`.
- **Isolated Database & Role:** Database `alphapips_test` owned by dedicated least-privilege role `alphapips_test_role` (`LOGIN`, `rolsuper: f`, `rolcreatedb: f`, `rolcreaterole: f`; `CONNECT` denied on `postgres` database).
- **Environment File:** Gitignored `.env.test` is created and active (`git check-ignore -v .env.test` → `.gitignore:34:.env*`).
- **Safety Boundaries Preserved:** `.env` (`11/18/2026 10:04:52 PM`), shared Supabase (`trgmcnjnggtuhwdwhhjc`), the `17` shared-DB synthetic users, and `audit_tester@alphapips.internal` / `test@gmail.com` remain completely untouched.

### Historical Pre-Installation Findings (Resolved via Option A)
Prior to Option A execution, `docker`, `psql`, `pg_ctl`, `initdb`, `podman`, `choco`, `scoop`, `WSL`, and `C:\Program Files\PostgreSQL` were absent, port `5432` was unoccupied, and `.env.test` did not exist. Those pre-installation gaps are now resolved.

---

## 3. Isolated PostgreSQL Provisioning Record & `.env.test` Configuration

### Option A (Executed & Verified): Local PostgreSQL 17 via `winget`
1. **Installed Package:** `PostgreSQL.PostgreSQL.17` (`17.12-2`) with dedicated service `postgresql-x64-17`, data directory `C:\Program Files\PostgreSQL\17\data`, port `5432`, and `listen_addresses = '127.0.0.1'`.
2. **Created Least-Privilege Database & Role:** Database `alphapips_test` owned by `alphapips_test_role` (using unique CSPRNG credentials; administrative `postgres` role is not used for routine test execution).
3. **Active Gitignored `.env.test` Shape (secrets redacted):**
   ```dotenv
   ALPHAPIPS_ISOLATED_TEST_DB="true"
   ALPHAPIPS_TEST_DB_HOST="127.0.0.1"
   DATABASE_URL="postgresql://alphapips_test_role:<REDACTED>@127.0.0.1:5432/alphapips_test"
   DIRECT_URL="postgresql://alphapips_test_role:<REDACTED>@127.0.0.1:5432/alphapips_test"
   ```

*(Alternative Options B — Docker Desktop `postgres:16` and C — dedicated isolated Supabase test project were not selected and are retained solely as reference alternatives.)*

### Verified Schema Push & Guard Commands
```powershell
bun --env-file=.env.test -e "import { validateTestDatabaseEnv } from './src/lib/test-db-guard'; console.log(validateTestDatabaseEnv());"
bun --env-file=.env.test ./node_modules/prisma/build/index.js db push --schema=prisma/schema.prisma --skip-generate
```
*(Do NOT use `bun --env-file=.env.test x prisma ...` because `bunx` drops `--env-file` and falls back to `.env`.)*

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
| First `FIN-019`–`FIN-021` helper extraction | `48` | `10` / `516` | `445` | `2,672` | `9` / `60` | Offline run prior to exit-cost preview fix |
| **Current Executed Full State (`--all` against `alphapips_test`)** | **`48`** | **`10` / `525`** | **`445`** | **`2,681` offline + `391` DB = `3,072`** | **`9` / `60`** | Latest [test-results-final.json](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/test-results-final.json) (`2026-11-29T22:51:16.721Z`, `505/505` pass) |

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

## 7. Execution & Completion Summary (No Remaining Blockers)

**Executed Authorization (Option A):** `PostgreSQL.PostgreSQL.17` (`17.12-2`) was installed via WinGet, configured on `127.0.0.1:5432`, isolated to `alphapips_test` with dedicated role `alphapips_test_role`, pushed via `bun --env-file=.env.test ./node_modules/prisma/build/index.js db push --schema=prisma/schema.prisma --skip-generate` (after confirming `.env` remained untouched), verified across all `57/57` automated test suites (`505/505` tests, `3,072` assertions), `tsc`, `eslint`, `financial-oracle.test.ts` (`525` assertions), and verified interactively in Chrome on `http://127.0.0.1:3100` (`alphapips_test`). Full DB-suite metrics, screenshots, and API/UI reconciliations are recorded in [ALPHAPIPS_FINAL_FINANCIAL_ACCURACY_SIGNOFF.md](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/ALPHAPIPS_FINAL_FINANCIAL_ACCURACY_SIGNOFF.md).

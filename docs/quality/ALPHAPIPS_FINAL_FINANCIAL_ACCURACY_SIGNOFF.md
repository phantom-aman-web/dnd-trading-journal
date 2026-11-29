# AlphaPips — Final Financial Accuracy Sign-Off & Independent Verification Report

**Sign-Off Date:** 2026-11-29  
**Audit Scope:** Full-stack verification of financial logic, rounding policy, instrument/FX handling, trade lifecycle, prop challenges, analytics, APIs, test inventory, and browser rendering.

---

## 1. Executive Verdict

**Verdict: CONDITIONALLY VERIFIED (Core Financial Math, Offline Tests, TypeScript & Lint PASS; Isolated PostgreSQL Testing & Authenticated AppShell UI Inspection BLOCKED)**

Why this verdict is **CONDITIONALLY VERIFIED** and NOT **VERIFIED**:
- **Verified by Independent Calculation & Unit Suites:** All core arithmetic, `ROUND_HALF_EVEN` policy enforcement, instrument catalog specs, FX conversion math, Prop challenge boundary math, and offline analytics/API/UI calculation modules passed (`48/48` suites, `445/445` tests, `2,672` assertions, `0` failures).
- **Verified by Public Browser Inspection:** Public Landing and Auth flows on `http://localhost:3000` rendered cleanly across all three themes (`nordic`, `sleek-terminal`, `slate-contrast`) via headless Chrome (`puppeteer-core`) with `0` uncaught page errors and `0` horizontal overflow.
- **Blocked (Not Executed):** Provisioning a local isolated PostgreSQL instance (`docker`, `psql`, `pg_ctl`, `initdb`, and `WSL` are not installed on host; `HAS_TEST_DB: False` in `.env`), executing the **9 DB-dependent integration suites (60 tests)**, and inspecting authenticated `AppShell` pages against a live isolated database user session.

---

## 2. Status of FIN-001 through FIN-018

All 18 previously cataloged defects were independently audited against the current source code after our final edits:

| ID | Summary | Verification Evidence & Status |
| :--- | :--- | :--- |
| **FIN-001** | `drawdown-analytics-tab.tsx` wrong property names (`pt.date`, `balanceCents`, `netPnlCents`) & fabricated `"1.0 tr"` recovery fallback | **FIXED** — Audited source & `financial-oracle.test.ts` confirms `exitTime`, `cumulativeBalanceCents`, `tradePnlCents`, and `"—"` fallback. |
| **FIN-002** | Legacy `calculateTradeMetrics` calls in `imports/[id]/route.ts`, `broker-sync.ts`, `seed.ts` | **FIXED** (+ Extended in **FIN-019**) — All three now construct `InstrumentEconomics` via `toInstrumentEconomics` + `resolveInstrument`. |
| **FIN-003** | `report-builder-tab.tsx` nested `item.items.*` mismatch causing `0` / `$0.00` instrument rows | **FIXED** — Audited CSV & HTML rows reading flat `GroupBreakdown` fields (`trades`, `winRate`, `avgR`, `pnlCents`). |
| **FIN-004** | `instrument-bridge.ts` ignored non-JPY crosses (`EURGBP`, `USDCHF`, `GER40`, `UK100`); `trade-form-view.tsx` passed raw `InstrumentDef` | **FIXED** — Uses `getInstrumentQuoteCurrency(def)`, derives FX `baseCurrency`, and passes `toInstrumentEconomics` + FX rate in trade form. |
| **FIN-005** | `calculatePositionSize` float/FX gaps; `risk-calculator-view.tsx` reverse `customRates` omission; `quick-risk-calculator-widget.tsx` missing FX/steps/currency | **FIXED** (+ Extended in **FIN-021**) — Uses `DecimalJs` + FX rates, `getInstrumentSizingRules`, `CURRENCY_SYMBOLS`, and corrected override direction. |
| **FIN-006** | `daily-risk-limit-widget.tsx` (`?status=closed` / `.trades`) & `drawdown-monitor-widget.tsx` stale/missing trailing HWM | **FIXED** — Wired to `challenge.metrics` with `/api/dashboard?preset=today` and `/api/analytics?dimension=drawdown` fallbacks. |
| **FIN-007** | `api/calendar/route.ts` included drafts/open/planned/synthetic records and averaged Net R by trade count | **FIXED** — Excludes non-realized/synthetic trades and preserves cumulative Daily Net R (2 dp). |
| **FIN-008** | `prop-firm-engine.ts` `99.99` PF sentinel; `prop-simulator-engine.ts` `"Passed" : "Passed"`; `prop-lifecycle-engine.ts` `exitTime === null` PF leak | **FIXED** — `"Infinity"`, `"In Progress"`, and strict `isClosed` guard verified by prop tests and `financial-oracle.test.ts`. |
| **FIN-009** | `accounts-currency.ts` `0`-balance overwrite (`||` vs `??`); `accounts-view.tsx` 200-trade truncation & open/draft inclusion | **FIXED** — `??` balance preservation, cursor pagination, and realized-only filtering verified. |
| **FIN-010** | `api/analytics/route.ts` duration partials & `{ rules }` schema; `strategies/[id]/compare` PF delta `Infinity`; `data-quality-tab.tsx` key mismatch | **FIXED** — `extractChecklist`, `partial_win`/`partial_loss`, null-safe deltas, and `"missing_timestamp"` aligned. |
| **FIN-011** | `groupBy` in `financial-engine.ts` included open/cancelled records in `trades: m.totalTrades` | **FIXED** — Excludes `"open"` / `"cancelled"` and sets `trades: m.closedTrades + m.partialTrades`. |
| **FIN-012** | Rounding policy conflict (`ROUND_HALF_UP` in `toCents`) + float `Math.round` in `applyConversion`, `convertCurrency`, `parseCsvMoneyCents`, `computeAggregateMetrics`, truncation in `actualR` | **FIXED** — Enforced canonical `ROUND_HALF_EVEN` (Banker's Rounding) & BigInt `bankersRound` across all monetary pipelines. |
| **FIN-013** | `trade-form-view.tsx` unweighted mean `weightedExitPrice` across partial exits | **FIXED** — Weighted by `quantityPct` / `quantity` when present. |
| **FIN-014** | `POST /api/trades` & `PATCH /api/trades/[id]` omitted FX conversion & saved `netPnlNativeCents` into account-currency columns | **FIXED** — Integrated `resolveQuoteToAccountConversion`, persisted converted P&L/risk, and rejected unconvertible closed foreign-quote trades. |
| **FIN-015** | `TradingAccount.currentBalanceCents` remained frozen at `startingBalanceCents` across trade mutations | **FIXED** — `GET /api/accounts` now computes live `startingBalanceCents + realizedNonSyntheticPnlCents`, invalidated on trade mutations. |
| **FIN-016** | `api/dashboard/route.ts` vs `api/analytics/route.ts` archived account, prior draft, open-trade, and session-label drift | **FIXED** — Aligned realized populations, `isArchived: false`, prior trade filters, and session maps. |
| **FIN-017** | 5 UI surfaces called `Number(pf).toFixed(2)` / `parseFloat(pf).toFixed(2)` printing `"Infinity"` instead of `"∞ (0 losses)"` | **FIXED** — Standardized onto `formatProfitFactor`. |
| **FIN-018** | `prop-firm-engine.ts` ignored `config.trailingHighWaterMarkCents` on initialization | **FIXED** — Initializes `Math.max(startingBalanceCents, config.trailingHighWaterMarkCents ?? startingBalanceCents)`. |

---

## 3. Additional Defects Discovered & Fixed in This Verification Pass (`FIN-019` – `FIN-021`)

| ID | Root Cause | Reproducible Example & Independent Expected Result | Correction & Regression Proof |
| :--- | :--- | :--- | :--- |
| **FIN-019** | `src/app/api/imports/[id]/route.ts` and `src/lib/broker-sync.ts` passed `toInstrumentEconomics(...)` without `resolveQuoteToAccountConversion(...)` and fell back to `calc.netPnlNativeCents` / `calc.grossPnlNativeCents` (also missing `accounts:${user.id}` cache invalidation in import confirm). | Importing a `USDJPY` trade on a `USD` account without a broker `profit` column stored JPY cents natively instead of USD cents, and left `actualR` null on cross-currency rows. | Integrated `resolveQuoteToAccountConversion`, passed `conversionRate`/`conversionDirection`, saved `convertedGrossPnlCents`/`convertedNetPnlCents`, and invalidated `accounts:${user.id}` cache. Verified via TypeScript + `import-and-sync.test.ts` (`7 pass`). |
| **FIN-020** | `src/components/trade/close-trade-modal.tsx` estimated partial/full exit P&L (`estimatedPnl`) in native quote currency without converting to `trade.account?.currency`, and parsed fee/commission/swap/slippage via `Math.round(parseFloat(...) * 100)`. | Closing `USDJPY` on a `USD` account displayed JPY figure as account `$`, and fee `"1.015"` suffered IEEE-754 drift (`101` instead of `102`). | Applied `convertCurrency(estimatedNativePnl, quoteCurr, acctCurr)` and replaced `Math.round(parseFloat(...) * 100)` with `toCents(...)`. |
| **FIN-021** | `src/components/views/risk-calculator-view.tsx` (`FIN-005` follow-up trace) showed `fxRate = effectiveCurrency -> quoteCurrency` (e.g. `1 USD = 153.8462 JPY`), mislabeled it `"Quote currency JPY converted to USD @ 153.8462"`, and fed user override `154` as `{ JPY: 154 }` (`1 JPY = $154`) — a **23,716x** inversion error; line 1060 also hardcoded `$` for non-USD point value. | Entering `"154"` override for `USDJPY` on a `$10,000` (`1%` = `$100`) USD account yielded `¥0.65` risk budget (`100 / 154`) instead of `¥15,400`. | Computed override rates relative to `BENCHMARK_FX_RATES[fromCurr] / numOverride` (`convertCurrency(100, "USD", "JPY", override) === 15400`, reverse `=== 100`), fixed directional copy to `Account {effectiveCurrency} → Quote {quoteCurrency}`, and formatted quote currency symbol cleanly. Regression test added in `financial-oracle.test.ts`. |

---

## 4. Exact Formulas & Units for Core Financial Metrics

- **Monetary Unit:** Integer minor units (`cents: number`) in account currency (or native quote currency where explicitly named `*NativeCents`).
- **Canonical Rounding:** `DecimalJs.ROUND_HALF_EVEN` (20-digit precision) and BigInt `bankersRound` for all monetary rounding and 6-decimal ratio outputs.
- **Gross Realized P&L:** $\sum_{i \in \text{exits}} \operatorname{round\_even}((\text{exit}_i - \text{entryVWAP}) \times \text{side} \times q_i \times \text{pointValueCents})$ (`pointValueCents` already incorporates contract multiplier — never multiplied by `contractSize`).
- **Net Realized P&L:** $\text{GrossP\&L} - (\text{feesCents} + \text{commissionCents} + \text{swapCents} + \text{slippageCents})$.
- **Planned Risk (1R):** $\operatorname{round\_even}(|\text{plannedEntry} - \text{plannedStop}| \times \text{entryQty} \times \text{pointValueCents})$ (converted to account currency when `quote !== account`).
- **Actual R:** $\operatorname{round\_even\_6dp}(\text{convertedNetPnlCents} / \text{convertedRiskAmountCents})$ (`null` when `1R <= 0` or FX is `UNAVAILABLE`).
- **Win Rate:** $\text{Wins} / (\text{Wins} + \text{Losses})$ across decisive closed trades (excludes breakeven, open, planned, draft, cancelled, and synthetic sample rows).
- **Net Profit Factor:** $\text{GrossWinningNetPnl} / |\text{GrossLosingNetPnl}|$ across closed + partial realized trades (`null` when 0 wins & 0 losses; `"Infinity"` rendered `"∞ (0 losses)"` when `wins > 0 && losses === 0`).
- **Expectancy (Dollars / R):** Mean realized net P&L (banker's rounded cents) and mean realized R (`DecimalJs` sum / closed count) across closed trades.
- **Daily / Monthly Net R:** $\sum \text{actualR}$ grouped by user IANA timezone trading day, strictly excluding non-realized and synthetic records.
- **Position Size:** $\operatorname{floor\_step}\!\left(\frac{\text{riskBudget}_{\text{quote}}}{|\text{entry} - \text{stop}| \times \text{pointValueCents}}, \text{quantityStep}\right)$, ensuring actual monetary risk never exceeds budget.

---

## 5. FX Conversion Assumptions & Rate Provenance

- **Rate Resolution Order (`resolveQuoteToAccountConversion`):**
  1. `quote === account` → `rate = 1`, `direction = "IDENTITY"` (`rateSource = "identity"`).
  2. Explicit caller/broker `conversionRate > 0` → used directly (`rateSource = "explicit"`).
  3. Static `BENCHMARK_FX_RATES` (`effectiveDate: "2026-11-15"`, `isLiveBrokerFeed: false` covering `USD`, `EUR`, `GBP`, `CAD`, `AUD`, `JPY`, `CHF`) → exact `DecimalJs` ratio `BENCHMARK_FX_RATES[quote] / BENCHMARK_FX_RATES[account]`, `direction = "MULTIPLY"` (`rateSource = "benchmark"`).
  4. Missing / exotic currency (e.g. `ZAR`) → `rate = null`, `direction = null`, `rateSource = "unavailable"`.
- **Fail-Closed Persistence:** `POST /api/trades` & `PATCH /api/trades/[id]` reject (`400 Bad Request`) closed foreign-quote trades when `pnlAvailability === "UNAVAILABLE"` instead of fabricating a `1.0` rate or storing foreign minor units as USD cents.
- **Limitation:** `BENCHMARK_FX_RATES` is a static fallback estimate, not a live broker quote stream; exact historical P&L conversion requires supplying the trade's execution FX rate (`conversionRate`).

---

## 6. Instrument Coverage & Unsupported-Symbol Behavior

- Verified all **20+** entries across `INSTRUMENT_CATALOG`: Forex majors (`EURUSD`, `GBPUSD`, `AUDUSD`, `NZDUSD`), JPY crosses (`USDJPY`, `EURJPY`, `GBPJPY`, `AUDJPY`), non-USD FX crosses (`EURGBP`, `USDCHF`, `USDCAD`, `EURAUD`, `GBPAUD`), Metals (`XAUUSD`, `XAGUSD`, `GC`, `SI`), Indices (`NAS100`, `SPX500`, `US30`, `GER40`, `UK100`), Futures (`NQ`, `ES`, `YM`, `CL`), and Crypto (`BTCUSD`, `ETHUSD`, `SOLUSD`).
- **Unsupported / Custom Symbols:** Resolved via `makeCustomInstrument(normalizeSymbol(symbol))` (`CUSTOMDAX` stripped underscores/dashes, market `"custom"`, `pointValueCents: 100`, quote `USD`). User DB `Instrument` overrides resolve before the catalog with `computePointValueFromDb = contractSize * 100`.

---

## 7. Prop Challenge Rule Coverage

- **Static & Trailing Drawdown:** Trailing HWM initializes via `Math.max(startingBalanceCents, config.trailingHighWaterMarkCents ?? startingBalanceCents)` (`FIN-018`) and updates monotonically across realized trades in `exitTime` order; `prop-lifecycle-engine` additionally supports equity-based open floating exposure and separates open exposure from closed PF/win counts.
- **Timezone Cycle Boundaries:** `getTradingCycleKey` (`America/New_York` 17:00 default) confirmed `16:59 EDT` stays in prior cycle `D-1` while `17:01 EDT` advances to cycle `D`.
- **Exact Thresholds:** Tested `-$499,999` vs `-$500,000` against `$500,000` daily cap (`dailyLossBreached: false` vs `true`, `status: "breached"`).
- **Zero-Loss Profit Factor & Simulator Status:** Both prop engines output `"Infinity"` (`"∞ (0 losses)"`) when `grossWinCents > 0 && grossLossCents === 0`, and simulator returns `"In Progress"` rather than `"Passed"` when profit target remains > 0.

---

## 8. Reconciled Test Inventory & Actual Execution Results

**Inventory Reconciliation (`scripts/run-all-tests.ts` vs `ISOLATED_TEST_DATABASE_SETUP.md`):**
- Prior documentation cited **47** offline suites because [src/lib/financial-oracle.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/financial-oracle.test.ts) was added to `OFFLINE_TEST_FILES`, and subsequent regression strengthening (`FIN-019`–`FIN-021`) expanded it to `10` tests / `516` assertions.
- Actual verified repository inventory on disk (`Get-ChildItem -Path src -Recurse -Filter "*.test.ts"`):
  - **Total Configured & Discovered Suites:** **57** files
  - **Offline Suites:** **48** files (**445** tests, **2,672** assertions)
  - **Database-Dependent Suites:** **9** files (**60** tests exact count: `economic-calendar-json.test.ts` `4`, `economic-calendar-weekly-bulk.test.ts` `12`, `multi-user-isolation.test.ts` `2`, `trade-idempotency.test.ts` `8`, `user-data-deletion.test.ts` `3`, `custom-composer.test.ts` `7`, `news-alert-scheduler.test.ts` `3`, `realworld-multi-image.test.ts` `4`, `webhook.test.ts` `17`)
  - Updated [ISOLATED_TEST_DATABASE_SETUP.md](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/ISOLATED_TEST_DATABASE_SETUP.md) and added the execution runbook in [ALPHAPIPS_REMAINING_VERIFICATION_PLAN.md](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/ALPHAPIPS_REMAINING_VERIFICATION_PLAN.md) so all documents match (`48 offline + 9 DB-dependent = 57 total`).

**Latest Execution Results After Final Code Edit:**
- `bun x tsc --noEmit` → Exit `0` (`TSC_EXIT=0`, `0` errors)
- `bun run lint` → Exit `0` (`LINT_EXIT=0`, `0` errors, `4` pre-existing warnings)
- `bun run scripts/run-all-tests.ts --offline` → Exit `0` (`OFFLINE_EXIT=0`):
  - **Ran:** `48` suites (`445` pass, `0` fail, `2,672` expect)
  - **Blocked:** `9` suites (`0` ran)
- `bun run scripts/run-all-tests.ts --db` → Exit `1` (`DB_GUARD_EXIT=1`):
  - Failed closed immediately with `[run-all-tests] DB-dependent tests BLOCKED: [test-db-guard] Refusing to run database-mutating operation: ALPHAPIPS_ISOLATED_TEST_DB must be set to "true"`.

---

## 9. Database Isolation Status & Blocker Evidence

- **Host Tool Check:** `docker` (`not recognized`), `psql` / `pg_ctl` / `initdb` (none installed), `WSL` (`not installed`), `C:\Program Files\PostgreSQL` (absent), port `5432` (not listening).
- **Environment Check:** Only `.env` exists (`HAS_TEST_DB: False`; neither `TEST_DATABASE_URL` nor `TEST_DIRECT_URL` is configured).
- **Safety Boundary Enforced:** Shared Supabase database (`trgmcnjnggtuhwdwhhjc`), `.env`, `test-db-guard.ts`, and the 17 pre-existing synthetic users were left completely untouched. Local PostgreSQL provisioning (`BLOCKED`) requires installing Docker Desktop or PostgreSQL 15/16 locally (or provisioning a separate cloud test project) and creating gitignored `.env.test` per [ISOLATED_TEST_DATABASE_SETUP.md](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/ISOLATED_TEST_DATABASE_SETUP.md).

---

## 10 & 11. Authenticated Browser Verification & Screenshot Evidence

- **Headless Chrome (`C:\Program Files\Google\Chrome\Application\chrome.exe` via `puppeteer-core`) Verification After Final Edit:**
  - `http://localhost:3000` Landing Page & Auth View:
    - [landing-nordic.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/landing-nordic.png) (`data-theme="nordic"`, `scrollWidth: 1440`, `overflowX: false`, `hasNaNText: false`, `0` page errors)
    - [landing-sleek-terminal.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/landing-sleek-terminal.png) (`data-theme="sleek-terminal"`, `scrollWidth: 1440`, `overflowX: false`, `hasNaNText: false`, `0` page errors)
    - [landing-slate-contrast.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/landing-slate-contrast.png) (`data-theme="slate-contrast"`, `scrollWidth: 1440`, `overflowX: false`, `hasNaNText: false`, `0` page errors)
    - [auth-view.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/auth-view.png) (`Sign in` form interactive render, `hasEmailInput: true`, `hasPasswordInput: true`, `overflowX: false`, `hasNaNText: false`)
    - Sole console message observed: expected `401 (Unauthorized)` from initial unauthenticated `/api/me`.
- **Authenticated `AppShell` Views (`Dashboard`, `Trades Log`, `Calendar`, `Accounts`, `Analytics` tabs, `Risk Calculator` / `Quick Risk`, `Prop Challenges`, `Strategies`, `Trade Entry / Detail`, `Drawdown Monitor` & `Daily Risk Limit` widgets):**
  - **BLOCKED:** `getSessionUser()` requires a persisted DB user row in `User`. Without an isolated test DB, starting the server against an isolated test environment with a synthetic user session is impossible without touching the shared production database.

---

## 12. Known Limitations & Coverage Classification Matrix

1. **Blocked DB-Dependent Verification:** All 9 DB integration suites (`60` tests) + live persisted authenticated browser routes remain `BLOCKED` until PostgreSQL/Docker or an isolated Supabase test branch is available.
2. **Static FX Fallback:** Without explicit broker `conversionRate`, conversions rely on `BENCHMARK_FX_RATES` (`effectiveDate: "2026-11-15"`).
3. **DB Instrument Override Schema:** `prisma/schema.prisma` `Instrument` lacks `quoteCurrency`/`pointValueCents` columns (deriving `contractSize * 100` instead).
4. **Prop Reset Cycle Midnight Edge:** `Intl.DateTimeFormat("en-US", { hour12: false })` may emit `"24"` at midnight on some ICU builds (`hourCycle: "h23"` hardening noted).

| Domain | Verification Basis | Status |
| :--- | :--- | :--- |
| Money, Rounding (`ROUND_HALF_EVEN`), `toCents`, CSV & FX Math (`FIN-012`, `FIN-020`, `FIN-021`) | Independent `Decimal.js` Oracle + 516 oracle assertions | **VERIFIED** |
| Instrument Catalog, FX Direction, Risk Sizing & Engine Invariants (`FIN-004`, `FIN-005`, `FIN-011`) | Independent Oracle + `instrument-catalog.test.ts` + `financial-engine.test.ts` | **VERIFIED** |
| Prop Challenge Drawdown, HWM, Timezone Cycle, Simulator (`FIN-008`, `FIN-018`) | Independent Boundary Oracle + 48 prop unit tests | **VERIFIED** |
| Metrics Registry (`22` definitions), Analytics Formatting, Reports, Partial Exits (`FIN-001`..`FIN-017`) | Source trace + `phase3-analytics`, `report-builder-formatting`, `population` suites | **VERIFIED** |
| Public Landing & Auth Flows (All 3 Themes) | Headless Chrome (`puppeteer-core`) live DOM & screenshot capture | **VERIFIED** |
| API DB Persistence, Multi-User Isolation, Idempotency & Telegram Webhooks (9 suites / 60 tests) | Guard active (`DB_GUARD_EXIT=1`); no local Postgres/Docker installed | **BLOCKED** |
| Authenticated `AppShell` Interactive Browser Walkthrough | Requires isolated test DB user session | **BLOCKED** |

---

## 13. Complete Changed Files Inventory

- [src/lib/money.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/money.ts): Updated `toCents` to `DecimalJs.ROUND_HALF_EVEN` (canonical Banker's Rounding) without IEEE-754 float drift.
- [src/lib/financial-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/financial-engine.ts): Replaced float `applyConversion`, aggregate mean `Math.round`, float `rValues` sum, and truncated `actualR` with `DecimalJs.ROUND_HALF_EVEN` / BigInt `bankersRound`; added FX conversion to `calculatePositionSize`; filtered `"open"`/`"cancelled"` in `groupBy` using realized counts.
- [src/lib/broker-csv-presets.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/broker-csv-presets.ts): Updated `parseCsvMoneyCents` to delegate to exact `toCents(...)`.
- [src/lib/instrument-catalog.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/instrument-catalog.ts): Updated `convertCurrency` to `DecimalJs` `ROUND_HALF_EVEN`.
- [src/lib/instrument-bridge.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/instrument-bridge.ts): Derived canonical `quoteCurrency` & `baseCurrency` across all crosses/indices; added `resolveQuoteToAccountConversion`.
- [src/lib/metric-definitions.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/metric-definitions.ts): Expanded canonical metric registry from `12` to `22` definitions.
- [src/lib/accounts-currency.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/accounts-currency.ts): Preserved zeroed `currentBalanceCents: 0` via `??` instead of `||`.
- [src/lib/prop-firm-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-firm-engine.ts): Unified zero-loss PF to `"Infinity"`; initialized `highWaterMarkCents` with `Math.max(startingBalanceCents, config.trailingHighWaterMarkCents ?? startingBalanceCents)`.
- [src/lib/prop-lifecycle-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-lifecycle-engine.ts): Aligned closed trade performance tallying strictly with `isClosed` (`exitTime !== null`).
- [src/lib/prop-simulator-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-simulator-engine.ts): Added `"In Progress"` to `RuleStatus` when profit target is unmet.
- [src/lib/broker-sync.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/broker-sync.ts) & [src/lib/seed.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/seed.ts): Migrated to `toInstrumentEconomics`, `accountCurrency`, and FX-converted P&L in broker sync.
- [src/app/api/trades/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/trades/route.ts), [src/app/api/trades/[id]/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/trades/%5Bid%5D/route.ts), [src/app/api/imports/[id]/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/imports/%5Bid%5D/route.ts): Resolved quote->account FX conversions, persisted converted account-currency P&L/risk, rejected unconvertible foreign closed trades cleanly, and invalidated account balance cache.
- [src/app/api/accounts/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/accounts/route.ts): Derived live realized `currentBalanceCents` from executed non-synthetic trades.
- [src/app/api/dashboard/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/dashboard/route.ts) & [src/app/api/analytics/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/analytics/route.ts): Aligned realized trade population filters, `isArchived: false` baseline, prior-trade exclusion, holding duration (`partial_win`/`partial_loss`), session labels, and `extractChecklist`.
- [src/app/api/calendar/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/calendar/route.ts) & [src/app/api/strategies/[id]/compare/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/strategies/%5Bid%5D/compare/route.ts): Excluded non-realized/synthetic trades in Calendar, fixed Daily Net R (no division by `d.trades`), and made strategy comparison deltas null/Infinity-safe.
- [src/components/analytics/drawdown-analytics-tab.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/analytics/drawdown-analytics-tab.tsx), [report-builder-tab.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/analytics/report-builder-tab.tsx), [data-quality-tab.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/analytics/data-quality-tab.tsx), [time-in-trade-tab.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/analytics/time-in-trade-tab.tsx): Aligned curve property bindings, removed fake `"1.0 tr"`, fixed Report Builder CSV/HTML bindings, aligned `"missing_timestamp"` metadata, and formatted unbounded PF cleanly.
- [src/components/views/risk-calculator-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/risk-calculator-view.tsx), [trade-form-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-form-view.tsx), [accounts-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/accounts-view.tsx), [dashboard-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/dashboard-view.tsx), [analytics-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/analytics-view.tsx), [close-trade-modal.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/close-trade-modal.tsx), [strategy-detail-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/strategies/strategy-detail-view.tsx), [strategy-version-comparison-modal.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/strategies/strategy-version-comparison-modal.tsx): Fixed FX override rate direction (`FIN-021`), weighted partial exits (`FIN-013`), close-modal FX estimation & `toCents` (`FIN-020`), paginated realized account stats (`FIN-009`), and `formatProfitFactor` (`FIN-017`).
- [src/components/floating/quick-risk-calculator-widget.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/floating/quick-risk-calculator-widget.tsx), [daily-risk-limit-widget.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/floating/daily-risk-limit-widget.tsx), [drawdown-monitor-widget.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/floating/drawdown-monitor-widget.tsx): Added FX conversion, sizing rules, currency symbols, and authoritative prop/dashboard/drawdown telemetry.
- [src/lib/financial-oracle.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/financial-oracle.test.ts) & [scripts/run-all-tests.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/scripts/run-all-tests.ts): Added independent `Decimal.js` oracle + property + `FIN-001`–`FIN-021` regression tests and registered the 48th offline suite.
- [docs/quality/ISOLATED_TEST_DATABASE_SETUP.md](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/ISOLATED_TEST_DATABASE_SETUP.md): Reconciled suite inventory to `48 offline + 9 DB-dependent = 57 total`.

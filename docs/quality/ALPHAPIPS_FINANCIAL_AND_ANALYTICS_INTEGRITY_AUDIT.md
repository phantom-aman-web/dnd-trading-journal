# AlphaPips — Financial Accuracy, Analytics Integrity & Performance Intelligence Audit Report

**Audit Date:** 2026-11-29  
**Scope:** End-to-end verification across financial engine arithmetic, instrument/FX definitions, risk & position sizing calculators, analytics engines, prop firm challenge engines, API aggregation routes, UI components/widgets, exports, and canonical metric registry (`Raw trading data → Data normalization → Financial calculations → Analytics engines → Aggregations → API responses → UI presentation → Exports`).

---

## 1. Executive Verdict

**Release Verification Status:** **CONDITIONALLY VERIFIED (Offline Logic, Type Safety & Lint Green; Live Chrome UI & DB-Mutating Suites Blocked by Environment)**

| Verification Layer | Status | Outcome / Scope Covered |
| :--- | :--- | :--- |
| TypeScript Compiler (`bun x tsc --noEmit`) | **PASS** | `0` errors after final edit |
| ESLint (`bun run lint`) | **PASS** | `0` errors (`4` pre-existing warnings in unrelated navigation/font/effect files) |
| Offline Automated Suites (`scripts/run-all-tests.ts --offline`) | **PASS** | **48 / 48** offline suites passed (**442 / 442** tests, **2,390** assertions, **0** failures) |
| Independent Financial Oracle & Regression Suite (`src/lib/financial-oracle.test.ts`) | **PASS** | **7 / 7** test groups (**234** assertions) across Forex, JPY/non-USD crosses, Gold/Silver, Indices, Futures, Crypto, property invariants, and `FIN-001..FIN-011` regressions |
| Live Browser UI & Multi-Theme Audit (`http://localhost:3000` via Chrome DevTools MCP) | **BLOCKED** | Dev server is running on port `3000` (`PID 26724`), but `chrome_devtools` MCP could not attach (`DevToolsActivePort` missing; Chrome remote debugging not enabled on host) |
| Database-Mutating Automated Suites (9 files) | **BLOCKED** | Intentionally blocked by `src/lib/test-db-guard.ts` to protect the shared Supabase PostgreSQL database (`trgmcnjnggtuhwdwhhjc`) |

---

## 2. Architecture & Calculation Inventory Audited

Every mathematical path from input entry/fill parsing through UI rendering was inspected:

1. **Core Arithmetic & Normalization:**
   - [src/lib/decimal.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/decimal.ts): 20-digit precision `DecimalJs` with `ROUND_HALF_EVEN`.
   - [src/lib/money.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/money.ts): minor-unit `toCents`, currency formatting, `formatWinRate`, `formatProfitFactor` (`"∞ (0 losses)"`), `formatR`, `CURRENCY_SYMBOLS`.
   - [src/lib/financial-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/financial-engine.ts): BigInt-scaled `calculateTradeMetrics`, `calculatePositionSize`, `normalizeTradeOutcome`, `computeAggregateMetrics`, `groupBy`, `buildEquityCurve`, `buildDailyPnl`, `buildRDistribution`, `generateInsights`.
2. **Instrument & FX Layer:**
   - [src/lib/instrument-catalog.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/instrument-catalog.ts): `INSTRUMENT_CATALOG`, `resolveInstrument`, `getInstrumentQuoteCurrency`, `convertCurrency`, `getInstrumentSizingRules`.
   - [src/lib/instrument-bridge.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/instrument-bridge.ts): `toInstrumentEconomics`.
3. **Analytics, Behavioral, Drawdown & Prop Engines:**
   - [src/lib/metric-definitions.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/metric-definitions.ts): Canonical Metric Registry (expanded from 12 to 22 metric definitions).
   - [src/lib/drawdown-analytics-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/drawdown-analytics-engine.ts): Equity curve, high-water mark, underwater duration, recovery velocity.
   - [src/lib/prop-firm-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-firm-engine.ts), [src/lib/prop-lifecycle-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-lifecycle-engine.ts), [src/lib/prop-simulator-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-simulator-engine.ts).
   - [src/lib/accounts-currency.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/accounts-currency.ts), [src/lib/behavioral-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/behavioral-engine.ts), [src/lib/duration-analytics.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/duration-analytics.ts), [src/lib/data-quality-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/data-quality-engine.ts), [src/lib/checklist-evaluation.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/checklist-evaluation.ts).
4. **API Aggregation & Ingestion Paths:**
   - [src/app/api/dashboard/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/dashboard/route.ts), [src/app/api/analytics/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/analytics/route.ts), [src/app/api/calendar/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/calendar/route.ts), [src/app/api/strategies/[id]/compare/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/strategies/%5Bid%5D/compare/route.ts), [src/app/api/imports/[id]/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/imports/%5Bid%5D/route.ts), [src/lib/broker-sync.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/broker-sync.ts), [src/lib/seed.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/seed.ts).
5. **UI Presentation & Floating Widgets:**
   - [src/components/analytics/drawdown-analytics-tab.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/analytics/drawdown-analytics-tab.tsx), [src/components/analytics/report-builder-tab.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/analytics/report-builder-tab.tsx), [src/components/analytics/data-quality-tab.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/analytics/data-quality-tab.tsx), [src/components/views/risk-calculator-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/risk-calculator-view.tsx), [src/components/views/trade-form-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-form-view.tsx), [src/components/views/accounts-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/accounts-view.tsx), [src/components/views/calendar-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/calendar-view.tsx), [src/components/floating/quick-risk-calculator-widget.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/floating/quick-risk-calculator-widget.tsx), [src/components/floating/daily-risk-limit-widget.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/floating/daily-risk-limit-widget.tsx), [src/components/floating/drawdown-monitor-widget.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/floating/drawdown-monitor-widget.tsx).

---

## 3. Confirmed Defects Identified & Fixed

| ID | Component / File | Root Cause Defect | Resolution Implemented |
| :--- | :--- | :--- | :--- |
| **FIN-001** | [drawdown-analytics-tab.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/analytics/drawdown-analytics-tab.tsx) | Read `pt.date`, `pt.balanceCents`, `pt.netPnlCents` whereas `DrawdownCurvePoint` emits `exitTime`, `cumulativeBalanceCents`, `tradePnlCents` (rendering `NaN`/broken curves); also displayed fabricated `"1.0 tr"` when `avgRecovery === 0`. | Mapped `exitTime ?? date`, `cumulativeBalanceCents ?? balanceCents ?? 0`, `tradePnlCents ?? netPnlCents ?? 0`, `symbol ?? ""`, and changed empty recovery fallback to `"—"`. |
| **FIN-002** | [imports/[id]/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/imports/%5Bid%5D/route.ts), [broker-sync.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/broker-sync.ts), [seed.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/seed.ts) | Passed legacy flat `pointValueCents`/`pipSize` or placeholder `pointValueCents: 100` without spec `InstrumentEconomics` / `accountCurrency`, breaking conversion and native P&L in imports, broker sync, and demo seeding. | Switched all three callers to `toInstrumentEconomics(resolveInstrument(...), accountCurrency)` with explicit `accountCurrency`. |
| **FIN-003** | [report-builder-tab.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/analytics/report-builder-tab.tsx) | Instrument table & CSV export read nested `item.items.totalTrades` / `winRate` / `netPnlCents` / `avgR`, but `/api/analytics?dimension=instrument` returns flat `GroupBreakdown` objects (`trades`, `winRate`, `pnlCents`, `avgR`), causing all rows to render `0` / `$0.00`. | Updated CSV exporter and table rows to read flat `GroupBreakdown` fields with `formatWinRate` and `formatSignedCents` formatting. |
| **FIN-004** | [instrument-bridge.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/instrument-bridge.ts), [trade-form-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-form-view.tsx) | Bridge hardcoded only 4 JPY symbols (`USDJPY`, `EURJPY`, `GBPJPY`, `AUDJPY`) and defaulted all non-USD crosses (`EURGBP`, `USDCHF`, `USDCAD`, `GER40`, `UK100`) to `USD`, masking required FX conversion; `trade-form-view.tsx` passed raw `InstrumentDef as any` lacking `quantityStep`/`quoteCurrency`. | Derived canonical `quoteCurrency` via `getInstrumentQuoteCurrency(def)` and `baseCurrency` for FX symbols; wrapped `trade-form-view.tsx` calls in `toInstrumentEconomics` + FX `accountToQuoteRate`. |
| **FIN-005** | [financial-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/financial-engine.ts), [risk-calculator-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/risk-calculator-view.tsx), [quick-risk-calculator-widget.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/floating/quick-risk-calculator-widget.tsx) | `calculatePositionSize` used float `accountBalanceCents * riskPctNum` and lacked FX conversion; Risk Calculator omitted `customRates` on reverse conversions; Quick Risk widget skipped currency conversion entirely, hardcoded `0.01` step on indices (`US30`/`NAS100`), and hardcoded `$`. | Upgraded `calculatePositionSize` to `DecimalJs` + FX support; passed `customRates` to all reverse `convertCurrency` calls in Risk Calculator; wired `convertCurrency`, `getInstrumentSizingRules`, and `CURRENCY_SYMBOLS` into Quick Risk widget. |
| **FIN-006** | [daily-risk-limit-widget.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/floating/daily-risk-limit-widget.tsx), [drawdown-monitor-widget.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/floating/drawdown-monitor-widget.tsx) | Daily Risk Limit queried invalid `?status=closed` & read `tradesData.trades` (`{ items }` response) without today cycle filtering; Drawdown Monitor ignored trailing HWM and prop challenge metrics. | Wired both widgets to authoritative `challenge.metrics` first, with `/api/dashboard?preset=today` and `/api/analytics?dimension=drawdown` fallbacks and `CURRENCY_SYMBOLS`. |
| **FIN-007** | [api/calendar/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/calendar/route.ts) | Calendar endpoint included drafts, planned, open, and synthetic sample trades, and divided `d.r` by `d.trades` (converting Daily Net R into Daily Average R) while Calendar UI labels and sums it as Daily/Monthly **Net R**. | Excluded non-realized (`isDraft`, `open`, `planned`, `draft`, `cancelled`) & synthetic sample trades, and preserved cumulative Daily Net R rounded to 2 dp. |
| **FIN-008** | [prop-firm-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-firm-engine.ts), [prop-simulator-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-simulator-engine.ts), [prop-lifecycle-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-lifecycle-engine.ts) | `prop-firm-engine` emitted magic `99.99` on zero-loss positive PF; `prop-simulator-engine` had `projectedTargetRemainingCents === 0 ? "Passed" : "Passed"`; `prop-lifecycle-engine` counted non-open rows with `exitTime === null` in closed PF/wins while treating them as open equity. | Unified PF zero-loss output to `"Infinity"` (`"∞ (0 losses)"`); added `"In Progress"` to simulator `RuleStatus`; aligned lifecycle win/loss/PF tallying strictly with `isClosed`. |
| **FIN-009** | [money.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/money.ts), [accounts-currency.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/accounts-currency.ts), [accounts-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/accounts-view.tsx) | `toCents(1.005)` produced `100` due to IEEE-754 float math; `accounts-currency` used `||` treating `$0` balance as falsy; `accounts-view` truncated at 200 trades and included open/planned trades in per-account P&L/count. | Reimplemented `toCents` with `DecimalJs`; switched `||` to `??` in `accounts-currency`; paginated cursor trade fetches and restricted account stats strictly to realized closed/partial non-synthetic trades. |
| **FIN-010** | [api/analytics/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/analytics/route.ts), [strategies/[id]/compare/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/strategies/%5Bid%5D/compare/route.ts), [data-quality-tab.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/analytics/data-quality-tab.tsx) | Holding duration omitted non-closed filtering; `data-quality` missed `{ rules: [...] }` checklist JSON schemas; strategy comparison coerced null winRate/PF to `0` and emitted `Infinity`; UI issue key `"missing_exit_timestamp"` mismatched `"missing_timestamp"`. | Enforced realized status filtering (including `partial_win`/`partial_loss`); used `extractChecklist(...)`; made comparison deltas null- & `"Infinity"`-safe; aligned `"missing_timestamp"` metadata key. |
| **FIN-011** | [financial-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/financial-engine.ts) (`groupBy`) | *(Discovered by new independent financial oracle)* `groupBy` grouped open/cancelled trades and set `trades: m.totalTrades` while computing realized-only `pnlCents`/`winRate`, violating partition invariance and inflating group trade counts. | Excluded `"open"` and `"cancelled"` entries before grouping and set `trades: m.closedTrades + m.partialTrades`. |

---

## 4. Canonical Metric Registry Expansion

[src/lib/metric-definitions.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/metric-definitions.ts) was expanded to **22 canonical metric specifications**, adding explicit formula, record inclusion/exclusion boundaries, currency handling, timezone treatment, and missing-data rules for:
`executionCosts`, `plannedRisk`, `actualR`, `plannedRR`, `positionSize`, `dailyNetR`, `propProfitFactor`, `trailingDrawdown`, `holdingDuration`, and `planAdherence`.

---

## 5. Independent Financial Oracle & Automated Test Evidence

Created [src/lib/financial-oracle.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/financial-oracle.test.ts) using an independent `Decimal.js` reference implementation (`oracleComputeTrade` and `oracleComputeAggregate`) without calling internal arithmetic helpers from `financial-engine.ts`:

- **Golden Multi-Asset Validation:** `EURUSD`, `USDJPY` (`DIVIDE` FX), `EURGBP` (`MULTIPLY` FX), `USDCHF`, `XAUUSD` (multi-entry VWAP scale-in + partial exits + positive swap credit + fees + slippage), `XAGUSD`, `NAS100`, `GER40` (`EUR`->`USD`), `NQ`, `CL`, and `BTCUSD`.
- **Property-Based Invariants:** Quantity scaling linearity, long/short anti-symmetry, zero price movement P&L == `-totalCosts`, cost monotonicity, partial-exit additivity, subset partition conservation across `groupBy`, and strict risk-budget ceilings.
- **Defect Regressions:** Explicit verification for `FIN-001` through `FIN-011`.

**Latest Executed Verification Output (after final edit):**
- `bun x tsc --noEmit` -> Exit `0` (`TSC_OK`)
- `bun run lint` -> Exit `0` (`0` errors, `4` pre-existing warnings)
- `bun run scripts/run-all-tests.ts --offline` -> Exit `0`:
  - `TOTAL CONFIGURED SUITES: 57`
  - `RAN SUITES: 48` | `PASSED SUITES: 48` | `FAILED SUITES: 0` | `BLOCKED SUITES: 9`
  - `TOTAL TESTS: 442` | `TOTAL PASSES: 442` | `TOTAL FAILS: 0` | `TOTAL EXPECTS: 2390`
- The 9 blocked database-mutating suites remain intentionally skipped in `--offline` mode until an isolated test database is provisioned per [docs/quality/ISOLATED_TEST_DATABASE_SETUP.md](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/ISOLATED_TEST_DATABASE_SETUP.md).

---

## 6. Outstanding Environmental Blockers (Required Before Final Sign-Off)

1. **Live Chrome DevTools Browser Audit (`BLOCKED`):**
   - `http://localhost:3000` is up and listening (`PID 26724`), and the evidence directory `docs/quality/financial-analytics-evidence/` was created.
   - However, the `chrome_devtools` MCP connector could not attach because `C:\Users\hp\AppData\Local\Google\Chrome\User Data\DevToolsActivePort` does not exist (Chrome remote debugging is not active on the workstation).
   - Once remote debugging is enabled in Chrome (`chrome://inspect/#remote-debugging`), the paused `Browser QA Auditor` agent can run live end-to-end UI checks and theme screenshots across Dashboard, Analytics (Drawdown, Report Builder, Data Quality, Metric Definitions), Risk Calculator, Floating Widgets, Accounts/Prop Challenges, and Calendar.
2. **Isolated PostgreSQL Test Database (`BLOCKED`):**
   - The 9 DB-dependent integration suites (`economic-calendar-json.test.ts`, `economic-calendar-weekly-bulk.test.ts`, `multi-user-isolation.test.ts`, `trade-idempotency.test.ts`, `user-data-deletion.test.ts`, and 4 `telegram/` DB tests) remain guarded against the shared database.

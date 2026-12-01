# AlphaPips — Trade Logging & Financial Domain Integrity Review

**Date:** 2026-12-01  
**Environment Verified:** Isolated local PostgreSQL (`127.0.0.1/alphapips_test`), Google Chrome desktop (`1440×900`) & mobile (`390×844`, `360×800`), Next.js `16.3.5` (Turbopack).  
**Safety & Constraints:** Zero edits to `.env` or `src/lib/test-db-guard.ts`; zero commits, pushes, or deployments; zero external Telegram/broker dispatches.

---

## 1. Root Causes Identified in the Prior Implementation

1. **Conflation of Trade Plan vs. Actual Execution:** Planned levels (`plannedEntryPrice`, `plannedStopPrice`, `plannedTargetPrice`, planned size) were overloaded onto execution semantics, allowing `actualExitPrice` / entry defaults to collapse onto planned TP or entry prices.
2. **Lifecycle vs. Outcome Conflation (`Partial` treated as an outcome):** Partial closes emitted `Outcome = Partial` instead of separating `Lifecycle = Partially Closed` (`Closed Qty < Initial Qty`) from `Outcome = Pending` until final full closure determines aggregate `Win | Loss | Breakeven`.
3. **Single Exit Assumption & Over-Close Gap:** `CloseTradeModal` and `PATCH /api/trades/[id]` did not track cumulative prior exit quantities via an exposure helper or block over-closing (`closedQty > initialQty`).
4. **False Positive Conflict on Qualitative Historical Trades:** Historical trades logged as `Closed` + `Loss` with positive `Planned TP` and no exit fills triggered false conflict blocks or fabricated `$0.00` realized P&L instead of separating Level 4 Qualitative Only from Level 1–3 financial provenance.
5. **Unverified Bypass Toggle & Flat Error Strings:** `TradeOutcomeSelector` allowed a bypass checkbox (`confirmOutcomeDiscrepancy`) rather than returning structured financial discrepancy diagnostics with clean correction actions (`Use Win/Loss/BE` or `Record Qualitative Only`).
6. **Non-atomic Partial Execution Mutations & Export/Dashboard `$0.00` Ambiguity:** `PATCH /api/trades/[id]` could clear executions before all validation completed; Dashboard/Detail/Exports rendered `$0.00` when realized P&L was actually unavailable (Qualitative Only or Pending).

---

## 2. Clean Data & Domain Model

- **Trade Plan vs. Actual Executions:**
  - Trade Plan stores pre-entry hypotheses (`plannedEntryPrice`, `plannedStopPrice`, `plannedTargetPrice`, `plannedQuantity`, `plannedRR`, `plannedRiskAmountCents`). Never creates execution fills, never sets Win/Loss, and never modifies account balances or Prop Challenges.
  - Actual Executions store market activity (`TradeExecution` entry/exit legs, `actualEntryPrice`, `actualStopPrice`, multi-leg `actualExitFills`, `feesCents`, `commissionCents`, `swapCents`, `slippageCents`, and `actualInitialRiskNativeCents` / `convertedActualInitialRiskCents`).
- **Schema Compatibility (Production Migration Note):** No destructive PostgreSQL schema migration is required. All new provenance level metadata, user outcome selections (`_outcomeSelection`), and manual/qualitative attributes persist cleanly inside typed `setupJson` metadata and existing `Trade` / `TradeExecution` columns (`Decimal` strings + integer cents).

---

## 3. Lifecycle vs. Outcome Matrix

| Lifecycle | Permitted Outcomes | P&L / R Availability | Balance & Prop Challenge Impact |
| :--- | :--- | :--- | :--- |
| **Planned** (`planned`) | `Pending` (locked) | Planned risk/R:R only; Realized P&L & R unavailable (`null`) | None |
| **Open** (`open`) | `Pending` (locked) | Realized P&L & R pending (`—`) | None |
| **Partially Closed** (`partial`, `partial_win`, `partial_loss`, `partial_breakeven`) | `Pending` (locked until `remainingQty === 0`) | Partial realized P&L shown; `actualR` unavailable while open exposure remains | Partial realized P&L reflected; trade excluded from closed-only Final Win Rate until closed |
| **Closed** (`closed`, `win`, `loss`, `breakeven`) | `Win` \| `Loss` \| `Breakeven` | Determined by provenance Levels 1–5 (unavailable for Level 4 Qualitative Only) | Included for verified Levels 1–3; excluded when `hasUnverifiedEconomics()` is true (Level 4 Qualitative Only, Level 5 Unverified) |
| **Cancelled** (`cancelled`) | `Cancelled` / `Pending` | Unavailable | None |
| **Draft** (`isDraft: true`) | `Pending` | Unavailable | None |

Legacy status records (`status = "win" | "loss" | "breakeven" | "partial_win" | "partial_loss" | "partial_breakeven"`) and legacy outcome `"partial"` normalize seamlessly via `getTradeDisplayLifecycleAndOutcome()` and `normalizeOutcomeSelection()` so historical rows continue rendering cleanly while enforcing `Partially Closed` + `Outcome = Pending`.

---

## 4. Planned vs. Executed & Three Recording Workflows

`TradeFormView` Quick Entry ([trade-form-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-form-view.tsx)) cleanly isolates:
1. **Planned Setup:** Captures instrument, direction, Trade Plan (`Planned Entry`, `Planned SL`, `Planned TP`, `Planned Size`), Strategy/Checklist, and locks Outcome to `Pending`. Converts cleanly to Open via `ExecuteTradeModal` (`Start Trade`).
2. **Open Trade:** Captures optional Trade Plan alongside `Actual Entry`, `Executed Qty`, `Initial Protective Stop` (with optional one-click `= Plan` fill; or `Active / Trailed SL` when `_initialRiskSnapshot` is already locked), and optional initial partial exit fill(s), keeping Outcome `Pending` and enabling `Close Trade` / `Close Remaining` in `CloseTradeModal`, `TradesLogView`, and `TradeDetailView`.
3. **Completed Trade:** Offers an explicit Result Method switcher:
   - **Execution Fills** (Level 1/2): Entry fill + single or multi-leg split exit fills + trading costs.
   - **Manual P&L** (Level 3): Direct monetary Net or Gross P&L + source currency + costs.
   - **Qualitative Only** (Level 4): Classifies completed outcome (`Win` | `Loss` | `BE`) cleanly even with positive `Planned TP` and zero exit fills, marking monetary P&L and R as `Unavailable` (never `$0.00`).

---

## 5. Risk, Position Sizing & R-Multiple Accounting

- `calculateTradeMetrics()` in [financial-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/financial-engine.ts) cleanly separates Planned Risk, Actual Initial Risk, and `actualR` provenance:
  - `plannedRiskAmountCents` uses strictly `plannedEntryPrice`, `plannedStopPrice`, `plannedQuantity` (falling back to entry quantity only when `plannedQuantity` is omitted), and verified instrument/FX economics — working cleanly on Planned Setups (`fills: []`) and remaining preserved in `setupJson.plannedQuantity` when actual filled size later differs.
  - `actualInitialRiskNativeCents` and `convertedActualInitialRiskCents` strictly require both an actual entry execution (`entryPriceAvg`, `entryQuantity > 0`) and an explicit `actualStopPrice` (the initial protective stop active when the position opened). Missing `actualStopPrice` never falls back to `plannedStopPrice`; both fields return `null`.
  - `actualR` & `actualRBasis`: computed only when exited quantity is non-zero (`!isZeroDecimal(matchedQty)`), returning `null` (`"unavailable"`) on Planned Setups and unexited Open positions instead of `"0"`. When `requireActualStopForR: true` is set (enforced by all live trade APIs, imports, broker sync, `TradeFormView`, `ExecuteTradeModal`, and `CloseTradeModal`), `actualR` strictly requires `convertedActualInitialRiskCents` (or the locked `InitialRiskSnapshot`); when omitted, `actualR = null` (`"unavailable"`), while `plannedRiskAmountCents` stays independently available. Non-strict canonical engine/oracle unit callers omitting `requireActualStopForR` expose explicit `actualRBasis: "planned_risk_qualified"` while keeping `actualInitialRiskNativeCents = null`.
  - Subsequent stop updates (`actualStopPrice`, `trailingStopPrice`, `plannedStopPrice`) cannot mutate the locked `setupJson._initialRiskSnapshot` (`initialRiskAccountCents`), preserving historical `Actual Initial Risk` and `Actual R` across partial closes and breakeven/trailing SL moves.
- `"Auto"` sizing in `TradeFormView` and sizing output in [risk-calculator-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/risk-calculator-view.tsx) both guard against unverified economics (`isEconomicsUnverified`) AND unavailable FX conversion (`fxResolution.rateSource === "unavailable"`), preventing silent `1:1` fallback distortion.

---

## 6. Five-Level Financial Provenance Hierarchy

Defined in [instrument-bridge.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/instrument-bridge.ts) (`FinancialProvenanceLevel`) and formatted consistently via `getTradeFinancialDisplay()` in [trade-outcome.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/trade-outcome.ts):

1. **`broker_verified` (Level 1 — Broker Verified):** Authoritative broker statement/API net & gross P&L + FX resolution.
2. **`calculated_verified` (Level 2 — Verified Execution Calculation):** Catalog/DB verified instrument specs + explicit/identical FX + execution fills + costs.
3. **`user_entered` (Level 3 — User-Entered Monetary P&L):** Direct monetary Net or Gross settlement provided by the user with explicit currency & cost semantics.
4. **`qualitative_only` (Level 4 — Qualitative Outcome Only):** Completed `Win` | `Loss` | `BE` classification with no realized dollar figures. Renders `"Unavailable"` / `"Loss · N/A"` across Dashboard, Trades Log, Detail, and CSV/JSON Exports, and is excluded from account balance and realized analytics totals.
5. **`estimated` (Level 5 — Estimated / Benchmark FX or Unverified Specs):** Uses static benchmark FX or unverified custom defaults; never triggers a false outcome conflict block and never corrupts verified financial metrics.

---

## 7. Partial Exit Lifecycle & Exposure Rules

- `computePositionExposure()` in [trade-outcome.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/trade-outcome.ts) uses exact `Decimal.js` arithmetic to calculate `initialQuantity`, `closedQuantity`, `remainingQuantity`, `isPartiallyClosed`, `isFullyClosed`, and `isOverClosed`.
- Server enforcement (`POST /api/trades` and atomic pre-validation in `PATCH /api/trades/[id]`) rejects exit fills without an entry fill and rejects over-closing (`closedQuantity > initialQuantity`) before any DB mutation executes.
- [close-trade-modal.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/close-trade-modal.tsx) pre-fills `remainingQuantity` on subsequent closes, aggregates prior + new exit fills, enforces `Outcome = Pending` while `remainingAfter > 0`, and validates full-close outcome against cumulative realized net P&L.

---

## 8. Cross-Surface Consistency (Dashboard, Trades Log, Detail, Accounts, Analytics, Prop, Imports, Exports)

- **Trades Log** ([trades-log-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trades-log-view.tsx)): Uses `getTradeFinancialDisplay()` and `getTradeDisplayLifecycleAndOutcome()`, labels `Partially Closed`, enables `Close` / `Close Rem.` on both `Open` and `Partially Closed`, and updates `GET /api/trades` outcome filtering (`win | loss | breakeven | pending`) to match Level 4 qualitative records accurately.
- **Dashboard** ([dashboard-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/dashboard-view.tsx)): Recent Trades desktop & mobile rows render `"Loss · N/A"` / `"Win · N/A"` / `"Pending"` / `"Unverified"` instead of `$0.00`.
- **Trade Detail** ([trade-detail-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-detail-view.tsx)): Separates `Planned` vs `Actual Entry / Avg Exit`, shows `Initial / Remaining` exposure when partially closed, shows `Start Trade` for Planned and `Close Trade` / `Close Remaining` for Open & Partially Closed, and renders provenance badge & explicit `"Unavailable"` P&L/R when applicable.
- **Analytics, Accounts, Broker Sync, Imports & Exports:** [analytics/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/analytics/route.ts) excludes `hasUnverifiedEconomics()` in `priorRealizedPnlCents` alongside main metrics; [exports/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/exports/route.ts) omits `netPnlCents`/`actualR` when `!finDisplay.pnlAvailable` and exports `provenanceLevel` & `pnlAvailable`; [imports/[id]/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/imports/[id]/route.ts) preserves Level 4 qualitative imported outcomes cleanly without inventing `$0.00` and enforces `requireActualStopForR: true` alongside [broker-sync.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/broker-sync.ts); [trade-replay.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/trade-replay.tsx) computes step `Return R` strictly from `_initialRiskSnapshot` (`"Unavailable"` when absent) without substituting `plannedRiskAmountCents`.

---

## 9. Files Modified

- Core Domain & Engines:
  - [financial-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/financial-engine.ts)
  - [instrument-bridge.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/instrument-bridge.ts)
  - [trade-outcome.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/trade-outcome.ts)
  - [broker-sync.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/broker-sync.ts)
- API Routes:
  - [route.ts (`POST/GET /api/trades`)](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/trades/route.ts)
  - [route.ts (`GET/PATCH /api/trades/[id]`)](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/trades/[id]/route.ts)
  - [route.ts (`GET /api/analytics`)](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/analytics/route.ts)
  - [route.ts (`GET /api/exports`)](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/exports/route.ts)
  - [route.ts (`PATCH /api/imports/[id]`)](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/imports/[id]/route.ts)
- UI Components & Views:
  - [trade-outcome-selector.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/trade-outcome-selector.tsx)
  - [execute-trade-modal.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/execute-trade-modal.tsx)
  - [close-trade-modal.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/close-trade-modal.tsx)
  - [trade-replay.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/trade-replay.tsx)
  - [trade-form-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-form-view.tsx)
  - [trades-log-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trades-log-view.tsx)
  - [trade-detail-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-detail-view.tsx)
  - [dashboard-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/dashboard-view.tsx)
  - [risk-calculator-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/risk-calculator-view.tsx)
- Regression Tests:
  - [trade-outcome.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/trade-outcome.test.ts)

---

## 10. Automated Test & Build Verification Results (Post-Final-Edit)

- **TypeScript (`bun x tsc --noEmit`):** Exit code `0` (0 errors).
- **ESLint (`bun x eslint .`):** Exit code `0` (**0 errors**, 4 pre-existing unrelated warnings in `layout.tsx`, `calendar-import-activity-pill.tsx`, `settings-view.tsx`, `auth-store.ts`).
- **Full Test Suite (`bun --env-file=.env.test run scripts/run-all-tests.ts --all`):**
  - Isolated DB guard verified (`127.0.0.1/alphapips_test`; loopback host `127.0.0.1`).
  - **58 / 58 suites passed**, **543 / 543 tests passed**, **0 failed**, **0 blocked**, **3,421 assertions passed** (including all 24 tests / 179 expectations in `src/lib/trade-outcome.test.ts` and all 13 tests / 640 expectations in `src/lib/financial-oracle.test.ts`).
- **Production Build (`bun --env-file=.env.test run next build`):** Exit code `0` (compiled in `7.9s`, TypeScript finished in `58s`, `43/43` static pages generated cleanly).
- **`git diff --check`:** Exit code `0` (no conflict markers or trailing whitespace errors).

---

## 11. Live Chrome End-to-End Verification (Desktop & Mobile)

Executed interactively in visible Google Chrome against `http://127.0.0.1:3100` connected strictly to isolated `alphapips_test` (`Apex 50K Trailing Combine #6006 USD`, baseline balance `9235920` cents), covering all 15 required workflows:

1. **WF 1 (Planned Setup):** Logged EURUSD Long Planned (`1.1000 / 1.0950 / 1.1200`, `4.00R`); verified `status="planned"`, `netPnlCents=0`, `actualR=null`, account balance unchanged (`9235920`).
2. **WF 2 (Planned → Open):** Started trade via `ExecuteTradeModal` (`Actual Entry 1.1010`, `Qty 1`); verified immediate transition to `Open` + `Pending`.
3. **WF 3 (Scenario B Qualitative-Only Loss with Positive TP):** Logged Completed Trade → `Qualitative Only` → `Loss` with `Planned TP 1.1200` and zero exit fills; saved as `status="closed"`, `netPnlCents=0`, `actualR=null`; Trades Log & Dashboard rendered `Unavailable` / `Loss · N/A` (never `$0.00`); account balance untouched.
4. **WF 4 (Verified Long Loss):** EURUSD Long `1.1000 → 1.0950` with positive `Planned TP 1.1200`; saved as `status="loss"`, `netPnlCents=-50000` (`-$500.00`).
5. **WF 5 (Verified Short Loss):** XAUUSD Short `2400.00 → 2410.00`; saved as `status="loss"`, `netPnlCents=-100000` (`-$1,000.00`).
6. **WF 6 (Verified Long Win):** XAUUSD Long `2400.00 → 2420.00`; saved as `status="win"`, `netPnlCents=200000` (`+$2,000.00`).
7. **WF 7 & Discrepancy Diagnostic (Scenario I):** Verified `+$1,000.00` gain vs `Loss` triggers `"Financial Discrepancy Detected"` with `Use Win` and `Record Qualitative Only (clear execution/P&L)` recovery controls and NO bypass toggle; verified `Use Win` clears diagnostic, then recorded Breakeven (`1.1000 → 1.1000`, `status="breakeven"`, `netPnlCents=0`).
8. **WF 8 (Partial Exit):** Opened EURUSD Long `1.0` lot at `1.1000`, closed `0.4` lot at `1.1050` via `CloseTradeModal`; verified `status="partial_win"`, `netPnlCents=20000` (`+$200.00`), Trade Detail showed `Partially Closed` + `Pending` Outcome + `Quantity 1 (Rem 0.6)` + `Realized R Unavailable` + `Close Remaining` button.
9. **WF 9–12 (Final Remaining Close, Reload Persistence & Trades Log):** Closed remaining `0.6` lot at `1.0950` (`-$300.00` leg → cumulative `-$100.00`); verified `status="loss"`, `netPnlCents=-10000`, `-0.20R` persisted across full `page.reload()`.
10. **WF 13–14 (Accounts, Dashboard & Analytics Reconciliation):** Verified account balance updated strictly by verified closed realized net P&L delta (`+40000` cents → `9275920`), excluding Planned and Qualitative-Only records; inspected Analytics Engine metrics.
11. **WF 15 (Unverified Economics Loss & Mobile Responsive QA):** Logged `CUSTOM_QA_XYZ` Loss without false conflict block; checked `390×844` and `360×800` viewports on Trades Log and Quick Entry with zero horizontal overflow, zero post-auth console errors, zero page errors, and zero 5xx responses; cleaned up all synthetic QA trades and verified balance restored to `9235920`.

**Visual Evidence Captured:** [qa2-01-planned-setup.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-01-planned-setup.png), [qa2-02-qualitative-loss.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-02-qualitative-loss.png), [qa2-03-discrepancy-diagnostic.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-03-discrepancy-diagnostic.png), [qa2-04-partially-closed-detail.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-04-partially-closed-detail.png), [qa2-05-trades-log-after-reload.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-05-trades-log-after-reload.png), [qa2-06-dashboard-reconciled.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-06-dashboard-reconciled.png), [qa2-07-analytics.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-07-analytics.png), [qa2-08-initial-risk-detail.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-08-initial-risk-detail.png), [qa2-mobile-390x844.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-mobile-390x844.png), [qa2-mobile-360x800.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-mobile-360x800.png).

---

## 12. Targeted Audit — Initial Risk Provenance & Immutable Execution Snapshot

Following inspection of `calculateTradeMetrics()`, a targeted audit verified that:
1. **`actualStopPrice || plannedStopPrice` Silent Fallback Fixed:** `calculateTradeMetrics()` in [financial-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/financial-engine.ts) no longer falls back to `plannedStopPrice` to populate `actualInitialRiskNativeCents` or `convertedActualInitialRiskCents`. Without an actual entry execution and explicit `actualStopPrice`, both values return `null`.
2. **Strict `Actual R` Qualification & Enforcement:** `FinancialCalcResult.actualRBasis` distinguishes `"actual_initial_risk"`, `"planned_risk_qualified"` (retained only for non-strict oracle/unit fixtures), and `"unavailable"`. Live server workflows ([trades/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/trades/route.ts), [trades/[id]/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/trades/[id]/route.ts)), [TradeFormView](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-form-view.tsx), [ExecuteTradeModal](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/execute-trade-modal.tsx), and [CloseTradeModal](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/close-trade-modal.tsx) pass `requireActualStopForR: true` / `requireStrictInitialRisk: true` so missing initial stop keeps `Actual Initial Risk` and `Actual R` `"Unavailable"` while keeping `Planned Risk` independently visible.
   - [broker-sync.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/broker-sync.ts) and [imports/[id]/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/imports/[id]/route.ts) pass `requireActualStopForR: true` (capturing `_initialRiskSnapshot` only when explicit opening initial stop exists), [buildDebugView()](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/financial-engine.ts#L1425) maps `initialRiskCents` strictly to `convertedActualInitialRiskCents ?? null`, and [TradeReplay](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/trade-replay.tsx) uses `_initialRiskSnapshot` rather than `plannedRiskAmountCents` for step `Return R`.
3. **Immutable Execution-Time Initial Risk Snapshot (`_initialRiskSnapshot`) & Planned Quantity Preservation:**
   - Captured via `buildInitialRiskSnapshot()` inside `setupJson._initialRiskSnapshot` (`initialStopPrice`, `actualEntryPrice`, `actualQuantity`, `initialRiskNativeCents`, `initialRiskAccountCents`, `fxRateUsed`, `fxRateSource`, `capturedAt`) when opening or initially executing a trade with an explicit initial protective stop.
   - `PATCH /api/trades/[id]` locks any existing `_initialRiskSnapshot` against subsequent stop modifications (`actualStopPrice`, `trailingStopPrice`, `plannedStopPrice`), and stores `setupJson.plannedQuantity` so updating or closing a position whose filled size differs from planned size never overwrites `plannedRiskAmountCents`.
4. **Qualitative-Only Trades Unaffected:** Qualitative historical closes continue preserving `plannedRiskAmountCents` while leaving `initialRiskSnapshot = null`, `actualInitialRiskCents = null`, `actualR = null`, and monetary P&L `Unavailable`.
5. **Verified Against Engine Tests & Chrome:**
   - Added unit/oracle tests in [trade-outcome.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/trade-outcome.test.ts) covering differing planned vs. actual entry/stop/qty (`$500` vs `$1,600`), missing initial stop (`actualR = null` under `requireActualStopForR: true`), multi-entry VWAP (`0.60 @ 1.1010 + 0.40 @ 1.1030 -> 1.1018`), breakeven stop moves preserving locked `$580` risk across partial + final exits, and Qualitative-Only preservation.
   - Verified in Chrome (`http://127.0.0.1:3100` on `alphapips_test`): `IR-1` (missing Initial Protective Stop -> `plannedRiskAmountCents = 50000`, `actualR = null`, zero snapshot), `IR-2` (`Planned Risk = $500.00` vs `Actual Initial Risk = $1,600.00` locked across a subsequent Breakeven SL `1.1020` move -> `Realized R = +0.25R` on `+$400.00`, captured in [qa2-08-initial-risk-detail.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-08-initial-risk-detail.png)), and `WF 8–9` partial close `-0.20R` against `$500` locked initial risk.

---

## 13. Final Targeted Chrome Smoke Test (Post-Live-Caller Fixes)

Executed against `http://127.0.0.1:3100` (`alphapips_test`, `Apex 50K Trailing Combine #6006 USD`, baseline balance `9235920` cents):

### Reproducible UI Defect Found & Fixed During Smoke Verification
While editing Check 1's open position in Advanced Mode (`TradeFormView` Step 3 `Risk & Sizing`), smoke verification caught three coupled defects in [trade-form-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-form-view.tsx):
1. `stopDistance` / `instrumentRiskCents` used `effEntry` / `effStop` / `effLot` (`actualEntryPrice`, `actualStopPrice`, `actualLotSize`) when present instead of Planned levels, corrupting `Risk Amount` in Step 3 (`$800.00` instead of Planned Risk `$500.00`). Fixed so Step 3 & `plannedRiskPreviewCents` compute strictly from `plannedEntryPrice`, `plannedStopPrice`, `plannedTargetPrice`, and Planned Size (`lotSize`), while Quick Entry displays `Planned Risk` and `Actual Initial Risk` separately via `calculateTradeMetrics()` / `_initialRiskSnapshot`.
2. Edit hydration restored `lotSize` from `existing.positionSize` before `setupJson.plannedQuantity` and did not restore `actualLotSize` from entry executions / `_initialRiskSnapshot.actualQuantity`, risking overwriting Executed Qty or Planned Size on re-save. Fixed to hydrate `plannedQuantity` and `actualLotSize` independently, keep `Active / Trailed SL` accessible whenever `_initialRiskSnapshot` is locked, and persist `positionSize` cleanly without overwriting `plannedQuantity`.
3. `Save Trade` disabled itself whenever `stopDistance <= 0`, which blocked saving a trade after trailing `Active / Trailed SL` to Breakeven (`actualStopPrice === actualEntryPrice`). Fixed so only zero Planned Stop Distance or zero unlocked Initial Protective Stop Distance disables save.

### Six Smoke Checks Verified After Final Fix
1. **Trade Form Separation:** Logged `EURUSD LONG` Open Trade with Planned `1.1000 / 1.0950 / 1.1200 / 1` (`Planned Risk $500.00`, `Planned R:R 4.00R`) alongside Actual Entry `1.1020`, `Initial Protective Stop 1.0940`, Executed Qty `2` (`Actual Initial Risk $1,600.00`). Verified UI separation and saved JSON (`plannedRiskAmountCents=50000`, `_initialRiskSnapshot.initialRiskAccountCents=160000`).
2. **Trade Replay (`Return R` With & Without Snapshot):**
   - With `_initialRiskSnapshot` (`$1,600.00`): Stepping to Exit (`+$400.00`) in [TradeReplay](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/trade-replay.tsx) rendered `Realized R: +0.25R`, `Return R: +0.25R`, and `Planned Risk: + $500.00` independently.
   - Without `_initialRiskSnapshot` (Completed Trade `1.1000 -> 1.1100`, blank `Initial Protective Stop`, Planned SL `1.0950`): Detail & Replay rendered `Planned Risk: $500.00` (`+ $500.00` in Replay strip) alongside `Realized R: Unavailable` and `Return R: Unavailable`.
3. **Broker Sync & CSV Import Without Initial Stop:**
   - `POST /api/broker-sync` (`stopLoss: "1.0950"`, `currency: "USD"`, `profitCents: 100000`, omitted `initialStopLoss`) saved `netPnlCents=100000`, `actualR=null`, and no `_initialRiskSnapshot`.
   - `POST /api/imports` + `PATCH /api/imports/[id]` (`action: "map"` with `Stop Loss -> stopPrice` and omitted `initialStopPrice`, then `action: "confirm"`) saved `plannedStopPrice=1.0950`, `actualR=null`, and no `_initialRiskSnapshot`.
4. **Editing & Closing Preservation:** Edited open position in UI, moved `Active / Trailed SL` to Breakeven `1.1020`, saved `PATCH`, then closed via `CloseTradeModal` at `1.1040` (`+$400.00`, `+0.25R`); verified `plannedRiskAmountCents=50000`, `plannedStopPrice=1.0950`, and `_initialRiskSnapshot.initialRiskAccountCents=160000` (`initialStopPrice=1.0940`) stayed immutable.
5. **Active Stop Modification Isolation:** Confirmed `setupJson.activeStopPrice="1.1020"` updated while historical Actual Initial Risk remained `$1,600.00`.
6. **Trade Detail Engine Parity:** Verified [TradeDetailView](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-detail-view.tsx) matched canonical engine values (`Planned Risk $500.00`, `Actual Initial Risk $1,600.00`, `Net P&L + $400.00`, `Realized R +0.25R`).
7. **Error & Cleanup Gates:** Zero post-auth console errors, zero uncaught page errors, zero 5xx responses; all synthetic trades and temporary import batch deleted; final account balance verified at `9235920` cents.

**Smoke Evidence Screenshots:** [qa2-smoke-form-separate-risk.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-smoke-form-separate-risk.png), [qa2-smoke-detail-snapshot.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-smoke-detail-snapshot.png), [qa2-smoke-replay-with-snapshot.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-smoke-replay-with-snapshot.png), [qa2-smoke-replay-no-snapshot.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-smoke-replay-no-snapshot.png).

---

## 14. Remaining Known Limitations

1. Live broker CSV/MT4/MT5/cTrader statement files and live Telegram/broker network webhooks were tested via deterministic unit/integration suites and isolated API/DB tests rather than third-party live brokerage accounts.
2. Live external FX market feed is not connected; cross-currency conversions without an explicit user-supplied conversion rate remain explicitly labeled as static benchmark FX estimates (`Level 5`).

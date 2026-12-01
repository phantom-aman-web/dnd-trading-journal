# AlphaPips — Trade Outcome Selection, Synchronous Save Experience & Checklist Scoring Review

**Date:** 2026-12-01
**Environment:** Isolated PostgreSQL 17 (`127.0.0.1:5432/alphapips_test` via `.env.test`; `.env` and `src/lib/test-db-guard.ts` untouched)

---

## 1. Executive Summary

Three targeted product improvements and bug fixes were implemented, verified with unit/integration/oracle tests, and verified interactively in Google Chrome (Desktop `1440×900` plus mobile viewports `390×844` and `360×800`) against the isolated `alphapips_test` database:

1. **Explicit Trade Outcome Selection (`Win`, `Loss`, `Breakeven`, `Partial`, `Pending`):** Separated trade lifecycle (`open`, `partial`, `closed`, `planned`, `cancelled`, `draft`) from qualitative outcome selection across Quick Entry, Advanced Wizard, Edit Trade, `CloseTradeModal`, `POST/PATCH /api/trades`, `GET /api/trades`, Trades Log, Trade Detail, and CSV/JSON exports without fabricating P&L or overriding unverified-economics boundaries.
2. **Reliable Save & Cross-View Cache Synchronization:** Eliminated the premature navigation/draft-wipe race in `TradeFormView`, added duplicate-submission locking with `X-Idempotency-Key` support, awaited server confirmation before clearing drafts or navigating, returned full enriched trade relations from `POST /api/trades` and `PATCH /api/trades/[id]`, prevented `TradeDetailView` from replacing cached trade records on background refetch errors or missing-trade states, and synchronized Trades Log, Dashboard (`["dashboard-recent-trades"]` with `keepPreviousData`), Trade Detail, Accounts, Strategies, Analytics, Calendar, and Prop Challenges.
3. **Canonical Required Rules vs Additional Confluence Scoring & Grading:** Replaced equal-weight dilution with a two-tier canonical model in `src/lib/checklist-evaluation.ts` and `src/lib/checklist-adherence.ts`, updated `PlaybooksView`, `EditStrategyVersionModal`, `StrategyDetailView`, `TradeFormView`, `TradeDetailView`, `/api/strategies/[id]`, `/api/analytics`, `AnalyticsView`, and `/api/exports` so Required Rules govern core adherence (`100%` when all required rules pass, regardless of optional confluences) and Additional Confluences act solely as secondary bonus score once all required rules are satisfied.

---

## 2. Explicit Trade Outcome Selection & Lifecycle Boundaries

- **Domain Module:** [trade-outcome.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/trade-outcome.ts)
  - Exports `TradeOutcomeSelection` (`"pending" | "win" | "loss" | "breakeven" | "partial"`), `normalizeOutcomeSelection`, `inferOutcomeFromPnlCents`, `checkOutcomeConflict`, `resolveTradeStatusAndOutcome`, `formatOutcomeLabel`, `parseStoredOutcomeSelection`, and `getTradeDisplayLifecycleAndOutcome`.
  - Records user outcome selection in `Trade.setupJson._outcomeSelection` while keeping `Trade.status` compatible with historical queries, `normalizeTradeOutcome`, and `derivePersistedTradeStatus`.
- **Conflict & Integrity Enforcement:**
  - Open, Planned, and Draft trades must remain `Pending`.
  - Partially exited trades use `Partial` outcome and preserve remaining open exposure semantics.
  - Closed trades disallow contradictory qualitative selections when authoritative account-currency P&L exists (`Win` vs negative net P&L, `Loss` vs positive net P&L, etc.).
  - Trades with unverified instrument economics or unavailable FX conversion retain `status: "closed"` without fabricating dollar/R figures while preserving qualitative outcome selection and surfacing a clear warning.
- **UI & API Surfaces Updated:**
  - [trade-outcome-selector.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/trade-outcome-selector.tsx)
  - [trade-form-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-form-view.tsx)
  - [close-trade-modal.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/trade/close-trade-modal.tsx)
  - [trades-log-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trades-log-view.tsx) (added `Partial` and `Pending` outcome filters and distinct Lifecycle + Outcome badges with mobile `360px` wrap fix)
  - [trade-detail-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-detail-view.tsx)
  - [route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/trades/route.ts), [route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/trades/%5Bid%5D/route.ts), [route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/exports/route.ts)

---

## 3. Instant Save Experience & Synchronous Multi-View Updates

- **Root Cause Fixed:** `TradeFormView.submit()` previously toasted `"Trade saved."`, deleted localStorage drafts, reset `saving`, and navigated away before awaiting `POST /api/trades`, leaving sparse caches (`["dashboard-recent-trades"]` and `["trade", id]` unseeded) and wiping user input on server failures.
- **Corrections Applied:**
  - Added synchronous `submitLockRef` + `saving` disabled button states (`"Saving..."`) + `X-Idempotency-Key` header support (`idempotencyKeyRef`).
  - Awaited authoritative `POST / PATCH` completion before clearing drafts or calling `navigate(...)`.
  - On failure, restored previous query caches, preserved form inputs and local draft, cleared lock state, and rendered an inline error alert with a `Retry Save` button visible across all Quick Entry and Advanced Wizard steps.
  - Enriched `POST /api/trades` and `PATCH /api/trades/[id]` responses with full relations (`executions`, `targets`, `account`, `instrument`, `strategy`, `strategyVersion`, `checklistVersion`, `checklistEvaluations`, signed `media` URLs) and seeded `["trade", persistedId]` plus reconciled `tempId` across `["trades"]`, `["trades-log"]`, and `["dashboard-recent-trades"]`.
  - Updated `DashboardView` with `placeholderData: keepPreviousData` and updated `TradeDetailView` with `isTempId` awareness, `!trade && (isError || !isLoading)` guard so background refetches never hide valid cached trade data, and a graceful Retry/Back fallback state.

---

## 4. Required Rules vs Additional Confluence Checklist Scoring

- **Canonical Evaluation Model ([checklist-evaluation.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/checklist-evaluation.ts)):**
  - `resolveThresholds(null)` now falls back to `DEFAULT_GRADING_THRESHOLDS` (`A+: 0.90, A: 0.75, B: 0.60, C: 0.40`).
  - When both Required Rules (`required: true`) and Additional Confluences (`required: false`) exist, `DEFAULT_CONFLUENCE_WEIGHT = 0.22` separates mandatory execution compliance (`0.78` weight budget) from optional confluence bonus (`0.22` weight budget):
    - `4/4 Required + 0/2 Confluence` → `100%` Required Adherence, `0%` Confluence, score `0.78`, Grade **`A`**.
    - `4/4 Required + 1/2 Confluence` → `100%` Required Adherence, `50%` Confluence, score `0.89`, Grade **`A`**.
    - `4/4 Required + 2/2 Confluence` → `100%` Required Adherence, `100%` Confluence, score `1.00`, Grade **`A+`**.
    - Missing any Required rule (e.g., `3/4 Required + 2/2 Confluence`) locks the confluence bonus (`confluenceBonusApplied = 0`, `75%` Required Adherence) and caps grade at **`C`** (`"Invalid"` below C threshold).
- **Consolidated Consumers:**
  - [checklist-adherence.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/checklist-adherence.ts) delegates trade adherence/confluence scoring to `evaluateChecklist` and prioritizes immutable snapshotted items in `rawAnswersJson`.
  - Removed naive local `(checked / total)` math in `TradeFormView` and naive `followedPlan` adherence fallback in [route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/strategies/%5Bid%5D/route.ts).
  - Updated [route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/analytics/route.ts) (`process-matrix` & `behavioral` dimensions via shared `buildBehaviorRows`) and [analytics-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/analytics-view.tsx) to track and display `Required Adherence` and `Additional Confluence` independently.
  - Updated [playbooks-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/playbooks-view.tsx), [edit-strategy-version-modal.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/strategies/edit-strategy-version-modal.tsx), [strategy-detail-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/strategies/strategy-detail-view.tsx), [trade-form-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-form-view.tsx), and [trade-detail-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-detail-view.tsx) to label every item explicitly as `Required` / `Required Rule` vs `Additional Confluence`.

---

## 5. Verification Results (Latest Runs After Final Edit)

| Check | Command | Observed Result |
|---|---|---|
| TypeScript | `bun x tsc --noEmit` | Exit `0`, zero type errors |
| ESLint | `bun run lint` | Exit `0`, `0` errors (`4` pre-existing warnings) |
| Diff hygiene & safety guards | `git diff --check`; `.env` & `test-db-guard.ts` | Exit `0`; `.env` (`1352` bytes) and `test-db-guard.ts` unchanged |
| Automated Test Suite | `bun --env-file=.env.test run scripts/run-all-tests.ts --all` | **`58 / 58` suites**, **`524 / 524` tests**, **`3,280` assertions passed** (`0` failures, `0` skipped) |
| Chrome Desktop & Mobile QA | Puppeteer against `http://127.0.0.1:3100` (`alphapips_test`) | **All 24 automated browser assertions passed** (`1440×900` Desktop, `390×844` & `360×800` Mobile), `0` page errors, `0` unexpected console/5xx errors; screenshots saved in `docs/quality/financial-analytics-evidence/` |
| Production Build | `bun --env-file=.env.test run next build` | Exit `0`, compiled in `10.7s`, TypeScript in `20.4s`, `43/43` pages generated cleanly |

### Chrome Visual Evidence (`docs/quality/financial-analytics-evidence/`)
- `01-trades-log-outcomes.png` — Historical trades showing distinct Lifecycle & Outcome badges
- `02-strategy-rules-labels.png` — Playbook dialog showing `Required` vs `Additional Confluence` rules
- `03-checklist-4req-0conf.png` — `4/4 Required + 0/2 Confluence` → `100%` Required Adherence, `0%` Confluence, Grade `A`
- `04-checklist-4req-2conf.png` — `4/4 Required + 2/2 Confluence` → `100%` Required Adherence, `100%` Confluence, Grade `A+`
- `05-checklist-3req-2conf-capped.png` — `3/4 Required + 2/2 Confluence` → `75%` Required Adherence, Confluence locked, Grade `C`
- `06-save-failure-rollback.png` — Simulated API failure showing rollback, preserved inputs, and `Retry Save`
- `07-instant-trade-detail.png` — Immediate navigation to Trade Detail without refresh showing `Setup` & checklist snapshot
- `08-dashboard-auto-sync.png` — Auto-synchronized Dashboard Recent Trades
- `09-close-modal-outcome.png` — `CloseTradeModal` explicit outcome selector synced with realized P&L
- `10-analytics-checklist-adherence.png` — Analytics `Checklist Adherence` separating Required Adherence (`100%`) and Additional Confluence (`0%`)
- `11-mobile-390-form.png` — Mobile `390×844` Quick Entry `TradeOutcomeSelector`
- `12-mobile-360-log.png` — Mobile `360×800` Trades Log cards with clean Lifecycle + Outcome badge wrapping and zero P&L clipping

---

## 6. Follow-Up Fix: Loss Outcome Conflict Root Cause & Provenance Boundary

### Root Causes Identified
1. **Exit Price Coupled to `plannedTargetPrice` & `followedPlan: true` ([trade-form-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-form-view.tsx)):**
   - `form.followedPlan` defaulted to `true`, causing `submit()` to send `form.plannedTargetPrice` instead of `form.actualExitPrice` (`form.followedPlan ? form.plannedTargetPrice : (form.actualExitPrice || form.plannedTargetPrice)`), even when the trader entered an explicit stop-out exit price.
   - Quick Entry's `Exit Price` input fell back to `form.plannedTargetPrice` and overwrote `plannedTargetPrice` on edit; `quickMetrics` did the same fallback, causing a stopped-out Loss trade with a winning Take-Profit level set above entry to compute a phantom Win (`+netPnlCents`) and trigger: `Selected outcome (Loss) conflicts with realized net P&L (Win). Metrics always follow authoritative realized P&L.`
   - Advanced Mode Step 3 similarly locked `Exit Price (= Planned Target)` whenever `followedPlan === true` and overwrote `actualExitPrice` whenever `Planned Target` changed.
2. **Estimated/Benchmark FX Boundary & Discrepancy Handling ([trade-outcome.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/trade-outcome.ts), [route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/trades/route.ts), [route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/trades/%5Bid%5D/route.ts)):**
   - Estimated previews (`previewStatus === "estimated"` / non-authoritative benchmark FX conversion without a live broker feed or explicit user conversion rate) were treated identically to finalized authoritative realized P&L in hard outcome conflict checks.
   - Genuine discrepancies lacked a transparent calculated-P&L display with an explicit user discrepancy-confirmation option (`confirmOutcomeDiscrepancy`).

### Implemented Corrections
- Decoupled `actualExitPrice` from `plannedTargetPrice` across `quickMetrics`, `effTarget`, `submit()`, Quick Entry (`Exit Price *` with 1-click `At SL` / `At BE` / `At TP` helper pills), and Advanced Step 3 (`Plan Adherence & Exit`), and allowed saving closed/partial losses when Entry, Stop-Loss, and Exit Price are set without requiring Take-Profit.
- Added optional `Commission ($)`, `Swap ($)`, and `Fees ($)` inputs to Quick Entry so transaction costs flow into both `quickMetrics` and `POST /api/trades`.
- Enforced strict authoritative vs estimated/unverified separation in `checkOutcomeConflict` and `resolveTradeStatusAndOutcome`:
  - `isEstimated: true` (estimated preview / benchmark FX without live feed) and `economicsTrusted: false` (unverified/unresolved instrument economics) never hard-block outcome selection and never fabricate dollar P&L; non-blocking warnings are shown instead.
  - Genuine finalized P&L discrepancies display the exact calculated figure (`+$1000.00 / Win`) and support explicit `confirmOutcomeDiscrepancy` persistence in `_outcomeSelection` without silently altering `netPnlCents`, `actualR`, or account balances.
- Expanded [trade-outcome.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/trade-outcome.test.ts) with 12 comprehensive regression cases (Cases 1–12).

### Latest Verification Runs
| Check | Command | Observed Result |
|---|---|---|
| TypeScript | `bun x tsc --noEmit` | Exit `0`, zero type errors |
| ESLint | `bun run lint` | Exit `0`, `0` errors (`4` pre-existing warnings) |
| Diff hygiene | `git diff --check` | Exit `0` |
| Automated Test Suite | `bun --env-file=.env.test run scripts/run-all-tests.ts --all` | **`58 / 58` suites**, **`536 / 536` tests**, **`3,346` assertions passed** (`0` failures, `0` skipped) |
| Production Build | `bun --env-file=.env.test run next build` | Exit `0`, compiled in `13.2s`, TypeScript in `29.8s`, `43/43` pages generated cleanly |
| Chrome Interactive QA | Puppeteer against `http://127.0.0.1:3100` (`alphapips_test`) | Verified Long Loss (`-$500.00` with TP set above entry), Short Loss (`-$1,000.00`), Unverified Loss (`netPnlCents = 0`, non-blocking), trusted discrepancy alert (`+$1000.00 / Win`) + confirmation checkbox, `page.reload()` persistence in Trades Log, and exact `-$1,500.00` account balance delta (`0` page/5xx errors; expected initial unauthenticated `401` probe on `/` before login) |

#### Additional Chrome Visual Evidence (`docs/quality/financial-analytics-evidence/`)
- `loss-01-quick-long-loss-preview.png` — Quick Entry `EURUSD` Long Closed `Loss` (`Entry 1.1000`, `TP 1.1200`, `Exit 1.0950`) showing `- $500.00` aligned preview
- `loss-03-trades-log-after-reload.png` — Trades Log after full browser reload persisting `EURUSD` (`- $500.00`), `XAUUSD` Short (`- $1,000.00`), and `CUSTOMUNV` (`Unverified` / `Loss`)
- `loss-04-unverified-loss-nonblocking.png` — Custom unverified instrument `Loss` selection allowed with explicit warning banner (no fabricated dollars)
- `loss-05-discrepancy-confirmation.png` — Trusted finalized Win (`+$1,000.00`) vs `Loss` discrepancy alert with explicit confirmation checkbox
- `loss-06-dashboard-analytics.png` — Dashboard overview reconciled after verified losses

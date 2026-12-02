# AlphaPips — Actual R-Multiple & Prop Challenge Historical Trade Reconciliation Review

**Date:** December 2, 2026  
**Database Scope:** Isolated local PostgreSQL (`127.0.0.1:5432/alphapips_test` with `ALPHAPIPS_ISOLATED_TEST_DB=true`), verified via `assertIsolatedTestDatabase(db)`. Zero contact with production or Supabase databases.

---

## 1. ISSUE 1 — Actual R-Multiple Investigation & Resolution

### 1.1 Diagnostic Results Across Existing Trades in `alphapips_test`

All `62` pre-existing trades across the two isolated accounts (`trust_qa_20261130@alphapips.local` and `pub_qa_20261130@alphapips.local`) were inspected via `assessTradeHistoricalRisk` and `getTradeFinancialDisplay`:

| State / Bucket | Count | Reason Initial-Risk Snapshot Missing / R Unavailable |
|---|---:|---|
| `needs_user_confirmation` (Case B: Planned SL present, no `_initialRiskSnapshot`) | 56 | Trade Detail **Actual Initial Risk** displayed `Unavailable` and **Trade Replay** displayed `R Unavailable` because `_initialRiskSnapshot` was `null`. While `actualR` was persisted via legacy `plannedRiskAmountCents` (`legacy_planned_qualified`), Planned Stop was never confirmed as the Actual Initial Protective Stop. |
| `unverified_locked` (`Primary USD`: `HK50QA`, `NVDAQA`) | 2 | Custom instruments carry `economicsStatus: "estimated_default"` / `isEstimatedOrUnresolved: true`; realized P&L and Actual R cannot be fabricated and remain `Unavailable`. |
| `not_closed` (`open` `NAS100` × 3) | 3 | Positions remain open (`exitTime: null`); Actual R is unavailable until closed. |
| `not_closed` (Partial exit remainder: `t_857796e84113437b850c3c89` `XAUUSD`) | 1 | Entry `0.49` vs exits `0.24 + 0.24 = 0.48` leaves `0.01` open exposure; domain lifecycle enforces `Partially Closed` with `R Unavailable` until final close. |

**Representative Trade Diagnostic Table (Observed from `alphapips_test`):**

| Trade | Outcome | Net P&L | Actual Entry | Actual Initial Stop | Planned Stop | Initial Qty | Risk Snapshot | R Availability | Reason |
|---|---|---:|---:|---:|---:|---:|---|---|---|
| `cmx2w2v35000ewh2sa6m39271` (`HK50QA`) | `closed` | `Unavailable` (`$0` unverified) | `20000` | `null` | `19950` | `1` | Missing | `Unavailable` | Unverified custom instrument (`estimated_default`); cannot fabricate monetary P&L or R. |
| `cmx2w5cgb000kwh2s2trru2zp` (`NVDAQA`) | `closed` | `Unavailable` (`$0` unverified) | `140` | `null` | `135.00` | `1` | Missing | `Unavailable` | Unverified custom instrument (`estimated_default`); cannot fabricate monetary P&L or R. |
| `t_3109bde8a73d458d8b6c6a67` (`EURUSD`) | `breakeven` | `$0.00` | `1.0924` | `null` | `1.08951` | `1.73` | Missing | `0.00R` (`legacy_planned_qualified`); Replay & Initial Risk show `Unavailable` | Planned SL exists, Actual Initial Stop not confirmed into `_initialRiskSnapshot`. |
| `t_bee26d7eee8742bc971cb6b4` (`ES`) | `win` | `+$757.26` | `5445.77` | `null` | `5458.23` | `1` | Missing | `+2.25R` (`legacy_planned_qualified`); Replay & Initial Risk show `Unavailable` | Planned SL exists, Actual Initial Stop not confirmed into `_initialRiskSnapshot`. |
| `t_89af7f645a46404cb3d750fa` (`XAUUSD`) | `loss` | `-$469.28` | `2373.84` | `null` | `2368.17` | `0.75` | Missing | `-1.1R` (`legacy_planned_qualified`); Replay & Initial Risk show `Unavailable` | Planned SL exists, Actual Initial Stop not confirmed into `_initialRiskSnapshot`. |
| `t_857796e84113437b850c3c89` (`XAUUSD`) | `win` (partial `0.48/0.49`) | `+$507.87` | `2344.36` | `null` | `2338.62` | `0.49` | Missing | `R Unavailable` | Remaining `0.01` lot unexited; final Actual R awaits full closure. |
| `cmx4i4btp002dwhywb0nu6lpw` (`EURUSD`) | `win` | `+$1,000.00` | `1.1` | `null` | `1.0950` | `1` | Missing | `+2R` (`legacy_planned_qualified`); Replay & Initial Risk show `Unavailable` | Initial Protective Stop hidden/omitted on earlier entry form; snapshot never written. |
| `cmx4ik040006uwhywcom9hm3y` (`NAS100`) | `open` | Pending | `20000` | `null` | `19950` | `1` | Missing | `R Unavailable` | Position still open. |

### 1.2 Root Causes Fixed
1. **Trade Creation & Forms:** Quick Entry (Manual P&L) and Advanced Entry previously omitted/hid `Initial Protective Stop` whenever `followedPlan === true` or P&L was manual; both now expose `Initial Protective Stop` (`initialStopPrice` + `= Plan` helper), while preserving `Actual R` separation when omitted.
2. **UI Display & Masking (`getTradeFinancialDisplay`, `TradesLogView`, `DashboardView`, `TradeDetailView`, `TradeReplay`, `TradeTable`, `exports/route.ts`):**
   - Fixed mobile card truthiness bug (`formatR(null)` returned `"N/A"`) by gating strictly on `finDisplay.actualRAvailable`.
   - Added `actualRUnavailableReason`, `initialRiskSource`, and `isUserEnteredInitialRisk` provenance fields, plus Dashboard Recent Trades desktop/mobile `Actual R` column and consistent Privacy Mode masking.
3. **Safe Historical Repair & Explicit Correction Workflow (`src/lib/initial-risk-repair.ts`, `/api/trades/[id]/initial-risk`, `HistoricalRiskModal`):**
   - **Case A Safe Auto-Repair (`repairCaseAHistoricalSnapshots`):** Reconstructs missing `_initialRiskSnapshot` and `actualR` only when explicit actual stop metadata already exists alongside verified entry, executed quantity, and verified economics (`0` false positives across existing DB rows; planned-only stops were left untouched).
   - **Case B & C Interactive Correction Workflow (`HistoricalRiskModal` in Trade Detail, Trades Log, and Dashboard Recent Trades):**
     - Clicking **Set / Confirm Risk** in Trade Detail OR clicking **`R Unavailable · Set Risk`** directly inside `TradesLogView` or `DashboardView` Recent Trades opens `HistoricalRiskModal` in place to:
       1. Confirm `plannedStopPrice` was the actual initial protective stop (recalculating risk from actual entry and actual executed quantity via Decimal.js `ROUND_HALF_EVEN`),
       2. Enter an explicit historical actual initial protective stop price with live Decimal.js preview, or
       3. Enter a clearly labeled manual account-currency risk amount (`source: "user_entered"`) when price/stop metadata is absent.
   - **Preventive Controls on Entry & Close (`TradeFormView`, `CloseTradeModal`):** Added explicit amber inline warnings and one-click `Use Planned SL` / `Confirm Planned SL` actions whenever a trade is opened or closed without an initial protective stop snapshot (`CloseTradeModal` also sends `initialStopPrice` into `PATCH /api/trades/[id]`).
   - Never mutates existing execution fills, realized Net P&L, account balance, or already-locked snapshots.

---

## 2. ISSUE 2 — Prop Challenge Historical Reconciliation Root Cause & Resolution

### 2.1 Existing Challenge Diagnosis (`alphapips_test`)

| Field | Value Before Fix | Reconciled Value |
|---|---|---|
| Challenge ID & Name | `cmx2wuqfx000cwhd4z6u4s8kt` (`Apex Trader Funding PHASE1 Tracker`) | `cmx2wuqfx000cwhd4z6u4s8kt` |
| Linked Account | `cmx2wuqfr000awhd4gbmb0o7n` (`Apex 50K Trailing Combine #6006`) | Unchanged |
| Starting Balance | `$50,000.00` (`5,000,000` cents) | `$50,000.00` |
| Window / Firm Timezone / Cutoff | `startDate: 2026-10-08T09:13:54.272Z`, `America/New_York`, `17:00` | Preserved (not overwritten backward) |
| Account Trades / Eligible / Excluded | `60` total trades (`createdAt` Nov 30 & Dec 1) | `57` eligible closed trades, `3` excluded (`open_position` `NAS100`) |
| Stored DB High-Water Mark & `notes` | `trailingHighWaterMarkCents: 7035920` (`$70,359.20`), `notes: null`, `account.currentBalanceCents: 7085920` (`$70,859.20`) | `reconciledBalanceCents: 9235920` (`$92,359.20`), `netPnlCents: +4235920` (`+$42,359.20`), `highWaterMarkCents: 9235920` (`$92,359.20`), `28` trading days, `status: "passed"` |
| Idempotency Check (`Run 1` vs `Run 2`) | — | Identical (`balance: 9235920`, `hwm: 9235920`, `eventsCount: 2`, zero duplicate counting) |

### 2.2 Root Causes Fixed
1. **No Backward `startDate` Mutation:** Removed `earliestTrade` query overriding `challenge.startDate` in `GET /api/prop-challenges`, `GET /api/prop-challenges/[id]`, and `POST /api/prop-challenges`, and fixed `prop-lifecycle-engine.ts` ignoring Phase 1 `startDate` (`isFirstPhase ? 0 : ...`).
2. **Pre-Existing History Detection & Same-Day Start Handling (`PropChallengesSection`, `src/lib/prop-reconciliation.ts`):**
   - Create modal (`PropChallengesSection`) now automatically anchors `Challenge Start Date` to the linked account's earliest realized trade (`accountHistorySummary.earliestDateStr`) when historical trades already exist, with a clear `Start Fresh Today` / manual opt-out control.
   - Challenge cards (`PropChallengesSection`) replace misleading `"No trades executed yet"` alerts whenever `excludedBeforeStartCount > 0` or `excludedUnverifiedCount > 0` with explicit excluded-trade counts and one-click `Adjust Start Date` / `Inspect Reconciliation` actions.
   - Legacy Phase 1 challenges whose `startDate` defaulted mid-day to `createdAt` (`|startDate - createdAt| <= 2m`) are floored to calendar day start (`min(tzMidnight, utcMidnight)`) inside `computePropChallengeReconciliation` so earlier same-day trades reconcile properly.
3. **Chronological & Transactional Reconciliation (`src/lib/prop-reconciliation.ts`, `/api/prop-challenges/[id]/reconcile`):**
   - Ignores `Trade.createdAt` (evaluates realized exit execution timestamps via `expandTradeIntoRealizedEvents` across daily reset cycles).
   - Evaluates historical daily loss breaches, chronological static/trailing drawdown peaks, consistency limits, qualitative/unverified exclusions, and overlapping-challenge ambiguity on the same account.
   - Runs automatically on challenge create/edit and on trade create, edit, delete, archive/restore, CSV import confirmation, and broker sync, plus provides interactive `Recalculate from Trade History` preview and audit in `PropChallengeDetail`.
   - Synced live computed `account.currentBalanceCents` (`startingBalance + realized P&L`) on challenge GET endpoints so `Account Settings` never displays stale balance figures alongside reconciled challenge equity.

---

## 3. Additional Implemented Workflows Verified by Build & Automated Suites
- **Trade Timezone & Session Automation (`src/lib/trading-session.ts`, `src/lib/use-app-timezone.ts`, forms/modals/tables/APIs):** Single IANA timezone source of truth (`UserSettings`), explicit offset label (`Trade Time — <IANA> (<Abbr>, <UTC±HH:MM>)`), DST spring-forward/fall-back handling (including wide multi-offset probe for all timezones), canonical UTC persistence, and market-aware session auto-detection (`Manual override` + `Reset to Auto`).
- **Evidence Modal (`src/components/trade/add-evidence-modal.tsx`, `POST /api/media`):** In-place modal replacing `Add Media` navigation to `tradeNew`, supporting file selection, drag/drop, `Ctrl+V`/`Cmd+V` clipboard image paste, preview & removal, XHR progress, caption/stage/timeframe metadata, and non-destructive appending.

---

## 4. Automated Verification Results

| Check | Scope & Command | Outcome |
|---|---|---|
| TypeScript Check | `bun x tsc --noEmit` | **Passed** (`0` errors) |
| ESLint Check | `bun run lint` | **Passed** (`0` errors; 4 pre-existing unrelated warnings) |
| Full Regression Suite | `bun --env-file=.env.test run scripts/run-all-tests.ts --all` | **Passed** (`62/62` suites, `570/570` tests, `0` failures, `3,594` expects) |
| Issue 1 R-Multiple Tests | [initial-risk-repair.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/initial-risk-repair.test.ts), [trade-outcome.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/trade-outcome.test.ts) | **Passed** (`6` + `25` tests) |
| Issue 2 Prop Reconciliation Tests | [prop-reconciliation.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-reconciliation.test.ts), `prop-firm-engine.test.ts`, `prop-lifecycle.test.ts`, `prop-phase-isolation.test.ts` | **Passed** (`9` + `10` + `27` + `6` tests) |
| Timezone & Evidence Tests | [trading-session.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/trading-session.test.ts), [evidence-modal.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/evidence-modal.test.ts) | **Passed** (`8` + `3` tests) |
| Production Build | `bun --env-file=.env.test run build` (`local-next-test/`) | **Passed** (43/43 static pages + all dynamic API routes compiled) |
| Live Server HTTP E2E | `GET /`, `/api/auth?mode=signup`, `/api/trades`, `GET/POST /api/trades/[id]/initial-risk`, `/api/prop-challenges`, `POST /api/prop-challenges/[id]/reconcile` against `http://127.0.0.1:3100` | **Passed** (root 200; Case B trade repaired from `null` to `-0.8R`; mid-day same-day Prop Challenge reconciled `-$8.00` prior trade -> `$9,992.00`, `1` trade, idempotent across double reconcile) |

---

## 5. Remaining Limitations & Blocked Checks
- **Live Google Chrome Browser Verification:** An isolated production server is running at `http://127.0.0.1:3100` (`alphapips_test`), with isolated QA user `qa-chrome@alphapips-test.internal` and reconciled challenge `cmx2wuqfx000cwhd4z6u4s8kt` verified at the DB/engine level. Interactive Chrome browser checks (`chrome_devtools` MCP across `1440×900`, `390×844`, `360×800`) could not attach because `DevToolsActivePort` is not active (`chrome://inspect/#remote-debugging` needs to be enabled in Google Chrome by the user). Consequently, browser screenshots and live DOM interactions remain unexecuted until Chrome remote debugging is enabled.

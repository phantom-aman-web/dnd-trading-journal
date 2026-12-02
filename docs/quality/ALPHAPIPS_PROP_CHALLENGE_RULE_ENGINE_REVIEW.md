# AlphaPips — Prop Firm Challenge Rulebook, Compliance, Monitoring & Payout Engine Review

**Date:** December 2, 2026  
**Isolated Test Database:** `127.0.0.1:5432/alphapips_test` (`ALPHAPIPS_ISOLATED_TEST_DB=true`), verified via `assertIsolatedTestDatabase(db)`. Zero production or Supabase mutations performed.

---

## 1. Architecture & Components Delivered

### 1.1 Prisma Schema Additions (`prisma/schema.prisma`)
Preserved all existing `PropChallenge`, `Trade`, and `TradingAccount` data cleanly and added normalized, user-owned models (also registered in [user-data-deletion.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/user-data-deletion.ts)):
- **`PropRulebookTemplate`**: User-owned, editable starter & custom firm program templates (`Maven 2-Step OMO ($5,000 Example)`, `Neo Nova 1-Step Challenge`, plus user duplicates and custom rulebooks).
- **`PropChallengeRulebookVersion`**: Versioned rulebook snapshots bound to a challenge (`versionNumber`, phases, typed rule specs, payout config, add-ons, unresolved items, source notes, change reason). Edits to active challenges create a new version (`v2`, `v3`, ...) while preserving prior versions.
- **`PropRuleEvent`**: Deduplicated (`@@unique([challengeId, dedupKey])`), auditable compliance/warning/penalty timeline supporting permanent triggers (`isPermanent: true`, `isReversible: false`) such as M2 Account Saver triggers.
- **`PropChallengePayout`**: First-class payout ledger tracking `payoutNumber`, `cycleNumber`, `requestedGrossCents`, `appliedSplitPct`, `firmShareCents`, `traderShareCents`, `payoutCapCents`, `rollingCapAppliedCents`, and workflow states (`requested`, `approved`, `rejected`, `paid`).
- **`PropComplianceAttestation`**: Manual compliance log for prohibited practices & off-platform conduct (`compliant_user_confirmed`, `warning`, `potential_violation`, `violation_confirmed`, `requires_confirmation`, `unverifiable`).
- **`AccountEquitySnapshot`**: Verified intraday equity & simultaneous open-volume telemetry (`balanceCents`, `equityCents`, `openVolumeLots`, `openPositionsCount`, `source`).
- **`Trade.tradeIdeaId` & `Trade.stopPlacedAt`**: Optional explicit idea-grouping key and timestamped stop-loss placement time for verifying idea-level risk caps and stop-placement deadlines without guessing.

### 1.2 Core Rulebook Modules & APIs
- [src/lib/prop-rules/types.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-rules/types.ts): Typed rule definitions across all 13 rule categories, 7 enforcement consequences, 7 evaluation states (`satisfied`, `at_risk`, `breached`, `not_yet_satisfied`, `pending_verification`, `unverifiable`, `not_applicable`), and explicit data-source attribution.
- [src/lib/prop-rules/templates.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-rules/templates.ts): Editable `Maven 2-Step OMO` and `Neo Nova 1-Step` starter templates, strict tier matcher (no invented intermediate tiers), add-on resolver (`dd_10pct`, `split_90pct`), and guided candidate extraction (`extractCandidateRulesFromText`).
- [src/lib/prop-rules/evaluator.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-rules/evaluator.ts): Deterministic central evaluator computing targets, daily loss, static/trailing/locked drawdown, profitable-day qualification history, business/calendar deadlines, execution duration (`void_trade` vs `exclude_profitable_only`), single-attribution economic calendar news windows/caps, risk per idea, stop-loss placement deadline, simultaneous open volume, asset-class leverage, inactivity, Account Saver triggers, and payout calculators.
- [src/lib/prop-rules/service.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-rules/service.ts) & [src/lib/prop-reconciliation.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-reconciliation.ts): Legacy challenge fallback support, transactional rulebook versioning, idempotent `PropRuleEvent` synchronization on reconciliation.
- APIs:
  - [api/prop-challenges/templates/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/prop-challenges/templates/route.ts): `GET`, `POST` (create / `duplicate` / `extract_text`), `PATCH`, `DELETE`.
  - [api/prop-challenges/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/prop-challenges/route.ts) & [api/prop-challenges/[id]/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/prop-challenges/[id]/route.ts): Guided rulebook instantiation, strict unresolved/tier validation, `update_rulebook` (versioning), `attest_compliance`, `record_equity_snapshot`, `request_payout`, and `update_payout_status`.
- UI:
  - [PropRulebookWizardDialog](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/accounts/prop-rulebook-wizard-dialog.tsx): 3-step guided setup wizard with template selection/duplication, guided text extraction, account tier & add-on resolution, ambiguity review, and historical start-date anchoring.
  - [PropRulesCompliancePanel](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/accounts/prop-rules-compliance-panel.tsx) inside [PropChallengeDetail](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/accounts/prop-challenge-detail.tsx): Complete Rules & Compliance rulebook view grouped by category with expandable formulas, provenance badges, Qualifying Profitable Days table, Versioned Rulebook Editor (`v1 -> v2`), Equity Snapshot recorder, Manual Attestation logger, Payout Cap / Rolling 30-Day Cap dashboard, and permanent Event Timeline.

---

## 2. Rule Evaluation Honesty & Data Dependencies

| Rule Family | Formula / Behavior | Required Data Sources | Behavior When Data Is Missing |
|---|---|---|---|
| **Evaluation Targets** | `Eligible Profit = Raw Realized Net P&L - Disqualified/Voided/Excess News Profit >= Target`; requires both target & qualifying days (`Requires firm approval` noted) | `verified_realized_pnl`, `trade_executions` | Excludes qualitative/unverified P&L automatically |
| **Daily Loss** | Supports `initial_balance`, `start_of_day_balance`, `start_of_day_equity`, `higher_of_balance_or_equity` (Maven), `lower_of_balance_or_equity`; resets at configured UTC/firm time (`00:00 UTC`) | `verified_realized_pnl`, `balance_snapshots`, `equity_snapshots` | Reports `Pending verification` if equity-based & `AccountEquitySnapshot` is absent (unless closed trades already prove breach) |
| **Overall Drawdown** | Static (`Initial - Limit`) or Trailing (`HWM - Limit`) using balance or equity; supports permanent floor lock at Initial Balance once gains hit lock threshold (Neo Nova) | `verified_realized_pnl`, `equity_snapshots`, `open_positions` | Reports `Unverifiable` for equity trailing without verified equity snapshots (never fabricates floating peaks) |
| **Profitable Trading Days** | Counts distinct cycles where `Eligible Day P&L >= Configured Day Threshold` (`0.5%` / `$25` on `$5k`); voided/excluded profits do not qualify | `verified_realized_pnl`, `trade_executions` | Fully computed from closed realized ledger |
| **Combined Time & Inactivity** | Shared evaluation deadline across Phase 1 & Phase 2 (Maven 180 calendar days); inactivity checks days since last qualifying trade | `trade_records` | Computed from challenge start & trade timestamps |
| **Min Holding Time** | First entry fill to final full exit `< threshold` (`150s` `void_trade` for Maven vs `120s` `exclude_profitable_only` for Neo Nova) | `trade_executions`, `trade_records` | Skipped only if entry/exit timestamps absent |
| **News Windows & Caps** | Matches confirmed `EconomicCalendarEvent` currencies & impact within `[event - before, event + after]`; attributes overlapping events once deterministically | `economic_calendar`, `trade_executions` | Marks `Pending verification` when zero confirmed calendar events cover the period |
| **Risk Per Trade Idea** | Sums verified `_initialRiskSnapshot` across trades sharing `tradeIdeaId <= 3%` | `trade_records`, `instrument_specs` | Marks `Unverifiable` if any idea trade lacks an initial risk snapshot |
| **Stop-Loss Deadline** | `stopPlacedAt - firstEntryTime <= 120s` | `trade_records`, `broker_sync` | Marks `Unverifiable` whenever `stopPlacedAt` history is missing |
| **Max Open Volume (40 Lots)** | Checks simultaneous open trade lots + `AccountEquitySnapshot.openVolumeLots` | `open_positions`, `equity_snapshots` | Marks `Unverifiable` from historical closed trades alone |
| **Tiered Asset-Class Leverage** | `Notional Exposure / Account Equity <= Asset Class Cap` (`1:50` Major/Minor, `1:20` Exotic, `1:15` Indices, `1:10` Metals, `1:1` Crypto/Equities; `100:1` Maven Gold) | `instrument_specs`, `trade_executions`, `equity_snapshots` | Marks `Unverifiable` when instrument specs or FX conversion are unverified |
| **M2 Account Saver** | 1st 2% trigger -> `50%` funded split + policy note; 2nd trigger -> permanent breach; requires explicit baseline & recovery config | `equity_snapshots`, `balance_snapshots`, `manual_confirmation` | Blocks silent activation (`needs_confirmation`) until baseline & recovery are chosen; explicitly states AlphaPips cannot close broker positions |
| **Payout Calculator** | `10 business days` (or calendar), `$20` min, qualifying days gate, #1 `6%` / #2 `8%` / #3+ uncapped phase caps, `$10,000` rolling 30-day trader cap, active split (`80%` / `90%` / `50%` penalty) | `payout_ledger`, `verified_realized_pnl` | Never marks payout complete until explicitly updated to `approved` / `paid` |
| **Prohibited Conduct** | Same-account hedging check on open trades + manual compliance log (`PropComplianceAttestation`) | `manual_confirmation`, `open_positions` | External rules (IP travel, third-party signals, account passing, external EAs/copy) remain `Pending verification` / `Unverifiable` unless attested |

---

## 3. Creating a Custom Rulebook
1. Open **Prop Challenges -> Rulebook Setup Wizard** (`+ Rulebook Setup Wizard`) or **Duplicate** an existing starter template (`Maven 2-Step OMO` or `Neo Nova 1-Step`) via `POST /api/prop-challenges/templates`.
2. Optionally paste raw rule terms into **Paste Custom Rulebook Text for Guided Extraction** to extract candidate percentages, holding times, splits, and lot caps for manual review.
3. Configure account size, add-ons, phase rules, and any ambiguous calculation parameters (e.g., Account Saver baseline & recovery).
4. Review the phase floor breakdown and unresolved checks on Step 3 before clicking **Activate Challenge Rulebook**.
5. To modify an active challenge later, use **Rules & Compliance -> Edit Rulebook (New Version)** (`v2+`), which preserves historical versions and immutable trigger events.

---

## 4. Verification & Limitations

### Automated & Live Server Verification
- **TypeScript (`bun x tsc --noEmit`):** Passed (`0` errors).
- **ESLint (`bun run lint`):** Passed (`0` errors; 4 pre-existing unrelated warnings).
- **Full Regression Suite (`bun --env-file=.env.test run scripts/run-all-tests.ts --all`):** Passed (`63/63` suites, `577/577` tests, `0` failures, `3,673` assertions), including [rulebook-engine.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-rules/rulebook-engine.test.ts) covering all Maven $5K and Neo Nova scenarios plus [user-data-deletion.test.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/user-data-deletion.test.ts) covering all 6 new Prisma models.
- **Production Build (`bun --env-file=.env.test run build` -> `local-next-test/`):** Passed (`44/44` static pages + dynamic routes including `/api/prop-challenges/templates` compiled cleanly).
- **Live HTTP E2E (`http://127.0.0.1:3100` against `alphapips_test`):** Passed (`templatesCount: 2`, strict `400` rejection of unsupported Neo Nova `$75K` tier & unresolved Maven M2 Account Saver activation, `<150s` fast-close trade voided `-5000` cents from eligible profit, attestation & equity snapshot recorded, rulebook versioned `v1 -> v2`, and double reconcile idempotent with `2` deduplicated rule events).

### Browser Verification & Limitations
- **Google Chrome Verification (`http://127.0.0.1:3100` against `alphapips_test`) — PASSED (Desktop `1440×900` & Mobile `390×844`):**
  - Registered isolated Chrome QA user (`chrome-rb-e2e@alphapips-test.internal`, cleaned up post-verification), created `Maven $5K E2E` (`$5,000`) & `Neo Nova $10K E2E` (`$10,000`), verified timezone settings, `R Unavailable · Set Risk` inline modal repair (`+5.00R`), and in-place Trade Detail Evidence Modal.
  - **Maven 2-Step OMO ($5,000 + 10% Static DD Add-on):** Confirmed `400` block when activating with unresolved M2 Account Saver parameters -> configured Reference & Recovery -> activated `Rulebook v1` -> confirmed `$4,500.00` static floor, `<150s` fast trade voided (`-$50.00` disqualified, `+$30.00` eligible across `1 / 4` qualifying days), verified Equity Snapshot (`Data Completeness 64% -> 79%`), Manual Compliance Attestation (`79% -> 86%`), Versioned Rulebook Edit (`v1 -> v2`), Rule Events Timeline, Payouts tab (`Payout #1`, `6% / $300.00` cap, `10 business days`, `$10,000.00` rolling 30d left), and reload persistence.
  - **Neo Nova 1-Step ($10,000 & Unsupported Tier Guard):** Confirmed `$75,000` shows explicit `"Unsupported Account Size Tier"` warning without guessing tiers; `$10,000` matched `$10K–$50K (4% Static Daily / 4% Trailing DD)`; verified `$10,450` then `$10,050` Equity Snapshots locked trailing floor permanently at **`LOCKED AT INITIAL` ($10,000.00, `$50.00` buffer)** and displayed `Floor Locked` badge on challenge card.
  - **Edge Cases Found & Fixed During Chrome QA:**
    1. Fixed `payoutQualifyingDaysCompleted` & `dayHistory.qualifies` in [evaluator.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-rules/evaluator.ts) requiring `tradeCount > 0` so snapshot-only days never increment Qualifying Days (`0 / 0` confirmed on Neo Nova after rebuild).
    2. Fixed `TradeFormView` Edit preserving `existing.exitTime` instead of resetting `exit` execution timestamp to `entryTime` (`40m` hold preserved across edit & `Hold violations: 1` unchanged on Maven Recalculate).
    3. Fixed [copy-standalone-assets.mjs](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/scripts/copy-standalone-assets.mjs) to honor `ALPHAPIPS_NEXT_DIST_DIR` (`local-next-test`) so Next.js standalone serves all CSS/JS chunks cleanly (`59 / 59` post-rebuild requests `200`, `0` console errors).
  - **Evidence & Recordings:** Desktop/mobile screenshots saved under `C:\Users\hp\.gemini\antigravity\brain\2e0082ff-3d42-458d-9cbf-498e6d417eb8\.system_generated\steps\` (`steps/427`, `430`, `472`, `504`, `543`, `563`, `573`, `583`, `594`, `600`, `614`, `686`) plus browser recordings (`recording_2.mp4`, `recording_3.mp4`).
- **Read-Only Broker Scope:** AlphaPips does not close broker orders on M2 Account Saver triggers without an authorized execution API; triggers record the firm policy action as requiring broker confirmation.
- **Equity Telemetry Dependency:** Equity-based intraday daily loss and equity-trailing HWM/locks honestly report `Pending verification` / `Unverifiable` whenever `AccountEquitySnapshot` / broker equity feeds are absent.

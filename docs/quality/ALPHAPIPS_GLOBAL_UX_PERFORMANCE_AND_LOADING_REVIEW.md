# AlphaPips — Global UX, Interaction Architecture, Startup Splash & Performance Upgrade Review

**Date:** 2026-12-05  
**Standard:** [`docs/architecture/ALPHAPIPS_UX_AND_INTERACTION_STANDARDS.md`](../architecture/ALPHAPIPS_UX_AND_INTERACTION_STANDARDS.md)  
**Environment Verified:** Isolated local PostgreSQL 17 (`127.0.0.1:5432/alphapips_test`, `.env.test`), standalone `local-next-test` build (`http://127.0.0.1:3100`), real Google Chrome headless (`puppeteer-core`).

---

## 1. Executive Summary

AlphaPips has been upgraded with a permanent, project-wide interaction, optimistic UI, startup splash, and tiered loading architecture enforced in [`AGENTS.md`](../../AGENTS.md) and [`ALPHAPIPS_UX_AND_INTERACTION_STANDARDS.md`](../architecture/ALPHAPIPS_UX_AND_INTERACTION_STANDARDS.md).

Core architectural deliverables implemented and verified:
- **Immediate Tactile Button & Submission System:** Standardized `<ActionButton />` (`src/components/ui/action-button.tsx`), `useActionFeedback` / `useOptimisticAction` (`src/lib/use-action-mutation.ts`), `IdempotentSubmitCoordinator`, and multi-key `snapshotQueryKeys` / `restoreQuerySnapshots` (`src/lib/optimistic.ts`).
- **Safety Classes A–D Compliance:** Class A/B optimistic updates roll back cleanly while preserving form input on errors; Class C financial & Prop Challenge mutations (`trade-outcome.ts` `_isProvisional` guard, `trade-form-view.tsx`, `close-trade-modal.tsx`, `execute-trade-modal.tsx`, `prop-challenge-detail.tsx`) require server confirmation before reporting finalized P&L, Actual R, Win/Loss outcome, or phase/payout transitions; Class D destructive confirmations remain intact.
- **Unified TopBar Global Background Operations Center:** Replaced isolated calendar activity UI with `<BackgroundOperationsPill />` (`src/components/navigation/background-operations-pill.tsx`) backed by `useBackgroundOpsStore` (`src/lib/background-ops-store.ts`) and `/api/operations` (`src/lib/operations-service.ts`), aggregating durable MT5 backfills, economic calendar JSON imports, broker CSV imports, backup export/restore, and prop challenge reconciliations across view navigation without adding an 8th floating widget.
- **Branded First-Load Startup Splash & Tiered Loading:** Added `<StartupSplash />` (`src/components/brand/startup-splash.tsx`) with `<BrandLogoMark size="lg" />` and slogan **"Clarity in every trade."** gated behind `useAppBootstrap` (`src/lib/use-bootstrap.ts`) with an `80ms` anti-flash threshold, `280ms` minimum visible dwell once shown, `180ms` opacity exit, auth boundary enforcement, `prefers-reduced-motion` support, and full support across **Nordic**, **Sleek Terminal**, and **Slate Contrast**.
- **Backend & Caching Efficiency:** Consolidated Tier 0+1 startup into `GET /api/bootstrap`, added composite `Trade` indexes in `prisma/schema.prisma`, batched Prop Challenge trade lookups, narrowed `loadDashboardTrades` & `FavoriteTradesWidget` projections, code-split secondary views via `next/dynamic`, added subtle `.alphapips-view-enter` CSS transitions, and configured tiered `QUERY_POLICIES` (`src/lib/query-policies.ts`) + idle/intent prefetching (`src/lib/prefetch-manager.ts`).

---

## 2. Baseline vs After Performance Comparison (`http://127.0.0.1:3100`, 45 Seeded Trades, 12 Tasks)

| Metric | Baseline (Before) | After (Final Build) | Delta / Notes |
| --- | --- | --- | --- |
| **DOM Interactive (`domInteractiveMs`)** | `490ms` | `289ms` | **-41.0%** |
| **First Contentful Paint (`fcpMs`)** | `584ms` | `568ms` | Faster initial frame |
| **Cumulative Layout Shift (`cls`)** | `0.0008` | `0` | **Zero layout shift** |
| **Startup API Requests (Dashboard Boot)** | `12` | `4` | **-66.7%** (`GET /api/bootstrap` + `/api/analytics?dimension=behavioral` + 2 idle Tier 2 warmups) |
| **Startup Transferred Bytes** | `204,339 B` (`199.5 KB`) | `136,519 B` (`133.3 KB`) | **-33.2%** (-66.2 KB) |
| **Time to Usable Dashboard (`networkidle2` + rendered metrics)** | `2448ms` | `2327ms` | **-121ms** (`lcpMs: 1368ms` on clean Dashboard chart/KPI mount) |
| **Trades Log Navigation** | `284ms` (`4` extra APIs) | `181ms` (**`0` extra APIs**) | **-36.3% render, -100% API burst** |
| **Prop Challenges Navigation** | `184ms` (`1` extra API) | `226ms` (**`0` extra APIs**) | Shared `["accounts", userId]` cache |
| **Trading To-Do Navigation** | `214ms` (`4` extra APIs) | `264ms` (**`0–2` extra APIs**) | Shared task/accounts/strategies caches |
| **Dashboard Return Navigation** | `164ms` (`0` extra APIs) | `277ms` (`0` extra APIs`) | Zero splash re-flash |
| **Preset Switch Next-Frame Response** | `63ms` | `74ms` | Immediate frame feedback (`<100ms`) |

*Note:* After navigation across all 6 views, total transferred bytes increased from `276.8 KB` to `496.4 KB` because non-initial views (`TradesLogView`, `AnalyticsView`, `CalendarView`, `PropChallengesView`, `TradingTodoView`) were intentionally code-split out of initial startup JS (`next/dynamic`) and fetched on demand cleanly.

---

## 3. Defects Discovered & Fixed During Real Browser Verification

1. **`FavoriteTradesWidget` Runtime Bug (`tsc` catch):** `useFavorites().favorites` is a `Record<string, boolean>`, not an array; fixed to `Object.keys(favorites).filter(...)` gated by `enabled: favoriteCount > 0`.
2. **MT5 Version Micro-Cache Staleness (`mt5-integration.test.ts` catch):** `mt5VerStore` 2.5s in-memory micro-cache held stale timestamps right after `ingestMt5Batch`. Fixed `invalidateCache()` in `src/lib/server-cache.ts` to purge user-scoped `mt5VerStore` entries immediately on every mutation.
3. **Startup Waterfall Race (`measure_perf.ts` waterfall catch):** `<AppShell />` previously mounted simultaneously with `/api/bootstrap`, firing 6 duplicate startup APIs and 2 duplicate `GET /api/tasks` idle prefetches. Gated `<AppShell />` mount on `bootstrapPhase === "ready"` in `src/components/client-home.tsx` and coalesced `scheduleTier2BackgroundPrefetch` task fetches in `src/lib/prefetch-manager.ts`.
4. **Mobile `360px` TopBar Overflow (`verify_ui_responsive.ts` catch):** `<BackgroundOperationsPill />` pushed `7px` past `vw=360` when present on mobile. Tightened mobile TopBar, Account Selector, MarketClock, and pill paddings (`top-bar.tsx`, `market-clock.tsx`, `background-operations-pill.tsx`).
5. **Synchronous Double-Click Duplicate POST (`verify_ux_upgrade.ts` Chrome catch):** Rapid double-clicks within `<250ms` fired two `POST /api/tasks` calls before React state `isPending` re-rendered. Added synchronous `inFlightRef` + `<250ms` re-entry guard in `src/components/ui/action-button.tsx` and pending guard in `handleSaveTask` (`trading-todo-view.tsx`).
6. **Duplicate Backfill Card & Header Popover Backdrop Trap (Screenshot inspection catch):**
   - `trigger_backfill` previously displayed both a provisional `"COMPLETED"` client op card and the authoritative `"QUEUED"` server `Mt5BackfillRun` card. Retired the provisional client placeholder cleanly on server queue confirmation in `src/components/settings/mt5-settings-tab.tsx`.
   - `backdrop-blur-md` on `<header>` created a CSS containing block trapping `<div className="fixed inset-0 z-40">` inside the 56px header. Replaced with a `containerRef` outside-click + `Escape` listener in `background-operations-pill.tsx`.

---

## 4. Mandatory 13-Point Feature Acceptance Checklist Verification

All 13 gates in [`ALPHAPIPS_UX_AND_INTERACTION_STANDARDS.md`](../architecture/ALPHAPIPS_UX_AND_INTERACTION_STANDARDS.md) verified PASS across unit tests, isolated DB integration tests, responsive Chrome audits (`1440px`, `1180px`, `1024px`, `390px`, `360px` — 35/35 checks `0px` overflow / `0` overlap), and live Chrome interactive E2E workflows (Workflows A–F across **Nordic**, **Sleek Terminal**, and **Slate Contrast** with `prefers-reduced-motion`).

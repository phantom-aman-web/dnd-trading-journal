# AlphaPips — Pre-Publication Chrome Browser QA & Verification Report

**Date:** November 30, 2026  
**Scope:** End-to-end Google Chrome browser verification across Desktop (`1440×900`) and Mobile (`390×844` and `360×800`), defect fixes, in-browser re-verification, and supporting TypeScript / ESLint / automated test / production build checks.  
**Database Environment:** Isolated Local PostgreSQL 17 (`127.0.0.1:5432/alphapips_test`) configured via `.env.test` (`ALPHAPIPS_ISOLATED_TEST_DB=true`), verified by `assertIsolatedTestDatabase(...)`. Shared Supabase project (`trgmcnjnggtuhwdwhhjc`) and `.env` (1,352 bytes, last modified `2026-11-18`) were never touched.

---

## 1. Test Environment & Dataset Identity

| Component | Verified Value |
|---|---|
| Local Server | `bun --env-file=.env.test run next dev -p 3100 -H 127.0.0.1` (`http://127.0.0.1:3100`) |
| Database Isolation | `127.0.0.1/alphapips_test` (`loopback host (127.0.0.1)`) |
| Test Account | `pub_qa_20261130@alphapips.local` |
| Synthetic Dataset (`POST /api/demo-data [200]`) | Account `Apex 50K Trailing Combine #6006` (`$50,000.00` starting -> `$70,359.20` current), `27` executed trades (`19W / 6L / 2BE`, Net P&L `+$20,359.20`), `4` strategies, `5` observations |
| Console & Network Integrity | Zero `pageerror` exceptions; zero post-auth `4xx`/`5xx` `/api/*` errors; zero post-auth console errors (only expected unauthenticated `GET /api/auth [401]` on initial landing mount before sign-in) |

---

## 2. Desktop (`1440×900`) Page & View Coverage

| Surface | Status | Key Verified Elements & Interactions | Evidence Screenshot(s) |
|---|---|---|---|
| Public Landing, Sign In, Sign Up, Terms, Privacy, Cookies | Passed | Hero CTA, feature sections, single-row 6-column `PublicFooter`, `CookieConsent` (`Analytics` switch preserves open modal until Save) | [qa2-desktop-landing-footer.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-desktop-landing-footer.png), [qa3-desktop-footer.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa3-desktop-footer.png) |
| TopBar, Themes & Privacy Mode | Passed | 3 themes (`Nordic`, `Sleek Terminal`, `Slate Contrast` label fixed), Privacy Mode masks Dashboard cards/comparison deltas + Recharts Y-axis ticks (`••••`) + Account dropdown balances, `All Accounts` shows `$70,359.20` | [qa4-desktop-privacy-masked.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa4-desktop-privacy-masked.png) |
| Dashboard (`dashboard`) | Passed | KPI cards, Equity Curve, Daily P&L, `Customize` button aria-label, date preset switching (`This Month`: `+$11,198.57` / `14` closed vs `All Time`: `+$20,359.20` / `27` closed matching `Accounts` and `Analytics`) | [qa2-desktop-dashboard-privacy.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-desktop-dashboard-privacy.png) |
| Trades Log (`tradesLog`) | Passed | `Executed Trades (27)`, `Observations`, `Favorites`; Multi-page pagination (`Next`: Page 1 -> Page 2 -> Page 3 of 3 without snap-back); `Symbol` column server-sort (`XAUUSD -> NQ` desc, `ES -> EURUSD` asc); Reset to `Date` | [qa2-desktop-trades-log-fixed.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-desktop-trades-log-fixed.png), [qa-reverify-desktop-symbol-sort.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-reverify-desktop-symbol-sort.png) |
| Trade Creation (`tradeNew`) & Lifecycle | Passed | Quick Entry disables `Save Trade` when empty; creates Open `EURUSD` (`POST /api/trades [200]`); persists across `page.reload()`; `CloseTradeModal` closes at `1.08800` (`+$150.00`, `+1.00R`) | [qa-reverify-desktop-trade-lifecycle.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-reverify-desktop-trade-lifecycle.png) |
| Trade Detail (`tradeDetail`) & `TradeReplay` | Passed | All 6 tabs (`Overview`, `Setup`, `Execution`, `Replay`, `Psychology`, `Evidence`); `TradeReplay` step controls; `Duplicate`, `Archive`, `Delete` actions verified (temporary test trade cleaned up back to `27` demo trades) | [qa-reverify-desktop-trade-replay.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-reverify-desktop-trade-replay.png) |
| Trading Calendar (`calendar`) | Passed | Month/Week/List views, Economic Calendar integration, clean desktop layout | [qa2-desktop-calendar.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-desktop-calendar.png) |
| Analytics Engine (`analytics`) | Passed | All 4 categories & all 12 tabs (`Overall Metrics`, `By Instrument`, `By Setup & Strategy`, `Report Builder`, `Equity & Drawdown`, `Time in Trade`, `Sessions & Weekdays`, `Process vs Outcome`, `Behavioral Analytics`, `Checklist Adherence`, `Rule Violations`, `Data Quality`); fixed `Metric Formulas` search bar (`462px` width); consistent `$20,359.20` Net P&L | [qa4-desktop-metric-formulas-fixed.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa4-desktop-metric-formulas-fixed.png), [qa-reverify-desktop-analytics-process.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-reverify-desktop-analytics-process.png) |
| Setups & Checklists (`setups`) | Passed | Strategy list + `StrategyDetail` (`Overview`, `Analytics`, `History`, `Dictionary` tabs) | [qa4-desktop-strategy-detail.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa4-desktop-strategy-detail.png) |
| Accounts (`accounts`) | Passed | Total Balance (`$70,359.20`), Total P&L (`$20,359.20`), `27` trades, account card & Performance Detail table | [qa2-desktop-accounts.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-desktop-accounts.png) |
| Prop Challenges (`propChallenges`) | Passed | Challenge summary + `PropChallengeDetail` all 8 tabs (`Overview`, `Rules & Compliance`, `Performance`, `Trade History`, `Phase History`, `Failures & Breaches`, `Payouts`, `Account Settings`) | [qa4-desktop-prop-detail.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa4-desktop-prop-detail.png) |
| Risk Calculator (`riskCalculator`) | Passed | Position-size calculation, trust classification presentation | [qa2-desktop-risk.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-desktop-risk.png) |
| Trading To-Do (`tradingTodo`) | Passed | Quick Add (`QA Quick Task Verify`), task persistence, Delete cleanup | [qa2-desktop-todo.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-desktop-todo.png) |
| Settings / Preferences (`settings`) | Passed | 5 desktop sections; fixed `Preferences Center` category pills (`flex-wrap`, `clipped: false`) | [qa3-desktop-settings-prefs-wrapped.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa3-desktop-settings-prefs-wrapped.png) |
| Archived Records (`archived`) | Passed | All 4 tabs (`Trades`, `Accounts`, `Setups`, `Observations`) + `Restore` verified | [qa3-desktop-archived.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa3-desktop-archived.png) |
| Backup & Restore (`backup`) | Passed | Fixed `POST /api/backups [200]` local fallback storage; `GET /api/exports?format=csv&type=trades [200]`; CSV `Broker Timezone` / `Target Account` non-overlapping (`noOverlap: true`) | [qa3-desktop-backup-csv-no-overlap.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa3-desktop-backup-csv-no-overlap.png) |
| Multi-Panel Workspace | Passed | Panel table scrolling contained cleanly (`overflow-x-hidden` on `.workspace-panel-scroll`) | [qa2-desktop-workspace-scroll.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa2-desktop-workspace-scroll.png) |

---

## 3. Mobile (`390×844` & `360×800`) Verification Matrix

| View | `390×844` Overflow / Clip | `360×800` Overflow / Clip | Interactive Verification Notes | Evidence |
|---|---|---|---|---|
| Landing & Sign In | `0` overflow / `0` clipped (`390`) | — | Mobile form login succeeded cleanly | [qa-mobile-390-landing.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-mobile-390-landing.png) |
| Dashboard | `docOverflow: false`, `mainOverflow: false`, `clipped: []` | `docOverflow: false`, `mainOverflow: false`, `clipped: []` | Verified after final layout edits | [qa-mobile-390-dashboard.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-mobile-390-dashboard.png), [qa-mobile-360-dashboard.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-mobile-360-dashboard.png) |
| Trades Log | `docOverflow: false`, `mainOverflow: false`, `clipped: []` | `docOverflow: false`, `mainOverflow: false`, `clipped: []` | Mobile card list & bottom nav `Trades` verified | [qa-mobile-390-trades.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-mobile-390-trades.png), [qa-reverify-mobile-360-floating-dock.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-reverify-mobile-360-floating-dock.png) |
| Trade Detail & Replay | `docOverflow: false`, `mainOverflow: false` | — | Card tap opens Trade Detail; `Replay` tab inspected on `390×844` | [qa-mobile-390-replay.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-mobile-390-replay.png) |
| Trade Form (`tradeNew`) | `docOverflow: false`, `mainOverflow: false` | `docOverflow: false`, `mainOverflow: false` | Interactive `Add` nav, `SHORT` & `EURUSD` pill toggle verified at `390×844` | [qa-mobile-390-trade-form.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-mobile-390-trade-form.png) |
| Calendar | `docOverflow: false`, `mainOverflow: false` | `docOverflow: false`, `mainOverflow: false` | Bottom nav `Calendar` + `Month` / `Week` / `List` tab switches verified at `360×800` | [qa-mobile-390-calendar.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-mobile-390-calendar.png) |
| Analytics Engine | `docOverflow: false`, `mainOverflow: false` | `docOverflow: false`, `mainOverflow: false` | Mobile `<Select>` dropdown switched `Overall Metrics` -> `Data Quality` cleanly at `390×844` | [qa-mobile-390-analytics.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-mobile-390-analytics.png), [qa-mobile-360-analytics.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-mobile-360-analytics.png) |
| Setups, Prop Challenges, Risk Calculator | `docOverflow: false`, `mainOverflow: false` | `docOverflow: false`, `mainOverflow: false` | Navigated via `MobileDrawer` | [qa-mobile-390-propChallenges.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-mobile-390-propChallenges.png), [qa-mobile-360-riskCalculator.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-mobile-360-riskCalculator.png) |
| **Accounts** (Fixed) | `docOverflow: false`, `mainOverflow: false`, `clipped: []` | `docOverflow: false`, `mainOverflow: false`, `clipped: []` | Fixed `grid-cols-1`, `min-w-0` on cards, `min-w-0 overflow-hidden` on `Performance Detail` | [qa-reverify-mobile-360-accounts.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-reverify-mobile-360-accounts.png) |
| **Trading To-Do** (Fixed) | `docOverflow: false`, `mainOverflow: false`, `clipped: []` | `docOverflow: false`, `mainOverflow: false`, `clipped: []` | Fixed filter controls (`flex-wrap`, responsive widths); zero horizontal overflow | [qa-reverify-mobile-360-tradingTodo.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-reverify-mobile-360-tradingTodo.png) |
| **Archived Records** (Fixed) | `docOverflow: false`, `mainOverflow: false`, `clipped: []` | `docOverflow: false`, `mainOverflow: false`, `clipped: []` | Fixed `<TabsList>` wrapping so all 4 archived tabs wrap inside container instead of overflowing right (`470px`/`651px` -> `0` clip) | [qa-reverify-mobile-360-archived.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-reverify-mobile-360-archived.png) |
| **Backup & Restore** (Fixed) | `docOverflow: false`, `mainOverflow: false`, `clipped: []` | `docOverflow: false`, `mainOverflow: false`, `clipped: []` | Fixed `Select Broker Import File (CSV / XLSX)` button wrapping (`max-w-full whitespace-normal h-auto`) | [qa-reverify-mobile-360-backup.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-reverify-mobile-360-backup.png) |
| Settings | `docOverflow: false`, `mainOverflow: false`, `clipped: []` | `docOverflow: false`, `mainOverflow: false`, `clipped: []` | Mobile category index + drills (`Profile`, `Trading Defaults`, `Preferences Center`, `Legal`, `Telegram`) + `Back to Settings` | [qa-mobile-390-settings-index.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-mobile-390-settings-index.png) |
| Floating Mini Widgets (`Focus Timer`) | `Active Mini Widgets` mobile dock opened (`task-3008`) | `modalOverflow: false`, `dockAfterEnable.overflow: false`, `runningState.overflow: false` | Opened via Command Palette (`Manage Floating Mini Widgets`), toggled `Toggle Focus Timer` on, selected `15m`, ran timer (`14:58`, `Pause`, `Resume`, `Stop`), reopened `Manage`, disabled switch cleanly | [qa-closure-mobile-360-focus-timer.png](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/docs/quality/financial-analytics-evidence/qa-closure-mobile-360-focus-timer.png) |

---

## 4. Defects Discovered, Fixed & Re-Verified

1. **`POST /api/backups` 500 + silent UI failure (`src/lib/storage.ts`, `src/app/api/backups/route.ts`, `src/components/views/backup-view.tsx`)**  
   - *Root Cause:* Cloud Supabase bucket `media` rejects `application/octet-stream` backups and isolated test mode (`ALPHAPIPS_ISOLATED_TEST_DB === "true"`) still attempted cloud upload; errors lacked UI toast feedback.  
   - *Fix & Re-Verify:* Added isolated local file fallback (`local-storage/`, `local:` prefix), JSON error handling, and error toast parsing. Re-verified in Chrome (`POST /api/backups [200]`, `GET /api/exports?format=csv&type=trades [200]`).
2. **Trades Log pagination snap-back & client sort overwrite (`src/components/views/trades-log-view.tsx`)**  
   - *Root Cause:* Page state reset during loading transitions (`totalPages` momentarily `1`), and client-side sort re-ordered rows by timestamp after server `Symbol` sort returned.  
   - *Fix & Re-Verify:* Added `keepPreviousData`, guarded page clamp effect (`!tradesLoading && !tradesFetching`), and preserved server order when `entryTab === "trades"`. Re-verified `Next` pagination (Page 1 -> 2 -> 3) and `Symbol` sorting (`XAUUSD` desc / `ES` asc).
3. **Dashboard & chart `PrivacyMask` gaps + aria label (`src/components/views/dashboard-view.tsx`, `src/components/charts/daily-pnl-chart.tsx`, `src/components/charts/equity-curve-chart.tsx`)**  
   - *Fix & Re-Verify:* Masked `vs prev`, `Avg Win`, `Avg Loss`, and Recharts Y-axis ticks & tooltips with `PrivacyMask` / `usePrivacyStore`, plus added `aria-label="Customize dashboard"`. Re-verified in Chrome (`qa4-desktop-privacy-masked.png`).
4. **`CookieConsent` Analytics switch auto-closed modal (`src/components/public/cookie-consent.tsx`)**  
   - *Fix & Re-Verify:* Stored toggle changes in `draftAnalytics` until `Save preferences`. Re-verified dialog stays open while toggling.
5. **TopBar theme naming, balance decimals & Footer grid (`src/components/top-bar.tsx`, `src/components/public/public-footer.tsx`, `src/components/workspace/multi-panel-workspace.tsx`)**  
   - *Fix & Re-Verify:* Renamed `Institutional` label to `Slate Contrast`, formatted `currentBalanceCents` with 2 decimals (`$70,359.20`), fixed footer `md:grid-cols-6`, and constrained `.workspace-panel-scroll` (`overflow-x-hidden`).
6. **Settings `Preferences Center` category pills clipped (`src/components/settings/preferences-center-tab.tsx`)**  
   - *Fix & Re-Verify:* Changed strip to `flex-wrap`. Re-verified `clipped: false`.
7. **Backup CSV `Broker Timezone` / `Target Account` overlap (`src/components/views/backup-view.tsx`)**  
   - *Fix & Re-Verify:* Added `min-w-0`, `w-full overflow-hidden [&>span]:truncate`. Re-verified `noOverlap: true`.
8. **Metric Formulas search input crushed (`src/components/analytics/metric-definitions-modal.tsx`)**  
   - *Fix & Re-Verify:* Stacked search input full-width above category pills. Re-verified width `462px`.
9. **Mobile `390×844` & `360×800` horizontal overflow on `Archived`, `Backup`, `Accounts`, and `Trading To-Do` (`src/components/views/archived-view.tsx`, `backup-view.tsx`, `accounts-view.tsx`, `trading-todo-view.tsx`)**  
   - *Fix & Re-Verify:* Wrapped `Archived` `<TabsList>`, allowed `Backup` CSV import button label to wrap (`max-w-full whitespace-normal h-auto`), enforced `grid-cols-1 min-w-0 overflow-hidden` in `Accounts`, and wrapped `Trading To-Do` filter row. Re-verified across all 7 tested pages at both `390×844` and `360×800` (`docOverflow: false`, `mainOverflow: false`, `clipped: []`).
10. **ESLint config ignoring isolated Next test artifacts (`eslint.config.mjs`)**  
    - *Fix & Re-Verify:* Added `"local-next-test/**"` and `"local-storage/**"` to `ignores` so `bun run lint` evaluates source files cleanly.

---

## 5. Supporting Automated Checks & Production Build (Run After Final Edit)

| Check Command | Result | Scope / Notes |
|---|---|---|
| `bun x tsc --noEmit` | **Passed** (`exit 0`) | Full TypeScript type-check |
| `bun run lint` | **Passed** (`0` errors, `4` warnings) | Source files across repository (`local-next-test/**` & `local-storage/**` ignored) |
| `bun --env-file=.env.test run scripts/run-all-tests.ts --all` | **Passed** (`57/57` suites, `508/508` tests, `3,187` expects) | Sequential offline + 9 DB-dependent suites against `127.0.0.1/alphapips_test`; includes `financial-oracle.test.ts` (`13 pass, 0 fail, 640 expect`) |
| `bun --env-file=.env.test run next build` | **Passed** (`exit 0`) | Next.js `16.3.5` (Turbopack); `43/43` static pages generated |

---

## 6. Remaining / Honest Untested Limitations

1. **Live external Telegram delivery & real webhook callbacks:** Intentionally excluded per QA safety boundaries so no real Telegram messages or external API side effects are triggered (covered offline by `telegram-integration.test.ts` and `webhook.test.ts`).
2. **Live broker OAuth flows & real brokerage sync credentials:** Intentionally excluded per QA safety boundaries (no live broker accounts connected; parser/sync logic covered by `import-and-sync.test.ts`).
3. **Browser native OS file-picker uploads in Chrome (Backup JSON Restore file upload, CSV/XLSX Broker Import file upload, Trade Evidence media upload):** `POST /api/backups [200]`, `GET /api/exports?format=csv&type=trades [200]`, and parsing/safety suites (`backup-safety.test.ts`, `broker-csv-mappings.test.ts`, `xlsx-importer.test.ts`) passed, while OS file-chooser dialogs were not driven via `uploadFile` in Chrome.
4. **Live SMTP email verification & simultaneous multi-user browser sessions:** Only a single isolated QA account (`pub_qa_20261130@alphapips.local`) was exercised interactively in Chrome (multi-user isolation and account deletion are verified programmatically by `multi-user-isolation.test.ts` and `user-data-deletion.test.ts`).

*Note on `<640px` Floating Widgets entry point:* TopBar's direct Floating Widgets button uses `hidden sm:inline-flex`, so viewports narrower than `640px` open the Floating Mini Widgets manager via TopBar Search / Command Palette (`Manage Floating Mini Widgets`) or the `Manage` button on the `Active Mini Widgets` dock.

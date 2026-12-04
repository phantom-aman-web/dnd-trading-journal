# AlphaPips — State Persistence, MT5 Trade Editing & Device/Account Management Review

**Date:** December 4, 2026  
**Scope:** Root-cause investigation of update/deployment visibility, URL + session state and scroll restoration, MT5 trade edit & source-ownership separation, 9-section MT5 Device / Account / Sync Preferences management, Python connector policy & revocation handling, and end-to-end verification.

---

## 1. Workstream 1: Environment & Deployment Visibility Diagnosis

Before modifying application code, the active environments were inspected directly to determine why recent UI copy reductions and MT5 live synchronization changes did not all appear consistently on the user's running site:

1. **Hosted Vercel Site (`https://dnd-trading-journal.vercel.app`):**
   - Inspecting the served client bundle (`/_next/static/chunks/28bl3rfdp3dd-.js`, `2,744,022` bytes) confirmed that commits **`5a1a89b`** (*cleaner AlphaPips v2.51*) and **`9ce521c`** (*added mt5 tracker*) **are deployed live**.
   - Commit **`0a14162`** (*updated synchronization*, December 4, `54` changed files, including continuous live sync, freshness diagnostics, and cache invalidation) **is NOT deployed live** on Vercel (`Terminal Poll` and `Ingestion ACK` telemetry labels were absent from the live bundle), nor are the uncommitted workspace changes from this upgrade.
2. **Local Development vs Stale Production Build (`.next`):**
   - Local `.next/` production artifacts were last built on **December 2, 2026** (prior to `0a14162` and this upgrade). Running `next start` against `.next` serves stale output until rebuilt.
   - Local `next dev` was running bound to IPv6 (`[::]:3000`, `PID 24660`), meaning `http://localhost:3000` responded while IPv4 `http://127.0.0.1:3000` refused connections.
3. **Preserving Previous Text-Reduction Work:**
   - All existing concise labels across Settings, Appearance/Themes, Typography, Trades Log, Setups & Checklists, Risk Calculator, and Archived Records were preserved, and new MT5 UI copy was written concisely using structured scannable cards rather than multi-sentence explanatory paragraphs.
4. **Deployment Action Required (Not Executed Automatically):**
   - No git commit, push, or Vercel deployment was triggered without authorization. To publish both `0a14162` and this upgrade: commit & push to the Vercel deployment branch, rebuild local `.next` before running `next start`, and close the running `AlphaPipsMT5Connector.exe` instance before running `connectors/alphapips-mt5/build_exe.ps1` to refresh `dist/AlphaPipsMT5Connector/`.

---

## 2. Workstream 2: Reliable App State & Scroll Restoration

### Root Causes Fixed
- Navigation previously stored view & transient query parameters only in memory/Zustand without syncing URL query parameters (`?v=...`) or binding state to the signed-in user ID.
- Hard reloads (`F5` / `Ctrl+R`) lost active sub-tabs, selected filters, search terms, sorting, pagination, entity IDs, and scroll positions, while signing out risked leaking prior user view/scroll keys.
- Transient modals/dialogs/confirmations needed strict exclusion from persistence so they never auto-reopen after refresh.

### Key Implementation Files
- [view-state.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/view-state.ts): Added user-scoped `sessionStorage` + URL query codecs (`buildNavUrlSearch`, `parseNavUrlSearch`, `buildScrollRouteKey`, `usePersistedViewState`, `useContainerScrollPersistence`, `setActiveViewUserScope`, `clearScopedSessionState`).
- [nav-store.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/nav-store.ts): Added URL query synchronization (`pushState`/`replaceState`), `applyPopState`, `hydrateFromUrl`, `bindUser`, `_hasHydrated` (with `queueMicrotask` TDZ-safe hydration flag), and route-scoped scroll tracking.
- [auth-store.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/auth-store.ts): Clears scoped `sessionStorage` view/scroll keys and resets active user scope on sign-out.
- [client-home.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/client-home.tsx) & [app-shell.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/app-shell.tsx): Synchronously bind user scope prior to child mounts, listen to `popstate` for SPA Back/Forward, and restore `<main>` scroll positions per composite `scrollKey` + `userScope` using `ResizeObserver` retries up to 2.5s while canceling cleanly on user wheel/touch/pointer input.
- Wired views/tabs & controls: `dashboard-view.tsx`, `analytics-view.tsx`, `calendar-view.tsx`, `trades-log-view.tsx`, `trade-detail-view.tsx`, `playbooks-view.tsx`, `strategy-detail-view.tsx`, `prop-challenge-detail.tsx`, `settings-view.tsx`, `preferences-center-tab.tsx`, `archived-view.tsx`, `risk-calculator-view.tsx`, and `mt5-workspace-panel.tsx`.

---

## 3. Workstream 3: MT5 Trade Editing & Broker-Fact Ownership (Restored In-Place Within Original UI)

### Root Causes Fixed
- Duplicate action buttons in Trades Log and a separate standalone MT5 card above the wizard were removed so the original Trades Log row layout (`Trade Detail -> Edit`) and original 5-step Trade Edit form remain the single place where trade details are viewed and edited.
- Opening `TradeFormView` from the original `Edit` button in `TradeDetailView` (or hard-refreshing directly on `?v=tradeNew&id=...`) previously risked hydration races, unrendered broker exit timestamps / costs / multi-entry & partial-exit fills inside Wizard Steps 1–5, blank broker TP / current SL, or `skipStrategyResetRef` edge cases when `strategyId` was initially empty.
- Server `PATCH /api/trades/[id]` needed to handle both `mt5` and `mt5_sync` records consistently, preserve `_brokerPnlProvenance` alongside `_mt5Meta`/`_economicsProvenance`/`_initialRiskSnapshot`/`_outcomeSelection`, honor broker P&L during journal saves, and compute `actualR` from preserved broker `netPnlCents` when adding a first historical initial-risk stop.

### Key Implementation Files
- [trades-log-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trades-log-view.tsx): Removed the duplicate `Edit` buttons from both desktop rows and mobile cards while keeping the original `Edit Plan` button for planned setups and preserving click-through to `TradeDetailView`'s original `Edit` action.
- [trade-form-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-form-view.tsx): Removed the separate standalone MT5 card above the wizard; placed inline `MT5 Synced` identity badge and **"Override Broker Facts (Audited)"** toggle inside Step 1 **Trade Details** header; hydrated entry & exit timestamps (locked when broker facts are locked), actual entry/exit fills (including multi-entry & partial-exit legs), `Actual TP` / `Broker Take Profit`, `Active / Trailed SL` (plus immutable initial risk lock notice), `Commission` / `Swap` / `Fees` / `Broker Net P&L`, and the compact inline Execution Fills ledger directly inside Step 3 **Plan Adherence & Exit** without duplicating fields; auto-expanded `Advanced` when saved notes/tags/lessons exist; and preserved broker facts cleanly on standard journal saves.
- [trade-reconstructor.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/mt5/trade-reconstructor.ts) & [route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/trades/[id]/route.ts): Persists `brokerCurrentStopLoss` and `brokerTakeProfit` in `_mt5Meta`, attaches live `mt5LivePosition` SL/TP metadata on `GET` and `PATCH`, preserves `_brokerPnlProvenance` & MT5 execution legs on non-override updates, and logs `audit("trade.mt5_broker_override", ...)` when explicitly overridden.

---

## 4. Workstream 4: 9-Section MT5 Hub, Device/Account Lifecycle & Sync Preferences

### Server & Connector Capabilities Implemented
- **Connected Devices (`service.ts`, `api/mt5/devices/[id]/route.ts`):**
  - Inline device rename (`renameMt5Device`).
  - Pause/resume all terminals on a device (`setMt5DevicePaused`).
  - Token rotation with one-time copy display and device detail inspection.
  - Confirmation-gated **Revoke & Keep History** + **Remove Entry** for revoked devices.
- **Trading Accounts (`service.ts`, `api/mt5/devices/[id]/route.ts`):**
  - Custom account label (`accountLabel`), AlphaPips account linking/re-mapping, Prop Challenge assignment (`assign_prop_challenge`), per-connection pause/resume, manual backfill trigger (`trigger_backfill`), and **Unlink Preserving History** (`unlinkMt5ConnectionAccount`).
  - **Destructive Delete Imported Data** with live server-computed **Impact Preview** (`previewDeleteMt5ConnectionData` — exact counts of MT5 trades, execution deals, order records, open positions, equity snapshots, and symbol specs) requiring the exact confirmation phrase `"DELETE MT5 DATA"` (`deleteMt5ConnectionImportedData`).
- **Functional Sync Preferences (`mt5-sync-preferences-panel.tsx`, `service.ts`, `worker.py`, `cli.py`):**
  - Bounded intervals (`pollingIntervalSec` `2..60`, `positionPollIntervalSec` `2..60`, `orderPollIntervalSec` `3..120`, `dealPollIntervalSec` `5..300`, `snapshotIntervalSec` `15..600`), category toggles (`syncLivePositions`, `importPendingOrders`, `autoImportHistorical`, `importNonTradingOps`), symbol / magic-number / comment exclusions, and MT5 notification toggles (`notifyTradeExecuted`, `notifySlTpChanged`, `notifyDisconnection`, `notifyRuleWarning`).
  - `handleMt5Heartbeat` pushes active `config` directives down to `worker.py` (`syncLivePositions`, `importPendingOrders`, `autoImportHistorical`, `excludedSymbols`, `excludedMagicNumbers`, `snapshotIntervalSec`), `run_backfill_windowed` updates `terminalPollAtUtc`, `on_revoked=vault.clear` clears revoked local DPAPI vault tokens automatically, and `ingestMt5Batch` enforces non-trading exclusions and notification preferences.
- **UI Organization (`mt5-settings-tab.tsx`, `mt5-workspace-panel.tsx`):**
  - Rebuilt into 9 focused sections (`overview`, `devices`, `accounts`, `positions`, `pending`, `trades`, `preferences`, `symbols`, `diagnostics`) with persisted active section/workspace sub-tab across refresh and responsive wrapping on narrow mobile viewports (`390x844` and `360x800`).

---

## 5. Verification Summary

1. **Automated Typecheck & Lint (Post-Final-Edit):**
   - `npx tsc --noEmit`: **PASS** (`Exit 0`).
   - `bun run lint`: **PASS** (`Exit 0`, `0` errors, `5` warnings).
2. **Python Connector Tests (`connectors/alphapips-mt5/.venv/Scripts/python.exe -m unittest discover -s connectors\alphapips-mt5\tests -p "test_*.py" -v`):**
   - **PASS:** `20 passed`, `1 skipped` (`test_live_mt5_terminal_readonly_attachment`, gated by `RUN_LIVE_MT5_LOCAL_TEST=1`), `0 failed` in `2.718s` (unchanged connector code after earlier run).
3. **Full Backend & Lib Test Suite (`bun run scripts/run-all-tests.ts --env-file=.env.test` against isolated `127.0.0.1/alphapips_test`, Post-Final-Edit):**
   - **PASS:** `65/65` configured suites passed, **`590/590` tests passed**, `0` failures, `0` blocked suites, `3884` assertions — including `view-state.test.ts` (`4/4` pass, `17` expects) and `mt5-integration.test.ts` (`7/7` pass, `176` expects, adding matrix coverage for open, closed, multi-entry, partial-exit, initial-risk snapshot, and no-snapshot MT5 trades across edit & re-sync).
4. **Google Chrome End-to-End Verification (`http://127.0.0.1:3100` against `local-next-test` + `alphapips_test`, isolated QA user cleaned up afterward):**
   - **Trades Log Restoration & Mobile (`1440x900` & `390x844`):** Verified zero extra `Edit` buttons on executed/open/partial MT5 desktop rows and mobile cards (`steps/38/media_0.png`, `steps/54/media_0.png`).
   - **MT5 Trade Edit In-Place Matrix:** Clicked original **Trade Detail -> Edit** on all 5 seeded MT5 variants:
     - *Closed w/ Snapshot (`EURUSD`)*: Confirmed no standalone card above wizard, inline `MT5 Synced` + `Override Broker Facts (Audited)` inside **Trade Details** (`steps/75/media_0.png`), locked Entry/Exit timestamps, full fills & costs inside **Plan Adherence & Exit** (`steps/88/media_0.png`), saved `London Breakout` + tag `mt5-clean-edit` + note `"Verified MT5 journal context preserved"`, reopened via original **Edit**, and hard-refreshed `?v=tradeNew&id=...` cleanly.
     - *Open (`EURUSD` `0.2`)*: Verified `Open` status, pending outcome, Entry time, absent Exit time, `Broker Take Profit 1.11000`, and single `Entry` fill in Step 3.
     - *Multi-Entry (`USDJPY` `0.25`, 3 fills)*: Verified `Entry`, `Partial Entry #2`, `Exit` rows and `+ $77.90` (`0.665812R`) inside Step 3.
     - *Partial Exit (`XAUUSD` `0.4`)*: Verified `Partially Closed` status, `Partial Exit Price 2660`, `Entry` + `Partial Exit #1` fills, and clean Step 4 (`steps/276/media_0.png`).
     - *Closed w/o Initial-Risk Snapshot (`GBPUSD` `0.1`)*: Opened via original **Edit** in Chrome, verified Step 1 Entry/Exit dates & times and expanded `Advanced` notes, then completed `PATCH /api/trades/[id]` (`HTTP 200`, `notes: "Short note on GBPUSD without snapshot"`, `netPnlCents: 4920`) and MT5 `resync` (`tradesCreated: 0`, `totalTrades: 5`) against `http://127.0.0.1:3100` after the browser subagent hit its rate-limit quota on that final step.
   - **Earlier Workflows A–F (`390x844` & `360x800`):** Verified tab/scroll restoration, SPA Back/Forward, MT5 Device rename/pause/token rotate, Trading Account label/challenge link, Sync Preferences persistence, Impact Preview + `"DELETE MT5 DATA"` guard, and `360x800` responsive layouts.
5. **Windows Connector Executable Note:**
   - PyInstaller compiled updated binaries via `connectors/alphapips-mt5/build_exe.ps1`, stopping at the final overwrite of `connectors\alphapips-mt5\dist\AlphaPipsMT5Connector\_internal\MetaTrader5\_core.cp314-win_amd64.pyd` (`PermissionError: [WinError 5]`) because an active `AlphaPipsMT5Connector.exe` instance is currently running on Windows. Close the running connector and re-run `build_exe.ps1` to refresh `dist/`.

---

## 6. Responsive Layout Audit & Overlap Fixes (Desktop, Laptop & Mobile)

### Root Causes Fixed
- **MT5 Trading Accounts & Connected Devices Card Crushing (`src/components/settings/mt5-settings-tab.tsx`):** The 6–8 button action bar used `flex-wrap shrink-0` alongside a `lg:flex-row` card header (`md:flex-row` on Connected Devices), preventing the button strip from shrinking/wrapping below its ~780px `max-content` width and overlapping/crushing left-column account names, broker badges, servers, and Prop Challenge labels on intermediate laptop (`1024px–1280px`) and tablet viewports. Stacked card identity/metadata cleanly (`min-w-0`, `break-words`) above a full-width wrapping action bar (without `shrink-0`), made CardHeader/warning banners/Sync summary wrap cleanly, added `break-all` on `terminalPath`, and allowed status subtitle text in the header banner to wrap cleanly.
- **MT5 Live Feed & Reconciliation Sub-Tabs (`src/components/mt5/mt5-workspace-panel.tsx`):** Wrapped `<TabsList>` with `flex-wrap` so embedded sub-tabs (`Live Positions`, `Pending Orders`, `Manual Match Review`, `Symbol Specs`, `Sync & Backfill`) fit inside narrow viewports instead of overflowing horizontally off-screen on `390px` and `360px` mobile. Also added `flex-wrap` / `min-w-0` / `break-words` to the card header, Manual Match Review comparison blocks, and Backfill rows.
- **Website-Wide Related Fixes:**
  - [accounts-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/accounts-view.tsx): Removed `shrink-0` from the multi-currency filter chip bar, ensured `flex-1 min-w-0` on account card header titles, and added `flex-wrap` on MT5 telemetry `Last Sync` / `Ledger reconciliation` rows.
  - [settings-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/settings-view.tsx): Added `flex-wrap` + `min-w-0` on `Connected Integrations` cards (`Telegram Bot`, `Read-Only Broker Sync` with `Connect MT5` / `Accounts`) so buttons never collide in `sm:grid-cols-2`.
  - [archived-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/archived-view.tsx): Converted all 4 archive list rows (trades, accounts, setups, observations) to stack (`flex-col sm:flex-row sm:items-center justify-between gap-3`) with `min-w-0` and `flex-wrap`.
  - [prop-challenges-section.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/accounts/prop-challenges-section.tsx) & [prop-challenge-detail.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/accounts/prop-challenge-detail.tsx): Added `min-w-0 flex-1` and `flex-wrap` to challenge card metadata and stacked rule alert banners on mobile (`flex-col sm:flex-row`).
  - [telegram-settings-tab.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/settings/telegram-settings-tab.tsx) & [playbooks-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/playbooks-view.tsx): Wrapped `Delivery History & Outbox` header and added `min-w-0` to `Checklist Rules` description container.

### Responsive Browser Verification (`local-next-test` + `alphapips_test` via headless Google Chrome)
- Verified `35` viewport × route combinations (`laptop1180` `1180x860`, `laptop1024` `1024x768`, `desktop1440` `1440x900`, `mobile390` `390x844`, `mobile360` `360x800`) across `MT5 Trading Accounts`, `MT5 Connected Devices`, `MT5 Activity & Diagnostics`, `Settings Legal`, `Accounts View`, `Archived View`, and `Prop Challenge Detail`: **0px horizontal overflow, 0 button/heading intersections, 0 off-screen buttons (`ALL VIEWPORTS PASSED ZERO OVERLAP & ZERO OVERFLOW`)**.

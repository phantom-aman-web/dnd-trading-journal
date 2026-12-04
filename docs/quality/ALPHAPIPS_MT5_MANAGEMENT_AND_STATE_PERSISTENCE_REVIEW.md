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

## 3. Workstream 3: MT5 Trade Editing & Broker-Fact Ownership

### Root Causes Fixed
- Opening `TradeFormView` to edit an MT5-synced trade (or hard-refreshing directly on `tradeNew&id=...`) risked blank/loading stalls when `entryMode` defaulted away from `"advanced"`, when local draft restoration raced Zustand hydration, or when fetch errors lacked a retry state.
- Editing journal fields needed clear visual and API separation from MT5 broker execution facts (`entryPrice`, `exitPrice`, `quantityLots`, timestamps, commissions, swaps, net P&L) so normal journal updates never drop `_mt5Meta`, `_economicsProvenance`, or `_initialRiskSnapshot`, nor overwrite broker facts or duplicate executions on subsequent MT5 syncs.

### Key Implementation Files
- [trade-form-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-form-view.tsx): Added `Skeleton` loading and retry error states for edit mode, forced `entryMode = "advanced"` for existing trades, gated draft restore behind `hasNavHydrated`, added the **MT5 Broker Record & Execution Ledger** banner + fill table, locked broker-fact fields behind an explicit **"Override Broker Facts (Audited)"** confirmation toggle, ensured actual entry/qty/exit remain visible on MT5 trades, and merged `setupJson` safely on submit.
- [trades-log-view.tsx](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trades-log-view.tsx): Added direct `Edit` action buttons on non-draft, non-planned trades across both desktop rows and mobile cards, plus responsive `min-w-0` / `flex-wrap` hardening at `360x800`.
- [route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/trades/[id]/route.ts): Preserves MT5 metadata keys on journal edits when `allowBrokerFactOverride !== true`, and records `audit("trade.mt5_broker_override", ...)` whenever explicit audited override is submitted.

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

1. **Automated Typecheck & Lint:**
   - `npx tsc --noEmit`: **PASS** (`Exit 0`).
   - `bun run lint`: **PASS** (`Exit 0`, `0` errors, `5` warnings).
2. **Python Connector Tests (`connectors/alphapips-mt5/.venv/Scripts/python.exe -m unittest discover -s connectors\alphapips-mt5\tests -p "test_*.py" -v`):**
   - **PASS:** `20 passed`, `1 skipped` (`test_live_mt5_terminal_readonly_attachment`, gated by `RUN_LIVE_MT5_LOCAL_TEST=1`), `0 failed` in `2.718s` (including new `test_20_server_sync_preferences_directives_and_revocation_vault_cleanup`).
3. **Full Backend & Lib Test Suite (`bun run scripts/run-all-tests.ts --env-file=.env.test` against isolated `127.0.0.1/alphapips_test`):**
   - **PASS:** `65/65` configured suites passed, **`589/589` tests passed**, `0` failures, `0` blocked suites, `3844` assertions (including `view-state.test.ts` `4/4` pass and `mt5-integration.test.ts` `6/6` pass, `136` expects).
4. **Google Chrome End-to-End Verification (`http://127.0.0.1:3100` against `local-next-test` + `alphapips_test`, isolated QA user cleaned up afterward):**
   - **Workflow A (State & Scroll Restoration + SPA Back/Forward):** Refreshing and navigating across `?v=settings&tab=mt5`, `?v=analytics&tab=risk`, `?v=propChallenges&challengeId=...`, and `?v=tradesLog` restored tabs, scroll position (`main.scrollTop = 278` maintained), and clean Back/Forward history (`zero` transient dialog reopens).
   - **Workflow B (MT5 Trade Edit & Ledger Separation):** Editing an MT5 trade (`3 fills`, `+0.96R`) rendered the locked Broker Record + Execution Ledger, allowed saving Strategy/Notes/Tags cleanly while preserving broker facts & fills, and verified `Override Broker Facts (Audited)` unlock flow.
   - **Workflows C–F (Devices, Trading Accounts, Sync Preferences & Destructive Delete Guard):** Verified device rename, pause/resume toggle, token rotation modal, account label & Challenge assignment, Sync Preferences persistence across hard refresh, and **Delete Imported Data** Impact Preview + `"DELETE MT5 DATA"` validation.
   - **Mobile & Narrow Viewport Checks:** Verified `390x844` across MT5 sections and `360x800` on Prop Challenges and Trades Log (`360x800x2` DPI-accurate capture + computed CSS widths confirming `<main> = 360px`, zero horizontal overflow, zero console errors, zero `5xx` responses).
5. **Windows Connector Executable Note:**
   - PyInstaller compiled updated binaries via `connectors/alphapips-mt5/build_exe.ps1`, stopping at the final overwrite of `connectors\alphapips-mt5\dist\AlphaPipsMT5Connector\_internal\MetaTrader5\_core.cp314-win_amd64.pyd` (`PermissionError: [WinError 5]`) because an active `AlphaPipsMT5Connector.exe` instance is currently running on Windows. Close the running connector and re-run `build_exe.ps1` to refresh `dist/`.

# AlphaPips — Native MetaTrader 5 Automatic Account Integration Review

**Date:** December 4, 2026  
**Isolated Test Database:** `127.0.0.1:5432/alphapips_test` (`ALPHAPIPS_ISOLATED_TEST_DB=true`), verified via `assertIsolatedTestDatabase(db)`. Zero production or shared Supabase workspace data was mutated during E2E QA or automated tests.

---

## 1. Architecture & Reused vs. New Components

### 1.1 Reused Core Infrastructure (Single Source of Truth)
- **Canonical Trade & Execution Ledger (`prisma/schema.prisma`):** Reuses `Trade` and `TradeExecution` directly for reconstructed MT5 positions rather than creating a parallel trade ledger, extended additively with `Trade.sourceType` (`manual | mt5 | csv | broker_sync`), `Trade.externalConnectionId`, `Trade.externalPositionId`, and `TradeExecution.externalTicket` / `externalOrderTicket` / `commissionCents` / `swapCents` / `feeCents` / `profitCents`.
- **Canonical Financial Engine ([financial-engine.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/financial-engine.ts) & [instrument-bridge.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/instrument-bridge.ts)):** Uses `calculateTradeMetrics`, `resolveBrokerReportedPnl`, `buildInitialRiskSnapshot`, `parseInitialRiskSnapshot`, and `derivePersistedTradeStatus` so `Actual R = Realized Net P&L ÷ Actual Initial Risk`, immutable `_initialRiskSnapshot`, and financial provenance (`broker_verified`) stay consistent with manually logged trades.
- **Trading Session Timezone Truth ([trading-session.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/trading-session.ts)):** Automatically classifies synced trade entry sessions using `UserSettings.tradingTimezone || UserSettings.timezone`.
- **Prop Challenge Rules Engine & Equity Telemetry ([prop-reconciliation.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-reconciliation.ts), [evaluator.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-rules/evaluator.ts), [service.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/prop-rules/service.ts)):** Reuses `AccountEquitySnapshot` (extended with `connectionId`, `creditCents`, `marginLevelPct`, `sourceTimestampUtc`, `captureLagMs`) and merges live `Mt5OpenPosition` exposure plus `Mt5BackfillRun` incomplete/gap windows into rulebook evaluation.
- **Data Deletion & Isolation Manifest ([user-data-deletion.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/user-data-deletion.ts)):** Registers all 10 new MT5 models in `USER_OWNED_DATA_MANIFEST`, `deleteWorkspaceRecords`, and `verifyUserWorkspaceCleared` (in sequential child-before-parent waves to prevent PostgreSQL FK cascade deadlocks).

### 1.2 New Database Models (`prisma/schema.prisma`)
1. `Mt5PairingCode` — single-use, high-entropy hashed pairing code (`codeHash`, `expiresAt`, `attempts`, `usedAt`, `usedByDeviceId`).
2. `Mt5Device` — paired Windows workstation identity (`tokenHash`, AES-GCM encrypted HMAC signing secret, revocation & rotation timestamps, `readOnlyVerified`).
3. `Mt5TerminalConnection` — bound broker/server/login terminal identity (`expectedIdentityKey`, `identityStatus`, `connectionStatus`, `lastBalanceCents`, `lastEquityCents`, `lastFloatingPnlCents`, sync cursors, exclusion policies).
4. `Mt5IngestionBatch` — idempotency & deduplication ledger keyed on `batchId` / `requestId` / `payloadChecksum`.
5. `Mt5OrderRecord` — strictly separates pending & historical broker orders from realized P&L and executed trades.
6. `Mt5ExecutionDeal` — raw MT5 execution/balance deal storage with `payloadDigest`, `revisionCount`, `revisionHistoryJson`, and `classification` separating non-trading balance/credit entries from trading deals.
7. `Mt5OpenPosition` — live floating positions with `initialStopLossObserved`, `initialStopEvidence`, `slModificationHistoryJson`, and floating P&L.
8. `Mt5BrokerTradeLink` — links MT5 positions to canonical `Trade` rows, flags `candidate_pending` duplicates, and records `brokerReportedNetCents` vs. `canonicalNetCents` (`pnlDiscrepancyCents`).
9. `Mt5SymbolSpec` — broker contract specifications (`contractSize`, `tickSize`, `profitCurrency`) and mapping confidence (`exact`, `normalized_suffix`, `user_mapped`, `unmapped`).
10. `Mt5BackfillRun` — windowed historical import progress and explicit `gapsJson` downtime window tracking.

### 1.3 Backend Services, APIs & UI Surfaces
- **Core Modules (`src/lib/mt5/`):**
  - [types.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/mt5/types.ts) (`MT5_SCHEMA_VERSION = "2026-12-mt5-v1"`, Zod validators, `buildAccountIdentityKey`, `computeTerminalHash`)
  - [security.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/mt5/security.ts) (`assertReadOnlyMt5Scopes`, `assertNoTradingExecutionOrPasswordPayload`, `authenticateMt5DeviceRequest`, 300s replay window, HMAC-SHA256 verification, rate limiting)
  - [symbol-mapper.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/mt5/symbol-mapper.ts) (`stripBrokerSymbolSuffix`, `matchBrokerSymbolToCatalog`, `resolveMt5InstrumentForCalculation`, `upsertMt5SymbolSpecs`)
  - [trade-reconstructor.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/mt5/trade-reconstructor.ts) (`classifyMt5Deal`, `classifyBalanceDirection`, `segmentPositionDeals`, `reconstructMt5PositionsForConnection`, `resolveManualMatchCandidate`)
  - [health.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/mt5/health.ts) (`evaluateMt5ConnectionCompleteness` — weighted 6-category score + offline/stale/wrong-account status overrides)
  - [service.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/mt5/service.ts) (`createMt5PairingCode`, `redeemMt5PairingCode`, `rotateMt5DeviceToken`, `revokeMt5Device`, `confirmMt5AccountMapping`, `handleMt5Heartbeat`, `ingestMt5Batch`, `getMt5OverviewForUser`)
  - [simulator.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/lib/mt5/simulator.ts) (deterministic local test / Chrome QA synthetic adapter strictly disabled when not in isolated test/dev mode)
- **API Endpoints:**
  - [api/mt5/pairing/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/mt5/pairing/route.ts)
  - [api/mt5/heartbeat/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/mt5/heartbeat/route.ts)
  - [api/mt5/ingest/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/mt5/ingest/route.ts)
  - [api/mt5/devices/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/mt5/devices/route.ts) & [api/mt5/devices/[id]/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/mt5/devices/%5Bid%5D/route.ts)
  - [api/mt5/overview/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/mt5/overview/route.ts)
  - [api/trades/[id]/route.ts](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/app/api/trades/%5Bid%5D/route.ts) (returns `mt5BrokerLinks`; `PATCH` protects `trade.sourceType === "mt5"` broker execution tickets, costs, provenance, and timestamps when saving qualitative journal edits)
- **UI Components & Integrated Views:**
  - [Mt5SettingsTab](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/settings/mt5-settings-tab.tsx) wired into [SettingsView](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/settings-view.tsx) (desktop `MetaTrader 5` tab + mobile navigation)
  - [Mt5WorkspacePanel](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/mt5/mt5-workspace-panel.tsx) wired into both MT5 Settings and [AccountsView](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/accounts-view.tsx)
  - [TradesLogView](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trades-log-view.tsx), [TradeDetailView](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-detail-view.tsx), and [TradeFormView](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/views/trade-form-view.tsx)
  - [PropRulesCompliancePanel](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/src/components/accounts/prop-rules-compliance-panel.tsx)

---

## 2. Windows Python Read-Only Connector (`connectors/alphapips-mt5/`)

- **Zero-Password Attachment:** Attaches via `MetaTrader5.initialize(path=...)` directly to already logged-in Windows MT5 terminals without requesting or transmitting broker passwords.
- **Strictly Read-Only Boundary:** Uses only read-only functions (`terminal_info`, `account_info`, `symbols_get`, `symbol_info`, `orders_get`, `positions_get`, `history_orders_get`, `history_deals_get`). Zero `order_send`, `order_check`, or `order_calc_margin` calls anywhere in the package, verified statically by AST test `test_02_strict_readonly_ast_and_adapter_boundary`.
- **Credential & Queue Durability:** Seals paired device token and HMAC signing key using Windows DPAPI (`CryptProtectData`), redacts tokens/signatures from `connector.log`, enforces HTTPS for non-loopback targets, persists outbound telemetry in a Windows-handle-safe SQLite WAL queue (`sync_queue.sqlite3`), marks malformed queue rows `corrupt` without blocking healthy batches, halts immediately on HTTP `401`/`403` revocation or invalid terminal account state, runs pre-heartbeat identity lock checks before emitting batches, and supports multi-terminal worker supervision (`ConnectorSupervisor`).
- **Verified Python 3.14.3 x64 & Windows `--onedir` Packaging:**
  - Verified natively on this machine's Windows `Python 3.14.3` (64-bit AMD64) using an isolated `.venv` with `MetaTrader5 5.0.6231` (`cp314-cp314-win_amd64.whl`) and `PyInstaller 6.22.3` (`pyinstaller-6.22.3-py3-none-win_amd64.whl`) — no Python downgrade required.
  - Built cleanly via [build_exe.ps1](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/connectors/alphapips-mt5/build_exe.ps1) and [AlphaPipsMT5Connector.spec](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/connectors/alphapips-mt5/AlphaPipsMT5Connector.spec) into `connectors/alphapips-mt5/dist/AlphaPipsMT5Connector/` (`AlphaPipsMT5Connector.exe` windowed GUI and `alphapips-mt5-cli.exe` console CLI sharing `_internal/`).
  - Full verification combines 16 offline unit/AST/DPAPI/worker failure tests, opt-in live local terminal attachment (`RUN_LIVE_MT5_LOCAL_TEST=1`), direct built-EXE tests (`discover`, live `test-connection`, corrupt vault error check, loopback mock pairing + DPAPI persistence, restart status, GUI `--smoke-ms 700` clean shutdown), and local in-memory normalization of real broker history without mutating databases.

---

## 3. Financial Integrity, Edge Cases & Prop Compliance Guarantees

- **Non-Trading Balance Separation:** `balance`, `deposit`, `withdrawal`, `credit`, `charge`, `commission`, `bonus`, `correction` deals are stored and classified cleanly outside trading P&L and Prop Challenge profit targets.
- **Hedging, Scaling, Partials & Netting Reversals:** `segmentPositionDeals` keeps hedging positions separate per `positionId`, handles multi-entry VWAP, tracks open residual exposure during partial closes, and splits netting `INOUT` reversals into flat closed segments plus new opposite-direction segments (`#rev1`).
- **Immutable Initial Risk Snapshot:** Trailing stop updates (`brokerCurrentStopLoss` moved to breakeven/profit) update stop-modification history while leaving `_initialRiskSnapshot` (and `Actual R = Net P&L ÷ Initial Risk`) fixed at the original entry protective stop.
- **Custom Contract Size Protection:** Symbols whose `contractSize` or `profitCurrency` materially deviate from the canonical catalog (e.g., mini gold `XAUUSDm` with `contractSize=10` vs standard `100` oz) remain `unmapped` even if the user holds standard `XAUUSD` in their DB, preventing silently wrong sizing/leverage math until confirmed.
- **Manual Journal Protection:** Near-matching manual trades are staged in **Manual Match Review** (`candidate_pending`) instead of overwriting or double-counting; clicking **Link & Keep Journal** attaches broker executions/tickets while preserving user notes, strategy, setup grade, checklist, tags, emotions, and screenshots; subsequent edits in **Add Journal Context** (`PATCH /api/trades/[id]`) keep broker `externalTicket`, per-fill fees/commissions, exact milliseconds on `entryTime`, and `Broker Verified` provenance intact.
- **Account Switch Guard:** If a paired terminal switches broker/server/account login, ingestion returns `409` / `ACCOUNT_IDENTITY_MISMATCH`, flips status to `Wrong Account Paused`, alerts the user, and waits for explicit operator confirmation before resuming.
- **Honest Telemetry Gaps on Prop Challenges:** Whenever an MT5 connector downtime gap leaves `incompleteWindows` open on an equity-based rulebook (such as Neo Nova 1-Step Equity Trailing Drawdown), AlphaPips flags `MT5 Telemetry Gap Detected` and marks Equity Trailing Drawdown as `Unverifiable` and Daily Loss as `Pending verification` instead of guessing or claiming full compliance.

---

## 4. Verification Summary

### 4.1 Automated Checks (Run After Final Code Edit)
| Check | Command | Observed Result |
|---|---|---|
| Python Connector Suite (Headless) | `.\connectors\alphapips-mt5\.venv\Scripts\python.exe -m unittest discover -s connectors/alphapips-mt5/tests -v` | **16 passed, 1 skipped** (`2.157s`) — `test_01`–`test_16` OK; `test_live_mt5_terminal_readonly_attachment` skipped unless `RUN_LIVE_MT5_LOCAL_TEST=1` |
| Python + Live Local MT5 Integration | `$env:RUN_LIVE_MT5_LOCAL_TEST='1'; .\connectors\alphapips-mt5\.venv\Scripts\python.exe -m unittest discover -s connectors/alphapips-mt5/tests -v` | **17 / 17 OK** (`9.816s`) — attached read-only to installed Windows terminal (`****803`) |
| Windows `--onedir` Build & EXE Verification | `powershell -ExecutionPolicy Bypass -File connectors\alphapips-mt5\build_exe.ps1` + built-EXE test script | **Exit 0** — built `AlphaPipsMT5Connector.exe` (`8,031,383` B) & `alphapips-mt5-cli.exe` (`8,035,096` B); all 6 built-EXE checks passed |
| Live MT5 Payload Normalization (In Memory) | `inspect_live_mt5.py` + `verify_live_normalization.ts` | **Exit 0** (`ZOD_SCHEMA_VALID: true`) — exact `995560` cent balance reconciliation across 1 deposit + 5 closed positions; zero DB writes |
| TypeScript Typecheck | `bun x tsc --noEmit` | **Exit 0** (`0` errors) |
| ESLint | `bun run lint` | **Exit 0** (`0` errors, `4` pre-existing warnings; `eslint.config.mjs` ignores `connectors/**/.venv/**`, `build/**`, `dist/**`) |
| Full AlphaPips Test Suite (Isolated DB) | `bun --env-file=.env.test run scripts/run-all-tests.ts --all` | **64 / 64 suites passed** (`583` tests, `583` passes, `0` fails, `3786` expects), including `mt5-integration.test.ts` (`4` pass, `95` expects) |
| Production Standalone Build | `bun --env-file=.env.test run build` | **Exit 0** — Next.js 16.3.5 Turbopack compiled, `49/49` static pages + all dynamic API routes built cleanly into `local-next-test/` |

### 4.2 End-to-End Google Chrome Verification (`http://127.0.0.1:3100` against `alphapips_test`)
- **Pass 1 (Initial 9-Workflow Run):** Verified Workflows 1, 2, 3, 5, 7, 8, and 9 (`1440x900` desktop + `390x844` & `360x800` mobile responsive checks with zero overflow), and exposed two real issues in Workflows 4 and 6 plus minor UI discrepancies (`PATCH /api/trades/[id]` overwriting MT5 execution tickets & downgrading `Broker Verified` on journal edit; hardcoded `$5K` snapshot fallback in `simulator.ts` causing false breach on `$10K` Neo Nova; `Accounts` completeness reading `overallPct` instead of `scorePct`; missing terminal origin on multi-account `Symbol Specs`; `trades-log` cache invalidation after manual match linking; `calendard` typo).
- **Pass 2 (Re-Verification After Fixing All Issues, Clean Isolated User):**
  1. Multi-account isolation & Neo Nova `$10,105.00` exact reconciliation (`Reconciled ($0.00)`), `Symbol Specs` terminal origin column (`Maven Markets Ltd #5510042` vs `Neo Markets Ltd #8810099`), and `Accounts` completeness (`68%` / `83%`): **PASS**
  2. `Add Journal Context` -> `Save Trade` on MT5 trade preserving `#90100-5510042` / `#90101-5510042` / `#90102-5510042`, per-fill commissions, `entryTime` ms, and `Broker Verified` provenance while saving notes/strategy/tags cleanly: **PASS**
  3. Manual Match Review `Link & Keep Journal` immediately updating both desktop & mobile Trades Log with `MT5` badge while keeping manual notes & tags intact: **PASS**
  4. Neo Nova `$10K` downtime gap surfacing `MT5 Telemetry Gap Detected` with `Equity Trailing Drawdown: Unverifiable` + `Static Daily Loss: Pending verification` (no false Hard Breach), plus Maven `170 / 180 calendar days left`: **PASS**
  - **Health Metrics (320 HTTP requests):** `0` post-login console errors, `0` uncaught page errors, `0` HTTP `500` responses (`1` expected pre-login `GET /api/auth [401]` prior to sign-in).
- **Pass 3 (Final Post-Build Sanity Regression After Zod Offset Datetime Update):**
  - Rebuilt standalone server (`Next.js 16.3.5`) on `http://127.0.0.1:3100`, paired simulated MT5 `#5510042`, mapped `XAUUSDM` -> `XAUUSD` (`83%` -> `90%`), triggered `Live + Partial Close` and `Full Close + SL` (`Completeness: 100%`, `Reconciled ($0.00)`, `3 fills`, `+0.96R`, `+1.93R`, `+1.88R`), and verified `Maven 5K OMO Challenge` compliance updates: **PASS**
  - **Health Metrics (97 post-sign-in requests):** `0` post-login console errors, `0` uncaught page errors, `0` HTTP `4xx`/`5xx` responses (`1` expected pre-sign-in `GET /api/auth [401]`).

**Cleanup Verified:** The temporary standalone server on port `3100` was stopped and temporary Chrome QA user records were wiped cleanly from `alphapips_test`.

---

## 5. How to Connect Your Real Windows MT5 Terminal Safely

1. Option A — **Prebuilt Windows `--onedir` distribution** (no Python install needed): run `connectors\alphapips-mt5\dist\AlphaPipsMT5Connector\AlphaPipsMT5Connector.exe` (GUI) or `alphapips-mt5-cli.exe` (CLI).
   Option B — **Python 3.14.3 x64 / 3.10+ virtual environment**:
   ```powershell
   cd connectors\alphapips-mt5
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install MetaTrader5==5.0.6231 pyinstaller==6.22.3
   ```
2. Keep your broker/prop MetaTrader 5 desktop terminal(s) open and logged into your account(s) (read-only/investor credentials also work cleanly; never share broker passwords with AlphaPips).
3. In AlphaPips, open **Settings -> MetaTrader 5**, click **Connect New Terminal**, and generate a single-use pairing code on Step 3.
4. Run pairing via `alphapips-mt5-cli.exe` or the desktop GUI (`AlphaPipsMT5Connector.exe` / `launch_connector.bat`):
   ```powershell
   .\dist\AlphaPipsMT5Connector\alphapips-mt5-cli.exe pair --backend-url https://your-alphapips-domain --code YOUR-PAIR-CODE --terminal-path "C:\Program Files\Your Broker MT5\terminal64.exe"
   ```
5. Back in AlphaPips Wizard Step 4–5, verify the detected broker/server/login identity, bind it to your target AlphaPips Trading Account (or Prop Challenge account), and confirm your initial backfill range (`Last 90 Days`). Real Windows terminals queue a real connector backfill (`trigger_backfill`) instead of running synthetic simulation fixtures.
6. When launching `AlphaPipsMT5Connector.exe` (or `launch_connector.bat`), `ConnectorSupervisor` starts continuous sync automatically for all paired terminals (spawning `alphapips-mt5-cli.exe worker` child processes). For CLI-only headless execution, run:
   ```powershell
   .\dist\AlphaPipsMT5Connector\alphapips-mt5-cli.exe sync-all
   ```
   See [connectors/alphapips-mt5/README.md](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/connectors/alphapips-mt5/README.md) for `--onedir` packaging, multi-terminal supervision, and clean uninstallation (`uninstall.ps1`).

---

## 6. Final Live Terminal & Windows Executable Acceptance

Each numbered item below records exact observed evidence and its explicit verification category (`Real terminal verification`, `Synthetic adapter test`, `Browser simulation`, or `Not tested`):

1. **Python 3.14.3 x64 Compatibility (`Real terminal verification`):** Confirmed local Python `3.14.3` (64-bit AMD64) installs `MetaTrader5 5.0.6231` (`metatrader5-5.0.6231-cp314-cp314-win_amd64.whl`) and `PyInstaller 6.22.3` cleanly inside isolated `connectors/alphapips-mt5/.venv` without modifying global Python or requiring a downgrade to 3.12 (`test_01_python_314_and_dependency_compatibility`).
2. **Windows `--onedir` Executable Packaging (`Real terminal verification`):** Completed [build_exe.ps1](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/connectors/alphapips-mt5/build_exe.ps1) and [AlphaPipsMT5Connector.spec](file:///c:/Users/hp/Downloads/DnD_COMPLETE_LATEST_20260915/connectors/alphapips-mt5/AlphaPipsMT5Connector.spec) bundling both windowed GUI (`AlphaPipsMT5Connector.exe`, `8,031,383` B) and console CLI (`alphapips-mt5-cli.exe`, `8,035,096` B) sharing `_internal/` (`Exit 0`).
3. **Built Executable Lifecycle Direct From `dist/` (`Real terminal verification` + `Synthetic adapter test`):** Verified `alphapips-mt5-cli.exe discover`, `alphapips-mt5-cli.exe test-connection` against the live terminal, corrupt-vault JSON error handling, loopback mock pairing + Windows DPAPI (`windows_dpapi_current_user`) disk vault sealing, restart `status` (`frozen: true`, `paired: true`, `vaultError: null`), and `AlphaPipsMT5Connector.exe --smoke-ms 700` clean GUI launch & shutdown (`Exit 0`).
4. **Windows Terminal Discovery (`Real terminal verification`):** `discover_mt5_terminals()` and built `alphapips-mt5-cli.exe discover` detected `C:\Program Files\Neomaaa MT5 Terminal\terminal64.exe` (`metaquotes_origin`, `exists: true`), alongside multi-root/missing/empty directory edge tests (`test_04_terminal_discovery_multiple_paths_missing_and_empty_roots`).
5. **Live Read-Only Saved-Session Attachment (`Real terminal verification`):** Verified `initialize()`, `version()` (`[500, 6367, "1 Dec 2026"]`), `terminal_info()` (`connected: true`, `trade_allowed: false`), `account_info()` (`Neomaaa Ltd`, `Neomaaa-global`, `****803`, `demo`, `hedging`, `USD`, `1:50`, `balance_cents: 995560`, `equity_cents: 995560`), `positions_get()` (`0`), `orders_get()` (`0`), `history_orders_get()` (`11`), `history_deals_get()` (`11`), `symbol_info()` (`XAUUSD`, `XAGUSD`), and `shutdown()` cleanly using the already-logged-in session.
6. **Strict Read-Only Security & Zero-Password Boundary (`Real terminal verification` + `Synthetic adapter test`):** Zero broker passwords requested and zero `mt5.login()`, `order_send`, `order_check`, or `order_calc_margin` calls in package AST or ingest schema (`test_02_strict_readonly_ast_and_adapter_boundary` & backend `assertNoTradingExecutionOrPasswordPayload`).
7. **Live Data Timestamp & Float Normalization Fixes (`Real terminal verification` + `Synthetic adapter test`):** Caught real `+00:00` ISO timestamps from Python `datetime.isoformat()` failing strict Zod `.datetime()` and float `1e-05` formatting in symbol specs; resolved both sides via `_iso_utc_z()` / `_clean_num_str()` in `mt5_adapter.py` + `worker.py` and `z.string().datetime({ offset: true })` in `src/lib/mt5/types.ts`.
8. **Real Account History Normalization In Memory (`Real terminal verification`):** Normalized all 11 real history deals from `****803` through AlphaPips' TypeScript ingestion validator and reconstruction engine in memory (`ZOD_SCHEMA_VALID: true`, zero DB writes): 1 deposit deal (`****574`, `+1000000` cents) separated from 5 closed short positions (`****399`, `****178`, `****359`, `****189` `XAUUSD`; `****483` `XAGUSD`; net `-4440` cents) reconciling `1000000 - 4440 = 995560` cents (`$9,955.60`) identically to broker balance, with exact catalog matching for `XAUUSD` and `XAGUSD`.
9. **Expanded Python Failure, Lifecycle & Live Integration Test Suite (`Real terminal verification` + `Synthetic adapter test`):** `connectors/alphapips-mt5/tests/test_connector.py` passed `16/16` offline tests (`1` live test skipped headless in `2.157s`) and `17/17` (`9.816s`, `0` skipped) with `RUN_LIVE_MT5_LOCAL_TEST=1`.
10. **Partial Exits & Initial Stop Preservation (`Synthetic adapter test` + `Browser simulation`):** Because all 5 historical positions on `****803` were single-entry/single-exit (`entryCount: 1, exitCount: 1, isPartialPattern: false`), partial exit reconstruction and initial SL snapshot invariance were verified through `test_11_partial_exit_and_initial_stop_preservation`, `mt5-integration.test.ts`, and Chrome `Live + Partial Close` -> `Full Close + SL` (`3 fills`, `+0.96R`).
11. **SQLite WAL Durability, Lost-Response Retries & Corrupt Row Isolation (`Synthetic adapter test` + `Built-EXE test`):** Verified cross-restart batch persistence (`test_12`), unchanged `batchId`/`requestId` retry after lost HTTP ACK (`test_13`), quarantining corrupt queue JSON rows (`test_15`), clean supervisor shutdown (`test_16`), and built-EXE corrupt vault error surfacing.
12. **Revocation, Account Switch & Invalid Account Guards (`Synthetic adapter test`):** Verified immediate worker lock on HTTP `401`/`403` revocation (`test_14`), `ACCOUNT_IDENTITY_MISMATCH` (`test_07`), invalid account state lock (`test_08`), MT5 init failure (`test_06`), disconnect/reconnect recovery (`test_09`), and windowed backfill cursoring (`test_10`).
13. **Backend API & PostgreSQL Acceptance (`Synthetic adapter test` + `Isolated DB suite`):** Originally verified at `64/64` suites (`583` tests); after the state-persistence, in-place MT5 edit hydration, and MT5 device/account management upgrade, all `65/65` suites (`590` tests, `3884` expects, `0` fails) passed against `127.0.0.1/alphapips_test`, including `mt5-integration.test.ts` (`7` pass, `176` expects) and `view-state.test.ts` (`4` pass, `17` expects).
14. **Typecheck, Lint & Standalone Build (`Build & Static Verification`):** `npx tsc --noEmit` (`Exit 0`), `bun run lint` (`Exit 0`, `0` errors, `5` warnings), and isolated QA build (`ALPHAPIPS_NEXT_DIST_DIR=local-next-test`, `Next.js 16.3.5`, `Exit 0`).
15. **Google Chrome End-to-End Verification (`Browser simulation`):** Verified across Pass 1–3 on `http://127.0.0.1:3100` (`alphapips_test`), confirming MT5 Setup Wizard, Symbol Specs, Journal Context preservation, Manual Match Review, Prop Challenge rule evaluation + telemetry gap warnings, desktop/mobile responsiveness, `0` post-sign-in console/page/HTTP errors, and full QA cleanup.
16. **Live Continuous Terminal Sync Acceptance (`Real terminal verification`):** Added in Section 7 below — executed end-to-end against live `Neomaaa MT5 Terminal` (`****803`) via the rebuilt `AlphaPipsMT5Connector.exe` `--onedir` distribution and isolated `http://127.0.0.1:3100` server.

---

## 7. Live Synchronization Bug Root Cause & Continuous Acceptance Verification

### 7.1 Forensic Pipeline Diagnosis (Real Paired Environment)
Inspecting the live `Neomaaa MT5 Terminal` (`C:\Program Files\Neomaaa MT5 Terminal\terminal64.exe`), Windows connector vault (`%LOCALAPPDATA%\AlphaPips\MT5Connector`), and paired backend connection revealed why AlphaPips displayed stale pre-pairing manual data (`$9,992`) instead of the broker's real account state (`****803`, balance/equity `$9,955.60`, 11 history deals):
1. **Desktop GUI Never Started Continuous Workers:** Running `AlphaPipsMT5Connector.exe` (`cli.py` `launch_desktop_status_ui`) only refreshed a status label via 5s PowerShell process checks (confirmed directly on live GUI PID `8188`: `0` child worker processes, `0`-byte `connector.log`, empty `sync_queue.sqlite3`).
2. **Frozen PyInstaller Supervisor Command Failure:** `ConnectorSupervisor` (`manager.py`) previously invoked `[sys.executable, "-m", "alphapips_mt5.cli"]`, which fails inside frozen `--onedir` executables; `cmd_worker` also lacked `--connection-id` binding and `sync-all` multi-terminal supervision.
3. **Wizard Step 5 Simulation Leak in Non-Production:** Clicking **Save & Start Sync** in Step 5 of the Setup Wizard checked `if (simulationAllowed)` (`NODE_ENV !== "production"`) without checking whether the target connection was a simulated fixture, allowing synthetic `backfill_history` data (`$10,105.00`, `XAUUSDM`) to be injected onto a real paired Windows terminal instead of queuing `trigger_backfill`.
4. **Queued / Initial Backfill Not Dispatched + Pre-ACK Cursor Advance:** `handleMt5Heartbeat` did not return queued `Mt5BackfillRun` jobs or `shouldAutoBackfill`, stranding jobs as `queued`; `worker.py` advanced `last_deal_cursor_utc` before upload ACK rather than strictly after `mark_acknowledged`.
5. **Heartbeat Claiming `Up to date` & Quiet Poll Gaps:** `handleMt5Heartbeat` and `health.ts` treated heartbeat pings with `lastSuccessfulUploadAt: null` or aged telemetry as `connected`/`15/15%`; `ingestMt5Batch` skipped advancing `lastDealSyncAt` and `lastOrderHistorySyncAt` on quiet polls with empty arrays; `+12h` upper window bound was added to `history_deals_get`/`history_orders_get` for broker server timezone safety.
6. **Opening Funding Deposit Double-Count & Header Scope Leakage:** `reconciliationSummary` and `/api/accounts` risked counting an MT5 opening initial deposit on top of `startingBalanceCents`, `prop-reconciliation.ts` called `invalidateCache` with an unsupported trailing `*`, and `TopBar` visually reset stale `localStorage` `selectedAccountId` on account switch/sign-out without clearing underlying query params.
7. **Cross-Instance Server Cache & 5-Minute React Query Stale Window:** Route caches (`accounts`, `trades`, `trades/[id]`, `dashboard`, `analytics`, `calendar`, `me`) used process-local TTLs without a DB MT5 version salt (`getUserMt5CacheVersion`), `ok()` lacked `Cache-Control: no-store`, and React Query defaulted to `staleTime: 5m` with `refetchOnMount: false` and no global `Mt5LiveSyncWatcher`.

### 7.2 Live Continuous Acceptance Results (Built `--onedir` EXE + Real `Neomaaa MT5 Terminal`)
All checks below executed against an isolated local standalone server (`http://127.0.0.1:3100`, `alphapips_test`) using an isolated temporary connector `--data-dir` (zero production Supabase or `%LOCALAPPDATA%\AlphaPips\MT5Connector` mutation):
1. **Live Terminal & Wizard Pairing (`Real terminal verification`):** Paired `alphapips-mt5-cli.exe` with `Neomaaa MT5 Terminal` (`****803`), confirmed mapping to `NEOM Test` (`$10,000.00`), verified Wizard Step 5 dispatched `POST /api/mt5/overview` (`action: "trigger_backfill"`, `rangePreset: "30d"`, `status: "queued"`) with **zero** simulator injection, and confirmed pre-sync UI honestly rendered `Connector Offline` (`25%`) instead of `Up to date`.
2. **Automatic GUI Worker Startup & Backfill (`Real terminal verification` + `Built-EXE test`):** Launched `AlphaPipsMT5Connector.exe` with `--data-dir <isolated>`, which automatically spawned child `alphapips-mt5-cli.exe worker` processes (`CREATE_NO_WINDOW`), consumed the queued `30d` backfill in under 2 seconds, ingested all `11` real broker deals (`+1,000,000` opening funding deposit cleanly excluded from post-opening cashflows + `5` reconstructed short trades on `XAUUSD`/`XAGUSD` summing to `-$44.40`), reconciled balance & equity to **`$9,955.60`** (`Reconciled ($0.00)`), updated `NEOM NOVA 1-Step 10K` (`-$44.40`, `2 / 4` trading days), and updated `Settings -> MT5`, `Accounts`, `Trades Log`, `Trade Detail`, `Dashboard`, `Prop Challenges`, and Header Switcher automatically without manual browser reload.
3. **Continuous Freshness, Restart Idempotency & Offline Transition (`Real terminal verification`):** Observed idle Chrome across ~31 seconds without page reload: `Completeness` rose automatically from `80%` to `90%` (`3 verified equity snapshots`) while all 9 freshness timestamps (`Heartbeat`, `Terminal Poll`, `Account Snap`, `Positions`, `Pending Orders`, `Order History`, `Deals`, `Ingestion ACK`, `Prop Recalc`) advanced live; restarted the daemon cleanly (`5` trades remained `5`, `0` duplicates); stopped the daemon and verified Chrome transitioned automatically to `Connector Offline` after exceeding the stale heartbeat threshold (`0` JS/console/HTTP 5xx errors across `478` requests).
4. **Clean Up Executed:** Temporary QA standalone process, temporary connector daemon, temporary QA data directory, and isolated QA user (`cmx9a4q9b0000whekv15z6pov`) were completely cleaned up and verified empty (`0` rows across all tables).

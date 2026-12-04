# AlphaPips MT5 Read-Only Connector (`connectors/alphapips-mt5`)

Strictly read-only Windows companion connector that attaches directly to your already logged-in MetaTrader 5 desktop terminal(s) via MetaQuotes' official Python `MetaTrader5` package, and streams executions, orders, live positions, equity snapshots, and symbol specifications to AlphaPips over signed HTTPS.

## Strictly Read-Only & Zero-Password Guarantee

1. **Zero Broker Password Storage:** Attaches via `mt5.initialize(path=...)` to an already logged-in MT5 desktop session. Never asks for or transmits broker master or investor passwords.
2. **Zero Trade Execution Capability:** Never calls `order_send`, `order_check`, or `order_calc_margin` anywhere in Python or AlphaPips backend code. Enforced both statically in [tests/test_connector.py](tests/test_connector.py) (`test_1_source_audit_enforces_strict_readonly_mt5_boundary`) and dynamically on the AlphaPips backend (`assertReadOnlyMt5Scopes`, `assertNoTradingExecutionOrPasswordPayload`).
3. **Outbound-Only TLS + HMAC Signing:** Communicates strictly outbound via HTTPS (HTTP allowed only for explicit loopback hosts `127.0.0.1` / `localhost` during local testing). Every request carries `Authorization: Bearer apmt5_...`, `X-AlphaPips-Device-Id`, `X-AlphaPips-Timestamp` (±300s replay guard), `X-AlphaPips-Request-Id`, and `X-AlphaPips-Signature` (`HMAC-SHA256` over `timestamp:requestId:sha256(body)`).
4. **Windows DPAPI Credential Storage:** Paired credentials (`credentials.vault.json`) are sealed on Windows using `CryptProtectData` (DPAPI) inside `%LOCALAPPDATA%\AlphaPips\MT5Connector`, and outbound tokens/signatures are redacted from `connector.log` via `RedactingFilter`.
5. **Account-Switch Integrity Lock:** If a paired MT5 terminal logs into a different broker/server/account login, `TerminalSyncWorker` checks `check_identity_lock` before heartbeats and pauses local ingestion immediately (`ACCOUNT_IDENTITY_MISMATCH`), preventing trades from cross-contaminating another AlphaPips account or Prop Challenge.

---

## Requirements & Python Version Note

- **Operating System:** Windows 10 / 11 (x64) with MetaTrader 5 desktop installed and logged into your trading account(s).
- **Python:** Tested and verified on Windows Python **3.14.3** (64-bit AMD64) using `MetaTrader5 5.0.6231` (`cp314-cp314-win_amd64` wheel) and `PyInstaller 6.22.3` inside a dedicated `.venv`. Python 3.10–3.14 x64 are supported.
- **Test Verification:** Verified both in headless mode (`16/16` unit/simulated tests OK, live test cleanly skipped) and locally against a real installed MT5 terminal (`17/17 OK` with `RUN_LIVE_MT5_LOCAL_TEST=1`).

---

## Architecture Overview

| Module | Role |
|---|---|
| `alphapips_mt5/discovery.py` | Discovers installed MT5 terminals from running `terminal64.exe` processes, `%APPDATA%\MetaQuotes\Terminal\*\origin.txt`, standard Program Files directories, and explicit `--terminal-path` flags. |
| `alphapips_mt5/mt5_adapter.py` | `RealMetaTrader5Adapter` (strictly read-only `terminal_info`, `account_info`, `symbols_get`, `symbol_info`, `orders_get`, `positions_get`, `history_orders_get`, `history_deals_get`) and deterministic `SimulatedMt5Adapter` for automated offline testing. |
| `alphapips_mt5/queue_store.py` | Persistent SQLite WAL queue (`sync_queue.sqlite3`) and watermark cursors preventing data loss during internet dropouts or laptop sleep, cleanly closing file handles per operation. |
| `alphapips_mt5/worker.py` | Per-terminal sync loop: pre-heartbeat identity lock verification, fast open-position/order polling, overlap catch-up window (`last_deal_cursor - 5m`), windowed historical backfill, and SL modification tracking. |
| `alphapips_mt5/manager.py` | `ConnectorSupervisor` launching isolated worker subprocesses (since MetaQuotes' `MetaTrader5` API binds one terminal per OS process) + optional `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` logon autostart (no Admin needed). |
| `alphapips_mt5/security.py` | Windows DPAPI vault, HTTPS validation, HMAC-SHA256 signer, and log redaction filter. |
| `alphapips_mt5/sync_client.py` | Standard-library `urllib` HTTPS JSON client with gzip payload encoding. |
| `alphapips_mt5/cli.py` | CLI commands (`discover`, `pair`, `worker`, `status`, `ui`) and lightweight Tkinter status/pairing UI (`launch_connector.bat`). |

---

## Step-by-Step Windows Installation & Pairing

1. Open terminal in `connectors/alphapips-mt5` and set up a dedicated virtual environment:
   ```powershell
   cd connectors\alphapips-mt5
   python -m venv .venv
   .\.venv\Scripts\Activate.ps1
   pip install -r requirements.txt
   ```
   Or launch the prebuilt Windows `--onedir` distribution directly at `dist\AlphaPipsMT5Connector\AlphaPipsMT5Connector.exe` (GUI) / `dist\AlphaPipsMT5Connector\alphapips-mt5-cli.exe` (CLI) without manually running Python.
2. Ensure your MetaTrader 5 desktop terminal(s) are open and logged into the broker account(s) you want AlphaPips to read.
3. Verify MT5 installation discovery:
   ```powershell
   $env:PYTHONPATH = (Get-Location).Path
   python -m alphapips_mt5.cli discover
   ```
   (Or with the packaged CLI executable: `.\dist\AlphaPipsMT5Connector\alphapips-mt5-cli.exe discover` and `.\dist\AlphaPipsMT5Connector\alphapips-mt5-cli.exe test-connection`.)
4. In AlphaPips (**Settings -> MetaTrader 5** or **Accounts -> MT5 Connections**), click **Generate Single-Use Pairing Code** (valid for 10 minutes).
5. Pair your connector (or launch the desktop UI via `launch_connector.bat`):
   ```powershell
   $env:PYTHONPATH = (Get-Location).Path
   python -m alphapips_mt5.cli pair --backend-url https://your-alphapips-url --code ABCD-EFGH-IJKL --terminal-path "C:\Program Files\Your Broker MT5\terminal64.exe"
   ```
6. Back in AlphaPips (**Settings -> MetaTrader 5**), map the discovered terminal to your target AlphaPips Trading Account and click **Confirm Account Mapping**, then **Save & Start Sync**.
7. Start synchronization (optionally backfilling the past 90 days first):
   ```powershell
   python -m alphapips_mt5.cli worker --terminal-path "C:\Program Files\Your Broker MT5\terminal64.exe" --backfill-days 90
   ```
   For multiple MT5 terminals simultaneously, run separate `--terminal-path` worker processes (or use `ConnectorSupervisor` in `alphapips_mt5.manager`), storing shared state under `--data-dir`.

---

## Standalone Windows `--onedir` Distribution

`build_exe.ps1` uses `AlphaPipsMT5Connector.spec` (`PyInstaller 6.22.3` in `--onedir` mode) to package a self-contained folder at `connectors\alphapips-mt5\dist\AlphaPipsMT5Connector\` containing:

- `AlphaPipsMT5Connector.exe` — Windowed Tkinter desktop status, live read-only MT5 check, and pairing UI
- `alphapips-mt5-cli.exe` — Console CLI sharing `_internal\` runtime dependencies (`MetaTrader5 5.0.6231`, `numpy`, `tkinter`, `sqlite3`)

---

## Running Connector Tests

```powershell
python -m unittest discover -s connectors/alphapips-mt5/tests -v
```

---

## Troubleshooting

- **"Failed to initialize MetaTrader 5 terminal":** Ensure the exact path to `terminal64.exe` matches your installed terminal, MT5 is open and running under the same Windows user session, and you are not mixing 32-bit Python with 64-bit `terminal64.exe`.
- **"Account identity mismatch / Wrong Account Paused":** You switched logins inside an already-paired MT5 terminal. Switch back to the mapped MT5 account or confirm the new account intentionally inside **Settings -> MetaTrader 5**.
- **"Mapping Required":** AlphaPips refuses to ingest deals until you explicitly map and confirm which AlphaPips account belongs to each broker terminal.
- **Revoking / Rotating Credentials:** Inside **Settings -> MetaTrader 5**, click **Rotate Token** or **Revoke Device** at any time to immediately invalidate credentials on the server.

---

## Clean Uninstallation

Run the uninstall helper to remove the optional HKCU Run startup entry and wipe local DPAPI credentials, SQLite queue, and logs from `%LOCALAPPDATA%\AlphaPips\MT5Connector`:

```powershell
powershell -ExecutionPolicy Bypass -File .\uninstall.ps1
```

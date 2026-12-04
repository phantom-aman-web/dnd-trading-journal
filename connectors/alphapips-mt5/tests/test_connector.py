import ast
import json
import os
import sqlite3
import struct
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from alphapips_mt5.discovery import DiscoveredTerminal, discover_mt5_terminals
from alphapips_mt5.manager import ConnectorSupervisor, _worker_base_command
from alphapips_mt5.mt5_adapter import (
    Mt5TerminalAdapter,
    RealMetaTrader5Adapter,
    SimulatedMt5Adapter,
    _clean_num_str,
)
from alphapips_mt5.queue_store import PersistentSyncQueue
from alphapips_mt5.security import (
    CredentialVault,
    build_signed_headers,
    redact_text,
    validate_backend_url,
)
from alphapips_mt5.sync_client import BackendTransportError
from alphapips_mt5.worker import TerminalSyncWorker


FORBIDDEN_MT5_TRADING_CALLS = {
    "order_send",
    "order_check",
    "order_calc_margin",
    "buy",
    "sell",
    "position_close",
    "positions_close",
    "order_close",
    "order_delete",
    "order_modify",
}


class FakeApiClient:
    def __init__(self, should_fail_ingest: bool = False, fail_with_status: int = 503):
        self.should_fail_ingest = should_fail_ingest
        self.should_fail_heartbeat_status: int | None = None
        self.fail_with_status = fail_with_status
        self.heartbeats = []
        self.ingested_batches = []
        self.should_sync = True
        self.paused = False

    def send_heartbeat(self, device_id, device_token, signing_secret, payload):
        if self.should_fail_heartbeat_status is not None:
            raise BackendTransportError(self.should_fail_heartbeat_status, "Unauthorized or revoked device credential")
        self.heartbeats.append(payload)
        return {
            "serverTimeUtc": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
            "terminals": [
                {
                    "connectionId": payload["terminals"][0].get("connectionId") or "conn_sim_1",
                    "accountId": "acct_sim_1",
                    "identityStatus": "confirmed",
                    "connectionStatus": "connected",
                    "shouldSync": self.should_sync,
                    "syncPaused": self.paused,
                    "shouldAutoBackfill": getattr(self, "should_auto_backfill", False),
                    "pendingBackfills": list(getattr(self, "pending_backfills", [])),
                    "config": {
                        "positionPollSec": 2,
                        "orderPollSec": 2,
                        "accountPollSec": 3,
                        "historyPollSec": 5,
                    },
                }
            ],
        }

    def send_ingest_batch(self, device_id, device_token, signing_secret, payload):
        if self.should_fail_ingest:
            raise BackendTransportError(self.fail_with_status, "Backend temporarily unavailable")
        self.ingested_batches.append(payload)
        return {"alreadyProcessed": False, "acknowledgedCount": len(payload.get("deals") or [])}


def _make_worker(tmp_dir: Path, adapter: Mt5TerminalAdapter, api: FakeApiClient, path: str = r"C:\Maven\terminal64.exe"):
    q = PersistentSyncQueue(tmp_dir / "q.sqlite3")
    w = TerminalSyncWorker(
        adapter=adapter,
        api_client=api,
        queue=q,
        device_id="d1",
        device_token="apmt5_live_abc",
        signing_secret="sec",
        terminal_path=path,
    )
    return q, w


class ConnectorUnitAndSimulatedTests(unittest.TestCase):
    def test_01_python_314_and_dependency_compatibility(self):
        self.assertGreaterEqual(sys.version_info[:2], (3, 10))
        self.assertEqual(struct.calcsize("P") * 8, 64)
        # Verify clean numeric normalization (e.g. 1e-05 -> "0.00001")
        self.assertEqual(_clean_num_str(1e-05), "0.00001")
        self.assertEqual(_clean_num_str(100000.0), "100000")

        # When executed inside the dedicated venv (.venv), MetaTrader5 & PyInstaller must import cleanly
        if ".venv" in sys.executable.lower():
            import MetaTrader5 as mt5  # type: ignore
            import PyInstaller  # type: ignore
            import numpy  # type: ignore
            import tkinter  # noqa: F401

            self.assertTrue(hasattr(mt5, "initialize"))
            self.assertTrue(hasattr(mt5, "terminal_info"))
            self.assertTrue(hasattr(mt5, "version"))
            self.assertTrue(hasattr(mt5, "account_info"))
            self.assertTrue(hasattr(mt5, "positions_get"))
            self.assertTrue(hasattr(mt5, "orders_get"))
            self.assertTrue(hasattr(mt5, "history_orders_get"))
            self.assertTrue(hasattr(mt5, "history_deals_get"))
            self.assertTrue(hasattr(mt5, "symbol_info"))
            self.assertTrue(hasattr(mt5, "shutdown"))
            self.assertTrue(bool(getattr(PyInstaller, "__version__", "")))
            self.assertTrue(bool(getattr(numpy, "__version__", "")))

    def test_02_strict_readonly_ast_and_adapter_boundary(self):
        pkg_files = list((ROOT / "alphapips_mt5").glob("*.py")) + [ROOT / "launcher_entry.py"]
        self.assertGreaterEqual(len(pkg_files), 8)

        for py_file in pkg_files:
            source = py_file.read_text(encoding="utf-8")
            tree = ast.parse(source, filename=str(py_file))
            for node in ast.walk(tree):
                if isinstance(node, ast.Call):
                    if isinstance(node.func, ast.Attribute):
                        self.assertNotIn(
                            node.func.attr,
                            (FORBIDDEN_MT5_TRADING_CALLS - {"buy", "sell"}) | {"login"},
                            f"Forbidden trading/login call {node.func.attr} found in {py_file}",
                        )
                    elif isinstance(node.func, ast.Name):
                        self.assertNotIn(
                            node.func.id,
                            {"order_send", "order_check", "order_calc_margin"},
                            f"Forbidden function call {node.func.id} found in {py_file}",
                        )
                elif isinstance(node, ast.Attribute):
                    self.assertNotIn(
                        node.attr,
                        {"order_send", "order_check", "order_calc_margin"},
                        f"Forbidden MT5 attribute {node.attr} referenced in {py_file}",
                    )
            self.assertNotIn("mt5.login(", source, f"Stored credential login forbidden in {py_file}")
            self.assertNotIn("mt5.order_send", source, f"mt5.order_send forbidden in {py_file}")

        # Verify RealMetaTrader5Adapter surface exposes zero trade execution methods
        adapter_methods = {m for m in dir(RealMetaTrader5Adapter) if not m.startswith("_")}
        self.assertFalse(adapter_methods & FORBIDDEN_MT5_TRADING_CALLS)
        self.assertNotIn("login", adapter_methods)

    def test_03_https_redaction_dpapi_and_corrupt_vault(self):
        self.assertEqual(validate_backend_url("https://app.alphapips.io/"), "https://app.alphapips.io")
        self.assertEqual(validate_backend_url("http://127.0.0.1:3100/"), "http://127.0.0.1:3100")
        with self.assertRaises(ValueError):
            validate_backend_url("http://app.alphapips.io")

        headers = build_signed_headers(
            "dev_1", "apmt5_live_abcdef0123456789abcdef", "secretkey", '{"test":1}', timestamp_sec=1700000000
        )
        self.assertEqual(headers["X-AlphaPips-Device-Id"], "dev_1")
        self.assertEqual(len(headers["X-AlphaPips-Signature"]), 64)

        redacted = redact_text("Auth Bearer apmt5_live_1234567890abcdef failed")
        self.assertNotIn("1234567890abcdef", redacted)

        with tempfile.TemporaryDirectory() as tmp:
            vault_path = Path(tmp) / "creds.vault.json"
            vault = CredentialVault(vault_path)
            self.assertIsNone(vault.load())
            vault.save({"deviceId": "d1", "deviceToken": "apmt5_live_deadbeef", "signingSecret": "sec123"})
            raw_on_disk = vault_path.read_text(encoding="utf-8")
            self.assertNotIn("apmt5_live_deadbeef", raw_on_disk)
            if sys.platform == "win32":
                self.assertIn("windows_dpapi_current_user", raw_on_disk)
            loaded = vault.load()
            self.assertEqual(loaded["deviceToken"], "apmt5_live_deadbeef")

            # Corrupted vault JSON raises explicit decode error instead of silent bypass
            vault_path.write_text("{corrupt_json", encoding="utf-8")
            with self.assertRaises(Exception):
                vault.load()

    def test_04_terminal_discovery_multiple_paths_missing_and_empty_roots(self):
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            maven_dir = base / "Maven MT5"
            neo_dir = base / "Neo Nova MT5"
            maven_dir.mkdir()
            neo_dir.mkdir()
            (maven_dir / "terminal64.exe").write_text("", encoding="utf-8")
            (neo_dir / "terminal64.exe").write_text("", encoding="utf-8")

            missing_exe = str(base / "NonExistent" / "terminal64.exe")
            found = discover_mt5_terminals(
                manual_paths=[missing_exe, str(maven_dir)],
                extra_roots=[str(base)],
                appdata_override=str(base / "empty_appdata"),
                include_running=False,
            )
            self.assertTrue(any("Maven MT5" in t.terminal_path and t.exists for t in found))
            self.assertTrue(any("Neo Nova MT5" in t.terminal_path and t.exists for t in found))
            self.assertTrue(any(not t.exists for t in found if t.discovery_source == "manual"))
            # Case-insensitive path deduplication check (Maven MT5 appears once despite manual dir + scan)
            maven_matches = [t for t in found if "maven mt5" in t.terminal_path.lower()]
            self.assertEqual(len(maven_matches), 1)

            # Empty discovery returns empty list cleanly when no installations exist
            none_found = discover_mt5_terminals(
                manual_paths=[],
                extra_roots=[str(base / "nowhere")],
                appdata_override=str(base / "empty_appdata"),
                include_running=False,
            )
            self.assertEqual(none_found, [])

    def test_05_multi_terminal_workers_and_supervisor_lifecycle(self):
        with tempfile.TemporaryDirectory() as tmp:
            tmp_path = Path(tmp)
            q = PersistentSyncQueue(tmp_path / "multi.sqlite3")
            api = FakeApiClient()
            t0 = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)

            a1 = SimulatedMt5Adapter(
                {
                    "terminal": {"path": r"C:\Maven\terminal64.exe", "connected": True, "build": "4620"},
                    "account": {"login": "1001", "company": "Maven", "server": "M-Live", "currency": "USD", "balance_cents": 500000, "equity_cents": 500000, "credit_cents": 0, "floating_pnl_cents": 0},
                    "positions": [],
                    "pending_orders": [],
                    "deals": [],
                    "historical_orders": [],
                }
            )
            a2 = SimulatedMt5Adapter(
                {
                    "terminal": {"path": r"C:\NeoNova\terminal64.exe", "connected": True, "build": "4620"},
                    "account": {"login": "2002", "company": "Neo Nova", "server": "N-Live", "currency": "USD", "balance_cents": 1000000, "equity_cents": 1000000, "credit_cents": 0, "floating_pnl_cents": 0},
                    "positions": [],
                    "pending_orders": [],
                    "deals": [],
                    "historical_orders": [],
                }
            )
            w1 = TerminalSyncWorker(adapter=a1, api_client=api, queue=q, device_id="d1", device_token="apmt5_live_1", signing_secret="s1", terminal_path=r"C:\Maven\terminal64.exe")
            w2 = TerminalSyncWorker(adapter=a2, api_client=api, queue=q, device_id="d1", device_token="apmt5_live_1", signing_secret="s1", terminal_path=r"C:\NeoNova\terminal64.exe")

            self.assertTrue(w1.initialize_terminal())
            self.assertTrue(w2.initialize_terminal())
            self.assertEqual(w1.poll_once(now_ts=t0.timestamp(), force_all=True)["status"], "ok")
            self.assertEqual(w2.poll_once(now_ts=t0.timestamp(), force_all=True)["status"], "ok")

            self.assertEqual(q.get_cursor(w1.terminal_key)["paired_identity_key"], "maven|m-live|1001")
            self.assertEqual(q.get_cursor(w2.terminal_key)["paired_identity_key"], "neo nova|n-live|2002")

            sup = ConnectorSupervisor()
            sup.register_terminal(r"C:\Maven\terminal64.exe", tmp_path, "http://127.0.0.1:3100")
            sup.register_terminal(r"C:\NeoNova\terminal64.exe", tmp_path, "http://127.0.0.1:3100")
            self.assertEqual(len(sup.workers), 2)
            sup.stop_all()

    def test_06_mt5_initialization_failure(self):
        with tempfile.TemporaryDirectory() as tmp:
            api = FakeApiClient()
            q, w = _make_worker(Path(tmp), SimulatedMt5Adapter({"fail_init": True}), api)
            self.assertFalse(w.initialize_terminal())
            err = q.get_cursor(w.terminal_key)["last_error"]
            self.assertIn("MT5 init error", err)

    def test_07_account_switch_detection_locks_sync(self):
        with tempfile.TemporaryDirectory() as tmp:
            api = FakeApiClient()
            t0 = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
            adapter = SimulatedMt5Adapter(
                {
                    "terminal": {"path": r"C:\Maven\terminal64.exe", "connected": True, "build": "4620"},
                    "account": {"login": "55001", "company": "Maven", "server": "M-Live", "currency": "USD", "balance_cents": 500000, "equity_cents": 500000, "credit_cents": 0, "floating_pnl_cents": 0},
                    "positions": [], "pending_orders": [], "deals": [], "historical_orders": [],
                }
            )
            q, w = _make_worker(Path(tmp), adapter, api)
            w.initialize_terminal()
            self.assertEqual(w.poll_once(now_ts=t0.timestamp(), force_all=True)["status"], "ok")

            adapter.data["account"]["login"] = "99999"
            res_switch = w.poll_once(now_ts=t0.timestamp() + 20, force_all=True)
            self.assertEqual(res_switch["status"], "account_switched")
            self.assertIn("55001", res_switch["error"])
            self.assertEqual(len(api.ingested_batches), 1)  # Blocked switched ingestion!

    def test_08_invalid_terminal_account_state(self):
        with tempfile.TemporaryDirectory() as tmp:
            api = FakeApiClient()
            t0 = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
            adapter = SimulatedMt5Adapter(
                {
                    "terminal": {"path": r"C:\Maven\terminal64.exe", "connected": True, "build": "4620"},
                    "account": {"login": "", "company": "Maven", "server": "M-Live", "currency": "USD", "balance_cents": 0, "equity_cents": 0, "credit_cents": 0, "floating_pnl_cents": 0},
                    "positions": [], "pending_orders": [], "deals": [], "historical_orders": [],
                }
            )
            q, w = _make_worker(Path(tmp), adapter, api)
            w.initialize_terminal()
            res = w.poll_once(now_ts=t0.timestamp(), force_all=True)
            self.assertEqual(res["status"], "invalid_account_state")
            self.assertIn("without valid logged-in account", q.get_cursor(w.terminal_key)["last_error"])

    def test_09_disconnect_and_reconnection_recovery(self):
        with tempfile.TemporaryDirectory() as tmp:
            api = FakeApiClient()
            t0 = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
            adapter = SimulatedMt5Adapter(
                {
                    "terminal": {"path": r"C:\Maven\terminal64.exe", "connected": True, "build": "4620"},
                    "account": {"login": "55001", "company": "Maven", "server": "M-Live", "currency": "USD", "balance_cents": 500000, "equity_cents": 500000, "credit_cents": 0, "floating_pnl_cents": 0},
                    "positions": [], "pending_orders": [], "deals": [], "historical_orders": [],
                }
            )
            q, w = _make_worker(Path(tmp), adapter, api)
            w.initialize_terminal()
            self.assertEqual(w.poll_once(now_ts=t0.timestamp(), force_all=True)["status"], "ok")

            adapter.data["terminal"]["connected"] = False
            self.assertEqual(w.poll_once(now_ts=t0.timestamp() + 10, force_all=True)["status"], "terminal_disconnected")

            # Reconnect and deliver new snapshot
            adapter.data["terminal"]["connected"] = True
            self.assertEqual(w.poll_once(now_ts=t0.timestamp() + 25, force_all=True)["status"], "ok")
            self.assertEqual(len(api.ingested_batches), 2)

    def test_10_history_pagination_windowed_backfill(self):
        with tempfile.TemporaryDirectory() as tmp:
            api = FakeApiClient()
            t1 = datetime(2026, 10, 15, 10, 0, tzinfo=timezone.utc)
            t2 = datetime(2026, 11, 20, 10, 0, tzinfo=timezone.utc)
            end = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
            adapter = SimulatedMt5Adapter(
                {
                    "terminal": {"path": r"C:\Maven\terminal64.exe", "connected": True, "build": "4620"},
                    "account": {"login": "55001", "company": "Maven", "server": "M-Live", "currency": "USD", "balance_cents": 500000, "equity_cents": 500000, "credit_cents": 0, "floating_pnl_cents": 0},
                    "deals": [
                        {"dealTicket": "W1", "orderTicket": "O1", "positionId": "P1", "symbol": "EURUSD", "dealType": "buy", "entryKind": "in", "volume": "0.10", "price": "1.10", "executionTimeUtc": t1.isoformat(), "profitCents": 0, "commissionCents": -100, "swapCents": 0, "feeCents": 0},
                        {"dealTicket": "W2", "orderTicket": "O2", "positionId": "P2", "symbol": "EURUSD", "dealType": "buy", "entryKind": "in", "volume": "0.10", "price": "1.11", "executionTimeUtc": t2.isoformat(), "profitCents": 0, "commissionCents": -100, "swapCents": 0, "feeCents": 0},
                    ],
                    "symbols": {"EURUSD": {"brokerSymbol": "EURUSD", "contractSize": "100000", "tickSize": "0.00001", "profitCurrency": "USD", "digits": 5}},
                }
            )
            q, w = _make_worker(Path(tmp), adapter, api)
            w.initialize_terminal()
            bf = w.run_backfill_windowed(datetime(2026, 10, 1, 0, 0, tzinfo=timezone.utc), end, window_days=30, range_preset="90d")
            self.assertEqual(bf["windows"], 3)
            self.assertEqual(len(api.ingested_batches), 3)
            self.assertEqual(api.ingested_batches[-1]["backfillProgress"]["status"], "completed")
            self.assertEqual(api.ingested_batches[-1]["backfillProgress"]["windowsCompleted"], 3)

    def test_11_partial_exit_and_initial_stop_preservation(self):
        with tempfile.TemporaryDirectory() as tmp:
            api = FakeApiClient()
            t0 = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
            adapter = SimulatedMt5Adapter(
                {
                    "terminal": {"path": r"C:\Maven\terminal64.exe", "connected": True, "build": "4620"},
                    "account": {"login": "55001", "company": "Maven", "server": "M-Live", "currency": "USD", "balance_cents": 500000, "equity_cents": 504000, "credit_cents": 0, "floating_pnl_cents": 4000},
                    "positions": [
                        {
                            "positionId": "PART-1",
                            "ticket": "PART-1",
                            "symbol": "EURUSD",
                            "direction": "long",
                            "volumeInitial": "0.20",
                            "volumeCurrent": "0.10",
                            "openPrice": "1.10000",
                            "currentPrice": "1.10400",
                            "stopLoss": "1.09500",
                            "takeProfit": "1.11000",
                            "floatingPnlCents": 4000,
                            "swapCents": 0,
                            "openTimeUtc": t0.isoformat(),
                        }
                    ],
                    "deals": [
                        {"dealTicket": "PD1", "orderTicket": "PO1", "positionId": "PART-1", "symbol": "EURUSD", "dealType": "buy", "entryKind": "in", "volume": "0.20", "price": "1.10000", "executionTimeUtc": t0.isoformat(), "profitCents": 0, "commissionCents": -200, "swapCents": 0, "feeCents": 0},
                        {"dealTicket": "PD2", "orderTicket": "PO2", "positionId": "PART-1", "symbol": "EURUSD", "dealType": "sell", "entryKind": "out", "volume": "0.10", "price": "1.10400", "executionTimeUtc": (t0 + timedelta(minutes=10)).isoformat(), "profitCents": 4000, "commissionCents": -100, "swapCents": 0, "feeCents": 0},
                    ],
                }
            )
            q, w = _make_worker(Path(tmp), adapter, api)
            w.initialize_terminal()
            t_poll1 = (t0 + timedelta(minutes=10, seconds=5)).timestamp()
            w.poll_once(now_ts=t_poll1, force_all=True)
            # Move trailing SL to breakeven on second poll -> initialStopLoss must remain captured only once on first observation!
            adapter.data["positions"][0]["stopLoss"] = "1.10000"
            w.poll_once(now_ts=t_poll1 + 20, force_all=True)

            self.assertEqual(api.ingested_batches[0]["openPositions"][0]["initialStopLoss"], "1.09500")
            self.assertNotIn("initialStopLoss", api.ingested_batches[1]["openPositions"][0])
            self.assertEqual(len(api.ingested_batches[0]["deals"]), 2)

    def test_12_durable_sqlite_wal_queue_persists_across_restart(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_file = Path(tmp) / "restart_q.sqlite3"
            api_down = FakeApiClient(should_fail_ingest=True, fail_with_status=503)
            t0 = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
            adapter = SimulatedMt5Adapter(
                {
                    "terminal": {"path": r"C:\Maven\terminal64.exe", "connected": True, "build": "4620"},
                    "account": {"login": "55001", "company": "Maven", "server": "M-Live", "currency": "USD", "balance_cents": 500000, "equity_cents": 500000, "credit_cents": 0, "floating_pnl_cents": 0},
                }
            )
            q1 = PersistentSyncQueue(db_file)
            w1 = TerminalSyncWorker(adapter=adapter, api_client=api_down, queue=q1, device_id="d1", device_token="apmt5_live_abc", signing_secret="sec", terminal_path=r"C:\Maven\terminal64.exe")
            w1.initialize_terminal()
            w1.poll_once(now_ts=t0.timestamp(), force_all=True)
            self.assertEqual(q1.queue_stats()["queued"], 1)

            # Simulate clean process restart reading exact same SQLite WAL database
            api_up = FakeApiClient(should_fail_ingest=False)
            q2 = PersistentSyncQueue(db_file)
            w2 = TerminalSyncWorker(adapter=adapter, api_client=api_up, queue=q2, device_id="d1", device_token="apmt5_live_abc", signing_secret="sec", terminal_path=r"C:\Maven\terminal64.exe")
            w2.initialize_terminal()
            res = w2.poll_once(now_ts=t0.timestamp() + 60, force_all=True)
            self.assertGreaterEqual(res["flushed"]["sent"], 1)
            self.assertEqual(q2.queue_stats()["queued"], 0)

    def test_13_retry_after_lost_http_response_preserves_batch_and_request_id(self):
        with tempfile.TemporaryDirectory() as tmp:
            api = FakeApiClient(should_fail_ingest=True, fail_with_status=504)
            t0 = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
            adapter = SimulatedMt5Adapter(
                {
                    "terminal": {"path": r"C:\Maven\terminal64.exe", "connected": True, "build": "4620"},
                    "account": {"login": "55001", "company": "Maven", "server": "M-Live", "currency": "USD", "balance_cents": 500000, "equity_cents": 500000, "credit_cents": 0, "floating_pnl_cents": 0},
                }
            )
            q, w = _make_worker(Path(tmp), adapter, api)
            w.initialize_terminal()
            w.poll_once(now_ts=t0.timestamp(), force_all=True)
            queued_before = q.get_due_batches(t0.timestamp() + 100)[0]
            orig_batch_id = queued_before["batch_id"]
            orig_req_id = queued_before["request_id"]

            api.should_fail_ingest = False
            flushed = w.flush_queue(now_ts=t0.timestamp() + 100)
            self.assertEqual(flushed["sent"], 1)
            self.assertEqual(api.ingested_batches[0]["batchId"], orig_batch_id)
            self.assertEqual(api.ingested_batches[0]["requestId"], orig_req_id)

    def test_14_token_revocation_halts_sync_immediately(self):
        with tempfile.TemporaryDirectory() as tmp:
            api = FakeApiClient(should_fail_ingest=True, fail_with_status=401)
            t0 = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
            adapter = SimulatedMt5Adapter(
                {
                    "terminal": {"path": r"C:\Maven\terminal64.exe", "connected": True, "build": "4620"},
                    "account": {"login": "55001", "company": "Maven", "server": "M-Live", "currency": "USD", "balance_cents": 500000, "equity_cents": 500000, "credit_cents": 0, "floating_pnl_cents": 0},
                }
            )
            q, w = _make_worker(Path(tmp), adapter, api)
            w.initialize_terminal()
            w.poll_once(now_ts=t0.timestamp(), force_all=True)
            self.assertTrue(w.paused)
            self.assertFalse(w.should_sync_from_server)
            self.assertIn("revoked or expired", q.get_cursor(w.terminal_key)["last_error"])

            # Heartbeat returning 401 also halts cleanly
            api.should_fail_heartbeat_status = 403
            res_hb = w.poll_once(now_ts=t0.timestamp() + 30, force_all=True)
            self.assertEqual(res_hb["status"], "auth_revoked")

    def test_15_corrupt_queue_row_does_not_block_healthy_batches(self):
        with tempfile.TemporaryDirectory() as tmp:
            q_path = Path(tmp) / "corrupt_q.sqlite3"
            api = FakeApiClient()
            t0 = datetime(2026, 12, 1, 10, 0, tzinfo=timezone.utc)
            adapter = SimulatedMt5Adapter(
                {
                    "terminal": {"path": r"C:\Maven\terminal64.exe", "connected": True, "build": "4620"},
                    "account": {"login": "55001", "company": "Maven", "server": "M-Live", "currency": "USD", "balance_cents": 500000, "equity_cents": 500000, "credit_cents": 0, "floating_pnl_cents": 0},
                }
            )
            q = PersistentSyncQueue(q_path)
            # Inject corrupt payload row manually
            c = sqlite3.connect(str(q_path))
            try:
                with c:
                    c.execute(
                        "INSERT INTO outbound_batches (batch_id, request_id, connection_id, payload_json, attempts, next_attempt_epoch, status, created_at) "
                        "VALUES ('bad_1', 'bad_r_1', 'conn_1', '{not_valid_json', 0, 0, 'pending', '2026-01-01T00:00:00Z')"
                    )
            finally:
                c.close()
            w = TerminalSyncWorker(adapter=adapter, api_client=api, queue=q, device_id="d1", device_token="apmt5_live_abc", signing_secret="sec", terminal_path=r"C:\Maven\terminal64.exe")
            w.initialize_terminal()
            res = w.poll_once(now_ts=t0.timestamp(), force_all=True)
            self.assertEqual(res["status"], "ok")
            self.assertEqual(len(api.ingested_batches), 1)
            self.assertEqual(q.queue_stats()["corrupt"], 1)
            self.assertEqual(q.queue_stats()["queued"], 0)

    def test_16_clean_shutdown(self):
        with tempfile.TemporaryDirectory() as tmp:
            api = FakeApiClient()
            adapter = SimulatedMt5Adapter({"terminal": {"path": r"C:\Maven\terminal64.exe", "connected": True}})
            q, w = _make_worker(Path(tmp), adapter, api)
            self.assertTrue(w.initialize_terminal())
            w.shutdown_terminal()
            self.assertTrue(adapter.shutdown_called)
            # Temporary directory exits cleanly with zero locked SQLite handles on Windows

    def test_17_frozen_supervisor_command_resolution_and_manager_flags(self):
        base_py = _worker_base_command()
        self.assertEqual(base_py[1:], ["-m", "alphapips_mt5.cli"])

        with tempfile.TemporaryDirectory() as tmp:
            exe_dir = Path(tmp)
            gui_exe = exe_dir / "AlphaPipsMT5Connector.exe"
            cli_exe = exe_dir / "alphapips-mt5-cli.exe"
            gui_exe.write_bytes(b"stub")
            cli_exe.write_bytes(b"stub")

            orig_frozen = getattr(sys, "frozen", None)
            orig_exe = sys.executable
            try:
                sys.frozen = True  # type: ignore[attr-defined]
                sys.executable = str(gui_exe)
                frozen_cmd = _worker_base_command()
                self.assertEqual(frozen_cmd, [str(cli_exe)])
            finally:
                if orig_frozen is None:
                    delattr(sys, "frozen")
                else:
                    sys.frozen = orig_frozen  # type: ignore[attr-defined]
                sys.executable = orig_exe

            sup = ConnectorSupervisor()
            sup.register_terminal(
                r"C:\Neomaaa\terminal64.exe",
                Path(tmp),
                "https://alphapips.example.com",
                backfill_days=30,
                connection_id="conn_xyz",
            )
            proc = sup.workers[r"C:\Neomaaa\terminal64.exe"]
            self.assertIn("worker", proc.cmd)
            self.assertIn("--connection-id", proc.cmd)
            self.assertIn("conn_xyz", proc.cmd)
            self.assertIn("--backfill-days", proc.cmd)
            self.assertIn("30", proc.cmd)

    def test_18_queued_and_auto_backfill_execution_and_iso_z_timestamps(self):
        with tempfile.TemporaryDirectory() as tmp:
            now_dt = datetime.now(timezone.utc)
            deal_ts = (now_dt - timedelta(hours=2)).isoformat().replace("+00:00", "Z")
            adapter = SimulatedMt5Adapter(
                {
                    "terminal": {"path": r"C:\Maven\terminal64.exe", "connected": True, "build": "4620"},
                    "account": {"login": "803", "company": "Neomaaa Ltd", "server": "Neomaaa-global", "currency": "USD", "balance_cents": 995560, "equity_cents": 995560, "credit_cents": 0, "floating_pnl_cents": 0},
                    "positions": [],
                    "pending_orders": [],
                    "deals": [
                        {
                            "dealTicket": "7001",
                            "positionId": "6001",
                            "orderTicket": "5001",
                            "symbol": "EURUSD",
                            "dealType": "buy",
                            "entryType": "in",
                            "executionTimeUtc": deal_ts,
                            "volumeLots": "0.1",
                            "price": "1.1",
                            "commissionCents": -50,
                            "swapCents": 0,
                            "feeCents": 0,
                            "profitCents": 0,
                        }
                    ],
                    "historical_orders": [],
                }
            )
            api = FakeApiClient()
            api.pending_backfills = [  # type: ignore[attr-defined]
                {"id": "bf_srv_1", "rangePreset": "30d", "fromDateUtc": None, "toDateUtc": None}
            ]
            api.should_auto_backfill = True  # type: ignore[attr-defined]
            q, w = _make_worker(Path(tmp), adapter, api)
            self.assertTrue(w.initialize_terminal())
            try:
                now_ts = now_dt.timestamp()
                w.poll_once(now_ts=now_ts, force_all=False)
                # Server-queued backfill should produce at least one batch tagged with bf_srv_1
                bf_batches = [
                    b
                    for b in api.ingested_batches
                    if (b.get("backfillProgress") or {}).get("backfillRunId") == "bf_srv_1"
                ]
                self.assertGreaterEqual(len(bf_batches), 1)
                for b in api.ingested_batches:
                    self.assertTrue(str(b["sentAtUtc"]).endswith("Z"))
                    self.assertTrue(str(b.get("terminalPollAtUtc", "")).endswith("Z"))
                cur = q.get_cursor(w.terminal_key)
                self.assertIsNotNone(cur)
                self.assertTrue(bool(cur.get("last_backfill_done_at_utc")))
                self.assertTrue(bool(cur.get("last_ack_at_utc")))

                # Next tick must not re-run the already-handled bf_srv_1 job or redundant auto-backfill
                before_count = len(api.ingested_batches)
                api.pending_backfills = [  # type: ignore[attr-defined]
                    {"id": "bf_srv_1", "rangePreset": "30d", "fromDateUtc": None, "toDateUtc": None}
                ]
                w.poll_once(now_ts=now_ts + 25.0, force_all=False)
                self.assertFalse(
                    any(
                        (b.get("backfillProgress") or {}).get("backfillRunId") == "bf_srv_1"
                        for b in api.ingested_batches[before_count:]
                    )
                )
            finally:
                w.shutdown_terminal()

    def test_19_cursor_does_not_advance_until_upload_ack_and_recovers(self):
        with tempfile.TemporaryDirectory() as tmp:
            now_dt = datetime.now(timezone.utc)
            deal_ts = (now_dt - timedelta(hours=1)).isoformat().replace("+00:00", "Z")
            adapter = SimulatedMt5Adapter(
                {
                    "terminal": {"path": r"C:\Maven\terminal64.exe", "connected": True, "build": "4620"},
                    "account": {"login": "803", "company": "Neomaaa Ltd", "server": "Neomaaa-global", "currency": "USD", "balance_cents": 995560, "equity_cents": 995560, "credit_cents": 0, "floating_pnl_cents": 0},
                    "positions": [],
                    "pending_orders": [],
                    "deals": [
                        {
                            "dealTicket": "7002",
                            "positionId": "6002",
                            "orderTicket": "5002",
                            "symbol": "EURUSD",
                            "dealType": "sell",
                            "entryType": "out",
                            "executionTimeUtc": deal_ts,
                            "volumeLots": "0.1",
                            "price": "1.105",
                            "commissionCents": 0,
                            "swapCents": 0,
                            "feeCents": 0,
                            "profitCents": 5000,
                        }
                    ],
                    "historical_orders": [],
                }
            )
            api = FakeApiClient(should_fail_ingest=True, fail_with_status=503)
            q, w = _make_worker(Path(tmp), adapter, api)
            self.assertTrue(w.initialize_terminal())
            try:
                t0 = now_dt.timestamp()
                w.poll_once(now_ts=t0, force_all=True)
                # Upload failed, so deals must remain queued in SQLite and cursor MUST stay empty
                stats_failed = q.queue_stats()
                self.assertGreaterEqual(stats_failed["queued"], 1)
                self.assertGreaterEqual(stats_failed["retrying"], 1)
                cur_before = q.get_cursor(w.terminal_key)
                self.assertIsNotNone(cur_before)
                self.assertFalse(bool(cur_before.get("last_deal_cursor_utc")))
                self.assertTrue(bool(cur_before.get("last_error")))

                # Restore backend availability -> retry flush succeeds and advances cursor + ack
                api.should_fail_ingest = False
                w.poll_once(now_ts=t0 + 60.0, force_all=True)
                self.assertEqual(q.queue_stats()["queued"], 0)
                cur_after = q.get_cursor(w.terminal_key)
                self.assertIsNotNone(cur_after)
                self.assertTrue(bool(cur_after.get("last_deal_cursor_utc")))
                self.assertTrue(bool(cur_after.get("last_ack_at_utc")))
            finally:
                w.shutdown_terminal()

    def test_20_server_sync_preferences_directives_and_revocation_vault_cleanup(self):
        with tempfile.TemporaryDirectory() as tmp:
            now_dt = datetime.now(timezone.utc)
            deal_ts = (now_dt - timedelta(minutes=20)).isoformat().replace("+00:00", "Z")
            adapter = SimulatedMt5Adapter(
                {
                    "terminal": {"path": r"C:\Maven\terminal64.exe", "connected": True, "build": "4620"},
                    "account": {"login": "804", "company": "Maven Markets Ltd", "server": "Maven-Live01", "currency": "USD", "balance_cents": 500000, "equity_cents": 500000, "credit_cents": 0, "floating_pnl_cents": 0},
                    "positions": [
                        {"positionId": "P1", "ticket": "T1", "symbol": "BTCUSD", "direction": "long", "volumeInitial": "0.1", "volumeCurrent": "0.1", "openPrice": "95000", "currentPrice": "95100", "openTimeUtc": deal_ts, "floatingPnlCents": 1000, "swapCents": 0},
                        {"positionId": "P2", "ticket": "T2", "symbol": "EURUSD", "direction": "long", "volumeInitial": "0.1", "volumeCurrent": "0.1", "openPrice": "1.1000", "currentPrice": "1.1010", "openTimeUtc": deal_ts, "floatingPnlCents": 1000, "swapCents": 0, "magicNumber": "999"},
                        {"positionId": "P3", "ticket": "T3", "symbol": "XAUUSD", "direction": "long", "volumeInitial": "0.1", "volumeCurrent": "0.1", "openPrice": "2650", "currentPrice": "2655", "openTimeUtc": deal_ts, "floatingPnlCents": 5000, "swapCents": 0, "magicNumber": "100"},
                    ],
                    "pending_orders": [
                        {"orderTicket": "O1", "symbol": "XAUUSD", "orderType": "buy_limit", "side": "buy", "isPending": True, "state": "placed", "volumeInitial": "0.1", "volumeCurrent": "0.1", "priceOpen": "2640", "timeSetupUtc": deal_ts}
                    ],
                    "deals": [
                        {"dealTicket": "D1", "positionId": "P3", "symbol": "XAUUSD", "dealType": "buy", "entryType": "in", "executionTimeUtc": deal_ts, "volumeLots": "0.1", "price": "2650", "profitCents": 0},
                    ],
                    "historical_orders": [],
                }
            )
            api = FakeApiClient()
            api.config_override = {  # type: ignore[attr-defined]
                "syncLivePositions": True,
                "importPendingOrders": False,
                "autoImportHistorical": False,
                "excludedSymbols": ["BTCUSD"],
                "excludedMagicNumbers": ["999"],
            }
            orig_hb = api.send_heartbeat

            def custom_hb(did, dtok, sec, body):
                res = orig_hb(did, dtok, sec, body)
                res["terminals"][0]["config"].update(api.config_override)
                return res

            api.send_heartbeat = custom_hb  # type: ignore[method-assign]
            revoked_flag = {"cleared": False}
            q, w = _make_worker(Path(tmp), adapter, api)
            w.on_revoked = lambda: revoked_flag.__setitem__("cleared", True)
            self.assertTrue(w.initialize_terminal())
            try:
                res = w.poll_once(now_ts=now_dt.timestamp(), force_all=True)
                self.assertEqual(res["status"], "ok")
                self.assertEqual(len(api.ingested_batches), 1)
                batch = api.ingested_batches[0]
                # Excluded symbol BTCUSD and magic 999 filtered out cleanly; only XAUUSD remains
                self.assertEqual([p["symbol"] for p in batch.get("openPositions", [])], ["XAUUSD"])
                # importPendingOrders=False & autoImportHistorical=False must skip pending/deals keys
                self.assertNotIn("pendingOrders", batch)
                self.assertNotIn("deals", batch)

                # Simulate server revocation (HTTP 403 heartbeat) -> must halt & invoke vault clear hook
                api.should_fail_heartbeat_status = 403
                res_rev = w.poll_once(now_ts=now_dt.timestamp() + 30, force_all=True)
                self.assertEqual(res_rev["status"], "auth_revoked")
                self.assertTrue(w.revoked)
                self.assertTrue(revoked_flag["cleared"])
            finally:
                w.shutdown_terminal()


class RealMt5TerminalLocalIntegrationTest(unittest.TestCase):
    """
    Strictly local read-only verification against a real installed Windows MT5 session.
    Skipped automatically in headless CI unless RUN_LIVE_MT5_LOCAL_TEST=1.
    """

    @unittest.skipUnless(
        os.environ.get("RUN_LIVE_MT5_LOCAL_TEST") == "1",
        "Local live MT5 terminal integration test (set RUN_LIVE_MT5_LOCAL_TEST=1 to run against installed Windows terminal)",
    )
    def test_live_mt5_terminal_readonly_attachment(self):
        terms = [t for t in discover_mt5_terminals() if t.exists]
        self.assertGreater(len(terms), 0, "Expected at least one installed MT5 terminal locally.")
        adapter = RealMetaTrader5Adapter()
        self.assertTrue(adapter.initialize(terms[0].terminal_path))
        try:
            ver = adapter.version()
            ti = adapter.terminal_info()
            ai = adapter.account_info()
            self.assertIsNotNone(ver)
            self.assertIsNotNone(ti)
            self.assertIsNotNone(ai)
            self.assertTrue(bool(ti["connected"]))
            self.assertTrue(bool(ai["login"]))
            _ = adapter.positions_get()
            _ = adapter.orders_get()
            now_utc = datetime.now(timezone.utc)
            _ = adapter.history_orders_get(now_utc - timedelta(days=30), now_utc + timedelta(minutes=5))
            _ = adapter.history_deals_get(now_utc - timedelta(days=30), now_utc + timedelta(minutes=5))
            spec = adapter.symbol_info("EURUSD")
            if spec:
                self.assertGreater(float(spec["contractSize"]), 0)
        finally:
            adapter.shutdown()


if __name__ == "__main__":
    unittest.main()

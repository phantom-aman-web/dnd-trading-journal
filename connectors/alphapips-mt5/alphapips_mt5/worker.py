"""
Per-terminal read-only synchronization worker.

Features:
- Attaches to currently logged-in MT5 terminal (no stored broker passwords)
- Strict compound identity verification on every cycle (pauses on account switch)
- Distinct polling cadences for positions, orders, balance/equity, and deals
- Overlap catch-up history windows + missed-interval recovery
- Resumable window-by-window historical backfill
- Durable SQLite outbound queue + backoff retries
"""

from __future__ import annotations

import json
import logging
import time
import uuid
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from . import SCHEMA_VERSION, __version__
from .mt5_adapter import Mt5TerminalAdapter, _iso_utc_z
from .queue_store import PersistentSyncQueue
from .security import compute_sha256_hex
from .sync_client import AlphaPipsApiClient, BackendTransportError

logger = logging.getLogger("alphapips_mt5.worker")


def make_identity_key(account: Dict[str, Any]) -> str:
    company = " ".join(str(account.get("company", "")).strip().lower().split())
    server = " ".join(str(account.get("server", "")).strip().lower().split())
    login = str(account.get("login", "")).strip()
    return f"{company}|{server}|{login}"


class TerminalSyncWorker:
    def __init__(
        self,
        *,
        adapter: Mt5TerminalAdapter,
        api_client: AlphaPipsApiClient,
        queue: PersistentSyncQueue,
        device_id: str,
        device_token: str,
        signing_secret: str,
        terminal_path: str,
        connection_id: Optional[str] = None,
        overlap_seconds: int = 300,
    ) -> None:
        self.adapter = adapter
        self.api_client = api_client
        self.queue = queue
        self.device_id = device_id
        self.device_token = device_token
        self.signing_secret = signing_secret
        self.terminal_path = terminal_path
        self.terminal_key = terminal_path.strip().replace("\\", "/").lower()
        self.connection_id = connection_id
        self.overlap_seconds = max(30, overlap_seconds)

        self.paused = False
        self.last_position_poll = 0.0
        self.last_order_poll = 0.0
        self.last_account_poll = 0.0
        self.last_history_poll = 0.0
        self.last_heartbeat = 0.0
        self.last_known_account: Optional[Dict[str, Any]] = None
        self.last_observed_stops: Dict[str, Optional[str]] = {}
        self.known_symbol_specs_sent: set[str] = set()
        self.consecutive_failures = 0

        # Dynamic config overridden by AlphaPips heartbeat directives
        self.position_poll_sec = 3
        self.order_poll_sec = 3
        self.account_poll_sec = 5
        self.history_poll_sec = 10
        self.should_sync_from_server = False

    def initialize_terminal(self) -> bool:
        ok = self.adapter.initialize(self.terminal_path)
        if not ok:
            code, msg = self.adapter.last_error()
            self.queue.upsert_cursor(self.terminal_key, last_error=f"MT5 init error ({code}): {msg}")
            return False
        return True

    def shutdown_terminal(self) -> None:
        self.adapter.shutdown()

    def build_account_identity_payload(self, acct: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "brokerCompany": acct["company"] or "Unknown Broker",
            "serverName": acct["server"] or "Unknown Server",
            "accountLogin": str(acct["login"]),
            "accountName": acct.get("name") or None,
            "accountMode": acct.get("account_mode", "demo"),
            "marginMode": acct.get("margin_mode", "hedging"),
            "currency": (acct.get("currency") or "USD").upper(),
            "leverage": acct.get("leverage"),
            "fifoFlag": acct.get("fifo_close"),
            "tradeAllowed": acct.get("trade_allowed"),
            "investorMode": acct.get("investor_mode"),
        }

    def check_identity_lock(self, acct: Dict[str, Any]) -> Optional[str]:
        """
        Ensures the currently active MT5 account matches the confirmed bound account.
        Returns an error string if the user switched accounts in MT5.
        """
        cursor = self.queue.get_cursor(self.terminal_key)
        expected = cursor.get("paired_identity_key") if cursor else None
        current = make_identity_key(acct)
        if expected and expected != current and self.should_sync_from_server:
            return f"MT5 account switched ({expected} -> {current}). Sync paused to prevent misattribution."
        return None

    def send_heartbeat(self, now_ts: Optional[float] = None) -> Dict[str, Any]:
        now = now_ts if now_ts is not None else time.time()
        ti = self.adapter.terminal_info()
        ai = self.adapter.account_info()
        stats = self.queue.queue_stats()
        terminal_connected = bool(ti and ti.get("connected") and ai)

        term_entry: Dict[str, Any] = {
            "connectionId": self.connection_id,
            "terminal": {
                "terminalPath": self.terminal_path,
                "terminalBuild": str(ti.get("build", "")) if ti else None,
                "connected": terminal_connected,
            },
            "terminalConnected": terminal_connected,
            "queuedRecordsCount": stats["queued"],
            "retryingRecordsCount": stats["retrying"],
        }
        if ai:
            self.last_known_account = ai
            term_entry["account"] = self.build_account_identity_payload(ai)
            mismatch = self.check_identity_lock(ai)
            if mismatch:
                term_entry["syncError"] = mismatch

        resp = self.api_client.send_heartbeat(
            self.device_id,
            self.device_token,
            self.signing_secret,
            {
                "schemaVersion": SCHEMA_VERSION,
                "deviceStatus": "online" if terminal_connected else "degraded",
                "connectorVersion": __version__,
                "queuedRecordsCount": stats["queued"],
                "retryingRecordsCount": stats["retrying"],
                "terminals": [term_entry],
            },
        )
        self.last_heartbeat = now

        directives = resp.get("terminals") or []
        if directives:
            d = directives[0]
            self.connection_id = d.get("connectionId") or self.connection_id
            self.should_sync_from_server = bool(d.get("shouldSync"))
            self.paused = bool(d.get("syncPaused"))
            cfg = d.get("config") or {}
            self.position_poll_sec = int(cfg.get("positionPollSec", self.position_poll_sec))
            self.order_poll_sec = int(cfg.get("orderPollSec", self.order_poll_sec))
            self.account_poll_sec = int(cfg.get("accountPollSec", self.account_poll_sec))
            self.history_poll_sec = int(cfg.get("historyPollSec", self.history_poll_sec))
            if self.should_sync_from_server and ai:
                existing_cursor = self.queue.get_cursor(self.terminal_key)
                existing_id_key = existing_cursor.get("paired_identity_key") if existing_cursor else None
                if not existing_id_key:
                    self.queue.upsert_cursor(
                        self.terminal_key,
                        connection_id=self.connection_id,
                        paired_identity_key=make_identity_key(ai),
                    )
        return resp

    def poll_once(self, now_ts: Optional[float] = None, force_all: bool = False) -> Dict[str, Any]:
        """Executes one deterministic read-only poll + queue flush cycle."""
        now = now_ts if now_ts is not None else time.time()
        ai_pre = self.adapter.account_info()
        if ai_pre:
            mismatch_pre = self.check_identity_lock(ai_pre)
            if mismatch_pre:
                self.queue.upsert_cursor(self.terminal_key, last_error=mismatch_pre)
                try:
                    self.send_heartbeat(now)
                except BackendTransportError:
                    pass
                return {"status": "account_switched", "error": mismatch_pre}

        if (force_all or now - self.last_heartbeat >= 15.0) or not self.connection_id:
            try:
                self.send_heartbeat(now)
            except BackendTransportError as exc:
                err_msg = f"Heartbeat failed ({exc.status_code}): {exc.message}"
                if exc.status_code in (401, 403):
                    self.should_sync_from_server = False
                    self.paused = True
                    err_msg = f"Credential rejected (HTTP {exc.status_code}): device token revoked or expired — re-pair terminal in AlphaPips."
                self.queue.upsert_cursor(self.terminal_key, last_error=err_msg)
                self.flush_queue(now)
                return {"status": "auth_revoked" if exc.status_code in (401, 403) else "heartbeat_error", "error": err_msg}

        if self.paused or not self.should_sync_from_server or not self.connection_id:
            return {"status": "paused_or_unconfirmed"}

        ai = self.adapter.account_info()
        ti = self.adapter.terminal_info()
        if not ti or not ti.get("connected"):
            self.queue.upsert_cursor(self.terminal_key, last_error="MT5 terminal disconnected or uninitialized.")
            self.flush_queue(now)
            return {"status": "terminal_disconnected"}
        if not ai or not str(ai.get("login", "")).strip():
            self.queue.upsert_cursor(self.terminal_key, last_error="MT5 terminal open without valid logged-in account.")
            self.flush_queue(now)
            return {"status": "invalid_account_state"}

        mismatch = self.check_identity_lock(ai)
        if mismatch:
            self.queue.upsert_cursor(self.terminal_key, last_error=mismatch)
            try:
                self.send_heartbeat(now)
            except BackendTransportError:
                pass
            return {"status": "account_switched", "error": mismatch}

        now_dt = datetime.fromtimestamp(now, tz=timezone.utc)
        now_iso = _iso_utc_z(now_dt)
        batch_id = f"b_{uuid.uuid4().hex[:16]}"
        request_id = f"r_{uuid.uuid4().hex[:16]}"
        batch: Dict[str, Any] = {
            "schemaVersion": SCHEMA_VERSION,
            "batchId": batch_id,
            "requestId": request_id,
            "connectionId": self.connection_id,
            "accountIdentity": self.build_account_identity_payload(ai),
            "sentAtUtc": now_iso,
            "openPositionsAuthoritative": False,
            "pendingOrdersAuthoritative": False,
        }

        has_payload = False
        symbols_needed: set[str] = set()

        if force_all or (now - self.last_position_poll >= self.position_poll_sec):
            positions = self.adapter.positions_get()
            enriched_positions: List[Dict[str, Any]] = []
            for p in positions:
                symbols_needed.add(p["symbol"])
                pid = p["positionId"]
                cur_sl = p.get("stopLoss")
                if pid not in self.last_observed_stops and cur_sl:
                    p["initialStopLoss"] = cur_sl
                    p["initialStopObservedAt"] = now_iso
                    p["initialStopEvidence"] = "polling_window"
                self.last_observed_stops[pid] = cur_sl
                enriched_positions.append(p)
            batch["openPositions"] = enriched_positions
            batch["openPositionsAuthoritative"] = True
            self.last_position_poll = now
            has_payload = True

        if force_all or (now - self.last_order_poll >= self.order_poll_sec):
            pending = self.adapter.orders_get()
            for o in pending:
                symbols_needed.add(o["symbol"])
            batch["pendingOrders"] = pending
            batch["pendingOrdersAuthoritative"] = True
            self.last_order_poll = now
            has_payload = True

        if force_all or (now - self.last_account_poll >= self.account_poll_sec):
            open_pos = batch.get("openPositions") or self.adapter.positions_get()
            open_lots = sum(float(p.get("volumeCurrent", 0) or 0) for p in open_pos)
            batch["accountSnapshot"] = {
                "recordedAtUtc": now_iso,
                "sourceTimestampUtc": now_iso,
                "balanceCents": ai["balance_cents"],
                "equityCents": ai["equity_cents"],
                "creditCents": ai["credit_cents"],
                "floatingPnlCents": ai["floating_pnl_cents"],
                "marginUsedCents": ai.get("margin_used_cents"),
                "freeMarginCents": ai.get("free_margin_cents"),
                "marginLevelPct": ai.get("margin_level_pct"),
                "initialMarginCents": ai.get("margin_initial_cents"),
                "maintenanceMarginCents": ai.get("margin_maintenance_cents"),
                "openVolumeLots": round(open_lots, 4),
                "openPositionsCount": len(open_pos),
            }
            self.last_account_poll = now
            has_payload = True

        cursor_row = self.queue.get_cursor(self.terminal_key) or {}
        if force_all or (now - self.last_history_poll >= self.history_poll_sec):
            raw_last_deal = cursor_row.get("last_deal_cursor_utc")
            since_dt = (
                datetime.fromisoformat(raw_last_deal.replace("Z", "+00:00")) - timedelta(seconds=self.overlap_seconds)
                if raw_last_deal
                else now_dt - timedelta(days=7)
            )
            deals = self.adapter.history_deals_get(since_dt, now_dt + timedelta(seconds=60))
            hist_orders = self.adapter.history_orders_get(since_dt, now_dt + timedelta(seconds=60))
            for d in deals:
                if d.get("symbol"):
                    symbols_needed.add(d["symbol"])
                d.setdefault("currency", (ai.get("currency") or "USD").upper())
            for ho in hist_orders:
                symbols_needed.add(ho["symbol"])

            batch["deals"] = deals
            batch["historicalOrders"] = hist_orders
            batch["cursors"] = {
                "lastDealCursorAt": now_iso,
                "lastOrderCursorAt": now_iso,
            }
            if raw_last_deal:
                gap_sec = (now_dt - datetime.fromisoformat(raw_last_deal.replace("Z", "+00:00"))).total_seconds()
                if gap_sec > max(300, self.history_poll_sec * 10):
                    batch["recoveredGapWindow"] = {
                        "fromUtc": raw_last_deal.replace("+00:00", "Z"),
                        "toUtc": now_iso,
                    }
            self.last_history_poll = now
            has_payload = True

        specs_to_send = []
        for sym in sorted(symbols_needed):
            if sym not in self.known_symbol_specs_sent:
                spec = self.adapter.symbol_info(sym)
                if spec:
                    specs_to_send.append(spec)
                    self.known_symbol_specs_sent.add(sym)
        if specs_to_send:
            batch["symbolSpecs"] = specs_to_send

        if has_payload:
            stats = self.queue.queue_stats()
            batch.setdefault("cursors", {})
            batch["cursors"]["queuedRecordsCount"] = stats["queued"]
            batch["cursors"]["retryingRecordsCount"] = stats["retrying"]
            self.queue.enqueue_batch(batch)
            self.queue.upsert_cursor(
                self.terminal_key,
                last_deal_cursor_utc=now_iso,
                last_order_cursor_utc=now_iso,
                last_snapshot_at_utc=now_iso,
            )

        flush_res = self.flush_queue(now)
        return {"status": "ok", "flushed": flush_res}

    def run_backfill_windowed(
        self,
        date_from: datetime,
        date_to: datetime,
        window_days: int = 30,
        range_preset: str = "90d",
        backfill_run_id: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Window-by-window resumable history backfill enqueueing bounded batches."""
        if not self.connection_id:
            self.send_heartbeat()
        ai = self.adapter.account_info()
        if not ai or not self.connection_id:
            raise RuntimeError("MT5 terminal/connection not ready for historical backfill.")

        windows: List[tuple[datetime, datetime]] = []
        cur = date_from
        while cur < date_to:
            nxt = min(date_to, cur + timedelta(days=window_days))
            windows.append((cur, nxt))
            cur = nxt

        total_deals = 0
        total_orders = 0
        for idx, (w_start, w_end) in enumerate(windows, start=1):
            deals = self.adapter.history_deals_get(w_start, w_end)
            orders = self.adapter.history_orders_get(w_start, w_end)
            specs: List[Dict[str, Any]] = []
            seen_syms: set[str] = set()
            for d in deals:
                d.setdefault("currency", (ai.get("currency") or "USD").upper())
                if d.get("symbol") and d["symbol"] not in seen_syms:
                    seen_syms.add(d["symbol"])
                    s = self.adapter.symbol_info(d["symbol"])
                    if s:
                        specs.append(s)

            total_deals += len(deals)
            total_orders += len(orders)
            is_last = idx == len(windows)
            batch: Dict[str, Any] = {
                "schemaVersion": SCHEMA_VERSION,
                "batchId": f"bf_{uuid.uuid4().hex[:14]}",
                "requestId": f"bfr_{uuid.uuid4().hex[:14]}",
                "connectionId": self.connection_id,
                "accountIdentity": self.build_account_identity_payload(ai),
                "sentAtUtc": _iso_utc_z(datetime.now(timezone.utc)),
                "historicalOrders": orders,
                "deals": deals,
                "symbolSpecs": specs,
                "cursors": {
                    "lastDealCursorAt": _iso_utc_z(w_end),
                    "lastOrderCursorAt": _iso_utc_z(w_end),
                },
                "backfillProgress": {
                    "backfillRunId": backfill_run_id,
                    "rangePreset": range_preset,
                    "fromDateUtc": _iso_utc_z(date_from),
                    "toDateUtc": _iso_utc_z(date_to),
                    "cursorAtUtc": _iso_utc_z(w_end),
                    "status": "completed" if is_last else "running",
                    "windowsTotal": len(windows),
                    "windowsCompleted": idx,
                    "recordsDiscovered": total_deals + total_orders,
                },
            }
            self.queue.enqueue_batch(batch)

        flush_res = self.flush_queue()
        return {"windows": len(windows), "deals": total_deals, "orders": total_orders, "flushed": flush_res}

    def flush_queue(self, now_ts: Optional[float] = None) -> Dict[str, int]:
        now = now_ts if now_ts is not None else time.time()
        due = self.queue.get_due_batches(now)
        sent = 0
        retried = 0
        for item in due:
            batch_id = item["batch_id"]
            try:
                payload = json.loads(item["payload_json"])
                if not isinstance(payload, dict):
                    raise ValueError("Queued batch JSON must be an object.")
            except Exception as parse_exc:
                err_txt = f"Corrupt queued batch skipped ({type(parse_exc).__name__}): {parse_exc}"
                self.queue.mark_corrupt(batch_id, err_txt)
                self.queue.upsert_cursor(self.terminal_key, last_error=err_txt)
                continue

            raw_for_sig = item["payload_json"]
            payload["payloadChecksum"] = compute_sha256_hex(raw_for_sig)
            try:
                self.api_client.send_ingest_batch(
                    self.device_id,
                    self.device_token,
                    self.signing_secret,
                    payload,
                )
                self.queue.mark_acknowledged(batch_id)
                self.consecutive_failures = 0
                sent += 1
            except BackendTransportError as exc:
                self.consecutive_failures += 1
                backoff = min(300.0, 2.0 ** min(8, int(item["attempts"]) + 1))
                err_txt = f"HTTP {exc.status_code}: {exc.message}"
                self.queue.mark_retry(batch_id, err_txt, backoff, now)
                if exc.status_code in (401, 403, 409):
                    self.should_sync_from_server = False
                    if exc.status_code in (401, 403):
                        self.paused = True
                        err_txt = f"Credential rejected (HTTP {exc.status_code}): device token revoked or expired — re-pair terminal in AlphaPips."
                    self.queue.upsert_cursor(self.terminal_key, last_error=err_txt)
                    retried += 1
                    break
                self.queue.upsert_cursor(self.terminal_key, last_error=err_txt)
                retried += 1
        return {"sent": sent, "retried": retried}

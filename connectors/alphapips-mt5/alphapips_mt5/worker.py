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


def _range_preset_to_days(preset: Optional[str]) -> int:
    key = str(preset or "90d").strip().lower()
    if key == "30d":
        return 30
    if key == "90d":
        return 90
    if key == "180d":
        return 180
    if key == "365d":
        return 365
    if key == "all":
        return 1825
    return 90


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
        on_revoked: Optional[Any] = None,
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
        self.on_revoked = on_revoked
        self.revoked = False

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
        self.last_terminal_poll_iso: Optional[str] = None
        self.last_upload_error: Optional[str] = None
        self.pending_backfills: List[Dict[str, Any]] = []
        self.should_auto_backfill_from_server = False
        self._handled_backfill_ids: set[str] = set()
        self._initial_backfill_done = False

        # Dynamic config overridden by AlphaPips heartbeat directives
        self.position_poll_sec = 3
        self.order_poll_sec = 3
        self.account_poll_sec = 5
        self.history_poll_sec = 10
        self.snapshot_interval_sec = 30
        self.backfill_range = "90d"
        self.sync_live_positions = True
        self.import_pending_orders = True
        self.auto_import_historical = True
        self.excluded_symbols: set[str] = set()
        self.excluded_magic_numbers: set[str] = set()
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

        now_iso = _iso_utc_z(datetime.fromtimestamp(now, tz=timezone.utc))
        if ti or ai:
            self.last_terminal_poll_iso = now_iso

        term_entry: Dict[str, Any] = {
            "connectionId": self.connection_id,
            "terminal": {
                "terminalPath": self.terminal_path,
                "terminalBuild": str(ti.get("build", "")) if ti else None,
                "connected": terminal_connected,
            },
            "terminalConnected": terminal_connected,
            "terminalPollAtUtc": self.last_terminal_poll_iso,
            "queuedRecordsCount": stats["queued"],
            "retryingRecordsCount": stats["retrying"],
        }
        if ai:
            self.last_known_account = ai
            term_entry["account"] = self.build_account_identity_payload(ai)
            mismatch = self.check_identity_lock(ai)
            if mismatch:
                term_entry["syncError"] = mismatch
        if self.last_upload_error and "syncError" not in term_entry:
            term_entry["syncError"] = self.last_upload_error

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
                "lastError": self.last_upload_error,
                "terminals": [term_entry],
            },
        )
        self.last_heartbeat = now

        directives = resp.get("terminals") or []
        if directives:
            d = directives[0]
            self.connection_id = d.get("connectionId") or self.connection_id
            prev_sync = self.should_sync_from_server
            self.should_sync_from_server = bool(d.get("shouldSync"))
            self.paused = bool(d.get("syncPaused"))
            self.should_auto_backfill_from_server = bool(d.get("shouldAutoBackfill"))
            self.pending_backfills = list(d.get("pendingBackfills") or [])
            cfg = d.get("config") or {}
            self.position_poll_sec = int(cfg.get("positionPollSec", self.position_poll_sec))
            self.order_poll_sec = int(cfg.get("orderPollSec", self.order_poll_sec))
            self.account_poll_sec = int(cfg.get("accountPollSec", self.account_poll_sec))
            self.history_poll_sec = int(cfg.get("historyPollSec", self.history_poll_sec))
            self.snapshot_interval_sec = int(cfg.get("snapshotIntervalSec", self.snapshot_interval_sec))
            self.backfill_range = str(cfg.get("backfillRange") or self.backfill_range)
            self.sync_live_positions = bool(cfg.get("syncLivePositions", True))
            self.import_pending_orders = bool(cfg.get("importPendingOrders", True))
            self.auto_import_historical = bool(cfg.get("autoImportHistorical", True))
            self.excluded_symbols = {
                str(s).strip().upper() for s in (cfg.get("excludedSymbols") or []) if str(s).strip()
            }
            self.excluded_magic_numbers = {
                str(m).strip() for m in (cfg.get("excludedMagicNumbers") or []) if str(m).strip()
            }
            if d.get("identityStatus") == "revoked":
                self._handle_revocation("Connection revoked by AlphaPips server.")
            if self.should_sync_from_server != prev_sync:
                logger.info(
                    "Sync state transition for terminal=%s connection=%s shouldSync=%s paused=%s",
                    self.terminal_path,
                    self.connection_id,
                    self.should_sync_from_server,
                    self.paused,
                )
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

    def _run_server_backfills_if_needed(self, now: float) -> None:
        if not self.should_sync_from_server or self.paused or not self.connection_id:
            return
        now_dt = datetime.fromtimestamp(now, tz=timezone.utc)

        # 1. Execute any queued backfill jobs requested via AlphaPips web UI
        pending = list(self.pending_backfills)
        self.pending_backfills = []
        for job in pending:
            job_id = str(job.get("id") or "")
            if not job_id or job_id in self._handled_backfill_ids:
                continue
            self._handled_backfill_ids.add(job_id)
            preset = str(job.get("rangePreset") or self.backfill_range or "90d")
            raw_from = job.get("fromDateUtc")
            raw_to = job.get("toDateUtc")
            dt_from = (
                datetime.fromisoformat(str(raw_from).replace("Z", "+00:00"))
                if raw_from
                else now_dt - timedelta(days=_range_preset_to_days(preset))
            )
            dt_to = (
                datetime.fromisoformat(str(raw_to).replace("Z", "+00:00"))
                if raw_to
                else now_dt + timedelta(hours=12)
            )
            logger.info("Executing server-queued MT5 backfill id=%s preset=%s connection=%s", job_id, preset, self.connection_id)
            res = self.run_backfill_windowed(
                dt_from,
                dt_to,
                range_preset=preset,
                backfill_run_id=job_id,
            )
            logger.info("Completed server backfill id=%s: %s", job_id, res)
            self._initial_backfill_done = True

        # 2. Automatic initial backfill on first server confirmation (when never backfilled yet)
        if self.should_auto_backfill_from_server and not self._initial_backfill_done:
            cursor = self.queue.get_cursor(self.terminal_key)
            if not (cursor and cursor.get("last_backfill_done_at_utc")):
                days = _range_preset_to_days(self.backfill_range)
                logger.info("Running automatic initial MT5 backfill (%sd) for connection=%s", days, self.connection_id)
                res = self.run_backfill_windowed(
                    now_dt - timedelta(days=days),
                    now_dt + timedelta(hours=12),
                    range_preset=self.backfill_range,
                )
                logger.info("Initial MT5 backfill finished: %s", res)
                self.should_auto_backfill_from_server = False
                self._initial_backfill_done = True

    def _handle_revocation(self, reason: str) -> None:
        self.revoked = True
        self.should_sync_from_server = False
        self.paused = True
        self.last_upload_error = reason
        self.queue.upsert_cursor(self.terminal_key, last_error=reason)
        if callable(self.on_revoked):
            try:
                self.on_revoked()
            except Exception as exc:
                logger.warning("Failed executing revocation vault cleanup: %s", exc)
        logger.warning("MT5 connector credentials revoked and cleared: %s", reason)

    def _is_record_excluded(self, rec: Dict[str, Any]) -> bool:
        sym = str(rec.get("symbol") or "").strip().upper()
        if sym and sym in self.excluded_symbols:
            return True
        magic = str(rec.get("magicNumber") or "").strip()
        if magic and magic in self.excluded_magic_numbers:
            return True
        return False

    def poll_once(self, now_ts: Optional[float] = None, force_all: bool = False) -> Dict[str, Any]:
        """Executes one deterministic read-only poll + queue flush cycle."""
        now = now_ts if now_ts is not None else time.time()
        if self.revoked:
            return {"status": "auth_revoked", "error": self.last_upload_error or "Device token revoked"}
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

        hb_interval = 5.0 if (not self.should_sync_from_server or not self.connection_id) else 10.0
        if (force_all or now - self.last_heartbeat >= hb_interval) or not self.connection_id:
            try:
                self.send_heartbeat(now)
            except BackendTransportError as exc:
                err_msg = f"Heartbeat failed ({exc.status_code}): {exc.message}"
                if exc.status_code in (401, 403):
                    err_msg = f"Credential rejected (HTTP {exc.status_code}): device token revoked or expired — re-pair terminal in AlphaPips."
                    self._handle_revocation(err_msg)
                    return {"status": "auth_revoked", "error": err_msg}
                self.queue.upsert_cursor(self.terminal_key, last_error=err_msg)
                self.flush_queue(now)
                return {"status": "heartbeat_error", "error": err_msg}

        if self.revoked:
            return {"status": "auth_revoked", "error": self.last_upload_error or "Device token revoked"}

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

        self._run_server_backfills_if_needed(now)

        now_dt = datetime.fromtimestamp(now, tz=timezone.utc)
        now_iso = _iso_utc_z(now_dt)
        self.last_terminal_poll_iso = now_iso
        batch_id = f"b_{uuid.uuid4().hex[:16]}"
        request_id = f"r_{uuid.uuid4().hex[:16]}"
        batch: Dict[str, Any] = {
            "schemaVersion": SCHEMA_VERSION,
            "batchId": batch_id,
            "requestId": request_id,
            "connectionId": self.connection_id,
            "accountIdentity": self.build_account_identity_payload(ai),
            "sentAtUtc": now_iso,
            "terminalPollAtUtc": now_iso,
            "openPositionsAuthoritative": False,
            "pendingOrdersAuthoritative": False,
        }

        has_payload = False
        symbols_needed: set[str] = set()

        if self.sync_live_positions and (force_all or (now - self.last_position_poll >= self.position_poll_sec)):
            positions = [p for p in self.adapter.positions_get() if not self._is_record_excluded(p)]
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

        if self.import_pending_orders and (force_all or (now - self.last_order_poll >= self.order_poll_sec)):
            pending = [o for o in self.adapter.orders_get() if not self._is_record_excluded(o)]
            for o in pending:
                symbols_needed.add(o["symbol"])
            batch["pendingOrders"] = pending
            batch["pendingOrdersAuthoritative"] = True
            self.last_order_poll = now
            has_payload = True

        if force_all or (now - self.last_account_poll >= max(self.account_poll_sec, 2)):
            open_pos = batch["openPositions"] if "openPositions" in batch else [
                p for p in self.adapter.positions_get() if not self._is_record_excluded(p)
            ]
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
        if self.auto_import_historical and (force_all or (now - self.last_history_poll >= self.history_poll_sec)):
            raw_last_deal = cursor_row.get("last_deal_cursor_utc")
            since_dt = (
                datetime.fromisoformat(raw_last_deal.replace("Z", "+00:00")) - timedelta(seconds=self.overlap_seconds)
                if raw_last_deal
                else now_dt - timedelta(days=7)
            )
            # Upper bound uses +12h margin so broker server timezone offsets never clip newly closed deals
            deals = [
                d
                for d in self.adapter.history_deals_get(since_dt, now_dt + timedelta(hours=12))
                if not self._is_record_excluded(d)
            ]
            hist_orders = [
                ho
                for ho in self.adapter.history_orders_get(since_dt, now_dt + timedelta(hours=12))
                if not self._is_record_excluded(ho)
            ]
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
                last_poll_at_utc=now_iso,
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
                "terminalPollAtUtc": _iso_utc_z(datetime.now(timezone.utc)),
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
        if flush_res.get("sent", 0) > 0 and flush_res.get("retried", 0) == 0:
            self.queue.upsert_cursor(
                self.terminal_key,
                last_backfill_done_at_utc=_iso_utc_z(datetime.now(timezone.utc)),
                last_error=None,
            )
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
                logger.warning(err_txt)
                continue

            raw_for_sig = item["payload_json"]
            payload["payloadChecksum"] = compute_sha256_hex(raw_for_sig)
            try:
                ack = self.api_client.send_ingest_batch(
                    self.device_id,
                    self.device_token,
                    self.signing_secret,
                    payload,
                )
                self.queue.mark_acknowledged(batch_id)
                self.consecutive_failures = 0
                self.last_upload_error = None
                sent += 1

                # Advance durable MT5 cursors ONLY after backend ACK succeeds!
                ack_iso = _iso_utc_z(datetime.fromtimestamp(now, tz=timezone.utc))
                cursors_obj = payload.get("cursors") or {}
                snap_obj = payload.get("accountSnapshot") or {}
                bf_obj = payload.get("backfillProgress") or {}
                self.queue.upsert_cursor(
                    self.terminal_key,
                    last_deal_cursor_utc=cursors_obj.get("lastDealCursorAt"),
                    last_order_cursor_utc=cursors_obj.get("lastOrderCursorAt"),
                    last_snapshot_at_utc=snap_obj.get("recordedAtUtc"),
                    last_ack_at_utc=ack_iso,
                    last_backfill_done_at_utc=ack_iso if bf_obj.get("status") == "completed" else None,
                    last_error=None,
                )
                logger.info(
                    "Ingest batch ACKed batch=%s deals=%s acked=%s",
                    batch_id,
                    len(payload.get("deals") or []),
                    ack.get("acknowledgedCount"),
                )
            except BackendTransportError as exc:
                self.consecutive_failures += 1
                backoff = min(300.0, 2.0 ** min(8, int(item["attempts"]) + 1))
                err_txt = f"HTTP {exc.status_code}: {exc.message}"
                self.last_upload_error = err_txt
                self.queue.mark_retry(batch_id, err_txt, backoff, now)
                logger.warning("Ingest batch retry batch=%s err=%s", batch_id, err_txt)
                if exc.status_code in (401, 403, 409):
                    self.should_sync_from_server = False
                    if exc.status_code in (401, 403):
                        err_txt = f"Credential rejected (HTTP {exc.status_code}): device token revoked or expired — re-pair terminal in AlphaPips."
                        self._handle_revocation(err_txt)
                    else:
                        self.queue.upsert_cursor(self.terminal_key, last_error=err_txt)
                    retried += 1
                    break
                self.queue.upsert_cursor(self.terminal_key, last_error=err_txt)
                retried += 1
        return {"sent": sent, "retried": retried}

"""
Durable local SQLite (WAL) outbound queue and synchronization cursor store
for recoverable offline operation and bounded local storage.
"""

from __future__ import annotations

from contextlib import contextmanager
import json
import sqlite3
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, Iterator, List, Optional


class PersistentSyncQueue:
    """
    Backed by SQLite WAL so temporary AlphaPips outages, computer sleep, or
    restarts never lose unsynchronized batches or history cursors.
    """

    def __init__(self, db_path: Path, max_queued_batches: int = 5000) -> None:
        self.db_path = db_path
        self.max_queued_batches = max_queued_batches
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self._init_schema()

    @contextmanager
    def _connect(self) -> Iterator[sqlite3.Connection]:
        conn = sqlite3.connect(str(self.db_path), timeout=15)
        try:
            conn.execute("PRAGMA journal_mode=WAL;")
            conn.execute("PRAGMA synchronous=NORMAL;")
            conn.row_factory = sqlite3.Row
            with conn:
                yield conn
        finally:
            conn.close()

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS sync_cursors (
                    terminal_key TEXT PRIMARY KEY,
                    connection_id TEXT,
                    paired_identity_key TEXT,
                    last_deal_cursor_utc TEXT,
                    last_order_cursor_utc TEXT,
                    last_snapshot_at_utc TEXT,
                    last_poll_at_utc TEXT,
                    last_ack_at_utc TEXT,
                    last_backfill_done_at_utc TEXT,
                    last_error TEXT,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS outbound_batches (
                    batch_id TEXT PRIMARY KEY,
                    request_id TEXT NOT NULL UNIQUE,
                    connection_id TEXT NOT NULL,
                    payload_json TEXT NOT NULL,
                    attempts INTEGER NOT NULL DEFAULT 0,
                    next_attempt_epoch REAL NOT NULL DEFAULT 0,
                    last_error TEXT,
                    status TEXT NOT NULL DEFAULT 'pending',
                    created_at TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_outbound_status_due
                ON outbound_batches(status, next_attempt_epoch, created_at);
                """
            )
            existing_cols = {
                row["name"]
                for row in conn.execute("PRAGMA table_info(sync_cursors)").fetchall()
            }
            for col in ("last_poll_at_utc", "last_ack_at_utc", "last_backfill_done_at_utc"):
                if col not in existing_cols:
                    conn.execute(f"ALTER TABLE sync_cursors ADD COLUMN {col} TEXT;")

    def get_cursor(self, terminal_key: str) -> Optional[Dict[str, Any]]:
        with self._connect() as conn:
            row = conn.execute(
                "SELECT * FROM sync_cursors WHERE terminal_key = ?", (terminal_key,)
            ).fetchone()
            return dict(row) if row else None

    def upsert_cursor(
        self,
        terminal_key: str,
        *,
        connection_id: Optional[str] = None,
        paired_identity_key: Optional[str] = None,
        last_deal_cursor_utc: Optional[str] = None,
        last_order_cursor_utc: Optional[str] = None,
        last_snapshot_at_utc: Optional[str] = None,
        last_poll_at_utc: Optional[str] = None,
        last_ack_at_utc: Optional[str] = None,
        last_backfill_done_at_utc: Optional[str] = None,
        last_error: Optional[str] = "__KEEP__",
    ) -> None:
        existing = self.get_cursor(terminal_key) or {}
        now_iso = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
        resolved_error = existing.get("last_error") if last_error == "__KEEP__" else last_error
        with self._connect() as conn:
            conn.execute(
                """
                INSERT INTO sync_cursors (
                    terminal_key, connection_id, paired_identity_key,
                    last_deal_cursor_utc, last_order_cursor_utc,
                    last_snapshot_at_utc, last_poll_at_utc, last_ack_at_utc,
                    last_backfill_done_at_utc, last_error, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(terminal_key) DO UPDATE SET
                    connection_id = excluded.connection_id,
                    paired_identity_key = excluded.paired_identity_key,
                    last_deal_cursor_utc = excluded.last_deal_cursor_utc,
                    last_order_cursor_utc = excluded.last_order_cursor_utc,
                    last_snapshot_at_utc = excluded.last_snapshot_at_utc,
                    last_poll_at_utc = excluded.last_poll_at_utc,
                    last_ack_at_utc = excluded.last_ack_at_utc,
                    last_backfill_done_at_utc = excluded.last_backfill_done_at_utc,
                    last_error = excluded.last_error,
                    updated_at = excluded.updated_at
                """,
                (
                    terminal_key,
                    connection_id if connection_id is not None else existing.get("connection_id"),
                    paired_identity_key if paired_identity_key is not None else existing.get("paired_identity_key"),
                    last_deal_cursor_utc if last_deal_cursor_utc is not None else existing.get("last_deal_cursor_utc"),
                    last_order_cursor_utc if last_order_cursor_utc is not None else existing.get("last_order_cursor_utc"),
                    last_snapshot_at_utc if last_snapshot_at_utc is not None else existing.get("last_snapshot_at_utc"),
                    last_poll_at_utc if last_poll_at_utc is not None else existing.get("last_poll_at_utc"),
                    last_ack_at_utc if last_ack_at_utc is not None else existing.get("last_ack_at_utc"),
                    last_backfill_done_at_utc if last_backfill_done_at_utc is not None else existing.get("last_backfill_done_at_utc"),
                    resolved_error,
                    now_iso,
                ),
            )

    def enqueue_batch(self, batch: Dict[str, Any]) -> None:
        now_iso = datetime.now(timezone.utc).isoformat()
        with self._connect() as conn:
            pending_count = conn.execute(
                "SELECT COUNT(*) AS c FROM outbound_batches WHERE status = 'pending'"
            ).fetchone()["c"]
            if pending_count >= self.max_queued_batches:
                # Bounded storage: prune oldest heartbeat/snapshot-only pending batches before dropping deals
                conn.execute(
                    """
                    DELETE FROM outbound_batches
                    WHERE batch_id IN (
                        SELECT batch_id FROM outbound_batches
                        WHERE status = 'pending' AND payload_json NOT LIKE '%"deals":[%'
                        ORDER BY created_at ASC LIMIT 100
                    )
                    """
                )

            conn.execute(
                """
                INSERT OR IGNORE INTO outbound_batches (
                    batch_id, request_id, connection_id, payload_json,
                    attempts, next_attempt_epoch, status, created_at
                ) VALUES (?, ?, ?, ?, 0, 0, 'pending', ?)
                """,
                (
                    batch["batchId"],
                    batch["requestId"],
                    batch["connectionId"],
                    json.dumps(batch, separators=(",", ":")),
                    now_iso,
                ),
            )

    def get_due_batches(self, now_epoch: float, limit: int = 20) -> List[Dict[str, Any]]:
        with self._connect() as conn:
            rows = conn.execute(
                """
                SELECT * FROM outbound_batches
                WHERE status = 'pending' AND next_attempt_epoch <= ?
                ORDER BY created_at ASC
                LIMIT ?
                """,
                (now_epoch, limit),
            ).fetchall()
            return [dict(r) for r in rows]

    def mark_acknowledged(self, batch_id: str) -> None:
        with self._connect() as conn:
            conn.execute("DELETE FROM outbound_batches WHERE batch_id = ?", (batch_id,))

    def mark_retry(self, batch_id: str, error_msg: str, backoff_sec: float, now_epoch: float) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE outbound_batches
                SET attempts = attempts + 1,
                    next_attempt_epoch = ?,
                    last_error = ?
                WHERE batch_id = ?
                """,
                (now_epoch + backoff_sec, error_msg[:500], batch_id),
            )

    def mark_corrupt(self, batch_id: str, error_msg: str) -> None:
        with self._connect() as conn:
            conn.execute(
                """
                UPDATE outbound_batches
                SET status = 'corrupt',
                    last_error = ?
                WHERE batch_id = ?
                """,
                (error_msg[:500], batch_id),
            )

    def queue_stats(self) -> Dict[str, int]:
        with self._connect() as conn:
            row = conn.execute(
                """
                SELECT
                    SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS queued,
                    SUM(CASE WHEN status = 'pending' AND attempts > 0 THEN 1 ELSE 0 END) AS retrying,
                    SUM(CASE WHEN status = 'corrupt' THEN 1 ELSE 0 END) AS corrupt
                FROM outbound_batches
                """
            ).fetchone()
            return {
                "queued": int(row["queued"] or 0),
                "retrying": int(row["retrying"] or 0),
                "corrupt": int(row["corrupt"] or 0),
            }

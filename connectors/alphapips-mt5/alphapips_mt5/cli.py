"""
AlphaPips MT5 Read-Only Connector CLI & Desktop Tray/Status Window.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import platform
import socket
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import List, Optional

from . import SCHEMA_VERSION, __version__
from .discovery import discover_mt5_terminals
from .mt5_adapter import RealMetaTrader5Adapter, SimulatedMt5Adapter
from .queue_store import PersistentSyncQueue
from .security import CredentialVault, RedactingFilter, validate_backend_url
from .sync_client import AlphaPipsApiClient
from .worker import TerminalSyncWorker


def default_data_dir() -> Path:
    if sys.platform == "win32":
        base = Path(os.environ.get("LOCALAPPDATA") or Path.home() / "AppData" / "Local")
        return base / "AlphaPips" / "MT5Connector"
    return Path.home() / ".alphapips" / "mt5-connector"


def configure_logging(data_dir: Path) -> None:
    log_dir = data_dir / "logs"
    log_dir.mkdir(parents=True, exist_ok=True)
    root = logging.getLogger("alphapips_mt5")
    root.setLevel(logging.INFO)
    redactor = RedactingFilter()

    fh = logging.FileHandler(log_dir / "connector.log", encoding="utf-8")
    fh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(name)s: %(message)s"))
    fh.addFilter(redactor)

    sh = logging.StreamHandler(sys.stdout)
    sh.setFormatter(logging.Formatter("%(asctime)s [%(levelname)s] %(message)s"))
    sh.addFilter(redactor)

    root.addHandler(fh)
    root.addHandler(sh)


def _safe_print(text: str) -> None:
    if sys.stdout is not None:
        print(text)


def mask_account_login(login: object) -> str:
    raw = str(login or "").strip()
    if not raw:
        return "<none>"
    if len(raw) <= 3:
        return "***"
    return f"{'*' * (len(raw) - 3)}{raw[-3:]}"


def inspect_terminal_readonly(terminal_path: str) -> dict:
    """Safely attaches to an already logged-in MT5 terminal strictly read-only."""
    adapter = RealMetaTrader5Adapter()
    if not adapter.initialize(terminal_path):
        code, msg = adapter.last_error()
        raise RuntimeError(f"MT5 initialize failed ({code}): {msg}")
    try:
        ver = adapter.version()
        ti = adapter.terminal_info()
        ai = adapter.account_info()
        pos = adapter.positions_get()
        ords = adapter.orders_get()
        now_utc = datetime.now(timezone.utc)
        h_ords = adapter.history_orders_get(now_utc - timedelta(days=30), now_utc + timedelta(minutes=5))
        h_deals = adapter.history_deals_get(now_utc - timedelta(days=30), now_utc + timedelta(minutes=5))
        return {
            "terminalPath": terminal_path,
            "connected": bool(ti and ti.get("connected")),
            "version": list(ver) if ver else None,
            "terminalName": ti.get("name") if ti else None,
            "terminalBuild": ti.get("build") if ti else None,
            "brokerCompany": ai.get("company") if ai else None,
            "serverName": ai.get("server") if ai else None,
            "accountLoginMasked": mask_account_login(ai.get("login") if ai else ""),
            "accountMode": ai.get("account_mode") if ai else None,
            "marginMode": ai.get("margin_mode") if ai else None,
            "currency": ai.get("currency") if ai else None,
            "leverage": ai.get("leverage") if ai else None,
            "openPositions": len(pos),
            "pendingOrders": len(ords),
            "historyOrders30d": len(h_ords),
            "historyDeals30d": len(h_deals),
        }
    finally:
        adapter.shutdown()


def cmd_discover(manual_paths: List[str]) -> None:
    terms = discover_mt5_terminals(manual_paths=manual_paths)
    _safe_print(json.dumps([t.__dict__ for t in terms], indent=2))


def cmd_test_connection(terminal_paths: List[str]) -> None:
    terms = discover_mt5_terminals(manual_paths=terminal_paths)
    existing = [t for t in terms if t.exists]
    if not existing:
        raise RuntimeError("No MetaTrader 5 terminal installation found. Pass --terminal-path explicitly.")
    target = existing[0].terminal_path
    summary = inspect_terminal_readonly(target)
    _safe_print(json.dumps(summary, indent=2))


def cmd_pair(args: argparse.Namespace) -> None:
    data_dir = Path(args.data_dir)
    configure_logging(data_dir)
    backend_url = validate_backend_url(args.backend_url)
    client = AlphaPipsApiClient(backend_url)
    discovered = discover_mt5_terminals(manual_paths=args.terminal_path or [])
    if not discovered and not args.simulate:
        raise RuntimeError("No MetaTrader 5 terminal found. Specify --terminal-path explicitly.")

    terminal_payloads = []
    if args.simulate:
        terminal_payloads.append(
            {
                "terminal": {
                    "terminalPath": args.terminal_path[0] if args.terminal_path else r"C:\Program Files\Simulated MT5\terminal64.exe",
                    "terminalBuild": "4620",
                    "terminalVersion": "5.00",
                    "connected": True,
                },
                "account": {
                    "brokerCompany": "Simulated Prop Markets",
                    "serverName": "Simulated-Live01",
                    "accountLogin": "998877",
                    "accountMode": "demo",
                    "marginMode": "hedging",
                    "currency": "USD",
                    "leverage": 50,
                },
            }
        )
    else:
        for t in discovered:
            adapter = RealMetaTrader5Adapter()
            acct_payload = None
            connected = False
            build = None
            if adapter.initialize(t.terminal_path):
                ti = adapter.terminal_info()
                ai = adapter.account_info()
                connected = bool(ti and ti.get("connected"))
                build = str(ti.get("build", "")) if ti else None
                if ai:
                    acct_payload = {
                        "brokerCompany": ai["company"] or t.label,
                        "serverName": ai["server"] or "Unknown",
                        "accountLogin": str(ai["login"]),
                        "accountName": ai.get("name"),
                        "accountMode": ai.get("account_mode", "demo"),
                        "marginMode": ai.get("margin_mode", "hedging"),
                        "currency": ai.get("currency", "USD"),
                        "leverage": ai.get("leverage"),
                    }
                adapter.shutdown()
            terminal_payloads.append(
                {
                    "terminal": {
                        "terminalPath": t.terminal_path,
                        "terminalBuild": build,
                        "connected": connected,
                    },
                    "account": acct_payload,
                }
            )

    res = client.redeem_pairing_code(
        pairing_code=args.code,
        device_name=args.device_name or socket.gethostname(),
        machine_id=socket.gethostname(),
        os_version=platform.platform(),
        terminals=terminal_payloads,
    )

    vault = CredentialVault(data_dir / "credentials.vault.json")
    vault.save(
        {
            "backendUrl": backend_url,
            "deviceId": res["deviceId"],
            "deviceToken": res["deviceToken"],
            "signingSecret": res["signingSecret"],
            "connections": res.get("connections", []),
        }
    )
    _safe_print(
        json.dumps(
            {
                "paired": True,
                "deviceId": res["deviceId"],
                "tokenPrefix": res["tokenPrefix"],
                "terminalsRegistered": len(res.get("connections", [])),
                "readOnlyVerified": res.get("readOnlyVerified", True),
            },
            indent=2,
        )
    )


def cmd_worker(args: argparse.Namespace) -> None:
    data_dir = Path(args.data_dir)
    configure_logging(data_dir)
    vault = CredentialVault(data_dir / "credentials.vault.json")
    creds = vault.load()
    if not creds:
        raise RuntimeError("No connector credentials found. Pair with AlphaPips first.")

    backend_url = args.backend_url or creds["backendUrl"]
    client = AlphaPipsApiClient(backend_url)
    queue = PersistentSyncQueue(data_dir / "sync_queue.sqlite3")
    adapter = SimulatedMt5Adapter() if args.simulate else RealMetaTrader5Adapter()

    worker = TerminalSyncWorker(
        adapter=adapter,
        api_client=client,
        queue=queue,
        device_id=creds["deviceId"],
        device_token=creds["deviceToken"],
        signing_secret=creds["signingSecret"],
        terminal_path=args.terminal_path,
    )

    if not worker.initialize_terminal():
        raise RuntimeError("Failed to initialize MetaTrader 5 terminal.")

    try:
        if args.backfill_days:
            now_dt = datetime.now(timezone.utc)
            worker.send_heartbeat()
            worker.run_backfill_windowed(now_dt - timedelta(days=int(args.backfill_days)), now_dt)

        if args.once:
            res = worker.poll_once(force_all=True)
            _safe_print(json.dumps(res, indent=2))
            return

        while True:
            worker.poll_once()
            time.sleep(1.0)
    except KeyboardInterrupt:
        pass
    finally:
        worker.shutdown_terminal()


def launch_desktop_status_ui(data_dir: Path, ui_smoke_ms: Optional[int] = None) -> None:
    """Built-in Tkinter Windows desktop status, read-only MT5 check & pairing UI."""
    import tkinter as tk
    from tkinter import messagebox, simpledialog

    configure_logging(data_dir)
    vault = CredentialVault(data_dir / "credentials.vault.json")
    queue = PersistentSyncQueue(data_dir / "sync_queue.sqlite3")

    root = tk.Tk()
    root.title(f"AlphaPips MT5 Read-Only Connector v{__version__}")
    root.geometry("620x470")

    header = tk.Label(
        root,
        text="AlphaPips MT5 Read-Only Connector",
        font=("Segoe UI", 13, "bold"),
        pady=6,
    )
    header.pack()

    badge = tk.Label(
        root,
        text="STRICT READ-ONLY MODE — Zero order_send() / zero password storage",
        fg="#0f766e",
        font=("Segoe UI", 9, "bold"),
    )
    badge.pack()

    status_var = tk.StringVar(value="Loading status...")
    status_lbl = tk.Label(root, textvariable=status_var, justify="left", anchor="nw", padx=16, pady=10, font=("Consolas", 9))
    status_lbl.pack(fill="both", expand=True)

    probe_var = tk.StringVar(value="Live Check: Not run yet. Click 'Check Live MT5 (Read-Only)' to inspect existing session.")
    probe_lbl = tk.Label(root, textvariable=probe_var, justify="left", anchor="w", padx=16, pady=4, fg="#1d4ed8", font=("Segoe UI", 9))
    probe_lbl.pack(fill="x")

    def safe_load_vault():
        try:
            return vault.load(), None
        except Exception as exc:
            return None, f"Credential vault error: {exc}"

    def refresh_status() -> None:
        creds, vault_err = safe_load_vault()
        try:
            stats = queue.queue_stats()
        except Exception as exc:
            stats = {"queued": 0, "retrying": 0, "corrupt": 0}
            vault_err = f"{vault_err or ''} SQLite queue error: {exc}".strip()

        terms = discover_mt5_terminals()
        runtime_mode = "Frozen Windows Executable (--onedir)" if getattr(sys, "frozen", False) else "Python Source Runtime"
        lines = [
            f"Runtime        : {runtime_mode} (Python {platform.python_version()})",
            f"Data Directory : {data_dir}",
            f"Pairing Status : {'Paired (' + creds.get('deviceId', '') + ')' if creds else 'Not paired yet'}",
            f"AlphaPips URL  : {creds.get('backendUrl') if creds else '—'}",
            f"DPAPI Protection: {'Active (Windows CryptProtectData)' if sys.platform == 'win32' else 'Test fallback'}",
            f"Outbound Queue : {stats['queued']} pending | {stats['retrying']} retrying | {stats.get('corrupt', 0)} corrupt",
            f"MT5 Terminals  : {len(terms)} detected",
        ]
        if vault_err:
            lines.append(f"ERROR STATE    : {vault_err}")
        for t in terms[:4]:
            cur = queue.get_cursor(t.terminal_path.strip().replace('\\', '/').lower()) or {}
            err_hint = f" | Last Err: {cur['last_error']}" if cur.get("last_error") else ""
            lines.append(f"  - [{t.discovery_source}] {t.terminal_path}{err_hint}")
        status_var.set("\n".join(lines))
        root._refresh_after_id = root.after(3000, refresh_status)  # type: ignore[attr-defined]

    def check_live_action() -> None:
        terms = [t for t in discover_mt5_terminals() if t.exists]
        if not terms:
            probe_var.set("Error: No MT5 terminal installation found on disk.")
            messagebox.showwarning("No MT5 Found", "No terminal64.exe found. Launch MetaTrader 5 first.")
            return
        try:
            summary = inspect_terminal_readonly(terms[0].terminal_path)
            probe_var.set(
                f"Live MT5 Connected: {summary['brokerCompany']} ({summary['serverName']}) "
                f"Login {summary['accountLoginMasked']} | {summary['currency']} {summary['accountMode']} | "
                f"Pos {summary['openPositions']}, Ord {summary['pendingOrders']}, 30d Deals {summary['historyDeals30d']}"
            )
            messagebox.showinfo("Read-Only MT5 Check Passed", json.dumps(summary, indent=2))
        except Exception as exc:
            probe_var.set(f"Live MT5 Error: {exc}")
            messagebox.showerror("MT5 Connection Failed", str(exc))

    def pair_action() -> None:
        url = simpledialog.askstring("AlphaPips URL", "Enter AlphaPips URL (https://... or http://127.0.0.1:3100):", parent=root)
        if not url:
            return
        code = simpledialog.askstring("Pairing Code", "Enter single-use pairing code from AlphaPips Settings:", parent=root)
        if not code:
            return
        try:
            ns = argparse.Namespace(
                data_dir=str(data_dir),
                backend_url=url,
                code=code,
                device_name=socket.gethostname(),
                terminal_path=[],
                simulate=False,
            )
            cmd_pair(ns)
            refresh_status()
            messagebox.showinfo("Paired", "Terminal paired in strictly read-only mode (sealed with Windows DPAPI)!")
        except Exception as exc:
            probe_var.set(f"Pairing Error: {exc}")
            messagebox.showerror("Pairing Failed", str(exc))

    def shutdown_clean() -> None:
        after_id = getattr(root, "_refresh_after_id", None)
        if after_id:
            try:
                root.after_cancel(after_id)
            except Exception:
                pass
        root.quit()
        root.destroy()

    root.protocol("WM_DELETE_WINDOW", shutdown_clean)

    btn_frame = tk.Frame(root, pady=10)
    btn_frame.pack()
    tk.Button(btn_frame, text="Check Live MT5 (Read-Only)", command=check_live_action, width=22).pack(side="left", padx=4)
    tk.Button(btn_frame, text="Pair Terminal", command=pair_action, width=14).pack(side="left", padx=4)
    tk.Button(btn_frame, text="Refresh", command=refresh_status, width=10).pack(side="left", padx=4)
    tk.Button(btn_frame, text="Shut Down", command=shutdown_clean, width=11).pack(side="left", padx=4)

    refresh_status()
    if ui_smoke_ms is not None:
        root.after(max(100, int(ui_smoke_ms)), shutdown_clean)
    root.mainloop()


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(prog="alphapips-mt5", description="AlphaPips Read-Only MetaTrader 5 Connector")
    parser.add_argument("--data-dir", default=str(default_data_dir()))
    sub = parser.add_subparsers(dest="command")

    p_disc = sub.add_parser("discover", help="Discover installed MT5 terminals")
    p_disc.add_argument("--terminal-path", action="append", default=[])

    p_probe = sub.add_parser("test-connection", help="Inspect logged-in MT5 terminal strictly read-only")
    p_probe.add_argument("--terminal-path", action="append", default=[])

    p_pair = sub.add_parser("pair", help="Redeem AlphaPips single-use pairing code")
    p_pair.add_argument("--backend-url", required=True)
    p_pair.add_argument("--code", required=True)
    p_pair.add_argument("--device-name", default=socket.gethostname())
    p_pair.add_argument("--terminal-path", action="append", default=[])
    p_pair.add_argument("--simulate", action="store_true")

    p_work = sub.add_parser("worker", help="Run synchronization worker for one terminal")
    p_work.add_argument("--backend-url", default=None)
    p_work.add_argument("--terminal-path", required=True)
    p_work.add_argument("--backfill-days", type=int, default=None)
    p_work.add_argument("--once", action="store_true")
    p_work.add_argument("--simulate", action="store_true")

    sub.add_parser("status", help="Show paired status and local queue stats")
    p_ui = sub.add_parser("ui", help="Launch desktop status window")
    p_ui.add_argument("--smoke-ms", type=int, default=None, help="Auto-close UI cleanly after N ms (smoke test)")

    args = parser.parse_args(argv)
    data_dir = Path(args.data_dir)

    if args.command == "discover":
        cmd_discover(args.terminal_path)
        return 0
    if args.command == "test-connection":
        cmd_test_connection(args.terminal_path)
        return 0
    if args.command == "pair":
        cmd_pair(args)
        return 0
    if args.command == "worker":
        cmd_worker(args)
        return 0
    if args.command == "status":
        vault = CredentialVault(data_dir / "credentials.vault.json")
        try:
            creds = vault.load()
            vault_err = None
        except Exception as exc:
            creds = None
            vault_err = str(exc)
        queue = PersistentSyncQueue(data_dir / "sync_queue.sqlite3")
        _safe_print(
            json.dumps(
                {
                    "version": __version__,
                    "schemaVersion": SCHEMA_VERSION,
                    "frozen": bool(getattr(sys, "frozen", False)),
                    "pythonVersion": platform.python_version(),
                    "readOnlyGuarantee": True,
                    "paired": bool(creds),
                    "deviceId": creds.get("deviceId") if creds else None,
                    "backendUrl": creds.get("backendUrl") if creds else None,
                    "vaultError": vault_err,
                    "queue": queue.queue_stats(),
                },
                indent=2,
            )
        )
        return 0
    if args.command == "ui" or args.command is None:
        smoke_env = os.environ.get("ALPHAPIPS_MT5_UI_SMOKE_MS")
        smoke_ms = getattr(args, "smoke_ms", None) or (int(smoke_env) if smoke_env else None)
        launch_desktop_status_ui(data_dir, ui_smoke_ms=smoke_ms)
        return 0
    return 1


if __name__ == "__main__":
    raise SystemExit(main())

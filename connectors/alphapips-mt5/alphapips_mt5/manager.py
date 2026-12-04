"""
Supervisor managing isolated worker OS processes per MT5 terminal installation
(MetaQuotes' official MT5 Python library supports one terminal connection per process).
Includes Windows per-user Run-key autostart management (zero Admin privileges needed).
"""

from __future__ import annotations

import logging
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Dict, List, Optional

logger = logging.getLogger("alphapips_mt5.manager")


def _worker_base_command(python_exe: Optional[str] = None) -> List[str]:
    """
    Resolves the right executable to run worker subcommands cleanly in BOTH:
    - PyInstaller frozen --onedir bundles (uses sibling `alphapips-mt5-cli.exe` when running from GUI exe)
    - Standard Python source environments (`python -m alphapips_mt5.cli`)
    """
    if getattr(sys, "frozen", False):
        exe_path = Path(sys.executable)
        cli_candidate = exe_path.parent / ("alphapips-mt5-cli.exe" if sys.platform == "win32" else "alphapips-mt5-cli")
        if cli_candidate.exists():
            return [str(cli_candidate)]
        return [str(exe_path)]
    return [python_exe or sys.executable, "-m", "alphapips_mt5.cli"]


class SupervisedTerminalProcess:
    def __init__(self, terminal_path: str, cmd: List[str], headless: bool = True) -> None:
        self.terminal_path = terminal_path
        self.cmd = cmd
        self.headless = headless
        self.proc: subprocess.Popen | None = None
        self.restarts = 0
        self.last_started_utc: Optional[str] = None
        self.last_exit_code: Optional[int] = None

    def start(self) -> None:
        if self.proc is None or self.proc.poll() is not None:
            kwargs: dict = {}
            if self.headless and sys.platform == "win32":
                kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000)
                kwargs["stdin"] = subprocess.DEVNULL
            self.proc = subprocess.Popen(self.cmd, **kwargs)
            self.last_started_utc = datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")
            logger.info("Started supervised MT5 worker pid=%s for terminal=%s", self.proc.pid, self.terminal_path)

    def stop(self) -> None:
        if self.proc is not None:
            if self.proc.poll() is None:
                self.proc.terminate()
                try:
                    self.proc.wait(timeout=5)
                except subprocess.TimeoutExpired:
                    self.proc.kill()
                logger.info("Stopped supervised MT5 worker for terminal=%s", self.terminal_path)
            self.last_exit_code = self.proc.poll()
        self.proc = None

    def is_running(self) -> bool:
        if self.proc is None:
            return False
        code = self.proc.poll()
        if code is not None:
            self.last_exit_code = code
            return False
        return True


class ConnectorSupervisor:
    def __init__(self, python_exe: OptionalString = None) -> None:
        self.python_exe = python_exe or sys.executable
        self.workers: Dict[str, SupervisedTerminalProcess] = {}

    def register_terminal(
        self,
        terminal_path: str,
        data_dir: Path,
        backend_url: str,
        *,
        backfill_days: Optional[int] = None,
        connection_id: Optional[str] = None,
        simulate: bool = False,
    ) -> None:
        cmd = _worker_base_command(self.python_exe) + [
            "--data-dir",
            str(data_dir),
            "worker",
            "--backend-url",
            backend_url,
            "--terminal-path",
            terminal_path,
        ]
        if backfill_days is not None and backfill_days > 0:
            cmd.extend(["--backfill-days", str(int(backfill_days))])
        if connection_id:
            cmd.extend(["--connection-id", connection_id])
        if simulate:
            cmd.append("--simulate")
        self.workers[terminal_path] = SupervisedTerminalProcess(terminal_path, cmd, headless=True)

    def start_all(self) -> None:
        for w in self.workers.values():
            w.start()

    def ensure_healthy(self) -> None:
        for w in self.workers.values():
            if not w.is_running():
                w.restarts += 1
                logger.warning("Restarting exited MT5 worker (%s, restart #%s)", w.terminal_path, w.restarts)
                w.start()

    def stop_all(self) -> None:
        for w in self.workers.values():
            w.stop()

    def statuses(self) -> List[Dict[str, object]]:
        out: List[Dict[str, object]] = []
        for path, w in self.workers.items():
            running = w.is_running()
            out.append(
                {
                    "terminalPath": path,
                    "running": running,
                    "pid": w.proc.pid if running and w.proc else None,
                    "restarts": w.restarts,
                    "lastStartedUtc": w.last_started_utc,
                    "lastExitCode": w.last_exit_code,
                }
            )
        return out


OptionalString = str | None


def set_windows_autostart(enabled: bool, command_line: str) -> bool:
    """
    Configures HKCU Run key for launching the connector on Windows logon
    without requiring administrator privileges.
    """
    if sys.platform != "win32":
        return False
    import winreg  # type: ignore

    key_path = r"Software\Microsoft\Windows\CurrentVersion\Run"
    value_name = "AlphaPipsMT5Connector"
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key_path, 0, winreg.KEY_SET_VALUE) as key:
        if enabled:
            winreg.SetValueEx(key, value_name, 0, winreg.REG_SZ, command_line)
        else:
            try:
                winreg.DeleteValue(key, value_name)
            except FileNotFoundError:
                pass
    return True

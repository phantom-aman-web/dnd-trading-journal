"""
Supervisor managing isolated worker OS processes per MT5 terminal installation
(MetaQuotes' official MT5 Python library supports one terminal connection per process).
Includes Windows per-user Run-key autostart management (zero Admin privileges needed).
"""

from __future__ import annotations

import subprocess
import sys
import time
from pathlib import Path
from typing import Dict, List


class SupervisedTerminalProcess:
    def __init__(self, terminal_path: str, cmd: List[str]) -> None:
        self.terminal_path = terminal_path
        self.cmd = cmd
        self.proc: subprocess.Popen | None = None
        self.restarts = 0

    def start(self) -> None:
        if self.proc is None or self.proc.poll() is not None:
            self.proc = subprocess.Popen(self.cmd)

    def stop(self) -> None:
        if self.proc is not None and self.proc.poll() is None:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                self.proc.kill()
        self.proc = None

    def is_running(self) -> bool:
        return self.proc is not None and self.proc.poll() is None


class ConnectorSupervisor:
    def __init__(self, python_exe: OptionalString = None) -> None:
        self.python_exe = python_exe or sys.executable
        self.workers: Dict[str, SupervisedTerminalProcess] = {}

    def register_terminal(self, terminal_path: str, data_dir: Path, backend_url: str) -> None:
        cmd = [
            self.python_exe,
            "-m",
            "alphapips_mt5.cli",
            "worker",
            "--backend-url",
            backend_url,
            "--terminal-path",
            terminal_path,
            "--data-dir",
            str(data_dir),
        ]
        self.workers[terminal_path] = SupervisedTerminalProcess(terminal_path, cmd)

    def start_all(self) -> None:
        for w in self.workers.values():
            w.start()

    def ensure_healthy(self) -> None:
        for w in self.workers.values():
            if not w.is_running():
                w.restarts += 1
                w.start()

    def stop_all(self) -> None:
        for w in self.workers.values():
            w.stop()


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

"""
Discovers installed and running MetaTrader 5 desktop terminals on Windows
without hardcoding a single vendor path.
"""

from __future__ import annotations

import os
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable, List, Optional


@dataclass
class DiscoveredTerminal:
    terminal_path: str
    label: str
    discovery_source: str  # running_process | metaquotes_origin | program_files | manual
    exists: bool = True


DEFAULT_SEARCH_ROOTS = [
    r"C:\Program Files",
    r"C:\Program Files (x86)",
]


def _scan_metaquotes_origins(appdata_dir: Optional[str]) -> List[DiscoveredTerminal]:
    results: List[DiscoveredTerminal] = []
    if not appdata_dir:
        return results
    base = Path(appdata_dir) / "MetaQuotes" / "Terminal"
    if not base.exists():
        return results
    for child in base.iterdir():
        if not child.is_dir():
            continue
        origin = child / "origin.txt"
        if origin.exists():
            try:
                raw_dir = origin.read_text(encoding="utf-16", errors="ignore").strip()
                if not raw_dir:
                    raw_dir = origin.read_text(encoding="utf-8", errors="ignore").strip()
            except Exception:
                continue
            if raw_dir:
                exe_64 = Path(raw_dir) / "terminal64.exe"
                exe_32 = Path(raw_dir) / "terminal.exe"
                chosen = exe_64 if exe_64.exists() else exe_32 if exe_32.exists() else None
                if chosen:
                    results.append(
                        DiscoveredTerminal(
                            terminal_path=str(chosen),
                            label=Path(raw_dir).name,
                            discovery_source="metaquotes_origin",
                            exists=True,
                        )
                    )
    return results


def _scan_running_processes() -> List[DiscoveredTerminal]:
    results: List[DiscoveredTerminal] = []
    if sys.platform != "win32":
        return results
    try:
        cmd = [
            "powershell",
            "-NoProfile",
            "-Command",
            "Get-Process terminal64,terminal -ErrorAction SilentlyContinue | Select-Object -ExpandProperty Path",
        ]
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        proc = subprocess.run(
            cmd,
            capture_output=True,
            text=True,
            timeout=5,
            creationflags=creationflags,
        )
        if proc.returncode == 0:
            for line in proc.stdout.splitlines():
                p = line.strip()
                if p and Path(p).exists():
                    results.append(
                        DiscoveredTerminal(
                            terminal_path=p,
                            label=Path(p).parent.name,
                            discovery_source="running_process",
                            exists=True,
                        )
                    )
    except Exception:
        pass
    return results


def _scan_program_files(roots: Iterable[str]) -> List[DiscoveredTerminal]:
    results: List[DiscoveredTerminal] = []
    for root in roots:
        root_path = Path(root)
        if not root_path.exists():
            continue
        try:
            for sub in root_path.iterdir():
                if not sub.is_dir():
                    continue
                for exe_name in ("terminal64.exe", "terminal.exe"):
                    candidate = sub / exe_name
                    if candidate.exists():
                        results.append(
                            DiscoveredTerminal(
                                terminal_path=str(candidate),
                                label=sub.name,
                                discovery_source="program_files",
                                exists=True,
                            )
                        )
        except OSError:
            continue
    return results


def discover_mt5_terminals(
    manual_paths: Optional[Iterable[str]] = None,
    extra_roots: Optional[Iterable[str]] = None,
    appdata_override: Optional[str] = None,
    include_running: bool = True,
) -> List[DiscoveredTerminal]:
    """
    Combines running processes, MetaQuotes Terminal origin files,
    Program Files installations, and user-provided terminal paths.
    Deduplicates strictly by normalized executable path.
    """
    candidates: List[DiscoveredTerminal] = []
    if include_running:
        candidates.extend(_scan_running_processes())

    appdata = appdata_override if appdata_override is not None else os.environ.get("APPDATA")
    candidates.extend(_scan_metaquotes_origins(appdata))

    roots = list(extra_roots) if extra_roots is not None else DEFAULT_SEARCH_ROOTS
    candidates.extend(_scan_program_files(roots))

    for m_path in manual_paths or []:
        cleaned = str(m_path).strip().strip('"')
        if not cleaned:
            continue
        p = Path(cleaned)
        if p.is_dir():
            p64 = p / "terminal64.exe"
            p = p64 if p64.exists() else (p / "terminal.exe")
        candidates.append(
            DiscoveredTerminal(
                terminal_path=str(p),
                label=p.parent.name or str(p),
                discovery_source="manual",
                exists=p.exists(),
            )
        )

    deduped: dict[str, DiscoveredTerminal] = {}
    for c in candidates:
        key = os.path.normcase(os.path.normpath(c.terminal_path))
        if key not in deduped:
            deduped[key] = c
    return list(deduped.values())

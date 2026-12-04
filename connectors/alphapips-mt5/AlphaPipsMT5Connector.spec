# -*- mode: python ; coding: utf-8 -*-
from PyInstaller.utils.hooks import collect_all

mt5_datas, mt5_binaries, mt5_hiddenimports = collect_all("MetaTrader5")
np_datas, np_binaries, np_hiddenimports = collect_all("numpy")

hiddenimports = sorted(
    set(
        [
            "MetaTrader5",
            "numpy",
            "tkinter",
            "tkinter.messagebox",
            "tkinter.simpledialog",
            "sqlite3",
            "alphapips_mt5",
            "alphapips_mt5.cli",
            "alphapips_mt5.discovery",
            "alphapips_mt5.manager",
            "alphapips_mt5.mt5_adapter",
            "alphapips_mt5.queue_store",
            "alphapips_mt5.security",
            "alphapips_mt5.sync_client",
            "alphapips_mt5.worker",
        ]
        + mt5_hiddenimports
        + np_hiddenimports
    )
)

datas = mt5_datas + np_datas + [
    ("README.md", "."),
    ("requirements.txt", "."),
    ("uninstall.ps1", "."),
]
binaries = mt5_binaries + np_binaries

a_gui = Analysis(
    ["launcher_entry.py"],
    pathex=["."],
    binaries=binaries,
    datas=datas,
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
)
pyz_gui = PYZ(a_gui.pure)

exe_gui = EXE(
    pyz_gui,
    a_gui.scripts,
    [],
    exclude_binaries=True,
    name="AlphaPipsMT5Connector",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=False,
)

a_cli = Analysis(
    ["launcher_entry.py"],
    pathex=["."],
    binaries=binaries,
    datas=[],
    hiddenimports=hiddenimports,
    hookspath=[],
    hooksconfig={},
    runtime_hooks=[],
    excludes=[],
    noarchive=False,
)
pyz_cli = PYZ(a_cli.pure)

exe_cli = EXE(
    pyz_cli,
    a_cli.scripts,
    [],
    exclude_binaries=True,
    name="alphapips-mt5-cli",
    debug=False,
    bootloader_ignore_signals=False,
    strip=False,
    upx=False,
    console=True,
)

coll = COLLECT(
    exe_gui,
    a_gui.binaries,
    a_gui.datas,
    exe_cli,
    a_cli.binaries,
    a_cli.datas,
    strip=False,
    upx=False,
    name="AlphaPipsMT5Connector",
)

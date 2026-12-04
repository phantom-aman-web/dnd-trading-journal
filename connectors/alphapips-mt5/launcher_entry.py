"""PyInstaller entry point preserving absolute alphapips_mt5 package context."""

import sys
from alphapips_mt5.cli import main

if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))

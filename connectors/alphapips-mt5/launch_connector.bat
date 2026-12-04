@echo off
setlocal
cd /d "%~dp0"
set PYTHONPATH=%~dp0
where py >nul 2>&1
if %errorlevel%==0 (
  py -m alphapips_mt5.cli ui
) else (
  python -m alphapips_mt5.cli ui
)
endlocal

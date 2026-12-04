# Builds standalone Windows --onedir distribution using PyInstaller
# Prefers dedicated venv Python at .\.venv\Scripts\python.exe if present.
$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$VenvPython = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
if (Test-Path $VenvPython) {
  $PyExe = $VenvPython
} else {
  $PyExe = "python"
}

Write-Host "Using Python: $PyExe"
& $PyExe -c "import MetaTrader5, PyInstaller, tkinter, sqlite3; print('MetaTrader5', MetaTrader5.__version__, 'PyInstaller', PyInstaller.__version__)"

& $PyExe -m PyInstaller --noconfirm --clean "AlphaPipsMT5Connector.spec"
if ($LASTEXITCODE -ne 0) {
  throw "PyInstaller --onedir build failed with exit code $LASTEXITCODE"
}

$DistDir = Join-Path $PSScriptRoot "dist\AlphaPipsMT5Connector"
$GuiExe = Join-Path $DistDir "AlphaPipsMT5Connector.exe"
$CliExe = Join-Path $DistDir "alphapips-mt5-cli.exe"
if (!(Test-Path $GuiExe) -or !(Test-Path $CliExe)) {
  throw "Expected built executables missing inside $DistDir"
}

Write-Host "One-folder build completed cleanly:"
Write-Host "  GUI: $GuiExe"
Write-Host "  CLI: $CliExe"

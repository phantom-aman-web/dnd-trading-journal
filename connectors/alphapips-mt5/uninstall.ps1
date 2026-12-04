# Cleanly uninstalls AlphaPips MT5 Connector local credentials, queue, logs, and optional autostart entry
$ErrorActionPreference = "SilentlyContinue"

Remove-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -Name "AlphaPipsMT5Connector" -ErrorAction SilentlyContinue

$DataDir = Join-Path $env:LOCALAPPDATA "AlphaPips\MT5Connector"
if (Test-Path $DataDir) {
  Remove-Item -Path $DataDir -Recurse -Force
  Write-Host "Removed connector data directory: $DataDir"
}
Write-Host "AlphaPips MT5 Connector local state removed cleanly."

# Installs the freshly built AUREL for the current user (no administrator rights) and starts it.
# Usage: .\scripts\install-local.ps1   (after `npx tauri build`)
$ErrorActionPreference = "Stop"
$setup = Get-ChildItem "$PSScriptRoot\..\target\release\bundle\nsis\AUREL_*_x64-setup.exe" |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
if (-not $setup) { throw "No installer found: run 'npx tauri build' first." }

# a running AUREL would keep its files locked
Get-Process aurel -ErrorAction SilentlyContinue | ForEach-Object { $_.CloseMainWindow() | Out-Null }
Start-Sleep -Seconds 2
Get-Process aurel -ErrorAction SilentlyContinue | Stop-Process -Force

Write-Host "Installing $($setup.Name) ..."
Start-Process -FilePath $setup.FullName -ArgumentList "/S" -Wait

$exe = Join-Path $env:LOCALAPPDATA "AUREL\aurel.exe"
if (-not (Test-Path $exe)) { throw "AUREL was not found at $exe after installing." }
Write-Host "Installed: $exe ($((Get-Item $exe).VersionInfo.ProductVersion))"
Start-Process -FilePath $exe
Write-Host "AUREL started."

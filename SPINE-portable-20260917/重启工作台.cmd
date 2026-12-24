@echo off
setlocal
set "PORT=%~1"
if "%PORT%"=="" set "PORT=5178"
set "SPINE_PKG=%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$ErrorActionPreference='Stop'; $pkg=(Get-Item -LiteralPath $env:SPINE_PKG).FullName.TrimEnd('\'); $nodeExe=Join-Path $pkg 'CODE\.toolchain\node\node.exe'; $hostScript=Join-Path $pkg 'CODE\scripts\component-workspace-host.mjs'; $targets=@(Get-CimInstance Win32_Process -ErrorAction Stop | Where-Object { $_.Name -eq 'node.exe' -and $_.ExecutablePath -eq $nodeExe -and $_.CommandLine -and $_.CommandLine.IndexOf($hostScript, [System.StringComparison]::OrdinalIgnoreCase) -ge 0 }); if ($targets.Count -eq 0) { Write-Host 'No portable SPINE host is running. Starting...' } else { foreach ($t in $targets) { Write-Host ('Stopping workspace host PID ' + $t.ProcessId); Stop-Process -Id $t.ProcessId -Force -ErrorAction SilentlyContinue }; foreach ($t in $targets) { for ($i=0; $i -lt 50; $i++) { if (-not (Get-Process -Id $t.ProcessId -ErrorAction SilentlyContinue)) { break }; Start-Sleep -Milliseconds 100 }; if (Get-Process -Id $t.ProcessId -ErrorAction SilentlyContinue) { [Console]::Error.WriteLine('Failed to stop workspace host PID ' + $t.ProcessId); exit 1 } }; Write-Host 'Stopped previous host. Starting...' }"
if errorlevel 1 goto :fail
set "SPINE_PKG="
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0CODE\scripts\start.ps1" -Hidden -Port %PORT%
if errorlevel 1 goto :fail
exit /b 0

:fail
pause
exit /b 1

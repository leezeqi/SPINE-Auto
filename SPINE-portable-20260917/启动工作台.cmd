@echo off
setlocal
set "PORT=%~1"
if "%PORT%"=="" set "PORT=5178"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0CODE\scripts\start.ps1" -Hidden -Port %PORT%
if errorlevel 1 pause

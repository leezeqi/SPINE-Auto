@echo off
setlocal
set "PORT=%~1"
if "%PORT%"=="" set "PORT=5180"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0host\stop.ps1" -Port %PORT%
if errorlevel 1 pause

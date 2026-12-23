@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\start.ps1" -Hidden -Reconnect -Port 5178
if errorlevel 1 pause

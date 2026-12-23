@echo off
"%~dp0..\CODE\.toolchain\node\node.exe" "%~dp0校验包完整性.mjs"
if errorlevel 1 pause

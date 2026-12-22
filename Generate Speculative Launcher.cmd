@echo off
setlocal
cd /d "%~dp0"
"%~dp0Vanta Unified.exe" --run-tool=generate-speculative-launcher.mjs
pause

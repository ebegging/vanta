@echo off
setlocal
cd /d "%~dp0"
echo Submit a six-role self-review to your running Vanta at port 4185.
choice /m "Create the self-review task"
if errorlevel 2 exit /b 0
"%~dp0Vanta Unified.exe" --run-tool=launch-self-review.mjs
pause

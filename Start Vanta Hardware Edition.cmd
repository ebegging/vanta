@echo off
setlocal
cd /d "%~dp0"
set VANTA_INFERENCE_SLOTS=4
set VANTA_TEAM_PARALLEL=4
set VANTA_BUILD_WORKERS=32
echo Optional parallel profile: monitor your VRAM usage.
"%~dp0Vanta Unified.exe"
if errorlevel 1 pause

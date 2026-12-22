@echo off
setlocal
cd /d "%~dp0"
if exist "Vanta Unified.exe" (
  "Vanta Unified.exe" --diagnostics
  echo Browser and development dependencies are already bundled.
  pause
  exit /b 0
)
where node >nul 2>&1
if errorlevel 1 (
  echo ERROR: Node.js 22 or newer is required for the optional Playwright browser worker.
  echo Install Node.js and reopen this window.
  pause
  exit /b 1
)
where npm >nul 2>&1
if errorlevel 1 (
  echo ERROR: npm is missing. Repair or reinstall Node.js.
  pause
  exit /b 1
)
echo Installing optional local browser dependencies...
call npm install --no-audit --no-fund
if errorlevel 1 goto failed
echo Installing Chromium for Playwright...
call npx playwright install chromium
if errorlevel 1 goto failed
echo.
echo Browser tools installed. Vision inference additionally requires an Ollama vision model,
echo for example gemma4:12b-it-q4_K_M. No vision model will be pulled automatically.
echo For semantic documentation search, optionally run: ollama pull nomic-embed-text
echo The crawler can retrieve public pages with Web permission and cache Markdown offline.
pause
exit /b 0
:failed
echo.
echo Installation did not finish. Check network access and available disk space.
pause
exit /b 1


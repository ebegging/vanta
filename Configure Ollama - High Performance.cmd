@echo off
setlocal
cd /d "%~dp0"
title Configure Ollama Balanced Performance
where powershell.exe >nul 2>nul
if errorlevel 1 (
  echo PowerShell is required to configure Windows Ollama environment variables.
  pause
  exit /b 1
)
echo Defaults: one parallel request, 8K server context, FP16 cache, Flash Attention.
echo Existing custom USER values are preserved. A backup is saved before changes.
echo Vanta controls its request context separately. Ollama is not restarted here.
echo Advanced options: tools\configure-ollama.ps1 -ParallelRequests 2 -ContextLength 16384
echo Quantized cache is optional and changes precision: -KvCacheType q8_0
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\configure-ollama.ps1" %*
if errorlevel 1 echo Ollama configuration could not finish.
pause

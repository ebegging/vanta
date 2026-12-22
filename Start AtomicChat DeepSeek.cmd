@echo off
setlocal
set "ATOMIC_START=E:\VantaModels\AtomicChat-DeepSeek-V4.1-1017-IQ1_M\Start-AtomicChat.ps1"
if not exist "%ATOMIC_START%" (
  echo AtomicChat setup was not found on E:. See AtomicChat IQ1_M Setup.md.
  pause
  exit /b 1
)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%ATOMIC_START%"
if errorlevel 1 pause

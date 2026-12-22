@echo off
setlocal
cd /d "%~dp0"
if exist "E:\VantaModels\AtomicChat-DeepSeek-V4.1-1017-IQ1_M\Start-AtomicChat.ps1" powershell.exe -NoProfile -ExecutionPolicy Bypass -File "E:\VantaModels\AtomicChat-DeepSeek-V4.1-1017-IQ1_M\Start-AtomicChat.ps1"
"%~dp0Vanta Unified.exe"
if errorlevel 1 pause

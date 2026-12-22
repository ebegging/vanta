@echo off
setlocal
title Ollama Cloud sign-in
where ollama >nul 2>nul
if errorlevel 1 (
  echo Install Ollama first, then run this file again.
  pause
  exit /b 1
)
echo Follow the Ollama sign-in link to authorize this PC for cloud models.
ollama signin
pause

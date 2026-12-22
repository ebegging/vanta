@echo off
setlocal
cd /d "%~dp0"
title Add DeepSeek V4.1 Flash 1017 to Vanta
where ollama >nul 2>nul
if errorlevel 1 (
  echo Install Ollama first, then run this file again.
  pause
  exit /b 1
)
echo Adding DeepSeek V4.1 Flash 1017 through Ollama Cloud.
echo This model uses internet and an Ollama account; inference runs in the cloud.
echo Your OpenAI API key is not used for this model.
ollama pull deepseek-v4.1-flash:1017-cloud
if errorlevel 1 (
  echo Could not add the model. Check the Ollama error above.
  pause
  exit /b 1
)
echo Added. Select DeepSeek V4.1 Flash 1017 - Ollama Cloud in Vanta.
echo If Ollama asks you to sign in, run: ollama signin
pause

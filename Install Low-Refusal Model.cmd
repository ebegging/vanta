@echo off
setlocal
cd /d "%~dp0"
echo.
echo Vanta Abliterated Model Setup - Qwen3.5 9B and Qwen3 14B
 echo.
where ollama >nul 2>&1
if errorlevel 1 (
  echo ERROR: Ollama was not found. Install or start Ollama first.
  pause
  exit /b 1
)
echo This downloads two community-built abliterated models, about 16 GB total.
echo Qwen3.5 9B is the smaller vision/tools model; Qwen3 14B is a text/tools model.
echo It uses modified weights to reduce refusals; it does not guarantee zero refusals.
echo Your existing models will NOT be overwritten.
echo.
choice /C YN /M "Download and install both local models"
if errorlevel 2 exit /b 0
ollama pull huihui_ai/qwen3.5-abliterated:9b
if errorlevel 1 (
  echo Qwen3.5 9B download failed. Run this installer again to resume.
  pause
  exit /b 1
)
ollama pull huihui_ai/qwen3-abliterated:14b
if errorlevel 1 (
  echo Download failed. Check your internet connection and free disk space.
  pause
  exit /b 1
)
echo.
echo Creating Vanta's custom vanta-open:14b model alias...
ollama create vanta-open:14b -f "Modelfile.low-refusal"
if errorlevel 1 (
  echo Alias creation failed. You can still select huihui_ai/qwen3-abliterated:14b in Vanta.
  pause
  exit /b 1
)
echo.
echo SUCCESS. In Vanta select Qwen3.5 9B, Qwen3 14B, or Vanta Open 14B.
echo Refresh Vanta or restart the dashboard if the model is not listed.
pause

@echo off
setlocal
cd /d "%~dp0"
echo.
echo Vanta Optional Qwen3.8 27B Abliterated Setup
echo.
where ollama >nul 2>&1
if errorlevel 1 (
  echo ERROR: Ollama was not found. Install or start Ollama first.
  pause
  exit /b 1
)
echo This downloads the publisher's Q4_K_M model, about 18 GB.
echo It supports vision, tools and thinking.
echo On a 16 GB RTX 5080, it uses GPU and system RAM. Start with 4K context.
echo.
choice /C YN /M "Download and install Qwen3.8 27B Abliterated"
if errorlevel 2 exit /b 0
ollama pull huihui_ai/Qwen3.8-abliterated:27b-q4_K_M
if errorlevel 1 (
  echo Download failed. Run this installer again to resume the download.
  pause
  exit /b 1
)
echo.
echo SUCCESS. In Vanta select Qwen3.8 27B - Abliterated - Local.
echo Refresh Vanta if the model is not listed yet.
pause

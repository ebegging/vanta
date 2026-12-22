@echo off
setlocal
cd /d "%~dp0"
title Optional Ollama Large Models
where ollama >nul 2>nul
if errorlevel 1 (
  echo Ollama is not found in PATH. Install Ollama, then try again.
  pause
  exit /b 1
)
echo ----------------------------------------------
echo Vanta Hardware Edition - Optional large models
echo ----------------------------------------------
echo [1] qwen3.8:27b  ^(about 18 GB download; Vanta detects it automatically after install^)
echo [2] qwen2.5:72b  ^(about 47 GB download^)
echo [3] llama3.3:70b ^(about 43 GB download^)
echo [4] Install all three
echo [0] Cancel
set /p MODEL_CHOICE=Choose model [0-4]: 
if "%MODEL_CHOICE%"=="1" goto QWEN38
if "%MODEL_CHOICE%"=="2" goto QWEN25
if "%MODEL_CHOICE%"=="3" goto LLAMA
if "%MODEL_CHOICE%"=="4" goto ALL
if "%MODEL_CHOICE%"=="0" exit /b 0
echo Invalid choice.
pause
exit /b 1
:QWEN38
ollama pull qwen3.8:27b
goto END
:QWEN25
ollama pull qwen2.5:72b
goto END
:LLAMA
ollama pull llama3.3:70b
goto END
:ALL
ollama pull qwen3.8:27b
if errorlevel 1 goto END
ollama pull qwen2.5:72b
if errorlevel 1 goto END
ollama pull llama3.3:70b
:END
echo Models you have installed:
ollama list
pause

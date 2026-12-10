@echo off
REM Double-click to install Retirement Planner with Docker (runs install.ps1 for you).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
echo.
pause

@echo off
REM Double-click to update Retirement Planner (backs up your data first).
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0update.ps1"
echo.
pause

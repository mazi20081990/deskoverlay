@echo off
REM Set / view DeskOverlay data directory (writes data-location.json in project root)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0tools\set-data-dir.ps1"
echo.
pause

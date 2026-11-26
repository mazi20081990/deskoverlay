@echo off
cd /d "%~dp0"
echo ============================================
echo  DeskOverlay 工作台 - 本地服务启动
echo ============================================
echo.
echo  启动后浏览器打开: http://localhost:1420
echo  停止: 在本窗口按 Ctrl+C
echo.
start "" http://localhost:1420
node tools\dev-server.js
pause

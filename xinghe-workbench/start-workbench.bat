@echo off
cd /d "%~dp0"
rem 本地版不跑提醒定时器：状态只在云端，由云端统一发送
set "CICI_SCHEDULER=0"

rem If already running, just open the browser (avoid port-in-use error)
netstat -ano | findstr ":8848" | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 goto opened

echo Starting Xinghe · Intelligent Teacher Workbench on http://127.0.0.1:8848 ...
start "" cmd /c "timeout /t 2 >nul & start http://127.0.0.1:8848"
node server.js
echo.
echo Server exited. If it says port in use, the workbench is already running - just open http://127.0.0.1:8848
pause
exit /b 0

:opened
start "" http://127.0.0.1:8848
exit /b 0

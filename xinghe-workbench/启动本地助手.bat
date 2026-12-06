@echo off
chcp 65001 >nul
title 星禾·教师智能工作台 · 本地小助手
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo   没找到 Node.js。请先安装 Node.js 20 或更高版本：https://nodejs.org
  echo.
  pause
  exit /b 1
)

echo.
echo   正在启动本地小助手……这个窗口不要关。
echo.
node "local-agent\agent.js"

echo.
echo   本地小助手已退出。
pause

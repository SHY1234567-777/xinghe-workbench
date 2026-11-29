@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
cd /d "%~dp0.."

echo.
echo   Cici 工作台 - 微信读取环境安装（只做一次）
echo   --------------------------------------------------
echo   建一个独立 Python 环境，装「读微信本地库」的依赖。
echo   不动系统 Python，也不改微信本身。约 200MB，需要联网 3-6 分钟。
echo.

set "VENV=%LOCALAPPDATA%\cici-wechat-bridge\venv"
set "WHL=%~dp0..\bridge\wechatauto_replica-1.2.4.1-py3-none-any.whl"
if not exist "%WHL%" (
  echo [x] 找不到 bridge\wechatauto_replica-1.2.4.1-py3-none-any.whl
  echo     请确认整个工作台目录是完整拷贝过来的。
  pause & exit /b 1
)

set "PYCMD="
py -3.12 -c "import sys" >nul 2>nul && set "PYCMD=py -3.12"
if not defined PYCMD ( py -3.11 -c "import sys" >nul 2>nul && set "PYCMD=py -3.11" )
if not defined PYCMD ( py -3.10 -c "import sys" >nul 2>nul && set "PYCMD=py -3.10" )
if not defined PYCMD ( py -3 -c "import sys" >nul 2>nul && set "PYCMD=py -3" )
if not defined PYCMD ( python -c "import sys" >nul 2>nul && set "PYCMD=python" )
if not defined PYCMD (
  echo [x] 没找到 Python。
  echo     请先装 Python 3.10 - 3.12（安装时勾选 "Add python.exe to PATH"）
  echo     下载地址：https://www.python.org/downloads/
  pause & exit /b 1
)
echo [1/3] 建环境：%VENV%
if not exist "%VENV%\Scripts\python.exe" (
  %PYCMD% -m venv "%VENV%"
  if errorlevel 1 ( echo [x] 建虚拟环境失败 & pause & exit /b 1 )
)
echo [2/3] 装依赖（第一次慢，请等）
"%VENV%\Scripts\python.exe" -m pip install --upgrade pip >nul 2>nul
"%VENV%\Scripts\python.exe" -m pip install "%WHL%"
if errorlevel 1 ( echo [x] 装依赖失败，检查网络后重跑本脚本 & pause & exit /b 1 )
echo [3/3] 自检
"%VENV%\Scripts\python.exe" "%~dp0..\bridge\wechat_bridge.py" doctor
echo.
echo 装好了。回到工作台刷新页面，就能拉接龙 / 周自评 / 学生信息表。
pause

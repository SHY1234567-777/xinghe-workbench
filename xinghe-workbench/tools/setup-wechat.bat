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

rem 已经装好就直接结束，别重复装一遍
if exist "%VENV%\Scripts\python.exe" (
  "%VENV%\Scripts\python.exe" -c "import wechatauto" >nul 2>nul
  if not errorlevel 1 (
    echo [OK] 微信读取环境已经装好了，不用重复安装。
    echo      如果页面还报错，把工作台服务重启一次（或关掉再重新打开工作台）。
    pause & exit /b 0
  )
  echo [1] 发现上次没装完的环境，先清掉
  rd /s /q "%VENV%"
)

rem ---- 挑一个能用的 Python：必须 3.9 - 3.12 ----
rem 3.13 及以上没有现成的依赖包（winsdk / pywin32 等），装了也导不进来，
rem 会留下一个「有 python.exe 但没库」的空环境，反而把正确环境挡住。
set "PYEXE="
for %%V in (3.12 3.11 3.10 3.9) do (
  if not defined PYEXE (
    for /f "delims=" %%P in ('py -%%V -c "import sys;print(sys.executable)" 2^>nul') do set "PYEXE=%%P"
  )
)
if not defined PYEXE (
  python -c "import sys;sys.exit(0 if sys.version_info<(3,13) else 1)" >nul 2>nul
  if not errorlevel 1 (
    for /f "delims=" %%P in ('python -c "import sys;print(sys.executable)"') do set "PYEXE=%%P"
  )
)
rem uv 装的 Python（py 启动器认不出来，但完全能用）
rem uv 在 Windows 默认放 %APPDATA%\uv\python，老版本可能放 %LOCALAPPDATA%，两处都查
for %%R in ("%APPDATA%\uv\python" "%LOCALAPPDATA%\uv\python") do (
  for /d %%D in ("%%~R\cpython-3.12*") do (
    if not defined PYEXE if exist "%%D\python.exe" set "PYEXE=%%D\python.exe"
  )
  for /d %%D in ("%%~R\cpython-3.11*") do (
    if not defined PYEXE if exist "%%D\python.exe" set "PYEXE=%%D\python.exe"
  )
)

if not defined PYEXE (
  echo [x] 没找到 Python 3.9 - 3.12。
  echo.
  echo     如果这台电脑装的是 3.13 或更新版本：读微信的依赖包还没有对应版本，
  echo     装不上，必须先装 3.12。下载地址：
  echo       https://www.python.org/downloads/release/python-31210/
  echo     安装时勾选 "Add python.exe to PATH"，装完重跑本脚本。
  pause & exit /b 1
)
echo [环境] %PYEXE%

echo [2/3] 建环境：%VENV%
"%PYEXE%" -m venv "%VENV%"
if errorlevel 1 ( echo [x] 建虚拟环境失败 & pause & exit /b 1 )

echo [3/3] 装依赖（第一次慢，请等）
"%VENV%\Scripts\python.exe" -m pip install --upgrade pip >nul 2>nul
"%VENV%\Scripts\python.exe" -m pip install "%WHL%"
if errorlevel 1 (
  echo.
  echo [x] 装依赖失败，常见原因：
  echo     1^) 网络不通或不稳定 - 换网络重跑本脚本
  echo     2^) Python 版本不对 - 必须是 3.9-3.12，当前是：
  "%VENV%\Scripts\python.exe" -V
  echo     已删除这次建的空环境，不会挡住下次安装。
  rd /s /q "%VENV%"
  pause & exit /b 1
)

echo [自检] 导入测试
"%VENV%\Scripts\python.exe" -c "import wechatauto" >nul 2>nul
if errorlevel 1 (
  echo [x] 依赖装上了但导入失败。请把上面的输出截图给技术。
  rd /s /q "%VENV%"
  pause & exit /b 1
)
"%VENV%\Scripts\python.exe" "%~dp0..\bridge\wechat_bridge.py" doctor

echo.
echo 装好了。回到工作台刷新页面，就能拉接龙 / 周自评 / 学生信息表。
pause

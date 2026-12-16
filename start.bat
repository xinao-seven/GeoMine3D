@echo off
chcp 65001 >nul
setlocal

set "SCRIPT=%~dp0scripts\start.ps1"
if not exist "%SCRIPT%" (
  echo [GeoMine3D] 找不到启动脚本: "%SCRIPT%"
  exit /b 1
)

set "PS_EXE=powershell.exe"
where powershell.exe >nul 2>&1 || set "PS_EXE=pwsh.exe"

set "ARGS=%*"
if /i "%~1"=="-h" set "ARGS=help"
if /i "%~1"=="--help" set "ARGS=help"
if /i "%~1"=="/?" set "ARGS=help"
if /i "%~1"=="/h" set "ARGS=help"

%PS_EXE% -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" %ARGS%
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo [GeoMine3D] 执行失败^(exit=%RC%^)。可执行 "%~nx0 status" 查看状态；排障见 README.md。
)
exit /b %RC%

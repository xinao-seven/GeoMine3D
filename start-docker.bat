@echo off
chcp 65001 >nul
setlocal
rem 命令: up（默认）/ start / seed / rebuild / down / restart / status / logs / help
rem 首次部署: start-docker.bat seed 登记完整演示数据（幂等可重复执行）

set "SCRIPT=%~dp0scripts\docker-start.ps1"
if not exist "%SCRIPT%" (
  echo [GeoMine3D] 找不到启动脚本: "%SCRIPT%"
  exit /b 1
)

set "PS_EXE=powershell.exe"
where powershell.exe >nul 2>&1 || set "PS_EXE=pwsh.exe"

rem Let the selected shell resolve its own built-in modules (including Get-Acl).
set "PSModulePath="
%PS_EXE% -NoProfile -ExecutionPolicy Bypass -File "%SCRIPT%" %*
set "RC=%ERRORLEVEL%"
if not "%RC%"=="0" (
  echo.
  echo [GeoMine3D] 全 Docker 启动失败^(exit=%RC%^)。可执行 "start-docker.bat logs" 查看日志。
)
exit /b %RC%

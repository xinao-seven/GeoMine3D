#!/usr/bin/env bash
# GeoMine3D 全 Docker 一键启动（Windows Git Bash 包装；实际逻辑在 scripts/docker-start.ps1）
# 等价命令：up | start | seed | rebuild | down | restart | status | logs | help
# 首次部署：./start-docker.sh seed 登记完整演示数据（幂等，可重复执行）
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

case "${1:-}" in
  -h|--help|/?|/h)
    set -- help
    ;;
esac

PS_EXE=""
if command -v powershell.exe >/dev/null 2>&1; then
  PS_EXE="powershell.exe"
elif [ -x "/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe" ]; then
  PS_EXE="/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe"
elif command -v pwsh >/dev/null 2>&1; then
  PS_EXE="pwsh"
else
  echo "[GeoMine3D] 未找到 PowerShell。本启动脚本仅支持 Windows（请使用 start-docker.bat 或直接执行 docker compose 命令）。" >&2
  exit 1
fi

exec "$PS_EXE" -NoProfile -ExecutionPolicy Bypass -File "$SCRIPT_DIR/scripts/docker-start.ps1" "$@"

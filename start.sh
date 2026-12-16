#!/usr/bin/env bash
# GeoMine3D 启动脚本（Windows Git Bash 包装；实际逻辑在 scripts/start.ps1）
# 等价命令：start | stop | stop-all | restart | status | install-guard | uninstall-guard | help
# 端口：Java 后端 18080，前端 dev:java 5185。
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
  echo "[GeoMine3D] 未找到 PowerShell。本启动脚本仅支持 Windows（请使用 start.bat 或安装 PowerShell 7+）。" >&2
  exit 1
fi

exec "$PS_EXE" -NoProfile -ExecutionPolicy Bypass -File "$SCRIPT_DIR/scripts/start.ps1" "$@"

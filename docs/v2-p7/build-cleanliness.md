# P7a · 交付构建洁净清单

构建命令：`cd GeoMine3D && npm run build`（`vue-tsc -b && vite build`，production 模式；交付判定 `mode === 'production' || mode === 'java'`）。
结果：通过（仅保留既有的 >500 kB 分包提示），日志 `docs/v2-p7/logs/build.log`。

## 1. dist 文件清单（14 个）

```
assets/GeoWorkspaceView-*.js
assets/GeoWorkspaceView-*.css
assets/ThesisCaptureView-*.js
assets/ThesisCaptureView-*.css
assets/index-*.js
assets/index-*.css
assets/_plugin-vue_export-helper-*.js
assets/meshoptimizer-*.js
assets/useProjectContext-*.js
favicon.svg
icon.svg
icons.svg
index.html
runtime-config.js
```

完整文件名与字节由 `docs/v2-p7/static-audit.json` 的 `distAudit.files` 记录。

## 2. 不发布 / 不烘焙核对（static-audit 断言 PASS）

| 检查 | 结果 |
|---|---|
| `v2-mock/`、`fixtures/`、`samples/`、`templates/`、`settlement-prototype.html` | 均不在 `dist`（`forbiddenPaths: []`） |
| `/api/v1/remote/ws` 字符串 | 0 |
| `/static/models` 字符串 | 0 |
| `workspaceApi` 字符串 | 0 |
| `/fixtures/section-bb-prime` / `section-bb-prime` 字符串 | 0 |
| `v2-mock` 字符串 | 0 |
| 调试桥 `startRemoteBridgeClient` / `new WebSocket(` | 0 |
| 明文口令 `Admin@12345` | 0（构建不加载 `.env.java.local`；运行时由 `runtime-config.js` 注入） |
| 静态服务禁止入口：`?remote=1` | `remote` 被路由剥离，`window.__geomine === undefined` |
| 静态服务禁止入口：`/workspace/local` | 重定向 `/workspace/7?version=7` |
| 静态服务禁止入口：`?source=python` | query 被剥离，来源为 Java |
| 未知路由 | 回演示工作台 `/workspace/7?version=7` |

## 3. 静态分发与反代

- `vite preview`（仅验收）或 Nginx 托管 `dist/`；`runtime-config.js` 默认无密钥，部署方在运行目录覆盖以注入 Java 凭据（见 `docs/v2-p7/RUNBOOK.md` §3.2）。
- 反代只转发 Java 业务服务：`/java-api/ → http://127.0.0.1:18080/api/`；不配置 `/api`、`/static`、`/data` 到 Python 8000。
- Python 仅作为 Java 编排的内部计算服务；浏览器网络审计（dev 736 / static 746 条 Java 请求，旧路径 0）见 `docs/v2-p7/network-audit.json`、`static-audit.json`。

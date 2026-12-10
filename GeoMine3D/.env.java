# Java W4 分析接口数据源（本机联调 / 论文闸门取证）
# 用法：npm run dev:java
#
# fixture（默认）仍走 public/fixtures/section-bb-prime.json；
# java 模式调用 POST /api/v1/projects/{p}/analysis/section。
VITE_SECTION_SOURCE=java

# 开发代理前缀：vite.config.ts 把 /java-api 转发到 VITE_JAVA_BACKEND_URL
# （默认 http://127.0.0.1:18080），并去掉 /java-api 前缀。
VITE_JAVA_API_BASE=/java-api/v1

# 12-04 正式包导入后的项目与版本 ID；留空时版本取项目 activeVersionId。
VITE_JAVA_PROJECT_ID=
VITE_JAVA_VERSION_ID=

# 二期.5 UI 收整开关（默认：建模关闭、沉陷开启、调试界面关闭、首版后端入口关闭）
# VITE_MODELING_ENABLED=false
# VITE_SETTLEMENT_ENABLED=true
# VITE_DEBUG_UI=false
# VITE_LEGACY_BACKEND_ENABLED=false

# 鉴权：优先使用 VITE_JAVA_TOKEN；否则用用户名/密码登录换取 JWT。
# 密码不要提交到仓库，放在 .env.java.local（.gitignore 的 *.local 已覆盖）。
VITE_JAVA_USERNAME=admin
VITE_JAVA_PASSWORD=

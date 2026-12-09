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

# 鉴权：优先使用 VITE_JAVA_TOKEN；否则用用户名/密码登录换取 JWT。
# 密码不要提交到仓库，放在 .env.java.local（.gitignore 的 *.local 已覆盖）。
VITE_JAVA_USERNAME=admin
VITE_JAVA_PASSWORD=

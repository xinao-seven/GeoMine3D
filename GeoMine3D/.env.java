# Java 分析接口数据源与本地开发配置
# 用法：npm run dev:java
#
# 默认数据源为 Java；仅显式设置 VITE_SECTION_SOURCE=fixture 时才读取
# public/fixtures/section-bb-prime.json（开发/验收夹具）。
VITE_SECTION_SOURCE=java

# 开发代理前缀：vite.config.ts 把 /java-api 转发到 VITE_JAVA_BACKEND_URL
# （默认 http://127.0.0.1:18080），并去掉 /java-api 前缀。
VITE_JAVA_API_BASE=/java-api/v1

# 首屏默认项目与固定版本 ID；版本留空时取项目 activeVersionId。
VITE_JAVA_PROJECT_ID=
VITE_JAVA_VERSION_ID=

# 开发调试界面（默认关闭；静态构建不启用调试桥）
# VITE_DEBUG_UI=false

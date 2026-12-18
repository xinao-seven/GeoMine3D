# 多阶段构建：Node 编译前端静态资源 + Nginx 提供生产服务。
# 敏感构建参数（VITE_JAVA_*）由 docker compose 通过 build args 注入，不在仓库文件里硬编码。
FROM node:24-alpine AS build
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

ARG VITE_SECTION_SOURCE=java
ARG VITE_JAVA_API_BASE=/java-api/v1
ARG VITE_JAVA_PROJECT_ID=
ARG VITE_JAVA_VERSION_ID=
ARG VITE_JAVA_USERNAME=admin
ARG VITE_JAVA_PASSWORD=
ARG VITE_JAVA_TOKEN=
ENV VITE_SECTION_SOURCE=$VITE_SECTION_SOURCE \
    VITE_JAVA_API_BASE=$VITE_JAVA_API_BASE \
    VITE_JAVA_PROJECT_ID=$VITE_JAVA_PROJECT_ID \
    VITE_JAVA_VERSION_ID=$VITE_JAVA_VERSION_ID \
    VITE_JAVA_USERNAME=$VITE_JAVA_USERNAME \
    VITE_JAVA_PASSWORD=$VITE_JAVA_PASSWORD \
    VITE_JAVA_TOKEN=$VITE_JAVA_TOKEN

RUN npm run build

FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=5 \
  CMD wget -q -O /dev/null http://127.0.0.1/ || exit 1

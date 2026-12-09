# 多阶段构建：Maven 编译 + JRE 运行。
# 干净环境一键启动见 docker-compose.yml 的 app profile：
#   docker compose --profile app up -d --build --wait
FROM maven:3.9-eclipse-temurin-21 AS build
WORKDIR /workspace
# 先只复制 pom，利用层缓存预取依赖；源码变更不会重新下载全部依赖。
COPY pom.xml .
RUN mvn -B -q -DskipTests dependency:go-offline
COPY src ./src
RUN mvn -B -q -DskipTests package

FROM eclipse-temurin:21-jre
WORKDIR /app
# 固定非 root 运行账户；容器内不写业务文件（上传落 multipart 临时目录）。
RUN useradd --system --uid 10001 --create-home geomine3d
COPY --from=build /workspace/target/geomine3d-backend-*.jar /app/app.jar

# JVM 按容器内存上限自适应，避免写死 -Xmx 在大包导入时 OOM。
ENV JAVA_TOOL_OPTIONS="-XX:MaxRAMPercentage=75"

# readiness 覆盖 MySQL/Redis/MinIO/Flyway；全部就绪才 200。
# 基础镜像自带 curl，无需额外安装。
HEALTHCHECK --interval=10s --timeout=5s --start-period=40s --retries=12 \
  CMD curl -fsS http://127.0.0.1:8080/actuator/health/readiness > /dev/null || exit 1

USER 10001
EXPOSE 8080
ENTRYPOINT ["java", "-jar", "/app/app.jar"]

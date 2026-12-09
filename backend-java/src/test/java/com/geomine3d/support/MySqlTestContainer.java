package com.geomine3d.support;

import org.testcontainers.containers.MySQLContainer;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.SQLException;
import java.sql.Statement;

/**
 * 整个测试 JVM 共享一个 MySQL 8 Testcontainers 实例。
 *
 * <p>Spring 契约测试使用容器默认库；Flyway/约束测试各自创建独立数据库，
 * 避免迁移历史与数据互相污染。</p>
 */
public final class MySqlTestContainer {

    public static final MySQLContainer<?> INSTANCE = new MySQLContainer<>("mysql:8.0")
            .withDatabaseName("geomine3d")
            .withUsername("geomine3d")
            .withPassword("geomine3d");

    static {
        INSTANCE.start();
    }

    private MySqlTestContainer() {
    }

    /** 基于容器默认库 URL 替换出另一个数据库的 JDBC URL。 */
    public static String jdbcUrl(String database) {
        String url = INSTANCE.getJdbcUrl();
        int queryIndex = url.indexOf('?');
        String base = queryIndex >= 0 ? url.substring(0, queryIndex) : url;
        String query = queryIndex >= 0 ? url.substring(queryIndex) : "";
        String withoutDb = base.substring(0, base.lastIndexOf('/') + 1);
        return withoutDb + database + query;
    }

    /** 重建一个干净的数据库（仅用于非 Spring 的迁移/约束测试）。 */
    public static void recreateDatabase(String database) {
        // Testcontainers 的 MySQLContainer 会把 MYSQL_ROOT_PASSWORD 设为配置密码，
        // 这里用 root 连接以创建独立测试库，并把权限授予应用账号。
        try (Connection connection = DriverManager.getConnection(
                INSTANCE.getJdbcUrl(), "root", INSTANCE.getPassword());
             Statement statement = connection.createStatement()) {
            statement.execute("DROP DATABASE IF EXISTS `" + database + "`");
            statement.execute("CREATE DATABASE `" + database + "` CHARACTER SET utf8mb4");
            statement.execute("GRANT ALL PRIVILEGES ON `" + database + "`.* TO '"
                    + INSTANCE.getUsername() + "'@'%'");
            statement.execute("FLUSH PRIVILEGES");
        } catch (SQLException e) {
            throw new IllegalStateException("重建测试数据库失败: " + database, e);
        }
    }
}

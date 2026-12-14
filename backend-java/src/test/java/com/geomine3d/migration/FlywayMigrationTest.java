package com.geomine3d.migration;

import com.geomine3d.support.MySqlTestContainer;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.output.MigrateResult;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.LinkedHashSet;
import java.util.Set;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * W1-02 验收：空库初始化成功；重复 migrate 不重复应用；validate 通过；核心表齐全。
 * 使用独立数据库，避免与 Spring 契约测试共享数据。
 */
class FlywayMigrationTest {

    private static final String DB = "w1_flyway_test";
    private Flyway flyway;

    @BeforeEach
    void setUp() {
        MySqlTestContainer.recreateDatabase(DB);
        flyway = Flyway.configure()
                .dataSource(MySqlTestContainer.jdbcUrl(DB),
                        MySqlTestContainer.INSTANCE.getUsername(),
                        MySqlTestContainer.INSTANCE.getPassword())
                .locations("classpath:db/migration")
                .load();
        MigrateResult first = flyway.migrate();
        assertThat(first.migrationsExecuted).isEqualTo(11);
    }

    @Test
    void emptyDatabaseMigratesAndRestartDoesNotReapply() {
        assertThat(flyway.info().applied()).hasSize(11);
        assertThat(flyway.info().pending()).isEmpty();
        assertThat(flyway.info().current().getVersion().getVersion()).isEqualTo("11");

        MigrateResult second = flyway.migrate();

        assertThat(second.migrationsExecuted).isZero();
        assertThat(flyway.info().applied()).hasSize(11);
        flyway.validate();
    }

    @Test
    void createsAllCoreAndReservedTables() throws SQLException {
        assertThat(tableNames()).contains(
                "app_users",
                "file_blobs",
                "projects",
                "model_versions",
                "model_assets",
                "auxiliary_models",
                "settlement_fields",
                "boreholes",
                "borehole_segments",
                "version_publications",
                "section_bookmarks",
                "import_runs",
                "section_results",
                "section_jobs",
                "audit_events",
                "modeling_tasks",
                "visual_preferences",
                "borehole_resource_sources",
                "borehole_log_segments");
        assertThat(tableNames()).hasSize(19);
    }

    private Set<String> tableNames() throws SQLException {
        Set<String> tables = new LinkedHashSet<>();
        try (Connection connection = DriverManager.getConnection(
                MySqlTestContainer.jdbcUrl(DB),
                MySqlTestContainer.INSTANCE.getUsername(),
                MySqlTestContainer.INSTANCE.getPassword());
             Statement statement = connection.createStatement();
             ResultSet resultSet = statement.executeQuery(
                     "SELECT table_name FROM information_schema.tables WHERE table_schema = '" + DB + "'")) {
            while (resultSet.next()) {
                tables.add(resultSet.getString(1));
            }
        }
        tables.remove("flyway_schema_history");
        return tables;
    }
}

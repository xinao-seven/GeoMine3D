package com.geomine3d.migration;

import com.geomine3d.support.MySqlTestContainer;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.AfterEach;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;

import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.time.LocalDateTime;
import java.time.ZoneOffset;
import java.util.UUID;

import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * W1-02 验收：MySQL 层覆盖项目归属（复合外键）、外键、唯一约束与 CHECK。
 * 使用独立数据库，每个用例重建。
 */
class SchemaConstraintTest {

    private static final String DB = "w1_schema_test";
    private static final LocalDateTime NOW = LocalDateTime.now(ZoneOffset.UTC);
    private static final SecureRandom RANDOM = new SecureRandom();

    private Connection connection;

    @BeforeEach
    void setUp() throws SQLException {
        MySqlTestContainer.recreateDatabase(DB);
        Flyway.configure()
                .dataSource(MySqlTestContainer.jdbcUrl(DB),
                        MySqlTestContainer.INSTANCE.getUsername(),
                        MySqlTestContainer.INSTANCE.getPassword())
                .locations("classpath:db/migration")
                .load()
                .migrate();
        connection = DriverManager.getConnection(
                MySqlTestContainer.jdbcUrl(DB),
                MySqlTestContainer.INSTANCE.getUsername(),
                MySqlTestContainer.INSTANCE.getPassword());
        connection.setAutoCommit(true);
    }

    @AfterEach
    void tearDown() throws SQLException {
        if (connection != null) {
            connection.close();
        }
    }

    @Test
    void usernameIsUnique() throws SQLException {
        insertUser("duplicate-user");
        expectSqlFailure(() -> insertUser("duplicate-user"));
    }

    @Test
    void versionRequiresExistingProject() {
        expectSqlFailure(() -> insertVersion(999_999L, 1L, 1L));
    }

    @Test
    void versionNumberIsUniqueWithinProject() throws SQLException {
        long userId = insertUser("version-unique");
        long projectId = insertProject("version-unique");
        insertVersion(projectId, 1L, userId);

        expectSqlFailure(() -> insertVersion(projectId, 1L, userId));
    }

    @Test
    void activeVersionMustBelongToSameProject() throws SQLException {
        long userId = insertUser("ownership");
        long projectA = insertProject("ownership-a");
        long projectB = insertProject("ownership-b");
        long versionOfB = insertVersion(projectB, 1L, userId);

        // projects(id, active_version_id) → model_versions(project_id, id)：跨项目指针必须被拒绝
        expectSqlFailure(() -> updateActiveVersion(projectA, versionOfB));
    }

    @Test
    void assetRequiresRegisteredFileHashes() throws SQLException {
        long userId = insertUser("asset-fk");
        long projectId = insertProject("asset-fk");
        long versionId = insertVersion(projectId, 1L, userId);

        expectSqlFailure(() -> insertAsset(versionId, "L01", 1, randomSha(), randomSha()));
    }

    @Test
    void assetCodeAndLayerAreUniqueWithinVersion() throws SQLException {
        long userId = insertUser("asset-unique");
        long projectId = insertProject("asset-unique");
        long versionId = insertVersion(projectId, 1L, userId);
        byte[] render = insertBlob();
        byte[] shell = insertBlob();
        insertAsset(versionId, "L01", 1, render, shell);

        expectSqlFailure(() -> insertAsset(versionId, "L01", 2, render, shell));
        expectSqlFailure(() -> insertAsset(versionId, "L02", 1, render, shell));
    }

    @Test
    void readyVersionRequiresOriginAndSnapshotHashes() throws SQLException {
        long userId = insertUser("ready-check");
        long projectId = insertProject("ready-check");
        long versionId = insertVersion(projectId, 1L, userId);

        expectSqlFailure(() -> execute(
                "UPDATE model_versions SET `state` = 'READY' WHERE id = ?", versionId));
    }

    @Test
    void boreholeSegmentRequiresParentAndValidDepthRange() throws SQLException {
        long userId = insertUser("borehole");
        long projectId = insertProject("borehole");
        long versionId = insertVersion(projectId, 1L, userId);
        long boreholeId = insertBorehole(versionId);

        expectSqlFailure(() -> execute("""
                INSERT INTO borehole_segments
                    (borehole_id, sequence_no, layer_name, top_depth_m, bottom_depth_m, source_ref)
                VALUES (?, 1, 'layer', 10.0, 5.0, 'src')
                """, boreholeId));

        expectSqlFailure(() -> execute("""
                INSERT INTO borehole_segments
                    (borehole_id, sequence_no, layer_name, top_depth_m, bottom_depth_m, source_ref)
                VALUES (999999, 1, 'layer', 0.0, 5.0, 'src')
                """));
    }

    // ------------------------------------------------------------------
    // JDBC helpers
    // ------------------------------------------------------------------

    private long insertUser(String username) throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement("""
                        INSERT INTO app_users (username, password_hash, role, enabled, created_at)
                        VALUES (?, 'hash', 'ADMIN', TRUE, ?)
                        """,
                Statement.RETURN_GENERATED_KEYS)) {
            statement.setString(1, username);
            statement.setObject(2, NOW);
            statement.executeUpdate();
            return generatedId(statement);
        }
    }

    private long insertProject(String name) throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement("""
                        INSERT INTO projects (name, crs_key, revision, created_at, updated_at)
                        VALUES (?, 'EPSG:4545', 0, ?, ?)
                        """,
                Statement.RETURN_GENERATED_KEYS)) {
            statement.setString(1, name);
            statement.setObject(2, NOW);
            statement.setObject(3, NOW);
            statement.executeUpdate();
            return generatedId(statement);
        }
    }

    private long insertVersion(long projectId, long versionNo, long createdBy) throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement("""
                        INSERT INTO model_versions
                            (project_id, version_no, label, `state`, display_z_scale, created_by, created_at)
                        VALUES (?, ?, 'v1', 'DRAFT', 1, ?, ?)
                        """,
                Statement.RETURN_GENERATED_KEYS)) {
            statement.setLong(1, projectId);
            statement.setLong(2, versionNo);
            statement.setLong(3, createdBy);
            statement.setObject(4, NOW);
            statement.executeUpdate();
            return generatedId(statement);
        }
    }

    private byte[] insertBlob() throws SQLException {
        byte[] sha = randomSha();
        try (PreparedStatement statement = connection.prepareStatement("""
                INSERT INTO file_blobs (sha256, size_bytes, created_at) VALUES (?, 10, ?)
                """)) {
            statement.setBytes(1, sha);
            statement.setObject(2, NOW);
            statement.executeUpdate();
        }
        return sha;
    }

    private void insertAsset(long versionId, String code, int layerIndex, byte[] render, byte[] shell)
            throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement("""
                INSERT INTO model_assets
                    (model_version_id, code, layer_index, name, kind, color_hex, render_sha256, shell_sha256)
                VALUES (?, ?, ?, 'name', NULL, '#aabbcc', ?, ?)
                """)) {
            statement.setLong(1, versionId);
            statement.setString(2, code);
            statement.setInt(3, layerIndex);
            statement.setBytes(4, render);
            statement.setBytes(5, shell);
            statement.executeUpdate();
        }
    }

    private long insertBorehole(long versionId) throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement("""
                        INSERT INTO boreholes
                            (model_version_id, code, name, x_m, y_m, collar_z_m, total_depth_m, source_ref)
                        VALUES (?, ?, NULL, 0, 0, 100, 100, 'src')
                        """,
                Statement.RETURN_GENERATED_KEYS)) {
            statement.setLong(1, versionId);
            statement.setString(2, "BH-" + UUID.randomUUID());
            statement.executeUpdate();
            return generatedId(statement);
        }
    }

    private void updateActiveVersion(long projectId, long versionId) throws SQLException {
        execute("UPDATE projects SET active_version_id = ? WHERE id = ?", versionId, projectId);
    }

    private void execute(String sql, Object... params) throws SQLException {
        try (PreparedStatement statement = connection.prepareStatement(sql)) {
            for (int i = 0; i < params.length; i++) {
                statement.setObject(i + 1, params[i]);
            }
            statement.executeUpdate();
        }
    }

    private static long generatedId(PreparedStatement statement) throws SQLException {
        try (ResultSet keys = statement.getGeneratedKeys()) {
            if (!keys.next()) {
                throw new SQLException("未生成主键");
            }
            return keys.getLong(1);
        }
    }

    private static byte[] randomSha() {
        byte[] sha = new byte[32];
        RANDOM.nextBytes(sha);
        return sha;
    }

    private static void expectSqlFailure(SqlAction action) {
        assertThatThrownBy(action::run).isInstanceOf(SQLException.class);
    }

    @FunctionalInterface
    private interface SqlAction {
        void run() throws Exception;
    }
}

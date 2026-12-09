package com.geomine3d.health;

import com.geomine3d.infra.config.SchemaHealthIndicator;
import org.flywaydb.core.Flyway;
import org.flywaydb.core.api.MigrationInfo;
import org.flywaydb.core.api.MigrationInfoService;
import org.flywaydb.core.api.MigrationVersion;
import org.junit.jupiter.api.Test;
import org.springframework.boot.actuate.health.Health;
import org.springframework.boot.actuate.health.Status;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.when;

/** readiness 的 schema 探针：无迁移/有待应用迁移都为 DOWN。 */
class SchemaHealthIndicatorTest {

    @Test
    void upWhenMigrationAppliedAndNothingPending() {
        Flyway flyway = mock(Flyway.class);
        MigrationInfoService info =
                mock(MigrationInfoService.class);
        MigrationInfo current = mock(MigrationInfo.class);
        when(info.current()).thenReturn(current);
        when(info.pending()).thenReturn(new MigrationInfo[0]);
        when(current.getVersion()).thenReturn(MigrationVersion.fromVersion("2"));
        when(current.getDescription()).thenReturn("phase1 tables");
        when(flyway.info()).thenReturn(info);

        Health health = new SchemaHealthIndicator(flyway).health();

        assertThat(health.getStatus()).isEqualTo(Status.UP);
        assertThat(health.getDetails()).containsEntry("version", "2");
    }

    @Test
    void downWhenNoMigrationApplied() {
        Flyway flyway = mock(Flyway.class);
        MigrationInfoService info =
                mock(MigrationInfoService.class);
        when(info.current()).thenReturn(null);
        when(flyway.info()).thenReturn(info);

        assertThat(new SchemaHealthIndicator(flyway).health().getStatus()).isEqualTo(Status.DOWN);
    }

    @Test
    void downWhenPendingMigrationExists() {
        Flyway flyway = mock(Flyway.class);
        MigrationInfoService info =
                mock(MigrationInfoService.class);
        when(info.current()).thenReturn(mock(MigrationInfo.class));
        when(info.pending()).thenReturn(new MigrationInfo[]{mock(MigrationInfo.class)});
        when(flyway.info()).thenReturn(info);

        assertThat(new SchemaHealthIndicator(flyway).health().getStatus()).isEqualTo(Status.DOWN);
    }
}

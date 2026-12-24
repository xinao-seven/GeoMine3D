package com.geomine3d.packageimport;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.config.AppProperties;
import com.geomine3d.importer.PackageStagerImpl;
import com.geomine3d.port.PendingUpload;
import com.geomine3d.service.model.NpyReader;
import com.geomine3d.support.PackageFixtures;
import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.util.List;
import java.util.Map;
import org.junit.jupiter.api.Test;
import static org.assertj.core.api.Assertions.*;

class ArchiveSecurityTest {
    private static PendingUpload zip(String name, byte[] data) {
        byte[] bytes = PackageFixtures.zip(Map.of(name, data));
        return new PendingUpload() {
            public InputStream open() { return new ByteArrayInputStream(bytes); }
            public long size() { return bytes.length; }
            public String originalFilename() { return "test.zip"; }
        };
    }

    @Test void traversalRatioQuotaAndCleanup() {
        var stager = new PackageStagerImpl(new AppProperties(null, null, null,
                new AppProperties.PackageImportSettings(4L << 20, 500), null, null, null));
        for (var upload : List.of(zip("../bad", new byte[2]), zip("large", new byte[2 << 20]),
                zip("dir/", new byte[128]))) {
            assertThatThrownBy(() -> stager.stage(List.of(), upload)).isInstanceOf(DomainException.class);
        }
        var small = zip("ok", new byte[10]);
        var first = stager.stage(List.of(), small);
        var second = stager.stage(List.of(), small);
        assertThatThrownBy(() -> stager.stage(List.of(), small)).isInstanceOf(DomainException.class);
        stager.cleanup(first);
        stager.cleanup(second);
        assertThat(first.root()).doesNotExist();
        var limited = new PackageStagerImpl(new AppProperties(null, null, null,
                new AppProperties.PackageImportSettings(1024, 500), null, null, null));
        assertThatThrownBy(() -> limited.stage(List.of(), zip("over", new byte[2048])))
                .isInstanceOf(DomainException.class);
    }

    @Test void npzTruncatedOversizedAndInvalidDimensions() {
        for (var bytes : List.of(new byte[2 << 20],
                new byte[]{(byte)147,78,85,77,80,89,2,0,1,0},
                new byte[]{(byte)147,78,85,77,80,89,2,0,-1,-1,-1,127})) {
            assertThat(NpyReader.readPositions(PackageFixtures.zip(Map.of("positions_A.npy", bytes)), "A")).isNull();
        }
    }
}

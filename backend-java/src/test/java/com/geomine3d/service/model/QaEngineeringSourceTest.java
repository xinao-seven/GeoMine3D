package com.geomine3d.service.model;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.service.project.ModelVersion;
import com.geomine3d.service.project.VersionState;
import org.junit.jupiter.api.Test;

import java.time.Instant;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class QaEngineeringSourceTest {
    private static final String SNAPSHOT = "6dbdabd62f3479176e4aadec93ff48b476983b9a6ba82cb3cc6550f6c7854d69";

    private static ModelVersion readyVersion(String catalogSha256, String manifestSha256) {
        return new ModelVersion(
                1L, 1L, 1L, "qa", VersionState.READY,
                37428072.485d, 4300144.085d, 1149.6585127075148d, 20d,
                BlobKeys.fromHex(catalogSha256), BlobKeys.fromHex(manifestSha256),
                BlobKeys.fromHex(SNAPSHOT), 1L, Instant.EPOCH, Instant.EPOCH);
    }

    @Test
    void everyPinnedFileRejectsOneBitChangeAndTruncation() {
        var source = new QaEngineeringSource();
        for (var part : List.of(source.roadway, source.workingFace, source.alignment)) {
            byte[] digest = BlobKeys.fromHex(part.sha256());
            assertThat(digest).hasSize(32);
            part.verify(part.size(), digest);
            assertThatThrownBy(() -> part.verify(part.size() - 1, digest)).isInstanceOf(DomainException.class);
            digest[0] ^= 1;
            assertThatThrownBy(() -> part.verify(part.size(), digest)).isInstanceOf(DomainException.class);
        }
    }

    @Test
    void allowsRegisteredPackagesIncludingC182ReviewDelivery() {
        QaEngineeringSource.requireTarget(readyVersion(
                "0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa",
                "ebb32e1c6e93472fd48b576e2d1a967ce5ca67f2fbda43108683f7e1d8b39a53"));
        QaEngineeringSource.requireTarget(readyVersion(
                "74e2e1a10b5edc5e91d6c826783aeeefb2cf53ec420713355c86ccacf7ac769e",
                "36d38d76b16c601e1fe00ddc350deb011fe63aefeb11c299785b0aa30b2086f5"));
        QaEngineeringSource.requireTarget(readyVersion(
                "eb2c2aff076858ee44c1b957a54585308babd425f9a005977bd0c5dccaf887ab",
                "869e1095eaaad59b63b756b957072a9230299ccd4fcd37bf4d21a9b5a2a7a080"));
        QaEngineeringSource.requireTarget(readyVersion(
                "68a0e5471956ead2f2e2b7bbf8c7af6f290a0adb0f66212cfb7942436ea786bc",
                "d767829018b6e04195ba91a5cd10adb7f1168c1af81ceec1676c2844fc35ea46"));

        assertThatThrownBy(() -> QaEngineeringSource.requireTarget(readyVersion(
                "68a0e5471956ead2f2e2b7bbf8c7af6f290a0adb0f66212cfb7942436ea786bc",
                "0000000000000000000000000000000000000000000000000000000000000000")))
                .isInstanceOf(DomainException.class);
    }
}

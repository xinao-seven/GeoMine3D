package com.geomine3d.service.model;

import com.geomine3d.common.domain.DomainException;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

class QaEngineeringSourceTest {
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
}

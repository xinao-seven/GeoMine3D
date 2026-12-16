package com.geomine3d.geometry.vtu;

import org.junit.jupiter.api.Test;

import java.net.URL;
import java.nio.file.Path;
import java.util.Objects;

import static org.junit.jupiter.api.Assertions.assertEquals;

/**
 * VTU 读取锚点：L01 32826 points, 32337 cells, offsets[-1]=193765。
 *
 * <p>夹具来自十四层交付的 {@code L01.vtu}，存放于测试资源
 * {@code src/test/resources/golden/vtu/L01.vtu}；与八对象正式包（另一套划分）
 * 不是同一文件，因此不走 -Dgeomine3d.package，直接从 classpath 读取。</p>
 */
class VtuReaderTest {
    @Test
    void decodesL01AnchorCounts() throws Exception {
        URL resource = Objects.requireNonNull(
                VtuReaderTest.class.getResource("/golden/vtu/L01.vtu"),
                "缺少测试资源 golden/vtu/L01.vtu");
        VtuReader.Grid g = VtuReader.read(Path.of(resource.toURI()));
        assertEquals(32826, g.points().length);
        assertEquals(32337, g.cellCount());
        assertEquals(193765, g.offsets()[g.offsets().length - 1]);
    }
}

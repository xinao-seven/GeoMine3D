package com.geomine3d.geometry;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.geometry.glb.GlbMesh;
import com.geomine3d.geometry.glb.GlbReader;
import com.geomine3d.geometry.glb.GlbSource;
import com.geomine3d.geometry.glb.GlbSummary;
import com.geomine3d.support.GlbFixtures;
import org.junit.jupiter.api.Assumptions;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

import java.nio.file.Files;
import java.nio.file.Path;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * 最小 GLB 解析器单元测试（W2-01，W3 复用）。
 *
 * <p>覆盖正式包 accessor 组合、截断/越界、未支持扩展、节点变换、非索引 primitive，
 * 以及真实 12-04 包 L01 壳的计数核验（文件不存在时跳过，保持测试可移植）。</p>
 */
class GlbReaderTest {

    private static final String DEFAULT_PACKAGE = "src/test/resources/packages/"
            + "hybrid_five_unit_gpr_engineering_20261204/hybrid";

    @TempDir
    Path tempDir;

    @Test
    void parsesOfficialAccessorCombination() throws Exception {
        Path file = write("L01.glb", GlbFixtures.valid((byte) 1, (byte) 2, (byte) 3));
        GlbSource source = new GlbSource("L01", "L01.glb");

        GlbSummary summary = GlbReader.validate(file, source);
        assertThat(summary.vertexCount()).isEqualTo(3);
        assertThat(summary.triangleCount()).isEqualTo(1);
        assertThat(summary.primitiveCount()).isEqualTo(1);
        assertThat(summary.min()).containsExactly(0d, 0d, 0d);
        assertThat(summary.max()).containsExactly(1d, 1d, 0d);

        GlbMesh mesh = GlbReader.read(file, source);
        assertThat(mesh.primitives()).hasSize(1);
        assertThat(mesh.primitives().get(0).positions()).hasSize(9);
        assertThat(mesh.primitives().get(0).indices()).containsExactly(0, 1, 2);
        // 坐标保持 Z-up 局部米制，不做原点平移/Y-up/20×
        assertThat(mesh.primitives().get(0).positions()[5]).isEqualTo(0d);
    }

    @Test
    void rejectsTruncatedAndBadMagic() throws Exception {
        assertCode(writeAndValidate("truncated.glb",
                GlbFixtures.truncated(GlbFixtures.valid((byte) 1, (byte) 2, (byte) 3))),
                ErrorCode.PACKAGE_INVALID);
        assertCode(writeAndValidate("bad-magic.glb",
                GlbFixtures.badMagic(GlbFixtures.valid((byte) 1, (byte) 2, (byte) 3))),
                ErrorCode.PACKAGE_INVALID);
    }

    @Test
    void rejectsIndexOutOfBounds() throws Exception {
        DomainException exception = writeAndValidate("bad-index.glb", GlbFixtures.indexOutOfBounds());
        assertThat(exception.errorCode()).isEqualTo(ErrorCode.PACKAGE_INVALID);
        assertThat(exception.details()).singleElement()
                .satisfies(issue -> {
                    assertThat(issue.objectCode()).isEqualTo("L01");
                    assertThat(issue.path()).isEqualTo("L01.glb");
                    assertThat(issue.reason()).isEqualTo("INDEX_OUT_OF_BOUNDS");
                });
    }

    @Test
    void rejectsUnsupportedAccessorCombinations() throws Exception {
        assertCode(writeAndValidate("position.glb", GlbFixtures.unsupportedPositionType()),
                ErrorCode.GLB_UNSUPPORTED);
        assertCode(writeAndValidate("indices.glb", GlbFixtures.unsupportedIndexType()),
                ErrorCode.GLB_UNSUPPORTED);
        assertCode(writeAndValidate("attribute.glb", GlbFixtures.extraAttribute()),
                ErrorCode.GLB_UNSUPPORTED);
        assertCode(writeAndValidate("sparse.glb", GlbFixtures.sparseAccessor()),
                ErrorCode.GLB_UNSUPPORTED);
    }

    @Test
    void rejectsColorCountMismatchAndEmptyIndices() throws Exception {
        assertCode(writeAndValidate("color.glb", GlbFixtures.colorCountMismatch()),
                ErrorCode.PACKAGE_INVALID);
        assertCode(writeAndValidate("empty.glb", GlbFixtures.emptyIndices()),
                ErrorCode.PACKAGE_INVALID);
    }

    @Test
    void rejectsNodeTransformNonIndexedDracoAndExternalBuffer() throws Exception {
        assertCode(writeAndValidate("transform.glb", GlbFixtures.nodeTransform()),
                ErrorCode.GLB_UNSUPPORTED);
        assertCode(writeAndValidate("non-indexed.glb", GlbFixtures.nonIndexed()),
                ErrorCode.GLB_UNSUPPORTED);
        assertCode(writeAndValidate("draco.glb", GlbFixtures.dracoExtension()),
                ErrorCode.GLB_UNSUPPORTED);
        assertCode(writeAndValidate("external.glb", GlbFixtures.externalBuffer()),
                ErrorCode.GLB_UNSUPPORTED);
    }

    @Test
    void validatesReal1204PackageShell() {
        Path real = Path.of(System.getProperty("geomine3d.package", DEFAULT_PACKAGE))
                .resolve("L01.glb");
        Assumptions.assumeTrue(Files.exists(real), "12-04 正式包不在本机，跳过真实样本核验");

        GlbSummary summary = GlbReader.validate(real, new GlbSource("L01", "L01.glb"));
        // 由 catalog stats 与 GLB accessor 核对：8403 顶点、16828 三角形
        assertThat(summary.vertexCount()).isEqualTo(8403);
        assertThat(summary.triangleCount()).isEqualTo(16828);
        assertThat(summary.min()[0]).isEqualTo(-6400d);
        assertThat(summary.min()[1]).isEqualTo(-6400d);
        assertThat(summary.max()[0]).isEqualTo(6400d);
        assertThat(summary.max()[1]).isEqualTo(6400d);
    }

    // ------------------------------------------------------------------

    private Path write(String name, byte[] bytes) throws Exception {
        Path path = tempDir.resolve(name);
        Files.write(path, bytes);
        return path;
    }

    private DomainException writeAndValidate(String name, byte[] bytes) throws Exception {
        Path path = write(name, bytes);
        return catchDomain(() -> GlbReader.validate(path, new GlbSource("L01", "L01.glb")));
    }

    private static DomainException catchDomain(org.assertj.core.api.ThrowableAssert.ThrowingCallable callable) {
        try {
            callable.call();
            throw new AssertionError("期望抛出 DomainException");
        } catch (DomainException e) {
            return e;
        } catch (Throwable e) {
            throw new AssertionError("期望 DomainException，实际 " + e, e);
        }
    }

    private static void assertCode(DomainException exception, ErrorCode expected) {
        assertThat(exception.errorCode()).isEqualTo(expected);
        assertThat(exception.details()).isNotEmpty();
    }
}

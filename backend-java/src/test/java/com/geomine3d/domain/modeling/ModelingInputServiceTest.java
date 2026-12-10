package com.geomine3d.domain.modeling;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.port.ObjectStore;
import com.geomine3d.infra.cache.JacksonJsonPayloadCodec;
import com.geomine3d.infra.objectstore.InMemoryObjectStore;
import org.junit.jupiter.api.Test;

import java.io.IOException;
import java.io.InputStream;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

/**
 * M01 任务目录写入测试。
 *
 * <p>使用现有 {@link ObjectStore} 端口的内存实现，验证：校验通过时三件套写入
 * 任务目录且哈希稳定；校验失败不落任何对象；taskId 非法被拒绝；对象存储
 * 中途失败时回滚已写入对象。</p>
 */
class ModelingInputServiceTest {

    private final InMemoryObjectStore store = new InMemoryObjectStore();
    private final ModelingInputService service = new ModelingInputService(
            store, new JacksonJsonPayloadCodec(new ObjectMapper()));

    @Test
    void prepareWritesThreeObjectsIntoTaskDirectory() throws Exception {
        PreparedModelingInput prepared = service.prepare("task-001",
                resource("modeling/valid/location.csv"),
                resource("modeling/valid/strata.csv"));

        assertThat(prepared.taskId()).isEqualTo("task-001");
        assertThat(prepared.locationObjectKey())
                .isEqualTo("modeling-tasks/task-001/normalized/location.csv");
        assertThat(prepared.strataObjectKey())
                .isEqualTo("modeling-tasks/task-001/normalized/strata.csv");
        assertThat(prepared.summaryObjectKey())
                .isEqualTo("modeling-tasks/task-001/normalized/summary.json");
        assertThat(store.exists(prepared.locationObjectKey())).isTrue();
        assertThat(store.exists(prepared.strataObjectKey())).isTrue();
        assertThat(store.exists(prepared.summaryObjectKey())).isTrue();

        String location = read(prepared.locationObjectKey());
        assertThat(location).startsWith("borehole_id,x,y,z\n");
        assertThat(location).contains("J001,37433100.36,4295134.08,1251.2");
        assertThat(prepared.locationSha256()).isEqualTo(
                ModelingCsv.sha256Hex(location.getBytes(StandardCharsets.UTF_8)));

        JsonNode summary = new ObjectMapper().readTree(read(prepared.summaryObjectKey()));
        assertThat(summary.path("contractVersion").asText()).isEqualTo(ModelingContract.VERSION);
        assertThat(summary.path("crsKey").asText()).isEqualTo(ModelingContract.CRS_KEY);
        assertThat(summary.path("sourceDepthDialect").asText())
                .isEqualTo(ModelingContract.DEPTH_CONVENTION);
        assertThat(summary.path("holeCount").asInt()).isEqualTo(4);
        assertThat(summary.path("segmentCount").asInt()).isEqualTo(14);
        assertThat(summary.path("locationSourceSha256").asText()).hasSize(64);
        assertThat(summary.path("totalDepths")).hasSize(4);

        // 同一任务、同一输入重复准备应幂等（键与内容哈希不变）
        PreparedModelingInput again = service.prepare("task-001",
                resource("modeling/valid/location.csv"),
                resource("modeling/valid/strata.csv"));
        assertThat(again.locationSha256()).isEqualTo(prepared.locationSha256());
        assertThat(store.size()).isEqualTo(3);
    }

    @Test
    void prepareWritesNormalizedOutputFromXlsx() {
        PreparedModelingInput prepared = service.prepare("task-xlsx",
                resource("modeling/xlsx/location.xlsx"),
                resource("modeling/xlsx/strata.xlsx"));

        assertThat(store.exists(prepared.locationObjectKey())).isTrue();
        assertThat(store.exists(prepared.strataObjectKey())).isTrue();
        assertThat(store.exists(prepared.summaryObjectKey())).isTrue();
        assertThat(read(prepared.strataObjectKey())).startsWith("""
                borehole_id,layer_name,top_depth,bottom_depth
                X1004,风积砂,0,14
                """);
        assertThat(prepared.summary().sourceDepthDialect())
                .isEqualTo(ModelingContract.DEPTH_CONVENTION_BOTTOM_THICKNESS);
        assertThat(prepared.summary().holeCount()).isEqualTo(3);
    }

    @Test
    void invalidInputWritesNothing() {
        byte[] brokenLocation = """
                borehole_id,x,y
                J001,37433100.36,4295134.08
                """.getBytes(StandardCharsets.UTF_8);

        assertThatThrownBy(() -> service.prepare("task-002", brokenLocation,
                resource("modeling/valid/strata.csv")))
                .isInstanceOf(DomainException.class)
                .satisfies(thrown -> assertThat(((DomainException) thrown).errorCode())
                        .isEqualTo(ErrorCode.MODELING_INPUT_INVALID));
        assertThat(store.size()).isZero();
    }

    @Test
    void invalidTaskIdIsRejectedBeforeWriting() {
        assertThatThrownBy(() -> service.prepare("../escape",
                resource("modeling/valid/location.csv"),
                resource("modeling/valid/strata.csv")))
                .isInstanceOf(DomainException.class)
                .satisfies(thrown -> assertThat(((DomainException) thrown).errorCode())
                        .isEqualTo(ErrorCode.INVALID_REQUEST));
        assertThat(store.size()).isZero();
    }

    @Test
    void objectStoreFailureRollsBackEarlierWrites() {
        FailingObjectStore failing = new FailingObjectStore(store, 3);
        ModelingInputService failingService = new ModelingInputService(
                failing, new JacksonJsonPayloadCodec(new ObjectMapper()));

        assertThatThrownBy(() -> failingService.prepare("task-003",
                resource("modeling/valid/location.csv"),
                resource("modeling/valid/strata.csv")))
                .isInstanceOf(IllegalStateException.class)
                .hasMessageContaining("模拟对象存储失败");
        assertThat(store.size()).isZero();
    }

    private String read(String key) {
        try (InputStream input = store.get(key)) {
            return new String(input.readAllBytes(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    private static byte[] resource(String path) {
        try (InputStream input = ModelingInputServiceTest.class.getClassLoader()
                .getResourceAsStream(path)) {
            assertThat(input).as("测试资源不存在: " + path).isNotNull();
            return input.readAllBytes();
        } catch (IOException e) {
            throw new UncheckedIOException(e);
        }
    }

    /** 第 N 次写入抛错，其余委托给内存实现，用于验证失败回滚。 */
    private static final class FailingObjectStore implements ObjectStore {

        private final ObjectStore delegate;
        private final int failOnWrite;
        private int writes;

        private FailingObjectStore(ObjectStore delegate, int failOnWrite) {
            this.delegate = delegate;
            this.failOnWrite = failOnWrite;
        }

        @Override
        public void putIfAbsent(String key, Path source, long sizeBytes, String contentType) {
            writes++;
            if (writes >= failOnWrite) {
                throw new IllegalStateException("模拟对象存储失败");
            }
            delegate.putIfAbsent(key, source, sizeBytes, contentType);
        }

        @Override
        public java.io.InputStream get(String key) {
            return delegate.get(key);
        }

        @Override
        public boolean exists(String key) {
            return delegate.exists(key);
        }

        @Override
        public void delete(String key) {
            delegate.delete(key);
        }

        @Override
        public boolean healthy() {
            return delegate.healthy();
        }
    }
}

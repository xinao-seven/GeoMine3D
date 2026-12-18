package com.geomine3d.support;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.geomine3d.service.modeling.engine.EngineProgressListener;
import com.geomine3d.service.modeling.engine.EngineRunRequest;
import com.geomine3d.service.modeling.engine.EngineRunResult;
import com.geomine3d.service.modeling.engine.ImageIdentity;
import com.geomine3d.service.modeling.engine.ModelingEngineRunner;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayDeque;
import java.util.Deque;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * 契约测试用假引擎：直接写出 Java 可导入的合成包与引擎清单，不调用 Docker。
 *
 * <p>通过 {@link #enqueue(Mode)} 控制下一/多次执行结果；{@link #blockNext()}
 * 让执行线程停住，用于验证“同输入进行中任务去重”。所有状态是进程级单例，
 * 测试须继承无事务基类并串行使用（Surefire 默认单线程）。</p>
 */
public class FakeModelingEngineRunner implements ModelingEngineRunner {

    public enum Mode {
        SUCCESS,
        INPUT_FAILURE,
        ENGINE_FAILURE,
        IMPORT_FAILURE,
        TIMEOUT,
        BLOCK_SUCCESS
    }

    public static final FakeModelingEngineRunner INSTANCE = new FakeModelingEngineRunner();

    private static final ImageIdentity IDENTITY = new ImageIdentity(
            "geomine3d/modeling-engine:0.1.0", "sha256:fake-engine",
            List.of("geomine3d/modeling-engine@sha256:fake-digest"));

    private final ObjectMapper objectMapper = new ObjectMapper();
    private final Deque<Mode> modes = new ArrayDeque<>();
    private final AtomicInteger runs = new AtomicInteger();
    private volatile CountDownLatch block = new CountDownLatch(0);

    public static FakeModelingEngineRunner instance() {
        return INSTANCE;
    }

    public synchronized void reset() {
        modes.clear();
        runs.set(0);
        block = new CountDownLatch(0);
    }

    public synchronized void enqueue(Mode mode) {
        modes.addLast(mode);
    }

    public synchronized void blockNext() {
        block = new CountDownLatch(1);
    }

    public void release() {
        block.countDown();
    }

    public int runs() {
        return runs.get();
    }

    @Override
    public EngineRunResult run(EngineRunRequest request, EngineProgressListener listener) {
        runs.incrementAndGet();
        Mode mode;
        synchronized (this) {
            mode = modes.pollFirst();
        }
        if (mode == null) {
            mode = Mode.SUCCESS;
        }
        listener.onProgress("PREPARING_INPUT", 5.0, "准备任务目录");
        if (mode == Mode.BLOCK_SUCCESS) {
            try {
                if (!block.await(20, TimeUnit.SECONDS)) {
                    return failure(request, 7, "BLOCK_TIMEOUT", "测试等待超时");
                }
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
                return failure(request, 7, "INTERRUPTED", "测试线程被中断");
            }
            mode = Mode.SUCCESS;
        }
        return switch (mode) {
            case SUCCESS, BLOCK_SUCCESS -> success(request, listener);
            case INPUT_FAILURE -> failure(request, 2, "INPUT_COLUMNS",
                    "strata.csv 缺少 top_depth 列");
            case ENGINE_FAILURE -> failure(request, 7, "OUTPUT_EXISTS",
                    "输出目录已有完成产物");
            case IMPORT_FAILURE -> importFailure(request, listener);
            case TIMEOUT -> new EngineRunResult(-1, true, 100L, "", "引擎执行超时",
                    Map.of(), Map.of(), IDENTITY);
        };
    }

    /** 引擎成功但交付包缺闭合壳：失败发生在 W2 导入阶段，用于验证失败归因。 */
    private EngineRunResult importFailure(EngineRunRequest request, EngineProgressListener listener) {
        try {
            Path packageDir = request.outDir().resolve("hybrid");
            PackageFixtures.SyntheticPackage pkg = PackageFixtures.missingShell(
                    PackageFixtures.twoLayers("fake-engine"));
            for (Map.Entry<String, byte[]> entry : pkg.files().entrySet()) {
                Path target = packageDir.resolve(entry.getKey());
                Files.createDirectories(target.getParent());
                Files.write(target, entry.getValue());
            }
            Path engineDir = request.outDir().resolve("engine");
            Files.createDirectories(engineDir);
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("ok", true);
            result.put("engineVersion", "0.1.0");
            result.put("contractVersion", "modeling-engine/v1");
            Files.write(engineDir.resolve("result.json"),
                    objectMapper.writeValueAsBytes(result));
            listener.onProgress("MODELING", 60.0, "合成建模完成");
            listener.onProgress("SUCCESS", 100.0, "引擎完成");
            return new EngineRunResult(0, false, 125L,
                    "[progress] SUCCESS 100\n", "fake stderr",
                    result, Map.of(), IDENTITY);
        } catch (IOException e) {
            return failure(request, 5, "FAKE_WRITE_FAILED",
                    "假引擎写产物失败：" + e.getMessage());
        }
    }

    private EngineRunResult success(EngineRunRequest request, EngineProgressListener listener) {
        try {
            Path packageDir = request.outDir().resolve("hybrid");
            PackageFixtures.SyntheticPackage pkg = PackageFixtures.twoLayers("fake-engine");
            for (Map.Entry<String, byte[]> entry : pkg.files().entrySet()) {
                Path target = packageDir.resolve(entry.getKey());
                Files.createDirectories(target.getParent());
                Files.write(target, entry.getValue());
            }
            Path engineDir = request.outDir().resolve("engine");
            Files.createDirectories(engineDir);
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("ok", true);
            result.put("engineVersion", "0.1.0");
            result.put("contractVersion", "modeling-engine/v1");
            result.put("durationSeconds", 1.25d);
            Files.write(engineDir.resolve("result.json"),
                    objectMapper.writeValueAsBytes(result));

            ObjectNode manifest = objectMapper.createObjectNode();
            manifest.put("engineVersion", "0.1.0");
            manifest.put("contractVersion", "modeling-engine/v1");
            ObjectNode provenance = manifest.putObject("provenance");
            provenance.put("vendored", true);
            provenance.put("commit", "fake-commit");
            provenance.put("files", 27);
            provenance.putObject("verification").put("verified", true);
            ObjectNode mesh = manifest.putObject("mesh");
            mesh.put("nodes", 4225);
            mesh.put("spacing_m", 200.0d);
            Files.write(engineDir.resolve("manifest.json"),
                    objectMapper.writeValueAsBytes(manifest));

            listener.onProgress("MODELING", 60.0, "合成建模完成");
            listener.onProgress("SUCCESS", 100.0, "引擎完成");
            Map<String, Object> parsedResult = objectMapper.convertValue(result, Map.class);
            Map<String, Object> parsedManifest = objectMapper.convertValue(manifest, Map.class);
            return new EngineRunResult(0, false, 125L,
                    "[progress] MODELING 60\n", "fake stderr",
                    parsedResult, parsedManifest, IDENTITY);
        } catch (IOException e) {
            return failure(request, 5, "FAKE_WRITE_FAILED",
                    "假引擎写产物失败：" + e.getMessage());
        }
    }

    private EngineRunResult failure(EngineRunRequest request, int exitCode, String code,
                                    String message) {
        try {
            Path engineDir = request.outDir().resolve("engine");
            Files.createDirectories(engineDir);
            Map<String, Object> result = new LinkedHashMap<>();
            result.put("ok", false);
            result.put("code", code);
            result.put("message", message);
            Files.write(engineDir.resolve("result.json"),
                    objectMapper.writeValueAsBytes(result));
            return new EngineRunResult(exitCode, false, 80L, "", "fake engine failure\n" + message,
                    result, Map.of(), IDENTITY);
        } catch (IOException e) {
            return new EngineRunResult(exitCode, false, 80L, "", "fake engine failure",
                    Map.of(), Map.of(), IDENTITY);
        }
    }
}

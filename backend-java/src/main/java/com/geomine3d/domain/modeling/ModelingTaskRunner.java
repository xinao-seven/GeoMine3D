package com.geomine3d.domain.modeling;

import com.geomine3d.domain.audit.AuditAction;
import com.geomine3d.domain.audit.AuditService;
import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.FieldIssue;
import com.geomine3d.domain.modeling.engine.EngineExitCodes;
import com.geomine3d.domain.modeling.engine.EngineRunRequest;
import com.geomine3d.domain.modeling.engine.EngineRunResult;
import com.geomine3d.domain.modeling.engine.ModelingEngineRunner;
import com.geomine3d.domain.packageimport.PackageImportResult;
import com.geomine3d.domain.packageimport.StagedPackage;
import com.geomine3d.domain.port.JsonPayloadCodec;
import com.geomine3d.domain.port.ModelingTaskRepository;
import com.geomine3d.domain.port.PackageStager;
import com.geomine3d.domain.port.PackageUpload;
import com.geomine3d.domain.port.PendingUpload;
import com.geomine3d.domain.port.VersionRepository;
import com.geomine3d.domain.packageimport.PackageImportService;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

/**
 * 建模任务执行器（M03）。
 *
 * <p>一次执行的生命周期：</p>
 * <ol>
 *   <li>CAS 认领 PENDING → RUNNING；</li>
 *   <li>把对象存储中的规范化输入/支持表复制到本地任务目录；</li>
 *   <li>调用引擎端口（生产为 Docker，测试可注入假实现），stdout 进度写回 DB；</li>
 *   <li>检查退出码与 {@code engine/result.json}，把 {@code hybrid/} 产物交给现有
 *       {@link PackageImportService} 导入为 READY 版本（不自动发布）；</li>
 *   <li>把镜像 digest、几何参数、支持表哈希、论文 provenance 写入任务与版本；</li>
 *   <li>记录终态审计，清理本地临时目录。</li>
 * </ol>
 *
 * <p>失败语义：任何阶段失败都只写任务终态，不触碰项目活动版本；同一次尝试的
 * 输入保持只读，重试由 {@link ModelingTaskService} 创建新 attempt 并复用原输入。</p>
 */
@Service
public class ModelingTaskRunner {

    private static final Logger log = LoggerFactory.getLogger(ModelingTaskRunner.class);
    private static final String PACKAGE_MODE = "hybrid";

    private final ModelingTaskRepository taskRepository;
    private final ModelingTaskInputService inputService;
    private final ModelingEngineRunner engineRunner;
    private final PackageStager packageStager;
    private final PackageImportService packageImportService;
    private final VersionRepository versionRepository;
    private final AuditService auditService;
    private final JsonPayloadCodec codec;
    private final ModelingTaskSettings settings;
    private final Clock clock;

    public ModelingTaskRunner(ModelingTaskRepository taskRepository,
                              ModelingTaskInputService inputService,
                              ModelingEngineRunner engineRunner,
                              PackageStager packageStager,
                              PackageImportService packageImportService,
                              VersionRepository versionRepository,
                              AuditService auditService,
                              JsonPayloadCodec codec,
                              ModelingTaskSettings settings,
                              Clock clock) {
        this.taskRepository = taskRepository;
        this.inputService = inputService;
        this.engineRunner = engineRunner;
        this.packageStager = packageStager;
        this.packageImportService = packageImportService;
        this.versionRepository = versionRepository;
        this.auditService = auditService;
        this.codec = codec;
        this.settings = settings;
        this.clock = clock;
    }

    /** 由建模执行线程池调用；任何异常都不能逃逸，否则线程池会静默吞掉任务。 */
    public void run(long taskId) {
        if (!taskRepository.claimPending(taskId, Instant.now(clock))) {
            log.info("建模任务 {} 已被其它执行者认领，本节点跳过", taskId);
            return;
        }
        ModelingTask task = taskRepository.findById(taskId).orElse(null);
        if (task == null) {
            return;
        }
        Path taskRoot = workRoot().resolve(Long.toString(taskId));
        Path taskDir = taskRoot.resolve("task");
        Path outDir = taskRoot.resolve("out");
        String logText = null;
        try {
            resetDirectory(taskRoot);
            inputService.materialize(task, taskDir);
            taskRepository.updateProgress(taskId, 5, "PREPARING_INPUT",
                    "任务目录就绪，启动建模引擎", Instant.now(clock));

            EngineRunRequest request = new EngineRunRequest(
                    taskId, task.label(), engineImage(),
                    taskDir, outDir, engineTimeout(),
                    engineCpus(), engineMemory(), enginePidsLimit(), engineNetwork());
            EngineRunResult result = engineRunner.run(request, (stage, percent, message) ->
                    taskRepository.updateProgress(taskId, mapEnginePercent(percent), stage,
                            truncate(message, 500), Instant.now(clock)));
            logText = combineLogs(result);

            if (result.timedOut() || result.exitCode() != 0
                    || !Boolean.TRUE.equals(result.result().get("ok"))) {
                fail(task, result, logText);
                return;
            }

            Path packageDir = outDir.resolve(PACKAGE_MODE);
            if (!Files.isDirectory(packageDir)) {
                fail(task, result, logText, ModelingTaskErrors.ENGINE_FAILED,
                        "引擎声明成功但缺少 " + PACKAGE_MODE + "/ 产物目录",
                        List.of(new FieldIssue(null, PACKAGE_MODE, "engine/result.json",
                                "存在 " + PACKAGE_MODE + "/catalog.json", "缺失",
                                "OUTPUT_PACKAGE_MISSING")));
                return;
            }

            taskRepository.updateProgress(taskId, 90, "PREPARING_PACKAGE",
                    "引擎产物就绪，准备导入版本", Instant.now(clock));
            byte[] snapshot = inputService.snapshot(task.effectiveInputRefTaskId());
            StagedPackage staged = stagePackage(packageDir);
            PackageImportResult imported;
            try {
                imported = packageImportService.importStaged(task.projectId(), task.label(),
                        staged, snapshot, task.actorId(), task.traceId(), null,
                        (percent, stage) -> taskRepository.updateProgress(taskId,
                                mapImportPercent(percent), "IMPORTING", stage, Instant.now(clock)));
            } finally {
                packageStager.cleanup(staged);
            }

            Map<String, Object> profile = engineProfile(task, result, imported);
            if (!imported.reused()) {
                // 内容寻址复用已有版本时不覆盖它的 engineProfile：版本由首次导入的那次
                // 执行产生，provenance 应保留首次记录；本次执行信息仍完整写在本任务行。
                try {
                    versionRepository.updateEngineProfile(imported.version().id(),
                            codec.encode(profile));
                } catch (RuntimeException e) {
                    // 元数据回写失败不应抹掉已经成功登记的 READY 版本；日志保留可追查
                    log.warn("建模任务 {} 写入版本 engineProfile 失败：{}", taskId, e.getMessage());
                }
            }

            ModelingTask completed = taskRepository.completeSuccess(taskId,
                    imported.version().id(), imported.run().id(), profile, logText,
                    Instant.now(clock));
            if (completed.status() == ModelingTaskStatus.SUCCEEDED) {
                auditFinished(task, imported.version().id(), imported.run().id(), result, null);
            }
        } catch (java.io.IOException e) {
            fail(task, null, logText, ModelingTaskErrors.ENGINE_FAILED,
                    "建模任务本地目录/产物读取失败：" + e.getMessage(),
                    List.of(new FieldIssue(null, null, null, null,
                            e.getClass().getSimpleName(), "TASK_IO_FAILED")));
        } catch (DomainException e) {
            fail(task, null, logText, modelingErrorCode(e), e.getMessage(), e.details());
        } catch (RuntimeException e) {
            log.error("建模任务 {} 执行异常", taskId, e);
            fail(task, null, logText, ModelingTaskErrors.ENGINE_FAILED,
                    "建模任务执行异常：" + e.getClass().getSimpleName()
                            + (e.getMessage() == null ? "" : "：" + e.getMessage()),
                    List.of(new FieldIssue(null, null, null, null,
                            e.getClass().getSimpleName(), "TASK_EXECUTION_FAILED")));
        } finally {
            if (!keepWork()) {
                deleteRecursively(taskRoot);
            }
        }
    }

    // ------------------------------------------------------------------
    // 失败处理
    // ------------------------------------------------------------------

    private void fail(ModelingTask task, EngineRunResult result, String logText) {
        int exitCode = result == null ? -1 : result.exitCode();
        boolean timedOut = result != null && result.timedOut();
        String errorCode = EngineExitCodes.taskErrorCode(exitCode, timedOut);
        String reason = EngineExitCodes.reason(exitCode, timedOut);
        String engineMessage = result != null && result.result().get("message") != null
                ? String.valueOf(result.result().get("message"))
                : defaultFailureMessage(exitCode, timedOut);
        fail(task, result, logText, errorCode, engineMessage,
                engineDetails(result, reason));
    }

    private void fail(ModelingTask task, EngineRunResult result, String logText,
                      String errorCode, String message, List<FieldIssue> details) {
        String stderr = result == null ? null : result.stderrTail();
        String engineCode = result == null || result.result().get("code") == null
                ? null : String.valueOf(result.result().get("code"));
        ModelingTaskDiagnostics diagnostics = task.diagnostics()
                .withEngineFailure(engineCode, message, details, stderr);
        ModelingTask failed = taskRepository.completeFailure(task.id(), errorCode,
                truncate(message, 1000), diagnostics, logText, Instant.now(clock));
        if (failed.status() == ModelingTaskStatus.FAILED) {
            auditFinished(task, null, null, result, errorCode);
        }
    }

    private static String defaultFailureMessage(int exitCode, boolean timedOut) {
        if (timedOut) {
            return "建模引擎执行超时，已强制结束容器";
        }
        return switch (exitCode) {
            case 2 -> "建模参数不合法（引擎退出码 2）";
            case 3 -> "建模输入不合法（引擎退出码 3）";
            case 4 -> "论文管线执行失败（引擎退出码 4）";
            case 5 -> "引擎产物契约不符（引擎退出码 5）";
            case 6 -> "论文管线 provenance 校验失败（引擎退出码 6）";
            case 7 -> "输出目录已有完成产物（引擎退出码 7）";
            default -> "建模引擎失败（退出码 " + exitCode + "）";
        };
    }

    /**
     * 把引擎 result.json 的 details 统一转成 REST 风格 FieldIssue。
     * details 可能是对象、数组或纯文本；无法识别时保留一条带原始值的诊断。
     */
    private static List<FieldIssue> engineDetails(EngineRunResult result, String reason) {
        if (result == null) {
            return List.of(new FieldIssue(null, null, null, null, null, reason));
        }
        Object details = result.result().get("details");
        List<FieldIssue> issues = new ArrayList<>();
        if (details instanceof List<?> list) {
            for (Object item : list) {
                if (item instanceof Map<?, ?> map) {
                    issues.add(new FieldIssue(text(map.get("objectCode")),
                            text(map.get("field")), text(map.get("path")),
                            text(map.get("expected")), text(map.get("actual")),
                            text(map.get("reason")) == null ? reason : text(map.get("reason"))));
                }
            }
        } else if (details instanceof Map<?, ?> map) {
            issues.add(new FieldIssue(null, null, "engine", null,
                    String.valueOf(map), reason));
        }
        if (issues.isEmpty()) {
            issues.add(new FieldIssue(null, null, null, null,
                    details == null ? null : String.valueOf(details), reason));
        }
        return issues;
    }

    private static String text(Object value) {
        return value == null ? null : String.valueOf(value);
    }

    // ------------------------------------------------------------------
    // 成功元数据
    // ------------------------------------------------------------------

    private Map<String, Object> engineProfile(ModelingTask task, EngineRunResult result,
                                              PackageImportResult imported) {
        Map<String, Object> profile = new LinkedHashMap<>();
        profile.put("image", result.image().image());
        profile.put("imageId", result.image().imageId());
        profile.put("repoDigests", result.image().repoDigests());
        profile.put("engineVersion", result.result().get("engineVersion"));
        profile.put("engineContractVersion", result.result().get("contractVersion"));
        profile.put("parameters", task.parameters().toMap());
        profile.put("externalCorrections", task.parameters().externalCorrections());

        Map<String, Object> support = new LinkedHashMap<>();
        support.put("terrain", task.inputProfile().get("terrainSupportSha256"));
        support.put("road", task.inputProfile().get("roadSupportSha256"));
        profile.put("supportSha256", support);

        Map<String, Object> normalized = new LinkedHashMap<>();
        normalized.put("location", task.inputProfile().get("locationSha256"));
        normalized.put("strata", task.inputProfile().get("strataSha256"));
        profile.put("normalizedInputSha256", normalized);
        profile.put("snapshotSha256", task.inputProfile().get("snapshotSha256"));
        profile.put("inputSha256", task.inputSha256());
        profile.put("thesisProfile", thesisProfile(result.manifest()));
        profile.put("mesh", result.manifest().get("mesh"));
        Object duration = result.result().get("durationSeconds");
        profile.put("durationSeconds", duration == null
                ? result.durationMillis() / 1000.0d : duration);
        profile.put("packageMode", PACKAGE_MODE);
        // M05：同产物哈希重复导入时 W2 会复用既有 READY 版本；把复用结果写进任务
        // profile，详情据此提示“内容寻址复用、未重复建版本”。
        profile.put("packageReused", imported.reused());
        profile.put("packageWarnings", imported.warnings());
        profile.put("versionId", Long.toString(imported.version().id()));
        profile.put("importRunId", Long.toString(imported.run().id()));
        return profile;
    }

    /** 从引擎清单提取论文管线 provenance 标志；缺失时明确写 false。 */
    private static Map<String, Object> thesisProfile(Map<String, Object> manifest) {
        Map<String, Object> thesis = new LinkedHashMap<>();
        thesis.put("vendored", false);
        thesis.put("verified", false);
        thesis.put("commit", null);
        thesis.put("files", null);
        Object provenance = manifest.get("provenance");
        if (provenance instanceof Map<?, ?> map) {
            thesis.put("vendored", map.get("vendored"));
            thesis.put("commit", map.get("commit"));
            thesis.put("files", map.get("files"));
            Object verification = map.get("verification");
            if (verification instanceof Map<?, ?> checks) {
                thesis.put("verified", checks.get("verified"));
            }
        }
        return thesis;
    }

    private static String combineLogs(EngineRunResult result) {
        String stdout = result.stdoutTail() == null ? "" : result.stdoutTail();
        String stderr = result.stderrTail() == null ? "" : result.stderrTail();
        return "----- stdout -----\n" + stdout + "\n----- stderr -----\n" + stderr;
    }

    // ------------------------------------------------------------------
    // 进度、打包与目录
    // ------------------------------------------------------------------

    /** 引擎百分比映射到 10..89（M03 契约：MODELING 区段）。 */
    static int mapEnginePercent(double enginePercent) {
        int mapped = 10 + (int) Math.round(Math.max(0.0d, Math.min(100.0d, enginePercent)) * 0.79d);
        return Math.max(10, Math.min(89, mapped));
    }

    /** 导入百分比映射到 90..99；只有终态成功才写 100。 */
    static int mapImportPercent(int importPercent) {
        int mapped = 90 + (int) Math.round(Math.max(0, Math.min(100, importPercent)) * 0.09d);
        return Math.max(90, Math.min(99, mapped));
    }

    /** 把引擎 hybrid/ 目录逐文件暂存，复用现有包导入的文件数/体积/路径安全限额。 */
    private StagedPackage stagePackage(Path packageDir) throws IOException {
        List<PackageUpload> uploads = new ArrayList<>();
        try (Stream<Path> walk = Files.walk(packageDir)) {
            List<Path> files = walk.filter(Files::isRegularFile)
                    .sorted(Comparator.comparing(Path::toString)).toList();
            for (Path file : files) {
                String relative = packageDir.relativize(file).toString().replace('\\', '/');
                uploads.add(new PackageUpload(relative,
                        new PathPendingUpload(file, Files.size(file), relative)));
            }
        }
        return packageStager.stage(uploads, null);
    }

    private Path workRoot() {
        return settings.engine().workRoot();
    }

    private String engineImage() {
        return settings.engine().image();
    }

    private Duration engineTimeout() {
        return settings.engine().timeout();
    }

    private String engineCpus() {
        return settings.engine().cpus();
    }

    private String engineMemory() {
        return settings.engine().memory();
    }

    private int enginePidsLimit() {
        return settings.engine().pidsLimit();
    }

    private String engineNetwork() {
        return settings.engine().network();
    }

    private boolean keepWork() {
        return settings.engine().keepWork();
    }

    // ------------------------------------------------------------------
    // 审计
    // ------------------------------------------------------------------

    private void auditFinished(ModelingTask task, Long versionId, Long importRunId,
                               EngineRunResult result, String errorCode) {
        Map<String, Object> detail = new LinkedHashMap<>();
        detail.put("taskId", Long.toString(task.id()));
        detail.put("attemptNo", task.attemptNo());
        detail.put("inputSha256", task.inputSha256());
        detail.put("engineImage", result == null ? engineImage() : result.image().image());
        detail.put("engineImageId", result == null ? null : result.image().imageId());
        detail.put("parameters", task.parameters().toMap());
        if (versionId != null) {
            detail.put("versionId", Long.toString(versionId));
        }
        if (importRunId != null) {
            detail.put("importRunId", Long.toString(importRunId));
        }
        if (errorCode != null) {
            detail.put("errorCode", errorCode);
        }
        try {
            if (errorCode == null) {
                auditService.recordSuccess(task.projectId(), versionId, task.actorId(),
                        AuditAction.MODELING_TASK_FINISHED, task.traceId(), detail);
            } else {
                auditService.recordFailure(task.projectId(), null, task.actorId(),
                        AuditAction.MODELING_TASK_FINISHED, task.traceId(), detail);
            }
        } catch (RuntimeException e) {
            // 审计不是业务闸门：失败不改变任务终态
            log.warn("建模任务 {} 审计写入失败：{}", task.id(), e.getMessage());
        }
    }

    private static String modelingErrorCode(DomainException e) {
        return e.errorCode() == com.geomine3d.domain.common.ErrorCode.MODELING_INPUT_INVALID
                ? ModelingTaskErrors.INPUT_INVALID : ModelingTaskErrors.ENGINE_FAILED;
    }

    // ------------------------------------------------------------------
    // 本地目录
    // ------------------------------------------------------------------

    private static void resetDirectory(Path root) throws IOException {
        deleteRecursively(root);
        Files.createDirectories(root.resolve("task"));
        Files.createDirectories(root.resolve("out"));
        Files.createDirectories(root.resolve("logs"));
    }

    private static void deleteRecursively(Path root) {
        if (root == null || !Files.exists(root)) {
            return;
        }
        try (Stream<Path> walk = Files.walk(root)) {
            walk.sorted(Comparator.reverseOrder()).forEach(path -> {
                try {
                    Files.deleteIfExists(path);
                } catch (IOException ignored) {
                    // 临时目录清理失败不影响任务结果
                }
            });
        } catch (IOException e) {
            log.debug("清理建模任务目录失败 {}：{}", root, e.getMessage());
        }
    }

    private static String truncate(String value, int max) {
        if (value == null || value.length() <= max) {
            return value;
        }
        return value.substring(0, max);
    }

    /** 把引擎产物文件适配为包暂存器的上传流。 */
    private record PathPendingUpload(Path path, long size, String originalFilename)
            implements PendingUpload {

        @Override
        public InputStream open() throws IOException {
            return Files.newInputStream(path);
        }
    }
}

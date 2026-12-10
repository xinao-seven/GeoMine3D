package com.geomine3d.domain.modeling;

import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.port.JsonPayloadCodec;
import com.geomine3d.domain.port.ObjectStore;
import org.springframework.stereotype.Service;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * 建模任务输入准备（M03）。
 *
 * <p>在 M01 校验/规范化之上补三件事：</p>
 * <ol>
 *   <li>把规范化双表再转成引擎方言 CSV（{@code name/hole} 表头）；</li>
 *   <li>由实际纳入建模的孔生成 W2 钻孔快照，成功导入时随包登记；</li>
 *   <li>保存可选地形/巷道支持表，并把所有哈希写入 {@code input_profile}。</li>
 * </ol>
 *
 * <p>对象写入顺序与 M01 一致：先写规范化对象，再写引擎输入与快照；失败时
 * 尽力回滚本次写入，任务随后由调用方标记 FAILED。</p>
 */
@Service
public class ModelingTaskInputService {

    private static final String CSV_CONTENT_TYPE = "text/csv; charset=utf-8";
    private static final String JSON_CONTENT_TYPE = "application/json; charset=utf-8";

    private final ModelingInputService modelingInputService;
    private final ObjectStore objectStore;
    private final JsonPayloadCodec codec;

    public ModelingTaskInputService(ModelingInputService modelingInputService,
                                    ObjectStore objectStore,
                                    JsonPayloadCodec codec) {
        this.modelingInputService = modelingInputService;
        this.objectStore = objectStore;
        this.codec = codec;
    }

    public ModelingValidation validate(byte[] locationCsv, byte[] strataCsv,
                                       String contractVersion, String depthConvention,
                                       String crsKey) {
        return modelingInputService.validate(locationCsv, strataCsv,
                contractVersion, depthConvention, crsKey);
    }

    /**
     * 保存一次任务的完整输入。
     *
     * @param taskId      任务 ID（同时作为对象键目录）
     * @param inputSha256 任务输入总哈希；同时作为钻孔快照的稳定来源标识，
     *                    使同一输入在不同任务/重跑下生成逐字节一致的快照，
     *                    从而让 W2 的（包清单 + 快照）内容寻址去重真正生效
     * @param validation  已通过校验的 M01 结果
     * @param parameters  已归一化的引擎参数
     * @param terrain     可选地形支持表原始字节
     * @param road        可选巷道支持表原始字节
     * @param projectCrs  项目 CRS；快照写入该值，确保与 W2 导入的 CRS 校验一致
     */
    public StoredModelingInput store(long taskId, String inputSha256,
                                     ModelingValidation validation,
                                     ModelingParameters parameters, byte[] terrain, byte[] road,
                                     String projectCrs) {
        if (validation == null || validation.hasErrors()) {
            throw new DomainException(ErrorCode.MODELING_INPUT_INVALID,
                    "建模输入未通过校验，不能写入任务目录");
        }
        NormalizedTables tables = validation.tables()
                .orElseThrow(() -> new DomainException(ErrorCode.INTERNAL_ERROR,
                        "校验通过但缺少规范化结果"));
        String storageTaskId = Long.toString(taskId);
        PreparedModelingInput normalized = modelingInputService.write(storageTaskId, validation);

        byte[] engineLocation = EngineInputFiles.locationCsv(tables.boreholes())
                .getBytes(StandardCharsets.UTF_8);
        byte[] engineStrata = EngineInputFiles.strataCsv(tables.boreholes())
                .getBytes(StandardCharsets.UTF_8);
        byte[] snapshot = snapshotJson(inputSha256, tables.boreholes(), projectCrs)
                .getBytes(StandardCharsets.UTF_8);
        byte[] paramsJson = codec.encode(parameters.toMap()).getBytes(StandardCharsets.UTF_8);

        List<String> written = new ArrayList<>();
        try {
            put(ModelingTaskStorage.engineLocation(taskId), engineLocation, CSV_CONTENT_TYPE, written);
            put(ModelingTaskStorage.engineStrata(taskId), engineStrata, CSV_CONTENT_TYPE, written);
            put(ModelingTaskStorage.engineSnapshot(taskId), snapshot, JSON_CONTENT_TYPE, written);
            if (terrain != null && terrain.length > 0) {
                put(ModelingTaskStorage.terrainSupport(taskId), terrain, CSV_CONTENT_TYPE, written);
            }
            if (road != null && road.length > 0) {
                put(ModelingTaskStorage.roadSupport(taskId), road, CSV_CONTENT_TYPE, written);
            }
            // params.json 由执行器从数据库参数重新生成；这里仍写入一份便于对象存储侧追溯
            put("modeling-tasks/" + storageTaskId + "/engine/params.json", paramsJson,
                    JSON_CONTENT_TYPE, written);
        } catch (RuntimeException failure) {
            for (String key : written) {
                try {
                    objectStore.delete(key);
                } catch (RuntimeException ignored) {
                    // 清理失败不覆盖原始异常
                }
            }
            throw failure;
        }

        return new StoredModelingInput(
                normalized.locationSha256(),
                normalized.strataSha256(),
                terrain == null || terrain.length == 0 ? null : ModelingInputHash.sha256Hex(terrain),
                road == null || road.length == 0 ? null : ModelingInputHash.sha256Hex(road),
                ModelingInputHash.sha256Hex(snapshot));
    }

    /** 把引擎输入复制到本次执行的本地任务目录（只读挂载给容器）。 */
    public void materialize(ModelingTask task, Path taskDir) {
        long inputRef = task.effectiveInputRefTaskId();
        try {
            Files.createDirectories(taskDir);
            copy(ModelingTaskStorage.engineLocation(inputRef), taskDir.resolve("location.csv"));
            copy(ModelingTaskStorage.engineStrata(inputRef), taskDir.resolve("strata.csv"));
            if (objectStore.exists(ModelingTaskStorage.terrainSupport(inputRef))) {
                copy(ModelingTaskStorage.terrainSupport(inputRef),
                        taskDir.resolve("terrain_support.csv"));
            }
            if (objectStore.exists(ModelingTaskStorage.roadSupport(inputRef))) {
                copy(ModelingTaskStorage.roadSupport(inputRef), taskDir.resolve("road_support.csv"));
            }
            byte[] params = codec.encode(task.parameters().toMap()).getBytes(StandardCharsets.UTF_8);
            Files.write(taskDir.resolve("params.json"), params);
        } catch (IOException e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR,
                    "准备建模任务目录失败：" + e.getMessage());
        }
    }

    /** 读取（或重试时复用）钻孔快照字节。 */
    public byte[] snapshot(long inputRefTaskId) {
        try (InputStream in = objectStore.get(ModelingTaskStorage.engineSnapshot(inputRefTaskId))) {
            return in.readAllBytes();
        } catch (IOException e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR,
                    "读取钻孔快照失败：" + e.getMessage());
        }
    }

    // ------------------------------------------------------------------

    private void put(String key, byte[] bytes, String contentType, List<String> written) {
        objectStore.putIfAbsent(key, bytes, contentType);
        written.add(key);
    }

    private void copy(String key, Path target) throws IOException {
        try (InputStream in = objectStore.get(key)) {
            Files.copy(in, target, java.nio.file.StandardCopyOption.REPLACE_EXISTING);
        }
    }

    /**
     * 由实际纳入建模的孔生成 W2 钻孔快照。
     *
     * <p>来源标识使用输入总哈希而不是任务 ID：同输入重跑/重试会生成逐字节相同的
     * 快照，W2 才能按（包清单、快照）复用同一 READY 版本（M05 内容寻址回收）。</p>
     */
    private String snapshotJson(String inputSha256, List<NormalizedBorehole> boreholes,
                                String projectCrs) {
        String inputRef = "modeling-input:" + inputSha256;
        Map<String, Object> root = new LinkedHashMap<>();
        root.put("sourceRef", inputRef);
        root.put("crsKey", projectCrs);
        List<Map<String, Object>> holes = new ArrayList<>();
        for (NormalizedBorehole borehole : boreholes) {
            Map<String, Object> hole = new LinkedHashMap<>();
            hole.put("code", borehole.boreholeId());
            hole.put("name", borehole.boreholeId());
            Map<String, Object> collar = new LinkedHashMap<>();
            collar.put("x", borehole.x());
            collar.put("y", borehole.y());
            collar.put("z", borehole.z());
            hole.put("collar", collar);
            hole.put("totalDepthM", borehole.totalDepthM());
            hole.put("sourceRef", inputRef + ":location:" + borehole.boreholeId());
            List<Map<String, Object>> segments = new ArrayList<>();
            int sequence = 1;
            for (NormalizedInterval interval : borehole.intervals()) {
                int sequenceNo = sequence++;
                Map<String, Object> segment = new LinkedHashMap<>();
                segment.put("sequenceNo", sequenceNo);
                segment.put("layerName", interval.layerName());
                segment.put("topDepthM", interval.topDepthM());
                segment.put("bottomDepthM", interval.bottomDepthM());
                segment.put("sourceRef", inputRef + ":strata:" + borehole.boreholeId()
                        + ":" + sequenceNo);
                segments.add(segment);
            }
            hole.put("segments", segments);
            holes.add(hole);
        }
        root.put("holes", holes);
        return codec.encode(root);
    }
}

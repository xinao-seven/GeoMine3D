package com.geomine3d.domain.modeling;

import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.port.JsonPayloadCodec;
import com.geomine3d.domain.port.ObjectStore;
import org.springframework.stereotype.Service;

import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;

/**
 * 建模输入准备用例（M01）。
 *
 * <p>职责边界：本类只负责“校验 → 规范化 → 写入任务目录”，不创建建模任务、
 * 不调用 Python、不登记版本。任务状态机与 REST 入口由 M03 负责，Python 交接
 * 由 M02/M04 负责。</p>
 *
 * <p>写入顺序为位置表 → 层段表 → 摘要；任一步失败都会尽力删除本次已写入的
 * 对象，避免任务目录留下半套输入。对象存储本身是现有 ObjectStore 抽象，
 * 生产 MinIO、测试内存实现，不在 domain 里引入厂商 SDK。</p>
 */
@Service
public class ModelingInputService {

    private static final String CSV_CONTENT_TYPE = "text/csv; charset=utf-8";
    private static final String JSON_CONTENT_TYPE = "application/json; charset=utf-8";

    private final ModelingInputValidator validator;
    private final ObjectStore objectStore;
    private final JsonPayloadCodec codec;

    public ModelingInputService(ObjectStore objectStore, JsonPayloadCodec codec) {
        this.validator = new ModelingInputValidator();
        this.objectStore = objectStore;
        this.codec = codec;
    }

    /** 只校验，不写对象存储；供上传预览、任务校验阶段使用。 */
    public ModelingValidation validate(byte[] locationCsv, byte[] strataCsv,
                                       String contractVersion, String depthConvention,
                                       String crsKey) {
        return validator.validate(locationCsv, strataCsv, contractVersion, depthConvention, crsKey);
    }

    /** 使用默认契约语义校验。 */
    public ModelingValidation validate(byte[] locationCsv, byte[] strataCsv) {
        return validator.validate(locationCsv, strataCsv);
    }

    /**
     * 校验并写入任务目录。
     *
     * @param taskId 建模任务/尝试 ID；必须唯一标识一次不可变输入集合
     * @throws DomainException 校验失败（MODELING_INPUT_INVALID）或 taskId 非法
     */
    public PreparedModelingInput prepare(String taskId, byte[] locationCsv, byte[] strataCsv,
                                         String contractVersion, String depthConvention,
                                         String crsKey) {
        ModelingValidation validation = validate(locationCsv, strataCsv,
                contractVersion, depthConvention, crsKey);
        if (validation.hasErrors()) {
            throw validation.toException();
        }
        return write(taskId, validation);
    }

    /** 使用默认契约语义校验并写入任务目录。 */
    public PreparedModelingInput prepare(String taskId, byte[] locationCsv, byte[] strataCsv) {
        return prepare(taskId, locationCsv, strataCsv, null, null, null);
    }

    /**
     * 把已经校验通过的结果写入任务目录。
     *
     * <p>允许 M03 先在校验阶段拿到 {@link ModelingValidation}（包含告警），
     * 再在任务认领后调用本方法落盘，避免重复解析。</p>
     */
    public PreparedModelingInput write(String taskId, ModelingValidation validation) {
        if (validation == null) {
            throw new IllegalArgumentException("validation 不能为空");
        }
        if (validation.hasErrors()) {
            throw validation.toException();
        }
        String normalizedTaskId = ModelingTaskPaths.requireTaskId(taskId);
        NormalizedTables tables = validation.tables()
                .orElseThrow(() -> new DomainException(ErrorCode.INTERNAL_ERROR,
                        "校验通过但缺少规范化结果"));

        byte[] locationBytes = tables.locationCsv().getBytes(StandardCharsets.UTF_8);
        byte[] strataBytes = tables.strataCsv().getBytes(StandardCharsets.UTF_8);
        byte[] summaryBytes = codec.encode(tables.summary()).getBytes(StandardCharsets.UTF_8);

        String locationKey = ModelingTaskPaths.location(normalizedTaskId);
        String strataKey = ModelingTaskPaths.strata(normalizedTaskId);
        String summaryKey = ModelingTaskPaths.summary(normalizedTaskId);

        List<String> written = new ArrayList<>(3);
        try {
            objectStore.putIfAbsent(locationKey, locationBytes, CSV_CONTENT_TYPE);
            written.add(locationKey);
            objectStore.putIfAbsent(strataKey, strataBytes, CSV_CONTENT_TYPE);
            written.add(strataKey);
            objectStore.putIfAbsent(summaryKey, summaryBytes, JSON_CONTENT_TYPE);
            written.add(summaryKey);
        } catch (RuntimeException failure) {
            // 半套输入会让 M02 误以为任务输入完整；失败时尽力回滚本次写入
            for (String key : written) {
                try {
                    objectStore.delete(key);
                } catch (RuntimeException ignored) {
                    // 清理失败不覆盖原始异常
                }
            }
            throw failure;
        }

        return new PreparedModelingInput(
                normalizedTaskId,
                locationKey,
                strataKey,
                summaryKey,
                ModelingCsv.sha256Hex(locationBytes),
                ModelingCsv.sha256Hex(strataBytes),
                ModelingCsv.sha256Hex(summaryBytes),
                tables.summary());
    }
}

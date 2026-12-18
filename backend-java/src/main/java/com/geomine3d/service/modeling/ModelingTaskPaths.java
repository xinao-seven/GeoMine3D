package com.geomine3d.service.modeling;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.FieldIssue;

import java.util.List;
import java.util.regex.Pattern;

/**
 * 建模任务目录中的规范化输入对象键。
 *
 * <p>沿用现有 {@code ObjectStore} 抽象（生产 MinIO、测试内存实现）。键按任务
 * 隔离，同一个任务重复准备相同输入是幂等的；任务 ID 必须唯一标识一次不可变
 * 的输入集合，不能让同一任务写入不同内容。</p>
 *
 * <pre>
 * modeling-tasks/&lt;taskId&gt;/normalized/location.csv
 * modeling-tasks/&lt;taskId&gt;/normalized/strata.csv
 * modeling-tasks/&lt;taskId&gt;/normalized/summary.json
 * </pre>
 */
public final class ModelingTaskPaths {

    private static final Pattern TASK_ID = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$");

    private ModelingTaskPaths() {
    }

    /** 规范化位置表对象键。 */
    public static String location(String taskId) {
        return base(taskId) + "location.csv";
    }

    /** 规范化层段表对象键。 */
    public static String strata(String taskId) {
        return base(taskId) + "strata.csv";
    }

    /** 规范化摘要对象键。 */
    public static String summary(String taskId) {
        return base(taskId) + "summary.json";
    }

    /**
     * 校验并规范化任务 ID（去首尾空白）。
     * 非法 ID 直接按现有 INVALID_REQUEST 语义拒绝，避免路径穿越或空目录。
     */
    public static String requireTaskId(String taskId) {
        String normalized = taskId == null ? "" : taskId.trim();
        if (!TASK_ID.matcher(normalized).matches()) {
            throw DomainException.invalid("taskId 必须以字母或数字开头，且只含字母、数字、_ . -，长度 1..64",
                    List.of(FieldIssue.of("taskId", "[A-Za-z0-9][A-Za-z0-9._-]{0,63}",
                            normalized, "FORMAT_INVALID")));
        }
        return normalized;
    }

    private static String base(String taskId) {
        return "modeling-tasks/" + requireTaskId(taskId) + "/normalized/";
    }
}

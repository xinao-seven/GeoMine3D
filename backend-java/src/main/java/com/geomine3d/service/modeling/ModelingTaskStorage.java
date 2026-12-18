package com.geomine3d.service.modeling;

/**
 * 建模任务在对象存储中的对象键。
 *
 * <p>沿用 M01 的 {@code modeling-tasks/<taskId>/...} 隔离方式：</p>
 * <ul>
 *   <li>{@code normalized/}：M01 产出的标准双表与摘要（审计/验收口径）；</li>
 *   <li>{@code engine/}：执行器交给 Python 引擎的固定文件名输入（引擎方言表头）、
 *       钻孔快照与可选支持表。</li>
 * </ul>
 *
 * <p>引擎输入表头与 M01 规范化表头不同：Python 只识别 {@code name/hole} 等别名，
 * 不识别 {@code borehole_id}，因此任务目录单独写一份 {@code location.csv} /
 * {@code strata.csv}。</p>
 */
public final class ModelingTaskStorage {

    private ModelingTaskStorage() {
    }

    public static String engineLocation(long taskId) {
        return base(taskId) + "location.csv";
    }

    public static String engineStrata(long taskId) {
        return base(taskId) + "strata.csv";
    }

    public static String engineSnapshot(long taskId) {
        return base(taskId) + "borehole-snapshot.json";
    }

    public static String terrainSupport(long taskId) {
        return base(taskId) + "terrain_support.csv";
    }

    public static String roadSupport(long taskId) {
        return base(taskId) + "road_support.csv";
    }

    /** 执行器本地任务目录中的固定文件名（与引擎契约一致）。 */
    public static String localName(String objectKey) {
        int slash = objectKey.lastIndexOf('/');
        return slash < 0 ? objectKey : objectKey.substring(slash + 1);
    }

    private static String base(long taskId) {
        return "modeling-tasks/" + ModelingTaskPaths.requireTaskId(Long.toString(taskId))
                + "/engine/";
    }
}

package com.geomine3d.service.modeling;

/**
 * 建模任务详情聚合（M05 回收与发布衔接）。
 *
 * <p>在任务快照之外补三块前端提示所需的信息：</p>
 * <ul>
 *   <li>{@code sameInputSuccess}：同项目、同输入哈希的最近一次成功任务（排除自身），
 *       用于“已有同输入成功任务”的跳转与版本回看；</li>
 *   <li>{@code versionActive} / {@code versionPublished}：任务产出的 READY 版本是否是
 *       项目当前生效版本、是否进入过发布履历（可回滚）；</li>
 *   <li>{@code projectRevision}：发布/回滚接口所需的项目乐观锁修订号。</li>
 * </ul>
 *
 * <p>没有绑定版本（未成功或旧数据）时，版本相关字段为 null。</p>
 */
public record ModelingTaskDetail(
        ModelingTask task,
        ModelingTask sameInputSuccess,
        Boolean versionActive,
        Boolean versionPublished,
        long projectRevision
) {
}

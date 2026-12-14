package com.geomine3d.domain.port;

import com.geomine3d.domain.preference.StoredVisualPreferences;

import java.util.Optional;

/**
 * 个人视觉参数仓储端口（P5-1）。
 *
 * <p>查询始终带项目/版本/用户三元组，避免跨项目或跨账号读取；更新使用
 * revision 条件更新，把并发冲突交给数据库原子判断。</p>
 */
public interface VisualPreferenceRepository {

    Optional<StoredVisualPreferences> findByVersionIdAndUserId(long projectId, long versionId, long userId);

    StoredVisualPreferences insert(StoredVisualPreferences preferences);

    /**
     * 仅当当前 revision 等于 {@code expectedRevision} 时整行更新。
     *
     * @return true 表示更新成功；false 表示 revision 已被其他请求推进（冲突）
     */
    boolean updateIfRevision(long id, long expectedRevision, StoredVisualPreferences preferences);
}

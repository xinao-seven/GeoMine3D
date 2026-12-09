package com.geomine3d.domain.port;

import com.geomine3d.domain.bookmark.SectionBookmark;

import java.util.List;
import java.util.Optional;

/**
 * 剖面书签仓储端口。查询始终带项目 id；{@code ownerId} 为空表示不按所有者过滤
 * （仅 ADMIN 审计读取使用）。
 */
public interface BookmarkRepository {

    SectionBookmark insert(SectionBookmark bookmark);

    Optional<SectionBookmark> findByProjectIdAndId(long projectId, long id);

    List<SectionBookmark> findPage(long projectId, Long ownerId, int offset, int limit);

    long count(long projectId, Long ownerId);

    /** 整行更新（所有者为空表示保持调用方校验后的原值）。 */
    boolean update(SectionBookmark bookmark);

    boolean deleteById(long id);
}

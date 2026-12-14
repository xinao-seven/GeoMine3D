package com.geomine3d.domain.port;

import com.geomine3d.domain.model.FileBlob;

import java.time.Instant;
import java.util.Optional;

/** 文件（内容寻址）仓储端口。 */
public interface FileBlobRepository {
    Optional<FileBlob> find(byte[] sha256);

    /** 幂等登记：同一哈希重复登记不报错（INSERT IGNORE）。 */
    void insertIfAbsent(byte[] sha256, long sizeBytes, Instant createdAt);

    /**
     * 统计该哈希在地层资产、版本快照和附属资产中的引用数。
     * 用于删除草稿资产后的按引用回收。
     */
    long countReferences(byte[] sha256);

    void delete(byte[] sha256);
}

package com.geomine3d.repository;


import com.geomine3d.entity.FileBlobDO;
import com.geomine3d.service.model.FileBlob;
import com.geomine3d.port.FileBlobRepository;
import com.geomine3d.mapper.FileBlobMapper;
import org.springframework.stereotype.Repository;

import java.time.Instant;
import java.util.Optional;

/** 内容寻址文件仓储的 MyBatis 实现。 */
@Repository
public class MybatisFileBlobRepository implements FileBlobRepository {

    private final FileBlobMapper mapper;

    public MybatisFileBlobRepository(FileBlobMapper mapper) {
        this.mapper = mapper;
    }

    @Override
    public Optional<FileBlob> find(byte[] sha256) {
        FileBlobDO row = mapper.find(sha256);
        return Optional.ofNullable(row).map(r -> new FileBlob(
                r.getSha256(), r.getSizeBytes(), UtcTime.toInstant(r.getCreatedAt())));
    }

    @Override
    public void insertIfAbsent(byte[] sha256, long sizeBytes, Instant createdAt) {
        mapper.insertIgnore(sha256, sizeBytes, UtcTime.toDb(createdAt));
    }

    @Override
    public long countReferences(byte[] sha256) {
        return mapper.countReferences(sha256);
    }

    @Override
    public void delete(byte[] sha256) {
        mapper.delete(sha256);
    }
}

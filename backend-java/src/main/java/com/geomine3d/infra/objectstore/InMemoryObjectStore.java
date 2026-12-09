package com.geomine3d.infra.objectstore;

import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.port.ObjectStore;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.Arrays;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ConcurrentMap;

/**
 * 内存对象存储：用于 JUnit / HTTP 契约测试，避免每个测试类都拉起 MinIO 容器。
 * 对象键语义与 MinIO 实现一致（内容不可变）。
 */
public class InMemoryObjectStore implements ObjectStore {

    private final ConcurrentMap<String, byte[]> objects = new ConcurrentHashMap<>();

    @Override
    public void putIfAbsent(String key, Path source, long sizeBytes, String contentType) {
        try {
            byte[] bytes = Files.readAllBytes(source);
            if (bytes.length != sizeBytes) {
                throw new DomainException(ErrorCode.INTERNAL_ERROR, "对象大小与元数据不一致: " + key);
            }
            byte[] existing = objects.putIfAbsent(key, bytes);
            if (existing != null && !Arrays.equals(existing, bytes)) {
                throw new DomainException(ErrorCode.INTERNAL_ERROR, "内容寻址键冲突: " + key);
            }
        } catch (IOException e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR, "读取暂存文件失败: " + e.getMessage());
        }
    }

    @Override
    public InputStream get(String key) {
        byte[] bytes = objects.get(key);
        if (bytes == null) {
            throw DomainException.notFound("对象不存在: " + key);
        }
        return new ByteArrayInputStream(bytes);
    }

    @Override
    public boolean exists(String key) {
        return objects.containsKey(key);
    }

    @Override
    public void delete(String key) {
        objects.remove(key);
    }

    @Override
    public boolean healthy() {
        return true;
    }

    /** 测试便利方法：直接按内容键写字节。 */
    public void putBytes(String key, byte[] bytes) {
        objects.put(key, bytes.clone());
    }

    /** 测试便利方法：当前对象数量。 */
    public int size() {
        return objects.size();
    }
}

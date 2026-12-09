package com.geomine3d.infra.objectstore;

import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.port.ObjectStore;
import io.minio.BucketExistsArgs;
import io.minio.GetObjectArgs;
import io.minio.MakeBucketArgs;
import io.minio.MinioClient;
import io.minio.PutObjectArgs;
import io.minio.RemoveObjectArgs;
import io.minio.StatObjectArgs;
import io.minio.StatObjectResponse;
import io.minio.errors.ErrorResponseException;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.io.InputStream;
import java.nio.file.Files;
import java.nio.file.Path;

/**
 * MinIO 对象存储实现。
 *
 * <p>桶在首次使用时惰性创建：MinIO 暂时不可用时应用仍能启动，
 * 由 readiness 探针报告 DOWN，而不是让整个进程起不来。</p>
 */
public class MinioObjectStore implements ObjectStore {

    private static final Logger log = LoggerFactory.getLogger(MinioObjectStore.class);

    private final MinioClient client;
    private final String bucket;
    private volatile boolean bucketReady = false;

    public MinioObjectStore(MinioClient client, String bucket) {
        this.client = client;
        this.bucket = bucket;
    }

    @Override
    public void putIfAbsent(String key, Path source, long sizeBytes, String contentType) {
        ensureBucket();
        try {
            StatObjectResponse stat = client.statObject(StatObjectArgs.builder()
                    .bucket(bucket).object(key).build());
            if (stat.size() != sizeBytes) {
                throw new DomainException(ErrorCode.INTERNAL_ERROR,
                        "内容寻址对象大小不一致: " + key);
            }
            return; // 同一哈希对象已存在，直接复用
        } catch (ErrorResponseException e) {
            if (!"NoSuchKey".equals(e.errorResponse().code())) {
                throw unavailable("读取对象状态失败: " + key, e);
            }
        } catch (DomainException e) {
            throw e;
        } catch (Exception e) {
            throw unavailable("读取对象状态失败: " + key, e);
        }

        try (InputStream in = Files.newInputStream(source)) {
            client.putObject(PutObjectArgs.builder()
                    .bucket(bucket)
                    .object(key)
                    .stream(in, sizeBytes, -1)
                    .contentType(contentType)
                    .build());
        } catch (Exception e) {
            throw unavailable("写入对象失败: " + key, e);
        }
    }

    @Override
    public InputStream get(String key) {
        ensureBucket();
        try {
            return client.getObject(GetObjectArgs.builder().bucket(bucket).object(key).build());
        } catch (Exception e) {
            throw unavailable("读取对象失败: " + key, e);
        }
    }

    @Override
    public boolean exists(String key) {
        ensureBucket();
        try {
            client.statObject(StatObjectArgs.builder().bucket(bucket).object(key).build());
            return true;
        } catch (ErrorResponseException e) {
            if ("NoSuchKey".equals(e.errorResponse().code())) {
                return false;
            }
            throw unavailable("读取对象状态失败: " + key, e);
        } catch (Exception e) {
            throw unavailable("读取对象状态失败: " + key, e);
        }
    }

    @Override
    public void delete(String key) {
        ensureBucket();
        try {
            client.removeObject(RemoveObjectArgs.builder().bucket(bucket).object(key).build());
        } catch (Exception e) {
            throw unavailable("删除对象失败: " + key, e);
        }
    }

    @Override
    public boolean healthy() {
        try {
            ensureBucket();
            return client.bucketExists(BucketExistsArgs.builder().bucket(bucket).build());
        } catch (Exception e) {
            return false;
        }
    }

    private synchronized void ensureBucket() {
        if (bucketReady) {
            return;
        }
        try {
            boolean exists = client.bucketExists(BucketExistsArgs.builder().bucket(bucket).build());
            if (!exists) {
                client.makeBucket(MakeBucketArgs.builder().bucket(bucket).build());
                log.info("MinIO 桶已创建: {}", bucket);
            }
            bucketReady = true;
        } catch (Exception e) {
            throw unavailable("MinIO 桶不可用: " + bucket, e);
        }
    }

    private DomainException unavailable(String message, Exception cause) {
        log.warn("{} ({})", message, cause.toString());
        return new DomainException(ErrorCode.DEPENDENCY_UNAVAILABLE, message
                + "（MinIO 不可用，请检查 readiness）");
    }
}

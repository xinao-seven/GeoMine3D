package com.geomine3d.domain.port;

import java.io.InputStream;
import java.nio.file.Path;

/**
 * 对象存储端口。infra 层用 MinIO 实现，测试用内存实现。
 *
 * <p>对象不可变：键由内容 SHA-256 决定，同一键只允许写入一次。</p>
 */
public interface ObjectStore {

    /**
     * 幂等写入。若对象已存在则校验大小后直接复用。
     *
     * @param key         对象键（见 {@code BlobKeys.objectKey}）
     * @param source      本地暂存文件（调用方负责清理）
     * @param sizeBytes   字节数
     * @param contentType MIME 类型
     */
    void putIfAbsent(String key, Path source, long sizeBytes, String contentType);

    /** 打开读取流；调用方负责关闭。 */
    InputStream get(String key);

    boolean exists(String key);

    void delete(String key);

    /** 供 readiness 健康探针使用：桶是否存在且可访问。 */
    boolean healthy();
}

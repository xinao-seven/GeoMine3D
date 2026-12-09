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

    /**
     * 小对象的便捷写入：先把字节落到临时文件，再复用路径版本。
     * 导入时的 catalog/清单/钻孔快照都属于 KB 级小对象，走这里即可。
     */
    default void putIfAbsent(String key, byte[] content, String contentType) {
        java.nio.file.Path temp = null;
        try {
            temp = java.nio.file.Files.createTempFile("geomine3d-blob-", ".bin");
            java.nio.file.Files.write(temp, content);
            putIfAbsent(key, temp, content.length, contentType);
        } catch (java.io.IOException e) {
            throw new com.geomine3d.domain.common.DomainException(
                    com.geomine3d.domain.common.ErrorCode.INTERNAL_ERROR,
                    "写入对象临时文件失败：" + e.getMessage());
        } finally {
            if (temp != null) {
                try {
                    java.nio.file.Files.deleteIfExists(temp);
                } catch (java.io.IOException ignored) {
                    // 临时文件清理失败不影响业务
                }
            }
        }
    }

    /** 打开读取流；调用方负责关闭。 */
    InputStream get(String key);

    boolean exists(String key);

    void delete(String key);

    /** 供 readiness 健康探针使用：桶是否存在且可访问。 */
    boolean healthy();
}

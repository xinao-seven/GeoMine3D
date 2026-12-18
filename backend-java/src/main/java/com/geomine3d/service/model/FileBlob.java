package com.geomine3d.service.model;

import java.time.Instant;

/**
 * 文件元数据。主键就是原始字节的 SHA-256（32 字节）。
 */
public record FileBlob(byte[] sha256, long sizeBytes, Instant createdAt) {
}

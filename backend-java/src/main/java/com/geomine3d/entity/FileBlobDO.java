package com.geomine3d.entity;

import lombok.Data;

import java.time.LocalDateTime;

/** file_blobs 持久化对象（主键为 BINARY(32) 内容哈希）。 */
@Data
public class FileBlobDO {
    private byte[] sha256;
    private Long sizeBytes;
    private LocalDateTime createdAt;
}

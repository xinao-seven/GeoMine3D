package com.geomine3d.service.model;

import java.io.InputStream;
import java.util.function.Supplier;

/**
 * 资产文件读取结果。真正的字节流由 {@link #open()} 在响应写出时打开，
 * 避免在数据库事务期间长时间占用 MinIO 连接。
 */
public record AssetFile(String sha256Hex, long sizeBytes, String contentType, Supplier<InputStream> opener) {

    public InputStream open() {
        return opener.get();
    }
}

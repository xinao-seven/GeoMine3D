package com.geomine3d.support;

import com.geomine3d.domain.port.PendingUpload;

import java.io.ByteArrayInputStream;
import java.io.InputStream;

/** 内存 PendingUpload，供并发导入等服务级测试使用。 */
public record ByteArrayPendingUpload(byte[] bytes, String name) implements PendingUpload {

    @Override
    public InputStream open() {
        return new ByteArrayInputStream(bytes);
    }

    @Override
    public long size() {
        return bytes.length;
    }

    @Override
    public String originalFilename() {
        return name;
    }
}

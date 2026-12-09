package com.geomine3d.api.common;

import com.geomine3d.domain.port.PendingUpload;
import org.springframework.web.multipart.MultipartFile;

import java.io.IOException;
import java.io.InputStream;

/** MultipartFile → domain PendingUpload 适配器（资产上传与交付包导入共用）。 */
public final class MultipartPendingUpload implements PendingUpload {

    private final MultipartFile file;

    public MultipartPendingUpload(MultipartFile file) {
        this.file = file;
    }

    @Override
    public InputStream open() throws IOException {
        return file.getInputStream();
    }

    @Override
    public long size() {
        return file.getSize();
    }

    @Override
    public String originalFilename() {
        return file.getOriginalFilename();
    }
}

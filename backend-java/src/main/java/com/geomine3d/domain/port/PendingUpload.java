package com.geomine3d.domain.port;

import java.io.IOException;
import java.io.InputStream;

/**
 * 待入库的上传流。Web 层用 MultipartFile 适配，domain 只看到字节流与大小。
 */
public interface PendingUpload {

    InputStream open() throws IOException;

    long size();

    String originalFilename();
}

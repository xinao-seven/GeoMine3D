package com.geomine3d.service.packageimport;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;

/** SHA-256 小工具：清单、钻孔快照等内存字节的摘要。 */
public final class Digests {

    private Digests() {
    }

    public static byte[] sha256(byte[] bytes) {
        try {
            return MessageDigest.getInstance("SHA-256").digest(bytes);
        } catch (NoSuchAlgorithmException e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR, "JVM 缺少 SHA-256");
        }
    }
}

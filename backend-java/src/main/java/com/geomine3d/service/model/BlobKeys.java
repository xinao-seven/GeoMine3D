package com.geomine3d.service.model;

import java.util.Arrays;
import java.util.HexFormat;

/**
 * 内容寻址键与十六进制工具。
 *
 * <p>MinIO 对象键固定为 {@code sha256/<前两位十六进制>/<64位十六进制>}（BREAKDOWN §1.1）；
 * REST 层统一用小写十六进制表示哈希。</p>
 */
public final class BlobKeys {

    private static final HexFormat HEX = HexFormat.of();

    private BlobKeys() {
    }

    public static String toHex(byte[] sha256) {
        return sha256 == null ? null : HEX.formatHex(sha256);
    }

    public static byte[] fromHex(String hex) {
        return hex == null ? null : HEX.parseHex(hex);
    }

    public static String objectKey(byte[] sha256) {
        String hex = toHex(sha256);
        return "sha256/" + hex.substring(0, 2) + "/" + hex;
    }

    public static String objectKey(String hex) {
        return "sha256/" + hex.substring(0, 2) + "/" + hex;
    }

    public static boolean same(byte[] a, byte[] b) {
        return Arrays.equals(a, b);
    }
}

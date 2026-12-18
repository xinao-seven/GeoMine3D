package com.geomine3d.service.modeling;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;

/**
 * 建模任务输入哈希与摘要工具。
 *
 * <p>哈希覆盖影响建模结果的完整输入：位置表原始字节、层段表原始字节、可选
 * 地形/巷道支持表、规范化参数 JSON。采用“标签 + 长度 + 内容”的帧格式，
 * 避免不同文件边界拼接产生歧义；同一输入重复提交得到同一哈希，用于
 * “同项目 + 同输入哈希的进行中任务去重”。</p>
 */
public final class ModelingInputHash {

    private static final HexFormat HEX = HexFormat.of();

    private ModelingInputHash() {
    }

    public static String compute(byte[] locationCsv, byte[] strataCsv,
                                 byte[] terrainSupport, byte[] roadSupport,
                                 byte[] paramsJson) {
        MessageDigest digest = sha256();
        update(digest, "location", locationCsv);
        update(digest, "strata", strataCsv);
        update(digest, "terrain", terrainSupport);
        update(digest, "road", roadSupport);
        update(digest, "params", paramsJson);
        return HEX.formatHex(digest.digest());
    }

    public static String sha256Hex(byte[] bytes) {
        return HEX.formatHex(sha256().digest(bytes == null ? new byte[0] : bytes));
    }

    private static void update(MessageDigest digest, String label, byte[] content) {
        byte[] labelBytes = label.getBytes(StandardCharsets.UTF_8);
        byte[] body = content == null ? new byte[0] : content;
        digest.update((byte) labelBytes.length);
        digest.update(labelBytes);
        // 4 字节大端长度；输入上限 64 MB，远小于 int 范围
        digest.update((byte) (body.length >>> 24));
        digest.update((byte) (body.length >>> 16));
        digest.update((byte) (body.length >>> 8));
        digest.update((byte) body.length);
        digest.update(body);
    }

    private static MessageDigest sha256() {
        try {
            return MessageDigest.getInstance("SHA-256");
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("当前 JDK 不支持 SHA-256", e);
        }
    }
}

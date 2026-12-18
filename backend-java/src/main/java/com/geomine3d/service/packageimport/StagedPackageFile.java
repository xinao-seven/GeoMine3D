package com.geomine3d.service.packageimport;

import java.nio.file.Path;

/**
 * 已流式暂存到本地临时目录的一个包内文件。
 *
 * @param path      规范化后的包内相对路径（{@code /} 分隔）
 * @param localPath 临时文件绝对路径
 * @param sizeBytes 实际字节数
 * @param sha256    原始字节的 SHA-256（32 字节）
 */
public record StagedPackageFile(String path, Path localPath, long sizeBytes, byte[] sha256) {
}

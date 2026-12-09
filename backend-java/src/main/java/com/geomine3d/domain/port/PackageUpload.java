package com.geomine3d.domain.port;

/**
 * 文件夹形式 multipart 的一个文件：调用方给出的包内相对路径 + 字节流。
 *
 * <p>相对路径来自 multipart 的 filename（浏览器 {@code webkitdirectory} 会带相对路径）。
 * 规范化与安全校验由暂存器统一执行。</p>
 */
public record PackageUpload(String relativePath, PendingUpload content) {
}

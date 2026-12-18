package com.geomine3d.service.packageimport;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.common.domain.FieldIssue;

import java.util.List;

/**
 * 交付包内相对路径的规范化与安全校验（BREAKDOWN §2.4、§1.3）。
 *
 * <p>规则：统一用 {@code /}；拒绝绝对路径、盘符、UNC、{@code ..}、空路径段、
 * 控制字符和超长路径。这里不做 URL 解码——解码会把 {@code %2e%2e} 之类的
 * 字面文件名变成新的路径语义，正是要避免的“多次解码改义”。</p>
 */
public final class PackagePaths {

    private static final int MAX_LENGTH = 512;

    private PackagePaths() {
    }

    /**
     * 规范化包内相对路径。
     *
     * @throws DomainException {@code PACKAGE_INVALID}，details 带原值与原因
     */
    public static String normalize(String raw) {
        if (raw == null || raw.isBlank()) {
            throw invalid(null, raw, "EMPTY_PATH");
        }
        String path = raw.trim().replace('\\', '/');
        // 兼容部分工具生成的 "./x" 前缀；只剥离开头，内部的 ./ 仍按可疑路径拒绝
        while (path.startsWith("./")) {
            path = path.substring(2);
        }
        if (path.startsWith("/")) {
            throw invalid(path, path, "ABSOLUTE_PATH");
        }
        if (path.startsWith("//")) {
            throw invalid(path, path, "UNC_PATH");
        }
        if (path.length() >= 2 && Character.isLetter(path.charAt(0)) && path.charAt(1) == ':') {
            throw invalid(path, path, "DRIVE_LETTER_PATH");
        }
        if (path.length() > MAX_LENGTH) {
            throw invalid(path, path, "PATH_TOO_LONG");
        }
        for (int i = 0; i < path.length(); i++) {
            char c = path.charAt(i);
            if (c < 0x20 || c == 0x7f) {
                throw invalid(path, path, "CONTROL_CHARACTER");
            }
        }
        String[] segments = path.split("/", -1);
        StringBuilder normalized = new StringBuilder(path.length());
        for (String segment : segments) {
            if (segment.isEmpty()) {
                throw invalid(path, path, "EMPTY_SEGMENT");
            }
            if (".".equals(segment)) {
                throw invalid(path, path, "DOT_SEGMENT");
            }
            if ("..".equals(segment)) {
                throw invalid(path, path, "PATH_TRAVERSAL");
            }
            if (normalized.length() > 0) {
                normalized.append('/');
            }
            normalized.append(segment);
        }
        return normalized.toString();
    }

    /** 只取规范化路径的文件名部分。 */
    public static String fileName(String normalizedPath) {
        int slash = normalizedPath.lastIndexOf('/');
        return slash < 0 ? normalizedPath : normalizedPath.substring(slash + 1);
    }

    /** 只取规范化路径的目录部分（不含末尾斜杠）；根目录返回空串。 */
    public static String parent(String normalizedPath) {
        int slash = normalizedPath.lastIndexOf('/');
        return slash < 0 ? "" : normalizedPath.substring(0, slash);
    }

    private static DomainException invalid(String path, String actual, String reason) {
        return new DomainException(ErrorCode.PACKAGE_INVALID,
                "交付包内路径不合法：" + (path == null ? "" : path),
                List.of(new FieldIssue(null, "path", path,
                        "包内相对路径", actual, reason)));
    }
}

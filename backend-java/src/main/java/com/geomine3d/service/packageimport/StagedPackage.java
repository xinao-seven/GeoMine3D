package com.geomine3d.service.packageimport;

import java.nio.file.Path;
import java.util.List;
import java.util.Optional;

/**
 * 已暂存的交付包：临时目录根 + 规范化文件清单。
 *
 * <p>文件清单按规范化相对路径排序，既是包清单（manifest）的输入，也是
 * “目录清单中的可选文件也须纳入引用检查”的依据。</p>
 */
public record StagedPackage(Path root, List<StagedPackageFile> files) {

    public static final String CATALOG_PATH = "catalog.json";

    public StagedPackage {
        files = List.copyOf(files);
    }

    public Optional<StagedPackageFile> find(String normalizedPath) {
        return files.stream().filter(file -> file.path().equals(normalizedPath)).findFirst();
    }

    public Optional<StagedPackageFile> catalog() {
        return find(CATALOG_PATH);
    }

    public long totalBytes() {
        return files.stream().mapToLong(StagedPackageFile::sizeBytes).sum();
    }
}

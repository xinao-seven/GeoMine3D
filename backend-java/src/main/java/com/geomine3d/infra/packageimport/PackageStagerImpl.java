package com.geomine3d.infra.packageimport;

import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.common.FieldIssue;
import com.geomine3d.domain.packageimport.PackagePaths;
import com.geomine3d.domain.packageimport.StagedPackage;
import com.geomine3d.domain.packageimport.StagedPackageFile;
import com.geomine3d.domain.port.PackageStager;
import com.geomine3d.domain.port.PackageUpload;
import com.geomine3d.domain.port.PendingUpload;
import com.geomine3d.infra.config.AppProperties;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.stereotype.Component;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

/**
 * 交付包流式暂存（W2-01）。
 *
 * <p>文件夹 multipart 与 ZIP 都先写到独立临时目录，边写边算 SHA-256；
 * 文件数、总体积、空文件、路径穿越和重复路径在这里统一拒绝。
 * 整个过程按 64 KB 缓冲区流式处理，4 GB 级包不会整体进入堆内存。</p>
 */
@Component
public class PackageStagerImpl implements PackageStager {

    private static final Logger log = LoggerFactory.getLogger(PackageStagerImpl.class);

    private static final int BUFFER_SIZE = 64 * 1024;
    private static final long DEFAULT_MAX_BYTES = 10L * 1024 * 1024 * 1024; // 10 GB
    private static final int DEFAULT_MAX_FILES = 500;

    private final long maxBytes;
    private final int maxFiles;

    public PackageStagerImpl(AppProperties properties) {
        AppProperties.PackageImportSettings settings = properties.packageImport();
        this.maxBytes = settings == null || settings.maxBytes() <= 0
                ? DEFAULT_MAX_BYTES : settings.maxBytes();
        this.maxFiles = settings == null || settings.maxFiles() <= 0
                ? DEFAULT_MAX_FILES : settings.maxFiles();
    }

    @Override
    public StagedPackage stage(List<PackageUpload> folderFiles, PendingUpload archive) {
        Path root;
        try {
            root = Files.createTempDirectory("geomine3d-package-");
        } catch (IOException e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR, "创建交付包临时目录失败：" + e.getMessage());
        }
        try {
            List<StagedPackageFile> files;
            if (isZipMode(folderFiles, archive)) {
                PendingUpload zip = archive != null ? archive : folderFiles.get(0).content();
                files = stageZip(root, zip);
            } else {
                files = stageFolder(root, folderFiles);
            }
            if (files.isEmpty()) {
                throw invalid("交付包为空", "files", "至少一个文件", null, "EMPTY_PACKAGE");
            }
            files.sort((a, b) -> a.path().compareTo(b.path()));
            return new StagedPackage(root, files);
        } catch (RuntimeException e) {
            deleteRecursively(root);
            throw e;
        }
    }

    @Override
    public void cleanup(StagedPackage stagedPackage) {
        if (stagedPackage != null && stagedPackage.root() != null) {
            deleteRecursively(stagedPackage.root());
        }
    }

    // ------------------------------------------------------------------
    // 两种传输形式
    // ------------------------------------------------------------------

    /** ZIP 形式：显式 archive 部分，或 files 里只有一个 *.zip。 */
    private static boolean isZipMode(List<PackageUpload> folderFiles, PendingUpload archive) {
        if (archive != null) {
            return true;
        }
        if (folderFiles == null || folderFiles.size() != 1) {
            return false;
        }
        String name = folderFiles.get(0).relativePath();
        return name != null && name.toLowerCase(Locale.ROOT).endsWith(".zip");
    }

    private List<StagedPackageFile> stageFolder(Path root, List<PackageUpload> uploads) {
        if (uploads == null || uploads.isEmpty()) {
            throw invalid("缺少 files 部分", "files", "至少一个文件", null, "FILES_MISSING");
        }
        if (uploads.size() > maxFiles) {
            throw tooManyFiles(uploads.size());
        }
        long declaredTotal = 0;
        for (PackageUpload upload : uploads) {
            long size = upload.content() == null ? 0 : upload.content().size();
            if (size > 0) {
                declaredTotal = safeAdd(declaredTotal, size);
                if (declaredTotal > maxBytes) {
                    throw tooLarge(declaredTotal);
                }
            }
        }

        List<StagedPackageFile> files = new ArrayList<>(uploads.size());
        Set<String> seen = new HashSet<>();
        long total = 0;
        for (PackageUpload upload : uploads) {
            if (upload.content() == null) {
                throw invalid("files 中存在空部分", "files", "文件内容", null, "FILE_MISSING");
            }
            String raw = upload.relativePath();
            if (raw == null || raw.isBlank()) {
                raw = upload.content().originalFilename();
            }
            String path = PackagePaths.normalize(raw);
            requireUnique(seen, path);
            Path target = resolveInside(root, path);
            StagedWrite write = openAndWrite(upload.content(), target, maxBytes - total, path);
            total = safeAdd(total, write.size);
            if (total > maxBytes) {
                throw tooLarge(total);
            }
            files.add(new StagedPackageFile(path, target, write.size, write.sha256));
        }
        return files;
    }

    private List<StagedPackageFile> stageZip(Path root, PendingUpload archive) {
        if (archive == null || archive.size() <= 0) {
            throw invalid("ZIP 交付包为空", "archive", "非空 ZIP", null, "EMPTY_ARCHIVE");
        }
        List<StagedPackageFile> files = new ArrayList<>();
        Set<String> seen = new HashSet<>();
        long total = 0;
        try (InputStream raw = archive.open();
             ZipInputStream zip = new ZipInputStream(raw, java.nio.charset.StandardCharsets.UTF_8)) {
            ZipEntry entry;
            while ((entry = zip.getNextEntry()) != null) {
                try {
                    if (entry.isDirectory()) {
                        continue;
                    }
                    if (files.size() >= maxFiles) {
                        throw tooManyFiles(files.size() + 1);
                    }
                    String path = PackagePaths.normalize(entry.getName());
                    requireUnique(seen, path);
                    Path target = resolveInside(root, path);
                    StagedWrite write = write(zip, target, maxBytes - total, path);
                    total = safeAdd(total, write.size);
                    if (total > maxBytes) {
                        throw tooLarge(total);
                    }
                    files.add(new StagedPackageFile(path, target, write.size, write.sha256));
                } finally {
                    zip.closeEntry();
                }
            }
        } catch (IOException e) {
            throw invalid("ZIP 交付包读取失败：" + e.getMessage(), "archive", "可读取的 ZIP",
                    null, "ZIP_READ_ERROR");
        }
        return files;
    }

    // ------------------------------------------------------------------
    // 流式写入与 SHA-256
    // ------------------------------------------------------------------

    private record StagedWrite(long size, byte[] sha256) {
    }

    private StagedWrite openAndWrite(PendingUpload upload, Path target, long remaining, String path) {
        try (InputStream in = upload.open()) {
            return write(in, target, remaining, path);
        } catch (IOException e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR,
                    "读取上传文件失败：" + path + "：" + e.getMessage());
        }
    }

    private StagedWrite write(InputStream in, Path target, long remaining, String path) {
        if (remaining < 0) {
            throw tooLarge(maxBytes);
        }
        try {
            Files.createDirectories(target.getParent());
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long total = 0;
            byte[] buffer = new byte[BUFFER_SIZE];
            try (OutputStream out = Files.newOutputStream(target)) {
                int read;
                while ((read = in.read(buffer)) >= 0) {
                    if (read == 0) {
                        continue;
                    }
                    total += read;
                    if (total > remaining) {
                        throw tooLarge(safeAdd(maxBytes - remaining, total));
                    }
                    digest.update(buffer, 0, read);
                    out.write(buffer, 0, read);
                }
            }
            if (total == 0) {
                throw invalid("交付包内存在空文件：" + path, "files", "非空文件", path, "EMPTY_FILE");
            }
            return new StagedWrite(total, digest.digest());
        } catch (IOException e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR,
                    "写入交付包暂存文件失败：" + path + "：" + e.getMessage());
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("JVM 缺少 SHA-256", e);
        }
    }

    private static Path resolveInside(Path root, String path) {
        Path target = root.resolve(path).normalize();
        if (!target.startsWith(root)) {
            // PackagePaths 已拒绝 ..，这里再做一次解析后的防御
            throw invalid("交付包路径越界：" + path, "path", "包内相对路径", path, "PATH_TRAVERSAL");
        }
        return target;
    }

    private static void requireUnique(Set<String> seen, String path) {
        if (!seen.add(path)) {
            throw invalid("交付包内存在重复路径：" + path, "path", "路径唯一", path,
                    "DUPLICATE_PATH");
        }
    }

    // ------------------------------------------------------------------
    // 限额与清理
    // ------------------------------------------------------------------

    private DomainException tooLarge(long actual) {
        return new DomainException(ErrorCode.PACKAGE_TOO_LARGE,
                "交付包超过 " + maxBytes + " 字节上限",
                List.of(new FieldIssue(null, "files", null, "<= " + maxBytes, String.valueOf(actual),
                        "PACKAGE_TOO_LARGE")));
    }

    private DomainException tooManyFiles(int actual) {
        return new DomainException(ErrorCode.PACKAGE_TOO_LARGE,
                "交付包文件数超过 " + maxFiles + " 上限",
                List.of(new FieldIssue(null, "files", null, "<= " + maxFiles, String.valueOf(actual),
                        "TOO_MANY_FILES")));
    }

    private static DomainException invalid(String message, String field, Object expected,
                                            Object actual, String reason) {
        return new DomainException(ErrorCode.PACKAGE_INVALID, message,
                List.of(new FieldIssue(null, field, null,
                        expected == null ? null : String.valueOf(expected),
                        actual == null ? null : String.valueOf(actual), reason)));
    }

    private static long safeAdd(long a, long b) {
        try {
            return Math.addExact(a, b);
        } catch (ArithmeticException e) {
            return Long.MAX_VALUE;
        }
    }

    private void deleteRecursively(Path root) {
        if (root == null) {
            return;
        }
        try (var walk = Files.walk(root)) {
            walk.sorted(java.util.Comparator.reverseOrder()).forEach(path -> {
                try {
                    Files.deleteIfExists(path);
                } catch (IOException ignored) {
                    // 临时文件清理失败不影响业务
                }
            });
        } catch (IOException e) {
            log.warn("清理交付包临时目录失败: {} ({})", root, e.toString());
        }
    }
}

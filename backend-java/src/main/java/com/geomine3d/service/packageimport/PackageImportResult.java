package com.geomine3d.service.packageimport;

import com.geomine3d.service.project.ModelVersion;

import java.util.List;

/**
 * 导入结果：新版本 201，已登记内容复用 200。
 *
 * @param run      本次导入运行记录（reused 时也新建一条 SUCCESS 记录，便于审计）
 * @param version  绑定/复用的 READY 版本
 * @param reused   true 表示同项目下已有相同包清单+钻孔快照摘要的版本
 * @param warnings 可定位提示，例如 shared_geometry、未消费的 VTU/z20
 */
public record PackageImportResult(
        ImportRun run,
        ModelVersion version,
        boolean reused,
        List<String> warnings
) {
    public PackageImportResult {
        warnings = warnings == null ? List.of() : List.copyOf(warnings);
    }
}

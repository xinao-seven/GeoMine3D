package com.geomine3d.domain.port;

import com.geomine3d.domain.packageimport.StagedPackage;

import java.util.List;

/**
 * 交付包暂存端口：把文件夹 multipart 或 ZIP 流式写到临时目录并计算 SHA-256。
 *
 * <p>实现负责文件数/总体积上限、路径穿越拒绝、重复路径检测和临时文件清理。
 * domain 用例只消费 {@link StagedPackage}，不感知 ZIP 或 multipart。</p>
 */
public interface PackageStager {

    /**
     * @param folderFiles 文件夹形式的文件列表；使用 archive 时可为空
     * @param archive     ZIP 形式的上传；与 folderFiles 二选一
     */
    StagedPackage stage(List<PackageUpload> folderFiles, PendingUpload archive);

    /** 尽力删除临时目录；失败不影响业务结果。 */
    void cleanup(StagedPackage stagedPackage);
}

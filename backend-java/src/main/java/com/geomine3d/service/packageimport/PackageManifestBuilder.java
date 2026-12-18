package com.geomine3d.service.packageimport;

import java.util.List;

/**
 * 包清单生成端口。清单是规范化相对路径排序后的文件哈希集合，
 * 序列化格式由 infra 决定；domain 只关心它作为版本去重键的字节摘要。
 */
public interface PackageManifestBuilder {

    byte[] build(List<StagedPackageFile> files, String catalogSha256,
                 String boreholeSnapshotSha256);
}

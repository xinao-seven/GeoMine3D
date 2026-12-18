package com.geomine3d.service.modeling;

import java.util.Map;

/**
 * 写入对象存储后的建模输入画像。
 *
 * @param normalizedLocationSha256 M01 规范化位置表字节哈希（审计口径）
 * @param normalizedStrataSha256   M01 规范化层段表字节哈希
 * @param terrainSupportSha256     可选地形支持表哈希；未提供为 null
 * @param roadSupportSha256        可选巷道支持表哈希；未提供为 null
 * @param snapshotSha256           钻孔快照 JSON 哈希（参与版本去重）
 */
public record StoredModelingInput(
        String normalizedLocationSha256,
        String normalizedStrataSha256,
        String terrainSupportSha256,
        String roadSupportSha256,
        String snapshotSha256
) {

    /** 落库的 input_profile JSON；未提供的支持表不写键，读取时按缺省处理。 */
    public Map<String, Object> toProfile() {
        java.util.LinkedHashMap<String, Object> profile = new java.util.LinkedHashMap<>();
        profile.put("locationSha256", normalizedLocationSha256);
        profile.put("strataSha256", normalizedStrataSha256);
        if (terrainSupportSha256 != null) {
            profile.put("terrainSupportSha256", terrainSupportSha256);
        }
        if (roadSupportSha256 != null) {
            profile.put("roadSupportSha256", roadSupportSha256);
        }
        profile.put("snapshotSha256", snapshotSha256);
        return profile;
    }
}

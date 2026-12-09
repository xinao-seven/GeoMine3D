package com.geomine3d.infra.packageimport;

import com.fasterxml.jackson.databind.ObjectMapper;
import com.fasterxml.jackson.databind.node.ArrayNode;
import com.fasterxml.jackson.databind.node.ObjectNode;
import com.geomine3d.domain.common.DomainException;
import com.geomine3d.domain.common.ErrorCode;
import com.geomine3d.domain.model.BlobKeys;
import com.geomine3d.domain.packageimport.StagedPackageFile;
import org.springframework.stereotype.Component;

import java.util.List;

/**
 * 生成包清单（manifest）并作为内容寻址对象留存（BREAKDOWN §1.3）。
 *
 * <p>清单按规范化相对路径排序记录每个文件的 SHA-256 与大小；清单自身也按哈希登记。
 * 同一交付包重复上传会得到同一份清单哈希，从而命中
 * {@code (project_id, package_manifest_sha256, borehole_snapshot_sha256)} 去重键。</p>
 *
 * <p>清单包含包内全部文件（含首版不消费的 VTU/z20/合并场景），这样“引用检查”
 * 能覆盖目录清单中的可选文件；但只有 catalog 引用的渲染轨/闭合壳会被登记为资产。</p>
 */
@Component
public class JacksonPackageManifestBuilder implements com.geomine3d.domain.packageimport.PackageManifestBuilder {

    private final ObjectMapper objectMapper;

    public JacksonPackageManifestBuilder(ObjectMapper objectMapper) {
        this.objectMapper = objectMapper;
    }

    @Override
    public byte[] build(List<StagedPackageFile> files, String catalogSha256,
                        String boreholeSnapshotSha256) {
        ObjectNode root = objectMapper.createObjectNode();
        root.put("schemaVersion", "1.0");
        root.put("catalogSha256", catalogSha256);
        root.put("boreholeSnapshotSha256", boreholeSnapshotSha256);
        ArrayNode array = root.putArray("files");
        for (StagedPackageFile file : files) {
            ObjectNode node = array.addObject();
            node.put("path", file.path());
            node.put("sha256", BlobKeys.toHex(file.sha256()));
            node.put("sizeBytes", file.sizeBytes());
        }
        try {
            return objectMapper.writeValueAsBytes(root);
        } catch (Exception e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR,
                    "生成包清单失败：" + e.getMessage());
        }
    }
}

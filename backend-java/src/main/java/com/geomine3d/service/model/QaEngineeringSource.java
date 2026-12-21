package com.geomine3d.service.model;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.common.domain.FieldIssue;
import com.geomine3d.service.project.ModelVersion;
import org.springframework.stereotype.Component;

import java.util.List;
import java.util.Set;

/**
 * 12-04 / 12-20 交付包只接受已核对的原始字节。
 * 配准 JSON 的哈希同时锁定两类对象的 [0,0,+0.321506]。
 */
@Component
public class QaEngineeringSource {
    static final String SOURCE = "chapter05_geomine3d_20261204";
    static final double SHIFT_Z_M = 0.321506;
    private static final String SNAPSHOT_SHA256 =
            "6dbdabd62f3479176e4aadec93ff48b476983b9a6ba82cb3cc6550f6c7854d69";
    /** 允许补录附属模型的交付包 (catalogSha256:packageManifestSha256)。 */
    private static final Set<String> ALLOWED_PACKAGES = Set.of(
            // 12-04 正式融合包
            "0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa:"
                    + "ebb32e1c6e93472fd48b576e2d1a967ce5ca67f2fbda43108683f7e1d8b39a53",
            // 12-20 ch34 hybrid_V2
            "74e2e1a10b5edc5e91d6c826783aeeefb2cf53ec420713355c86ccacf7ac769e:"
                    + "36d38d76b16c601e1fe00ddc350deb011fe63aefeb11c299785b0aa30b2086f5",
            // 12-20 ch34 hybrid_safe
            "eb2c2aff076858ee44c1b957a54585308babd425f9a005977bd0c5dccaf887ab:"
                    + "869e1095eaaad59b63b756b957072a9230299ccd4fcd37bf4d21a9b5a2a7a080",
            // 12-21 C182 核对版 hybrid_V2
            "68a0e5471956ead2f2e2b7bbf8c7af6f290a0adb0f66212cfb7942436ea786bc:"
                    + "d767829018b6e04195ba91a5cd10adb7f1168c1af81ceec1676c2844fc35ea46");

    record Fingerprint(String part, long size, String sha256) {
        void verify(long bytes, byte[] digest) {
            if (bytes != size || !sha256.equals(BlobKeys.toHex(digest))) {
                throw new DomainException(ErrorCode.PACKAGE_INVALID, part + " 与 QA 原件不一致",
                        List.of(FieldIssue.of(part, "QA_FINGERPRINT_MISMATCH")));
            }
        }
    }

    final Fingerprint roadway;
    final Fingerprint workingFace;
    final Fingerprint alignment;

    public QaEngineeringSource() {
        this(new Fingerprint("roadway", 8446600, "f5cd2701f0bf3c43b23e39e3b9f2b90811267b7cdd19fd73d4554e772c86ecab"),
                new Fingerprint("workingFace", 639800, "e07684004648cc79b66dfdccb5f145d5588702b558ed8295e1d77babb96caca8"),
                new Fingerprint("alignment", 403, "eac2566fc069c173ffdfee091e5312f07d0b96895977f9733b41c660326524ce"));
    }

    QaEngineeringSource(Fingerprint roadway, Fingerprint workingFace, Fingerprint alignment) {
        this.roadway = roadway;
        this.workingFace = workingFace;
        this.alignment = alignment;
    }

    static void requireTarget(ModelVersion version) {
        if (version.draft()) {
            throw new DomainException(ErrorCode.VERSION_NOT_READY, "只能向 READY 版本补录");
        }
        String packageKey = BlobKeys.toHex(version.catalogSha256()) + ":"
                + BlobKeys.toHex(version.packageManifestSha256());
        if (!ALLOWED_PACKAGES.contains(packageKey)
                || !SNAPSHOT_SHA256.equals(BlobKeys.toHex(version.boreholeSnapshotSha256()))
                || Math.abs(version.originXm() - 37428072.485) > 1e-6
                || Math.abs(version.originYm() - 4300144.085) > 1e-6
                || Math.abs(version.originZm() - 1149.658512707515) > 1e-6) {
            throw new DomainException(ErrorCode.ASSET_CONFLICT,
                    "目标版本与已登记的交付包、钻孔快照或工程原点不符");
        }
    }
}

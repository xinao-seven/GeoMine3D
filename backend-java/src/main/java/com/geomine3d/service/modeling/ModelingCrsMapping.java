package com.geomine3d.service.modeling;

import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;
import com.geomine3d.common.domain.FieldIssue;

import java.util.List;

/**
 * 项目 CRS 到建模契约 CRS 的映射（M03 责任，见 M01 契约 Q02/Q03）。
 *
 * <p>M01 双表契约固定为 {@code CGCS2000_GK_37}；现有 W1 项目多用
 * {@code Gauss-Kruger} 这一自由文本。任务提交前必须把项目 CRS 映射成契约键，
 * 否则直接拒绝，不能把“看起来像坐标”的数据送进引擎。</p>
 */
public final class ModelingCrsMapping {

    private ModelingCrsMapping() {
    }

    public static String requireContractCrs(String projectCrs) {
        String normalized = projectCrs == null ? "" : projectCrs.trim().toUpperCase()
                .replace('-', '_')
                .replace(' ', '_');
        return switch (normalized) {
            case "CGCS2000_GK_37", "CGCS2000GK37", "CGCS2000", "GAUSS_KRUGER",
                 "GAUSS_KRUGER_37", "GK37" -> ModelingContract.CRS_KEY;
            default -> throw new DomainException(ErrorCode.MODELING_INPUT_INVALID,
                    "项目坐标系不在建模契约支持范围内：仅支持 CGCS2000 高斯-克吕格 37 带",
                    List.of(new FieldIssue(null, "crsKey", "project.crsKey",
                            ModelingContract.CRS_KEY, projectCrs, "CRS_UNSUPPORTED")));
        };
    }
}

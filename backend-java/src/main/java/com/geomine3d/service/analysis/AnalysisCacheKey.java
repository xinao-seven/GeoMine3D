package com.geomine3d.service.analysis;

import com.geomine3d.service.analysis.AnalysisModels.Point2;
import com.geomine3d.common.domain.DomainException;
import com.geomine3d.common.domain.ErrorCode;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.HexFormat;

/**
 * 分析结果缓存键（W4-04，BREAKDOWN §1.3 第 4 条）。
 *
 * <p>规范串只包含决定结果的输入：模型版本 ID、有序端点（A→B，端点顺序敏感）、
 * 走廊半宽、算法版本与实现版本。坐标直接使用请求的双精度值做最短往返字符串化，
 * 因此 {@code 300} 与 {@code 300.0} 视为同一宽度，而 {@code -0.0} 归一为
 * {@code 0.0}，避免同一几何输入产生两个键。A/B 交换、任一端点变化、宽度变化、
 * 版本变化、算法名称变化或实现版本变化都会得到不同指纹。</p>
 *
 * <p><b>实现版本维度：</b>{@code frozen-python-section-v1} 之类的算法名只在语义
 * 变更时人工递增，无法覆盖“实现相同、代码常量或数值路径改变”的情况。W4-05 曾因
 * 2026-12-09 的旧缓存让同一输入的顶点差 1 ULP，因此键里再加入可配置的实现版本
 * （默认取应用版本号）。发布新代码后即使忘记改算法名，只要实现版本变化，旧缓存
 * 也不会命中。</p>
 *
 * <p>指纹是规范串的 SHA-256 十六进制串：Redis 键与 {@code section_results}
 * 主键共用同一个指纹，二者不需要额外的映射。版本发布不会清缓存——键已含
 * {@code model_version_id}，旧版本结果天然保留，回滚后可直接复用。</p>
 */
public final class AnalysisCacheKey {

    /** 缓存键结构版本：规范化规则本身变化时递增，旧键自然失效（v2 引入实现版本）。 */
    private static final String KEY_SCHEMA = "v2";
    private static final HexFormat HEX = HexFormat.of();

    private AnalysisCacheKey() {
    }

    /** 缓存种类；与 Redis 键名、DB 行的算法版本一起描述结果语义。 */
    public enum Kind {
        SECTION("section"),
        CORRIDOR("corridor"),
        VIRTUAL("virtual");

        private final String slug;

        Kind(String slug) {
            this.slug = slug;
        }

        public String slug() {
            return slug;
        }
    }

    /**
     * 一个完整缓存键。
     *
     * @param kind        结果种类（剖面/走廊/虚拟孔）
     * @param canonical   人类可读规范串，仅用于排查；不写入 Redis 键
     * @param fingerprint SHA-256 十六进制指纹，Redis 键与 DB 主键共用
     */
    public record Key(Kind kind, String canonical, String fingerprint) {
    }

    public static Key section(long modelVersionId, Point2 a, Point2 b, double corridorHalfWidthM,
                              String algorithmVersion, String implementationRevision) {
        return build(Kind.SECTION, modelVersionId, a, b, corridorHalfWidthM, null,
                algorithmVersion, implementationRevision);
    }

    public static Key corridor(long modelVersionId, Point2 a, Point2 b, double corridorHalfWidthM,
                               String algorithmVersion, String implementationRevision) {
        return build(Kind.CORRIDOR, modelVersionId, a, b, corridorHalfWidthM, null,
                algorithmVersion, implementationRevision);
    }

    public static Key virtualBorehole(long modelVersionId, Point2 point, String algorithmVersion,
                                      String implementationRevision) {
        return build(Kind.VIRTUAL, modelVersionId, null, null, null, point,
                algorithmVersion, implementationRevision);
    }

    private static Key build(Kind kind, long modelVersionId, Point2 a, Point2 b, Double width,
                             Point2 point, String algorithmVersion, String implementationRevision) {
        StringBuilder canonical = new StringBuilder(160)
                .append(KEY_SCHEMA).append('|').append(kind.slug())
                .append("|version=").append(modelVersionId);
        if (a != null && b != null) {
            canonical.append("|a=").append(number(a.x())).append(',').append(number(a.y()))
                    .append("|b=").append(number(b.x())).append(',').append(number(b.y()))
                    .append("|halfWidthM=").append(number(width));
        }
        if (point != null) {
            canonical.append("|point=").append(number(point.x())).append(',').append(number(point.y()));
        }
        canonical.append("|algorithm=").append(algorithmVersion)
                .append("|revision=").append(revision(implementationRevision));
        String text = canonical.toString();
        return new Key(kind, text, sha256Hex(text));
    }

    /** 实现版本规范化：空白一律归为 {@code unknown}，避免产生“空维度”歧义键。 */
    private static String revision(String implementationRevision) {
        return implementationRevision == null || implementationRevision.isBlank()
                ? "unknown" : implementationRevision.trim();
    }

    /**
     * 双精度数值的规范文本：{@link Double#toString(double)} 给出最短可往返表示；
     * {@code -0.0} 统一成 {@code 0.0}，其余值原样保留，不引入额外舍入。
     */
    public static String number(double value) {
        if (!Double.isFinite(value)) {
            // 分析入口已校验有限性；这里兜底，防止 NaN 进入规范串制造不可控的键。
            throw new DomainException(ErrorCode.INVALID_REQUEST, "缓存键坐标必须为有限数值");
        }
        return Double.toString(value == 0.0d ? 0.0d : value);
    }

    private static String sha256Hex(String text) {
        try {
            byte[] digest = MessageDigest.getInstance("SHA-256")
                    .digest(text.getBytes(StandardCharsets.UTF_8));
            return HEX.formatHex(digest);
        } catch (NoSuchAlgorithmException e) {
            throw new DomainException(ErrorCode.INTERNAL_ERROR, "JVM 缺少 SHA-256");
        }
    }
}

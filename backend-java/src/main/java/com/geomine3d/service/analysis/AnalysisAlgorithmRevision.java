package com.geomine3d.service.analysis;

/**
 * 分析算法实现版本（W4-04 缓存键的“实现版本”维度）。
 *
 * <p>算法名（如 {@code frozen-python-section-v1}）只表达语义版本，无法覆盖
 * “语义未变但实现细节变化”的情况；W4-05 首跑曾因旧缓存出现 1 ULP 差异。
 * 本值默认取应用版本号，也可通过 {@code app.analysis-cache.algorithm-revision}
 * 或环境变量 {@code ANALYSIS_CACHE_ALGORITHM_REVISION} 覆盖。发布新代码时
 * 修改该值即可让 Redis 与 {@code section_results} 的旧键自然失效。</p>
 *
 * @param value 实现版本；空白统一归一为 {@code unknown}
 */
public record AnalysisAlgorithmRevision(String value) {

    public AnalysisAlgorithmRevision {
        value = value == null || value.isBlank() ? "unknown" : value.trim();
    }
}

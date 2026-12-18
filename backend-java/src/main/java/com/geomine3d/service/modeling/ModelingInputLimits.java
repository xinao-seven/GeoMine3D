package com.geomine3d.service.modeling;

/**
 * 建模输入解析限额（M01）。
 *
 * <p>Q03 尚未给出正式限额，这里先提供保守默认值，保证单次上传不会把进程
 * 内存打满；M03 接入 REST 后可通过构造参数覆盖。诊断明细单独限流，但错误/
 * 告警总数仍完整计数，并在结果中标记是否截断。</p>
 *
 * @param maxLocationRows       位置表最大数据行数（不含表头）
 * @param maxStrataRows         层段表最大数据行数（不含表头）
 * @param maxFileBytes          单文件最大字节数（压缩前/上传字节）
 * @param maxDiagnostics        单次校验保留的诊断明细条数上限
 * @param maxUncompressedBytes  XLSX 解压后所有读取部件的总字节上限（防 ZIP 炸弹）
 */
public record ModelingInputLimits(
        int maxLocationRows,
        int maxStrataRows,
        long maxFileBytes,
        int maxDiagnostics,
        long maxUncompressedBytes
) {

    public ModelingInputLimits {
        if (maxLocationRows <= 0 || maxStrataRows <= 0 || maxFileBytes <= 0
                || maxDiagnostics <= 0 || maxUncompressedBytes <= 0) {
            throw new IllegalArgumentException("建模输入限额必须为正数");
        }
    }

    /** 兼容旧的四参数构造：解压上限默认 256 MB。 */
    public ModelingInputLimits(int maxLocationRows, int maxStrataRows, long maxFileBytes,
                               int maxDiagnostics) {
        this(maxLocationRows, maxStrataRows, maxFileBytes, maxDiagnostics,
                256L * 1024 * 1024);
    }

    /** 默认限额：2 万孔、50 万层段、单文件 64 MB、保留 2000 条诊断、解压 256 MB。 */
    public static ModelingInputLimits defaults() {
        return new ModelingInputLimits(20_000, 500_000, 64L * 1024 * 1024, 2_000);
    }
}

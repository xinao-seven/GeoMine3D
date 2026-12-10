/**
 * 建模参数的范围校验与“论文口径”判定。
 * 判定口径与 Java `ModelingParameters` / Python 引擎一致：
 * 4 个几何参数全部等于 12-04 默认值、外部修正为 on，才算论文口径。
 */
import type { ModelingParameters } from '@/types/modeling'
import { MODELING_DEFAULT_PARAMETERS, MODELING_PARAMETER_RANGES } from '@/types/modeling'

export interface ParameterError {
    field: keyof ModelingParameters
    message: string
}

const EPSILON = 1e-9

/** 返回空数组表示参数可提交。 */
export function validateModelingParameters(params: ModelingParameters): ParameterError[] {
    const errors: ParameterError[] = []
    for (const field of ['gridSpacing', 'margin', 'pinchThreshold', 'displayScale'] as const) {
        const value = params[field]
        const range = MODELING_PARAMETER_RANGES[field]
        if (typeof value !== 'number' || !Number.isFinite(value)) {
            errors.push({ field, message: `${range.label}必须是数字` })
            continue
        }
        if (value < range.min || value > range.max) {
            errors.push({ field, message: `${range.label}须在 ${range.min}–${range.max}${range.unit} 之间` })
        }
    }
    if (params.externalCorrections !== 'on' && params.externalCorrections !== 'off') {
        errors.push({ field: 'externalCorrections', message: '外部修正只能是 on 或 off' })
    }
    return errors
}

/** 是否完全采用论文 12-04 默认参数（决定“论文口径/非论文口径”指示）。 */
export function isThesisProfile(params: ModelingParameters): boolean {
    return (
        Math.abs(params.gridSpacing - MODELING_DEFAULT_PARAMETERS.gridSpacing) < EPSILON
        && Math.abs(params.margin - MODELING_DEFAULT_PARAMETERS.margin) < EPSILON
        && Math.abs(params.pinchThreshold - MODELING_DEFAULT_PARAMETERS.pinchThreshold) < EPSILON
        && Math.abs(params.displayScale - MODELING_DEFAULT_PARAMETERS.displayScale) < EPSILON
        && params.externalCorrections === MODELING_DEFAULT_PARAMETERS.externalCorrections
    )
}

/** 与默认值不同的字段（用于提示“哪些参数偏离默认”）。 */
export function deviatedFields(params: ModelingParameters): string[] {
    const changed: string[] = []
    if (Math.abs(params.gridSpacing - MODELING_DEFAULT_PARAMETERS.gridSpacing) >= EPSILON) changed.push('gridSpacing')
    if (Math.abs(params.margin - MODELING_DEFAULT_PARAMETERS.margin) >= EPSILON) changed.push('margin')
    if (Math.abs(params.pinchThreshold - MODELING_DEFAULT_PARAMETERS.pinchThreshold) >= EPSILON) changed.push('pinchThreshold')
    if (Math.abs(params.displayScale - MODELING_DEFAULT_PARAMETERS.displayScale) >= EPSILON) changed.push('displayScale')
    if (params.externalCorrections !== MODELING_DEFAULT_PARAMETERS.externalCorrections) changed.push('externalCorrections')
    return changed
}

/**
 * 二期.5 UI 收整：功能开关（默认关闭）。
 *
 * 为什么要集中在这里：
 * - 建模任务、调试/远程桥都需要“代码保留、默认不暴露”；
 * - 沉陷对比是核心功能，默认开启，只允许显式关闭；
 * - 开关只在构建期由 `VITE_*` 决定，运行时不再被 URL 意外打开（调试桥除外，
 *   它必须显式 `?remote=1` 才启用，便于验收脚本按需开启）。
 *
 * 交付版界面只暴露正式能力（Java 版本、总览、工作台、剖面/虚拟孔/测量/书签、
 * 沉陷对比、论文出图）。
 */
import { readEnv } from '@/api/env'

/** 读取布尔型环境变量：1/true/on/yes 视为开启，其余（含未配置）一律关闭。 */
function envFlag(key: string): boolean {
    const value = readEnv(key).toLowerCase()
    return value === '1' || value === 'true' || value === 'on' || value === 'yes'
}

/** 建模任务入口与路由（`/projects/:projectId/modeling`）；默认关闭。 */
export const MODELING_ENABLED = envFlag('VITE_MODELING_ENABLED')

/** 沉陷对比是核心功能，默认开启；只有显式设为 false 才临时关闭（代码始终保留）。 */
export const SETTLEMENT_ENABLED = !['0', 'false', 'off', 'no']
    .includes(readEnv('VITE_SETTLEMENT_ENABLED').toLowerCase())

/** 调试界面（数据源徽标、开发面板等）；默认关闭，仅验收/排障时开启。 */
export const DEBUG_UI_ENABLED = envFlag('VITE_DEBUG_UI')

/** 首版 Python/FastAPI 兼容入口（导入交付包、新建项目、本地演示等）；默认关闭。 */
export const LEGACY_BACKEND_ENABLED = envFlag('VITE_LEGACY_BACKEND_ENABLED')

/**
 * 二期.5 UI 收整：功能开关（默认关闭）。
 *
 * 为什么要集中在这里：
 * - 调试/远程桥只在开发服务器（`import.meta.env.DEV`）可用，交付静态构建不打包；
 * - 沉陷对比入口由 Java 场清单与设备 GPU 能力实时决定，不再用构建期开关；
 * - 建模入口已在 P7a 从交付路由与组件中移除，`VITE_MODELING_ENABLED` 不再生效。
 *
 * 交付版界面只暴露正式能力（Java 版本、工作台、剖面/虚拟孔/测量/书签、
 * 沉陷对比、统计、白底出图）。
 */
import { readEnv } from '@/api/env'

/** 读取布尔型环境变量：1/true/on/yes 视为开启，其余（含未配置）一律关闭。 */
function envFlag(key: string): boolean {
    const value = readEnv(key).toLowerCase()
    return value === '1' || value === 'true' || value === 'on' || value === 'yes'
}

/** 调试界面（数据源徽标、开发面板等）；默认关闭，仅开发/验收/排障时开启。 */
export const DEBUG_UI_ENABLED = envFlag('VITE_DEBUG_UI')

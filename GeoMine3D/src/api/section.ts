import type { SectionResult } from '@/types'

/**
 * 剖面环数据获取。
 *
 * 当前为 B—B′ 论文口径开发夹具（public/fixtures/section-bb-prime.json，由
 * tools/generate_section_fixture.py 从冻结 Python 参照实现 + 12-04 正式包
 * 闭合壳导出）。业主已确认：该夹具保留 12-04 论文数字（8 对象 / 27 环），
 * 不按 14 层细化包重新生成；它是 Java 剖面端点上线前的临时数据源。
 * 后端 (POST /api/v1/projects/{p}/analysis/section) 上线后，换成 workspaceApi
 * 的正式请求即可，DTO 形状不变，消费方（SectionFillManager 与二维剖面图）
 * 无感切换。
 */
const SECTION_FIXTURE_URL = '/fixtures/section-bb-prime.json'

export async function fetchSectionResult(): Promise<SectionResult> {
    const response = await fetch(SECTION_FIXTURE_URL)
    if (!response.ok) {
        throw new Error(`剖面数据加载失败: HTTP ${response.status}`)
    }
    return (await response.json()) as SectionResult
}

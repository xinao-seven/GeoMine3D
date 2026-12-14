<template>
    <div class="workbench-tool-panel" :key="panelKey">
        <template v-if="module === 'model'">
            <InspectorPanel :section-params="false" />
        </template>
        <template v-else-if="module === 'stats'">
            <CapabilityPanel kind="statistics" />
        </template>
        <template v-else>
            <div v-if="task === 'none'" class="tool-empty">
                <span class="te-kicker">ANALYSIS</span>
                <b>未开启分析工具</b>
                <p>在左列选择工具并打开开关后，这里显示该工具的参数；底部只显示对应工具的结果。</p>
            </div>

            <!-- 沉陷面板自身带能力状态与启用开关；未开启时不请求 manifest/data。 -->
            <SettlementPanel v-else-if="task === 'settlement'" />

            <div v-else-if="!tools.isEnabled(taskTool)" class="tool-gate">
                <span class="tg-kicker">ANALYSIS TOOL</span>
                <h3>{{ taskDef?.label }}</h3>
                <p>{{ taskDef?.sub }}</p>
                <el-button type="primary" size="small" :loading="enabling" @click="enableTool">
                    开启{{ taskDef?.label }}
                </el-button>
                <small>开启后才会初始化资源并发起分析请求；关闭时释放该工具状态。</small>
            </div>

            <template v-else>
                <InspectorPanel v-if="task === 'section'" :section-params="true" />
                <VirtualSamplePanel v-else-if="task === 'virtual'" />
                <ClipPanel v-else-if="task === 'clip'" />
                <MeasurePanel v-else-if="task === 'records'" />
                <InspectorPanel v-else :section-params="true" />
            </template>
        </template>
    </div>
</template>

<script setup lang="ts">
/**
 * 右侧上下文面板（V2）：按「模块 + 分析任务」切换。
 *
 * P5-1 起分析工具默认关闭：未开启时显示开启闸门，只有显式开启后才挂载
 * 工具面板（沉陷面板例外，它需要展示能力状态，但启用前不会读取场数据）。
 */
import { computed, ref } from 'vue'
import { storeToRefs } from 'pinia'
import InspectorPanel from '@/components/workspace/InspectorPanel.vue'
import ClipPanel from '@/components/workspace/ClipPanel.vue'
import MeasurePanel from '@/components/workspace/MeasurePanel.vue'
import VirtualSamplePanel from '@/components/workspace/VirtualSamplePanel.vue'
import SettlementPanel from '@/components/workspace/SettlementPanel.vue'
import CapabilityPanel from '@/components/workspace/CapabilityPanel.vue'
import { useWorkspaceStore, type WorkspaceModule } from '@/stores/workspaceStore'
import { useAnalysisToolStore, type AnalysisToolId } from '@/stores/analysisToolStore'

const props = defineProps<{ module: WorkspaceModule }>()
const workspace = useWorkspaceStore()
const tools = useAnalysisToolStore()
const { activeDock } = storeToRefs(workspace)
const task = computed(() => activeDock.value)
const panelKey = computed(() => `${props.module}:${task.value}`)
const enabling = ref(false)

const TASK_DEFS: Record<string, { label: string; sub: string }> = {
    section: { label: '勘探线剖面', sub: '二维环图与三维填充面共用同一份 Java 环数据' },
    virtual: { label: '虚拟钻孔', sub: '按当前剖面线中点做 IDW 取样' },
    clip: { label: '实时三轴剖切', sub: 'X / Y / Z 单活动平面，与勘探线剖面互斥' },
    records: { label: '测距', sub: '两点拾取工程坐标与距离，记录保留到切项目/版本' },
    settlement: { label: '沉陷对比', sub: '0 / 3 / 6 / 12 月模拟位移场' },
}
const taskDef = computed(() => TASK_DEFS[String(task.value)] ?? null)
const taskTool = computed<AnalysisToolId>(() => {
    const value = String(task.value)
    return value === 'records' ? 'records' : (value as AnalysisToolId)
})

async function enableTool() {
    if (!taskDef.value) return
    enabling.value = true
    try {
        await tools.enable(taskTool.value)
    } finally {
        enabling.value = false
    }
}
</script>

<style scoped>
.workbench-tool-panel { height: 100%; min-height: 0; overflow: hidden; }
.tool-empty, .tool-gate {
    height: 100%; display: flex; flex-direction: column; justify-content: center; gap: 9px;
    padding: 26px 22px; background: #0d1726; color: #a9bed4;
}
.te-kicker, .tg-kicker { font: 9px Bahnschrift, sans-serif; letter-spacing: .16em; color: #57def4; }
.tool-empty b, .tool-gate h3 { color: #e8f0fa; font-size: 15px; font-weight: 600; }
.tool-gate p, .tool-empty p { color: #7c93ab; font-size: 10px; line-height: 1.7; }
.tool-gate small { color: #6f8aa6; font-size: 9px; line-height: 1.6; }
.tool-gate :deep(.el-button) { align-self: flex-start; }
</style>

<template>
    <div class="workbench-tool-panel" :key="panelKey">
        <template v-if="module === 'model'">
            <InspectorPanel :section-params="false" />
        </template>
        <template v-else-if="module === 'stats'">
            <CapabilityPanel kind="statistics" />
        </template>
        <template v-else>
            <InspectorPanel v-if="task === 'section'" :section-params="true" />
            <VirtualSamplePanel v-else-if="task === 'virtual'" />
            <ClipPanel v-else-if="task === 'clip'" />
            <MeasurePanel v-else-if="task === 'records'" />
            <SettlementPanel v-else-if="task === 'settlement'" />
            <InspectorPanel v-else :section-params="true" />
        </template>
    </div>
</template>

<script setup lang="ts">
/**
 * 右侧上下文面板（V2）：按「模块 + 分析任务」切换。
 * 模型模块复用属性检查器（不含勘探线参数）；分析任务各有独立参数面板。
 */
import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import InspectorPanel from '@/components/workspace/InspectorPanel.vue'
import ClipPanel from '@/components/workspace/ClipPanel.vue'
import MeasurePanel from '@/components/workspace/MeasurePanel.vue'
import VirtualSamplePanel from '@/components/workspace/VirtualSamplePanel.vue'
import SettlementPanel from '@/components/workspace/SettlementPanel.vue'
import CapabilityPanel from '@/components/workspace/CapabilityPanel.vue'
import { useWorkspaceStore, type WorkspaceModule } from '@/stores/workspaceStore'

const props = defineProps<{ module: WorkspaceModule }>()
const workspace = useWorkspaceStore()
const { activeDock } = storeToRefs(workspace)
const task = computed(() => activeDock.value)
const panelKey = computed(() => `${props.module}:${task.value}`)
</script>

<style scoped>
.workbench-tool-panel { height: 100%; min-height: 0; overflow: hidden; }
</style>

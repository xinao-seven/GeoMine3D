<template>
    <section class="capability-panel">
        <header class="cp-head">
            <span class="cp-kicker">{{ kicker }}</span>
            <h2>{{ title }}</h2>
        </header>
        <div class="cp-body">
            <div class="cp-state" :class="stateTone">
                <span class="dot"></span>
                <b>{{ stateLabel }}</b>
                <small>{{ milestone }}</small>
            </div>
            <p class="cp-desc">{{ description }}</p>

            <div class="cp-list">
                <div v-for="row in rows" :key="row.label" class="cp-row">
                    <span>{{ row.label }}</span>
                    <b :class="{ muted: row.muted }">{{ row.value }}</b>
                </div>
            </div>

            <p class="cp-note">
                入口按真实能力状态显示：未接通的模块不展示占位数字，也不发旧 Python 请求。
            </p>
        </div>
    </section>
</template>

<script setup lang="ts">
/**
 * 能力状态面板（V2 · P2）。
 *
 * 统计（P6）与沉陷（P4）在本里程碑尚未接通。这里只显示当前真实可用的
 * Java 上下文与已加载对象，不编造 KPI、图表或沉陷数值。
 */
import { computed } from 'vue'
import { storeToRefs } from 'pinia'
import { useWorkContextStore } from '@/stores/workContextStore'
import { useSceneStore } from '@/stores'
import { useSectionStore } from '@/stores/sectionStore'

const props = defineProps<{ kind: 'statistics' | 'settlement' }>()
const context = useWorkContextStore()
const sectionStore = useSectionStore()
const { stratumLayers } = storeToRefs(useSceneStore())

const kicker = computed(() => (props.kind === 'statistics' ? 'MODULE / STATISTICS' : 'ANALYSIS / SETTLEMENT'))
const title = computed(() => (props.kind === 'statistics' ? '版本统计' : '沉陷对比'))
const milestone = computed(() => (props.kind === 'statistics' ? 'P6 接通' : 'P4 接通'))
const stateLabel = computed(() => (props.kind === 'statistics' ? '统计能力未接通' : '沉陷场能力未接通'))
const stateTone = computed(() => 'pending')
const description = computed(() => props.kind === 'statistics'
    ? 'KPI 聚合、厚度/高程直方图与同版本快照统计将在 P6 实现；当前不显示任何占位数字。'
    : '正式版沉陷场、阶段切换与沿剖线曲线将在 P4 实现；当前不加载模拟场，也不显示模拟数值。')

interface CapabilityRow { label: string; value: string; muted?: boolean }

const rows = computed<CapabilityRow[]>(() => {
    const base: CapabilityRow[] = [
        { label: '项目', value: context.project?.name || `project ${context.projectId || '—'}` },
        { label: '版本', value: context.versionSummary || '未解析' },
        { label: '已加载地层', value: `${stratumLayers.value.length} 个` },
    ]
    if (props.kind === 'statistics') {
        return [
            ...base,
            { label: '剖面走廊快照', value: sectionStore.corridor
                ? `${sectionStore.corridor.holeCount} 孔 / ${sectionStore.corridor.segmentCount} 段`
                : '尚未计算', muted: !sectionStore.corridor },
            { label: 'KPI / 直方图', value: '待 P6', muted: true },
        ]
    }
    return [
        ...base,
        { label: '沉陷场清单', value: '待 P4', muted: true },
        { label: '模拟数据标注', value: '启用时强制显示', muted: true },
    ]
})
</script>

<style scoped>
.capability-panel { height: 100%; display: flex; flex-direction: column; background: #0d1726; color: #e8f0fa; }
.cp-head { padding: 14px 14px 10px; border-bottom: 1px solid #1e3149; }
.cp-kicker { font: 9px Bahnschrift, sans-serif; letter-spacing: .16em; color: #57def4; }
.cp-head h2 { margin-top: 3px; font-size: 15px; font-weight: 600; }
.cp-body { flex: 1; min-height: 0; overflow: auto; padding: 14px; }
.cp-state { display: flex; align-items: center; gap: 8px; padding: 10px 11px; border: 1px solid #304760; background: #111d2e; }
.cp-state .dot { width: 7px; height: 7px; border-radius: 50%; background: #f4c46b; box-shadow: 0 0 8px rgba(244, 196, 107, .6); }
.cp-state b { font-size: 12px; font-weight: 600; }
.cp-state small { margin-left: auto; color: #f4c46b; font-size: 9px; }
.cp-desc { margin: 12px 0; color: #8fa6bd; font-size: 11px; line-height: 1.7; }
.cp-list { border-top: 1px solid #1e3149; }
.cp-row { display: flex; justify-content: space-between; gap: 12px; padding: 8px 2px; border-bottom: 1px dashed #1e3149; font-size: 10.5px; }
.cp-row span { color: #7c93ab; }
.cp-row b { color: #cfe0ef; font-weight: 500; text-align: right; }
.cp-row b.muted { color: #6f8aa6; }
.cp-note { margin-top: 14px; padding: 9px 10px; border-left: 2px solid #304760; color: #6f8aa6; font-size: 9.5px; line-height: 1.6; }
</style>

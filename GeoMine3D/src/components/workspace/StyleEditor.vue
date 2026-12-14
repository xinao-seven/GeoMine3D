<template>
    <section class="style-editor" :data-target="tree.target">
        <el-select size="small" :model-value="tree.target" @change="target" aria-label="编辑类别或对象" filterable>
            <el-option-group v-for="(label,k) in kindLabels" :key="k" :label="label">
                <el-option :value="k" :label="label + ' · 类别默认'" />
                <el-option v-for="row in tree.rows[k]" :key="row.key" :value="row.key" :label="row.code + ' · ' + row.name" />
                <el-option v-if="k === 'stratum' && tree.combined" :value="tree.combined.key" label="合并地层 · 八对象表面" />
            </el-option-group>
        </el-select>
        <label v-if="tree.active?.model?.javaAsset">几何轨
            <el-radio-group size="small" :model-value="tree.variants[tree.target] ?? 'render'"
                @change="(v: string | number | boolean) => tree.load(tree.active!, v as 'render' | 'shell')">
                <el-radio-button value="render">渲染</el-radio-button>
                <el-radio-button value="shell">闭合壳</el-radio-button>
            </el-radio-group>
        </label>
        <label>表示方式
            <el-select class="mode" size="small" :model-value="style.mode" @change="mode">
                <el-option v-for="item in modes" :key="item" :value="item" :label="item" />
            </el-select>
        </label>
        <label>不透明度
            <el-slider :model-value="Math.round(style.opacity * 100)" :show-tooltip="false"
                @input="(v: number | number[]) => patch({opacity: Number(v) / 100})" />
            <b>{{ Math.round(style.opacity * 100) }}%</b>
        </label>
        <div class="pairs">
            <label>表面颜色<el-color-picker size="small" :model-value="style.color || tree.active?.model?.metadata?.color_hex"
                @change="(v: string | null) => patch({color: v || undefined})" /></label>
            <label>边缘颜色<el-color-picker size="small" :model-value="style.edgeColor"
                @change="(v: string | null) => patch({edgeColor: v || undefined})" /></label>
            <label v-for="(label,key) in switches" :key="key">{{ label }}
                <el-switch size="small" :data-field="key" :model-value="style[key]"
                    @change="(v: string | number | boolean) => toggle(key,Boolean(v))" />
            </label>
        </div>
        <label v-for="field in numeric" :key="field.key">{{ field.label }}
            <el-input-number size="small" :min="field.min" :max="field.max" :model-value="style[field.key]"
                @change="(v: number | undefined) => v != null && patch({[field.key]:v})" />
        </label>
        <small v-if="tree.active">实际{{ effective.visible ? '显示' : '隐藏' }} · 不透明度 {{ Math.round(effective.opacity*100) }}%（类别 × 对象）</small>
        <small v-else>未覆盖的对象属性随类别变化</small>
        <footer>
            <el-button size="small" link @click="store.changeStyle(tree.kind, tree.active?.key)">重置{{ tree.active ? '对象' : '类别' }}</el-button>
            <template v-if="!dialog">
                <el-button size="small" link :disabled="store.loading" @click="store.reload">重新加载</el-button>
                <el-button size="small" type="primary" :loading="store.saving" :disabled="!store.hasUnsavedChanges"
                    @click="store.save()">保存设置</el-button>
            </template>
        </footer>
        <small v-if="store.error && !dialog" class="error">{{ store.error }}</small>
    </section>
</template>
<script setup lang="ts">
import { computed } from 'vue'
import { kindLabels, modes, resolveStyle, type Kind, type VisualStyle } from '@/api/visualPreferences'
import { useResourceStore } from '@/stores/resourceStore'
import { useVisualPreferencesStore } from '@/stores/visualPreferencesStore'
defineProps<{ dialog?: boolean }>()
const tree = useResourceStore()
const store = useVisualPreferencesStore()
const config = computed(() => store.preferences.representation)
const switches = { visible: '显示', clip: '参与剖切', wireframe: '三角线框', edges: '边缘' }
const numeric = [
    { key: 'lineWidth', label: '边线宽度 / px', min: 1, max: 10 },
    { key: 'pointSize', label: '点大小 / px', min: 1, max: 30 },
    { key: 'featureAngle', label: '特征角 / °', min: 0, max: 180 },
] as const
const effective = computed(() => resolveStyle(config.value, tree.kind, tree.active?.key))
const style = computed(() => {
    if (!tree.active) return effective.value
    const own = config.value.objects?.[tree.target]
    return { ...effective.value, visible: own?.visible ?? true, opacity: own?.opacity ?? 1 }
})
function target(id: string) {
    const row = tree.combined?.key === id ? tree.combined : Object.values(tree.rows).flat().find(row => row.key === id)
    tree.select(row, row?.kind ?? id as Kind)
}
function patch(change: Partial<VisualStyle>) { store.changeStyle(tree.kind, tree.active?.key, change) }
function mode(value: VisualStyle['mode']) {
    patch({ mode: value, wireframe: value === 'Wireframe', edges: value === 'Surface With Edges' || value === 'Feature Edges' })
}
function toggle(key: keyof typeof switches, value: boolean) {
    if (key === 'edges' || key === 'wireframe') {
        patch({ mode: 'Surface', wireframe: style.value.wireframe, edges: style.value.edges, [key]: value })
    } else patch({ [key]: value })
}
</script>
<style scoped>
.style-editor {
    padding:12px 14px; font-size:12px; color:#afc6df; border-top:1px solid #223953;
    --el-fill-color-blank:#091523; --el-border-color:#2b425d; --el-text-color-regular:#e0edff;
    --el-text-color-placeholder:#90acc8; --el-fill-color-light:#19324a; --el-color-primary:#20b5cd;
}
.style-editor label,footer { display:flex; align-items:center; justify-content:space-between; min-height:34px; gap:8px }
.style-editor > .el-select { margin-bottom:6px; width:100% }
.mode { width:172px }
.el-slider { flex:1; margin:0 8px; --el-slider-button-size:12px; --el-slider-runway-bg-color:#213957 }
.pairs { display:grid; grid-template-columns:1fr 1fr; gap:0 22px }
small { display:block; color:#85a3bf; margin:7px 0 }
.error { color:#ffac87 }
b { color:#57def4; font:12px Bahnschrift; width:35px; text-align:right }
footer { border-top:1px solid #243751; padding-top:6px }
footer .el-button { margin:0 }
</style>

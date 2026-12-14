<template>
    <div class="resource-explorer">
        <div class="quick">
            <el-button type="primary" size="small" :disabled="!tree.quick.length" data-quick @click="run">
                一键加载 · {{ tree.quick.length }} 组
            </el-button>
            <el-popover trigger="click" placement="bottom-start" width="210" effect="dark">
                <template #reference><el-button size="small" text title="配置组合">配置</el-button></template>
                <QuickLoadOptions />
            </el-popover>
            <el-button text size="small" :disabled="!tree.combined" @click="tree.group('combined')" data-combine
                title="切换到同版 8 个地层表面的合并浏览模型">合并地层</el-button>
        </div>
        <div class="groups">
            <section v-for="(label, kind) in kindLabels" :key="kind" :data-kind="kind">
                <header :class="{ active: tree.target === kind }">
                    <el-button text size="small" :aria-label="'展开' + label" @click="toggle(kind)">
                        <el-icon><ArrowDown v-if="expanded[kind]" /><ArrowRight v-else /></el-icon>
                    </el-button>
                    <el-button text size="small" class="category" @click="tree.select(undefined, kind)">
                        {{ label }} <small>{{ count(kind) }}</small>
                    </el-button>
                    <el-button text size="small" data-eye :title="label + '显隐'" @click="visibility(kind)">
                        <el-icon><View v-if="visible(kind)" /><Hide v-else /></el-icon>
                    </el-button>
                    <el-button text size="small" title="加载整组" data-load @click="batch(kind)">加载</el-button>
                    <el-button text size="small" :icon="Refresh" title="重载整组" data-reload @click="batch(kind, 'reload')" />
                    <el-button text size="small" :icon="Remove" title="卸载整组" data-unload @click="tree.group(kind,'unload')" />
                </header>
                <div v-show="expanded[kind]">
                    <p v-if="tree.busy[kind]">读取目录…</p>
                    <p v-else-if="tree.errors[kind]" class="error">{{ tree.errors[kind] }}
                        <el-button link size="small" @click="tree.ensure(kind)">重试</el-button>
                    </p>
                    <p v-else-if="tree.rows[kind]?.length === 0">当前版本缺数据</p>
                    <p v-else-if="kind === 'borehole' && holes.sourceVersion" data-hole-source>
                        展示快照 · 版本 ID {{ holes.sourceVersion }} · {{ segmentCount }} 层段<br>
                        剖面/虚拟孔分析使用当前展示的 {{ holes.list.length }} 孔全量实测层段
                    </p>
                    <div v-for="row in items(kind)" :key="row.key" class="resource-row"
                        :class="{ active: tree.target === row.key, 'is-loaded': tree.status(row).loaded }" :data-key="row.key">
                        <button class="icon" data-eye :title="row.name + '显隐'" @click="visibility(kind,row)">
                            {{ visible(kind,row) ? '◉' : '○' }}
                        </button>
                        <button class="name" :title="row.code + ' · ' + row.name" @click="tree.select(row)">
                            <i :style="{background: color(row)}" />
                            <span>{{ row.code === '@combined' ? row.name : row.code }}</span>
                            <small v-if="row.name !== row.code && row.code !== '@combined'">{{ row.name }}</small>
                        </button>
                        <button class="action" data-load :class="{error: tree.status(row).error}"
                            :title="tree.status(row).error || '加载' + row.name" :disabled="row.missing" @click="tree.load(row)">
                            {{ statusLabel(row) }}
                        </button>
                        <button class="icon" data-reload title="重载" :disabled="row.missing"
                            @click="tree.unload(row); tree.load(row)">↻</button>
                        <button class="icon" data-unload title="卸载" @click="tree.unload(row)">×</button>
                    </div>
                </div>
            </section>
        </div>
        <label class="quick">远景减面 · LOD <el-switch size="small" v-model="scene.lodEnabled" /></label>
    </div>
</template>

<script setup lang="ts">
import { computed, reactive, watch } from 'vue'
import { ArrowDown, ArrowRight, Refresh, Remove, View, Hide } from '@element-plus/icons-vue'
import { kindLabels, resolveStyle, type Kind } from '@/api/visualPreferences'
import { useBoreholeStore } from '@/stores/boreholeStore'
import { useSceneStore } from '@/stores/sceneStore'
import { useResourceStore, type Resource } from '@/stores/resourceStore'
import { useVisualPreferencesStore } from '@/stores/visualPreferencesStore'
import QuickLoadOptions from './QuickLoadOptions.vue'

const scene = useSceneStore()
const holes = useBoreholeStore()
const segmentCount = computed(() => holes.list.reduce((sum, hole) => sum + hole.layerCount, 0))
const tree = useResourceStore()
const store = useVisualPreferencesStore()
const expanded = reactive({ stratum: true, borehole: false, roadway: false, workingFace: false })
watch(() => tree.target, () => { if (tree.active) expanded[tree.kind] = true }, { immediate: true })
function items(kind: Kind) {
    const list = tree.rows[kind] ?? []
    const group = tree.combined
    if (kind === 'stratum' && group) {
        const s = tree.status(group)
        if (s.loaded || s.queued || s.loading || s.error) return [group, ...list]
    }
    return list
}
function count(kind: Kind) {
    const list = tree.rows[kind]
    return list ? list.filter(r => tree.status(r).loaded).length + '/' + list.length : '按需'
}
function toggle(kind: Kind) {
    expanded[kind] = !expanded[kind]
    if (expanded[kind]) void tree.ensure(kind)
}
function batch(kind: Kind, action: 'load' | 'reload' = 'load') {
    expanded[kind] = true
    void tree.group(kind, action)
}
function run() {
    for (const k of tree.quick) {
        expanded[k === 'combined' ? 'stratum' : k] = true
        void tree.group(k)
    }
}
function color(row: Resource) {
    return resolveStyle(store.preferences.representation, row.kind, row.key).color ??
        row.model?.metadata?.color_hex ?? row.hole?.layers?.[0]?.color ?? '#648ca6'
}
function visible(kind: Kind, row?: Resource) {
    const config = store.preferences.representation
    return (row ? config.objects?.[row.key] : config.categories?.[kind])?.visible !== false
}
function visibility(kind: Kind, row?: Resource) {
    store.changeStyle(kind, row?.key, { visible: !visible(kind, row) })
}
function statusLabel(row: Resource) {
    const s = tree.status(row)
    return row.missing ? '缺数据' : s.queued ? '排队' : s.loading ? '加载中' : s.error ? '失败·重试' : s.loaded ? '已载' : '加载'
}
</script>

<style scoped>
.resource-explorer { display:flex; flex-direction:column; color:#bbd0e8; --el-text-color-regular:#acc2dc; --el-fill-color-light:#1c344c; --el-color-primary:#41cce5; }
.groups { overflow:auto; flex:1; min-height:0; scrollbar-width:thin; scrollbar-color:#284360 transparent }
.quick,header,.resource-row { display:flex; align-items:center; padding:0 6px; gap:2px; }
.quick { font-size:11px; padding:9px 6px; justify-content:space-between }
.quick .el-button--primary { background:#136d87; border-color:#288ba0; color:#dbfcff }
header { height:39px; background:#132238; border-block:1px solid #203550 }
.el-button + .el-button { margin-left:0 }
.el-button.is-text { padding:3px; font-size:11px; min-width:18px; color:inherit }
.el-icon { font-size:14px }
.category { flex:1; justify-content:flex-start; font-weight:600; font-size:13px!important }
small { font-size:10px; margin-left:5px; color:#829fbc; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.resource-row { min-height:35px; padding-left:9px; border-bottom:1px solid #192b42 }
.name { display:flex; align-items:center; flex:1; min-width:0; padding:4px 2px; border:0; background:none; color:#dce9f8; font:12px Bahnschrift,sans-serif; cursor:pointer }
.name span { overflow:hidden; text-overflow:ellipsis; white-space:nowrap; flex-shrink:0; max-width:90% }
.name i { width:8px; height:8px; flex:none; margin-right:6px; border-radius:2px; border:1px solid #ffffff45 }
.resource-row .icon { flex:none; width:18px; padding:0; border:0; background:none; color:#9fb7d4; font-size:12px; line-height:1; cursor:pointer }
.resource-row .icon:hover { color:#6fe6f5 }
.resource-row .icon:disabled { opacity:.35; cursor:default }
.resource-row .action { flex:none; min-width:30px; padding:2px 3px; border:0; background:none; color:#9fb7d4; font-size:11px; cursor:pointer }
.resource-row .action:hover { color:#6fe6f5 }
.resource-row .action:disabled { opacity:.35; cursor:default }
.active { box-shadow:inset 2px 0 #55daed; background:#153147; color:#84efff }
.is-loaded [data-load],header [data-load] { color:#5ad5de }
.error { color:#ffab8c!important }
p { margin:8px 14px; font-size:11px; color:#91a7c2; overflow-wrap:anywhere }
</style>

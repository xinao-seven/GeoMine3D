<template>
    <div class="choices">
        <el-checkbox v-for="(label,k) in labels" :key="k" :model-value="tree.quick.includes(k)"
            @change="toggle(k)">{{ label }}</el-checkbox>
        <small>地层两种模式互斥。保存设置后保留组合，首屏仍加载分层。</small>
    </div>
</template>
<script setup lang="ts">
import { kindLabels, type QuickKind } from '@/api/visualPreferences'
import { useResourceStore } from '@/stores/resourceStore'
import { useVisualPreferencesStore } from '@/stores/visualPreferencesStore'
const tree = useResourceStore()
const store = useVisualPreferencesStore()
const labels = { ...kindLabels, combined: '合并地层' }
function toggle(kind: QuickKind) {
    const quickLoad = tree.quick.filter(k => k !== kind && !(kind === 'combined' && k === 'stratum')
        && !(kind === 'stratum' && k === 'combined'))
    if (!tree.quick.includes(kind)) quickLoad.push(kind)
    store.setRepresentation({ ...store.preferences.representation, quickLoad })
}
</script>
<style scoped>
.choices { display:flex; flex-wrap:wrap; --el-text-color-regular:#bbd0e8; --el-color-primary:#49d4e9 }
small { width:100%; color:#91aac2; font-size:11px; line-height:1.6 }
</style>

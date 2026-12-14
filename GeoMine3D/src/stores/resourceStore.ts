import { computed, reactive, ref } from 'vue'
import { defineStore } from 'pinia'
import { getWorkContext } from '@/api/workContext'
import { listAuxiliary, listJavaAssets, javaAssetFileUrl, type JavaAssetView } from '@/api/javaAssets'
import { kindLabels, type Kind, type QuickKind } from '@/api/visualPreferences'
import type { JavaVersionInfo } from '@/api/javaClient'
import type { ModelItem, BoreholeItem, ModelType } from '@/types'
import { useSceneStore } from './sceneStore'
import { useBoreholeStore } from './boreholeStore'
import { useVisualPreferencesStore } from './visualPreferencesStore'

export interface Resource {
    kind: Kind
    code: string
    key: string
    id: string
    type: ModelType
    name: string
    model?: ModelItem
    hole?: BoreholeItem
    missing?: boolean
}

function stratum(asset: JavaAssetView, version: JavaVersionInfo): Resource {
    const { id, name, code } = asset
    return {
        id, name, code, key: 'stratum:' + code, kind: 'stratum', type: 'stratum',
        model: {
            id, name, type: 'stratum', version: 'current', format: 'glb',
            description: '版本地层表面', fileName: code + '.glb', fileUrl: javaAssetFileUrl(id, version.id),
            metadata: {
                code, layer_index: asset.layerIndex, color_hex: asset.colorHex, local_coordinates: true,
                vertical_scale: version.displayZScale, source_file: code + '.glb', kind: asset.kind,
                shared_geometry: asset.sharedGeometry, java_asset: true, origin_m: version.originM,
            },
            javaAsset: { assetId: id, versionId: version.id, variant: 'render' },
        },
    }
}

/** 目录独立于左栏组件生存，切模块不重发索引，切版本统一取消。 */
export const useResourceStore = defineStore('resources', () => {
    const scene = useSceneStore()
    const styles = useVisualPreferencesStore()
    const holes = useBoreholeStore()
    const rows = reactive<Partial<Record<Kind, Resource[]>>>({})
    const errors = reactive<Partial<Record<Kind, string>>>({})
    const busy = reactive<Partial<Record<Kind, boolean>>>({})
    const target = ref('stratum')
    const variants = reactive<Record<string, 'render' | 'shell'>>({})
    const active = computed(() => target.value === combined.value?.key ? combined.value : Object.values(rows).flat().find(r => r.key === target.value))
    const kind = computed(() => active.value?.kind ?? target.value.split(':')[0] as Kind)
    const quick = computed<QuickKind[]>(() => styles.preferences.representation.quickLoad ?? ['stratum'])
    let scope = new AbortController()
    const pending = new Map<Kind, Promise<void>>()
    // 卸载时撤回尚在等待目录的组操作；目录本身仍可供树展示。
    const intent = new Map<Kind, number>()

    function reset() {
        scope.abort()
        scope = new AbortController()
        pending.clear()
        intent.clear()
        for (const map of [rows, errors, busy, variants]) {
            for (const key of Object.keys(map)) Reflect.deleteProperty(map, key)
        }
        holes.list = []
        holes.sourceVersion = undefined
        holes.currentDetail = null
        target.value = 'stratum'
    }

    async function read(kind: Kind, signal: AbortSignal) {
        const versionId = getWorkContext().versionId!
        if (kind === 'stratum') {
            const { version, assets } = await listJavaAssets(signal)
            signal.throwIfAborted()
            const list = assets.sort((a,b) => a.layerIndex - b.layerIndex).map(a => stratum(a, version))
            rows.stratum = list
        } else if (kind === 'borehole') {
            const snapshot = await holes.snapshot(versionId, signal)
            signal.throwIfAborted()
            rows.borehole = snapshot.map(hole => ({ kind, type: 'borehole', id: hole.id,
                name: hole.name, key: hole.id, code: hole.code, hole,
                missing: !hole.layers.some(layer => layer.thickness > 0) }))
        } else {
            const list = await listAuxiliary(versionId, signal)
            signal.throwIfAborted()
            for (const group of ['roadway', 'workingFace'] as const) {
                const type = group === 'workingFace' ? 'workingface' : group
                rows[group] = list.filter(item => item.kind === group).map(item => {
                    const id = group + ':' + item.code
                    const name = kindLabels[group]
                    return { id, key: id, name, kind: group, type, code: item.code,
                        missing: !item.shiftApplied || item.modelVersionId !== versionId,
                        model: { id, type, name, version: versionId, format: 'glb', description: item.code,
                            fileName: item.code + '.glb', fileUrl: '',
                            metadata: { auxiliaryId: item.id, code: item.code, shiftM: item.shiftM, extraShiftM: 0 } } }
                })
            }
        }
    }

    function ensure(kind: Kind) {
        if (rows[kind]?.length) return Promise.resolve()
        const key = kind === 'workingFace' ? 'roadway' : kind
        const existing = pending.get(key)
        if (existing) return existing
        const { signal } = scope
        const affected: Kind[] = key === 'roadway' ? ['roadway', 'workingFace'] : [key]
        for (const k of affected) { busy[k] = true; delete errors[k] }
        const task = read(kind, signal).catch(e => {
            if (!signal.aborted) for (const k of affected) errors[k] = e.message || String(e)
        }).finally(() => {
            if (!signal.aborted) {
                pending.delete(key)
                for (const k of affected) busy[k] = false
            }
        })
        pending.set(key, task)
        return task
    }

    // Java 未发布单独合并文件。只允许本版八个正式对象按目录组合，保持每个节点矩阵。
    const combined = computed<Resource | undefined>(() => {
        const list = rows.stratum
        if (!list || list.length !== 8) return
        const id = 'stratum:@combined'
        const name = '合并地层'
        return { kind: 'stratum', type: 'stratum', id, key: id, code: '@combined', name,
            model: { id, name, type: 'stratum', version: 'current', format: 'glb', description: '八对象表面',
                fileName: '', fileUrl: '', metadata: { combined: true, code: 'COMBINED', parts: list.map(r => r.model) } } }
    })
    function status(row: Resource) { return scene.getModelLoadStatus(row.type, row.id) }
    function unload(row: Resource) {
        const s = status(row)
        if (s.loaded || s.loading || s.queued || s.error) scene.requestUnloadModel(row)
    }
    function load(row: Resource, variant = variants[row.key] ?? 'render') {
        if (row.missing) return
        if (row.kind === 'stratum') {
            if (row.key === combined.value?.key) rows.stratum?.forEach(unload)
            else if (combined.value) unload(combined.value)
        }
        if (variants[row.key] && variants[row.key] !== variant) unload(row)
        variants[row.key] = variant
        const { id, name } = row
        if (row.hole) scene.requestLoadModel({ type: 'borehole', id, name, hole: row.hole })
        else if (row.model && row.type !== 'borehole') {
            const source = row.model
            const model = source.javaAsset ? { ...source, javaAsset: { ...source.javaAsset, variant },
                metadata: { ...source.metadata, geometry_variant: variant } } : source
            scene.requestLoadModel({ type: row.type, id, name, model })
        }
    }
    async function group(k: QuickKind, action: 'load' | 'reload' | 'unload' = 'load') {
        const { signal } = scope
        const kind = k === 'combined' ? 'stratum' : k
        const ticket = (intent.get(kind) ?? 0) + 1
        intent.set(kind, ticket)
        if (action !== 'unload') await ensure(kind)
        if (signal.aborted || intent.get(kind) !== ticket) return
        if (kind === 'stratum' && action === 'unload' && combined.value) unload(combined.value)
        // 182 孔整组加载走批量通道：一次排队、分帧构建、末尾统一同步样式/拾取。
        if (kind === 'borehole' && action !== 'unload') {
            if (action === 'reload') (rows.borehole ?? []).forEach(row => unload(row))
            const payloads = (rows.borehole ?? [])
                .filter(row => !row.missing && row.hole)
                .map(row => ({ type: 'borehole' as const, id: row.id, name: row.name, hole: row.hole! }))
            scene.requestLoadModels(payloads)
            return
        }
        const list = k === 'combined' ? (combined.value ? [combined.value] : []) : rows[kind] ?? []
        for (const row of list) {
            if (action !== 'load') unload(row)
            if (action !== 'unload') load(row)
        }
    }
    function select(row?: Resource, category: Kind = 'stratum') {
        target.value = row?.key ?? category
        scene.selectObject(row ? { id: row.id, name: row.name, type: row.type,
            data: row.hole ? { ...row.hole } : { code: row.code, variant: variants[row.key] || 'render' } } : null)
    }
    return { rows, busy, errors, active, kind, target, variants, combined, quick, reset, ensure, select, load, unload, status, group }
})

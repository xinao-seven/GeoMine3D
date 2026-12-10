<template>
    <section class="parameter-panel" data-testid="parameter-panel">
        <header class="pp-head">
            <div>
                <b>引擎参数</b>
                <span>M02 params.json · 4 个几何参数 + 外部修正</span>
            </div>
            <div class="pp-badge" :class="thesis ? 'is-thesis' : 'is-custom'" data-testid="thesis-profile">
                <i aria-hidden="true"></i>
                <span>{{ thesis ? '论文口径' : '非论文口径' }}</span>
            </div>
        </header>

        <p class="pp-note" :class="{ 'is-custom': !thesis }">
            {{ thesis
                ? '当前参数与论文 12-04 交付默认值一致（200 / 200 / 0.15 / 20 / on），可用于论文口径复现。'
                : `参数已偏离默认口径：${deviations.join('、') || '外部修正'}。产物会按非论文口径登记。` }}
        </p>

        <div class="pp-grid">
            <label v-for="field in numberFields" :key="field.key" class="pp-field"
                :class="{ 'is-invalid': errorOf(field.key) }">
                <span class="pp-label">
                    {{ field.label }}
                    <em>{{ field.unit }}</em>
                </span>
                <input type="number" :value="modelValue[field.key]" :min="field.min" :max="field.max"
                    :step="field.step" :disabled="disabled" :data-testid="`param-${field.key}`"
                    @input="onNumber(field.key, $event)" />
                <small>{{ field.min }}–{{ field.max }} · 默认 {{ field.default }}</small>
                <em v-if="errorOf(field.key)" class="pp-error">{{ errorOf(field.key) }}</em>
            </label>

            <label class="pp-field pp-switch">
                <span class="pp-label">外部修正 <em>on/off</em></span>
                <span class="switch-row">
                    <input type="checkbox" :checked="modelValue.externalCorrections === 'on'" :disabled="disabled"
                        data-testid="param-externalCorrections"
                        @change="onCorrections(($event.target as HTMLInputElement).checked)" />
                    <span>{{ modelValue.externalCorrections === 'on' ? '启用（可上传支持表）' : '关闭（使用引擎内置资产）' }}</span>
                </span>
                <small>默认 on；关闭后外部支持表不会上传</small>
            </label>
        </div>

        <div class="pp-foot">
            <button type="button" class="pp-reset" :disabled="disabled || thesis" @click="resetDefaults">
                恢复论文默认参数
            </button>
            <span v-if="errors.length" class="pp-error-summary">{{ errors.length }} 个参数不合法</span>
            <span v-else class="pp-ok">参数范围校验通过</span>
        </div>
    </section>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import type { ModelingParameters } from '@/types/modeling'
import { MODELING_DEFAULT_PARAMETERS, MODELING_PARAMETER_RANGES } from '@/types/modeling'
import { deviatedFields, isThesisProfile, validateModelingParameters } from '@/utils/modelingParameters'

/**
 * 参数面板：4 个几何参数 + 外部修正开关。
 * “论文口径/非论文口径”在参数偏离默认值时即时切换，不等到提交后才提示。
 */
const props = withDefaults(defineProps<{
    modelValue: ModelingParameters
    disabled?: boolean
}>(), {
    disabled: false,
})

const emit = defineEmits<{ 'update:modelValue': [value: ModelingParameters] }>()

const numberFields = [
    { key: 'gridSpacing' as const, ...MODELING_PARAMETER_RANGES.gridSpacing, default: MODELING_DEFAULT_PARAMETERS.gridSpacing },
    { key: 'margin' as const, ...MODELING_PARAMETER_RANGES.margin, default: MODELING_DEFAULT_PARAMETERS.margin },
    { key: 'pinchThreshold' as const, ...MODELING_PARAMETER_RANGES.pinchThreshold, default: MODELING_DEFAULT_PARAMETERS.pinchThreshold },
    { key: 'displayScale' as const, ...MODELING_PARAMETER_RANGES.displayScale, default: MODELING_DEFAULT_PARAMETERS.displayScale },
]

const errors = computed(() => validateModelingParameters(props.modelValue))
const thesis = computed(() => isThesisProfile(props.modelValue))
const deviations = computed(() => deviatedFields(props.modelValue))

function errorOf(field: keyof ModelingParameters): string {
    return errors.value.find(item => item.field === field)?.message ?? ''
}

function patch(next: Partial<ModelingParameters>) {
    emit('update:modelValue', { ...props.modelValue, ...next })
}

function onNumber(field: 'gridSpacing' | 'margin' | 'pinchThreshold' | 'displayScale', event: Event) {
    const raw = (event.target as HTMLInputElement).value
    patch({ [field]: raw === '' ? Number.NaN : Number(raw) } as Partial<ModelingParameters>)
}

function onCorrections(checked: boolean) {
    patch({ externalCorrections: checked ? 'on' : 'off' })
}

function resetDefaults() {
    emit('update:modelValue', { ...MODELING_DEFAULT_PARAMETERS })
}
</script>

<style scoped>
.parameter-panel {
    padding: 10px 11px 11px;
    border: 1px solid #304760;
    border-radius: 4px;
    background: #0d1724;
}

.pp-head {
    display: flex;
    align-items: flex-start;
    justify-content: space-between;
    gap: 12px;
}

.pp-head b {
    display: block;
    font-size: 11.5px;
    font-weight: 600;
    color: #d7e6f5;
}

.pp-head span {
    display: block;
    margin-top: 2px;
    color: #55708c;
    font-size: 9.5px;
}

.pp-badge {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    flex: none;
    height: 20px;
    padding: 0 7px;
    border: 1px solid rgba(96, 213, 162, .45);
    border-radius: 3px;
    color: #60d5a2;
    background: rgba(96, 213, 162, .08);
    font: 700 9px/1 Bahnschrift, 'Noto Sans SC', sans-serif;
    letter-spacing: .06em;
}

.pp-badge i {
    width: 5px;
    height: 5px;
    border-radius: 50%;
    background: currentColor;
}

.pp-badge.is-custom {
    border-color: rgba(244, 196, 107, .5);
    color: #f4c46b;
    background: rgba(244, 196, 107, .08);
}

.pp-note {
    margin: 7px 0 9px;
    padding: 6px 8px;
    border-left: 2px solid #60d5a2;
    background: rgba(96, 213, 162, .05);
    color: #a9bed4;
    font-size: 10px;
    line-height: 1.6;
}

.pp-note.is-custom {
    border-left-color: #f4c46b;
    background: rgba(244, 196, 107, .06);
}

.pp-grid {
    display: grid;
    grid-template-columns: repeat(3, minmax(0, 1fr));
    gap: 8px;
}

.pp-field {
    display: flex;
    flex-direction: column;
    gap: 4px;
    min-width: 0;
}

.pp-label {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 6px;
    color: #a9bed4;
    font-size: 10px;
}

.pp-label em {
    color: #55708c;
    font-style: normal;
    font-size: 9px;
}

.pp-field input[type='number'] {
    height: 27px;
    padding: 0 7px;
    border: 1px solid #304760;
    border-radius: 3px;
    background: #111d2e;
    color: #e8f0fa;
    font: 500 11px/1 Bahnschrift, Consolas, sans-serif;
    outline: none;
}

.pp-field input[type='number']:focus {
    border-color: #57def4;
}

.pp-field.is-invalid input[type='number'] {
    border-color: #ff8d96;
}

.pp-field small {
    color: #55708c;
    font-size: 8.5px;
}

.pp-error {
    color: #ff8d96;
    font-style: normal;
    font-size: 9px;
}

.pp-switch {
    grid-column: span 1;
}

.switch-row {
    display: flex;
    align-items: center;
    gap: 7px;
    min-height: 27px;
    color: #a9bed4;
    font-size: 10px;
}

.switch-row input {
    width: 14px;
    height: 14px;
    accent-color: #57def4;
}

.pp-foot {
    display: flex;
    align-items: center;
    gap: 10px;
    margin-top: 9px;
    padding-top: 8px;
    border-top: 1px solid #1e3149;
}

.pp-reset {
    height: 24px;
    padding: 0 9px;
    border: 1px solid #304760;
    border-radius: 3px;
    background: transparent;
    color: #a9bed4;
    font-size: 10px;
    cursor: pointer;
}

.pp-reset:hover:not(:disabled) {
    border-color: #57def4;
    color: #e8f0fa;
}

.pp-reset:disabled {
    opacity: .45;
    cursor: default;
}

.pp-ok {
    color: #60d5a2;
    font-size: 9.5px;
}

.pp-error-summary {
    color: #ff8d96;
    font-size: 9.5px;
}

@media (max-width: 1100px) {
    .pp-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
</style>

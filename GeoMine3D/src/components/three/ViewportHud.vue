<template>
    <!-- 比例尺：工程米制，随相机缩放实时更新（正交精确 / 透视取目标平面） -->
    <div v-if="scale.visible" class="vp-scale" data-testid="scale-bar">
        <div class="vp-scale-row">
            <span class="vp-scale-bar" :style="{ width: `${scale.barPx}px` }">
                <i class="tick left"></i><i class="tick mid"></i><i class="tick right"></i>
            </span>
            <b data-testid="scale-label">{{ scale.label }}</b>
        </div>
        <div class="vp-scale-meta">
            <span>{{ scale.projection === 'orthographic' ? '正交' : '透视' }}</span>
            <span data-testid="scale-mpp">{{ scale.metersPerPixel.toFixed(3) }} m/px</span>
        </div>
    </div>

    <!-- 指北针：工程 Y 为北，随相机旋转实时指向 -->
    <div v-if="compass.visible" class="vp-compass" data-testid="compass"
        :title="`工程 Y（北）方向 ${compass.angleDeg.toFixed(1)}°`">
        <svg viewBox="0 0 64 64" class="vp-compass-svg" aria-label="指北针">
            <circle cx="32" cy="32" r="27" fill="rgba(10,17,29,.84)" stroke="#304760" stroke-width="1" />
            <g :transform="`rotate(${compass.angleDeg} 32 32)`">
                <path d="M32 9 L38 32 L32 28 L26 32 Z" fill="#57def4" />
                <path d="M32 55 L38 32 L32 36 L26 32 Z" fill="#2b4b62" />
                <text x="32" y="20" text-anchor="middle" fill="#e8f0fa" font-size="9"
                    font-weight="700" transform="rotate(0)">N</text>
            </g>
            <circle cx="32" cy="32" r="2.4" fill="#e8f0fa" />
        </svg>
        <span class="vp-compass-label" data-testid="compass-label">N · 工程 Y</span>
    </div>

    <!-- 工程坐标轴 / 刻度：X 东 → Three X，Y 北 → Three −Z，Z 高程 → Three Y -->
    <div v-if="axes.visible" class="vp-axes" data-testid="engineering-axes">
        <div class="vp-axes-head">
            <span>ENGINEERING AXES</span>
            <b>X 东 · Y 北 · Z 高程</b>
        </div>
        <div class="vp-axes-body">
            <svg viewBox="0 0 76 76" class="vp-axes-svg" aria-label="工程坐标轴">
                <circle cx="38" cy="38" r="30" fill="rgba(10,17,29,.7)" stroke="#1e3149" stroke-width="1" />
                <g v-for="item in axes.items" :key="item.key">
                    <line x1="38" y1="38" :x2="38 + item.x * 24" :y2="38 - item.y * 24"
                        :stroke="item.color" :stroke-width="item.z < -0.2 ? 1.4 : 2.4"
                        :opacity="item.z < -0.2 ? 0.55 : 0.95" stroke-linecap="round" />
                    <circle :cx="38 + item.x * 24" :cy="38 - item.y * 24" r="2.2" :fill="item.color" />
                    <text :x="38 + item.x * 31" :y="38 - item.y * 31 + 3" text-anchor="middle"
                        :fill="item.color" font-size="9" font-weight="700">{{ item.key }}</text>
                </g>
            </svg>
            <div class="vp-axes-readout">
                <div><span>X</span><b>{{ axes.coords ? axes.coords.x.toFixed(2) : '—' }}</b></div>
                <div><span>Y</span><b>{{ axes.coords ? axes.coords.y.toFixed(2) : '—' }}</b></div>
                <div><span>Z</span><b>{{ axes.coords ? `${axes.coords.z.toFixed(2)} m` : '—' }}</b></div>
                <div><span>网格</span><b>{{ axes.gridCellM }} m</b></div>
            </div>
        </div>
        <div class="vp-axes-map">映射：工程 X → Three X · 工程 Y → Three −Z · 工程 Z → Three Y</div>
    </div>
</template>

<script setup lang="ts">
/**
 * 视口工程参照 HUD（P5-3b）。
 *
 * 三个独立叠加层都由 SceneCanvas 按当前相机实时计算：
 * - 比例尺：按工程米（水平 1:1）计算每像素米数；正交精确，透视取目标平面深度；
 * - 指北针：工程 Y 为北，角度是北向在屏幕上的顺时针偏角；
 * - 工程坐标轴：屏幕方向由相机矩阵换算，标签始终使用工程 X(东)/Y(北)/Z(高程)，
 *   与 Three X / −Z / Y 的坐标映射保持一致。
 */
export interface ScaleBarView {
    visible: boolean
    barPx: number
    barMeters: number
    label: string
    metersPerPixel: number
    projection: 'perspective' | 'orthographic'
    viewportHeight: number
}

export interface CompassView {
    visible: boolean
    angleDeg: number
}

export interface EngineeringAxesView {
    visible: boolean
    gridCellM: number
    items: Array<{ key: 'X' | 'Y' | 'Z'; color: string; x: number; y: number; z: number }>
    coords: { x: number; y: number; z: number } | null
}

defineProps<{
    scale: ScaleBarView
    compass: CompassView
    axes: EngineeringAxesView
}>()
</script>

<style scoped>
.vp-scale {
    position: absolute;
    left: 50%;
    bottom: 12px;
    transform: translateX(-50%);
    z-index: 7;
    min-width: 148px;
    padding: 6px 10px 7px;
    border: 1px solid #1e3149;
    border-radius: 3px;
    background: rgba(10, 17, 29, .86);
    backdrop-filter: blur(6px);
    color: #cfdcea;
    pointer-events: none;
}
.vp-scale-row { display: flex; align-items: flex-end; gap: 8px; }
.vp-scale-bar {
    position: relative;
    display: inline-block;
    height: 8px;
    border: 1px solid #b9cbe0;
    border-top: 0;
    box-sizing: border-box;
}
.vp-scale-bar .tick { position: absolute; bottom: -1px; width: 1px; height: 5px; background: #b9cbe0; }
.vp-scale-bar .tick.left { left: 0; }
.vp-scale-bar .tick.mid { left: 50%; height: 3px; }
.vp-scale-bar .tick.right { right: 0; }
.vp-scale-row b { font: 11px Bahnschrift, sans-serif; color: #e8f0fa; white-space: nowrap; }
.vp-scale-meta { display: flex; justify-content: space-between; gap: 8px; margin-top: 3px; color: #6f8aa6; font-size: 8px; letter-spacing: .04em; }

.vp-compass {
    position: absolute;
    right: 54px;
    top: 14px;
    z-index: 6;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 2px;
    pointer-events: none;
}
.vp-compass-svg { width: 58px; height: 58px; filter: drop-shadow(0 6px 14px rgba(0, 0, 0, .35)); }
.vp-compass-label { padding: 1px 5px; border-radius: 2px; background: rgba(10, 17, 29, .8); color: #9fc7dc; font: 8px Bahnschrift, sans-serif; letter-spacing: .08em; }

.vp-axes {
    position: absolute;
    right: 54px;
    top: 88px;
    z-index: 6;
    width: 186px;
    padding: 7px 9px 8px;
    border: 1px solid #1e3149;
    border-radius: 3px;
    background: rgba(10, 17, 29, .86);
    backdrop-filter: blur(6px);
    color: #cfdcea;
    pointer-events: none;
}
.vp-axes-head { display: flex; align-items: baseline; justify-content: space-between; gap: 6px; }
.vp-axes-head span { font: 7.5px Bahnschrift, sans-serif; letter-spacing: .12em; color: #57def4; }
.vp-axes-head b { font-size: 8.5px; font-weight: 500; color: #a9bed4; }
.vp-axes-body { display: flex; align-items: center; gap: 8px; margin-top: 4px; }
.vp-axes-svg { width: 72px; height: 72px; flex: none; }
.vp-axes-readout { display: flex; flex-direction: column; gap: 2px; min-width: 0; flex: 1; }
.vp-axes-readout > div { display: flex; justify-content: space-between; gap: 6px; font-size: 8.5px; color: #7c93ab; }
.vp-axes-readout b { color: #d8e6f4; font: 8.5px Consolas, monospace; white-space: nowrap; }
.vp-axes-map { margin-top: 4px; padding-top: 4px; border-top: 1px dashed #1e3149; color: #6f8aa6; font-size: 7.5px; line-height: 1.4; }

@media (max-width: 1300px) {
    .vp-compass { right: 48px; }
    .vp-axes { right: 48px; width: 172px; }
}
</style>

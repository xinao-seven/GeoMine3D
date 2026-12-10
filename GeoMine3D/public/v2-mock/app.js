/* =========================================================================
   GeoMine3D 二期 · 单工作台静态交互原型脚本
   - 模型 / 分析 / 统计 三模块切换
   - 右侧属性滑杆真实作用于 Three.js 分层地质块
   - 所有数据均为静态示例，不请求后端
   ========================================================================= */
(() => {
    'use strict';

    const $ = (selector, root = document) => root.querySelector(selector);
    const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));
    const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
    const fmt = (value, digits = 0) => Number(value).toLocaleString('zh-CN', {
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
    });

    /* ---------------------------------------------------------------------
       1. 静态数据
       --------------------------------------------------------------------- */
    const LAYERS = [
        { code: 'L01', name: '风积砂层', color: '#ead4aa', frac: 0.14, rings: 1, elev: '1114.69–1293.34' },
        { code: 'L02', name: '土层', color: '#ad7954', frac: 0.10, rings: 2, elev: '1114.69–1282.14' },
        { code: 'U04F1', name: '砂岩', color: '#e5b65a', frac: 0.22, rings: 8, elev: '1074.78–1214.79' },
        { code: 'U04F2', name: '粉砂岩', color: '#59a8a0', frac: 0.16, rings: 7, elev: '1091.63–1199.64' },
        { code: 'U04F3', name: '泥岩', color: '#4a6f9c', frac: 0.12, rings: 5, elev: '1083.88–1193.68' },
        { code: 'C22', name: '局部煤2-2', color: '#68516e', frac: 0.06, rings: 2, elev: '1112.93–1160.38' },
        { code: 'L06', name: '煤3-1', color: '#30343b', frac: 0.05, rings: 1, elev: '1073.18–1172.77' },
        { code: 'L07', name: '下伏岩层（理论层）', color: '#8492a1', frac: 0.15, rings: 1, elev: '1041.00–1170.84' },
    ];
    const LAYER_MAP = Object.fromEntries(LAYERS.map((layer) => [layer.code, layer]));

    const BOREHOLES = ['J107', 'J110', 'J130', 'J207', 'J301', 'J307', 'J407', 'J507', 'J607', 'J707', 'J807', 'J907'];
    const NEIGHBORS = [
        ['J707', 186.95], ['J807', 214.30], ['J607', 248.12], ['J907', 290.66],
        ['J507', 312.48], ['J407', 356.20], ['J307', 402.75], ['J301', 468.11],
    ];
    const WORKING_FACES = [
        ['2201 综采工作面', '开采中'], ['2202 综采工作面', '已完成'], ['2301 综掘工作面', '规划中'],
        ['2101 综采工作面', '已完成'], ['2302 综掘工作面', '开采中'],
    ];

    const TASKS = [
        { id: 'settlement', name: '沉陷对比', icon: 'i-mountain', sub: '0 / 3 / 6 / 12 月 · 竖向位移着色' },
        { id: 'virtual', name: '虚拟钻孔', icon: 'i-borehole', sub: 'IDW 8 邻孔 · 煤3-1 顶底厚' },
        { id: 'section', name: '勘探线剖面', icon: 'i-layers', sub: 'B—B′ · 12,800 m · 27 环' },
        { id: 'clip', name: '实时三轴剖切', icon: 'i-cube', sub: 'X / Y / Z 单活动平面 · 封口' },
        { id: 'measure', name: '测距', icon: 'i-ruler', sub: '两点拾取 · 工程距离 · CSV' },
    ];
    const TOOL_MAP = Object.fromEntries(TASKS.map((task) => [task.id, task]));

    const MODULES = {
        model: { kicker: 'WORKBENCH / 模型', title: '资源与图层', meta: '8 对象 · 12 孔', right: '属性检查器', sb: '模型' },
        analysis: { kicker: 'WORKBENCH / 分析', title: '分析任务', meta: '5 项 · 1 项活动', right: '工具参数', sb: '分析' },
        stats: { kicker: 'WORKBENCH / 统计', title: '版本统计', meta: '4 KPI · 2 图', right: '统计口径', sb: '统计' },
    };

    const VERSIONS = {
        v2: { label: 'v2 模型生成示例', activity: 'READY · 活动', sub: '12-05 发布', sb: 'v2 · READY' },
        v1: { label: 'v1 12-04 正式版', activity: 'READY · 冻结', sub: '12-04 发布', sb: 'v1 · FROZEN' },
    };

    const STAGE_MONTHS = ['0 月', '3 月', '6 月', '12 月'];
    const STAGE_MAX = [0, 1.24, 2.63, 3.906];

    /* ---------------------------------------------------------------------
       2. 状态
       --------------------------------------------------------------------- */
    const state = {
        module: 'model',
        version: 'v2',
        tool: 'section',
        selectedLayer: 'U04F1',
        tab: 'object',
        category: { opacity: 1, color: null, wireframe: false, edges: true, clip: true },
        overrides: {},
        groups: {
            strata: { loaded: true, loading: false, visible: true, open: true },
            boreholes: { loaded: true, loading: false, visible: true, open: false },
            roadways: { loaded: true, loading: false, visible: true, open: true },
            faces: { loaded: false, loading: false, visible: true, open: true },
        },
        boreholeHidden: new Set(),
        faceHidden: new Set(),
        clip: { active: false, axis: 'x', pos: 0.18, keep: 'positive', cap: true },
        settlement: { stage: 2, exaggeration: 20, coloring: 'displacement' },
        measure: {
            records: [
                { id: 'M-01', p1: [37428072.485, 4300144.085, 1150.20], p2: [37428412.485, 4300324.085, 1128.64], dist: 842.36 },
                { id: 'M-02', p1: [37427900.120, 4300110.540, 1144.80], p2: [37428120.880, 4300216.220, 1126.33], dist: 312.80 },
            ],
        },
        legendCollapsed: false,
        sectionBusy: false,
        resultExpanded: false,
        lastBottom: 296,
    };

    LAYERS.forEach((layer) => {
        state.overrides[layer.code] = { opacity: 1, color: null, wireframe: false, edges: null, clip: null, visible: true };
    });

    const effOpacity = (code) => clamp(state.category.opacity * state.overrides[code].opacity, 0, 1);
    const effColor = (code) => state.overrides[code].color || state.category.color || LAYER_MAP[code].color;
    const effWire = (code) => state.category.wireframe || state.overrides[code].wireframe;
    const effEdges = (code) => (state.overrides[code].edges == null ? state.category.edges : state.overrides[code].edges);
    const effClip = (code) => (state.overrides[code].clip == null ? state.category.clip : state.overrides[code].clip);
    const effVisible = (code) => state.overrides[code].visible;
    const visibleLayerCount = () => LAYERS.filter((layer) => state.groups.strata.visible && effVisible(layer.code) && effOpacity(layer.code) > 0.01).length;
    const loadedAuxCount = () => ['roadways', 'faces'].filter((key) => state.groups[key].loaded).length;

    let sceneApi = null;
    let clockTimer = null;

    /* ---------------------------------------------------------------------
       3. 初始化与渲染入口
       --------------------------------------------------------------------- */
    function init() {
        renderAll();
        initScene();
        bindEvents();
        // 仅用于原型自测/截图脚本读取状态，不向页面暴露任何服务能力
        window.__V2_MOCK__ = { state, get scene() { return sceneApi; } };
        updateClock();
        clockTimer = window.setInterval(updateClock, 1000);
        window.addEventListener('beforeunload', () => window.clearInterval(clockTimer));
    }

    function renderAll() {
        renderLeft();
        renderRight();
        renderResult();
        updateChrome();
        renderLegend();
    }

    function renderLegend() {
        const host = $('#legendList');
        if (!host) return;
        host.innerHTML = LAYERS.map((layer) => {
            const visible = effVisible(layer.code) && state.groups.strata.visible && effOpacity(layer.code) > 0.01;
            return `<div class="sl-item${visible ? '' : ' is-off'}">
                <span class="swatch swatch-sm" style="--c:${effColor(layer.code)}"></span>
                <span>${layer.name}</span>
                <span class="code">${layer.code}</span>
            </div>`;
        }).join('');
    }

    function updateChrome() {
        $$('.rail-btn').forEach((btn) => {
            const on = btn.dataset.module === state.module;
            btn.classList.toggle('is-active', on);
            btn.setAttribute('aria-selected', String(on));
        });
        const sbModule = $('#sbModule');
        if (sbModule) sbModule.textContent = `模块 ${MODULES[state.module].sb}`;
        const sbVersion = $('#sbVersion');
        if (sbVersion) sbVersion.textContent = VERSIONS[state.version].sb;
        const sbScene = $('#sbScene');
        if (sbScene) sbScene.textContent = `场景 ${visibleLayerCount()} 层 · ${state.groups.boreholes.loaded ? 12 : 0} 孔`;
    }

    function updateClock() {
        const el = $('#sbClock');
        if (!el) return;
        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        el.textContent = `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
    }

    function toast(message, tone = 'info') {
        const stack = $('#toastStack');
        if (!stack) return;
        const el = document.createElement('div');
        el.className = 'toast';
        el.dataset.tone = tone;
        el.innerHTML = message;
        stack.appendChild(el);
        while (stack.children.length > 3) stack.firstElementChild.remove();
        window.setTimeout(() => {
            el.classList.add('is-leaving');
            window.setTimeout(() => el.remove(), 260);
        }, 2800);
    }

    /* ---------------------------------------------------------------------
       4. 左列：资源树 / 任务 / 统计
       --------------------------------------------------------------------- */
    function renderLeft() {
        const mod = MODULES[state.module];
        $('#leftKicker').textContent = mod.kicker;
        $('#leftTitle').textContent = mod.title;
        $('#leftMeta').textContent = state.module === 'analysis'
            ? `5 项 · ${TOOL_MAP[state.tool].name}`
            : state.module === 'model'
                ? `${visibleLayerCount()} 可见 · 12 孔`
                : mod.meta;
        const host = $('#leftBody');
        if (state.module === 'model') host.innerHTML = leftModelHtml();
        else if (state.module === 'analysis') host.innerHTML = leftAnalysisHtml();
        else host.innerHTML = leftStatsHtml();
        applySearchFilter();
    }

    function groupEye(key, visible, disabled = false) {
        return `<button type="button" class="group-eye${visible ? '' : ' is-hidden-eye'}" data-eye-group="${key}"
            title="${visible ? '隐藏该组' : '显示该组'}" ${disabled ? 'disabled' : ''}>
            <svg class="icon icon-sm"><use href="#${visible ? 'i-eye' : 'i-eye-off'}"></use></svg>
        </button>`;
    }

    function groupBadge(key) {
        const group = state.groups[key];
        if (group.loading) return '<span class="row-badge is-loading">加载中…</span>';
        if (group.loaded) return '<span class="row-badge is-loaded">已加载</span>';
        return `<button type="button" class="load-btn" data-load-group="${key}">加载</button>`;
    }

    function treeGroup(key, icon, title, count, group, body, note = '', extraRight = '') {
        const disabled = !state.groups[key].loaded;
        return `<section class="tree-group${group.open ? ' is-open' : ''}" data-group-box="${key}">
            <div class="tree-head" data-toggle-group="${key}" role="button" tabindex="0" aria-expanded="${group.open}">
                <svg class="icon icon-sm tree-chevron"><use href="#i-chevron-right"></use></svg>
                <span class="tree-ico"><svg class="icon"><use href="#${icon}"></use></svg></span>
                <span class="tree-name">${title}</span>
                <span class="tree-count">${count}</span>
                ${extraRight}
                ${groupBadge(key)}
                ${groupEye(key, group.visible, disabled)}
            </div>
            <div class="tree-body">${body}${note}</div>
        </section>`;
    }

    function leftModelHtml() {
        const strataRows = LAYERS.map((layer) => {
            const selected = state.selectedLayer === layer.code;
            const hidden = !effVisible(layer.code) || effOpacity(layer.code) <= 0.01;
            return `<div class="tree-row${selected ? ' is-selected' : ''}${hidden ? ' is-dim' : ''}"
                data-layer="${layer.code}" data-search="${layer.code} ${layer.name} 地层" role="button" tabindex="0">
                <span class="swatch" style="--c:${effColor(layer.code)}"></span>
                <span class="row-main">
                    <span class="row-name">${layer.name}</span>
                    <span class="row-sub">${layer.code} · 层序 ${LAYERS.indexOf(layer) + 1} · ${layer.rings} 环</span>
                </span>
                <span class="row-badge is-loaded">已加载</span>
                <button type="button" class="row-eye${hidden ? ' is-hidden-eye' : ''}" data-eye-layer="${layer.code}"
                    title="${hidden ? '显示' : '隐藏'} ${layer.code}">
                    <svg class="icon icon-sm"><use href="#${hidden ? 'i-eye-off' : 'i-eye'}"></use></svg>
                </button>
            </div>`;
        }).join('');

        const boreholeRows = BOREHOLES.map((name, index) => {
            const hidden = state.boreholeHidden.has(name);
            const depth = 210 + (index % 5) * 12;
            const segments = 18 + (index % 4) * 2;
            return `<div class="tree-row${hidden ? ' is-dim' : ''}" data-hole="${name}" data-search="${name} 钻孔">
                <span class="swatch swatch-sm" style="--c:#7fdcf0"></span>
                <span class="row-main">
                    <span class="row-name">${name}</span>
                    <span class="row-sub">孔口 ${fmt(depth, 1)} m · ${segments} 段</span>
                </span>
                <span class="row-badge is-loaded">已加载</span>
                <button type="button" class="row-eye${hidden ? ' is-hidden-eye' : ''}" data-eye-hole="${name}"
                    title="${hidden ? '显示' : '隐藏'} ${name}">
                    <svg class="icon icon-sm"><use href="#${hidden ? 'i-eye-off' : 'i-eye'}"></use></svg>
                </button>
            </div>`;
        }).join('');

        const roadwayRows = `<div class="tree-row" data-search="井巷工程 roadways 巷道">
            <span class="swatch swatch-sm" style="--c:#57def4"></span>
            <span class="row-main">
                <span class="row-name">井巷工程</span>
                <span class="row-sub">roadways.glb · 3 条示意巷道</span>
            </span>
            <span class="row-badge is-loaded">已加载</span>
        </div>`;

        const faceRows = WORKING_FACES.map(([name, status]) => {
            const hidden = state.faceHidden.has(name);
            const disabled = !state.groups.faces.loaded;
            return `<div class="tree-row${hidden && !disabled ? ' is-dim' : ''}" data-search="${name} 工作面">
                <span class="swatch swatch-sm" style="--c:#e5b65a"></span>
                <span class="row-main">
                    <span class="row-name">${name}</span>
                    <span class="row-sub">${status} · 示例边界</span>
                </span>
                <span class="row-badge ${disabled ? 'is-unloaded' : 'is-loaded'}">${disabled ? '未加载' : '已加载'}</span>
                <button type="button" class="row-eye${hidden ? ' is-hidden-eye' : ''}" data-eye-face="${name}"
                    title="${disabled ? '请先加载工作面模型' : hidden ? '显示' : '隐藏'}" ${disabled ? 'disabled' : ''}>
                    <svg class="icon icon-sm"><use href="#${hidden ? 'i-eye-off' : 'i-eye'}"></use></svg>
                </button>
            </div>`;
        }).join('');

        return `<div class="search-box">
                <svg class="icon"><use href="#i-search"></use></svg>
                <input id="groupSearch" type="search" placeholder="搜索地层 / 钻孔 / 辅助模型" autocomplete="off" />
            </div>
            <div class="resource-summary">
                <div class="rs-cell"><b>8</b><span>地层对象</span></div>
                <div class="rs-cell"><b>12</b><span>实测钻孔</span></div>
                <div class="rs-cell"><b>${loadedAuxCount()}/2</b><span>辅助资产</span></div>
            </div>
            <div class="left-section-title"><span>资源树</span><span>4 组</span></div>
            ${treeGroup('strata', 'i-layers', '地层模型', '8', state.groups.strata, strataRows,
                '<div class="tree-note">默认材质色来自版本目录；点击行可在右侧编辑，眼睛按钮只控制显隐。</div>')}
            ${treeGroup('boreholes', 'i-borehole', '实测钻孔', '12', state.groups.boreholes, boreholeRows,
                '<div class="tree-note">孔口坐标与竖向倍率同地层一致；本原型只绘制示意孔柱。</div>')}
            ${treeGroup('roadways', 'i-road', '巷道', '1', state.groups.roadways, roadwayRows,
                '<div class="tree-note">辅助资产与地层同场显示，示例为三条简化巷道。</div>')}
            ${treeGroup('faces', 'i-face', '工作面', '5', state.groups.faces, faceRows,
                '<div class="tree-note">工作面模型尚未加载；<b>点击组头的“加载”</b>可模拟加载并入场景。</div>')}
            <div class="mock-banner"><span class="dot dot-gold"></span><span><b>示例数据：</b>12 孔、5 个工作面与加载状态均为占位演示。</span></div>`;
    }

    function leftAnalysisHtml() {
        const items = TASKS.map((task, index) => `<button type="button"
            class="task-item${state.tool === task.id ? ' is-active' : ''}" data-tool="${task.id}"
            aria-pressed="${state.tool === task.id}">
            <span class="task-ico"><svg class="icon"><use href="#${task.icon}"></use></svg></span>
            <span class="task-main"><span class="task-name">${task.name}</span><span class="task-sub">${task.sub}</span></span>
            <span class="task-no">${String(index + 1).padStart(2, '0')}</span>
            <svg class="icon icon-sm task-arrow"><use href="#i-chevron-right"></use></svg>
        </button>`).join('');

        return `<div class="left-section-title"><span>分析任务</span><span>5 项</span></div>
            <div class="task-list">${items}</div>
            <div class="task-tip"><b>联动：</b>点击任务后，右侧显示该工具参数，底部结果区切换到对应示例结果。三维场景与剖面共用同一套地层颜色。</div>
            <div class="left-section-title" style="margin-top:14px"><span>当前上下文</span><span>v2</span></div>
            <div class="res-card" style="padding:8px 9px">
                <div class="kv-row"><span>活动版本</span><b>${VERSIONS[state.version].label}</b></div>
                <div class="kv-row"><span>剖面线</span><b>B—B′</b></div>
                <div class="kv-row"><span>取样点</span><b>37,428,072.485 / 4,300,144.085</b></div>
                <div class="kv-row"><span>数据来源</span><b>静态示例</b></div>
            </div>`;
    }

    function leftStatsHtml() {
        const kpis = [
            ['地质对象', '8', '个', '8 个地层对象全部有数据'],
            ['地层单元', '8', '层', 'L01–L07 · 层序 1–8'],
            ['实测钻孔', '182', '孔', '同版本快照 · 示例值'],
            ['钻孔层段', '765', '段', '纳入统计的全部层段'],
        ];
        const kpiCards = kpis.map(([label, value, unit, hint]) => `<div class="kpi-card">
            <span class="kpi-label">${label}</span>
            <span class="kpi-value"><b>${value}</b><i>${unit}</i></span>
            <span class="kpi-hint">${hint}</span>
        </div>`).join('');

        return `<div class="left-section-title"><span>版本级 KPI</span><span>v2</span></div>
            <div class="kpi-grid">${kpiCards}</div>
            <div class="chart-card">
                <div class="chart-head"><b>层段厚度分布</b><span>单位 m · n=765</span></div>
                ${barChart('thick', [48, 112, 176, 198, 132, 64, 27, 8], ['0–20', '20–40', '40–60', '60–80', '80–100', '100–120', '120–140', '140+'], 'thickGrad')}
                <div class="chart-foot"><span>均值 <b>61.4 m</b></span><span>有效 765 · 缺失 0</span></div>
            </div>
            <div class="chart-card">
                <div class="chart-head"><b>孔口高程分布</b><span>单位 m · n=765</span></div>
                ${barChart('elev', [22, 61, 118, 172, 188, 126, 58, 20], ['1041', '1073', '1105', '1137', '1169', '1201', '1233', '1265+'], 'elevGrad')}
                <div class="chart-foot"><span>均值 <b>1,168.2 m</b></span><span>分箱和 = 765</span></div>
            </div>
            <div class="stats-source"><b>口径：</b>对象数只统计地层类资产；地层单元按目录层位编码去重；钻孔与层段来自同版本快照。两图分箱计数之和均等于有效样本数 765。</div>`;
    }

    function barChart(key, counts, labels, gradientId) {
        const W = 300, H = 118, L = 23, R = 4, T = 8, B = 20;
        const plotW = W - L - R, plotH = H - T - B;
        const max = Math.max(...counts);
        const step = plotW / counts.length;
        const barW = step * 0.58;
        const bars = counts.map((count, index) => {
            const h = count / max * plotH;
            const x = L + index * step + (step - barW) / 2;
            const y = T + plotH - h;
            const label = labels[index];
            return `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="1"
                fill="url(#${gradientId})" opacity="${0.55 + index / counts.length * 0.4}">
                <title>${label} · ${count} 段</title></rect>
                ${index % 2 === 0 ? `<text x="${(x + barW / 2).toFixed(1)}" y="${H - 6}" text-anchor="middle" class="chart-dim">${label}</text>` : ''}`;
        }).join('');
        return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="直方图">
            <defs>
                <linearGradient id="${gradientId}" x1="0" y1="1" x2="0" y2="0">
                    <stop offset="0%" stop-color="#2d8fa6" stop-opacity="0.55"></stop>
                    <stop offset="100%" stop-color="#57def4" stop-opacity="0.95"></stop>
                </linearGradient>
            </defs>
            <line x1="${L}" y1="${T + plotH}" x2="${W - R}" y2="${T + plotH}" stroke="rgba(121,174,214,.18)"></line>
            <line x1="${L}" y1="${T}" x2="${W - R}" y2="${T}" stroke="rgba(121,174,214,.08)" stroke-dasharray="2 4"></line>
            <text x="${L - 4}" y="${T + 4}" text-anchor="end" class="chart-dim">${max}</text>
            <text x="${L - 4}" y="${T + plotH + 2}" text-anchor="end" class="chart-dim">0</text>
            ${bars}
        </svg>`;
    }

    function applySearchFilter() {
        const input = $('#groupSearch');
        if (!input) return;
        const query = input.value.trim().toLowerCase();
        $$('#leftBody .tree-row').forEach((row) => {
            const text = (row.dataset.search || row.textContent || '').toLowerCase();
            row.classList.toggle('is-filtered-out', Boolean(query) && !text.includes(query));
        });
    }

    /* ---------------------------------------------------------------------
       5. 右列：模型属性 / 分析参数 / 统计口径
       --------------------------------------------------------------------- */
    function renderRight() {
        $('#rightTitle').textContent = MODULES[state.module].right;
        const host = $('#rightBody');
        if (state.module === 'model') host.innerHTML = modelRightHtml();
        else if (state.module === 'analysis') host.innerHTML = analysisRightHtml();
        else host.innerHTML = statsRightHtml();
    }

    function switchRow(key, label, sub, on) {
        return `<div class="switch-row">
            <div class="switch-main"><b>${label}</b><small>${sub}</small></div>
            <button type="button" class="switch" data-toggle="${key}" aria-pressed="${Boolean(on)}"
                aria-label="${label}"></button>
        </div>`;
    }

    function modelRightHtml() {
        const isCategory = state.tab === 'category';
        const layer = LAYER_MAP[state.selectedLayer];
        const ov = state.overrides[layer.code];
        const opacity = isCategory ? state.category.opacity : ov.opacity;
        const activeColor = isCategory ? state.category.color : ov.color;
        const currentColor = isCategory ? state.category.color : (ov.color || layer.color);
        const colorHex = currentColor ? currentColor.toUpperCase() : '目录原色';
        const swatches = Array.from(new Set([
            currentColor || '',
            '#57def4', '#e5b65a', '#ff9f6e', '#b6c8d8',
        ].filter(Boolean)));
        const wire = isCategory ? state.category.wireframe : effWire(layer.code);
        const edges = isCategory ? state.category.edges : effEdges(layer.code);
        const clip = isCategory ? state.category.clip : effClip(layer.code);

        const contextCard = isCategory
            ? `<div class="obj-card">
                <span class="swatch" style="--c:#57def4"></span>
                <div class="obj-main"><span class="obj-name">全部地层对象</span><span class="obj-sub">CATEGORY · 8 个对象</span></div>
                <span class="obj-state">已加载</span>
            </div>
            <div class="mini-meta">
                <div><span>对象</span><b>8</b></div>
                <div><span>可见</span><b>${visibleLayerCount()}</b></div>
                <div><span>不透明度</span><b class="js-opacity-meta">${Math.round(state.category.opacity * 100)}%</b></div>
            </div>`
            : `<div class="obj-card">
                <span class="swatch" style="--c:${effColor(layer.code)}"></span>
                <div class="obj-main"><span class="obj-name">${layer.name}</span><span class="obj-sub">${layer.code} · 地层单元 · 层序 ${LAYERS.indexOf(layer) + 1}</span></div>
                <span class="obj-state">${ov.visible ? '已加载' : '已隐藏'}</span>
            </div>
            <div class="mini-meta">
                <div><span>层序</span><b>${LAYERS.indexOf(layer) + 1}</b></div>
                <div><span>剖面环</span><b>${layer.rings}</b></div>
                <div><span>不透明度</span><b class="js-opacity-meta">${Math.round(effOpacity(layer.code) * 100)}%</b></div>
            </div>`;

        const swatchHtml = swatches.map((color) => `<button type="button" class="color-chip${currentColor && color.toLowerCase() === currentColor.toLowerCase() ? ' is-active' : ''}"
            style="--c:${color}" data-color="${color}" title="应用 ${color}"></button>`).join('');

        return `<div class="rp-section">
            <div class="rp-section-title">当前对象</div>
            ${contextCard}
        </div>
        <div class="seg-tabs" role="tablist" aria-label="属性作用域">
            <button type="button" data-tab="category" class="${isCategory ? 'is-active' : ''}" aria-pressed="${isCategory}">类别默认</button>
            <button type="button" data-tab="object" class="${!isCategory ? 'is-active' : ''}" aria-pressed="${!isCategory}">对象覆盖</button>
        </div>
        <div class="scope-note"><span class="dot dot-cyan"></span><span>作用于 <b>${isCategory ? '全部 8 个地层对象' : `${layer.code} ${layer.name}（单个对象）`}</b>，修改即时预览。</span></div>

        <div class="ctrl">
            <div class="ctrl-head"><label for="opacityRange">不透明度</label><span class="hint">0–100%</span></div>
            <div class="range-line">
                <input type="range" id="opacityRange" min="0" max="100" step="1" value="${Math.round(opacity * 100)}"
                    style="--val:${Math.round(opacity * 100)}%" aria-label="不透明度" />
                <output id="opacityOut">${Math.round(opacity * 100)}%</output>
            </div>
        </div>

        <div class="ctrl">
            <div class="ctrl-head"><label>显示色</label><span class="hint">对象覆盖优先</span></div>
            <div class="swatches">
                ${swatchHtml}
                <label class="color-picker" title="自定义颜色">
                    <input type="color" id="colorInput" value="${currentColor || '#57def4'}" />
                    <span>＋</span>
                </label>
            </div>
            <div class="color-meta"><span id="colorHex">${colorHex}</span><button type="button" class="link-btn" data-action="reset-color">恢复目录原色</button></div>
        </div>

        ${switchRow('wireframe', '三角网格线框', 'Wireframe · 可独立于边缘线', wire)}
        ${switchRow('edges', '边缘线', '显示层顶/层底轮廓', edges)}
        ${switchRow('clip', '参与剖切', '轴剖切时是否裁切该对象', clip)}
        ${!isCategory ? switchRow('visible', '对象显隐', '等同于资源树中的眼睛按钮', ov.visible) : ''}

        <div class="rp-note"><b>说明：</b>类别默认与对象覆盖相乘计算有效不透明度；对象覆盖优先于类别色。修改只进入会话草稿，<b>不会写回服务</b>。</div>
        <div class="rp-actions">
            <button type="button" class="btn-ghost" data-action="reset-style">重置</button>
            <button type="button" class="btn-primary" data-action="save-view">保存为个人视图</button>
        </div>`;
    }

    function toolCard(id, sub) {
        const task = TOOL_MAP[id];
        return `<div class="obj-card">
            <span class="swatch" style="--c:#57def4"></span>
            <div class="obj-main"><span class="obj-name">${task.name}</span><span class="obj-sub">${sub}</span></div>
            <span class="pill pill-cyan">当前工具</span>
        </div>`;
    }

    function analysisRightHtml() {
        const tool = state.tool;
        if (tool === 'section') return sectionRightHtml();
        if (tool === 'virtual') return virtualRightHtml();
        if (tool === 'settlement') return settlementRightHtml();
        if (tool === 'clip') return clipRightHtml();
        return measureRightHtml();
    }

    function sectionRightHtml() {
        return `<div class="rp-section"><div class="rp-section-title">当前工具</div>${toolCard('section', 'B—B′ · 12,800.00 m')}</div>
        <div class="rp-section"><div class="rp-section-title">剖面参数</div>
            <div class="readonly-box">端点 A（B）<br><b>37,421,672.485 / 4,300,144.085</b><br>端点 B（B′）<br><b>37,434,472.485 / 4,300,144.085</b></div>
            <div class="field-row" style="margin-top:8px">
                <div class="field"><label for="sectionHalf">走廊半宽 (m)</label><input id="sectionHalf" type="number" value="300" step="50" /></div>
                <div class="field"><label for="sectionKeep">保留侧</label><select id="sectionKeep"><option>北侧（左）</option><option>南侧（右）</option></select></div>
            </div>
            <div class="field"><label>竖向显示</label><div class="readonly-box"><b>20×</b> · 仅显示夸张，不参与面积/距离计算</div></div>
            ${switchRow('section-boreholes', '显示走廊钻孔', '12 孔 / 268 段 · 示例', true)}
            ${switchRow('section-fill', '显示分层填充', '8 对象 / 27 环 · 示例', true)}
            <div class="rp-actions" style="grid-template-columns:1fr">
                <button type="button" class="btn-primary" data-action="recalc-section">
                    <svg class="icon"><use href="#i-refresh"></use></svg>重新计算剖面
                </button>
            </div>
            <button type="button" class="btn-ghost" style="width:100%;margin-top:6px" data-action="sample-vb">
                <svg class="icon"><use href="#i-target"></use></svg>在剖面中点取样虚拟孔
            </button>
        </div>
        <div class="rp-note"><b>联动物理量：</b>3D 剖切与 2D 剖面使用同一套环数据；轴线互斥时会在结果区提示。本原型不请求 Java 分析接口。</div>`;
    }

    function virtualRightHtml() {
        return `<div class="rp-section"><div class="rp-section-title">当前工具</div>${toolCard('virtual', 'IDW · 最大 8 邻孔')}</div>
        <div class="rp-section"><div class="rp-section-title">取样位置</div>
            <div class="readonly-box">X <b>37,428,072.485</b><br>Y <b>4,300,144.085</b><br>来源 <b>B—B′ 中点 · 示例</b></div>
            <div class="field-row" style="margin-top:8px">
                <div class="field"><label for="vbMethod">插值方法</label><select id="vbMethod"><option>IDW（反距离加权）</option><option>最近孔</option></select></div>
                <div class="field"><label for="vbNeighbors">最大邻孔</label><select id="vbNeighbors"><option>8</option><option>6</option><option>4</option></select></div>
            </div>
            ${switchRow('vb-estimated', '显示“估计值”标识', '不冒充实测数据', true)}
            ${switchRow('vb-distance', '显示邻孔距离', '米制工程距离', true)}
            <div class="vb-key-grid" style="padding:0;margin:4px 0 10px">
                <div class="vb-key"><span>顶深</span><b>104.80</b><i>m</i></div>
                <div class="vb-key"><span>底深</span><b>108.04</b><i>m</i></div>
                <div class="vb-key"><span>厚度</span><b>3.23</b><i>m</i></div>
            </div>
            <div class="rp-actions" style="grid-template-columns:1fr">
                <button type="button" class="btn-primary" data-action="recalc-vb"><svg class="icon"><use href="#i-refresh"></use></svg>重新取样</button>
            </div>
        </div>
        <div class="rp-note"><b>示意：</b>煤3-1 顶/底埋深与厚度采用正式样本数值；邻孔距离和层柱为演示占位，未调用同版本分析接口。</div>`;
    }

    function settlementRightHtml() {
        const stage = state.settlement.stage;
        return `<div class="rp-section"><div class="rp-section-title">当前工具</div>${toolCard('settlement', '0 / 3 / 6 / 12 月阶段')}</div>
        <div class="rp-section"><div class="rp-section-title">阶段与着色</div>
            <div class="stage-btns" style="margin-bottom:9px">
                ${STAGE_MONTHS.map((label, index) => `<button type="button" class="stage-btn${index === stage ? ' is-active' : ''}"
                    data-stage="${index}" aria-pressed="${index === stage}">${label}</button>`).join('')}
            </div>
            <div class="st-block" style="margin-bottom:8px">
                <div class="st-label"><span>当前阶段最大下沉</span><span>模拟</span></div>
                <div class="st-max"><b class="js-stage-max">${STAGE_MAX[stage].toFixed(3)}</b><i>m</i></div>
            </div>
            <div class="field"><label for="stExaggeration">夸大倍数</label><select id="stExaggeration"><option>20×</option><option>10×</option><option>1×</option></select></div>
            <div class="seg-tabs" style="margin-bottom:9px">
                <button type="button" class="is-active" data-demo="位移着色">位移着色</button>
                <button type="button" data-demo="原色显示">原色显示</button>
            </div>
            ${switchRow('st-baseline', '显示基线地表', '阶段 0 恢复原始位置', true)}
            ${switchRow('st-picking', '拾取基于基线几何', 'GPU 模式提示 · 示例', true)}
            <div class="rp-actions" style="grid-template-columns:1fr">
                <button type="button" class="btn-ghost" data-action="reset-settlement"><svg class="icon"><use href="#i-reset"></use></svg>回到阶段 0</button>
            </div>
        </div>
        <div class="rp-note"><b>数据声明：</b>当前为模拟数据，不参与生产决策；正式场末期最大下沉约 <b>3.906 m</b>，水平位移为 0。</div>`;
    }

    function clipRightHtml() {
        const clip = state.clip;
        return `<div class="rp-section"><div class="rp-section-title">当前工具</div>${toolCard('clip', 'X / Y / Z 单活动平面')}</div>
        <div class="rp-section"><div class="rp-section-title">活动平面</div>
            <div class="axis-tabs">
                ${['x', 'y', 'z'].map((axis) => `<button type="button" class="${clip.axis === axis ? 'is-active' : ''}"
                    data-axis="${axis}" aria-pressed="${clip.axis === axis}">${axis.toUpperCase()} 轴</button>`).join('')}
            </div>
            <div class="ctrl">
                <div class="ctrl-head"><label for="clipRange">剖切位置</label><span class="ctrl-value" id="clipCoord">${clipCoordLabel()}</span></div>
                <div class="range-line">
                    <input type="range" id="clipRange" min="-100" max="100" step="1" value="${Math.round(clip.pos * 100)}"
                        style="--val:${(clip.pos + 1) * 50}%" aria-label="剖切位置" />
                    <output id="clipOut">${Math.round((clip.pos + 1) * 50)}%</output>
                </div>
            </div>
            <div class="ctrl-head" style="margin-bottom:5px"><label>保留侧</label><span class="hint">工程方向</span></div>
            <div class="seg-tabs">
                <button type="button" class="${clip.keep === 'positive' ? 'is-active' : ''}" data-keep="positive" aria-pressed="${clip.keep === 'positive'}">正向（≥）</button>
                <button type="button" class="${clip.keep === 'negative' ? 'is-active' : ''}" data-keep="negative" aria-pressed="${clip.keep === 'negative'}">负向（≤）</button>
            </div>
            ${switchRow('clip-active', '启用剖切平面', '直接作用于 3D 地层块', clip.active)}
            ${switchRow('cap', '封口显示', '示例：环独立三角化', clip.cap)}
            <div class="rp-actions">
                <button type="button" class="btn-ghost" data-action="reset-clip"><svg class="icon"><use href="#i-reset"></use></svg>重置</button>
                <button type="button" class="btn-primary" data-action="focus-clip">定位剖切面</button>
            </div>
        </div>
        <div class="rp-note"><b>映射：</b>工程 X → 场景 X；工程 Y → 场景 −Z；高程 Z → 场景 Y。拖动滑杆即时更新裁切，退出工具后可在结果区查看图示。</div>`;
    }

    function measureRightHtml() {
        const records = state.measure.records;
        const first = records[0];
        return `<div class="rp-section"><div class="rp-section-title">当前工具</div>${toolCard('measure', '工程距离 · 两点拾取')}</div>
        <div class="rp-section"><div class="rp-section-title">当前测量</div>
            <div class="readonly-box">${first ? `P1 <b>${fmt(first.p1[0], 3)} / ${fmt(first.p1[1], 3)} / ${fmt(first.p1[2], 2)}</b><br>P2 <b>${fmt(first.p2[0], 3)} / ${fmt(first.p2[1], 3)} / ${fmt(first.p2[2], 2)}</b>` : '尚无测量点；在场景中依次拾取 P1、P2（示例）。'}</div>
            <div class="mini-meta" style="margin-top:7px">
                <div><span>工程距离</span><b>${first ? first.dist.toFixed(2) + ' m' : '—'}</b></div>
                <div><span>显示倍率</span><b>20×</b></div>
                <div><span>记录</span><b>${records.length}</b></div>
            </div>
            <div class="rp-actions" style="margin-top:10px">
                <button type="button" class="btn-ghost" data-action="clear-measure" ${records.length ? '' : 'disabled'}>清空记录</button>
                <button type="button" class="btn-primary" data-action="export-measure">导出 CSV</button>
            </div>
        </div>
        <div class="rp-note"><b>口径：</b>工程距离按工程坐标计算，改变竖向显示倍率时距离保持不变；无工程原点时标注为局部坐标。</div>`;
    }

    function statsRightHtml() {
        return `<div class="rp-section"><div class="rp-section-title">当前版本</div>
            <div class="obj-card">
                <span class="swatch" style="--c:#57def4"></span>
                <div class="obj-main"><span class="obj-name">${VERSIONS[state.version].label}</span><span class="obj-sub">PROJECT 7 · VERSION · 示例</span></div>
                <span class="pill pill-green">READY</span>
            </div>
            <div class="mini-meta">
                <div><span>地质对象</span><b>8</b></div>
                <div><span>实测钻孔</span><b>182</b></div>
                <div><span>钻孔层段</span><b>765</b></div>
            </div>
        </div>
        <div class="rp-section"><div class="rp-section-title">统计口径</div>
            <div class="res-card" style="padding:3px 9px">
                <div class="kv-row"><span>对象统计</span><b>只含地层类资产</b></div>
                <div class="kv-row"><span>地层单元</span><b>按层位编码去重</b></div>
                <div class="kv-row"><span>钻孔快照</span><b>同版本 · 182 孔</b></div>
                <div class="kv-row"><span>层段范围</span><b>纳入快照全部层段</b></div>
                <div class="kv-row"><span>巷道 / 工作面</span><b>单列，不计入 KPI</b></div>
            </div>
        </div>
        <div class="rp-note"><b>一致性：</b>KPI 与两张直方图共用同版本清单与快照口径；图表分箱计数之和等于有效样本数 765。示例值不接服务。</div>
        <div class="rp-actions">
            <button type="button" class="btn-ghost" data-demo="导出统计 CSV">导出 CSV</button>
            <button type="button" class="btn-primary" data-demo="同版本大屏">去大屏查看</button>
        </div>`;
    }

    /* ---------------------------------------------------------------------
       6. 底部结果区
       --------------------------------------------------------------------- */
    function setResult(title, meta, badge = '示例') {
        $('#resultTitle').textContent = title;
        $('#resultMeta').innerHTML = meta;
        $('#resultBadge').textContent = badge;
    }

    function renderResult() {
        const host = $('#resultBody');
        if (state.module === 'model') {
            setResult('场景概览', `8 层 · ${visibleLayerCount()} 可见 · 钻孔 ${state.groups.boreholes.visible ? 12 : 0} · 辅助资产 ${loadedAuxCount()}/2`);
            host.innerHTML = resultModelHtml();
            return;
        }
        if (state.module === 'stats') {
            setResult('统计口径与来源', '同版本清单 + 钻孔快照 · 4 KPI / 2 直方图', '聚合');
            host.innerHTML = resultStatsHtml();
            return;
        }
        const tool = state.tool;
        if (tool === 'section') {
            setResult('勘探线剖面', 'B—B′ · <b>12,800.00 m</b> · 8 对象 / 27 环 · 标高 <b>1041.00–1293.34 m</b>');
            host.innerHTML = resultSectionHtml();
        } else if (tool === 'virtual') {
            setResult('虚拟钻孔', 'IDW · 最大 8 邻孔 · 煤3-1 顶/底/厚 <b>104.80 / 108.04 / 3.23 m</b>');
            host.innerHTML = resultVirtualHtml();
        } else if (tool === 'settlement') {
            setResult('沉陷对比', `阶段 <b>${STAGE_MONTHS[state.settlement.stage]}</b> · 当前最大 <b>${STAGE_MAX[state.settlement.stage].toFixed(3)} m</b> · <span style="color:#ffc46b">模拟数据</span>`);
            host.innerHTML = resultSettlementHtml();
        } else if (tool === 'clip') {
            setResult('实时三轴剖切', `活动平面 <b>${state.clip.axis.toUpperCase()} 轴</b> · ${state.clip.active ? '已启用' : '未启用'} · 保留 ${state.clip.keep === 'positive' ? '正向' : '负向'}`);
            host.innerHTML = resultClipHtml();
        } else {
            setResult('测距记录', `${state.measure.records.length} 条记录 · 工程距离 · 显示倍率不参与计算`);
            host.innerHTML = resultMeasureHtml();
        }
    }

    function resultModelHtml() {
        const strata = state.groups.strata;
        const rows = [
            ['地层模型', strata.loaded ? 100 : 0, strata.loaded ? '8 / 8' : '0 / 8'],
            ['实测钻孔', state.groups.boreholes.loaded ? 100 : 0, state.groups.boreholes.loaded ? '12 / 12' : '0 / 12'],
            ['巷道', state.groups.roadways.loaded ? 100 : 0, state.groups.roadways.loaded ? '1 / 1' : '0 / 1'],
            ['工作面', state.groups.faces.loading ? 55 : state.groups.faces.loaded ? 100 : 0,
                state.groups.faces.loading ? '加载中' : state.groups.faces.loaded ? '5 / 5' : '0 / 5'],
        ].map(([name, percent, text]) => `<div class="load-line"><span>${name}</span>
            <span class="bar"><i style="width:${percent}%"></i></span><b>${text}</b></div>`).join('');

        return `<div class="overview-grid">
            <div class="ov-card"><span>场景对象</span><b>8</b><small>8 个地层对象全部已加载</small></div>
            <div class="ov-card"><span>可见地层</span><b>${visibleLayerCount()}</b><small>与资源树眼睛按钮同步</small></div>
            <div class="ov-card"><span>实测钻孔</span><b>12</b><small>示意孔柱 · 非真实孔口</small></div>
            <div class="ov-card"><span>辅助资产</span><b>${loadedAuxCount()}</b><small>巷道已加载 · 工作面可试加载</small></div>
            <div class="ov-load res-card">
                <div class="ov-load-title"><span>资源加载状态</span><b>4 组</b></div>
                ${rows}
                <div class="mock-banner" style="margin-top:4px"><span class="dot dot-cyan"></span><span><b>静态原型：</b>加载、显隐与透明度即时作用于中间 3D 块。</span></div>
            </div>
        </div>`;
    }

    function resultSectionHtml() {
        const busy = state.sectionBusy
            ? '<div class="section-busy"><span class="spinner"></span>正在重算 8 对象 27 环…</div>'
            : '';
        return `<div class="section-wrap">
            <div class="section-caption">
                <span class="sc-endpoint"><b>B</b><span>37,421,672.485 / 4,300,144.085</span></span>
                <span class="sc-endpoint"><b>B′</b><span>37,434,472.485 / 4,300,144.085</span></span>
                <span class="sc-chip">全长 <b>12,800.00 m</b></span>
                <span class="sc-chip">标高 <b>1041.00–1293.34 m</b></span>
                <span class="sc-chip">8 对象 · <b>27 环</b></span>
                <span class="sc-chip">走廊 <b>12 孔 / 268 段</b></span>
            </div>
            <div class="section-chart">
                ${buildSectionSvg()}
                ${busy}
            </div>
        </div>`;
    }

    function resultVirtualHtml() {
        const rows = NEIGHBORS.map(([name, distance], index) => `<div class="vb-neighbor${index === 0 ? ' is-nearest' : ''}">
            <span class="vb-rank">${String(index + 1).padStart(2, '0')}</span>
            <b>${name}</b><span>${index === 0 ? '最近邻孔' : '邻孔'}</span><em>${distance.toFixed(2)} m</em>
        </div>`).join('');

        return `<div class="vb-grid">
            <div class="vb-card res-card">
                <div class="res-card-head"><b>邻孔</b><span class="mono">8 / 8 · 距离</span></div>
                <div class="vb-neighbors">${rows}</div>
            </div>
            <div class="vb-card res-card">
                <div class="res-card-head"><b>估计层柱</b><span class="mono">深度 0–140 m</span></div>
                ${virtualColumnHtml()}
            </div>
            <div class="vb-card res-card">
                <div class="res-card-head"><b>煤3-1 估计值</b><span class="pill pill-amber">估计</span></div>
                <div class="vb-key-grid">
                    <div class="vb-key"><span>顶深</span><b>104.80</b><i>m</i></div>
                    <div class="vb-key"><span>底深</span><b>108.04</b><i>m</i></div>
                    <div class="vb-key"><span>厚度</span><b>3.23</b><i>m</i></div>
                </div>
                <div class="vb-meta">
                    <div class="kv-row"><span>取样点</span><b>37,428,072.485 / 4,300,144.085</b></div>
                    <div class="kv-row"><span>方法</span><b>IDW · 最大 8 邻孔</b></div>
                    <div class="kv-row"><span>最近邻孔</span><b>J707 · 186.95 m</b></div>
                    <div class="kv-row"><span>来源</span><b>示例快照</b></div>
                </div>
                <div class="vb-note"><b>估计值：</b>由同版本邻孔插值，不等同于实测。</div>
            </div>
        </div>`;
    }

    function virtualColumnHtml() {
        const segments = [
            ['L01', 0, 30], ['L02', 30, 50], ['U04F1', 50, 68], ['U04F2', 68, 82],
            ['U04F3', 82, 92], ['C22', 92, 100], ['U04F3', 100, 104.8], ['L06', 104.8, 108.04], ['L07', 108.04, 140],
        ];
        const bars = segments.map(([code, from, to]) => `<div class="vb-seg${code === 'L06' ? ' is-coal' : ''}"
            style="flex:${(to - from).toFixed(2)} 1 0;background:${LAYER_MAP[code].color}"
            title="${code} ${LAYER_MAP[code].name} · ${from.toFixed(1)}–${to.toFixed(1)} m"></div>`).join('');
        return `<div class="vb-column-wrap">
            <div class="vb-ruler"><span>0</span><span>20</span><span>40</span><span>60</span><span>80</span><span>100</span><span>120</span><span>140</span></div>
            <div class="vb-column">${bars}
                <span class="vb-callout" style="top:calc(${(104.8 / 140 * 100).toFixed(1)}% - 5px)">煤3-1 104.80–108.04</span>
            </div>
        </div>`;
    }

    function resultSettlementHtml() {
        const stage = state.settlement.stage;
        return `<div class="st-grid">
            <div class="st-controls">
                <div class="st-block">
                    <div class="st-label"><span>时间阶段</span><span>模拟</span></div>
                    <div class="stage-btns">${STAGE_MONTHS.map((label, index) => `<button type="button"
                        class="stage-btn${index === stage ? ' is-active' : ''}" data-stage="${index}"
                        aria-pressed="${index === stage}">${label}</button>`).join('')}</div>
                    <div style="margin-top:8px" class="range-line">
                        <input type="range" id="stageRange" min="0" max="3" step="1" value="${stage}"
                            style="--val:${stage / 3 * 100}%" aria-label="时间阶段" />
                    </div>
                </div>
                <div class="st-block">
                    <div class="st-label"><span>当前阶段最大下沉</span><span>m</span></div>
                    <div class="st-max"><b class="js-stage-max">${STAGE_MAX[stage].toFixed(3)}</b><i>m</i></div>
                    <div class="scale-bar" style="margin-top:8px"></div>
                    <div class="scale-ticks"><span>0</span><span>1.0</span><span>2.0</span><span>3.906</span></div>
                </div>
                <div class="st-block">
                    <div class="st-note"><b>模拟数据 · 非实测。</b>竖向位移色带 0–3.906 m；水平位移为 0，拾取与剖切基于基线几何。</div>
                </div>
            </div>
            <div class="st-chart">
                ${settlementSvg()}
                <div class="st-watermark">模拟数据 · 非实测</div>
            </div>
        </div>`;
    }

    function resultClipHtml() {
        return `<div class="clip-grid">
            <div class="clip-diagram">${buildClipSvg()}</div>
            <div class="clip-side">
                <div class="clip-kv">
                    <div class="res-card"><span>活动轴</span><b>${state.clip.axis.toUpperCase()} 轴</b></div>
                    <div class="res-card"><span>剖切位置</span><b>${clipCoordLabel()}</b></div>
                    <div class="res-card"><span>保留侧</span><b>${state.clip.keep === 'positive' ? '正向 ≥' : '负向 ≤'}</b></div>
                    <div class="res-card"><span>封口</span><b>${state.clip.cap ? '显示' : '关闭'}</b></div>
                </div>
                <div class="axis-map">
                    <div class="am-head">工程轴</div><div class="am-head">场景轴</div><div class="am-head">说明</div>
                    <div class="am-key">X</div><div class="am-val">X</div><div>东西向 · 里程增大</div>
                    <div class="am-key">Y</div><div class="am-val">−Z</div><div>南北向 · 右手系转换</div>
                    <div class="am-key">Z</div><div class="am-val">Y</div><div>真实高程 · 竖向 20×</div>
                </div>
                <div class="res-card" style="padding:6px 9px">
                    <div class="kv-row"><span>提示</span><b>${state.clip.active ? '拖动滑杆实时裁切；封口三角化未实现' : '在右侧开启“启用剖切平面”'}</b></div>
                </div>
            </div>
        </div>`;
    }

    function resultMeasureHtml() {
        const records = state.measure.records;
        const tableRows = records.map((record) => `<tr>
            <td><b>${record.id}</b></td>
            <td>${fmt(record.p1[0], 3)} / ${fmt(record.p1[1], 3)} / ${fmt(record.p1[2], 2)}</td>
            <td>${fmt(record.p2[0], 3)} / ${fmt(record.p2[1], 3)} / ${fmt(record.p2[2], 2)}</td>
            <td><b>${record.dist.toFixed(2)} m</b></td>
        </tr>`).join('');
        return `<div class="measure-grid">
            <div class="measure-diagram">${buildMeasureSvg()}</div>
            <div class="res-card" style="overflow:hidden">
                <div class="res-card-head"><b>测量记录</b><span class="mono">${records.length} 条 · 工程距离</span></div>
                ${records.length ? `<table class="measure-table">
                    <thead><tr><th>编号</th><th>P1（X / Y / Z）</th><th>P2（X / Y / Z）</th><th>距离</th></tr></thead>
                    <tbody>${tableRows}</tbody>
                </table>` : '<div class="measure-empty">记录已清空。正式版可在场景中重新拾取 P1、P2。</div>'}
                <div class="mock-banner" style="margin:8px 9px"><span class="dot dot-gold"></span><span><b>示例值：</b>工程距离与 20× 竖向显示倍率无关。</span></div>
            </div>
        </div>`;
    }

    function resultStatsHtml() {
        return `<div class="stat-summary-grid">
            <div class="res-card">
                <div class="res-card-head"><b>同版本聚合</b><span class="mono">v2 · 示例</span></div>
                <div class="stat-source-list">
                    <div class="source-row"><span>地质对象</span><b>8</b></div>
                    <div class="source-row"><span>地层单元（去重）</span><b>8</b></div>
                    <div class="source-row"><span>实测钻孔</span><b>182</b></div>
                    <div class="source-row"><span>钻孔层段</span><b>765</b></div>
                    <div class="source-row"><span>巷道 / 工作面</span><b>单列</b></div>
                </div>
            </div>
            <div class="res-card">
                <div class="res-card-head"><b>直方图校验</b><span class="mono">分箱和</span></div>
                <div class="stat-source-list">
                    <div class="source-row"><span>层段厚度有效样本</span><b>765</b></div>
                    <div class="source-row"><span>厚度分箱计数和</span><b>765</b></div>
                    <div class="source-row"><span>孔口高程有效样本</span><b>765</b></div>
                    <div class="source-row"><span>高程分箱计数和</span><b>765</b></div>
                    <div class="source-row"><span>缺失样本</span><b>0</b></div>
                </div>
            </div>
            <div class="res-card">
                <div class="res-card-head"><b>范围与来源</b><span class="mono">静态</span></div>
                <div class="stat-source-list">
                    <div class="source-row"><span>版本范围</span><b>当前活动版本</b></div>
                    <div class="source-row"><span>对象来源</span><b>版本资产清单</b></div>
                    <div class="source-row"><span>钻孔来源</span><b>同版本快照</b></div>
                    <div class="source-row"><span>场景状态</span><b>${visibleLayerCount()} 层可见</b></div>
                    <div class="source-row"><span>本原型</span><b>不请求接口</b></div>
                </div>
            </div>
        </div>`;
    }
    /* ---------------------------------------------------------------------
       7. SVG 示意图构造
       --------------------------------------------------------------------- */
    function textColorFor(hex) {
        const value = String(hex).replace('#', '');
        const r = parseInt(value.slice(0, 2), 16) / 255;
        const g = parseInt(value.slice(2, 4), 16) / 255;
        const b = parseInt(value.slice(4, 6), 16) / 255;
        const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
        return luminance > 0.52 ? '#101b28' : '#e8f2fa';
    }

    function buildSectionSvg() {
        // 窄屏使用更紧凑的 viewBox，避免整张图缩得太小导致坐标文字不可读
        const compact = window.innerWidth < 1450;
        const W = compact ? 780 : 1160;
        const H = compact ? 226 : 196;
        const L = compact ? 42 : 58;
        const R = compact ? 12 : 22;
        const T = compact ? 18 : 22;
        const B = compact ? 24 : 24;
        const plotW = W - L - R, plotH = H - T - B;
        const elevMin = 1041, elevMax = 1293.34;
        const N = 60;
        const thickness = [38, 24, 54, 32, 28, 10, 5];
        const sx = (index) => L + index / N * plotW;
        const sy = (elev) => T + (elevMax - elev) / (elevMax - elevMin) * plotH;

        const boundaries = [];
        for (let index = 0; index <= N; index += 1) {
            const u = index / N;
            const ripple = 1.15 * Math.sin(u * Math.PI * 7 + 0.5) + 0.55 * Math.cos(u * Math.PI * 13);
            const top = Math.min(elevMax, 1261.5 + 31.84 * Math.sin(Math.PI * u) + ripple);
            const band = [top];
            for (let k = 0; k < 7; k += 1) {
                band.push(band[k] - thickness[k] - 0.75 * Math.sin(u * 9 + k * 1.1));
            }
            band.push(elevMin);
            boundaries.push(band);
        }

        const bandPath = (topIndex) => {
            let path = '';
            for (let index = 0; index <= N; index += 1) {
                path += `${index ? 'L' : 'M'}${sx(index).toFixed(1)},${sy(boundaries[index][topIndex]).toFixed(1)}`;
            }
            for (let index = N; index >= 0; index -= 1) {
                path += `L${sx(index).toFixed(1)},${sy(boundaries[index][topIndex + 1]).toFixed(1)}`;
            }
            return `${path}Z`;
        };

        const bands = LAYERS.map((layer, index) => {
            const path = `<path d="${bandPath(index)}" fill="${layer.color}" fill-opacity="${state.section.fill ? 0.94 : 0.06}"
                stroke="rgba(5,11,19,.72)" stroke-width="0.8"></path>`;
            const midTop = sy(boundaries[Math.round(N * 0.08)][index]);
            const midBottom = sy(boundaries[Math.round(N * 0.08)][index + 1]);
            const high = Math.abs(midBottom - midTop);
            const label = high >= 14
                ? `<text x="${L + 6}" y="${((midTop + midBottom) / 2 + 3).toFixed(1)}"
                    fill="${textColorFor(layer.color)}" fill-opacity="0.8" font-size="8.5"
                    font-family="var(--font-mono)">${layer.code}</text>`
                : '';
            return path + label;
        }).join('');

        const coalPoint = boundaries[Math.round(N * 0.72)];
        const coalX = sx(Math.round(N * 0.72));
        const coalTop = sy(coalPoint[6]);
        const coalCallout = `<g>
            <line x1="${coalX.toFixed(1)}" y1="${(coalTop - 20).toFixed(1)}" x2="${coalX.toFixed(1)}" y2="${(coalTop - 4).toFixed(1)}"
                stroke="#e5b65a" stroke-width="0.8" stroke-dasharray="2 2"></line>
            <circle cx="${coalX.toFixed(1)}" cy="${coalTop.toFixed(1)}" r="1.8" fill="#e5b65a"></circle>
            <text x="${(coalX + 5).toFixed(1)}" y="${(coalTop - 22).toFixed(1)}" class="chart-gold">煤3-1 顶板</text>
        </g>`;

        const boreholeU = [0.045, 0.1, 0.16, 0.23, 0.31, 0.39, 0.47, 0.56, 0.65, 0.74, 0.84, 0.94];
        const boreholes = state.section.boreholes ? BOREHOLES.map((name, index) => {
            const u = boreholeU[index];
            const sampleIndex = Math.round(u * N);
            const x = L + u * plotW;
            const topY = sy(boundaries[sampleIndex][0]);
            const bottomY = sy(elevMin + 1);
            return `<g class="section-hole">
                <line x1="${x.toFixed(1)}" y1="${topY.toFixed(1)}" x2="${x.toFixed(1)}" y2="${bottomY.toFixed(1)}"
                    stroke="rgba(226,245,255,.55)" stroke-width="0.75"></line>
                <polygon points="${x.toFixed(1)},${(topY - 4).toFixed(1)} ${(x - 2.6).toFixed(1)},${(topY + 1).toFixed(1)} ${(x + 2.6).toFixed(1)},${(topY + 1).toFixed(1)}"
                    fill="#cfefff" fill-opacity="0.85"></polygon>
                <text x="${(x - 1.5).toFixed(1)}" y="${(topY - 6).toFixed(1)}" text-anchor="start"
                    transform="rotate(-42 ${(x - 1.5).toFixed(1)} ${(topY - 6).toFixed(1)})"
                    fill="#9cc8e0" font-size="8.2" font-family="var(--font-mono)">${name}</text>
            </g>`;
        }).join('') : '';

        const elevTicks = [1041, 1091, 1141, 1191, 1241, 1293.34];
        const grid = elevTicks.map((elev) => {
            const y = sy(elev);
            return `<g>
                <line x1="${L}" y1="${y.toFixed(1)}" x2="${W - R}" y2="${y.toFixed(1)}"
                    stroke="rgba(226,245,255,.12)" stroke-width="0.6" stroke-dasharray="3 5"></line>
                <text x="${L - 8}" y="${(y + 3).toFixed(1)}" text-anchor="end" class="chart-dim">${elev === 1293.34 ? '1293.34' : elev}</text>
            </g>`;
        }).join('');

        const mileage = [0, 1600, 3200, 4800, 6400, 8000, 9600, 11200, 12800];
        const axis = mileage.map((distance) => {
            const x = L + distance / 12800 * plotW;
            return `<g>
                <line x1="${x.toFixed(1)}" y1="${(T + plotH).toFixed(1)}" x2="${x.toFixed(1)}" y2="${(T + plotH + 4).toFixed(1)}"
                    stroke="rgba(169,188,205,.4)" stroke-width="0.7"></line>
                <text x="${x.toFixed(1)}" y="${(T + plotH + 16).toFixed(1)}" text-anchor="middle" class="chart-dim">${fmt(distance)}</text>
            </g>`;
        }).join('');

        const coalTopPath = (() => {
            let path = '';
            for (let index = 0; index <= N; index += 1) {
                path += `${index ? 'L' : 'M'}${sx(index).toFixed(1)},${sy(boundaries[index][6]).toFixed(1)}`;
            }
            return path;
        })();

        return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="B—B′ 勘探线剖面示意">
            <defs>
                <linearGradient id="sectionBg" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="#0b1a2a" stop-opacity="0.45"></stop>
                    <stop offset="100%" stop-color="#07111c" stop-opacity="0.15"></stop>
                </linearGradient>
            </defs>
            <rect x="${L}" y="${T}" width="${plotW}" height="${plotH}" fill="url(#sectionBg)"></rect>
            ${bands}
            <path d="${coalTopPath}" fill="none" stroke="#e5b65a" stroke-width="0.9" stroke-opacity="0.85"></path>
            ${grid}
            ${boreholes}
            ${coalCallout}
            <line x1="${L}" y1="${T}" x2="${L}" y2="${T + plotH}" stroke="rgba(229,182,90,.3)" stroke-width="0.8" stroke-dasharray="3 4"></line>
            <line x1="${W - R}" y1="${T}" x2="${W - R}" y2="${T + plotH}" stroke="rgba(229,182,90,.3)" stroke-width="0.8" stroke-dasharray="3 4"></line>
            <line x1="${L}" y1="${T + plotH}" x2="${W - R}" y2="${T + plotH}" stroke="rgba(169,188,205,.32)" stroke-width="0.8"></line>
            ${axis}
            <text x="${L + 2}" y="${T - 8}" fill="#e5b65a" font-size="10" font-weight="700" font-family="var(--font-mono)">B</text>
            <text x="${W - R - 2}" y="${T - 8}" text-anchor="end" fill="#e5b65a" font-size="10" font-weight="700" font-family="var(--font-mono)">B′</text>
            <text x="${L - 8}" y="${T - 8}" text-anchor="end" class="chart-dim">m</text>
            <g transform="translate(14 ${T + plotH / 2}) rotate(-90)">
                <text x="0" y="0" text-anchor="middle" class="chart-dim">标高 (m)</text>
            </g>
        </svg>`;
    }

    function settlementSvg() {
        const W = 640, H = 212, L = 40, R = 16, T = 28, B = 26;
        const plotW = W - L - R, plotH = H - T - B;
        const baseY = T + 22;
        const maxDepth = plotH - 32;
        const colors = ['#526e8b', '#4ec9d8', '#e5b65a', '#ff8d7a'];
        const xToPx = (x) => L + (x + 500) / 1000 * plotW;
        const subsAt = (x, max) => max * Math.exp(-Math.pow(x / 228, 2)) * (0.94 + 0.06 * Math.cos(x / 120));

        const curvePath = (max) => {
            let path = '';
            for (let index = 0; index <= 90; index += 1) {
                const x = -500 + 1000 * index / 90;
                const y = baseY + subsAt(x, max) / 3.906 * maxDepth;
                path += `${index ? 'L' : 'M'}${xToPx(x).toFixed(1)},${y.toFixed(1)}`;
            }
            return path;
        };
        const areaPath = (max) => `${curvePath(max)}L${(L + plotW).toFixed(1)},${baseY}L${L},${baseY}Z`;

        const curves = STAGE_MAX.map((max, index) => {
            const current = index === state.settlement.stage;
            return `<path class="stage-fill" data-curve-stage="${index}" d="${areaPath(max)}"
                    fill="${colors[index]}" opacity="${current ? 0.14 : 0}"></path>
                <path class="stage-curve${current ? ' is-current' : ''}" data-curve-stage="${index}" d="${curvePath(max)}"
                    stroke="${colors[index]}" fill="none" stroke-width="${current ? 2.5 : 1.1}"
                    stroke-opacity="${current ? 1 : 0.36}" vector-effect="non-scaling-stroke"></path>`;
        }).join('');

        const grid = [-500, -250, 0, 250, 500].map((x) => {
            const px = xToPx(x);
            return `<g>
                <line x1="${px.toFixed(1)}" y1="${T}" x2="${px.toFixed(1)}" y2="${baseY + maxDepth + 6}"
                    stroke="rgba(169,188,205,.10)" stroke-width="0.7" stroke-dasharray="2 5"></line>
                <text x="${px.toFixed(1)}" y="${H - 8}" text-anchor="middle" class="chart-dim">${x === 0 ? '0' : (x > 0 ? '+' : '') + x}</text>
            </g>`;
        }).join('');

        const depthTicks = [0, 1, 2, 3, 3.906].map((value) => {
            const y = baseY + value / 3.906 * maxDepth;
            return `<g>
                <text x="${L - 6}" y="${(y + 3).toFixed(1)}" text-anchor="end" class="chart-dim">${value === 3.906 ? '3.906' : value.toFixed(1)}</text>
            </g>`;
        }).join('');

        const legend = STAGE_MONTHS.map((label, index) => {
            const x = W - R - 196 + index * 48;
            return `<g>
                <line x1="${x}" y1="${T - 12}" x2="${x + 13}" y2="${T - 12}" stroke="${colors[index]}" stroke-width="1.6"></line>
                <text x="${x + 17}" y="${T - 9}" class="chart-dim">${label}</text>
            </g>`;
        }).join('');

        return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="沉陷对比剖面示意">
            <rect x="${L}" y="${T}" width="${plotW}" height="${baseY + maxDepth + 6 - T}" fill="rgba(7,15,25,.35)"></rect>
            ${grid}
            ${curves}
            <line x1="${L}" y1="${baseY}" x2="${L + plotW}" y2="${baseY}" stroke="rgba(220,240,255,.38)"
                stroke-width="0.9" stroke-dasharray="4 4"></line>
            <text x="${L + 4}" y="${baseY - 5}" class="chart-dim">基线地表</text>
            ${depthTicks}
            <text x="${L - 6}" y="${T - 9}" text-anchor="end" class="chart-dim">下沉 (m)</text>
            <text x="${L + 92}" y="${T - 9}" text-anchor="start" class="chart-dim">距离 (m)</text>
            ${legend}
        </svg>`;
    }

    function clipCoordLabel() {
        const { axis, pos } = state.clip;
        if (axis === 'x') return `X ≈ ${fmt(37428072.485 + pos * 6400, 1)} m`;
        if (axis === 'y') return `Y ≈ ${fmt(4300144.085 + pos * 4500, 1)} m`;
        return `Z ≈ ${fmt(1167.17 + pos * 126.17, 2)} m`;
    }

    function buildClipSvg() {
        const clip = state.clip;
        const W = 460, H = 212;
        const pos01 = (clip.pos + 1) / 2;
        let art = '';
        if (clip.axis === 'y') {
            const x = 82, y = 46, w = 300, h = 112;
            const cutY = y + h - pos01 * h;
            const keepTop = clip.keep === 'positive';
            const shade = keepTop
                ? `<rect x="${x}" y="${y}" width="${w}" height="${Math.max(0, cutY - y)}" fill="rgba(87,222,244,.12)"></rect>`
                : `<rect x="${x}" y="${cutY}" width="${w}" height="${Math.max(0, y + h - cutY)}" fill="rgba(87,222,244,.12)"></rect>`;
            art = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="rgba(8,18,30,.5)" stroke="rgba(169,188,205,.35)"></rect>
                ${shade}
                <line x1="${x - 8}" y1="${cutY}" x2="${x + w + 8}" y2="${cutY}" stroke="#e5b65a" stroke-width="1.2" stroke-dasharray="5 4"></line>
                <text x="${x + w + 12}" y="${cutY + 3}" class="chart-gold">Z ${clipCoordLabel()}</text>
                <text x="${x + 6}" y="${y + h + 18}" class="chart-dim">高程剖面 · 上方为高</text>
                <text x="${x + 6}" y="${y + 12}" class="chart-dim">保留侧：${keepTop ? '高程较高' : '高程较低'}</text>`;
        } else {
            const x = 76, y = 38, w = 300, h = 126;
            if (clip.axis === 'x') {
                const cutX = x + pos01 * w;
                const keepRight = clip.keep === 'positive';
                const shade = keepRight
                    ? `<rect x="${cutX}" y="${y}" width="${Math.max(0, x + w - cutX)}" height="${h}" fill="rgba(87,222,244,.12)"></rect>`
                    : `<rect x="${x}" y="${y}" width="${Math.max(0, cutX - x)}" height="${h}" fill="rgba(87,222,244,.12)"></rect>`;
                art = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="rgba(8,18,30,.5)" stroke="rgba(169,188,205,.35)"></rect>
                    ${shade}
                    <line x1="${cutX}" y1="${y - 8}" x2="${cutX}" y2="${y + h + 8}" stroke="#e5b65a" stroke-width="1.2" stroke-dasharray="5 4"></line>
                    <text x="${cutX + 4}" y="${y - 12}" class="chart-gold">X 剖切</text>
                    <text x="${x + 6}" y="${y + h + 18}" class="chart-dim">平面图 · 保留侧：${keepRight ? 'X 较大（东）' : 'X 较小（西）'}</text>`;
            } else {
                const cutY = y + pos01 * h;
                const keepBottom = clip.keep === 'positive';
                const shade = keepBottom
                    ? `<rect x="${x}" y="${cutY}" width="${w}" height="${Math.max(0, y + h - cutY)}" fill="rgba(87,222,244,.12)"></rect>`
                    : `<rect x="${x}" y="${y}" width="${w}" height="${Math.max(0, cutY - y)}" fill="rgba(87,222,244,.12)"></rect>`;
                art = `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="rgba(8,18,30,.5)" stroke="rgba(169,188,205,.35)"></rect>
                    ${shade}
                    <line x1="${x - 8}" y1="${cutY}" x2="${x + w + 8}" y2="${cutY}" stroke="#e5b65a" stroke-width="1.2" stroke-dasharray="5 4"></line>
                    <text x="${x + w + 6}" y="${cutY - 5}" class="chart-gold">Y 剖切</text>
                    <text x="${x + 6}" y="${y + h + 18}" class="chart-dim">平面图 · 保留侧：${keepBottom ? 'Y 较大（南）' : 'Y 较小（北）'}</text>`;
            }
            art += `<text x="${x + w / 2}" y="${y + h + 18}" text-anchor="middle" class="chart-dim" opacity="0">.</text>
                <g stroke="rgba(169,188,205,.3)" stroke-width="0.7">
                    <line x1="${x - 10}" y1="${y + h / 2}" x2="${x - 2}" y2="${y + h / 2}"></line>
                    <line x1="${x + w / 2}" y1="${y - 8}" x2="${x + w / 2}" y2="${y}"></line>
                </g>`;
        }
        return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="三轴剖切示意">
            ${art}
            <text x="${W - 12}" y="18" text-anchor="end" class="${clip.active ? 'chart-gold' : 'chart-dim'}">
                ${clip.active ? '剖切已启用' : '剖切未启用'}
            </text>
            <text x="16" y="${H - 10}" class="chart-dim">${clipCoordLabel()} · 保留${clip.keep === 'positive' ? '正向' : '负向'}</text>
        </svg>`;
    }

    function buildMeasureSvg() {
        const W = 460, H = 212;
        const x = 58, y = 34, w = 320, h = 132;
        const pointMap = [
            [[0.26, 0.72], [0.7, 0.28]],
            [[0.38, 0.42], [0.82, 0.62]],
        ];
        const records = state.measure.records;
        const lines = records.map((record, index) => {
            const [p1, p2] = pointMap[index % pointMap.length];
            const p1x = x + p1[0] * w, p1y = y + p1[1] * h;
            const p2x = x + p2[0] * w, p2y = y + p2[1] * h;
            return `<g opacity="${index === 0 ? 1 : 0.45}">
                <line x1="${p1x}" y1="${p1y}" x2="${p2x}" y2="${p2y}" stroke="#e5b65a" stroke-width="1.4"></line>
                <circle cx="${p1x}" cy="${p1y}" r="4" fill="#07131f" stroke="#57def4" stroke-width="1.3"></circle>
                <circle cx="${p2x}" cy="${p2y}" r="4" fill="#07131f" stroke="#ff9f6e" stroke-width="1.3"></circle>
                <text x="${p1x - 5}" y="${p1y - 8}" class="chart-mono">P1</text>
                <text x="${p2x + 7}" y="${p2y - 6}" class="chart-mono">P2</text>
                <text x="${(p1x + p2x) / 2 + 6}" y="${(p1y + p2y) / 2 - 6}" class="chart-gold">${record.dist.toFixed(2)} m</text>
            </g>`;
        }).join('');
        return `<svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid meet" role="img" aria-label="测距示意">
            <rect x="${x}" y="${y}" width="${w}" height="${h}" fill="rgba(8,18,30,.45)" stroke="rgba(169,188,205,.32)"></rect>
            <g stroke="rgba(87,222,244,.08)">
                ${[1, 2, 3, 4, 5, 6].map((n) => `<line x1="${x + n * w / 7}" y1="${y}" x2="${x + n * w / 7}" y2="${y + h}"></line>`).join('')}
                ${[1, 2, 3].map((n) => `<line x1="${x}" y1="${y + n * h / 4}" x2="${x + w}" y2="${y + n * h / 4}"></line>`).join('')}
            </g>
            ${lines || `<text x="${x + w / 2}" y="${y + h / 2}" text-anchor="middle" class="chart-dim">暂无测量记录</text>`}
            <text x="${x}" y="${y + h + 19}" class="chart-dim">俯视示意 · 工程坐标 · 20× 显示倍率</text>
            <text x="${W - 12}" y="18" text-anchor="end" class="chart-dim">${records.length} 条记录</text>
        </svg>`;
    }
    /* ---------------------------------------------------------------------
       8. Three.js 分层地质块（本地 vendor，不依赖网络）
       --------------------------------------------------------------------- */
    const BOUNDARY_BASE = (() => {
        let y = 4.15;
        const arr = [y];
        LAYERS.forEach((layer) => {
            y -= layer.frac * 8;
            arr.push(y);
        });
        return arr;
    })();

    function boundaryY(index, x, z) {
        const undulation = 0.13 * Math.sin(x * 0.5 + index * 0.8) * Math.cos(z * 0.42 - index * 0.5)
            + 0.05 * Math.sin((x + z) * 0.9 + index * 1.7);
        return BOUNDARY_BASE[index] + undulation * (index === 0 ? 0.65 : 1);
    }

    function supportsWebGL() {
        try {
            const canvas = document.createElement('canvas');
            return Boolean(window.WebGLRenderingContext && (canvas.getContext('webgl') || canvas.getContext('experimental-webgl')));
        } catch (error) {
            return false;
        }
    }

    function showFallback(reason) {
        const host = $('#sceneHost');
        if (host) host.innerHTML = '';
        const fallback = $('#sceneFallback');
        if (fallback) {
            fallback.hidden = false;
            const stack = $('#fallbackStack');
            if (stack) {
                stack.innerHTML = LAYERS.map((layer, index) =>
                    `<div class="fb-layer" style="top:${index * 21}px;background:${layer.color};opacity:.94"></div>`).join('');
            }
            const note = fallback.querySelector('.fallback-note');
            if (note && reason) note.textContent = reason;
        }
    }

    function createLayerGeometry(index) {
        const NX = 44, NZ = 32;
        const x0 = -6, x1 = 6, z0 = -4.4, z1 = 4.4;
        const positions = [];
        const indices = [];
        const rowLength = NX + 1;
        const columnLength = NZ + 1;
        const topFn = (x, z) => boundaryY(index, x, z) + 0.006;
        const bottomFn = (x, z) => boundaryY(index + 1, x, z) - 0.006;

        for (let j = 0; j <= NZ; j += 1) {
            const z = z0 + (z1 - z0) * j / NZ;
            for (let i = 0; i <= NX; i += 1) {
                const x = x0 + (x1 - x0) * i / NX;
                positions.push(x, topFn(x, z), z);
            }
        }
        const topOffset = positions.length / 3;
        for (let j = 0; j <= NZ; j += 1) {
            const z = z0 + (z1 - z0) * j / NZ;
            for (let i = 0; i <= NX; i += 1) {
                const x = x0 + (x1 - x0) * i / NX;
                positions.push(x, bottomFn(x, z), z);
            }
        }
        for (let j = 0; j < NZ; j += 1) {
            for (let i = 0; i < NX; i += 1) {
                const a = j * rowLength + i;
                const b = a + 1;
                const c = a + rowLength;
                const d = c + 1;
                indices.push(a, c, b, b, c, d);
                const ba = topOffset + a, bb = topOffset + b, bc = topOffset + c, bd = topOffset + d;
                indices.push(ba, bb, bc, bb, bd, bc);
            }
        }

        const addSide = (a, b, c, d) => {
            const offset = positions.length / 3;
            positions.push(...a, ...b, ...c, ...d);
            indices.push(offset, offset + 1, offset + 2, offset + 1, offset + 3, offset + 2);
        };
        const xs = Array.from({ length: NX + 1 }, (_, i) => x0 + (x1 - x0) * i / NX);
        const zs = Array.from({ length: NZ + 1 }, (_, j) => z0 + (z1 - z0) * j / NZ);
        for (let i = 0; i < NX; i += 1) {
            addSide(
                [xs[i], topFn(xs[i], z0), z0], [xs[i + 1], topFn(xs[i + 1], z0), z0],
                [xs[i], bottomFn(xs[i], z0), z0], [xs[i + 1], bottomFn(xs[i + 1], z0), z0],
            );
            addSide(
                [xs[i], topFn(xs[i], z1), z1], [xs[i + 1], topFn(xs[i + 1], z1), z1],
                [xs[i], bottomFn(xs[i], z1), z1], [xs[i + 1], bottomFn(xs[i + 1], z1), z1],
            );
        }
        for (let j = 0; j < NZ; j += 1) {
            addSide(
                [x0, topFn(x0, zs[j]), zs[j]], [x0, topFn(x0, zs[j + 1]), zs[j + 1]],
                [x0, bottomFn(x0, zs[j]), zs[j]], [x0, bottomFn(x0, zs[j + 1]), zs[j + 1]],
            );
            addSide(
                [x1, topFn(x1, zs[j]), zs[j]], [x1, topFn(x1, zs[j + 1]), zs[j + 1]],
                [x1, bottomFn(x1, zs[j]), zs[j]], [x1, bottomFn(x1, zs[j + 1]), zs[j + 1]],
            );
        }

        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        geometry.setIndex(indices);
        geometry.computeVertexNormals();
        geometry.computeBoundingSphere();
        return geometry;
    }

    function createLayerOutline(index) {
        const segments = [];
        const pushSegment = (a, b) => segments.push(a.x, a.y, a.z, b.x, b.y, b.z);
        const N = 28;
        const corners = [
            [-6, -4.4], [6, -4.4], [6, 4.4], [-6, 4.4],
        ];
        const perimeter = (boundaryIndex, yOffset) => {
            const points = [];
            for (let edge = 0; edge < 4; edge += 1) {
                const start = corners[edge];
                const end = corners[(edge + 1) % 4];
                for (let step = 0; step < N; step += 1) {
                    const t = step / N;
                    const x = start[0] + (end[0] - start[0]) * t;
                    const z = start[1] + (end[1] - start[1]) * t;
                    points.push(new THREE.Vector3(x, boundaryY(boundaryIndex, x, z) + yOffset, z));
                }
            }
            for (let point = 0; point < points.length; point += 1) {
                pushSegment(points[point], points[(point + 1) % points.length]);
            }
            return points;
        };
        const topPoints = perimeter(index, 0.012);
        const bottomPoints = perimeter(index + 1, -0.012);
        for (let corner = 0; corner < 4; corner += 1) {
            pushSegment(topPoints[corner * N], bottomPoints[corner * N]);
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(segments, 3));
        const material = new THREE.LineBasicMaterial({
            color: 0xa8d4e8,
            transparent: true,
            opacity: 0.3,
            depthWrite: false,
        });
        return new THREE.LineSegments(geometry, material);
    }

    function initScene() {
        if (!window.THREE) {
            showFallback('Three.js 未加载，已显示静态分层示意。');
            return;
        }
        if (!supportsWebGL()) {
            showFallback('当前环境未启用 WebGL，已显示静态分层示意。');
            return;
        }
        const host = $('#sceneHost');
        if (!host) return;
        try {
            buildThreeScene(host);
        } catch (error) {
            console.error('[v2-mock] Three.js 初始化失败', error);
            showFallback('3D 场景初始化失败，已显示静态分层示意。');
        }
    }

    function buildThreeScene(host) {
        const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' });
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.outputEncoding = THREE.sRGBEncoding;
        renderer.toneMapping = THREE.NoToneMapping;
        renderer.localClippingEnabled = true;
        renderer.domElement.setAttribute('aria-label', '锦界煤矿简化八层地质块，可旋转缩放');
        host.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        scene.fog = new THREE.FogExp2(0x08111d, 0.014);

        const camera = new THREE.PerspectiveCamera(42, 1, 0.1, 300);
        const target = new THREE.Vector3(0, 0.1, 0);
        const orbit = { theta: 0.82, phi: 1.02, radius: 26, tTheta: 0.82, tPhi: 1.02, tRadius: 26 };

        scene.add(new THREE.HemisphereLight(0xd8ecff, 0x0a1420, 0.55));
        const keyLight = new THREE.DirectionalLight(0xfff7ec, 0.56);
        keyLight.position.set(9, 13, 10);
        scene.add(keyLight);
        const rimLight = new THREE.DirectionalLight(0x57def4, 0.18);
        rimLight.position.set(-10, 5, -9);
        scene.add(rimLight);
        const warmLight = new THREE.DirectionalLight(0xe5b65a, 0.05);
        warmLight.position.set(2, -7, 5);
        scene.add(warmLight);

        const strataGroup = new THREE.Group();
        const boreholeGroup = new THREE.Group();
        const roadwayGroup = new THREE.Group();
        const faceGroup = new THREE.Group();
        scene.add(strataGroup, boreholeGroup, roadwayGroup, faceGroup);

        const layerRefs = [];
        const layerMeshes = [];
        LAYERS.forEach((layer) => {
            const geometry = createLayerGeometry(LAYERS.indexOf(layer));
            const material = new THREE.MeshLambertMaterial({
                color: new THREE.Color(layer.color),
                side: THREE.DoubleSide,
                transparent: false,
                opacity: 1,
                depthWrite: true,
                polygonOffset: true,
                polygonOffsetFactor: 1,
                polygonOffsetUnits: 1,
            });
            const mesh = new THREE.Mesh(geometry, material);
            mesh.userData.code = layer.code;
            const outline = createLayerOutline(LAYERS.indexOf(layer));
            strataGroup.add(mesh, outline);
            layerRefs.push({ mesh, outline, code: layer.code });
            layerMeshes.push(mesh);
        });

        const grid = new THREE.GridHelper(30, 30, 0x1d4a63, 0x10293a);
        grid.position.y = -4.08;
        grid.material.transparent = true;
        grid.material.opacity = 0.55;
        scene.add(grid);

        // B—B′ 剖面线：金色虚线，仅作为全景提示
        const bbrMarkers = [];
        const bbrPoints = [];
        for (let i = 0; i <= 60; i += 1) {
            const x = -5.7 + 11.4 * i / 60;
            bbrPoints.push(new THREE.Vector3(x, boundaryY(0, x, 0.25) + 0.09, 0.25));
        }
        // 用细管代替细线，保证在高 DPI 下也能看清 B—B′ 走向
        const bbrCurve = new THREE.CatmullRomCurve3(bbrPoints);
        const bbrLine = new THREE.Mesh(
            new THREE.TubeGeometry(bbrCurve, 120, 0.022, 5, false),
            new THREE.MeshBasicMaterial({ color: 0xffd166, transparent: true, opacity: 0.95, depthTest: false }),
        );
        bbrLine.renderOrder = 3;
        scene.add(bbrLine);
        [-5.7, 5.7].forEach((x) => {
            const marker = new THREE.Mesh(
                new THREE.SphereGeometry(0.075, 10, 8),
                new THREE.MeshBasicMaterial({ color: 0xffd166 }),
            );
            marker.position.set(x, boundaryY(0, x, 0.25) + 0.1, 0.25);
            scene.add(marker);
            bbrMarkers.push(marker);
        });

        // 12 个示意钻孔：孔口与竖向孔柱，与资源树眼睛联动
        const boreholePositions = [
            [-4.9, -3.1], [-3.5, -1.6], [-4.4, 1.7], [-2.3, 3.0], [-1.3, -2.9], [0.1, -0.7],
            [1.5, 2.5], [2.7, 0.5], [3.6, -2.7], [4.5, 1.2], [0.9, 3.3], [4.9, 3.2],
        ];
        const boreholeMaterial = new THREE.MeshStandardMaterial({
            color: 0x8fe6ff, emissive: 0x1d5b6d, emissiveIntensity: 0.55,
            transparent: true, opacity: 0.42, roughness: 0.35, metalness: 0.1,
            depthTest: false, depthWrite: false,
        });
        const boreholeRefs = new Map();
        BOREHOLES.forEach((name, index) => {
            const [x, z] = boreholePositions[index];
            const top = boundaryY(0, x, z);
            const bottom = boundaryY(8, x, z) + 0.08;
            const height = top - bottom;
            const holeGroup = new THREE.Group();
            const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.032, 0.032, height, 6, 1), boreholeMaterial);
            shaft.position.set(x, (top + bottom) / 2, z);
            const collar = new THREE.Mesh(new THREE.SphereGeometry(0.065, 8, 6), boreholeMaterial);
            collar.position.set(x, top + 0.04, z);
            holeGroup.add(shaft, collar);
            holeGroup.renderOrder = 2;
            collar.renderOrder = 2;
            shaft.renderOrder = 2;
            boreholeGroup.add(holeGroup);
            boreholeRefs.set(name, holeGroup);
        });

        // 巷道：三条简化曲线，加载后与地层同场
        const roadwayMaterial = new THREE.MeshBasicMaterial({
            color: 0x41e6ff, transparent: true, opacity: 0.8,
            depthTest: false, depthWrite: false,
        });
        const roadwayPaths = [
            [[-5.4, -2.9], [-2.8, -2.1], [0.4, -1.2], [3.2, -0.8], [5.2, 0.3]],
            [[-5.1, 2.7], [-2.5, 1.9], [0.2, 1.4], [2.8, 1.8], [5.0, 2.5]],
            [[-1.2, -3.8], [-0.8, -2.0], [-0.5, 0], [0.1, 2.0], [0.5, 3.8]],
        ];
        roadwayPaths.forEach((path) => {
            const points = path.map(([x, z]) => new THREE.Vector3(x, boundaryY(6, x, z) + 0.55, z));
            const curve = new THREE.CatmullRomCurve3(points);
            const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 40, 0.045, 5, false), roadwayMaterial);
            tube.renderOrder = 2;
            roadwayGroup.add(tube);
        });

        // 5 个示例工作面：金色半透明面片，落在煤3-1 顶面附近
        const faceData = [
            { name: '2201 综采工作面', x: -3.4, z: 1.2, w: 3.0, d: 1.8, rot: 0.14 },
            { name: '2202 综采工作面', x: 0.2, z: -1.4, w: 2.7, d: 1.7, rot: -0.2 },
            { name: '2301 综掘工作面', x: 3.2, z: 1.0, w: 3.1, d: 1.8, rot: 0.1 },
            { name: '2101 综采工作面', x: -1.6, z: 3.1, w: 2.5, d: 1.5, rot: 0.3 },
            { name: '2302 综掘工作面', x: 3.4, z: -2.7, w: 2.7, d: 1.6, rot: -0.1 },
        ];
        const faceMaterial = new THREE.MeshBasicMaterial({
            color: 0xffb347, transparent: true, opacity: 0.34, side: THREE.DoubleSide,
            depthWrite: false, depthTest: false,
        });
        const faceLineMaterial = new THREE.LineBasicMaterial({
            color: 0xffd166, transparent: true, opacity: 0.9, depthTest: false,
        });
        const faceRefs = new Map();
        faceData.forEach((face) => {
            const plane = new THREE.PlaneGeometry(face.w, face.d);
            const mesh = new THREE.Mesh(plane, faceMaterial);
            mesh.position.set(face.x, boundaryY(6, face.x, face.z) + 0.22, face.z);
            mesh.rotation.x = -Math.PI / 2;
            mesh.rotation.z = face.rot;
            const border = new THREE.LineSegments(new THREE.EdgesGeometry(plane), faceLineMaterial);
            border.renderOrder = 3;
            mesh.add(border);
            mesh.renderOrder = 2;
            faceGroup.add(mesh);
            faceRefs.set(face.name, mesh);
        });

        const clipPlane = new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0);
        const clipNormal = new THREE.Vector3();

        const raycaster = new THREE.Raycaster();
        const pointer = new THREE.Vector2();
        let dragging = false;
        let lastX = 0;
        let lastY = 0;
        let moved = 0;
        const canvas = renderer.domElement;

        const updateCamera = () => {
            const sinPhi = Math.sin(orbit.phi);
            camera.position.set(
                target.x + orbit.radius * sinPhi * Math.cos(orbit.theta),
                target.y + orbit.radius * Math.cos(orbit.phi),
                target.z + orbit.radius * sinPhi * Math.sin(orbit.theta),
            );
            camera.lookAt(target);
        };

        const applyClipPlane = () => {
            const half = state.clip.axis === 'x' ? 6 : state.clip.axis === 'y' ? 4 : 4.4;
            const value = state.clip.pos * half;
            const direction = state.clip.keep === 'positive' ? 1 : -1;
            clipNormal.set(0, 0, 0);
            clipNormal[state.clip.axis] = direction;
            clipPlane.normal.copy(clipNormal);
            clipPlane.constant = -direction * value;
        };

        const applySceneState = () => {
            applyClipPlane();
            layerRefs.forEach(({ mesh, outline, code }) => {
                const material = mesh.material;
                const opacity = effOpacity(code);
                material.color.set(effColor(code));
                material.opacity = opacity;
                material.transparent = opacity < 0.999;
                material.depthWrite = opacity > 0.985;
                material.wireframe = effWire(code);
                const useClip = state.clip.active && effClip(code);
                if (material.userData.clipOn !== useClip) {
                    material.clippingPlanes = useClip ? [clipPlane] : null;
                    material.userData.clipOn = useClip;
                    material.needsUpdate = true;
                }
                const selected = state.selectedLayer === code;
                material.emissive.set(selected ? 0x0a4f60 : effColor(code));
                material.emissiveIntensity = selected ? 0.55 : 0.035;
                mesh.visible = state.groups.strata.visible && state.overrides[code].visible && opacity > 0.005;
                outline.visible = mesh.visible && effEdges(code);
                const lightLayer = textColorFor(LAYER_MAP[code].color) === '#101b28';
                outline.material.opacity = selected ? 0.85 : 0.42;
                outline.material.color.set(selected ? 0x57def4 : lightLayer ? 0x182a38 : 0xa8d4e8);
                if (outline.material.userData.clipOn !== useClip) {
                    outline.material.clippingPlanes = useClip ? [clipPlane] : null;
                    outline.material.userData.clipOn = useClip;
                    outline.material.needsUpdate = true;
                }
            });
            boreholeRefs.forEach((group, name) => {
                group.visible = state.groups.boreholes.loaded && state.groups.boreholes.visible && !state.boreholeHidden.has(name);
            });
            roadwayGroup.visible = state.groups.roadways.loaded && state.groups.roadways.visible;
            faceGroup.visible = state.groups.faces.loaded && state.groups.faces.visible;
            faceRefs.forEach((mesh, name) => {
                mesh.visible = state.groups.faces.loaded && state.groups.faces.visible && !state.faceHidden.has(name);
            });
            // 剖切时隐藏 B—B′ 全景注记，避免虚线悬在切面外
            bbrLine.visible = !state.clip.active;
            bbrMarkers.forEach((marker) => { marker.visible = !state.clip.active; });
            // 辅助对象与地层共用剖切平面，避免裁掉地层后孔柱/巷道仍悬在切面外
            [boreholeMaterial, roadwayMaterial, faceMaterial, faceLineMaterial].forEach((material) => {
                const useClip = state.clip.active;
                if (material.userData.clipOn !== useClip) {
                    material.clippingPlanes = useClip ? [clipPlane] : null;
                    material.userData.clipOn = useClip;
                    material.needsUpdate = true;
                }
            });
        };

        const resize = () => {
            const width = host.clientWidth;
            const height = host.clientHeight;
            if (!width || !height) return;
            renderer.setSize(width, height, false);
            camera.aspect = width / height;
            camera.updateProjectionMatrix();
        };

        const setView = (name) => {
            const views = {
                iso: { theta: 0.82, phi: 1.02, radius: 26 },
                top: { theta: 0.82, phi: 0.13, radius: 27 },
                front: { theta: Math.PI / 2, phi: 1.34, radius: 26 },
            };
            const view = views[name] || views.iso;
            orbit.tTheta = view.theta;
            orbit.tPhi = view.phi;
            orbit.tRadius = view.radius;
        };

        const pickAt = (event) => {
            const rect = canvas.getBoundingClientRect();
            pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
            pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
            raycaster.setFromCamera(pointer, camera);
            const candidates = layerMeshes.filter((mesh) => mesh.visible && effOpacity(mesh.userData.code) > 0.01);
            return raycaster.intersectObjects(candidates, false);
        };

        const updateHover = (event) => {
            const el = $('#sceneHover');
            if (dragging) {
                if (el) el.hidden = true;
                return;
            }
            const hits = pickAt(event);
            if (hits.length) {
                const code = hits[0].object.userData.code;
                if (el) {
                    el.hidden = false;
                    el.textContent = `${code} · ${LAYER_MAP[code].name} · 点击编辑属性`;
                }
                canvas.style.cursor = 'pointer';
            } else {
                if (el) el.hidden = true;
                canvas.style.cursor = 'grab';
            }
        };

        canvas.addEventListener('pointerdown', (event) => {
            if (event.button !== 0) return;
            dragging = true;
            moved = 0;
            lastX = event.clientX;
            lastY = event.clientY;
            canvas.setPointerCapture(event.pointerId);
            canvas.style.cursor = 'grabbing';
        });
        canvas.addEventListener('pointermove', (event) => {
            if (dragging) {
                const dx = event.clientX - lastX;
                const dy = event.clientY - lastY;
                lastX = event.clientX;
                lastY = event.clientY;
                moved += Math.abs(dx) + Math.abs(dy);
                orbit.tTheta -= dx * 0.006;
                orbit.tPhi = clamp(orbit.tPhi - dy * 0.005, 0.14, 1.45);
                const el = $('#sceneHover');
                if (el) el.hidden = true;
                return;
            }
            updateHover(event);
        });
        canvas.addEventListener('pointerup', (event) => {
            if (!dragging) return;
            dragging = false;
            canvas.style.cursor = 'grab';
            if (moved < 5) {
                const hits = pickAt(event);
                if (hits.length) selectLayer(hits[0].object.userData.code);
            }
        });
        canvas.addEventListener('pointerleave', () => {
            const el = $('#sceneHover');
            if (el) el.hidden = true;
            if (!dragging) canvas.style.cursor = 'grab';
        });
        canvas.addEventListener('wheel', (event) => {
            event.preventDefault();
            orbit.tRadius = clamp(orbit.tRadius * (1 + event.deltaY * 0.0012), 9, 34);
        }, { passive: false });
        canvas.addEventListener('contextmenu', (event) => event.preventDefault());

        const resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(host);
        resize();

        sceneApi = { apply: applySceneState, setView, resize };

        const animate = () => {
            requestAnimationFrame(animate);
            orbit.theta += (orbit.tTheta - orbit.theta) * 0.12;
            orbit.phi += (orbit.tPhi - orbit.phi) * 0.12;
            orbit.radius += (orbit.tRadius - orbit.radius) * 0.12;
            updateCamera();
            renderer.render(scene, camera);
        };

        applySceneState();
        animate();
    }
    /* ---------------------------------------------------------------------
       9. 交互
       --------------------------------------------------------------------- */
    state.section = { boreholes: true, fill: true };

    function syncScene() {
        if (sceneApi) sceneApi.apply();
    }

    function switchModule(module) {
        if (state.module === module) return;
        state.module = module;
        if (!(module === 'analysis' && state.tool === 'clip')) state.clip.active = false;
        renderAll();
        syncScene();
    }

    function setTool(id) {
        if (!TOOL_MAP[id]) return;
        state.tool = id;
        state.module = 'analysis';
        state.clip.active = id === 'clip';
        renderAll();
        syncScene();
        if (id === 'clip') toast('示例：剖切平面已启用，拖动右侧滑杆可实时裁切地层块。');
    }

    function selectLayer(code) {
        if (!LAYER_MAP[code]) return;
        state.selectedLayer = code;
        state.tab = 'object';
        syncScene();
        renderLegend();
        if (state.module === 'model') {
            renderLeft();
            renderRight();
        }
    }

    function setStage(index) {
        const stage = clamp(Number(index), 0, 3);
        state.settlement.stage = stage;
        updateStageUI();
    }

    function updateStageUI() {
        const stage = state.settlement.stage;
        $$('[data-stage]').forEach((button) => {
            const on = Number(button.dataset.stage) === stage;
            button.classList.toggle('is-active', on);
            button.setAttribute('aria-pressed', String(on));
        });
        $$('.stage-curve').forEach((path) => {
            const on = Number(path.dataset.curveStage) === stage;
            path.classList.toggle('is-current', on);
            path.setAttribute('stroke-width', on ? 2.5 : 1.1);
            path.setAttribute('stroke-opacity', on ? 1 : 0.36);
        });
        $$('.stage-fill').forEach((path) => {
            path.setAttribute('opacity', Number(path.dataset.curveStage) === stage ? 0.14 : 0);
        });
        $$('.js-stage-max').forEach((el) => { el.textContent = STAGE_MAX[stage].toFixed(3); });
        const range = $('#stageRange');
        if (range) {
            range.value = String(stage);
            range.style.setProperty('--val', `${stage / 3 * 100}%`);
        }
        if (state.module === 'analysis' && state.tool === 'settlement') {
            setResult('沉陷对比', `阶段 <b>${STAGE_MONTHS[stage]}</b> · 当前最大 <b>${STAGE_MAX[stage].toFixed(3)} m</b> · <span style="color:#ffc46b">模拟数据</span>`);
        }
    }

    function setVersion(version) {
        if (!VERSIONS[version]) return;
        state.version = version;
        const info = VERSIONS[version];
        $('#versionLabel').textContent = info.label;
        $('#activityText').textContent = info.activity;
        $('#activitySub').textContent = info.sub;
        $$('.version-item').forEach((item) => {
            const on = item.dataset.version === version;
            item.classList.toggle('is-current', on);
            item.setAttribute('aria-selected', String(on));
        });
        closeVersionMenu();
        renderAll();
        syncScene();
        toast(`示例：已切换到 <b>${info.label}</b>，不会重新加载真实模型。`);
    }

    function closeVersionMenu() {
        const menu = $('#versionMenu');
        const button = $('#versionBtn');
        if (menu) menu.hidden = true;
        if (button) button.setAttribute('aria-expanded', 'false');
    }

    function toggleVersionMenu() {
        const menu = $('#versionMenu');
        const button = $('#versionBtn');
        if (!menu || !button) return;
        const open = menu.hidden;
        menu.hidden = !open;
        button.setAttribute('aria-expanded', String(open));
    }

    function applyColor(color, rerender) {
        if (state.tab === 'category') state.category.color = color;
        else state.overrides[state.selectedLayer].color = color;
        syncScene();
        renderLegend();
        if (rerender) {
            renderRight();
        } else {
            const hex = $('#colorHex');
            if (hex) hex.textContent = color.toUpperCase();
            const cardSwatch = $('#rightBody .obj-card .swatch');
            if (cardSwatch && state.tab !== 'category') cardSwatch.style.setProperty('--c', color);
            $$('.color-chip').forEach((chip) => {
                chip.classList.toggle('is-active', chip.dataset.color.toLowerCase() === color.toLowerCase());
            });
        }
    }

    function resetColor() {
        if (state.tab === 'category') state.category.color = null;
        else state.overrides[state.selectedLayer].color = null;
        syncScene();
        renderLegend();
        renderRight();
        toast('已恢复目录原色（示例）。');
    }

    function toggleStyle(key) {
        const code = state.selectedLayer;
        const isCategory = state.tab === 'category';
        if (key === 'visible') {
            state.overrides[code].visible = !state.overrides[code].visible;
            syncScene();
            renderLegend();
            renderLeft();
            renderRight();
            renderResult();
            return;
        }
        if (key === 'clip-active') {
            state.clip.active = !state.clip.active;
            syncScene();
            renderRight();
            renderResult();
            toast(state.clip.active ? '示例：剖切平面已启用。' : '示例：剖切平面已关闭。');
            return;
        }
        if (key === 'cap') {
            state.clip.cap = !state.clip.cap;
            renderRight();
            renderResult();
            return;
        }
        if (key === 'wireframe' || key === 'edges' || key === 'clip') {
            if (isCategory) {
                state.category[key] = !state.category[key];
            } else {
                const current = key === 'wireframe' ? effWire(code) : key === 'edges' ? effEdges(code) : effClip(code);
                state.overrides[code][key] = !current;
            }
            syncScene();
            renderRight();
            renderResult();
        }
    }

    function toggleSample(key) {
        const button = document.querySelector(`[data-toggle="${key}"]`);
        if (!button) return;
        const next = button.getAttribute('aria-pressed') !== 'true';
        button.setAttribute('aria-pressed', String(next));
        if (key === 'section-boreholes') {
            state.section.boreholes = next;
            renderResult();
        } else if (key === 'section-fill') {
            state.section.fill = next;
            renderResult();
        }
    }

    function handleAction(action) {
        if (!action) return;
        if (action === 'reset-style') {
            if (state.tab === 'category') {
                state.category = { opacity: 1, color: null, wireframe: false, edges: true, clip: true };
            } else {
                state.overrides[state.selectedLayer] = { opacity: 1, color: null, wireframe: false, edges: null, clip: null, visible: true };
            }
            syncScene();
            renderLegend();
            renderLeft();
            renderRight();
            renderResult();
            toast('已重置当前作用域的可视参数（示例）。');
        } else if (action === 'reset-color') {
            resetColor();
        } else if (action === 'save-view') {
            toast('示例：个人视图已保存到会话草稿；正式版按用户与版本隔离持久化。');
        } else if (action === 'recalc-section') {
            if (state.sectionBusy) return;
            state.sectionBusy = true;
            renderResult();
            window.setTimeout(() => {
                state.sectionBusy = false;
                if (state.module === 'analysis' && state.tool === 'section') renderResult();
                toast('示例：剖面已按当前端点重算（8 对象 / 27 环），未调用分析服务。');
            }, 950);
        } else if (action === 'sample-vb') {
            setTool('virtual');
            toast('示例：已从 B—B′ 中点取样虚拟孔。');
        } else if (action === 'recalc-vb') {
            toast('示例：已按 IDW 最大 8 邻孔重新取样；正式版会请求同版本分析接口。');
        } else if (action === 'reset-settlement') {
            setStage(0);
            toast('示例：已回到阶段 0，场景恢复基线地表。');
        } else if (action === 'reset-clip') {
            state.clip = { active: false, axis: 'x', pos: 0.18, keep: 'positive', cap: true };
            syncScene();
            renderRight();
            renderResult();
            toast('已重置剖切平面。');
        } else if (action === 'focus-clip') {
            if (sceneApi) sceneApi.setView('front');
            $$('.vt-btn').forEach((button) => button.classList.toggle('is-on', button.dataset.view === 'front'));
            toast('示例：已切换到正视，便于查看 X 轴剖切面。');
        } else if (action === 'clear-measure') {
            state.measure.records = [];
            renderRight();
            renderResult();
            toast('测量记录已清空（示例）。');
        } else if (action === 'export-measure') {
            toast('示例：测距记录 CSV 将包含 P1/P2 工程坐标与工程距离。');
        } else if (action === 'export-section') {
            toast('示例：剖面 PNG 导出将在正式版接入。');
        }
    }

    function setResultExpanded(expanded) {
        const stage = $('#stage');
        const panel = $('#resultPanel');
        const button = $('#btnExpandResult');
        if (!stage || !panel) return;
        if (expanded) {
            state.lastBottom = Math.round(panel.getBoundingClientRect().height) || state.lastBottom;
            stage.style.setProperty('--bottom-h', '68%');
        } else {
            stage.style.setProperty('--bottom-h', `${state.lastBottom || 296}px`);
        }
        state.resultExpanded = expanded;
        const use = button && button.querySelector('use');
        if (use) use.setAttribute('href', expanded ? '#i-collapse' : '#i-expand');
        if (button) button.setAttribute('aria-pressed', String(expanded));
    }

    function bindEvents() {
        document.addEventListener('click', (event) => {
            const target = event.target;

            const versionButton = target.closest('#versionBtn');
            if (versionButton) {
                toggleVersionMenu();
                return;
            }
            const versionItem = target.closest('[data-version]');
            if (versionItem) {
                setVersion(versionItem.dataset.version);
                return;
            }

            const demo = target.closest('[data-demo]');
            if (demo) {
                if (demo.parentElement && demo.parentElement.classList.contains('seg-tabs')) {
                    Array.from(demo.parentElement.children).forEach((child) => child.classList.toggle('is-active', child === demo));
                }
                toast(`示例：<b>${demo.dataset.demo}</b> 仅作视觉演示，正式版将接入真实功能。`);
                return;
            }

            const railButton = target.closest('[data-module]');
            if (railButton) {
                switchModule(railButton.dataset.module);
                return;
            }

            const eyeGroup = target.closest('[data-eye-group]');
            if (eyeGroup) {
                const key = eyeGroup.dataset.eyeGroup;
                state.groups[key].visible = !state.groups[key].visible;
                syncScene();
                renderLegend();
                renderLeft();
                if (state.module === 'model') renderRight();
                renderResult();
                return;
            }

            const eyeLayer = target.closest('[data-eye-layer]');
            if (eyeLayer) {
                const code = eyeLayer.dataset.eyeLayer;
                state.overrides[code].visible = !state.overrides[code].visible;
                syncScene();
                renderLegend();
                renderLeft();
                if (state.module === 'model' && state.selectedLayer === code) renderRight();
                renderResult();
                return;
            }

            const eyeHole = target.closest('[data-eye-hole]');
            if (eyeHole) {
                const name = eyeHole.dataset.eyeHole;
                if (state.boreholeHidden.has(name)) state.boreholeHidden.delete(name);
                else state.boreholeHidden.add(name);
                syncScene();
                renderLeft();
                return;
            }

            const eyeFace = target.closest('[data-eye-face]');
            if (eyeFace) {
                if (eyeFace.disabled) return;
                const name = eyeFace.dataset.eyeFace;
                if (state.faceHidden.has(name)) state.faceHidden.delete(name);
                else state.faceHidden.add(name);
                syncScene();
                renderLeft();
                return;
            }

            const loadButton = target.closest('[data-load-group]');
            if (loadButton) {
                const key = loadButton.dataset.loadGroup;
                const group = state.groups[key];
                if (group.loading || group.loaded) return;
                group.loading = true;
                renderLeft();
                renderResult();
                window.setTimeout(() => {
                    group.loading = false;
                    group.loaded = true;
                    group.visible = true;
                    syncScene();
                    renderLeft();
                    renderResult();
                    toast('示例：工作面模型已加载并入场景（5 个示例面片）。');
                }, 800);
                return;
            }

            const groupHead = target.closest('[data-toggle-group]');
            if (groupHead) {
                const key = groupHead.dataset.toggleGroup;
                state.groups[key].open = !state.groups[key].open;
                renderLeft();
                return;
            }

            const layerRow = target.closest('[data-layer]');
            if (layerRow) {
                selectLayer(layerRow.dataset.layer);
                return;
            }

            const holeRow = target.closest('[data-hole]');
            if (holeRow) {
                toast(`示例：已选钻孔 <b>${holeRow.dataset.hole}</b>，正式版会联动孔口与层段柱。`);
                return;
            }

            const task = target.closest('[data-tool]');
            if (task) {
                setTool(task.dataset.tool);
                return;
            }

            const tab = target.closest('[data-tab]');
            if (tab) {
                state.tab = tab.dataset.tab;
                renderRight();
                return;
            }

            const colorChip = target.closest('[data-color]');
            if (colorChip) {
                applyColor(colorChip.dataset.color, true);
                return;
            }

            const toggle = target.closest('[data-toggle]');
            if (toggle) {
                const key = toggle.dataset.toggle;
                const sampleKeys = ['section-boreholes', 'section-fill', 'vb-estimated', 'vb-distance', 'st-baseline', 'st-picking'];
                if (sampleKeys.includes(key)) toggleSample(key);
                else toggleStyle(key);
                return;
            }

            const stageButton = target.closest('[data-stage]');
            if (stageButton) {
                setStage(Number(stageButton.dataset.stage));
                return;
            }

            const axisButton = target.closest('[data-axis]');
            if (axisButton) {
                state.clip.axis = axisButton.dataset.axis;
                state.clip.active = true;
                syncScene();
                renderRight();
                renderResult();
                return;
            }

            const keepButton = target.closest('[data-keep]');
            if (keepButton) {
                state.clip.keep = keepButton.dataset.keep;
                syncScene();
                renderRight();
                renderResult();
                return;
            }

            const viewButton = target.closest('[data-view]');
            if (viewButton) {
                const view = viewButton.dataset.view;
                if (sceneApi) sceneApi.setView(view === 'reset' ? 'iso' : view);
                $$('.vt-btn').forEach((button) => button.classList.toggle('is-on', button === viewButton));
                return;
            }

            const actionButton = target.closest('[data-action]');
            if (actionButton) {
                handleAction(actionButton.dataset.action);
                return;
            }

            if (target.closest('#legendToggle')) {
                state.legendCollapsed = !state.legendCollapsed;
                const legend = $('#sceneLegend');
                if (legend) legend.classList.toggle('is-collapsed', state.legendCollapsed);
                return;
            }

            if (target.closest('#btnExpandResult')) {
                setResultExpanded(!state.resultExpanded);
                return;
            }

            if (!target.closest('#versionPicker')) closeVersionMenu();
        });

        document.addEventListener('input', (event) => {
            const target = event.target;
            if (target.id === 'groupSearch') {
                applySearchFilter();
            } else if (target.id === 'opacityRange') {
                const value = Number(target.value);
                target.style.setProperty('--val', `${value}%`);
                const output = $('#opacityOut');
                if (output) output.textContent = `${value}%`;
                const meta = $('#rightBody .js-opacity-meta');
                if (meta) meta.textContent = `${value}%`;
                if (state.tab === 'category') state.category.opacity = value / 100;
                else state.overrides[state.selectedLayer].opacity = value / 100;
                syncScene();
                renderLegend();
            } else if (target.id === 'colorInput') {
                applyColor(target.value, false);
            } else if (target.id === 'clipRange') {
                const value = Number(target.value);
                state.clip.pos = value / 100;
                state.clip.active = true;
                target.style.setProperty('--val', `${(value + 100) / 2}%`);
                const output = $('#clipOut');
                if (output) output.textContent = `${Math.round((value + 100) / 2)}%`;
                const coord = $('#clipCoord');
                if (coord) coord.textContent = clipCoordLabel();
                syncScene();
                renderResult();
            } else if (target.id === 'stageRange') {
                setStage(Number(target.value));
            }
        });

        document.addEventListener('change', (event) => {
            const target = event.target;
            if (['sectionHalf', 'sectionKeep', 'stExaggeration', 'vbMethod', 'vbNeighbors'].includes(target.id)) {
                toast('示例参数已更新；正式版会在确认后重新请求分析结果。');
            }
        });

        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') {
                closeVersionMenu();
                const hover = $('#sceneHover');
                if (hover) hover.hidden = true;
            }
            const tag = (event.target.tagName || '').toLowerCase();
            if (['input', 'select', 'textarea'].includes(tag)) return;
            if (event.key === '1') switchModule('model');
            if (event.key === '2') switchModule('analysis');
            if (event.key === '3') switchModule('stats');
        });

        bindSplitter();
        let resizeTimer = null;
        window.addEventListener('resize', () => {
            window.clearTimeout(resizeTimer);
            resizeTimer = window.setTimeout(() => {
                if (state.module === 'analysis' && state.tool === 'section') renderResult();
            }, 160);
        });
    }

    function bindSplitter() {
        const splitter = $('#splitter');
        const stage = $('#stage');
        const panel = $('#resultPanel');
        if (!splitter || !stage || !panel) return;
        let drag = null;

        splitter.addEventListener('pointerdown', (event) => {
            if (event.button !== 0) return;
            event.preventDefault();
            drag = { y: event.clientY, height: panel.getBoundingClientRect().height };
            splitter.classList.add('is-dragging');
            splitter.setPointerCapture(event.pointerId);
            if (state.resultExpanded) {
                state.resultExpanded = false;
                const use = $('#btnExpandResult use');
                if (use) use.setAttribute('href', '#i-expand');
            }
        });
        const move = (event) => {
            if (!drag) return;
            const max = Math.max(180, stage.clientHeight - 180);
            const height = clamp(drag.height + drag.y - event.clientY, 140, max);
            stage.style.setProperty('--bottom-h', `${Math.round(height)}px`);
            state.lastBottom = Math.round(height);
        };
        const finish = () => {
            if (!drag) return;
            drag = null;
            splitter.classList.remove('is-dragging');
        };
        window.addEventListener('pointermove', move);
        window.addEventListener('pointerup', finish);
        splitter.addEventListener('keydown', (event) => {
            if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
            event.preventDefault();
            const current = panel.getBoundingClientRect().height;
            const next = clamp(current + (event.key === 'ArrowUp' ? 20 : -20), 140, Math.max(180, stage.clientHeight - 180));
            stage.style.setProperty('--bottom-h', `${Math.round(next)}px`);
            state.lastBottom = Math.round(next);
            if (state.resultExpanded) {
                state.resultExpanded = false;
                const use = $('#btnExpandResult use');
                if (use) use.setAttribute('href', '#i-expand');
            }
        });
    }

    init();
})();

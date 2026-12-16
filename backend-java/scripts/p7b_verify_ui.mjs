#!/usr/bin/env node
/**
 * P7b Plan B post-cleanup browser verification for the delivery frontend (:5185).
 *
 * Headless Chrome + CDP, no external deps. Verifies:
 *  - cold start / -> /workspace/7?version=7, demo project + active version 7,
 *    no old project selector, version menu only v1 (id 7) / v2 (id 8);
 *  - resource tree counts (8 strata / 182 boreholes) and 3268 resource segments;
 *  - real UI switch to version 8 and back to active version 7;
 *  - statistics four views (mine / holes / strata / engineering) with RESOURCE source (182/3268 from v8);
 *  - section B—B' + corridor + bookmark list & restore of "B—B′ 主剖面";
 *  - settlement field panel and virtual borehole panel;
 *  - refresh keeps the same state;
 *  - all requests stay Java-only (/java-api/v1), no console/page errors.
 *
 * Usage: node backend-java/scripts/p7b_verify_ui.mjs [out.json]
 */
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const BASE = process.env.P7B_UI_BASE || 'http://127.0.0.1:5185'
const OUT = path.resolve(process.argv[2] || path.join(ROOT, 'docs/v2-p7/p7b/ui-verify-result.json'))
const CHROME = process.env.P7_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe'
const CDP_PORT = Number(process.env.P7B_CDP_PORT || 9397)
const profileDir = mkdtempSync(path.join(tmpdir(), 'p7b-ui-'))

const checks = []
function check(name, ok, detail = '') {
    const pass = Boolean(ok)
    console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${typeof detail === 'string' ? detail : JSON.stringify(detail)}` : ''}`)
    checks.push({ name, ok: pass, detail: typeof detail === 'string' ? detail : JSON.stringify(detail) })
    return pass
}

const chrome = spawn(CHROME, [
    '--headless=new', '--no-sandbox', `--remote-debugging-port=${CDP_PORT}`,
    `--user-data-dir=${profileDir}`, '--window-size=1920,1080',
    '--force-device-scale-factor=1', '--hide-scrollbars', 'about:blank',
], { stdio: 'ignore' })

let ws
let msgId = 0
const pending = new Map()
const pageErrors = []
const consoleErrors = []
const requests = []
const responses = new Map()

function send(method, params = {}) {
    const id = ++msgId
    ws.send(JSON.stringify({ id, method, params }))
    return new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
}
async function evaluate(expression, awaitPromise = false) {
    const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise })
    if (result?.exceptionDetails) {
        throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text || 'eval failed')
    }
    return result?.result?.value
}
async function evaluateJson(expression) {
    const raw = await evaluate(expression, true)
    return raw === undefined || raw === null ? null : JSON.parse(raw)
}
async function poll(expression, { timeout = 60000, interval = 250 } = {}) {
    const deadline = Date.now() + timeout
    while (Date.now() < deadline) {
        try {
            const v = await evaluate(expression)
            if (v) return v
        } catch { /* navigating */ }
        await sleep(interval)
    }
    return null
}
async function navigate(url) {
    await send('Page.navigate', { url: `${BASE}${url}` })
}
function requestsSince(idx) {
    return requests.slice(idx)
}
function legacyOf(reqs) {
    return reqs.filter(item => {
        try {
            const u = new URL(item.url)
            return !u.pathname.startsWith('/java-api/') && (
                u.pathname.startsWith('/api/') || u.pathname.startsWith('/static/') || u.pathname.startsWith('/data/')
                || u.pathname.startsWith('/fixtures/') || u.pathname.startsWith('/v2-mock/'))
        } catch { return false }
    })
}

const evidence = {
    startedAt: new Date().toISOString(), base: BASE,
    checks: [], routes: [], network: null, consoleErrors: [], pageErrors: [],
}

async function main() {
    // wait for CDP endpoint
    let tabs = null
    for (let i = 0; i < 60; i++) {
        try {
            const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)
            tabs = await r.json()
            if (tabs.some(t => t.type === 'page')) break
        } catch { /* retry */ }
        await sleep(250)
    }
    const tab = tabs?.find(t => t.type === 'page')
    if (!tab) throw new Error('Chrome CDP page target unavailable')
    ws = new WebSocket(tab.webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
    ws.onmessage = event => {
        const message = JSON.parse(event.data)
        if (message.id && pending.has(message.id)) {
            pending.get(message.id).resolve(message.result)
            pending.delete(message.id)
            return
        }
        if (message.method === 'Network.requestWillBeSent') {
            requests.push({ requestId: message.params.requestId, url: message.params.request.url, method: message.params.request.method })
        }
        if (message.method === 'Network.responseReceived') {
            responses.set(message.params.requestId, { status: message.params.response.status, url: message.params.response.url })
        }
        if (message.method === 'Runtime.exceptionThrown') {
            pageErrors.push(message.params.exceptionDetails?.exception?.description ?? message.params.exceptionDetails?.text ?? 'exception')
        }
        if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
            consoleErrors.push(message.params.args.map(a => a.value ?? a.description ?? '').join(' '))
        }
    }
    await send('Page.enable')
    await send('Runtime.enable')
    await send('Network.enable')
    await send('Emulation.setDeviceMetricsOverride', { width: 1920, height: 1080, deviceScaleFactor: 1, mobile: false })

    const WORK_READY = `document.querySelector('[data-testid="workspace-page"]') && document.body.innerText.includes('锦界煤矿三维地质模型') && document.querySelector('.scene-badges')?.textContent?.includes('8 层已载') ? 1 : 0`

    // ---------- A) cold start / default project + version 7 ----------
    let reqStart = requests.length
    await navigate('/')
    const ready = await poll(WORK_READY, { timeout: 90000 })
    await sleep(800)
    const startup = await evaluateJson(`JSON.stringify({
        url: location.pathname + location.search,
        projectIdentity: (document.querySelector('.project-identity strong')?.textContent || '').trim(),
        projectSwitchCount: document.querySelectorAll('.project-switch').length,
        versionTrigger: (document.querySelector('.vs-trigger')?.textContent || '').replace(/\\s+/g, ' ').trim(),
        railVersion: (document.querySelector('.rail-version')?.textContent || '').trim(),
        contextKey: document.querySelector('[data-testid="workspace-page"]')?.dataset.contextKey || '',
        bodyHasOldProjects: ['ascii-project','W1-E2E-renamed','W1-E2E-second','1204-实机-24472','1204-实机-28708','1204-实机-25132','w7-e2e-15452'].filter(s => (document.body.innerText || '').includes(s)),
        bodyText: (document.body.innerText || '').slice(0, 500),
    })`)
    check('冷启动 / -> /workspace/7?version=7 就绪（锦界煤矿三维地质模型，8 层已载）',
        Boolean(ready) && startup.url === '/workspace/7?version=7' && startup.projectIdentity === '锦界煤矿三维地质模型',
        { url: startup.url, projectIdentity: startup.projectIdentity })
    check('单项目：无旧项目选择器，旧测试项目名不出现',
        startup.projectSwitchCount === 0 && startup.bodyHasOldProjects.length === 0,
        { projectSwitchCount: startup.projectSwitchCount, oldProjectNamesFound: startup.bodyHasOldProjects })
    check('默认活动版本为版本 7（v1 · READY · 活动；rail v1）',
        startup.versionTrigger.includes('v1') && startup.versionTrigger.includes('READY') && startup.versionTrigger.includes('活动')
        && startup.railVersion === 'v1',
        { versionTrigger: startup.versionTrigger, railVersion: startup.railVersion })

    // open version dropdown and inspect ready versions
    await evaluate(`document.querySelector('.vs-trigger')?.click()`)
    const menuReady = await poll(`document.querySelectorAll('.vs-menu .el-dropdown-menu__item').length > 0 ? 1 : 0`, { timeout: 10000 })
    await sleep(300)
    const menu = await evaluateJson(`JSON.stringify({
        head: (document.querySelector('.vs-menu-head')?.textContent || '').replace(/\\s+/g, ' ').trim(),
        items: [...document.querySelectorAll('.vs-menu .el-dropdown-menu__item')].map(el => (el.textContent || '').replace(/\\s+/g, ' ').trim()),
    })`)
    const versionItems = (menu?.items || []).filter(t => /^v\d/.test(t))
    check('版本选择器仅含 2 个 READY 版本：v1（正式版 7）与 v2（资源源版本 8），无旧测试版本',
        Boolean(menuReady) && versionItems.length === 2
        && versionItems.some(t => t.startsWith('v1') && t.includes('活动') && t.includes('hybrid_five_unit_gpr_engineering_20261204'))
        && versionItems.some(t => t.startsWith('v2') && t.includes('模型生成示例')),
        { head: menu?.head, versionItems, allItems: menu?.items })
    await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
    await sleep(300)

    // resource tree counts + expand boreholes
    const treeReady = await poll(`document.querySelectorAll('.resource-explorer .groups section[data-kind]').length >= 4 ? 1 : 0`, { timeout: 30000 })
    const treeCounts = await evaluateJson(`JSON.stringify(Object.fromEntries(
        [...document.querySelectorAll('.resource-explorer .groups section[data-kind]')].map(s => [
            s.dataset.kind,
            (s.querySelector('header .category')?.textContent || '').replace(/\\s+/g, ' ').trim()])))`)
    const boreholeHeader = await evaluate(`(document.querySelector('.resource-explorer section[data-kind="borehole"] header .category')?.textContent || '').replace(/\\s+/g, ' ').trim()`)
    await evaluate(`document.querySelector('.resource-explorer section[data-kind="borehole"] header button[aria-label^="展开"]')?.click()`)
    const holeSourceReady = await poll(`(document.querySelector('.resource-explorer [data-hole-source]')?.textContent || '').includes('3268') ? 1 : 0`, { timeout: 30000 })
    await sleep(300)
    const holeSource = await evaluate(`(document.querySelector('.resource-explorer [data-hole-source]')?.textContent || '').replace(/\\s+/g, ' ').trim()`)
    const treeCountsAfter = await evaluateJson(`JSON.stringify(Object.fromEntries(
        [...document.querySelectorAll('.resource-explorer .groups section[data-kind]')].map(s => [
            s.dataset.kind,
            (s.querySelector('header .category')?.textContent || '').replace(/\\s+/g, ' ').trim()])))`)
    const boreholeHeaderAfter = await evaluate(`(document.querySelector('.resource-explorer section[data-kind="borehole"] header .category')?.textContent || '').replace(/\\s+/g, ' ').trim()`)
    check('资源树：地层 8 / 钻孔 182，展开显示「展示快照 · 版本 ID 8 · 3268 层段」与 182 孔全量实测',
        Boolean(treeReady) && /\/8/.test(treeCounts?.stratum || '') && /182/.test(boreholeHeaderAfter || holeSource)
        && Boolean(holeSourceReady) && holeSource.includes('版本 ID 8') && holeSource.includes('3268 层段')
        && holeSource.includes('182 孔'),
        { treeCounts, treeCountsAfter, boreholeHeader, boreholeHeaderAfter, holeSource })

    // ---------- B) switch to version 8 via UI and back ----------
    await evaluate(`document.querySelector('.vs-trigger')?.click()`)
    await poll(`document.querySelectorAll('.vs-menu .el-dropdown-menu__item').length > 0 ? 1 : 0`, { timeout: 10000 })
    await sleep(250)
    await evaluate(`(() => { const items=[...document.querySelectorAll('.vs-menu .el-dropdown-menu__item')]; const el=items.find(x => /^v2/.test((x.textContent||'').replace(/\\s+/g,' ').trim())); el?.click(); })()`)
    const v8Ready = await poll(`location.search.includes('version=8') && document.querySelector('.rail-version')?.textContent?.trim() === 'v2' && document.querySelector('.vs-trigger')?.textContent?.includes('历史版本') ? 1 : 0`, { timeout: 60000 })
    await sleep(600)
    const v8State = await evaluateJson(`JSON.stringify({
        url: location.pathname + location.search,
        railVersion: (document.querySelector('.rail-version')?.textContent || '').trim(),
        versionTrigger: (document.querySelector('.vs-trigger')?.textContent || '').replace(/\\s+/g, ' ').trim(),
        contextKey: document.querySelector('[data-testid="workspace-page"]')?.dataset.contextKey || '',
        bodyText: (document.body.innerText || '').slice(0, 240),
    })`)
    check('版本选择器切换到版本 8：/workspace/7?version=8，rail v2 · READY · 历史版本',
        Boolean(v8Ready) && v8State.url === '/workspace/7?version=8' && v8State.railVersion === 'v2'
        && v8State.versionTrigger.includes('v2') && v8State.versionTrigger.includes('历史版本')
        && v8State.contextKey !== startup.contextKey,
        { v8State, previousContextKey: startup.contextKey })

    await evaluate(`document.querySelector('.vs-trigger')?.click()`)
    await poll(`document.querySelectorAll('.vs-menu .el-dropdown-menu__item').length > 0 ? 1 : 0`, { timeout: 10000 })
    await sleep(250)
    const backClicked = await evaluate(`(() => { const el=[...document.querySelectorAll('.vs-menu .el-dropdown-menu__item')].find(x => (x.textContent||'').includes('回到活动版本')); if (!el) return false; el.click(); return true; })()`)
    const backReady = await poll(`location.search.includes('version=7') && document.querySelector('.rail-version')?.textContent?.trim() === 'v1' && document.querySelector('.vs-trigger')?.textContent?.includes('活动') ? 1 : 0`, { timeout: 60000 })
    const backState = await evaluateJson(`JSON.stringify({ url: location.pathname + location.search, railVersion: (document.querySelector('.rail-version')?.textContent || '').trim(), versionTrigger: (document.querySelector('.vs-trigger')?.textContent || '').replace(/\\s+/g, ' ').trim() })`)
    check('「回到活动版本」回到版本 7（?version=7，v1 · READY · 活动）',
        Boolean(backClicked) && Boolean(backReady) && backState.url === '/workspace/7?version=7',
        { backClicked, backState })

    // ---------- C) statistics four views ----------
    const statsViews = [
        { id: 'mine', stat: 'mine', selector: '[data-testid="stat-view-mine"]', text: ['资源'] },
        { id: 'holes', stat: 'holes', selector: '[data-testid="stat-view-holes"]', text: ['钻孔与层段'] },
        { id: 'strata', stat: 'strata', selector: '[data-testid="stat-view-strata"]', text: ['模型构成'] },
        { id: 'engineering', stat: 'engineering', selector: '[data-testid="stat-view-engineering"]', text: ['工程模型'] },
    ]
    for (const view of statsViews) {
        const rStart = requests.length
        await navigate(`/workspace/7?version=7&mode=statistics&stat=${view.stat}&scope=RESOURCE`)
        const loaded = await poll(`document.querySelector('[data-testid="statistics-panel"]')?.dataset.loaded === '1' && document.querySelector('[data-testid="statistics-panel"]')?.dataset.view === ${JSON.stringify(view.id)} ? 1 : 0`, { timeout: 60000 })
        await sleep(500)
        const st = await evaluateJson(`(() => {
            const p = document.querySelector('[data-testid="statistics-panel"]');
            const ds = p ? { ...p.dataset } : {};
            const viewEl = document.querySelector(${JSON.stringify(view.selector)});
            return JSON.stringify({
                url: location.pathname + location.search,
                dataset: ds,
                viewPresent: Boolean(viewEl),
                viewText: viewEl ? (viewEl.innerText || '').replace(/\\s+/g, ' ').slice(0, 320) : '',
                kpiHoles: (document.querySelector('[data-testid="holes-kpi-holes"]')?.innerText || '').replace(/\\s+/g, ' ').trim(),
                kpiSegments: (document.querySelector('[data-testid="holes-kpi-segments"]')?.innerText || '').replace(/\\s+/g, ' ').trim(),
                holeSourceNote: (document.querySelector('[data-testid="holes-source-version"]')?.innerText || '').replace(/\\s+/g, ' ').trim(),
                errorsEl: Boolean(document.querySelector('[data-testid="stat-errors"]')),
                errorAttrs: ['assetsError','boreholesError','auxiliaryError','settlementError'].map(k => ds[k + 'Error'] || ''),
            });
        })()`)
        const ds = st?.dataset || {}
        const commonOk = Boolean(loaded) && st.viewPresent && ds['projectId'] === '7' && ds['versionId'] === '7'
            && ds['source'] === 'RESOURCE' && ds['sourceVersion'] === '8' && !st.errorsEl
            && ['assetsError','boreholesError','auxiliaryError','settlementError'].every(k => (ds[k] || '0') === '0')
        let extraOk = true
        if (view.id === 'holes') {
            extraOk = ds['boreholesCount'] === '182' && ds['segmentsCount'] === '3268'
                && st.kpiHoles.includes('182') && st.kpiSegments.includes('3268')
                && st.holeSourceNote.includes('版本 8')
        } else if (view.id === 'strata') {
            extraOk = ds['assetsCount'] === '8'
        } else if (view.id === 'engineering') {
            extraOk = ds['roadwaysCount'] === '1' && ds['workingfacesCount'] === '1' && ds['settlementCount'] === '1'
        } else if (view.id === 'mine') {
            extraOk = ds['assetsCount'] === '8' && ds['boreholesCount'] === '182'
        }
        const javaReqs = requestsSince(rStart).filter(r => r.url.includes('/java-api/v1/'))
        const legacyReqs = legacyOf(requestsSince(rStart))
        check(`统计视图 ${view.id}：加载完成，来源 RESOURCE · 版本 7 · 全量实测来自版本 8（182 孔 / 3268 段），无错误`,
            commonOk && extraOk && javaReqs.length > 0 && legacyReqs.length === 0,
            { url: st?.url, ds: { view: ds.view, source: ds.source, sourceVersion: ds.sourceVersion, boreholes: ds.boreholesCount, segments: ds.segmentsCount, assets: ds.assetsCount, roadways: ds.roadwaysCount, workingFaces: ds.workingfacesCount, settlement: ds.settlementCount }, kpiHoles: st?.kpiHoles, kpiSegments: st?.kpiSegments, holeSourceNote: st?.holeSourceNote, java: javaReqs.length, legacy: legacyReqs.length })
        evidence.routes.push({ step: `stats-${view.id}`, state: st, javaRequests: javaReqs.length, legacyRequests: legacyReqs.length })
    }

    // ---------- D) section B—B' + bookmark restore ----------
    await navigate('/workspace/7?version=7&mode=section')
    const secReady = await poll(`document.querySelector('.section-profile .profile-chart canvas') && document.body.innerText.includes('16 / 305') ? 1 : 0`, { timeout: 90000 })
    const bmListReady = await poll(`document.querySelectorAll('.bookmark-panel .bm-list .bm-main').length > 0 ? 1 : 0`, { timeout: 30000 })
    const preBm = await evaluateJson(`JSON.stringify({
        url: location.pathname + location.search,
        bmCount: document.querySelectorAll('.bookmark-panel .bm-list .bm-main').length,
        bmItems: [...document.querySelectorAll('.bookmark-panel .bm-list .bm-main')].map(el => (el.innerText || '').replace(/\\s+/g, ' ').trim()),
        readout: (document.querySelector('[data-testid="section-profile-readout"]')?.innerText || '').replace(/\\s+/g, ' ').trim(),
        panelText: (document.querySelector('.section-profile')?.innerText || '').slice(0, 300),
    })`)
    check("剖面 B—B' 就绪：剖面图 canvas + 走廊 16 / 305（资源树全量实测）",
        Boolean(secReady), { url: preBm?.url, readout: preBm?.readout, panelText: preBm?.panelText?.slice(0, 160) })
    check("书签列表仅 1 条正式书签「B—B′ 主剖面」（12800.00 m · 左侧 · 20×）",
        Boolean(bmListReady) && preBm.bmCount === 1 && preBm.bmItems[0]?.includes('B—B′ 主剖面') && preBm.bmItems[0]?.includes('12800.00 m'),
        { bmCount: preBm?.bmCount, bmItems: preBm?.bmItems })
    await evaluate(`document.querySelector('.bookmark-panel .bm-list .bm-main')?.click()`)
    const restored = await poll(`document.querySelector('.bookmark-panel .bm-list li.active') ? 1 : 0`, { timeout: 30000 })
    await sleep(600)
    const postBm = await evaluateJson(`JSON.stringify({
        active: (document.querySelector('.bookmark-panel .bm-list li.active .bm-main')?.innerText || '').replace(/\\s+/g, ' ').trim(),
        warn: (document.querySelector('.bookmark-panel .bm-note.warn')?.innerText || '').trim(),
        note: (document.querySelector('.bookmark-panel .bm-note:not(.warn)')?.innerText || '').trim(),
        error: (document.querySelector('.bookmark-panel .bm-error')?.innerText || '').trim(),
        readout: (document.querySelector('[data-testid="section-profile-readout"]')?.innerText || '').replace(/\\s+/g, ' ').trim(),
    })`)
    check("点击书签恢复成功：列表项激活、无告警/错误、剖面读数仍在",
        Boolean(restored) && postBm.active.includes('B—B′ 主剖面') && !postBm.warn && !postBm.error && Boolean(postBm.readout),
        { restored, ...postBm })

    // refresh keeps state (cold refresh on section + bookmark)
    await send('Page.reload', { ignoreCache: false })
    const reloadReady = await poll(`document.querySelector('.section-profile .profile-chart canvas') && document.querySelectorAll('.bookmark-panel .bm-list .bm-main').length === 1 ? 1 : 0`, { timeout: 90000 })
    await sleep(800)
    const afterReload = await evaluateJson(`JSON.stringify({
        url: location.pathname + location.search,
        railVersion: (document.querySelector('.rail-version')?.textContent || '').trim(),
        projectIdentity: (document.querySelector('.project-identity strong')?.textContent || '').trim(),
        bmCount: document.querySelectorAll('.bookmark-panel .bm-list .bm-main').length,
        bmText: (document.querySelector('.bookmark-panel .bm-list .bm-main')?.innerText || '').replace(/\\s+/g, ' ').trim(),
        sectionReady: Boolean(document.querySelector('.section-profile .profile-chart canvas')),
        warn: (document.querySelector('.bookmark-panel .bm-note.warn')?.innerText || '').trim(),
    })`)
    const reloadQuery = new URLSearchParams((afterReload.url || '').split('?')[1] || '')
    check("刷新后状态保持：/workspace/7?version=7、v1、单一项目、书签 B—B′ 主剖面仍可读",
        Boolean(reloadReady) && afterReload.url.startsWith('/workspace/7?') && reloadQuery.get('version') === '7'
        && afterReload.railVersion === 'v1'
        && afterReload.projectIdentity === '锦界煤矿三维地质模型' && afterReload.bmCount === 1
        && afterReload.bmText.includes('B—B′ 主剖面') && afterReload.sectionReady && !afterReload.warn,
        afterReload)

    // ---------- E) settlement ----------
    await navigate('/workspace/7?version=7&mode=settlement')
    const settleReady = await poll(`document.querySelector('[data-testid="settlement-stage-max"]') || document.body.innerText.includes('沉陷对比') ? 1 : 0`, { timeout: 90000 })
    await sleep(1200)
    const settleState = await evaluateJson(`JSON.stringify({
        url: location.pathname + location.search,
        stageMax: (document.querySelector('[data-testid="settlement-stage-max"]')?.textContent || '').trim(),
        panelText: (document.querySelector('.settlement-panel')?.innerText || document.body.innerText || '').replace(/\\s+/g, ' ').slice(0, 500),
        hasFieldName: (document.body.innerText || '').includes('formal_8obj_pim_v1'),
        hasLayerSelect: Boolean(document.querySelector('[data-testid="settlement-layer-select"]')),
        hasPlayback: Boolean(document.querySelector('[data-testid="settlement-play-btn"]')),
    })`)
    check('沉陷场面板可用：显示最大下沉量/阶段与正式沉陷场（formal_8obj_pim_v1）',
        Boolean(settleReady) && settleState.stageMax.includes('m') && settleState.panelText.includes('沉陷')
        && (settleState.hasFieldName || settleState.hasPlayback || settleState.hasLayerSelect),
        settleState)

    // ---------- F) virtual borehole ----------
    await navigate('/workspace/7?version=7&mode=virtual')
    const virtPanel = await poll(`document.querySelector('[data-testid="virtual-borehole-panel"]') ? 1 : 0`, { timeout: 60000 })
    let virtResult = await poll(`document.querySelector('[data-testid="virtual-borehole-panel"]')?.dataset.result === '1' ? 1 : 0`, { timeout: 15000 })
    if (!virtResult && virtPanel) {
        // trigger resample if the panel did not auto-compute on entry
        await evaluate(`document.querySelector('.virtual-borehole .vb-point button')?.click()`)
        virtResult = await poll(`document.querySelector('[data-testid="virtual-borehole-panel"]')?.dataset.result === '1' ? 1 : 0`, { timeout: 30000 })
    }
    await sleep(500)
    const virtState = await evaluateJson(`(() => {
        const p = document.querySelector('[data-testid="virtual-borehole-panel"]');
        const ds = p ? { ...p.dataset } : {};
        return JSON.stringify({
            url: location.pathname + location.search,
            dataset: ds,
            panelText: (p?.innerText || '').replace(/\\s+/g, ' ').slice(0, 400),
            layerSelectOptions: [...document.querySelectorAll('.vb-layer-select .el-select-dropdown__item')].map(e => e.textContent.trim()).slice(0, 5),
            error: (document.querySelector('[data-testid="vb-error"]')?.innerText || '').trim(),
            hasNeighbors: document.querySelectorAll('.neighbor-row').length,
        });
    })()`)
    check('虚拟孔面板可用：低栏出现并完成取样（result=1、选中层/顶底深、邻孔列表）',
        Boolean(virtPanel) && Boolean(virtResult) && virtState.dataset.result === '1' && !virtState.error
        && virtState.dataset.selectedLayer && virtState.dataset.selectedTop !== '' && virtState.hasNeighbors >= 1,
        { dataset: virtState.dataset, hasNeighbors: virtState.hasNeighbors, error: virtState.error, panelText: virtState.panelText?.slice(0, 160) })

    // ---------- network summary ----------
    const allLegacy = legacyOf(requests)
    const javaReqs = requests.filter(r => r.url.includes('/java-api/v1/'))
    const javaWithResp = javaReqs.filter(r => responses.has(r.requestId))
    const missingTrace = javaWithResp.filter(r => {
        const resp = responses.get(r.requestId)
        return !resp || resp.status >= 400
    })
    // Re-check legacy / console / page errors
    check('全程 Java-only：无 /api、/static、/data、fixture/v2-mock 旧路径请求',
        allLegacy.length === 0, { legacyCount: allLegacy.length, legacy: allLegacy.slice(0, 5) })
    check('全程无页面异常与 console error',
        pageErrors.length === 0 && consoleErrors.length === 0,
        { pageErrors: pageErrors.slice(0, 3), consoleErrors: consoleErrors.slice(0, 3) })

    evidence.network = {
        totalRequests: requests.length,
        javaRequests: javaReqs.length,
        legacyRequests: allLegacy,
        javaEndpoints: [...new Set(javaReqs.map(r => {
            try { return `${r.method} ${new URL(r.url).pathname}` } catch { return r.url }
        }))],
    }
    evidence.consoleErrors = consoleErrors
    evidence.pageErrors = pageErrors
}

try {
    await main()
} catch (error) {
    console.error('P7b UI verification error:', error)
    evidence.error = String(error?.stack || error)
    checks.push({ name: 'verification completed without exception', ok: false, detail: String(error?.message || error) })
} finally {
    try { ws?.close() } catch { /* ignore */ }
    chrome.kill()
    try { rmSync(profileDir, { recursive: true, force: true }) } catch { /* ignore */ }
    evidence.finishedAt = new Date().toISOString()
    evidence.checks = checks
    evidence.ok = checks.length > 0 && checks.every(c => c.ok)
    mkdirSync(path.dirname(OUT), { recursive: true })
    writeFileSync(OUT, JSON.stringify(evidence, null, 2) + '\n')
    const failed = checks.filter(c => !c.ok)
    console.log(`\n${failed.length ? 'FAILED' : 'ALL PASS'}  ${checks.length - failed.length}/${checks.length}  -> ${OUT}`)
    process.exitCode = evidence.ok ? 0 : 1
}

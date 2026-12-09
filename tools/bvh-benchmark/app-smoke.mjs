/**
 * F2 BVH 拾取加速 - 真实应用冒烟测试。
 *
 * 与 bench 页面的“同一份几何、两种 raycast”不同，这里跑的是真正的
 * GeoMine3D 应用（Vite 开发服务器 + /workspace/local 本地工作区）：
 *   1. 通过应用自己的 StratumModelLoader 加载合并地层 GLB；
 *   2. 走 ModelManager.addModel → bvh.ts 建树；
 *   3. 派发一次画布点击，验证 SelectionManager 能命中并选中业务对象；
 *   4. removeModel → ResourceTracker → BVH/几何释放，renderer.info 回落。
 *
 * 用法：node tools/bvh-benchmark/app-smoke.mjs [--headed]
 * 结果写到 docs/bvh-benchmark/raw/app-smoke-<时间>.json。
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startServer, REPO_ROOT } from './serve.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const FRONTEND_DIR = path.join(REPO_ROOT, 'GeoMine3D')
const OUT_DIR = path.join(REPO_ROOT, 'docs', 'bvh-benchmark', 'raw')
const HEADED = process.argv.includes('--headed')
const VITE_PORT = 5179

const CHROME_CANDIDATES = [
    process.env.CHROME_PATH,
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
].filter(Boolean)

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function findChrome() {
    for (const candidate of CHROME_CANDIDATES) {
        if (fs.existsSync(candidate)) return candidate
    }
    throw new Error(`找不到 Chrome/Edge，可用 CHROME_PATH 指定。已尝试：\n${CHROME_CANDIDATES.join('\n')}`)
}

async function waitForHttp(url, timeoutMs = 30000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        try {
            const response = await fetch(url)
            if (response.ok) return
        } catch { /* not ready */ }
        await sleep(300)
    }
    throw new Error(`等待 ${url} 超时`)
}

async function waitForDebuggerUrl(getStderr, timeoutMs = 20000) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
        const match = /DevTools listening on (ws:\/\/\S+)/.exec(getStderr())
        if (match) return match[1]
        await sleep(100)
    }
    throw new Error(`Chrome 未在 ${timeoutMs}ms 内开启 DevTools：\n${getStderr()}`)
}

async function connectCdp(wsUrl) {
    const socket = new WebSocket(wsUrl)
    await new Promise((resolve, reject) => {
        socket.onopen = resolve
        socket.onerror = (event) => reject(new Error(`CDP 连接失败: ${event.message || event}`))
    })
    let nextId = 0
    const pending = new Map()
    const listeners = new Map()
    socket.onmessage = (event) => {
        const message = JSON.parse(event.data)
        if (message.id && pending.has(message.id)) {
            pending.get(message.id)(message)
            pending.delete(message.id)
            return
        }
        for (const handler of listeners.get(message.method) || []) handler(message.params)
    }
    const send = (method, params = {}) => new Promise((resolve) => {
        const id = ++nextId
        pending.set(id, resolve)
        socket.send(JSON.stringify({ id, method, params }))
    })
    const on = (method, handler) => {
        if (!listeners.has(method)) listeners.set(method, [])
        listeners.get(method).push(handler)
    }
    return { socket, send, on }
}

async function evaluate(send, expression) {
    const response = await send('Runtime.evaluate', {
        expression,
        awaitPromise: true,
        returnByValue: true,
    })
    if (response.result?.exceptionDetails) {
        throw new Error(response.result.exceptionDetails.exception?.description
            || response.result.exceptionDetails.text)
    }
    return response.result?.result?.value
}

async function main() {
    const chromePath = findChrome()
    const staticServer = await startServer()
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'geomine3d-app-smoke-'))

    console.log('[app-smoke] 启动 Vite 开发服务器…')
    // 直接用 node 跑 vite，避免 Windows 上 npm.cmd 的 shell 兼容问题
    const vite = spawn(process.execPath, [
        path.join(FRONTEND_DIR, 'node_modules', 'vite', 'bin', 'vite.js'),
        '--port', String(VITE_PORT),
        '--strictPort',
        '--host', '127.0.0.1',
    ], { cwd: FRONTEND_DIR, stdio: ['ignore', 'pipe', 'pipe'] })
    let viteLog = ''
    vite.stdout.on('data', (chunk) => { viteLog += chunk.toString() })
    vite.stderr.on('data', (chunk) => { viteLog += chunk.toString() })

    const chrome = spawn(chromePath, [
        HEADED ? '--new-window' : '--headless=new',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-extensions',
        '--mute-audio',
        '--remote-debugging-port=0',
        `--user-data-dir=${userDataDir}`,
        '--window-size=1320,820',
        '--enable-precise-memory-info',
        '--js-flags=--expose-gc',
        '--disable-background-timer-throttling',
        '--disable-backgrounding-occluded-windows',
        '--disable-renderer-backgrounding',
        'about:blank',
    ], { stdio: ['ignore', 'ignore', 'pipe'] })
    let stderr = ''
    chrome.stderr.on('data', (chunk) => { stderr += chunk.toString() })

    let cdp = null
    try {
        await waitForHttp(`http://127.0.0.1:${VITE_PORT}/workspace/local`)
        console.log('[app-smoke] Vite 就绪，启动 Chrome…')

        const browserWs = await waitForDebuggerUrl(() => stderr)
        const httpBase = `http://${new URL(browserWs).host}`
        const pageUrl = `http://127.0.0.1:${VITE_PORT}/workspace/local`
        const target = await fetch(`${httpBase}/json/new?${encodeURIComponent(pageUrl)}`, { method: 'PUT' })
            .then((res) => res.json())
        cdp = await connectCdp(target.webSocketDebuggerUrl)
        const { send, on } = cdp
        on('Runtime.exceptionThrown', (params) => {
            console.error('[page error]', params.exceptionDetails?.exception?.description
                || params.exceptionDetails?.text)
        })
        await send('Runtime.enable')

        // 等应用挂载并安装 remote control 桥
        const deadline = Date.now() + 60000
        while (Date.now() < deadline) {
            const ready = await evaluate(send, 'Boolean(window.__geomine && document.querySelector("canvas"))')
            if (ready) break
            await sleep(300)
        }

        const glbUrl = `${staticServer.url}/static/models/web_package/model_combined.glb`
        const report = await evaluate(send, `(async () => {
            const module = await import('/src/three/loaders/StratumModelLoader.ts')
            const loader = new module.StratumModelLoader()
            const object = await loader.load({
                id: 'bvh-smoke',
                name: 'BVH 冒烟地层',
                fileUrl: ${JSON.stringify(glbUrl)},
                metadata: { local_coordinates: true, vertical_scale: 20, layer_colors: {}, layer_names: {} }
            })
            const modelManager = __geomine.handles.modelManager
            const renderer = __geomine.handles.rendererManager.renderer
            const snapshot = () => ({
                geometries: renderer.info.memory.geometries,
                bvh: __geomine.bvhStats(),
                models: modelManager.getAllModels().map(m => m.id),
            })

            const before = snapshot()
            modelManager.addModel({ id: 'bvh-smoke', name: 'BVH 冒烟地层', type: 'stratum', object })
            const model = modelManager.getModel('bvh-smoke')
            __geomine.setView({ azimuth: 45, elevation: 35, distanceFactor: 1.15 })
            await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            const afterAdd = snapshot()
            const bvhBuild = model?.bvh ?? null

            // 画布中心点击：相机正对模型中心，应能选中一个地层业务对象
            const canvas = document.querySelector('canvas')
            const rect = canvas.getBoundingClientRect()
            canvas.dispatchEvent(new MouseEvent('click', {
                clientX: rect.left + rect.width / 2,
                clientY: rect.top + rect.height / 2,
                bubbles: true,
            }))
            await new Promise(r => setTimeout(r, 150))
            const selected = __geomine.handles.store.selectedObject

            modelManager.removeModel('bvh-smoke')
            await new Promise(r => setTimeout(r, 150))
            const afterRemove = snapshot()

            return {
                before,
                afterAdd,
                afterRemove,
                bvhBuild: bvhBuild ? {
                    meshCount: bvhBuild.meshCount,
                    triangleCount: bvhBuild.triangleCount,
                    buildMs: Math.round(bvhBuild.buildMs * 100) / 100,
                } : null,
                clickSelection: selected ? { id: selected.id, name: selected.name, type: selected.type } : null,
            }
        })()`)

        const checks = {
            bvhBuiltForAllMeshes: Boolean(report.bvhBuild && report.bvhBuild.meshCount === 14),
            clickSelectedBusinessObject: Boolean(report.clickSelection?.type === 'stratum'),
            bvhReleasedOnRemove: report.afterRemove.bvh.liveGeometries === 0,
            geometriesBackToBaseline: report.afterRemove.geometries === report.before.geometries,
        }
        const result = {
            schema: 'geomine3d-f2-bvh-app-smoke/1',
            generatedAt: new Date().toISOString(),
            checks,
            passed: Object.values(checks).every(Boolean),
            report,
        }

        fs.mkdirSync(OUT_DIR, { recursive: true })
        const stamp = new Date().toISOString().replace(/[:.]/g, '-')
        const outFile = path.join(OUT_DIR, `app-smoke-${stamp}.json`)
        fs.writeFileSync(outFile, JSON.stringify(result, null, 2) + '\n', 'utf8')

        console.log(JSON.stringify({ checks, report }, null, 2))
        console.log(`\n[app-smoke] ${result.passed ? 'PASS' : 'FAIL'} · ${outFile}`)
        if (!result.passed) process.exitCode = 1
    } finally {
        try { cdp?.socket.close() } catch { /* ignore */ }
        chrome.kill()
        vite.kill()
        await staticServer.close()
        try { fs.rmSync(userDataDir, { recursive: true, force: true }) } catch { /* ignore */ }
        if (process.exitCode) console.error(viteLog.slice(-3000))
    }
}

main().catch((error) => {
    console.error('[app-smoke] FAILED', error)
    process.exitCode = 1
})

/**
 * U03 总览/论文截图冒烟用的 Java 后端替身。
 *
 * 只实现 U03 页面依赖的只读接口，数据是**人工构造的测试夹具**，不是论文证据：
 *   POST /api/v1/auth/login
 *   GET  /api/v1/projects
 *   GET  /api/v1/projects/{p}
 *   GET  /api/v1/projects/{p}/versions
 *   GET  /api/v1/projects/{p}/versions/{v}
 *   GET  /api/v1/projects/{p}/versions/{v}/assets
 *   GET  /api/v1/projects/{p}/versions/{v}/boreholes
 *   GET  /api/v1/projects/{p}/version-publications
 *   POST /api/v1/projects/{p}/analysis/section
 *   POST /api/v1/projects/{p}/analysis/virtual-borehole
 *
 * v7 有 8 对象 / 12 孔 / 268 段；v8 只有 3 对象 / 2 孔 / 5 段。
 * v7 的资产/钻孔响应故意延迟 1200ms，用于验证“切版本后旧响应不回填”。
 *
 * 运行：node tools/u03-mock-java.mjs
 * 端口：U03_MOCK_PORT（默认 18082）。
 */
import { createServer } from 'node:http'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const PORT = Number(process.env.U03_MOCK_PORT || 18082)
const PROJECT_ID = process.env.U03_MOCK_PROJECT_ID || '7'
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const FIXTURE = JSON.parse(readFileSync(
    path.join(ROOT, 'GeoMine3D', 'public', 'fixtures', 'section-bb-prime.json'), 'utf8'))

const ORIGIN = { x: 37428072.485, y: 4300144.085, z: 1149.6585127075148 }

const V7_ASSETS = [
    ['8f01', 'L01', 1, '风积砂层', '#E7D5AC'],
    ['8f02', 'L02', 2, '土层', '#B0815C'],
    ['8f03', 'U04F1', 3, '砂岩', '#E0AE55'],
    ['8f04', 'U04F2', 4, '粉砂岩', '#5AA9A0'],
    ['8f05', 'U04F3', 5, '泥岩', '#4C7099'],
    ['8f06', 'C22', 6, '局部煤2-2', '#8E7C92'],
    ['8f07', 'L06', 7, '煤3-1', '#33373D'],
    ['8f08', 'L07', 8, '下伏岩层', '#8B99A8'],
].map(([id, code, layerIndex, name, colorHex]) => ({
    id, modelVersionId: '7', code, layerIndex, name, kind: 'STRATUM', colorHex,
    renderSha256: `render-${code}`, shellSha256: `shell-${code}`, vtuSha256: null, sharedGeometry: true,
}))

const V8_ASSETS = [
    ['9e01', 'L01', 1, '风积砂层', '#E7D5AC'],
    ['9e02', 'L02', 2, '土层', '#B0815C'],
    ['9e03', 'L06', 3, '煤3-1', '#33373D'],
].map(([id, code, layerIndex, name, colorHex]) => ({
    id, modelVersionId: '8', code, layerIndex, name, kind: 'STRATUM', colorHex,
    renderSha256: `render-${code}-v8`, shellSha256: `shell-${code}-v8`, vtuSha256: null, sharedGeometry: false,
}))

function makeBoreholes(versionId, count, segmentTarget) {
    const holes = []
    let remaining = segmentTarget
    for (let i = 0; i < count; i += 1) {
        const segments = []
        const take = i === count - 1 ? remaining : Math.floor(segmentTarget / count)
        remaining -= take
        let depth = 0
        for (let s = 0; s < take; s += 1) {
            const thickness = 1.4 + ((i * 7 + s * 3) % 11) * 0.6
            segments.push({
                id: `${versionId}-${i}-${s}`,
                boreholeId: `${versionId}-${i}`,
                sequenceNo: s + 1,
                layerName: V8_ASSETS[(s + i) % V8_ASSETS.length][3],
                topDepthM: Number(depth.toFixed(2)),
                bottomDepthM: Number((depth + thickness).toFixed(2)),
                thicknessM: Number(thickness.toFixed(2)),
                topElevationM: Number((1205 - depth).toFixed(2)),
                bottomElevationM: Number((1205 - depth - thickness).toFixed(2)),
                colorHex: V7_ASSETS[(s + i) % V7_ASSETS.length][4],
                sourceRef: `sqlite:boreholes/${versionId}/${i}/${s}`,
            })
            depth += thickness
        }
        holes.push({
            id: `${versionId}-${i}`,
            modelVersionId: versionId,
            code: `J${101 + i * 2}`,
            name: `J${101 + i * 2}`,
            xM: 37421672.485 + (i + 0.5) * (12800 / count),
            yM: 4300144.085,
            collarZM: 1205 - (i % 5) * 2,
            totalDepthM: Number(depth.toFixed(2)),
            sourceRef: `sqlite:boreholes/${versionId}/${i}`,
            segments,
        })
    }
    return holes
}

const V7_HOLES = makeBoreholes('7', 12, 268)
const V8_HOLES = makeBoreholes('8', 2, 5)

const versions = [
    {
        id: '7', projectId: PROJECT_ID, versionNo: 7, label: 'U03 mock 正式包',
        state: 'READY', crsKey: 'CGCS2000-3-degree-GK-zone-37', originM: ORIGIN,
        displayZScale: 20, catalogSha256: 'mock-catalog-7',
        packageManifestSha256: 'mock-package-7', boreholeSnapshotSha256: 'mock-snapshot-7',
        sealedAt: '2026-12-04T08:00:00Z',
    },
    {
        id: '8', projectId: PROJECT_ID, versionNo: 8, label: 'U03 mock 历史版本',
        state: 'READY', crsKey: 'CGCS2000-3-degree-GK-zone-37', originM: ORIGIN,
        displayZScale: 20, catalogSha256: 'mock-catalog-8',
        packageManifestSha256: 'mock-package-8', boreholeSnapshotSha256: 'mock-snapshot-8',
        sealedAt: '2026-12-10T08:00:00Z',
    },
]

const projects = [{
    id: PROJECT_ID,
    name: 'U03 冒烟项目',
    description: '总览与论文截图自动化冒烟',
    crsKey: 'CGCS2000-3-degree-GK-zone-37',
    activeVersionId: '7',
    revision: 2,
    updatedAt: '2026-12-10T08:00:00Z',
    archivedAt: null,
}, {
    id: '9',
    name: 'U03 第二项目',
    description: '项目切换冒烟',
    crsKey: 'CGCS2000-3-degree-GK-zone-37',
    activeVersionId: '9',
    revision: 1,
    updatedAt: '2026-12-10T09:00:00Z',
    archivedAt: null,
}]

const publications = [
    {
        id: '1', projectId: PROJECT_ID, fromVersionId: null, toVersionId: '7',
        action: 'PUBLISH', actorId: '1', publishedAt: '2026-12-04T08:05:00Z', projectRevision: 1,
    },
    {
        id: '2', projectId: PROJECT_ID, fromVersionId: '7', toVersionId: '8',
        action: 'PUBLISH', actorId: '1', publishedAt: '2026-12-10T08:05:00Z', projectRevision: 2,
    },
]

function virtualBorehole(modelVersionId) {
    const names = [
        '风积砂', '土层', '砂岩', '粉砂岩', '泥岩', '2-2煤', '煤3-1', '下伏岩层',
    ]
    const layers = names.map((name, index) => {
        const top = 4 + index * 13.5
        const thickness = index === 6 ? 3.23 : 2.2 + (index % 3)
        return {
            layerName: name,
            topDepthM: Number(top.toFixed(2)),
            bottomDepthM: Number((top + thickness).toFixed(2)),
            thicknessM: Number(thickness.toFixed(2)),
            colorHex: V7_ASSETS[index % V7_ASSETS.length][4],
            sampleCount: 8,
            contributingNeighborCount: 8,
            sources: [{
                boreholeId: '7-0', segmentId: `7-0-${index}`,
                sourceRef: `sqlite:boreholes/7/0/${index}`,
            }],
        }
    })
    // 煤3-1 按论文口径 104.80 / 108.04 / 3.23
    layers[6] = {
        ...layers[6], layerName: '煤3-1', topDepthM: 104.8, bottomDepthM: 108.04, thicknessM: 3.23,
    }
    return {
        modelVersionId,
        crsKey: 'CGCS2000-3-degree-GK-zone-37',
        algorithmVersion: 'virtual_borehole/idw-p2/mock',
        point: { x: 37428072.485, y: 4300144.085 },
        maxNeighbors: 8,
        power: 2,
        usedNeighbors: 8,
        nearestDistanceM: 186.95,
        neighbors: Array.from({ length: 8 }, (_, index) => ({
            boreholeId: `7-${index}`,
            code: index === 0 ? 'J707' : `J${101 + index * 2}`,
            distanceM: index === 0 ? 186.95 : 200 + index * 40,
            sourceRef: `sqlite:boreholes/7/${index}`,
        })),
        layers,
    }
}

function sendJson(response, status, body) {
    const payload = JSON.stringify(body)
    response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload),
        'X-Trace-Id': 'u03-mock-trace',
    })
    response.end(payload)
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms))
}

const server = createServer(async (request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${PORT}`)
    const pathName = url.pathname
    console.log(`[u03-mock-java] ${request.method} ${pathName}`)

    if (request.method === 'POST' && pathName === '/api/v1/auth/login') {
        request.resume()
        return sendJson(response, 200, {
            data: {
                accessToken: 'u03-mock-token', tokenType: 'Bearer', expiresIn: 3600,
                user: { id: '1', username: 'u03', role: 'ADMIN' },
            },
        })
    }

    if (request.method === 'GET' && pathName === '/api/v1/projects') {
        return sendJson(response, 200, { data: projects, meta: { page: 1, pageSize: 20, total: projects.length } })
    }

    const projectMatch = /^\/api\/v1\/projects\/(\d+)$/.exec(pathName)
    if (request.method === 'GET' && projectMatch) {
        const found = projects.find(item => item.id === projectMatch[1])
        if (!found) return sendJson(response, 404, { code: 'PROJECT_NOT_FOUND', message: '项目不存在', traceId: 'u03-mock-trace' })
        return sendJson(response, 200, { data: found })
    }

    if (request.method === 'GET' && pathName === `/api/v1/projects/${PROJECT_ID}/versions`) {
        return sendJson(response, 200, { data: versions })
    }

    const versionMatch = new RegExp(`^/api/v1/projects/${PROJECT_ID}/versions/([^/]+)$`).exec(pathName)
    if (request.method === 'GET' && versionMatch) {
        const found = versions.find(item => item.id === versionMatch[1])
        if (!found) return sendJson(response, 404, { code: 'VERSION_NOT_FOUND', message: '版本不存在', traceId: 'u03-mock-trace' })
        return sendJson(response, 200, { data: found })
    }

    const assetMatch = new RegExp(`^/api/v1/projects/${PROJECT_ID}/versions/([^/]+)/assets$`).exec(pathName)
    if (request.method === 'GET' && assetMatch) {
        const versionId = assetMatch[1]
        // v7 延迟：验证切换版本后旧响应不回填
        if (versionId === '7') await delay(1200)
        return sendJson(response, 200, { data: versionId === '8' ? V8_ASSETS : V7_ASSETS })
    }

    const boreholeMatch = new RegExp(`^/api/v1/projects/${PROJECT_ID}/versions/([^/]+)/boreholes$`).exec(pathName)
    if (request.method === 'GET' && boreholeMatch) {
        const versionId = boreholeMatch[1]
        if (versionId === '7') await delay(1200)
        return sendJson(response, 200, { data: versionId === '8' ? V8_HOLES : V7_HOLES })
    }

    if (request.method === 'GET' && pathName === `/api/v1/projects/${PROJECT_ID}/version-publications`) {
        return sendJson(response, 200, { data: publications })
    }

    if (request.method === 'POST' && pathName === `/api/v1/projects/${PROJECT_ID}/analysis/section`) {
        let body = ''
        for await (const chunk of request) body += chunk
        const parsed = body ? JSON.parse(body) : {}
        await delay(120)
        return sendJson(response, 200, {
            data: {
                ...FIXTURE,
                modelVersionId: String(parsed.modelVersionId || '7'),
                a: parsed.a || FIXTURE.a,
                b: parsed.b || FIXTURE.b,
            },
        })
    }

    if (request.method === 'POST' && pathName === `/api/v1/projects/${PROJECT_ID}/analysis/virtual-borehole`) {
        let body = ''
        for await (const chunk of request) body += chunk
        const parsed = body ? JSON.parse(body) : {}
        await delay(80)
        return sendJson(response, 200, { data: virtualBorehole(String(parsed.modelVersionId || '7')) })
    }

    return sendJson(response, 404, {
        code: 'NOT_FOUND',
        message: `U03 mock 未实现: ${request.method} ${pathName}`,
        traceId: 'u03-mock-trace',
    })
})

server.listen(PORT, '127.0.0.1', () => {
    console.log(`[u03-mock-java] listening http://127.0.0.1:${PORT}/api/v1 (project ${PROJECT_ID})`)
})

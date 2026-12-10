/**
 * U02 上下文冒烟用的最小 Java 后端替身。
 *
 * 只实现版本上下文涉及的四类只读接口：
 *   POST /api/v1/auth/login
 *   GET  /api/v1/projects/{p}
 *   GET  /api/v1/projects/{p}/versions
 *   GET  /api/v1/projects/{p}/versions/{v}
 *   GET  /api/v1/projects/{p}/versions/{v}/assets   （返回空数组）
 *
 * 不实现分析接口：冒烟只验证路由、版本解析、URL 回写与切换清理，
 * 不伪造剖面/虚拟孔结果。
 *
 * 运行：node tools/u02-mock-java.mjs
 * 端口：U02_MOCK_PORT（默认 18081）。
 */
import { createServer } from 'node:http'

const PORT = Number(process.env.U02_MOCK_PORT || 18081)
const PROJECT_ID = process.env.U02_MOCK_PROJECT_ID || '7'

const versions = [
    {
        id: '7', projectId: PROJECT_ID, versionNo: 7, label: '12-04 正式包',
        state: 'READY', crsKey: 'CGCS2000-3-degree-GK-zone-37',
        originM: { x: 37428072.485, y: 4300144.085, z: 1149.6585127075148 },
        displayZScale: 20, catalogSha256: 'mock-catalog-7', packageManifestSha256: 'mock-package-7',
        boreholeSnapshotSha256: 'mock-snapshot-7', sealedAt: '2026-12-04T08:00:00Z',
    },
    {
        id: '8', projectId: PROJECT_ID, versionNo: 8, label: 'U02 冒烟候选',
        state: 'READY', crsKey: 'CGCS2000-3-degree-GK-zone-37',
        originM: { x: 37428072.485, y: 4300144.085, z: 1149.6585127075148 },
        displayZScale: 20, catalogSha256: 'mock-catalog-8', packageManifestSha256: 'mock-package-8',
        boreholeSnapshotSha256: 'mock-snapshot-8', sealedAt: '2026-12-10T08:00:00Z',
    },
]

const project = {
    id: PROJECT_ID,
    name: 'U02 冒烟项目',
    description: '版本上下文冒烟用 Java 后端替身',
    crsKey: 'CGCS2000-3-degree-GK-zone-37',
    activeVersionId: '7',
    revision: 1,
    updatedAt: '2026-12-10T08:00:00Z',
    archivedAt: null,
}

function sendJson(response, status, body) {
    const payload = JSON.stringify(body)
    response.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': Buffer.byteLength(payload),
        'X-Trace-Id': 'u02-mock-trace',
    })
    response.end(payload)
}

const server = createServer((request, response) => {
    const url = new URL(request.url || '/', `http://127.0.0.1:${PORT}`)
    const path = url.pathname
    console.log(`[u02-mock-java] ${request.method} ${path}`)

    if (request.method === 'POST' && path === '/api/v1/auth/login') {
        request.resume()
        return sendJson(response, 200, {
            data: { accessToken: 'u02-mock-token', tokenType: 'Bearer', expiresIn: 3600 },
        })
    }

    if (request.method === 'GET' && path === `/api/v1/projects/${PROJECT_ID}`) {
        return sendJson(response, 200, { data: project })
    }

    // 权限错误冒烟：/overview/403?source=java 与 /overview/401?source=java 分别得到 403/401
    const permissionMatch = /^\/api\/v1\/projects\/(401|403)$/.exec(path)
    if (request.method === 'GET' && permissionMatch) {
        const status = Number(permissionMatch[1])
        return sendJson(response, status, {
            code: status === 401 ? 'UNAUTHORIZED' : 'FORBIDDEN',
            message: status === 401 ? '登录已失效' : '当前账号无权限',
            traceId: 'u02-mock-trace',
        })
    }

    if (request.method === 'GET' && path === `/api/v1/projects/${PROJECT_ID}/versions`) {
        return sendJson(response, 200, { data: versions })
    }

    const versionMatch = new RegExp(`^/api/v1/projects/${PROJECT_ID}/versions/([^/]+)$`).exec(path)
    if (request.method === 'GET' && versionMatch) {
        const found = versions.find(item => item.id === versionMatch[1])
        if (!found) {
            return sendJson(response, 404, { code: 'VERSION_NOT_FOUND', message: '版本不存在', traceId: 'u02-mock-trace' })
        }
        return sendJson(response, 200, { data: found })
    }

    if (request.method === 'GET' && new RegExp(`^/api/v1/projects/${PROJECT_ID}/versions/[^/]+/assets$`).test(path)) {
        return sendJson(response, 200, { data: [] })
    }

    return sendJson(response, 404, {
        code: 'NOT_FOUND',
        message: `U02 mock 未实现: ${request.method} ${path}`,
        traceId: 'u02-mock-trace',
    })
})

server.listen(PORT, '127.0.0.1', () => {
    console.log(`[u02-mock-java] listening http://127.0.0.1:${PORT}/api/v1 (project ${PROJECT_ID})`)
})

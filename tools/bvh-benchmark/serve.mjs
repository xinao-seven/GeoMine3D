/**
 * F2 BVH 拾取实测 - 静态文件服务器（零依赖）。
 *
 * 用途：让浏览器里的 bench 页面能同时访问
 *   /node_modules/*  → GeoMine3D/node_modules（three、three-mesh-bvh）
 *   /static/*        → server/static（真实 GLB 模型）
 *   /*               → 本目录 page/（bench 页面）
 *
 * 单独运行：node tools/bvh-benchmark/serve.mjs
 * 也可被 run.mjs 作为模块引入。
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
export const REPO_ROOT = path.resolve(HERE, '../..')
const PAGE_DIR = path.join(HERE, 'page')

const MIME = {
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.glb': 'model/gltf-binary',
    '.bin': 'application/octet-stream',
    '.png': 'image/png',
    '.css': 'text/css; charset=utf-8',
}

function resolveRequestPath(urlPath) {
    if (urlPath === '/' || urlPath === '/index.html') {
        return path.join(PAGE_DIR, 'index.html')
    }
    if (urlPath.startsWith('/node_modules/')) {
        return path.join(REPO_ROOT, 'GeoMine3D', urlPath)
    }
    if (urlPath.startsWith('/static/')) {
        return path.join(REPO_ROOT, 'server', urlPath)
    }
    if (urlPath.startsWith('/data/')) {
        return path.join(REPO_ROOT, 'server', urlPath)
    }
    return path.join(PAGE_DIR, urlPath)
}

export function startServer({ host = '127.0.0.1', port = 0 } = {}) {
    const server = http.createServer((req, res) => {
        let urlPath
        try {
            urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname)
        } catch {
            res.writeHead(400).end('bad url')
            return
        }

        const filePath = path.resolve(resolveRequestPath(urlPath))
        const allowed = [PAGE_DIR, path.join(REPO_ROOT, 'GeoMine3D'), path.join(REPO_ROOT, 'server')]
        if (!allowed.some((root) => filePath.startsWith(path.resolve(root) + path.sep))) {
            res.writeHead(403).end('forbidden')
            return
        }

        fs.stat(filePath, (err, stat) => {
            if (err || !stat.isFile()) {
                res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
                res.end(`not found: ${urlPath}`)
                return
            }
            const type = MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream'
            res.writeHead(200, {
                'content-type': type,
                'content-length': stat.size,
                // 实测要反复加载，禁用缓存避免浏览器复用旧几何
                'cache-control': 'no-store',
                // 打开 crossOriginIsolated，才能用 performance.measureUserAgentSpecificMemory()
                // 统计包含 ArrayBuffer 在内的真实内存（BVH 的节点/索引缓冲主要在 ArrayBuffer 里）
                'cross-origin-opener-policy': 'same-origin',
                'cross-origin-embedder-policy': 'require-corp',
                // app-smoke.mjs 会从 Vite 开发服务器（另一个端口）直接加载这里的 GLB
                'access-control-allow-origin': '*',
                'cross-origin-resource-policy': 'cross-origin',
            })
            fs.createReadStream(filePath).pipe(res)
        })
    })

    return new Promise((resolve, reject) => {
        server.once('error', reject)
        server.listen(port, host, () => {
            const address = server.address()
            resolve({
                server,
                url: `http://${host}:${address.port}`,
                close: () => new Promise((done) => server.close(done)),
            })
        })
    })
}

if (import.meta.url === pathToFileURL(process.argv[1] || '').href) {
    const { url } = await startServer({ port: Number(process.env.PORT) || 0 })
    console.log(`[bvh-benchmark] serving at ${url}`)
}

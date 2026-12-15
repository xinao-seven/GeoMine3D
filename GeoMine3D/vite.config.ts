import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import path from 'path'
import fs from 'node:fs'
import { execSync } from 'node:child_process'

const backendTarget = process.env.VITE_BACKEND_URL || 'http://127.0.0.1:8000'
// Java W4 分析服务（默认本机 18080）。用独立前缀 /java-api 代理。
const javaBackendTarget = process.env.VITE_JAVA_BACKEND_URL || 'http://127.0.0.1:18080'

/** 交付静态构建不发布的开发/原型目录（P7a 洁净清单）。 */
const LEGACY_PUBLIC = [
    'v2-mock',
    'fixtures',
    'samples',
    'templates',
    'settlement-prototype.html',
]

/** 交付模式（dev:java / build / preview）拒绝的旧 Python 业务前缀。 */
const LEGACY_PYTHON_PREFIXES = ['/api', '/static', '/data']

function resolveAppCommit(): string {
    try {
        const sha = execSync('git rev-parse HEAD', { cwd: __dirname, encoding: 'utf8' }).trim()
        const dirty = execSync('git status --porcelain --untracked-files=no', { cwd: __dirname, encoding: 'utf8' }).trim()
        return sha ? `${sha}${dirty ? '-dirty' : ''}` : 'dev'
    } catch {
        return process.env.VITE_APP_COMMIT || 'dev'
    }
}

/**
 * 交付构建洁净：copyPublicDir 会无条件复制 public/，这里在写入完成后删掉
 * 原型、夹具、样例与模板，确保 dist 只包含正式应用资源。
 */
function stripLegacyPublicPlugin(): Plugin {
    let outDir = path.resolve(__dirname, 'dist')
    return {
        name: 'p7-strip-legacy-public',
        apply: 'build',
        configResolved(config) {
            outDir = path.resolve(config.root, config.build.outDir)
        },
        closeBundle() {
            for (const rel of LEGACY_PUBLIC) {
                fs.rmSync(path.join(outDir, rel), { recursive: true, force: true })
            }
        },
    }
}

/**
 * 交付开发服（--mode java）不提供旧 Python 反代、v2-mock 与测试数据：
 * 旧路径直接 404，避免“看似可用”的隐式回退。
 */
function blockLegacyDeliveryPlugin(enabled: boolean): Plugin {
    return {
        name: 'p7-block-legacy-delivery',
        configureServer(server) {
            if (!enabled) return
            server.middlewares.use((req, res, next) => {
                const url = String(req.url || '')
                const pathname = url.split('?')[0]
                const blocked = LEGACY_PYTHON_PREFIXES.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`))
                    || LEGACY_PUBLIC.some(rel => pathname === `/${rel}` || pathname.startsWith(`/${rel}/`))
                if (blocked) {
                    res.statusCode = 404
                    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
                    res.end('Not Found (delivery: legacy Python/mock path disabled)')
                    return
                }
                next()
            })
        },
    }
}

export default defineConfig(({ mode }) => {
    // 交付模式：npm run dev:java（--mode java）、npm run build、npm run preview。
    const delivery = mode === 'java' || mode === 'production'
    const devProxy: Record<string, import('vite').ProxyOptions> = delivery
        ? {
            // 只代理 Java 业务后端；Python 8000 / /static / /data 不再接通。
            '/java-api': {
                target: javaBackendTarget,
                changeOrigin: true,
                rewrite: (pathname: string) => pathname.replace(/^\/java-api/, '/api'),
            },
        }
        : {
            '/api': {
                target: backendTarget,
                changeOrigin: true,
                // 开发期旧调试桥走 /api/v1/remote/ws（交付构建已禁用）
                ws: true,
            },
            '/java-api': {
                target: javaBackendTarget,
                changeOrigin: true,
                rewrite: (pathname: string) => pathname.replace(/^\/java-api/, '/api'),
            },
            '/static': {
                target: backendTarget,
                changeOrigin: true,
            },
            '/data': {
                target: backendTarget,
                changeOrigin: true,
            },
        }

    return {
        define: {
            __APP_COMMIT__: JSON.stringify(resolveAppCommit()),
        },
        plugins: [
            vue(),
            stripLegacyPublicPlugin(),
            blockLegacyDeliveryPlugin(mode === 'java'),
            // 静态原型目录索引：/v2-mock/ → /v2-mock/index.html（仅 development 开发服）。
            ...(delivery ? [] : [{
                name: 'v2-mock-directory-index',
                configureServer(server: { middlewares: { use: (fn: (req: any, res: any, next: () => void) => void) => void } }) {
                    server.middlewares.use((req, _res, next) => {
                        if (req.url === '/v2-mock' || req.url === '/v2-mock/') {
                            req.url = '/v2-mock/index.html'
                        }
                        next()
                    })
                },
            }]),
        ],
        resolve: {
            alias: {
                '@': path.resolve(__dirname, './src'),
            },
        },
        server: {
            host: true,
            port: 5173,
            proxy: devProxy,
        },
        preview: {
            host: true,
            proxy: {
                '/java-api': {
                    target: javaBackendTarget,
                    changeOrigin: true,
                    rewrite: (pathname: string) => pathname.replace(/^\/java-api/, '/api'),
                },
            },
        },
    }
})

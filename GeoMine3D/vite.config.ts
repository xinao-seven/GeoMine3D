import { defineConfig, type Plugin } from 'vite'
import vue from '@vitejs/plugin-vue'
import path from 'path'
import fs from 'node:fs'
import { execSync } from 'node:child_process'

// Java 业务后端（默认本机 18080），前端经 /java-api 代理访问。
const javaBackendTarget = process.env.VITE_JAVA_BACKEND_URL || 'http://127.0.0.1:18080'

/** 仅用于开发/验收、不进入交付静态包的 public 子目录。 */
const DEV_ONLY_PUBLIC = ['fixtures', 'samples', 'templates']

/** 交付模式（dev:java / build / preview）拒绝的业务前缀。 */
const BLOCKED_PREFIXES = ['/api', '/static', '/data']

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
 * 开发夹具、样例与模板，确保 dist 只包含正式应用资源。
 */
function stripDevOnlyPublicPlugin(): Plugin {
    let outDir = path.resolve(__dirname, 'dist')
    return {
        name: 'strip-dev-only-public',
        apply: 'build',
        configResolved(config) {
            outDir = path.resolve(config.root, config.build.outDir)
        },
        closeBundle() {
            for (const rel of DEV_ONLY_PUBLIC) {
                fs.rmSync(path.join(outDir, rel), { recursive: true, force: true })
            }
        },
    }
}

/**
 * 交付开发服（--mode java）只开放 Java 业务接口 /java-api 与正式静态资源：
 * /api、/static、/data 以及开发夹具路径直接 404。
 */
function blockDeliveryPathsPlugin(enabled: boolean): Plugin {
    return {
        name: 'block-delivery-paths',
        configureServer(server) {
            if (!enabled) return
            server.middlewares.use((req, res, next) => {
                const url = String(req.url || '')
                const pathname = url.split('?')[0]
                const blocked = BLOCKED_PREFIXES.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`))
                    || DEV_ONLY_PUBLIC.some(rel => pathname === `/${rel}` || pathname.startsWith(`/${rel}/`))
                if (blocked) {
                    res.statusCode = 404
                    res.setHeader('Content-Type', 'text/plain; charset=utf-8')
                    res.end('Not Found (delivery: path disabled)')
                    return
                }
                next()
            })
        },
    }
}

const javaApiProxy: import('vite').ProxyOptions = {
    target: javaBackendTarget,
    changeOrigin: true,
    rewrite: (pathname: string) => pathname.replace(/^\/java-api/, '/api'),
}

export default defineConfig(({ mode }) => {
    // --mode java 为交付开发服，仅阻断非 Java 路径。
    return {
        define: {
            __APP_COMMIT__: JSON.stringify(resolveAppCommit()),
        },
        plugins: [
            vue(),
            stripDevOnlyPublicPlugin(),
            blockDeliveryPathsPlugin(mode === 'java'),
        ],
        resolve: {
            alias: {
                '@': path.resolve(__dirname, './src'),
            },
        },
        server: {
            host: '127.0.0.1',
            port: 5173,
            proxy: {
                '/java-api': javaApiProxy,
            },
        },
        preview: {
            host: '127.0.0.1',
            proxy: {
                '/java-api': javaApiProxy,
            },
        },
    }
})

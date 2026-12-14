import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'
import path from 'path'
import { execSync } from 'node:child_process'

const backendTarget = process.env.VITE_BACKEND_URL || 'http://127.0.0.1:8000'
// Java W4 分析服务（默认本机 18080）。用独立前缀 /java-api 代理，
// 避免与既有 Python 业务接口 /api 抢同一目标。
const javaBackendTarget = process.env.VITE_JAVA_BACKEND_URL || 'http://127.0.0.1:18080'

function resolveAppCommit(): string {
    try {
        const sha = execSync('git rev-parse HEAD', { cwd: __dirname, encoding: 'utf8' }).trim()
        const dirty = execSync('git status --porcelain --untracked-files=no', { cwd: __dirname, encoding: 'utf8' }).trim()
        return sha ? `${sha}${dirty ? '-dirty' : ''}` : 'dev'
    } catch {
        return process.env.VITE_APP_COMMIT || 'dev'
    }
}

export default defineConfig({
    define: {
        __APP_COMMIT__: JSON.stringify(resolveAppCommit()),
    },
    // 静态原型目录索引：/v2-mock/ → /v2-mock/index.html。
    // 仅影响开发服务器，不介入现有 Vue 页面逻辑。
    plugins: [
        vue(),
        {
            name: 'v2-mock-directory-index',
            configureServer(server) {
                server.middlewares.use((req, _res, next) => {
                    if (req.url === '/v2-mock' || req.url === '/v2-mock/') {
                        req.url = '/v2-mock/index.html'
                    }
                    next()
                })
            },
        },
    ],
    resolve: {
        alias: {
            '@': path.resolve(__dirname, './src'),
        },
    },
    server: {
        host: true,
        port: 5173,
        proxy: {
            '/api': {
                target: backendTarget,
                changeOrigin: true,
                // 远程调试桥客户端走 /api/v1/remote/ws，需要 WS 代理
                ws: true,
            },
            // /java-api/v1/... → http://127.0.0.1:18080/api/v1/...
            '/java-api': {
                target: javaBackendTarget,
                changeOrigin: true,
                rewrite: (pathname) => pathname.replace(/^\/java-api/, '/api'),
            },
            '/static': {
                target: backendTarget,
                changeOrigin: true,
            },
            '/data': {
                target: backendTarget,
                changeOrigin: true,
            },
        },
    },
})

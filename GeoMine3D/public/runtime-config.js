/*
 * 交付部署期运行时配置占位文件（随前端静态包发布）。
 * 默认不包含任何密钥；上线时由部署方提供覆盖版本，注入 Java 凭据等运行期参数，例如：
 *   window.__GEOMINE_RUNTIME_CONFIG__ = {
 *     VITE_JAVA_USERNAME: 'admin',
 *     VITE_JAVA_PASSWORD: '<部署方提供>',
 *     VITE_JAVA_PROJECT_ID: '7',
 *   }
 * 运行时配置优先于构建期 VITE_* 变量；密钥文件不要提交到仓库。
 */
window.__GEOMINE_RUNTIME_CONFIG__ = window.__GEOMINE_RUNTIME_CONFIG__ || {}

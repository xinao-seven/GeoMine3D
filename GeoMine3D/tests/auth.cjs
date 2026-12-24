// Run with node tests/auth.cjs after npm ci. No browser or real credentials.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const ts = require('typescript')
const { runInNewContext } = require('node:vm')
const source = fs.readFileSync('src/api/javaClient.ts', 'utf8')
const js = ts.transpile(source, { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 })
const client = {}
let status = 200, role = 'VIEWER', forced = true, reloads = 0, denied = 0
const modules = {
  vue: require('vue'),
  'element-plus': { ElMessage: { error: () => denied++ } },
  './env': { JAVA_API_BASE: '/test' },
  './workContext': { combineSignals() {}, getContextSignal() {} },
  '@/capture/requestLog': { recordJavaRequest({ path }) { assert.ok(!path.includes('/auth/')) } }
}
runInNewContext(js, {
  exports: client, require: name => modules[name] || {},
  window: { clearTimeout() {}, setTimeout() {} },
  location: { reload: () => reloads++ },
  async fetch(url, opts) {
    if (!url.endsWith('/login')) assert.equal(opts.headers.Authorization, 'Bearer mock')
    return { status, ok: status === 200, json: async () => ({data: {
      role, mustChangePassword: forced, accessToken: 'mock', expiresInSeconds: 2700
    }}) }
  }
})
async function test() {
  await client.signIn('test', '')
  assert.ok(client.account.value.mustChangePassword)
  status = 400
  await assert.rejects(client.changePassword('wrong', ''), /改密失败/)
  assert.ok(client.account.value.mustChangePassword)
  assert.equal(reloads, 0)
  status = 200
  await client.changePassword('', '')
  assert.equal(client.account.value, null)
  forced = false
  for (role of ['VIEWER','EDITOR','ADMIN']) {
    await client.signIn('test','')
    assert.equal(client.canEdit.value, role !== 'VIEWER')
    assert.equal(client.isAdmin.value, role === 'ADMIN')
  }
  status = 403
  await client.javaFetch('/projects')
  assert.equal(denied, 1)
  status = 401
  await client.javaFetch('/projects')
  assert.equal(client.account.value, null)
  assert.equal(reloads, 2)
}
test().catch(error => { console.error(error); process.exitCode = 1 })

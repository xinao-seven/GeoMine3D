// Node 22+. --fixture creates a project, READY version and EDITOR in an isolated Java instance.
import assert from 'node:assert/strict'
import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const env = process.env
const base = env.P3_BASE || 'http://127.0.0.1:8080'
const fixture = process.argv.includes('--fixture')
const qa = env.P3_QA || 'E:/thesis/thesis_writing/qa/chapter05_geomine3d_20261204/runtime'
const pkg = env.P3_PACKAGE || fileURLToPath(new URL('../src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid', import.meta.url))
const golden = JSON.parse(readFileSync(new URL('../src/test/resources/golden/section-bb-prime.json', import.meta.url)))
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const paths = {
  roadway: 'engineering_layers/roadways.glb',
  workingFace: 'engineering_layers/working_faces.glb',
  alignment: 'engineering_alignment.json',
}
const fingerprints = {
  roadway: 'f5cd2701f0bf3c43b23e39e3b9f2b90811267b7cdd19fd73d4554e772c86ecab',
  workingFace: 'e07684004648cc79b66dfdccb5f145d5588702b558ed8295e1d77babb96caca8',
  alignment: 'eac2566fc069c173ffdfee091e5312f07d0b96895977f9733b41c660326524ce',
}
const files = {}
for (const [name, path] of Object.entries(paths)) {
  files[name] = readFileSync(join(qa, path))
  assert.equal(sha(files[name]), fingerprints[name], name)
}
for (const entry of JSON.parse(files.alignment)) assert.deepEqual(entry.shift_m, [0, 0, 0.321506])

// These two pinned files each have one identity root and one translated mesh.
// POSITION alone omits the translation. A GLTF scene loader already applies it.
function checkRegistration(bytes, row) {
  const jsonSize = bytes.readUInt32LE(12)
  const glb = JSON.parse(bytes.toString('utf8', 20, 20 + jsonSize))
  assert.deepEqual(glb.scenes[glb.scene].nodes, [0])
  assert.deepEqual(glb.nodes[0], { name: 'world', children: [1] })
  const { mesh, matrix } = glb.nodes[1]
  assert.deepEqual(matrix.slice(0, 12), [1,0,0,0, 0,1,0,0, 0,0,1,0])
  const shift = matrix.slice(12, 15)
  assert(Math.hypot(shift[0], shift[1]) < 1e-8)
  assert.equal(Number(shift[2].toFixed(6)), row.shiftM)
  const accessor = glb.accessors[glb.meshes[mesh].primitives[0].attributes.POSITION]
  assert.equal(accessor.componentType, 5126)
  const view = glb.bufferViews[accessor.bufferView]
  const offset = 28 + jsonSize + (view.byteOffset || 0) + (accessor.byteOffset || 0)
  const first = [0, 4, 8].map(i => bytes.readFloatLE(offset + i))
  const expectedZ = row.kind === 'roadway' ? -101.93281555175781 : -29.39272117614746
  assert.equal(first[2], expectedZ)
  const localZ = first[2] + shift[2] + (row.shiftApplied ? 0 : row.shiftM)
  for (const scale of [1, 20]) assert(Math.abs((localZ - expectedZ - row.shiftM) * scale) < 1e-5)
  return { nodeShiftM: shift, firstPositionM: first, localZ, displayDelta20: (localZ - first[2]) * 20 }
}

function form(bad = false) {
  const data = new FormData()
  for (const [key, bytes] of Object.entries(files)) {
    const copy = Buffer.from(bytes)
    if (bad && key === 'workingFace') copy[0] ^= 1
    data.append(key, new Blob([copy]), paths[key].split('/').pop())
  }
  return data
}

async function request(path, token, body, status = 200, headers = {}) {
  if (token) headers.Authorization = 'Bearer ' + token
  if (body && !(body instanceof FormData)) {
    headers['Content-Type'] = 'application/json'
    body = JSON.stringify(body)
  }
  const response = await fetch(base + '/api/v1' + path, { method: body ? 'POST' : 'GET', headers, body })
  if (response.status !== status) {
    const error = await response.text()
    throw Error(path + ' expected ' + status + ', received ' + response.status + ' ' + error.slice(0, 350))
  }
  return response
}
async function data(...args) {
  return (await (await request(...args)).json()).data
}

assert(env.P3_ADMIN_PASSWORD, 'Set P3_ADMIN_PASSWORD')
const login = (username, password) => data('/auth/login', null, { username, password })
const { accessToken: admin, user } = await login(env.P3_ADMIN || 'admin', env.P3_ADMIN_PASSWORD)
assert.equal(user.role, 'ADMIN')
let p = env.P3_PROJECT
let v = env.P3_VERSION
let editorName = env.P3_EDITOR
let editorPassword = env.P3_EDITOR_PASSWORD
if (fixture) {
  const project = await data('/projects', admin, { name: 'P3-QA-' + randomUUID(), crsKey: 'Gauss-Kruger' }, 201)
  p = project.id
  const upload = new FormData()
  upload.append('label', 'hybrid_five_unit_gpr_engineering_20261204')
  for (const relative of readdirSync(pkg, { recursive: true, withFileTypes: false }).sort()) {
    if (!/\.(json|glb|vtu)$/i.test(relative)) continue
    upload.append('files', new Blob([readFileSync(join(pkg, relative))]), relative.replaceAll('\\', '/'))
  }
  const snapshot = new URL('../src/test/resources/boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json', import.meta.url)
  upload.append('boreholeSnapshot', new Blob([readFileSync(snapshot)]), 'snapshot.json')
  const imported = await data('/projects/' + p + '/package-imports', admin, upload, 201)
  v = imported.version.id
  const { revision } = await data('/projects/' + p, admin)
  await data('/projects/' + p + '/versions/' + v + '/publish', admin, { expectedRevision: revision })
  editorName = 'aux-' + randomUUID()
  editorPassword = randomUUID()
  await data('/users', admin, { username: editorName, password: editorPassword, role: 'EDITOR' }, 201)
}
assert(p && v && editorName && editorPassword, 'Set P3_PROJECT, P3_VERSION, P3_EDITOR, P3_EDITOR_PASSWORD or use --fixture')
const { accessToken: editor, user: reviewer } = await login(editorName, editorPassword)
assert.equal(reviewer.role, 'EDITOR')
const project = '/projects/' + p
const version = project + '/versions/' + v
const aux = version + '/auxiliary-models'
const before = await data(version, admin)
assert.equal(before.state, 'READY')
assert.equal(before.catalogSha256, '0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa')
assert.equal(before.packageManifestSha256, 'ebb32e1c6e93472fd48b576e2d1a967ce5ca67f2fbda43108683f7e1d8b39a53')
assert.equal(before.boreholeSnapshotSha256, '6dbdabd62f3479176e4aadec93ff48b476983b9a6ba82cb3cc6550f6c7854d69')
const geology = await data(version + '/assets', admin)
assert.deepEqual(geology.map(a => a.code), ['L01','L02','U04F1','U04F2','U04F3','C22','L06','L07'])
const initial = await data(aux, admin)
if (fixture) assert.deepEqual(initial, [])
await request(aux, null, null, 401)
await request(aux, admin, form(true), 422)
assert.deepEqual(await data(aux, admin), initial)
const post = await request(aux, admin, form())
const registered = (await post.json()).data
const rows = await data(aux, editor)
assert.deepEqual(rows, registered)
assert.deepEqual(rows.map(r => r.kind), ['roadway','workingFace'])
const downloads = []
for (const row of rows) {
  assert.equal(row.projectId, p)
  assert.equal(row.modelVersionId, v)
  assert.equal(row.source, 'chapter05_geomine3d_20261204')
  assert.equal(row.fileSha256, fingerprints[row.kind])
  assert.equal(row.alignmentSha256, fingerprints.alignment)
  assert.equal(row.upAxis, 'Z')
  assert.equal(row.metersPerUnit, 1)
  assert.equal(row.crsKey, before.crsKey)
  assert.deepEqual(row.originM, before.originM)
  assert.equal(row.shiftM, 0.321506)
  assert.equal(row.shiftApplied, true)
  if (!initial.length) assert.equal(row.createdBy, user.id)
  assert.doesNotMatch(JSON.stringify(row), /static\/models|sha256\/|[A-Za-z]:[\\/]/i)
  const path = aux + '/' + row.id + '/file'
  const file = await request(path, editor)
  const bytes = Buffer.from(await file.arrayBuffer())
  assert.equal(file.headers.get('content-type'), 'model/gltf-binary')
  assert.equal(Number(file.headers.get('content-length')), bytes.length)
  assert.equal(sha(bytes), row.fileSha256)
  const etag = file.headers.get('etag')
  assert.equal(etag, '"' + row.fileSha256 + '"')
  await request(path, editor, null, 304, { 'If-None-Match': etag })
  await request(path, null, null, 401, { 'If-None-Match': etag })
  downloads.push({ id: row.id, kind: row.kind, bytes: bytes.length, sha256: sha(bytes), conditional: 304,
    registration: checkRegistration(bytes, row) })
}
await request(aux, editor, form(), 403)
const replay = await request(aux, admin, form())
assert.deepEqual((await replay.json()).data, rows)
assert.deepEqual(await data(aux, admin), rows)
const events = await data(project + '/audit-events?action=AUXILIARY_REGISTER', admin)
const audits = [post, replay].map((res, index) => {
  const event = events.find(e => e.traceId === res.headers.get('x-trace-id'))
  assert.equal(event.actorId, user.id)
  assert.equal(event.modelVersionId, v)
  assert.equal(event.result, 'SUCCESS')
  assert.equal(event.detail.reused, !!index || initial.length > 0)
  assert.equal(event.detail.before.length, index ? 2 : initial.length)
  assert.deepEqual(event.detail.after.map(x => x.id), rows.map(x => x.id))
  assert(event.detail.after.every(x => x.shiftApplied && x.shiftM === 0.321506))
  return { id: event.id, actorId: event.actorId, traceId: event.traceId, reused: event.detail.reused,
    before: event.detail.before.length, after: event.detail.after.length }
})
assert.deepEqual(await data(version, admin), before)
assert.deepEqual(await data(version + '/assets', admin), geology)
const line = { modelVersionId: v, a: golden.a, b: golden.b, corridorHalfWidthM: golden.corridorHalfWidthM }
const section = await data(project + '/analysis/section', editor, line)
assert.deepEqual([section.lengthM, section.objectCount, section.ringCount], [12800, 8, 27])
let points = 0
for (const ref of golden.objects) {
  const actual = section.objects.find(o => o.objectCode === ref.objectCode)
  assert.equal(actual.rings.length, ref.rings.length)
  assert(Math.abs(actual.netAreaM2 / ref.netAreaM2 - 1) <= 1e-6)
  ref.rings.forEach((ring, i) => {
    const vertices = actual.rings[i].vertices
    assert.equal(vertices.length, ring.vertices.length)
    ring.vertices.forEach(([s,z], j) => {
      assert(Math.abs(vertices[j][0] - s) <= Math.max(Math.abs(s), 1e-12) * 1e-9)
      assert(Math.abs(vertices[j][1] - z) <= Math.max(Math.abs(z), 1e-12) * 1e-9)
      points++
    })
  })
}
const corridor = await data(project + '/analysis/section-boreholes', editor, line)
assert.deepEqual([corridor.holeCount, corridor.segmentCount], [12, 268])
console.log(JSON.stringify({
  result: 'PASS', fixture, projectId: p, versionId: v, state: before.state, catalogSha256: before.catalogSha256,
  packageManifestSha256: before.packageManifestSha256, boreholeSnapshotSha256: before.boreholeSnapshotSha256,
  geologyUnchanged: geology.length, originM: before.originM, alignmentSha256: fingerprints.alignment,
  shiftM: rows[0].shiftM, shiftApplied: rows[0].shiftApplied, downloads, audits, anonymous: 401,
  editorPost: 403, badFile: 422, section: { lengthM: section.lengthM, objects: section.objectCount,
    rings: section.ringCount, points, holes: corridor.holeCount, segments: corridor.segmentCount },
}, null, 2))

// Node 24: node tests/axial-cap.mjs <解压的 hybrid_V2 根目录>
// 以原始三角面交线的竖向奇偶区间为参照，分别检查漏填、越界和重复覆盖。
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as T from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { computeBoundsTree } from 'three-mesh-bvh'
import { AxialCapManager } from '../src/three/managers/AxialCapManager.ts'

const pkg = process.argv[2]
const { layers } = JSON.parse(readFileSync(join(pkg, 'catalog.json')))
const geoRoot = new T.Group()
geoRoot.rotation.x = -Math.PI / 2
const manager = new AxialCapManager({
    geoRoot, addObject: o => geoRoot.add(o), removeObject: o => geoRoot.remove(o),
})
const models = []
for (const layer of layers) {
    const data = Uint8Array.from(readFileSync(join(pkg, layer.glb.path)))
    const model = (await new GLTFLoader().parseAsync(data.buffer, '')).scene
    model.name = layer.code
    model.scale.z = 20
    model.traverse(mesh => {
        if (!mesh.isMesh) return
        mesh.userData.id = layer.code
        computeBoundsTree.call(mesh.geometry)
    })
    geoRoot.add(model)
    models.push(model)
}

// 用不同于封口拼环的扫描线积分，在每条扫描线上累计区间的对称差。
// 固定 4 m 采样会在斜边产生积分误差，另限对称差到每层 3 m²。
const step = 4
function sample(lines, a, b) {
    if (a[0] > b[0]) return sample(lines, b, a)
    const start = Math.ceil((a[0] + 6400) / step - 0.371)
    for (let i = start; ; i++) {
        const s = (i + 0.371) * step - 6400
        if (s >= b[0]) break
        const z = a[1] + (s - a[0]) / (b[0] - a[0]) * (b[1] - a[1])
        if (!lines.has(i)) lines.set(i, [])
        lines.get(i).push(z)
    }
}
function source(model, x) {
    const lines = new Map()
    model.traverse(mesh => {
        if (!mesh.isMesh) return
        const g = mesh.geometry, p = g.attributes.position
        for (let i = 0; i < g.index.count; i += 3) {
            const hits = []
            for (let j = 0; j < 3; j++) {
                const a = g.index.getX(i+j), b = g.index.getX(i+(j+1)%3)
                if ((p.getX(a) < x) === (p.getX(b) < x)) continue
                const t = (x-p.getX(a))/(p.getX(b)-p.getX(a))
                hits.push([p.getY(a)*(1-t)+p.getY(b)*t, p.getZ(a)*(1-t)+p.getZ(b)*t])
            }
            if (hits.length === 2) sample(lines, ...hits)
        }
    })
    return lines
}
for (const x of [-422.4, -409.6, -403.2, -400, -396.8, -384]) for (const d of [-1, 1]) {
    manager.build(models, new T.Plane(new T.Vector3(d,0,0), -x*d))
    const caps = geoRoot.children.find(o => o.userData.capHelper).children
    let worst = 0
    for (const m of models) {
        const ref = source(m, x+d*0.02)
        const lines = new Map()
        const p = caps.find(o => o.userData.layerKey === m.name).geometry.attributes.position
        let area = 0
        for (let i = 0; i < p.count; i += 3) {
            const [a,b,c] = [i,i+1,i+2].map(k => [p.getY(k),p.getZ(k)/20])
            area += Math.abs((b[0]-a[0])*(c[1]-a[1])-(b[1]-a[1])*(c[0]-a[0]))/2
            sample(lines,a,b); sample(lines,b,c); sample(lines,c,a)
        }
        let error = 0, sampledArea = 0
        for (const i of new Set([...ref.keys(), ...lines.keys()])) {
            const zs = ref.get(i) ?? []
            const diff = [...zs,...(lines.get(i) ?? [])].sort((a,b) => a-b)
            assert.equal(diff.length % 2, 0)
            for (let j = 0; j < diff.length; j+=2) error += step*(diff[j+1]-diff[j])
            zs.sort((a,b) => a-b)
            for (let j = 0; j < zs.length; j+=2) sampledArea += step*(zs[j+1]-zs[j])
        }
        worst = Math.max(worst, error)
        assert.ok(error < 3 && Math.abs(area-sampledArea) < 60,
            JSON.stringify({x,d,code:m.name,area,sampledArea,error}))
    }
    console.log({x,d,worst})
}

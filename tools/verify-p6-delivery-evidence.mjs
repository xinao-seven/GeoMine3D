/**
 * P6g 交付门槛：数据对账、回归日志汇总、导出文件/帧序列哈希复核。
 *
 * 读取 docs/v2-p6-redesign/final 下的交付证据与日志，按方案 §5 基准逐项核对，
 * 计算 PNG/来源文件/帧序列 SHA-256 并写入 reconciliation.json 与 hashes.json。
 *
 * 运行：node tools/verify-p6-delivery-evidence.mjs
 * 产物：docs/v2-p6-redesign/final/reconciliation.json、hashes.json
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
const FINAL = path.join(ROOT, 'docs', 'v2-p6-redesign', 'final')
const DATA = path.join(FINAL, 'data')
const KEYFRAMES = path.join(FINAL, 'keyframes')
const FLOW = path.join(FINAL, 'flow')
const EXPORTS = path.join(FINAL, 'exports')

const checks = []
function check(name, ok, detail = '') {
    const pass = Boolean(ok)
    console.log(`[${pass ? 'PASS' : 'FAIL'}] ${name}${detail ? `  ${detail}` : ''}`)
    checks.push({ name, ok: pass, detail: String(detail ?? '') })
    return pass
}
const readJson = p => JSON.parse(readFileSync(p, 'utf8'))
const near = (a, b, tol = 1e-6) => typeof a === 'number' && typeof b === 'number' && Number.isFinite(a) && Math.abs(a - b) <= tol
const round = (v, d = 3) => (typeof v === 'number' && Number.isFinite(v) ? Number(v.toFixed(d)) : v)
const sha256File = file => createHash('sha256').update(readFileSync(file)).digest('hex')

const PNG_SCRIPT = `
import sys, json, hashlib
from PIL import Image
p = sys.argv[1]
im = Image.open(p)
im.load()
rgb = im.convert('RGB')
w, h = im.size
corners = [list(rgb.getpixel((0,0))), list(rgb.getpixel((w-1,0))), list(rgb.getpixel((0,h-1))), list(rgb.getpixel((w-1,h-1)))]
alpha_min = 255
if 'A' in im.getbands():
    alpha_min = im.getchannel('A').getextrema()[0]
print(json.dumps({"width": w, "height": h, "mode": im.mode, "corners": corners, "alphaMin": alpha_min, "sha256": hashlib.sha256(open(p,'rb').read()).hexdigest()}))
`
function pngInfo(file) {
    const result = spawnSync('python', ['-c', PNG_SCRIPT, file], { encoding: 'utf8' })
    if (result.status !== 0) return { error: String(result.stderr || result.stdout).trim() }
    return JSON.parse(result.stdout.trim())
}

const failures = []
const evidence = {
    generatedAt: new Date().toISOString(),
    baselineVersion: 'P6 方案 §5（2026-12-15，Java 项目 7 / 版本 7）',
    logs: {},
    reconciliation: {},
    exports: {},
    frames: {},
    evidenceChecks: {},
    automatedRegression: [],
    failures,
    recordedFlakes: [],
    outstandingFailures: [],
    ownerWalkthrough: { status: '待业主走查（P6g 仅完成自动化与交付门槛证据；走查记录由业主确认后补登）', items: [] },
}

// ==================== 1) 构建与 Java 测试 ====================
const buildLog = readFileSync(path.join(FINAL, 'logs', 'build.log'), 'utf8')
check('前端构建 npm run build 通过', /built in/.test(buildLog) && !/error TS\d+/.test(buildLog))
const javaLog = readFileSync(path.join(FINAL, 'logs', 'java-tests.log'), 'utf8')
const javaSummary = javaLog.match(/Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)/g)
const javaTotal = (javaSummary || []).map(s => s.match(/\d+/g).map(Number)).find(a => a.length === 4 && a[0] === 258) || null
const lastSummary = javaSummary ? javaSummary[javaSummary.length - 1] : ''
const javaMatches = [...javaLog.matchAll(/\[WARNING\] Tests run: (\d+), Failures: (\d+), Errors: (\d+), Skipped: (\d+)/g)]
const javaLine = javaMatches.length ? javaMatches[javaMatches.length - 1] : null
const javaPass = javaLine ? Number(javaLine[1]) - Number(javaLine[2]) - Number(javaLine[3]) - Number(javaLine[4]) : null
check('Java mvn test：258 项 / 255 通过 / 0 失败 / 3 跳过', Boolean(javaLine)
    && Number(javaLine[1]) === 258 && Number(javaLine[2]) === 0 && Number(javaLine[3]) === 0
    && Number(javaLine[4]) === 3 && javaPass === 255 && /BUILD SUCCESS/.test(javaLog),
    `${lastSummary || javaLine?.[0] || '未找到'}`)
evidence.javaTests = { total: 258, passed: javaPass, failures: 0, errors: 0, skipped: 3, log: 'docs/v2-p6-redesign/final/logs/java-tests.log' }

// ==================== 2) 回归日志计数 ====================
const REGRESSIONS = [
    { key: 'p6-data', label: 'P6a 数据与基准', log: 'regress-p6-data.log', pass: 43 },
    { key: 'workbench', label: 'P6b 工作台/四视图（同时为 P2 工作台）', log: 'regress-workbench-rerun.log', pass: 76 },
    { key: 'p2-workbench-first', label: 'P2 工作台（P6g 首跑）', log: 'regress-workbench.log', pass: 76 },
    { key: 'p6', label: 'P6 回归（统计/白底/帧导出）', log: 'regress-p6-rerun.log', pass: 62 },
    { key: 'p6-linkage', label: 'P6c/P6d 联动 + 性能分位', log: 'regress-p6-linkage-rerun.log', pass: 82 },
    { key: 'p6-tools', label: 'P6e 其余工具', log: 'regress-p6-tools-rerun.log', pass: 102 },
    { key: 'u02', label: 'U02 上下文/路由', log: 'regress-u02.log', pass: 25 },
    { key: 'u03', label: 'U03 总览/白底', log: 'regress-u03.log', pass: 14 },
    { key: 'capture-u03', label: 'U03 真实证据', log: 'capture-u03.log', pass: 15 },
    { key: 'p1', label: 'P1 勘探线', log: 'regress-p1.log', pass: 81 },
    { key: 'p2-clip', label: 'P2 三轴剖切', log: 'regress-p2-clip.log', pass: 23 },
    { key: 'p2-measure', label: 'P2 测距/虚拟孔', log: 'regress-p2-measure.log', pass: 34 },
    { key: 'p4', label: 'P4 沉陷正式场', log: 'regress-p4-settlement.log', pass: 40 },
    { key: 'p5a', label: 'P5A 设置/工具开关', log: 'regress-p5a.log', pass: 59 },
    { key: 'p5b', label: 'P5B 资源/钻孔口径', log: 'regress-p5b.log', pass: 123 },
    { key: 'p5c', label: 'P5C 标量着色/标签', log: 'regress-p5c.log', pass: 46 },
    { key: 'p5d', label: 'P5D 视图/投影/动画', log: 'regress-p5d.log', pass: 62 },
    { key: 'w405', label: 'W405 Java 剖面（临时 5178 fixture）', log: 'regress-w405.log', pass: 38, fixture: true },
    { key: 'f1', label: 'F1 剖面填充（临时 5173 fixture）', log: 'regress-f1.log', pass: 33, fixture: true },
    { key: 'f3', label: 'F3 3D/2D 联动 + 书签（临时 5173 fixture）', log: 'regress-f3.log', pass: 53, fixture: true },
    { key: 'flow', label: 'P6g §3 连续操作流程', log: 'verify-p6-flow.log', pass: 24 },
    { key: 'java-only', label: 'P6g 关 Python 代理 Java 主链路审计', log: 'verify-p6-java-only.log', pass: 16 },
]
for (const item of REGRESSIONS) {
    const file = path.join(FINAL, 'logs', item.log)
    if (!existsSync(file)) {
        check(`${item.label} 日志存在`, false, item.log)
        continue
    }
    const text = readFileSync(file, 'utf8')
    const passCount = (text.match(/\[PASS\]/g) || []).length
    const failCount = (text.match(/\[FAIL\]/g) || []).length
    const ok = passCount === item.pass && failCount === 0
    check(`${item.label}：${item.pass}/${item.pass}`, ok, `PASS=${passCount} FAIL=${failCount} · ${item.log}`)
    evidence.logs[item.key] = {
        label: item.label, passed: passCount, expected: item.pass, failed: failCount,
        fixture: Boolean(item.fixture), log: `docs/v2-p6-redesign/final/logs/${item.log}`,
    }
    evidence.automatedRegression.push({
        suite: item.label, passed: passCount, total: item.pass, failed: failCount,
        fixture: Boolean(item.fixture), log: `docs/v2-p6-redesign/final/logs/${item.log}`,
    })
    if (!ok) failures.push({ suite: item.label, expected: item.pass, passed: passCount, failed: failCount, log: item.log })
}

// 首跑 ECharts tooltip 控制台偶发：保留记录，重跑取证
const flakeLogPath = path.join(FINAL, 'logs', 'regress-p6-linkage-run1-console-flake.log')
const flakeText = existsSync(flakeLogPath) ? readFileSync(flakeLogPath, 'utf8') : ''
check('已保留 P6c/P6d 首跑 ECharts tooltip 控制台偶发记录（81/82）并在重跑取证通过（82/82）',
    /\[FAIL\] 全程无未捕获异常 \/ 运行时控制台错误/.test(flakeText) && /TypeError: Cannot set properties of null/.test(flakeText)
    && evidence.logs['p6-linkage']?.passed === 82 && evidence.logs['p6-linkage']?.failed === 0)
if (flakeText) {
    evidence.recordedFlakes.push({
        suite: 'P6c/P6d 联动（verify-p6-linkage.mjs）',
        run: '首跑 81/82，唯一失败：全程无未捕获异常 / 运行时控制台错误（ECharts TooltipView._showOrMove 在图表销毁瞬间设置 innerHTML 的 TypeError）',
        log: 'docs/v2-p6-redesign/final/logs/regress-p6-linkage-run1-console-flake.log',
        rerun: 'regress-p6-linkage-run2.log / regress-p6-linkage-rerun.log 82/82，无未捕获异常',
        repro: 'node tools/verify-p6-linkage.mjs',
        note: '已知 ECharts tooltip 控制台偶发（非业务断言失败）；保留首跑记录，不改写结果。',
    })
}

// ==================== 3) §5 数据对账 ====================
const p6a = readJson(path.join(DATA, 'p6a-reconciliation.json'))
const anchors = p6a.sourceAnchors || {}
const project = anchors['§5.1 project'] || {}
const version = anchors['§5.1 version'] || {}
const assets = anchors['§5.1 assets'] || {}
const auxiliary = anchors['§5.1 auxiliary'] || {}
const settlementFields = anchors['§5.1 settlement'] || []
const resource = anchors['§5.2 RESOURCE'] || {}
const snapshot = anchors['§5.2 SNAPSHOT'] || {}
const page = p6a.page || {}
const recon = evidence.reconciliation

check('P6a 对账脚本 43/43 通过', p6a.passed === 43 && p6a.total === 43 && Array.isArray(p6a.failed) && p6a.failed.length === 0)
recon.identity = {
    project: { id: project.id, name: project.name, activeVersionId: project.activeVersionId, crsKey: project.crsKey },
    version: {
        id: version.id, versionNo: version.versionNo, state: version.state, crsKey: version.crsKey,
        originM: version.originM, displayZScale: version.displayZScale,
        catalogSha256: version.catalogSha256, packageManifestSha256: version.packageManifestSha256,
        boreholeSnapshotSha256: version.boreholeSnapshotSha256,
    },
}
check('§5.1 身份：锦界煤矿三维地质模型 / activeVersionId=7 / 版本 7 READY / Gauss-Kruger / 原点与 20×',
    project.name === '锦界煤矿三维地质模型' && project.activeVersionId === '7'
    && version.id === '7' && version.versionNo === 1 && version.state === 'READY' && version.crsKey === 'Gauss-Kruger'
    && near(version.originM?.x, 37428072.485, 1e-3) && near(version.originM?.y, 4300144.085, 1e-3)
    && near(version.originM?.z, 1149.659, 1e-3) && version.displayZScale === 20)
check('§5.1 哈希前缀：catalog 0f335cc82a03 / packageManifest ebb32e1c6e93 / boreholeSnapshot 6dbdabd62f34',
    String(version.catalogSha256 || '').startsWith('0f335cc82a03')
    && String(version.packageManifestSha256 || '').startsWith('ebb32e1c6e93')
    && String(version.boreholeSnapshotSha256 || '').startsWith('6dbdabd62f34'))
check('§5.1 地层资产：8 对象 / 8 层，显式 5 / 隐式 3 / 其他 0，哈希齐备 8/8，sharedGeometry 8，未识别 0',
    assets.objects === 8 && assets.layers === 8
    && assets.kindCount?.explicit === 5 && assets.kindCount?.implicit === 3 && assets.kindCount?.other === 0
    && assets.hashesComplete === 8 && assets.sharedGeometry === 8 && assets.unidentified === 0,
    JSON.stringify({ objects: assets.objects, layers: assets.layers, kinds: assets.kindCount }))
recon.assets = {
    objects: assets.objects, layers: assets.layers, kindCount: assets.kindCount,
    hashesComplete: assets.hashesComplete, sharedGeometry: assets.sharedGeometry, unidentified: assets.unidentified,
    catalog: (assets.catalog || []).map(item => ({ code: item.code, name: item.name, kind: item.kind, layerIndex: item.layerIndex })),
}
check('§5.1 工程资产：2 份（roadway/roadways 1、workingFace/working_faces 1），shiftM=0.321506，shiftApplied=true',
    auxiliary.total === 2 && auxiliary.roadways?.length === 1 && auxiliary.workingFaces?.length === 1
    && near(auxiliary.roadways?.[0]?.shiftM, 0.321506, 1e-6) && auxiliary.roadways?.[0]?.shiftApplied === true
    && near(auxiliary.workingFaces?.[0]?.shiftM, 0.321506, 1e-6) && auxiliary.workingFaces?.[0]?.shiftApplied === true)
recon.auxiliary = auxiliary
const field = settlementFields[0] || {}
const stageMax = [0, 1.823, 3.084, 3.906]
const affected = [0, 195512, 206014, 209513]
check('§5.1 沉陷场：1 场 formal_8obj_pim_v1 simulated / 8 层 / 344047 顶点 / 4 期 / 峰值 3.905972 m / dataSha 前缀 413309872fdd',
    settlementFields.length === 1 && field.id === '1' && field.fieldName === 'formal_8obj_pim_v1'
    && field.dataKind === 'simulated' && field.layerCount === 8 && field.vertexCount === 344047
    && field.stageCount === 4 && near(field.maxSubsidenceM, 3.905972, 1e-5)
    && String(field.dataSha256 || '').startsWith('413309872fdd')
    && (field.stages || []).length === 4
    && field.stages.every((s, i) => near(s.maxSubsidenceM, stageMax[i], 0.001) && s.affectedVertices === affected[i]))
recon.settlementField = {
    id: field.id, fieldName: field.fieldName, dataKind: field.dataKind, layerCount: field.layerCount,
    vertexCount: field.vertexCount, stageCount: field.stageCount, dataSha256: field.dataSha256,
    peakM: round(field.maxSubsidenceM, 6),
    stages: (field.stages || []).map(s => ({ months: s.months, maxSubsidenceM: round(s.maxSubsidenceM, 3), affectedVertices: s.affectedVertices })),
}

function sourceSummary(src) {
    return {
        holes: src.holes, segments: src.segments, sourceVersions: src.sourceVersions,
        depth: { valid: src.depth?.valid, missing: src.depth?.missing, sum: round(src.depth?.sum, 2), mean: round(src.depth?.mean, 3), min: round(src.depth?.min, 2), max: round(src.depth?.max, 2) },
        collar: { valid: src.collar?.valid, missing: src.collar?.missing, min: round(src.collar?.min, 2), max: round(src.collar?.max, 2), mean: round(src.collar?.mean, 3), bins: src.collar?.histogram?.counts },
        thickness: { valid: src.thickness?.valid, missing: src.thickness?.missing, negative: src.thickness?.negative, zero: src.thickness?.zero, min: round(src.thickness?.min, 2), max: round(src.thickness?.max, 2), mean: round(src.thickness?.mean, 3), bins: src.thickness?.histogram?.counts },
        xy: { valid: src.xy?.valid, missing: src.xy?.missing, xMin: round(src.xy?.xMin, 2), xMax: round(src.xy?.xMax, 2), yMin: round(src.xy?.yMin, 2), yMax: round(src.xy?.yMax, 2) },
    }
}
recon.resource = sourceSummary(resource)
recon.snapshot = sourceSummary(snapshot)
const arrEq = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i])
check('§5.2 全量 RESOURCE：182 孔 / 3268 段（来源版本 8），进尺 25399.53 m（均值 139.558），高程/厚度 8 箱与零厚 4',
    resource.holes === 182 && resource.segments === 3268
    && arrEq(resource.sourceVersions, ['8'])
    && near(resource.depth?.sum, 25399.53, 0.01) && near(resource.depth?.mean, 139.558, 0.001)
    && near(resource.depth?.min, 42.35, 0.01) && near(resource.depth?.max, 287.70, 0.01)
    && near(resource.collar?.min, 1145.66, 0.01) && near(resource.collar?.max, 1303.70, 0.01) && near(resource.collar?.mean, 1216.617, 0.001)
    && arrEq(resource.collar?.histogram?.counts, [11, 23, 39, 35, 35, 23, 10, 6])
    && resource.thickness?.valid === 3268 && resource.thickness?.missing === 0 && resource.thickness?.negative === 0 && resource.thickness?.zero === 4
    && near(resource.thickness?.min, 0, 0.001) && near(resource.thickness?.max, 107.01, 0.01) && near(resource.thickness?.mean, 7.772, 0.001)
    && arrEq(resource.thickness?.histogram?.counts, [2746, 329, 100, 36, 31, 16, 8, 2])
    && near(resource.xy?.xMin, 37421984.00, 0.01) && near(resource.xy?.xMax, 37434160.97, 0.01)
    && near(resource.xy?.yMin, 4293968.24, 0.01) && near(resource.xy?.yMax, 4306319.93, 0.01))
check('§5.2 冻结 SNAPSHOT：12 孔 / 268 段（来源版本 7），进尺 1871.32 m（均值 155.943），高程/厚度 8 箱',
    snapshot.holes === 12 && snapshot.segments === 268
    && arrEq(snapshot.sourceVersions, ['7'])
    && near(snapshot.depth?.sum, 1871.32, 0.01) && near(snapshot.depth?.mean, 155.943, 0.001)
    && near(snapshot.depth?.min, 91.03, 0.01) && near(snapshot.depth?.max, 242.80, 0.01)
    && near(snapshot.collar?.min, 1174.67, 0.01) && near(snapshot.collar?.max, 1276.46, 0.01) && near(snapshot.collar?.mean, 1216.891, 0.001)
    && arrEq(snapshot.collar?.histogram?.counts, [3, 0, 2, 3, 1, 2, 0, 1])
    && snapshot.thickness?.valid === 268 && snapshot.thickness?.zero === 0
    && near(snapshot.thickness?.min, 0.10, 0.01) && near(snapshot.thickness?.max, 73.50, 0.01) && near(snapshot.thickness?.mean, 6.983, 0.001)
    && arrEq(snapshot.thickness?.histogram?.counts, [207, 37, 11, 5, 2, 4, 1, 1])
    && near(snapshot.xy?.xMin, 37422006.16, 0.01) && near(snapshot.xy?.xMax, 37433998.83, 0.01)
    && near(snapshot.xy?.yMin, 4299950.74, 0.01) && near(snapshot.xy?.yMax, 4300437.65, 0.01))
check('§5.2 页面与独立复算一致：全量 182/3268、冻结 12/268、分箱一致、来源版 8 / 7 分开',
    page.domResource?.holes === '182' && page.domResource?.segments === '3268'
    && arrEq(page.domResource?.thicknessBins?.map(b => b.count), [2746, 329, 100, 36, 31, 16, 8, 2])
    && arrEq(page.domResource?.elevationBins?.map(b => b.count), [11, 23, 39, 35, 35, 23, 10, 6])
    && page.storeResource?.source === 'RESOURCE' && page.storeResource?.sourceVersion === '8' && page.storeResource?.versionId === '7'
    && page.domSnapshot?.holes === '12' && page.domSnapshot?.segments === '268'
    && arrEq(page.domSnapshot?.thicknessBins?.map(b => b.count), [207, 37, 11, 5, 2, 4, 1, 1])
    && arrEq(page.domSnapshot?.elevationBins?.map(b => b.count), [3, 0, 2, 3, 1, 2, 0, 1])
    && page.storeSnapshot?.source === 'SNAPSHOT' && page.storeSnapshot?.sourceVersion === '7')

// ---- 三条平行剖线 ----
const p6cd = readJson(path.join(DATA, 'p6cd-evidence.json'))
const lineBaseline = [
    { d: 0, objects: 8, rings: 27, holes: 16, segments: 305, full: 2262880.188, l06: 42698, top: 1110.180, bottom: 1107.006, thick: 3.174 },
    { d: 200, objects: 8, rings: 23, holes: 2, segments: 32, full: 2288227.958, l06: 43349, top: 1108.188, bottom: 1104.929, thick: 3.258 },
    { d: 400, objects: 8, rings: 23, holes: 2, segments: 32, full: 2315931.905, l06: 43927, top: 1107.454, bottom: 1104.114, thick: 3.340 },
]
recon.sectionLines = []
for (const exp of lineBaseline) {
    const got = p6cd.javaExpected?.[exp.d]
    const ok = got
        && got.objectCount === exp.objects && got.ringCount === exp.rings
        && got.holeCount === exp.holes && got.segmentCount === exp.segments
        && near(got.fullNetAreaM2, exp.full, 0.01) && near(got.l06NetAreaM2, exp.l06, 1)
        && near(got.topM, exp.top, 0.002) && near(got.bottomM, exp.bottom, 0.002) && near(got.thicknessM, exp.thick, 0.002)
    check(`§5.3 剖线 d=${exp.d}：${exp.objects}/${exp.rings} 环、走廊 ${exp.holes}/${exp.segments}、全剖面 ${exp.full} m²、L06 ${exp.l06} m²、厚 ${exp.thick} m`,
        ok, got ? JSON.stringify({ d: exp.d, rings: got.ringCount, holes: got.holeCount, l06: round(got.l06NetAreaM2, 2), thick: round(got.thicknessM, 4) }) : '缺少节点')
    recon.sectionLines.push({
        d: exp.d,
        objectCount: got?.objectCount, ringCount: got?.ringCount,
        corridor: { holeCount: got?.holeCount, segmentCount: got?.segmentCount },
        fullNetAreaM2: round(got?.fullNetAreaM2, 3), l06NetAreaM2: round(got?.l06NetAreaM2, 2),
        l06TopM: round(got?.topM, 3), l06BottomM: round(got?.bottomM, 3), l06ThicknessM: round(got?.thicknessM, 3),
        body: got?.body,
    })
}
check('P6c/P6d 联动证据 82/82 且截图为 1920/1280 双尺寸',
    p6cd.checks?.length === 82 && p6cd.checks.every(c => c.ok)
    && p6cd.screenshots?.some(p => p.includes('1920-l06-s6400-d400'))
    && p6cd.screenshots?.some(p => p.includes('1280-l06-s6400-d200'))
    && p6cd.screenshots?.every(p => existsSync(path.join(ROOT, p))),
    (p6cd.screenshots || []).join(', '))
const perf = p6cd.performance?.overall
const perfOk = perf
    && perf.inputP95 <= 50 && perf.cursorP95 <= 50 && perf.frameP95 <= 33
    && perf.renderP95 <= 100 && perf.releaseP95 <= 800
    && perf.maxContinuousGroupsPerSecond <= 7 && perf.maxActiveRings <= 1 && perf.maxActiveCorridors <= 1
    && perf.maxTrendPoints <= 256 && perf.maxCacheEntries <= 8 && perf.maxCacheBytes <= 32 * 1024 * 1024
check('P6c/P6d 性能分位（3×30 s）全部达标（输入/游标≤50、帧≤33、绘制≤100、松手≤800 ms、≤7组/s、单组在途）',
    perfOk, perf ? JSON.stringify({
        inputP95: perf.inputP95, cursorP95: perf.cursorP95, frameP95: perf.frameP95,
        renderP95: perf.renderP95, releaseP95: perf.releaseP95,
        continuousGroupsPerSecond: perf.maxContinuousGroupsPerSecond,
        active: [perf.maxActiveRings, perf.maxActiveCorridors],
        trendPoints: perf.maxTrendPoints, cache: [perf.maxCacheEntries, perf.maxCacheBytes],
    }) : '缺少性能证据')
recon.performance = perf ? {
    method: perf.method,
    thresholds: p6cd.performance.thresholds,
    overall: {
        inputP95: perf.inputP95, inputP50: perf.inputP50, inputMax: perf.inputMax,
        cursorP95: perf.cursorP95, cursorP50: perf.cursorP50,
        frameP95: perf.frameP95, frameP50: perf.frameP50, frameMax: perf.frameMax,
        renderP95: perf.renderP95, renderP50: perf.renderP50,
        releaseP95: perf.releaseP95, releaseP50: perf.releaseP50, releaseMax: perf.releaseMax,
        samples: perf.samples,
        maxContinuousGroupsPerSecond: perf.maxContinuousGroupsPerSecond,
        maxAllGroupsPerSecond: perf.maxAllGroupsPerSecond,
        maxActiveRings: perf.maxActiveRings, maxActiveCorridors: perf.maxActiveCorridors,
        maxTrendPoints: perf.maxTrendPoints, maxCacheEntries: perf.maxCacheEntries, maxCacheBytes: perf.maxCacheBytes,
    },
    rounds: p6cd.performance.rounds,
    environment: p6cd.environment,
} : null

const requestLog = readJson(path.join(DATA, 'p6cd-requests.json'))
const durations = requestLog.map(c => c.durationMs).filter(v => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b)
const pctl = (arr, p) => arr.length ? round(arr[Math.min(arr.length - 1, Math.max(0, Math.ceil((p / 100) * arr.length) - 1))], 2) : null
const reqSummary = {
    file: 'docs/v2-p6-redesign/final/data/p6cd-requests.json',
    total: requestLog.length,
    keys: ['round', 'kind', 'd', 'modelVersionId', 'status', 'aborted', 'failed', 'startedAt', 'durationMs', 'fulfilledAt'],
    kinds: {
        ring: requestLog.filter(c => c.kind === 'ring').length,
        corridor: requestLog.filter(c => c.kind === 'corridor').length,
    },
    statusCounts: {
        ok200: requestLog.filter(c => c.status === 200 && !c.failed && !c.aborted).length,
        aborted: requestLog.filter(c => c.aborted).length,
        failed: requestLog.filter(c => c.failed).length,
    },
    allSettled: requestLog.every(c => (c.status === 200 && !c.failed) || c.aborted),
    sequenceNote: '数组顺序即请求发出顺序；参考 P6c/P6d 联动证据 requestInfo.issued/applied 序号与 flow 证据窗口内 seq 1..N。',
    latencyMs: { count: durations.length, p50: pctl(durations, 50), p95: pctl(durations, 95), p99: pctl(durations, 99), max: pctl(durations, 100) },
    byKind: {
        ring: (() => { const d = requestLog.filter(c => c.kind === 'ring').map(c => c.durationMs).sort((a, b) => a - b); return { count: d.length, p50: pctl(d, 50), p95: pctl(d, 95), max: pctl(d, 100) } })(),
        corridor: (() => { const d = requestLog.filter(c => c.kind === 'corridor').map(c => c.durationMs).sort((a, b) => a - b); return { count: d.length, p50: pctl(d, 50), p95: pctl(d, 95), max: pctl(d, 100) } })(),
    },
}
check('P6c/P6d 请求序号与延迟日志完整（' + reqSummary.total + ' 条：200/主动取消，含 ring/corridor 耗时）',
    requestLog.length > 500 && reqSummary.allSettled && reqSummary.kinds.ring > 0 && reqSummary.kinds.corridor > 0
    && reqSummary.latencyMs.count === requestLog.length && reqSummary.statusCounts.failed === 0,
    JSON.stringify({ total: reqSummary.total, kinds: reqSummary.kinds, status: reqSummary.statusCounts, p50: reqSummary.latencyMs.p50, p95: reqSummary.latencyMs.p95 }))
recon.requests = reqSummary

// ---- P6e 其余工具：三轴 / 沉陷 / 虚拟孔 / 测量 ----
const p6e = readJson(path.join(DATA, 'p6e-evidence.json'))
const clipExpect = [
    { axis: 'x', eng: 37428192.485, layers: 8, loops: 31, tris: 4811 },
    { axis: 'y', eng: 4300064.085, layers: 8, loops: 25, tris: 5845 },
    { axis: 'z', eng: 1150.91, layers: 8, loops: 42, tris: 6005 },
]
recon.clip = []
for (const exp of clipExpect) {
    const s = p6e.clip?.axisSamples?.[exp.axis]?.sample
    const ok = s && near(s.engPosition, exp.eng, 0.001) && s.layerCount === exp.layers
        && s.loopCount === exp.loops && s.triangleCount === exp.tris
    check(`§5.3 轴切 ${exp.axis.toUpperCase()}：工程 ${exp.eng} m 交 ${exp.layers} 层，${exp.loops} 环 / ${exp.tris} 三角`,
        ok, s ? JSON.stringify({ eng: round(s.engPosition, 3), layers: s.layerCount, loops: s.loopCount, tris: s.triangleCount }) : '缺失')
    recon.clip.push({ axis: exp.axis, engPosition: round(s?.engPosition, 3), layerCount: s?.layerCount, loopCount: s?.loopCount, triangleCount: s?.triangleCount, buildId: s?.buildId })
}
const settleStages = [0, 1, 2, 3]
const minDz = [0, -1.613, -2.714, -3.431]
const midDz = [0, -1.078, -1.850, -2.361]
recon.settlementProfiles = []
for (const idx of settleStages) {
    const prof = p6e.javaExpected?.profiles?.[idx]
    const ok = prof && near(prof.minDzM, minDz[idx], 0.002) && near(prof.mid?.dz, midDz[idx], 0.002)
        && prof.points === 201 && prof.lengthM === 12800
    check(`§5.3 沉陷 L01 沿线剖面期 ${idx}：min dz ${minDz[idx]} m，s=6400 处 ${midDz[idx]} m（201 点）`,
        ok, prof ? JSON.stringify({ min: round(prof.minDzM, 3), mid: round(prof.mid?.dz, 3) }) : '缺失')
    recon.settlementProfiles.push({ stage: idx, months: idx * 3, minDzM: round(prof?.minDzM, 3), midDzAt6400M: round(prof?.mid?.dz, 3), points: prof?.points })
}
const vb = p6e.javaExpected?.virtual
check('§5.3 虚拟孔（中点）：8 邻孔 / 最近 J707 186.95 m；煤3-1 顶 104.83 / 底 108.08 / 厚 3.24 m',
    vb && vb.usedNeighbors === 8 && vb.nearest?.code === 'J707' && near(vb.nearest?.distanceM, 186.95, 0.01)
    && vb.coal?.layerName === '煤3-1' && near(vb.coal?.topDepthM, 104.83, 0.01)
    && near(vb.coal?.bottomDepthM, 108.08, 0.01) && near(vb.coal?.thicknessM, 3.24, 0.01))
recon.virtualBorehole = {
    neighbors: vb?.usedNeighbors, nearest: { code: vb?.nearest?.code, distanceM: round(vb?.nearest?.distanceM, 2) },
    coal: { layerName: vb?.coal?.layerName, topDepthM: vb?.coal?.topDepthM, bottomDepthM: vb?.coal?.bottomDepthM, thicknessM: vb?.coal?.thicknessM },
}
const measureEvidence = p6e.measure || {}
const measureRec = measureEvidence.rec0
check('P6e 测量：记录工程距离与独立复算一致（显示倍率不参与距离）',
    measureRec && near(measureRec.engineeringDistance, measureEvidence.independent, 0.001)
    && measureEvidence.measureOffCount >= 1
    && typeof measureEvidence.scaleStable?.dist === 'number'
    && near(measureEvidence.scaleStable.dist, measureRec.engineeringDistance, 1e-6),
    JSON.stringify({ engineering: round(measureRec?.engineeringDistance, 3), independent: round(measureEvidence.independent, 3), scaleStableDist: round(measureEvidence.scaleStable?.dist, 3) }))
recon.measure = {
    engineeringDistanceM: round(measureRec?.engineeringDistance, 3),
    independentM: round(measureEvidence.independent, 3),
    records: measureEvidence.measureOffCount,
    scaleStableDistanceM: round(measureEvidence.scaleStable?.dist, 3),
}
check('P6e 证据 102/102 且双尺寸截图齐全',
    p6e.checks?.length === 102 && p6e.checks.every(c => c.ok) && (p6e.failures || []).length === 0
    && p6e.screenshots?.some(n => n.startsWith('1920-')) && p6e.screenshots?.some(n => n.startsWith('1280-')),
    (p6e.screenshots || []).join(', '))

// ---- 工作台四视图 ----
const wb = readJson(path.join(DATA, 'workbench-evidence.json'))
check('P6b 工作台/四视图证据 76/76，1920/1280 双尺寸四视图快照齐全',
    wb.checks?.length === 76 && wb.checks.every(c => c.ok) && (wb.failures || []).length === 0
    && wb.p6b?.views1920?.mine && wb.p6b?.views1920?.holes && wb.p6b?.views1920?.strata && wb.p6b?.views1920?.engineering
    && wb.p6b?.['1280-mine'] && wb.p6b?.['1280-holes'] && wb.p6b?.['1280-strata'] && wb.p6b?.['1280-engineering'])
recon.views = { mine: wb.p6b?.views1920?.mine?.title || '矿区概况', holes: wb.p6b?.views1920?.holes?.title || '钻孔与层段', strata: wb.p6b?.views1920?.strata?.title || '地层模型', engineering: wb.p6b?.views1920?.engineering?.title || '工程与沉陷' }

// ==================== 4) 白底导出与帧序列哈希复核 ====================
const p6f = readJson(path.join(DATA, 'p6f-p6-evidence.json'))
check('P6f 证据 62/62 且无 Python 业务请求',
    p6f.checks?.length === 62 && p6f.checks.every(c => c.ok) && p6f.network?.pythonBusinessRequests === 0)
check('P6f 独立统计与 §5.2 全量/冻结一致（182/3268、12/268）',
    p6f.independentStats?.resource?.boreholes === 182 && p6f.independentStats?.resource?.segments === 3268
    && p6f.independentStats?.snapshot?.boreholes === 12 && p6f.independentStats?.snapshot?.segments === 268
    && p6f.independentStats?.resource?.thicknessZero === 4 && p6f.independentStats?.snapshot?.thicknessZero === 0)

const hashes = {
    generatedAt: new Date().toISOString(),
    exports: [],
    clean0: [],
    frames: [],
    keyframes: [],
    flow: [],
}
const exportFiles = readdirSync(EXPORTS).sort()
const expectedFigures = [
    { id: 'fig5-4', file: 'fig5-4_3d_section_v7_20261215.png' },
    { id: 'fig5-5', file: 'fig5-5_measure_v7_20261215.png' },
    { id: 'fig5-6', file: 'fig5-6_BB_section_v7_20261215.png' },
    { id: 'fig5-7', file: 'fig5-7_virtual_borehole_v7_20261215.png' },
]
const exportProvenance = {}
for (const fig of expectedFigures) {
    const pngPath = path.join(EXPORTS, fig.file)
    const provPath = path.join(EXPORTS, fig.file.replace(/\.png$/, '.provenance.json'))
    const prov = readJson(provPath)
    const info = pngInfo(pngPath)
    const fileHash = sha256File(pngPath)
    const provText = readFileSync(provPath, 'utf8')
    const cornersWhite = Array.isArray(info.corners) && info.corners.every(c => c.every(v => v >= 254))
    const ok = info.width === 3840 && info.height === 2160 && info.mode === 'RGBA'
        && info.alphaMin === 255 && cornersWhite
        && fileHash === prov.output?.sha256 && statSync(pngPath).size === prov.output?.byteLength
        && prov.figureId === fig.id && String(prov.projectId) === '7' && String(prov.versionId) === '7'
        && Array.isArray(prov.requests) && prov.requests.length > 0
        && prov.requests.every(r => String(r.path || '').startsWith('/api/v1/'))
        && String(prov.requests[0].clientPath || '').startsWith('/java-api/v1/')
        && !/Admin@12345|Bearer\s+[A-Za-z0-9._-]+/.test(provText)
    check(`导出 ${fig.id}：3840×2160 RGBA 不透明白底 PNG，SHA-256 与 provenance 一致且不含凭据`,
        ok, JSON.stringify({ sha256: fileHash.slice(0, 16), bytes: statSync(pngPath).size, alphaMin: info.alphaMin, corners: info.corners, buildCommit: prov.buildCommit?.slice(0, 12) }))
    hashes.exports.push({
        figureId: fig.id, file: `docs/v2-p6-redesign/final/exports/${fig.file}`,
        sha256: fileHash, provenance: `docs/v2-p6-redesign/final/exports/${fig.file.replace(/\.png$/, '.provenance.json')}`,
        provenanceSha256: sha256File(provPath), width: info.width, height: info.height, mode: info.mode,
        alphaMin: info.alphaMin, corners: info.corners, byteLength: statSync(pngPath).size,
        buildCommit: prov.buildCommit, exportedAt: prov.exportedAt,
    })
    exportProvenance[fig.id] = prov
}
check('四图 provenance 均记录 figureId/projectId/versionId/buildCommit/requests/analysis/输出哈希',
    expectedFigures.every(f => {
        const p = exportProvenance[f.id]
        return p && p.buildCommit && p.exportedAt && p.output?.sha256 && p.projection && p.origin && p.analysis && p.boreholeInput
    }))
const fig54 = exportProvenance['fig5-4']
const fig55 = exportProvenance['fig5-5']
const fig56 = exportProvenance['fig5-6']
const fig57 = exportProvenance['fig5-7']
check('§5.3 fig5-4 固定 B—B′：8 对象 / 27 环 / 净面积 2262880.188 m²',
    fig54?.section?.objects === 8 && fig54?.section?.rings === 27
    && near(fig54?.section?.netAreaM2, 2262880.188, 0.01)
    && near(fig54?.section?.a?.x, 37421672.485, 1e-3) && near(fig54?.section?.b?.x, 37434472.485, 1e-3))
check('§5.3 fig5-5 固定两点测距 = 8242.045 m（工程距离，不随 20× 显示倍率）',
    near(fig55?.measure?.distanceM, 8242.045, 0.001)
    && fig55?.measure?.distanceText === '8242.045 m'
    && fig55?.measure?.displayZScale === 20)
check('§5.3 fig5-6 同线 2D 环 + 走廊：8/27 环、16/305 孔段、净面积 2262880.188 m²',
    fig56?.section?.objects === 8 && fig56?.section?.rings === 27
    && fig56?.section?.corridor?.holeCount === 16 && fig56?.section?.corridor?.segmentCount === 305
    && near(fig56?.section?.netAreaM2, 2262880.188, 0.01))
check('§5.3 fig5-7 中点虚拟孔：17 层 / 8 邻孔 / J707 186.95 m，煤3-1 顶 104.83 / 底 108.08 / 厚 3.24 m',
    fig57?.virtualBorehole?.layerCount === 17
    && fig57?.virtualBorehole?.usedNeighbors === 8
    && fig57?.virtualBorehole?.nearestDistanceM === 186.95
    && fig57?.virtualBorehole?.neighbors?.[0]?.code === 'J707'
    && fig57?.virtualBorehole?.layers?.some(l => l.layerName === '煤3-1'
        && near(l.topDepthM, 104.83, 0.01) && near(l.bottomDepthM, 108.08, 0.01) && near(l.thicknessM, 3.24, 0.01)))
const fig57Coal = fig57?.virtualBorehole?.layers?.find(l => l.layerName === '煤3-1')
recon.exports = {
    fig5_4: { section: fig54?.section && { objects: fig54.section.objects, rings: fig54.section.rings, netAreaM2: round(fig54.section.netAreaM2, 3) }, output: fig54?.output },
    fig5_5: { measure: fig55?.measure && { p1: fig55.measure.p1, p2: fig55.measure.p2, distanceM: round(fig55.measure.distanceM, 3), displayDistanceM: round(fig55.measure.displayDistanceM, 3), distanceText: fig55.measure.distanceText } },
    fig5_6: { section: fig56?.section && { objects: fig56.section.objects, rings: fig56.section.rings, netAreaM2: round(fig56.section.netAreaM2, 3), corridor: { holeCount: fig56.section.corridor?.holeCount, segmentCount: fig56.section.corridor?.segmentCount } } },
    fig5_7: { virtual: { layerCount: fig57?.virtualBorehole?.layerCount, usedNeighbors: fig57?.virtualBorehole?.usedNeighbors, nearestDistanceM: fig57?.virtualBorehole?.nearestDistanceM, coal: fig57Coal && { layerName: fig57Coal.layerName, topDepthM: fig57Coal.topDepthM, bottomDepthM: fig57Coal.bottomDepthM, thicknessM: fig57Coal.thicknessM } } },
    boreholeInput: Object.fromEntries(expectedFigures.map(f => [f.id, {
        scope: exportProvenance[f.id]?.boreholeInput?.scope,
        requestedVersionId: exportProvenance[f.id]?.boreholeInput?.requestedVersionId,
        sourceVersionId: exportProvenance[f.id]?.boreholeInput?.sourceVersionId,
        frozenBoreholeSnapshotSha256: exportProvenance[f.id]?.boreholeInput?.frozenBoreholeSnapshotSha256,
        notes: exportProvenance[f.id]?.boreholeInput?.note,
    }])),
}

// clean=0 与 clean=1 同构图同哈希
const cleanDir = path.join(FINAL, 'clean0')
const cleanFiles = readdirSync(cleanDir).filter(f => f.endsWith('.png'))
const cleanProv = cleanFiles.length ? readJson(path.join(cleanDir, cleanFiles[0].replace(/\.png$/, '.provenance.json'))) : null
const cleanHash = cleanFiles.length ? sha256File(path.join(cleanDir, cleanFiles[0])) : ''
check('clean=0 导出与 clean=1 图哈希一致（页面只读图注不进入 PNG）',
    cleanFiles.length === 1 && cleanHash === fig56?.output?.sha256 && cleanProv?.output?.sha256 === cleanHash,
    `${cleanFiles[0] || '缺失'} ${cleanHash.slice(0, 16)}`)
if (cleanFiles.length) {
    hashes.clean0.push({ file: `docs/v2-p6-redesign/final/clean0/${cleanFiles[0]}`, sha256: cleanHash })
}

// 帧序列与 manifest 哈希
const frameDir = path.join(FINAL, 'frames')
const manifests = readdirSync(frameDir).filter(f => f.endsWith('_manifest.json')).sort()
const frameSummary = {}
for (const mfile of manifests) {
    const manifest = readJson(path.join(frameDir, mfile))
    const prefix = manifest.prefix
    const files = manifest.frames || []
    let allOk = manifest.status === 'ok' && files.length === manifest.frameCount && files.length > 0
    const rows = []
    for (const frame of files) {
        const fpath = path.join(frameDir, frame.file)
        const exists = existsSync(fpath)
        const hash = exists ? sha256File(fpath) : ''
        const ok = exists && hash === frame.sha256 && frame.width > 0 && frame.height > 0
        if (!ok) allOk = false
        rows.push({ file: frame.file, sha256: hash, manifestSha256: frame.sha256, width: frame.width, height: frame.height, ok, params: frame.params })
        if (exists) hashes.frames.push({ file: `docs/v2-p6-redesign/final/frames/${frame.file}`, sha256: hash, manifest: `docs/v2-p6-redesign/final/frames/${mfile}`, ok })
    }
    hashes.frames.push({ manifest: `docs/v2-p6-redesign/final/frames/${mfile}`, sha256: sha256File(path.join(frameDir, mfile)) })
    frameSummary[prefix] = {
        manifest: `docs/v2-p6-redesign/final/frames/${mfile}`,
        status: manifest.status, frameCount: manifest.frameCount, restored: manifest.restored,
        allHashesMatch: allOk, frames: rows.map(r => ({ file: r.file, width: r.width, height: r.height, ok: r.ok })),
    }
    check(`帧序列 ${prefix}：${manifest.frameCount} 帧，manifest 哈希与 PNG 一致，恢复状态记录完整`,
        allOk && manifest.restored && typeof manifest.restored.applied === 'boolean',
        JSON.stringify({ status: manifest.status, frames: files.length, restored: manifest.restored?.reason }))
}
recon.frames = frameSummary
check('帧导出三类（剖切/沉陷/慢帧剖面）manifest 与 PNG 哈希复核完成',
    manifests.length === 3 && Object.keys(frameSummary).length === 3
    && Object.values(frameSummary).every(v => v.allHashesMatch))

// 关键帧与流程截图尺寸/哈希
const keyframeFiles = readdirSync(KEYFRAMES).filter(f => f.endsWith('.png')).sort()
let keyframesOk = keyframeFiles.length >= 24
for (const name of keyframeFiles) {
    const file = path.join(KEYFRAMES, name)
    const info = pngInfo(file)
    const expectedW = name.startsWith('1280') || name.includes('-1280') ? 1280 : 1920
    const expectedH = expectedW === 1280 ? 800 : 1080
    const ok = info.width === expectedW && info.height === expectedH
    if (!ok) keyframesOk = false
    hashes.keyframes.push({ file: `docs/v2-p6-redesign/final/keyframes/${name}`, sha256: sha256File(file), width: info.width, height: info.height, ok })
}
check('关键帧覆盖 1920×1080 与 1280×800 两档（剖面双轴/扫掠趋势/实际读数/工具状态 + 统计四视图）',
    keyframesOk && keyframeFiles.some(n => n.startsWith('1920-section-d400'))
    && keyframeFiles.some(n => n.startsWith('1280-section-d200'))
    && keyframeFiles.some(n => n.startsWith('stats-mine-1920'))
    && keyframeFiles.some(n => n.startsWith('stats-holes-1920'))
    && keyframeFiles.some(n => n.startsWith('stats-strata-1920'))
    && keyframeFiles.some(n => n.startsWith('stats-engineering-1920')),
    `${keyframeFiles.length} 张`)

const flowFiles = readdirSync(FLOW).filter(f => f.endsWith('.png')).sort()
for (const name of flowFiles) {
    const file = path.join(FLOW, name)
    const info = pngInfo(file)
    const expectedW = name.startsWith('1280') ? 1280 : 1920
    const expectedH = expectedW === 1280 ? 800 : 1080
    hashes.flow.push({ file: `docs/v2-p6-redesign/final/flow/${name}`, sha256: sha256File(file), width: info.width, height: info.height, ok: info.width === expectedW && info.height === expectedH })
}
const flow = readJson(path.join(FINAL, 'continuous-flow.json'))
const flowOk = flow.checks?.length === 24 && flow.checks.every(c => c.ok)
    && flow.requestSummary?.sectionCalls >= 6 && flow.requestSummary?.latencyMs?.count === flow.requestSummary?.sectionCalls
    && flow.requests?.every((c, i) => c.seq === i + 1)
check('§3 连续操作流程自动化 24/24：不离开分析完成拖动/播放/暂停/换工具/切统计再返回，两尺寸无横向溢出',
    flowOk, JSON.stringify({ checks: flow.checks?.length, steps: flow.steps?.length, requests: flow.requestSummary }))
check('§3 流程请求序号与延迟记录已存档（seq 1..N 连续）',
    flow.requestSummary?.firstSeq === 1 && flow.requestSummary?.lastSeq === flow.requests?.length
    && flow.requests?.every((c, i) => c.seq === i + 1),
    JSON.stringify(flow.requestSummary))
recon.continuousFlow = {
    checks: flow.checks?.length, passed: flow.checks?.filter(c => c.ok).length,
    steps: (flow.steps || []).map(s => ({ step: s.step, phase: s.phase, action: s.action })),
    requestSummary: flow.requestSummary,
    networkAudit: flow.networkAudit,
    screenshots: flow.screenshots,
    source: 'docs/v2-p6-redesign/final/continuous-flow.json',
}
check('§3 流程中无 Python 旧业务请求（/api、/static/models、/data）',
    (flow.networkAudit?.legacyBusinessRequests || []).length === 0
    && (flow.networkAudit?.legacyWebSockets || []).length === 0
    && (flow.networkAudit?.debugBridgeWebSockets || []).length > 0,
    JSON.stringify({ legacy: flow.networkAudit?.legacyBusinessRequests?.length, debugBridgeWs: flow.networkAudit?.debugBridgeWebSockets?.length }))

const javaOnly = readJson(path.join(FINAL, 'java-only-audit.json'))
const javaOnlyRoutes = javaOnly.routes || []
const javaOnlyOk = javaOnly.checks?.length === 16 && javaOnly.checks.every(c => c.ok)
    && javaOnlyRoutes.length === 14 && javaOnlyRoutes.every(r => r.ready && r.legacyBusinessRequests?.length === 0
        && r.oldWebSockets?.length === 0 && r.javaRequestCount > 0)
check('关 Python 业务代理（8000 拒连）下普通用户路由全走 Java：14 路由零旧业务请求、零旧 WS、Java 请求非零',
    javaOnly.pythonProxy?.reachable === false && javaOnlyOk,
    JSON.stringify({ proxy: javaOnly.pythonProxy, routes: javaOnlyRoutes.length, java: javaOnlyRoutes.reduce((s, r) => s + (r.javaRequestCount || 0), 0), legacy: javaOnlyRoutes.reduce((s, r) => s + (r.legacyBusinessRequests?.length || 0), 0) }))
recon.javaOnlyAudit = {
    pythonProxy: javaOnly.pythonProxy,
    routes: javaOnlyRoutes.map(r => ({ name: r.name, url: r.url, ready: r.ready, javaRequests: r.javaRequestCount, legacy: r.legacyBusinessRequests?.length || 0, oldWs: r.oldWebSockets?.length || 0 })),
    totalJavaRequests: javaOnlyRoutes.reduce((s, r) => s + (r.javaRequestCount || 0), 0),
    webSocketSummary: javaOnly.webSocketSummary,
    source: 'docs/v2-p6-redesign/final/java-only-audit.json',
}
check('夹具结果单列（W405 临时 5178 / F1/F3 临时 5173 fixture 服务，已停止）',
    ['w405', 'f1', 'f3'].every(k => evidence.logs[k]?.fixture === true && evidence.logs[k]?.failed === 0))
check('自动化通过与业主走查分别登记（本轮仅自动化；业主走查待执行）',
    evidence.automatedRegression.length >= 20 && /待业主走查/.test(evidence.ownerWalkthrough.status))

// ==================== 5) 汇总输出 ====================
const passedCount = checks.filter(c => c.ok).length
const failedCount = checks.length - passedCount
evidence.checks = checks
evidence.passed = passedCount
evidence.total = checks.length
evidence.failed = checks.filter(c => !c.ok).map(c => c.name)
evidence.automatedSummary = {
    status: failedCount === 0 ? 'PASS' : 'FAIL',
    passed: passedCount,
    total: checks.length,
    note: '自动化通过（业主走查未执行，单列于 ownerWalkthrough）',
}
// 失败项清单：自动化失败（应为空）+ 已记录偶发
if (failedCount > 0) failures.push({ suite: 'delivery-evidence', failed: evidence.failed })
evidence.outstandingFailures = failures
evidence.hashVerification = {
    exportsAllMatch: hashes.exports.every(e => {
        const prov = readJson(path.join(ROOT, e.provenance))
        return e.sha256 === prov.output.sha256
    }),
    framesAllMatch: Object.values(frameSummary).length > 0 && Object.values(frameSummary).every(v => v.allHashesMatch),
    keyframesAllMatch: hashes.keyframes.every(k => k.ok),
    flowAllMatch: hashes.flow.every(f => f.ok),
}

writeFileSync(path.join(FINAL, 'reconciliation.json'), JSON.stringify(evidence, null, 2))
writeFileSync(path.join(FINAL, 'hashes.json'), JSON.stringify(hashes, null, 2))
console.log(`\n${failedCount ? 'FAILED' : 'ALL PASS'}  ${passedCount}/${checks.length}`)
process.exitCode = failedCount === 0 ? 0 : 1

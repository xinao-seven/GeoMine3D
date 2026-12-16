# tools/bvh-benchmark

F2（three-mesh-bvh 拾取加速）的实测工具，零 npm 依赖：只用 Node 内置模块 + 本机 Chrome/Edge。

## 文件

| 文件 | 作用 |
|---|---|
| `serve.mjs` | 静态服务器：`/node_modules/*` → `GeoMine3D/node_modules`，`/static/*` → `$BVH_MODELS_ROOT`（需指向包含 `models/web_package/...` 的模型目录），`/*` → `page/`。 |
| `run.mjs` | 启动 Chrome（headless=new）+ CDP，打开 bench 页面，等 `window.__benchResult`，保存 JSON 并打印摘要。 |
| `page/index.html` `/page/bench.js` | 实测页面：加载真实 GLB、生成固定拾取点、测改造前后延迟/FPS/内存/语义/释放。 |
| `app-smoke.mjs` | 真实应用冒烟：起 Vite dev → `/workspace/local` → 用应用自己的 loader 加载模型 → 点击选中 → 卸载释放。 |

## 快捷命令

先准备包含 `models/web_package/` 的模型目录，并通过 `BVH_MODELS_ROOT` 指定：

```powershell
$env:BVH_MODELS_ROOT = 'D:\models\static'
```

```bash
# 完整：282 点 × 3 轮，解除 rAF 上限
node tools/bvh-benchmark/run.mjs --label uncapped

# 保留 headless 默认 rAF（约 100Hz）
node tools/bvh-benchmark/run.mjs --label capped --capped

# 低端机模拟：CPU 4× 降频，1 轮
node tools/bvh-benchmark/run.mjs --rounds=1 --cpu-slowdown=4 --label cpu4x

# 冒烟（样本量不足，不要引用数字）
node tools/bvh-benchmark/run.mjs --quick --label smoke

# 真实应用冒烟
node tools/bvh-benchmark/app-smoke.mjs
```

原始结果写到 `docs/bvh-benchmark/raw/`，报告见 `docs/F2_BVH拾取加速实测.md`。

## 测试口径

- 场景：`model_combined.glb`（14 层，739,548 三角形）+ `roadways.glb`（332,712）+ `working_faces.glb`（31,776），合计 1,104,036 三角形；地层挂不可见 `EdgesGeometry`，与前端加载器一致。
- 样本：150 个均匀表面点 + 60 个热点（巷道/工作面/煤层）+ 72 个屏幕网格点，共 282 点，固定种子 `0x5eedb3f2`，两种模式复用同一批 NDC。
- 改造前 = three.js 原生 `Mesh.raycast` + 全部交点；改造后 = `computeBoundsTree` + `acceleratedRaycast` + `firstHitOnly`。
- 计时包含 `intersectObjects` 和业务对象回溯；FPS 每帧 1 次拾取 + 1 次渲染 + `gl.finish()`。
- 语义校验：逐点比较命中对象、命中点、工程坐标（式 5-2 反算）与测距距离，要求零差。

## 注意

- 需要本机安装 Chrome 或 Edge；可用 `CHROME_PATH` 指定。
- `--capped` 只是保留 headless 默认 rAF 节奏（实测约 100Hz），不代表真实显示器 vsync；真实 60Hz 显示器的帧率 = min(实测值, 60)。
- `--cpu-slowdown` 是 Chrome DevTools 的主线程降频模拟，用于验证“CPU 越慢，BVH 相对收益越大”，绝对值以目标机器为准。

# F3 · 3D/2D 同线联动与剖面书签（前端侧 / W6-01）

> 基线：`xinao-seven/gemine3d-integration` @ b308422（含 F1 剖面填充面、F2 BVH 拾取、W4-05 fixture|java 数据源）。
> 方案依据：《05_方案_第五章系统_Java后端与简历》§5 F3；`docs/java-backend/BREAKDOWN.md` §2.2 P0-6、§2.3 BookmarkWrite、§5 W6-01。
> 日期：2026-12-10。

## 1. 交付范围

| 需求 | 实现位置 | 说明 |
|---|---|---|
| 剖面线端点可拖拽 | `src/three/managers/SectionLineManager.ts` | 三维 A/B 球体手柄 + 竖直剖面片 + 保留侧裁剪平面；真实指针事件拖动，拖动时临时禁用 OrbitControls，并吞掉尾随 click |
| 拖动时三维裁剪/二维剖面同步 | `SceneCanvas.vue`（`syncSectionLineManager`、result watcher）、`sectionStore.requestSection` | 线与裁剪面本地即时更新；响应到达后重建三维填充面，二维 ECharts 读同一份 `result` |
| 请求 AbortController、过期丢弃 | `src/stores/sectionStore.ts` | 新请求 abort 旧请求；序号再兜底丢弃晚到响应；流水账 `issued/applied/aborted/dropped` |
| 双向高亮 | `SceneCanvas.vue` 选中回调、`SectionProfileChart.vue` | 三维点击记 `highlightSource='3d'`；二维点击记 `'2d'`；二维图追加 `__section_highlight__` 高亮环叠层 |
| 书签保存/恢复 | `src/api/bookmarks.ts`、`src/stores/bookmarkStore.ts`、`SectionBookmarkPanel.vue` | 按 BREAKDOWN §2.3 契约；Java CRUD 与 localStorage 两种适配器同接口 |
| 重开项目恢复同一视图 | `bookmarkStore` + `SceneCanvas.restoreBookmarkView` | 项目级“最后书签”指针；工作区挂载、工程原点就绪后自动恢复 |
| 数据源抽象 | `src/api/section.ts`、`src/api/javaClient.ts` | `fetchSectionResult(request, {signal})`；`setSectionProviderOverride` 仅用于联调/自动化 |

## 2. 关键设计

### 2.1 剖面线状态

`sectionStore.line` 是唯一权威状态：

```
{ a: {x,y}, b: {x,y}, corridorHalfWidthM, retainedSide: 'LEFT'|'RIGHT' }
```

- 端点使用项目 CRS 真实坐标，与 W4-01 `SectionRequest` 和书签契约一致；
- 三维显示时减工程原点，竖向乘 catalog `displayZScale`，与 `SectionFillManager` 同尺度；
- 保留侧法向：A→B 左法向 `(-uy, ux, 0)`；`LEFT` 用法向正侧，`RIGHT` 反向；
- 裁剪作用于**已加载模型材质**（局部裁剪平面，世界坐标），不裁剪剖面填充面本身。

### 2.2 请求时序

```
pointermove → SectionLineManager 更新线/裁剪面 → store.updateLine
            → 110ms 冷却窗口内合并请求
            → requestSection: abort 旧 controller → fetchSectionResult(..., signal)
            → 响应: 序号匹配才 applyResult；否则 dropped++
pointerup   → 立即发最后一帧（immediate）
```

拖动实测（`docs/f3-captures/f3-drag-line-3d.png` 对应的那轮）：
`issued=8, applied=2, aborted=6, dropped=0`，最终响应端点与松手端点逐位一致。

### 2.3 书签契约对接（Java W6-01）

请求/响应字段完全按 BREAKDOWN §2.2 P0-6：

```json
{
  "modelVersionId": "...", "name": "...",
  "a": {"x": 37421672.485, "y": 4300144.085},
  "b": {"x": 37434472.485, "y": 4300144.085},
  "corridorHalfWidthM": 300, "retainedSide": "RIGHT", "displayZScale": 40,
  "camera": {
    "positionM": {"x": 0, "y": 0, "z": 0},
    "targetM": {"x": 0, "y": 0, "z": 0},
    "up": {"x": 0, "y": 0, "z": 1}, "zoom": 1
  },
  "layerStates": [{"objectCode": "L01", "visible": false, "opacity": 1}]
}
```

- **相机**：`positionM/targetM` 保存的是工程坐标。`coordinateTransform.ts` 提供
  `engineeringToWorld / worldToEngineering / engineeringDirectionToWorld`，
  按“减去原点、竖向乘当前生效倍率、geoRoot 绕 X 轴 −90°”做双向换算；
- **displayZScale**：保存当前生效 `sceneStore.verticalScale`（用户可调），恢复时先写回再换算相机；
- **layerStates**：按剖面对象编码（契约要求 objectCode 在本版本存在且唯一）；
- **viewState（本地旁路）**：地层/钻孔/井巷图层开关、整体透明度、边缘线、填充面开关
  不属于 Java 契约，保存在 `geomine.section-bookmark-view.v1.<projectId>`；恢复时合并；
- **存储选择**：`VITE_SECTION_SOURCE=java` 且路由不是 `local` 且配置了
  `VITE_JAVA_PROJECT_ID` → Java CRUD；否则 localStorage 适配器（同 DTO、同 UI）；
- **重开项目**：保存/恢复都会写 `geomine.last-section-bookmark.v1.<projectId>`；
  工作区挂载、工程原点就绪后自动恢复该视图；`local` 演示刻意不自动恢复，避免与 F1 验证互相干扰。

## 3. 验证

### 3.1 命令

```bash
cd GeoMine3D && npm run build      # vue-tsc -b && vite build
npm run dev                        # 5173（fixture 模式）
node tools/verify-section-fill.mjs        # F1 回归
node tools/verify-f3-linkage-bookmark.mjs # F3 新验证
```

### 3.2 结果

- `npm run build`：通过（仅保留既有 chunk > 500 kB 提示）。
- `verify-section-fill.mjs`：全部 PASS（8 对象 / 27 环 / 面积 / 原点优先级 / 无泄漏）。
- `verify-f3-linkage-bookmark.mjs`：全部 PASS，覆盖：
  - 真实鼠标拖动端点 B：端点改变、手柄与 store 一致、最终响应 = 松手端点；
  - 请求流水账：`issued=8 / applied=2 / aborted=6 / dropped=0`，provider 侧确认 6 次 abort；
  - 保留侧裁剪平面单位法向且随线更新；三维填充面 8 对象重建；二维横轴 = 新线长度；
  - 三维点击 U04F3 → 二维高亮来源 `3d`，高亮叠层环数 = 27 + 5；
  - 二维点击 → 高亮来源 `2d`，三维填充面镜像同一对象；
  - 书签保存：端点、保留侧、倍率 40、工程坐标相机、8 条 layerStates、viewState 旁路、最后视图指针；
  - 恢复：端点/保留侧/倍率/对象状态/场景图层/相机全部一致（相机最大差 1.54e-9）；
  - 整页重载（重开项目）：自动恢复同一书签，8 对象重建、相机最大差 1.54e-9。

### 3.3 截图

| 文件 | 内容 |
|---|---|
| `docs/f3-captures/f3-drag-line-3d.png` | 拖动后的三维剖面线/端点/填充面 |
| `docs/f3-captures/f3-3d-to-2d-highlight.png` | 三维点击后整页（二维高亮环叠层） |
| `docs/f3-captures/f3-bookmark-restored.png` | 书签恢复后的整页 |
| `docs/f3-captures/f3-bookmark-auto-restore-3d.png` / `-page.png` | 重载后自动恢复的三维/整页 |

## 4. 已知限制

1. **冻结夹具只含 B—B′**：fixture 模式下任意端点请求会抛
   `SectionLineUnsupportedError`，UI 的“端点拖拽”开关置灰并提示切换 Java 数据源；
   自动化验证通过 `setSectionProviderOverride` 注入接口级 provider 模拟 Java 返回。
2. **模型裁剪的本地取证**：`/workspace/local` 没有业务模型，F3 脚本断言裁剪平面的
   法向/常数与线同步；实际模型材质裁剪路径需要连接 Java 项目后复核（本地代码对所有
   已加载模型材质生效）。
3. **二维命中歧义**：剖面填充按非零环绕规则绘制，重叠区域由 ECharts 决定命中对象；
   三维→二维方向是精确三角化拾取，二维→三维方向验证的是“来源与镜像一致”，
   不强制命中某个指定对象。对象列表行点击仍是确定性的精确定位入口。
4. **viewState 未进 Java 契约**：见 OPEN QUESTIONS。
5. **工程坐标读数（测距/拾取）**：方案 §5 F3 提到，但不在本次任务范围（任务只列
   端点拖拽/联动/书签），留给 W6-02 或后续工作项。

## 5. OPEN QUESTIONS（需业主拍板）

1. **书签 viewState 是否进入 W6-01 契约？** 当前 Java `BookmarkWrite` 只含剖面对象
   `layerStates`；地层/钻孔/井巷显隐与边缘线开关由前端本地旁路保存。若要求跨设备恢复
   完整场景，需要在契约中增加明确的场景图层字段（并定义 objectCode/layerKey 的校验规则）。
2. **`displayZScale` 语义**：当前保存“用户当前生效的竖向倍率”（例如 40），恢复时写回
   滑块。BREAKDOWN 同时写到“正式包值为 20 / 显示状态”。请确认书签应恢复用户倍率，
   还是只记录 catalog 基准 20 并在打开时保持用户本地倍率。
3. **冻结夹具是否补多线样本？** 若希望不依赖 Java 也能演示任意线拖动，需要导出
   B—B′ 之外若干条剖面的环数据作为夹具；否则 fixture 模式只能看 B—B′。
4. **二维环命中的期望行为**：重叠/带洞多边形在 ECharts 非零环绕下可能命中外层对象。
   若要求“点到哪个环就高亮哪个环”，需要改为逐环独立 hit-test（或只在对象列表/三维侧选择），
   这会增加二维图实现复杂度。
5. **Java 书签联调方式**：前端已按契约实现，但尚未在真实 W6-01 接口上跑通；需要后端
   提供可访问的项目 ID/JWT 后做一次 CRUD + 历史版本恢复联调（W6-01 验收项）。
6. **模型裁剪验收**：建议在 Java 项目（含 8 对象模型）复跑一次拖动，确认材质裁剪在
   真实大模型上的观感与性能；本地自动化只覆盖平面参数。

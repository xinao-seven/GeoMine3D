# P3 工程附属模型合同与 P4 接入约定

**两份 QA GLB 的节点矩阵均已完成配准。** `shiftM=0.321506` 是工程 Z 轴的配准记录，`shiftApplied=true`。加载完整 GLB 时保留节点矩阵，额外平移为零。禁止将 `shiftM` 再填入旧加载器的 `z_offset_m`。

## Java 接口

路径相对 Java `/api/v1`。所有请求带 `Authorization: Bearer <token>`，沿用项目的 `PROJECT_READ` 读权限。项目、版本和资产 ID 在 JSON 中为十进制字符串。按版本查询，切换后须丢弃旧响应。

| 方法和路径 | 成功行为 |
| --- | --- |
| GET `/projects/{p}/versions/{v}/auxiliary-models` | 200，返回 `{data: [...]}`。无数据时为空数组。按 `kind` 区分两类。 |
| POST `/projects/{p}/versions/{v}/auxiliary-models` | 只有 ADMIN 具备 `AUXILIARY_REGISTER`，multipart 一批三份文件。初次和重放均为 200，返回与 GET 相同的列表。 |
| GET `/projects/{p}/versions/{v}/auxiliary-models/{assetId}/file` | 200，原始 GLB 字节，`model/gltf-binary`，含 Content-Length 和双引号包围的完整 SHA-256 强 ETag。鉴权和归属检查先于 If-None-Match，命中返回 304。无 variant。 |
| GET `/projects/{p}/audit-events?action=AUXILIARY_REGISTER` | 成功事件含 actorId、projectId、modelVersionId、traceId、detail.before/after、reused 和 source。按响应 X-Trace-Id 对账。 |

### 绑定与指纹

下表三项都是必传文件字段。使用原始字节 SHA-256，文件名仅供辨认。重新序列化配准 JSON 也会改变哈希。

| multipart 字段 | QA runtime 相对文件 | 字节 | SHA-256 |
| --- | --- | ---: | --- |
| roadway | engineering_layers/roadways.glb | 8446600 | `f5cd2701f0bf3c43b23e39e3b9f2b90811267b7cdd19fd73d4554e772c86ecab` |
| workingFace | engineering_layers/working_faces.glb | 639800 | `e07684004648cc79b66dfdccb5f145d5588702b558ed8295e1d77babb96caca8` |
| alignment | engineering_alignment.json | 403 | `eac2566fc069c173ffdfee091e5312f07d0b96895977f9733b41c660326524ce` |

补录仅面向未归档项目的 12-04 READY 版。按项目和版本 ID 核对归属，再核对项目 CRS、目录原点和以下三项哈希。使用版本详情解析实际 ID，示例库的 ID 不可跨库沿用。

| 版本字段 | 正式样本 SHA-256 |
| --- | --- |
| catalogSha256 | `0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa` |
| packageManifestSha256 | `ebb32e1c6e93472fd48b576e2d1a967ce5ca67f2fbda43108683f7e1d8b39a53` |
| boreholeSnapshotSha256 | `6dbdabd62f3479176e4aadec93ff48b476983b9a6ba82cb3cc6550f6c7854d69` |

### 列表字段

| 字段 | 语义 |
| --- | --- |
| id / projectId / modelVersionId | 附属资产 ID 和绑定的项目、版本。附属 ID 与地层 ID 分属两张表，前端按版本、kind 和 code 隔离。 |
| kind / code | `roadway / roadways` 或 `workingFace / working_faces`。两个 GLB 各自只有一个 geometry_0 网格，不能由节点名推断 W001–W098 分区。 |
| source / createdBy / createdAt | 固定来源 `chapter05_geomine3d_20261204`、首次补录主体 ID、UTC 时间。重放保留原记录，当前操作人记在审计里。 |
| fileSha256 / alignmentSha256 | 原始 GLB 与配准 JSON 的字节哈希，小写十六进制。下载后可独立重算。 |
| crsKey / originM | 项目 CRS 原值（正式项目 Gauss-Kruger，按 CGCS2000 GK 37 带解释），版本工程原点 `{x,y,z}`，单位 m。 |
| upAxis / metersPerUnit | `Z` / `1`，局部工程米，未预乘 20。 |
| shiftM / shiftApplied | 标量 Z 平移，单位 m，正数向上。两份原件均为 `0.321506 / true`，水平偏移为零（浮点误差忽略）。 |

### P4 几何与存储

1. P4 选择同项目同版本的 `workingFace`，校验上述 fileSha256、alignmentSha256、单位和原点。缺记录、鉴权失败或不一致时停止绑定并显示原因。通过鉴权下载，不拼接静态目录、对象键或机器路径。
2. 读取原始 POSITION 时先应用 GLB 节点世界矩阵一次，获得局部工程米，再加 originM 得到投影坐标和真实标高。已由 GLTFLoader 保留节点层级时，不再手动变换。原件 mesh 矩阵平移为 `[0, 9.313225746e-10, 0.32150643901923104]` m。配准文件记录到小数点后六位，20× 显示差约 6.430129，与六位值乘 20 的 6.430120 相差小于 0.00001。切换倍率从工程值重算。
3. 工作面首个 POSITION 的 Z 为 −29.39272117614746 m，经节点变换后为 −29.07121473712823 m。巷道相应为 −101.93281555175781、−101.61130911273858 m。验证时对照[下载和实测矩阵](p3-verification/qa.json)。
4. 沉陷场仍需独立核对 8 个地层 GLB、POSITION 哈希与顶点顺序。P3 两类附属资产不加入地层或壳求交。P4 分析资产可复用 `BlobKeys`、`ObjectStore`、`FileBlobRepository` 和事务审计。新增引用必须同步覆盖 `FileBlobMapper.countReferences`，不得占用附属模型的两个 kind。

### 事务与失败

Flyway `V4__auxiliary_models.sql` 新建 `auxiliary_models`，使用项目/版本复合外键与版本/kind 唯一键。三份文件全部匹配后才按哈希写对象。数据库事务先锁定项目并检查归档，统一登记 blob、两条资产及成功审计。冲突或失败整批回滚，已上传但未引用的对象可能保留，无法从业务接口读取。失败审计在已确认目标归属后单独记录；鉴权或参数绑定阶段拒绝的请求不会进入补录事务。重放仍校验全部原件，审计标识 `reused=true`。不写 model_assets、版本快照或发布指针。

缺 multipart 字段返回 400，未认证 401，非管理员补录 403，归属错误或缺资产 404，草稿、归档、正式版不匹配或既有冲突 409，文件指纹或 CRS 不符 422。错误沿用 Java 信封。原 FastAPI 专用补录端点与旧交付包导入中的井巷自动登记已移除。

## 复验

从 `backend-java/` 执行。验收脚本需要 Node 22+、已启动的 Java、MySQL、MinIO 和 Redis。通过环境变量提供 `P3_ADMIN_PASSWORD`，默认用户名 admin，可由 `P3_ADMIN` 覆盖。默认 QA 路径为 `E:/thesis/thesis_writing/qa/chapter05_geomine3d_20261204/runtime`，可用 `P3_QA` 覆盖。正式包 hybrid 目录可用 `P3_PACKAGE` 覆盖。

```powershell
$env:DOCKER_HOST='npipe:////./pipe/dockerDesktopLinuxEngine'
mvn clean test "-Dgeomine3d.perf=true" "-Dgeomine3d.package=E:/thesis/experiments/models/deliveries/hybrid_five_unit_gpr_engineering_20261204/hybrid"
$env:P3_BASE='http://127.0.0.1:28362'
node scripts/verify-p3-auxiliary.mjs --fixture
```

`--fixture` 仅用于隔离库，会新建项目、导入并发布正式包、创建 EDITOR，再进行坏文件、补录、下载、越权、重放、审计和 Golden 复验。在已有验收环境运行时去掉此参数，指定 `P3_PROJECT`、`P3_VERSION`、`P3_EDITOR`、`P3_EDITOR_PASSWORD`。这也会写入补录审计。

本次在独立 Java 实例与隔离库运行，关闭 Redis 和数据库分析缓存，复验 B—B′ 全精度环顶点（相对误差上限 1e-9）与走廊。证据见[测试输出](p3-verification/tests.txt)与[脚本输出](p3-verification/qa.json)。未修改交付库、前端或部署。浏览器同屏加载、显隐及业主走查留给前端联调。

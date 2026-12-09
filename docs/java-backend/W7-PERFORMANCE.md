# W7 剖面 / 走廊 / 虚拟孔接口性能实测

> 目的：为 W7-01 与 W8-02 提供可核验的【实测】数字。按 Q07，**压测不作为发布闸门**，
> 本文件只记录环境、方法、延迟与错误率，不设置通过阈值。

## 1. 环境

| 项 | 值 |
|---|---|
| 日期 | 2026-12-10（本机 UTC+8） |
| 主机 | AMD Ryzen 5 5600（6 核 12 线程），15.95 GiB RAM，Windows 10 Pro 19045 |
| 容器运行时 | Docker Desktop 29.9.2（Linux 容器，BuildKit v0.34.0） |
| 应用 | 本仓库 `backend-java` 构建镜像 `w7-verify-app`，Eclipse Temurin 21 JRE，容器内 `-XX:MaxRAMPercentage=75` |
| 数据库 | MySQL 8.0 容器（隔离 Compose 项目 `w7-verify`，数据卷全新） |
| 缓存/存储 | Redis 7.4.12（仅健康探针）；MinIO `elestio/minio` 最新版 |
| 网络 | 客户端 → Docker 端口映射（`localhost:18081`），HTTP/1.1 keep-alive |
| 客户端 | Python 3.12.3 + requests 2.34.2，同一台主机 |
| 容器可见内存 | 7.73 GiB（Docker VM） |

## 2. 数据与参数

- 输入：12-04 正式融合包 `hybrid_five_unit_gpr_engineering_20261204/hybrid`，
  35 文件 / 104,316,645 bytes；8 个对象（L01 L02 U04F1 U04F2 U04F3 C22 L06 L07），
  12 孔 / 268 层段；版本 `displayZScale=20`。
- 导入结果：catalog `0f335cc8…`、包清单 `ebb32e1c…`、钻孔快照 `6dbdabd6…`，
  与 W2/W4 记录一致；导入后发布为当前版本。
- 固定请求参数（每轮完全相同）：

| 接口 | 请求 |
|---|---|
| `POST /api/v1/projects/{p}/analysis/section` | `modelVersionId`, A(37421672.485, 4300144.085), B(37434472.485, 4300144.085), `corridorHalfWidthM=300` |
| `POST /api/v1/projects/{p}/analysis/section-boreholes` | 同上（B—B′，±300 m） |
| `POST /api/v1/projects/{p}/analysis/virtual-borehole` | `modelVersionId`, point(37428072.485, 4300144.085) |

## 3. 方法

```bash
python tools/e2e/main_chain.py \
  --base-url http://localhost:18081 \
  --bench --warmup 5 --iterations 30 \
  --out target/w7-live-report.json
```

- **顺序请求**（单客户端、无并发），先 5 次预热（不计入），再连续 30 次计时；
  使用同一 `requests.Session` 复用连接，延迟不含重复 TCP 握手。
- 延迟 = 客户端发起 HTTP 到收到完整响应体；包含服务端读取 GLB、求交/投影/IDW、
  JSON 序列化与网络传输。
- P50/P95/P99 使用 nearest-rank 百分位：
  `rank = max(1, ceil(p/100 × n))`，与常见压测报告口径一致。
- 错误率 = 非 200 响应数 / 总请求数；本轮全部 0。
- **未启用 W4-04 缓存**（尚未实现），因此每次请求都是真实重算；Redis 不参与。
- 应用在 5 次预热前已完成一次导入与发布；JVM JIT/连接池/PageCache 处于热状态，
  与“交互式工作台连续拖动/切换”的典型场景更接近，但不代表冷启动延迟。

## 4. 结果（n=30，warmup=5）

| 接口 | P50 (ms) | P95 (ms) | P99 (ms) | Mean (ms) | Min (ms) | Max (ms) | 响应体 (bytes) | 错误率 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 剖面 `section` | **142.1** | **205.6** | 243.6 | 152.6 | 131.7 | 243.6 | 393,468 | 0% |
| 走廊 `section-boreholes` | **48.1** | **50.8** | 51.6 | 48.3 | 47.2 | 51.6 | 79,905 | 0% |
| 虚拟孔 `virtual-borehole` | **48.1** | **51.7** | 51.9 | 47.6 | 24.6 | 51.9 | 22,561 | 0% |

顺序吞吐（同一进程、含响应读取）：

| 接口 | requests/s |
|---|---:|
| 剖面 | 6.55 |
| 走廊 | 20.69 |
| 虚拟孔 | 21.01 |

导入/发布（同一次干净环境运行，仅一次，不作分布统计）：

| 操作 | 耗时 |
|---|---:|
| 导入 35 文件 / 104 MB（multipart + 校验 + 内容寻址 + 8 资产 + 12/268 钻孔） | 3.50 s（另一次已热环境为 1.81 s） |
| 发布（指针 + 履历 + 审计同事务） | < 100 ms（脚本未单独计时，含在发布请求内） |

## 5. 解读与边界

1. **剖面是主耗时**：B—B′ 需要读取 8 个对象的壳并求交、拼环，响应约 393 KB
   （27 环全精度顶点 + 两位小数副本 + 内嵌走廊），P50 约 142 ms。
2. **走廊/虚拟孔约 48 ms**：主要成本是钻孔快照反序列化与 IDW/投影，
   响应体小且稳定，P95 与 P50 接近。
3. **首尾差异**：虚拟孔出现一次 24.6 ms 的低值（JIT/缓存抖动），P50/P95 更适合作代表。
4. **与 W4-04 的关系**：当前没有 Redis/DB 缓存；加入缓存后同参数重复请求应显著低于本表，
   但那属于后续工作项，不能用本表推断缓存后性能。
5. **不代表并发上限**：单客户端顺序请求、单机 Docker、共享宿主 CPU；
   并发吞吐、连接池竞争、大包并发导入均未测。
6. **不设闸门（Q07）**：本表只作为简历【实测】与容量判断的参考，
   发布流程不因数字高低阻断。
7. **可复跑**：`tools/e2e/main_chain.py` 会在新项目上重新导入同一包并输出
   `target/w7-live-report.json`；换机器/换数据量时数字会变，应同时记录环境。

## 6. 原始数据

- `docs/java-backend/captures/w7-live-report.json`：完整 JSON（环境、导入哈希、三个接口全部样本的汇总、
  P50/P95/P99、payload、错误数）。
- `docs/java-backend/captures/w7-live-e2e-run.txt`：脚本 stdout 原文。
- `backend-java/target/w7-live-report.json` / `target/w7-live-e2e-run.txt`：复跑时重新生成。
- `docs/java-backend/W7-ACCEPTANCE.md` §2.2：同一轮 E2E 的 PASS 摘要。

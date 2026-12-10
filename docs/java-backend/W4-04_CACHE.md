# W4-04 分析结果指纹缓存

> 状态：已交付（P1，Q07 明确不作为论文切换闸门）。
> 覆盖剖面 `/analysis/section`、走廊 `/analysis/section-boreholes`、虚拟孔 `/analysis/virtual-borehole`。
> 代码入口：`domain/analysis/AnalysisCacheKey.java`、`AnalysisCacheService.java`、`infra/cache/*`、
> `infra/persistence/MybatisAnalysisResultStore.java`。

## 1. 结论

- 同版本、同端点、同走廊半宽、同算法版本、同实现版本的重复请求直接复用结果；A/B 交换、
  任一坐标变化、宽度变化、版本变化、算法名变化、实现版本变化都会换键。
- **实现版本维度**：`frozen-python-section-v1` 之类算法名只在语义变更时人工递增，
  无法覆盖“语义未变、实现/常量变化”。W4-05 首跑曾因 2026-12-09 旧缓存让顶点差
  1 ULP，因此键里加入可配置的实现版本（默认取应用版本号），发布新代码后旧键自然失效。
- 缓存分两层：Redis 热层 → `section_results` 冷层（仅剖面/走廊）→ 真实计算。
  Redis 与 DB 主键共用同一指纹，实现版本变化时两层同时换键。
- Redis 不可用时静默降级为直算，接口仍返回 200；故障后进入 10 s 抑制窗口，
  避免每个请求都等待连接超时。
- 版本发布/回滚**不清缓存**：键含 `model_version_id`，旧版本结果天然隔离，
  回滚到同一不可变版本可直接复用。
- 同键并发在单 JVM 内单飞（64 条分段锁）；多实例最多重复计算一次，结果确定且
  DB 主键收敛，不引入 Redis 分布式租约。取舍见 §5。

## 2. 缓存键

规范串（`v2|kind|version=…|a=x,y|b=x,y|halfWidthM=…|algorithm=…|revision=…`）：
命中键是规范串的 SHA-256 十六进制指纹，Redis 键与 `section_results.fingerprint`
共用同一个指纹。

| 维度 | 是否参与 | 说明 |
|---|---|---|
| `model_version_id` | 是 | 版本不可变；发布/回滚不失效缓存 |
| A→B 有序端点 | 是 | 交换端点会翻转里程与偏距符号，必须换键 |
| 走廊半宽 `corridorHalfWidthM` | 是 | 默认 300 m 也显式入键 |
| 算法名 | 是 | `frozen-python-section-v1` / `corridor-projection-v1` 等语义版本 |
| 实现版本 `revision` | 是 | 默认应用版本号；代码/常量变化时改配置即可整体换键 |
| 结果种类 | 是 | `section` / `corridor` / `virtual` 分开 |
| 虚拟孔单点 | 是 | 无 `section_results` 对应列，只走 Redis |
| 项目 ID | 否 | 版本 ID 全局唯一，且请求入口已校验项目归属 |

实现版本来源：`app.analysis-cache.algorithm-revision`，默认
`${ANALYSIS_CACHE_ALGORITHM_REVISION:@project.version@}`（构建期替换为 Maven 版本），
也可用环境变量覆盖。空白值统一归一为 `unknown`。Redis 键与 `section_results`
主键都是同一个指纹，因此实现版本变化时两层一起失效；
`section_results.algorithm_version` 列仍只记录语义算法名，便于人工排查。

数值规范化：`Double.toString` 的最短往返表示，`-0.0` 归一为 `0.0`；不额外舍入，
因此 `300` 与 `300.0` 同键，而 `37421672.485` 的任意末位变化都会换键。
非有限坐标在键构造处直接拒绝（正常入口此前已校验）。

## 3. 读取顺序与写入

```
鉴权 + 项目/版本校验
        │
        ▼
Redis get(key) ──命中──▶ 反序列化返回
        │未命中/不可用
        ▼
section_results (仅 section/corridor) ──命中──▶ 回填 Redis → 返回
        │未命中
        ▼
本地分段锁（同指纹单飞）→ 二次检查 → 真实计算
        │
        ├─▶ 写 section_results（payload JSON，主键收敛）
        └─▶ 写 Redis（TTL 1h，可配置）
```

- 写入顺序为“先冷层后热层”；任一层失败只记录日志，不影响响应。
- 只有成功结果入缓存；抛异常不写。
- 反序列化失败按未命中处理（例如算法升级后 DTO 字段变化）。
- Redis TTL 默认 1h（`app.analysis-cache.ttl`），仅控制热层占用；DB 冷层长期保留。

## 4. 降级

`RedisAnalysisCache` 捕获所有 Redis 运行时异常：

1. 本次返回未命中，请求走冷层/直算；
2. 设置 `failureBackoff`（默认 10 s）抑制窗口，窗口内不再访问 Redis；
3. 只记录一次告警，恢复后记录一次 info。

DB 冷层同样“失败即未命中”。因此 MySQL 正常、Redis 宕机时，接口仍返回 200，
最坏退化到加入缓存前的直算延迟。冷层关闭（`app.analysis-cache.db-enabled=false`）
时可完全退化为直算。

## 5. 同键单飞与取舍

实现：`AnalysisCacheService` 用 64 条 `ReentrantLock` 按指纹哈希取模分段，
拿到锁后二次检查两层缓存，只有第一个请求真正计算。

**为什么不用 Redis 租约：**

- 分析是确定性、幂等计算，多实例并发最多重复算一次，结果一致；
- `section_results` 主键会让重复写自然收敛为一行；
- Redis 租约需要续期、按所有者释放、故障接管，而且 Redis 本来就是可选依赖——
  把正确性建立在可选组件上会违背 Q07“Redis 不可用时直算可用”；
- 单 JVM 内单飞已经覆盖工作台重复拖动/重复点击的主要场景。

代价：多实例同时首次请求同一键时可能重复计算；这是可接受的冗余。

## 6. 测试证据

| 测试 | 覆盖 |
|---|---|
| `AnalysisCacheKeyTest`（10） | 同输入同键；A/B 交换、端点、宽度、版本、算法名、实现版本、种类变化换键；空白实现版本归一；`-0.0` 归一；非有限值拒绝 |
| `AnalysisCacheServiceTest`（8） | Redis 命中、DB 冷层命中与回填、未命中写两层、旧实现版本键不再命中、虚拟孔不入 DB、关闭开关直算、坏载荷按未命中、16 线程同键只算一次 |
| `RedisAnalysisCacheTest`（7） | 键前缀、TTL 写入、停机返回空且抑制重试、写失败不抛、关闭时不访问 Redis |
| `AnalysisCacheApiTest`（4，Testcontainers Redis + MySQL） | 第二次同参请求不再读 GLB；清空 Redis 后由冷层服务；宽度/交换/端点变化重算；三类结果都写入 Redis |
| `AnalysisCacheDegradationIT`（1） | Redis 指向不可达端口且关闭冷层时，两次请求都直算且结果一致 |
| `AnalysisCachePerformanceIT`（1，`-Dgeomine3d.perf=true`） | 下面性能对比 |

回归：`mvn test` 全绿（213 tests，0 failures，以最新 `mvn test` 为准；其中性能取证默认跳过）。

## 7. 性能对比（n=30）

**环境**：Windows 10 Pro 19045，AMD Ryzen 5 5600（6C/12T），15.95 GiB；
Java 21.0.12 Temurin；MySQL 8.0 与 Redis 7 Testcontainers；同一 JVM 内通过 MockMvc
调用（不含网络，含 Jackson 序列化/反序列化与完整接口处理）。

**数据**：12-04 正式融合包（35 文件 / 104,316,645 bytes，8 对象 / 12 孔 / 268 层段）；
固定 B—B′：A(37421672.485, 4300144.085)、B(37434472.485, 4300144.085)、半宽 300 m；
虚拟孔点 (37428072.485, 4300144.085)。

**方法**：预热 5 次；每个“未缓存”样本先删除对应 Redis 键与 `section_results` 行，
再计时；每个“缓存”样本直接命中 Redis。最近秩百分位。

| 接口 | 未缓存 P50 | 未缓存 P95 | 未缓存 Mean | 缓存 P50 | 缓存 P95 | 缓存 Mean | P50 降幅 |
|---|---:|---:|---:|---:|---:|---:|---:|
| 剖面 `section` | 234 ms | 292 ms | 226.7 ms | **20 ms** | 29 ms | 21.4 ms | **−91.5%** |
| 走廊 `section-boreholes` | 69 ms | 76 ms | 69.2 ms | **8 ms** | 12 ms | 8.0 ms | **−88.4%** |
| 虚拟孔 `virtual-borehole` | 53 ms | 58 ms | 54.4 ms | **5 ms** | 11 ms | 5.6 ms | **−90.6%** |

说明：

- 剖面响应约 393 KB，缓存命中仍需 JSON 反序列化与再次序列化，因此 P50 约 20 ms；
  仍未缓存时的 234 ms 主要花在读取 8 个 GLB、求交与拼环。
- 本表是本机 MockMvc 口径；W7 的 HTTP 压测（`W7-PERFORMANCE.md`）含网络与容器，
  未缓存 P50 为 142 ms，两者不可直接横向比较，但都表明缓存把重复查询降到个位数/二十毫秒级。
- 复跑：`mvn -Dtest=AnalysisCachePerformanceIT -Dgeomine3d.perf=true test`
  （需要本机存在正式包，可用 `-Dgeomine3d.package=<path>` 覆盖）。

## 8. 已知限制 / OPEN QUESTIONS

1. **`section_results` 无过期清理**：每个唯一指纹保留一行 JSON（最大约 400 KB）。
   首版按 Q07 不做回收；长期需要按版本/时间的清理任务（可并入 W7-01 孤儿回收）。
2. **多实例重复计算**：本地单飞不跨实例；如需严格一次计算，可后续加 Redis 租约，
   但必须保留“Redis 故障直算”的降级路径。
3. **冷层不缓存虚拟孔**：`section_results` 没有单点列；若需要，另建表或改存通用 payload。
4. **缓存内容随 DTO 演进**：反序列化失败会按未命中处理，但旧行仍占空间；
   算法/字段变化时建议递增算法版本或清理旧行。

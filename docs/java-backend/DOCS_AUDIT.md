# Java 后端文档一致性审计（DOCS_AUDIT）

- 审计时间：2026-12-10（首次）；2026-12-10 二期总集成后复审
- 审计范围：`docs/java-backend/*.md`（二期总集成后共 26 个 Markdown 文件）
- 审计方式：静态扫描（`grep`/人工复核）+ 二期总集成全量实跑
- 当前基线（二期总集成 + V02 修复实测）：后端 **220 个用例、0 failures、0 errors、3 skipped**（条件跳过，按 `Assumptions` 跳过；以最新 `mvn test` 为准）。
  演进：104（W7）→ 143（首版交付线）→ 191（chapter3 审计时点）→ 210（二期总集成）→ 220（V02 修复）。

## 1. 核查表

| 文件 | 位置/证据 | 问题 | 处理 |
|---|---|---|---|
| `W8_RESUME_EVIDENCE.md` | §0 “数字口径提醒”、§4.4、§6.3、§7.2 | 将“最新/统一口径”写为 143（旧口径）；与当前 210 不一致 | **已修正**：当前口径改为 210，并补注“以最新 `mvn test` 为准”；保留历史 104/143 作为演进记录 |
| `W8_THESIS_SWITCH.md` | §0 纪律说明、§3.1 命令注释、§4 表、§7.1 命令、§8 缺口#1/#清单 | 同上，当前口径仍写 143 | **已修正**：当前口径改为 210，并补注“以最新 `mvn test` 为准” |
| `DELIVERY_LINE.md` | §1 表格“W8 文档线”、§3.1 实测表、§6 缺口#19 | 当前/交付线实测口径写 143，且给出“后续论文数字统一采用 143”过时建议 | **已修正**：实测/总数/建议改为 210，并补注“以最新 `mvn test` 为准”；保留 104→143→191→210 演进说明 |
| `DELIVERY_LINE.md` | §2.1 表格“第 2 条/第 3 条”仍写“保留 143…”；§6 第 17 条“并入 47167dd（143 口径...）” | 历史合并决策/历史提交描述中的 143，属于当时事实 | **待定（保留历史）**：不改写历史决策；审计已确认非“当前口径”表述 |
| `DELIVERY_LINE.md` | §5.2 `14328 / steamwebhelper.exe` | 含数字 14328，但不是测试计数 | **无问题（误报排除）** |
| `W4-04_CACHE.md` | §6 回归 | 写“143 tests, 0 failures”旧口径 | **已修正**：改为 210 并补注“以最新 `mvn test` 为准” |
| `W7-02_ASYNC_SSE.md` | §6 回归 | 写“143 tests, 0 failures”旧口径 | **已修正**：改为 210 并补注“以最新 `mvn test` 为准” |
| `W2-ACCEPTANCE.md` | §0 “80 tests...” | 历史验收快照（W2 当时实测） | **待定（保留历史快照）**：数值为当时记录，改写会破坏验收证据 |
| `W4-ACCEPTANCE.md` | §5.3 “84 tests... / 80+ tests” | 历史验收快照 | **待定（保留历史快照）** |
| `W7-ACCEPTANCE.md` | §2.3 “104...”、§5 “142 tests” | 历史验收快照（W7 阶段） | **待定（保留历史快照）** |
| `W6_ASSETS_BINDING.md` | “106 项测试绿” | 历史阶段说明 | **待定（保留历史快照）** |
| `BREAKDOWN.md` / `W3_ACCEPTANCE_REPORT.md` / `W4-05_BROWSER_EVIDENCE.md` / `FIG5_MEASURE_VIRTUAL_BOREHOLE.md` | 含 `104.80/108.04/3.23`、`-143.985` 等 | 业务数值（高程/偏距/面积），非测试计数 | **无问题（误报排除）** |
| `DELIVERY_LINE.md` / `W8_*` / `CHAPTER3_ALGORITHM_ASSESSMENT.md` | 分支名/HEAD（如 `xinao-seven/*`、`f9c02b8`、`78143ae`） | 多为历史交付记录；当前工作区分支为 `xinao-seven/gemine3d-chapter3-assessment` @ `78143ae` | **待定（保留历史）**：历史分支/提交号用于追溯，不做改写；仅在需要“当前状态”处注明当前分支/HEAD |
| `W8_THESIS_SWITCH.md` / `W8_RESUME_EVIDENCE.md` | 引用 `docs/java-backend/W6_E2E_EVIDENCE.md`、`W1_ACCEPTANCE_REPORT.md` | 被引用文件在 `docs/java-backend/` 下不存在（本次核查） | **待定**：可能位于其他位置或未入库；需负责人确认后再补链/改链 |
| `W8_THESIS_SWITCH.md` | 引用 `docs/f3-captures`、`docs/F2_BVH拾取加速实测.md`、`captures/fig5-*` 等 | 本地存在：`docs/f3-captures` 存在；`docs/F2_BVH拾取加速实测.md` 存在；`docs/java-backend/captures/fig5-*`/`w7-live-*` 存在 | **无问题** |
| `DELIVERY_LINE.md` §6 “README 测试口径仍为历史值” | 指向 `backend-java/README.md`（104 用例） | README 不在 `docs/java-backend/`，但确为过时口径（仓库内仍有 104） | **待定（超出本次仅修 docs/java-backend 的最小范围）**：已记录，建议单独修正 README |
| 全部 18 个文件 | 路径/命令引用抽查 | 未发现明显拼写性路径笔误；`backend-java/src/main/java/com/geomine3d/...`、`tools/e2e/main_chain.py` 等关键引用存在 | **无问题** |

## 2. 本次直接修正（明显过时“当前口径”）

1. `docs/java-backend/W8_RESUME_EVIDENCE.md`：将当前/统一测试口径 143 -> 210，并补注“以最新 `mvn test` 为准”；保留 104/143 历史演进。
2. `docs/java-backend/W8_THESIS_SWITCH.md`：同上（纪律说明、命令注释、硬指标表、复现命令、缺口/清单）。
3. `docs/java-backend/DELIVERY_LINE.md`：将实测总数/`mvn test` 结果/过时建议 143 -> 210，并补注“以最新 `mvn test` 为准”；保留 104→143→191→210 演进。
4. `docs/java-backend/W4-04_CACHE.md`：回归口径 143 -> 210，并补注。
5. `docs/java-backend/W7-02_ASYNC_SSE.md`：回归口径 143 -> 210，并补注。

## 3. 待定清单（需人工判断/不改历史）

1. **历史验收快照数字**：`W2-ACCEPTANCE.md`(80)、`W4-ACCEPTANCE.md`(84/80+)、`W6_ASSETS_BINDING.md`(106)、`W7-ACCEPTANCE.md`(104/142) 为阶段性实测记录；是否统一加“历史快照口径”脚注需文档 owner 决定。
2. **历史分支/HEAD 引用**：`DELIVERY_LINE.md`、`W8_*`、`CHAPTER3_ALGORITHM_ASSESSMENT.md` 等大量记录历史分支与提交号（与当前分支 `xinao-seven/gemine3d-chapter3-assessment`、HEAD `78143ae` 不同）。这些是追溯信息，建议保留，但可考虑在文首补“历史记录”提示。
3. **缺失引用文件**：`W6_E2E_EVIDENCE.md`、`W1_ACCEPTANCE_REPORT.md` 在 `docs/java-backend/` 未找到；需确认是否应补文件或改引用。
4. **仓库内其他过时口径**：`backend-java/README.md` 仍写 104（超出本次 docs/java-backend 最小修正范围，且 `DELIVERY_LINE.md` 已记录该缺口）；建议后续单独更新。
5. **DELIVERY_LINE.md 历史合并描述中的 143**：如“保留 143 口径”的合并决策文字，属历史事实，未改。

## 4. 结论

- 本次共完成 **5 个文件**的明显过时“当前测试口径”修正（统一为 210/0/3，并注明“以最新 `mvn test` 为准”）。
- 未改动代码、未改写历史验收快照/历史提交记录；结构性问题已列入待定清单。

## 5. 二期总集成复审（2026-12-10）

二期 8 条分支（M01/M02/M05、U02/U04/U03、W6 E2E、chapter3 评估）并入
`xinao-seven/gemine3d-phase2-delivery` 后，重新按“当前口径”复审：

| 项 | 复核结果 | 处理 |
|---|---|---|
| 测试口径 | `mvn test` 实跑 **220 tests / 0 failures / 0 errors / 3 skipped**（V02 修复后） | 当前口径统一为 220；104/143/191 保留为演进记录 |
| `W6_E2E_EVIDENCE.md` | 随 `gemine3d-w6-e2e` 并入，文件已存在（359 行 + captures） | 第 25 行“缺失引用”已解除 |
| `W1-ACCEPTANCE.md` | 首版 W1 验收报告已补入 `docs/java-backend/W1-ACCEPTANCE.md`（261 行） | 补齐首版 W1 证据；历史审计中的 `W1_ACCEPTANCE_REPORT.md` 名称以本文件为准 |
| M01/M02/M03/M05 文档 | `M01_MODELING_INPUT_CONTRACT.md`、M02 说明、`M03_MODELING_TASKS.md`、`M05_RECOVERY_AND_RELEASE.md` 均在 | M05 的 195 用例为分支时点值，已注明二期总集成 + V02 修复实测 220 |
| U02/U03/U04 文档 | `U02_CONTEXT_SMOKE.md`、`U03_OVERVIEW_THESIS.md`、`U04_MODELING_UI.md` 均在 | 验收数字以 `PHASE2_DELIVERY.md` 的全量实跑表为准 |
| 文档总数 | `docs/java-backend/*.md` 共 26 个 | 首次审计的 18 个为 chapter3 时点数，保留为历史 |
| 当前分支/HEAD | `xinao-seven/gemine3d-phase2-delivery`，最终 HEAD 以 `git log -1` 为准 | 最终合并提交与验证表见 `PHASE2_DELIVERY.md` |

二审未发现新的“当前口径”矛盾；历史验收快照（W2/W4/W6/W7）仍按第 3 节保留。

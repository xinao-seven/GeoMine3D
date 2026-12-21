# ch34 C182 核对版交付（2026-12-21）

本目录只读复制自 `E:/thesis/experiments/ch34_C182_delivery_20261221/` 的原始交付文件，保留原件字节，供部署机导入新版本使用。未复制 `classes/`、`Probe.java`、`sources.txt`、脚本等核验环境附件。

## 交付文件与哈希

| 文件 | 字节 | SHA-256 |
|---|---:|---|
| `hybrid_V2.zip` | 73042646 | `4bb31089ad2429794ed2b2faa000e5916938755157515fea25f0e3d8345b1ab7` |
| `attachments/snapshot.json` | 78282 | `6dbdabd62f3479176e4aadec93ff48b476983b9a6ba82cb3cc6550f6c7854d69` |
| `交付说明.md` | 626 | `d4d9fad92e0e6070ba304e5a5e6015516db76b32d594b491ba32d0bb814c8654` |
| `SHA256SUMS.txt` | 263 | `900db4908c7b92a335c885662e6b0fc9b960fa198c1f7c0e2b5dcb3a35b904be` |
| `java.log` | 805 | `94a45125f2cee755b7739c8648ac4f77b48ae9105238b2ded93c435ca37053a9` |
| `virtual.json` | 22943 | `33775451fa70cd24d8285a4cd7ba96da9a5af0d758d6acf369a18f6c722b64c9` |

`SHA256SUMS.txt` 中三条记录（`hybrid_V2.zip`、`attachments/snapshot.json`、`交付说明.md`）与本目录文件逐字节一致。`attachments/snapshot.json` 为 12 孔 / 268 段冻结快照（CRLF 原始字节，`.gitattributes` 固定 `eol=crlf`）。

## 交付包身份

- variant：`mesh_C182_review_anchor_V2_full`
- ZIP 根 `catalog.json` SHA-256：`68a0e5471956ead2f2e2b7bbf8c7af6f290a0adb0f66212cfb7942436ea786bc`
- `catalogSha256:packageManifestSha256`：`68a0e5471956ead2f2e2b7bbf8c7af6f290a0adb0f66212cfb7942436ea786bc:d767829018b6e04195ba91a5cd10adb7f1168c1af81ceec1676c2844fc35ea46`
- 包内 17 个文件（根 catalog + 8 渲染 GLB + 8 shells），8 个对象编码：`L01`、`L02`、`U04F1`、`U04F2`、`U04F3`、`C22`、`L06`、`L07`
- 原点与 12-04 包一致（x `37428072.48500001`、y `4300144.084999999`、z `1149.6585127075148`），真实米制，仅显示 `z_scale=20`；V2 展示无减面、未平滑分析壳

## 模型说明与使用边界

182 孔核对版，C 保锚 27/30。**J613 仅新版本按图件候选孔口高程 `1259.34 m` 处理（旧数据、旧版本不改）**，保持原深度，煤3-1 顶 / 底标高为 `1101.57 m` / `1098.67 m`（深度 `157.77 m` / `160.67 m`）。J1303、JB15、JB16 三孔解除零厚煤层高程控制，**煤厚为模型外推，零厚原始层段记录保留且不改写**。全量回采 99.35%，三孔局部存在冲突。**仅供研究展示**，旧算法 B—B′ 43 环不作面积守恒依据。快照仍为原 12 孔 / 268 段；导入后需关联 182 孔 / 3268 段全量资源、登记附属工程并重建模拟沉陷场。

## 模拟沉陷场

本包 8 对象模拟沉陷场已生成并入库于 `deploy-data/settlement/ch34_C182_hybrid_V2/`（`formal_8obj_pim_v1`，4 阶段 / 8 对象，合计 1013770 顶点，模拟数据，非实测）：

| 文件 | 字节 | SHA-256 |
|---|---:|---|
| `manifest.json` | 33965 | `264ae115861768e9b5f4f7e1f0633688f898348d4905a366dc50ea7514db80d7` |
| `settlement_field.bin` | 48660960 | `70c11e8d858499fafcca1badc6a25a88272216de571b79945cbd8410592e9f80` |
| `settlement_field.npz` | 18584908 | `dcaaabe10dd87d9e3a7636664262bc6d2dd71a62b132753c49804304e2920f20` |

生成方式：解压 `hybrid_V2.zip` 到临时目录后运行 `tools/settlement/generate_settlement_field.py --package-dir <临时目录> --out-dir deploy-data/settlement/ch34_C182_hybrid_V2`，并用 `tools/settlement/validate_settlement_field.py --check-package` 全部通过。

## 导入

使用 `python tools/deploy/import_ch34_c182.py`（默认不发布；`--publish` 显式发布；重复执行幂等）。

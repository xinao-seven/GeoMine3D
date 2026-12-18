#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""沉陷场数值与绑定核验（离线，不依赖 Java/MinIO）。

检查项（全部为硬断言，任一失败返回非零）：
1. manifest 声明为 simulated，含“模拟数据”声明，schema=settlement-field/*，单位 m；
2. 阶段索引连续、第 0 阶段严格为 0、阶段最大 |dz| 单调不减、最终峰值与半径合理；
3. 数组 dtype=float32、3 分量、stage-major/xyz 布局，长度和 sha256 与 manifest 一致；
4. 逐对象 byteOffset 连续、stageStrideBytes=顶点数×12、byteLength=顶点数×12×阶段数；
5. bin 与 npz 的 offsets 完全一致（逐阶段、逐顶点、逐分量）；
6. 每个对象的顶点数 / GLB sha256 / POSITION sha256 与正式包源文件一致（--check-package）。

用法::

    python tools/settlement/validate_settlement_field.py --check-package
    python tools/settlement/validate_settlement_field.py --out-dir ... --json-out docs/v2-p4/settlement-validation.json
"""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
from pathlib import Path

import numpy as np

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

sys.path.insert(0, str(Path(__file__).resolve().parent))
from generate_settlement_field import (  # noqa: E402 - 同目录工具函数
    DEFAULT_PACKAGE_DIR,
    read_glb_primitives,
    sha256_file,
    sha256_positions,
)

# 默认核验入库的正式生成物（deploy-data/settlement/formal_8obj）；可用 --out-dir 覆盖
DEFAULT_VALIDATE_OUT_DIR = Path(__file__).resolve().parents[2] / "deploy-data/settlement/formal_8obj"


def main() -> int:
    parser = argparse.ArgumentParser(description="核验模拟沉陷场数值与绑定")
    parser.add_argument("--out-dir", default=str(DEFAULT_VALIDATE_OUT_DIR))
    parser.add_argument("--package-dir", default=str(DEFAULT_PACKAGE_DIR))
    parser.add_argument("--json-out", default="",
                        help="把逐项检查结果写入 JSON（证据用）")
    parser.add_argument("--check-package", action="store_true",
                        help="额外核对 GLB 哈希/顶点位置哈希（需要正式包可访问）")
    parser.add_argument("--min-subsidence", type=float, default=2.0)
    parser.add_argument("--max-subsidence", type=float, default=6.0)
    parser.add_argument("--min-radius", type=float, default=200.0)
    parser.add_argument("--max-radius", type=float, default=800.0)
    args = parser.parse_args()

    out_dir = Path(args.out_dir).resolve()
    manifest = json.loads((out_dir / "manifest.json").read_text(encoding="utf-8"))
    binary = (out_dir / "settlement_field.bin").read_bytes()
    archive = np.load(out_dir / "settlement_field.npz")

    failures: list[str] = []
    checks: list[dict[str, object]] = []

    def check(name: str, ok: bool, detail: str = "") -> None:
        print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f"  {detail}" if detail else ""))
        checks.append({"name": name, "ok": bool(ok), "detail": detail})
        if not ok:
            failures.append(name)

    print("=" * 78)
    print(f"沉陷场: {out_dir}")
    check("dataKind=simulated", manifest.get("dataKind") == "simulated")
    check("包含模拟数据声明", "模拟" in str(manifest.get("declaration") or ""))
    check("schemaVersion=settlement-field/*",
          str(manifest.get("schemaVersion", "")).startswith("settlement-field/"))
    check("单位=m", manifest.get("unit") == "m", str(manifest.get("unit")))

    stages = manifest.get("stages") or []
    max_by_stage = [float(stage.get("maxSubsidenceM") or 0) for stage in stages]
    check("阶段索引连续", [int(stage.get("index", -1)) for stage in stages] == list(range(len(stages))))
    check("至少 2 个阶段", len(stages) >= 2, f"{len(stages)} 期")
    check("第 0 阶段严格为 0", bool(max_by_stage) and max_by_stage[0] == 0.0, str(max_by_stage))
    check("阶段最大下沉单调不减", all(
        max_by_stage[i] <= max_by_stage[i + 1] + 1e-6 for i in range(len(max_by_stage) - 1)
    ), str([round(value, 3) for value in max_by_stage]))
    check("阶段月份递增且首期为 0", all(
        float(stages[i].get("months", 0)) < float(stages[i + 1].get("months", 0))
        for i in range(len(stages) - 1)
    ) and float(stages[0].get("months", -1)) == 0.0)

    final_max = float(manifest.get("maxSubsidenceM") or 0)
    check(f"最终最大下沉 ∈ [{args.min_subsidence}, {args.max_subsidence}] m",
          args.min_subsidence <= final_max <= args.max_subsidence, f"{final_max:.3f} m")
    check("maxSubsidenceM 与最终阶段一致",
          bool(max_by_stage) and abs(final_max - max_by_stage[-1]) <= 1e-6)
    radius = float((manifest.get("algorithm") or {}).get("influenceRadiusM") or 0)
    check(f"影响半径 ∈ [{args.min_radius}, {args.max_radius}] m",
          args.min_radius <= radius <= args.max_radius, f"{radius:.1f} m")

    data_meta = manifest.get("data") or {}
    check("数组 dtype=float32", data_meta.get("dtype") == "float32")
    check("数组分量=3", int(data_meta.get("components") or 0) == 3)
    layout = str(data_meta.get("layout") or "")
    check("数组布局 stage-major/xyz", "stage-major" in layout and "xyz" in layout, layout)
    check("数组字节长度与 manifest 一致",
          len(binary) == int(data_meta.get("byteLength") or -1), f"{len(binary)} B")
    check("数组 sha256 与 manifest 一致",
          hashlib.sha256(binary).hexdigest() == str(data_meta.get("sha256") or ""))
    expected_floats = sum(
        int(item.get("vertexCount") or 0) * 3 * len(stages)
        for item in data_meta.get("layers") or []
    )
    check("float32 数量 = 顶点数 × 阶段数 × 3",
          len(binary) // 4 == expected_floats, f"{len(binary) // 4} / {expected_floats}")

    layers = manifest.get("layers") or []
    data_layers = data_meta.get("layers") or []
    check("layers 与 data.layers 编码一致",
          [str(item.get("code")) for item in layers] == [str(item.get("code")) for item in data_layers])
    total_declared = int((manifest.get("modelPackage") or {}).get("totalVertices") or 0)
    total_actual = sum(int(item.get("vertexCount") or 0) for item in layers)
    check("modelPackage.totalVertices = 逐对象之和", total_declared == total_actual,
          f"{total_declared:,} / {total_actual:,}")

    floats = np.frombuffer(binary, dtype="<f4")
    cursor = 0
    for layer, meta in zip(layers, data_layers):
        code = str(layer.get("code"))
        count = int(layer.get("vertexCount") or 0)
        stage_stride = int(layer.get("stageStrideBytes") or 0)
        byte_length = int(layer.get("byteLength") or 0)
        byte_offset = int(layer.get("byteOffset") or 0)
        check(f"{code} byteOffset 连续", byte_offset == cursor, f"{byte_offset} / {cursor}")
        check(f"{code} stageStride=顶点数×12", stage_stride == count * 12,
              f"{stage_stride} / {count * 12}")
        check(f"{code} byteLength=strides×阶段数", byte_length == stage_stride * len(stages),
              f"{byte_length} / {stage_stride * len(stages)}")
        cursor += byte_length
        check(f"{code} data.layers 与 layers 一致",
              int(meta.get("vertexCount") or 0) == count
              and int(meta.get("byteOffset") or 0) == byte_offset
              and int(meta.get("stageStrideBytes") or 0) == stage_stride)

        expected = archive.get(f"offsets_{code}")
        if expected is None:
            check(f"{code} npz 数组存在", False)
            continue
        start = byte_offset // 4
        flat = floats[start:start + (stage_stride // 4) * len(stages)].reshape(expected.shape)
        check(f"{code} bin/npz 完全一致", np.array_equal(flat, expected),
              f"{count:,} 顶点 × {len(stages)} 阶段")
        check(f"{code} 第 0 阶段为 0", bool(np.all(expected[0] == 0)))
        check(f"{code} 阶段 maxDz 与 manifest 摘要一致", all(
            abs(float(np.abs(expected[i, :, 2]).max()) - float(layer["stageStats"][i]["maxDzM"])) <= 1e-6
            for i in range(len(stages))
        ))
        if args.check_package:
            package_dir = Path(args.package_dir).resolve()
            glb = package_dir / f"{code}.glb"
            if not glb.is_file():
                check(f"{code} GLB 可访问", False, str(glb))
                continue
            primitives = read_glb_primitives(glb)
            positions = np.concatenate([primitive.positions for primitive in primitives], axis=0)
            check(f"{code} 顶点数一致", positions.shape[0] == count,
                  f"{positions.shape[0]} / {count}")
            check(f"{code} POSITION 哈希一致",
                  sha256_positions(positions) == str(layer.get("positionSha256") or ""))
            check(f"{code} GLB sha256 一致",
                  sha256_file(glb) == str(layer.get("glbSha256") or ""))
            npz_positions = archive.get(f"positions_{code}")
            check(f"{code} npz 顶点与 GLB 一致",
                  npz_positions is not None
                  and npz_positions.shape == positions.shape
                  and sha256_positions(npz_positions) == sha256_positions(positions))

    check("逐对象字节区间覆盖整份数组", cursor == len(binary), f"{cursor} / {len(binary)}")

    stats = manifest.get("statistics") or {}
    total = int(stats.get("totalVertices") or 0)
    affected = int(stats.get("affectedVertices") or 0)
    affected_area = float(stats.get("affectedAreaKm2") or 0)
    print("-" * 78)
    print(f"最终最大下沉: {final_max:.3f} m")
    print(f"受影响顶点: {affected:,} / {total:,} "
          f"({affected / total * 100 if total else 0:.1f}%)")
    print(f"影响面积（|dz|>0.05 m 网格）: {affected_area:.2f} km²")
    print(f"阶段最大下沉: {[round(value, 3) for value in max_by_stage]}")
    print("=" * 78)

    if args.json_out:
        report = {
            "outDir": str(out_dir),
            "packageDir": str(Path(args.package_dir).resolve()),
            "generatedUtc": manifest.get("generatedUtc"),
            "dataKind": manifest.get("dataKind"),
            "declaration": manifest.get("declaration"),
            "maxSubsidenceM": final_max,
            "stageMaxSubsidenceM": max_by_stage,
            "influenceRadiusM": radius,
            "stageCount": len(stages),
            "layerCount": len(layers),
            "totalVertices": total_actual,
            "dataSha256": data_meta.get("sha256"),
            "byteLength": len(binary),
            "checks": checks,
            "failures": failures,
            "passed": not failures,
        }
        Path(args.json_out).parent.mkdir(parents=True, exist_ok=True)
        Path(args.json_out).write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n",
                                       encoding="utf-8")
        print(f"核验报告: {args.json_out}")

    if failures:
        print(f"失败 {len(failures)} 项: {failures}", file=sys.stderr)
        return 1
    print("全部核验通过（模拟数据，非实测）。")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

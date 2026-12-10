"""从冻结 controls 生成示例任务目录（规范化双表 CSV）。

示例只用于验证 wrapper 的输入推导路径；正式冻结口径运行不需要 --input。
"""
from __future__ import annotations

import json
from pathlib import Path

import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
CONTROLS = ROOT / "assets/interface_controls.csv"
OUT = ROOT / "examples/input"

# source_interface -> (示例地层名, 取边)
LAYERS = {
    1: ("风积砂", "bottom"),
    2: ("土层", "bottom"),
    4: ("煤2-2", "top"),
    5: ("煤2-2", "bottom"),
    9: ("煤3-1顶", "top"),
    10: ("煤3-1底", "bottom"),
}


def main() -> None:
    controls = pd.read_csv(CONTROLS, encoding="utf-8-sig")
    collars = controls[controls.source_interface.eq(0)][["hole", "x", "y", "z"]]
    collars = collars.rename(columns={"hole": "name"}).sort_values("name")
    OUT.mkdir(parents=True, exist_ok=True)
    collars.to_csv(OUT / "location.csv", index=False, encoding="utf-8-sig")

    observed = controls[controls.observed].set_index(["hole", "source_interface"])["z"]
    rows = []
    for hole in collars.name:
        collar_z = float(collars.loc[collars.name.eq(hole), "z"].iloc[0])
        depths = {}
        for source, (name, edge) in LAYERS.items():
            if (hole, source) in observed.index:
                depths[(name, edge)] = collar_z - float(observed.loc[(hole, source)])
        # 风积砂从地表起算；土层顶 = 风积砂底。
        sand_bottom = depths.get(("风积砂", "bottom"))
        soil_bottom = depths.get(("土层", "bottom"))
        if sand_bottom is not None:
            rows.append((hole, "风积砂", 0.0, sand_bottom))
        if soil_bottom is not None:
            rows.append((hole, "土层", sand_bottom if sand_bottom is not None else 0.0, soil_bottom))
        coal22_top = depths.get(("煤2-2", "top"))
        coal22_bottom = depths.get(("煤2-2", "bottom"))
        if coal22_top is not None and coal22_bottom is not None:
            rows.append((hole, "煤2-2", coal22_top, coal22_bottom))
        # 煤 3-1 顶/底写成独立的零厚度边界行：25 个孔没有实测煤底，不能伪造。
        coal_top = depths.get(("煤3-1顶", "top"))
        coal_bottom = depths.get(("煤3-1底", "bottom"))
        if coal_top is not None:
            rows.append((hole, "煤3-1顶", coal_top, coal_top))
        if coal_bottom is not None:
            rows.append((hole, "煤3-1底", coal_bottom, coal_bottom))
    strata = pd.DataFrame(rows, columns=["hole", "layer", "top_depth", "bottom_depth"])
    strata.to_csv(OUT / "strata.csv", index=False, encoding="utf-8-sig")

    mapping = {
        "interfaces": {
            "1": {"layer": "风积砂", "edge": "bottom"},
            "2": {"layer": "土层", "edge": "bottom"},
            "4": {"layer": "煤2-2", "edge": "top"},
            "5": {"layer": "煤2-2", "edge": "bottom"},
            "9": {"layer": "煤3-1顶", "edge": "top"},
            "10": {"layer": "煤3-1底", "edge": "bottom"},
        },
        "facies": {},
        "note": "facies 为空时，岩性样本回退到冻结 training_samples.csv；"
        "若要由双表推导样本，请给 strata.csv 增加 facies 列，或在此填写 地层名->0/1/2 映射。",
    }
    (OUT / "layer_mapping.json").write_text(
        json.dumps(mapping, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"location: {len(collars)} holes")
    print(f"strata: {len(strata)} rows")


if __name__ == "__main__":
    main()

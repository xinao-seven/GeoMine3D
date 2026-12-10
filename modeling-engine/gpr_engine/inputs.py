"""任务输入目录 / 冻结资产目录的解析与规范化。

任务目录（``--input``）约定：

* ``location.csv``：``name,x,y,z``；每孔一行，x/y 为工程坐标，z 为孔口高程。
* ``strata.csv``：``hole,layer,top_depth,bottom_depth``；层顶/层底均为向下埋深。
  也接受 ``深度`` + ``厚度`` 旧方言（top = 深度 − 厚度，bottom = 深度）。
* ``layer_mapping.json``（可选）：把地层名显式映射到管线界面与岩性类别。
* ``interface_controls.csv`` / ``training_samples.csv``（可选）：直接给管线结构表。
* ``terrain_support.csv`` / ``road_support.csv``（可选）：外部修正支持表。

冻结资产目录（``--assets``）至少包含 ``mesh_support.npz``、
``interface_controls.csv``、``training_samples.csv``；地形/巷道支持表可放在这里。

解析优先级：
1. 任务目录里直接给了管线结构表 → 原样使用；
2. 否则由双表 + 映射推导 controls（样本同理，需可推导）；
3. 推导不出时回退冻结资产，但孔集合必须与冻结 controls 一致，否则拒绝。
"""
from __future__ import annotations

import hashlib
import json
import shutil
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from .config import EngineError

# 管线实际拟合的 7 个界面（source_interface）；顺序决定 controls.interface 的 0..6。
REQUIRED_INTERFACES: tuple[int, ...] = (0, 1, 2, 4, 5, 9, 10)
INTERFACE_INDEX = {source: index for index, source in enumerate(REQUIRED_INTERFACES)}
INTERFACE_NAMES = {
    0: "地表",
    1: "风积砂层底",
    2: "土层底",
    4: "局部煤2-2顶",
    5: "局部煤2-2底",
    9: "煤3-1顶",
    10: "煤3-1底",
}

# 默认地层名别名与取边规则（仅在未提供 layer_mapping.json 时使用）。
DEFAULT_ALIASES = {
    1: ("风积砂层底", "风积砂层", "风积砂"),
    2: ("土层底", "土层"),
    4: ("局部煤2-2顶", "煤2-2顶", "煤2-2", "2-2煤", "煤2-2层"),
    5: ("局部煤2-2底", "煤2-2底"),
    9: ("煤3-1顶", "煤3-1", "3-1煤", "煤3-1层"),
    10: ("煤3-1底", "3-1煤底"),
}
DEFAULT_EDGE = {1: "bottom", 2: "bottom", 4: "top", 5: "bottom", 9: "top", 10: "bottom"}

CONTROLS_COLUMNS = ["hole", "interface", "x", "y", "z", "observed", "source_interface"]
SAMPLES_COLUMNS = ["hole", "record", "x", "y", "z", "u", "facies", "weight"]

LOCATION_ALIASES = {
    "name": ("name", "hole", "孔号", "钻孔名称", "钻孔名"),
    "x": ("x", "东坐标", "easting"),
    "y": ("y", "北坐标", "northing"),
    "z": ("z", "高程", "孔口高程", "collar"),
}
STRATA_ALIASES = {
    "hole": ("hole", "name", "孔号", "钻孔名称", "钻孔名"),
    "layer": ("layer", "地层名称", "岩性", "地层"),
    "top": ("top_depth", "top", "层顶埋深", "顶深"),
    "bottom": ("bottom_depth", "bottom", "层底埋深", "底深"),
    "depth": ("深度", "depth"),
    "thickness": ("厚度", "thickness"),
    "facies": ("facies", "岩性类别", "类别"),
}


def sha256(path: Path) -> str:
    return hashlib.file_digest(path.open("rb"), "sha256").hexdigest()


def _read_csv(path: Path) -> pd.DataFrame:
    for encoding in ("utf-8-sig", "gbk"):
        try:
            return pd.read_csv(path, encoding=encoding)
        except UnicodeDecodeError:
            continue
    raise EngineError("INPUT_ENCODING", f"无法解码 CSV（需 UTF-8 或 GBK）: {path}", 3)


def _find_column(frame: pd.DataFrame, aliases: tuple[str, ...], role: str, path: Path) -> str:
    by_lower = {str(c).strip().lower(): c for c in frame.columns}
    for alias in aliases:
        key = alias.lower()
        if key in by_lower:
            return by_lower[key]
    raise EngineError(
        "INPUT_COLUMNS",
        f"{path.name} 缺少 {role} 列（可接受：{'/'.join(aliases)}）",
        3,
        {"columns": list(map(str, frame.columns))},
    )


def _normalize_hole(value: Any) -> str:
    return str(value).strip()


@dataclass
class LayerRule:
    layer: str
    edge: str  # "top" / "bottom"


@dataclass
class Mapping:
    interfaces: dict[int, LayerRule]
    facies: dict[str, int] = field(default_factory=dict)

    @classmethod
    def default(cls) -> "Mapping":
        return cls(
            interfaces={
                source: LayerRule(DEFAULT_ALIASES[source][0], DEFAULT_EDGE[source])
                for source in REQUIRED_INTERFACES
                if source != 0
            }
        )

    @classmethod
    def from_file(cls, path: Path) -> "Mapping":
        try:
            raw = json.loads(path.read_text(encoding="utf-8-sig"))
        except json.JSONDecodeError as exc:
            raise EngineError("MAPPING_INVALID", f"layer_mapping.json 不是合法 JSON: {exc}", 3) from exc
        interfaces: dict[int, LayerRule] = {}
        for key, value in (raw.get("interfaces") or {}).items():
            source = int(key)
            if source == 0:
                continue
            if isinstance(value, str):
                interfaces[source] = LayerRule(value, DEFAULT_EDGE[source])
            else:
                interfaces[source] = LayerRule(str(value["layer"]), str(value.get("edge", DEFAULT_EDGE[source])))
        if not interfaces:
            raise EngineError("MAPPING_INVALID", "layer_mapping.json 未定义任何界面", 3)
        facies = {str(k): int(v) for k, v in (raw.get("facies") or {}).items()}
        for name, cls in facies.items():
            if cls not in (0, 1, 2):
                raise EngineError("MAPPING_INVALID", f"岩性类别 {name} 必须是 0/1/2", 3)
        return cls(interfaces, facies)

    def rule(self, source: int) -> LayerRule:
        if source not in self.interfaces:
            raise EngineError(
                "MAPPING_INVALID",
                f"layer_mapping.json 未定义界面 {source}（{INTERFACE_NAMES.get(source, '?')}）",
                3,
            )
        return self.interfaces[source]

    def facade_for(self, layer: str) -> int | None:
        return self.facies.get(layer)


@dataclass
class InputBundle:
    controls: pd.DataFrame
    samples: pd.DataFrame
    location: pd.DataFrame | None
    controls_source: str
    samples_source: str
    terrain: Path | None
    road: Path | None
    stats: dict[str, Any] = field(default_factory=dict)
    warnings: list[str] = field(default_factory=list)


# ---------------------------------------------------------------------------
# 读取双表
# ---------------------------------------------------------------------------
def read_location(path: Path) -> pd.DataFrame:
    frame = _read_csv(path)
    cols = {role: _find_column(frame, aliases, role, path) for role, aliases in LOCATION_ALIASES.items()}
    out = pd.DataFrame(
        {
            "hole": frame[cols["name"]].map(_normalize_hole),
            "x": pd.to_numeric(frame[cols["x"]], errors="coerce"),
            "y": pd.to_numeric(frame[cols["y"]], errors="coerce"),
            "z": pd.to_numeric(frame[cols["z"]], errors="coerce"),
        }
    )
    bad = out[["x", "y", "z"]].isna().any(axis=1)
    if bad.any():
        raise EngineError("INPUT_VALUES", f"location.csv 有 {int(bad.sum())} 行坐标/高程非数值", 3)
    if out.hole.eq("").any() or out.hole.duplicated().any():
        raise EngineError("INPUT_HOLES", "location.csv 存在空孔号或重复孔号", 3)
    return out


def read_strata(path: Path) -> pd.DataFrame:
    frame = _read_csv(path)
    hole = _find_column(frame, STRATA_ALIASES["hole"], "孔号", path)
    layer = _find_column(frame, STRATA_ALIASES["layer"], "地层名称", path)
    try:
        top = _find_column(frame, STRATA_ALIASES["top"], "层顶埋深", path)
        bottom = _find_column(frame, STRATA_ALIASES["bottom"], "层底埋深", path)
        top_values = pd.to_numeric(frame[top], errors="coerce")
        bottom_values = pd.to_numeric(frame[bottom], errors="coerce")
    except EngineError:
        # 旧方言：深度 = 层底埋深，厚度 = 层厚，top = 深度 − 厚度。
        depth = _find_column(frame, STRATA_ALIASES["depth"], "深度", path)
        thickness = _find_column(frame, STRATA_ALIASES["thickness"], "厚度", path)
        bottom_values = pd.to_numeric(frame[depth], errors="coerce")
        top_values = bottom_values - pd.to_numeric(frame[thickness], errors="coerce")
    out = pd.DataFrame(
        {
            "hole": frame[hole].map(_normalize_hole),
            "layer": frame[layer].map(lambda v: str(v).strip()),
            "top_depth": top_values,
            "bottom_depth": bottom_values,
        }
    )
    if "facies" in {str(c).strip().lower() for c in frame.columns}:
        facies_col = _find_column(frame, STRATA_ALIASES["facies"], "岩性类别", path)
        out["facies"] = frame[facies_col]
    bad = out[["top_depth", "bottom_depth"]].isna().any(axis=1)
    if bad.any():
        raise EngineError("INPUT_VALUES", f"strata.csv 有 {int(bad.sum())} 行深度非数值", 3)
    if (out.bottom_depth < out.top_depth - 1e-9).any():
        raise EngineError("INPUT_VALUES", "strata.csv 存在层底埋深小于层顶埋深", 3)
    return out


def _match_layer(strata: pd.DataFrame, rule: LayerRule) -> pd.DataFrame:
    names = strata.layer.astype(str)
    if rule.layer in set(names):
        return strata[names.eq(rule.layer)]
    # 未显式命名时按默认别名从宽匹配（只在默认映射下发生）。
    for source, aliases in DEFAULT_ALIASES.items():
        if rule.layer == aliases[0]:
            return strata[names.isin(aliases)]
    return strata.iloc[:0]


# ---------------------------------------------------------------------------
# 由双表推导管线结构
# ---------------------------------------------------------------------------
def derive_controls(location: pd.DataFrame, strata: pd.DataFrame, mapping: Mapping) -> pd.DataFrame:
    collars = location.set_index("hole")["z"]
    rows: list[dict[str, Any]] = []
    for source in REQUIRED_INTERFACES:
        if source == 0:
            for hole, row in location.set_index("hole").iterrows():
                rows.append(
                    dict(
                        hole=hole,
                        interface=INTERFACE_INDEX[0],
                        x=float(row.x),
                        y=float(row.y),
                        z=float(row.z),
                        observed=True,
                        source_interface=0,
                    )
                )
            continue
        rule = mapping.rule(source)
        matched = _match_layer(strata, rule)
        depth_column = "top_depth" if rule.edge == "top" else "bottom_depth"
        per_hole = matched.groupby("hole")[depth_column].agg(
            lambda values: float(values.iloc[0]) if len(values) else np.nan
        )
        for hole, row in location.set_index("hole").iterrows():
            depth = per_hole.get(hole, np.nan)
            observed = bool(np.isfinite(depth))
            rows.append(
                dict(
                    hole=hole,
                    interface=INTERFACE_INDEX[source],
                    x=float(row.x),
                    y=float(row.y),
                    z=float(row.z - depth) if observed else np.nan,
                    observed=observed,
                    source_interface=source,
                )
            )
    out = pd.DataFrame(rows, columns=CONTROLS_COLUMNS)
    return out


def derive_samples(
    location: pd.DataFrame, strata: pd.DataFrame, mapping: Mapping
) -> pd.DataFrame | None:
    """按 1 m 垂向取样生成岩性训练样本；无法确定岩性时返回 None。"""
    collars = location.set_index("hole")
    if "facies" in strata.columns:
        frame = strata.copy()
        if frame["facies"].dtype.kind not in "iuf":
            # 允许“砂岩/粉砂岩/泥岩”等文本类别，按 layer_mapping.facies 转成 0/1/2。
            frame["facies"] = frame["facies"].map(mapping.facies)
    else:
        if not mapping.facies:
            return None
        frame = strata.copy()
        frame["facies"] = frame.layer.map(mapping.facies)
    frame = frame.dropna(subset=["facies"]).copy()
    if frame.empty:
        return None
    frame["facies"] = frame.facies.astype(int)
    # 煤 3-1 顶高程：用于把样本换算到“煤顶相对高度” u。
    coal_rule = mapping.rule(9)
    coal = _match_layer(strata, coal_rule).groupby("hole")["top_depth"].first()
    rows: list[dict[str, Any]] = []
    records: dict[str, int] = {}
    for row in frame.itertuples(index=False):
        hole = row.hole
        if hole not in collars.index or hole not in coal.index:
            continue
        thickness = float(row.bottom_depth - row.top_depth)
        if thickness <= 0:
            continue
        count = max(1, int(np.ceil(thickness)))
        records[hole] = records.get(hole, 0) + 1
        collar_z = float(collars.loc[hole, "z"])
        coal_z = collar_z - float(coal.loc[hole])
        for k in range(count):
            depth = float(row.top_depth) + (k + 0.5) * thickness / count
            z = collar_z - depth
            rows.append(
                dict(
                    hole=hole,
                    record=records[hole],
                    x=float(collars.loc[hole, "x"]),
                    y=float(collars.loc[hole, "y"]),
                    z=z,
                    u=z - coal_z,
                    facies=int(row.facies),
                    weight=thickness / count,
                )
            )
    if not rows:
        return None
    return pd.DataFrame(rows, columns=SAMPLES_COLUMNS)


def load_canonical_controls(path: Path) -> pd.DataFrame:
    frame = _read_csv(path)
    missing = [c for c in CONTROLS_COLUMNS if c not in frame.columns]
    if missing:
        raise EngineError("INPUT_CONTROLS", f"{path.name} 缺少列: {missing}", 3)
    frame["observed"] = frame["observed"].astype(str).str.lower().isin({"true", "1", "yes"})
    frame["interface"] = frame["interface"].astype(int)
    frame["source_interface"] = frame["source_interface"].astype(int)
    return frame[CONTROLS_COLUMNS]


def load_canonical_samples(path: Path) -> pd.DataFrame:
    frame = _read_csv(path)
    missing = [c for c in SAMPLES_COLUMNS if c not in frame.columns]
    if missing:
        raise EngineError("INPUT_SAMPLES", f"{path.name} 缺少列: {missing}", 3)
    return frame[SAMPLES_COLUMNS]


# ---------------------------------------------------------------------------
# 解析与暂存
# ---------------------------------------------------------------------------
def _validate_controls(controls: pd.DataFrame, location: pd.DataFrame | None) -> None:
    levels = sorted(controls.interface.unique().tolist())
    if levels != list(range(len(levels))):
        raise EngineError("CONTROLS_INTERFACES", f"界面索引必须连续从 0 开始，实际 {levels}", 3)
    missing = [s for s in REQUIRED_INTERFACES if s not in set(controls.source_interface)]
    if missing:
        raise EngineError("CONTROLS_INTERFACES", f"controls 缺少界面 {missing}", 3)
    counts = (
        controls[controls.observed].groupby("source_interface").size().reindex(REQUIRED_INTERFACES, fill_value=0)
    )
    empty = [INTERFACE_NAMES[s] for s in REQUIRED_INTERFACES if counts.get(s, 0) < 2]
    if empty:
        raise EngineError(
            "CONTROLS_OBSERVED",
            "以下界面实测控制点少于 2 个，B 管线无法拟合: " + "、".join(empty),
            3,
            {"observed_counts": {str(k): int(v) for k, v in counts.items()}},
        )
    if location is not None:
        controls_holes = set(controls.hole.astype(str))
        location_holes = set(location.hole.astype(str))
        if controls_holes != location_holes:
            raise EngineError(
                "CONTROLS_HOLES",
                f"controls 与 location 孔集合不一致：仅 controls {len(controls_holes - location_holes)} 孔，"
                f"仅 location {len(location_holes - controls_holes)} 孔",
                3,
            )


def _same_holes(a: pd.DataFrame, b: pd.DataFrame) -> bool:
    return set(a.hole.astype(str)) == set(b.hole.astype(str))


def _copy(src: Path, dst: Path) -> Path:
    dst.parent.mkdir(parents=True, exist_ok=True)
    shutil.copyfile(src, dst)
    return dst


def resolve_inputs(
    input_dir: Path | None,
    assets_dir: Path,
    work_dir: Path,
    *,
    need_samples: bool = True,
) -> InputBundle:
    """读取任务目录与冻结资产，返回可直接交给管线的结构表。"""
    assets = assets_dir.resolve()
    for name in ("mesh_support.npz", "interface_controls.csv", "training_samples.csv"):
        if not (assets / name).is_file():
            raise EngineError("ASSETS_MISSING", f"冻结资产缺少 {name}: {assets}", 3)

    warnings: list[str] = []
    location = strata = None
    mapping = Mapping.default()
    controls = samples = None
    controls_source = samples_source = ""

    if input_dir is not None:
        input_dir = input_dir.resolve()
        if not input_dir.is_dir():
            raise EngineError("INPUT_NOT_FOUND", f"任务输入目录不存在: {input_dir}", 3)
        location_path = input_dir / "location.csv"
        strata_path = input_dir / "strata.csv"
        mapping_path = input_dir / "layer_mapping.json"
        if mapping_path.is_file():
            mapping = Mapping.from_file(mapping_path)
        if location_path.is_file():
            location = read_location(location_path)
        if strata_path.is_file():
            strata = read_strata(strata_path)
        if location is None and strata is not None:
            warnings.append("任务目录缺少 location.csv，无法推导 controls，改用冻结资产。")
        if location is not None and strata is not None:
            unknown = set(strata.hole) - set(location.hole)
            if unknown:
                raise EngineError(
                    "INPUT_HOLES",
                    f"strata.csv 有 {len(unknown)} 个孔不在 location.csv 中（例：{sorted(unknown)[:5]}）",
                    3,
                )

        canonical_controls = input_dir / "interface_controls.csv"
        canonical_samples = input_dir / "training_samples.csv"
        if canonical_controls.is_file():
            controls = load_canonical_controls(canonical_controls)
            controls_source = "input/interface_controls.csv"
        elif location is not None and strata is not None:
            controls = derive_controls(location, strata, mapping)
            controls_source = "derived:location.csv+strata.csv"
        if canonical_samples.is_file():
            samples = load_canonical_samples(canonical_samples)
            samples_source = "input/training_samples.csv"
        elif location is not None and strata is not None:
            samples = derive_samples(location, strata, mapping)
            samples_source = "derived:location.csv+strata.csv" if samples is not None else ""

    if controls is None:
        controls = load_canonical_controls(assets / "interface_controls.csv")
        controls_source = "assets/interface_controls.csv"
    if samples is None and need_samples:
        samples = load_canonical_samples(assets / "training_samples.csv")
        samples_source = "assets/training_samples.csv"
        if location is not None and not _same_holes(controls, location):
            raise EngineError(
                "SAMPLES_FROZEN_MISMATCH",
                "任务双表孔集合与冻结样本不一致，且无法由双表推导岩性样本；"
                "请在任务目录提供 training_samples.csv（含 facies 列或 layer_mapping.facies）。",
                3,
            )
    if not need_samples:
        samples = pd.DataFrame(columns=SAMPLES_COLUMNS)

    assert controls is not None and samples is not None
    _validate_controls(controls, location)

    controls_path = work_dir / "inputs/interface_controls.csv"
    controls_path.parent.mkdir(parents=True, exist_ok=True)
    if controls_source.startswith("assets/"):
        _copy(assets / "interface_controls.csv", controls_path)
    elif controls_source.startswith("input/"):
        _copy(input_dir / "interface_controls.csv", controls_path)
    else:
        controls.to_csv(controls_path, index=False, encoding="utf-8-sig")
    samples_path = work_dir / "inputs/training_samples.csv"
    if samples_source.startswith("assets/"):
        _copy(assets / "training_samples.csv", samples_path)
    elif samples_source.startswith("input/"):
        _copy(input_dir / "training_samples.csv", samples_path)
    else:
        samples.to_csv(samples_path, index=False, encoding="utf-8-sig")

    terrain = road = None
    for name in ("terrain_support.csv", "road_support.csv"):
        candidate = None
        if input_dir is not None and (input_dir / name).is_file():
            candidate = input_dir / name
        elif (assets / name).is_file():
            candidate = assets / name
        if candidate is not None:
            if name == "terrain_support.csv":
                terrain = candidate
            else:
                road = candidate

    stats = {
        "holes": int(controls.hole.nunique()),
        "controls_rows": int(len(controls)),
        "observed_by_interface": {
            INTERFACE_NAMES[s]: int(
                controls[(controls.source_interface.eq(s)) & controls.observed].shape[0]
            )
            for s in REQUIRED_INTERFACES
        },
        "samples": int(len(samples)),
        "sample_holes": int(samples.hole.nunique()) if len(samples) else 0,
    }
    return InputBundle(
        controls=controls,
        samples=samples,
        location=location,
        controls_source=controls_source,
        samples_source=samples_source,
        terrain=terrain,
        road=road,
        stats=stats,
        warnings=warnings,
    )

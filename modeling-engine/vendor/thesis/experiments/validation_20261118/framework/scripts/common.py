"""Shared, reproducible utilities for the independent framework audit."""
from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path

os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("MKL_NUM_THREADS", "1")

import numpy as np
import pandas as pd


ROOT = Path(__file__).resolve().parents[4]
OUT = Path(__file__).resolve().parents[1]
DATA_OUT = OUT / "data"
RESULT_OUT = OUT / "results"
TABLE_OUT = OUT / "tables"
FIGURE_OUT = OUT / "figures"
CACHE_OUT = OUT / "cache"

DELIVERY = ROOT / "experiments/models/deliveries/hybrid_three_facies_20261117"
TRAINING_SOURCE = DELIVERY / "data/training_samples.csv"
INTERVALS_SOURCE = DELIVERY / "data/intervals_refined.csv"
INTERFACE_CONTROLS = DELIVERY / "data/interface_controls.csv"
SUPPORT_SOURCE = DELIVERY / "data/mesh_support.npz"
SURFACES_SOURCE = DELIVERY / "data/surfaces.npz"
COLLAR_SOURCE = ROOT / "data/project_data/location/钻孔位置.csv"

RAW_UPPER_SOURCE = (
    ROOT / "experiments/reports/analysis/act_three_facies_benchmark_20261113_v2/raw_lithology_mapping.csv"
)
RAW_LOWER_SOURCE = (
    ROOT / "experiments/reports/analysis/hybrid5_complete_20261114/lower_raw_segment_audit.csv"
)
FOLD_SOURCE = (
    ROOT / "experiments/reports/analysis/act_three_facies_benchmark_20261113_v2/fold_assignments.csv"
)
PROTOCOL_SOURCE = (
    ROOT / "experiments/reports/analysis/act_three_facies_benchmark_20261113_v2/protocol.json"
)

CLASS_NAMES = ("砂岩", "粉砂岩", "泥岩")
TEST_STEP_M = 0.5
SPATIAL_ALTERNATIVE_BINS = 4
SEED = 20261118

EXPLICIT_MAP = {
    "L01": 0,
    "L02": 3,
    "L03": 0,
    "L05": 3,
    "L07": 0,
    "L08": 1,
    "L09": 2,
    "L10": 3,
    "L11": 3,
}
MIXED_CODES = ("L04", "L06")
REGION_CODE = {3: "L04", 5: "L06"}
THREE_CODE = {"S": 0, "F": 1, "M": 2}


def ensure_dirs() -> None:
    for path in (DATA_OUT, RESULT_OUT, TABLE_OUT, FIGURE_OUT, CACHE_OUT):
        path.mkdir(parents=True, exist_ok=True)


def dump(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(obj, ensure_ascii=False, indent=2, allow_nan=False),
        encoding="utf-8",
    )


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def normalized_id(series: pd.Series) -> pd.Series:
    return series.astype(str).str.strip().str.replace(r"\s+", "", regex=True).str.upper()


def load_collars() -> pd.DataFrame:
    collars = pd.read_csv(COLLAR_SOURCE, usecols=["borehole_id", "x", "y", "z"])
    collars["borehole_id"] = normalized_id(collars.borehole_id)
    duplicate = collars.borehole_id.duplicated(keep=False)
    if duplicate.any():
        raise ValueError(f"Duplicate collar IDs: {collars.loc[duplicate, 'borehole_id'].unique().tolist()}")
    return collars.set_index("borehole_id").sort_index()


def load_intervals() -> pd.DataFrame:
    intervals = pd.read_csv(INTERVALS_SOURCE)
    intervals["borehole_id"] = normalized_id(intervals.borehole_id)
    return intervals.sort_values(["borehole_id", "layer_code"]).reset_index(drop=True)


def load_controls() -> pd.DataFrame:
    controls = pd.read_csv(INTERFACE_CONTROLS)
    controls["hole"] = normalized_id(controls.hole)
    return controls.sort_values(["hole", "interface"]).reset_index(drop=True)


def raw_segments() -> pd.DataFrame:
    """Coal3-1-above S/F/M lithology, clipped to the original soil-to-roof domain."""
    inv = pd.read_csv(
        ROOT / "experiments/reports/analysis/raw_stratification_rules_20261113/raw_interval_inventory.csv"
    )
    inv["hole"] = normalized_id(inv.hole)
    mapping = {
        "coarse_sandstone": 0,
        "medium_sandstone": 0,
        "fine_sandstone": 0,
        "unspecified_sand": 0,
        "siltstone": 1,
        "mudstone": 2,
        "muddy_siltstone": 2,
    }
    inv = inv[inv.detailed_category.isin(mapping)].copy()
    inv["truth"] = inv.detailed_category.map(mapping).astype(int)
    inv["raw_name"] = inv.raw_name.astype(str)
    inv["detail"] = inv.detailed_category.astype(str)
    inv["source_record_id"] = inv.record.astype(str)
    inv["origin_domain"] = "upper"
    intervals = load_intervals()
    wide = intervals.pivot(
        index="borehole_id", columns="layer_code", values=["top_depth", "bottom_depth"]
    )
    inv = inv[inv.hole.isin(wide.index)].copy()
    inv["top_depth"] = np.maximum(
        inv.top_depth.astype(float),
        wide.loc[inv.hole, ("top_depth", "L03")].to_numpy(float),
    )
    inv["bottom_depth"] = np.minimum(
        inv.bottom_depth.astype(float),
        wide.loc[inv.hole, ("bottom_depth", "L09")].to_numpy(float),
    )
    inv["length_m"] = inv.bottom_depth - inv.top_depth
    inv = inv[inv.length_m.gt(1e-9)].copy()
    inv = inv.sort_values(["hole", "top_depth", "bottom_depth", "source_record_id"]).reset_index(drop=True)
    inv["segment_uid"] = inv.hole + "|upper|" + inv.source_record_id
    return inv
def fold_assignments() -> tuple[pd.DataFrame, dict[tuple[str, int], tuple[set[str], set[str]]]]:
    folds = pd.read_csv(FOLD_SOURCE)
    folds["hole"] = normalized_id(folds.hole)
    folds["protocol"] = folds.protocol.astype(str)
    folds["partition"] = folds.partition.astype(str)
    folds["fold"] = folds.fold.astype(int)
    lookup: dict[tuple[str, int], tuple[set[str], set[str]]] = {}
    for (protocol, fold), group in folds.groupby(["protocol", "fold"], sort=True):
        train = set(group.loc[group.partition.eq("train"), "hole"])
        test = set(group.loc[group.partition.eq("test"), "hole"])
        if train & test or len(train | test) != 179:
            raise ValueError(f"Invalid frozen split: {protocol}/{fold}")
        lookup[(str(protocol), int(fold))] = (train, test)
    return folds, lookup


def interval_table() -> pd.DataFrame:
    intervals = load_intervals()
    wide = intervals.pivot(
        index="borehole_id", columns="layer_code", values=["top_depth", "bottom_depth"]
    )
    for code in sorted(intervals.layer_code.unique()):
        if ("top_depth", code) not in wide or ("bottom_depth", code) not in wide:
            raise ValueError(f"Missing interval boundaries for {code}")
    return wide.sort_index()


def raw_valid_segments(*, above_coal_only: bool = True) -> tuple[pd.DataFrame, pd.DataFrame]:
    """Build the immutable S/F/M source-segment and 0.5 m evaluation sets."""
    raw = raw_segments()
    valid_raw = raw[
        raw.truth.isin((0, 1, 2))
        & raw.length_m.gt(1e-9)
        & np.isfinite(raw[["top_depth", "bottom_depth"]]).all(axis=1)
    ].copy()
    if above_coal_only:
        valid_raw = valid_raw[valid_raw.origin_domain.eq("upper")].copy()
    valid_raw["segment_id"] = np.arange(len(valid_raw), dtype=int)
    valid_raw.to_csv(DATA_OUT / "raw_sfm_segments.csv", index=False, encoding="utf-8-sig")

    wide = interval_table()
    rows = []
    for rec in valid_raw.itertuples(index=False):
        if rec.hole not in wide.index:
            continue
        lo = float(wide.loc[rec.hole, ("top_depth", "L03")])
        hi = float(wide.loc[rec.hole, ("bottom_depth", "L09")])
        a = max(float(rec.top_depth), lo)
        b = min(float(rec.bottom_depth), hi)
        if b <= a + 1e-9:
            continue
        n = max(1, int(np.ceil((b - a) / TEST_STEP_M)))
        depths = a + (np.arange(n) + 0.5) * (b - a) / n
        for depth in depths:
            rows.append(
                {
                    "hole": rec.hole,
                    "segment_id": int(rec.segment_id),
                    "segment_uid": rec.segment_uid,
                    "raw_name": rec.raw_name,
                    "detail": rec.detail,
                    "origin_domain": rec.origin_domain,
                    "truth": int(rec.truth),
                    "depth_m": float(depth),
                    "weight_m": float((b - a) / n),
                    "segment_top_depth": a,
                    "segment_bottom_depth": b,
                }
            )
    points = pd.DataFrame(rows)
    if points.empty:
        raise ValueError("No valid raw S/F/M samples")
    points.to_csv(DATA_OUT / "raw_sfm_samples_0p5m.csv", index=False, encoding="utf-8-sig")
    return valid_raw, points


def existing_training_samples() -> pd.DataFrame:
    samples = pd.read_csv(TRAINING_SOURCE)
    samples["hole"] = normalized_id(samples.hole)
    samples["region"] = samples.region.astype(int)
    samples["facies"] = samples.facies.astype(int)
    return samples


def grid_geometry() -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    support = np.load(SUPPORT_SOURCE)
    xy = support["xy"].astype(float)
    levels = support["surfaces"].astype(float)
    triangles = support["triangles"].astype(int)
    return xy, levels, triangles


def calculate_metrics(frame: pd.DataFrame, prediction: np.ndarray) -> dict:
    """Length-weighted S/F/M metrics. 3=outside and 4=incorrect domain are wrong."""
    truth = frame.truth.to_numpy(int)
    weight = frame.weight_m.to_numpy(float)
    prediction = np.asarray(prediction, dtype=int)
    if len(prediction) != len(frame):
        raise ValueError("Prediction length mismatch")
    cm = np.zeros((3, 4), dtype=float)
    for t, p, w in zip(truth, prediction, weight):
        if 0 <= t < 3:
            cm[t, int(p)] += w
    true_total = cm.sum(axis=1)
    pred_total = cm[:, :3].sum(axis=0)
    tp = np.diag(cm[:, :3])
    recall = np.divide(tp, true_total, out=np.zeros(3), where=true_total > 0)
    precision = np.divide(tp, pred_total, out=np.zeros(3), where=pred_total > 0)
    f1 = np.divide(2 * precision * recall, precision + recall, out=np.zeros(3), where=(precision + recall) > 0)
    total = true_total.sum()
    out = {
        "length_m": float(weight.sum()),
        "n_samples": int(len(frame)),
        "n_holes": int(frame.hole.nunique()),
        "n_segments": int(frame.segment_id.nunique()),
        "accuracy": float(tp.sum() / total) if total else np.nan,
        "macro_f1": float(np.mean(f1[true_total > 0])) if np.any(true_total > 0) else np.nan,
        "mud_precision": float(precision[2]),
        "mud_recall": float(recall[2]),
        "outcome_mixed": int(4),
        "outside_length_fraction": float(weight[prediction == 3].sum() / max(weight.sum(), 1e-12)),
        "mixed_error_length_fraction": float(weight[prediction == 4].sum() / max(weight.sum(), 1e-12)),
    }
    for c, name in enumerate(("sand", "silt", "mud")):
        out[f"{name}_precision"] = float(precision[c])
        out[f"{name}_recall"] = float(recall[c])
        out[f"{name}_f1"] = float(f1[c])
        out[f"{name}_true_length_m"] = float(true_total[c])
        out[f"{name}_pred_length_m"] = float(pred_total[c])
    return out


__all__ = [name for name in globals() if name.isupper()] + [
    "calculate_metrics",
    "dump",
    "ensure_dirs",
    "existing_training_samples",
    "fold_assignments",
    "grid_geometry",
    "interval_table",
    "load_collars",
    "load_controls",
    "load_intervals",
    "normalized_id",
    "raw_segments",
    "raw_valid_segments",
    "sha256",
]

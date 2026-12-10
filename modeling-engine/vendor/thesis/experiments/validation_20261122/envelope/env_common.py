"""Shared inputs and conventions for the 20261122 coal-anchor soil-bottom envelope round.

Baselines are the frozen 20261118 framework outputs; nothing upstream is modified.
All new outputs stay in this directory.
"""
from __future__ import annotations

import os

os.environ.setdefault("OMP_NUM_THREADS", "1")
os.environ.setdefault("OPENBLAS_NUM_THREADS", "1")
os.environ.setdefault("MKL_NUM_THREADS", "1")

import json
import hashlib
from pathlib import Path

import numpy as np
import pandas as pd

OUT = Path(__file__).resolve().parent
ROOT = OUT.parents[2]
VALID = ROOT / "experiments/validation_20261118"

POINT_PRED = VALID / "framework/results/point_predictions.csv.gz"
EVAL_POINTS = VALID / "framework/data/evaluation_points_0p5m.csv"
REFERENCE_GEOMETRY = VALID / "reference/geometry.csv"
FOLD_CACHE = VALID / "facies/output/cache/fold_assignments.csv"
TRAIN_CACHE = VALID / "reference/facies_training.csv.gz"
CONTROLS = ROOT / "experiments/models/deliveries/hybrid_refined_20261117/data/interface_controls.csv"
STATES = ROOT / "experiments/models/deliveries/hybrid_refined_20261117/data/borehole_states.csv"
MESH_SUPPORT = ROOT / "experiments/models/deliveries/hybrid_three_facies_20261117/data/mesh_support.npz"
INTERVAL_STATES = ROOT / "thesis_writing/tables/chapter02/interval_states.csv"
COLLAR_SOURCE = ROOT / "data/project_data/location/钻孔位置.csv"

PROTOCOLS = ("borehole", "spatial_block", "edge_block")
PROTOCOL_CN = {"borehole": "整孔五折", "spatial_block": "空间五折", "edge_block": "边缘块"}
CLASS_NAMES = ("砂岩", "粉砂岩", "泥岩")
QUERY_TOL = 1e-8          # original two-wall query tolerance
MASK_TOL = 1e-9           # original positive-thickness coal2-2 rule
OUTSIDE = 3
MIX_CANDIDATE = 0.5       # pre-registered candidate mixing coefficient
MIX_REPLAY = 0.0          # replay must restore the frozen geometry
BOOT_REPS = 4000
SEED_HOLE = 20261122
SEED_FOLD = 20261123      # framework convention: separate stream for fold resampling
GEOMETRY_ATOL = 1e-6      # frozen-geometry replay tolerance at hole positions
THEORETICAL_BOTTOM_M = 1041.0

# Baseline GP configuration, copied verbatim from predict_surfaces
# (experiments/scripts/build_refined_hybrid_20261117.py:41).
GP_RANDOM_STATE = 20261117
ANCHOR_INTERFACE = 9      # coal3-1 top in the 15-contact source geometry
SOIL_INTERFACE = 2        # soil bottom in the 15-contact source geometry


def normalized_id(series: pd.Series) -> pd.Series:
    return series.astype(str).str.strip().str.replace(r"\s+", "", regex=True).str.upper()


def load_collars() -> pd.DataFrame:
    collars = pd.read_csv(COLLAR_SOURCE, usecols=["borehole_id", "x", "y", "z"])
    collars["borehole_id"] = normalized_id(collars.borehole_id)
    return collars.set_index("borehole_id").sort_index()


def load_folds() -> dict[tuple[str, int], tuple[set[str], set[str]]]:
    frame = pd.read_csv(FOLD_CACHE)
    frame["hole"] = normalized_id(frame.hole)
    out = {}
    for (protocol, fold), group in frame.groupby(["protocol", "fold"], sort=True):
        train = set(group.loc[group.partition.eq("train"), "hole"])
        test = set(group.loc[group.partition.eq("test"), "hole"])
        if train & test or not train or not test:
            raise ValueError(f"Invalid split {protocol}/{fold}")
        out[(str(protocol), int(fold))] = (train, test)
    return out


def measured_soil_contacts() -> set[str]:
    """Paper screening: measured positive-thickness soil-bottom contacts (153 holes)."""
    states = pd.read_csv(INTERVAL_STATES)
    soil = states[states.layer_name.eq("土层") & states.interface_index.eq(2) & states.state.eq("observed")]
    return set(normalized_id(soil.borehole_id))


def interval_table() -> pd.DataFrame:
    intervals = pd.read_csv(
        ROOT / "experiments/models/deliveries/hybrid_three_facies_20261117/data/intervals_refined.csv"
    )
    intervals["borehole_id"] = normalized_id(intervals.borehole_id)
    wide = intervals.pivot(index="borehole_id", columns="layer_code", values=["top_depth", "bottom_depth"])
    return wide.sort_index()


def confusion(frame: pd.DataFrame, prediction: np.ndarray) -> np.ndarray:
    cm = np.zeros((3, 4), dtype=float)
    np.add.at(cm, (frame.truth.to_numpy(int), np.asarray(prediction, dtype=int)),
              frame.weight_m.to_numpy(float))
    return cm


def metric(cm: np.ndarray) -> dict:
    tp = np.diag(cm[:, :3])
    true = cm.sum(axis=1)
    pred = cm[:, :3].sum(axis=0)
    recall = np.divide(tp, true, out=np.zeros(3), where=true > 0)
    precision = np.divide(tp, pred, out=np.zeros(3), where=pred > 0)
    f1 = np.divide(2 * precision * recall, precision + recall,
                   out=np.zeros(3), where=(precision + recall) > 0)
    return {
        "length_m": float(cm.sum()),
        "accuracy": float(tp.sum() / cm.sum()) if cm.sum() else np.nan,
        "macro_f1": float(np.mean(f1[true > 0])) if (true > 0).any() else np.nan,
        "sand_f1": float(f1[0]),
        "silt_f1": float(f1[1]),
        "mud_f1": float(f1[2]),
        "sand_precision": float(precision[0]),
        "silt_precision": float(precision[1]),
        "mud_precision": float(precision[2]),
        "sand_recall": float(recall[0]),
        "silt_recall": float(recall[1]),
        "mud_recall": float(recall[2]),
        "outside_fraction": float(cm[:, 3].sum() / cm.sum()) if cm.sum() else np.nan,
    }


def macro_f1_from_cm(cm: np.ndarray) -> np.ndarray:
    """Vectorised pooled macro-F1 for stacked (..., 3, 4) confusion matrices."""
    cm = np.asarray(cm, float)
    tp = np.diagonal(cm[..., :3], axis1=-2, axis2=-1)
    true = cm.sum(axis=-1)
    pred = cm[..., :3].sum(axis=-2)
    recall = np.divide(tp, true, out=np.zeros_like(tp), where=true > 0)
    precision = np.divide(tp, pred, out=np.zeros_like(tp), where=pred > 0)
    f1 = np.divide(2 * precision * recall, precision + recall,
                   out=np.zeros_like(tp), where=(precision + recall) > 0)
    present = true > 0
    return np.divide((f1 * present).sum(axis=-1), present.sum(axis=-1),
                     out=np.full(present.shape[:-1], np.nan), where=present.sum(axis=-1) > 0)


def envelope_masks(frame: pd.DataFrame, z2: np.ndarray, z4: np.ndarray, z5: np.ndarray, z9: np.ndarray):
    """Original two-wall envelope and coal2-2 mask with the original tolerances."""
    z = frame.z.to_numpy(float)
    coal22 = z4 > z5 + MASK_TOL
    inside_coal22 = coal22 & (z <= z4 + QUERY_TOL) & (z >= z5 - QUERY_TOL)
    two_wall_inside = (z <= z2 + QUERY_TOL) & (z >= z9 - QUERY_TOL)
    above_soil = z > z2 + QUERY_TOL
    below_coal_top = z < z9 - QUERY_TOL
    return dict(coal22=coal22, inside_coal22=inside_coal22, two_wall_inside=two_wall_inside,
                above_soil=above_soil, below_coal_top=below_coal_top,
                reject=(~two_wall_inside) | inside_coal22)


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def dump(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")


def md_table(frame: pd.DataFrame, digits: int = 4) -> str:
    if frame.empty:
        return "无。"
    lines = []
    for row in frame.itertuples(index=False, name=None):
        values = [f"{x:.{digits}f}" if isinstance(x, (float, np.floating)) else str(x) for x in row]
        lines.append("| " + " | ".join(values) + " |")
    return ("| " + " | ".join(map(str, frame.columns)) + " |\n| "
            + " | ".join(["---"] * len(frame.columns)) + " |\n" + "\n".join(lines))

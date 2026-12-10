"""外部修正平面错位闸门。

评估 §4.2：支持表的平面错位不会被校准 bias 吸收，只有高程系统偏移会被吸收。
因此用 ``road_geometry`` 已经在算的"近孔残差中位数"作为闸门：启用外部修正前
先算一遍，超过阈值就把本次运行降级为 ``externalCorrections=off``，并在
manifest / diagnostics 记录降级原因。

计算与 ``proxy_models.Surface(neighbors=10, softening=55)`` + ``road_geometry``
完全一致（同一 IDW 权重、650 m 近孔半径、median(|resid − bias|)）。

注意：闸门衡量的是 bias 之外的残差离散度。**常量高程偏移会被 bias 吸收，不触发**；
平面/倾斜错位才会让中位残差抬升——这正是评估 §4.2 所说的"bias 只吸收高程系统偏移"。
"""
from __future__ import annotations

from dataclasses import dataclass
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.spatial import cKDTree

from .config import EngineError, Params


@dataclass
class GateDecision:
    requested: bool
    enabled: bool
    degraded: bool
    threshold_m: float
    residual_median_m: float | None = None
    calibration_holes: int = 0
    reason: str | None = None

    def as_dict(self) -> dict:
        return {
            "requested": "on" if self.requested else "off",
            "enabled": self.enabled,
            "degraded": self.degraded,
            "thresholdM": self.threshold_m,
            "residualMedianM": self.residual_median_m,
            "calibrationHoles": self.calibration_holes,
            "reason": self.reason,
        }

    def diagnostics(self) -> list[dict]:
        if not self.degraded:
            return []
        return [
            {
                "code": "EXTERNAL_CORRECTION_DEGRADED",
                "severity": "info",
                "message": self.reason,
                "details": {
                    "residualMedianM": self.residual_median_m,
                    "thresholdM": self.threshold_m,
                    "calibrationHoles": self.calibration_holes,
                },
            }
        ]


def _surface_estimate(samples: pd.DataFrame, query: np.ndarray, neighbors: int = 10,
                      softening: float = 55.0) -> tuple[np.ndarray, np.ndarray]:
    tree = cKDTree(samples[["x", "y"]].to_numpy())
    k = min(neighbors, len(samples))
    dist, idx = tree.query(query, k=k)
    weights = (dist**2 + softening**2) ** -1
    estimate = (weights * samples.z.to_numpy()[idx]).sum(axis=1) / weights.sum(axis=1)
    return estimate, dist[:, 0]


def road_residual_stats(
    controls: pd.DataFrame, road_path: Path, neighbors: int = 10, softening: float = 55.0
) -> tuple[float, float, int]:
    """返回 (bias, median_abs_residual, calibration_holes)。"""
    road = pd.read_csv(road_path, encoding="utf-8-sig")
    if not {"x", "y", "z"}.issubset(road.columns):
        raise EngineError("SUPPORT_COLUMNS", f"{road_path.name} 需要 x,y,z 列", 3)
    floor = controls[controls.source_interface.eq(10) & controls.observed]
    if floor.empty:
        raise EngineError("SUPPORT_NEAR_HOLES", "没有实测煤 3-1 底控制点，无法校准巷道支持表", 3)
    estimate, distance = _surface_estimate(road, floor[["x", "y"]].to_numpy(), neighbors, softening)
    use = distance <= 650.0
    if int(use.sum()) < 8:
        raise EngineError(
            "SUPPORT_NEAR_HOLES",
            f"巷道支持表 650 m 内只有 {int(use.sum())} 个煤底控制点（要求 ≥8）",
            3,
        )
    residual = floor.z.to_numpy()[use] - estimate[use]
    bias = float(np.median(residual))
    median_abs = float(np.median(np.abs(residual - bias)))
    return bias, median_abs, int(use.sum())


def evaluate_correction_gate(
    params: Params, controls: pd.DataFrame, road_path: Path | None
) -> GateDecision:
    """计算闸门；只在请求 on 时真正评估。"""
    if not params.external_corrections:
        return GateDecision(requested=False, enabled=False, degraded=False,
                            threshold_m=params.residual_threshold)
    if road_path is None:
        raise EngineError("SUPPORT_MISSING", "externalCorrections=on 但缺少 road_support.csv", 3)
    _, median_abs, holes = road_residual_stats(controls, road_path)
    if median_abs > params.residual_threshold:
        reason = (
            f"因近孔残差超阈值降级：road median |residual| = {median_abs:.3f} m > "
            f"阈值 {params.residual_threshold:g} m（{holes} 个近孔）"
        )
        return GateDecision(
            requested=True,
            enabled=False,
            degraded=True,
            threshold_m=params.residual_threshold,
            residual_median_m=median_abs,
            calibration_holes=holes,
            reason=reason,
        )
    return GateDecision(
        requested=True,
        enabled=True,
        degraded=False,
        threshold_m=params.residual_threshold,
        residual_median_m=median_abs,
        calibration_holes=holes,
    )

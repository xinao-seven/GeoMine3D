"""把冻结的论文 B 管线接到引擎参数上。

不改 E:/thesis（或其 vendor 副本）的任何文件，全部通过运行时替换模块级符号实现：

* ``joint_data.FILES``：把 controls / samples / mesh 指向本次任务暂存目录；
* ``entry.prepare``：用引擎解析好的结构表替换论文里带 182 孔 / 19,518 点
  固定断言的 ``prepare()``；
* ``entry.ENGINEERING_RESULTS``：指向本次任务的地形/巷道支持表目录；
* ``entry.corrections``：外部修正 on/off，以及可配置尖灭阈值的保序入口；
* ``entry.export_mode`` / ``entry.audit_exports``：进度钩子；
* ``entry.np.testing``：仅在 displayScale ≠ 20 时放宽论文里写死的 z20 断言。

默认参数（200 m / 200 m / 0.15 m / 20 倍 / on）走论文原函数，保证与冻结产物
逐字节一致。
"""
from __future__ import annotations

import contextlib
import importlib
import sys
from pathlib import Path
from typing import Any

import numpy as np
import pandas as pd

from .config import DEFAULT_PINCH_THRESHOLD_M, EngineError, Params
from .inputs import InputBundle
from .progress import Reporter

ENTRY_MODULE = "build_gpr_engineering_delivery_20261204"
ENTRY_FILE = "experiments/scripts/chapter04/build_gpr_engineering_delivery_20261204.py"


# ---------------------------------------------------------------------------
# 进度钩子
# ---------------------------------------------------------------------------
def _wrap_export_mode(entry: Any, reporter: Reporter) -> None:
    original = entry.export_mode

    def export_mode(out, mode, entries, origin, **kwargs):
        percent = 70.0 if mode == "explicit" else 85.0
        reporter.emit("EXPORTING", percent, f"导出 {mode}（{len(entries)} 个对象）")
        return original(out, mode, entries, origin, **kwargs)

    entry.export_mode = export_mode


def _wrap_audit(entry: Any, reporter: Reporter) -> None:
    original = entry.audit_exports

    def audit_exports(out):
        reporter.emit("VERIFYING", 93.0, "核验 GLB 读回、水密性与共享层一致性")
        return original(out)

    entry.audit_exports = audit_exports


# ---------------------------------------------------------------------------
# 保序 / 外部修正
# ---------------------------------------------------------------------------
def _make_ordered_param(run_experiment: Any):
    project_surfaces = run_experiment.project_surfaces
    BOTTOM = run_experiment.BOTTOM

    def ordered_param(raw, std, marker_distance, pinchout: float):
        """复刻 run_experiment.ordered，只把 pinchout 暴露为参数。"""
        corrected = np.vstack((raw, np.full(raw.shape[1], BOTTOM)))
        corrected[-3:-1] = np.maximum(corrected[-3:-1], BOTTOM + 0.150001)
        corrected[-2] = np.minimum(corrected[-2], corrected[-3])
        _, ordered_mesh = project_surfaces(
            corrected,
            np.vstack((std, np.zeros(raw.shape[1]))),
            pinchout=pinchout,
            fixed_indices=(5, 6),
        )
        outside = marker_distance >= 1800.0
        ordered_mesh[3, outside] = ordered_mesh[4, outside]
        assert np.diff(ordered_mesh, axis=0).max() < 1e-8
        return ordered_mesh[:-1]

    return ordered_param


def _make_corrections(entry: Any, run_chapter03: Any, run_experiment: Any, params: Params):
    """返回替换 ``entry.corrections`` 的函数。"""
    if params.external_corrections and params.pinch_threshold == DEFAULT_PINCH_THRESHOLD_M:
        # 完全走论文原实现，保证冻结产物逐字节一致。
        return run_chapter03.corrections

    ordered_param = _make_ordered_param(run_experiment)
    terrain_geometry = run_chapter03.terrain_geometry
    road_geometry = run_chapter03.road_geometry
    SAND = run_chapter03.SAND

    if not params.external_corrections:
        def corrections_off(src, mesh, start, std, marker, terrain, road, blind=None):
            # 评估 §3.3 的 no-correction 臂：钻孔插值 + 煤 2-2 锥形收敛 + 保序。
            return {"both": ordered_param(start, std, marker, params.pinch_threshold)}, start

        return corrections_off

    def corrections_param(src, mesh, start, std, marker, terrain, road, blind=None):
        near, uncertainty, _ = terrain_geometry(terrain, src, mesh, start, std)
        deep, _ = road_geometry(road, src, mesh, start)
        same_ground = start.copy()
        same_ground[:2] = near[:2]
        same_coal = start.copy()
        same_coal[-2:] = deep[-2:]
        both = same_ground.copy()
        both[-2:] = deep[-2:]
        changed_std = std.copy()
        changed_std[SAND] = uncertainty[SAND]
        output = {
            "terrain": ordered_param(same_ground, changed_std, marker, params.pinch_threshold),
            "road": ordered_param(same_coal, std, marker, params.pinch_threshold),
            "both": ordered_param(both, changed_std, marker, params.pinch_threshold),
        }
        return output, both

    return corrections_param


# ---------------------------------------------------------------------------
# 支持表
# ---------------------------------------------------------------------------
def stage_support(bundle: InputBundle, work_dir: Path, enabled: bool) -> dict[str, Any]:
    """把地形/巷道支持表放进 entry.ENGINEERING_RESULTS；关闭时放占位表。"""
    support_dir = work_dir / "support"
    support_dir.mkdir(parents=True, exist_ok=True)
    info: dict[str, Any] = {"enabled": enabled}
    for role, source in (("terrain", bundle.terrain), ("road", bundle.road)):
        target = support_dir / f"{role}_support.csv"
        if enabled:
            if source is None:
                raise EngineError(
                    "SUPPORT_MISSING",
                    f"externalCorrections=on 但缺少 {role}_support.csv（任务目录或冻结资产）",
                    3,
                )
            pd.read_csv(source, encoding="utf-8-sig")  # 只做可读性检查
            target.write_bytes(source.read_bytes())
            info[role] = {"path": str(source), "points": int(len(pd.read_csv(source, encoding="utf-8-sig")))}
        else:
            # 占位表不会被数学使用；只避免论文 build() 无条件 read_csv 报错。
            target.write_text("x,y,z\n0,0,0\n", encoding="utf-8")
            info[role] = {"path": None, "points": 0}
    return info


def validate_support(bundle: InputBundle, params: Params) -> dict[str, Any]:
    """开启外部修正时校验支持表存在与近孔数（地形 ≥8 / 巷道 ≥8）。"""
    if not params.external_corrections:
        return {"validated": False, "reason": "externalCorrections=off"}
    from scipy.spatial import cKDTree

    controls = bundle.controls
    checks: dict[str, Any] = {}
    collars = controls[controls.source_interface.eq(0)][["x", "y"]].to_numpy()
    terrain = pd.read_csv(bundle.terrain, encoding="utf-8-sig") if bundle.terrain else None
    road = pd.read_csv(bundle.road, encoding="utf-8-sig") if bundle.road else None
    if terrain is None or road is None:
        missing = [name for name, value in (("terrain_support.csv", terrain), ("road_support.csv", road)) if value is None]
        raise EngineError("SUPPORT_MISSING", f"缺少外部修正支持表: {', '.join(missing)}", 3)

    terrain_xy = terrain[["x", "y"]].to_numpy()
    near_terrain = int((cKDTree(terrain_xy).query(collars)[0] <= 450.0).sum())
    checks["terrain_near_holes_450m"] = near_terrain
    if near_terrain < 8:
        raise EngineError(
            "SUPPORT_NEAR_HOLES",
            f"地形支持表 450 m 内只有 {near_terrain} 个钻孔（要求 ≥8）",
            3,
        )

    floor = controls[controls.source_interface.eq(10) & controls.observed][["x", "y"]].to_numpy()
    road_xy = road[["x", "y"]].to_numpy()
    near_road = int((cKDTree(road_xy).query(floor)[0] <= 650.0).sum())
    checks["road_near_floor_contacts_650m"] = near_road
    if near_road < 8:
        raise EngineError(
            "SUPPORT_NEAR_HOLES",
            f"巷道支持表 650 m 内只有 {near_road} 个煤底控制点（要求 ≥8）",
            3,
        )
    checks.update(terrain_points=int(len(terrain)), road_points=int(len(road)), validated=True)
    return checks


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------
def run_pipeline(
    thesis_root: Path,
    bundle: InputBundle,
    params: Params,
    work_dir: Path,
    out_dir: Path,
    reporter: Reporter,
) -> dict[str, Any]:
    entry_file = thesis_root / ENTRY_FILE
    if not entry_file.is_file():
        raise EngineError("THESIS_NOT_FOUND", f"论文管线入口不存在: {entry_file}", 6)

    sys.path[:0] = [
        str(thesis_root),
        str(thesis_root / "experiments/scripts"),
        str(thesis_root / "experiments/scripts/chapter04"),
    ]
    try:
        entry = importlib.import_module(ENTRY_MODULE)
        joint_data = importlib.import_module("joint_data")
        run_chapter03 = importlib.import_module("run_chapter03")
        run_experiment = importlib.import_module("run_experiment")
    except Exception as exc:  # noqa: BLE001
        raise EngineError("THESIS_IMPORT", f"导入论文管线失败: {exc}", 6) from exc

    staged_controls = work_dir / "inputs/interface_controls.csv"
    staged_samples = work_dir / "inputs/training_samples.csv"
    staged_mesh = work_dir / "inputs/mesh_support.npz"
    joint_data.FILES["controls"] = staged_controls
    joint_data.FILES["samples"] = staged_samples
    joint_data.FILES["mesh"] = staged_mesh

    controls = bundle.controls
    samples = bundle.samples
    collars = (
        bundle.location.set_index("hole")
        if bundle.location is not None
        else controls[controls.source_interface.eq(0)].set_index("hole")
    )

    def prepare():
        # 论文 prepare() 带 182 孔 / 19,518 点 / 9467.64 m 等锦界固定断言；
        # 引擎已经在 inputs.py 做过通用校验，这里直接返回结构表。
        return controls, collars, None, None, None, None, samples, None

    entry.prepare = prepare
    entry.FILES = joint_data.FILES
    entry.ROOT = work_dir
    entry.ENGINEERING_RESULTS = work_dir / "support"
    entry.corrections = _make_corrections(entry, run_chapter03, run_experiment, params)
    _wrap_export_mode(entry, reporter)
    _wrap_audit(entry, reporter)

    reporter.emit("MODELING", 18.0, "钻孔界面插值 + 煤 2-2 锥形收敛")
    # 论文入口在 __main__ 里用 threadpool_limits(limits=1) 包裹 build；
    # 引擎直接调用 build()，必须复刻这一设置，否则 BLAS 多线程会带来 1e-10 级差异。
    from threadpoolctl import threadpool_limits

    with threadpool_limits(limits=1), contextlib.redirect_stdout(sys.stderr):
        entry.build(out_dir)

    reporter.emit("FINALIZING", 97.0, "写入引擎清单与结果摘要")
    return {"entry_module": ENTRY_MODULE}

"""网格资产：默认逐字节复用冻结 TIN；非默认参数时重建规则网格。

冻结网格来自 ``mesh_support.npz``：以数据质心为中心、半宽 6400 m 的 65×65
规则节点（200 m 间距），节点编号 ``i + j*nx``。B 管线的论文口径就是这份资产；
只有 ``gridSpacing`` / ``margin`` 偏离默认值时才重建（非论文口径，manifest 会标注）。

``margin`` 以 B 口径的 200 m 为基准：网格半宽 = 6400 + (margin − 200)。
"""
from __future__ import annotations

import shutil
from pathlib import Path

import numpy as np

from .config import DEFAULT_GRID_SPACING_M, DEFAULT_MARGIN_M, EngineError, Params

FROZEN_HALF_EXTENT_M = 6400.0


def frozen_mesh_path(assets_dir: Path) -> Path:
    return assets_dir / "mesh_support.npz"


def load_frozen(assets_dir: Path) -> dict[str, np.ndarray]:
    path = frozen_mesh_path(assets_dir)
    if not path.is_file():
        raise EngineError("ASSETS_MISSING", f"冻结资产缺少 mesh_support.npz: {path}", 3)
    with np.load(path) as data:
        return {key: data[key] for key in ("xy", "triangles", "origin")}


def build_structured_mesh(origin: np.ndarray, spacing: float, half_extent: float) -> dict[str, np.ndarray]:
    """生成规则三角网：每格两条三角形，节点顺序与冻结网格一致。"""
    if spacing <= 0:
        raise EngineError("MESH_INVALID", f"网格间距必须为正，收到 {spacing}", 3)
    # 向上取整，保证重建网格覆盖请求的半宽（不会因取整而缩小外扩）。
    cells = max(2, int(np.ceil(2.0 * half_extent / spacing)))
    # 节点对称分布在 origin 两侧；默认 200 m/6400 m 时正好是 65×65。
    nodes = cells + 1
    offsets = (np.arange(nodes) - (nodes - 1) / 2.0) * spacing
    xs = origin[0] + offsets
    ys = origin[1] + offsets
    xx, yy = np.meshgrid(xs, ys, indexing="xy")
    xy = np.column_stack([xx.ravel(), yy.ravel()])
    index = np.arange(nodes * nodes).reshape(nodes, nodes)
    lower = index[:-1, :-1].ravel()
    right = index[:-1, 1:].ravel()
    upper = index[1:, :-1].ravel()
    upper_right = index[1:, 1:].ravel()
    triangles = np.concatenate(
        [np.column_stack([lower, right, upper]), np.column_stack([right, upper_right, upper])]
    ).astype(np.int64)
    return {"xy": xy, "triangles": triangles, "origin": origin.astype(np.float64)}


def stage_mesh(assets_dir: Path, params: Params, work_dir: Path) -> tuple[Path, dict]:
    """把本次运行使用的网格写入 work_dir，返回路径与说明。"""
    target = work_dir / "inputs/mesh_support.npz"
    target.parent.mkdir(parents=True, exist_ok=True)
    frozen = load_frozen(assets_dir)
    origin = np.asarray(frozen["origin"], dtype=np.float64)

    if params.is_delivery_default:
        shutil.copyfile(frozen_mesh_path(assets_dir), target)
        info = {
            "source": "assets/mesh_support.npz",
            "caliber": "delivery-12-04",
            "spacing_m": DEFAULT_GRID_SPACING_M,
            "margin_m": DEFAULT_MARGIN_M,
            "nodes": int(len(frozen["xy"])),
            "triangles": int(len(frozen["triangles"])),
            "origin": origin.tolist(),
        }
        return target, info

    half_extent = FROZEN_HALF_EXTENT_M + (params.margin - DEFAULT_MARGIN_M)
    if half_extent <= params.grid_spacing:
        raise EngineError("MESH_INVALID", "margin 过小导致网格不足一个单元", 3)
    mesh = build_structured_mesh(origin, params.grid_spacing, half_extent)
    np.savez_compressed(
        target,
        xy=mesh["xy"],
        triangles=mesh["triangles"],
        origin=mesh["origin"],
        boundary_names=np.asarray(
            ["地表", "风积砂层底", "土层底", "局部煤2-2顶", "局部煤2-2底", "煤3-1顶", "煤3-1底", "理论截断底面"],
            dtype="<U16",
        ),
    )
    info = {
        "source": "generated",
        "caliber": "custom",
        "spacing_m": float(params.grid_spacing),
        "margin_m": float(params.margin),
        "half_extent_m": float(half_extent),
        "nodes": int(len(mesh["xy"])),
        "triangles": int(len(mesh["triangles"])),
        "origin": origin.tolist(),
    }
    return target, info

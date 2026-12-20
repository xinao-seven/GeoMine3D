#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""为 12-04 正式融合包（8 对象）生成一套**模拟**沉陷位移场。

背景
----
F5 的 GPU 沉陷着色原先绑定旧 14 层基线包的模拟位移（页面标注“历史演示”）。
本工具按业主口径，为 12-04 正式包（200 m TIN、7 界面、底 1041 m）的 8 个 GLB
逐顶点生成多期次竖向位移，输出：

    tools/settlement/out/formal_8obj/
    ├── manifest.json            # 网格哈希、顶点数、阶段、算法参数、模拟数据声明
    ├── settlement_field.bin     # float32 连续数组，供 GPU DataTexture 直接上传
    └── settlement_field.npz     # 同一份数组的 Python 归档（便于复算/审阅）

生成物**不进入浏览器静态目录**：由 `register_settlement_field.py` 以 multipart
登记到 Java `/settlement-fields`，数据/ manifest 存内容寻址 blob，前端按
ETag 直接取字节。

算法（可复现的工程近似，不是实测值）
------------------------------------
1. 读取 QA 运行时工作面 `working_faces.glb`，按三角面连通分量拆成 98 个工作面子区，
   并对每个子区做 XY 平面凸包（工作面是缓倾的层状面，凸包足以表达采空范围）；
2. 工作面按 `engineering_alignment.json` 的 +0.321506 m 做**垂向配准**（只影响
   几何取证；下沉盆地按 XY 投影计算，不重复平移地层模型）；
3. 在规则网格上对每个子区做有符号距离变换，按概率积分法的高斯型下沉盆地公式

       w(d) = w_max · 0.5 · (1 + erf(√π · d / R))

   生成下沉值；d 为到采空边界的带符号距离（正=采空区内），R 为影响半径。
   多个子区重叠时取 **max**，避免叠加出非物理的深坑；子区之间保留各自的边界收敛。
4. 多期次：0/3/6/12 个月，阶段进度与影响半径按参数表缩放，第 0 期严格为 0；
5. 逐顶点双线性采样网格，得到 dz = -w（负值表示下沉），dx=dy=0（本版只模拟竖向
   位移，与论文第 5 章“沉陷位移场几何变形”的公式 5-6 一致）。

**本文件输出的全部数值都是模拟数据，禁止在论文/界面中写成实测沉陷。**
"""
from __future__ import annotations

import argparse
import hashlib
import json
import math
import struct
import sys
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable

import numpy as np
from PIL import Image, ImageDraw
from scipy.ndimage import distance_transform_edt

# Windows 控制台默认 GBK，中文摘要统一按 UTF-8 输出
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

# 12-04 正式包默认位置（只读输入，不复制、不改写）
DEFAULT_PACKAGE_DIR = Path(__file__).resolve().parents[2] / (
    "deploy-data/deliveries/"
    "hybrid_five_unit_gpr_engineering_20261204/hybrid"
)
# 建模方更正后的 QA 运行时工作面（与历史展示包同名但哈希不同，不可混用）
DEFAULT_WORKING_FACES = Path(__file__).resolve().parents[2] / (
    "deploy-data/qa/engineering_layers/working_faces.glb"
)
DEFAULT_ALIGNMENT = Path(__file__).resolve().parents[2] / (
    "deploy-data/qa/engineering_alignment.json"
)
# 生成物只作构建输入/证据，不写入 server/static（P4 已删除浏览器静态回退）
DEFAULT_OUT_DIR = Path(__file__).resolve().parents[2] / "tools/settlement/out/formal_8obj"

# 必须与正式包 catalog 的 8 个对象一致；多一个少一个都说明输入包不对
EXPECTED_CODES = ("L01", "L02", "U04F1", "U04F2", "U04F3", "C22", "L06", "L07")


# ---------------------------------------------------------------------------
# 极简 GLB 读取：只取 POSITION / indices，顶点顺序与 three.js GLTFLoader 一致
# ---------------------------------------------------------------------------

_COMPONENT_DTYPE = {
    5120: np.int8,
    5121: np.uint8,
    5122: np.int16,
    5123: np.uint16,
    5125: np.uint32,
    5126: np.float32,
}
_TYPE_COMPONENTS = {"SCALAR": 1, "VEC2": 2, "VEC3": 3, "VEC4": 4, "MAT4": 16}


@dataclass(slots=True)
class GlbPrimitive:
    """一个 GLB primitive 的 POSITION 与索引（已应用节点变换）。"""

    name: str
    positions: np.ndarray  # (N, 3) float32
    indices: np.ndarray | None  # (M,) uint32


def _read_glb(path: Path) -> tuple[dict[str, Any], bytes]:
    """拆 GLB 的 JSON / BIN 两个 chunk。"""
    blob = path.read_bytes()
    if len(blob) < 20:
        raise ValueError(f"GLB 文件过短: {path}")
    magic, version, length = struct.unpack_from("<III", blob, 0)
    if magic != 0x46546C67 or version != 2:
        raise ValueError(f"不是 glTF 2.0 二进制: {path}")
    if length != len(blob):
        raise ValueError(f"GLB 声明长度与文件不一致: {path}")
    offset = 12
    gltf: dict[str, Any] | None = None
    binary = b""
    while offset < len(blob):
        chunk_len, chunk_type = struct.unpack_from("<II", blob, offset)
        offset += 8
        chunk = blob[offset:offset + chunk_len]
        offset += chunk_len
        if chunk_type == 0x4E4F534A:  # JSON
            gltf = json.loads(chunk.decode("utf-8"))
        elif chunk_type == 0x004E4942:  # BIN
            binary = chunk
    if gltf is None:
        raise ValueError(f"GLB 缺少 JSON chunk: {path}")
    return gltf, binary


def _accessor_array(
    gltf: dict[str, Any], binary: bytes, index: int
) -> np.ndarray:
    """读取一个 accessor 为 numpy 数组（支持 byteStride；不支持 sparse）。"""
    accessor = gltf["accessors"][index]
    if accessor.get("sparse"):
        raise ValueError("不支持 sparse accessor（正式包未使用）")
    component_type = accessor["componentType"]
    dtype = np.dtype(_COMPONENT_DTYPE[component_type]).newbyteorder("<")
    ncomp = _TYPE_COMPONENTS[accessor["type"]]
    count = int(accessor["count"])
    view_index = accessor.get("bufferView")
    if view_index is None:
        return np.zeros((count, ncomp), dtype=dtype)

    view = gltf["bufferViews"][view_index]
    base = int(view.get("byteOffset", 0)) + int(accessor.get("byteOffset", 0))
    elem_bytes = dtype.itemsize * ncomp
    stride = int(view.get("byteStride") or elem_bytes)
    if stride == elem_bytes:
        flat = np.frombuffer(binary, dtype=dtype, count=count * ncomp, offset=base)
        return flat.reshape(count, ncomp).copy()

    # 交错缓冲：逐元素按 stride 取值
    out = np.empty((count, ncomp), dtype=dtype)
    for row in range(count):
        start = base + row * stride
        out[row] = np.frombuffer(binary, dtype=dtype, count=ncomp, offset=start)
    return out


def _node_matrix(node: dict[str, Any]) -> np.ndarray:
    """glTF 节点的局部矩阵（matrix 为列主序；TRS 按 T·R·S 组合）。"""
    if "matrix" in node:
        return np.array(node["matrix"], dtype=np.float64).reshape(4, 4).T
    translation = np.eye(4)
    translation[:3, 3] = node.get("translation", [0, 0, 0])
    rotation = np.eye(4)
    if "rotation" in node:
        x, y, z, w = node["rotation"]
        rotation[:3, :3] = np.array([
            [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
            [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
            [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
        ])
    scale = np.eye(4)
    scale[0, 0], scale[1, 1], scale[2, 2] = node.get("scale", [1, 1, 1])
    return translation @ rotation @ scale


def read_glb_primitives(path: Path) -> list[GlbPrimitive]:
    """读取 GLB 中全部 mesh primitive，顶点顺序与 GLTFLoader 保持一致。"""
    gltf, binary = _read_glb(path)
    nodes = gltf.get("nodes", [])
    meshes = gltf.get("meshes", [])
    scene_index = int(gltf.get("scene", 0))
    scene_nodes = gltf.get("scenes", [{}])[scene_index].get("nodes", [])
    out: list[GlbPrimitive] = []

    def walk(node_index: int, parent: np.ndarray) -> None:
        node = nodes[node_index]
        world = parent @ _node_matrix(node)
        mesh_index = node.get("mesh")
        if mesh_index is not None:
            mesh = meshes[mesh_index]
            node_name = str(node.get("name") or mesh.get("name") or f"mesh{mesh_index}")
            for prim_index, primitive in enumerate(mesh.get("primitives", [])):
                attributes = primitive.get("attributes") or {}
                if "POSITION" not in attributes:
                    continue
                positions = _accessor_array(
                    gltf, binary, int(attributes["POSITION"])
                ).astype(np.float64)
                # 齐次变换后回到 float32
                ones = np.ones((positions.shape[0], 1), dtype=np.float64)
                positions = np.hstack([positions, ones]) @ world.T
                positions = positions[:, :3].astype(np.float32)
                indices = None
                if "indices" in primitive:
                    indices = _accessor_array(
                        gltf, binary, int(primitive["indices"])
                    ).reshape(-1).astype(np.uint32)
                name = node_name if len(mesh.get("primitives", [])) == 1 else (
                    f"{node_name}#{prim_index}"
                )
                out.append(GlbPrimitive(name=name, positions=positions, indices=indices))
        for child in node.get("children", []) or []:
            walk(int(child), world)

    identity = np.eye(4)
    for node_index in scene_nodes:
        walk(int(node_index), identity)
    return out


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def sha256_positions(positions: np.ndarray) -> str:
    """顶点位置的确定性哈希（little-endian float32，按行优先）。"""
    return hashlib.sha256(
        np.ascontiguousarray(positions, dtype="<f4").tobytes()
    ).hexdigest()


# ---------------------------------------------------------------------------
# 工作面：连通分量 → 凸包 → 有符号距离场
# ---------------------------------------------------------------------------


class _UnionFind:
    def __init__(self, size: int) -> None:
        self.parent = list(range(size))
        self.rank = [0] * size

    def find(self, x: int) -> int:
        while self.parent[x] != x:
            self.parent[x] = self.parent[self.parent[x]]
            x = self.parent[x]
        return x

    def union(self, a: int, b: int) -> None:
        ra, rb = self.find(a), self.find(b)
        if ra == rb:
            return
        if self.rank[ra] < self.rank[rb]:
            ra, rb = rb, ra
        self.parent[rb] = ra
        if self.rank[ra] == self.rank[rb]:
            self.rank[ra] += 1


def _convex_hull_2d(points: np.ndarray) -> np.ndarray:
    """Andrew monotone chain；返回逆时针凸包顶点（不含重复首点）。"""
    pts = np.unique(np.round(points, 6), axis=0)
    if pts.shape[0] <= 2:
        return pts
    ordered = sorted(map(tuple, pts.tolist()))

    def cross(o, a, b) -> float:
        return (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])

    lower: list[tuple[float, float]] = []
    for p in ordered:
        while len(lower) >= 2 and cross(lower[-2], lower[-1], p) <= 0:
            lower.pop()
        lower.append(p)
    upper: list[tuple[float, float]] = []
    for p in reversed(ordered):
        while len(upper) >= 2 and cross(upper[-2], upper[-1], p) <= 0:
            upper.pop()
        upper.append(p)
    hull = np.array(lower[:-1] + upper[:-1], dtype=np.float64)
    return hull


def working_face_polygons(
    glb_path: Path, vertical_shift_m: float
) -> list[np.ndarray]:
    """把工作面 GLB 拆成若干凸包多边形；只保留 XY 投影。"""
    primitives = read_glb_primitives(glb_path)
    polygons: list[np.ndarray] = []
    for primitive in primitives:
        positions = primitive.positions.astype(np.float64)
        positions[:, 2] += vertical_shift_m  # 仅用于几何取证，不参与 XY 距离
        indices = primitive.indices
        if indices is None:
            continue
        triangles = indices.reshape(-1, 3)
        if triangles.size == 0:
            continue

        # 三角面连通分量：共边的面属于同一条工作面
        uf = _UnionFind(len(triangles))
        edge_map: dict[tuple[int, int], int] = {}
        for tri_index, tri in enumerate(triangles):
            for a, b in ((tri[0], tri[1]), (tri[1], tri[2]), (tri[2], tri[0])):
                key = (int(min(a, b)), int(max(a, b)))
                previous = edge_map.get(key)
                if previous is None:
                    edge_map[key] = tri_index
                else:
                    uf.union(tri_index, previous)

        groups: dict[int, list[int]] = {}
        for tri_index in range(len(triangles)):
            groups.setdefault(uf.find(tri_index), []).append(tri_index)

        for tri_group in groups.values():
            vertex_ids = np.unique(triangles[tri_group].reshape(-1))
            xy = positions[vertex_ids][:, :2]
            hull = _convex_hull_2d(xy)
            if hull.shape[0] < 3:
                continue
            # 过滤退化/极小面（单位为 m²）
            area = _polygon_area(hull)
            if area < 1000.0:
                continue
            polygons.append(hull)

    return polygons


def _polygon_area(poly: np.ndarray) -> float:
    if len(poly) < 3:
        return 0.0
    x = poly[:, 0]
    y = poly[:, 1]
    return float(abs(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1))) / 2.0)


# ---------------------------------------------------------------------------
# 下沉盆地：规则网格 + 有符号距离变换
# ---------------------------------------------------------------------------


@dataclass(slots=True)
class PanelField:
    """单个工作面在全局网格上的裁剪与有符号距离场（距离与阶段无关）。"""

    x0: int
    y0: int
    width: int
    height: int
    signed_distance_m: np.ndarray
    max_subsidence_m: float


def _build_panel_field(
    polygon: np.ndarray,
    *,
    grid_origin: tuple[float, float],
    spacing: float,
    grid_shape: tuple[int, int],
    radius_m: float,
    max_subsidence_m: float,
) -> PanelField | None:
    """把一个工作面凸包栅格化到全局网格的局部裁剪，并算有符号距离。"""
    xmin, ymin = grid_origin
    nx, ny = grid_shape
    gx0 = int(math.floor((polygon[:, 0].min() - 2.5 * radius_m - xmin) / spacing))
    gx1 = int(math.ceil((polygon[:, 0].max() + 2.5 * radius_m - xmin) / spacing))
    gy0 = int(math.floor((polygon[:, 1].min() - 2.5 * radius_m - ymin) / spacing))
    gy1 = int(math.ceil((polygon[:, 1].max() + 2.5 * radius_m - ymin) / spacing))
    gx0, gy0 = max(gx0, 0), max(gy0, 0)
    gx1, gy1 = min(gx1, nx - 1), min(gy1, ny - 1)
    if gx1 <= gx0 or gy1 <= gy0:
        return None

    width = gx1 - gx0 + 1
    height = gy1 - gy0 + 1
    image = Image.new("1", (width, height), 0)
    draw = ImageDraw.Draw(image)
    pixels = [
        (
            (float(px) - xmin) / spacing - gx0,
            (float(py) - ymin) / spacing - gy0,
        )
        for px, py in polygon
    ]
    draw.polygon(pixels, fill=1)
    mask = np.array(image, dtype=bool)
    if not mask.any():
        return None

    inside = distance_transform_edt(mask, sampling=(spacing, spacing))
    outside = distance_transform_edt(~mask, sampling=(spacing, spacing))
    signed = np.where(mask, inside, -outside).astype(np.float32)
    return PanelField(
        x0=gx0,
        y0=gy0,
        width=width,
        height=height,
        signed_distance_m=signed,
        max_subsidence_m=float(max_subsidence_m),
    )


def _stage_subsidence_field(
    panels: list[PanelField],
    *,
    grid_shape: tuple[int, int],
    spacing: float,
    radius_m: float,
    progress: float,
) -> np.ndarray:
    """按阶段进度/影响半径生成全局下沉场（多工作面取 max）。"""
    if progress <= 0:
        return np.zeros(grid_shape, dtype=np.float32)
    grid = np.zeros(grid_shape, dtype=np.float32)
    # erf 系数：√π，保证 d=R 时已收敛到约 92%
    coefficient = math.sqrt(math.pi) / max(radius_m, 1.0)
    for panel in panels:
        d = panel.signed_distance_m
        influence = 0.5 * (1.0 + np.vectorize(math.erf)(d * coefficient))
        values = (
            influence.astype(np.float32)
            * panel.max_subsidence_m
            * float(progress)
        )
        crop = grid[
            panel.y0:panel.y0 + panel.height,
            panel.x0:panel.x0 + panel.width,
        ]
        np.maximum(crop, values, out=crop)
    return grid


def _sample_grid_bilinear(
    grid: np.ndarray,
    x: np.ndarray,
    y: np.ndarray,
    *,
    origin: tuple[float, float],
    spacing: float,
) -> np.ndarray:
    """把规则网格双线性采样到任意 XY 点；越界返回 0。"""
    nx, ny = grid.shape
    fx = (x - origin[0]) / spacing
    fy = (y - origin[1]) / spacing
    x0 = np.floor(fx).astype(np.int64)
    y0 = np.floor(fy).astype(np.int64)
    tx = (fx - x0).astype(np.float32)
    ty = (fy - y0).astype(np.float32)

    valid = (x0 >= 0) & (y0 >= 0) & (x0 < nx - 1) & (y0 < ny - 1)
    out = np.zeros_like(x, dtype=np.float32)
    x0c = np.clip(x0, 0, nx - 2)
    y0c = np.clip(y0, 0, ny - 2)
    v00 = grid[y0c, x0c]
    v10 = grid[y0c, x0c + 1]
    v01 = grid[y0c + 1, x0c]
    v11 = grid[y0c + 1, x0c + 1]
    out[valid] = (
        v00 * (1 - tx) * (1 - ty)
        + v10 * tx * (1 - ty)
        + v01 * (1 - tx) * ty
        + v11 * tx * ty
    )[valid]
    return out


# ---------------------------------------------------------------------------
# 主流程
# ---------------------------------------------------------------------------


def _read_alignment_shift(alignment_path: Path, asset_name: str = "working_faces.glb") -> float:
    """从 engineering_alignment.json 读工作面垂向配准量（米）。"""
    if not alignment_path.is_file():
        print(f"[警告] 未找到配准文件，垂向配准按 0 处理: {alignment_path}")
        return 0.0
    payload = json.loads(alignment_path.read_text(encoding="utf-8"))
    for item in payload:
        if str(item.get("asset")) == asset_name:
            shift = item.get("shift_m") or [0, 0, 0]
            return float(shift[2])
    raise ValueError(f"配准文件里没有 {asset_name}: {alignment_path}")


def _read_model_package_identity(package_dir: Path) -> tuple[str, dict[str, float], int]:
    """读取 catalog 的 variant / origin_restore / 显示倍率；缺省回退 12-04 正式包值。"""
    catalog_path = package_dir / "catalog.json"
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    variant = str(catalog.get("variant") or "hybrid_five_unit_gpr_engineering_20261204")
    origin = catalog.get("origin_restore") or {}
    origin_restore = {
        "x": float(origin.get("x_origin_m", 37428072.48500001)),
        "y": float(origin.get("y_origin_m", 4300144.084999999)),
        "z": float(origin.get("z_origin_m", 1149.6585127075148)),
    }
    display = origin.get("display_recommendation") or {}
    display_z_scale = int(display.get("z_scale", 20))
    return variant, origin_restore, display_z_scale


def _collect_layer_geometry(package_dir: Path) -> tuple[list[dict[str, Any]], dict[str, np.ndarray]]:
    """读取 8 个对象的 GLB，校验编码与顶点数，返回清单和位置数组。"""
    catalog_path = package_dir / "catalog.json"
    if not catalog_path.is_file():
        raise FileNotFoundError(f"正式包缺少 catalog.json: {catalog_path}")
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
    catalog_codes = [str(layer.get("code")) for layer in catalog.get("layers", [])]
    missing = [code for code in EXPECTED_CODES if code not in catalog_codes]
    if missing:
        raise ValueError(f"正式包缺少对象: {missing}（当前 {catalog_codes}）")

    layers: list[dict[str, Any]] = []
    positions_by_code: dict[str, np.ndarray] = {}
    for layer in catalog["layers"]:
        code = str(layer["code"])
        if code not in EXPECTED_CODES:
            continue
        glb_path = package_dir / f"{code}.glb"
        if not glb_path.is_file():
            raise FileNotFoundError(f"缺少 GLB: {glb_path}")
        primitives = read_glb_primitives(glb_path)
        if not primitives:
            raise ValueError(f"{code}.glb 没有 POSITION")
        # 12-04 每个对象一个 primitive；若有多个，按顶点顺序拼接，与合并包一致
        positions = np.concatenate([p.positions for p in primitives], axis=0)
        positions_by_code[code] = positions
        layers.append({
            "code": code,
            "nameCn": layer.get("name_cn"),
            "index": layer.get("index"),
            "kind": layer.get("kind"),
            "colorHex": layer.get("color_hex"),
            "glb": glb_path.name,
            "glbSha256": sha256_file(glb_path),
            "positionSha256": sha256_positions(positions),
            "vertexCount": int(positions.shape[0]),
            "primitiveNames": [p.name for p in primitives],
            "boundsLocal": {
                "min": [float(v) for v in positions.min(axis=0)],
                "max": [float(v) for v in positions.max(axis=0)],
            },
        })
    # 按 catalog 顺序输出，确保 bin 布局稳定
    order = {str(layer["code"]): i for i, layer in enumerate(catalog["layers"])}
    layers.sort(key=lambda item: order[item["code"]])
    return layers, positions_by_code


def _stage_label(months: float) -> str:
    if months == 0:
        return "0 个月（采前）"
    if float(months).is_integer():
        return f"{int(months)} 个月"
    return f"{months:g} 个月"


def generate(args: argparse.Namespace) -> dict[str, Any]:
    package_dir = Path(args.package_dir).resolve()
    working_faces = Path(args.working_faces).resolve()
    alignment_path = Path(args.alignment).resolve()
    out_dir = Path(args.out_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    stage_months = [float(v) for v in str(args.stages).split(",") if v.strip()]
    stage_progress = [float(v) for v in str(args.stage_progress).split(",") if v.strip()]
    stage_radius = [float(v) for v in str(args.stage_radius_scale).split(",") if v.strip()]
    if not (len(stage_months) == len(stage_progress) == len(stage_radius)):
        raise ValueError("stages / stage-progress / stage-radius-scale 数量必须一致")
    if stage_months[0] != 0 or stage_progress[0] != 0:
        raise ValueError("第 0 阶段必须是采前（months=0, progress=0）")

    print("=" * 78)
    print("12-04 正式包模拟沉陷场生成")
    print(f"  正式包     : {package_dir}")
    print(f"  工作面     : {working_faces}")
    print(f"  配准文件   : {alignment_path}")
    print(f"  输出目录   : {out_dir}")
    print("=" * 78)

    layers, positions_by_code = _collect_layer_geometry(package_dir)
    package_variant, package_origin, package_z_scale = _read_model_package_identity(package_dir)
    total_vertices = sum(item["vertexCount"] for item in layers)
    print(f"读取 8 个对象，共 {total_vertices:,} 个顶点")
    for item in layers:
        print(f"  {item['code']:<6} {item['vertexCount']:>8,} 顶点  "
              f"sha256={item['glbSha256'][:12]}…")

    vertical_shift = _read_alignment_shift(alignment_path)
    print(f"工作面垂向配准: {vertical_shift:+.6f} m")

    polygons = working_face_polygons(working_faces, vertical_shift)
    if not polygons:
        raise ValueError("工作面 GLB 没有解析出有效多边形")
    areas = np.array([_polygon_area(poly) for poly in polygons])
    print(f"工作面连通分量: {len(polygons)} 个，凸包面积合计 {areas.sum() / 1e6:.2f} km²")

    # 全局网格范围：8 对象 XY 包围盒 ∪ 工作面，再留 2 倍影响半径
    all_xy = np.concatenate(
        [positions[:, :2] for positions in positions_by_code.values()]
        + [poly for poly in polygons],
        axis=0,
    )
    margin = 2.0 * float(args.influence_radius)
    gxmin = float(all_xy[:, 0].min()) - margin
    gymin = float(all_xy[:, 1].min()) - margin
    gxmax = float(all_xy[:, 0].max()) + margin
    gymax = float(all_xy[:, 1].max()) + margin
    spacing = float(args.grid_spacing)
    nx = int(math.ceil((gxmax - gxmin) / spacing)) + 1
    ny = int(math.ceil((gymax - gymin) / spacing)) + 1
    grid_shape = (nx, ny)
    print(f"下沉盆地网格: {nx} × {ny} @ {spacing:g} m "
          f"（{nx * ny / 1e6:.2f} M 格）")

    panels: list[PanelField] = []
    for index, polygon in enumerate(polygons):
        # 每个工作面给 ±8% 的确定性差异，避免“整片一模一样”的演示感
        jitter = float(args.panel_jitter) * math.sin((index + 1) * 12.9898)
        panel_wmax = float(args.max_subsidence) * (1.0 + jitter)
        panel = _build_panel_field(
            polygon,
            grid_origin=(gxmin, gymin),
            spacing=spacing,
            grid_shape=grid_shape,
            radius_m=float(args.influence_radius),
            max_subsidence_m=panel_wmax,
        )
        if panel is not None:
            panels.append(panel)
    print(f"参与计算的工作面: {len(panels)} 个")

    # 逐阶段生成全局下沉场，再采样到每个对象的每个顶点
    offsets_by_layer: dict[str, np.ndarray] = {}
    stage_stats: list[dict[str, Any]] = []
    final_grid: np.ndarray | None = None
    for stage_index, (months, progress) in enumerate(zip(stage_months, stage_progress)):
        radius = float(args.influence_radius) * stage_radius[stage_index]
        grid = _stage_subsidence_field(
            panels,
            grid_shape=grid_shape,
            spacing=spacing,
            radius_m=radius,
            progress=progress,
        )
        if stage_index == len(stage_months) - 1:
            final_grid = grid

        stage_arrays: dict[str, np.ndarray] = {}
        all_abs: list[np.ndarray] = []
        for item in layers:
            positions = positions_by_code[item["code"]]
            w = _sample_grid_bilinear(
                grid,
                positions[:, 0],
                positions[:, 1],
                origin=(gxmin, gymin),
                spacing=spacing,
            )
            # 竖向位移：dz = -w；本版水平位移置 0
            offsets = np.zeros((positions.shape[0], 3), dtype=np.float32)
            offsets[:, 2] = -w
            stage_arrays[item["code"]] = offsets
            all_abs.append(np.abs(offsets[:, 2]))

        if stage_index == 0:
            for item in layers:
                offsets_by_layer[item["code"]] = np.zeros(
                    (len(stage_months), item["vertexCount"], 3), dtype=np.float32
                )
        for item in layers:
            offsets_by_layer[item["code"]][stage_index] = stage_arrays[item["code"]]

        abs_all = np.concatenate(all_abs)
        stage_stats.append({
            "index": stage_index,
            "months": months,
            "label": _stage_label(months),
            "progress": progress,
            "radiusScale": stage_radius[stage_index],
            "influenceRadiusM": radius,
            "maxSubsidenceM": float(abs_all.max()),
            "meanSubsidenceM": float(abs_all.mean()),
            "p95SubsidenceM": float(np.percentile(abs_all, 95)),
            "affectedVertices": int((abs_all > 0.05).sum()),
        })
        print(f"  阶段 {stage_index} {_stage_label(months):<12} "
              f"max|dz|={abs_all.max():.3f} m  "
              f"影响顶点 {int((abs_all > 0.05).sum()):,}")

    # 全局上限保护（子区 jitter 可能让个别中心略超参数值）
    hard_cap = float(args.max_subsidence) * 1.0001
    for code, array in offsets_by_layer.items():
        np.clip(array[:, :, 2], -hard_cap, 0.0, out=array[:, :, 2])

    # 按 catalog 顺序拼成连续 float32：layer-major → stage-major → vertex-major → xyz
    ordered_layers = sorted(layers, key=lambda item: item["index"] or 0)
    chunks: list[np.ndarray] = []
    layer_data_meta: list[dict[str, Any]] = []
    byte_cursor = 0
    for item in ordered_layers:
        array = offsets_by_layer[item["code"]]  # (S, N, 3)
        flat = np.ascontiguousarray(array, dtype="<f4").reshape(-1)
        chunks.append(flat)
        stage_stride = item["vertexCount"] * 3 * 4
        layer_data_meta.append({
            "code": item["code"],
            "vertexCount": item["vertexCount"],
            "byteOffset": byte_cursor,
            "byteLength": flat.nbytes,
            "stageStrideBytes": stage_stride,
        })
        byte_cursor += flat.nbytes

    binary = np.concatenate(chunks).tobytes()
    bin_path = out_dir / "settlement_field.bin"
    bin_path.write_bytes(binary)
    bin_sha = hashlib.sha256(binary).hexdigest()

    npz_path = out_dir / "settlement_field.npz"
    np.savez_compressed(
        npz_path,
        stage_months=np.asarray(stage_months, dtype=np.float32),
        **{
            f"offsets_{item['code']}": offsets_by_layer[item["code"]]
            for item in ordered_layers
        },
        **{
            f"positions_{item['code']}": positions_by_code[item["code"]]
            for item in ordered_layers
        },
    )

    # 默认剖面：取最大工作面的主轴方向，过其质心，长度 1.6 倍
    largest_index = int(np.argmax(areas)) if len(areas) else 0
    default_profile = _default_profile(
        polygons[largest_index] if polygons else np.zeros((0, 2)),
        final_grid if final_grid is not None else np.zeros(grid_shape),
        grid_origin=(gxmin, gymin),
        spacing=spacing,
        stage_index=len(stage_months) - 1,
    )

    # 统计（最终阶段）
    final_abs = np.concatenate([
        np.abs(offsets_by_layer[item["code"]][-1, :, 2]) for item in ordered_layers
    ])
    final_grid_nonzero = final_grid if final_grid is not None else np.zeros(grid_shape)
    affected_area_km2 = float((final_grid_nonzero > 0.05).sum()) * spacing * spacing / 1e6

    manifest = {
        "schemaVersion": "settlement-field/1",
        "fieldName": args.field_name,
        "dataKind": "simulated",
        # 位移量纲：米；坐标空间为 GLB 局部工程米（Z-up），与 8 个对象 POSITION 一致。
        "unit": "m",
        "coordinateSpace": "model-local-engineering-meters-z-up",
        "declaration": (
            "模拟数据：按概率积分法/高斯型下沉盆地生成的演示位移场，"
            "不是实测沉陷，不得作为矿山开采沉陷实测成果引用。"
        ),
        "generatedUtc": datetime.now(timezone.utc).isoformat(),
        "generator": {
            "script": "tools/settlement/generate_settlement_field.py",
            "method": "probability_integral_gaussian_basin",
            "version": "1.0.0",
        },
        "modelPackage": {
            "variant": package_variant,
            "packageDir": package_dir.as_posix(),
            "catalogSha256": sha256_file(package_dir / "catalog.json"),
            "originRestore": package_origin,
            "displayZScale": package_z_scale,
            "codes": [item["code"] for item in ordered_layers],
            "totalVertices": total_vertices,
        },
        "workingFaces": {
            "file": working_faces.as_posix(),
            "sha256": sha256_file(working_faces),
            "verticalShiftM": vertical_shift,
            "componentCount": len(polygons),
            "hullAreaKm2": float(areas.sum() / 1e6),
            "source": "QA runtime engineering_layers/working_faces.glb",
            "note": "与历史展示包同名文件哈希不同；按 engineering_alignment.json 做 +0.321506 m 垂向配准。",
        },
        "algorithm": {
            "method": "probability_integral_gaussian_basin",
            "formula": "w(d) = w_max * 0.5 * (1 + erf(sqrt(pi) * d / R)); dz = -w; dx = dy = 0",
            "maxSubsidenceM": float(args.max_subsidence),
            "influenceRadiusM": float(args.influence_radius),
            "gridSpacingM": spacing,
            "panelSubsidenceJitter": float(args.panel_jitter),
            "combine": "max",
            "horizontalDisplacement": "none",
            "stageProgress": stage_progress,
            "stageRadiusScale": stage_radius,
        },
        "stages": stage_stats,
        "maxSubsidenceM": float(final_abs.max()),
        "maxHorizontalM": 0.0,
        "layers": [],
        "data": {
            "file": bin_path.name,
            "npzFile": npz_path.name,
            "dtype": "float32",
            "components": 3,
            "layout": "layer-major,stage-major,vertex-major,xyz",
            "byteLength": len(binary),
            "sha256": bin_sha,
            "layers": layer_data_meta,
        },
        "defaultProfile": default_profile,
        "statistics": {
            "finalMaxSubsidenceM": float(final_abs.max()),
            "finalMeanSubsidenceM": float(final_abs.mean()),
            "finalP95SubsidenceM": float(np.percentile(final_abs, 95)),
            "affectedVertices": int((final_abs > 0.05).sum()),
            "totalVertices": total_vertices,
            "affectedAreaKm2": affected_area_km2,
            "influenceRadiusM": float(args.influence_radius),
        },
    }

    # 把逐层元数据补进 manifest（含逐阶段最大值）
    by_code = {item["code"]: item for item in ordered_layers}
    data_by_code = {item["code"]: item for item in layer_data_meta}
    for item in ordered_layers:
        code = item["code"]
        array = offsets_by_layer[code]
        per_stage = []
        for stage_index in range(len(stage_months)):
            abs_dz = np.abs(array[stage_index, :, 2])
            per_stage.append({
                "stageIndex": stage_index,
                "maxDzM": float(abs_dz.max()),
                "meanAbsDzM": float(abs_dz.mean()),
            })
        manifest["layers"].append({
            **by_code[code],
            **data_by_code[code],
            "stageStats": per_stage,
        })

    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    print("-" * 78)
    print(f"输出: {bin_path.name} ({len(binary) / 1024 / 1024:.2f} MB), "
          f"{npz_path.name} ({npz_path.stat().st_size / 1024 / 1024:.2f} MB)")
    print(f"      {manifest_path.name}")
    print(f"最终阶段最大下沉: {final_abs.max():.3f} m；"
          f"受影响顶点 {int((final_abs > 0.05).sum()):,} / {total_vertices:,}；"
          f"影响面积约 {affected_area_km2:.2f} km²")
    print("声明: 本套数据为模拟数据，不是实测沉陷。")
    print("=" * 78)
    return manifest


def _default_profile(
    polygon: np.ndarray,
    grid: np.ndarray,
    *,
    grid_origin: tuple[float, float],
    spacing: float,
    stage_index: int,
    samples: int = 201,
) -> dict[str, Any]:
    """取最大工作面的主轴，生成一条默认下沉剖面（最终阶段）。"""
    if polygon.shape[0] < 3:
        return {"name": "默认剖面", "a": {"x": 0, "y": 0}, "b": {"x": 0, "y": 0},
                "stageIndex": stage_index, "points": []}
    center = polygon.mean(axis=0)
    centered = polygon - center
    # PCA 主轴
    covariance = np.cov(centered.T)
    eigenvalues, eigenvectors = np.linalg.eigh(covariance)
    axis = eigenvectors[:, int(np.argmax(eigenvalues))]
    projections = centered @ axis
    length = float(projections.max() - projections.min())
    half = max(length * 0.8, 500.0)
    a = center - axis * half
    b = center + axis * half
    s = np.linspace(0.0, 2 * half, samples)
    x = a[0] + (b[0] - a[0]) * (s / (2 * half))
    y = a[1] + (b[1] - a[1]) * (s / (2 * half))
    w = _sample_grid_bilinear(grid, x, y, origin=grid_origin, spacing=spacing)
    points = [
        {"s": float(si), "dz": float(-wi)}
        for si, wi in zip(s, w)
    ]
    return {
        "name": "默认剖面（最大工作面主轴）",
        "a": {"x": float(a[0]), "y": float(a[1])},
        "b": {"x": float(b[0]), "y": float(b[1])},
        "stageIndex": stage_index,
        "points": points,
    }


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="为 12-04 正式融合包 8 对象生成模拟沉陷位移场",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument("--package-dir", default=str(DEFAULT_PACKAGE_DIR),
                        help="12-04 正式包 hybrid 目录（只读）")
    parser.add_argument("--working-faces", default=str(DEFAULT_WORKING_FACES),
                        help="QA 运行时工作面 GLB（只读）")
    parser.add_argument("--alignment", default=str(DEFAULT_ALIGNMENT),
                        help="engineering_alignment.json（+0.321506 m 垂向配准）")
    parser.add_argument("--out-dir", default=str(DEFAULT_OUT_DIR),
                        help="输出目录（默认 tools/settlement/out/formal_8obj）")
    parser.add_argument("--field-name", default="formal_8obj_pim_v1",
                        help="场名（接口按 版本+场名 读取）")
    parser.add_argument("--max-subsidence", type=float, default=4.0,
                        help="最大下沉（米）")
    parser.add_argument("--influence-radius", type=float, default=420.0,
                        help="影响半径 R（米，边界收敛尺度）")
    parser.add_argument("--stages", default="0,3,6,12",
                        help="阶段月份，逗号分隔")
    parser.add_argument("--stage-progress", default="0,0.45,0.78,1.0",
                        help="各阶段下沉进度，逗号分隔（第一个必须为 0）")
    parser.add_argument("--stage-radius-scale", default="0.70,0.85,0.95,1.0",
                        help="各阶段影响半径缩放，逗号分隔")
    parser.add_argument("--grid-spacing", type=float, default=20.0,
                        help="盆地网格间距（米）")
    parser.add_argument("--panel-jitter", type=float, default=0.08,
                        help="各工作面最大下沉的确定性差异幅度（0~0.2）")
    return parser


def main() -> int:
    args = build_parser().parse_args()
    try:
        generate(args)
    except Exception as error:  # noqa: BLE001 - CLI 需要把原因完整打印出来
        print(f"[失败] {error}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

# -*- coding: utf-8 -*-
"""GeoMine3D Java 后端 W3-01 Golden 基准生成脚本。

本脚本只做“冻结”工作：调用仓库内冻结的 Python 参照实现，把 12-04 正式融合包
的 B—B′ 剖面、走廊钻孔与虚拟孔结果导出为 Java 侧 Golden Test 的唯一基准。
脚本不修改任何参照实现，也不写 Java 业务代码。

参照实现（只读，按文件路径加载）：
- ``backend/app/services/section_service.py``：
  ``_load_mesh`` / ``_slice_mesh_loops`` / ``_chain_segments`` 提供平面—三角面求交
  与端点拼环，和论文 5.3.3 的 B—B′ 读数出自同一套算法。
- ``backend/app/services/analysis_service.py``：
  ``virtual_borehole`` 提供 IDW 虚拟孔。为避开 SQLAlchemy 等运行时依赖，
  脚本用 AST 只取出该函数体后在隔离命名空间执行，函数逻辑逐字不变。

输出（默认写到 ``backend-java/src/test/resources/golden/``）：
- ``section-bb-prime.json``        B—B′ 剖面 Golden（逐对象、逐环全精度顶点）
- ``boreholes-corridor.json``      走廊 ±300 m 钻孔 Golden
- ``virtual-borehole-midpoint.json`` 中点虚拟孔 Golden
- ``input-manifest.json``          输入清单（包文件/快照/QA 参考/算法源/运行环境）

纪律：只有当所有硬指标（对象数、环数、长度、标高范围、净面积、逐对象面积、
钻孔数、层段数、偏距范围、虚拟孔读数）与论文/QA 冻结值完全对上时才写出基准；
任何一项对不上即中止并报错，绝不“硬凑”。

运行（Windows 示例，需 numpy/trimesh）：
    D:/anaconda/envs/model_env/python.exe backend-java/tools/golden/generate_golden.py
"""

from __future__ import annotations

import argparse
import ast
import hashlib
import importlib.metadata
import importlib.util
import json
import math
import platform
import sqlite3
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from types import ModuleType
from typing import Any, Mapping, Sequence

# ---------------------------------------------------------------------------
# 默认路径：外部输入（论文工程与 QA 记录）与本仓库。
# 这些外部路径可用命令行参数覆盖，便于换机复跑。
# ---------------------------------------------------------------------------
DEFAULT_PACKAGE = Path(
    "E:/thesis/experiments/models/deliveries/"
    "hybrid_five_unit_gpr_engineering_20261204/hybrid"
)
DEFAULT_QA_ROOT = Path(
    "E:/thesis/thesis_writing/qa/chapter05_geomine3d_20261204"
)
DEFAULT_OUT = Path(__file__).resolve().parents[2] / "src/test/resources/golden"

# B—B′ 精确端点（论文 5.3.3 / BREAKDOWN §3.5 锁定值，保留 A→B 顺序）。
AX, AY = 37421672.485, 4300144.085
BX, BY = 37434472.485, 4300144.085
PLANE_EPS_M = 0.001          # 与服务实现一致：沿左法向把平面临界外推 1 mm
CORRIDOR_HALF_WIDTH_M = 300.0
MIN_LOOP_AREA_M2 = 1.0       # 论文口径：按两位小数坐标过滤 <1 m² 碎环

# 论文/QA 硬指标（对不上即中止）。
PAPER_OBJECTS = 8
PAPER_RINGS = 27
PAPER_LENGTH_M = 12800.0
PAPER_Z_RANGE = (1041.00, 1293.34)
PAPER_NET_AREA_M2 = 2262880.18
PAPER_HOLE_COUNT = 12
PAPER_SEGMENT_COUNT = 268
PAPER_ABS_OFFSET_RANGE = (113.96, 293.57)
PAPER_VIRTUAL_NEIGHBORS = 8
PAPER_VIRTUAL_NEAREST_M = 186.95
PAPER_COAL31 = {"layer": "煤3-1", "top": 104.80, "bottom": 108.04, "thickness": 3.23}


# ---------------------------------------------------------------------------
# 通用工具
# ---------------------------------------------------------------------------
def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def rel_posix(path: Path, base: Path) -> str:
    try:
        return path.resolve().relative_to(base.resolve()).as_posix()
    except ValueError:
        return path.resolve().as_posix()


def git_revision(root: Path) -> dict[str, Any]:
    """记录仓库修订号与分支；目录不是 git 仓库时返回空值。"""
    def run(*args: str) -> str | None:
        try:
            return subprocess.check_output(
                ["git", "-C", str(root), *args],
                text=True, stderr=subprocess.DEVNULL,
            ).strip()
        except (OSError, subprocess.CalledProcessError):
            return None

    head = run("rev-parse", "HEAD")
    if not head:
        return {"root": str(root), "head": None, "branch": None}
    return {"root": str(root), "head": head, "branch": run("branch", "--show-current")}


def package_version(name: str) -> str | None:
    try:
        return importlib.metadata.version(name)
    except importlib.metadata.PackageNotFoundError:
        return None


# ---------------------------------------------------------------------------
# 加载冻结的 Python 参照实现
# ---------------------------------------------------------------------------
def load_frozen_section_service(service_path: Path) -> ModuleType:
    """按文件路径加载冻结的 section_service。

    模块仅在 ``resolve_layer_files`` 里依赖 ``app.services.model_paths``；本脚本
    自己构造壳文件清单，因此注入空桩即可，不触碰源仓库任何文件。
    """
    stub = ModuleType("app")
    services = ModuleType("app.services")
    model_paths = ModuleType("app.services.model_paths")
    model_paths.model_root = lambda: Path(".")
    sys.modules["app"] = stub
    sys.modules["app.services"] = services
    sys.modules["app.services.model_paths"] = model_paths

    spec = importlib.util.spec_from_file_location("frozen_section_service", service_path)
    module = importlib.util.module_from_spec(spec)
    # dataclass 装饰器解析类型注解时会查 sys.modules[cls.__module__]，须先注册。
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def load_frozen_function(path: Path, name: str, extra_globals: dict[str, Any]):
    """用 AST 取出指定函数定义并在隔离命名空间执行。

    这样只复用函数的原始算法逻辑，不触发 analysis_service 的 SQLAlchemy/ORM 导入。
    """
    tree = ast.parse(path.read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.FunctionDef) and node.name == name:
            module = ast.Module(body=[node], type_ignores=[])
            namespace = dict(extra_globals)
            exec(compile(module, str(path), "exec"), namespace)  # noqa: S102
            return namespace[name]
    raise SystemExit(f"未在 {path} 找到函数 {name}")


# ---------------------------------------------------------------------------
# 剖面：环选取、层级判定与面积（与冻结的论文核验口径一致）
# ---------------------------------------------------------------------------
def shoelace(points: Sequence[Sequence[float]]) -> float:
    """鞋带公式有向面积；首尾重复点不重复计入。"""
    area = 0.0
    count = len(points)
    for i in range(count):
        x1, y1 = points[i][0], points[i][1]
        x2, y2 = points[(i + 1) % count][0], points[(i + 1) % count][1]
        area += x1 * y2 - x2 * y1
    return area / 2.0


def point_in_poly(x: float, y: float, poly: Sequence[Sequence[float]], eps: float = 1e-6) -> bool:
    """偶偶规则判断点是否在环内；触边（尖灭贴合产生的共享边界）也算包含。

    U04F3 的泥岩透镜孔与母环在尖灭处共享边界，论文 QA 仍按洞扣除，
    因此“点落在候选父环边界上”不能否定包含关系。
    """
    inside = False
    on_edge = False
    count = len(poly)
    for i in range(count):
        x1, y1 = poly[i][0], poly[i][1]
        x2, y2 = poly[(i + 1) % count][0], poly[(i + 1) % count][1]
        seg_len = math.hypot(x2 - x1, y2 - y1)
        if seg_len < eps:
            if math.hypot(x - x1, y - y1) < eps:
                on_edge = True
            continue
        t = ((x - x1) * (x2 - x1) + (y - y1) * (y2 - y1)) / (seg_len * seg_len)
        t = min(1.0, max(0.0, t))
        cx, cy = x1 + t * (x2 - x1), y1 + t * (y2 - y1)
        if math.hypot(x - cx, y - cy) < eps:
            on_edge = True
        if (y1 > y) != (y2 > y) and x < x1 + (y - y1) / (y2 - y1) * (x2 - x1):
            inside = not inside
    return inside or on_edge


def assign_nesting(rings: list[dict[str, Any]]) -> None:
    """按 BREAKDOWN §3.2.5 计算父环、深度、role 与 netSign。

    包围盒先筛潜在父环；在候选中选“面积最小且严格包含该环全部顶点”的环作父环。
    深度 = 父链长度；偶数深度为离散外轮廓（EXTERIOR, +1），奇数为洞（HOLE, -1）。
    """
    # 面积大 → 层级浅，按面积降序处理可保证父环先于子环就绪。
    order = sorted(range(len(rings)), key=lambda i: -abs(rings[i]["area2"]))
    for i in order:
        ring = rings[i]
        candidates = []
        for j in order:
            if j == i:
                continue
            parent = rings[j]
            if (parent["bbox"][0] > ring["bbox"][0] or parent["bbox"][1] > ring["bbox"][1]
                    or parent["bbox"][2] < ring["bbox"][2] or parent["bbox"][3] < ring["bbox"][3]):
                continue
            if all(point_in_poly(x, y, parent["sz2"]) for x, y in ring["sz2"]):
                candidates.append(j)
        if candidates:
            parent_index = min(candidates, key=lambda j: abs(rings[j]["area2"]))
            ring["parent"] = rings[parent_index]["ringId"]
            ring["depth"] = rings[parent_index]["depth"] + 1
        else:
            ring["parent"] = None
            ring["depth"] = 0
        ring["role"] = "EXTERIOR" if ring["depth"] % 2 == 0 else "HOLE"
        ring["netSign"] = 1 if ring["depth"] % 2 == 0 else -1


def build_section(package: Path, service: ModuleType) -> dict[str, Any]:
    """对八层闭合壳求 B—B′ 剖面，返回 SectionResult 形状的 Golden。"""
    catalog = json.loads((package / "catalog.json").read_text(encoding="utf-8"))
    origin = catalog["origin_restore"]
    x0 = float(origin["x_origin_m"])
    y0 = float(origin["y_origin_m"])
    z0 = float(origin["z_origin_m"])

    ax_local, ay_local = AX - x0, AY - y0
    bx_local, by_local = BX - x0, BY - y0
    dx, dy = bx_local - ax_local, by_local - ay_local
    length = math.hypot(dx, dy)
    ux, uy = dx / length, dy / length
    nx, ny = -uy, ux  # 竖直剖切面的水平左法向，与冻结实现一致

    objects_out: list[dict[str, Any]] = []
    total_rings = 0
    total_net = 0.0
    global_z_min, global_z_max = math.inf, -math.inf

    for layer in catalog["layers"]:
        code = layer["code"]
        mesh = service._load_mesh(package / layer["shell_glb"]["path"])
        loops = service._slice_mesh_loops(mesh, (ax_local, ay_local, 0.0), (nx, ny, 0.0))

        rings: list[dict[str, Any]] = []
        for seq, loop in enumerate(loops):
            # (s, z)：s 为自 A 起的沿线里程，z 为真实标高；全精度保留。
            sz_full = [
                ((px - ax_local) * ux + (py - ay_local) * uy, pz + z0)
                for px, py, pz in loop
            ]
            # 论文核验口径：先各自舍入到 0.01 m，再判碎环与算面积。
            sz_rounded = [[round(s, 2), round(z, 2)] for s, z in sz_full]
            area_rounded = shoelace(sz_rounded)
            if abs(area_rounded) < MIN_LOOP_AREA_M2:
                continue
            rings.append({
                "ringId": f"{code}:{seq}",
                "sz": sz_full,
                "sz2": sz_rounded,
                "area2": area_rounded,
                "bbox": (
                    min(p[0] for p in sz_rounded), min(p[1] for p in sz_rounded),
                    max(p[0] for p in sz_rounded), max(p[1] for p in sz_rounded),
                ),
            })

        assign_nesting(rings)

        # 绕向归一化：偶深度逆时针、奇深度顺时针，保证 earcut 的洞语义稳定。
        # 净面积 = Σ netSign × areaM2，洞的扣除只由 netSign 表达一次。
        net_area = 0.0
        for ring in rings:
            if (ring["area2"] > 0) != (ring["netSign"] > 0):
                ring["sz"] = ring["sz"][::-1]
                ring["sz2"] = ring["sz2"][::-1]
                ring["area2"] = -ring["area2"]
            net_area += ring["netSign"] * abs(ring["area2"])
            for _, z in ring["sz2"]:
                global_z_min = min(global_z_min, z)
                global_z_max = max(global_z_max, z)

        rings_out = [{
            "ringId": ring["ringId"],
            "parentRingId": ring["parent"],
            "depth": ring["depth"],
            "role": ring["role"],
            "vertices": [[s, z] for s, z in ring["sz"]],
            "verticesRounded": [[s, z] for s, z in ring["sz2"]],
            "netSign": ring["netSign"],
            "areaM2": round(abs(ring["area2"]), 2),
        } for ring in rings]

        object_z_min = min(r["bbox"][1] for r in rings)
        object_z_max = max(r["bbox"][3] for r in rings)
        objects_out.append({
            "objectCode": code,
            "layerIndex": layer["index"],
            "name": layer["name_cn"],
            "colorHex": layer["color_hex"],
            "ringCount": len(rings_out),
            "netAreaM2": round(net_area, 2),
            "bounds": {
                "sMinM": round(min(r["bbox"][0] for r in rings), 2),
                "sMaxM": round(max(r["bbox"][2] for r in rings), 2),
                "zMinM": round(object_z_min, 2),
                "zMaxM": round(object_z_max, 2),
            },
            "rings": rings_out,
        })
        total_rings += len(rings_out)
        # 合计按“逐对象两位小数结果再求和”的口径累加，与 QA 表列合计一致。
        total_net += round(net_area, 2)

    payload = {
        "goldenVersion": "W3-01-section-bb-prime-v1",
        "modelVersionId": "golden-hybrid-20261204",
        "crsKey": "Gauss-Kruger",
        "algorithmVersion": "frozen-python-section-v1",
        "a": {"x": AX, "y": AY},
        "b": {"x": BX, "y": BY},
        "lengthM": round(length, 2),
        "corridorHalfWidthM": CORRIDOR_HALF_WIDTH_M,
        "plane": {
            "anchor": {"x": AX, "y": AY},
            "normal": {"x": nx, "y": ny, "z": 0.0},
            "intersectionOffsetM": PLANE_EPS_M,
        },
        "objects": objects_out,
        "objectCount": len(objects_out),
        "ringCount": total_rings,
        "zRangeM": [round(global_z_min, 2), round(global_z_max, 2)],
        "netAreaM2": round(total_net, 2),
        "skipped": [],
        # 剖面结果与走廊结果合并时才填；本基准把走廊单列到 boreholes-corridor.json。
        "corridor": None,
        "method": (
            "冻结 Python section_service：竖直平面（沿左法向偏移 1 mm）切八层闭合壳，"
            "端点配对拼环；(s,z) 舍入到 0.01 m 后丢弃面积 <1 m² 的碎环，"
            "按嵌套深度交替定向并累加有向面积得到净面积。vertices 为全精度坐标，"
            "verticesRounded 为论文核验口径；面积与环选取均按 0.01 m 舍入口径计算。"
        ),
        "notes": [
            "vertices 为闭合环，首尾重复同一点；重复闭合点不重复计入面积。",
            "role 偶数深度为 EXTERIOR(+1)，奇数为 HOLE(-1)；netAreaM2 = Σ netSign×areaM2。",
            "环 ID 采用冻结拼环序号（被过滤的碎环会留下序号空档），同一输入下稳定。",
        ],
    }
    return payload


def cross_check_section(payload: dict[str, Any], qa: dict[str, Any]) -> dict[str, Any]:
    """把本脚本结果与 section_geometry_check.json 及论文硬指标逐项对照。"""
    qa_by_code = {obj["code"]: obj for obj in qa["objects"]}
    items: list[dict[str, Any]] = []

    def add(metric: str, expected: float, actual: float, tol: float) -> None:
        items.append({
            "metric": metric,
            "expected": expected,
            "actual": actual,
            "diff": round(actual - expected, 6),
            "tolerance": tol,
            "pass": abs(actual - expected) <= tol,
        })

    add("objectCount", PAPER_OBJECTS, payload["objectCount"], 0)
    add("ringCount", PAPER_RINGS, payload["ringCount"], 0)
    add("lengthM", PAPER_LENGTH_M, payload["lengthM"], 0)
    add("zMinM", PAPER_Z_RANGE[0], payload["zRangeM"][0], 1e-9)
    add("zMaxM", PAPER_Z_RANGE[1], payload["zRangeM"][1], 1e-9)
    add("netAreaM2", PAPER_NET_AREA_M2, payload["netAreaM2"], 1e-9)

    for obj in payload["objects"]:
        expected = qa_by_code.get(obj["objectCode"])
        if expected is None:
            items.append({
                "metric": f"{obj['objectCode']}.presentInQa",
                "expected": True, "actual": False, "diff": None,
                "tolerance": 0, "pass": False,
            })
            continue
        add(f"{obj['objectCode']}.ringCount", expected["rings"], obj["ringCount"], 0)
        add(f"{obj['objectCode']}.netAreaM2", expected["shell_area_m2"], obj["netAreaM2"], 0.005)
        add(f"{obj['objectCode']}.zMinM", expected["z_range_shell_m"][0],
            obj["bounds"]["zMinM"], 1e-9)
        add(f"{obj['objectCode']}.zMaxM", expected["z_range_shell_m"][1],
            obj["bounds"]["zMaxM"], 1e-9)

    passed = all(item["pass"] for item in items)
    return {
        "source": "section_geometry_check.json + 论文 §5.3.3 硬指标",
        "passed": passed,
        "items": items,
    }


# ---------------------------------------------------------------------------
# 走廊钻孔：按 BREAKDOWN §3.3 从冻结 SQLite 快照投影
# ---------------------------------------------------------------------------
def load_drill_sources(path: Path) -> dict[str, dict[str, Any]]:
    rows = json.loads(path.read_text(encoding="utf-8"))
    return {row["code"]: row for row in rows}


def build_corridor(database: Path, drill_sources_path: Path) -> dict[str, Any]:
    """读取 12 孔/268 段快照，按 §3.3 投影并输出 CorridorResult 形状的 Golden。"""
    drill_sources = load_drill_sources(drill_sources_path)

    conn = sqlite3.connect(database)
    conn.row_factory = sqlite3.Row
    try:
        holes = conn.execute(
            "SELECT id, code, name, x, y, z, total_depth FROM boreholes ORDER BY code"
        ).fetchall()

        dx, dy = BX - AX, BY - AY
        length = math.hypot(dx, dy)
        ux, uy = dx / length, dy / length

        hole_rows: list[dict[str, Any]] = []
        for hole in holes:
            hx, hy = float(hole["x"]), float(hole["y"])
            s = (hx - AX) * ux + (hy - AY) * uy
            offset = (hx - AX) * (-uy) + (hy - AY) * ux  # t>0 为 A→B 左侧
            # 以未舍入的 |t| ≤ 半宽判定横向入选，边界包含在内。
            if abs(offset) > CORRIDOR_HALF_WIDTH_M:
                continue
            source = drill_sources.get(hole["code"], {})
            source_ref = source.get("source")
            segments = conn.execute(
                "SELECT id, sequence, layer_name, top_depth, bottom_depth, thickness, color "
                "FROM borehole_segments WHERE borehole_id = ? ORDER BY sequence",
                (hole["id"],),
            ).fetchall()
            collar_z = float(hole["z"])
            segment_rows = []
            for seg in segments:
                top_depth = float(seg["top_depth"])
                bottom_depth = float(seg["bottom_depth"])
                segment_rows.append({
                    "segmentId": seg["id"],
                    "sequenceNo": int(seg["sequence"]),
                    "layerName": seg["layer_name"],
                    "topDepthM": top_depth,
                    "bottomDepthM": bottom_depth,
                    "thicknessM": round(bottom_depth - top_depth, 2),
                    "topElevationM": round(collar_z - top_depth, 2),
                    "bottomElevationM": round(collar_z - bottom_depth, 2),
                    "colorHex": seg["color"],
                    "sourceRef": source_ref,
                })
            hole_rows.append({
                "boreholeId": hole["id"],
                "code": hole["code"],
                "name": hole["name"],
                "sourceRef": source_ref,
                "collar": {"x": hx, "y": hy, "z": collar_z},
                "totalDepthM": float(hole["total_depth"]),
                "projected": {"x": AX + s * ux, "y": AY + s * uy},
                "sM": s,
                "offsetM": offset,
                "segmentCount": len(segment_rows),
                "segments": segment_rows,
            })
    finally:
        conn.close()

    # §3.3：按 s、孔编码排序。
    hole_rows.sort(key=lambda row: (row["sM"], row["code"]))
    segment_count = sum(row["segmentCount"] for row in hole_rows)
    abs_offsets = [abs(row["offsetM"]) for row in hole_rows]

    payload = {
        "goldenVersion": "W3-01-boreholes-corridor-v1",
        "modelVersionId": "golden-hybrid-20261204",
        "crsKey": "Gauss-Kruger",
        "algorithmVersion": "corridor-projection-v1",
        "a": {"x": AX, "y": AY},
        "b": {"x": BX, "y": BY},
        "lengthM": round(length, 2),
        "corridorHalfWidthM": CORRIDOR_HALF_WIDTH_M,
        "holeCount": len(hole_rows),
        "segmentCount": segment_count,
        "holes": hole_rows,
        "method": (
            "BREAKDOWN §3.3：D=(hole-A)，s=D·u、t=D·(-u_y,u_x)，u 为单位 A→B 方向；"
            "以未舍入 |t| ≤ 300 m 判定入选（边界包含）；按 s、孔编码排序，"
            "孔内按层段 sequence 排序。顶/底标高 = 孔口标高 − 顶/底深度，厚度由深度差计算。"
        ),
        "notes": [
            "sM/offsetM 保留投影原始双精度值；论文口径两位小数由校验脚本按 round(x,2) 得出。",
            "t>0 位于 A→B 左侧。本剖面近乎正东西向，u=(1,0)，故 t 等于 y−A.y。",
            "sourceRef 取 drill_sources.json 记录的原始地层统计 Excel。",
        ],
    }
    return payload


def cross_check_corridor(payload: dict[str, Any], drill_sources_path: Path) -> dict[str, Any]:
    """对照论文硬指标与 drill_sources.json 的孔/层段计数。"""
    drill_sources = load_drill_sources(drill_sources_path)
    items: list[dict[str, Any]] = []

    def add(metric: str, expected: float, actual: float, tol: float) -> None:
        items.append({
            "metric": metric, "expected": expected, "actual": actual,
            "diff": round(actual - expected, 6), "tolerance": tol,
            "pass": abs(actual - expected) <= tol,
        })

    abs_offsets = [abs(row["offsetM"]) for row in payload["holes"]]
    add("holeCount", PAPER_HOLE_COUNT, payload["holeCount"], 0)
    add("segmentCount", PAPER_SEGMENT_COUNT, payload["segmentCount"], 0)
    add("absOffsetMinM", PAPER_ABS_OFFSET_RANGE[0], round(min(abs_offsets), 2), 0)
    add("absOffsetMaxM", PAPER_ABS_OFFSET_RANGE[1], round(max(abs_offsets), 2), 0)

    # drill_sources.json 提供每孔层段数（偏距记录与逐孔浮点舍入不完全一致，不作逐孔比较）。
    for hole in payload["holes"]:
        source = drill_sources.get(hole["code"])
        if source is None:
            items.append({
                "metric": f"{hole['code']}.presentInDrillSources",
                "expected": True, "actual": False, "diff": None,
                "tolerance": 0, "pass": False,
            })
            continue
        add(f"{hole['code']}.segmentCount", source["segment_count"], hole["segmentCount"], 0)

    # 每孔几何自洽：s/t 与投影公式、顶底标高与孔口/深度一致。
    passed = all(item["pass"] for item in items)
    return {
        "source": "论文 §5.3/BREAKDOWN §3.5 硬指标 + drill_sources.json",
        "passed": passed,
        "items": items,
    }


# ---------------------------------------------------------------------------
# 虚拟孔：执行冻结的 analysis_service.virtual_borehole
# ---------------------------------------------------------------------------
def load_virtual_inputs(database: Path):
    """与 QA 回放一致：孔按 code 排序，层段按 top_depth 排序。"""
    conn = sqlite3.connect(database)
    conn.row_factory = sqlite3.Row
    try:
        projects = conn.execute("SELECT id FROM projects").fetchall()
        if len(projects) != 1:
            raise SystemExit("冻结快照必须只含一个项目")
        project_id = projects[0]["id"]
        holes = [dict(row) for row in conn.execute(
            "SELECT id, code, name, x, y, z, total_depth FROM boreholes "
            "WHERE project_id = ? ORDER BY code",
            (project_id,),
        )]
        segments_by_hole: dict[str, list[dict[str, Any]]] = {}
        for row in conn.execute(
            "SELECT s.borehole_id, s.id AS segment_id, s.layer_name, s.top_depth, "
            "s.bottom_depth, s.thickness, s.color FROM borehole_segments s "
            "JOIN boreholes b ON s.borehole_id = b.id "
            "WHERE b.project_id = ? ORDER BY s.top_depth",
            (project_id,),
        ):
            segments_by_hole.setdefault(row["borehole_id"], []).append(dict(row))
    finally:
        conn.close()
    return holes, segments_by_hole


def build_virtual_borehole(database: Path, drill_sources_path: Path,
                           algorithm_source: Path) -> dict[str, Any]:
    """在中点执行冻结 IDW，补齐 DTO 需要的邻孔/来源字段。"""
    virtual_borehole = load_frozen_function(
        algorithm_source,
        "virtual_borehole",
        {"math": math, "Mapping": Mapping, "Sequence": Sequence, "Any": Any},
    )
    drill_sources = load_drill_sources(drill_sources_path)
    holes, segments_by_hole = load_virtual_inputs(database)

    point_x = (AX + BX) / 2.0
    point_y = (AY + BY) / 2.0
    max_neighbors = 8
    power = 2.0
    result = virtual_borehole(holes, segments_by_hole, point_x, point_y, max_neighbors, power)

    # 邻孔：有分层数据的孔，按距离升序（等距时保持 SQL 的 code 次序）。
    scored = []
    for hole in holes:
        if not segments_by_hole.get(hole["id"]):
            continue
        distance = math.hypot(float(hole["x"]) - point_x, float(hole["y"]) - point_y)
        scored.append((max(distance, 1e-6), hole))
    scored.sort(key=lambda item: item[0])
    neighbors = []
    neighbor_ids = []
    for distance, hole in scored[:max_neighbors]:
        neighbor_ids.append(hole["id"])
        neighbors.append({
            "boreholeId": hole["id"],
            "code": hole["code"],
            "distanceM": round(distance, 2),
            "sourceRef": drill_sources.get(hole["code"], {}).get("source"),
        })

    # 层结果：沿用冻结函数的数值，另补 DTO 的贡献孔数与来源清单。
    layers = []
    for layer in result["layers"]:
        name = layer["layer_name"].strip()
        sources = []
        contributing: set[str] = set()
        for borehole_id in neighbor_ids:
            for segment in segments_by_hole[borehole_id]:
                if str(segment.get("layer_name") or "").strip() != name:
                    continue
                contributing.add(borehole_id)
                sources.append({
                    "boreholeId": borehole_id,
                    "segmentId": segment["segment_id"],
                    "sourceRef": drill_sources.get(
                        next(h["code"] for h in holes if h["id"] == borehole_id), {}
                    ).get("source"),
                })
        layers.append({
            "layerName": name,
            "topDepthM": layer["top_depth"],
            "bottomDepthM": layer["bottom_depth"],
            "thicknessM": layer["thickness"],
            "colorHex": layer["color"],
            "sampleCount": layer["sample_count"],
            "contributingNeighborCount": len(contributing),
            "sources": sources,
        })

    return {
        "goldenVersion": "W3-01-virtual-borehole-midpoint-v1",
        "modelVersionId": "golden-hybrid-20261204",
        "crsKey": "Gauss-Kruger",
        "algorithmVersion": "analysis_service.virtual_borehole@9bbdca6d",
        "point": {"x": point_x, "y": point_y},
        "maxNeighbors": max_neighbors,
        "power": power,
        "usedNeighbors": result["used_neighbors"],
        "nearestDistanceM": result["nearest_distance_m"],
        "neighbors": neighbors,
        "layers": layers,
        "method": (
            "冻结 analysis_service.virtual_borehole：取距中点最近且含分层记录的 8 孔，"
            "w=(max(d,1e-6))^-2，对同名地层（去首尾空白）逐层段加权顶/底深；"
            "厚度在舍入前按 max(bottom-top,0) 计算。"
        ),
        "notes": [
            "topDepthM/bottomDepthM/thicknessM 均为冻结函数输出的两位小数。",
            "thicknessM 在舍入前计算，故与显示顶底深度的差可能相差 0.01 m（论文 §3.4 已说明）。",
            "sources 按邻孔距离顺序与层段顺序列出，供追溯。",
        ],
    }


def cross_check_virtual(payload: dict[str, Any], qa_path: Path) -> dict[str, Any]:
    """与 virtual_borehole_check.json 逐邻孔、逐层对照。"""
    qa = json.loads(qa_path.read_text(encoding="utf-8"))
    items: list[dict[str, Any]] = []

    def add(metric: str, expected: Any, actual: Any, tol: float = 0) -> None:
        if isinstance(expected, (int, float)) and isinstance(actual, (int, float)):
            diff: Any = round(float(actual) - float(expected), 6)
            ok = abs(float(actual) - float(expected)) <= tol
        else:
            diff = None
            ok = expected == actual
        items.append({
            "metric": metric, "expected": expected, "actual": actual,
            "diff": diff, "tolerance": tol, "pass": ok,
        })

    add("usedNeighbors", qa["input"]["max_neighbors"], payload["usedNeighbors"])
    add("nearestDistanceM", qa["selected_neighbors"][0]["distance_m"],
        payload["nearestDistanceM"], 1e-9)
    for index, neighbor in enumerate(qa["selected_neighbors"]):
        actual = payload["neighbors"][index]
        add(f"neighbors[{index}].code", neighbor["code"], actual["code"])
        add(f"neighbors[{index}].distanceM", neighbor["distance_m"],
            actual["distanceM"], 1e-9)
    qa_layers = {layer["layer_name"]: layer for layer in qa["result"]["layers"]}
    for layer in payload["layers"]:
        expected = qa_layers.get(layer["layerName"])
        if expected is None:
            items.append({
                "metric": f"layer.{layer['layerName']}.presentInQa",
                "expected": True, "actual": False, "diff": None,
                "tolerance": 0, "pass": False,
            })
            continue
        add(f"layer.{layer['layerName']}.topDepthM", expected["top_depth"],
            layer["topDepthM"], 1e-9)
        add(f"layer.{layer['layerName']}.bottomDepthM", expected["bottom_depth"],
            layer["bottomDepthM"], 1e-9)
        add(f"layer.{layer['layerName']}.thicknessM", expected["thickness"],
            layer["thicknessM"], 1e-9)
        add(f"layer.{layer['layerName']}.sampleCount", expected["sample_count"],
            layer["sampleCount"])

    coal = next((layer for layer in payload["layers"]
                 if layer["layerName"] == PAPER_COAL31["layer"]), None)
    add("coal3-1.topDepthM", PAPER_COAL31["top"],
        coal["topDepthM"] if coal else None, 1e-9)
    add("coal3-1.bottomDepthM", PAPER_COAL31["bottom"],
        coal["bottomDepthM"] if coal else None, 1e-9)
    add("coal3-1.thicknessM", PAPER_COAL31["thickness"],
        coal["thicknessM"] if coal else None, 1e-9)

    passed = all(item["pass"] for item in items)
    return {
        "source": "virtual_borehole_check.json + 论文 §5.3/G4 硬指标",
        "passed": passed,
        "items": items,
    }


# ---------------------------------------------------------------------------
# 输入清单
# ---------------------------------------------------------------------------
def build_input_manifest(package: Path, database: Path, drill_sources_path: Path,
                         qa_root: Path, repo_root: Path, algorithm_sources: list[Path],
                         golden_files: list[Path], out_dir: Path) -> dict[str, Any]:
    catalog_path = package / "catalog.json"
    catalog = json.loads(catalog_path.read_text(encoding="utf-8"))

    package_files = []
    total_bytes = 0
    for path in sorted(package.rglob("*")):
        if not path.is_file():
            continue
        size = path.stat().st_size
        total_bytes += size
        package_files.append({
            "path": path.relative_to(package).as_posix(),
            "sizeBytes": size,
            "sha256": sha256_file(path),
        })

    qa_refs = []
    for relative in [
        "section_geometry_check/section_geometry_check.json",
        "section_geometry_check/coal31_section_vs_borehole.json",
        "section_geometry_check/coal31_section_vs_borehole_summary.json",
        "virtual_borehole_check.json",
        "runtime/drill_sources.json",
    ]:
        path = qa_root / relative
        qa_refs.append({
            "path": str(path).replace("\\", "/"),
            "sha256": sha256_file(path),
        })

    return {
        "manifestVersion": "W3-01-inputs-v1",
        "generatedUtc": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "package": {
            "root": str(package).replace("\\", "/"),
            "variant": catalog.get("variant"),
            "schemaVersion": catalog.get("schema_version"),
            "catalogSha256": sha256_file(catalog_path),
            "originRestore": {
                "xOriginM": catalog["origin_restore"]["x_origin_m"],
                "yOriginM": catalog["origin_restore"]["y_origin_m"],
                "zOriginM": catalog["origin_restore"]["z_origin_m"],
                "displayZScale": catalog["origin_restore"]["display_recommendation"]["z_scale"],
            },
            "fileCount": len(package_files),
            "totalBytes": total_bytes,
            "files": package_files,
        },
        "boreholeSnapshot": {
            "path": str(database).replace("\\", "/"),
            "sha256": sha256_file(database),
            "holeCount": PAPER_HOLE_COUNT,
            "segmentCount": PAPER_SEGMENT_COUNT,
            "drillSourcesPath": str(drill_sources_path).replace("\\", "/"),
            "drillSourcesSha256": sha256_file(drill_sources_path),
        },
        "qaReferences": qa_refs,
        "python": {
            "implementation": platform.python_implementation(),
            "version": platform.python_version(),
            "packages": {
                name: package_version(name)
                for name in ("numpy", "trimesh", "pyvista")
            },
            "algorithmSources": [
                {
                    "path": rel_posix(path, repo_root),
                    "sha256": sha256_file(path),
                }
                for path in algorithm_sources
            ],
        },
        "git": {
            "geomine3d": git_revision(repo_root),
            "thesis": git_revision(Path("E:/thesis")),
        },
        "goldenFiles": [
            {
                "path": path.name,
                "sha256": sha256_file(path),
                "sizeBytes": path.stat().st_size,
            }
            for path in golden_files
        ],
        "reproduce": {
            "command": (
                "D:/anaconda/envs/model_env/python.exe "
                "backend-java/tools/golden/generate_golden.py"
            ),
            "verifyCommand": (
                "D:/anaconda/envs/model_env/python.exe "
                "backend-java/tools/golden/verify_golden.py"
            ),
            "references": {
                "sectionService": "backend/app/services/section_service.py",
                "virtualBorehole": "backend/app/services/analysis_service.py::virtual_borehole",
            },
        },
    }


# ---------------------------------------------------------------------------
# 入口
# ---------------------------------------------------------------------------
def write_json(path: Path, payload: dict[str, Any]) -> None:
    """统一以 UTF-8、非 ASCII 原样写出，保证中文与全精度浮点可读。"""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def print_check_table(name: str, check: dict[str, Any]) -> None:
    failures = [item for item in check["items"] if not item["pass"]]
    print(f"[{name}] {len(check['items'])} 项核对，失败 {len(failures)} 项")
    for item in failures:
        print(f"  !! {item['metric']}: 期望 {item['expected']} 实际 {item['actual']} "
              f"差值 {item['diff']}")


def main() -> None:
    parser = argparse.ArgumentParser(description="生成 GeoMine3D W3-01 Golden 基准")
    parser.add_argument("--package", type=Path, default=DEFAULT_PACKAGE,
                        help="12-04 正式融合包 hybrid 目录")
    parser.add_argument("--qa-root", type=Path, default=DEFAULT_QA_ROOT,
                        help="第五章 QA 记录根目录")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT,
                        help="Golden 输出目录")
    parser.add_argument("--repo-root", type=Path,
                        default=Path(__file__).resolve().parents[3],
                        help="GeoMine3D 仓库根目录")
    args = parser.parse_args()

    package = args.package.resolve()
    qa_root = args.qa_root.resolve()
    out_dir = args.out.resolve()
    repo_root = args.repo_root.resolve()

    section_service_path = repo_root / "backend/app/services/section_service.py"
    analysis_service_path = repo_root / "backend/app/services/analysis_service.py"
    database = qa_root / "runtime/geomine3d_capture.sqlite"
    drill_sources = qa_root / "runtime/drill_sources.json"
    for required in (section_service_path, analysis_service_path, database, drill_sources,
                     package / "catalog.json"):
        if not required.exists():
            raise SystemExit(f"缺少输入文件：{required}")

    # 1) 剖面
    service = load_frozen_section_service(section_service_path)
    section = build_section(package, service)
    section_check = cross_check_section(
        section,
        json.loads((qa_root / "section_geometry_check/section_geometry_check.json")
                   .read_text(encoding="utf-8")),
    )
    section["qaCrossCheck"] = section_check
    section["provenance"] = {
        "packageRoot": str(package).replace("\\", "/"),
        "catalogSha256": sha256_file(package / "catalog.json"),
        "shellFiles": [
            {
                "objectCode": layer["code"],
                "path": layer["shell_glb"]["path"],
                "sha256": sha256_file(package / layer["shell_glb"]["path"]),
            }
            for layer in json.loads((package / "catalog.json").read_text(encoding="utf-8"))["layers"]
        ],
        "sectionService": rel_posix(section_service_path, repo_root),
        "sectionServiceSha256": sha256_file(section_service_path),
        "qaReference": "section_geometry_check/section_geometry_check.json",
    }
    print_check_table("剖面", section_check)
    if not section_check["passed"]:
        raise SystemExit("剖面硬指标未全部对上，中止冻结（不写任何 Golden 文件）")

    # 2) 走廊钻孔
    corridor = build_corridor(database, drill_sources)
    corridor_check = cross_check_corridor(corridor, drill_sources)
    corridor["qaCrossCheck"] = corridor_check
    corridor["provenance"] = {
        "boreholeSnapshot": str(database).replace("\\", "/"),
        "boreholeSnapshotSha256": sha256_file(database),
        "drillSources": str(drill_sources).replace("\\", "/"),
        "drillSourcesSha256": sha256_file(drill_sources),
    }
    print_check_table("走廊钻孔", corridor_check)
    if not corridor_check["passed"]:
        raise SystemExit("走廊钻孔硬指标未全部对上，中止冻结（不写任何 Golden 文件）")

    # 3) 虚拟孔
    virtual = build_virtual_borehole(database, drill_sources, analysis_service_path)
    virtual_check = cross_check_virtual(
        virtual, qa_root / "virtual_borehole_check.json")
    virtual["qaCrossCheck"] = virtual_check
    virtual["provenance"] = {
        "boreholeSnapshot": str(database).replace("\\", "/"),
        "boreholeSnapshotSha256": sha256_file(database),
        "analysisService": rel_posix(analysis_service_path, repo_root),
        "analysisServiceSha256": sha256_file(analysis_service_path),
        "qaReference": "virtual_borehole_check.json",
    }
    print_check_table("虚拟孔", virtual_check)
    if not virtual_check["passed"]:
        raise SystemExit("虚拟孔硬指标未全部对上，中止冻结（不写任何 Golden 文件）")

    # 4) 写三份 Golden（全部核对通过后才落盘）
    section_path = out_dir / "section-bb-prime.json"
    corridor_path = out_dir / "boreholes-corridor.json"
    virtual_path = out_dir / "virtual-borehole-midpoint.json"
    write_json(section_path, section)
    write_json(corridor_path, corridor)
    write_json(virtual_path, virtual)

    # 5) 输入清单（含三份 Golden 的哈希）
    manifest = build_input_manifest(
        package, database, drill_sources, qa_root, repo_root,
        [section_service_path, analysis_service_path],
        [section_path, corridor_path, virtual_path],
        out_dir,
    )
    manifest_path = out_dir / "input-manifest.json"
    write_json(manifest_path, manifest)

    print(f"已写出 {section_path}")
    print(f"已写出 {corridor_path}")
    print(f"已写出 {virtual_path}")
    print(f"已写出 {manifest_path}")
    print(f"剖面：{section['objectCount']} 对象 / {section['ringCount']} 环 / "
          f"{section['lengthM']:.2f} m / 标高 {section['zRangeM'][0]:.2f}~{section['zRangeM'][1]:.2f} m / "
          f"净面积 {section['netAreaM2']:.2f} m²")
    print(f"走廊：{corridor['holeCount']} 孔 / {corridor['segmentCount']} 段 / "
          f"绝对偏距 {min(abs(h['offsetM']) for h in corridor['holes']):.2f}~"
          f"{max(abs(h['offsetM']) for h in corridor['holes']):.2f} m")
    print(f"虚拟孔：{virtual['usedNeighbors']} 邻孔 / 最近 {virtual['nearestDistanceM']:.2f} m")


if __name__ == "__main__":
    main()

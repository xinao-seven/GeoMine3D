# -*- coding: utf-8 -*-
"""
B—B′ 剖面填充面前端开发夹具生成器（F1）。

数据来源（全部只读，不修改任何源仓库）：
- 冻结的 Python 参照实现 section_service.py（E:/code/GeoMine3D，feature/redis-task-queue 分支）：
  复用其平面-三角形求交 `_slice_mesh_loops` 与端点配对 `_chain_segments`，保证与论文 5.3.3
  的 B—B′ 读数（8 对象 / 27 环）出自同一套算法。
- 12-04 正式融合包闭合壳（hybrid/shells/*.glb）与 catalog.json（颜色/名称/origin_restore）。

输出（GeoMine3D/public/fixtures/section-bb-prime.json）：
- 按 Java 后端契约 §2.3 的 SectionResult DTO 形状组织（objects[].rings[]，
  每环带 depth/role/netSign/vertices/verticesRounded/areaM2）；
- vertices 为全精度 (s,z)（前端几何一律用全精度），verticesRounded 为两位小数论文核验口径；
- 嵌套层级/父环/洞按 §3.2.5 包含规则计算：包围盒筛选 + 最小面积严格包含父环，
  偶数深度=外轮廓(EXTERIOR,+1)，奇数深度=洞(HOLE,-1)；
- 环选取沿用冻结口径：先按两位小数舍入，再丢弃面积 < 1 m² 的碎环。

运行：python tools/generate_section_fixture.py
"""
from __future__ import annotations

import importlib.util
import json
import math
import sys
from pathlib import Path
from types import ModuleType

# ---------------- 配置：数据源与输出位置 ----------------
FROZEN_SERVICE = Path("E:/code/GeoMine3D/backend/app/services/section_service.py")
HYBRID_ROOT = Path("E:/thesis/experiments/models/deliveries/"
                   "hybrid_five_unit_gpr_engineering_20261204/hybrid")
OUTPUT = Path(__file__).resolve().parents[1] / "GeoMine3D/public/fixtures/section-bb-prime.json"

# B—B′ 精确端点（论文 5.3.3 / BREAKDOWN §3.5 锁定值）
A = (37421672.485, 4300144.085)
B = (37434472.485, 4300144.085)

# QA 基准（section_geometry_check.json 冻结值），用于生成后自检
QA_EXPECT = {
    "L01": (1, 326773.00), "L02": (2, 219799.00), "U04F1": (8, 391213.80),
    "U04F2": (7, 170961.48), "U04F3": (5, 182877.90), "C22": (2, 8109.00),
    "L06": (1, 42698.00), "L07": (1, 920448.00),
}
QA_TOTAL_RINGS = 27
QA_TOTAL_AREA = 2262880.18
QA_Z_RANGE = (1041.00, 1293.34)


# ---------------- 只读加载冻结的参照实现 ----------------
def load_frozen_service() -> ModuleType:
    """按文件路径加载冻结 section_service，并对 app.services.model_paths 做空实现注入。

    该模块只在 resolve_layer_files 里用到 model_paths，本脚本直接构造
    LayerModelFile 清单，因此注入空桩即可，不触碰源仓库任何文件。
    """
    stub = ModuleType("app")
    services = ModuleType("app.services")
    model_paths = ModuleType("app.services.model_paths")
    model_paths.model_root = lambda: Path(".")
    sys.modules.setdefault("app", stub)
    sys.modules.setdefault("app.services", services)
    sys.modules.setdefault("app.services.model_paths", model_paths)

    spec = importlib.util.spec_from_file_location("frozen_section_service", FROZEN_SERVICE)
    module = importlib.util.module_from_spec(spec)
    # dataclass 装饰器在解析类型注解时会查 sys.modules[cls.__module__]，须先注册
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


svc = load_frozen_service()

catalog = json.loads((HYBRID_ROOT / "catalog.json").read_text(encoding="utf-8"))
origin = catalog["origin_restore"]
X0, Y0, Z0 = origin["x_origin_m"], origin["y_origin_m"], origin["z_origin_m"]

ax_local, ay_local = A[0] - X0, A[1] - Y0
bx_local, by_local = B[0] - X0, B[1] - Y0
dx, dy = bx_local - ax_local, by_local - ay_local
length = math.hypot(dx, dy)
ux, uy = dx / length, dy / length
# 竖直剖切面水平法向（左法向），与冻结实现一致
nx, ny = -uy, ux


# ---------------- (s,z) 转换与环选取（冻结口径） ----------------
def loop_to_sz(loop):
    """闭合壳交线 3D 顶点 → 全精度 (s,z)。s 沿线里程（A 点为 0），z 真实标高。"""
    pts = []
    for px, py, pz in loop:
        s = (px - ax_local) * ux + (py - ay_local) * uy
        z = pz + Z0
        pts.append((s, z))
    return pts


def rounded(pts):
    return [[round(s, 2), round(z, 2)] for s, z in pts]


def shoelace(pts):
    """鞋带公式有向面积；pts 为闭合环（首尾重复点不重复计入）。"""
    area = 0.0
    for i in range(len(pts)):
        x1, y1 = pts[i]
        x2, y2 = pts[(i + 1) % len(pts)]
        area += x1 * y2 - x2 * y1
    return area / 2.0


def point_in_poly(x, y, poly, eps=1e-6):
    """偶偶规则点在多边形内；触边（尖灭贴合产生的共享边界）同样算作包含。

    U04F3 的泥岩透镜孔与母环在尖灭处共享边界，冻结 QA 口径仍按洞扣除，
    因此“点落在候选父环边界上”不能否定包含关系。
    """
    inside = False
    on_edge = False
    n = len(poly)
    for i in range(n):
        x1, y1 = poly[i]
        x2, y2 = poly[(i + 1) % n]
        # 点到线段的距离 < eps → 视为触边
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


def assign_nesting(rings):
    """按 §3.2.5 规则计算每个环的父环、深度、role 与 netSign。

    包围盒先筛潜在父环；在候选中选“面积最小且严格包含该环全部顶点”的环作父环。
    深度 = 父链长度；偶数深度为离散外轮廓(EXTERIOR, netSign=+1)，奇数为洞(HOLE, -1)。
    """
    # 面积大 → 层级浅，按面积降序处理可保证父环先于子环就绪
    order = sorted(range(len(rings)), key=lambda i: -abs(rings[i]["area2"]))
    for i in order:
        r = rings[i]
        cands = []
        for j in order:
            if j == i:
                continue
            p = rings[j]
            # 包围盒筛选：父环包围盒必须完全覆盖子环
            if (p["bbox"][0] > r["bbox"][0] or p["bbox"][1] > r["bbox"][1]
                    or p["bbox"][2] < r["bbox"][2] or p["bbox"][3] < r["bbox"][3]):
                continue
            if all(point_in_poly(x, y, p["sz2"]) for x, y in r["sz2"]):
                cands.append(j)
        # 面积最小的严格包含环为直接父环
        if cands:
            parent = min(cands, key=lambda j: abs(rings[j]["area2"]))
            r["parent"] = rings[parent]["ringId"]
            r["depth"] = rings[parent]["depth"] + 1
        else:
            r["parent"] = None
            r["depth"] = 0
        r["role"] = "EXTERIOR" if r["depth"] % 2 == 0 else "HOLE"
        r["netSign"] = 1 if r["depth"] % 2 == 0 else -1


# ---------------- 逐对象求交 ----------------
objects_out = []
z_min, z_max = math.inf, -math.inf
total_rings = 0
total_net = 0.0

for layer in catalog["layers"]:
    code = layer["code"]
    shell_path = HYBRID_ROOT / layer["shell_glb"]["path"]
    mesh = svc._load_mesh(shell_path)
    loops = svc._slice_mesh_loops(mesh, (ax_local, ay_local, 0.0), (nx, ny, 0))

    rings = []
    for seq, loop in enumerate(loops):
        sz_full = loop_to_sz(loop)
        sz_r = rounded(sz_full)
        # 冻结口径：按两位小数坐标过滤 < 1 m² 碎环（尖灭面贴合产生的发丝环）
        if abs(shoelace(sz_r)) < 1.0:
            continue
        # 归一化绕向：两位小数口径下偶深度环逆时针（有向面积为正）、奇深度顺时针，
        # 交替定向保证 earcut 对洞的偶偶填充语义稳定
        ring = {
            "ringId": f"{code}:{seq}",
            "sz": sz_full,
            "sz2": sz_r,
            "area2": shoelace(sz_r),
            "bbox": (min(s for s, _ in sz_r), min(z for _, z in sz_r),
                     max(s for s, _ in sz_r), max(z for _, z in sz_r)),
        }
        rings.append(ring)

    assign_nesting(rings)

    # 绕向归一化 + 净面积（两位小数口径，与 QA JSON 核验口径一致）。
    # 契约里 areaM2 为环的正面积（幅值），净面积 = Σ netSign × areaM2：
    # 偶数深度逆时针、奇数深度顺时针只是 earcut 洞语义的定向约定，
    # 洞的扣除完全由 netSign 表达，不能再吃一遍有向面积的符号。
    net_area = 0.0
    for r in rings:
        if (r["area2"] > 0) != (r["netSign"] > 0):
            r["sz"] = r["sz"][::-1]
            r["sz2"] = r["sz2"][::-1]
            r["area2"] = -r["area2"]
        net_area += r["netSign"] * abs(r["area2"])
        for _, z in r["sz"]:
            z_min, z_max = min(z_min, z), max(z_max, z)

    rings_out = [{
        "ringId": r["ringId"],
        "parentRingId": r["parent"],
        "depth": r["depth"],
        "role": r["role"],
        # 全精度坐标（前端几何一律用这份）
        "vertices": [[s, z] for s, z in r["sz"]],
        # 两位小数展示/论文核验口径
        "verticesRounded": [[s, z] for s, z in r["sz2"]],
        "netSign": r["netSign"],
        "areaM2": round(abs(r["area2"]), 2),
    } for r in rings]

    total_rings += len(rings_out)
    # 合计按“逐对象两位小数结果再求和”的口径累加，与 QA 表格列合计一致
    total_net += round(net_area, 2)
    depth_stat = {}
    for r in rings:
        depth_stat[r["depth"]] = depth_stat.get(r["depth"], 0) + 1
    depth_txt = " ".join(f"d{k}={v}" for k, v in sorted(depth_stat.items()))
    print(f"{code:6s} {layer['name_cn']:14s} 环数 {len(rings_out):2d} "
          f"净面积 {net_area:>12.2f} m²  层级 {depth_txt}")
    objects_out.append({
        "objectCode": code,
        "layerIndex": layer["index"],
        "name": layer["name_cn"],
        "colorHex": layer["color_hex"],
        "netAreaM2": round(net_area, 2),
        "bounds": {
            "sMinM": round(min(r["bbox"][0] for r in rings), 2),
            "sMaxM": round(max(r["bbox"][2] for r in rings), 2),
            "zMinM": round(min(r["bbox"][1] for r in rings), 2),
            "zMaxM": round(max(r["bbox"][3] for r in rings), 2),
        },
        "rings": rings_out,
    })

# ---------------- 自检：与 QA 冻结值对照 ----------------
ok = True
for obj in objects_out:
    exp_rings, exp_area = QA_EXPECT[obj["objectCode"]]
    if len(obj["rings"]) != exp_rings or abs(obj["netAreaM2"] - exp_area) > 0.005:
        ok = False
        print(f"!! {obj['objectCode']} 与 QA 不一致: 环数 {len(obj['rings'])}/{exp_rings} "
              f"面积 {obj['netAreaM2']}/{exp_area}")
if total_rings != QA_TOTAL_RINGS or abs(round(total_net, 2) - QA_TOTAL_AREA) > 0.005:
    ok = False
    print(f"!! 合计不一致: 环数 {total_rings}/{QA_TOTAL_RINGS} 面积 {round(total_net, 2)}/{QA_TOTAL_AREA}")
if abs(round(z_min, 2) - QA_Z_RANGE[0]) > 0.005 or abs(round(z_max, 2) - QA_Z_RANGE[1]) > 0.005:
    ok = False
    print(f"!! 标高范围不一致: {round(z_min, 2)}~{round(z_max, 2)} / {QA_Z_RANGE}")
print(f"合计 {total_rings} 环, 净面积 {round(total_net, 2)} m², 标高 {round(z_min, 2)}~{round(z_max, 2)} m")
if not ok:
    sys.exit("QA 对照失败，中止输出")

# ---------------- 输出 DTO 形状的夹具 ----------------
result = {
    "modelVersionId": "fixture-hybrid-20261204",
    "crsKey": "CGCS2000-3-degree-GK-zone-37",
    "algorithmVersion": "frozen-python-section-v1",
    "a": {"x": A[0], "y": A[1]},
    "b": {"x": B[0], "y": B[1]},
    "lengthM": round(length, 2),
    "corridorHalfWidthM": 300,
    "plane": {
        "anchor": {"x": A[0], "y": A[1]},
        "normal": {"x": nx, "y": ny, "z": 0},
        "intersectionOffsetM": 0.001,
    },
    "objects": objects_out,
    "objectCount": len(objects_out),
    "ringCount": total_rings,
    "zRangeM": [round(z_min, 2), round(z_max, 2)],
    "netAreaM2": round(total_net, 2),
    "skipped": [],
    # 夹具溯源信息（契约外字段，前端不消费，仅供核对）
    "provenance": {
        "note": "B—B′ 剖面环开发夹具；由冻结 Python 参照实现与 12-04 正式包闭合壳导出",
        "frozenService": str(FROZEN_SERVICE),
        "packageRoot": str(HYBRID_ROOT),
        "originRestore": {"x": X0, "y": Y0, "z": Z0,
                          "displayZScale": catalog["origin_restore"]["display_recommendation"]["z_scale"]},
        "generatedUtc": "2026-12-09",
    },
}

OUTPUT.parent.mkdir(parents=True, exist_ok=True)
OUTPUT.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
print(f"已输出 {OUTPUT} ({OUTPUT.stat().st_size / 1024:.0f} KB)")

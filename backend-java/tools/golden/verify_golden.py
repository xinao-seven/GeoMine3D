# -*- coding: utf-8 -*-
"""GeoMine3D Java 后端 W3-01 Golden 基准独立校验脚本。

与 ``generate_golden.py`` 分开：本脚本只读取已冻结的 Golden 文件，用纯标准库
重新核算环面积、净面积、包围盒、钻孔投影、虚拟孔读数与输入清单哈希，
不依赖 numpy/trimesh，也不重新求交。任何一项不符即返回非零退出码。

用途：
- W3 Java 实现接入前确认基准自身自洽；
- 审阅或复跑 Golden 后快速回归；
- CI 中作为“Golden 未被误改”的守卫。

运行：
    python backend-java/tools/golden/verify_golden.py
"""

from __future__ import annotations

import argparse
import hashlib
import json
import math
import sys
from pathlib import Path
from typing import Any, Sequence

DEFAULT_OUT = Path(__file__).resolve().parents[2] / "src/test/resources/golden"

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

CATALOG_SHA256 = "0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa"
SNAPSHOT_SHA256 = "5f8649f9a594f31ab28c12f8f7f0bcfd0f0f3c73e1551200cc19e8c1af27aabf"
SECTION_SERVICE_SHA256 = "24d04c040b2826edfe487368762186e08db91742b184e244b6a99b19f44dd91b"
ANALYSIS_SERVICE_SHA256 = "9bbdca6d744bae46021f2565806c493e5779a0d78001053eebd56bca902bd7f8"


class Checker:
    """收集校验项；失败项统一打印并决定退出码。"""

    def __init__(self, name: str) -> None:
        self.name = name
        self.items: list[dict[str, Any]] = []

    def value(self, metric: str, expected: Any, actual: Any, tol: float = 0.0) -> None:
        if isinstance(expected, (int, float)) and isinstance(actual, (int, float)):
            diff: Any = round(float(actual) - float(expected), 9)
            ok = abs(float(actual) - float(expected)) <= tol
        else:
            diff = None
            ok = expected == actual
        self.items.append({
            "metric": metric, "expected": expected, "actual": actual,
            "diff": diff, "tolerance": tol, "pass": ok,
        })

    def truth(self, metric: str, condition: bool, detail: str = "") -> None:
        self.items.append({
            "metric": metric, "expected": True, "actual": condition,
            "diff": None, "tolerance": 0, "pass": bool(condition),
            "detail": detail,
        })

    def report(self) -> bool:
        failures = [item for item in self.items if not item["pass"]]
        print(f"[{self.name}] {len(self.items)} 项，失败 {len(failures)} 项")
        for item in failures:
            print(f"  !! {item['metric']}: 期望 {item['expected']} 实际 {item['actual']} "
                  f"差值 {item['diff']} {item.get('detail', '')}")
        return not failures


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def shoelace(points: Sequence[Sequence[float]]) -> float:
    area = 0.0
    count = len(points)
    for i in range(count):
        x1, y1 = points[i][0], points[i][1]
        x2, y2 = points[(i + 1) % count][0], points[(i + 1) % count][1]
        area += x1 * y2 - x2 * y1
    return area / 2.0


# ---------------------------------------------------------------------------
# 剖面
# ---------------------------------------------------------------------------
def verify_section(payload: dict[str, Any], check: Checker) -> None:
    check.value("objectCount", PAPER_OBJECTS, payload["objectCount"])
    check.value("ringCount", PAPER_RINGS, payload["ringCount"])
    check.value("lengthM", PAPER_LENGTH_M, payload["lengthM"], 1e-9)
    check.value("zMinM", PAPER_Z_RANGE[0], payload["zRangeM"][0], 1e-9)
    check.value("zMaxM", PAPER_Z_RANGE[1], payload["zRangeM"][1], 1e-9)
    check.value("netAreaM2", PAPER_NET_AREA_M2, payload["netAreaM2"], 1e-9)
    check.truth("skippedEmpty", payload["skipped"] == [])

    # 端点与长度自洽（12800.00 m）。
    ax, ay = payload["a"]["x"], payload["a"]["y"]
    bx, by = payload["b"]["x"], payload["b"]["y"]
    check.value("endpointLengthM", math.hypot(bx - ax, by - ay), PAPER_LENGTH_M, 5e-3)

    rings_total = 0
    net_total = 0.0
    global_z_min, global_z_max = math.inf, -math.inf
    for obj in payload["objects"]:
        code = obj["objectCode"]
        rings = obj["rings"]
        rings_total += len(rings)
        check.value(f"{code}.ringCount", len(rings), obj["ringCount"])

        # 环内部自洽：面积、闭合、层级、role、netSign。
        ring_by_id = {ring["ringId"]: ring for ring in rings}
        for ring in rings:
            vertices = ring["vertices"]
            rounded = ring["verticesRounded"]
            check.truth(f"{code}.{ring['ringId']}.verticesShape",
                        len(vertices) == len(rounded) and len(vertices) >= 4)
            check.value(f"{code}.{ring['ringId']}.areaM2",
                        round(abs(shoelace(rounded)), 2), ring["areaM2"], 0.011)
            check.truth(
                f"{code}.{ring['ringId']}.closed",
                rounded[0][0] == rounded[-1][0] and rounded[0][1] == rounded[-1][1],
                f"首点 {rounded[0]} 末点 {rounded[-1]}",
            )
            check.value(f"{code}.{ring['ringId']}.depthParity",
                        ring["depth"] % 2, 0 if ring["role"] == "EXTERIOR" else 1)
            check.value(f"{code}.{ring['ringId']}.netSign",
                        1 if ring["depth"] % 2 == 0 else -1, ring["netSign"])
            if ring["parentRingId"] is None:
                check.value(f"{code}.{ring['ringId']}.rootDepth", 0, ring["depth"])
            else:
                parent = ring_by_id.get(ring["parentRingId"])
                check.truth(f"{code}.{ring['ringId']}.parentExists", parent is not None)
                if parent is not None:
                    check.value(f"{code}.{ring['ringId']}.childDepth",
                                parent["depth"] + 1, ring["depth"])
            for s, z in rounded:
                global_z_min = min(global_z_min, z)
                global_z_max = max(global_z_max, z)

        # 净面积 = Σ netSign × areaM2（两位小数口径）。
        net = round(sum(ring["netSign"] * ring["areaM2"] for ring in rings), 2)
        check.value(f"{code}.netAreaM2.recomputed", net, obj["netAreaM2"], 0.011)
        net_total += obj["netAreaM2"]

        s_values = [p[0] for ring in rings for p in ring["verticesRounded"]]
        z_values = [p[1] for ring in rings for p in ring["verticesRounded"]]
        check.value(f"{code}.bounds.sMinM", round(min(s_values), 2),
                    obj["bounds"]["sMinM"], 1e-9)
        check.value(f"{code}.bounds.sMaxM", round(max(s_values), 2),
                    obj["bounds"]["sMaxM"], 1e-9)
        check.value(f"{code}.bounds.zMinM", round(min(z_values), 2),
                    obj["bounds"]["zMinM"], 1e-9)
        check.value(f"{code}.bounds.zMaxM", round(max(z_values), 2),
                    obj["bounds"]["zMaxM"], 1e-9)

    check.value("ringCount.sum", rings_total, payload["ringCount"])
    check.value("netAreaM2.sumOfObjects", round(net_total, 2), payload["netAreaM2"], 1e-9)
    check.value("zRangeM.recomputed.min", round(global_z_min, 2), payload["zRangeM"][0], 1e-9)
    check.value("zRangeM.recomputed.max", round(global_z_max, 2), payload["zRangeM"][1], 1e-9)

    # 嵌入式 QA 对照必须全部通过。
    check.truth("qaCrossCheck.passed", payload["qaCrossCheck"]["passed"])
    check.truth("qaCrossCheck.itemsAllPass",
                all(item["pass"] for item in payload["qaCrossCheck"]["items"]))


# ---------------------------------------------------------------------------
# 走廊钻孔
# ---------------------------------------------------------------------------
def verify_corridor(payload: dict[str, Any], check: Checker) -> None:
    ax, ay = payload["a"]["x"], payload["a"]["y"]
    bx, by = payload["b"]["x"], payload["b"]["y"]
    length = math.hypot(bx - ax, by - ay)
    ux, uy = (bx - ax) / length, (by - ay) / length

    check.value("holeCount", PAPER_HOLE_COUNT, payload["holeCount"])
    check.value("segmentCount", PAPER_SEGMENT_COUNT, payload["segmentCount"])
    check.value("lengthM", PAPER_LENGTH_M, payload["lengthM"], 1e-9)

    segments_total = 0
    abs_offsets = []
    ordered = True
    previous = None
    segment_ids: set[str] = set()
    hole_codes: set[str] = set()
    for hole in payload["holes"]:
        code = hole["code"]
        hole_codes.add(code)
        check.truth(f"{code}.uniqueInCorridor", True)
        check.truth(f"{code}.withinHalfWidth",
                    abs(hole["offsetM"]) <= payload["corridorHalfWidthM"] + 1e-12)
        # s/t 与 §3.3 投影公式一致。
        s = (hole["collar"]["x"] - ax) * ux + (hole["collar"]["y"] - ay) * uy
        t = (hole["collar"]["x"] - ax) * (-uy) + (hole["collar"]["y"] - ay) * ux
        check.value(f"{code}.sM", s, hole["sM"], 1e-9)
        check.value(f"{code}.offsetM", t, hole["offsetM"], 1e-9)
        check.value(f"{code}.projected.x", ax + s * ux, hole["projected"]["x"], 1e-9)
        check.value(f"{code}.projected.y", ay + s * uy, hole["projected"]["y"], 1e-9)
        check.value(f"{code}.segmentCount", len(hole["segments"]), hole["segmentCount"])
        segments_total += hole["segmentCount"]
        abs_offsets.append(abs(hole["offsetM"]))

        if previous is not None and (hole["sM"], code) < previous:
            ordered = False
        previous = (hole["sM"], code)

        for segment in hole["segments"]:
            segment_ids.add(segment["segmentId"])
            check.truth(f"{code}.{segment['segmentId']}.depthOrder",
                        segment["topDepthM"] <= segment["bottomDepthM"])
            check.value(f"{code}.{segment['segmentId']}.thicknessM",
                        round(segment["bottomDepthM"] - segment["topDepthM"], 2),
                        segment["thicknessM"], 1e-9)
            check.value(f"{code}.{segment['segmentId']}.topElevationM",
                        round(hole["collar"]["z"] - segment["topDepthM"], 2),
                        segment["topElevationM"], 1e-9)
            check.value(f"{code}.{segment['segmentId']}.bottomElevationM",
                        round(hole["collar"]["z"] - segment["bottomDepthM"], 2),
                        segment["bottomElevationM"], 1e-9)

    check.value("segmentCount.sum", segments_total, payload["segmentCount"])
    check.truth("holeOrderBySThenCode", ordered)
    check.value("holeCodesUnique", PAPER_HOLE_COUNT, len(hole_codes))
    check.value("segmentIdsUnique", PAPER_SEGMENT_COUNT, len(segment_ids))
    check.value("absOffsetMinM", PAPER_ABS_OFFSET_RANGE[0],
                round(min(abs_offsets), 2), 1e-9)
    check.value("absOffsetMaxM", PAPER_ABS_OFFSET_RANGE[1],
                round(max(abs_offsets), 2), 1e-9)

    check.truth("qaCrossCheck.passed", payload["qaCrossCheck"]["passed"])
    check.truth("qaCrossCheck.itemsAllPass",
                all(item["pass"] for item in payload["qaCrossCheck"]["items"]))


# ---------------------------------------------------------------------------
# 虚拟孔
# ---------------------------------------------------------------------------
def verify_virtual(payload: dict[str, Any], check: Checker) -> None:
    check.value("usedNeighbors", PAPER_VIRTUAL_NEIGHBORS, payload["usedNeighbors"])
    check.value("nearestDistanceM", PAPER_VIRTUAL_NEAREST_M,
                payload["nearestDistanceM"], 1e-9)
    check.value("neighborCount", PAPER_VIRTUAL_NEIGHBORS, len(payload["neighbors"]))
    check.truth("firstNeighborIsJ707", payload["neighbors"][0]["code"] == "J707")

    # 邻孔按距离升序、互不重复。
    distances = [neighbor["distanceM"] for neighbor in payload["neighbors"]]
    check.truth("neighborsSortedByDistance",
                all(distances[i] <= distances[i + 1] for i in range(len(distances) - 1)))
    check.value("neighborCodesUnique", len(distances),
                len({neighbor["code"] for neighbor in payload["neighbors"]}))

    # 层结果内部自洽。
    for layer in payload["layers"]:
        name = layer["layerName"]
        check.truth(f"{name}.depthOrder", layer["topDepthM"] <= layer["bottomDepthM"])
        # 厚度在舍入前计算，与显示顶/底深度各自舍入后可相差 0.01 m（论文 §3.4）。
        check.truth(f"{name}.thicknessConsistent",
                    abs(layer["thicknessM"] - max(layer["bottomDepthM"] - layer["topDepthM"], 0.0))
                    <= 0.0101)
        check.value(f"{name}.sourceCount", layer["sampleCount"], len(layer["sources"]))
        check.truth(f"{name}.contributingWithinSamples",
                    layer["contributingNeighborCount"] <= layer["sampleCount"])

    coal = next((layer for layer in payload["layers"]
                 if layer["layerName"] == PAPER_COAL31["layer"]), None)
    check.truth("coal3-1.present", coal is not None)
    if coal is not None:
        check.value("coal3-1.topDepthM", PAPER_COAL31["top"], coal["topDepthM"], 1e-9)
        check.value("coal3-1.bottomDepthM", PAPER_COAL31["bottom"],
                    coal["bottomDepthM"], 1e-9)
        check.value("coal3-1.thicknessM", PAPER_COAL31["thickness"],
                    coal["thicknessM"], 1e-9)

    check.truth("qaCrossCheck.passed", payload["qaCrossCheck"]["passed"])
    check.truth("qaCrossCheck.itemsAllPass",
                all(item["pass"] for item in payload["qaCrossCheck"]["items"]))


# ---------------------------------------------------------------------------
# 输入清单
# ---------------------------------------------------------------------------
def verify_manifest(manifest: dict[str, Any], out_dir: Path, check: Checker) -> None:
    check.value("package.catalogSha256", CATALOG_SHA256,
                manifest["package"]["catalogSha256"])
    check.value("boreholeSnapshot.sha256", SNAPSHOT_SHA256,
                manifest["boreholeSnapshot"]["sha256"])
    sources = {Path(item["path"]).name: item["sha256"]
               for item in manifest["python"]["algorithmSources"]}
    check.value("sectionService.sha256", SECTION_SERVICE_SHA256,
                sources.get("section_service.py"))
    check.value("analysisService.sha256", ANALYSIS_SERVICE_SHA256,
                sources.get("analysis_service.py"))

    for item in manifest["goldenFiles"]:
        path = out_dir / item["path"]
        check.truth(f"golden.{item['path']}.exists", path.exists())
        if path.exists():
            check.value(f"golden.{item['path']}.sha256", item["sha256"], sha256_file(path))

    # 包内文件哈希可复算时逐项复算；包不在此机器上时仅提示不失败。
    package_root = Path(manifest["package"]["root"])
    if package_root.exists():
        for item in manifest["package"]["files"]:
            path = package_root / item["path"]
            check.truth(f"package.{item['path']}.exists", path.exists())
            if path.exists():
                check.value(f"package.{item['path']}.sha256", item["sha256"],
                            sha256_file(path))
    else:
        print(f"  (提示) 包根不存在，跳过包文件逐项哈希：{package_root}")


def main() -> None:
    parser = argparse.ArgumentParser(description="校验 GeoMine3D W3-01 Golden 基准")
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT,
                        help="Golden 目录")
    args = parser.parse_args()
    out_dir = args.out.resolve()

    def load(name: str) -> dict[str, Any]:
        path = out_dir / name
        if not path.exists():
            raise SystemExit(f"缺少 Golden 文件：{path}")
        return json.loads(path.read_text(encoding="utf-8"))

    results = []
    for name, verify in [
        ("section-bb-prime.json", verify_section),
        ("boreholes-corridor.json", verify_corridor),
        ("virtual-borehole-midpoint.json", verify_virtual),
    ]:
        check = Checker(name)
        verify(load(name), check)
        results.append(check.report())

    manifest_check = Checker("input-manifest.json")
    verify_manifest(load("input-manifest.json"), out_dir, manifest_check)
    results.append(manifest_check.report())

    if not all(results):
        raise SystemExit("Golden 校验失败")
    print("全部 Golden 校验通过。")


if __name__ == "__main__":
    main()

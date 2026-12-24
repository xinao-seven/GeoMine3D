#!/usr/bin/env python3
"""W7-01 后端主链实机验收：登录 ADMIN → 建项目 → 导入 12-04 正式包 → 发布 →
剖面（8 对象/27 环）→ 走廊（12 孔/268 段）→ 虚拟孔（煤3-1 104.80/108.04/3.23）→
书签保存/读取；可选用 --bench 输出剖面/走廊/虚拟孔的 P50/P95 延迟。

前置：
* `docker compose --profile app up -d --build --wait` 全栈就绪（或本机 8080 已有应用）；
* 12-04 正式包与冻结钻孔快照可访问；
* `pip install requests`。

示例::

    python tools/e2e/main_chain.py \
      --base-url http://localhost:8080 \
      --package src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid \
      --bench --iterations 30

脚本对所有论文硬指标做断言；任一失败以非零码退出，并仍写出报告。
报告默认写入 `target/w7-live-report.json`（--out 可覆盖）。
"""

from __future__ import annotations

import argparse
import json
import math
import os
import platform
import statistics
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import requests

MODULE_ROOT = Path(__file__).resolve().parents[2]
DEFAULT_PACKAGE = MODULE_ROOT / (
    "src/test/resources/packages/"
    "hybrid_five_unit_gpr_engineering_20261204/hybrid"
)
DEFAULT_SNAPSHOT = (
    MODULE_ROOT / "src/test/resources/boreholes/"
    "hybrid_five_unit_gpr_engineering_20261204.boreholes.json"
)
AX, AY = 37421672.485, 4300144.085
BX, BY = 37434472.485, 4300144.085
MIDX, MIDY = 37428072.485, 4300144.085

# 复用连接（keep-alive），延迟数字不包含重复 TCP/TLS 握手。
SESSION = requests.Session()


class AssertionFailure(RuntimeError):
    pass


def check(condition: bool, message: str) -> None:
    if not condition:
        raise AssertionFailure(message)


def close(actual: float, expected: float, tolerance: float, label: str) -> None:
    if abs(actual - expected) > tolerance:
        raise AssertionFailure(f"{label}: 实际 {actual}，期望 {expected}（容差 {tolerance}）")


def login(base: str, username: str, password: str) -> tuple[str, dict[str, Any]]:
    response = SESSION.post(
        f"{base}/api/v1/auth/login",
        json={"username": username, "password": password},
        timeout=30,
    )
    check(response.status_code == 200, f"登录失败 {response.status_code}: {response.text}")
    data = response.json()["data"]
    check(data["user"]["role"] == "ADMIN", "主链要求 ADMIN 登录")
    return data["accessToken"], data["user"]


def create_project(base: str, token: str, name: str) -> dict[str, Any]:
    response = SESSION.post(
        f"{base}/api/v1/projects",
        headers={"Authorization": f"Bearer {token}"},
        json={"name": name, "description": "W7 E2E main chain", "crsKey": "Gauss-Kruger"},
        timeout=30,
    )
    check(response.status_code == 201, f"建项目失败 {response.status_code}: {response.text}")
    return response.json()["data"]


def package_files(package_root: Path) -> list[tuple[str, tuple[str, Any, str]]]:
    parts: list[tuple[str, tuple[str, Any, str]]] = []
    for directory, _, names in os.walk(package_root):
        for name in sorted(names):
            absolute = Path(directory) / name
            relative = absolute.relative_to(package_root).as_posix()
            content_type = "application/json" if name.endswith(".json") else "application/octet-stream"
            parts.append(("files", (relative, absolute.read_bytes(), content_type)))
    return parts


def import_package(
    base: str, token: str, project_id: str, package_root: Path,
    snapshot_path: Path, label: str,
) -> requests.Response:
    files = package_files(package_root)
    files.append(
        ("boreholeSnapshot",
         ("borehole_snapshot.json", snapshot_path.read_bytes(), "application/json"))
    )
    return SESSION.post(
        f"{base}/api/v1/projects/{project_id}/package-imports",
        headers={"Authorization": f"Bearer {token}"},
        data={"label": label},
        files=files,
        timeout=1800,
    )


def get_json(base: str, token: str, path: str) -> dict[str, Any]:
    response = SESSION.get(f"{base}{path}", headers={"Authorization": f"Bearer {token}"}, timeout=120)
    check(response.status_code == 200, f"GET {path} 失败 {response.status_code}: {response.text}")
    return response.json()


def post_json(base: str, token: str, path: str, body: dict[str, Any]) -> requests.Response:
    return SESSION.post(
        f"{base}{path}",
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
        json=body,
        timeout=600,
    )


def percentile(values: list[float], percent: float) -> float:
    """Nearest-rank 百分位（与 JMeter/大多数压测报告口径一致）。"""
    ordered = sorted(values)
    rank = max(1, math.ceil(percent / 100.0 * len(ordered)))
    return ordered[rank - 1]


def bench_request(label: str, call: Callable[[], requests.Response],
                  warmup: int, iterations: int) -> dict[str, Any]:
    for _ in range(warmup):
        response = call()
        check(response.status_code == 200, f"{label} 预热失败 {response.status_code}")
    latencies: list[float] = []
    payload_sizes: list[int] = []
    errors = 0
    started = time.perf_counter()
    for _ in range(iterations):
        begin = time.perf_counter()
        response = call()
        latencies.append((time.perf_counter() - begin) * 1000.0)
        payload_sizes.append(len(response.content))
        if response.status_code != 200:
            errors += 1
    elapsed = time.perf_counter() - started
    return {
        "label": label,
        "warmup": warmup,
        "iterations": iterations,
        "errors": errors,
        "errorRate": errors / iterations if iterations else 0.0,
        "minMs": min(latencies),
        "meanMs": statistics.fmean(latencies),
        "p50Ms": percentile(latencies, 50),
        "p95Ms": percentile(latencies, 95),
        "p99Ms": percentile(latencies, 99),
        "maxMs": max(latencies),
        "throughputRequestsPerSec": iterations / elapsed if elapsed > 0 else 0.0,
        "payloadBytes": payload_sizes[-1],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="W7 main-chain E2E + optional latency benchmark")
    parser.add_argument("--base-url", default="http://localhost:8080")
    parser.add_argument("--package", default=DEFAULT_PACKAGE)
    parser.add_argument("--snapshot", default=str(DEFAULT_SNAPSHOT))
    parser.add_argument("--username", default="admin")
    parser.add_argument("--password", default=os.environ.get("DEMO_ADMIN_PASSWORD"))
    parser.add_argument("--project-name", default=f"w7-e2e-{os.getpid()}")
    parser.add_argument("--bench", action="store_true", help="测量剖面/走廊/虚拟孔延迟")
    parser.add_argument("--warmup", type=int, default=5)
    parser.add_argument("--iterations", type=int, default=30)
    parser.add_argument("--out", default=str(MODULE_ROOT / "target/w7-live-report.json"))
    args = parser.parse_args()

    base = args.base_url.rstrip("/")
    package_root = Path(args.package)
    snapshot_path = Path(args.snapshot)
    report: dict[str, Any] = {
        "kind": "W7-01 main chain live E2E",
        "startedAt": datetime.now(timezone.utc).isoformat(),
        "baseUrl": base,
        "packageRoot": str(package_root),
        "snapshot": str(snapshot_path),
        "environment": {
            "platform": platform.platform(),
            "machine": platform.machine(),
            "processor": platform.processor(),
            "cpuCount": os.cpu_count(),
            "python": platform.python_version(),
            "requests": requests.__version__,
        },
        "checks": [],
        "bench": [],
    }
    checks: list[str] = report["checks"]

    try:
        check(package_root.is_dir(), f"正式包目录不存在: {package_root}")
        check(snapshot_path.is_file(), f"钻孔快照不存在: {snapshot_path}")

        # 1. ADMIN 登录
        token, user = login(base, args.username, args.password)
        checks.append(f"PASS  login ADMIN  |  userId={user['id']} role={user['role']}")
        report["user"] = user

        # 2. 建项目
        project = create_project(base, token, args.project_name)
        project_id = project["id"]
        report["projectId"] = project_id
        checks.append(f"PASS  create project  |  id={project_id} revision={project['revision']}")

        # 3. 导入 12-04 正式包
        import_started = time.perf_counter()
        imported = import_package(base, token, project_id, package_root, snapshot_path,
                                  "hybrid_five_unit_gpr_engineering_20261204")
        import_seconds = time.perf_counter() - import_started
        check(imported.status_code == 201, f"导入失败 {imported.status_code}: {imported.text}")
        data = imported.json()["data"]
        check(data["status"] == "SUCCESS", f"导入状态 {data['status']}")
        version = data["version"]
        version_id = version["id"]
        check(version["state"] == "READY", f"版本状态 {version['state']}")
        close(version["displayZScale"], 20.0, 1e-9, "displayZScale")
        assets = get_json(base, token, f"/api/v1/projects/{project_id}/versions/{version_id}/assets")["data"]
        check(len(assets) == 8, f"资产数 {len(assets)} != 8")
        boreholes = get_json(base, token,
                             f"/api/v1/projects/{project_id}/versions/{version_id}/boreholes")["data"]
        segments = sum(len(hole["segments"]) for hole in boreholes)
        check(len(boreholes) == 12, f"孔数 {len(boreholes)} != 12")
        check(segments == 268, f"层段数 {segments} != 268")
        report["import"] = {
            "status": data["status"],
            "reused": data["reused"],
            "versionId": version_id,
            "versionNo": version["versionNo"],
            "assets": len(assets),
            "holes": len(boreholes),
            "segments": segments,
            "catalogSha256": version["catalogSha256"],
            "packageManifestSha256": version["packageManifestSha256"],
            "boreholeSnapshotSha256": version["boreholeSnapshotSha256"],
            "seconds": import_seconds,
        }
        checks.append(
            f"PASS  import 12-04 package  |  version={version_id} assets={len(assets)} "
            f"holes={len(boreholes)} segments={segments} reused={data['reused']} "
            f"took={import_seconds:.2f}s"
        )

        # 4. 发布
        revision = get_json(base, token, f"/api/v1/projects/{project_id}")["data"]["revision"]
        published = post_json(base, token,
                              f"/api/v1/projects/{project_id}/versions/{version_id}/publish",
                              {"expectedRevision": revision})
        check(published.status_code == 200, f"发布失败 {published.status_code}: {published.text}")
        publication = published.json()["data"]
        check(publication["action"] == "PUBLISH", f"发布动作 {publication['action']}")
        report["publication"] = publication
        checks.append(
            f"PASS  publish version  |  action={publication['action']} "
            f"to={publication['toVersionId']} revision={publication['projectRevision']}"
        )

        section_body = {
            "modelVersionId": version_id,
            "a": {"x": AX, "y": AY},
            "b": {"x": BX, "y": BY},
            "corridorHalfWidthM": 300.0,
        }
        virtual_body = {
            "modelVersionId": version_id,
            "point": {"x": MIDX, "y": MIDY},
        }

        # 5. 剖面
        section = post_json(base, token, f"/api/v1/projects/{project_id}/analysis/section",
                            section_body)
        check(section.status_code == 200, f"剖面失败 {section.status_code}: {section.text}")
        section_data = section.json()["data"]
        check(section_data["objectCount"] == 8, f"剖面对象数 {section_data['objectCount']} != 8")
        check(section_data["ringCount"] == 27, f"剖面环数 {section_data['ringCount']} != 27")
        close(section_data["lengthM"], 12800.0, 1e-9, "剖面长度")
        close(section_data["zRangeM"][0], 1041.0, 1e-9, "剖面 zMin")
        close(section_data["zRangeM"][1], 1293.34, 1e-9, "剖面 zMax")
        check(section_data["skipped"] == [], f"剖面 skipped={section_data['skipped']}")
        report["section"] = {
            "objectCount": section_data["objectCount"],
            "ringCount": section_data["ringCount"],
            "lengthM": section_data["lengthM"],
            "zRangeM": section_data["zRangeM"],
            "netAreaM2": section_data["netAreaM2"],
            "ringCountPerObject": {
                row["objectCode"]: len(row["rings"]) for row in section_data["objects"]
            },
        }
        checks.append(
            f"PASS  section B-B'  |  objects={section_data['objectCount']} "
            f"rings={section_data['ringCount']} length={section_data['lengthM']:.1f}m "
            f"z={section_data['zRangeM'][0]:.2f}..{section_data['zRangeM'][1]:.2f} "
            f"netArea={section_data['netAreaM2']:.2f}m2"
        )

        # 6. 走廊
        corridor = post_json(base, token,
                             f"/api/v1/projects/{project_id}/analysis/section-boreholes",
                             section_body)
        check(corridor.status_code == 200, f"走廊失败 {corridor.status_code}: {corridor.text}")
        corridor_data = corridor.json()["data"]
        check(corridor_data["holeCount"] == 12, f"走廊孔数 {corridor_data['holeCount']} != 12")
        check(corridor_data["segmentCount"] == 268, f"走廊层段 {corridor_data['segmentCount']} != 268")
        offsets = [abs(hole["offsetM"]) for hole in corridor_data["holes"]]
        close(min(offsets), 113.96, 0.01, "走廊最小绝对偏距")
        close(max(offsets), 293.57, 0.01, "走廊最大绝对偏距")
        report["corridor"] = {
            "holeCount": corridor_data["holeCount"],
            "segmentCount": corridor_data["segmentCount"],
            "minAbsOffsetM": min(offsets),
            "maxAbsOffsetM": max(offsets),
            "holes": [
                {"code": hole["code"], "sM": hole["sM"], "offsetM": hole["offsetM"],
                 "segments": len(hole["segments"])}
                for hole in corridor_data["holes"]
            ],
        }
        checks.append(
            f"PASS  corridor +/-300m  |  holes={corridor_data['holeCount']} "
            f"segments={corridor_data['segmentCount']} "
            f"absOffset={min(offsets):.2f}..{max(offsets):.2f}m"
        )

        # 7. 虚拟孔
        virtual = post_json(base, token,
                            f"/api/v1/projects/{project_id}/analysis/virtual-borehole",
                            virtual_body)
        check(virtual.status_code == 200, f"虚拟孔失败 {virtual.status_code}: {virtual.text}")
        virtual_data = virtual.json()["data"]
        check(virtual_data["usedNeighbors"] == 8, f"虚拟孔邻居数 {virtual_data['usedNeighbors']} != 8")
        check(virtual_data["neighbors"][0]["code"] == "J707",
              f"最近孔 {virtual_data['neighbors'][0]['code']} != J707")
        close(virtual_data["nearestDistanceM"], 186.95, 1e-6, "最近孔距")
        coal = next(layer for layer in virtual_data["layers"] if layer["layerName"] == "煤3-1")
        close(coal["topDepthM"], 104.80, 1e-6, "煤3-1 顶深")
        close(coal["bottomDepthM"], 108.04, 1e-6, "煤3-1 底深")
        close(coal["thicknessM"], 3.23, 1e-6, "煤3-1 厚度")
        report["virtualBorehole"] = {
            "usedNeighbors": virtual_data["usedNeighbors"],
            "nearestCode": virtual_data["neighbors"][0]["code"],
            "nearestDistanceM": virtual_data["nearestDistanceM"],
            "coalTopDepthM": coal["topDepthM"],
            "coalBottomDepthM": coal["bottomDepthM"],
            "coalThicknessM": coal["thicknessM"],
            "coalSampleCount": coal["sampleCount"],
        }
        checks.append(
            f"PASS  virtual borehole midpoint  |  nearest={virtual_data['neighbors'][0]['code']} "
            f"{virtual_data['nearestDistanceM']:.2f}m  "
            f"煤3-1={coal['topDepthM']:.2f}/{coal['bottomDepthM']:.2f}/{coal['thicknessM']:.2f}m"
        )

        # 8. 书签保存/读取
        bookmark_body = {
            "modelVersionId": version_id,
            "name": "W7 实机 B—B′",
            "a": {"x": AX, "y": AY},
            "b": {"x": BX, "y": BY},
            "corridorHalfWidthM": 300.0,
            "retainedSide": "LEFT",
            "displayZScale": 20.0,
            "camera": {
                "positionM": {"x": MIDX, "y": MIDY, "z": 1500.0},
                "targetM": {"x": MIDX, "y": MIDY + 200.0, "z": 1100.0},
                "up": {"x": 0.0, "y": 0.0, "z": 1.0},
                "zoom": 1.5,
            },
            "layerStates": [
                {"objectCode": "L01", "visible": False, "opacity": 0.4},
                {"objectCode": "L02", "visible": True, "opacity": 0.65},
            ],
        }
        created = post_json(base, token,
                            f"/api/v1/projects/{project_id}/section-bookmarks", bookmark_body)
        check(created.status_code == 201, f"书签保存失败 {created.status_code}: {created.text}")
        bookmark = created.json()["data"]
        bookmark_id = bookmark["id"]
        read = get_json(base, token,
                        f"/api/v1/projects/{project_id}/section-bookmarks/{bookmark_id}")["data"]
        check(read["modelVersionId"] == version_id, "书签版本引用不一致")
        check(read["a"]["x"] == AX and read["a"]["y"] == AY, "书签端点 A 往返不一致")
        check(read["b"]["x"] == BX and read["b"]["y"] == BY, "书签端点 B 往返不一致")
        check(read["retainedSide"] == "LEFT", "书签保留侧不一致")
        close(read["corridorHalfWidthM"], 300.0, 1e-9, "书签半宽")
        close(read["displayZScale"], 20.0, 1e-9, "书签倍率")
        close(read["camera"]["zoom"], 1.5, 1e-9, "书签相机 zoom")
        check(len(read["layerStates"]) == 2, "书签图层状态数量不一致")
        check(read["layerStates"][0]["objectCode"] == "L01", "书签图层顺序不一致")
        check(read["layerStates"][0]["visible"] is False, "书签图层可见性不一致")
        close(read["layerStates"][0]["opacity"], 0.4, 1e-9, "书签图层透明度")
        listing = get_json(base, token,
                           f"/api/v1/projects/{project_id}/section-bookmarks?page=1&pageSize=50")
        check(listing["meta"]["total"] >= 1, "书签列表为空")
        check(any(row["id"] == bookmark_id for row in listing["data"]), "书签列表缺少刚保存的记录")
        report["bookmark"] = {
            "id": bookmark_id,
            "modelVersionId": read["modelVersionId"],
            "retainedSide": read["retainedSide"],
            "displayZScale": read["displayZScale"],
            "cameraZoom": read["camera"]["zoom"],
            "ownerId": read["ownerId"],
            "listTotal": listing["meta"]["total"],
        }
        checks.append(
            f"PASS  bookmark save/read  |  id={bookmark_id} version={read['modelVersionId']} "
            f"retainedSide={read['retainedSide']} listTotal={listing['meta']['total']}"
        )

        # 9. 可选压测（不作为发布闸门，Q07）
        if args.bench:
            check(args.iterations > 0, "--iterations 必须大于 0")
            targets = [
                ("section", f"/api/v1/projects/{project_id}/analysis/section", section_body),
                ("corridor", f"/api/v1/projects/{project_id}/analysis/section-boreholes",
                 section_body),
                ("virtual-borehole", f"/api/v1/projects/{project_id}/analysis/virtual-borehole",
                 virtual_body),
            ]
            for label, path, body in targets:
                result = bench_request(
                    label,
                    lambda p=path, b=body: post_json(base, token, p, b),
                    args.warmup,
                    args.iterations,
                )
                report["bench"].append(result)
                checks.append(
                    f"BENCH {label:<16} |  n={result['iterations']}  "
                    f"p50={result['p50Ms']:.1f}ms p95={result['p95Ms']:.1f}ms "
                    f"p99={result['p99Ms']:.1f}ms mean={result['meanMs']:.1f}ms "
                    f"payload={result['payloadBytes']}B errors={result['errors']}"
                )

        report["ok"] = True
    except AssertionFailure as exc:
        report["ok"] = False
        report["error"] = str(exc)
        checks.append(f"FAIL  {exc}")
    except requests.RequestException as exc:
        report["ok"] = False
        report["error"] = f"HTTP 请求失败: {exc}"
        checks.append(f"FAIL  {report['error']}")
    finally:
        report["finishedAt"] = datetime.now(timezone.utc).isoformat()
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print("\n================ W7 LIVE E2E MAIN CHAIN ================")
        for line in checks:
            print("  " + line)
        print(f"  report: {out}")
        print("========================================================")

    return 0 if report.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())

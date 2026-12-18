#!/usr/bin/env python3
"""从冻结的 12-04 QA SQLite 快照只读导出 BoreholeSnapshot JSON（W2-03）。

用法::

    python backend-java/scripts/export_borehole_snapshot.py \
        --out src/test/resources/boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json \
        --expect-holes 12 --expect-segments 268

    # --sqlite 默认指向仓库内 deploy-data/qa/geomine3d_capture.sqlite，可显式覆盖

设计要点：
* 只读打开（``mode=ro``），不会修改 QA 快照；
* 输出契约与 BREAKDOWN §2.3 ``BoreholeSnapshot`` 一致；
* 深度是自孔口向下的正米，标高由消费方用 ``collar.z - depth`` 派生；
* 孔编码排序、层段序号排序，保证同一 SQLite 每次导出字节一致（可复现摘要）。
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import sqlite3
import sys
from pathlib import Path
from typing import Any


def sha256_file(path: str) -> str:
    digest = hashlib.sha256()
    with open(path, "rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_snapshot(sqlite_path: str) -> dict[str, Any]:
    if not os.path.exists(sqlite_path):
        raise SystemExit(f"SQLite 快照不存在: {sqlite_path}")
    uri = f"file:{sqlite_path}?mode=ro"
    connection = sqlite3.connect(uri, uri=True)
    connection.row_factory = sqlite3.Row
    try:
        cursor = connection.cursor()
        project = cursor.execute(
            "SELECT coordinate_system FROM projects LIMIT 1"
        ).fetchone()
        crs_key = project["coordinate_system"] if project else None

        holes = cursor.execute(
            "SELECT id, code, name, x, y, z, total_depth, metadata_json "
            "FROM boreholes ORDER BY code"
        ).fetchall()
        segments = cursor.execute(
            "SELECT id, borehole_id, layer_name, top_depth, bottom_depth, color, sequence "
            "FROM borehole_segments ORDER BY borehole_id, sequence"
        ).fetchall()

        grouped: dict[str, list[sqlite3.Row]] = {}
        for segment in segments:
            grouped.setdefault(segment["borehole_id"], []).append(segment)

        result_holes = []
        for hole in holes:
            hole_source = f"sqlite:boreholes/{hole['id']}"
            metadata = hole["metadata_json"]
            if metadata:
                try:
                    parsed = json.loads(metadata)
                    original = parsed.get("source")
                    if original:
                        candidate = f"{hole_source}#{original}"
                        hole_source = candidate[:255]
                except (TypeError, ValueError):
                    pass
            hole_segments = []
            for segment in grouped.get(hole["id"], []):
                hole_segments.append(
                    {
                        "sequenceNo": int(segment["sequence"]),
                        "layerName": segment["layer_name"],
                        "topDepthM": float(segment["top_depth"]),
                        "bottomDepthM": float(segment["bottom_depth"]),
                        "colorHex": (segment["color"] or None),
                        "sourceRef": f"sqlite:borehole_segments/{segment['id']}",
                    }
                )
            result_holes.append(
                {
                    "code": hole["code"],
                    "name": hole["name"],
                    "collar": {
                        "x": float(hole["x"]),
                        "y": float(hole["y"]),
                        "z": float(hole["z"]),
                    },
                    "totalDepthM": float(hole["total_depth"]),
                    "sourceRef": hole_source,
                    "segments": hole_segments,
                }
            )
        return {
            "sourceRef": "sqlite:geomine3d_capture.sqlite",
            "crsKey": crs_key,
            "holes": result_holes,
        }
    finally:
        connection.close()


def main() -> int:
    default_sqlite = (
        Path(__file__).resolve().parents[2] / "deploy-data/qa/geomine3d_capture.sqlite"
    )
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--sqlite", default=str(default_sqlite),
                        help="源 SQLite 捕获库（只读；默认仓库内 deploy-data/qa/geomine3d_capture.sqlite）")
    parser.add_argument("--out", required=True)
    parser.add_argument("--expect-holes", type=int, default=None)
    parser.add_argument("--expect-segments", type=int, default=None)
    args = parser.parse_args()

    snapshot = read_snapshot(args.sqlite)
    holes = len(snapshot["holes"])
    segments = sum(len(hole["segments"]) for hole in snapshot["holes"])
    if args.expect_holes is not None and holes != args.expect_holes:
        raise SystemExit(f"孔数不符: 期望 {args.expect_holes}，实际 {holes}")
    if args.expect_segments is not None and segments != args.expect_segments:
        raise SystemExit(f"层段数不符: 期望 {args.expect_segments}，实际 {segments}")

    os.makedirs(os.path.dirname(os.path.abspath(args.out)), exist_ok=True)
    with open(args.out, "w", encoding="utf-8", newline="\n") as handle:
        json.dump(snapshot, handle, ensure_ascii=False, indent=2)
        handle.write("\n")

    print(f"sqlite sha256 : {sha256_file(args.sqlite)}")
    print(f"output        : {args.out}")
    print(f"output sha256 : {sha256_file(args.out)}")
    print(f"holes         : {holes}")
    print(f"segments      : {segments}")
    return 0


if __name__ == "__main__":
    sys.exit(main())

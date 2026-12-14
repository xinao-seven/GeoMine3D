"""Generate MySQL import for the verified 12-04 logs. No application or DB access.

Input is the read-only Excel audit export, not the 765 modeling control rows.
Only the two hash-pinned GLBs below are accepted by this narrow decoder.
"""
import argparse
import csv
import hashlib
import json
import struct
from pathlib import Path

import numpy as np

DIGEST = "4429cd43cc1ee66de7f0463323868f329d125429833bfdccfce685ca5daef18d"
MESH = {
    "L01": "6c42b476829c19d7d030a6b83c833e4e1b874f1792b4cbf557e7ac8cdba17583",
    "L02": "02c7be684645062f0c1f637dab92bfd6c34b935659daa629dc13dd7d9677953a",
}
ORIGIN = (37428072.48500001, 4300144.084999999, 1149.6585127075148)


def verified(path, digest):
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError(f"Wrong delivery fingerprint: {path}")
    return raw


def sample(path, code, locations):
    """Vertical line / triangle intersections in GLB local metres, including pinch-outs."""
    raw = verified(path / f"{code}.glb", MESH[code])
    n = struct.unpack_from("<I", raw, 12)[0]
    gltf = json.loads(raw[20:20 + n])

    def accessor(i, dtype):
        acc = gltf["accessors"][i]
        view = gltf["bufferViews"][acc["bufferView"]]
        offset = 28 + n + view.get("byteOffset", 0) + acc.get("byteOffset", 0)
        return np.frombuffer(raw, dtype, acc["count"] * (3 if i else 1), offset).reshape(-1, 3)

    a, b, c = accessor(1, "<f").astype(float)[accessor(0, "<I")].transpose(1, 0, 2)
    u, v = b - a, c - a
    d = u[:, 0] * v[:, 1] - u[:, 1] * v[:, 0]
    a, u, v, d = [arr[np.abs(d) > 1e-10] for arr in (a, u, v, d)]
    for hole, (east, north, _) in locations.items():
        x, y = east - ORIGIN[0] - a[:, 0], north - ORIGIN[1] - a[:, 1]
        s = (x * v[:, 1] - y * v[:, 0]) / d
        t = (u[:, 0] * y - u[:, 1] * x) / d
        inside = (s >= -1e-7) & (t >= -1e-7) & (s + t <= 1.0000001)
        if inside.any():
            yield hole, float((a[:, 2] + s * u[:, 2] + t * v[:, 2])[inside].max() + ORIGIN[2])


def catalog(row, below):
    # 下伏岩组用 L07，保留原始岩性名称和深度。其余小煤线和未定岩性单独标记。
    if below:
        return "L07"
    category = row["category"]
    if category in ("Sc", "Sm", "Sf", "Su"):
        return "U04F1"
    if category == "U":
        return {"粉砂": "U04F2", "细沙": "L01", "砂砾石": "L01"}.get(row["normalized_name"], "OTHER")
    return {"L": "L01", "T": "L02", "F": "U04F2", "MF": "U04F2", "M": "U04F3",
            "C2-2": "C22", "C3-1": "L06"}.get(category, "OTHER")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("logs", type=Path)
    parser.add_argument("package", type=Path)
    parser.add_argument("out", type=Path)
    args = parser.parse_args()
    path = Path(__file__).resolve().parents[2] / "modeling-engine/examples/input/location.csv"
    with path.open(encoding="utf-8-sig") as file:
        locations = {r["name"]: [float(r[k]) for k in "xyz"] for r in csv.DictReader(file)}
    surfaces = {}
    for code in MESH:
        for h, z in sample(args.package, code, locations):
            surfaces[h] = max(surfaces.get(h, z), z)
    data, depths, below = [], {}, set()
    for row in csv.DictReader(verified(args.logs, DIGEST).decode("utf-8-sig").splitlines()):
        h = row["hole"]
        if h not in locations:
            continue
        top, bottom = float(row["top_depth"]), float(row["bottom_depth"])
        if top != depths.get(h, 0) or bottom < top:
            raise ValueError(f"Non-contiguous log: {h}")
        depths[h] = bottom
        source = f"excel:{row['source']}#{row['sheet']}!{row['cell']}"
        data.append([h, *locations[h], int(row["record_index"]) + 1, row["normalized_name"],
                     catalog(row, h in below), top, bottom, surfaces[h], source])
        if row["category"] == "C3-1":
            below.add(h)
    if len(data) != 3268 or len(locations) != 182 or set(locations) != below:
        raise ValueError("Incomplete audit")
    # One statement, exact coordinate join, atomic zero-row rejection and idempotent replay.
    payload = json.dumps(data, ensure_ascii=False, allow_nan=False).encode().hex()
    args.out.write_text(f"""
INSERT INTO borehole_log_segments
  (model_version_id,borehole_id,sequence_no,layer_name,asset_code,top_depth_m,bottom_depth_m,surface_z_m,source_ref)
WITH matched AS (
 SELECT r.model_version_id,b.id,j.*,COUNT(*) OVER () AS matched_count
 FROM borehole_resource_sources r
 JOIN model_versions v ON v.id=r.model_version_id
 JOIN boreholes b ON b.model_version_id=r.source_version_id
 JOIN JSON_TABLE(CONVERT(0x{payload} USING utf8mb4),'$[*]' COLUMNS(
   hole VARCHAR(64) PATH '$[0]', x DOUBLE PATH '$[1]', y DOUBLE PATH '$[2]', z DOUBLE PATH '$[3]',
   seq INT PATH '$[4]', rock VARCHAR(160) PATH '$[5]', asset VARCHAR(64) PATH '$[6]',
   t DOUBLE PATH '$[7]', bot DOUBLE PATH '$[8]', surface DOUBLE PATH '$[9]', refpath VARCHAR(255) PATH '$[10]'
 )) j ON b.code=j.hole AND b.x_m=j.x AND b.y_m=j.y AND b.collar_z_m=j.z
 WHERE r.project_id=@project_id AND r.model_version_id=@target_id AND r.source_version_id=@source_id
 AND v.catalog_sha256=UNHEX('0F335CC82A032DEC637B78509FEE294826E237B853BAB0D2FB007A855573C7AA')
 AND NOT EXISTS (SELECT 1 FROM borehole_log_segments old WHERE old.model_version_id=r.model_version_id)
)
SELECT model_version_id,id,seq,rock,asset,t,bot,surface,refpath FROM matched WHERE matched_count=3268;
SELECT ROW_COUNT() AS inserted;
SELECT COUNT(DISTINCT borehole_id),COUNT(*),SUM(top_depth_m<bottom_depth_m) FROM borehole_log_segments
WHERE model_version_id=@target_id;
""", encoding="utf-8")


if __name__ == "__main__":
    main()

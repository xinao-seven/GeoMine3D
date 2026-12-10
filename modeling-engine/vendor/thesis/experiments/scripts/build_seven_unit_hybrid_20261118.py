"""Build the seven-unit scaffold and coal-top-aligned three-facies model."""
import argparse
import hashlib
import json
from pathlib import Path
import sys

import numpy as np
import pandas as pd
from scipy.spatial import cKDTree
from threadpoolctl import threadpool_limits
import pyvista as pv
import trimesh

from build_refined_hybrid_20261117 import ROOT, export_package
from src.modeling.refined_hybrid import (
    Unit, FaciesField, compartment_tets, dump, orient_volume_cells, partition_facies, volume,
)

sys.path.append(str(ROOT / "experiments/validation_20261118/framework/scripts"))
from common import interval_table, load_collars, raw_segments

VERSION = "hybrid_seven_unit_20261118"
SOURCE = ROOT / "experiments/models/deliveries/hybrid_three_facies_20261117"
OUTPUT = SOURCE.parent / VERSION
SELECTED = (0, 1, 2, 3, 4, 5, 6, 9, 10, 11)
BOUNDARIES = ("地表", "风积砂层底", "土层底", "基岩顶部岩段底", "局部煤2-2顶",
              "局部煤2-2底", "煤3-1顶板岩段顶", "煤3-1顶", "煤3-1底", "理论截断底面")
ROCK = (
    (Unit("L03", "基岩顶部岩段", "mixed", "#d9b56f"), ((2, 3),)),
    (Unit("L04", "煤上中段", "mixed", "#8ea6a1"), ((3, 4), (5, 6))),
    (Unit("L05", "煤3-1顶板岩段", "mixed", "#8b9ab7"), ((6, 7),)),
)
FIXED = (
    (Unit("L01", "风积砂层", "explicit", "#ead4aa"), "L01"),
    (Unit("L02", "土层", "explicit", "#ad7954"), "L02"),
    (Unit("C22", "局部煤2-2", "explicit", "#68516e"), "L05"),
    (Unit("L06", "煤3-1", "explicit", "#30343b"), "L10"),
    (Unit("L07", "下伏岩层（理论层）", "explicit", "#8492a1"), "L11"),
)
FACIES = (("砂岩", "#e5b65a"), ("粉砂岩", "#59a8a0"), ("泥岩", "#4a6f9c"))
HORIZONTAL_M, VERTICAL_M, ALPHA, MAX_SLICE_M = 850., 10., .5, 2.


def digest(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def read_geometry(out):
    support = np.load(SOURCE / "data/mesh_support.npz")
    previous = np.load(SOURCE / "data/surfaces.npz")
    selected = list(SELECTED)
    levels = support["surfaces"][selected]
    xy, tri, origin = support["xy"], support["triangles"], support["origin"]
    _, vertex_ids = cKDTree(np.c_[previous["x"], previous["y"]]).query(xy)
    raw = previous["raw"][selected][:, vertex_ids]
    np.testing.assert_allclose(previous["corrected"][selected][:, vertex_ids], levels, atol=1e-8, rtol=0)
    np.savez_compressed(out / "data/mesh_support.npz", xy=xy, triangles=tri, origin=origin,
                        surfaces=levels, boundary_names=BOUNDARIES)
    np.savez_compressed(out / "data/surfaces.npz", x=previous["x"], y=previous["y"],
                        boundary_names=BOUNDARIES, source_indices=SELECTED,
                        **{k: previous[k][selected] for k in ("raw", "projected", "corrected", "std")})
    controls = pd.read_csv(SOURCE / "data/interface_controls.csv")
    controls = controls[controls.interface.isin(selected)].copy()
    controls["source_interface"] = controls.interface
    controls["interface"] = controls.interface.map({i: j for j, i in enumerate(selected)})
    controls.to_csv(out / "data/interface_controls.csv", index=False, encoding="utf-8-sig")
    audit = dict(
        horizontal_nodes=len(xy), triangles=len(tri),
        raw_crossing_nodes=int((np.diff(raw, axis=0) > 1e-8).any(axis=0).sum()),
        raw_gt_1m_crossing_nodes=int((np.diff(raw, axis=0) > 1.).any(axis=0).sum()),
        corrected_crossing_nodes=int((np.diff(levels, axis=0) > 1e-8).any(axis=0).sum()),
        bottom_elevation_m=float(levels[-1].min()), bottom_elevation_range_m=float(np.ptp(levels[-1])),
        coal_top_preserved=bool(np.array_equal(levels[7], support["surfaces"][9])),
        coal_bottom_preserved=bool(np.array_equal(levels[8], support["surfaces"][10])),
    )
    assert audit["corrected_crossing_nodes"] == 0 and audit["bottom_elevation_range_m"] == 0
    return xy, tri, origin, levels, audit


def training(out):
    segments, collars, intervals = raw_segments(), load_collars(), interval_table()
    rows = []
    for seg in segments.itertuples(index=False):
        collar = collars.loc[seg.hole]
        coal = collar.z - intervals.loc[seg.hole, ("top_depth", "L10")]
        count = max(1, int(np.ceil(seg.length_m)))
        depth = seg.top_depth + (np.arange(count) + .5) * seg.length_m / count
        for z in collar.z - depth:
            rows.append((seg.hole, seg.record, collar.x, collar.y, z, z-coal, seg.truth, seg.length_m/count))
    samples = pd.DataFrame(rows, columns=["hole", "record", "x", "y", "z", "u", "facies", "weight"])
    assert (samples.u >= 0.).all()
    np.testing.assert_allclose(samples.weight.sum(), segments.length_m.sum(), atol=1e-8)
    samples.to_csv(out / "data/training_samples.csv", index=False, encoding="utf-8-sig")
    return FaciesField(samples, HORIZONTAL_M, VERTICAL_M, ALPHA, n_classes=3), dict(
        holes=int(samples.hole.nunique()), segments=len(segments), samples=len(samples),
        valid_length_m=float(samples.weight.sum()),
        length_by_facies_m=samples.groupby("facies").weight.sum().tolist(),
    )


def combine(parts):
    return parts[0] if len(parts) == 1 else pv.merge(parts, merge_points=True)


def split_rock(xy, tri, origin, levels, pairs, field, *, coal_index=7):
    shells, materials, stats = [], [[] for _ in FACIES], []
    local = xy - origin[:2]
    for a, b in pairs:
        top, bottom = levels[a]-origin[2], levels[b]-origin[2]
        slices = max(1, int(np.ceil((top-bottom).max() / MAX_SLICE_M)))
        coarse, _ = compartment_tets(local, top, bottom, tri, 1)
        shells.append(coarse)
        tets, _ = compartment_tets(local, top, bottom, tri, slices)
        h = tets.points[:, 2] - np.tile(levels[coal_index]-origin[2], slices+1)
        scores = field.scores(tets.points[:, :2]+origin[:2], h)
        print(f"Partition {a}-{b}: {slices} slices, {tets.n_cells} tetrahedra", flush=True)
        tally = []
        for cls, part in partition_facies(tets, scores).items():
            if not part.n_cells:
                continue
            part = orient_volume_cells(part.triangulate())
            all_scores = np.column_stack([part.point_data[f"score_{i}"] for i in range(3)])
            error = float(np.max(all_scores - all_scores[:, cls, None]))
            if error > 1e-8:
                raise ValueError(f"Invalid winning score: {error:g}")
            part.clear_data()
            part.cell_data["facies"] = np.full(part.n_cells, cls, dtype=np.uint8)
            materials[cls].append(part)
            tally.append(dict(facies=FACIES[cls][0], cells=part.n_cells, volume_m3=volume(part),
                              max_score_violation=error))
        total = volume(coarse)
        residual = abs(sum(row["volume_m3"] for row in tally) - total) / total
        if residual > 2e-5:
            raise ValueError(f"Material volumes do not close over {a}-{b}: {residual:g}")
        stats.append(dict(top=a, bottom=b, slices=slices, volume_m3=total,
                          relative_volume_error=residual, materials=tally))
    return combine(shells), [combine(parts) for parts in materials], stats


def export_mode(out, mode, entries, origin, *, variant=VERSION, notes=None):
    catalog = export_package(out / mode, entries, origin)
    catalog["variant"] = variant
    catalog["notes"] = notes if notes is not None else [
        "七个主体几何单元与单列的局部煤2-2。",
        "煤上基岩三个几何分区共用基于煤3-1顶相对高度的砂岩、粉砂岩、泥岩得分场。",
        "局部煤2-2沿用实测支撑范围及边缘收缩，理论底界为1041 m。",
        "真实比例GLB使用米制局部坐标，z20副本竖向放大20倍。",
    ]
    for layer in catalog["layers"]:
        code = layer["code"]
        layer["scaffold_group"] = f"L{code[1:3]}" if code.startswith("U") else code
    dump(out / mode / "catalog.json", catalog)


def build(out, *, geometry=None, fixed_meshes=None, variant=VERSION, manifest=None,
          rock=ROCK, order=("L01", "L02", "L03", "L04", "C22", "L05", "L06", "L07"),
          coal_index=7, notes=None, readme=None):
    out = out.resolve()
    # Publish into a distinct package; never overwrite the source model.
    if out == SOURCE or SOURCE in out.parents:
        raise ValueError("Output must be separate from the source delivery")
    for sub in ("data", "verification"):
        (out / sub).mkdir(parents=True, exist_ok=True)
    xy, tri, origin, levels, audit = (geometry or read_geometry)(out)
    field, sample_info = training(out)
    explicit = (fixed_meshes(xy, tri, origin, levels) if fixed_meshes else
                {unit.code: (unit, pv.read(SOURCE / f"explicit/vtu/{old}.vtu")) for unit, old in FIXED})
    implicit, domains = {}, {}
    for unit, pairs in rock:
        envelope, mats, stats = split_rock(xy, tri, origin, levels, pairs, field, coal_index=coal_index)
        explicit[unit.code] = (unit, envelope)
        implicit[unit.code] = [(Unit(f"U{unit.code[1:]}F{i+1}", f"{unit.name} · {name}", "implicit", color), mesh)
                               for i, ((name, color), mesh) in enumerate(zip(FACIES, mats))]
        domains[unit.code] = stats
    assert len(set(order)) == len(explicit) and set(order) == set(explicit)
    hybrid = [entry for code in order for entry in (implicit[code] if code in implicit else [explicit[code]])]
    material = [entry for code in order if code in implicit for entry in implicit[code]]
    scaffold = [explicit[code] for code in order]
    volumes = {key: sum(volume(grid) for _, grid in entries)
               for key, entries in (("explicit", scaffold), ("hybrid", hybrid))}
    error = abs(volumes["hybrid"] - volumes["explicit"])/volumes["explicit"]
    assert len(material) == len(FACIES) * len(rock) and error < 2e-5
    for mode, entries in (("explicit", scaffold), ("hybrid", hybrid), ("implicit", material)):
        print(f"Export {mode}: {len(entries)} parts", flush=True)
        export_mode(out, mode, entries, origin, variant=variant, notes=notes)
    scene = trimesh.load(out / "hybrid/model_combined.glb", force="scene")
    scaled = trimesh.load(out / "hybrid/z20/model_combined_z20.glb", force="scene")
    np.testing.assert_allclose(scaled.extents / scene.extents, [1, 1, 20], rtol=1e-6)
    positive = all((g.compute_cell_sizes(length=False, area=False).cell_data["Volume"] > 0).all()
                   for _, g in [*scaffold, *material])
    assert positive
    audit.update(body_objects=dict(explicit=len(scaffold), hybrid=len(hybrid), implicit=len(material)),
                 all_cells_positive=bool(positive), volume_m3=volumes, relative_volume_error=error,
                 z20_scale_verified=True, domains=domains, samples=sample_info,
                 max_score_violation=max(m["max_score_violation"]
                     for domain in domains.values() for part in domain for m in part["materials"]))
    dump(out / "verification/checks.json", audit)
    dump(out / "data/field_config.json", dict(coordinate="h=z-z_coal31_top", horizontal_m=HORIZONTAL_M,
         vertical_m=VERTICAL_M, prior_alpha=ALPHA, nearest_samples=96, max_slice_m=MAX_SLICE_M, samples=sample_info))
    guide = (
        "# 七单元显式骨架与三类岩性融合模型\n\n"
        "七个主体几何单元由风积砂层、土层、基岩顶部岩段、煤上中段、煤3-1顶板岩段、煤3-1及理论下伏岩层组成。"
        "局部煤2-2单列。煤上三个几何分区共享煤顶相对高度得分场。\n\n"
        "explicit 为骨架。hybrid 为完整融合体。implicit 为煤上三类岩性体。各目录提供 GLB 和 VTU。"
        "真实比例模型以米为单位。z20 副本用于竖向20倍展示。\n\n"
        "## 复现\n\n"
        "```powershell\n"
        "D:/anaconda/envs/model_env/python.exe -B experiments/scripts/build_seven_unit_hybrid_20261118.py\n"
        "D:/anaconda/envs/model_env/python.exe -B experiments/scripts/render_seven_unit_hybrid_20261118.py\n"
        "```\n\n"
        "从仓库根目录运行。核验结果见 verification/checks.json，论文图件和剖切数据见 figures/。\n")
    if manifest is None:
        source_files = ["data/mesh_support.npz", "data/surfaces.npz", "data/interface_controls.csv"]
        source_files += [f"explicit/vtu/{old}.vtu" for _, old in FIXED]
        manifest = dict(source=SOURCE.relative_to(ROOT).as_posix(),
                        source_hashes={name: digest(SOURCE / name) for name in source_files},
                        predicted_material_validation="experiments/validation_20261118/refinement/验证报告.md")
    (out / "README.md").write_text(readme if readme is not None else guide, encoding="utf-8")
    dump(out / "manifest.json", dict(version=variant, **manifest))
    print(json.dumps({k: v for k, v in audit.items() if k != "domains"}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=OUTPUT)
    with threadpool_limits(limits=1):
        build(parser.parse_args().out)

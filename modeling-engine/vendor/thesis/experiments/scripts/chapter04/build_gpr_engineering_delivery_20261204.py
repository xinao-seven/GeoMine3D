"""Build the full-data Chapter 3–4 model with the selected validation methods."""

from argparse import ArgumentParser
import json
from pathlib import Path
import shutil
import sys
import warnings

import numpy as np
import pandas as pd
import pyvista as pv
from scipy.interpolate import LinearNDInterpolator, NearestNDInterpolator
from scipy.spatial import cKDTree
from sklearn.exceptions import ConvergenceWarning
from threadpoolctl import threadpool_limits
import trimesh


ROOT = Path(__file__).resolve().parents[3]
VALIDATION = ROOT / "experiments/validation_20261203"
sys.path[:0] = [str(ROOT), str(ROOT / "experiments/scripts"),
                str(VALIDATION / "chapter03_comparison")]

from run_chapter03 import (  # noqa: E402
    BOTTOM, ENGINEERING_RESULTS, FILES, FIVE, XY, Surface, corrections, drill_stack, prepare,
)
from joint_models import FaciesField, SandSiltField  # noqa: E402
from build_five_delivery import BOUNDARIES, ORDER, ROCK, fixed_meshes  # noqa: E402
from build_seven_unit_hybrid_20261118 import (  # noqa: E402
    ALPHA, FACIES, HORIZONTAL_M, MAX_SLICE_M, VERTICAL_M, Unit, digest, dump, export_mode, split_rock, volume,
)


VARIANT = "hybrid_five_unit_gpr_engineering_20261204"
DEFAULT_OUTPUT = ROOT / "experiments/models/deliveries" / VARIANT
SOURCE_INTERFACES = (*FIVE, 11)
NOTES = [
    "五个主体几何单元及单列的局部煤2-2，采用共享200 m TIN。",
    "钻孔直接GPR先拟合并保序，随后以地形更新地表及风积砂层底，以巷道修正煤3-1顶底，再复核层序。",
    "煤上混合域用实测岩段中点，按本次骨架包络裁剪并重算煤顶相对高度后构建三类岩性场，在四面体内按得分切分。下伏理论层计算底高程1041 m。",
    "标准GLB和VTU采用真实比例米制局部坐标，z20副本竖向放大20倍，坐标原点见catalog.json。",
    "GLB用于三维浏览；尖灭与材料接触可出现非流形边，定量剖切和体积使用VTU。",
]


def readme(out):
    path = "experiments/scripts/chapter04/build_gpr_engineering_delivery_20261203.py"
    renderer = "experiments/scripts/chapter04/render_gpr_engineering_delivery_20261203.py"
    (out / "README.md").write_text(
        "# 五单元工程约束骨架及三类岩性融合模型\n\n"
        "- [第3章骨架 GLB](explicit/z20/model_combined_z20.glb)含五个主体单元及局部煤2-2。\n"
        "- [第4章融合 GLB](hybrid/z20/model_combined_z20.glb)将煤上混合层细分为砂岩、粉砂岩、泥岩。\n"
        "- [同位置剖面](preview_section.png)与[融合模型鸟瞰](preview_overview.png)均按竖向20倍显示。\n"
        "- 导入 GeoMine3D 时，分别选择 `explicit/` 或 `hybrid/`。定量剖切和体积用各目录下的 `vtu/`。\n"
        "- `data/` 保存输入来源、煤3-1顶相对高度场配置和保序前后界面。"
        "[几何核验](verification/checks.json)和[导出读回](verification/export_readback.json)记录两套交付的实际检查结果。\n\n"
        + "\n".join(f"- {note}" for note in NOTES)
        + "\n\n第3章采用 `chapter03_comparison` 的 `gpr_both` 流程。第4章采用 `engineering_anchors` "
          "中保留的 SandSiltField。训练样本按本版骨架包络裁剪，训练与查询均以本版模型煤顶为高程零点。"
          "两章均以全量数据构建，核验记录针对本次导出的几何。\n\n"
        + f"构建命令 `python -B {path}`。出图命令 `python -B {renderer}`。\n", encoding="utf-8",
    )


def audit_exports(out):
    audit = {}
    for mode in ("explicit", "hybrid"):
        folder = out / mode
        catalog = json.loads((folder / "catalog.json").read_text(encoding="utf-8"))
        layers = {}
        for row in catalog["layers"]:
            code = row["code"]
            grid = pv.read(folder / "vtu" / f"{code}.vtu")
            volumes = grid.compute_cell_sizes(length=False, area=False).cell_data["Volume"]
            assert grid.n_cells == row["stats"]["cells"] and np.all(volumes > 0), code
            np.testing.assert_allclose(volumes.sum(), row["stats"]["volume_m3"], rtol=1e-10)
            if code.startswith("U04F"):
                np.testing.assert_array_equal(np.unique(grid.cell_data["facies"]), [int(code[-1]) - 1])
            shell = trimesh.load(folder / "shells" / f"{code}_shell.glb", force="scene").to_geometry()
            shell.merge_vertices()
            incidence = np.bincount(shell.edges_unique_inverse)
            open_edges = int((incidence == 1).sum())
            assert open_edges == 0, code
            layers[code] = dict(cells=grid.n_cells, volume_m3=float(volumes.sum()),
                                min_cell_volume_m3=float(volumes.min()), shell_watertight=bool(shell.is_watertight),
                                shell_open_edges=open_edges, shell_nonmanifold_edges=int((incidence > 2).sum()))
        audit[mode] = layers
    shared = [code for code in audit["explicit"] if code in audit["hybrid"]]
    for code in shared:
        for asset in (f"vtu/{code}.vtu", f"{code}.glb", f"shells/{code}_shell.glb"):
            assert digest(out / "explicit" / asset) == digest(out / "hybrid" / asset), asset
    audit["shared_layers_byte_identical"] = shared
    dump(out / "verification/export_readback.json", audit)


def clip_samples(samples, xy, levels, origin):
    """Keep measured midpoints inside the delivered mixed-layer envelope and re-reference height."""
    local = xy - origin[:2]

    def surface_at(points, row):
        linear = LinearNDInterpolator(local, levels[row])
        values = linear(points - origin[:2])
        missing = ~np.isfinite(values)
        if missing.any():
            values[missing] = NearestNDInterpolator(local, levels[row])(points[missing] - origin[:2])
        return values

    coal = surface_at(samples[["x", "y"]].to_numpy(), 5)
    soil = surface_at(samples[["x", "y"]].to_numpy(), 2)
    height = samples.z.to_numpy() - coal
    keep = (height >= 0.) & (samples.z.to_numpy() <= soil)
    clipped = samples.loc[keep].copy()
    clipped["u"] = height[keep]
    return clipped, dict(source=len(samples), source_weight_m=float(samples.weight.sum()),
                         kept=int(len(clipped)), kept_weight_m=float(clipped.weight.sum()),
                         holes=int(clipped.hole.nunique()))


def build(out):
    if (out / "verification/checks.json").exists():
        raise FileExistsError(f"Choose a new output to preserve the completed package: {out}")
    for component in ("data", "verification"):
        (out / component).mkdir(parents=True, exist_ok=True)
    controls, collars, _, _, _, _, samples, _ = prepare()
    with np.load(FILES["mesh"]) as support:
        xy, triangles, origin = (support[key] for key in ("xy", "triangles", "origin"))
    marker_points = controls.loc[controls.source_interface.eq(4) & controls.observed, XY].to_numpy()
    marker_distance = cKDTree(marker_points).query(xy)[0]
    terrain_path = ENGINEERING_RESULTS / "terrain_support.csv"
    road_path = ENGINEERING_RESULTS / "road_support.csv"
    terrain_points, road_points = pd.read_csv(terrain_path), pd.read_csv(road_path)
    terrain = Surface(terrain_points)
    road = Surface(road_points, neighbors=10, softening=55.)

    with warnings.catch_warnings():
        warnings.filterwarnings("ignore", category=ConvergenceWarning)
        _, base, std = drill_stack(controls, "direct", xy, marker_distance, None)
    corrected, raw_corrected = corrections(controls, xy, base, std, marker_distance, terrain, road)
    levels = np.vstack((corrected["both"], np.full(len(xy), BOTTOM)))
    assert len(levels) == len(BOUNDARIES) == len(SOURCE_INTERFACES)
    assert np.isfinite(levels).all() and np.max(np.diff(levels, axis=0)) <= 1e-8
    assert np.allclose(levels[3, marker_distance >= 1800.], levels[4, marker_distance >= 1800.])
    print(f"Chapter 3 surfaces: {len(xy)} nodes, {len(triangles)} triangles, {len(collars)} boreholes", flush=True)

    np.savez_compressed(out / "data/mesh_support.npz", xy=xy, triangles=triangles, origin=origin, surfaces=levels,
                        source_interfaces=SOURCE_INTERFACES)
    np.savez_compressed(out / "data/surfaces.npz", xy=xy, origin=origin, source_interfaces=SOURCE_INTERFACES,
                        drill_only=base, engineering_before_final_order=raw_corrected, final=levels,
                        coal22_marker_distance_m=marker_distance)
    clipped, clip_info = clip_samples(samples, xy, levels, origin)
    clipped.to_csv(out / "data/training_samples.csv", index=False, encoding="utf-8")
    shutil.copyfile(FILES["controls"], out / "data/interface_controls.csv")
    inputs = [FILES[k] for k in ("mesh", "samples", "controls")] + [terrain_path, road_path]
    dump(out / "data/manifest.json", {
        "variant": VARIANT, "interfaces": dict(zip(SOURCE_INTERFACES, BOUNDARIES)), "mesh_spacing_m": 200,
        "method": "chapter03_comparison:gpr_both", "control_holes": len(collars),
        "terrain_support_points": len(terrain_points), "roadway_support_points": len(road_points),
        "source_sha256": {p.relative_to(ROOT).as_posix(): digest(p) for p in inputs},
    })
    sample_info = dict(count=len(clipped), holes=int(clipped.hole.nunique()), weight_m=float(clipped.weight.sum()),
                       source_count=clip_info["source"], source_weight_m=clip_info["source_weight_m"],
                       clip="sample elevation minus model coal3-1 roof, kept between model coal roof and soil bottom")
    dump(out / "data/field_config.json", dict(method="SandSiltField", horizontal_m=HORIZONTAL_M,
        vertical_m=VERTICAL_M, prior_alpha=ALPHA, nearest_samples=96, max_slice_m=MAX_SLICE_M,
        train_height="sample elevation minus model coal3-1 roof elevation",
        query_height="query elevation minus model coal3-1 roof elevation", samples=sample_info))

    explicit = fixed_meshes(xy, triangles, origin, levels)
    (mixed, pairs), = ROCK
    field = SandSiltField(clipped, FaciesField(clipped, HORIZONTAL_M, VERTICAL_M, ALPHA, n_classes=3))
    print(f"Chapter 4 field: {len(clipped)} samples, {sample_info['weight_m']:.2f} m", flush=True)
    envelope, grids, domains = split_rock(xy, triangles, origin, levels, pairs, field, coal_index=5)
    explicit[mixed.code] = mixed, envelope
    materials = [(Unit(f"U04F{i}", name, "implicit", color), grid)
                 for i, ((name, color), grid) in enumerate(zip(FACIES, grids, strict=True), 1)]
    assert all(grid.n_cells > 0 for _, grid in materials)
    scaffold = [explicit[code] for code in ORDER]
    hybrid = [entry for code in ORDER for entry in (materials if code == mixed.code else [explicit[code]])]
    modes = {"explicit": scaffold, "hybrid": hybrid}
    volumes = {mode: sum(volume(grid) for _, grid in entries) for mode, entries in modes.items()}
    residual = abs(volumes["hybrid"] - volumes["explicit"]) / volumes["explicit"]
    assert residual < 2e-5
    for mode, entries in modes.items():
        print(f"Export {mode}: {len(entries)} objects", flush=True)
        export_mode(out, mode, entries, origin, variant=VARIANT, notes=NOTES)
        true_scale = trimesh.load(out / mode / "model_combined.glb", force="scene")
        scaled = trimesh.load(out / mode / "z20/model_combined_z20.glb", force="scene")
        np.testing.assert_allclose(scaled.extents / true_scale.extents, [1., 1., 20.], rtol=1e-6)
    audit_exports(out)

    raw_crossings = np.any(np.diff(raw_corrected, axis=0) > 1e-8, axis=0)
    delta = corrected["both"] - base
    dump(out / "verification/checks.json", dict(
        mesh_nodes=len(xy), mesh_triangles=len(triangles), observed_coal22_markers=len(marker_points),
        before_final_order_crossing_nodes=int(raw_crossings.sum()), after_final_order_crossing_nodes=0,
        interface_difference_from_drill_only_m={name: dict(min=float(row.min()), max=float(row.max()),
            rms=float(np.sqrt(np.mean(row**2)))) for name, row in zip(BOUNDARIES[:-1], delta)},
        object_count={mode: len(entries) for mode, entries in modes.items()}, volume_m3=volumes,
        relative_volume_error=residual, domains=domains, all_cells_positive=True, z20_scale_verified=True,
        material_volume_m3={unit.name: volume(grid) for unit, grid in materials},
        cell_count={mode: sum(grid.n_cells for _, grid in entries) for mode, entries in modes.items()},
    ))
    dump(out / "verification/materials.json", dict(
        training=dict(samples=sample_info["count"], holes=sample_info["holes"],
                      valid_length_m=round(sample_info["weight_m"], 2),
                      source_samples=clip_info["source"], source_length_m=round(clip_info["source_weight_m"], 2),
                      length_by_facies_m=[round(float(v), 2) for v in
                                          clipped.groupby("facies").weight.sum().reindex([0, 1, 2]).tolist()]),
        compartments=domains,
        facies_volume_1e8_m3={unit.name: round(volume(grid) / 1e8, 6) for unit, grid in materials},
        total_material_volume_1e8_m3=round(sum(volume(grid) for _, grid in materials) / 1e8, 6)))
    readme(out)
    print(f"Verified relative volume residual {residual:.3e}. Delivery: {out}", flush=True)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUTPUT)
    with threadpool_limits(limits=1):
        build(parser.parse_args().out.resolve())

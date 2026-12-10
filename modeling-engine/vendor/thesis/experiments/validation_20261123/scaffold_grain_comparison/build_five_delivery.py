"""Build the five-unit refit with an embedded local coal marker and three facies."""
import sys

import numpy as np
from scipy.spatial import cKDTree
from threadpoolctl import threadpool_limits

from run_comparison import (BOTTOM, CONTROLS, FIVE, INTERVAL_STATES, MESH_SUPPORT, OUT, ROOT,
                            cleaned_controls, fit_stack, project_five, retained_controls)
from build_seven_unit_hybrid_20261118 import FIXED, Unit, build, digest
from src.modeling.prism_model_builder import PrismModel
from src.modeling.refined_hybrid import orient_volume_cells

VERSION = "hybrid_five_unit_three_facies_20261123"
DESTINATION = ROOT / "experiments/models/deliveries" / VERSION
SOURCE = DESTINATION.with_name("hybrid_seven_unit_isotropic_20261123")
BOUNDARIES = ("地表", "风积砂层底", "土层底", "局部煤2-2顶", "局部煤2-2底",
              "煤3-1顶", "煤3-1底", "理论截断底面")
ROCK = ((Unit("L04", "煤上混合层", "mixed", "#65988f"), ((2, 3), (4, 5))),)
ORDER = ("L01", "L02", "L04", "C22", "L06", "L07")


def predict_geometry(source, query, *, strict_floor=True):
    controls = retained_controls(source)
    raw, std, trend = fit_stack(controls, query, "shared", "matern")
    markers = source[source.interface.eq(4) & source.observed][["x", "y"]]
    distances = cKDTree(markers).query(query)[0]
    if not strict_floor:
        raw[-2:] = np.maximum(raw[-2:], BOTTOM + .150001)
    return project_five(raw, std, distances), std, trend


def geometry(out):
    source = cleaned_controls()
    with np.load(SOURCE / "data/surfaces.npz") as fine, np.load(MESH_SUPPORT) as support:
        query = np.c_[fine["x"], fine["y"]]
        xy, tri, origin = (support[k] for k in ("xy", "triangles", "origin"))
    (raw, projected, corrected), std, trend = predict_geometry(source, query)
    distance, ids = cKDTree(query).query(xy)
    assert distance.max() < 1e-8
    assert np.array_equal(raw[[5, 6]], corrected[[5, 6]])
    levels = corrected[:, ids]
    sd = np.vstack((std, np.zeros(len(query))))
    np.savez_compressed(out / "data/surfaces.npz", x=query[:, 0], y=query[:, 1],
                        source_indices=(*FIVE, -1), boundary_names=BOUNDARIES, raw=raw,
                        projected=projected, corrected=corrected, std=sd)
    np.savez_compressed(out / "data/mesh_support.npz", xy=xy, triangles=tri, origin=origin,
                        surfaces=levels, boundary_names=BOUNDARIES)
    np.savez_compressed(out / "data/shallow_decomposition.npz", xy=xy, mean=raw[[1, 2]][:, ids],
                        trend=trend[[1, 2]][:, ids], surface=[1, 2])
    retained_controls(source).to_csv(out / "data/interface_controls.csv", index=False, encoding="utf-8-sig")
    reverse = np.diff(raw[:, ids], axis=0)
    audit = dict(horizontal_nodes=len(xy), triangles=len(tri), fitted_surfaces=7, active_surfaces=7,
                 raw_crossing_nodes=int((reverse > 1e-8).any(axis=0).sum()),
                 raw_gt_1m_crossing_nodes=int((reverse > 1.).any(axis=0).sum()),
                 corrected_crossing_nodes=int((np.diff(levels, axis=0) > 1e-8).any(axis=0).sum()),
                 bottom_elevation_m=BOTTOM, bottom_elevation_range_m=float(np.ptp(levels[-1])),
                 coal_top_preserved=True, coal_bottom_preserved=True,
                 coal22_supported_change=int((levels[3] - levels[4] > 1e-8).sum()),
                 coal_bottom_training_controls=157, coal_bottom_excluded=25,
                 minimum_coal_bottom_m=float(levels[6].min()))
    return xy, tri, origin, levels, audit


def fixed_meshes(xy, triangles, origin, levels):
    limits = dict(L01=(0, 1), L02=(1, 2), C22=(3, 4), L06=(5, 6), L07=(6, 7))
    entries = {}
    for unit, _ in FIXED:
        model = PrismModel(xy-origin[:2], levels[list(limits[unit.code])]-origin[2],
                           simplices=triangles, pinchout_threshold_m=1e-7)
        entries[unit.code] = unit, orient_volume_cells(model.layers[0].volume_grid)
    return entries


def main():
    notes = ["五个主体几何单元，局部煤2-2为混合层内的独立煤体。",
             "主模型的煤上混合层由砂岩、粉砂岩、泥岩三个材料体表达。",
             "真实比例GLB采用米制局部坐标，z20副本竖向放大20倍。"]
    readme = ("# 五单元显式骨架与三类岩性融合模型\n\n" + "\n".join(notes) +
              "\n\n浏览、剖切与分析请导入 hybrid 文件夹。explicit 为骨架，implicit 为三类岩性。"
              "理论下伏层计算底面为1041 m。\n\n几何核验见 verification，折外结果为 "
              "experiments/validation_20261123/scaffold_grain_comparison 的 five_refit。\n")
    files = [CONTROLS, INTERVAL_STATES, MESH_SUPPORT, SOURCE / "data/surfaces.npz", OUT / "run_comparison.py"]
    manifest = dict(gp_kernel="isotropic Matérn 3/2", fit_variant="five_refit",
                    source_hashes={p.relative_to(ROOT).as_posix(): digest(p) for p in files},
                    source_interface_indices=FIVE, coal22_marker_radius_m=1800,
                    geometry_validation="experiments/validation_20261123/scaffold_grain_comparison/interface_metrics.csv")
    with threadpool_limits(limits=1):
        build(DESTINATION, geometry=geometry, fixed_meshes=fixed_meshes, rock=ROCK,
              order=ORDER, coal_index=5, variant=VERSION, notes=notes, readme=readme, manifest=manifest)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()

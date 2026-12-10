"""Build the contact-anchored explicit/five-facies visualization prototype.

Run: D:/anaconda/envs/model_env/python.exe -B -u experiments/scripts/build_refined_hybrid_20261117.py
Old five-unit inputs and deliveries are read-only. No precision claim is made.
"""
from __future__ import annotations

import argparse
import gc
import hashlib
import importlib.metadata
import json
from pathlib import Path
import sys
import time
import warnings

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT))

import numpy as np
import pandas as pd
import pyvista as pv
import trimesh
from scipy.spatial import Delaunay, cKDTree
from sklearn.gaussian_process import GaussianProcessRegressor
from sklearn.gaussian_process.kernels import ConstantKernel, Matern, WhiteKernel
from threadpoolctl import threadpool_limits

from src.modeling.prism_model_builder import PrismModel
from src.modeling.refined_hybrid import (
    UNITS, FACIES, MIXED, Unit, FiveFaciesField, load_inputs, build_columns,
    training_samples, project_surfaces, compartment_tets, partition_facies,
    volume, surface_mesh, dump, orient_volume_cells,
)

DEFAULT_OUT = ROOT / "experiments/models/deliveries/hybrid_refined_20261117"
OLD_SURFACES = ROOT / "experiments/models/deliveries/hybrid5_complete_20261114/data/explicit_surfaces.npz"


def predict_surfaces(depths, observed, collars, xy):
    """Same shared planar trend + per-contact XY-ARD residual family as baseline."""
    train_xy = collars[["x", "y"]].to_numpy(float)
    center = train_xy.mean(axis=0)
    elevation = collars.z.to_numpy()[None, :] - depths
    interface, hole = np.where(observed)
    design = np.zeros((len(hole), len(depths)+2))
    design[np.arange(len(hole)), interface] = 1
    design[:, -2:] = (train_xy[hole]-center)/1000
    coef = np.linalg.lstsq(design, elevation[interface, hole], rcond=None)[0]
    means, deviations, models = [], [], []
    for i in range(len(depths)):
        keep = observed[i]
        trend_train = coef[i] + ((train_xy[keep]-center)/1000) @ coef[-2:]
        trend_query = coef[i] + ((xy-center)/1000) @ coef[-2:]
        kernel = ConstantKernel(1., (1e-3, 1e3))*Matern([800., 800.], (20., 20000.), nu=1.5)
        gp = GaussianProcessRegressor(kernel=kernel + WhiteKernel(.05, (1e-8, 1e2)),
                                      normalize_y=True, alpha=1e-6, random_state=20261117)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", category=UserWarning)
            gp.fit(train_xy[keep], elevation[i, keep]-trend_train)
        pred, std = [], []
        for start in range(0, len(xy), 2048):
            m, s = gp.predict(xy[start:start+2048], return_std=True)
            pred.append(m)
            std.append(s)
        means.append(trend_query+np.concatenate(pred))
        deviations.append(np.concatenate(std))
        models.append(dict(interface_index=i, measured_controls=int(keep.sum()), kernel=str(gp.kernel_)))
        print(f"Surface {i+1:02d}/{len(depths)} controls={keep.sum()}", flush=True)
    return np.asarray(means), np.asarray(deviations), models


def projection_stats(raw, projected, corrected):
    t = raw[:-1]-raw[1:]
    change = projected-raw
    return dict(raw_crossing_pairs=int((t < -1e-7).sum()),
                raw_crossing_nodes=int((t < -1e-7).any(axis=0).sum()),
                raw_crossing_node_fraction=float((t < -1e-7).any(axis=0).mean()),
                raw_minimum_thickness_m=float(t.min()),
                projection_changed_nodes=int((abs(change)>1e-7).any(axis=0).sum()),
                projection_maximum_shift_m=float(abs(change).max()),
                projection_rms_shift_m=float(np.sqrt(np.mean(change**2))),
                corrected_crossing_pairs=int(((corrected[:-1]-corrected[1:]) < -1e-7).sum()),
                corrected_zero_thickness_pairs=int((abs(np.diff(corrected, axis=0)) < 1e-8).sum()))


def to_trimesh(mesh, color):
    from matplotlib.colors import to_rgba
    mesh = mesh.triangulate()
    tm = trimesh.Trimesh(vertices=mesh.points.copy(), faces=mesh.faces.reshape(-1, 4)[:, 1:], process=False)
    tm.visual.face_colors = (np.array(to_rgba(color))*255).astype(np.uint8)
    return tm


def export_package(folder, entries, origin, render_entries=None):
    """Write the repository's canonical import contract and independent GLB copies."""
    folder.mkdir(parents=True, exist_ok=True)
    (folder/"shells").mkdir(exist_ok=True)
    (folder/"vtu").mkdir(exist_ok=True)
    (folder/"z20").mkdir(exist_ok=True)
    scene, scene20, layers = trimesh.Scene(), trimesh.Scene(), []
    for unit, grid in entries:
        if not grid.n_cells:
            continue
        shell = surface_mesh(grid)
        tm = to_trimesh(shell, unit.color)
        tm.export(folder/"shells"/f"{unit.code}_shell.glb")
        render = render_entries.get(unit.code) if render_entries else None
        display = to_trimesh(render, unit.color) if render is not None else tm
        display.export(folder/f"{unit.code}.glb")
        grid.save(folder/"vtu"/f"{unit.code}.vtu")
        scene.add_geometry(tm, node_name=unit.code, geom_name=unit.code)
        scaled = tm.copy()
        scaled.vertices[:, 2] *= 20
        scene20.add_geometry(scaled, node_name=unit.code, geom_name=unit.code)
        scaled.export(folder/"z20"/f"{unit.code}_z20.glb")
        layers.append(dict(code=unit.code, index=len(layers)+1, name_cn=unit.name,
                           kind=unit.kind, color_hex=unit.color,
                           bounds_local=dict(min=display.bounds[0].tolist(), max=display.bounds[1].tolist()),
                           display_bounds_local=dict(min=display.bounds[0].tolist(), max=display.bounds[1].tolist()),
                           shell_bounds_local=dict(min=tm.bounds[0].tolist(), max=tm.bounds[1].tolist()),
                           stats=dict(cells=grid.n_cells, volume_m3=volume(grid),
                                      surface_triangles=len(tm.faces), render_triangles=len(display.faces)),
                           glb=dict(path=f"{unit.code}.glb"),
                           shell_glb=dict(path=f"shells/{unit.code}_shell.glb")))
    scene.export(folder/"model_combined.glb")
    scene20.export(folder/"z20/model_combined_z20.glb")
    catalog = dict(schema_version="1.0", variant="contact_refined_visual_prototype_20261117",
                   units="m; Z-up; stored at true vertical scale", layers=layers,
                   origin_restore=dict(x_origin_m=float(origin[0]), y_origin_m=float(origin[1]),
                                       z_origin_m=float(origin[2]), display_recommendation=dict(z_scale=20)),
                   notes=["接触位置与邻接岩性约束的细化原型；预测精度尚未评估",
                          "煤2-2仅在实测支持距离包络内生成，其边缘收缩为可视化假设",
                          "多材料接触面为分片线性切分；不声明为有限元共形网格",
                          "bounds_local/display_bounds_local对应逐层渲染文件；shell_bounds_local对应真实分析壳。显式渲染壁含0.05m显示间隙；组合模型和分析体无该间隙。"])
    dump(folder/"catalog.json", catalog)
    reread = trimesh.load(folder/"model_combined.glb", force="scene")
    if set(reread.geometry) != {u.code for u, g in entries if g.n_cells}:
        raise ValueError(f"Export lost scene objects in {folder}")
    if not np.allclose(reread.bounds, scene.bounds, atol=.003, rtol=0):
        raise ValueError("GLB bounds changed")
    return catalog


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    parser.add_argument("--mesh-stride", type=int, default=2)
    parser.add_argument("--vertical-step", type=float, default=2.)
    parser.add_argument("--marker-radius", type=float, default=1800.)
    parser.add_argument("--pinchout", type=float, default=.15)
    parser.add_argument("--horizontal-scale", type=float, default=850.)
    parser.add_argument("--relative-scale", type=float, default=.10)
    parser.add_argument("--prior-alpha", type=float, default=.5)
    parser.add_argument("--reuse-surfaces", action="store_true")
    parser.add_argument("--skip-preview", action="store_true")
    args = parser.parse_args()
    if args.mesh_stride < 1 or min(args.vertical_step, args.marker_radius, args.horizontal_scale, args.relative_scale) <= 0:
        parser.error("Scales/stride must be positive")
    started = time.time()
    out = args.out.resolve()
    for part in ("data", "verification"):
        (out/part).mkdir(parents=True, exist_ok=True)
    raw, old, collars, markers, source_meta = load_inputs(ROOT)
    columns, depth, observed, states, marker_offset = build_columns(raw, old, collars, markers)
    columns.to_csv(out/"data/intervals_refined.csv", index=False, encoding="utf-8-sig")
    states.to_csv(out/"data/borehole_states.csv", index=False, encoding="utf-8-sig")
    samples, audit = training_samples(raw, columns, collars)
    samples.to_csv(out/"data/training_samples.csv", index=False, encoding="utf-8-sig")
    audit.to_csv(out/"data/facies_record_audit.csv", index=False, encoding="utf-8-sig")
    controls = []
    for i in range(len(depth)):
        for j, hole in enumerate(collars.index):
            controls.append(dict(hole=hole, interface=i, x=collars.iloc[j].x,
                                 y=collars.iloc[j].y, z=collars.iloc[j].z-depth[i,j],
                                 observed=bool(observed[i,j])))
    pd.DataFrame(controls).to_csv(out/"data/interface_controls.csv", index=False, encoding="utf-8-sig")
    baseline = np.load(OLD_SURFACES, allow_pickle=True)
    xy = np.c_[baseline["x"], baseline["y"]]
    side = int(round(np.sqrt(len(xy))))
    assert side*side == len(xy)
    key = out/"data/surfaces.npz"
    # Cache must match inputs, contact rules, and ALL surface-affecting settings.
    signature = hashlib.sha256(depth.tobytes()+observed.tobytes()+xy.tobytes()+
        Path(__file__).read_bytes()+(ROOT/"src/modeling/refined_hybrid.py").read_bytes()+
        str((args.marker_radius, args.pinchout)).encode()).hexdigest()
    if args.reuse_surfaces and key.exists():
        cached = np.load(key)
        if str(cached["signature"]) != signature:
            raise ValueError("Surface cache settings/source mismatch; omit --reuse-surfaces")
        means, std, projected, corrected = [cached[k] for k in ("raw", "std", "projected", "corrected")]
        fits = json.loads((out/"data/surface_fits.json").read_text(encoding="utf-8"))
    else:
        means, std, fits = predict_surfaces(depth, observed, collars, xy)
        untapered = means.copy()
        markerxy = collars.loc[states.loc[states.coal22_state.eq("observed"), "hole"], ["x", "y"]].to_numpy()
        distance = cKDTree(markerxy).query(xy)[0]
        center = (means[4]+means[5])/2
        thickness = means[4]-means[5]
        taper = np.maximum(0., 1-(distance/args.marker_radius)**2)**2
        means[4], means[5] = center + thickness*taper/2, center-thickness*taper/2
        np.savez_compressed(out/"data/coal22_support.npz", distance_m=distance, taper=taper,
                            radius_m=args.marker_radius, supported=distance < args.marker_radius)
        sensitivity = []
        for radius in sorted(set([1200., args.marker_radius, 2400.])):
            t = np.maximum(0., 1-(distance/radius)**2)**2
            sensitivity.append(dict(radius_m=radius, supported_nodes=int((t>0).sum()),
                                    mean_positive_candidate_thickness_m=float(np.maximum(thickness*t, 0).mean())))
        dump(out/"verification/coal22_radius_sensitivity.json", sensitivity)
        projected, corrected = project_surfaces(means, std, pinchout=args.pinchout, fixed_indices=(9, 10))
        # The marker footprint is a hard support constraint. Projection can
        # otherwise reopen a zero-thickness marker when neighbours cross.
        outside = distance >= args.marker_radius
        corrected[4, outside] = corrected[5, outside]
        np.savez_compressed(key, x=xy[:,0], y=xy[:,1], raw=means, std=std,
                            projected=projected, corrected=corrected,
                            gp_mean_untapered=untapered, tapered_mean=means,
                            names=np.array([u.name for u in UNITS]), signature=signature)
        dump(out/"data/surface_fits.json", fits)
    current = projection_stats(means, projected, corrected)
    old_raw = baseline["raw"] if "raw" in baseline else baseline["corrected"]
    old_projected = baseline["projected"] if "projected" in baseline else baseline["corrected"]
    dump(out/"verification/projection.json", dict(refined=current,
         baseline_five_units=projection_stats(old_raw, old_projected, baseline["corrected"])))
    pd.DataFrame([dict(interface=i, measured_controls=int(observed[i].sum()),
                       fixed_anchor=i in (0, 9, 10),
                       outer_truncation_may_collapse=i == 14,
                       maximum_shift_m=float(abs(projected[i]-means[i]).max()),
                       rms_shift_m=float(np.sqrt(np.mean((projected[i]-means[i])**2))))
                  for i in range(len(means))]).to_csv(out/"verification/projection_by_interface.csv", index=False)
    print("Projection", json.dumps(current), flush=True)
    idx = np.arange(side*side).reshape(side, side)[::args.mesh_stride, ::args.mesh_stride].ravel()
    mesh_xy, levels = xy[idx], corrected[:, idx]
    origin = np.array([xy[:,0].mean(), xy[:,1].mean(), float(baseline["corrected"].mean())])
    local_xy = mesh_xy-origin[:2]
    tri = Delaunay(local_xy).simplices
    planar = local_xy[tri]
    areas = abs((planar[:,1,0]-planar[:,0,0])*(planar[:,2,1]-planar[:,0,1])-
                (planar[:,2,0]-planar[:,0,0])*(planar[:,1,1]-planar[:,0,1]))/2
    np.savez_compressed(out/"data/mesh_support.npz", xy=mesh_xy, surfaces=levels,
                        triangles=tri, origin=origin)
    explicit, fusion, implicit, rendering = [], [], [], {}
    geometry_audit, facies_audit, field_meta = [], [], []
    shared_train = samples[samples.region.isin((3, 5))].copy()
    shared_train["u"] = shared_train.u_shared
    shared_upper_field = FiveFaciesField(shared_train, args.horizontal_scale, args.relative_scale, args.prior_alpha)
    for i, unit in enumerate(UNITS):
        thick = levels[i]-levels[i+1]
        analytic = float(np.sum(areas*thick[tri].mean(axis=1)))
        if thick.max() <= 1e-8:
            geometry_audit.append(dict(code=unit.code, name=unit.name, kind=unit.kind,
                                       volume_m3=0., grid_volume_m3=0., cells=0))
            continue
        model = PrismModel(local_xy, levels[i:i+2]-origin[2], simplices=tri,
                           pinchout_threshold_m=1e-7)
        layer = model.layers[0]
        grid = orient_volume_cells(layer.volume_grid)
        explicit.append((unit, grid))
        rendering[unit.code] = layer.render_mesh
        measured = volume(grid)
        if abs(measured-analytic)/max(analytic, 1) > 2e-6:
            raise ValueError(f"Explicit layer volume differs: {unit.name}")
        geometry_audit.append(dict(code=unit.code, name=unit.name, kind=unit.kind,
                                   volume_m3=analytic, grid_volume_m3=measured, cells=grid.n_cells,
                                   minimum_thickness_m=float(thick.min()),
                                   median_thickness_m=float(np.median(thick)),
                                   maximum_thickness_m=float(thick.max()),
                                   zero_thickness_nodes=int((thick<1e-8).sum())))
        if unit.kind != "mixed":
            fusion.append((unit, grid))
            continue
        train = samples[samples.region.eq(i)]
        field = shared_upper_field if i in (3, 5) else FiveFaciesField(
            train, args.horizontal_scale, args.relative_scale, args.prior_alpha)
        slices = max(4, min(48, int(np.ceil(np.quantile(thick[thick>1e-8], .95)/args.vertical_step))))
        tets, u = compartment_tets(local_xy, levels[i]-origin[2], levels[i+1]-origin[2], tri, slices)
        print(f"Partition {unit.name}: {slices} slices, {tets.n_cells} tetrahedra", flush=True)
        if i in (3, 5):
            combined_top = np.tile(levels[3]-origin[2], slices+1)
            combined_bottom = np.tile(levels[6]-origin[2], slices+1)
            u = (combined_top-tets.points[:,2]) / np.maximum(combined_top-combined_bottom, 1e-8)
        scores = field.scores(tets.points[:,:2]+origin[:2], u)
        pieces = partition_facies(tets, scores)
        field_meta.append(dict(region=i, code=unit.code, name=unit.name, samples=len(train),
                               prior=field.prior.tolist(), slices=slices,
                               field_scope="shared_upper_and_middle" if i in (3, 5) else "lower",
                               maximum_vertical_step_m=float(thick.max()/slices)))
        region_volume = 0.
        for c, part in pieces.items():
            if not part.n_cells:
                continue
            # Repeated scalar clips can create warped hexahedral slivers. Use
            # tetrahedra for a unique signed-volume and orientation convention.
            part = orient_volume_cells(part.triangulate())
            if not part.n_cells:
                continue
            class_scores = np.c_[tuple(part.point_data[f"score_{j}"] for j in range(5))]
            violation = float((class_scores-class_scores[:, c, None]).max())
            if violation > 1e-8:
                raise ValueError(f"Clipped material violates score competition: {i}/{c}: {violation}")
            # Remove score arrays from final cells to keep interoperability files small.
            size = volume(part)
            if size <= 1e-8:
                continue
            region_volume += size
            part.clear_data()
            part.cell_data["facies"] = np.full(part.n_cells, c, np.uint8)
            part.cell_data["region"] = np.full(part.n_cells, i, np.uint8)
            name = Unit(f"U{i:02d}F{c+1}", f"{unit.name} · {FACIES[c].name}", "implicit", FACIES[c].color)
            fusion.append((name, part))
            implicit.append((name, part))
            facies_audit.append(dict(region=i, facies=c, code=name.code, name=name.name,
                                      volume_m3=size, cells=part.n_cells,
                                      maximum_score_violation=violation,
                                      minimum_signed_cell_volume_m3=float(part.compute_cell_sizes(
                                          length=False, area=False).cell_data["Volume"].min())))
        difference = abs(region_volume-analytic)/max(analytic, 1)
        if difference > 2e-5:
            raise ValueError(f"Facies partition volume not closed: {unit.name} {difference}")
        geometry_audit[-1]["partition_volume_relative_error"] = difference
        del tets, scores, pieces, model
        gc.collect()
    print("Export explicit, hybrid, implicit packages", flush=True)
    catalog_e = export_package(out/"explicit", explicit, origin, rendering)
    catalog_h = export_package(out/"hybrid", fusion, origin, rendering)
    catalog_i = export_package(out/"implicit", implicit, origin)
    pd.DataFrame(geometry_audit).to_csv(out/"verification/explicit_geometry.csv", index=False, encoding="utf-8-sig")
    pd.DataFrame(facies_audit).to_csv(out/"verification/facies_geometry.csv", index=False, encoding="utf-8-sig")
    dump(out/"data/field_config.json", dict(horizontal_scale_m=args.horizontal_scale,
         relative_coordinate_scale=args.relative_scale, prior_alpha=args.prior_alpha,
         grain_inference="unqualified sandstone -> nearest qualified sandstone within same hole and same compartment; audited",
         upper_middle_continuity="shared field in one cap-to-roof relative coordinate; virtual separator creates no field discontinuity",
         compartments=field_meta))
    expected = sum(x["volume_m3"] for x in geometry_audit)
    actual = sum(volume(g) for _, g in fusion)
    if abs(expected-actual)/expected > 2e-5:
        raise ValueError("Whole-model volume not closed")
    total_per_class = {f.name: float(sum(r["volume_m3"] for r in facies_audit if r["facies"] == c))
                       for c, f in enumerate(FACIES)}
    if not all(v>0 for v in total_per_class.values()):
        raise ValueError("A requested facies disappeared from the entire model")
    verify = dict(no_negative_thickness=bool(np.diff(corrected, axis=0).max() <= 1e-8),
                  original_raw_coal_positive_holes=int(states.main_coal_measured.sum()),
                  named_coal22_holes=int(states.coal22_state.eq("observed").sum()),
                  unrecorded_coal22_is_not_absence=True,
                  explicit_layers_preserved_in_hybrid=all(
                      np.array_equal(g.points, dict((u.code, g) for u,g in fusion)[u.code].points)
                      for u,g in explicit if u.kind=="explicit"),
                  total_volume_m3=expected, hybrid_volume_m3=actual,
                  total_volume_relative_error=abs(expected-actual)/expected,
                  five_facies_volume_m3=total_per_class,
                  all_glb_scenes_independently_reloaded=True,
                  main_coal_contacts_fixed_during_projection=bool(np.array_equal(means[[9,10]], corrected[[9,10]])),
                  all_delivered_volume_cells_positive=all(bool((g.compute_cell_sizes(
                      length=False, area=False).cell_data["Volume"] > 0).all()) for _,g in [*explicit,*implicit]),
                  accuracy_evaluated=False, precision_claim="none; visualization prototype")
    if not verify["main_coal_contacts_fixed_during_projection"] or not verify["all_delivered_volume_cells_positive"]:
        raise ValueError("Fixed coal contact or positive-cell-volume verification failed")
    dump(out/"verification/checks.json", verify)
    if not args.skip_preview:
        from render_refined_hybrid_20261117 import render
        render(out, explicit, fusion, origin, mesh_xy, levels, means, projected, xy)
    manifest = dict(version="hybrid_refined_20261117", explicit_units=len(UNITS),
                    deterministic_contact_packages=len(UNITS)-len(MIXED), mixed_domains=len(MIXED),
                    facies=[f.name for f in FACIES], boreholes=len(collars),
                    mesh_stride=args.mesh_stride, surface_grid_spacing_m=100,
                    mesh_grid_spacing_m=100*args.mesh_stride, pinchout_m=args.pinchout,
                    vertical_target_step_m=args.vertical_step, marker_radius_m=args.marker_radius,
                    marker_virtual_offset_above_coal31_top_m=marker_offset,
                    source_sha256=source_meta["source_sha256"],
                    raw_inventory_sha256=hashlib.sha256((ROOT/"experiments/reports/analysis/raw_stratification_rules_20261113/raw_interval_inventory.csv").read_bytes()).hexdigest(),
                    software={p: importlib.metadata.version(p) for p in ("numpy", "scipy", "pandas", "scikit-learn", "pyvista", "trimesh")},
                    projection=current, verification=verify, build_seconds=time.time()-started)
    dump(out/"manifest.json", manifest)
    print(json.dumps(dict(output=str(out), seconds=manifest["build_seconds"], verification=verify), ensure_ascii=False), flush=True)


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    with threadpool_limits(limits=1):
        main()

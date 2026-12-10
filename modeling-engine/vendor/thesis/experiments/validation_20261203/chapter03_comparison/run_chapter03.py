"""Conventional controls and engineering-source ablations for Chapter 3."""

from argparse import ArgumentParser
from pathlib import Path
import sys
from time import perf_counter
import warnings

import numpy as np
import pandas as pd
from scipy.spatial import Delaunay, cKDTree
from sklearn.exceptions import ConvergenceWarning
from threadpoolctl import threadpool_limits


HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "anchor_timing"))
from compare_timing import (  # noqa: E402
    BOTTOM, ENGINEERING_RESULTS, FILES, FIVE, HERE as ANCHOR_DIR, PROTOCOLS, ROOT, SAND, SURFACES, XY,
    Surface, assignments, available_road, drill_stack, ordered, prepare, project_five, road_geometry,
    robust_cell_points, terrain_geometry, weights_at_holes,
)
from explicit import REMLKriging, idw  # noqa: E402


TRADITIONAL = ("idw", "ok", "uk")
GPR_ARMS = ("gpr", "gpr_terrain", "gpr_road", "gpr_both", "gpr_road_blind")
ALL_ARMS = (*TRADITIONAL, *GPR_ARMS, *(name + "_both" for name in TRADITIONAL))


def conventional(src, mesh, std, marker):
    out = {name: [] for name in TRADITIONAL}
    for source in FIVE:
        obs = src[src.source_interface.eq(source) & src.observed]
        x, z = obs[XY].to_numpy(), obs.z.to_numpy()
        out["idw"].append(idw(x, z, mesh))
        for name, linear in [("ok", False), ("uk", True)]:
            fitted = REMLKriging(linear=linear).fit(x, z)
            assert fitted.diagnostic["converged"], (source, name, fitted.diagnostic)
            out[name].append(fitted.predict(mesh))
    for name, estimates in out.items():
        raw = np.asarray(estimates)
        raw[-2:] = np.maximum(raw[-2:], BOTTOM + .150001)
        out[name] = project_five(raw, std, marker)[2][:-1]
    return out


def corrections(src, mesh, start, std, marker, terrain, road, blind=None):
    near, uncertainty, _ = terrain_geometry(terrain, src, mesh, start, std)
    deep, _ = road_geometry(road, src, mesh, start)
    same_ground = start.copy()
    same_ground[:2] = near[:2]
    same_coal = start.copy()
    same_coal[-2:] = deep[-2:]
    both = same_ground.copy()
    both[-2:] = deep[-2:]
    changed_std = std.copy()
    changed_std[SAND] = uncertainty[SAND]
    output = {"terrain": ordered(same_ground, changed_std, marker), "road": ordered(same_coal, std, marker),
              "both": ordered(both, changed_std, marker)}
    if blind is not None:
        blind_deep, _ = road_geometry(blind, src, mesh, start)
        blind_both = same_ground.copy()
        blind_both[-2:] = blind_deep[-2:]
        output["road_blind"] = ordered(blind_both, changed_std, marker)
    return output, both


def run_fold(protocol, fold, bundle, layout, mesh, origin, tin, terrain, road, road_raw):
    controls, collars, truth, *_ = bundle
    main = layout[layout.role.eq("main")]
    held = sorted(main.loc[main.fold.eq(fold), "hole"])
    train = set(main.hole).difference(held)
    src = controls[controls.hole.isin(train)]
    xy_test = collars.loc[held, XY].to_numpy()
    vertices, weights = weights_at_holes(tin, origin, xy_test)
    marker = cKDTree(src.loc[src.source_interface.eq(4) & src.observed, XY].to_numpy()).query(mesh)[0]
    nearby_road = available_road(road_raw, protocol, held, collars, main)
    blind_pts, _ = robust_cell_points(nearby_road, 160., 18.)
    blind = Surface(blind_pts, neighbors=10, softening=55.)
    _, gpr, std = drill_stack(src, "direct", mesh, marker, None)
    ablation, raw_both = corrections(src, mesh, gpr, std, marker, terrain, road, blind)
    stars = {"gpr": gpr, **{f"gpr_{key}": val for key, val in ablation.items()}}
    traditional = conventional(src, mesh, std, marker)
    stars.update(traditional)
    for name, baseline in traditional.items():
        fixed, _ = corrections(src, mesh, baseline, std, marker, terrain, road)
        stars[name + "_both"] = fixed["both"]
    assert set(stars) == set(ALL_ARMS)

    # Independent replay of the chosen engineering candidate, with and without nearby road data.
    for method, folder, timing in [("gpr", "all_gpr_soil", "base"), ("gpr_both", "all_gpr_soil", "late"),
                                   ("gpr_road_blind", "all_gpr_buffered", "late")]:
        archive = pd.read_csv(ANCHOR_DIR / "results" / folder / protocol / f"fold_{fold}.csv")
        previous = archive[archive.trend.eq("direct") & archive.timing.eq(timing)].set_index("hole").loc[held]
        estimate = np.einsum("kij,ij->ik", stars[method][:, vertices], weights)
        np.testing.assert_allclose(estimate, previous[[f"z{i}" for i in FIVE]], atol=1e-7, rtol=0.)
    rows = []
    for arm, levels in stars.items():
        assert np.isfinite(levels).all() and np.diff(levels, axis=0).max() <= 1e-8
        estimate = np.einsum("kij,ij->ik", levels[:, vertices], weights)
        item = pd.DataFrame(estimate, index=pd.Index(held, name="hole"), columns=[f"z{i}" for i in FIVE]).join(truth)
        item["z0_truth"] = collars.loc[held, "z"]
        item["road_distance_m"] = road.predict(xy_test)[1]
        item["blind_road_distance_m"] = blind.predict(xy_test)[1]
        rows.append(item.reset_index().assign(protocol=protocol, fold=fold, method=arm))

    changes = np.diff(raw_both, axis=0)
    return pd.concat(rows, ignore_index=True), dict(protocol=protocol, fold=fold, nodes=len(mesh),
        raw_crossing_nodes=int((changes > 1e-8).any(axis=0).sum()),
        raw_max_crossing_m=max(0., float(changes.max())),
        corrected_crossing_nodes=int((np.diff(stars["gpr_both"], axis=0) > 1e-8).any(axis=0).sum()))


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("protocol", choices=PROTOCOLS)
    args = parser.parse_args()
    protocol = args.protocol
    folder = HERE / "results" / protocol
    folder.mkdir(parents=True, exist_ok=True)
    bundle = prepare()
    layout = assignments(bundle[1], bundle[5]).query("protocol == @protocol")
    with np.load(FILES["mesh"]) as f:
        mesh, origin = f["xy"], f["origin"][:2]
        tin = Delaunay(mesh - origin)
        np.testing.assert_array_equal(tin.simplices, f["triangles"])
    terrain = Surface(pd.read_csv(ENGINEERING_RESULTS / "terrain_support.csv"))
    road = Surface(pd.read_csv(ENGINEERING_RESULTS / "road_support.csv"), neighbors=10, softening=55.)
    raw = pd.read_csv(ROOT / "data/cad_extract/roadway_elevation_points.csv")
    road_raw = raw[raw.layer.str.startswith("3-1煤")].rename(columns={"z_m": "z"})
    rows, audits = [], []
    with threadpool_limits(limits=1), warnings.catch_warnings():
        warnings.filterwarnings("ignore", category=ConvergenceWarning)
        for fold in range(1, 6):
            start = perf_counter()
            out, audit = run_fold(protocol, fold, bundle, layout, mesh, origin, tin, terrain, road, road_raw)
            rows.append(out)
            audits.append(audit)
            print(f"{protocol} fold {fold}: {len(out)} results, {perf_counter()-start:.1f} s", flush=True)
    pd.concat(rows, ignore_index=True).to_csv(folder / "predictions.csv.gz", index=False)
    pd.DataFrame(audits).to_csv(folder / "ordering.csv", index=False)


if __name__ == "__main__":
    main()

"""Matched holdout comparison of scaffold refinement and material overrides."""
from pathlib import Path
import sys

import numpy as np
import pandas as pd
import pyvista as pv
from scipy.spatial import Delaunay
from threadpoolctl import threadpool_limits

OUT = Path(__file__).resolve().parent
VALIDATION = OUT.parent
sys.path.insert(0, str(VALIDATION / "framework/scripts"))
import common

sys.path.insert(0, str(VALIDATION / "reference"))
from geometry import ordered_nodes
from src.modeling.refined_hybrid import FaciesField, compartment_tets

DELIVERIES = common.ROOT / "experiments/models/deliveries"
BUNDLE = DELIVERIES / "hybrid_three_facies_20261117/data"
CONTROLS = DELIVERIES / "hybrid_refined_20261117/data/interface_controls.csv"
SLICE_THICKNESS_M = 2.
EPS = 1e-8
SCAFFOLDS = {
    "five_with_local_coal": (0, 1, 2, 4, 5, 9, 10, 11),
    "seven_with_local_coal": (0, 1, 2, 3, 4, 5, 6, 9, 10, 11),
    "eleven_original": tuple(range(12)),
}


def rock_intervals(interfaces):
    return [(a, b) for a, b in zip(interfaces[:-1], interfaces[1:])
            if 2 <= a < b <= 9 and (a, b) != (4, 5)]


def closed_interval(z, top, bottom):
    return (z <= top + EPS) & (z >= bottom - EPS)


def interval_membership(query, intervals):
    z = query.z.to_numpy()
    return np.column_stack([closed_interval(z, query[f"z{a}"], query[f"z{b}"])
                            for a, b in intervals])


def observe_geometry(mesh_xy):
    bundle = np.load(BUNDLE / "surfaces.npz")
    model_xy = np.column_stack((bundle["x"], bundle["y"]))
    lookup = {tuple(xy): i for i, xy in enumerate(model_xy)}
    idx = [lookup[tuple(xy)] for xy in mesh_xy]
    raw, corrected = bundle["raw"][:, idx], bundle["corrected"][:, idx]
    rows, pairs = [], []
    for name, interfaces in SCAFFOLDS.items():
        before = np.diff(raw[list(interfaces)], axis=0)
        after = np.diff(corrected[list(interfaces)], axis=0)
        rows.append(dict(scaffold=name, nodes=len(mesh_xy), before=int((before > EPS).any(axis=0).sum()),
                         before_gt_1m=int((before > 1).any(axis=0).sum()),
                         max_crossing_m=max(0., float(before.max())),
                         after=int((after > EPS).any(axis=0).sum())))
        for (top, bottom), crossing in zip(zip(interfaces[:-1], interfaces[1:]), before):
            pairs.append(dict(scaffold=name, top=top, bottom=bottom,
                              crossings=int((crossing > EPS).sum()),
                              max_crossing_m=max(0., float(crossing.max()))))
    pd.DataFrame(rows).to_csv(OUT / "order_summary.csv", index=False)
    pd.DataFrame(pairs).to_csv(OUT / "order_by_interval.csv", index=False)


def field_for_fold(segments, training, collars, wide):
    rows = segments[segments.hole.isin(training)]
    samples = []
    for rec in rows.itertuples(index=False):
        collar = collars.loc[rec.hole]
        coal_top = collar.z - wide.loc[rec.hole, ("top_depth", "L10")]
        count = max(1, int(np.ceil(rec.length_m / 1.)))
        depths = rec.top_depth + (np.arange(count) + .5) * rec.length_m / count
        for depth in depths:
            samples.append((collar.x, collar.y, (collar.z-depth)-coal_top, rec.truth, rec.length_m/count))
    samples = pd.DataFrame(samples, columns=["x", "y", "u", "facies", "weight"])
    return FaciesField(samples, 850., 10., .5, n_classes=3)


def apply_hard_rules(query, implicit, pairs):
    labels = implicit.copy()
    for a, b, facies in pairs:
        match = closed_interval(query.z, query[f"z{a}"], query[f"z{b}"])
        labels[match & (implicit != 3)] = facies
    return labels


def interpolate_scores(field, g, mesh_xy, levels, intervals, slices):
    """Use the production tetrahedral decomposition on this test borehole's triangle."""
    origin = mesh_xy[0]
    mesh_local = mesh_xy - origin
    z = g.z.to_numpy()
    query_xyz = np.column_stack((g[["x", "y"]].to_numpy() - origin, z))
    current = np.full(len(g), 3)
    eligible = g.new_pred.to_numpy() != 3
    for top, bottom in intervals:
        loc = np.flatnonzero(eligible & (current == 3) & closed_interval(z, g[f"z{top}"], g[f"z{bottom}"]))
        if not len(loc) or np.max(levels[top] - levels[bottom]) <= EPS:
            continue
        grid, _ = compartment_tets(mesh_local, levels[top], levels[bottom],
                                    np.array([[0, 1, 2]]), slices[top, bottom])
        grid.point_data["score"] = field.scores(
            grid.points[:, :2] + origin, grid.points[:, 2] - np.tile(levels[9], slices[top, bottom]+1))
        sampled = pv.PolyData(query_xyz[loc]).sample(grid, locator="static_cell")
        valid = sampled.point_data["vtkValidPointMask"].astype(bool)
        current[loc[valid]] = sampled.point_data["score"][valid].argmax(axis=1)
    if not np.array_equal(current != 3, eligible):
        raise ValueError(f"Tetrahedral support mismatch for {g.hole.iloc[0]}: {int((eligible & (current == 3)).sum())} points")
    return current


def recheck_fold(field, points, fold_holes, controls, mesh_xy, tin, origin):
    lookup = fold_holes.set_index("hole")
    hole_xy = lookup[["x", "y"]].to_numpy()
    simplices = tin.find_simplex(hole_xy - origin)
    assert (simplices >= 0).all()
    vertices = np.sort(tin.simplices[simplices], axis=1)
    nodes, local = np.unique(vertices, return_inverse=True)
    local = local.reshape(vertices.shape)
    top, _ = ordered_nodes(controls, mesh_xy[nodes])
    levels = np.vstack((top, np.full(len(nodes), 1041.)))
    # Audit that the surfaces used at the tetrahedral nodes interpolate to the
    # previously frozen holdout geometry at the boreholes.
    matrix = np.concatenate((mesh_xy[vertices]-origin, np.ones((*vertices.shape, 1))), axis=2)
    rhs = np.column_stack((hole_xy-origin, np.ones(len(hole_xy))))
    weight = np.linalg.solve(matrix.transpose(0, 2, 1), rhs[..., None])[..., 0]
    held_out = np.einsum("kij,ij->ik", levels[:, local], weight)
    np.testing.assert_allclose(held_out, lookup[[f"z{i}" for i in range(12)]], atol=1e-6, rtol=0)

    actual = field.scores(points[["x", "y"]], points.z - points.z9).argmax(axis=1)
    reject = ~points.two_wall_inside | points.predicted_coal22_inside
    actual[reject] = 3
    np.testing.assert_array_equal(actual, points.new_pred)
    out = points[["hole", "protocol", "fold", "z", "truth", "weight_m", "segment_id", "old_pred", "new_pred"]].copy()
    for name, interfaces in SCAFFOLDS.items():
        intervals = rock_intervals(interfaces)
        covers = interval_membership(points, intervals).any(axis=1) & ~points.predicted_coal22_inside.to_numpy()
        np.testing.assert_array_equal(covers, ~reject)
        slice_counts = {(a, b): max(1, int(np.ceil((levels[a] - levels[b]).max() / SLICE_THICKNESS_M)))
                        for a, b in intervals}
        predictions = pd.Series(index=points.index, dtype=int)
        for i, hole in enumerate(lookup.index):
            p = points[points.hole.eq(hole)]
            predictions.loc[p.index] = interpolate_scores(field, p, mesh_xy[vertices[i]], levels[:, local[i]],
                                                          intervals, slice_counts)
        assert predictions.notna().all()
        out[f"mesh_{name}"] = predictions.astype(int)
    out["hard_cap_rock"] = apply_hard_rules(points, actual, [(2, 3, 0)])
    out["hard_direct_roof_mud"] = apply_hard_rules(points, actual, [(8, 9, 2)])
    out["hard_all_original_rock"] = apply_hard_rules(points, actual, [(2, 3, 0), (6, 7, 0), (7, 8, 1), (8, 9, 2)])
    return out


def confusion(frame, predictions):
    return np.bincount(4*frame.truth + predictions, weights=frame.weight_m, minlength=12).reshape(3, 4)


def macro_f1(matrices):
    actual = matrices.sum(axis=-1)
    predicted = matrices[..., :3].sum(axis=-2)
    correct = np.diagonal(matrices[..., :3], axis1=-2, axis2=-1)
    scores = np.divide(2*correct, actual+predicted, out=np.zeros_like(correct), where=(actual+predicted)>0)
    present = actual > 0
    return (scores*present).sum(axis=-1)/present.sum(axis=-1)


def summarise(results):
    columns = results.columns[7:].tolist()
    rows, fold_rows, deltas = [], [], []
    rng = np.random.default_rng(20261118)
    for protocol, prot in results.groupby("protocol"):
        for method in columns:
            y = prot[method].to_numpy()
            acc = common.calculate_metrics(prot, y)
            changed = y != prot.new_pred
            changed_five_mesh = y != prot.mesh_five_with_local_coal
            rows.append(dict(protocol=protocol, method=method, holes=prot.hole.nunique(), points=len(prot),
                             changed_vs_continuous_m=prot.loc[changed, "weight_m"].sum(),
                             changed_vs_five_mesh_m=prot.loc[changed_five_mesh, "weight_m"].sum(), **acc))
            for fold, g in prot.groupby("fold"):
                fold_rows.append(dict(protocol=protocol, fold=fold, method=method,
                                      **common.calculate_metrics(g, g[method].to_numpy())))
        for method, ref in [("mesh_seven_with_local_coal", "mesh_five_with_local_coal"),
                            ("mesh_eleven_original", "mesh_five_with_local_coal"),
                            ("hard_cap_rock", "new_pred"), ("hard_direct_roof_mud", "new_pred"),
                            ("hard_all_original_rock", "new_pred")]:
            for unit in ("hole", "fold"):
                mats = np.array([[confusion(g, g[c]) for c in (method, ref)]
                                 for _, g in prot.groupby(unit)])
                n = len(mats)
                draw = rng.integers(n, size=(4000, n))
                sums = mats[draw].sum(axis=1)
                improvement = macro_f1(sums[:, 0]) - macro_f1(sums[:, 1])
                delta = np.diff(macro_f1(mats.sum(axis=0)))[0] * -1
                lo, hi = np.quantile(improvement, [.025, .975])
                deltas.append(dict(protocol=protocol, method=method, reference=ref, unit=unit, n=n,
                                   delta_macro_f1=delta, lo=lo, hi=hi))
    pd.DataFrame(rows).to_csv(OUT / "summary.csv", index=False)
    pd.DataFrame(fold_rows).to_csv(OUT / "fold_summary.csv", index=False)
    pd.DataFrame(deltas).to_csv(OUT / "paired_intervals.csv", index=False)


def main():
    support = np.load(BUNDLE / "mesh_support.npz")
    mesh_xy = support["xy"]
    origin = support["origin"][:2]
    tin = Delaunay(mesh_xy - origin)
    np.testing.assert_array_equal(tin.simplices, support["triangles"])
    observe_geometry(mesh_xy)
    points = pd.read_csv(VALIDATION / "framework/results/point_predictions.csv.gz")
    collars = common.load_collars()
    wide = common.interval_table()
    segments = common.raw_segments()
    controls = pd.read_csv(CONTROLS)
    assignments = pd.read_csv(VALIDATION / "facies/output/cache/fold_assignments.csv")
    frames = []
    with threadpool_limits(limits=1):
        for (protocol, fold), split in assignments.groupby(["protocol", "fold"]):
            train = set(split.loc[split.partition.eq("train"), "hole"])
            test = set(split.loc[split.partition.eq("test"), "hole"])
            assert not train.intersection(test)
            p = points[points.protocol.eq(protocol) & points.fold.eq(fold)]
            assert set(p.hole) == test
            field = field_for_fold(segments, train, collars, wide)
            hole_geometry = p.drop_duplicates("hole")
            frames.append(recheck_fold(field, p, hole_geometry, controls[controls.hole.isin(train)],
                                       mesh_xy, tin, origin))
            print(f"{protocol} {fold}: {len(p)} points", flush=True)
    results = pd.concat(frames, ignore_index=True)
    summarise(results)
    results.to_csv(OUT / "point_predictions.csv.gz", index=False)


if __name__ == "__main__":
    main()

"""Recompute interface and lithology comparisons and the same-point tetrahedral audit."""
import sys
import warnings

import numpy as np
import pandas as pd
from scipy.spatial import Delaunay, cKDTree
from sklearn.exceptions import ConvergenceWarning
from threadpoolctl import threadpool_limits

from build_five_delivery import predict_geometry
from run_comparison import (BOTTOM, FIVE, KEY, MESH_SUPPORT, OUT, ROOT, TARGETS, TRUTH, cleaned_controls,
                            fit_stack, load_collars, load_folds, order_five, retained_controls)
from run_interface_review import metrics, shallow_contacts
from explicit import baseline_stacks, paired_intervals
from review_facies_results import POINT_PRED, classify, fw, physical_training, scores
from implicit import indicator_prediction, kriging_models, regular_points

sys.path.insert(0, str(ROOT / "experiments/validation_20261118/refinement"))
from validate_refinement import field_for_fold, interpolate_scores  # noqa: E402

RESULTS = OUT / "delivery_validation"
INTERVALS = ((2, 4), (5, 9))
SHORT = tuple(i for i in FIVE)


def weights_at_holes(tin, origin, coordinates):
    point = coordinates - origin
    simplex = tin.find_simplex(point)
    assert (simplex >= 0).all()
    transform = tin.transform[simplex]
    uv = np.einsum("nij,nj->ni", transform[:, :2], point - transform[:, 2])
    return tin.simplices[simplex], np.column_stack([uv, 1-uv.sum(1)])


def interface_arms(source, query, coordinates, vertices, weights, training_xy, holes, saved):
    reduced = retained_controls(source)
    elevations = reduced.pivot(index="interface", columns="hole", values="z")
    observed = reduced.pivot(index="interface", columns="hole", values="observed").to_numpy(bool)
    arms = baseline_stacks(elevations, observed, training_xy.loc[elevations.columns], query)
    std = None
    for name, mode, kernel, extra in (
        ("shared_matern", "shared", "matern", None), ("direct_matern", "none", "matern", None),
        ("independent_matern", "independent", "matern", None), ("shared_ard", "shared", "ard", None),
        ("shared_rbf", "shared", "rbf", None), ("shared_matern_jbs", "shared", "matern", shallow_contacts()),
    ):
        raw, candidate_std, _ = fit_stack(reduced, query, mode, kernel, extra)
        arms[name] = raw
        if name == "shared_matern":
            std = candidate_std
    markers = source[source.interface.eq(4) & source.observed][["x", "y"]]
    distance = cKDTree(markers).query(query)[0]
    rows = []
    names = [f"z{i}" for i in SHORT]
    for name, estimate in arms.items():
        near_base = estimate[-1] <= BOTTOM + .15
        corrected = estimate.copy()
        if near_base.any() and name != "shared_matern":
            corrected[-2:] = np.maximum(corrected[-2:], BOTTOM + .150001)
        levels = order_five(corrected, std, distance)
        at_holes = np.einsum("kij,ij->ik", levels[:, vertices], weights)
        before = np.einsum("kij,ij->ik", estimate[:, vertices], weights)
        frame = pd.DataFrame(at_holes, columns=names).assign(
            hole=holes, method=name, floor_adjusted_vertices=int(near_base.sum()))
        for i in TARGETS:
            frame[f"z{i}_raw"] = before[:, SHORT.index(i)]
        if name == "shared_matern":
            expected = saved.set_index("hole").loc[holes, names]
            np.testing.assert_allclose(frame[names], expected, atol=1e-7, rtol=0)
        rows.append(frame)
    neighbors = cKDTree(training_xy[["x", "y"]]).query(coordinates)[0]
    return pd.concat(rows, ignore_index=True), pd.DataFrame(dict(hole=holes, nearest_training_hole_m=neighbors))


def lithology_arms(points, training, absolute, krige, saved):
    scale = np.array([850, 850, 10])
    points = points.assign(h=points.z-points.z9)
    base = classify(points, training)
    np.testing.assert_array_equal(base, saved.five_refit)
    nearest = cKDTree(training[["x", "y", "h_coal"]].to_numpy()/scale).query(
        points[["x", "y", "h"]].to_numpy()/scale)[1]
    reject = base == 3
    return dict(relative_height=base,
                absolute_height=classify(points, absolute, absolute=True),
                indicator_kriging=np.where(reject, 3, indicator_prediction(krige, points)),
                nearest_sample=np.where(reject, 3, training.facies.to_numpy()[nearest]),
                majority=np.where(reject, 3, np.bincount(training.facies, weights=training.weight).argmax()))


def tetrahedral_proxy(source, mesh, vertices, weights, holes, points, train, collars, data, segments):
    # Fold-only extrapolation at mesh edges can cross the theoretical floor.
    # Recheck below that every evaluated point retains the archived fold geometry.
    (_, _, levels), _, _ = predict_geometry(source, mesh, strict_floor=False)
    content = np.empty((11, len(mesh)))
    content[list(SHORT)] = levels[:-1]
    slices = {pair: max(1, int(np.ceil((content[pair[0]]-content[pair[1]]).max()/2)))
              for pair in INTERVALS}
    field = field_for_fold(segments, train, collars, data)
    predicted = np.full(len(points), 3)
    for i, hole in enumerate(holes):
        q = points[points.hole.eq(hole)]
        assert len(q) > 0
        order = np.argsort(vertices[i])
        ids = vertices[i][order]
        heights = content[list(SHORT)][:, ids] @ weights[i][order]
        np.testing.assert_allclose(q[[f"z{k}" for k in SHORT]].iloc[0], heights, atol=1e-7, rtol=0)
        predicted[q.index] = interpolate_scores(field, q, mesh[ids], content[:, ids], INTERVALS, slices)
    return predicted


def collect():
    controls = cleaned_controls()
    with np.load(MESH_SUPPORT) as source:
        mesh, origin, triangles = source["xy"], source["origin"][:2], source["triangles"]
    tin = Delaunay(mesh-origin)
    np.testing.assert_array_equal(tin.simplices, triangles)
    collars, data, segments = load_collars(), fw.interval_table(), fw.raw_segments()
    archived = pd.read_csv(POINT_PRED)
    references = pd.read_csv(OUT / "interface_predictions.csv.gz").query('method == "five_refit"')
    lith_reference = pd.read_csv(OUT / "point_predictions.csv.gz")
    interfaces, lith, distances = [], [], []
    with warnings.catch_warnings(), threadpool_limits(limits=1):
        warnings.simplefilter("ignore", ConvergenceWarning)
        for (protocol, fold), (train, test) in sorted(load_folds().items()):
            if protocol == "edge_block":
                continue
            fold_match = lambda frame: frame.protocol.eq(protocol) & frame.fold.eq(fold)
            holes = sorted(test)
            q = collars.loc[holes, ["x", "y"]].to_numpy()
            vertices, weights = weights_at_holes(tin, origin, q)
            unique, inverse = np.unique(vertices, return_inverse=True)
            source = controls[controls.hole.isin(train)]
            expected = references[fold_match(references)]
            inter, distance = interface_arms(source, mesh[unique], q, inverse.reshape(vertices.shape),
                                             weights, collars.loc[sorted(train)], holes, expected)
            interfaces.append(inter.assign(protocol=protocol, fold=fold))
            distances.append(distance.assign(protocol=protocol, fold=fold))
            points = archived[fold_match(archived)].reset_index(drop=True)
            saved = lith_reference[fold_match(lith_reference)].reset_index(drop=True)
            assert points[KEY + ["segment_uid", "truth"]].equals(saved[KEY + ["segment_uid", "truth"]])
            retained = [f"z{i}" for i in SHORT]
            points = points.drop(columns=retained).merge(expected[["hole", *retained]], on="hole",
                                                          validate="many_to_one")
            assert points[KEY + ["depth_m"]].equals(saved[KEY + ["depth_m"]])
            training = physical_training(train, collars, data)
            kriging_training = training.assign(h=training.h_coal, h_lo=training.h_coal,
                                               h_hi=training.h_coal, truth=training.facies)
            krige, _ = kriging_models(kriging_training, regular_points(train, segments, data, collars))
            columns = lithology_arms(points, training, training, krige, saved)
            points["new_pred"] = columns["relative_height"]
            tet = tetrahedral_proxy(source, mesh, vertices, weights, holes, points, train, collars, data, segments)
            lith.append(saved[KEY + ["segment_uid", "depth_m", "truth", "weight_m"]].assign(
                **columns, tetrahedral=tet, seven_current=saved.seven_current))
            print(f"{protocol} {fold}: interface, lithology and tetrahedral validation done", flush=True)
    return [pd.concat(seq, ignore_index=True) for seq in (interfaces, lith, distances)]


def summarize(interfaces, lith, distances):
    metrics(interfaces).to_csv(RESULTS / "interface_metrics.csv", index=False)
    truth_names = [f"z{i}_truth" for i in TARGETS]
    full = interfaces.merge(pd.read_csv(TRUTH)[KEY + truth_names], on=KEY, validate="many_to_one")
    trend_intervals(full).to_csv(RESULTS / "interface_ablation_intervals.csv", index=False)
    conventional = full[full.method.isin(["shared_matern", "idw", "ok_reml", "uk_xy_reml", "rk_xy"])]
    paired_intervals(conventional.assign(method=conventional.method.replace({"shared_matern": "shared_gp"}))).to_csv(
        RESULTS / "benchmark_intervals.csv", index=False)
    neighbor = conventional.merge(distances, on=KEY, validate="many_to_one")
    neighbor["distance_band"] = pd.cut(neighbor.nearest_training_hole_m, [0, 500, 1000, 2000, np.inf], right=False)
    bands = []
    for (protocol, method, band), group in neighbor.groupby(["protocol", "method", "distance_band"], observed=True):
        error = np.hstack([(group[f"z{i}"]-group[f"z{i}_truth"]).dropna().to_numpy() for i in TARGETS])
        bands.append(dict(protocol=protocol, method=method, band_m=str(band), n=len(error),
                          rmse_m=np.sqrt(np.mean(error**2)), mae_m=np.abs(error).mean(), bias_m=error.mean()))
    pd.DataFrame(bands).to_csv(RESULTS / "interface_distance.csv", index=False)
    results, thickness, bootstrap = [], [], []
    methods = ("relative_height", "absolute_height", "indicator_kriging", "nearest_sample", "majority",
               "tetrahedral", "seven_current")
    for protocol, data in lith.groupby("protocol"):
        for name in methods:
            changed = data.weight_m[data[name].ne(data.relative_height)].sum()
            results.append(dict(protocol=protocol, method=name, changed_vs_relative_m=changed, **scores(data, name)))
            for facies in range(3):
                actual = data.weight_m.where(data.truth.eq(facies), 0).groupby(data.hole).sum()
                predicted = data.weight_m.where(data[name].eq(facies), 0).groupby(data.hole).sum()
                error = predicted-actual
                thickness.append(dict(protocol=protocol, method=name, facies=facies, mae_m=error.abs().mean(),
                                      rmse_m=np.sqrt(error.pow(2).mean()), bias_m=error.mean()))
        for candidate in ("absolute_height", "tetrahedral", "indicator_kriging", "seven_current"):
            diff = (data.relative_height.eq(data.truth).astype(int)-data[candidate].eq(data.truth).astype(int))*data.weight_m
            for unit in ("hole", "fold"):
                lengths = data.groupby(unit).weight_m.sum()
                change = diff.groupby(data[unit]).sum().reindex(lengths.index)
                draws = np.random.default_rng(20261123).integers(0, len(lengths), size=(4000, len(lengths)))
                estimate = change.to_numpy()[draws].sum(1) / lengths.to_numpy()[draws].sum(1)
                lo, hi = np.quantile(estimate, [.025, .975])
                bootstrap.append(dict(protocol=protocol, contrast=f"relative_height - {candidate}", unit=unit,
                                      delta=change.sum()/lengths.sum(), lower_95=lo, upper_95=hi))
    for name, rows in (("facies_metrics", results), ("facies_thickness", thickness), ("facies_intervals", bootstrap)):
        pd.DataFrame(rows).to_csv(RESULTS / f"{name}.csv", index=False)


def trend_intervals(full):
    contrast = [("shared_matern", name, TARGETS) for name in (
        "direct_matern", "independent_matern", "shared_rbf", "shared_ard")]
    contrast += [("shared_matern_jbs", "shared_matern", (1,)), ("ordered", "raw", (10,))]
    rows = []
    for protocol, data in full.groupby("protocol"):
        frames = {name: rows.set_index(["fold", "hole"]).sort_index() for name, rows in data.groupby("method")}
        main = frames["shared_matern"]
        for candidate, reference, surfaces in contrast:
            names = [f"z{i}" for i in surfaces]
            truth = main[[f"{name}_truth" for name in names]].to_numpy()
            if candidate == "ordered":
                a = main[names].to_numpy()
                b = main[[f"{name}_raw" for name in names]].to_numpy()
            else:
                a = frames[candidate][names].to_numpy()
                b = frames[reference][names].to_numpy()
            squared = [(values-truth)**2 for values in (a,b)]
            delta = np.sqrt(np.nanmean(squared[0],axis=0)).mean()-np.sqrt(np.nanmean(squared[1],axis=0)).mean()
            folds = main.index.get_level_values("fold")
            groups = np.stack([folds==i for i in sorted(set(folds))])
            for unit, membership in (("hole", np.eye(len(main), dtype=bool)), ("fold", groups)):
                n = len(membership)
                draws = np.random.default_rng(20261123).integers(0,n,size=(4000,n))
                denom = (membership @ np.isfinite(truth).astype(int))[draws].sum(axis=1)
                usable = (denom > 0).all(axis=1)
                estimates = [np.sqrt((membership @ np.nan_to_num(x))[draws].sum(axis=1)[usable] / denom[usable])
                             .mean(axis=1) for x in squared]
                lo, hi = np.quantile(estimates[0]-estimates[1], [.025,.975])
                rows.append(dict(protocol=protocol, candidate=candidate, reference=reference,
                                 surfaces=",".join(map(str,surfaces)), unit=unit, delta_rmse_m=delta,
                                 lower_95_m=lo, upper_95_m=hi))
    return pd.DataFrame(rows)


def main():
    RESULTS.mkdir(exist_ok=True)
    interfaces, lith, distances = collect()
    interfaces.to_csv(RESULTS / "interface_predictions.csv.gz", index=False)
    lith.to_csv(RESULTS / "facies_predictions.csv.gz", index=False)
    distances.to_csv(RESULTS / "fold_neighbor_distances.csv", index=False)
    summarize(interfaces, lith, distances)


if __name__ == "__main__":
    main()

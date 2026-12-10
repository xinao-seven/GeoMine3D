"""Compare scaffold complexity and conditional sandstone grain size on frozen folds."""
import hashlib
import json
import sys
import warnings
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.spatial import Delaunay, cKDTree
from sklearn.exceptions import ConvergenceWarning
from sklearn.metrics import confusion_matrix
from threadpoolctl import threadpool_limits

OUT = Path(__file__).resolve().parent
ROOT = OUT.parents[2]
CURRENT = OUT.parent / "revision_review"
sys.path[:0] = [str(CURRENT), str(OUT.parent / "method_comparison"), str(ROOT)]
from run_interface_review import (  # noqa: E402
    CONTROLS, INTERVAL_STATES, KEY, MESH_SUPPORT, TARGETS, TRUTH, fit_stack,
    load_folds, order_stack,
)
from review_facies_results import classify, fw, physical_training, scores  # noqa: E402
from env_common import FOLD_CACHE, POINT_PRED, load_collars  # noqa: E402
from src.modeling.refined_hybrid import FaciesField, project_surfaces  # noqa: E402

FIVE = (0, 1, 2, 4, 5, 9, 10)
BOTTOM = 1041.0
PROTOCOLS = ("borehole", "spatial_block")
SCAFFOLDS = ("seven_current", "five_shared_fit", "five_refit")
GRAINS = {"coarse_sandstone": 0, "medium_sandstone": 1, "fine_sandstone": 2}
GRAIN_MODELS = ("grain_majority", "grain_height", "grain_spatial_height")
SEED = 20261123


def cleaned_controls():
    controls = pd.read_csv(CONTROLS)
    states = pd.read_csv(INTERVAL_STATES)
    measured = states.loc[states.interface_index.eq(12) & states.state.eq("observed"), "borehole_id"]
    remove = controls.interface.eq(10) & controls.observed & ~controls.hole.isin(measured)
    assert len(measured) == 157 and remove.sum() == 25
    controls.loc[remove, "observed"] = False
    return controls


def project_five(raw, std, distance):
    """Use the same coal taper, order weighting and thin-layer rule as the reference."""
    surfaces = np.vstack((raw, np.full(raw.shape[1], BOTTOM)))
    uncertainty = np.vstack((std, np.zeros(std.shape[1])))
    marker_top, marker_bottom, coal_top, coal_bottom = (FIVE.index(i) for i in (4, 5, 9, 10))
    center = (surfaces[marker_top] + surfaces[marker_bottom]) / 2
    taper = np.maximum(0, 1 - (distance / 1800.0) ** 2) ** 2
    half = (surfaces[marker_top] - surfaces[marker_bottom]) * taper / 2
    surfaces[marker_top], surfaces[marker_bottom] = center + half, center - half
    surfaces[coal_bottom] = np.minimum(surfaces[coal_bottom], surfaces[coal_top])
    # Order of the extrapolated base and coal anchors must be verified at every sampled vertex.
    assert np.all(surfaces[coal_bottom] > BOTTOM + 0.15)
    projected, ordered = project_surfaces(surfaces, uncertainty, pinchout=.15,
                                          fixed_indices=(coal_top, coal_bottom))
    ordered[marker_top, distance >= 1800] = ordered[marker_bottom, distance >= 1800]
    assert np.all(np.diff(ordered, axis=0) <= 1e-8)
    return surfaces, projected, ordered


def order_five(raw, std, distance):
    return project_five(raw, std, distance)[2][:-1]


def retained_controls(controls):
    reduced = controls[controls.interface.isin(FIVE)].copy()
    reduced["source_interface"] = reduced.interface
    reduced["interface"] = reduced.interface.map({old: new for new, old in enumerate(FIVE)})
    return reduced


def fold_surfaces(controls, mesh, tin, train, test):
    xy = controls[controls.interface.eq(0)].set_index("hole").loc[test, ["x", "y"]].to_numpy()
    xy -= mesh["origin"][:2]
    simplex = tin.find_simplex(xy)
    assert np.all(simplex >= 0)
    vertices = tin.simplices[simplex]
    unique, inverse = np.unique(vertices, return_inverse=True)
    transform = tin.transform[simplex]
    first = np.einsum("nij,nj->ni", transform[:, :2], xy - transform[:, 2])
    weight = np.column_stack([first, 1 - first.sum(axis=1)])
    query = mesh["xy"][unique]
    available = controls[controls.hole.isin(train)]
    markers = available.loc[available.interface.eq(4) & available.observed, ["x", "y"]]
    distances = cKDTree(markers).query(query)[0]
    raw, std, _ = fit_stack(available, query, "shared", "matern")
    reduced = retained_controls(available)
    fitted_raw, fitted_std, _ = fit_stack(reduced, query, "shared", "matern")
    stacks = {
        "seven_current": (order_stack(raw, std, distances), tuple(range(11))),
        "five_shared_fit": (order_five(raw[list(FIVE)], std[list(FIVE)], distances), FIVE),
        "five_refit": (order_five(fitted_raw, fitted_std, distances), FIVE),
    }
    vertex_ids = inverse.reshape(vertices.shape)
    return {
        name: pd.DataFrame(np.einsum("kij,ij->ik", values[:, vertex_ids], weight),
                           columns=[f"z{i}" for i in levels]).assign(hole=test)
        for name, (values, levels) in stacks.items()
    }


def grain_truth(segments):
    named_grain = segments.detail.map(GRAINS).fillna(-1).to_numpy(int)
    is_gravel = segments.raw_name.str.contains("砾岩", regex=False).to_numpy()
    return np.where(is_gravel, -1, named_grain)


def grain_training(segments, train, collars, intervals):
    subset = segments[segments.hole.isin(train) & segments.grain.ge(0)]
    ids = np.repeat(np.arange(len(subset)), np.ceil(subset.length_m).to_numpy(int))
    n = np.ceil(subset.length_m).to_numpy(int)
    sample = subset.iloc[ids]
    count = np.arange(len(ids)) - np.repeat(np.cumsum(n) - n, n)
    weight = sample.length_m.to_numpy() / n[ids]
    depth = sample.top_depth.to_numpy() + (count + .5) * weight
    xy = collars.loc[sample.hole, ["x", "y"]].to_numpy()
    h = intervals.loc[sample.hole, ("top_depth", "L10")].to_numpy() - depth
    assert set(sample.hole).issubset(train) and set(sample.grain) == {0, 1, 2}
    return pd.DataFrame(dict(x=xy[:, 0], y=xy[:, 1], u=h, facies=sample.grain.to_numpy(),
                             weight=weight))


def grain_decisions(training, query):
    u = (query.z - query.z9).to_numpy()
    majority = np.bincount(training.facies, weights=training.weight).argmax()
    spatial = FaciesField(training, horizontal_scale=850, relative_scale=10, n_classes=3)
    height = FaciesField(training.assign(x=0., y=0.), relative_scale=10, n_classes=3)
    return {
        "grain_majority": np.full(len(query), majority),
        "grain_height": height.scores(np.zeros((len(query), 2)), u).argmax(axis=1),
        "grain_spatial_height": spatial.scores(query[["x", "y"]].to_numpy(), u).argmax(axis=1),
    }


def collect_predictions():
    controls = cleaned_controls()
    with np.load(MESH_SUPPORT) as support:
        mesh = {k: support[k] for k in ("xy", "origin", "triangles")}
    tin = Delaunay(mesh["xy"] - mesh["origin"][:2])
    np.testing.assert_array_equal(tin.simplices, mesh["triangles"])
    archive = pd.read_csv(POINT_PRED)
    geometry = pd.read_csv(CURRENT / "interface_predictions.csv.gz")
    reference = pd.read_csv(CURRENT / "facies_predictions.csv.gz")
    collars, intervals = load_collars(), fw.interval_table()
    segments = fw.raw_segments()
    assert segments.segment_uid.is_unique and len(segments) == 1277
    segments["grain"] = grain_truth(segments)
    grain_lookup = segments.set_index("segment_uid").grain
    points_out, surfaces_out = [], []
    with warnings.catch_warnings(), threadpool_limits(limits=1):
        warnings.simplefilter("ignore", ConvergenceWarning)
        for (protocol, fold), (train, test) in sorted(load_folds().items()):
            if protocol not in PROTOCOLS:
                continue
            assert not train & test and len(train | test) == 182
            take = archive.protocol.eq(protocol) & archive.fold.eq(fold)
            points = archive[take].reset_index(drop=True)
            assert set(points.hole) == test
            train_material = physical_training(train, collars, intervals)
            assert set(train_material.hole) == train
            train_grain = grain_training(segments, train, collars, intervals)
            keep = points[KEY + ["segment_uid", "depth_m", "weight_m", "truth"]].copy()
            keep["grain_truth"] = keep.segment_uid.map(grain_lookup)
            assert keep.grain_truth.notna().all() and keep.truth[keep.grain_truth.ge(0)].eq(0).all()
            for name, heights in fold_surfaces(controls, mesh, tin, train, sorted(test)).items():
                surfaces_out.append(heights.assign(protocol=protocol, fold=fold, method=name))
                needed = ["z2", "z4", "z5", "z9"]
                query = points.drop(columns=needed).merge(heights[["hole", *needed]],
                                                          on="hole", validate="many_to_one")
                assert query[KEY + ["depth_m"]].equals(keep[KEY + ["depth_m"]])
                keep[name] = classify(query, train_material)
                if name == "five_refit":
                    keep = keep.assign(**grain_decisions(train_grain, query))
                if name == "seven_current":
                    expected = geometry[geometry.protocol.eq(protocol) & geometry.fold.eq(fold) &
                                        geometry.method.eq("shared_matern")].set_index("hole")
                    actual = heights.set_index("hole")
                    np.testing.assert_allclose(actual, expected.loc[actual.index, actual.columns],
                                               rtol=0, atol=1e-6)
                    previous = reference[reference.protocol.eq(protocol) & reference.fold.eq(fold)]
                    np.testing.assert_array_equal(keep[name], previous.shared_matern)
            points_out.append(keep)
            print(f"{protocol} fold {fold}: scaffold and grain predictions completed", flush=True)
    return pd.concat(points_out, ignore_index=True), pd.concat(surfaces_out, ignore_index=True)


def interface_results(surfaces):
    names = [f"z{i}" for i in TARGETS]
    ref = pd.read_csv(TRUTH)[KEY + [f"{name}_truth" for name in names]]
    joined = surfaces.merge(ref, on=KEY, validate="many_to_one")
    rows = []
    for (protocol, name), data in joined.groupby(["protocol", "method"]):
        for surface in names:
            d = (data[surface] - data[f"{surface}_truth"]).dropna().to_numpy()
            rows.append(dict(protocol=protocol, method=name, surface=surface, n=len(d),
                             rmse_m=np.sqrt(np.mean(d**2)), mae_m=np.mean(np.abs(d)), bias_m=d.mean()))
    return pd.DataFrame(rows)


def interface_differences(surfaces):
    names = [f"z{i}" for i in TARGETS]
    ref = pd.read_csv(TRUTH).set_index(KEY)[[f"{name}_truth" for name in names]]
    rows = []
    for protocol, data in surfaces.groupby("protocol"):
        base = data[data.method.eq("seven_current")].set_index(KEY).sort_index()[names]
        truth = ref.loc[base.index].to_numpy()
        valid = np.isfinite(truth)
        folds = base.index.get_level_values("fold")
        membership = np.stack([folds == fold for fold in sorted(set(folds))])
        choices = np.random.default_rng(SEED).integers(0, len(membership),
                                                      size=(4000, len(membership)))
        counts = (membership @ valid.astype(int))[choices].sum(axis=1)
        assert (counts > 0).all()

        def errors(prediction):
            squared = (prediction - truth)**2
            pooled = np.sqrt(np.nanmean(squared, axis=0))
            bootstrap = np.sqrt((membership @ np.nan_to_num(squared))[choices].sum(axis=1) / counts)
            return np.r_[pooled, pooled.mean()], np.column_stack([bootstrap, bootstrap.mean(axis=1)])

        baseline, baseline_bootstrap = errors(base.to_numpy())
        for method in SCAFFOLDS[1:]:
            subset = data[data.method.eq(method)].set_index(KEY).loc[base.index, names]
            estimate, bootstrap = errors(subset.to_numpy())
            limits = np.quantile(bootstrap - baseline_bootstrap, [.025, .975], axis=0)
            for name, delta, lo, hi in zip([*names, "mean"], estimate - baseline, *limits):
                rows.append(dict(protocol=protocol, method=method, baseline="seven_current",
                                 surface=name, delta_rmse_m=delta, low_95_m=lo, high_95_m=hi,
                                 resampling_unit="fold", units=len(membership)))
    return pd.DataFrame(rows)


def thickness(frame, actual, pred, label):
    expected = frame.weight_m.where(actual.eq(label), 0).groupby(frame.hole).sum()
    fitted = frame.weight_m.where(pred.eq(label), 0).groupby(frame.hole).sum()
    error = fitted - expected
    return dict(holes=len(error), average_actual_m=expected.mean(), average_predicted_m=fitted.mean(),
                mae_m=error.abs().mean(), rmse_m=np.sqrt(error.pow(2).mean()), bias_m=error.mean())


def material_results(points):
    results, lengths, per_fold, grain_summary, grain_classes, grain_folds = [], [], [], [], [], []
    for protocol, data in points.groupby("protocol"):
        assert data.hole.nunique() == 182 and np.isclose(data.weight_m.sum(), 9467.64)
        for name in SCAFFOLDS:
            results.append(dict(protocol=protocol, method=name, **scores(data, name)))
            per_fold.extend(dict(protocol=protocol, fold=fold, method=name, **scores(group, name))
                            for fold, group in data.groupby("fold"))
            lengths.extend(dict(protocol=protocol, method=name, level="material", class_id=i,
                                **thickness(data, data.truth, data[name], i)) for i in range(3))
        for name in GRAIN_MODELS:
            for scope, select in (
                ("known_sand_in_envelope", data.grain_truth.ge(0) & data.five_refit.lt(3)),
                ("full_column_gated", data.truth.ne(0) | data.grain_truth.ge(0)),
            ):
                group = data[select]
                pred = (group[name] if scope == "known_sand_in_envelope" else
                        group[name].where(group.five_refit.eq(0), 3))
                actual = group.grain_truth.where(group.grain_truth.ge(0), 3)
                cm = confusion_matrix(actual, pred, labels=[0, 1, 2, 3], sample_weight=group.weight_m)
                trainable = cm[:3].sum()
                hit = np.diag(cm)[:3]
                recall = hit / cm[:3].sum(axis=1)
                precision = np.divide(hit, cm[:, :3].sum(axis=0), out=np.zeros(3),
                                      where=cm[:, :3].sum(axis=0) > 0)
                grain_summary.append(dict(protocol=protocol, method=name, scope=scope,
                                          actual_grain_length_m=trainable, accuracy=hit.sum()/trainable,
                                          mean_recall=recall.mean(),
                                          predicted_grain_length_m=cm[:, :3].sum()))
                accuracy_by_fold = group.assign(correct_m=pred.eq(actual) * group.weight_m)
                accuracy_by_fold = accuracy_by_fold[accuracy_by_fold.grain_truth.ge(0)]
                for fold, fold_points in accuracy_by_fold.groupby("fold"):
                    metres = fold_points.weight_m.sum()
                    grain_folds.append(dict(protocol=protocol, fold=fold, scope=scope, method=name,
                                            actual_grain_length_m=metres,
                                            accuracy=fold_points.correct_m.sum()/metres))
                for i in range(3):
                    grain_classes.append(dict(protocol=protocol, method=name, scope=scope, class_id=i,
                                              recall=recall[i], precision=precision[i],
                                              actual_length_m=cm[i].sum(),
                                              predicted_length_m=cm[:, i].sum()))
                    if scope == "full_column_gated":
                        lengths.append(dict(protocol=protocol, method=name, level="grain", class_id=i,
                                            **thickness(group, actual, pred, i)))
    return {"material_metrics": results, "material_fold_metrics": per_fold,
            "class_thickness": lengths, "grain_metrics": grain_summary,
            "grain_class_metrics": grain_classes, "grain_fold_metrics": grain_folds}


def paired_results(points):
    rows = []
    for protocol, data in points.groupby("protocol"):
        groups = [
            ("material_full_accuracy", data, data.truth, "five_refit", "seven_current"),
            ("material_full_accuracy", data, data.truth, "five_shared_fit", "seven_current"),
        ]
        for label, select in (
            ("grain_conditional_accuracy", data.grain_truth.ge(0) & data.five_refit.lt(3)),
            ("grain_gated_accuracy", data.grain_truth.ge(0)),
        ):
            group = data[select].copy()
            if label == "grain_gated_accuracy":
                for method in GRAIN_MODELS:
                    group[method] = group[method].where(group.five_refit.eq(0), 3)
            for candidate, base in ((GRAIN_MODELS[2], GRAIN_MODELS[1]),
                                    (GRAIN_MODELS[2], GRAIN_MODELS[0]),
                                    (GRAIN_MODELS[1], GRAIN_MODELS[0])):
                groups.append((label, group, group.grain_truth, candidate, base))
        for metric, group, truth, candidate, base in groups:
            difference = group[candidate].eq(truth).astype(int) - group[base].eq(truth).astype(int)
            diff_weight = difference * group.weight_m
            for unit in ("hole", "fold"):
                weight = group.weight_m.groupby(group[unit]).sum()
                diff = diff_weight.groupby(group[unit]).sum().reindex(weight.index)
                n = len(weight)
                choices = np.random.default_rng(SEED).integers(0, n, size=(4000, n))
                bootstrap = diff.to_numpy()[choices].sum(axis=1) / weight.to_numpy()[choices].sum(axis=1)
                lower, upper = np.quantile(bootstrap, [.025, .975])
                rows.append(dict(protocol=protocol, metric=metric, candidate=candidate, baseline=base,
                                 unit=unit, n_units=n, delta=diff.sum()/weight.sum(),
                                 low_95=lower, high_95=upper))
    return pd.DataFrame(rows)


def run():
    points, surfaces = collect_predictions()
    points.to_csv(OUT / "point_predictions.csv.gz", index=False)
    surfaces.to_csv(OUT / "interface_predictions.csv.gz", index=False)
    interface_results(surfaces).to_csv(OUT / "interface_metrics.csv", index=False)
    interface_differences(surfaces).to_csv(OUT / "interface_paired_differences.csv", index=False)
    for name, rows in material_results(points).items():
        pd.DataFrame(rows).to_csv(OUT / f"{name}.csv", index=False)
    paired_results(points).to_csv(OUT / "paired_differences.csv", index=False)
    provenance = [CONTROLS, INTERVAL_STATES, MESH_SUPPORT, TRUTH, FOLD_CACHE, POINT_PRED,
                  CURRENT / "interface_predictions.csv.gz", CURRENT / "facies_predictions.csv.gz",
                  ROOT / "experiments/reports/analysis/raw_stratification_rules_20261113/raw_interval_inventory.csv"]
    manifest = dict(points=len(points), interfaces=len(surfaces), boreholes_per_protocol=182,
                    retained_source_interfaces=FIVE, seed=SEED, repeats=4000,
                    source_sha256={p.relative_to(ROOT).as_posix(): hashlib.sha256(p.read_bytes()).hexdigest()
                                   for p in provenance})
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")


if __name__ == "__main__":
    run()

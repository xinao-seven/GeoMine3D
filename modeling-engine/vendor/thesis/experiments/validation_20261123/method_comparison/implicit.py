"""Compare material predictors on the same coal-above held-out samples."""

import argparse
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.spatial import cKDTree
from threadpoolctl import threadpool_limits

OUT = Path(__file__).resolve().parent
ROOT = OUT.parents[2]
sys.path[:0] = [str(ROOT / path) for path in (
    "experiments/scripts", "experiments/validation_20261122/envelope",
)]
from env_common import POINT_PRED, confusion, envelope_masks, load_collars, load_folds, macro_f1_from_cm, metric
from indicator_kriging_trial_20261113 import K, Kriger, repair_probabilities, variograms
from step3_two_arm_materials import field_scores, physical_training, thickness_errors
import common as framework

KEY = ["protocol", "fold", "hole"]
FIXED_ASSIGNMENTS = ((2, 3, 0), (6, 7, 0), (7, 8, 1), (8, 9, 2))


def regular_points(train, raw, intervals, collars):
    rows = []
    for hole, group in raw[raw.hole.isin(train)].groupby("hole"):
        roof = float(intervals.loc[hole, ("top_depth", "L10")])
        soil = float(intervals.loc[hole, ("top_depth", "L03")])
        depths = np.arange(soil + .5, roof, 1.)
        location = collars.loc[hole]
        for row in group.itertuples(index=False):
            inside = depths[(depths >= row.top_depth) & (depths < row.bottom_depth)]
            rows.extend((hole, location.x, location.y, roof - dd, row.truth, 1.) for dd in inside)
    return pd.DataFrame(rows, columns=["hole", "x", "y", "h", "truth", "weight"])


def kriging_models(training, regular):
    specifications, _ = variograms(regular, "h")
    models = [Kriger(training, "h", specifications[cls]) for cls in range(3)]
    return models, [{"class": cls, **specifications[cls]} for cls in range(3)]


def indicator_prediction(models, query):
    raw = np.column_stack([model.predict(query, neighbors=K)[0][:, cls]
                           for cls, model in enumerate(models)])
    prior = models[0].prior[:3]
    scores = repair_probabilities(raw, prior)
    return (scores / np.sqrt(prior)).argmax(axis=1)


def predict_fold(points, training, models, surface):
    q = points if surface is None else points.drop(columns=[f"z{i}" for i in range(11)]).merge(
        surface, on="hole", validate="many_to_one", sort=False
    )
    assert q[KEY + ["depth_m"]].equals(points[KEY + ["depth_m"]])
    q = q.assign(h_coal=q.z - q.z9, h=q.z - q.z9)
    reject = envelope_masks(q, q.z2, q.z4, q.z5, q.z9)["reject"].to_numpy()
    kernel = field_scores(training.assign(facies=training.truth), q, "h_coal", relative_scale=10.).argmax(axis=1)
    indicator = indicator_prediction(models, q)
    if surface is not None:
        return {"ok_kernel": np.where(reject, 3, kernel), "ok_indicator": np.where(reject, 3, indicator)}

    np.testing.assert_array_equal(np.where(reject, 3, kernel), q.new_pred)
    fixed = kernel.copy()
    for upper, lower, label in FIXED_ASSIGNMENTS:
        inside = (q.z <= q[f"z{upper}"] + 1e-8) & (q.z >= q[f"z{lower}"] - 1e-8)
        fixed[inside] = label
    nearest = cKDTree(training[["x", "y", "h"]].to_numpy() / [850., 850., 10.])
    _, idx = nearest.query(q[["x", "y", "h"]].to_numpy() / [850., 850., 10.])
    priors = np.bincount(training.truth, weights=training.weight, minlength=3)
    alternatives = {"gp_kernel": kernel, "gp_indicator": indicator, "gp_fixed_bands": fixed,
                    "gp_prior_majority": np.full(len(q), priors.argmax()),
                    "gp_nearest_sample": training.truth.to_numpy()[idx]}
    return {name: np.where(reject, 3, pred) for name, pred in alternatives.items()}


def summarize(predictions, methods, suffix):
    rows, intervals, thickness = [], [], []
    for protocol, points in predictions.groupby("protocol", sort=True):
        for method in methods:
            for window, group in (("full", points), ("roof10", points[points.window_roof10])):
                estimates = metric(confusion(group, group[method].to_numpy()))
                coverage = 1 - estimates["outside_fraction"]
                rows.append(dict(protocol=protocol, method=method, window=window, holes=group.hole.nunique(),
                                 coverage=coverage, in_domain_accuracy=estimates["accuracy"] / coverage, **estimates))
        for unit in ("hole", "fold"):
            groups = list(points.groupby(unit, sort=True))
            rng = np.random.default_rng(20261123)
            samples = rng.integers(0, len(groups), size=(4000, len(groups)))
            matrices = {name: np.stack([confusion(g, g[name].to_numpy()) for _, g in groups])
                        for name in ["gp_kernel", *[method for method in methods if method != "gp_kernel"]]}
            original = matrices["gp_kernel"]
            original_boot = macro_f1_from_cm(original[samples].sum(axis=1))
            for method in methods:
                if method == "gp_kernel":
                    continue
                cm = matrices[method]
                delta = macro_f1_from_cm(cm.sum(0)) - macro_f1_from_cm(original.sum(0))
                draws = macro_f1_from_cm(cm[samples].sum(axis=1)) - original_boot
                lo, hi = np.quantile(draws, [.025, .975])
                intervals.append(dict(protocol=protocol, method=method, unit=unit, n=len(groups),
                                      delta_vs_gp_kernel=delta, lo=lo, hi=hi))
    for (protocol, arm, cls), group in thickness_errors(predictions, tuple((m, m) for m in methods)).groupby(
        ["protocol", "arm", "facies"], sort=True
    ):
        thickness.append(dict(protocol=protocol, method=arm, facies=cls, n=len(group),
                              rmse_m=np.sqrt(np.mean(group.error_m**2)), bias_m=group.error_m.mean()))
    for name, values in (("metrics", rows), ("intervals", intervals), ("thickness", thickness)):
        pd.DataFrame(values).to_csv(OUT / f"{suffix}_{name}.csv", index=False, encoding="utf-8-sig")


def run(joint):
    archive = pd.read_csv(POINT_PRED)
    collars = load_collars()
    intervals = framework.interval_table()
    raw = framework.raw_segments()
    if joint:
        geometry = pd.read_csv(OUT / "explicit_predictions.csv.gz")
        geometry = geometry[geometry.method.eq("ok_reml")]
    outputs, parameters = [], []
    with threadpool_limits(limits=1):
        for (protocol, fold), (train, test) in load_folds().items():
            if joint and protocol == "edge_block":
                continue
            points = archive[archive.protocol.eq(protocol) & archive.fold.eq(fold)].reset_index(drop=True)
            train_points = physical_training(train, collars, intervals).rename(columns={"facies": "truth"})
            train_points = train_points.assign(h=train_points.h_coal, h_lo=train_points.h_coal, h_hi=train_points.h_coal)
            assert set(points.hole) == test and set(train_points.hole) == train and train.isdisjoint(test)
            models, specs = kriging_models(train_points, regular_points(train, raw, intervals, collars))
            keep = points[KEY + ["depth_m", "segment_uid", "truth", "weight_m", "window_roof10"]].copy()
            if joint:
                surfaces = geometry[geometry.protocol.eq(protocol) & geometry.fold.eq(fold)]
                keep["gp_kernel"] = points.new_pred
                keep = keep.assign(**predict_fold(points, train_points, models,
                                                  surfaces[["hole", *[f"z{i}" for i in range(11)]]]))
            else:
                keep = keep.assign(**predict_fold(points, train_points, models, None))
            outputs.append(keep)
            parameters.extend(dict(protocol=protocol, fold=fold, **spec) for spec in specs)
            print(f"{protocol}/{fold}: material comparison complete", flush=True)
    predictions = pd.concat(outputs, ignore_index=True)
    suffix = "joint" if joint else "implicit"
    parents = KEY + ["depth_m", "segment_uid", "truth", "weight_m", "window_roof10"]
    methods = [name for name in predictions if name not in parents]
    predictions.to_csv(OUT / f"{suffix}_predictions.csv.gz", index=False)
    pd.DataFrame(parameters).to_csv(OUT / f"{suffix}_variograms.csv", index=False)
    summarize(predictions, methods, suffix)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--joint", action="store_true")
    run(parser.parse_args().joint)

"""Propagate candidate fold geometry to the existing three-class field."""
from pathlib import Path
import sys

import numpy as np
import pandas as pd
from threadpoolctl import threadpool_limits

OUT = Path(__file__).resolve().parent
sys.path.insert(0, str(OUT.parent / "method_comparison"))
from explicit import KEY
from env_common import POINT_PRED, envelope_masks, load_collars, load_folds
from step3_two_arm_materials import field_scores, fw, physical_training


def scores(frame, column):
    weights = frame.weight_m.to_numpy()
    accepted = frame[column].lt(3).to_numpy()
    correct = frame[column].eq(frame.truth).to_numpy()
    return {
        "holes": frame.hole.nunique(),
        "length_m": weights.sum(),
        "coverage": weights[accepted].sum()/weights.sum(),
        "in_domain_accuracy": weights[correct].sum()/weights[accepted].sum(),
        "full_accuracy": weights[correct].sum()/weights.sum(),
        **{f"recall_{i}": weights[correct & frame.truth.eq(i)].sum()/weights[frame.truth.eq(i)].sum()
           for i in range(3)},
    }


def join_geometry(points, geometry):
    surfaces = [f"z{i}" for i in (2, 4, 5, 9)]
    q = points.drop(columns=surfaces).merge(geometry[["hole", *surfaces]], on="hole",
                                          validate="many_to_one", sort=False)
    assert q[KEY + ["depth_m"]].equals(points[KEY + ["depth_m"]])
    return q


def classify(points, training, absolute=False):
    coord = "z" if absolute else "h_coal"
    query = points.assign(h_coal=points.z-points.z9)
    reject = envelope_masks(query, *(query[f"z{i}"] for i in (2, 4, 5, 9)))["reject"]
    decision = field_scores(training, query, coord, relative_scale=10.).argmax(axis=1)
    return np.where(reject, 3, decision)


def paired_intervals(result):
    comparisons = (
        ("clean_ard_replay", "legacy_ard"),
        ("shared_matern", "clean_ard_replay"),
        ("shared_matern_jbs", "shared_matern"),
        ("shared_ard_jbs", "clean_ard_replay"),
        ("clean_ard_replay", "clean_ard_replay_absolute_z"),
        ("shared_matern", "shared_matern_absolute_z"),
    )
    rows = []
    for protocol, points in result.groupby("protocol"):
        for unit in ("hole", "fold"):
            groups = points[unit]
            total = points.weight_m.groupby(groups).sum().to_numpy()
            draws = np.random.default_rng(20261123).integers(0,len(total),size=(4000,len(total)))
            for name,reference in comparisons:
                for label in ("coverage", "full_accuracy"):
                    if label == "coverage":
                        a,b = points[name].lt(3),points[reference].lt(3)
                    else:
                        a,b = points[name].eq(points.truth),points[reference].eq(points.truth)
                    diff = ((a.astype(int)-b.astype(int))*points.weight_m).groupby(groups).sum().to_numpy()
                    delta = diff.sum()/total.sum()
                    low, high = np.quantile(diff[draws].sum(1)/total[draws].sum(1),[.025,.975])
                    rows.append(dict(protocol=protocol,unit=unit,n_units=len(total),a=name,b=reference,
                                     metric=label,delta=delta,lower_95=low,upper_95=high))
    return pd.DataFrame(rows)


def run():
    archive = pd.read_csv(POINT_PRED)
    candidates = pd.read_csv(OUT/"interface_predictions.csv.gz")
    arms = ["legacy_ard", "clean_ard_replay", "shared_matern", "shared_matern_jbs", "shared_ard_jbs"]
    collars, intervals = load_collars(), fw.interval_table()
    output = []
    with threadpool_limits(limits=1):
        for (protocol, fold), (train, test) in load_folds().items():
            if protocol == "edge_block":
                continue
            points = archive[archive.protocol.eq(protocol) & archive.fold.eq(fold)].reset_index(drop=True)
            training = physical_training(train, collars, intervals)
            assert set(training.hole) == train and set(points.hole) == test
            keep = points[KEY+["depth_m","segment_uid","truth","weight_m","window_roof10"]].copy()
            for name in arms:
                geometry = candidates[candidates.protocol.eq(protocol) &
                                      candidates.fold.eq(fold) & candidates.method.eq(name)]
                query = join_geometry(points, geometry)
                keep[name] = classify(query,training)
                if name == "legacy_ard":
                    np.testing.assert_array_equal(keep[name].to_numpy(),points.new_pred.to_numpy())
                elif name in ("clean_ard_replay","shared_matern"):
                    keep[f"{name}_absolute_z"] = classify(query,training,absolute=True)
            output.append(keep)
            print(f"{protocol} {fold}/5 complete",flush=True)
    result = pd.concat(output,ignore_index=True)
    result.to_csv(OUT/"facies_predictions.csv.gz",index=False)
    arms += ["clean_ard_replay_absolute_z","shared_matern_absolute_z"]
    rows, thickness = [], []
    for protocol, frame in result.groupby("protocol"):
        for arm in arms:
            for window, part in (("full",frame),("roof10",frame.loc[frame.window_roof10])):
                rows.append(dict(protocol=protocol,method=arm,window=window,**scores(part,arm)))
            for i in range(3):
                actual = frame.weight_m.where(frame.truth.eq(i),0).groupby(frame.hole).sum()
                predicted = frame.weight_m.where(frame[arm].eq(i),0).groupby(frame.hole).sum()
                err = predicted-actual
                thickness.append(dict(protocol=protocol,method=arm,facies=i,holes=len(err),
                                      mae_m=np.abs(err).mean(),rmse_m=np.sqrt((err**2).mean()),
                                      bias_m=err.mean()))
    pd.DataFrame(rows).to_csv(OUT/"facies_metrics.csv",index=False)
    pd.DataFrame(thickness).to_csv(OUT/"facies_thickness_metrics.csv",index=False)
    paired_intervals(result).to_csv(OUT/"facies_paired_intervals.csv",index=False)


if __name__ == "__main__":
    run()

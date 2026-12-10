"""Step 3: paired two-arm evaluation on the frozen full denominator.

Baseline arm  = frozen `new_pred` (verified pointwise by rebuilding the fold
                fields exactly as final_validation.py did).
Candidate arm = identical fold fields and query scores, only the upper envelope
                wall moves to the coal-anchor drift soil bottom (step 2, mix=0.5).
Out-of-envelope points and points inside the predicted coal2-2 mask are label 3
(wrong) in both arms. No tuning anywhere.
"""
from __future__ import annotations

import json
import sys
import time
from pathlib import Path

sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np
import pandas as pd
from threadpoolctl import threadpool_limits

import env_common as c
sys.path.insert(0, str(c.ROOT))
sys.path.insert(0, str(c.VALID / "framework/scripts"))
import common as fw
from src.modeling.refined_hybrid import FaciesField

HORIZONTAL_M = 850.0
RELATIVE_SCALE = 0.10          # u_shared arm (framework constant)
VERTICAL_M = 10.0              # h_coal arm (framework constant)
ALPHA = 0.5


def read_facies_training() -> pd.DataFrame:
    frame = pd.read_csv(c.TRAIN_CACHE)
    frame["hole"] = c.normalized_id(frame.hole)
    frame["protocol"] = frame.protocol.astype(str)
    frame["fold"] = frame.fold.astype(int)
    frame["facies"] = frame.facies.astype(int)
    return frame


def physical_training(train_holes: set[str], collars: pd.DataFrame, wide: pd.DataFrame) -> pd.DataFrame:
    """Verbatim from final_validation.py:122-148."""
    raw = fw.raw_segments()
    raw = raw[raw.hole.isin(train_holes)].copy()
    rows = []
    for rec in raw.itertuples(index=False):
        collar_z = float(collars.loc[rec.hole, "z"])
        measured_coal_top_z = collar_z - float(wide.loc[rec.hole, ("top_depth", "L10")])
        length = float(rec.length_m)
        n = max(1, int(np.ceil(length / 1.0)))
        for depth in rec.top_depth + (np.arange(n) + 0.5) * length / n:
            z = collar_z - float(depth)
            rows.append({"hole": rec.hole, "x": float(collars.loc[rec.hole, "x"]),
                         "y": float(collars.loc[rec.hole, "y"]), "z": z,
                         "h_coal": z - measured_coal_top_z, "facies": int(rec.truth),
                         "weight": float(length / n)})
    return pd.DataFrame(rows)


def field_scores(train: pd.DataFrame, query: pd.DataFrame, coordinate: str,
                 relative_scale: float) -> np.ndarray:
    train = train.assign(u=train[coordinate].to_numpy(float))
    model = FaciesField(train, HORIZONTAL_M, relative_scale, ALPHA, n_classes=3)
    return model.scores(query[["x", "y"]].to_numpy(float), query[coordinate].to_numpy(float))


def explicit_old_rules(query: pd.DataFrame, old: np.ndarray) -> np.ndarray:
    """Verbatim explicit S/F/M band assignment from final_validation.predict()."""
    old = np.where((query.z <= query.z2 + 1e-8) & (query.z >= query.z3 - 1e-8), 0, old)
    old = np.where((query.z <= query.z6 + 1e-8) & (query.z >= query.z7 - 1e-8), 0, old)
    old = np.where((query.z <= query.z7 + 1e-8) & (query.z >= query.z8 - 1e-8), 1, old)
    old = np.where((query.z <= query.z8 + 1e-8) & (query.z >= query.z9 - 1e-8), 2, old)
    return old


def attach_query_coordinates(frame: pd.DataFrame) -> pd.DataFrame:
    """Verbatim from final_validation.py:78-96 (u_shared and h_coal columns)."""
    out = frame.copy()
    z = out.z.to_numpy(float)
    z3, z4, z5, z6, z9 = [out[f"z{i}"].to_numpy(float) for i in (3, 4, 5, 6, 9)]
    coal22 = z4 > z5 + 1e-9
    out["predicted_coal22_mask"] = coal22
    out["predicted_coal22_inside"] = coal22 & (z <= z4 + 1e-8) & (z >= z5 - 1e-8)
    upper = (z <= z3 + 1e-8) & (z >= z4 - 1e-8)
    middle = (z <= z5 + 1e-8) & (z >= z6 - 1e-8)
    out["predicted_mixed_inside"] = upper | middle
    out["predicted_region"] = np.where(upper, 3, np.where(middle, 5, 0))
    out["u_shared"] = np.clip((z3 - z) / np.maximum(z3 - z6, 1e-9), 0.0, 1.0)
    out["h_coal"] = z - z9
    out["two_wall_inside"] = (z <= out.z2.to_numpy(float) + 1e-8) & (z >= z9 - 1e-8)
    return out


def thickness_errors(points: pd.DataFrame, arms: tuple[tuple[str, str], ...]) -> pd.DataFrame:
    rows = []
    for (protocol, fold, hole), frame in points.groupby(["protocol", "fold", "hole"], sort=True):
        for name, column in arms:
            for cls in range(3):
                truth = float(frame.loc[frame.truth.eq(cls), "weight_m"].sum())
                pred = float(frame.loc[frame[column].eq(cls), "weight_m"].sum())
                rows.append(dict(arm=name, protocol=protocol, fold=int(fold), hole=hole,
                                 facies=cls, true_m=truth, predicted_m=pred,
                                 error_m=pred - truth))
    return pd.DataFrame(rows)


def envelope_groups(points: pd.DataFrame) -> pd.DataFrame:
    base_reject = points.base_reject.to_numpy(bool)
    cand_reject = points.cand_reject.to_numpy(bool)
    weight = points.weight_m.to_numpy(float)
    truth = points.truth.to_numpy(int)
    base_ok = (points.base_pred.to_numpy(int) == truth) & ~base_reject
    cand_ok = (points.cand_pred.to_numpy(int) == truth) & ~cand_reject
    groups = {
        "both_accept": ~base_reject & ~cand_reject,
        "only_candidate_accepts": base_reject & ~cand_reject,
        "only_baseline_accepts": ~base_reject & cand_reject,
        "both_reject": base_reject & cand_reject,
    }
    rows = []
    for protocol, frame_mask in points.groupby("protocol").groups.items():
        idx = np.array(list(frame_mask))
        for name, mask_local in groups.items():
            m = mask_local[idx]
            rows.append(dict(protocol=protocol, group=name,
                             length_m=float(weight[idx][m].sum()),
                             baseline_correct_m=float(weight[idx][m & base_ok[idx]].sum()),
                             candidate_correct_m=float(weight[idx][m & cand_ok[idx]].sum()),
                             points=int(m.sum())))
    table = pd.DataFrame(rows)
    only_cand = table[table.group.eq("only_candidate_accepts")].copy()
    only_cand["candidate_wrong_m"] = only_cand.length_m - only_cand.candidate_correct_m
    return table, only_cand


def contact_errors(collars: pd.DataFrame, geometry_base: pd.DataFrame,
                   geometry_cand: pd.DataFrame, contacts: set[str]) -> pd.DataFrame:
    soil_depth = pd.read_csv(c.ROOT / "data/project_data/merge/intervals_hybrid5.csv")
    soil_depth["hole"] = c.normalized_id(soil_depth.borehole_id)
    soil_depth = soil_depth[soil_depth.layer_name.eq("土层")].set_index("hole").bottom_depth
    model_holes = geometry_base.hole.unique()
    measured = pd.Series(
        collars.z.loc[model_holes].to_numpy()
        - soil_depth.reindex(model_holes).to_numpy(float), index=model_holes)
    keys = ["protocol", "fold", "hole"]
    base = geometry_base[keys + ["z2"]].rename(columns={"z2": "z2_base"})
    cand = geometry_cand[keys + ["z2"]].rename(columns={"z2": "z2_cand"})
    merged = base.merge(cand, on=keys, validate="one_to_one")
    merged["measured_m"] = measured.reindex(merged.hole).to_numpy(float)
    merged["in_paper_contacts"] = merged.hole.isin(contacts)
    merged["error_base_m"] = merged.z2_base - merged.measured_m
    merged["error_cand_m"] = merged.z2_cand - merged.measured_m
    return merged


def contact_summary(errors: pd.DataFrame) -> pd.DataFrame:
    rows = []
    for protocol, frame in errors.groupby("protocol", sort=True):
        frame = frame[frame.in_paper_contacts]
        for name, column in (("baseline", "error_base_m"), ("candidate", "error_cand_m")):
            e = frame[column].to_numpy(float)
            positive = e[e > 0]
            negative = e[e < 0]
            row = dict(protocol=protocol, arm=name, contacts=len(e),
                       rmse_m=float(np.sqrt(np.mean(e ** 2))), mae_m=float(np.abs(e).mean()),
                       bias_m=float(e.mean()),
                       # Same-denominator decomposition over ALL measured contacts:
                       # over+missed equals MAE, over-missed equals signed bias.
                       over_included_all_mean_m=float(np.maximum(e, 0.0).mean()),
                       missed_all_mean_m=float(np.maximum(-e, 0.0).mean()),
                       # Conditional means with the denominator stated in the name.
                       over_included_positive_holes_mean_m=float(positive.mean()) if len(positive) else 0.0,
                       over_included_n=int(len(positive)),
                       missed_negative_holes_mean_m=float(np.abs(negative).mean()) if len(negative) else 0.0,
                       missed_n=int(len(negative)),
                       max_abs_m=float(np.abs(e).max()))
            if abs(row["over_included_all_mean_m"] + row["missed_all_mean_m"] - row["mae_m"]) > 1e-9:
                raise ValueError(f"{protocol}/{name}: positive+negative parts do not sum to MAE")
            if abs(row["over_included_all_mean_m"] - row["missed_all_mean_m"] - row["bias_m"]) > 1e-9:
                raise ValueError(f"{protocol}/{name}: positive-negative parts do not equal bias")
            rows.append(row)
    return pd.DataFrame(rows)


def contact_by_fold(errors: pd.DataFrame) -> pd.DataFrame:
    rows = []
    for (protocol, fold), frame in errors[errors.in_paper_contacts].groupby(
            ["protocol", "fold"], sort=True):
        eb = frame.error_base_m.to_numpy(float)
        ec = frame.error_cand_m.to_numpy(float)
        rows.append(dict(protocol=protocol, fold=int(fold), contacts=len(frame),
                         baseline_rmse_m=float(np.sqrt(np.mean(eb ** 2))),
                         candidate_rmse_m=float(np.sqrt(np.mean(ec ** 2))),
                         delta_rmse_m=float(np.sqrt(np.mean(ec ** 2)) - np.sqrt(np.mean(eb ** 2))),
                         baseline_bias_m=float(eb.mean()), candidate_bias_m=float(ec.mean())))
    return pd.DataFrame(rows)


def bootstrap_intervals(points: pd.DataFrame, errors: pd.DataFrame) -> tuple[pd.DataFrame, dict]:
    """Hole-level paired bootstrap (4,000 reps) and whole-fold descriptive intervals.

    `delta_point` is the ORIGINAL pooled-sample difference (candidate minus
    baseline), identical across resampling units; the mean of the bootstrap
    deltas is reported separately in `bootstrap_delta_mean`. CIs come from the
    resampled-delta quantiles. Seeds follow the framework convention: one
    stream per resampling unit, drawn in sorted (protocol, analysis) order.
    """
    reps = c.BOOT_REPS
    records, seed_log = [], {}

    def point_metrics(protocol: str) -> tuple[float, float]:
        frame = points[points.protocol.eq(protocol)]
        return (
            float(c.metric(c.confusion(frame, frame.base_pred.to_numpy(int)))["macro_f1"]),
            float(c.metric(c.confusion(frame, frame.cand_pred.to_numpy(int)))["macro_f1"]))

    for protocol in sorted(points.protocol.unique()):
        frame = points[points.protocol.eq(protocol)]
        base_f1_point, cand_f1_point = point_metrics(protocol)
        holes = sorted(frame.hole.unique())
        per_hole = []
        for hole in holes:
            g = frame[frame.hole.eq(hole)]
            per_hole.append(np.r_[c.confusion(g, g.base_pred.to_numpy(int)).ravel(),
                                  c.confusion(g, g.cand_pred.to_numpy(int)).ravel()])
        unit_matrix = np.asarray(per_hole, float)
        rng = np.random.default_rng(c.SEED_HOLE)
        seed_log[f"{protocol}/macro_f1/hole"] = dict(seed=c.SEED_HOLE, units=len(holes), reps=reps)
        idx = rng.integers(0, len(holes), size=(reps, len(holes)))
        sums = unit_matrix[idx].sum(axis=1)
        base_f1 = c.macro_f1_from_cm(sums[:, :12].reshape(-1, 3, 4))
        cand_f1 = c.macro_f1_from_cm(sums[:, 12:].reshape(-1, 3, 4))
        delta = cand_f1 - base_f1
        records.append(dict(protocol=protocol, metric="macro_f1", unit="hole", units=len(holes),
                            repetitions=reps, seed=c.SEED_HOLE,
                            baseline_point=base_f1_point, candidate_point=cand_f1_point,
                            delta_point=cand_f1_point - base_f1_point,
                            bootstrap_delta_mean=float(np.nanmean(delta)),
                            ci_low=float(np.nanquantile(delta, 0.025)),
                            ci_high=float(np.nanquantile(delta, 0.975)),
                            positive_reps=int((delta > 0).sum()), negative_reps=int((delta < 0).sum())))

        contact_frame = errors[errors.in_paper_contacts & errors.protocol.eq(protocol)]
        contact_holes = sorted(contact_frame.hole.unique())
        eb = contact_frame.set_index("hole").loc[contact_holes, "error_base_m"].to_numpy(float)
        ec = contact_frame.set_index("hole").loc[contact_holes, "error_cand_m"].to_numpy(float)
        base_rmse_point = float(np.sqrt(np.mean(eb ** 2)))
        cand_rmse_point = float(np.sqrt(np.mean(ec ** 2)))
        rng = np.random.default_rng(c.SEED_HOLE)
        seed_log[f"{protocol}/soil_rmse/hole"] = dict(seed=c.SEED_HOLE, units=len(contact_holes), reps=reps)
        idx = rng.integers(0, len(contact_holes), size=(reps, len(contact_holes)))
        base_rmse = np.sqrt((eb[idx] ** 2).mean(axis=1))
        cand_rmse = np.sqrt((ec[idx] ** 2).mean(axis=1))
        delta = cand_rmse - base_rmse
        records.append(dict(protocol=protocol, metric="soil_bottom_rmse", unit="hole",
                            units=len(contact_holes), repetitions=reps, seed=c.SEED_HOLE,
                            baseline_point=base_rmse_point, candidate_point=cand_rmse_point,
                            delta_point=cand_rmse_point - base_rmse_point,
                            bootstrap_delta_mean=float(delta.mean()),
                            ci_low=float(np.quantile(delta, 0.025)),
                            ci_high=float(np.quantile(delta, 0.975)),
                            positive_reps=int((delta > 0).sum()), negative_reps=int((delta < 0).sum())))

    for protocol in ("borehole", "spatial_block"):
        frame = points[points.protocol.eq(protocol)]
        base_f1_point, cand_f1_point = point_metrics(protocol)
        folds = sorted(frame.fold.unique())
        per_fold = []
        for fold in folds:
            g = frame[frame.fold.eq(fold)]
            per_fold.append(np.r_[c.confusion(g, g.base_pred.to_numpy(int)).ravel(),
                                  c.confusion(g, g.cand_pred.to_numpy(int)).ravel()])
        unit_matrix = np.asarray(per_fold, float)
        rng = np.random.default_rng(c.SEED_FOLD)
        seed_log[f"{protocol}/macro_f1/fold"] = dict(seed=c.SEED_FOLD, units=len(folds), reps=reps)
        idx = rng.integers(0, len(folds), size=(reps, len(folds)))
        sums = unit_matrix[idx].sum(axis=1)
        base_f1 = c.macro_f1_from_cm(sums[:, :12].reshape(-1, 3, 4))
        cand_f1 = c.macro_f1_from_cm(sums[:, 12:].reshape(-1, 3, 4))
        delta = cand_f1 - base_f1
        records.append(dict(protocol=protocol, metric="macro_f1", unit="fold", units=len(folds),
                            repetitions=reps, seed=c.SEED_FOLD,
                            baseline_point=base_f1_point, candidate_point=cand_f1_point,
                            delta_point=cand_f1_point - base_f1_point,
                            bootstrap_delta_mean=float(np.nanmean(delta)),
                            ci_low=float(np.nanquantile(delta, 0.025)),
                            ci_high=float(np.nanquantile(delta, 0.975)),
                            positive_reps=int((delta > 0).sum()), negative_reps=int((delta < 0).sum())))
        contact_frame = errors[errors.in_paper_contacts & errors.protocol.eq(protocol)]
        sq_base, sq_cand, counts = [], [], []
        for fold in folds:
            g = contact_frame[contact_frame.fold.eq(fold)]
            sq_base.append(float((g.error_base_m ** 2).sum()))
            sq_cand.append(float((g.error_cand_m ** 2).sum()))
            counts.append(int(len(g)))
        sq_base, sq_cand, counts = np.asarray(sq_base, float), np.asarray(sq_cand, float), np.asarray(counts, float)
        base_rmse_point = float(np.sqrt(sq_base.sum() / counts.sum()))
        cand_rmse_point = float(np.sqrt(sq_cand.sum() / counts.sum()))
        rng = np.random.default_rng(c.SEED_FOLD)
        seed_log[f"{protocol}/soil_rmse/fold"] = dict(seed=c.SEED_FOLD, units=len(folds), reps=reps)
        idx = rng.integers(0, len(folds), size=(reps, len(folds)))
        base_rmse = np.sqrt(sq_base[idx].sum(axis=1) / counts[idx].sum(axis=1))
        cand_rmse = np.sqrt(sq_cand[idx].sum(axis=1) / counts[idx].sum(axis=1))
        delta = cand_rmse - base_rmse
        records.append(dict(protocol=protocol, metric="soil_bottom_rmse", unit="fold",
                            units=len(folds), repetitions=reps, seed=c.SEED_FOLD,
                            baseline_point=base_rmse_point, candidate_point=cand_rmse_point,
                            delta_point=cand_rmse_point - base_rmse_point,
                            bootstrap_delta_mean=float(delta.mean()),
                            ci_low=float(np.quantile(delta, 0.025)),
                            ci_high=float(np.quantile(delta, 0.975)),
                            positive_reps=int((delta > 0).sum()), negative_reps=int((delta < 0).sum())))
    table = pd.DataFrame(records)
    # Acceptance: the original-sample point difference must not depend on the
    # resampling unit; hole-level and fold-level rows of the same protocol and
    # metric must agree.
    for (protocol, metric), group in table.groupby(["protocol", "metric"]):
        spread = float(group.delta_point.max() - group.delta_point.min())
        if spread > 1e-12:
            raise ValueError(f"{protocol}/{metric}: delta_point differs across "
                             f"resampling units by {spread:.3e}")
    return table, seed_log


def main() -> None:
    started = time.time()
    frozen = pd.read_csv(c.POINT_PRED)
    frozen["hole"] = c.normalized_id(frozen.hole)
    points = pd.read_csv(c.EVAL_POINTS)
    points["hole"] = c.normalized_id(points.hole)
    collars = c.load_collars()
    wide = fw.interval_table()
    folds = c.load_folds()
    contacts = c.measured_soil_contacts()

    geometry_base = pd.read_csv(c.REFERENCE_GEOMETRY)
    geometry_base["hole"] = c.normalized_id(geometry_base.hole)
    geometry_base["protocol"] = geometry_base.protocol.astype(str)
    geometry_base["fold"] = geometry_base.fold.astype(int)
    geometry_cand = pd.read_csv(c.OUT / "step2_candidate_geometry.csv")
    geometry_cand["hole"] = c.normalized_id(geometry_cand.hole)
    geometry_cand["protocol"] = geometry_cand.protocol.astype(str)
    geometry_cand["fold"] = geometry_cand.fold.astype(int)
    if set(map(tuple, geometry_base[["protocol", "fold", "hole"]].itertuples(index=False, name=None))) != \
       set(map(tuple, geometry_cand[["protocol", "fold", "hole"]].itertuples(index=False, name=None))):
        raise ValueError("Candidate geometry keys differ from reference keys")
    zcols = [f"z{i}" for i in range(12)]
    check = geometry_base[["protocol", "fold", "hole"] + zcols].merge(
        geometry_cand[["protocol", "fold", "hole"] + zcols], on=["protocol", "fold", "hole"],
        suffixes=("_base", "_cand"))
    fixed_max = float(np.abs(
        check[[f"z{i}_cand" for i in (9, 10)]].to_numpy()
        - check[[f"z{i}_base" for i in (9, 10)]].to_numpy()).max())
    if fixed_max > 1e-9:
        raise ValueError(f"Candidate moved a fixed coal3-1 face: {fixed_max:.3e} m")
    induced = pd.read_csv(c.OUT / "step2_hole_deltas.csv")
    induced_max = {f"z{i}": float(induced[f"d{i}_m"].abs().max()) for i in range(1, 11)}
    induced_holes = int((induced[[f"d{i}_m" for i in range(1, 11)]].abs().max(axis=1) > 1e-6).sum())

    train_cache = read_facies_training()
    parts = []
    field_audit = []
    with threadpool_limits(limits=1):
        for (protocol, fold), (train_holes, test_holes) in sorted(folds.items()):
            test = points[points.hole.isin(test_holes)].copy()
            test["protocol"] = protocol
            test["fold"] = fold
            geo_base = geometry_base[(geometry_base.protocol.eq(protocol))
                                     & (geometry_base.fold.eq(fold))][["hole"] + zcols]
            geo_cand = geometry_cand[(geometry_cand.protocol.eq(protocol))
                                     & (geometry_cand.fold.eq(fold))][["hole"] + zcols]
            test = test.merge(geo_base.rename(columns={f"z{i}": f"z{i}" for i in range(12)}),
                              on="hole", validate="many_to_one")
            cand_cols = geo_cand.set_index("hole")[zcols]
            for i in range(12):
                test[f"c{i}"] = test.hole.map(cand_cols[f"z{i}"])
            if test[[f"c{i}" for i in range(12)]].isna().any().any():
                raise ValueError(f"{protocol}/{fold}: missing candidate geometry")
            test = attach_query_coordinates(test)
            # Frozen depth_m was stored with ~8 significant digits; merge on a
            # round(6) depth key (sample spacing is ~0.5 m, so this is unambiguous).
            test["key_depth_m"] = np.round(test.depth_m.to_numpy(float), 6)
            frozen_keyed = frozen[(frozen.protocol.eq(protocol)) & (frozen.fold.eq(fold))][
                ["hole", "segment_uid", "depth_m", "u_shared", "old_pred", "new_pred"]].copy()
            frozen_keyed["key_depth_m"] = np.round(frozen_keyed.depth_m.to_numpy(float), 6)
            test = test.merge(frozen_keyed.drop(columns="depth_m"),
                              on=["hole", "segment_uid", "key_depth_m"],
                              validate="many_to_one", how="left",
                              suffixes=("", "_frozen"))
            if test[["old_pred", "new_pred", "u_shared_frozen"]].isna().any().any():
                raise ValueError(f"{protocol}/{fold}: frozen lookup incomplete")
            if not np.allclose(test.u_shared.to_numpy(float),
                               test["u_shared_frozen"].to_numpy(float), atol=1e-12):
                raise ValueError(f"{protocol}/{fold}: u_shared mismatch")

            cached = train_cache[train_cache.protocol.eq(protocol) & train_cache.fold.eq(fold)].copy()
            if set(cached.hole) & test_holes:
                raise ValueError(f"{protocol}/{fold}: cached training contains a held-out hole")
            physical = physical_training(train_holes, collars, wide)

            old_prob = field_scores(cached, test, "u_shared", RELATIVE_SCALE)
            new_prob = field_scores(physical, test, "h_coal", VERTICAL_M)
            scores = new_prob.argmax(1).astype(int)

            base_reject = (~test.two_wall_inside.to_numpy(bool)) | test.predicted_coal22_inside.to_numpy(bool)
            base_pred = scores.copy()
            base_pred[base_reject] = c.OUTSIDE
            old_pred = old_prob.argmax(1).astype(int)
            old_pred = explicit_old_rules(test, old_pred)
            old_pred[base_reject] = c.OUTSIDE

            frozen_new = test["new_pred"].to_numpy(int)
            frozen_old = test["old_pred"].to_numpy(int)
            if not np.array_equal(base_pred, frozen_new):
                raise ValueError(f"{protocol}/{fold}: baseline field reproduction differs "
                                 f"from frozen new_pred on {int((base_pred != frozen_new).sum())} points")
            if not np.array_equal(old_pred, frozen_old):
                raise ValueError(f"{protocol}/{fold}: 11-unit reference reproduction differs "
                                 f"from frozen old_pred on {int((old_pred != frozen_old).sum())} points")

            cand_masks = c.envelope_masks(test, test.c2.to_numpy(float), test.c4.to_numpy(float),
                                          test.c5.to_numpy(float), test.c9.to_numpy(float))
            base_masks = c.envelope_masks(test, test.z2.to_numpy(float), test.z4.to_numpy(float),
                                          test.z5.to_numpy(float), test.z9.to_numpy(float))
            if not np.array_equal(base_masks["reject"], base_reject):
                raise ValueError(f"{protocol}/{fold}: baseline mask reconstruction mismatch")
            if not np.array_equal(cand_masks["coal22"], base_masks["coal22"]):
                raise ValueError(f"{protocol}/{fold}: candidate coal2-2 positivity rule differs")
            if not np.array_equal(cand_masks["inside_coal22"], base_masks["inside_coal22"]):
                raise ValueError(f"{protocol}/{fold}: projection shifted coal2-2 windows "
                                 "across evaluation points")
            if not np.array_equal(cand_masks["below_coal_top"], base_masks["below_coal_top"]):
                raise ValueError(f"{protocol}/{fold}: candidate lower wall differs")
            cand_reject = cand_masks["reject"]
            cand_pred = scores.copy()
            cand_pred[cand_reject] = c.OUTSIDE

            out = test[["hole", "segment_id", "segment_uid", "raw_name", "detail", "truth",
                        "depth_m", "weight_m", "segment_top_depth", "segment_bottom_depth",
                        "x", "y", "z", "protocol", "fold", "h_coal", "u_shared"]].copy()
            out["base_pred"] = base_pred
            out["cand_pred"] = cand_pred
            out["base_reject"] = base_reject
            out["cand_reject"] = cand_reject
            out["only_candidate_accepts"] = base_reject & ~cand_reject
            out["only_baseline_accepts"] = ~base_reject & cand_reject
            for i in (2, 4, 5, 9):
                out[f"z{i}"] = test[f"z{i}"].to_numpy(float)
                out[f"cand_z{i}"] = test[f"c{i}"].to_numpy(float)
            parts.append(out)
            field_audit.append(dict(
                protocol=protocol, fold=fold, train_holes=len(train_holes),
                test_holes=len(test_holes), cached_rows=len(cached), physical_rows=len(physical),
                newly_accepted_points=int((~cand_reject & base_reject).sum()),
                newly_accepted_length_m=float(test.weight_m.to_numpy(float)[~cand_reject & base_reject].sum()),
                newly_rejected_length_m=float(test.weight_m.to_numpy(float)[cand_reject & ~base_reject].sum())))
            print(f"{protocol}/{fold}: newly accepted "
                  f"{field_audit[-1]['newly_accepted_length_m']:.2f} m, lost "
                  f"{field_audit[-1]['newly_rejected_length_m']:.2f} m", flush=True)
    result = pd.concat(parts, ignore_index=True)
    result.to_csv(c.OUT / "step3_point_predictions.csv.gz", index=False, compression="gzip")

    arms = (("baseline", "base_pred"), ("candidate", "cand_pred"))
    summary = []
    for protocol, frame in result.groupby("protocol", sort=True):
        for name, column in arms:
            summary.append(dict(protocol=protocol, arm=name, window="全柱",
                                **c.metric(c.confusion(frame, frame[column].to_numpy(int)))))
    summary = pd.DataFrame(summary)
    fold_rows = []
    for (protocol, fold), frame in result.groupby(["protocol", "fold"], sort=True):
        for name, column in arms:
            fold_rows.append(dict(protocol=protocol, fold=int(fold), arm=name,
                                  **c.metric(c.confusion(frame, frame[column].to_numpy(int)))))
    fold_metrics = pd.DataFrame(fold_rows)
    thickness = thickness_errors(result, arms)
    thickness_summary = thickness.groupby(["arm", "protocol", "facies"], as_index=False).agg(
        pairs=("error_m", "size"), bias_m=("error_m", "mean"),
        mae_m=("error_m", lambda x: float(np.mean(np.abs(x)))),
        rmse_m=("error_m", lambda x: float(np.sqrt(np.mean(x ** 2)))))
    groups, only_cand = envelope_groups(result)
    errors = contact_errors(collars, geometry_base, geometry_cand, contacts)
    contact_table = contact_summary(errors)
    contact_folds = contact_by_fold(errors)
    intervals, seed_log = bootstrap_intervals(result, errors)

    summary.to_csv(c.OUT / "step3_summary_metrics.csv", index=False, encoding="utf-8-sig")
    fold_metrics.to_csv(c.OUT / "step3_fold_metrics.csv", index=False, encoding="utf-8-sig")
    thickness_summary.to_csv(c.OUT / "step3_thickness_summary.csv", index=False, encoding="utf-8-sig")
    groups.to_csv(c.OUT / "step3_envelope_groups.csv", index=False, encoding="utf-8-sig")
    only_cand.to_csv(c.OUT / "step3_only_candidate_outcome.csv", index=False, encoding="utf-8-sig")
    contact_table.to_csv(c.OUT / "step3_contact_metrics.csv", index=False, encoding="utf-8-sig")
    contact_folds.to_csv(c.OUT / "step3_contact_by_fold.csv", index=False, encoding="utf-8-sig")
    errors.to_csv(c.OUT / "step3_contact_hole_errors.csv", index=False, encoding="utf-8-sig")
    intervals.to_csv(c.OUT / "step3_paired_intervals.csv", index=False, encoding="utf-8-sig")
    pd.DataFrame(field_audit).to_csv(c.OUT / "step3_fold_audit.csv", index=False, encoding="utf-8-sig")
    checks = dict(
        point_rows=int(len(result)),
        frozen_new_pred_reproduced=True,
        frozen_old_pred_reproduced=True,
        fixed_coal_face_max_diff_m=fixed_max,
        induced_displacement_max_m=induced_max,
        induced_displacement_holes=induced_holes,
        contact_rows=int(errors.in_paper_contacts.sum()),
        coverage_all_points=bool(result[["z2", "cand_z2"]].notna().all().all()),
        seeds=seed_log,
        elapsed_seconds=time.time() - started,
    )
    c.dump(c.OUT / "step3_checks.json", checks)
    print(json.dumps(dict(summary=summary.to_dict("records"),
                          contacts=contact_table.to_dict("records"),
                          groups=groups.to_dict("records"),
                          intervals=intervals.to_dict("records")),
                     ensure_ascii=False, indent=2, default=str))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    main()

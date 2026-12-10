"""Compare elevation interpolators on the current controls and delivery TIN."""

import argparse
import contextlib
import io
import sys
import warnings
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.spatial import Delaunay, cKDTree
from sklearn.gaussian_process import GaussianProcessRegressor
from sklearn.gaussian_process.kernels import ConstantKernel, Matern, WhiteKernel
from threadpoolctl import threadpool_limits

OUT = Path(__file__).resolve().parent
ROOT = OUT.parents[2]
sys.path[:0] = [str(ROOT / path) for path in (
    "experiments/scripts", "thesis_writing/scripts", "experiments/validation_20261122/envelope",
)]
from build_chapter03_evidence import REMLKriging
from build_refined_hybrid_20261117 import predict_surfaces, project_surfaces
from env_common import CONTROLS, MESH_SUPPORT, REFERENCE_GEOMETRY, load_folds

KEY = ["protocol", "fold", "hole"]
TARGETS = (1, 2, 9, 10)
METHODS = ("shared_gp", "idw", "ok_reml", "uk_xy_reml", "rk_xy")


def idw(x, z, query):
    d, indices = cKDTree(x).query(query, k=8)
    w = 1 / np.maximum(d, 1e-10) ** 2
    return (w * z[indices]).sum(1) / w.sum(1)


def regression_kriging(x, z, query):
    center = x.mean(0)
    design = np.column_stack([np.ones(len(x)), (x - center) / 1000])
    beta = np.linalg.lstsq(design, z, rcond=None)[0]
    residual = z - design @ beta
    scale = residual.std() or 1.0
    kernel = ConstantKernel(1., (1e-3, 1e3)) * Matern(800., (20., 20000.), nu=1.5)
    model = GaussianProcessRegressor(kernel=kernel + WhiteKernel(.05, (1e-8, 1e2)),
                                     alpha=1e-6, normalize_y=False, random_state=20261117)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", category=UserWarning)
        model.fit(x, residual / scale)
    query_design = np.column_stack([np.ones(len(query)), (query - center) / 1000])
    return query_design @ beta + scale * model.predict(query)


def interpolate_stack(controls, query):
    elevations = controls.pivot(index="interface", columns="hole", values="z")
    observed = controls.pivot(index="interface", columns="hole", values="observed").to_numpy(bool)
    collars = controls[controls.interface.eq(0)].set_index("hole").loc[elevations.columns]
    depth = elevations.iloc[0].to_numpy() - elevations.to_numpy()
    with contextlib.redirect_stdout(io.StringIO()):
        main, std, _ = predict_surfaces(depth, observed, collars, query)
    return {"shared_gp": main, **baseline_stacks(elevations, observed, collars, query)}, std


def baseline_stacks(elevations, observed, collars, query):
    methods = {}
    train = collars[["x", "y"]].to_numpy()
    for name in METHODS[1:]:
        surfaces = []
        for levels, mask in zip(elevations.to_numpy(), observed):
            x, z = train[mask], levels[mask]
            if name == "idw":
                values = idw(x, z, query)
            elif name == "rk_xy":
                values = regression_kriging(x, z, query)
            else:
                model = REMLKriging(linear=name == "uk_xy_reml").fit(x, z)
                assert model.diagnostic["converged"]
                values = model.predict(query)
            surfaces.append(values)
        methods[name] = np.asarray(surfaces)
    return methods


def order_stack(raw, std, distances):
    raw = raw.copy()
    taper = np.maximum(0.0, 1 - (distances / 1800) ** 2) ** 2
    mid = (raw[4] + raw[5]) / 2
    half = (raw[4] - raw[5]) * taper / 2
    raw[4], raw[5] = mid + half, mid - half
    raw[10] = np.minimum(raw[10], raw[9])
    _, final = project_surfaces(raw, std, pinchout=0.15, fixed_indices=(9, 10))
    final[4, distances >= 1800] = final[5, distances >= 1800]
    return final[:11]


def run():
    support = np.load(MESH_SUPPORT)
    origin, nodes = support["origin"][:2], support["xy"]
    tin = Delaunay(nodes - origin)
    np.testing.assert_array_equal(tin.simplices, support["triangles"])
    controls = pd.read_csv(CONTROLS)
    collars = controls[controls.interface.eq(0)].set_index("hole")
    reference = pd.read_csv(REFERENCE_GEOMETRY).set_index(KEY)
    output = []
    with threadpool_limits(limits=1):
        for (protocol, fold), (train, test) in sorted(load_folds().items()):
            if protocol == "edge_block":
                continue
            holes = sorted(test)
            xy = collars.loc[holes, ["x", "y"]].to_numpy() - origin
            simplex = tin.find_simplex(xy)
            assert (simplex >= 0).all()
            vertices = tin.simplices[simplex]
            ids, inverse = np.unique(vertices, return_inverse=True)
            inverse = inverse.reshape(vertices.shape)
            tf = tin.transform[simplex]
            w12 = np.einsum("nij,nj->ni", tf[:, :2], xy - tf[:, 2])
            weights = np.column_stack([w12, 1 - w12.sum(axis=1)])
            q = nodes[ids]
            fold_controls = controls[controls.hole.isin(train)]
            models, std = interpolate_stack(fold_controls, q)
            marker_xy = fold_controls.loc[fold_controls.interface.eq(4) & fold_controls.observed, ["x", "y"]]
            distances = cKDTree(marker_xy).query(q)[0]
            for method, raw in models.items():
                final = order_stack(raw, std, distances)
                values = np.einsum("kij,ij->ik", final[:, inverse], weights)
                raw_values = np.einsum("kij,ij->ik", raw[:, inverse], weights)
                cols = [f"z{i}" for i in range(11)]
                if method == "shared_gp":
                    originals = reference.loc[(protocol, fold), cols].loc[holes].to_numpy()
                    np.testing.assert_allclose(values, originals, atol=1e-6, rtol=0)
                frame = pd.DataFrame(values, columns=cols)
                for i in TARGETS:
                    frame[f"z{i}_raw"] = raw_values[:, i]
                output.append(frame.assign(protocol=protocol, fold=fold, hole=holes, method=method))
            print(f"{protocol}/{fold}: five interpolators complete", flush=True)
    predictions = pd.concat(output, ignore_index=True)
    predictions.to_csv(OUT / "explicit_predictions.csv.gz", index=False)
    summarize(predictions)


def paired_intervals(joined):
    rows = []
    columns = [f"z{i}" for i in TARGETS]
    for protocol, data in joined.groupby("protocol"):
        truth = data[data.method.eq("shared_gp")].set_index("hole")[[f"{z}_truth" for z in columns]]
        assignment = data[data.method.eq("shared_gp")].set_index("hole").fold
        squared = {}
        for name, group in data.groupby("method"):
            y = group.set_index("hole").loc[truth.index, columns].to_numpy()
            squared[name] = (y - truth.to_numpy()) ** 2
        for unit in ("hole", "fold"):
            groups = np.eye(len(truth), dtype=bool) if unit == "hole" else np.stack([
                assignment.loc[truth.index].eq(fold).to_numpy() for fold in sorted(assignment.unique())
            ])
            pairs = np.random.default_rng(20261123).integers(0, len(groups), size=(4000, len(groups)))
            counts = (groups @ truth.notna().to_numpy(int))[pairs].sum(axis=1)
            boot = {name: np.sqrt((groups @ np.nan_to_num(errors))[pairs].sum(axis=1) / counts).mean(axis=1)
                    for name, errors in squared.items()}
            originals = np.sqrt(np.nanmean(squared["shared_gp"], axis=0)).mean()
            for name, errors in squared.items():
                if name == "shared_gp":
                    continue
                point = originals - np.sqrt(np.nanmean(errors, axis=0)).mean()
                lo, hi = np.quantile(boot["shared_gp"] - boot[name], [.025, .975])
                rows.append(dict(protocol=protocol, method=name, unit=unit, n=len(groups),
                                 gp_minus_baseline_macro_rmse_m=point, lo_m=lo, hi_m=hi))
    return pd.DataFrame(rows)


def summarize(predictions):
    truth = pd.read_csv(ROOT / "thesis_writing/tables/chapter03/rewrite_20261119/delivery_fold_interface_truth.csv")
    truth_columns = [f"z{i}_truth" for i in TARGETS]
    joined = predictions.merge(truth[KEY + truth_columns], on=KEY, validate="many_to_one")
    assert len(joined) == len(predictions)
    rows = []
    for (protocol, method), group in joined.groupby(["protocol", "method"]):
        for i in TARGETS:
            valid = group[f"z{i}_truth"].notna()
            for stage, prediction in (("raw_tin", f"z{i}_raw"), ("ordered_tin", f"z{i}")):
                residual = group.loc[valid, prediction] - group.loc[valid, f"z{i}_truth"]
                rows.append(dict(protocol=protocol, method=method, surface=f"z{i}", stage=stage, n=len(residual),
                                 rmse_m=np.sqrt(np.mean(residual**2)), mae_m=np.mean(abs(residual)),
                                 bias_m=np.mean(residual)))
    pd.DataFrame(rows).to_csv(OUT / "explicit_metrics.csv", index=False, encoding="utf-8-sig")
    paired_intervals(joined).to_csv(OUT / "explicit_intervals.csv", index=False, encoding="utf-8-sig")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--summarize-only", action="store_true")
    if parser.parse_args().summarize_only:
        summarize(pd.read_csv(OUT / "explicit_predictions.csv.gz"))
    else:
        run()

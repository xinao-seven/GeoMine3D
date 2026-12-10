"""Compare trend, kernels and added shallow contacts using the frozen outer folds."""
from pathlib import Path
import sys
import warnings

import numpy as np
import pandas as pd
from scipy.spatial import Delaunay, cKDTree
from sklearn.exceptions import ConvergenceWarning
from sklearn.gaussian_process import GaussianProcessRegressor
from sklearn.gaussian_process.kernels import ConstantKernel, Matern, RBF, WhiteKernel
from threadpoolctl import threadpool_limits

OUT = Path(__file__).resolve().parent
ROOT = OUT.parents[2]
sys.path.insert(0, str(OUT.parent / "method_comparison"))
from explicit import KEY, TARGETS, order_stack, predict_surfaces
from env_common import CONTROLS, MESH_SUPPORT, REFERENCE_GEOMETRY, INTERVAL_STATES, load_folds

TRUTH = ROOT / "thesis_writing/tables/chapter03/rewrite_20261119/delivery_fold_interface_truth.csv"
EXTERNAL = ROOT / "experiments/validation_20261118/external/external_points.csv"
ARMS = {
    "direct_matern": ("none", "matern", False),
    "independent_matern": ("independent", "matern", False),
    "shared_matern": ("shared", "matern", False),
    "shared_rbf": ("shared", "rbf", False),
    "shared_ard": ("shared", "ard", False),
    "shared_matern_jbs": ("shared", "matern", True),
    "shared_ard_jbs": ("shared", "ard", True),
}


def shallow_contacts():
    data = pd.read_csv(EXTERNAL)
    data = data[data.if1_contact_status.eq("confirmed_by_next_lithology")].copy()
    assert len(data) == 15 and data.hole.is_unique and data.if1_contact_z.notna().all()
    return data.rename(columns={"if1_contact_z": "z"}).assign(interface=1)


def observations(controls, mode, shallow):
    levels = sorted(controls.interface.unique())
    n = len(levels)
    assert levels == list(range(n))
    center = controls.loc[controls.interface.eq(0), ["x", "y"]].to_numpy().mean(0)
    frame = controls.loc[controls.observed, ["interface", "x", "y", "z"]].copy()
    if shallow is not None:
        frame = pd.concat([frame, shallow[frame.columns]], ignore_index=True)
    xs = frame[["x", "y"]].to_numpy()
    coordinates = (xs - center) / 1000
    z = frame.z.to_numpy()
    ids = frame.interface.to_numpy()
    slopes = np.zeros((n, 2))
    intercept = np.zeros(n)
    if mode == "shared":
        design = np.column_stack([np.eye(n)[ids], coordinates])
        coef = np.linalg.lstsq(design, z, rcond=None)[0]
        intercept, slopes[:] = coef[:-2], coef[-2:]
    elif mode == "independent":
        for i in levels:
            select = ids == i
            coef = np.linalg.lstsq(np.column_stack([np.ones(select.sum()), coordinates[select]]),
                                  z[select], rcond=None)[0]
            intercept[i], slopes[i] = coef[0], coef[1:]
    return xs, coordinates, z, ids, center, intercept, slopes


def fit_stack(controls, query, mode, kernel, shallow=None):
    xs, coordinates, z, ids, center, intercept, slopes = observations(controls, mode, shallow)
    trend = intercept[:, None] + slopes @ ((query - center) / 1000).T
    mean, std = np.empty_like(trend), np.empty_like(trend)
    for i in range(len(trend)):
        take = ids == i
        length, bounds = 800.0, (20.0, 20000.0)
        spatial = {
            "matern": Matern(length, bounds, nu=1.5),
            "ard": Matern([length, length], bounds, nu=1.5),
            "rbf": RBF(length, bounds),
        }[kernel]
        gp = GaussianProcessRegressor(
            kernel=ConstantKernel(1.0, (1e-3, 1e3)) * spatial + WhiteKernel(.05, (1e-8, 1e2)),
            alpha=1e-6, normalize_y=True, random_state=20261117,
        )
        residual = z[take] - intercept[i] - coordinates[take] @ slopes[i]
        gp.fit(xs[take], residual)
        for left in range(0, len(query), 512):
            part = slice(left, left + 512)
            predicted, std[i, part] = gp.predict(query[part], return_std=True)
            mean[i, part] = trend[i, part] + predicted
    return mean, std, trend


def replay_legacy(controls, query):
    z = controls.pivot(index="interface", columns="hole", values="z")
    observed = controls.pivot(index="interface", columns="hole", values="observed")
    collars = controls[controls.interface.eq(0)].set_index("hole").loc[z.columns]
    return predict_surfaces(z.iloc[0].to_numpy() - z.to_numpy(), observed.to_numpy(bool),
                            collars, query)[:2]


def metrics(predictions):
    truth_cols = [f"z{i}_truth" for i in TARGETS]
    truth = pd.read_csv(TRUTH)[KEY + truth_cols]
    table = predictions.merge(truth, on=KEY, validate="many_to_one")
    rows = []
    for (protocol, method), frame in table.groupby(["protocol", "method"]):
        for i in TARGETS:
            for stage, suffix in (("raw_tin", "_raw"), ("ordered_tin", "")):
                diff = (frame[f"z{i}{suffix}"] - frame[f"z{i}_truth"]).dropna().to_numpy()
                rows.append(dict(protocol=protocol, method=method, surface=f"z{i}", stage=stage,
                                 n=len(diff), rmse_m=np.sqrt(np.mean(diff**2)),
                                 mae_m=np.mean(np.abs(diff)), bias_m=np.mean(diff)))
    return pd.DataFrame(rows)


def paired_intervals(predictions):
    truth_columns = [f"z{i}_truth" for i in TARGETS]
    truth = pd.read_csv(TRUTH).set_index(KEY)
    contrasts = (
        ("clean_ard_replay", "legacy_ard", TARGETS),
        ("shared_matern", "direct_matern", TARGETS),
        ("shared_matern", "independent_matern", TARGETS),
        ("shared_matern", "shared_rbf", TARGETS),
        ("shared_ard", "shared_matern", TARGETS),
        ("shared_matern_jbs", "shared_matern", (1,)),
        ("shared_ard_jbs", "shared_ard", (1,)),
    )
    rows = []
    for protocol, group in predictions.groupby("protocol"):
        indexed = group.set_index(KEY)
        keys = indexed[indexed.method.eq("legacy_ard")].index.sort_values()
        actual = truth.loc[keys, truth_columns].to_numpy()
        values = {method: indexed.loc[indexed.method.eq(method), [f"z{i}" for i in TARGETS]]
                  .reindex(keys).to_numpy() for method in group.method.unique()}
        squared = {method: (value-actual)**2 for method, value in values.items()}
        valid = np.isfinite(actual)
        folds = keys.get_level_values("fold")
        for unit, membership in (("hole", np.eye(len(keys), dtype=bool)),
                                 ("fold", np.stack([folds == f for f in sorted(set(folds))]))):
            draws = np.random.default_rng(20261123).integers(0, len(membership), size=(4000,len(membership)))
            counts = (membership @ valid.astype(int))[draws].sum(axis=1)
            for a,b,targets in contrasts:
                indices = [TARGETS.index(i) for i in targets]
                denom = counts[:,indices]
                keep = (denom > 0).all(axis=1)
                def bootstrap(method):
                    error_sum = (membership @ np.nan_to_num(squared[method]))[draws].sum(axis=1)
                    return np.sqrt(error_sum[keep][:,indices] / denom[keep]).mean(axis=1)
                delta = np.sqrt(np.nanmean(squared[a][:,indices],axis=0)).mean()
                delta -= np.sqrt(np.nanmean(squared[b][:,indices],axis=0)).mean()
                l,u = np.quantile(bootstrap(a)-bootstrap(b),[.025,.975])
                rows.append(dict(protocol=protocol,a=a,b=b,surfaces=",".join(map(str, targets)),
                                 unit=unit,n_units=len(membership),delta_rmse_m=delta,
                                 lower_95_m=l,upper_95_m=u))
    return pd.DataFrame(rows)


def run():
    controls = pd.read_csv(CONTROLS)
    states = pd.read_csv(INTERVAL_STATES)
    measured = set(states.loc[states.layer_name.eq("煤3-1") & states.state.eq("observed"), "borehole_id"])
    assert len(measured) == 157
    clean = controls.copy()
    dropped = clean.interface.eq(10) & clean.observed & ~clean.hole.isin(measured)
    assert dropped.sum() == 25
    clean.loc[dropped, "observed"] = False
    shallow = shallow_contacts()
    assert not set(shallow.hole) & set(clean.hole)
    audit = controls.loc[dropped, ["hole", "interface", "z"]].copy()
    audit["use_for_coal_bottom_fit"] = False
    audit.to_csv(OUT / "excluded_coal_bottom_controls.csv", index=False)
    support = np.load(MESH_SUPPORT)
    origin, nodes = support["origin"][:2], support["xy"]
    tin = Delaunay(nodes - origin)
    np.testing.assert_array_equal(tin.simplices, support["triangles"])
    collars = controls[controls.interface.eq(0)].set_index("hole")
    ref = pd.read_csv(REFERENCE_GEOMETRY).set_index(KEY)
    output = []
    with warnings.catch_warnings(), threadpool_limits(limits=1):
        warnings.simplefilter("ignore", ConvergenceWarning)
        for (protocol, fold), (train, test) in sorted(load_folds().items()):
            if protocol == "edge_block":
                continue
            holes = sorted(test)
            xy = collars.loc[holes, ["x", "y"]].to_numpy() - origin
            simplex = tin.find_simplex(xy)
            assert (simplex >= 0).all()
            verts, inv = np.unique(tin.simplices[simplex], return_inverse=True)
            inverse = inv.reshape(-1, 3)
            transform = tin.transform[simplex]
            w12 = np.einsum("nij,nj->ni", transform[:, :2], xy - transform[:, 2])
            weights = np.column_stack([w12, 1 - w12.sum(1)])
            query = nodes[verts]
            original_train = controls[controls.hole.isin(train)]
            clean_train = clean[clean.hole.isin(train)]
            markers = clean_train.loc[clean_train.interface.eq(4) & clean_train.observed, ["x", "y"]]
            distances = cKDTree(markers).query(query)[0]
            legacy, legacy_std = replay_legacy(original_train, query)
            fits = {name: fit_stack(clean_train, query, mode, kernel, shallow if use_shallow else None)
                    for name, (mode, kernel, use_shallow) in ARMS.items()}
            common_std = fits["shared_matern"][1]
            raw_fits = {"legacy_ard": legacy,
                        "clean_ard_replay": fits["shared_ard"][0],
                        **{name: fit[0] for name, fit in fits.items()}}
            for method, raw in raw_fits.items():
                std = {"legacy_ard": legacy_std, "clean_ard_replay": fits["shared_ard"][1]}.get(
                    method, common_std)
                final = order_stack(raw, std, distances)
                vals = np.einsum("kij,ij->ik", final[:, inverse], weights)
                cols = [f"z{i}" for i in range(11)]
                if method == "legacy_ard":
                    expected = ref.loc[(protocol, fold), cols].loc[holes].to_numpy()
                    np.testing.assert_allclose(vals, expected, atol=1e-6, rtol=0)
                frame = pd.DataFrame(vals, columns=cols)
                raw_values = np.einsum("kij,ij->ik", raw[:, inverse], weights)
                for i in TARGETS:
                    frame[f"z{i}_raw"] = raw_values[:, i]
                output.append(frame.assign(protocol=protocol, fold=fold, hole=holes, method=method))
            print(f"{protocol} {fold}/5 complete", flush=True)
        mean, _, trend = fit_stack(clean, nodes, "shared", "matern")
        np.savez_compressed(OUT / "shallow_decomposition_shared_matern.npz", xy=nodes,
                            mean=mean[[1, 2]], trend=trend[[1, 2]], surface=[1, 2])
    result = pd.concat(output, ignore_index=True)
    result.to_csv(OUT / "interface_predictions.csv.gz", index=False)
    metrics(result).to_csv(OUT / "interface_metrics.csv", index=False)
    paired_intervals(result).to_csv(OUT / "interface_paired_intervals.csv", index=False)


if __name__ == "__main__":
    run()

"""Cross trend structure with when survey and roadway data enter interface prediction."""

from argparse import ArgumentParser
from pathlib import Path
import sys
from time import perf_counter
import warnings

import numpy as np
import pandas as pd
from scipy.spatial import Delaunay, cKDTree
from sklearn.exceptions import ConvergenceWarning
from sklearn.gaussian_process import GaussianProcessRegressor
from sklearn.gaussian_process.kernels import ConstantKernel, Matern, WhiteKernel
from threadpoolctl import threadpool_limits


HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "engineering_anchors"))
from run_experiment import (  # noqa: E402
    BOTTOM, FILES, FIVE, OUT as ENGINEERING_RESULTS, PROTOCOLS, ROOT, SURFACES, XY, Surface,
    assignments, available_road, ordered, prepare, soil_bounds, weights_at_holes,
)
from joint_models import SoilKriging, constrained_soil  # noqa: E402
from proxy_models import residual_gp, robust_cell_points, surface_offset, terrain_geometry, road_geometry  # noqa: E402
from run_comparison import project_five  # noqa: E402
from run_interface_review import observations  # noqa: E402


GROUND, SAND, SOIL, ROOF, FLOOR = [FIVE.index(i) for i in (0, 1, 2, 9, 10)]
MODES = ("shared", "direct")
TIMINGS = ("base", "late", "early_mean", "early_soft")


def kernel(ard):
    return (ConstantKernel(1., (1e-3, 1e3)) * Matern([800., 800.] if ard else 800., (20., 20000.), nu=1.5)
            + WhiteKernel(.05, (1e-8, 1e2)))


def predict_gp(gp, coordinates, std=False):
    chunks = [gp.predict(coordinates[i:i+512], return_std=std) for i in range(0, len(coordinates), 512)]
    return tuple(np.concatenate(values) for values in zip(*chunks)) if std else np.concatenate(chunks)


class DrillModel:
    def __init__(self, xy, values, trend, ard):
        self.xy, self.values, self.trend, self.ard = xy, values, trend, ard
        self.residual = values - trend(xy)
        self.gp = self.fit(self.residual)

    def fit(self, residual):
        return GaussianProcessRegressor(kernel(ard=self.ard), alpha=1e-6, normalize_y=True,
                                        random_state=20261117).fit(self.xy, residual)

    def base(self, mesh):
        mean, std = predict_gp(self.gp, mesh, std=True)
        return self.trend(mesh) + mean, std

    def with_external_mean(self, mesh, mean_at_training, mean_at_mesh):
        gp = self.fit(self.values - mean_at_training)
        return mean_at_mesh + predict_gp(gp, mesh)

    def with_soft_observations(self, mesh, extra_xy, extra_value, sigma):
        # Condition the drill-calibrated kernel on both sets, with the proxies' own noise.
        center, scale = self.residual.mean(), self.residual.std()
        if not scale:
            scale = 1.
        extra = extra_value - self.trend(extra_xy)
        residual = (np.r_[self.residual, extra] - center) / scale
        noise = np.r_[np.full(len(self.xy), 1e-6), 1e-6 + (np.broadcast_to(sigma, extra.shape)/scale)**2]
        gp = GaussianProcessRegressor(self.gp.kernel_, optimizer=None, alpha=noise, normalize_y=False)
        gp.fit(np.vstack([self.xy, extra_xy]), residual)
        return self.trend(mesh) + center + scale * predict_gp(gp, mesh)


def soil_model(src, mesh, limits, auxiliary):
    contacts = src.loc[src.measured_soil, [*XY, "z"]]
    extra = auxiliary.dropna(subset=["if2_contact_z"]).rename(columns={"if2_contact_z": "z"})
    model = SoilKriging(pd.concat([contacts, extra[contacts.columns]], ignore_index=True))
    mean, var = model.moments(mesh)
    return constrained_soil(model, mesh, limits, mean, var)[:2]


def drill_stack(src, mode, mesh, marker_distance, soil):
    xy, _, z, ids, center, intercept, slopes = observations(src, mode, None)
    models, means, sigmas = {}, [], []
    for i in range(len(FIVE)):
        train = ids == i
        constant = z[train].mean() if mode == "direct" else intercept[i]
        slope = slopes[i]
        trend = lambda q, a=constant, b=slope: a + ((np.asarray(q) - center) / 1000.) @ b
        model = DrillModel(xy[train], z[train], trend, ard=False)
        mu, std = model.base(mesh)
        models[i] = model
        means.append(mu)
        sigmas.append(std)
    raw = np.asarray(means)
    raw_std = np.asarray(sigmas)
    ordering_std = raw_std.copy()
    for i in (ROOF, FLOOR):
        train = ids == i
        models[i] = DrillModel(xy[train], z[train], models[i].trend, ard=True)
        raw[i], ordering_std[i] = models[i].base(mesh)
    if soil is not None:
        raw[SOIL], ordering_std[SOIL] = soil
    raw[-2:] = np.maximum(raw[-2:], BOTTOM + .150001)
    base = project_five(raw, ordering_std, marker_distance)[2][:-1]
    return models, base, raw_std


def median_noise(errors, minimum):
    return max(minimum, 1.4826 * np.median(np.abs(errors - np.median(errors))))


def terrain_sources(src, terrain, coordinates):
    collar = src[src.source_interface.eq(0)].set_index("hole")
    sand = src[src.source_interface.eq(1) & src.observed].set_index("hole")
    xc = collar[XY].to_numpy()
    mapped, near = terrain.predict(coordinates)
    offset = surface_offset(terrain, collar)
    support = np.exp(-.5 * (near / 400.)**2)
    hc, dc = terrain.predict(xc)
    ground_sigma = median_noise(collar.z.to_numpy()[dc <= 450.] - hc[dc <= 450.], 2.)
    thickness = collar.loc[sand.index, "z"].to_numpy() - sand.z.to_numpy()
    value, uncertainty = residual_gp(sand[XY].to_numpy(), thickness, coordinates)
    ground = mapped + offset
    return ground, ground - np.maximum(value, 0.), uncertainty, support, ground_sigma, near


def road_sources(src, road):
    drill = src[src.source_interface.eq(10) & src.observed]
    local, near = road.predict(drill[XY].to_numpy())
    error = drill.z.to_numpy()[near <= 650.] - local[near <= 650.]
    assert len(error) >= 8
    return float(np.median(error)), median_noise(error, 3.)


def screen_terrain_soft(mesh, near):
    # Common 400 m thinning on the existing TIN, plus coverage of real ground support.
    inside = np.flatnonzero(near <= 400.)
    cells = np.floor((mesh[inside] - mesh.min(axis=0)) / 400.).astype(int)
    _, kept = np.unique(cells, axis=0, return_index=True)
    return inside[kept]


def road_soft_points(road):
    xy = road.samples[XY].to_numpy()
    cell = np.floor((xy - xy.min(axis=0)) / 320.).astype(int)
    thin = road.samples.assign(cell_x=cell[:, 0], cell_y=cell[:, 1]).groupby(["cell_x", "cell_y"])[[*XY, "z"]].median()
    return thin[XY].to_numpy(), thin.z.to_numpy()


def model_changes(model, mesh, target, weight, at_train, weight_train, soft):
    base = model.trend(mesh) + predict_gp(model.gp, mesh)
    m_mesh = (1. - weight) * model.trend(mesh) + weight * target
    m_train = (1. - weight_train) * model.trend(model.xy) + weight_train * at_train
    early_mean = model.with_external_mean(mesh, m_train, m_mesh)
    early_soft = model.with_soft_observations(mesh, *soft)
    return early_mean - base, early_soft - base


def fold_run(protocol, fold, layout, bundle, terrain, road, mesh, tin, origin,
             buffered_roads=None, all_gpr_soil=False):
    controls, collars, truth, inv, _, external, *_ = bundle
    main = layout[layout.role.eq("main")]
    test = sorted(main.loc[main.fold.eq(fold), "hole"])
    train = set(main.hole).difference(test)
    if buffered_roads is not None:
        kept = available_road(buffered_roads, protocol, test, collars, main)
        supports, _ = robust_cell_points(kept, 160., 18.)
        road = Surface(supports, neighbors=10, softening=55.)
    aux_train = layout.loc[layout.role.eq("JBS") & layout.fold.ne(fold), "hole"]
    auxiliary = external[external.hole.isin(aux_train)]
    src = controls[controls.hole.isin(train)]
    assert set(src.hole).isdisjoint(test)
    marker_distance = cKDTree(src.loc[src.source_interface.eq(4) & src.observed, XY].to_numpy()).query(mesh)[0]
    vertices, weights = weights_at_holes(tin, origin, collars.loc[test, XY].to_numpy())
    soil = None if all_gpr_soil else soil_model(src, mesh, soil_bounds(src, inv, collars, auxiliary), auxiliary)

    # The shallow targets use the same fold-trained depth model for post-correction and early fusion.
    ground_xy = src.loc[src.source_interface.eq(0) & src.observed, XY].to_numpy()
    sand_xy = src.loc[src.source_interface.eq(1) & src.observed, XY].to_numpy()
    ground, sand, depth_std, terrain_weight, ground_sigma, near = terrain_sources(src, terrain,
                                                                                 np.vstack([mesh, ground_xy, sand_xy]))
    n, ng = len(mesh), len(ground_xy)
    ground_train, sand_train = ground[n:n+ng], sand[n+ng:]
    wg, ws = terrain_weight[n:n+ng], terrain_weight[n+ng:]
    ground, sand, depth_std, terrain_weight = [a[:n] for a in (ground, sand, depth_std, terrain_weight)]
    ground_index = screen_terrain_soft(mesh, near[:n])
    road_bias, road_sigma = road_sources(src, road)
    road_mesh, road_near = road.predict(mesh)
    road_weight = .85 * np.exp(-.5 * (road_near / 650.)**2)
    soft_road_xy, soft_road_z = road_soft_points(road)
    soft = {
        GROUND: (mesh[ground_index], ground[ground_index], ground_sigma),
        SAND: (mesh[ground_index], sand[ground_index], np.hypot(ground_sigma, depth_std[ground_index])),
        FLOOR: (soft_road_xy, soft_road_z + road_bias, road_sigma),
    }
    held_distance = road.predict(collars.loc[test, XY].to_numpy())[1]
    records, audit = [], []
    for mode in MODES:
        models, base, std = drill_stack(src, mode, mesh, marker_distance, soil)
        std_final = std.copy()
        std_final[SAND] = np.hypot((1. - terrain_weight) * std[SAND], terrain_weight * depth_std)
        road_at_train, distance_at_train = road.predict(models[FLOOR].xy)
        coal_at_train = road_at_train + road_bias
        wc = .85 * np.exp(-.5 * (distance_at_train / 650.)**2)
        ground_delta = model_changes(models[GROUND], mesh, ground, terrain_weight, ground_train, wg, soft[GROUND])
        sand_delta = model_changes(models[SAND], mesh, sand, terrain_weight, sand_train, ws, soft[SAND])
        coal_delta = model_changes(models[FLOOR], mesh, road_mesh + road_bias, road_weight, coal_at_train, wc, soft[FLOOR])
        after = base.copy()
        after[GROUND] += terrain_weight * (ground - base[GROUND])
        after[SAND] += terrain_weight * (sand - base[SAND])
        after[-2:] += road_weight * (road_mesh + road_bias - base[FLOOR])
        surfaces = {"base": base, "late": ordered(after, std_final, marker_distance)}
        for idx, label in enumerate(("early_mean", "early_soft")):
            current = base.copy()
            current[GROUND] += ground_delta[idx]
            current[SAND] += sand_delta[idx]
            current[-2:] += coal_delta[idx]
            surfaces[label] = ordered(current, std_final, marker_distance)
        if mode == "shared" and not all_gpr_soil:
            prior = pd.read_csv(ENGINEERING_RESULTS / "folds" / f"{protocol}_{fold}" / "geometry.csv.gz")
            prior_late = "selective_buffered" if buffered_roads is not None else "selective_road"
            for label, old in [("base", "prior"), ("late", prior_late)]:
                saved = prior[prior.method.eq(old)].set_index("hole").loc[test, [f"z{i}" for i in FIVE]].to_numpy()
                rebuilt = np.einsum("kij,ij->ik", surfaces[label][:, vertices], weights)
                np.testing.assert_allclose(rebuilt, saved, atol=1e-6, rtol=0.)
            t, t_std, _ = terrain_geometry(terrain, src, mesh, base, std)
            r, _ = road_geometry(road, src, mesh, base)
            np.testing.assert_allclose(after[:2], t[:2], atol=1e-8, rtol=0.)
            np.testing.assert_allclose(after[-2:], r[-2:], atol=1e-8, rtol=0.)
            np.testing.assert_allclose(std_final[SAND], t_std[SAND], atol=1e-8, rtol=0.)
        for timing, levels in surfaces.items():
            assert np.isfinite(levels).all() and np.diff(levels, axis=0).max() <= 1e-8
            at = np.einsum("kij,ij->ik", levels[:, vertices], weights)
            out = pd.DataFrame(at, index=pd.Index(test, name="hole"), columns=[f"z{i}" for i in FIVE]).join(truth)
            out["z0_truth"] = collars.loc[test, "z"]
            out["distance_road_m"] = held_distance
            records.append(out.reset_index().assign(protocol=protocol, fold=fold, trend=mode, timing=timing))
            audit.append(dict(protocol=protocol, fold=fold, trend=mode, timing=timing,
                              ground_soft_points=len(ground_index), road_soft_points=len(soft_road_xy),
                              ground_soft_sigma_m=ground_sigma, road_soft_sigma_m=road_sigma,
                              coal_thickness_max_delta_m=float(np.abs(np.diff(levels[-2:], axis=0)
                                                                      - np.diff(base[-2:], axis=0)).max())))
    return pd.concat(records, ignore_index=True), pd.DataFrame(audit)


def main():
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("protocol", choices=PROTOCOLS)
    parser.add_argument("--fold", type=int, choices=range(1, 6))
    parser.add_argument("--buffer-road", action="store_true")
    parser.add_argument("--all-gpr-soil", action="store_true")
    args = parser.parse_args()
    root = HERE / "results"
    if args.buffer_road and args.all_gpr_soil:
        root /= "all_gpr_buffered"
    elif args.buffer_road:
        root /= "buffered_road"
    elif args.all_gpr_soil:
        root /= "all_gpr_soil"
    folder = root / args.protocol
    folder.mkdir(parents=True, exist_ok=True)
    bundle = prepare()
    layout = assignments(bundle[1], bundle[5]).query("protocol == @args.protocol")
    with np.load(FILES["mesh"]) as source:
        mesh, origin = source["xy"], source["origin"][:2]
        tin = Delaunay(mesh - origin)
        np.testing.assert_array_equal(tin.simplices, source["triangles"])
    terrain = Surface(pd.read_csv(ENGINEERING_RESULTS / "terrain_support.csv"))
    road = Surface(pd.read_csv(ENGINEERING_RESULTS / "road_support.csv"), neighbors=10, softening=55.)
    road_raw = None
    if args.buffer_road:
        raw = pd.read_csv(ROOT / "data/cad_extract/roadway_elevation_points.csv")
        road_raw = raw[raw.layer.str.startswith("3-1煤")].rename(columns={"z_m": "z"})
    with threadpool_limits(limits=1), warnings.catch_warnings():
        warnings.filterwarnings("ignore", category=ConvergenceWarning)
        for fold in ([args.fold] if args.fold else range(1, 6)):
            begin = perf_counter()
            data, audit = fold_run(args.protocol, fold, layout, bundle, terrain, road, mesh, tin, origin,
                                   buffered_roads=road_raw, all_gpr_soil=args.all_gpr_soil)
            data.to_csv(folder / f"fold_{fold}.csv", index=False)
            audit.to_csv(folder / f"audit_{fold}.csv", index=False)
            print(f"{args.protocol} fold {fold}: {len(data)} held-out rows in {perf_counter()-begin:.1f}s", flush=True)


if __name__ == "__main__":
    main()

"""Predict held-out contact elevations at the actual delivery TIN vertices."""
import contextlib
import io
import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.spatial import Delaunay, cKDTree
from threadpoolctl import threadpool_limits

OUT = Path(__file__).resolve().parent
ROOT = OUT.parents[2]
sys.path.insert(0, str(ROOT / "experiments/scripts"))
from build_refined_hybrid_20261117 import predict_surfaces, project_surfaces


def ordered_nodes(controls, nodes):
    elevations = controls.pivot(index="interface", columns="hole", values="z")
    observed = controls.pivot(index="interface", columns="hole", values="observed")
    collars = controls[controls.interface.eq(0)].set_index("hole").loc[elevations.columns]
    depth = elevations.iloc[0].to_numpy() - elevations.to_numpy()
    with contextlib.redirect_stdout(io.StringIO()):
        means, std, _ = predict_surfaces(depth, observed.to_numpy(), collars, nodes)
    marker_xy = controls.loc[(controls.interface == 4) & controls.observed, ["x", "y"]]
    distances = cKDTree(marker_xy).query(nodes)[0]
    taper = np.maximum(0.0, 1 - (distances / 1800) ** 2) ** 2
    mid = (means[4] + means[5]) / 2
    half = (means[4] - means[5]) * taper / 2
    means[4], means[5] = mid + half, mid - half
    # The published all-hole mesh has ordered coal anchors. If a fold
    # extrapolates its coal bottom ABOVE its coal top, preserve the predicted
    # top and collapse coal thickness at that vertex identically for all arms.
    inverted = means[10] > means[9]
    means[10] = np.minimum(means[10], means[9])
    _, final = project_surfaces(means, std, pinchout=0.15, fixed_indices=(9, 10))
    final[4, distances >= 1800] = final[5, distances >= 1800]
    return final[:11], inverted


def main():
    packages = ROOT / "experiments/models/deliveries"
    controls = pd.read_csv(packages / "hybrid_refined_20261117/data/interface_controls.csv")
    support = np.load(packages / "hybrid_three_facies_20261117/data/mesh_support.npz")
    nodes = support["xy"]
    origin = support["origin"][:2]
    triangulation = Delaunay(nodes - origin)
    assert np.array_equal(triangulation.simplices, support["triangles"])
    collars = controls[controls.interface.eq(0)].set_index("hole").sort_index()
    assignments = pd.read_csv(OUT.parent / "facies/output/cache/fold_assignments.csv")
    published = pd.read_csv(ROOT / "thesis_writing/tables/chapter02/outer_fold_assignments.csv")
    main_test = assignments[assignments.partition.eq("test") & assignments.protocol.isin(published.protocol)]
    keys = ["protocol", "fold", "hole"]
    assert set(main_test[keys].itertuples(index=False, name=None)) == set(published[keys].itertuples(index=False, name=None))
    out, audit = [], []
    with threadpool_limits(limits=1):
        # A full-fit replay checks metric geometry against the independently
        # archived deployment. Only a small deterministic vertex sample is needed.
        check = np.linspace(0, len(nodes)-1, 181, dtype=int)
        replay, _ = ordered_nodes(controls, nodes[check])
        difference = np.max(np.abs(support["surfaces"][:11, check] - replay), axis=1)
        for (protocol, fold), g in assignments.groupby(["protocol", "fold"]):
            train = set(g.loc[g.partition.eq("train"), "hole"])
            test = g.loc[g.partition.eq("test"), "hole"].sort_values()
            assert train.isdisjoint(test) and train | set(test) == set(collars.index)
            xy = collars.loc[test, ["x", "y"]].to_numpy()
            simplex = triangulation.find_simplex(xy-origin)
            assert (simplex >= 0).all()
            vertices = triangulation.simplices[simplex]
            ids, local = np.unique(vertices, return_inverse=True)
            local = local.reshape(vertices.shape)
            tf = triangulation.transform[simplex]
            w12 = np.einsum("nij,nj->ni", tf[:, :2], xy-origin-tf[:, 2])
            weights = np.column_stack([w12, 1-w12.sum(axis=1)])
            final, inverted = ordered_nodes(controls[controls.hole.isin(train)], nodes[ids])
            levels = np.einsum("kij,ij->ik", final[:, local], weights)
            assert np.diff(levels, axis=1).max() < 1e-6
            frame = pd.DataFrame(levels, columns=[f"z{i}" for i in range(11)])
            frame["z11"] = 1041.
            frame["protocol"], frame["fold"], frame["hole"] = protocol, fold, test.to_numpy()
            frame["x"], frame["y"] = xy.T
            frame["coal_anchor_fallback"] = (inverted[local] & (weights > 1e-9)).any(axis=1)
            out.append(frame)
            audit.append(dict(protocol=protocol, fold=int(fold), n_train=len(train), n_test=len(test),
                              n_query_vertices=len(ids), n_inverted_vertices=int(inverted.sum()),
                              n_affected_holes=int(frame.coal_anchor_fallback.sum())))
    pd.DataFrame(audit).to_csv(OUT / "folds.csv", index=False)
    (OUT / "replay.json").write_text(json.dumps(dict(max_abs_m_by_interface=difference.tolist(),
        replay_vertices=len(check), fallback="collapse inverted coal thickness to zero; preserve coal top"), indent=2))
    destination = OUT / "geometry.csv"
    temporary = destination.with_suffix(".tmp")
    pd.concat(out, ignore_index=True).to_csv(temporary, index=False)
    temporary.replace(destination)


if __name__ == "__main__":
    main()

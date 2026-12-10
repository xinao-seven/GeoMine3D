"""Fold-only interface models and continuous three-facies scores."""
from pathlib import Path
import sys

import numpy as np
import pandas as pd
from scipy.linalg import cho_factor, cho_solve
from scipy.optimize import minimize
from scipy.spatial import cKDTree

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
REFERENCE = ROOT / "experiments/validation_20261123/scaffold_grain_comparison"
sys.path[:0] = [str(REFERENCE), str(ROOT)]

from run_comparison import BOTTOM, FIVE, fit_stack, project_five
from explicit import REMLKriging
from src.modeling.refined_hybrid import FaciesField


class SoilKriging:
    """Ordinary kriging covariance in physical units, including drift uncertainty."""

    def __init__(self, contacts):
        xy = contacts[["x", "y"]].to_numpy()
        self.model = REMLKriging(linear=False).fit(xy, contacts.z.to_numpy())
        m = self.model
        self.length, self.signal, self.nugget = np.exp(m.theta)
        _, _, _, K, G = m.evaluate(m.theta, True)
        self.factor = cho_factor(K, lower=True)
        self.drift_info = float(G[0, 0])

    def known(self, xy):
        m = self.model
        k = self.signal**2 * m.corr(m.x, xy, self.length)
        ik = cho_solve(self.factor, k)
        return k, ik, 1. - ik.sum(axis=0)

    def moments(self, xy):
        m = self.model
        k, ik, drift = self.known(xy)
        latent = self.signal**2 - (k * ik).sum(axis=0) + drift**2 / self.drift_info
        return m.predict(xy), m.scale**2 * (np.maximum(latent, 0.) + self.nugget**2)

    def covariance(self, a, b):
        ka, _, da = self.known(a)
        _, ikb, db = self.known(b)
        prior = self.signal**2 * self.model.corr(a, b, self.length)
        return self.model.scale**2 * (prior - ka.T @ ikb + np.outer(da, db) / self.drift_info)


def constrained_soil(model, xy, bounds, mean, variance):
    if bounds.empty:
        return mean, np.sqrt(variance), dict(active=0, max_initial_violation=0., max_fitted_violation=0.)
    at = bounds[["x", "y"]].to_numpy()
    low = bounds.lower.to_numpy()
    high = bounds.upper.to_numpy()
    mu = model.model.predict(at)
    cov = model.covariance(at, at)
    cov = (cov + cov.T) / 2
    jitter = max(1., np.diag(cov).max()) * 1e-9
    L = np.linalg.cholesky(cov + jitter * np.eye(len(mu)))
    noise = max(.25, model.nugget * model.model.scale)

    def violation(z):
        return np.minimum(z-low, 0.) + np.maximum(z-high, 0.)

    def objective(v):
        err = violation(mu + L @ v)
        return .5 * (v @ v + err @ err / noise**2), v + L.T @ err / noise**2

    result = minimize(objective, np.zeros(len(mu)), jac=True, method="L-BFGS-B",
                      options=dict(ftol=1e-13, gtol=1e-8, maxiter=1000))
    if not result.success:
        raise ValueError(result.message)
    from scipy.linalg import solve_triangular
    coefficients = solve_triangular(L.T, result.x)
    cross = model.covariance(xy, at)
    err = violation(mu + L @ result.x)
    active = np.abs(err) > 1e-7
    var = variance.copy()
    if active.any():
        vv = cov[np.ix_(active, active)] + (noise**2 + jitter) * np.eye(active.sum())
        ka = cross[:, active]
        var -= (ka * cho_solve(cho_factor(vv, lower=True), ka.T).T).sum(axis=1)
    assert var.min() > -1e-6
    return (mean + cross @ coefficients, np.sqrt(np.maximum(var, 0.)),
            dict(active=int(active.sum()), max_initial_violation=float(abs(violation(mu)).max()),
                 max_fitted_violation=float(abs(err).max()), bound_noise_m=float(noise)))


def predict_scaffolds(controls, xy, limits, jbs):
    """Use the official shared trend on the seven retained surfaces; OK only replaces soil."""
    raw, std, _ = fit_stack(controls, xy, "shared", "matern")
    anis, anis_std, _ = fit_stack(controls, xy, "shared", "ard")
    soil, roof, floor = [FIVE.index(k) for k in (2, 9, 10)]
    known = controls[controls.observed]
    markers = known[known.source_interface.eq(4)][["x", "y"]]
    distance = cKDTree(markers.to_numpy()).query(xy)[0]
    levels, audits = {}, {}

    def project(name, means, deviations):
        vals = means.copy()
        count = int((vals[-2:] < BOTTOM+.150001).any(axis=0).sum())
        vals[-2:] = np.maximum(vals[-2:], BOTTOM+.150001)
        _, _, corrected = project_five(vals, deviations, distance)
        assert np.max(np.diff(corrected, axis=0)) < 1e-8
        levels[name] = corrected[:-1]
        audits[name] = dict(floor_clamped_nodes=count, ordered_nodes=len(xy))

    project("B", raw, std)
    updated, uncertainty = raw.copy(), std.copy()
    updated[[roof, floor]] = anis[[roof, floor]]
    uncertainty[[roof, floor]] = anis_std[[roof, floor]]
    source_soil = known.loc[known.source_interface.eq(2), ["x", "y", "z"]]
    legacy = SoilKriging(source_soil)
    val, var = legacy.moments(xy)
    updated[soil], uncertainty[soil] = val, np.sqrt(var)
    project("Eall", updated, uncertainty)
    contacts = known.loc[known.measured_soil, ["x", "y", "z"]]
    primary = SoilKriging(contacts)
    val, var = primary.moments(xy)
    updated[soil], uncertainty[soil] = val, np.sqrt(var)
    project("E0", updated, uncertainty)
    extra = jbs.dropna(subset=["if2_contact_z"]).rename(columns={"if2_contact_z": "z"})
    model = SoilKriging(pd.concat([contacts, extra[contacts.columns]])) if len(extra) else primary
    val, var = model.moments(xy)
    updated[soil], uncertainty[soil] = val, np.sqrt(var)
    project("Eexact", updated, uncertainty)
    updated[soil], uncertainty[soil], info = constrained_soil(model, xy, limits, val, var)
    project("E", updated, uncertainty)
    audits["E"].update(info, soil_contacts=len(contacts), extra_exact=len(extra), limits=len(limits))
    return levels, audits


class SandSiltField:
    """Reweight sand and silt at a given height, preserving the original mud competition."""

    def __init__(self, samples, baseline):
        self.base = baseline
        self.holes, self.ids = pd.factorize(samples.hole)
        self.heights = samples.u.to_numpy()
        self.mass = np.eye(3)[baseline.labels] * baseline.weights[:, None]

    def scores(self, xy, u):
        field = self.base
        coords = np.asarray(xy)
        heights = np.asarray(u)
        result = np.empty((len(coords), 3))
        for start in range(0, len(coords), 160):
            pos = slice(start, start + 160)
            h = heights[pos]
            q = np.c_[coords[pos] - field.center, h] / field.scale
            distances, idx = field.tree.query(q, k=min(96, len(field.weights)))
            weights = np.exp(-.5 * distances**2) * field.weights[idx]
            support = np.column_stack([(weights * (field.labels[idx] == c)).sum(axis=1) for c in range(3)])
            weak = support.sum(axis=1) < 1e-14
            support[weak] = field.prior
            local = support / support.sum(axis=1, keepdims=True)
            denominator = np.maximum(field.prior, 1e-8)**field.alpha
            base = local / denominator
            sums = np.zeros((len(h), len(self.ids)))
            np.add.at(sums, (np.arange(len(h))[:, None], self.holes[idx]), weights)
            power = (sums**2).sum(axis=1)
            effective = np.divide(sums.sum(axis=1)**2, power, out=np.zeros(len(h)), where=~weak)
            regional = np.exp(-.5 * ((h[:, None]-self.heights)/10.)**2) @ self.mass
            total = regional.sum(axis=1, keepdims=True)
            regional = np.divide(regional, total, out=np.tile(field.prior, (len(h), 1)), where=total>1e-14)
            alpha = effective[:, None] / (effective[:, None] + 2.)
            pair = ((alpha * local + (1-alpha) * regional) / denominator)[:, :2]
            maximum = pair.max(axis=1, keepdims=True)
            adjusted = np.divide(pair, maximum, out=np.zeros_like(pair), where=maximum>0)
            base[:, :2] = adjusted * base[:, :2].max(axis=1, keepdims=True)
            result[pos] = base
        return result


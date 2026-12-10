"""Survey-only proxy surfaces and fold-local conditioning."""
import numpy as np
import pandas as pd
from scipy.spatial import cKDTree
from sklearn.gaussian_process import GaussianProcessRegressor
from sklearn.gaussian_process.kernels import ConstantKernel, Matern, WhiteKernel

XY = ["x","y"]


def robust_cell_points(raw, spacing, tolerance):
    """Reject isolated jumps relative to adjacent survey points, then thin by area."""
    raw = raw.drop_duplicates(["x","y","z"]).copy()
    xy = raw[XY].to_numpy()
    z = raw.z.to_numpy()
    near = cKDTree(xy).query(xy,k=9)[1][:,1:]
    local = np.median(z[near],axis=1)
    raw["local_deviation_m"] = z-local
    raw["kept"] = np.abs(z-local)<=tolerance
    clean = raw[raw.kept].copy()
    cell = np.floor(clean[XY].to_numpy()/spacing).astype(int)
    clean["ix"],clean["iy"] = cell.T
    thin = clean.groupby(["ix","iy"],sort=True)[XY+["z"]].median().reset_index(drop=True)
    return thin,raw


class Surface:
    """Local inverse-distance interpolation with distance to actual support."""
    def __init__(self, samples, neighbors=8, softening=25.):
        self.samples = samples.reset_index(drop=True)
        self.xy = samples[XY].to_numpy()
        self.z = samples.z.to_numpy()
        self.tree = cKDTree(self.xy)
        self.k = min(neighbors, len(samples))
        self.softening = softening

    def predict(self, xy):
        dist, ids = self.tree.query(np.asarray(xy),k=self.k)
        weights = (dist**2 + self.softening**2)**-1
        return (weights*self.z[ids]).sum(axis=1)/weights.sum(axis=1),dist[:,0]


def residual_gp(xy, values, query):
    gp = GaussianProcessRegressor(
        ConstantKernel(1., (1e-3, 1e3))*Matern(800., (20.,20000.),nu=1.5)
        + WhiteKernel(.05, (1e-8,1e2)),
        alpha=1e-6,normalize_y=True,random_state=20261203,
    ).fit(xy,values)
    predictions, stdev = [], []
    for start in range(0,len(query),512):
        m,s = gp.predict(query[start:start+512],return_std=True)
        predictions.append(m)
        stdev.append(s)
    return np.concatenate(predictions),np.concatenate(stdev)


def surface_offset(surface, train):
    estimate,distance = surface.predict(train[XY].to_numpy())
    supported = distance<=450.
    assert supported.sum()>=8
    return float(np.median(train.z.to_numpy()[supported]-estimate[supported]))


def terrain_geometry(surface, fold, query, raw, std):
    """Terrain provides z0. Shallow thickness is learned on training holes."""
    mapped,dquery = surface.predict(query)
    collars = fold[fold.source_interface.eq(0)].set_index("hole")
    offset = surface_offset(surface,collars)
    fitted_z0 = mapped + offset
    support = np.exp(-.5*(dquery/400.)**2)
    node, dev = raw.copy(), std.copy()
    node[0] += support*(fitted_z0-raw[0])
    for row,iface in [(1,1),(2,2)]:
        obs = fold[fold.source_interface.eq(iface) & fold.observed].set_index("hole")
        xy = obs[XY].to_numpy()
        # Use measured collar-minus-contact depths as thickness, including structural zeros.
        thickness = collars.loc[obs.index,"z"].to_numpy()-obs.z.to_numpy()
        assert thickness.min()>-1e-5
        mean, unc = residual_gp(xy,thickness,query)
        node[row] += support*(fitted_z0-np.maximum(mean,0.)-raw[row])
        dev[row] = np.hypot((1.-support)*std[row],support*unc)
    return node,dev,offset


def road_geometry(surface, train, query, raw):
    """Update common seam elevation, leaving the borehole-based thickness model in place."""
    obs = train[train.source_interface.eq(10)&train.observed]
    floor,distance = surface.predict(obs[XY].to_numpy())
    use = distance<=650.
    if use.sum()<8:
        raise ValueError("Fewer than eight near-road training coal-floor contacts")
    bias = float(np.median(obs.z.to_numpy()[use]-floor[use]))
    offset = np.median(np.abs(obs.z.to_numpy()[use]-floor[use]-bias))
    mapped, support = surface.predict(query)
    weight = .85*np.exp(-.5*(support/650.)**2)
    delta = weight*(mapped+bias-raw[-1])
    result = raw.copy()
    result[-2:] += delta
    return result, dict(offset_m=bias, median_residual_abs_m=float(offset), calibration_holes=int(use.sum()))


class DualCoordinateField:
    """Gaussian score over metre coal-relative height and fractional mixed-layer height."""
    def __init__(self,samples,original,span):
        self.base = original
        self.names = samples.hole.to_numpy()
        self.xy = samples[XY].to_numpy()
        self.h = samples.u.to_numpy()
        self.feature = np.c_[(self.xy-original.center)/850.,self.h/10.,
                             self.h/np.maximum(span,8.)/.18]
        self.tree = cKDTree(self.feature)

    def scores(self,xy,h,span):
        base = self.base
        q = np.c_[(xy-base.center)/850.,h/10.,h/np.maximum(span,8.)/.18]
        result = np.zeros((len(h),3))
        for left in range(0,len(q),8192):
            part=slice(left,left+8192)
            d,ix=self.tree.query(q[part],k=min(96,len(base.labels)))
            weight=np.exp(-.5*d**2)*base.weights[ix]
            score=np.column_stack([(weight*(base.labels[ix]==c)).sum(axis=1) for c in range(3)])
            score[score.sum(axis=1)<1e-14]=base.prior
            result[part]=score/score.sum(axis=1,keepdims=True)/np.maximum(base.prior,1e-8)**base.alpha
        return result


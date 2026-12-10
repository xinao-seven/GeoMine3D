"""Compare base geology with terrain and roadway conditioning on the frozen folds."""
from argparse import ArgumentParser
from pathlib import Path
import sys
import warnings

import numpy as np
import pandas as pd
from scipy.spatial import Delaunay, cKDTree
from sklearn.exceptions import ConvergenceWarning
from threadpoolctl import threadpool_limits

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
PRIOR = ROOT/"experiments/validation_20261202/joint_accuracy"
sys.path.insert(0,str(PRIOR))
from joint_data import FILES, SURFACES, assignments, prepare, soil_bounds
from joint_models import BOTTOM, FIVE, FaciesField, SandSiltField, predict_scaffolds, fit_stack
from src.modeling.refined_hybrid import project_surfaces
from validate_five_delivery import INTERVALS, interpolate_scores, weights_at_holes
from env_common import envelope_masks
from proxy_models import XY, Surface, robust_cell_points, terrain_geometry, road_geometry, DualCoordinateField

OUT = HERE/"results"
OBS = HERE/"observations"
PROTOCOLS = ["borehole","spatial_block","strip67"]


def available_road(road, protocol, held, collars, layout):
    """Remove engineering observations near held holes and inside held spatial blocks."""
    xy = road[XY].to_numpy()
    inside = cKDTree(collars.loc[held,XY].to_numpy()).query(xy)[0]<450.
    if protocol=="strip67":
        angle = np.deg2rad(67.)
        direction = np.array([np.cos(angle),np.sin(angle)])
        origin = collars[XY].to_numpy().mean(axis=0)
        coordinate = (xy-origin)@direction
        c = layout.join(collars,on="hole")
        c["coordinate"] = (c[XY].to_numpy()-origin)@direction
        rg = c.groupby("fold").coordinate
        edges = (rg.max().to_numpy()[:-1]+rg.min().to_numpy()[1:])/2
        fold = int(c.loc[c.hole.eq(held[0]),"fold"].iloc[0])
        inside |= np.searchsorted(edges,coordinate)+1==fold
    elif protocol=="spatial_block":
        c = layout.join(collars,on="hole")
        parts = c.block_id.str.extract(r"E(\d+)_(\d+)").astype(int)
        indices=[]
        for i,v in enumerate(XY):
            rg = c.groupby(parts[i])[v]
            cuts = (rg.max().to_numpy()[:-1]+rg.min().to_numpy()[1:])/2
            indices.append(np.searchsorted(cuts,xy[:,i]))
        block = np.array([f"E{i}_{j}" for i,j in zip(*indices)])
        inside |= np.isin(block,c.loc[c.hole.isin(held),"block_id"])
    return road.loc[~inside]


def ordered(raw,std,marker_distance):
    corrected = np.vstack((raw,np.full(raw.shape[1],BOTTOM)))
    corrected[-3:-1] = np.maximum(corrected[-3:-1], BOTTOM+.150001)
    corrected[-2] = np.minimum(corrected[-2],corrected[-3])
    _,ordered_mesh = project_surfaces(corrected,np.vstack((std,np.zeros(raw.shape[1]))),fixed_indices=(5,6))
    # The baseline already includes the taper of the local seam.
    outside = marker_distance>=1800.
    ordered_mesh[3,outside] = ordered_mesh[4,outside]
    assert np.diff(ordered_mesh,axis=0).max()<1e-8
    return ordered_mesh[:-1]


def anchors():
    road_raw = pd.read_csv(ROOT/"data/cad_extract/roadway_elevation_points.csv")
    road_raw = road_raw[road_raw.layer.str.startswith("3-1煤")].rename(columns={"z_m":"z"})
    assert len(road_raw)==3295
    road, audit = robust_cell_points(road_raw,160.,18.)
    topography = pd.read_csv(OBS/"surface_vertices.csv.gz",dtype={"layer":str})
    spots = topography.query("layer=='720101' and entity=='INSERT'").copy()
    contours = topography[topography.layer.isin(["710002","710102"])].copy()
    assert contours.groupby("handle").z.nunique().max()==1
    # The geometric XYZ of the spot symbol and fitted contours are directly available.
    xyz = pd.concat([spots,contours],ignore_index=True)
    xyz["ix"],xyz["iy"] = np.floor(xyz[XY].to_numpy()/45.).astype(int).T
    xyz = xyz.drop_duplicates(["ix","iy","handle"])
    surface = xyz.groupby(["ix","iy"],sort=True)[XY+["z"]].median().reset_index(drop=True)
    assert len(surface)>1000 and len(road)>100
    audit.to_csv(OUT/"road_annotation_audit.csv.gz",index=False)
    spots.to_csv(OUT/"terrain_spot_audit.csv.gz",index=False)
    surface.to_csv(OUT/"terrain_support.csv",index=False)
    road.to_csv(OUT/"road_support.csv",index=False)
    return Surface(surface), road, road_raw


def fold_validation(task,bundle,terrain,road,road_raw,xy,tin,origin,split):
    protocol,fold = task
    controls,collars,truth,inventory,markers,external,samples,points = bundle
    group = split[split.protocol.eq(protocol)]
    main = group[group.role.eq("main")]
    test = sorted(main.loc[main.fold.eq(fold),"hole"])
    train = set(main.hole)-set(test)
    aux = external[external.hole.isin(group.loc[group.role.eq("JBS")&group.fold.ne(fold),"hole"])]
    src = controls[controls.hole.isin(train)]
    assert not set(src.hole)&set(test)
    train_samples = samples[samples.hole.isin(train)]
    xy_test = collars.loc[test,XY].to_numpy()
    verts,weights = weights_at_holes(tin,origin,xy_test)
    road_all = Surface(road,neighbors=10,softening=55.)
    held_road = available_road(road_raw,protocol,test,collars,main)
    retained_road,_ = robust_cell_points(held_road,160.,18.)
    road_blind = Surface(retained_road,neighbors=10,softening=55.)
    markers_xy = src[src.source_interface.eq(4)&src.observed][XY]
    md = cKDTree(markers_xy.to_numpy()).query(xy)[0]
    with warnings.catch_warnings():
        warnings.filterwarnings("ignore",category=ConvergenceWarning)
        limit = soil_bounds(src,inventory,collars,aux)
        prior_levels,_ = predict_scaffolds(src,xy,limit,aux)
        # Candidate updates use the previous experiment's parameters and fitted surfaces.
        base = prior_levels["E"]
        sd = fit_stack(src,xy,"shared","matern")[1]
        t_raw,t_sd,terrain_offset = terrain_geometry(terrain,src,xy,base,sd)
        r_raw, road_info = road_geometry(road_all,src,xy,base)
        blind, blind_info = road_geometry(road_blind,src,xy,base)
    selective = t_raw.copy()
    selective[2] = base[2]
    selective_sd = t_sd.copy()
    selective_sd[2] = sd[2]
    geom = {"prior":base, "terrain":ordered(t_raw,t_sd,md),
            "road":ordered(r_raw,sd,md),"combined":ordered(np.r_[t_raw[:-2],r_raw[-2:]],t_sd,md),
            "combined_buffered":ordered(np.r_[t_raw[:-2],blind[-2:]],t_sd,md),
            "selective_terrain":ordered(selective,selective_sd,md),
            "selective_road":ordered(np.r_[selective[:-2],r_raw[-2:]],selective_sd,md),
            "selective_buffered":ordered(np.r_[selective[:-2],blind[-2:]],selective_sd,md)}
    field = FaciesField(train_samples,850.,10.,.5,n_classes=3)
    pair=SandSiltField(train_samples,field)
    span = src.pivot(index="hole",columns="source_interface",values="z")
    span = (span[2]-span[9]).loc[train_samples.hole].to_numpy()
    dual = DualCoordinateField(train_samples,field,span)
    p = points[points.hole.isin(test)][["hole","segment_uid","depth_m","truth","weight_m","x","y","z"]].copy()
    p = p.reset_index(drop=True)
    frames=[]
    td,ground_dist=terrain.predict(xy_test)
    _,road_dist=road_all.predict(xy_test)
    _,blind_dist=road_blind.predict(xy_test)
    for name,stack in geom.items():
        at = np.einsum("kij,ij->ik",stack[:,verts],weights)
        g = pd.DataFrame(at,index=pd.Index(test,name="hole"),columns=[f"z{i}" for i in FIVE]).join(truth)
        g["z0_truth"]=collars.loc[test,"z"]
        g["terrain_sample_m"]=td+terrain_offset
        g["ground_distance_m"]=ground_dist
        g["road_distance_m"]=road_dist
        g["buffered_road_distance_m"]=blind_dist
        q=p[["hole","x","y","z","truth","weight_m"]].join(g[["z2","z4","z5","z9"]],on="hole",validate="many_to_one")
        reject = np.asarray(envelope_masks(q,q.z2,q.z4,q.z5,q.z9)["reject"])
        h = (q.z-q.z9).to_numpy()
        qp=q[XY].to_numpy()
        label=pair.scores(qp,h).argmax(axis=1)
        p[name]=np.where(reject,3,label)
        p["reject_"+name]=np.select([q.z>q.z2+1e-8,q.z<q.z9-1e-8,reject],[1,2,3],default=0)
        if name in ("prior","combined"):
            label=dual.scores(qp,h,(q.z2-q.z9).to_numpy()).argmax(1)
            p["dual_"+name]=np.where(reject,3,label)
        if name in ("prior","combined","road","selective_road"):
            content=np.full((11,len(xy)),np.nan)
            content[list(FIVE)]=stack
            slices={k:max(1,int(np.ceil((content[k[0]]-content[k[1]]).max()/2.))) for k in INTERVALS}
            q=q.assign(new_pred=p[name])
            final=np.full(len(p),-1)
            for i,hole in enumerate(test):
                one=q[q.hole.eq(hole)]
                idx=np.sort(verts[i])
                final[one.index]=interpolate_scores(pair,one,xy[idx],content[:,idx],INTERVALS,slices)
            assert (final>=0).all() and np.array_equal(final==3,reject)
            p["tet_"+name]=final
        frames.append(g.reset_index().assign(method=name))
    previous = pd.read_csv(PRIOR/"results/folds"/f"{protocol}_{fold}"/"points.csv.gz")
    keys=["hole","segment_uid"]
    new=p.sort_values(keys+["depth_m"])
    old=previous.sort_values(keys+["depth_m"])
    assert len(new)==len(old)
    np.testing.assert_array_equal(new[keys],old[keys])
    np.testing.assert_array_equal(new.prior,old.EI)
    np.testing.assert_array_equal(new.tet_prior,old.tet_EI)
    out=OUT/"folds"/f"{protocol}_{fold}"
    out.mkdir(exist_ok=True,parents=True)
    p.assign(protocol=protocol,fold=fold).to_csv(out/"points.csv.gz",index=False)
    pd.concat(frames).assign(protocol=protocol,fold=fold).to_csv(out/"geometry.csv.gz",index=False)
    return dict(protocol=protocol,fold=fold,holes=len(test),points=len(p),terrain_offset_m=terrain_offset,
                road_points=len(road_all.xy),buffered_road_points=len(road_blind.xy),full=road_info,buffered=blind_info)


def main():
    import json
    parser=ArgumentParser()
    parser.add_argument("--protocol",choices=PROTOCOLS)
    parser.add_argument("--fold",type=int,choices=range(1,6))
    a=parser.parse_args()
    OUT.mkdir(exist_ok=True)
    bundle=prepare()
    terrain,road,road_raw=anchors()
    _,collars,_,_,_,external,_,_=bundle
    split=assignments(collars,external)
    with np.load(FILES["mesh"]) as f:
        xy,origin=f["xy"],f["origin"][:2]
        tin=Delaunay(xy-origin)
        np.testing.assert_array_equal(tin.simplices,f["triangles"])
    with threadpool_limits(limits=1):
        for protocol in PROTOCOLS:
            if a.protocol and protocol!=a.protocol:
                continue
            for fold in range(1,6):
                if a.fold and fold!=a.fold:
                    continue
                audit=fold_validation((protocol,fold),bundle,terrain,road,road_raw,xy,tin,origin,split)
                (OUT/"folds"/f"{protocol}_{fold}"/"audit.json").write_text(json.dumps(audit,indent=2),encoding="utf-8")
                print(audit,flush=True)


if __name__=="__main__":
    main()


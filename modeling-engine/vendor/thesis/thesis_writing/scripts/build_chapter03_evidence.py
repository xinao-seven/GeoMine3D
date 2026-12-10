"""Chapter 3: observed-contact summaries, corrected REML baselines and geometry.

Original model, raw sources, experiments and previous chapter outputs are read
only. Corrected OK/UK baselines are newly fitted under the existing outer folds;
the accepted shared-trend ARD skeleton is not altered or exported again.
"""
from __future__ import annotations
import contextlib
import hashlib
import io
import json
from pathlib import Path
import sys
import time
import warnings

import numpy as np
import pandas as pd
from scipy.linalg import cholesky, cho_solve
from scipy.optimize import minimize
from scipy.spatial import Delaunay
from scipy.interpolate import RegularGridInterpolator
from threadpoolctl import threadpool_limits

OUT=Path(__file__).resolve().parents[1]
ROOT=OUT.parent
TABLE=OUT/"tables/chapter03"
OLD=ROOT/"experiments/tables/analysis/chapter34_full_experiments_hybrid5/expH_hybrid_predictions.csv"
SURF=ROOT/"experiments/data/chapters/chapter03_hybrid5/model_visualization_hybrid5/square_direct_ard_pinchout_hybrid5_surfaces.npz"
PACKAGE=ROOT/"experiments/models/deliveries/hybrid5_complete_20261114"
PAPER="C3_SHARED_TREND_ARD"
METHODS=["H_IDW","REML_OK","REML_UK","C3_GPR_RBF_DIRECT",PAPER]
CONTACTS={1:("风积砂层","bottom_depth",["observed"],"风积砂层底"),2:("土层","bottom_depth",["observed"],"土层底"),3:("煤3-1","top_depth",["observed","imputed_bottom"],"煤3-1顶"),4:("煤3-1","bottom_depth",["observed"],"煤3-1底")}


def csv(name,frame):
    TABLE.mkdir(parents=True,exist_ok=True)
    frame.to_csv(TABLE/name,index=False,encoding="utf-8-sig")


def dump(path,obj):path.write_text(json.dumps(obj,ensure_ascii=False,indent=2,allow_nan=False)+"\n",encoding="utf-8")


def metric(e):
    e=np.asarray(e,float)
    return dict(n=len(e),rmse_m=float(np.sqrt(np.mean(e*e))),mae_m=float(abs(e).mean()),bias_m=float(e.mean()))


class REMLKriging:
    """Constant/linear GLS mean, isotropic Matern-3/2 plus estimated nugget.

    L_R=.5*r'K^-1*r + sum(log(diag(L))) + .5*log|F'K^-1 F|
        + .5*(n-p)*log(2*pi), with K=L L'.
    A parameter-independent term -.5*log|F'F| can be omitted for optimization.
    """
    def __init__(self,linear=False):self.linear=linear
    def design(self,x):
        return np.c_[np.ones(len(x)),(x-self.center)/1000.] if self.linear else np.ones((len(x),1))
    def corr(self,a,b,ell):
        d=np.sqrt(((a[:,None,:]-b[None,:,:])**2).sum(2))/ell
        v=np.sqrt(3.)*d
        return (1+v)*np.exp(-v)
    def evaluate(self,theta,return_fit=False):
        ell,sf,sn=np.exp(theta)
        K=sf**2*self.corr(self.x,self.x,ell)+(sn**2+1e-4)*np.eye(len(self.y))
        L=cholesky(K,lower=True,check_finite=False)
        Wy=cho_solve((L,True),self.y,check_finite=False)
        WF=cho_solve((L,True),self.F,check_finite=False)
        G=self.F.T@WF
        sign,logdetG=np.linalg.slogdet(G)
        if sign<=0:raise ValueError("Singular drift information matrix")
        beta=np.linalg.solve(G,self.F.T@Wy)
        r=self.y-self.F@beta
        alpha=cho_solve((L,True),r,check_finite=False)
        objective=.5*r@alpha+np.log(np.diag(L)).sum()+.5*logdetG+.5*(len(r)-self.F.shape[1])*np.log(2*np.pi)
        return (float(objective),beta,alpha,K,G) if return_fit else float(objective)
    def fit(self,x,y):
        self.x=np.asarray(x,float);self.center=self.x.mean(0)
        self.mean=float(np.mean(y));self.scale=float(np.std(y)) or 1.
        self.y=(np.asarray(y,float)-self.mean)/self.scale;self.F=self.design(self.x)
        bounds=[tuple(np.log(v)) for v in [(1e-2,1e5),(1e-3,1e3),(1e-8,1e3)]]
        starts=[]
        for ell in [400.,800.,1600.]:
            initial=np.log([ell,1.,max(8./self.scale,1e-3)])
            result=minimize(self.evaluate,initial,method="L-BFGS-B",bounds=bounds,options={"maxiter":250,"ftol":1e-10})
            starts.append((float(result.fun),result))
        _,best=min(starts,key=lambda v:v[0])
        if not best.success:
            fallback=minimize(self.evaluate,best.x,method="Powell",bounds=bounds,options={"maxiter":300,"ftol":1e-10,"xtol":1e-7})
            starts.append((float(fallback.fun),fallback))
        converged=[v for v in starts if v[1].success and np.isfinite(v[0])]
        if not converged:raise RuntimeError("No converged REML fit among training-only starts")
        _,best=min(converged,key=lambda v:v[0])
        self.theta=best.x
        objective,self.beta,self.alpha,K,G=self.evaluate(best.x,True)
        r=self.y-self.F@self.beta
        dense=.5*r@np.linalg.solve(K,r)+.5*np.linalg.slogdet(K)[1]+.5*np.linalg.slogdet(G)[1]+.5*(len(r)-self.F.shape[1])*np.log(2*np.pi)
        assert abs(objective-dense)<1e-5
        self.diagnostic=dict(length_scale_m=float(np.exp(best.x[0])),signal_sd_normalized=float(np.exp(best.x[1])),noise_sd_normalized=float(np.exp(best.x[2])),
            objective=objective,converged=bool(best.success),iterations=int(best.nit),starts=len(starts),dense_objective_difference=float(abs(objective-dense)))
        return self
    def predict(self,q):
        ell,sf,_=np.exp(self.theta)
        return (self.design(q)@self.beta+sf**2*self.corr(q,self.x,ell)@self.alpha)*self.scale+self.mean


def run():
    TABLE.mkdir(parents=True,exist_ok=True)
    sys.path.insert(0,str(ROOT))
    sys.path.insert(0,str(ROOT/"experiments/scripts/chapter03"))
    import build_hybrid5_surfaces as surfaces
    cfg=surfaces.core.FullExperimentConfig(intervals_path=surfaces.HYB5_INTERVALS,strat_order_path=surfaces.HYB5_ORDER)
    with contextlib.redirect_stdout(io.StringIO()):
        collars,intervals,layers=surfaces.core.load_data(cfg)
        interfaces,points,all_points=surfaces.core.build_interface_points(collars,intervals,layers)
    all_points.borehole_id=all_points.borehole_id.str.upper()
    for p in points.values():p.borehole_id=p.borehole_id.str.upper()
    folds=pd.read_csv(OUT/"tables/chapter02/outer_fold_assignments.csv")
    states=pd.read_csv(OUT/"tables/chapter02/interval_states.csv")
    states.borehole_id=states.borehole_id.str.upper()
    masks={j:set(states[states.layer_name.eq(layer)&states.state.isin(allowed)].borehole_id) for j,(layer,side,allowed,name) in CONTACTS.items()}
    original=pd.read_csv(OLD);original.borehole_id=original.borehole_id.str.upper()
    original["index"]=original.interface.str.extract(r"IF_(\d+)").astype(int)
    assert original.groupby(["method","protocol"]).size().eq(1092).all()
    assert all(len(masks[j])==n for j,n in zip(CONTACTS,[179,153,179,157]))
    ids=set(intervals.borehole_id.str.upper())

    newfile=TABLE/"kriging_reml_predictions_all_contacts.csv"
    chainfile=TABLE/"formal_chain_predictions_all_interfaces.csv"
    if not newfile.exists() or not chainfile.exists() or "--refit" in sys.argv:
        baseline_rows=[];chain_rows=[];diagnostics=[];changes=[];started=time.time()
        for (protocol,fold),g in folds.groupby(["protocol","fold"],sort=False):
            te_ids=set(g.hole);tr_ids=ids-te_ids
            train_all=all_points[all_points.borehole_id.isin(tr_ids)]
            trend=surfaces.shared_trend(train_all,interfaces,equal_interface_weight=False)
            te_order=sorted(te_ids)
            sites=collars.assign(borehole_id=collars.borehole_id.str.upper()).set_index("borehole_id").loc[te_order]
            q=sites[["x","y"]].to_numpy(float)
            raw=[];std=[]
            for j,interface in enumerate(interfaces):
                tr=points[interface][points[interface].borehole_id.isin(tr_ids)]
                x=tr[["x","y"]].to_numpy(float);y=tr.z.to_numpy(float)
                gp=surfaces.route.make_gp("matern_ard",surfaces.route.ExtendedConfig())
                with warnings.catch_warnings(record=True) as recorded:
                    warnings.simplefilter("always")
                    gp.fit(x,y-trend.predict(interface,x))
                raw.append(trend.predict(interface,q)+gp.predict(q));std.append(surfaces.latent_std(gp,q))
                diagnostics.append(dict(protocol=protocol,fold=fold,index=j,method=PAPER,kernel=str(gp.kernel_),warnings=len(recorded)))
                if j not in CONTACTS:continue
                for method,linear in [("REML_OK",False),("REML_UK",True)]:
                    m=REMLKriging(linear).fit(x,y)
                    pred=m.predict(q)
                    diagnostics.append(dict(protocol=protocol,fold=fold,index=j,method=method,**m.diagnostic))
                    old=original[original.method.eq(PAPER)&original.protocol.eq(protocol)&original.fold.eq(fold)&original["index"].eq(j)].set_index("borehole_id")
                    for h,z in zip(te_order,pred):
                        r=old.loc[h]
                        baseline_rows.append(dict(method=method,protocol=protocol,fold=fold,interface=interface,index=j,borehole_id=h,z_true=r.z_true,z_pred=z,error=z-r.z_true,dist_nearest_train_hole_m=r.dist_nearest_train_hole_m))
            raw=np.array(raw);std=np.array(std)
            projected,corrected,_=surfaces.zero_thickness_projection(raw,std)
            for j,interface in enumerate(interfaces):
                truth=points[interface].set_index("borehole_id").loc[te_order].z
                for h,zt,mu,sigma,pj,co in zip(te_order,truth,raw[j],std[j],projected[j],corrected[j]):
                    chain_rows.append(dict(protocol=protocol,fold=fold,index=j,interface=interface,borehole_id=h,z_true=zt,raw=mu,latent_std=sigma,order_projected=pj,corrected=co))
            changes.append(dict(protocol=protocol,fold=fold,test_holes=len(te_order),raw_crossed_columns=int((np.diff(raw,axis=0)>1e-8).any(0).sum()),
                                projected_crossed_columns=int((np.diff(projected,axis=0)>1e-8).any(0).sum()),corrected_crossed_columns=int((np.diff(corrected,axis=0)>1e-8).any(0).sum())))
            csv("kriging_reml_fit_diagnostics.csv",pd.DataFrame(diagnostics))
            print(f"{protocol} fold {fold} completed; {time.time()-started:.1f}s",flush=True)
        csv(newfile.name,pd.DataFrame(baseline_rows));csv(chainfile.name,pd.DataFrame(chain_rows));csv("chain_fold_geometry.csv",pd.DataFrame(changes))
    new=pd.read_csv(newfile);chain=pd.read_csv(chainfile)
    old_keep=original[original.method.isin(["H_IDW","C3_GPR_RBF_DIRECT",PAPER])&original["index"].isin(CONTACTS)]
    pool=pd.concat([old_keep,new],ignore_index=True)
    pool=pool[pool.apply(lambda r:r.borehole_id in masks[r["index"]],axis=1)].copy()
    pool["contact"]=pool["index"].map({j:v[3] for j,v in CONTACTS.items()})
    assert pool.groupby(["method","protocol"]).size().eq(668).all()
    assert not pool.duplicated(["method","protocol","index","borehole_id"]).any()
    assigned=pool.merge(folds[["protocol","fold","hole"]],left_on=["protocol","fold","borehole_id"],right_on=["protocol","fold","hole"],validate="many_to_one")
    assert len(assigned)==len(pool)
    current_truth=all_points[["interface","borehole_id","z"]]
    t=pool.merge(current_truth,on=["interface","borehole_id"],validate="many_to_one")
    assert (t.z_true-t.z).abs().max()<1e-7
    replica=chain.merge(original[original.method.eq(PAPER)],on=["protocol","fold","index","interface","borehole_id"],suffixes=("_refit","_existing"),validate="one_to_one")
    max_drift=float(abs(replica.raw-replica.z_pred).max())
    if max_drift>1e-3:raise RuntimeError(f"Existing formal means do not match refit: {max_drift} m")
    csv("observed_contact_predictions.csv",pool)
    per=[];macro=[];units=[]
    for keys,g in pool.groupby(["protocol","method","contact"]):per.append(dict(zip(["protocol","method","contact"],keys),**metric(g.error)))
    per=pd.DataFrame(per);csv("contact_metrics.csv",per)
    for keys,g in pool.groupby(["protocol","method"]):
        q=per[per.protocol.eq(keys[0])&per.method.eq(keys[1])]
        macro.append(dict(protocol=keys[0],method=keys[1],mean_contact_rmse_m=q.rmse_m.mean(),mean_contact_mae_m=q.mae_m.mean(),**metric(g.error)))
    csv("method_metrics.csv",pd.DataFrame(macro))
    for keys,g in pool.groupby(["protocol","method","contact","fold"]):units.append(dict(zip(["protocol","method","contact","fold"],keys),**metric(g.error)))
    csv("contact_fold_metrics.csv",pd.DataFrame(units))
    distance=[]
    pool["distance_band"]=pd.cut(pool.dist_nearest_train_hole_m,[0,500,1000,2000,np.inf],right=False,labels=["0—500","500—1000","1000—2000","≥2000"])
    for keys,g in pool.groupby(["protocol","method","distance_band"],observed=True):distance.append(dict(zip(["protocol","method","distance_band"],keys),**metric(g.error)))
    csv("distance_metrics.csv",pd.DataFrame(distance))
    cp=chain[chain["index"].isin(CONTACTS)].copy()
    cp=cp[cp.apply(lambda r:r.borehole_id in masks[r["index"]],axis=1)]
    rows=[]
    for (protocol,j),g in cp.groupby(["protocol","index"]):
        for stage in ["raw","order_projected","corrected"]:rows.append(dict(protocol=protocol,contact=CONTACTS[j][3],stage=stage,**metric(g[stage]-g.z_true)))
    csv("chain_contact_metrics.csv",pd.DataFrame(rows))
    rows=[]
    for protocol,g in cp.groupby("protocol"):
        for stage in ["raw","order_projected","corrected"]:rows.append(dict(protocol=protocol,stage=stage,**metric(g[stage]-g.z_true)))
    csv("chain_pooled_metrics.csv",pd.DataFrame(rows))

    with np.load(SURF,allow_pickle=True) as z:
        xy=np.c_[z["x"],z["y"]];raw=z["raw"];projected=z["order_projected"];corrected=z["corrected"];std=z["latent_std"]
    tri=Delaunay(xy).simplices
    coord=xy-xy.min(0)
    p=coord[tri];area=.5*abs((p[:,1,0]-p[:,0,0])*(p[:,2,1]-p[:,0,1])-(p[:,1,1]-p[:,0,1])*(p[:,2,0]-p[:,0,0]))
    geom=[];displacement=[]
    for j,name in enumerate(layers):
        h=corrected[j]-corrected[j+1];zero=np.isclose(h[tri],0,atol=1e-8).sum(1);v=area*h[tri].mean(1)
        geom.append(dict(layer=name,nodes=len(xy),zero_nodes=int(np.isclose(h,0,atol=1e-8).sum()),zero_node_percent=float(100*np.isclose(h,0,atol=1e-8).mean()),
                         deleted=int((zero==3).sum()),wedge=int((zero==0).sum()),pyramid=int((zero==1).sum()),tetra=int((zero==2).sum()),retained=int((zero<3).sum()),volume_m3=float(v.sum()),min_thickness_m=float(h.min()),max_thickness_m=float(h.max())))
    for j in range(6):
        for stage,a,b in [("PAVA",raw[j],projected[j]),("fold",projected[j],corrected[j]),("total",raw[j],corrected[j])]:
            delta=b-a
            displacement.append(dict(index=j,stage=stage,changed_nodes=int((abs(delta)>1e-8).sum()),changed_percent=float(100*(abs(delta)>1e-8).mean()),mean_absolute_m=float(abs(delta).mean()),max_absolute_m=float(abs(delta).max()),signed_mean_m=float(delta.mean())))
    csv("skeleton_geometry.csv",pd.DataFrame(geom));csv("surface_adjustment.csv",pd.DataFrame(displacement))
    thickness_before=np.diff(raw,axis=0)*-1
    grid_status={"nodes":len(xy),"triangles":len(tri),"raw_crossed_columns":int((thickness_before<-1e-8).any(0).sum()),"raw_negative_layer_nodes":int((thickness_before<-1e-8).sum()),
                 "projected_negative_layer_nodes":int(((projected[:-1]-projected[1:])<-1e-8).sum()),"corrected_negative_layer_nodes":int(((corrected[:-1]-corrected[1:])<-1e-8).sum()),
                 "min_corrected_thickness_m":float((corrected[:-1]-corrected[1:]).min()),"candidate_prisms":len(tri)*5,"retained_prisms":sum(r["retained"] for r in geom),"deleted_prisms":sum(r["deleted"] for r in geom)}
    # Check exported explicit volume blocks against analytic shared-TIN volumes.
    import pyvista as pv
    from src.modeling.prism_model_builder import edge_diagnostics
    blocks=pv.read(PACKAGE/"explicit/explicit.vtm")
    readback=[]
    for i,block in enumerate(blocks):
        boundary,nonmanifold,manifold=edge_diagnostics(block.extract_surface())
        cells=block.celltypes
        signed=block.compute_cell_sizes(length=False,area=False,volume=True).cell_data["Volume"]
        physical=float(abs(signed).sum())
        readback.append(dict(layer=layers[i],physical_volume_m3=physical,signed_volume_sum_m3=float(signed.sum()),negative_signed_cells=int((signed<0).sum()),zero_volume_cells=int((abs(signed)<1e-10).sum()),cells=block.n_cells,open_edges=boundary,nonmanifold_edges=nonmanifold,
                             wedge=int((cells==13).sum()),pyramid=int((cells==14).sum()),tetra=int((cells==10).sum()),analytic_relative_error=float(abs(physical-geom[i]["volume_m3"])/geom[i]["volume_m3"])))
    csv("explicit_readback_geometry.csv",pd.DataFrame(readback))
    # In-sample grid readback is a construction diagnostic, never a CV result.
    xs=np.unique(xy[:,0]);ys=np.unique(xy[:,1]);checks=[]
    for j in range(6):
        p=points[interfaces[j]]
        interp=RegularGridInterpolator((ys,xs),corrected[j].reshape(len(ys),len(xs)))
        pred=interp(p[["y","x"]].to_numpy(float))
        for scope,mask in [("all_structured",np.ones(len(p),bool)),("observed_contacts",p.borehole_id.isin(masks.get(j,set())).to_numpy())]:
            if not mask.any():continue
            checks.append(dict(index=j,scope=scope,**metric(pred[mask]-p.z.to_numpy()[mask]),max_abs_error_m=float(abs(pred[mask]-p.z.to_numpy()[mask]).max())))
    csv("in_sample_grid_readback.csv",pd.DataFrame(checks))
    # Decomposition uses the same all-data least-squares trend, no new predictions.
    trend=surfaces.shared_trend(all_points,interfaces,equal_interface_weight=False)
    trend_values=np.stack([trend.predict(i,xy) for i in interfaces])
    np.savez_compressed(TABLE/"surface_decomposition.npz",x=xy[:,0],y=xy[:,1],trend=trend_values,residual=raw-trend_values,raw=raw,corrected=corrected,std=std,triangles=tri)
    dump(TABLE/"shared_trend.json",{"center_m":trend.center.tolist(),"intercept_by_interface_m":trend.coef[:-2].tolist(),"slope_m_per_km":trend.coef[-2:].tolist(),"interfaces":interfaces})
    road=pd.read_csv(ROOT/"experiments/tables/chapters/chapter03_hybrid5/roadway_floor_validation_hybrid5.csv")
    roadrows=[]
    subset={"all":np.ones(len(road),bool),"idw_residual_le_20m":abs(road.error_idw_m)<=20.,"model_residual_le_20m":abs(road.error_corrected_m)<=20.}
    for name,mask in subset.items():
        for method,col in [("formal","error_corrected_m"),("idw_k4","error_idw_m")]:roadrows.append(dict(subset=name,method=method,**metric(road.loc[mask,col])))
    csv("roadway_metrics.csv",pd.DataFrame(roadrows))
    csv("roadway_points.csv",road)
    dense_checks=pd.read_csv(TABLE/"kriging_reml_fit_diagnostics.csv")
    sources=[OLD,SURF,ROOT/"data/project_data/merge/intervals_hybrid5.csv",OUT/"tables/chapter02/interval_states.csv",OUT/"tables/chapter02/outer_fold_assignments.csv",ROOT/"experiments/tables/chapters/chapter03_hybrid5/roadway_floor_validation_hybrid5.csv",ROOT/"experiments/scripts/chapter03/exp_hybrid_cv_20261113.py"]
    report={"date":"2026-11-14","model_version":"hybrid5_complete_20261114","observed_contacts_per_protocol":668,"observed_contact_counts":{CONTACTS[j][3]:len(m) for j,m in masks.items()},
            "existing_formal_mean_refit_max_difference_m":max_drift,"reml_max_dense_objective_difference":float(dense_checks.dense_objective_difference.max()),
            "reml_selected_fits":int(dense_checks.method.isin(["REML_OK","REML_UK"]).sum()),"reml_nonconverged_selected_fits":int((dense_checks.method.isin(["REML_OK","REML_UK"])&dense_checks.converged.eq(False)).sum()),
            "grid":grid_status,"geometry_readback_max_relative_error":max(r["analytic_relative_error"] for r in readback),
            "negative_signed_vtk_cells":sum(r["negative_signed_cells"] for r in readback),"vtk_orientation_note":"Explicit VTK cell connectivity has negative signed volumes. Physical volumes use sum(abs(per-cell signed volume)), independently agreeing with shared-TIN analytic integration. Original model unchanged; not claimed ready for finite-element analysis.",
            "historical_kriging_correction":"Old objective used 0.5*sum(log(diag(L))); corrected REML uses sum(log(diag(L))) = 0.5*log|K|. Historical OK/UK predictions excluded from formal results; original files retained.",
            "method_scope":"Existing IDW/independent RBF-GPR/shared-trend ARD predictions retained; corrected REML OK/UK refitted on identical folds and full structured training constraints. Scores restricted to independently observed contacts.",
            "source_hashes":[{"path":str(p.relative_to(ROOT)),"sha256":hashlib.sha256(p.read_bytes()).hexdigest()} for p in sources]}
    dump(OUT/"qa/chapter03_evidence.json",report)
    print(pd.DataFrame(macro).round(4).to_string(index=False));print(json.dumps(report,ensure_ascii=False,indent=2))


if __name__=="__main__":
    with threadpool_limits(limits=1):run()

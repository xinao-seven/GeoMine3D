#!/usr/bin/env python3
"""Fitted indicator variograms, local ordinary kriging and interval supports.

The interval variant is fixed-support ordinary block kriging with analytically
averaged separable covariance, NOT Song & Tsai's optimized-length algorithm.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import time
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.optimize import least_squares
from scipy.spatial import cKDTree
from sklearn.ensemble import RandomForestClassifier
from sklearn.model_selection import GroupKFold

ROOT=Path(__file__).resolve().parents[2]
OUT=ROOT/'experiments/reports/analysis/indicator_kriging_trial_20261113'
INPUT=ROOT/'experiments/reports/analysis/anchor_siltstone_units_20261113'
NAMES=['砂岩','粉砂岩','泥岩','夹煤'];SEED=20261113;K=48
MODES=('u','h','z');FAMILIES=('ok_shared','ok_classwise','interval_ok_shared');POWERS=(0.,.5,1.)


def module(name,path):
    spec=importlib.util.spec_from_file_location(name,path);obj=importlib.util.module_from_spec(spec);spec.loader.exec_module(obj);return obj


def load_data():
    manifest=json.loads((INPUT/'metadata.json').read_text(encoding='utf-8'))
    for path,sha in manifest['source_sha256'].items():assert hashlib.sha256((ROOT/path).read_bytes()).hexdigest()==sha,path
    pilot=module('krig_pilot',ROOT/'experiments/scripts/implicit_mixed_pilot_20261112.py')
    harness=module('krig_harness',ROOT/'experiments/scripts/implicit_methods_screen_20261112.py')
    profiles,gaps=pilot.load_profiles();assert not gaps
    d=pd.read_csv(INPUT/'trial_local_units.csv');d=d[d.category.isin(['S','F','M','C','C22'])].copy()
    d['truth']=d.category.map({'S':0,'F':1,'M':2,'C':3,'C22':3})
    d['x']=d.hole.map({h:p['x'] for h,p in profiles.items()});d['y']=d.hole.map({h:p['y'] for h,p in profiles.items()})
    d['z0']=d.hole.map({h:p['z'] for h,p in profiles.items()});d['base']=d.hole.map({h:p['bottom'] for h,p in profiles.items()})
    d['h_lo']=d.base-d.bottom_depth;d['h_hi']=d.base-d.top_depth
    d['z_lo']=d.z0-d.bottom_depth;d['z_hi']=d.z0-d.top_depth
    d['u_lo']=d.u_top;d['u_hi']=d.u_bottom
    rows=[]
    for r in d.itertuples():
        n=max(1,int(np.ceil(r.thickness_m/4)))
        for t in (np.arange(n)+.5)/n:
            row=dict(hole=r.hole,x=r.x,y=r.y,truth=r.truth,weight=r.thickness_m/n)
            for m in MODES:
                fraction=t if m=='u' else 1-t
                v=getattr(r,m+'_lo')+fraction*(getattr(r,m+'_hi')-getattr(r,m+'_lo'))
                row[m]=v;row[m+'_lo']=v;row[m+'_hi']=v
            rows.append(row)
    samples=pd.DataFrame(rows);anchors=harness.load_anchors(pilot)
    return profiles,d,samples,anchors,manifest


def vertical_average(a,b,c,d,length):
    """Average exp(-|s-t|/length) over two nonzero intervals."""
    def H(x):
        t=np.abs(x/length);return t+np.expm1(-t)
    val=length**2*(H(b-c)+H(a-d)-H(b-d)-H(a-c))/((b-a)*(d-c))
    return np.clip(val,0.,1.)


def point_interval(q,a,b,length):
    def H(x):return -length*np.sign(x)*np.expm1(-np.abs(x)/length)
    return np.clip((H(b-q)-H(a-q))/(b-a),0.,1.)


def variograms(train,mode):
    """Fit pooled and classwise indicator semivariograms on training pairs."""
    rng=np.random.default_rng(SEED);pairs=[]
    for _,g in train.groupby('hole'):
        ix=g.index.to_numpy();a,b=np.triu_indices(len(ix),1)
        if len(a)>1500:
            take=rng.choice(len(a),1500,replace=False);a,b=a[take],b[take]
        pairs.append(np.column_stack([ix[a],ix[b]]))
    a=rng.integers(0,len(train),100000);b=rng.integers(0,len(train),100000)
    cross=train.hole.to_numpy()[a]!=train.hole.to_numpy()[b]
    pairs.append(np.column_stack([a[cross],b[cross]]));pair=np.concatenate(pairs)
    xy=train[['x','y']].to_numpy();vv=train[mode].to_numpy();lab=train.truth.to_numpy(int)
    dh=np.linalg.norm(xy[pair[:,0]]-xy[pair[:,1]],axis=1);dv=np.abs(vv[pair[:,0]]-vv[pair[:,1]])
    hedges=np.array([0,1,250,500,1000,2000,4000,8000,20000.])
    vedges=np.array([0,.02,.05,.1,.2,.4,.6,1.2]) if mode=='u' else np.array([0,1,2,5,10,20,40,80,160,500.])
    ih=np.clip(np.searchsorted(hedges,dh,side='right')-1,0,len(hedges)-2)
    iv=np.clip(np.searchsorted(vedges,dv,side='right')-1,0,len(vedges)-2)
    group=ih*(len(vedges)-1)+iv;binids=np.unique(group)
    prior=np.bincount(lab,weights=train.weight,minlength=4);prior=prior/prior.sum()
    specs={};records=[]
    for cls in (-1,0,1,2,3):
        if cls==-1:
            gamma=(lab[pair[:,0]]!=lab[pair[:,1]]).astype(float);sill=1-(prior**2).sum()
        else:
            gamma=.5*((lab[pair[:,0]]==cls).astype(float)-(lab[pair[:,1]]==cls).astype(float))**2;sill=prior[cls]*(1-prior[cls])
        bins=[]
        for bid in binids:
            mask=group==bid;n=int(mask.sum())
            if n<12:continue
            bins.append([dh[mask].mean(),dv[mask].mean(),gamma[mask].mean(),n,int(bid)])
        arr=np.array(bins);gobs=arr[:,2]/max(sill,1e-6);weight=np.sqrt(np.minimum(arr[:,3],300))
        vmin,vmax=(.005,1.) if mode=='u' else (.3,300.)
        def residual(theta):
            lh,lv=np.exp(theta[:2]);ng=theta[2]
            pred=ng+(1-ng)*(-np.expm1(-arr[:,0]/lh-arr[:,1]/lv))
            return weight*(pred-gobs)
        opt=least_squares(residual,[np.log(1000.),np.log(.12 if mode=='u' else 12.),.05],
              bounds=([np.log(100),np.log(vmin),0],[np.log(20000),np.log(vmax),.8]),loss='soft_l1')
        lh,lv=np.exp(opt.x[:2]);ng=float(opt.x[2]);specs[cls]=dict(lh=float(lh),lv=float(lv),nugget=ng,sill=float(sill),
            near_bound=bool(lh<101 or lh>19900 or lv<vmin*1.01 or lv>vmax*.99 or ng>.79))
        for hr,vr,ga,n,bid in bins:records.append(dict(mode=mode,category=cls,dh_m=hr,dv=vr,gamma=ga,n_pairs=int(n),bin=int(bid),**specs[cls]))
    return specs,records


def repair_probabilities(raw,prior):
    clipped=np.clip(raw,0,1);den=clipped.sum(axis=1);bad=den<1e-12
    clipped[bad]=prior;den[bad]=prior.sum()
    return clipped/den[:,None]


class Kriger:
    def __init__(self,support,mode,spec,interval=False):
        self.df=support.reset_index(drop=True);self.mode=mode;self.spec=spec;self.interval=interval
        self.center=self.df[['x','y']].mean().to_numpy();self.xy=self.df[['x','y']].to_numpy()-self.center
        self.lo=self.df[mode+'_lo'].to_numpy();self.hi=self.df[mode+'_hi'].to_numpy();self.v=(self.lo+self.hi)/2
        self.y=np.eye(4)[self.df.truth.to_numpy(int)]
        self.prior=np.bincount(self.df.truth,weights=self.df.thickness_m if interval else self.df.weight,minlength=4);self.prior=self.prior/self.prior.sum()
        self.tree=cKDTree(np.column_stack([self.xy/spec['lh'],self.v/spec['lv']]))

    def predict(self,test,neighbors=K):
        sp=self.spec;xy=test[['x','y']].to_numpy()-self.center;q=test[self.mode].to_numpy();k=min(neighbors,len(self.df))
        _,index=self.tree.query(np.column_stack([xy/sp['lh'],q/sp['lv']]),k=k)
        outputs=[];variances=[];negative=0;repaired=0
        for start in range(0,len(test),128):
            ix=index[start:start+128];qx=xy[start:start+128];qv=q[start:start+128]
            localxy=self.xy[ix];dh=np.linalg.norm(localxy[:,:,None,:]-localxy[:,None,:,:],axis=-1)
            dhq=np.linalg.norm(localxy-qx[:,None,:],axis=-1)
            if self.interval:
                a,b=self.lo[ix],self.hi[ix]
                vert=vertical_average(a[:,:,None],b[:,:,None],a[:,None,:],b[:,None,:],sp['lv'])
                vertq=point_interval(qv[:,None],a,b,sp['lv'])
            else:
                v=self.v[ix];vert=np.exp(-np.abs(v[:,:,None]-v[:,None,:])/sp['lv']);vertq=np.exp(-np.abs(v-qv[:,None])/sp['lv'])
            cov=(1-sp['nugget'])*np.exp(-dh/sp['lh'])*vert
            cov[:,np.arange(k),np.arange(k)]+=sp['nugget']+1e-8
            c=(1-sp['nugget'])*np.exp(-dhq/sp['lh'])*vertq
            yy=self.y[ix];ones=np.ones((len(ix),k,1));rhs=np.concatenate([yy,ones,c[:,:,None]],axis=2)
            sol=np.linalg.solve(cov,rhs)
            beta=sol[:,:,4];den=beta.sum(axis=1)
            c_beta=(c*beta).sum(axis=1)
            mean=sol[:,:,:4].sum(axis=1)/den[:,None]
            raw=np.einsum('bi,bij->bj',c,sol[:,:,:4])+(1-c_beta)[:,None]*mean
            var=(1-sp['nugget'])-(c*sol[:,:,5]).sum(axis=1)+(1-c_beta)**2/den
            negative+=int(((raw<0)|(raw>1)).any(axis=1).sum());repaired+=int((abs(raw.sum(axis=1)-1)>1e-6).sum())
            outputs.append(raw);variances.append(var)
        return np.concatenate(outputs),np.concatenate(variances),dict(out_of_bounds_rows=negative,sum_violation_rows=repaired)


def core_metrics(df,labels,prob=None):
    y=df.truth.to_numpy(int);w=df.weight.to_numpy();cm=np.zeros((4,5));np.add.at(cm,(y,np.asarray(labels,int)),w)
    tp=np.diag(cm[:,:4]);rec=tp/np.maximum(cm.sum(axis=1),1e-15);pre=tp/np.maximum(cm[:,:4].sum(axis=0),1e-15)
    f=2*pre*rec/np.maximum(pre+rec,1e-15)
    out=dict(accuracy=float(tp.sum()/w.sum()),macro_sfm_f1=float(f[:3].mean()),sand_f1=float(f[0]),silt_f1=float(f[1]),
             mud_f1=float(f[2]),mud_recall=float(rec[2]),mud_precision=float(pre[2]),silt_recall=float(rec[1]),coal_recall=float(rec[3]),outside_fraction=float(cm[:,4].sum()/w.sum()))
    if prob is not None:out['brier4']=float(np.average(((prob-np.eye(4)[y])**2).sum(axis=1),weights=w))
    return out


def frames(samples,anchors,protocol,fold):
    sub=anchors.loc[(protocol,fold)];testholes=set(sub.index);train=samples[~samples.hole.isin(testholes)].reset_index(drop=True)
    oracle=samples[samples.hole.isin(testholes)].reset_index(drop=True);deployed=oracle.copy()
    t=deployed.hole.map(sub.top).to_numpy();b=deployed.hole.map(sub.bottom).to_numpy();u=(t-deployed.z.to_numpy())/np.maximum(t-b,1e-8)
    outside=(u<0)|(u>1)|(t<=b);deployed['u']=np.clip(u,0,1);deployed['h']=deployed.z.to_numpy()-b
    return train,oracle,deployed,outside


def kernel_prob(train,test):
    a=train[['x','y','u']].to_numpy()/[1200,1200,.12];b=test[['x','y','u']].to_numpy()/[1200,1200,.12]
    out=[]
    for start in range(0,len(b),256):
        dist=((b[start:start+256,None,:]-a[None,:,:])**2).sum(axis=2)
        score=(np.exp(-.5*dist)*train.weight.to_numpy()[None,:])@np.eye(4)[train.truth]
        out.append(score/score.sum(axis=1)[:,None])
    return np.concatenate(out)


def predictions_for(train,intervals,test,mode):
    # A label-dependent grid of interval midpoints over-represents contacts in
    # the shortest lag bins. Use a separate, depth-regular 1m inference grid.
    regular=[]
    for h,g in intervals.groupby('hole'):
        first=g.iloc[0];span=first.thickness_m/(first.u_hi-first.u_lo);mixed_top=first.base-span
        depth=np.arange(mixed_top+.5,first.base,1.)
        for r in g.itertuples():
            values=depth[(depth>=r.top_depth)&(depth<r.bottom_depth)]
            for dd in values:
                regular.append(dict(hole=h,x=r.x,y=r.y,u=(dd-mixed_top)/span,h=r.base-dd,z=r.z0-dd,truth=r.truth,weight=1.))
    vg=pd.DataFrame(regular).reset_index(drop=True)
    specs,records=variograms(vg,mode);output={};diagnostics={}
    for family in FAMILIES:
        if family=='ok_classwise':
            raw=np.zeros((len(test),4));diag=[]
            for cls in range(4):
                k=Kriger(train,mode,specs[cls]);r,_,d=k.predict(test);raw[:,cls]=r[:,cls];diag.append(d)
            diagnostics[family]=diag
        else:
            is_interval=family=='interval_ok_shared';support=intervals if is_interval else train
            raw,_,diag=Kriger(support,mode,specs[-1],is_interval).predict(test);diagnostics[family]=diag
        prior=np.bincount(train.truth,weights=train.weight,minlength=4);prior=prior/prior.sum()
        output[family]=repair_probabilities(raw,prior)
        diagnostics[family+'_raw']=dict(out_of_bounds_rows=int(((raw<0)|(raw>1)).any(axis=1).sum()),
                                      sum_violation_rows=int((abs(raw.sum(axis=1)-1)>1e-6).sum()))
    return output,specs,records,diagnostics


def checks():
    from scipy.integrate import quad
    from pykrige.ok3d import OrdinaryKriging3D
    for a,b,c,d,L in [(0.,1.,0.,1.,1.),(0.,.2,2.,3.,.7),(1.,4.,2.,5.,2.)]:
        q=quad(lambda x:quad(lambda y:np.exp(-abs(x-y)/L),c,d,points=[x] if c<x<d else None)[0],a,b,points=[x for x in (c,d) if a<x<b])[0]/((b-a)*(d-c))
        assert abs(float(vertical_average(np.array(a),np.array(b),np.array(c),np.array(d),L))-q)<1e-7
    x=np.zeros(6);v=np.arange(6,dtype=float);truth=np.array([0,0,1,2,2,1]);q=np.array([.3,1.7,3.1,4.8])
    train=pd.DataFrame(dict(x=x,y=x,z=v,z_lo=v,z_hi=v,truth=truth,weight=np.ones(6)))
    test=pd.DataFrame(dict(x=np.zeros(4),y=np.zeros(4),z=q));spec=dict(lh=1.,lv=2.,nugget=.1)
    raw,_,_=Kriger(train,'z',spec).predict(test,6)
    for cls in range(3):
        py=OrdinaryKriging3D(x,x,v,(truth==cls).astype(float),variogram_model='exponential',variogram_parameters={'sill':1.,'range':6.,'nugget':.1},exact_values=False)
        estimate,_=py.execute('points',test.x.to_numpy(),test.y.to_numpy(),q,backend='loop',n_closest_points=6)
        assert np.max(abs(raw[:,cls]-estimate))<1e-7
    # Interval support converges to point support as interval length tends to zero.
    narrow=train.copy();narrow.z_lo-=1e-3;narrow.z_hi+=1e-3;narrow['thickness_m']=2e-3
    interval,_,_=Kriger(narrow,'z',spec,True).predict(test,6)
    assert np.max(abs(raw-interval))<1e-3
    assert np.max(abs(raw.sum(axis=1)-1))<1e-10
    return dict(interval_covariance_matches_quadrature=True,point_kriging_matches_pykrige=True,
                small_interval_limit_matches_point=True,shared_indicator_partition_preserved=True)


def main():
    parser=argparse.ArgumentParser();parser.add_argument('--smoke',action='store_true');args=parser.parse_args()
    OUT.mkdir(parents=True,exist_ok=True);qa=checks();(OUT/'numerical_checks.json').write_text(json.dumps(qa,indent=2),encoding='utf-8')
    profiles,intervals,samples,anchors,manifest=load_data();started=time.time()
    blocks={h:int(f) for f,h in anchors.loc['spatial_block'].index};search=[];params=[];vario=[];selected=[];parts=[];foldrows=[]
    protocols=('spatial_block',) if args.smoke else ('spatial_block','borehole')
    for protocol in protocols:
        for fold in sorted(anchors.loc[protocol].index.get_level_values('outer_fold').unique()):
            train,oracle,deployed,outside=frames(samples,anchors,protocol,fold)
            assert set(train.hole).isdisjoint(set(oracle.hole))
            chosen={}
            if not args.smoke:
                hs=np.array(sorted(train.hole.unique()));groups=hs if protocol=='borehole' else np.array([blocks[h] for h in hs])
                scoreparts={}
                for inner,(tr,va) in enumerate(GroupKFold(n_splits=3).split(hs,groups=groups)):
                    a=train[train.hole.isin(hs[tr])].reset_index(drop=True);b=train[train.hole.isin(hs[va])].reset_index(drop=True)
                    support=intervals[intervals.hole.isin(hs[tr])].reset_index(drop=True);prior=np.bincount(a.truth,weights=a.weight,minlength=4);prior=prior/prior.sum()
                    for mode in MODES:
                        outputs,_,_,_=predictions_for(a,support,b,mode)
                        for family,prob in outputs.items():
                            for power in POWERS:
                                labels=(prob/np.maximum(prior,1e-9)**power).argmax(axis=1)
                                rec=b[['hole','truth','weight']].copy();rec['pred']=labels
                                scoreparts.setdefault((family,mode,power),[]).append(rec)
                for (family,mode,power),chunks in scoreparts.items():
                    d=pd.concat(chunks);m=core_metrics(d,d.pred)
                    search.append(dict(protocol=protocol,fold=int(fold),method=family,mode=mode,power=power,**m))
                for family in FAMILIES:
                    candidates=[r for r in search if r['protocol']==protocol and r['fold']==int(fold) and r['method']==family]
                    best=max(candidates,key=lambda r:r['macro_sfm_f1']);chosen[family]=dict(mode=best['mode'],power=best['power'],inner_macro_sfm_f1=best['macro_sfm_f1'])
            else:chosen={family:dict(mode='u',power=.5) for family in FAMILIES}
            support=intervals[intervals.hole.isin(set(train.hole))].reset_index(drop=True)
            prior=np.bincount(train.truth,weights=train.weight,minlength=4);prior=prior/prior.sum()
            testboth=pd.concat([oracle,deployed],ignore_index=True);outputs={};diags={}
            for mode in sorted({r['mode'] for r in chosen.values()}):
                output,specs,bins,diag=predictions_for(train,support,testboth,mode)
                outputs[mode]=output;diags[mode]=diag
                for cls,sp in specs.items():params.append(dict(protocol=protocol,fold=int(fold),mode=mode,category=cls,**sp))
                vario.extend(dict(protocol=protocol,fold=int(fold),**r) for r in bins)
            for family,cfg in chosen.items():
                selected.append(dict(protocol=protocol,fold=int(fold),method=family,**cfg,diagnostics=diags[cfg['mode']][family+'_raw']))
            kernel=kernel_prob(train,testboth)
            ftr=train[['x','y','u']].to_numpy();ftest=testboth[['x','y','u']].to_numpy()
            center=ftr.mean(axis=0);ftr=ftr-center;ftest=ftest-center
            sw=train.weight.to_numpy()/np.maximum(prior[train.truth],1e-9);sw/=sw.mean()
            rf=RandomForestClassifier(n_estimators=160,min_samples_leaf=12,max_features=1.,random_state=SEED,n_jobs=1).fit(ftr,train.truth,sample_weight=sw)
            rfp=np.zeros((len(testboth),4));rfp[:,rf.classes_]=rf.predict_proba(ftest)
            methods={'all_sand':(np.tile([1.,0,0,0],(len(testboth),1)),0.),'kernel_balanced':(kernel,.5),'rf_control':(rfp,0.)}
            for family,cfg in chosen.items():methods[family]=(outputs[cfg['mode']][family],cfg['power'])
            for method,(prob,power) in methods.items():
                label=(prob/np.maximum(prior,1e-9)**power).argmax(axis=1)
                for frame,test,sl in [('oracle',oracle,slice(0,len(oracle))),('deployed',deployed,slice(len(oracle),None))]:
                    pred=label[sl].copy();pp=prob[sl].copy()
                    if frame=='deployed':pred[outside]=4
                    r=test[['hole','x','y','z','h','u','truth','weight']].copy();r['pred']=pred;r['protocol']=protocol;r['fold']=int(fold);r['frame']=frame;r['method']=method
                    for cls in range(4):r[f'p{cls}']=pp[:,cls]
                    parts.append(r);m=core_metrics(test,pred,pp);foldrows.append(dict(protocol=protocol,fold=int(fold),frame=frame,method=method,**m))
                    print(protocol,int(fold),frame,method,'acc',round(m['accuracy'],3),'macro',round(m['macro_sfm_f1'],3),'mudF1',round(m['mud_f1'],3),flush=True)
            predictions=pd.concat(parts,ignore_index=True)
            predictions.to_csv(OUT/'outer_predictions.csv.gz',index=False,compression='gzip')
            summary=[]
            for keys,g in predictions.groupby(['protocol','frame','method']):summary.append(dict(zip(['protocol','frame','method'],keys),**core_metrics(g,g.pred,g[[f'p{c}' for c in range(4)]].to_numpy())))
            pd.DataFrame(summary).to_csv(OUT/'cv_summary.csv',index=False);pd.DataFrame(foldrows).to_csv(OUT/'cv_folds.csv',index=False)
            pd.DataFrame(search).to_csv(OUT/'inner_search.csv',index=False);pd.DataFrame(params).to_csv(OUT/'fitted_variograms.csv',index=False);pd.DataFrame(vario).to_csv(OUT/'experimental_variograms.csv',index=False)
            (OUT/'selected_configs.json').write_text(json.dumps(selected,ensure_ascii=False,indent=2),encoding='utf-8')
            print('FOLD COMPLETE',protocol,int(fold),'elapsed',round(time.time()-started,1),flush=True)
            if args.smoke:return
    current={path:hashlib.sha256((ROOT/path).read_bytes()).hexdigest() for path in manifest['source_sha256']};assert current==manifest['source_sha256']
    import scipy,pykrige
    meta=dict(holes=len(profiles),evaluation_samples=len(samples),training_interval_supports=len(intervals),included_length_m=float(samples.weight.sum()),
              excluded_length_m=9520.15-float(samples.weight.sum()),classes=NAMES,seed=SEED,neighbors=K,inner_folds=3,
              covariance='separable exponential: exp(-horizontal_distance/Lh)*exp(-vertical_distance/Lv)',
              variogram_fit='training-only depth-regular 1m grid, pooled/classwise binned indicator variograms; soft-L1 fit; inference-grid prior fixes sill; evaluation remains interval-stratified 4m',
              interval_method='fixed observed interval support ordinary kriging, analytic covariance averaging; no optimized target length, no Song regularization',
              versions=dict(numpy=np.__version__,pandas=pd.__version__,scipy=scipy.__version__,pykrige=pykrige.__version__),
              seconds=time.time()-started,source_sha256=current,numerical_checks=qa)
    (OUT/'metadata.json').write_text(json.dumps(meta,ensure_ascii=False,indent=2),encoding='utf-8');print('COMPLETE',time.time()-started,flush=True)


if __name__=='__main__':main()

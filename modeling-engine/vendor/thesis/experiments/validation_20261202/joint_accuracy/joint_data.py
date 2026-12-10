"""Observational supports, fixed folds and geological audit used by all four arms."""
import numpy as np
import pandas as pd
from scipy.spatial import cKDTree
from joint_models import ROOT, REFERENCE

DATA = ROOT/"experiments/models/deliveries/hybrid_five_unit_three_facies_20261123/data"
VAL = ROOT/"experiments/validation_20261118"
RAW = ROOT/"experiments/reports/analysis/raw_stratification_rules_20261113"
FILES = {
    "controls": DATA/"interface_controls.csv", "samples": DATA/"training_samples.csv",
    "mesh": DATA/"mesh_support.npz", "points": VAL/"framework/data/evaluation_points_0p5m.csv",
    "frozen": VAL/"facies/output/cache/fold_assignments.csv",
    "truth": ROOT/"thesis_writing/tables/chapter03/rewrite_20261119/delivery_fold_interface_truth.csv",
    "inventory": RAW/"raw_interval_inventory.csv", "markers": RAW/"coal_marker_occurrences.csv",
    "external": VAL/"external/external_points.csv",
    "official_geometry": REFERENCE/"delivery_validation/interface_predictions.csv.gz",
    "official_facies": REFERENCE/"delivery_validation/facies_predictions.csv.gz",
}
SURFACES = ("z1", "z2", "z9", "z10")


def prepare():
    controls = pd.read_csv(FILES["controls"])
    collars = controls.loc[controls.interface.eq(0), ["hole","x","y","z"]].set_index("hole").sort_index()
    tcols = [name + "_truth" for name in SURFACES]
    truth = pd.read_csv(FILES["truth"])[["hole",*tcols]].drop_duplicates().set_index("hole")
    assert truth.index.is_unique and truth[tcols].count().tolist() == [179,153,179,157]
    measured = truth.z2_truth.dropna()
    controls["measured_soil"] = controls.source_interface.eq(2) & controls.hole.isin(measured.index)
    exact = controls[controls.measured_soil].set_index("hole").z
    np.testing.assert_allclose(exact, measured.loc[exact.index], atol=.001, rtol=0)
    inventory = pd.read_csv(FILES["inventory"]).query("modeling_hole and bottom_depth > top_depth").copy()
    markers = pd.read_csv(FILES["markers"]).query("modeling_hole and in_mixed and marker=='coal_2_2'")
    assert len(markers)==31 and markers.hole.is_unique
    markers=markers.set_index("hole")
    truth["coal22_top"] = collars.z - markers.top_depth
    truth["coal22_bottom"] = collars.z - markers.bottom_depth
    external = pd.read_csv(FILES["external"])[["hole","x","y","if2_contact_z","if2_endpoint_z","if2_status"]]
    assert len(external)==16 and external.if2_contact_z.count()==1
    assert not set(external.hole)&set(collars.index)
    samples = pd.read_csv(FILES["samples"])
    points = pd.read_csv(FILES["points"])
    assert points.hole.nunique()==len(collars)==182 and len(points)==19518
    assert np.isclose(points.weight_m.sum(),9467.64) and np.isclose(samples.weight.sum(),9467.64)
    return controls, collars, truth, inventory, markers, external, samples, points


def assignments(collars, external):
    old = pd.read_csv(FILES["frozen"]).query("partition=='test' and protocol!='edge_block'")
    primary = old[["protocol","fold","hole","block_id"]].copy()
    ordered = collars.reset_index()
    xy = ordered[["x","y"]].to_numpy()
    direction = np.array([np.cos(np.deg2rad(67.)),np.sin(np.deg2rad(67.))])
    origin = xy.mean(axis=0)
    projection = (xy-origin) @ direction
    order = np.argsort(projection,kind="stable")
    strips = np.empty(len(xy),int)
    strips[order] = np.arange(len(xy))*5//len(xy) + 1
    cuts = [(projection[strips==i].max() + projection[strips==i+1].min())/2 for i in range(1,5)]
    new = pd.DataFrame(dict(protocol="strip67",fold=strips,hole=ordered.hole,block_id=["S"+str(i) for i in strips]))
    oldspace=primary.query("protocol=='spatial_block'").merge(ordered,on="hole",validate="one_to_one")
    extxy=external[["x","y"]].to_numpy()
    external_folds=[]
    nearest=cKDTree(xy).query(extxy)[1]
    blocks=oldspace.set_index("block_id").fold.to_dict()
    parts=oldspace.block_id.str.extract(r"E(\d+)_(\d+)").astype(int)
    axes=[]
    for i,axis in enumerate(["x","y"]):
        groups=oldspace.groupby(parts[i])[axis]
        edges=(groups.max().to_numpy()[:-1]+groups.min().to_numpy()[1:])/2
        assert np.array_equal(np.searchsorted(edges,oldspace[axis]),parts[i])
        axes.append(np.searchsorted(edges,external[axis]))
    ext_blocks=["E%d_%d"%v for v in zip(*axes)]
    hole_folds=primary.query("protocol=='borehole'").set_index("hole").fold
    extstrip=np.searchsorted(cuts,(extxy-origin) @ direction)+1
    for name,folds,labels in [
        ("borehole",hole_folds.loc[ordered.hole.iloc[nearest]].to_numpy(),["nearest_main"]*len(external)),
        ("spatial_block",[blocks[k] for k in ext_blocks],ext_blocks),
        ("strip67",extstrip,["S"+str(i) for i in extstrip]),
    ]:
        external_folds.append(pd.DataFrame(dict(protocol=name,fold=folds,hole=external.hole,block_id=labels)))
    primary=pd.concat([primary,new],ignore_index=True).assign(role="main")
    ext=pd.concat(external_folds,ignore_index=True).assign(role="JBS")
    for name,p in primary.groupby("protocol"):
        assert len(p)==p.hole.nunique()==182 and p.fold.nunique()==5
        if name!="borehole":
            assert p.groupby("block_id").fold.nunique().eq(1).all()
    return pd.concat([primary,ext],ignore_index=True)


def soil_bounds(controls, inventory, collars, jbs):
    known = set(controls.loc[controls.measured_soil,"hole"])
    holes=set(controls.hole)-known
    rows=[]
    for h,g in inventory[inventory.hole.isin(holes)].groupby("hole"):
        soil=g[g.old_category.eq("土层类")]
        rock=g[g.old_category.isin(["砂岩类","泥岩类"])]
        z=collars.loc[h,"z"]
        lower=z-rock.top_depth.min() if len(rock) else -np.inf
        upper=z-soil.bottom_depth.max() if len(soil) else np.inf
        if lower>upper+1e-8:
            raise ValueError(f"Contradictory primary soil evidence at {h}: {lower}, {upper}")
        if np.isfinite(lower) or np.isfinite(upper):
            rows.append((h,*collars.loc[h,["x","y"]],lower,upper,"main"))
    for row in jbs.itertuples():
        if row.if2_status=="possible_censored_at_record_end":
            rows.append((row.hole,row.x,row.y,-np.inf,row.if2_endpoint_z,"JBS"))
    return pd.DataFrame(rows,columns=["hole","x","y","lower","upper","source"])


def non_target_support(inventory, truth, markers, collars, points):
    """Disjoint measured segments, in elevation coordinates, for false inclusions."""
    rows=[]
    positive=points.drop_duplicates(["hole","segment_uid"]).groupby("hole")
    for h,g in inventory.groupby("hole"):
        collar=collars.loc[h,"z"]
        roof=truth.loc[h,"z9_truth"]
        intervals=[]
        superficial = True
        for row in g.sort_values("record").itertuples():
            lo,hi=collar-row.bottom_depth,collar-row.top_depth
            superficial = superficial and row.old_category in ("土层类","风积砂类")
            if superficial:
                intervals.append((lo,hi,"cover"))
            elif h in markers.index and row.record==markers.loc[h,"record"]:
                intervals.append((lo,hi,"coal22"))
            elif np.isfinite(roof) and lo<roof-1e-8:
                intervals.append((lo,min(hi,roof),"below_roof"))
        intervals.sort()
        pos=positive.get_group(h)
        p_lo=collar-pos.segment_bottom_depth.to_numpy()
        p_hi=collar-pos.segment_top_depth.to_numpy()
        end=-np.inf
        for lo,hi,kind in intervals:
            assert lo>=end-1e-7 and hi>lo
            assert np.max(np.minimum(hi,p_hi)-np.maximum(lo,p_lo))<1e-7, (h,kind)
            rows.append((h,lo,hi,kind))
            end=hi
    return pd.DataFrame(rows,columns=["hole","lo","hi","kind"])


def coal_audit(inventory, truth, markers, collars):
    rows=[]
    for h,g in inventory.groupby("hole"):
        roof=truth.loc[h,"z9_truth"]
        soil=truth.loc[h,"z2_truth"]
        collar_z=collars.loc[h,"z"]
        span=soil-roof
        complete=False
        logged_coal=False
        if np.isfinite(span) and span>0:
            lengths=np.minimum(g.bottom_depth,collar_z-roof)-np.maximum(g.top_depth,collar_z-soil)
            sampled=g[lengths>1e-8]
            complete=bool(abs(lengths.clip(lower=0).sum()-span)<1e-6)
            logged_coal=bool(sampled.raw_name.str.contains("煤|无号",regex=True).any())
        above=g[collars.loc[h,"z"]-g.top_depth>roof+1e-8] if np.isfinite(roof) else g.iloc[:0]
        reported=g.raw_name.str.contains(r"(?:未见|缺失|尖灭|无煤).*(?:2[-－]2)|(?:2[-－]2).*(?:未见|缺失|尖灭|无煤)",regex=True).any()
        rows.append(dict(hole=h,source=g.source.iloc[0],named_present=h in markers.index,
                         explicit_absence_wording=bool(reported),measured_main_roof=np.isfinite(roof),
                         continuous_measured_mixed_interval=complete,
                         complete_interval_without_coal_entry=complete and not logged_coal,
                         unnamed_coal_above=int(above.raw_name.isin(["煤","煤线","无号1","无号2"]).sum()),
                         status="present" if h in markers.index else ("needs_review" if reported else "unlabelled")))
    return pd.DataFrame(rows)


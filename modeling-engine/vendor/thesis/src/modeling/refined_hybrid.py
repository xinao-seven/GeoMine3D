"""Contact-anchored explicit packages and five-facies fields (visual prototype).

Depths/elevations are metres. A package is identified by adjacency to an anchor,
not by counting repeated sandstone/mudstone cycles. Missing marker observations
are kept separate from observed zero-thickness facies packages.
"""
from __future__ import annotations

from dataclasses import dataclass
import hashlib
import json
from pathlib import Path

import numpy as np
import pandas as pd
import pyvista as pv
from scipy.spatial import cKDTree


@dataclass(frozen=True)
class Unit:
    code: str
    name: str
    kind: str
    color: str


UNITS = [
    Unit("L01", "风积砂层", "explicit", "#ead4aa"),
    Unit("L02", "土层", "explicit", "#ad7954"),
    Unit("L03", "基岩顶部砂岩组", "explicit", "#d9a449"),
    Unit("L04", "上部混合域", "mixed", "#b8b3a3"),
    Unit("L05", "局部煤2-2", "explicit", "#68516e"),
    Unit("L06", "中部混合域", "mixed", "#99a8ac"),
    Unit("L07", "煤3-1顶板砂岩组", "explicit", "#efc879"),
    Unit("L08", "煤3-1顶板粉砂岩", "explicit", "#59a8a0"),
    Unit("L09", "煤3-1顶板泥岩", "explicit", "#4a6f9c"),
    Unit("L10", "煤3-1", "explicit", "#30343b"),
    Unit("L11", "煤3-1底板泥岩", "explicit", "#617da2"),
    Unit("L12", "煤3-1底板粉砂岩", "explicit", "#79b8a9"),
    Unit("L13", "煤3-1底板砂岩组", "explicit", "#dcb76f"),
    Unit("L14", "下部混合域", "mixed", "#8492a1"),
]
FACIES = [
    Unit("F01", "粗砂岩", "implicit", "#cf8836"),
    Unit("F02", "中砂岩", "implicit", "#e8b85a"),
    Unit("F03", "细砂岩", "implicit", "#f4dc97"),
    Unit("F04", "粉砂岩", "implicit", "#4fa99a"),
    Unit("F05", "泥岩", "implicit", "#536fa4"),
]
MIXED = [i for i, unit in enumerate(UNITS) if unit.kind == "mixed"]
SAND = {"coarse_sandstone", "medium_sandstone", "fine_sandstone", "unspecified_sand"}
MUD = {"mudstone", "muddy_siltstone"}
FACIES_MAP = {"coarse_sandstone": 0, "medium_sandstone": 1,
              "fine_sandstone": 2, "siltstone": 3, "mudstone": 4,
              "muddy_siltstone": 4}


def dump(path: Path, obj) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(obj, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")


def load_inputs(root: Path):
    audit = root / "experiments/reports/analysis/raw_stratification_rules_20261113"
    provenance = json.loads((audit / "metadata.json").read_text(encoding="utf-8"))
    for relative, expected in provenance["source_sha256"].items():
        path = root / relative.replace("\\", "/")
        if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
            raise ValueError(f"Source changed since raw inventory audit: {relative}")
    raw = pd.read_csv(audit / "raw_interval_inventory.csv")
    raw.hole = raw.hole.str.upper()
    raw = raw[raw.modeling_hole].copy()
    old = pd.read_csv(root / "data/project_data/merge/intervals_hybrid5.csv")
    old.borehole_id = old.borehole_id.str.upper()
    collars = pd.read_csv(root / "data/project_data/location/钻孔位置.csv",
                          usecols=["borehole_id", "x", "y", "z"])
    collars.borehole_id = collars.borehole_id.str.upper()
    collars = collars.drop_duplicates("borehole_id").set_index("borehole_id").loc[sorted(old.borehole_id.unique())]
    markers = pd.read_csv(audit / "coal_marker_occurrences.csv")
    markers.hole = markers.hole.str.upper()
    return raw, old, collars, markers, provenance


def clipped_records(records, lo: float, hi: float):
    result = []
    for record in records:
        a, b = max(lo, float(record["top_depth"])), min(hi, float(record["bottom_depth"]))
        if b > a + 1e-8:
            result.append({**record, "top_depth": a, "bottom_depth": b})
    return sorted(result, key=lambda r: r.get("record", r["top_depth"]))


def adjacent_run(records, position, categories, direction):
    """Consume a contiguous facies run next to the specified contact."""
    seq = records if direction > 0 else reversed(records)
    current = float(position)
    for rec in seq:
        a, b = float(rec["top_depth"]), float(rec["bottom_depth"])
        if direction > 0 and b <= current + 1e-7:
            continue
        if direction < 0 and a >= current - 1e-7:
            continue
        contact = a if direction > 0 else b
        if abs(contact - current) > .061 or rec["detailed_category"] not in categories:
            break
        current = b if direction > 0 else a
    return current


def extract_column(records, sand_bottom, soil_bottom, coal_top, coal_bottom, bottom,
                   marker=None, marker_offset=31.225):
    """Return 15 contacts, per-contact observation masks, and extraction flags."""
    upper = clipped_records(records, soil_bottom, coal_top)
    lower = clipped_records(records, coal_bottom, bottom)
    mud_top = adjacent_run(upper, coal_top, MUD, -1)
    silt_top = adjacent_run(upper, mud_top, {"siltstone"}, -1)
    roof_top = adjacent_run(upper, silt_top, SAND, -1)
    cap_candidate = adjacent_run(upper, soil_bottom, SAND, 1)
    cap_bottom = min(cap_candidate, roof_top)
    floor_mud = adjacent_run(lower, coal_bottom, MUD, 1)
    floor_silt = adjacent_run(lower, floor_mud, {"siltstone"}, 1)
    floor_sand = adjacent_run(lower, floor_silt, SAND, 1)
    flags = []
    if cap_candidate > roof_top + 1e-7:
        flags.append("shared_continuous_sand_body_assigned_to_roof")
    observed = np.ones(len(UNITS) + 1, dtype=bool)
    if marker is not None:
        mt, mb = map(float, marker)
        if not (cap_bottom - .061 <= mt <= mb <= roof_top + .061):
            raise ValueError("Observed coal2-2 overlaps an extracted contact package")
        mt, mb = max(mt, cap_bottom), min(mb, roof_top)
        state = "observed"
    else:
        # Only a virtual compartment separator. These two values are NOT controls.
        mt = mb = float(np.clip(coal_top - marker_offset, cap_bottom, roof_top))
        observed[4:6] = False
        state = "unobserved_virtual_separator"
        flags.append("coal22_unobserved_not_absent")
    contacts = np.array([0., sand_bottom, soil_bottom, cap_bottom, mt, mb,
                         roof_top, silt_top, mud_top, coal_top, coal_bottom,
                         floor_mud, floor_silt, floor_sand, bottom])
    if np.diff(contacts).min() < -1e-7:
        raise ValueError(f"Invalid extracted column: {contacts.tolist()}")
    return contacts, observed, state, flags


def build_columns(raw, old, collars, markers):
    piv = old.pivot(index="borehole_id", columns="layer_name", values=["top_depth", "bottom_depth"])
    marker22 = markers[markers.marker.eq("coal_2_2") & markers.modeling_hole]
    offset = float((marker22.above_coal_m + marker22.thickness / 2).median())
    rows, contacts, masks, flags = [], [], [], []
    for hole in collars.index:
        g = raw[raw.hole.eq(hole)].sort_values("record")
        p = piv.loc[hole]
        main = markers[markers.hole.eq(hole) & markers.marker.eq("coal_3_1")]
        if len(main) != 1:
            raise ValueError(f"Main coal marker not unique: {hole}")
        coal_top, coal_bottom = main.iloc[0][["top_depth", "bottom_depth"]].to_numpy(float)
        # Stop at the actual exposed log. In two legacy columns, a synthetic
        # 3 m coal thickness had also extended the downstream truncation depth.
        bottom = min(float(p["bottom_depth", "下伏混合层"]), float(g.bottom_depth.max()))
        bottom = max(bottom, coal_bottom)
        marker = marker22[marker22.hole.eq(hole)]
        if len(marker) > 1:
            raise ValueError(f"Ambiguous named marker: {hole}")
        marker_pair = None if marker.empty else marker.iloc[0][["top_depth", "bottom_depth"]].to_numpy(float)
        c, observed, state, notes = extract_column(
            g.to_dict("records"), p["bottom_depth", "风积砂层"], p["bottom_depth", "土层"],
            coal_top, coal_bottom, bottom, marker_pair, offset)
        main_measured = coal_bottom - coal_top > 1e-7
        lower_exposed = bool(((abs(g.top_depth - coal_bottom) <= .061) &
                              (g.bottom_depth > coal_bottom + .061)).any())
        if not lower_exposed:
            observed[11:14] = False
            notes.append("floor_unexposed_truncated")
        contacts.append(c)
        masks.append(observed)
        flags.append(dict(hole=hole, coal22_state=state, main_coal_measured=main_measured,
                          notes=";".join(notes)))
        for i, unit in enumerate(UNITS):
            status = "observed" if c[i+1]-c[i] > 1e-8 else "rule_zero"
            if i == 4 and state != "observed":
                status = "unrecorded"
            elif i == 9 and not main_measured:
                status = "observed_zero"
            elif i in (3, 5) and state != "observed":
                status = "virtual_partition"
            elif i in (10, 11, 12, 13) and not lower_exposed:
                status = "truncated"
            elif i == 2 and "shared_continuous_sand_body_assigned_to_roof" in notes:
                status = "rule_collapsed"
            evidence = g[(g.bottom_depth > c[i]+1e-8) & (g.top_depth < c[i+1]-1e-8)]
            reason = "shared_continuous_sand_body_assigned_to_roof" if status == "rule_collapsed" else ""
            rows.append(dict(borehole_id=hole, layer_code=unit.code, layer_name=unit.name,
                             kind=unit.kind, top_depth=c[i], bottom_depth=c[i+1],
                             thickness_m=c[i+1]-c[i], top_observed=bool(observed[i]),
                             bottom_observed=bool(observed[i+1]), coal22_state=state,
                             support_status=status, evidence_record_ids=";".join(map(str, evidence.record)),
                             column_flags=";".join(notes), collapse_reason=reason))
    return pd.DataFrame(rows), np.asarray(contacts).T, np.asarray(masks).T, pd.DataFrame(flags), offset


def project_surfaces(raw, std, pinchout=.15, fixed_indices=()):
    """Weighted isotonic projection, optionally preserving outer anchor surfaces.

    Pinchout removes a thin layer by lowering its top to its bottom, processing
    bottom-up. This cannot reintroduce a crossing in the next layer below.
    """
    from scipy.optimize import isotonic_regression
    projected = np.empty_like(raw)
    anchors = sorted(set([0, len(raw)-1, *fixed_indices]))
    bounds = raw[anchors].copy()
    if fixed_indices:
        # An extrapolated outer truncation can cross a fixed coal contact.
        # Preserve the coal and collapse the unexposed outer interval instead.
        bounds[0] = np.maximum(bounds[0], bounds[1])
        bounds[-1] = np.minimum(bounds[-1], bounds[-2])
    if (np.diff(bounds, axis=0) > 1e-8).any():
        raise ValueError("Fixed anchor surfaces cross each other")
    for node in range(raw.shape[1]):
        for segment, (a, b) in enumerate(zip(anchors[:-1], anchors[1:])):
            # All fixed boundaries already ordered; interior projection bounded
            # by them is the exact bounded isotonic solution.
            v = isotonic_regression(raw[a+1:b, node],
                    weights=1 / np.maximum(std[a+1:b, node], .25)**2,
                    increasing=False).x if b > a+1 else np.array([])
            top, bottom = bounds[segment, node], bounds[segment+1, node]
            projected[a, node], projected[b, node] = top, bottom
            projected[a+1:b, node] = np.clip(v, bottom, top)
    corrected = projected.copy()
    for a, b in zip(anchors[:-1], anchors[1:]):
        for i in range(b-1, a, -1):
            thin = corrected[i] - corrected[i+1] < pinchout
            corrected[i, thin] = corrected[i+1, thin]
    if np.diff(corrected, axis=0).max() > 1e-8:
        raise ValueError("Projection left a crossing")
    return projected, corrected


def grain_class(rec, records):
    category = rec["detailed_category"]
    if category in FACIES_MAP:
        return FACIES_MAP[category], "observed_taxonomy"
    if category == "unspecified_sand":
        candidates = [r for r in records if r["detailed_category"] in FACIES_MAP
                      and FACIES_MAP[r["detailed_category"]] < 3]
        if candidates:
            mid = (rec["top_depth"] + rec["bottom_depth"]) / 2
            nearest = min(candidates, key=lambda r: abs((r["top_depth"] + r["bottom_depth"]) / 2-mid))
            return FACIES_MAP[nearest["detailed_category"]], "unspecified_grain_nearest_same_hole"
    return -1, "excluded_coal_or_unknown"


def training_samples(raw, columns, collars, step=1.5):
    samples, audit = [], []
    for hole in collars.index:
        records = raw[raw.hole.eq(hole)].sort_values("record").to_dict("records")
        packages = columns[columns.borehole_id.eq(hole)]
        combined_top = float(packages[packages.layer_code.eq("L03")].bottom_depth.iloc[0])
        combined_bottom = float(packages[packages.layer_code.eq("L07")].top_depth.iloc[0])
        for region in MIXED:
            p = packages[packages.layer_code.eq(UNITS[region].code)].iloc[0]
            lo, hi = p.top_depth, p.bottom_depth
            if hi-lo <= 1e-8:
                continue
            compartment_records = clipped_records(records, lo, hi)
            for rec in compartment_records:
                cls, state = grain_class(rec, compartment_records)
                a, b = rec["top_depth"], rec["bottom_depth"]
                audit.append(dict(hole=hole, region=region, raw_name=rec["raw_name"],
                                  top_depth=a, bottom_depth=b, facies=cls, state=state,
                                  weight_m=b-a))
                if cls < 0:
                    continue
                n = max(1, int(np.ceil((b-a) / step)))
                for depth in a + (np.arange(n)+.5)*(b-a)/n:
                    samples.append(dict(hole=hole, region=region, x=collars.loc[hole, "x"],
                                        y=collars.loc[hole, "y"], z=collars.loc[hole, "z"]-depth,
                                        u=(depth-lo)/(hi-lo),
                                        u_shared=((depth-combined_top)/max(combined_bottom-combined_top, 1e-8)
                                                  if region in (3, 5) else np.nan),
                                        facies=cls, weight=(b-a)/n))
    return pd.DataFrame(samples), pd.DataFrame(audit)


class FaciesField:
    """Length-weighted Gaussian indicator scores, conditioned per compartment."""
    def __init__(self, samples, horizontal_scale=850., relative_scale=.10, alpha=.5, n_classes=5):
        if samples.empty:
            raise ValueError("No facies samples in compartment")
        self.n_classes = int(n_classes)
        if self.n_classes < 2:
            raise ValueError("At least two facies are required")
        self.center = samples[["x", "y"]].mean().to_numpy()
        self.scale = np.array([horizontal_scale, horizontal_scale, relative_scale])
        self.features = np.c_[samples[["x", "y"]].to_numpy()-self.center, samples.u] / self.scale
        self.tree = cKDTree(self.features)
        self.labels = samples.facies.to_numpy(int)
        if ((self.labels < 0) | (self.labels >= self.n_classes)).any():
            raise ValueError("Training facies label outside configured classes")
        self.weights = samples.weight.to_numpy(float)
        counts = np.bincount(self.labels, weights=self.weights, minlength=self.n_classes)
        self.prior = counts / counts.sum()
        self.alpha = alpha

    def scores(self, xy, u, batch=8192):
        query = np.c_[np.asarray(xy)-self.center, u] / self.scale
        out = np.zeros((len(query), self.n_classes))
        for start in range(0, len(query), batch):
            q = query[start:start+batch]
            dist, idx = self.tree.query(q, k=min(96, len(self.labels)))
            if dist.ndim == 1:
                dist, idx = dist[:, None], idx[:, None]
            w = np.exp(-.5*dist**2) * self.weights[idx]
            for c in range(self.n_classes):
                out[start:start+len(q), c] = (w*(self.labels[idx] == c)).sum(axis=1)
        missing = out.sum(axis=1) < 1e-14
        out[missing] = self.prior
        out /= np.maximum(out.sum(axis=1, keepdims=True), 1e-14)
        # Never fabricate a class absent from a compartment's training data.
        out /= np.maximum(self.prior, 1e-8)**self.alpha
        return out


# Historical builders retain their five-class default and import name.
FiveFaciesField = FaciesField


def compartment_tets(xy, top, bottom, tri, slices):
    """Shared-node prisms, split using globally consistent vertical diagonals."""
    n = len(xy)
    u = np.linspace(0, 1, slices+1)
    z = top[None, :]*(1-u[:, None]) + bottom[None, :]*u[:, None]
    points = np.c_[np.tile(xy, (slices+1, 1)), z.ravel()]
    t = np.sort(tri, axis=1)
    upper = (t[None, :, :] + np.arange(slices)[:, None, None]*n).reshape(-1, 3)
    lower = upper+n
    tet = np.stack([np.c_[upper[:, 0], upper[:, 1], upper[:, 2], lower[:, 0]],
                    np.c_[upper[:, 1], upper[:, 2], lower[:, 0], lower[:, 1]],
                    np.c_[upper[:, 2], lower[:, 0], lower[:, 1], lower[:, 2]]], axis=1).reshape(-1, 4)
    p = points[tet]
    vol = np.einsum("ij,ij->i", p[:, 1]-p[:, 0], np.cross(p[:, 2]-p[:, 0], p[:, 3]-p[:, 0])) / 6
    negative = vol < 0
    tet[negative, 1], tet[negative, 2] = tet[negative, 2].copy(), tet[negative, 1].copy()
    tet = tet[np.abs(vol) > 1e-9]
    grid = pv.UnstructuredGrid(np.c_[np.full(len(tet), 4), tet].ravel(),
                               np.full(len(tet), pv.CellType.TETRA, dtype=np.uint8), points)
    return grid, np.repeat(u, n)


def partition_facies(grid, scores):
    """Continuous PL competition. Sequential splitting gives disjoint interiors.

    Removing a winning region leaves a union of convex pieces. The next class
    competes on those pieces; exact ties are therefore assigned only once.
    """
    scores = np.asarray(scores)
    if scores.ndim != 2 or scores.shape[0] != grid.n_points or scores.shape[1] < 2:
        raise ValueError("Scores must have one row per point and at least two classes")
    n_classes = scores.shape[1]
    for c in range(n_classes):
        grid.point_data[f"score_{c}"] = scores[:, c]
    remaining = grid
    result = {}
    for c in range(n_classes-1):
        won = remaining
        residual = []
        for j in range(c+1, n_classes):
            if not won.n_cells:
                break
            delta = won.point_data[f"score_{c}"] - won.point_data[f"score_{j}"]
            # Exact constant ties should belong to c, not duplicate a full cell.
            if delta.min() >= -1e-14:
                continue
            if delta.max() < 0:
                residual.append(won)
                won = pv.UnstructuredGrid()
                break
            won.point_data["margin"] = delta
            positive, negative = won.clip_scalar(scalars="margin", value=0., invert=False, both=True)
            if negative.n_cells:
                residual.append(negative)
            won = positive
        result[c] = won
        remaining = pv.merge(residual, merge_points=True) if residual else pv.UnstructuredGrid()
    result[n_classes-1] = remaining
    return result


def volume(grid):
    if not grid.n_cells:
        return 0.
    return float(grid.compute_cell_sizes(length=False, area=False).cell_data["Volume"].sum())


def orient_volume_cells(grid):
    """Normalize legacy GTP connectivity to positive VTK signed cell volumes."""
    sizes = grid.compute_cell_sizes(length=False, area=False).cell_data["Volume"]
    if (abs(sizes) < 1e-10).any():
        grid = grid.extract_cells(np.flatnonzero(abs(sizes) >= 1e-10))
        sizes = grid.compute_cell_sizes(length=False, area=False).cell_data["Volume"]
    cells = grid.cells.copy()
    # Public cell connectivity offsets count point ids, excluding size prefixes.
    starts = np.r_[0, np.cumsum(np.diff(grid.offset)+1)][:-1]
    flips = {int(pv.CellType.WEDGE): [1, 0, 2, 4, 3, 5],
             int(pv.CellType.TETRA): [0, 2, 1, 3],
             int(pv.CellType.PYRAMID): [0, 3, 2, 1, 4],
             int(pv.CellType.HEXAHEDRON): [0, 3, 2, 1, 4, 7, 6, 5],
             int(pv.CellType.VOXEL): [1, 0, 3, 2, 5, 4, 7, 6]}
    for i in np.flatnonzero(sizes < 0):
        start = starts[i]
        count = cells[start]
        cells[start+1:start+1+count] = cells[start+1:start+1+count][flips[int(grid.celltypes[i])]]
    result = pv.UnstructuredGrid(cells, grid.celltypes.copy(), grid.points.copy())
    for key, values in grid.cell_data.items():
        result.cell_data[key] = values.copy()
    for key, values in grid.point_data.items():
        result.point_data[key] = values.copy()
    fixed = result.compute_cell_sizes(length=False, area=False).cell_data["Volume"]
    if (fixed <= 0).any() or not np.allclose(fixed, abs(sizes), rtol=1e-7, atol=1e-4):
        raise ValueError(f"Could not orient volume cells: nonpositive={(fixed <= 0).sum()}, "
                         f"maximum volume discrepancy={abs(fixed-abs(sizes)).max()}")
    return result


def surface_mesh(grid):
    return grid.extract_surface().triangulate().clean(tolerance=1e-7, absolute=True)

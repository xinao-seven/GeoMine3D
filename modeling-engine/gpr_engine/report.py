"""产物清单、外部修正标注、显示倍率改写与结果摘要。"""
from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .config import EngineError, Params

ENGINE_VERSION = "0.1.0"
CONTRACT_VERSION = "modeling-engine/v1"
DEFAULT_DISPLAY_SCALE = 20.0

# 冻结资产在论文仓库中的规范来源路径；用于把暂存目录的键还原成论文 manifest 的写法，
# 从而让冻结口径的 data/manifest.json 与论文产物逐字节一致。
CANONICAL_SOURCE_KEYS = {
    "inputs/mesh_support.npz": "experiments/models/deliveries/hybrid_five_unit_three_facies_20261123/data/mesh_support.npz",
    "inputs/training_samples.csv": "experiments/models/deliveries/hybrid_five_unit_three_facies_20261123/data/training_samples.csv",
    "inputs/interface_controls.csv": "experiments/models/deliveries/hybrid_five_unit_three_facies_20261123/data/interface_controls.csv",
    "support/terrain_support.csv": "experiments/validation_20261203/engineering_anchors/results/terrain_support.csv",
    "support/road_support.csv": "experiments/validation_20261203/engineering_anchors/results/road_support.csv",
}


def sha256(path: Path) -> str:
    return hashlib.file_digest(path.open("rb"), "sha256").hexdigest()


def _read_json(path: Path) -> dict[str, Any]:
    return json.loads(path.read_text(encoding="utf-8"))


def _dump_like_pipeline(path: Path, data: dict[str, Any]) -> None:
    """与论文 ``dump`` 完全一致的序列化（无尾随换行）。"""
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False), encoding="utf-8")


def _write_json(path: Path, data: dict[str, Any]) -> None:
    path.write_text(
        json.dumps(data, ensure_ascii=False, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )


def hash_tree(root: Path, *, exclude: set[str] | None = None) -> dict[str, str]:
    exclude = exclude or set()
    hashes: dict[str, str] = {}
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        rel = path.relative_to(root).as_posix()
        if rel in exclude or rel.startswith(".engine_work/"):
            continue
        hashes[rel] = sha256(path)
    return hashes


def _rescale_z20(folder: Path, factor: float) -> list[str]:
    """把 z20 目录里的 GLB 从 20 倍改成 factor 倍。"""
    import trimesh

    ratio = factor / DEFAULT_DISPLAY_SCALE
    touched: list[str] = []
    z20 = folder / "z20"
    if not z20.is_dir():
        return touched
    for path in sorted(z20.glob("*.glb")):
        scene = trimesh.load(path, force="scene")
        scene.apply_scale([1.0, 1.0, ratio])
        scene.export(path)
        touched.append(path.relative_to(folder).as_posix())
    return touched


def canonicalize_source_keys(path: Path, *, eligible: bool) -> None:
    """把引擎暂存路径还原为论文仓库路径，保持其它字段与格式不变。"""
    if not eligible or not path.is_file():
        return
    data = _read_json(path)
    sources = data.get("source_sha256")
    if not isinstance(sources, dict):
        return
    if not all(key in CANONICAL_SOURCE_KEYS for key in sources):
        return
    data["source_sha256"] = {CANONICAL_SOURCE_KEYS[key]: value for key, value in sources.items()}
    _dump_like_pipeline(path, data)


def _correction_block(params: Params, gate: dict[str, Any]) -> dict[str, Any]:
    # gate["requested"] 是 "on"/"off" 字符串（GateDecision.as_dict），不能直接当布尔；
    # 结构化 note 必须跟随本次实际生效的参数，否则 externalCorrections=off 会误写“已启用”。
    requested = gate.get("requested")
    requested_on = requested is True or str(requested).lower() == "on"
    enabled = bool(params.external_corrections) and not gate.get("degraded")
    if gate.get("degraded"):
        note = f"因近孔残差超阈值降级（{gate.get('residualMedianM'):.3f} m > {gate.get('thresholdM'):g} m），未启用外部修正"
    elif not enabled:
        note = "未启用外部修正"
    else:
        note = "外部修正已启用"
    return {
        "requested": "on" if requested_on else "off",
        "enabled": enabled,
        "degraded": bool(gate.get("degraded", False)),
        "terrain": enabled,
        "road": enabled,
        "residualMedianM": gate.get("residualMedianM"),
        "thresholdM": gate.get("thresholdM"),
        "note": note,
    }


def _annotate_catalog(
    path: Path,
    params: Params,
    gate: dict[str, Any],
    profile: bool,
    deviations: list[str],
) -> None:
    catalog = _read_json(path)
    notes = list(catalog.get("notes") or [])
    catalog["thesisProfile"] = profile
    catalog["thesisProfileDeviations"] = deviations
    catalog["external_correction"] = _correction_block(params, gate)
    if not params.external_corrections:
        if gate.get("degraded"):
            note = "未启用外部修正：因近孔残差超阈值自动降级（钻孔插值 + 煤 2-2 锥形收敛 + 保序口径）。"
        else:
            note = "未启用外部修正：本次为钻孔插值 + 煤 2-2 锥形收敛 + 保序口径。"
        if note not in notes:
            notes.append(note)
    else:
        note = "外部修正已启用（地形更新地表/风积砂层底，巷道修正煤 3-1 顶底）。"
        if note not in notes:
            notes.append(note)
    if params.display_scale != DEFAULT_DISPLAY_SCALE:
        origin = catalog.setdefault("origin_restore", {})
        origin.setdefault("display_recommendation", {})["z_scale"] = params.display_scale
        znote = f"显示倍率按任务参数设为 {params.display_scale:g} 倍（z20 副本已同步缩放）。"
        if znote not in notes:
            notes.append(znote)
    catalog["notes"] = notes
    _write_json(path, catalog)


def _annotate_product_manifest(
    path: Path,
    params: Params,
    mesh_info: dict[str, Any],
    gate: dict[str, Any],
    profile: bool,
    deviations: list[str],
) -> None:
    manifest = _read_json(path)
    manifest["mesh_spacing_m"] = mesh_info.get("spacing_m", manifest.get("mesh_spacing_m"))
    manifest["engine_parameters"] = params.as_dict()
    manifest["external_correction"] = _correction_block(params, gate)
    manifest["thesisProfile"] = profile
    manifest["thesisProfileDeviations"] = deviations
    _dump_like_pipeline(path, manifest)


def postprocess(
    out_dir: Path,
    params: Params,
    mesh_info: dict[str, Any],
    *,
    frozen_sources: bool,
    gate: dict[str, Any],
    profile: bool,
    deviations: list[str],
) -> None:
    """写 thesisProfile / 外部修正标注 / 显示倍率；默认口径的算法产物保持不变。"""
    manifest = out_dir / "data/manifest.json"
    if frozen_sources:
        # 把暂存路径还原成论文仓库路径，便于与冻结 manifest 对照。
        canonicalize_source_keys(manifest, eligible=True)

    for mode in ("explicit", "hybrid"):
        folder = out_dir / mode
        catalog = folder / "catalog.json"
        if not catalog.is_file():
            raise EngineError("OUTPUT_CONTRACT", f"产物缺少 {mode}/catalog.json", 5)
        if params.display_scale != DEFAULT_DISPLAY_SCALE:
            _rescale_z20(folder, params.display_scale)
        _annotate_catalog(catalog, params, gate, profile, deviations)
    if manifest.is_file():
        _annotate_product_manifest(manifest, params, mesh_info, gate, profile, deviations)


def validate_output(out_dir: Path) -> dict[str, Any]:
    """产物契约自查：Java 导入前的必要条件。"""
    summary: dict[str, Any] = {}
    for mode, expected in (("explicit", 6), ("hybrid", 8)):
        folder = out_dir / mode
        catalog_path = folder / "catalog.json"
        if not catalog_path.is_file():
            raise EngineError("OUTPUT_CONTRACT", f"产物缺少 {mode}/catalog.json", 5)
        catalog = _read_json(catalog_path)
        schema = str(catalog.get("schema_version", ""))
        if not schema.split(".")[0].isdigit():
            raise EngineError("OUTPUT_CONTRACT", f"{mode}/catalog.json schema_version 非数字: {schema}", 5)
        layers = catalog.get("layers") or []
        if len(layers) < expected:
            raise EngineError("OUTPUT_CONTRACT", f"{mode} 层数 {len(layers)} 少于预期 {expected}", 5)
        for layer in layers:
            path = layer.get("glb", {}).get("path")
            if path and not (folder / path).is_file():
                raise EngineError("OUTPUT_CONTRACT", f"{mode} 缺少 GLB: {path}", 5)
        if "thesisProfile" not in catalog:
            raise EngineError("OUTPUT_CONTRACT", f"{mode}/catalog.json 缺少 thesisProfile", 5)
        summary[mode] = {
            "layers": len(layers),
            "schema_version": schema,
            "variant": catalog.get("variant"),
            "origin_restore": catalog.get("origin_restore"),
            "thesisProfile": catalog.get("thesisProfile"),
        }
    required = [
        "data/mesh_support.npz",
        "data/surfaces.npz",
        "data/training_samples.csv",
        "data/interface_controls.csv",
        "data/manifest.json",
        "verification/checks.json",
    ]
    missing = [name for name in required if not (out_dir / name).is_file()]
    if missing:
        raise EngineError("OUTPUT_CONTRACT", f"产物缺少: {missing}", 5)
    product = _read_json(out_dir / "data/manifest.json")
    if "thesisProfile" not in product:
        raise EngineError("OUTPUT_CONTRACT", "data/manifest.json 缺少 thesisProfile", 5)
    return summary


def write_engine_manifest(
    out_dir: Path,
    *,
    params: Params,
    requested_params: Params,
    bundle_stats: dict[str, Any],
    input_hashes: dict[str, str | None],
    mesh_info: dict[str, Any],
    support_info: dict[str, Any],
    support_checks: dict[str, Any],
    gate: dict[str, Any],
    thesis_profile: bool,
    deviations: list[str],
    diagnostics: list[dict],
    environment: dict[str, Any],
    provenance: dict[str, Any],
    duration_s: float,
    thesis_root: Path,
    output_summary: dict[str, Any],
) -> dict[str, Any]:
    engine_dir = out_dir / "engine"
    engine_dir.mkdir(exist_ok=True)
    outputs = hash_tree(out_dir, exclude={"engine/manifest.json", "engine/result.json"})
    manifest = {
        "contractVersion": CONTRACT_VERSION,
        "engineVersion": ENGINE_VERSION,
        "createdAt": datetime.now(UTC).isoformat(timespec="seconds"),
        "durationSeconds": round(duration_s, 2),
        "parameters": params.as_dict(),
        "requestedParameters": requested_params.as_dict(),
        "caliber": params.caliber,
        "thesisProfile": thesis_profile,
        "thesisProfileDeviations": deviations,
        "externalCorrection": {
            **_correction_block(params, gate),
            "state": "on" if params.external_corrections else "off",
            "checked": str(gate.get("requested", "off")).lower() == "on",
            "support": support_info,
            "checks": support_checks,
        },
        "diagnostics": diagnostics,
        "environment": environment,
        "mesh": mesh_info,
        "inputs": {
            "controlsSource": bundle_stats.get("controls_source"),
            "samplesSource": bundle_stats.get("samples_source"),
            "stats": bundle_stats,
            "sha256": input_hashes,
        },
        "provenance": provenance,
        "pipeline": {
            "entry": "experiments/scripts/chapter04/build_gpr_engineering_delivery_20261204.py",
            "thesisRoot": str(thesis_root),
            "module": "vendored" if provenance.get("vendored") else "external",
        },
        "package": output_summary,
        "outputs": outputs,
        "outputFileCount": len(outputs),
    }
    _write_json(engine_dir / "manifest.json", manifest)
    return manifest


def write_result_json(path: Path, manifest: dict[str, Any], out_dir: Path) -> None:
    result = {
        "ok": True,
        "contractVersion": CONTRACT_VERSION,
        "engineVersion": ENGINE_VERSION,
        "outDir": str(out_dir),
        "manifest": str(out_dir / "engine/manifest.json"),
        "parameters": manifest["parameters"],
        "requestedParameters": manifest["requestedParameters"],
        "externalCorrection": manifest["externalCorrection"]["state"],
        "externalCorrectionGate": {
            key: manifest["externalCorrection"][key]
            for key in ("requested", "enabled", "degraded", "residualMedianM", "thresholdM", "note")
        },
        "thesisProfile": manifest["thesisProfile"],
        "thesisProfileDeviations": manifest["thesisProfileDeviations"],
        "diagnostics": manifest["diagnostics"],
        "mesh": manifest["mesh"],
        "durationSeconds": manifest["durationSeconds"],
        "outputFileCount": manifest["outputFileCount"],
        "package": {
            "explicit": str(out_dir / "explicit"),
            "hybrid": str(out_dir / "hybrid"),
        },
        "catalog": {
            "explicit": str(out_dir / "explicit/catalog.json"),
            "hybrid": str(out_dir / "hybrid/catalog.json"),
        },
    }
    _write_json(path, result)


def load_provenance(thesis_root: Path) -> dict[str, Any]:
    """读取 vendor/provenance.json；外部 thesis 则现场计算入口摘要。"""
    candidate = thesis_root.parent / "provenance.json"
    if candidate.is_file():
        data = _read_json(candidate)
        return {
            "commit": data.get("commit"),
            "entry": data.get("entry"),
            "vendored": True,
            "files": len(data.get("files") or {}),
            "provenanceFile": str(candidate),
            "worktreeCleanForClosure": data.get("worktree_clean_for_closure"),
        }
    entry = thesis_root / "experiments/scripts/chapter04/build_gpr_engineering_delivery_20261204.py"
    return {
        "commit": None,
        "entry": str(entry),
        "vendored": False,
        "entrySha256": sha256(entry) if entry.is_file() else None,
    }

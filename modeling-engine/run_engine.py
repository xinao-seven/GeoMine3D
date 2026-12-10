"""建模引擎容器入口：任务目录 + params.json + 冻结资产 → 交付包目录。

用法::

    python run_engine.py --input /task --assets /opt/modeling-engine/assets \\
        --params /task/params.json --out /out --result-json /out/engine/result.json

约定：
* stdout 只输出 ``[progress] {...}`` 协议行；论文管线自身的打印重定向到 stderr。
* 退出码：0 成功；2 参数错误；3 输入/资产错误；4 管线执行失败；
  5 产物契约不符；6 论文管线缺失或 provenance 不符；7 输出目录已有完成产物。
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
import time
import traceback
from pathlib import Path

# 允许从仓库任意位置直接执行本文件。
sys.path.insert(0, str(Path(__file__).resolve().parent))

from gpr_engine.config import EngineError, Params, load_params  # noqa: E402
from gpr_engine.inputs import resolve_inputs, sha256  # noqa: E402
from gpr_engine.mesh import stage_mesh  # noqa: E402
from gpr_engine.pipeline import run_pipeline, stage_support, validate_support  # noqa: E402
from gpr_engine.progress import Reporter  # noqa: E402
from gpr_engine.report import (  # noqa: E402
    load_provenance,
    postprocess,
    validate_output,
    write_engine_manifest,
    write_result_json,
)

ENGINE_ROOT = Path(__file__).resolve().parent
DEFAULT_ASSETS = ENGINE_ROOT / "assets"
DEFAULT_THESIS = ENGINE_ROOT / "vendor/thesis"


def _parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="GeoMine3D 二期 B 管线建模引擎")
    parser.add_argument("--input", type=Path, default=None, help="任务输入目录（规范化双表 CSV）")
    parser.add_argument("--assets", type=Path, default=DEFAULT_ASSETS, help="冻结资产目录")
    parser.add_argument("--params", type=Path, default=None, help="params.json；缺省全部使用论文默认值")
    parser.add_argument("--out", type=Path, required=True, help="产物输出目录")
    parser.add_argument(
        "--result-json",
        type=Path,
        default=None,
        help="结果摘要路径（默认 <out>/engine/result.json）",
    )
    parser.add_argument(
        "--thesis",
        type=Path,
        default=Path(os.environ.get("MODELING_ENGINE_THESIS", DEFAULT_THESIS)),
        help="论文管线根目录（默认内置 vendor/thesis）",
    )
    parser.add_argument("--verify-provenance", dest="verify_provenance", action="store_true", default=True)
    parser.add_argument("--allow-provenance-drift", dest="verify_provenance", action="store_false")
    parser.add_argument("--keep-work", action="store_true", help="保留 <out>/.engine_work 便于排错")
    return parser.parse_args(argv)


def _verify_vendored_provenance(thesis_root: Path) -> dict:
    """校验内置 vendor 代码与 provenance.json 的 SHA-256 一致。"""
    provenance_path = thesis_root.parent / "provenance.json"
    if not provenance_path.is_file():
        return {"verified": False, "reason": "no-provenance-file"}
    data = json.loads(provenance_path.read_text(encoding="utf-8"))
    mismatches = []
    for rel, expected in (data.get("files") or {}).items():
        target = thesis_root / rel
        if not target.is_file() or sha256(target) != expected:
            mismatches.append(rel)
    if mismatches:
        raise EngineError(
            "PROVENANCE_MISMATCH",
            f"内置论文管线与 provenance.json 不一致（{len(mismatches)} 个文件），"
            f"如确认要在本地开发调试，可加 --allow-provenance-drift。例：{mismatches[:3]}",
            6,
        )
    return {"verified": True, "files": len(data.get("files") or {}), "commit": data.get("commit")}


def _write_failure(result_path: Path, error: EngineError, out_dir: Path) -> None:
    payload = {
        "ok": False,
        "code": error.code,
        "message": error.message,
        "details": error.details,
        "outDir": str(out_dir),
    }
    try:
        result_path.parent.mkdir(parents=True, exist_ok=True)
        result_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    except Exception:  # noqa: BLE001 - 结果文件写不进去时只保留 stderr
        pass


def main(argv: list[str] | None = None) -> int:
    # stdout 是 Java 的进度协议通道，必须是 UTF-8；stderr 保留诊断。
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(encoding="utf-8")
    if hasattr(sys.stderr, "reconfigure"):
        sys.stderr.reconfigure(encoding="utf-8", errors="replace")
    args = _parse_args(argv)
    out_dir = args.out.resolve()
    result_path = (args.result_json or (out_dir / "engine/result.json")).resolve()
    reporter = Reporter()
    reporter.start_heartbeat()
    started = time.monotonic()

    try:
        reporter.stage_start("VALIDATING_INPUT", 2.0, "读取参数文件")
        params: Params = load_params(args.params)

        thesis_root = args.thesis.resolve()
        if not (thesis_root / "experiments/scripts/chapter04/build_gpr_engineering_delivery_20261204.py").is_file():
            raise EngineError("THESIS_NOT_FOUND", f"论文管线入口不存在: {thesis_root}", 6)
        provenance = load_provenance(thesis_root)
        if args.verify_provenance and provenance.get("vendored"):
            provenance["verification"] = _verify_vendored_provenance(thesis_root)

        if (out_dir / "verification/checks.json").exists():
            raise EngineError(
                "OUTPUT_EXISTS",
                f"输出目录已有完成产物，请换一个空目录: {out_dir}",
                7,
            )
        out_dir.mkdir(parents=True, exist_ok=True)
        work_dir = out_dir / ".engine_work"
        if work_dir.exists():
            shutil.rmtree(work_dir)
        work_dir.mkdir(parents=True)

        reporter.emit(
            "PREPARING_INPUT",
            5.0,
            f"解析任务输入（gridSpacing={params.grid_spacing:g}, margin={params.margin:g}, "
            f"pinchThreshold={params.pinch_threshold:g}, displayScale={params.display_scale:g}, "
            f"externalCorrections={'on' if params.external_corrections else 'off'}）",
        )
        bundle = resolve_inputs(args.input, args.assets.resolve(), work_dir)
        for warning in bundle.warnings:
            reporter.emit("PREPARING_INPUT", 7.0, warning)

        mesh_path, mesh_info = stage_mesh(args.assets.resolve(), params, work_dir)
        support_info = stage_support(bundle, work_dir, params.external_corrections)
        support_checks = validate_support(bundle, params)

        input_hashes = {
            "mesh_support.npz": sha256(mesh_path),
            "interface_controls.csv": sha256(work_dir / "inputs/interface_controls.csv"),
            "training_samples.csv": sha256(work_dir / "inputs/training_samples.csv"),
            "terrain_support.csv": (
                sha256(work_dir / "support/terrain_support.csv") if params.external_corrections else None
            ),
            "road_support.csv": (
                sha256(work_dir / "support/road_support.csv") if params.external_corrections else None
            ),
        }
        reporter.emit(
            "PREPARING_INPUT",
            14.0,
            f"输入就绪：{bundle.stats['holes']} 孔、{bundle.stats['samples']} 个岩性样本；"
            f"网格 {mesh_info['nodes']} 节点（{mesh_info['caliber']}）",
        )

        frozen_sources = (
            bundle.controls_source.startswith("assets/")
            and bundle.samples_source.startswith("assets/")
            and params.external_corrections
        )
        run_pipeline(thesis_root, bundle, params, work_dir, out_dir, reporter)
        postprocess(out_dir, params, mesh_info, frozen_sources=frozen_sources)
        output_summary = validate_output(out_dir)

        duration = time.monotonic() - started
        bundle_stats = dict(bundle.stats)
        bundle_stats.update(
            controls_source=bundle.controls_source,
            samples_source=bundle.samples_source,
            task_dir=str(args.input.resolve()) if args.input else None,
        )
        engine_manifest = write_engine_manifest(
            out_dir,
            params=params,
            bundle_stats=bundle_stats,
            input_hashes=input_hashes,
            mesh_info=mesh_info,
            support_info=support_info,
            support_checks=support_checks,
            provenance=provenance,
            duration_s=duration,
            thesis_root=thesis_root,
            output_summary=output_summary,
        )
        write_result_json(result_path, engine_manifest, out_dir)

        if not args.keep_work:
            shutil.rmtree(work_dir, ignore_errors=True)
        reporter.emit(
            "SUCCESS",
            100.0,
            f"建模完成：{engine_manifest['outputFileCount']} 个产物文件，{duration:.1f} s，"
            f"外部修正 {'on' if params.external_corrections else 'off'}",
        )
        return 0
    except EngineError as error:
        reporter.fail("FAILED", f"[{error.code}] {error.message}")
        _write_failure(result_path, error, out_dir)
        print(f"[engine] {error.code}: {error.message}", file=sys.stderr, flush=True)
        if error.details:
            print(f"[engine] details: {error.details}", file=sys.stderr, flush=True)
        return error.exit_code
    except Exception as exc:  # noqa: BLE001
        traceback.print_exc(file=sys.stderr)
        error = EngineError("PIPELINE_FAILED", f"论文管线执行失败: {exc}", 4)
        reporter.fail("FAILED", f"[{error.code}] {error.message}")
        _write_failure(result_path, error, out_dir)
        return 4
    finally:
        reporter.stop_heartbeat()


if __name__ == "__main__":
    sys.exit(main())

"""比较两次产物目录：逐文件 SHA-256 + 引擎标注字段的语义比较。

用法::

    python scripts/compare_golden.py --reference <冻结产物> --candidate <本次产物> \\
        --json <对比结果.json> [--exclude-prefix visual_smoothing/] [--allow-annotations]

``--allow-annotations``：把 data/manifest.json 与两份 catalog 中引擎新增的
``thesisProfile`` / ``thesisProfileDeviations`` / ``engine_parameters`` /
``external_correction`` 字段和外部修正 note 剥掉后再比较。这样仍能证明算法产物
（GLB / VTU / npz / checks）逐字节不变，同时承认元数据被任务要求扩展。
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

ANNOTATED_FILES = {
    "data/manifest.json",
    "explicit/catalog.json",
    "hybrid/catalog.json",
}
ANNOTATION_KEYS = (
    "thesisProfile",
    "thesisProfileDeviations",
    "engine_parameters",
    "external_correction",
)
ANNOTATION_NOTE_MARKERS = ("外部修正", "显示倍率按任务参数")
TEXT_SUFFIXES = {".md", ".csv", ".json", ".vtu", ".xml", ".txt"}


def sha256(path: Path) -> str:
    return hashlib.file_digest(path.open("rb"), "sha256").hexdigest()


def strip_annotations(path: Path) -> dict:
    data = json.loads(path.read_text(encoding="utf-8"))
    for key in ANNOTATION_KEYS:
        data.pop(key, None)
    notes = data.get("notes")
    if isinstance(notes, list):
        data["notes"] = [note for note in notes if not any(m in note for m in ANNOTATION_NOTE_MARKERS)]
    return data


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--candidate", type=Path, required=True)
    parser.add_argument("--json", type=Path, required=True)
    parser.add_argument(
        "--exclude-prefix",
        action="append",
        default=[],
        help="跳过这些相对路径前缀（可重复），例如 visual_smoothing/",
    )
    parser.add_argument(
        "--allow-annotations",
        action="store_true",
        help="允许 manifest/catalog 的引擎标注字段不同（剥离后比较）",
    )
    parser.add_argument(
        "--normalize-text",
        action="store_true",
        help="文本文件（md/csv/json/vtu）忽略 CRLF/LF 差异",
    )
    args = parser.parse_args()
    reference = args.reference.resolve()
    candidate = args.candidate.resolve()
    excluded = tuple(args.exclude_prefix)

    report = {"reference": str(reference), "candidate": str(candidate), "files": {}, "summary": {}}
    identical = missing = different = annotated = text_equiv = skipped = 0
    for source in sorted(reference.rglob("*")):
        if not source.is_file():
            continue
        rel = source.relative_to(reference).as_posix()
        if excluded and rel.startswith(excluded):
            skipped += 1
            continue
        target = candidate / rel
        if not target.is_file():
            report["files"][rel] = "missing"
            missing += 1
            continue
        if sha256(source) == sha256(target):
            report["files"][rel] = "identical"
            identical += 1
        elif args.allow_annotations and rel in ANNOTATED_FILES and strip_annotations(source) == strip_annotations(target):
            report["files"][rel] = "annotated-equivalent"
            annotated += 1
        elif (
            args.normalize_text
            and source.suffix.lower() in TEXT_SUFFIXES
            and source.read_bytes().replace(b"\r\n", b"\n") == target.read_bytes().replace(b"\r\n", b"\n")
        ):
            report["files"][rel] = "text-equivalent"
            text_equiv += 1
        else:
            report["files"][rel] = "different"
            different += 1

    report["summary"] = {
        "identical": identical,
        "annotated_equivalent": annotated,
        "text_equivalent": text_equiv,
        "different": different,
        "missing": missing,
        "skipped": skipped,
        "model_artifacts_identical": different == 0 and missing == 0,
        "total_accounted": identical + annotated + text_equiv + different + missing,
    }
    args.json.parent.mkdir(parents=True, exist_ok=True)
    args.json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report["summary"], ensure_ascii=False))


if __name__ == "__main__":
    main()

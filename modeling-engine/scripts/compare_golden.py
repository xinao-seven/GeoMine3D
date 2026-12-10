"""比较两次产物目录：逐文件 SHA-256 + data/manifest.json 语义比较。

用法::

    python scripts/compare_golden.py --reference <冻结产物> --candidate <本次产物> \\
        --json <对比结果.json>
"""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path


def sha256(path: Path) -> str:
    return hashlib.file_digest(path.open("rb"), "sha256").hexdigest()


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
    args = parser.parse_args()
    reference = args.reference.resolve()
    candidate = args.candidate.resolve()
    excluded = tuple(args.exclude_prefix)

    report = {"reference": str(reference), "candidate": str(candidate), "files": {}, "summary": {}}
    identical = missing = different = skipped = 0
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
        else:
            report["files"][rel] = "different"
            different += 1

    manifest_rel = "data/manifest.json"
    manifest_semantic = None
    if (reference / manifest_rel).is_file() and (candidate / manifest_rel).is_file():
        a = json.loads((reference / manifest_rel).read_text(encoding="utf-8"))
        b = json.loads((candidate / manifest_rel).read_text(encoding="utf-8"))
        manifest_semantic = a == b
        report["manifest_semantic_equal"] = manifest_semantic
        if not manifest_semantic:
            report["manifest_diff_keys"] = sorted(
                key for key in set(a) | set(b) if a.get(key) != b.get(key)
            )

    report["summary"] = {
        "identical": identical,
        "different": different,
        "missing": missing,
        "skipped": skipped,
        "manifest_semantic_equal": manifest_semantic,
        "algorithm_invariant_excluding_manifest": different == 0 and missing == 0,
    }
    args.json.parent.mkdir(parents=True, exist_ok=True)
    args.json.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(report["summary"], ensure_ascii=False))


if __name__ == "__main__":
    main()

"""把 E:/thesis 论文管线中实际用到的模块冻结（vendor）到引擎目录。

做法：
1. 以 `experiments/scripts/chapter04/build_gpr_engineering_delivery_20261204.py`
   为入口导入一次（只执行 import，不调用 build）；
2. 遍历 `sys.modules`，收集 `__file__` 落在 thesis 根目录下的全部 `.py`；
3. 按原相对路径复制到 `--dest`，并写出 `provenance.json`（提交号、入口、
   每个文件的 SHA-256、Python/依赖版本）。

只复制代码，不复制数据。运行时输入由 assets/ 与任务目录提供。
E:/thesis 本身只读，本脚本不会写入它。
"""
from __future__ import annotations

import argparse
import hashlib
import importlib
import json
import platform
import shutil
import subprocess
import sys
from pathlib import Path


def sha256(path: Path) -> str:
    return hashlib.file_digest(path.open("rb"), "sha256").hexdigest()


def git(thesis: Path, *args: str) -> str:
    try:
        return subprocess.run(
            ["git", "-C", str(thesis), *args], capture_output=True, text=True, check=True
        ).stdout.strip()
    except Exception:  # noqa: BLE001 - 记录不到 git 信息时降级为空串
        return ""


def collect(thesis: Path) -> list[Path]:
    entry = thesis / "experiments/scripts/chapter04/build_gpr_engineering_delivery_20261204.py"
    sys.path[:0] = [
        str(thesis),
        str(thesis / "experiments/scripts"),
        str(thesis / "experiments/scripts/chapter04"),
    ]
    importlib.import_module(entry.stem)
    files: list[Path] = []
    for module in list(sys.modules.values()):
        filename = getattr(module, "__file__", None)
        if not filename:
            continue
        path = Path(filename).resolve()
        try:
            path.relative_to(thesis)
        except ValueError:
            continue
        if path.suffix == ".py":
            files.append(path)
    return sorted(set(files))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--thesis", type=Path, required=True)
    parser.add_argument("--dest", type=Path, required=True)
    parser.add_argument("--commit", default="")
    args = parser.parse_args()
    thesis = args.thesis.resolve()
    dest = args.dest.resolve()

    files = collect(thesis)
    if not files:
        raise SystemExit("未收集到任何 thesis 模块，检查 --thesis 路径")
    for source in files:
        target = dest / source.relative_to(thesis)
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(source, target)
    # 入口脚本本身必须存在（上面 import 已确保，这里再断言一次）。
    entry = "experiments/scripts/chapter04/build_gpr_engineering_delivery_20261204.py"
    assert (dest / entry).is_file(), entry

    commit = args.commit or git(thesis, "rev-parse", "HEAD")
    status = git(thesis, "status", "--porcelain", "--", *[str(f.relative_to(thesis)) for f in files])
    provenance = {
        "source": "E:/thesis",
        "entry": entry,
        "commit": commit,
        "worktree_clean_for_closure": status == "",
        "dirty_closure_files": [line for line in status.splitlines() if line.strip()],
        "vendored_at": "2026-12-10",
        "python": sys.version,
        "platform": platform.platform(),
        "files": {f.relative_to(thesis).as_posix(): sha256(f) for f in files},
        "note": "论文管线代码的冻结副本；数据不随代码复制，运行时由 assets/ 与任务目录提供。",
    }
    (dest.parent / "provenance.json").write_text(
        json.dumps(provenance, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    print(f"vendored {len(files)} files -> {dest}")
    print(f"commit {commit}")


if __name__ == "__main__":
    main()

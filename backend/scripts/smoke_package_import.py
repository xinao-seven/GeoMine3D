"""交付包导入端到端冒烟脚本:合成最小交付包 → 整包上传建项目 → 校验注册结果。

用法:
    .venv/Scripts/python.exe scripts/smoke_package_import.py [--keep]
    .venv/Scripts/python.exe scripts/smoke_package_import.py --real <交付包文件夹> [--name 项目名] [--keep]

需要后端已在 127.0.0.1:8000 运行(依赖 MySQL)。默认跑完删除冒烟项目;
--keep 保留项目供人工检查。GEOMINE_BASE 环境变量可换后端地址。

--real 模式上传真实文件夹,文件收集规则与前端「导入交付包」完全一致
(自动定位最浅 catalog.json 为包根;跳过 vtu/、z20/、active.json、.tmp-*),
用于在浏览器之外复现前端上传契约。
"""
import json
import os
import sys
import tempfile
from pathlib import Path

# Windows 控制台默认 GBK,脚本里的 ✓ 会抛 UnicodeEncodeError;统一按 UTF-8 输出。
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

import httpx

BASE = os.environ.get("GEOMINE_BASE", "http://127.0.0.1:8000")
PROJECT_NAME = "冒烟测试-交付包导入"
# 与前端 collectPackageEntries 一致的跳过规则
SKIP_PREFIXES = ("vtu/", "z20/")


def _build_package(root: Path) -> None:
    """在 root 下合成一份最小交付包(2 层 + 合并场景,双轨齐全)。"""
    (root / "shells").mkdir(parents=True)
    (root / "lods").mkdir(parents=True)
    for code in ("L01", "L02"):
        (root / f"{code}.glb").write_bytes(f"render-{code}".encode() * 64)
        (root / "shells" / f"{code}_shell.glb").write_bytes(f"shell-{code}".encode() * 32)
        (root / "lods" / f"{code}_lod50.glb").write_bytes(f"lod-{code}".encode() * 16)
    (root / "model_combined.glb").write_bytes(b"combined" * 64)
    (root / "model_combined_shell.glb").write_bytes(b"combined-shell" * 32)
    (root / "vtu").mkdir(parents=True)
    (root / "vtu" / "L01.vtu").write_bytes(b"vtu")  # 网页端不用的交付物,导入时应被跳过
    catalog = {
        "schema_version": "1.0-refined",
        "origin_restore": {
            "x_origin_m": 36543210.0,
            "y_origin_m": 4187650.0,
            "z_origin_m": 920.0,
            "display_recommendation": {"z_scale": 20},
        },
        "layers": [
            {"code": "L01", "name_cn": "冒烟砂层", "index": 1, "color_hex": "#D9C7A3"},
            {"code": "L02", "name_cn": "冒烟煤层", "index": 2, "color_hex": "#2b2b2b"},
        ],
    }
    (root / "catalog.json").write_text(
        json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8"
    )


def _collect_files(root: Path) -> list[tuple[str, tuple[str, bytes]]]:
    """整包收集为 httpx multipart 字段,filename 为剥掉包根后的相对路径(前端同款)。"""
    fields = []
    for path in sorted(root.rglob("*")):
        if path.is_file():
            relative = path.relative_to(root).as_posix()
            fields.append(("files", (relative, path.read_bytes())))
    return fields


def _locate_package_root(folder: Path) -> tuple[Path, int]:
    """自动定位最浅的 catalog.json 所在目录为包根(前端同款)。"""
    candidates = sorted(
        (p for p in folder.rglob("catalog.json") if p.is_file()),
        key=lambda p: len(p.relative_to(folder).parts),
    )
    if not candidates:
        raise SystemExit(f"未找到 catalog.json: {folder}")
    return candidates[0].parent, len(candidates[0].relative_to(folder).parts) - 1


def _collect_real_files(package_root: Path) -> list[tuple[str, tuple[str, bytes]]]:
    """按前端默认勾选规则收集真实包:跳过 vtu/、z20/、active.json、.tmp-*。"""
    fields = []
    for path in sorted(package_root.rglob("*")):
        if not path.is_file():
            continue
        parts = path.relative_to(package_root).parts
        relative = "/".join(parts)
        if path.name == "active.json" or any(part.startswith(".tmp-") for part in parts):
            continue
        if any(relative.startswith(prefix) for prefix in SKIP_PREFIXES):
            continue
        fields.append(("files", (relative, path.read_bytes())))
    assert fields, f"包根下没有可上传文件: {package_root}"
    return fields


def _run_real(folder: Path, name: str | None, keep: bool) -> int:
    """上传真实交付包文件夹并校验注册结果(不删除则保留项目)。"""
    root, depth = _locate_package_root(folder)
    package_name = name or (root.name if depth else folder.name)
    print(f"包根: {root}(深度 {depth}),项目名: {package_name}")
    with httpx.Client(timeout=1800) as client:
        client.get(f"{BASE}/health").raise_for_status()
        response = client.post(
            f"{BASE}/api/v1/projects/from-package",
            data={"name": package_name, "description": f"smoke --real {root.name}"},
            files=_collect_real_files(root),
        )
        if response.status_code != 201:
            print("导入失败:", response.text[:600])
            return 1
        project = response.json()["data"]
        print(f"project={project['id']} name={project['name']}")
        models = client.get(f"{BASE}/api/v1/projects/{project['id']}/models").json()["data"]
        codes = sorted(m["metadata_json"].get("catalog_code") for m in models)
        layers = [c for c in codes if c != "COMBINED"]
        print(f"注册资产 {len(models)} 个: {codes}")
        assert len(layers) >= 1, "没有任何分层资产被注册(方言未归一化?)"
        if not keep:
            delete = client.delete(f"{BASE}/api/v1/projects/{project['id']}")
            assert delete.status_code == 204
            print("冒烟项目已删除(含文件清理) ✓")
        else:
            print(f"项目保留: /workspace/{project['id']}")
    return 0


def main() -> int:
    """端到端冒烟:合成最小交付包 → 上传建项目 → 校验发布/注册/下载。"""
    keep = "--keep" in sys.argv
    if "--real" in sys.argv:
        index = sys.argv.index("--real")
        folder = Path(sys.argv[index + 1])
        name = sys.argv[sys.argv.index("--name") + 1] if "--name" in sys.argv else None
        return _run_real(folder, name, keep)

    with tempfile.TemporaryDirectory(prefix="smoke-package-") as tmp:
        package_root = Path(tmp) / "冒烟交付包"
        _build_package(package_root)

        with httpx.Client(timeout=120) as client:
            client.get(f"{BASE}/health").raise_for_status()

            data = {
                "name": PROJECT_NAME,
                "description": "smoke_package_import 合成包端到端验证",
            }
            response = client.post(
                f"{BASE}/api/v1/projects/from-package",
                data=data,
                files=_collect_files(package_root),
            )
            response.raise_for_status()
            project = response.json()["data"]
            project_id = project["id"]
            print(f"project={project_id} name={project['name']}")
            assert project["name"] == PROJECT_NAME, f"项目名编码错误: {project['name']!r}"
            assert project["coordinate_system"] == "Gauss-Kruger"
            assert project["origin_x"] == 36543210.0, "origin_restore 未写回项目"
            assert project["vertical_scale"] == 20.0
            print("项目创建与 origin_restore 写回 ✓")

            models = client.get(f"{BASE}/api/v1/projects/{project_id}/models").json()["data"]
            codes = sorted(m["metadata_json"].get("catalog_code") for m in models)
            assert codes == ["COMBINED", "L01", "L02"], f"资产注册不符: {codes}"
            print(f"模型注册 ✓ {codes}")

            l01 = next(m for m in models if m["metadata_json"].get("catalog_code") == "L01")
            meta = l01["metadata_json"]
            assert meta["source_file"].endswith("/L01.glb"), meta["source_file"]
            assert meta["shell_file"].endswith("/shells/L01_shell.glb"), meta["shell_file"]
            assert meta["package_dir"], "metadata 缺少 package_dir"

            render = client.get(f"{BASE}/api/v1/models/{l01['id']}/file")
            assert render.status_code == 200, render.text
            shell = client.get(f"{BASE}/api/v1/models/{l01['id']}/file?variant=shell")
            assert shell.status_code == 200, shell.text
            print(
                f"双轨下载 ✓ 渲染 {len(render.content)} B / 壳 {len(shell.content)} B; "
                f"source_file={meta['source_file']}"
            )

            if not keep:
                delete = client.delete(f"{BASE}/api/v1/projects/{project_id}")
                assert delete.status_code == 204
                print("冒烟项目已删除(含文件清理) ✓")
            else:
                print(f"项目保留: /workspace/{project_id}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

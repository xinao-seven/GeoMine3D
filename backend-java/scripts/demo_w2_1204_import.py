#!/usr/bin/env python3
"""W2 实机演示：登录 → 建项目 → 导入 12-04 正式包 → 发布 → 审计 → 错误注入。

前置：
* `docker compose up -d` 启动 MySQL/Redis/MinIO；
* `SERVER_PORT=18080 ... java -jar target/geomine3d-backend-*.jar` 启动应用；
* `pip install requests`。

示例::

    python scripts/demo_w2_1204_import.py \
      --base-url http://localhost:18080 \
      --package src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid \
      --snapshot src/test/resources/boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json
"""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Any

import requests

MODULE_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_PACKAGE = str(
    MODULE_ROOT
    / "src/test/resources/packages/hybrid_five_unit_gpr_engineering_20261204/hybrid"
)
DEFAULT_SNAPSHOT = str(
    MODULE_ROOT
    / "src/test/resources/boreholes/hybrid_five_unit_gpr_engineering_20261204.boreholes.json"
)


def die(message: str) -> None:
    print(f"ERROR: {message}", file=sys.stderr)
    raise SystemExit(1)


def login(base: str, username: str, password: str) -> str:
    response = requests.post(f"{base}/api/v1/auth/login",
                             json={"username": username, "password": password},
                             timeout=30)
    if response.status_code != 200:
        die(f"登录失败 {response.status_code}: {response.text}")
    return response.json()["data"]["accessToken"]


def create_project(base: str, token: str, name: str) -> dict[str, Any]:
    response = requests.post(f"{base}/api/v1/projects",
                             headers={"Authorization": f"Bearer {token}"},
                             json={"name": name, "description": "W2 12-04 实机导入",
                                   "crsKey": "Gauss-Kruger"},
                             timeout=30)
    if response.status_code != 201:
        die(f"建项目失败 {response.status_code}: {response.text}")
    return response.json()["data"]


def package_files(package_root: str) -> list[tuple[str, tuple[str, Any, str]]]:
    parts = []
    for directory, _, names in os.walk(package_root):
        for name in sorted(names):
            absolute = os.path.join(directory, name)
            relative = os.path.relpath(absolute, package_root).replace("\\", "/")
            content_type = "application/json" if name.endswith(".json") else "application/octet-stream"
            parts.append(("files", (relative, open(absolute, "rb"), content_type)))
    return parts


def import_package(base: str, token: str, project_id: str, package_root: str,
                   snapshot_path: str, label: str) -> requests.Response:
    files = package_files(package_root)
    with open(snapshot_path, "rb") as snapshot:
        files.append(("boreholeSnapshot",
                      ("borehole_snapshot.json", snapshot.read(), "application/json")))
        return requests.post(
            f"{base}/api/v1/projects/{project_id}/package-imports",
            headers={"Authorization": f"Bearer {token}"},
            data={"label": label},
            files=files,
            timeout=900)


def get(base: str, token: str, path: str) -> dict[str, Any]:
    response = requests.get(f"{base}{path}",
                            headers={"Authorization": f"Bearer {token}"}, timeout=60)
    if response.status_code != 200:
        die(f"GET {path} 失败 {response.status_code}: {response.text}")
    return response.json()


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base-url", default="http://localhost:18080")
    parser.add_argument("--package", default=DEFAULT_PACKAGE)
    parser.add_argument("--snapshot", default=DEFAULT_SNAPSHOT)
    parser.add_argument("--username", default="admin")
    parser.add_argument("--password", default=os.environ.get("DEMO_ADMIN_PASSWORD"))
    args = parser.parse_args()

    base = args.base_url.rstrip("/")
    token = login(base, args.username, args.password)
    project = create_project(base, token, f"1204-实机-{os.getpid()}")
    project_id = project["id"]
    print(f"project: id={project_id} revision={project['revision']}")

    imported = import_package(base, token, project_id, args.package, args.snapshot,
                              "hybrid_five_unit_gpr_engineering_20261204")
    print(f"import HTTP {imported.status_code} traceId={imported.headers.get('X-Trace-Id')}")
    if imported.status_code != 201:
        die(f"导入失败: {imported.text}")
    data = imported.json()["data"]
    version = data["version"]
    print(f"import: status={data['status']} reused={data['reused']} "
          f"versionId={version['id']} versionNo={version['versionNo']} state={version['state']}")
    print(f"hashes: catalog={version['catalogSha256']} "
          f"manifest={version['packageManifestSha256']} "
          f"snapshot={version['boreholeSnapshotSha256']}")
    print(f"warnings({len(data['warnings'])}):")
    for warning in data["warnings"]:
        print(f"  - {warning}")

    assets = get(base, token,
                 f"/api/v1/projects/{project_id}/versions/{version['id']}/assets")["data"]
    print(f"assets: {len(assets)}")
    for asset in assets:
        print(f"  {asset['layerIndex']:>2} {asset['code']:<6} {asset['name']:<12} "
              f"sharedGeometry={asset['sharedGeometry']} render={asset['renderSha256'][:12]}")

    holes = get(base, token,
                f"/api/v1/projects/{project_id}/versions/{version['id']}/boreholes")["data"]
    segments = sum(len(hole["segments"]) for hole in holes)
    print(f"boreholes: {len(holes)} holes / {segments} segments")

    revision = get(base, token, f"/api/v1/projects/{project_id}")["data"]["revision"]
    published = requests.post(
        f"{base}/api/v1/projects/{project_id}/versions/{version['id']}/publish",
        headers={"Authorization": f"Bearer {token}"},
        json={"expectedRevision": revision}, timeout=60)
    print(f"publish HTTP {published.status_code} "
          f"traceId={published.headers.get('X-Trace-Id')}")
    if published.status_code != 200:
        die(f"发布失败: {published.text}")
    publication = published.json()["data"]
    print(f"publication: action={publication['action']} "
          f"from={publication.get('fromVersionId')} to={publication['toVersionId']} "
          f"projectRevision={publication['projectRevision']}")

    audit = get(base, token, f"/api/v1/projects/{project_id}/audit-events")["data"]
    print(f"audit: {len(audit)} events")
    for event in audit:
        print(f"  {event['action']:<16} result={event['result']:<7} "
              f"traceId={event['traceId']} detail={json.dumps(event['detail'], ensure_ascii=False)}")

    # 错误注入：只上传 catalog + 渲染轨，缺 shells/L01_shell.glb
    bad_root = tempfile.mkdtemp(prefix="w2-error-package-")
    os.makedirs(os.path.join(bad_root, "shells"), exist_ok=True)
    catalog = {
        "schema_version": "1.0",
        "variant": "w2-error-demo",
        "layers": [{
            "code": "L01", "index": 1, "name_cn": "错误注入层", "kind": "explicit",
            "color_hex": "#aabbcc",
            "glb": {"path": "L01.glb"},
            "shell_glb": {"path": "shells/L01_shell.glb"},
        }],
        "origin_restore": {
            "x_origin_m": 37428072.485, "y_origin_m": 4300144.085,
            "z_origin_m": 1149.6585127075148,
            "display_recommendation": {"z_scale": 20},
        },
    }
    with open(os.path.join(bad_root, "catalog.json"), "w", encoding="utf-8") as handle:
        json.dump(catalog, handle, ensure_ascii=False, indent=2)
    with open(os.path.join(args.package, "L01.glb"), "rb") as source, \
            open(os.path.join(bad_root, "L01.glb"), "wb") as target:
        target.write(source.read())
    error = import_package(base, token, project_id, bad_root, args.snapshot, "w2-error-demo")
    print(f"error-injection HTTP {error.status_code} "
          f"traceId={error.headers.get('X-Trace-Id')}")
    print(json.dumps(error.json(), ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())

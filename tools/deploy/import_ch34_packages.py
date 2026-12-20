#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 12-20 的 ch34 两套 hybrid 交付包（hybrid_V2 / hybrid_safe）导入既有项目并各建新 READY 版本（默认不发布）。

每套包在目标项目内完成：
  1. 按 catalogSha256 + boreholeSnapshotSha256（6dbd…）复用已有 READY 版本，
     否则以 ZIP 原件 + 12 孔快照 multipart 调用 `POST /projects/{p}/package-imports`；
  2. 幂等补齐 182 孔 / 3268 层段资源（docker exec 执行只增不删的 SQL）；
  3. 登记巷道 / 工作面 / 配准附属模型（+0.321506 m）；
  4. 登记该版本专属模拟沉陷场 `formal_8obj_pim_v1`（4 阶段 / 8 对象，内容寻址 ETag + 304）；
  5. 逐版本断言并输出摘要 JSON（stdout），进度日志写 stderr。

脚本只读/只加不删，不创建项目、不删除数据、默认不调用 publish；重复执行时版本、辅助模型与
沉陷场均复用，SQL 插入 0 行，退出码 0。需要 Python 3 + requests，且能通过 `docker exec`
访问 MySQL 容器（`--mysql-container` 可覆盖）。

用法::

    python tools/deploy/import_ch34_packages.py \
        --base-url http://127.0.0.1:18080/api/v1 --password '<管理员密码>'

    # 只补某一步（其余用 --skip-* 跳过）
    python tools/deploy/import_ch34_packages.py --skip-resource --skip-aux --skip-settlement
"""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
import subprocess
import sys
import zipfile
from pathlib import Path
from typing import Any

import requests

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parents[2]

PROJECT_NAME = "锦界煤矿三维地质模型"
DELIVERY_REL = "deliveries/ch34_delivery_20261220"
SNAPSHOT_REL = f"{DELIVERY_REL}/attachments/snapshot.json"

SNAPSHOT_SHA256 = "6dbdabd62f3479176e4aadec93ff48b476983b9a6ba82cb3cc6550f6c7854d69"
EXPECTED_CODES = ("L01", "L02", "U04F1", "U04F2", "U04F3", "C22", "L06", "L07")

SNAPSHOT_HOLES = 12
SNAPSHOT_SEGMENTS = 268
RESOURCE_SOURCE_HOLES = 182
RESOURCE_SOURCE_SEGMENTS = 765
RESOURCE_HOLES = 182
RESOURCE_SEGMENTS = 3268
BASELINE_LOG_SEGMENTS = 3268

ROADWAY_SHA256 = "f5cd2701f0bf3c43b23e39e3b9f2b90811267b7cdd19fd73d4554e772c86ecab"
WORKING_FACE_SHA256 = "e07684004648cc79b66dfdccb5f145d5588702b558ed8295e1d77babb96caca8"
ALIGNMENT_SHA256 = "eac2566fc069c173ffdfee091e5312f07d0b96895977f9733b41c660326524ce"
SHIFT_M = 0.321506
AUX_FILES = {
    "roadway": ("roadways.glb", "qa/engineering_layers/roadways.glb", "model/gltf-binary"),
    "workingFace": ("working_faces.glb", "qa/engineering_layers/working_faces.glb", "model/gltf-binary"),
    "alignment": ("engineering_alignment.json", "qa/engineering_alignment.json", "application/json"),
}
AUX_FINGERPRINTS = {
    "roadway": ROADWAY_SHA256,
    "workingFace": WORKING_FACE_SHA256,
}
AUX_ALIGNMENT_SHA256 = ALIGNMENT_SHA256

SETTLEMENT_FIELD_NAME = "formal_8obj_pim_v1"
SETTLEMENT_STAGE_COUNT = 4
SETTLEMENT_LAYER_COUNT = 8

# (zip 文件名, 版本 label, deploy-data/settlement 子目录)
PACKAGE_PLAN = (
    {
        "zip": "hybrid_V2.zip",
        "label": "ch34_20261220_hybrid_V2",
        "settlement_dir": "ch34_hybrid_V2",
        "zip_sha256": "09b7c6f58f50b57b1773154daaf761cd00b76a036677e5a6a621b1e33e67794a",
        "catalog_sha256": "74e2e1a10b5edc5e91d6c826783aeeefb2cf53ec420713355c86ccacf7ac769e",
        "manifest_sha256": "36d38d76b16c601e1fe00ddc350deb011fe63aefeb11c299785b0aa30b2086f5",
        "shared_warnings": 0,
        # 该包 8 个对象渲染 GLB 的顶点总数（与生成的沉陷场 manifest 一致）
        "settlement_vertices": 634529,
    },
    {
        "zip": "hybrid_safe.zip",
        "label": "ch34_20261220_hybrid_safe",
        "settlement_dir": "ch34_hybrid_safe",
        "zip_sha256": "f5412ca846caff6f167ca7432ea2507861621588756dcf2bf9a87d3580e0c347",
        "catalog_sha256": "eb2c2aff076858ee44c1b957a54585308babd425f9a005977bd0c5dccaf887ab",
        "manifest_sha256": "869e1095eaaad59b63b756b957072a9230299ccd4fcd37bf4d21a9b5a2a7a080",
        "shared_warnings": 8,
        "settlement_vertices": 616981,
    },
)

HTTP_TIMEOUT = 300
IMPORT_TIMEOUT = 1800
MYSQL_TIMEOUT = 600


class ImportError34(RuntimeError):
    """部署侧 ch34 导入流程的可读失败。"""


def log(message: str) -> None:
    print(f"[import-ch34] {message}", file=sys.stderr)


def sha256_hex(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def norm_sha(value: Any) -> str:
    return str(value or "").strip().lower()


def require_file(path: Path, what: str) -> Path:
    if not path.is_file():
        raise ImportError34(f"缺少{what}: {path}")
    return path


def resolve_data_dir(raw: str | None) -> Path:
    if raw:
        return Path(raw).expanduser().resolve()
    return (ROOT / "deploy-data").resolve()


# ---------------------------------------------------------------------------
# HTTP
# ---------------------------------------------------------------------------


class Api:
    def __init__(self, base_url: str) -> None:
        self.base = base_url.rstrip("/")
        self.session = requests.Session()
        self.token: str | None = None

    def request(
        self,
        method: str,
        path: str,
        *,
        expected: tuple[int, ...] = (200,),
        json_body: Any = None,
        data: Any = None,
        files: Any = None,
        headers: dict[str, str] | None = None,
        timeout: int = HTTP_TIMEOUT,
    ) -> requests.Response:
        request_headers: dict[str, str] = {}
        if self.token:
            request_headers["Authorization"] = f"Bearer {self.token}"
        if headers:
            request_headers.update(headers)
        try:
            response = self.session.request(
                method,
                self.base + path,
                headers=request_headers,
                json=json_body,
                data=data,
                files=files,
                timeout=timeout,
            )
        except requests.RequestException as error:
            raise ImportError34(f"{method} {path} 请求失败: {error}") from error
        if response.status_code not in expected:
            snippet = response.text[:1000].replace("\r", " ").replace("\n", " ")
            raise ImportError34(
                f"{method} {path} 返回 HTTP {response.status_code}（期望 {expected}）: {snippet}"
            )
        return response

    def json(self, method: str, path: str, **kwargs: Any) -> Any:
        response = self.request(method, path, **kwargs)
        try:
            payload = response.json()
        except ValueError as error:
            raise ImportError34(f"{method} {path} 响应不是 JSON: {response.text[:400]}") from error
        return payload

    def data(self, method: str, path: str, **kwargs: Any) -> Any:
        payload = self.json(method, path, **kwargs)
        if not isinstance(payload, dict) or "data" not in payload:
            raise ImportError34(f"{method} {path} 响应缺少 data: {str(payload)[:400]}")
        return payload["data"]

    def paged(self, path: str, *, page_size: int = 100) -> list[Any]:
        sep = "&" if "?" in path else "?"
        items: list[Any] = []
        page = 1
        while True:
            payload = self.json("GET", f"{path}{sep}page={page}&pageSize={page_size}")
            chunk = payload.get("data")
            if not isinstance(chunk, list):
                raise ImportError34(f"GET {path} 列表响应缺少 data 数组")
            items.extend(chunk)
            meta = payload.get("meta") or {}
            total = meta.get("total")
            if not chunk:
                break
            if isinstance(total, int):
                if len(items) >= total:
                    break
            elif len(chunk) < page_size:
                break
            page += 1
            if page > 500:
                raise ImportError34(f"GET {path} 分页超过 500 页")
        return items

    def login(self, username: str, password: str) -> dict[str, Any]:
        payload = self.json(
            "POST",
            "/auth/login",
            expected=(200,),
            json_body={"username": username, "password": password},
        )
        data = payload.get("data") or {}
        token = data.get("accessToken")
        user = data.get("user") or {}
        if not token:
            raise ImportError34("登录响应缺少 accessToken")
        self.token = str(token)
        if user.get("role") != "ADMIN":
            raise ImportError34(
                f"账号 {username} 角色为 {user.get('role')}，需要 ADMIN 才能导入与登记"
            )
        return user


# ---------------------------------------------------------------------------
# 项目 / 版本
# ---------------------------------------------------------------------------


def resolve_project(api: Api, project_id_arg: str | None) -> dict[str, Any]:
    if project_id_arg:
        try:
            project = api.data("GET", f"/projects/{project_id_arg}", expected=(200,))
        except ImportError34 as error:
            raise ImportError34(
                f"指定的项目 {project_id_arg} 不存在或无法读取（本脚本不新建项目）: {error}"
            ) from error
        if project.get("archivedAt"):
            raise ImportError34(f"项目 {project.get('id')} 已归档，无法导入")
        log(f"使用 --project-id 指定项目 id={project.get('id')} name={project.get('name')}")
        return project

    projects = api.paged("/projects")
    if not projects:
        raise ImportError34("仓库中没有项目（本脚本不新建项目；请先用 seed_demo_data.py 建库或指定 --project-id）")
    named = [p for p in projects if p.get("name") == PROJECT_NAME]
    if len(named) == 1:
        project = named[0]
        log(f"自动探测到项目「{PROJECT_NAME}」id={project.get('id')}")
    elif len(named) > 1:
        ids = ", ".join(str(p.get("id")) for p in named)
        raise ImportError34(f"存在多个名为「{PROJECT_NAME}」的项目（id: {ids}），请用 --project-id 指定")
    elif len(projects) == 1:
        project = projects[0]
        log(f"未找到同名项目，使用当前唯一项目 id={project.get('id')} name={project.get('name')}")
    else:
        ids = ", ".join(f"{p.get('id')}:{p.get('name')}" for p in projects)
        raise ImportError34(
            f"存在 {len(projects)} 个项目且无「{PROJECT_NAME}」（{ids}），请用 --project-id 指定"
        )
    if project.get("archivedAt"):
        raise ImportError34(f"项目 {project.get('id')} 已归档，无法导入")
    return project


def list_versions(api: Api, project_id: str) -> list[dict[str, Any]]:
    versions = api.data("GET", f"/projects/{project_id}/versions")
    if not isinstance(versions, list):
        raise ImportError34("GET /projects/{p}/versions 响应 data 不是数组")
    return versions


def get_version(api: Api, project_id: str, version_id: str) -> dict[str, Any]:
    return api.data("GET", f"/projects/{project_id}/versions/{version_id}")


def borehole_counts(
    api: Api, project_id: str, version_id: str, scope: str | None = None
) -> tuple[int, int]:
    path = f"/projects/{project_id}/versions/{version_id}/boreholes"
    if scope:
        path += f"?scope={scope}"
    holes = api.data("GET", path)
    if not isinstance(holes, list):
        raise ImportError34(f"GET {path} 响应 data 不是数组")
    segments = sum(len(hole.get("segments") or []) for hole in holes)
    return len(holes), segments


def verify_version_identity(version: dict[str, Any], pkg: dict[str, Any], what: str = "版本") -> None:
    version_id = version.get("id")
    if version.get("state") != "READY":
        raise ImportError34(f"{what} {version_id} 状态为 {version.get('state')}，期望 READY")
    expected = {
        "catalogSha256": pkg["catalog_sha256"],
        "packageManifestSha256": pkg["manifest_sha256"],
        "boreholeSnapshotSha256": SNAPSHOT_SHA256,
    }
    for field, want in expected.items():
        actual = norm_sha(version.get(field))
        if actual != want:
            raise ImportError34(
                f"{what} {version_id} 的 {field} 不符：期望 {want}，实际 {actual or '(空)'}"
            )
    origin = version.get("originM") or {}
    for axis, want in (("x", 37428072.485), ("y", 4300144.085), ("z", 1149.658512707515)):
        try:
            got = float(origin.get(axis))
        except (TypeError, ValueError):
            raise ImportError34(f"{what} {version_id} 缺少工程原点 {axis}") from None
        if abs(got - want) > 1e-6:
            raise ImportError34(f"{what} {version_id} 原点 {axis}={got}，期望 {want}")


def find_existing_package_version(
    versions: list[dict[str, Any]], pkg: dict[str, Any]
) -> dict[str, Any] | None:
    matches = [
        v
        for v in versions
        if v.get("state") == "READY"
        and norm_sha(v.get("catalogSha256")) == pkg["catalog_sha256"]
        and norm_sha(v.get("boreholeSnapshotSha256")) == SNAPSHOT_SHA256
    ]
    if not matches:
        return None
    if len(matches) > 1:
        labeled = [v for v in matches if v.get("label") == pkg["label"]]
        if len(labeled) == 1:
            matches = labeled
        else:
            ids = ", ".join(str(v.get("id")) for v in matches)
            raise ImportError34(
                f"项目内存在多个匹配 {pkg['label']} 的 READY 版本（id: {ids}），无法确定复用目标"
            )
    return matches[0]


# ---------------------------------------------------------------------------
# 包导入
# ---------------------------------------------------------------------------


def verify_delivery_files(data_dir: Path, pkg: dict[str, Any], snapshot_path: Path) -> Path:
    delivery_dir = data_dir / DELIVERY_REL
    zip_path = require_file(delivery_dir / pkg["zip"], f"交付包 {pkg['zip']}")
    zip_sha = sha256_file(zip_path)
    if zip_sha != pkg["zip_sha256"]:
        raise ImportError34(
            f"{zip_path.name} 哈希不符：期望 {pkg['zip_sha256']}，实际 {zip_sha}"
        )
    try:
        with zipfile.ZipFile(zip_path) as archive:
            names = archive.namelist()
            if "catalog.json" not in names:
                raise ImportError34(f"{zip_path.name} 根目录缺少 catalog.json")
            catalog_bytes = archive.read("catalog.json")
    except zipfile.BadZipFile as error:
        raise ImportError34(f"{zip_path.name} 不是有效 ZIP: {error}") from error
    catalog_sha = sha256_hex(catalog_bytes)
    if catalog_sha != pkg["catalog_sha256"]:
        raise ImportError34(
            f"{zip_path.name} 内 catalog.json 哈希不符：期望 {pkg['catalog_sha256']}，实际 {catalog_sha}"
        )
    snapshot_sha = sha256_file(snapshot_path)
    if snapshot_sha != SNAPSHOT_SHA256:
        raise ImportError34(
            f"钻孔快照哈希不符：期望 {SNAPSHOT_SHA256}，实际 {snapshot_sha}（注意保持 CRLF 原始字节）"
        )
    return zip_path


def import_package(
    api: Api,
    project_id: str,
    zip_path: Path,
    snapshot_path: Path,
    pkg: dict[str, Any],
) -> tuple[dict[str, Any], dict[str, Any]]:
    log(f"导入 {zip_path.name}：label={pkg['label']}（ZIP 原件 + 12 孔快照 multipart）")
    with zip_path.open("rb") as zip_handle, snapshot_path.open("rb") as snapshot_handle:
        payload = api.json(
            "POST",
            f"/projects/{project_id}/package-imports",
            expected=(200, 201),
            data={"label": pkg["label"]},
            files=[
                ("archive", (zip_path.name, zip_handle, "application/zip")),
                ("boreholeSnapshot", ("snapshot.json", snapshot_handle, "application/json")),
            ],
            timeout=IMPORT_TIMEOUT,
        )
    data = payload.get("data") or {}
    status = data.get("status")
    if status != "SUCCESS":
        raise ImportError34(f"{pkg['label']} 导入响应 status={status!r}，期望 SUCCESS")
    version = data.get("version")
    if not isinstance(version, dict) or not version.get("id"):
        raise ImportError34(f"{pkg['label']} 导入响应缺少 data.version.id: {str(payload)[:600]}")
    verify_version_identity(version, pkg, what=f"{pkg['label']} 导入返回版本")

    warnings = list(data.get("warnings") or [])
    shared = [w for w in warnings if "shared_geometry=true" in str(w)]
    expected_shared = int(pkg["shared_warnings"])
    if len(shared) != expected_shared:
        raise ImportError34(
            f"{pkg['label']} 导入 warnings 中 shared_geometry=true 共 {len(shared)} 条，"
            f"期望 {expected_shared} 条；实际 warnings: {warnings}"
        )
    if expected_shared == 0 and warnings:
        log(f"[提示] {pkg['label']} 非 shared 警告 {len(warnings)} 条: {warnings}")
    log(
        f"{pkg['label']} 导入完成：versionId={version.get('id')} versionNo={version.get('versionNo')} "
        f"reused={data.get('reused')} warnings={len(warnings)} shared={len(shared)}"
    )
    return version, {
        "status": status,
        "reused": bool(data.get("reused")),
        "warnings": warnings,
        "sharedWarnings": len(shared),
    }


# ---------------------------------------------------------------------------
# MySQL（docker exec）
# ---------------------------------------------------------------------------


def run_mysql(args: argparse.Namespace, sql: str) -> str:
    container = str(args.mysql_container).strip()
    if not container or container.lower() == "none":
        raise ImportError34("--mysql-container 不能为空或 none（资源补齐需要访问 MySQL）")
    command = [
        "docker",
        "exec",
        "-i",
        "-e",
        "MYSQL_PWD",
        container,
        "mysql",
        f"-u{args.mysql_user}",
        "--default-character-set=utf8mb4",
        "-N",
        "-B",
        args.mysql_db,
    ]
    env = os.environ.copy()
    env["MYSQL_PWD"] = str(args.mysql_password)
    try:
        completed = subprocess.run(
            command,
            input=sql.encode("utf-8"),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=MYSQL_TIMEOUT,
            env=env,
            check=False,
        )
    except FileNotFoundError as error:
        raise ImportError34("找不到 docker 命令；资源补齐需要通过 docker exec 访问 MySQL") from error
    except subprocess.TimeoutExpired as error:
        raise ImportError34(f"docker exec mysql 执行超时（{MYSQL_TIMEOUT} 秒）") from error
    stdout = completed.stdout.decode("utf-8", "replace")
    stderr = completed.stderr.decode("utf-8", "replace")
    if completed.returncode != 0:
        raise ImportError34(
            f"MySQL SQL 执行失败（exit={completed.returncode}）: "
            f"{stderr.strip()[:1200] or stdout.strip()[:1200]}"
        )
    if "ERROR " in stderr or "ERROR " in stdout:
        raise ImportError34(f"MySQL 输出包含错误: {(stderr or stdout).strip()[:1200]}")
    return stdout


def query_log_segment_counts(args: argparse.Namespace) -> dict[str, int]:
    sql = (
        "SELECT model_version_id, COUNT(*) FROM borehole_log_segments "
        "GROUP BY model_version_id ORDER BY model_version_id;\n"
    )
    output = run_mysql(args, sql)
    counts: dict[str, int] = {}
    for line in output.splitlines():
        parts = line.strip().split("\t")
        if len(parts) < 2:
            continue
        try:
            counts[str(parts[0])] = int(parts[1])
        except ValueError:
            continue
    return counts


def detect_resource_source(
    api: Api, project_id: str, versions: list[dict[str, Any]]
) -> dict[str, Any]:
    ready = sorted(
        (v for v in versions if v.get("state") == "READY"),
        key=lambda v: int(v.get("versionNo") or 0),
    )
    matches: list[tuple[dict[str, Any], int, int]] = []
    for version in ready:
        vid = str(version.get("id"))
        holes, segments = borehole_counts(api, project_id, vid)
        if (holes, segments) == (RESOURCE_SOURCE_HOLES, RESOURCE_SOURCE_SEGMENTS):
            matches.append((version, holes, segments))
    if not matches:
        details = ", ".join(
            f"{v.get('id')}:{borehole_counts(api, project_id, str(v.get('id')))}" for v in ready
        )
        raise ImportError34(
            f"项目 {project_id} 内未找到资源源版本（READY 且快照 {RESOURCE_SOURCE_HOLES} 孔 / "
            f"{RESOURCE_SOURCE_SEGMENTS} 段）；现有 READY 版本: {details or '(无)'}"
        )
    chosen, holes, segments = matches[0]
    if len(matches) > 1:
        log(f"[提示] 存在 {len(matches)} 个 182/765 资源源版本，选用 versionNo 最小的 {chosen.get('id')}")
    log(f"资源源版本 id={chosen.get('id')}（{holes} 孔 / {segments} 段）")
    return chosen


def detect_baseline_log_version(
    args: argparse.Namespace,
    versions: list[dict[str, Any]],
    active_version_id: str | None,
) -> dict[str, Any]:
    counts = query_log_segment_counts(args)
    candidates = [
        v for v in versions if counts.get(str(v.get("id")), 0) == BASELINE_LOG_SEGMENTS
    ]
    if not candidates:
        raise ImportError34(
            f"未找到 borehole_log_segments 含 {BASELINE_LOG_SEGMENTS} 行的基线版本；"
            f"当前分布: {counts or '(空)'}"
        )
    chosen: dict[str, Any] | None = None
    if active_version_id:
        chosen = next((v for v in candidates if str(v.get("id")) == str(active_version_id)), None)
    if chosen is None:
        package_catalogs = {p["catalog_sha256"] for p in PACKAGE_PLAN}
        non_target = [
            v for v in candidates if norm_sha(v.get("catalogSha256")) not in package_catalogs
        ]
        pool = non_target or candidates
        chosen = min(pool, key=lambda v: int(v.get("versionNo") or 0))
    log(
        f"层段基线版本 id={chosen.get('id')}（含 {BASELINE_LOG_SEGMENTS} 条 borehole_log_segments）"
    )
    return chosen


def register_resource(
    args: argparse.Namespace,
    project_id: str,
    new_version_id: str,
    source_version_id: str,
    baseline_version_id: str,
) -> dict[str, Any]:
    for name, value in (
        ("project_id", project_id),
        ("new_version_id", new_version_id),
        ("source_version_id", source_version_id),
        ("baseline_version_id", baseline_version_id),
    ):
        if not str(value).isdigit():
            raise ImportError34(f"{name} 不是数字 ID: {value!r}")
    p, new_v, src_v, base_v = (int(project_id), int(new_version_id),
                               int(source_version_id), int(baseline_version_id))
    sql = f"""
INSERT INTO borehole_resource_sources (project_id, model_version_id, source_version_id)
SELECT {p}, {new_v}, {src_v}
WHERE NOT EXISTS (SELECT 1 FROM borehole_resource_sources r WHERE r.model_version_id={new_v});
SELECT ROW_COUNT();

INSERT INTO borehole_log_segments
  (model_version_id, borehole_id, sequence_no, layer_name, asset_code,
   top_depth_m, bottom_depth_m, surface_z_m, source_ref)
SELECT {new_v}, old.borehole_id, old.sequence_no, old.layer_name,
       old.asset_code, old.top_depth_m, old.bottom_depth_m, old.surface_z_m, old.source_ref
FROM borehole_log_segments old
WHERE old.model_version_id = {base_v}
  AND NOT EXISTS (SELECT 1 FROM borehole_log_segments cur WHERE cur.model_version_id={new_v});
SELECT ROW_COUNT();

SELECT COUNT(*) FROM borehole_resource_sources WHERE model_version_id={new_v};
SELECT COUNT(*) FROM borehole_log_segments WHERE model_version_id={new_v};
"""
    output = run_mysql(args, sql)
    numbers: list[int] = []
    for line in output.splitlines():
        text = line.strip()
        if not text:
            continue
        try:
            numbers.append(int(text.split("\t")[0]))
        except ValueError:
            continue
    if len(numbers) < 4:
        raise ImportError34(f"解析 MySQL 行数结果失败: {output!r}")
    resource_inserted, segments_inserted, resource_rows, segment_rows = numbers[-4:]
    if resource_rows != 1:
        raise ImportError34(
            f"版本 {new_version_id} 的 borehole_resource_sources 行为 {resource_rows}，期望 1"
        )
    if segment_rows != RESOURCE_SEGMENTS:
        raise ImportError34(
            f"版本 {new_version_id} 的 borehole_log_segments 行为 {segment_rows}，"
            f"期望 {RESOURCE_SEGMENTS}"
        )
    log(
        f"版本 {new_version_id} 资源 SQL 完成：resource +{resource_inserted}，"
        f"segments +{segments_inserted}（现 {resource_rows} / {segment_rows}）"
    )
    return {
        "sourceVersionId": str(source_version_id),
        "baselineLogVersionId": str(baseline_version_id),
        "resourceInserted": resource_inserted,
        "segmentsInserted": segments_inserted,
        "resourceRows": resource_rows,
        "segmentRows": segment_rows,
    }


# ---------------------------------------------------------------------------
# 附属模型
# ---------------------------------------------------------------------------


def aux_rows_match(rows: list[dict[str, Any]], version_id: str) -> bool:
    if len(rows) != 2:
        return False
    by_kind: dict[str, list[dict[str, Any]]] = {}
    for row in rows:
        by_kind.setdefault(str(row.get("kind")), []).append(row)
    if set(by_kind) != set(AUX_FINGERPRINTS):
        return False
    for kind, fingerprint in AUX_FINGERPRINTS.items():
        entries = by_kind.get(kind, [])
        if len(entries) != 1:
            return False
        row = entries[0]
        if norm_sha(row.get("fileSha256")) != fingerprint:
            return False
        if norm_sha(row.get("alignmentSha256")) != AUX_ALIGNMENT_SHA256:
            return False
        if str(row.get("modelVersionId")) != str(version_id):
            return False
        try:
            shift = float(row.get("shiftM"))
        except (TypeError, ValueError):
            return False
        if abs(shift - SHIFT_M) > 1e-9:
            return False
        if row.get("shiftApplied") is not True:
            return False
    return True


def ensure_auxiliary_models(
    api: Api, project_id: str, version_id: str, data_dir: Path
) -> tuple[list[dict[str, Any]], str]:
    path = f"/projects/{project_id}/versions/{version_id}/auxiliary-models"
    existing = api.data("GET", path)
    if not isinstance(existing, list):
        raise ImportError34("GET auxiliary-models 响应 data 不是数组")
    if aux_rows_match(existing, version_id):
        log(f"版本 {version_id} 附属模型已登记且指纹一致，跳过（2 条）")
        return existing, "reused"

    entries: list[tuple[str, str, Path, str]] = []
    for field, (filename, relative, content_type) in AUX_FILES.items():
        file_path = require_file(data_dir / relative, f"附属模型 {relative}")
        entries.append((field, filename, file_path, content_type))
    log(f"版本 {version_id} 登记附属模型：roadway / workingFace / alignment（+{SHIFT_M} m）")
    with contextlib.ExitStack() as stack:
        parts = []
        for field, filename, file_path, content_type in entries:
            handle = stack.enter_context(file_path.open("rb"))
            parts.append((field, (filename, handle, content_type)))
        api.data("POST", path, expected=(200, 201), files=parts, timeout=600)

    final_rows = api.data("GET", path)
    if not isinstance(final_rows, list) or not aux_rows_match(final_rows, version_id):
        raise ImportError34(
            "附属模型登记后校验失败：需要 roadway/workingFace 两条、"
            f"shiftM≈{SHIFT_M}、shiftApplied=true 且文件/配准哈希匹配；"
            f"实际: {json.dumps(final_rows, ensure_ascii=False)[:1000]}"
        )
    log(f"版本 {version_id} 附属模型校验通过：2 条（roadway / workingFace，shiftM={SHIFT_M}）")
    return final_rows, "registered" if not existing else "reused"


# ---------------------------------------------------------------------------
# 沉陷场
# ---------------------------------------------------------------------------


def load_settlement_artifacts(
    data_dir: Path, pkg: dict[str, Any]
) -> dict[str, Any]:
    out_dir = data_dir / "settlement" / pkg["settlement_dir"]
    manifest_path = require_file(out_dir / "manifest.json", f"沉陷场 manifest（{out_dir}）")
    data_path = require_file(out_dir / "settlement_field.bin", f"沉陷场 bin（{out_dir}）")
    npz_path = require_file(out_dir / "settlement_field.npz", f"沉陷场 npz（{out_dir}）")

    manifest_bytes = manifest_path.read_bytes()
    try:
        manifest = json.loads(manifest_bytes.decode("utf-8"))
    except ValueError as error:
        raise ImportError34(f"沉陷场 manifest JSON 解析失败: {manifest_path}: {error}") from error

    manifest_sha = sha256_hex(manifest_bytes)
    data_sha = sha256_file(data_path)
    npz_sha = sha256_file(npz_path)
    if manifest.get("fieldName") != SETTLEMENT_FIELD_NAME:
        raise ImportError34(
            f"{out_dir} manifest.fieldName={manifest.get('fieldName')!r}，期望 {SETTLEMENT_FIELD_NAME}"
        )
    if manifest.get("dataKind") != "simulated":
        raise ImportError34(f"{out_dir} manifest.dataKind 不是 simulated")
    stages = manifest.get("stages") or []
    layers = manifest.get("layers") or []
    if len(stages) != SETTLEMENT_STAGE_COUNT or len(layers) != SETTLEMENT_LAYER_COUNT:
        raise ImportError34(
            f"{out_dir} manifest 阶段/对象数为 {len(stages)}/{len(layers)}，"
            f"期望 {SETTLEMENT_STAGE_COUNT}/{SETTLEMENT_LAYER_COUNT}"
        )
    catalog_sha = norm_sha((manifest.get("modelPackage") or {}).get("catalogSha256"))
    if catalog_sha != pkg["catalog_sha256"]:
        raise ImportError34(
            f"{out_dir} manifest catalogSha256={catalog_sha or '(空)'}，"
            f"与 {pkg['label']} 的 {pkg['catalog_sha256']} 不一致"
        )
    declared_data_sha = norm_sha((manifest.get("data") or {}).get("sha256"))
    if declared_data_sha != data_sha:
        raise ImportError34(
            f"{out_dir} manifest.data.sha256={declared_data_sha or '(空)'} 与 bin 实际 {data_sha} 不一致"
        )
    total_vertices = sum(int(layer.get("vertexCount") or 0) for layer in layers)
    if total_vertices != int(pkg["settlement_vertices"]):
        raise ImportError34(
            f"{out_dir} 逐对象顶点数和为 {total_vertices}，期望 {pkg['settlement_vertices']}"
        )
    return {
        "outDir": out_dir.as_posix(),
        "manifestPath": manifest_path,
        "dataPath": data_path,
        "npzPath": npz_path,
        "manifest": manifest,
        "manifestSha256": manifest_sha,
        "dataSha256": data_sha,
        "npzSha256": npz_sha,
        "stageCount": len(stages),
        "layerCount": len(layers),
        "vertexCount": total_vertices,
    }


def settlement_field_matches(field: dict[str, Any], artifacts: dict[str, Any]) -> bool:
    return (
        field.get("fieldName") == SETTLEMENT_FIELD_NAME
        and field.get("dataKind") == "simulated"
        and int(field.get("stageCount") or 0) == artifacts["stageCount"]
        and int(field.get("layerCount") or 0) == artifacts["layerCount"]
        and int(field.get("vertexCount") or 0) == artifacts["vertexCount"]
        and norm_sha(field.get("manifestSha256")) == artifacts["manifestSha256"]
        and norm_sha(field.get("dataSha256")) == artifacts["dataSha256"]
        and norm_sha(field.get("npzSha256")) == artifacts["npzSha256"]
    )


def verify_settlement_etag(
    api: Api, path: str, field_id: str, artifacts: dict[str, Any]
) -> dict[str, Any]:
    manifest_url = f"{path}/{field_id}/manifest"
    data_url = f"{path}/{field_id}/data"
    manifest_response = api.request("GET", manifest_url, expected=(200,), timeout=60)
    manifest_etag = manifest_response.headers.get("ETag", "")
    data_response = api.request("GET", data_url, expected=(200,), timeout=120)
    data_etag = data_response.headers.get("ETag", "")
    manifest_etag_value = manifest_etag.strip().strip('"')
    data_etag_value = data_etag.strip().strip('"')
    if manifest_etag_value != artifacts["manifestSha256"]:
        raise ImportError34(
            f"沉陷场 {field_id} manifest ETag={manifest_etag!r}，"
            f"期望 {artifacts['manifestSha256']}"
        )
    if data_etag_value != artifacts["dataSha256"]:
        raise ImportError34(
            f"沉陷场 {field_id} data ETag={data_etag!r}，期望 {artifacts['dataSha256']}"
        )
    manifest_304 = api.request(
        "GET", manifest_url, expected=(304,), headers={"If-None-Match": manifest_etag}, timeout=60
    ).status_code
    data_304 = api.request(
        "GET", data_url, expected=(304,), headers={"If-None-Match": data_etag}, timeout=120
    ).status_code
    return {
        "manifestEtag": manifest_etag,
        "dataEtag": data_etag,
        "manifest304": manifest_304,
        "data304": data_304,
    }


def ensure_settlement_field(
    api: Api,
    project_id: str,
    version_id: str,
    data_dir: Path,
    pkg: dict[str, Any],
) -> tuple[dict[str, Any], str, dict[str, Any]]:
    artifacts = load_settlement_artifacts(data_dir, pkg)
    path = f"/projects/{project_id}/versions/{version_id}/settlement-fields"
    fields = api.data("GET", path)
    if not isinstance(fields, list):
        raise ImportError34("GET settlement-fields 响应 data 不是数组")
    existing = next((f for f in fields if f.get("fieldName") == SETTLEMENT_FIELD_NAME), None)
    if existing is not None:
        if not settlement_field_matches(existing, artifacts):
            raise ImportError34(
                f"版本 {version_id} 已存在同名沉陷场 {SETTLEMENT_FIELD_NAME} 但内容与 "
                f"{artifacts['outDir']} 不一致（服务端哈希不同），拒绝覆盖；"
                f"实际: {json.dumps(existing, ensure_ascii=False)[:800]}"
            )
        etag_info = verify_settlement_etag(api, path, str(existing.get("id")), artifacts)
        log(
            f"版本 {version_id} 沉陷场 {SETTLEMENT_FIELD_NAME} 已登记且哈希一致，跳过"
            f"（id={existing.get('id')}，{artifacts['stageCount']}/{artifacts['layerCount']}/"
            f"{artifacts['vertexCount']} 顶点）"
        )
        return existing, "reused", etag_info

    log(
        f"版本 {version_id} 登记沉陷场 {SETTLEMENT_FIELD_NAME}（{artifacts['stageCount']} 阶段 / "
        f"{artifacts['layerCount']} 对象 / {artifacts['vertexCount']} 顶点，模拟数据）"
    )
    with contextlib.ExitStack() as stack:
        manifest_handle = stack.enter_context(artifacts["manifestPath"].open("rb"))
        data_handle = stack.enter_context(artifacts["dataPath"].open("rb"))
        npz_handle = stack.enter_context(artifacts["npzPath"].open("rb"))
        payload = api.json(
            "POST",
            path,
            expected=(200, 201),
            data={"fieldName": SETTLEMENT_FIELD_NAME},
            files=[
                ("manifest", ("manifest.json", manifest_handle, "application/json")),
                ("data", ("settlement_field.bin", data_handle, "application/octet-stream")),
                ("npz", ("settlement_field.npz", npz_handle, "application/octet-stream")),
            ],
            timeout=600,
        )
    body = payload.get("data") or {}
    field = body.get("field")
    if not isinstance(field, dict):
        raise ImportError34(f"登记沉陷场响应缺少 data.field: {str(payload)[:600]}")
    if not settlement_field_matches(field, artifacts):
        raise ImportError34(
            "登记沉陷场返回结果与本地生成物不一致: "
            + json.dumps(field, ensure_ascii=False)[:1000]
        )
    saved_fields = api.data("GET", path)
    saved = next(
        (f for f in (saved_fields or []) if f.get("fieldName") == SETTLEMENT_FIELD_NAME), None
    )
    if saved is None or not settlement_field_matches(saved, artifacts):
        raise ImportError34("沉陷场登记后回读校验失败")
    etag_info = verify_settlement_etag(api, path, str(saved.get("id")), artifacts)
    log(
        f"版本 {version_id} 沉陷场校验通过：id={saved.get('id')} "
        f"dataKind={saved.get('dataKind')} stageCount={saved.get('stageCount')} "
        f"layerCount={saved.get('layerCount')} vertexCount={saved.get('vertexCount')} "
        f"ETag/304 通过"
    )
    return saved, "registered", etag_info


# ---------------------------------------------------------------------------
# 最终断言
# ---------------------------------------------------------------------------


def assert_assets(api: Api, project_id: str, version_id: str) -> list[str]:
    assets = api.data("GET", f"/projects/{project_id}/versions/{version_id}/assets")
    if not isinstance(assets, list):
        raise ImportError34("GET assets 响应 data 不是数组")
    codes = [str(asset.get("code")) for asset in assets]
    if tuple(codes) != EXPECTED_CODES:
        raise ImportError34(
            f"版本 {version_id} 资产 {len(assets)} 条，codes={codes}，期望 {list(EXPECTED_CODES)}"
        )
    return codes


def final_version_checks(
    api: Api,
    args: argparse.Namespace,
    project_id: str,
    version_id: str,
    pkg: dict[str, Any],
    artifacts: dict[str, Any] | None,
) -> dict[str, Any]:
    version = get_version(api, project_id, version_id)
    verify_version_identity(version, pkg, what=f"{pkg['label']} 最终版本")
    codes = assert_assets(api, project_id, version_id)
    roots = api.data("GET", f"/projects/{project_id}/versions/{version_id}/boreholes")
    snap_holes = len(roots) if isinstance(roots, list) else -1
    snap_segments = (
        sum(len(h.get("segments") or []) for h in roots) if isinstance(roots, list) else -1
    )
    if (snap_holes, snap_segments) != (SNAPSHOT_HOLES, SNAPSHOT_SEGMENTS):
        raise ImportError34(
            f"版本 {version_id} 快照钻孔为 {snap_holes} 孔 / {snap_segments} 段，"
            f"期望 {SNAPSHOT_HOLES}/{SNAPSHOT_SEGMENTS}"
        )

    result: dict[str, Any] = {
        "versionId": str(version_id),
        "versionNo": version.get("versionNo"),
        "label": version.get("label"),
        "state": version.get("state"),
        "catalogSha256": norm_sha(version.get("catalogSha256")),
        "packageManifestSha256": norm_sha(version.get("packageManifestSha256")),
        "boreholeSnapshotSha256": norm_sha(version.get("boreholeSnapshotSha256")),
        "assets": {"count": len(codes), "codes": codes},
        "boreholes": {"holes": snap_holes, "segments": snap_segments},
    }

    if not args.skip_resource:
        res_holes, res_segments = borehole_counts(api, project_id, version_id, scope="RESOURCE")
        if (res_holes, res_segments) != (RESOURCE_HOLES, RESOURCE_SEGMENTS):
            raise ImportError34(
                f"版本 {version_id} RESOURCE 钻孔为 {res_holes} 孔 / {res_segments} 段，"
                f"期望 {RESOURCE_HOLES}/{RESOURCE_SEGMENTS}"
            )
        result["resourceBoreholes"] = {"scope": "RESOURCE", "holes": res_holes,
                                       "segments": res_segments}
    else:
        result["resourceBoreholes"] = {"skipped": True}

    if not args.skip_aux:
        aux_rows = api.data("GET", f"/projects/{project_id}/versions/{version_id}/auxiliary-models")
        if not isinstance(aux_rows, list) or not aux_rows_match(aux_rows, version_id):
            raise ImportError34(
                f"版本 {version_id} 附属模型不符合预期: "
                f"{json.dumps(aux_rows, ensure_ascii=False)[:800]}"
            )
        result["auxiliaryModels"] = {
            "count": len(aux_rows),
            "kinds": sorted(str(row.get("kind")) for row in aux_rows),
            "shiftM": SHIFT_M,
            "shiftApplied": True,
        }
    else:
        result["auxiliaryModels"] = {"skipped": True}

    if not args.skip_settlement:
        assert artifacts is not None
        fields = api.data(
            "GET", f"/projects/{project_id}/versions/{version_id}/settlement-fields"
        )
        field = (
            next((f for f in fields if f.get("fieldName") == SETTLEMENT_FIELD_NAME), None)
            if isinstance(fields, list) else None
        )
        if field is None or not settlement_field_matches(field, artifacts):
            raise ImportError34(
                f"版本 {version_id} 未找到匹配的沉陷场 {SETTLEMENT_FIELD_NAME}: "
                f"{json.dumps(fields, ensure_ascii=False)[:800]}"
            )
        result["settlementField"] = {
            "count": 1,
            "id": str(field.get("id")),
            "fieldName": field.get("fieldName"),
            "dataKind": field.get("dataKind"),
            "stageCount": field.get("stageCount"),
            "layerCount": field.get("layerCount"),
            "vertexCount": field.get("vertexCount"),
            "manifestSha256": norm_sha(field.get("manifestSha256")),
            "dataSha256": norm_sha(field.get("dataSha256")),
            "npzSha256": norm_sha(field.get("npzSha256")),
        }
    else:
        result["settlementField"] = {"skipped": True}
    return result


# ---------------------------------------------------------------------------
# 入口
# ---------------------------------------------------------------------------


def default_password() -> str:
    return (
        os.environ.get("DEMO_ADMIN_PASSWORD")
        or os.environ.get("ADMIN_PASSWORD")
        or "Admin@12345"
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="导入 ch34 12-20 两套 hybrid 包并各建 READY 新版本（默认不发布、幂等）",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument("--base-url", default="http://127.0.0.1:18080/api/v1",
                        help="Java API 根地址（含 /api/v1）")
    parser.add_argument("--username", default=os.environ.get("DEMO_ADMIN") or "admin",
                        help="管理员用户名（默认环境变量 DEMO_ADMIN 或 admin）")
    parser.add_argument("--password", default=default_password(),
                        help="管理员密码（默认环境变量 DEMO_ADMIN_PASSWORD / ADMIN_PASSWORD 或 Admin@12345）")
    parser.add_argument("--project-id", default=None,
                        help="目标项目 ID（必须已存在，默认本地 7；省略时按「锦界煤矿三维地质模型」或唯一项目探测）")
    parser.add_argument("--data-dir", default=str(ROOT / "deploy-data"),
                        help="deploy-data 目录")
    parser.add_argument("--mysql-container", default="geomine3d-java-mysql",
                        help="执行 SQL 的 MySQL 容器名")
    parser.add_argument("--mysql-user", default="geomine3d", help="MySQL 用户名")
    parser.add_argument("--mysql-password", default="geomine3d",
                        help="MySQL 密码（通过 MYSQL_PWD 环境变量传入 docker exec）")
    parser.add_argument("--mysql-db", default="geomine3d", help="MySQL 数据库名")
    parser.add_argument("--skip-resource", action="store_true",
                        help="跳过 182 孔资源 SQL 补齐与 RESOURCE 断言")
    parser.add_argument("--skip-aux", action="store_true",
                        help="跳过巷道/工作面/配准附属模型登记与断言")
    parser.add_argument("--skip-settlement", action="store_true",
                        help="跳过模拟沉陷场登记与断言")
    parser.add_argument("--publish", action="store_true",
                        help="显式发布新版本（默认不发布，本任务不使用）")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    data_dir = resolve_data_dir(args.data_dir)
    if not data_dir.is_dir():
        print(f"[失败] deploy-data 目录不存在: {data_dir}", file=sys.stderr)
        return 1

    api = Api(args.base_url)
    try:
        user = api.login(args.username, args.password)
        log(
            f"已登录 {args.base_url}（user={user.get('username')} id={user.get('id')} "
            f"role={user.get('role')}）"
        )

        project = resolve_project(api, args.project_id)
        project_id = str(project["id"])
        active_before = project.get("activeVersionId")
        active_before_str = str(active_before) if active_before is not None else None
        log(f"目标项目 id={project_id} name={project.get('name')} activeVersionId={active_before_str}")

        versions = list_versions(api, project_id)
        initial_version_ids = {str(v.get("id")) for v in versions}
        log(f"项目现有版本: {sorted(int(v) if str(v).isdigit() else v for v in initial_version_ids)}")

        snapshot_path = require_file(data_dir / SNAPSHOT_REL, "12 孔钻孔快照")
        snapshot_sha = sha256_file(snapshot_path)
        if snapshot_sha != SNAPSHOT_SHA256:
            raise ImportError34(
                f"钻孔快照哈希不符：期望 {SNAPSHOT_SHA256}，实际 {snapshot_sha}"
                "（请检查 CRLF 换行属性）"
            )

        # 预检：交付包原件、资源源版本与层段基线（任何缺失都在导入前失败）
        zip_paths: dict[str, Path] = {}
        for pkg in PACKAGE_PLAN:
            zip_paths[pkg["label"]] = verify_delivery_files(data_dir, pkg, snapshot_path)

        source_version: dict[str, Any] | None = None
        baseline_version: dict[str, Any] | None = None
        if not args.skip_resource:
            source_version = detect_resource_source(api, project_id, versions)
            baseline_version = detect_baseline_log_version(args, versions, active_before_str)
            log(
                f"资源预检通过：sourceVersionId={source_version.get('id')} "
                f"baselineLogVersionId={baseline_version.get('id')}"
            )

        publications_before = api.data("GET", f"/projects/{project_id}/version-publications")
        if not isinstance(publications_before, list):
            raise ImportError34("GET version-publications 响应 data 不是数组")
        publication_ids_before = [str(item.get("id")) for item in publications_before]

        package_summaries: list[dict[str, Any]] = []
        for pkg in PACKAGE_PLAN:
            log("=" * 70)
            log(f"处理 {pkg['zip']} → {pkg['label']}")
            versions = list_versions(api, project_id)
            existing = find_existing_package_version(versions, pkg)
            if existing is not None:
                version_id = str(existing["id"])
                verify_version_identity(existing, pkg, what=f"{pkg['label']} 已有版本")
                action = "reused"
                import_info = {
                    "status": "REUSED",
                    "reused": True,
                    "warnings": [],
                    "sharedWarnings": None,
                    "note": "复用项目内 catalogSha256 + boreholeSnapshotSha256 匹配的 READY 版本",
                }
                log(
                    f"复用已有版本 versionId={version_id} versionNo={existing.get('versionNo')} "
                    f"label={existing.get('label')}"
                )
            else:
                version, import_info = import_package(
                    api, project_id, zip_paths[pkg["label"]], snapshot_path, pkg
                )
                version_id = str(version["id"])
                action = "imported"
            version = get_version(api, project_id, version_id)
            verify_version_identity(version, pkg, what=f"{pkg['label']} 版本")
            codes = assert_assets(api, project_id, version_id)
            log(f"版本 {version_id} 资产校验通过：{codes}")

            resource_info: dict[str, Any] | None = None
            if not args.skip_resource:
                assert source_version is not None and baseline_version is not None
                resource_info = register_resource(
                    args,
                    project_id,
                    version_id,
                    str(source_version["id"]),
                    str(baseline_version["id"]),
                )
                res_holes, res_segments = borehole_counts(
                    api, project_id, version_id, scope="RESOURCE"
                )
                if (res_holes, res_segments) != (RESOURCE_HOLES, RESOURCE_SEGMENTS):
                    raise ImportError34(
                        f"版本 {version_id} RESOURCE 钻孔为 {res_holes} 孔 / {res_segments} 段，"
                        f"期望 {RESOURCE_HOLES}/{RESOURCE_SEGMENTS}"
                    )
                snap_holes, snap_segments = borehole_counts(api, project_id, version_id)
                if (snap_holes, snap_segments) != (SNAPSHOT_HOLES, SNAPSHOT_SEGMENTS):
                    raise ImportError34(
                        f"版本 {version_id} 快照钻孔被意外改动为 {snap_holes}/{snap_segments}"
                    )
                log(
                    f"版本 {version_id} 钻孔校验通过：RESOURCE {res_holes}/{res_segments}，"
                    f"快照 {snap_holes}/{snap_segments}"
                )

            aux_info: dict[str, Any] | None = None
            if not args.skip_aux:
                aux_rows, aux_action = ensure_auxiliary_models(
                    api, project_id, version_id, data_dir
                )
                aux_info = {
                    "action": aux_action,
                    "count": len(aux_rows),
                    "kinds": sorted(str(row.get("kind")) for row in aux_rows),
                    "shiftM": SHIFT_M,
                    "shiftApplied": True,
                }

            settlement_artifacts: dict[str, Any] | None = None
            settlement_field: dict[str, Any] | None = None
            settlement_action = "skipped"
            etag_info: dict[str, Any] = {}
            if not args.skip_settlement:
                settlement_artifacts = load_settlement_artifacts(data_dir, pkg)
                settlement_field, settlement_action, etag_info = ensure_settlement_field(
                    api, project_id, version_id, data_dir, pkg
                )

            checks = final_version_checks(
                api, args, project_id, version_id, pkg, settlement_artifacts
            )
            checks_after = get_version(api, project_id, version_id)
            if checks_after.get("state") != "READY":
                raise ImportError34(f"版本 {version_id} 最终状态不是 READY")

            entry: dict[str, Any] = {
                "package": pkg["zip"],
                "label": pkg["label"],
                "settlementDir": pkg["settlement_dir"],
                "action": action,
                "import": import_info,
                "checks": checks,
            }
            if resource_info is not None:
                entry["resource"] = resource_info
            if aux_info is not None:
                entry["auxiliaryModels"] = aux_info
            if settlement_field is not None:
                entry["settlementField"] = {
                    "action": settlement_action,
                    "id": str(settlement_field.get("id")),
                    "fieldName": settlement_field.get("fieldName"),
                    "dataKind": settlement_field.get("dataKind"),
                    "stageCount": settlement_field.get("stageCount"),
                    "layerCount": settlement_field.get("layerCount"),
                    "vertexCount": settlement_field.get("vertexCount"),
                    "manifestSha256": norm_sha(settlement_field.get("manifestSha256")),
                    "dataSha256": norm_sha(settlement_field.get("dataSha256")),
                    "npzSha256": norm_sha(settlement_field.get("npzSha256")),
                    **etag_info,
                }
            package_summaries.append(entry)

        project_after = api.data("GET", f"/projects/{project_id}")
        active_after = project_after.get("activeVersionId")
        active_after_str = str(active_after) if active_after is not None else None

        publications_after = api.data("GET", f"/projects/{project_id}/version-publications")
        if not isinstance(publications_after, list):
            raise ImportError34("GET version-publications 响应 data 不是数组")
        publication_ids_after = [str(item.get("id")) for item in publications_after]
        if len(publication_ids_after) != len(publication_ids_before) or set(publication_ids_after) != set(
            publication_ids_before
        ):
            raise ImportError34(
                f"未预期发布记录变化：{publication_ids_before} → {publication_ids_after}"
            )

        if args.publish:
            for entry in package_summaries:
                vid = entry["checks"]["versionId"]
                current = api.data("GET", f"/projects/{project_id}")
                revision = current.get("revision")
                if not isinstance(revision, int):
                    raise ImportError34(f"项目 revision 不是整数: {revision!r}")
                log(f"--publish：发布版本 {vid}（expectedRevision={revision}）")
                api.data(
                    "POST",
                    f"/projects/{project_id}/versions/{vid}/publish",
                    expected=(200,),
                    json_body={"expectedRevision": revision},
                )
            project_after = api.data("GET", f"/projects/{project_id}")
            active_after = project_after.get("activeVersionId")
            active_after_str = str(active_after) if active_after is not None else None
        else:
            if active_after_str != active_before_str:
                raise ImportError34(
                    f"未调用发布但 activeVersionId 发生变化：{active_before_str} → {active_after_str}"
                )
            log(f"activeVersionId 保持为 {active_before_str}（未发布）")

        versions_final = {str(v.get("id")) for v in list_versions(api, project_id)}
        created_ids = sorted(
            versions_final - initial_version_ids, key=lambda x: int(x) if x.isdigit() else 0
        )
        expected_new = {
            entry["checks"]["versionId"] for entry in package_summaries if entry["action"] == "imported"
        }
        if set(created_ids) != expected_new:
            raise ImportError34(
                f"新建版本集合 {created_ids} 与预期导入版本 {sorted(expected_new)} 不一致"
            )

        summary = {
            "ok": True,
            "baseUrl": args.base_url,
            "projectId": project_id,
            "projectName": project.get("name"),
            "activeVersionIdBefore": active_before_str,
            "activeVersionIdAfter": active_after_str,
            "published": bool(args.publish),
            "publicationsUnchanged": True,
            "createdVersionIds": created_ids,
            "resourceSourceVersionId": str(source_version.get("id")) if source_version else None,
            "baselineLogVersionId": str(baseline_version.get("id")) if baseline_version else None,
            "versionIds": [entry["checks"]["versionId"] for entry in package_summaries],
            "packages": package_summaries,
        }
        log(
            "完成："
            + "；".join(
                f"{entry['label']} → versionId={entry['checks']['versionId']} "
                f"({entry['action']})"
                for entry in package_summaries
            )
            + f"；activeVersionId={active_after_str}"
        )
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0
    except ImportError34 as error:
        print(f"[失败] {error}", file=sys.stderr)
        return 1
    except requests.RequestException as error:
        print(f"[失败] HTTP 请求失败: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

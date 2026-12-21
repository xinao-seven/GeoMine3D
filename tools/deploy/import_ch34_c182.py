#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 12-21 ch34 C182 核对版交付包（hybrid_V2）导入既有项目并建新 READY 版本（默认不发布）。

流程（全程幂等，只读/只加不删）：
  1. 按 catalogSha256 + boreholeSnapshotSha256（6dbd…）复用已有 READY 版本，
     否则以 ZIP 原件 + 12 孔快照 multipart 调用 `POST /projects/{p}/package-imports`；
  2. 幂等补齐 182 孔 / 3268 层段资源：绑定资源源版本（182 孔 / 765 段），
     从已有 3268 条日志基线版本复制层段，并仅在**新版本**对 J613 设置
     `surface_z_m=1259.34`、`collar_override_z_m=1259.34`（旧版本/旧数据不改）；
  3. 登记巷道 / 工作面 / 配准附属模型（+0.321506 m）；
  4. 登记该版本专属模拟沉陷场 `formal_8obj_pim_v1`（4 阶段 / 8 对象 / 1013770 顶点，ETag + 304）；
  5. 逐项断言并输出摘要 JSON（stdout），进度日志写 stderr；`--publish` 时才发布并可选写 .env。

脚本需要 Python 3 + requests，且能通过 `docker exec` 访问 MySQL 容器（`--mysql-container` 可覆盖）。
重复执行时版本、资源、附属模型与沉陷场均复用，SQL 插入/更新 0 行，退出码 0。

用法::

    python tools/deploy/import_ch34_c182.py \
        --base-url http://127.0.0.1:18080/api/v1 --password '<管理员密码>'

    # 发布并更新前端 env
    python tools/deploy/import_ch34_c182.py --publish --write-env backend-java/.env
"""
from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import os
import subprocess
import sys
import tempfile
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
DELIVERY_REL = "deliveries/ch34_C182_delivery_20261221"
SNAPSHOT_REL = f"{DELIVERY_REL}/attachments/snapshot.json"
ZIP_NAME = "hybrid_V2.zip"
DEFAULT_LABEL = "ch34_C182_20261221_hybrid_V2"

ZIP_SHA256 = "4bb31089ad2429794ed2b2faa000e5916938755157515fea25f0e3d8345b1ab7"
CATALOG_SHA256 = "68a0e5471956ead2f2e2b7bbf8c7af6f290a0adb0f66212cfb7942436ea786bc"
MANIFEST_SHA256 = "d767829018b6e04195ba91a5cd10adb7f1168c1af81ceec1676c2844fc35ea46"
SNAPSHOT_SHA256 = "6dbdabd62f3479176e4aadec93ff48b476983b9a6ba82cb3cc6550f6c7854d69"
ORIGIN_M = {"x": 37428072.485, "y": 4300144.085, "z": 1149.658512707515}
EXPECTED_CODES = ("L01", "L02", "U04F1", "U04F2", "U04F3", "C22", "L06", "L07")

SNAPSHOT_HOLES = 12
SNAPSHOT_SEGMENTS = 268
RESOURCE_SOURCE_SNAPSHOT_SHA256 = (
    "929eeda8dd5861b806564f408f348c316d95a06f42209cec93e213ab0c2843d2"
)
RESOURCE_SOURCE_HOLES = 182
RESOURCE_SOURCE_SEGMENTS = 765
RESOURCE_HOLES = 182
RESOURCE_SEGMENTS = 3268
BASELINE_LOG_SEGMENTS = 3268

J613_CODE = "J613"
J613_CANDIDATE_Z = 1259.34
J613_TOTAL_DEPTH = 160.67
J613_COAL31_TOP_DEPTH = 157.77
J613_COAL31_BOTTOM_DEPTH = 160.67
J613_COAL31_TOP_ELEVATION = 1101.57
J613_COAL31_BOTTOM_ELEVATION = 1098.67
ZERO_THICKNESS_CODES = ("J1303", "JB15", "JB16")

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
SETTLEMENT_VERTEX_COUNT = 1013770
SETTLEMENT_MANIFEST_SHA256 = "264ae115861768e9b5f4f7e1f0633688f898348d4905a366dc50ea7514db80d7"
SETTLEMENT_DATA_SHA256 = "70c11e8d858499fafcca1badc6a25a88272216de571b79945cbd8410592e9f80"
SETTLEMENT_NPZ_SHA256 = "dcaaabe10dd87d9e3a7636664262bc6d2dd71a62b132753c49804304e2920f20"
SETTLEMENT_DEFAULT_DIR = "settlement/ch34_C182_hybrid_V2"

HTTP_TIMEOUT = 300
IMPORT_TIMEOUT = 1800
MYSQL_TIMEOUT = 600


class ImportError34(RuntimeError):
    """部署侧 C182 导入流程的可读失败。"""


def log(message: str) -> None:
    print(f"[import-c182] {message}", file=sys.stderr)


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


def resolve_settlement_dir(data_dir: Path, raw: str | None) -> Path:
    if raw:
        return Path(raw).expanduser().resolve()
    return (data_dir / SETTLEMENT_DEFAULT_DIR).resolve()


def near(actual: float, expected: float, tolerance: float = 1e-6) -> bool:
    return abs(float(actual) - float(expected)) <= tolerance


def require_near(actual: Any, expected: float, what: str, tolerance: float = 1e-6) -> float:
    try:
        value = float(actual)
    except (TypeError, ValueError):
        raise ImportError34(f"{what} 不是数值: {actual!r}") from None
    if not near(value, expected, tolerance):
        raise ImportError34(f"{what}={value}，期望 {expected}（容差 {tolerance}）")
    return value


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
        raise ImportError34("仓库中没有项目（本脚本不新建项目；请先建库或指定 --project-id）")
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


def get_boreholes(api: Api, project_id: str, version_id: str, scope: str | None = None) -> list[dict[str, Any]]:
    path = f"/projects/{project_id}/versions/{version_id}/boreholes"
    if scope:
        path += f"?scope={scope}"
    holes = api.data("GET", path)
    if not isinstance(holes, list):
        raise ImportError34(f"GET {path} 响应 data 不是数组")
    return holes


def borehole_counts(
    api: Api, project_id: str, version_id: str, scope: str | None = None
) -> tuple[int, int]:
    holes = get_boreholes(api, project_id, version_id, scope)
    segments = sum(len(hole.get("segments") or []) for hole in holes)
    return len(holes), segments


def verify_version_identity(version: dict[str, Any], what: str = "版本") -> None:
    version_id = version.get("id")
    if version.get("state") != "READY":
        raise ImportError34(f"{what} {version_id} 状态为 {version.get('state')}，期望 READY")
    expected = {
        "catalogSha256": CATALOG_SHA256,
        "packageManifestSha256": MANIFEST_SHA256,
        "boreholeSnapshotSha256": SNAPSHOT_SHA256,
    }
    for field, want in expected.items():
        actual = norm_sha(version.get(field))
        if actual != want:
            raise ImportError34(
                f"{what} {version_id} 的 {field} 不符：期望 {want}，实际 {actual or '(空)'}"
            )
    origin = version.get("originM") or {}
    for axis, want in ORIGIN_M.items():
        require_near(origin.get(axis), want, f"{what} {version_id} 原点 {axis}")
    if not near(float(version.get("displayZScale") or 0), 20.0, 1e-9):
        raise ImportError34(f"{what} {version_id} displayZScale={version.get('displayZScale')}，期望 20")


def find_existing_package_version(
    versions: list[dict[str, Any]], label: str
) -> dict[str, Any] | None:
    matches = [
        v
        for v in versions
        if v.get("state") == "READY"
        and norm_sha(v.get("catalogSha256")) == CATALOG_SHA256
        and norm_sha(v.get("boreholeSnapshotSha256")) == SNAPSHOT_SHA256
    ]
    if not matches:
        return None
    if len(matches) > 1:
        labeled = [v for v in matches if v.get("label") == label]
        if len(labeled) == 1:
            matches = labeled
        else:
            ids = ", ".join(str(v.get("id")) for v in matches)
            raise ImportError34(
                f"项目内存在多个匹配 C182 包的 READY 版本（id: {ids}），无法确定复用目标"
            )
    return matches[0]


# ---------------------------------------------------------------------------
# 交付包 / 导入
# ---------------------------------------------------------------------------


def compute_package_manifest_sha(zip_path: Path, snapshot_sha: str) -> tuple[str, str]:
    """按 JacksonPackageManifestBuilder 的规范 JSON 复算 manifest 哈希。"""
    try:
        with zipfile.ZipFile(zip_path) as archive:
            files: list[dict[str, Any]] = []
            for info in archive.infolist():
                if info.is_dir():
                    continue
                data = archive.read(info.filename)
                files.append({
                    "path": info.filename,
                    "sha256": sha256_hex(data),
                    "sizeBytes": len(data),
                })
            catalog_bytes = archive.read("catalog.json")
    except (zipfile.BadZipFile, KeyError) as error:
        raise ImportError34(f"{zip_path.name} 读取失败: {error}") from error
    files.sort(key=lambda item: item["path"])
    catalog_sha = sha256_hex(catalog_bytes)
    manifest = {
        "schemaVersion": "1.0",
        "catalogSha256": catalog_sha,
        "boreholeSnapshotSha256": snapshot_sha,
        "files": files,
    }
    serialized = json.dumps(manifest, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return catalog_sha, sha256_hex(serialized)


def verify_delivery_files(data_dir: Path, snapshot_path: Path) -> Path:
    delivery_dir = data_dir / DELIVERY_REL
    zip_path = require_file(delivery_dir / ZIP_NAME, f"交付包 {ZIP_NAME}")
    zip_sha = sha256_file(zip_path)
    if zip_sha != ZIP_SHA256:
        raise ImportError34(f"{zip_path.name} 哈希不符：期望 {ZIP_SHA256}，实际 {zip_sha}")
    snapshot_sha = sha256_file(snapshot_path)
    if snapshot_sha != SNAPSHOT_SHA256:
        raise ImportError34(
            f"钻孔快照哈希不符：期望 {SNAPSHOT_SHA256}，实际 {snapshot_sha}（注意保持 CRLF 原始字节）"
        )
    catalog_sha, manifest_sha = compute_package_manifest_sha(zip_path, snapshot_sha)
    if catalog_sha != CATALOG_SHA256:
        raise ImportError34(f"{ZIP_NAME} 内 catalog.json 哈希不符：期望 {CATALOG_SHA256}，实际 {catalog_sha}")
    if manifest_sha != MANIFEST_SHA256:
        raise ImportError34(
            f"{ZIP_NAME} 包清单哈希不符：期望 {MANIFEST_SHA256}，实际 {manifest_sha}"
        )
    return zip_path


def import_package(
    api: Api,
    project_id: str,
    zip_path: Path,
    snapshot_path: Path,
    label: str,
) -> tuple[dict[str, Any], dict[str, Any]]:
    log(f"导入 {zip_path.name}：label={label}（ZIP 原件 + 12 孔快照 multipart）")
    with zip_path.open("rb") as zip_handle, snapshot_path.open("rb") as snapshot_handle:
        payload = api.json(
            "POST",
            f"/projects/{project_id}/package-imports",
            expected=(200, 201),
            data={"label": label},
            files=[
                ("archive", (zip_path.name, zip_handle, "application/zip")),
                ("boreholeSnapshot", ("snapshot.json", snapshot_handle, "application/json")),
            ],
            timeout=IMPORT_TIMEOUT,
        )
    data = payload.get("data") or {}
    status = data.get("status")
    if status != "SUCCESS":
        raise ImportError34(f"{label} 导入响应 status={status!r}，期望 SUCCESS")
    version = data.get("version")
    if not isinstance(version, dict) or not version.get("id"):
        raise ImportError34(f"{label} 导入响应缺少 data.version.id: {str(payload)[:600]}")
    verify_version_identity(version, what=f"{label} 导入返回版本")
    warnings = list(data.get("warnings") or [])
    log(
        f"{label} 导入完成：versionId={version.get('id')} versionNo={version.get('versionNo')} "
        f"reused={data.get('reused')} warnings={len(warnings)}"
    )
    return version, {
        "status": status,
        "reused": bool(data.get("reused")),
        "warnings": warnings,
    }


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


def parse_keyed_rows(output: str, what: str) -> dict[str, str]:
    rows: dict[str, str] = {}
    for line in output.splitlines():
        parts = line.strip().split("\t")
        if len(parts) >= 2:
            rows[parts[0]] = parts[1]
    if not rows:
        raise ImportError34(f"解析 MySQL {what} 结果失败: {output!r}")
    return rows


def query_log_segment_counts(args: argparse.Namespace) -> dict[int, int]:
    sql = (
        "SELECT model_version_id, COUNT(*) FROM borehole_log_segments "
        "GROUP BY model_version_id ORDER BY model_version_id;\n"
    )
    counts: dict[int, int] = {}
    for line in run_mysql(args, sql).splitlines():
        parts = line.strip().split("\t")
        if len(parts) < 2:
            continue
        try:
            counts[int(parts[0])] = int(parts[1])
        except ValueError:
            continue
    return counts


def query_bindings(args: argparse.Namespace) -> dict[int, int]:
    sql = (
        "SELECT model_version_id, source_version_id FROM borehole_resource_sources "
        "ORDER BY model_version_id;\n"
    )
    bindings: dict[int, int] = {}
    for line in run_mysql(args, sql).splitlines():
        parts = line.strip().split("\t")
        if len(parts) < 2:
            continue
        try:
            bindings[int(parts[0])] = int(parts[1])
        except ValueError:
            continue
    return bindings


def detect_resource_source(
    api: Api, project_id: str, versions: list[dict[str, Any]]
) -> dict[str, Any]:
    ready = sorted(
        (v for v in versions if v.get("state") == "READY"),
        key=lambda v: int(v.get("versionNo") or 0),
    )
    matches: list[dict[str, Any]] = []
    details: list[str] = []
    for version in ready:
        vid = str(version.get("id"))
        holes, segments = borehole_counts(api, project_id, vid)
        snap = norm_sha(version.get("boreholeSnapshotSha256"))
        if snap == RESOURCE_SOURCE_SNAPSHOT_SHA256 and (holes, segments) == (
            RESOURCE_SOURCE_HOLES,
            RESOURCE_SOURCE_SEGMENTS,
        ):
            matches.append(version)
        elif holes == RESOURCE_SOURCE_HOLES:
            details.append(
                f"{vid}:{holes}孔/{segments}段 snapshot={snap[:12] or '(空)'}"
            )
    if not matches:
        raise ImportError34(
            f"项目 {project_id} 内未找到资源源版本（READY、{RESOURCE_SOURCE_HOLES} 孔 / "
            f"{RESOURCE_SOURCE_SEGMENTS} 段、快照 {RESOURCE_SOURCE_SNAPSHOT_SHA256[:12]}…）；"
            f"现有 182 孔候选: {details or '(无)'}"
        )
    chosen = matches[0]
    if len(matches) > 1:
        log(f"[提示] 存在 {len(matches)} 个资源源版本，选用 versionNo 最小的 {chosen.get('id')}")
    log(
        f"资源源版本 id={chosen.get('id')} versionNo={chosen.get('versionNo')}"
        f"（{RESOURCE_SOURCE_HOLES} 孔 / {RESOURCE_SOURCE_SEGMENTS} 段）"
    )
    return chosen


def detect_baseline_log_version(
    args: argparse.Namespace,
    versions: list[dict[str, Any]],
    target_version_id: str,
    source_version_id: str,
    active_version_id: str | None,
) -> dict[str, Any]:
    counts = query_log_segment_counts(args)
    bindings = query_bindings(args)
    src_int = int(source_version_id)
    target_int = int(target_version_id)
    details = ", ".join(
        f"{v.get('id')}:logs={counts.get(int(v.get('id')), 0)}"
        f"/source={bindings.get(int(v.get('id')), '-')}"
        for v in versions
    )
    candidates = [
        v
        for v in versions
        if int(v.get("id")) != target_int
        and counts.get(int(v.get("id")), 0) == BASELINE_LOG_SEGMENTS
        and bindings.get(int(v.get("id"))) == src_int
    ]
    if not candidates:
        raise ImportError34(
            f"未找到含 {BASELINE_LOG_SEGMENTS} 条 borehole_log_segments 且绑定资源源 {source_version_id} "
            f"的基线版本；当前分布: {details or '(空)'}"
        )
    non_c182 = [
        v for v in candidates if norm_sha(v.get("catalogSha256")) != CATALOG_SHA256
    ]
    pool = non_c182 or candidates
    chosen: dict[str, Any] | None = None
    if active_version_id:
        chosen = next(
            (v for v in pool if str(v.get("id")) == str(active_version_id)), None
        )
    if chosen is None:
        chosen = min(pool, key=lambda v: int(v.get("versionNo") or 0))
    log(
        f"层段基线版本 id={chosen.get('id')} versionNo={chosen.get('versionNo')}"
        f"（含 {BASELINE_LOG_SEGMENTS} 条日志，绑定资源源 {source_version_id}）"
    )
    return chosen


def collect_preserved_state(
    args: argparse.Namespace, baseline_id: int, source_id: int, target_id: int
) -> dict[str, str]:
    sql = f"""
SELECT 'old_log_counts', GROUP_CONCAT(CONCAT(model_version_id, ':', n) ORDER BY model_version_id SEPARATOR ',')
FROM (SELECT model_version_id, COUNT(*) AS n FROM borehole_log_segments
      WHERE model_version_id <> {target_id} GROUP BY model_version_id) t;
SELECT 'old_overrides', COUNT(*) FROM borehole_log_segments
WHERE model_version_id <> {target_id} AND collar_override_z_m IS NOT NULL;
SELECT 'base_j613', COUNT(*), COUNT(DISTINCT surface_z_m),
       COALESCE(MIN(surface_z_m), 'NULL'), COALESCE(MAX(surface_z_m), 'NULL'),
       SUM(CASE WHEN collar_override_z_m IS NULL THEN 1 ELSE 0 END)
FROM borehole_log_segments l
JOIN boreholes b ON b.id = l.borehole_id AND b.model_version_id = {source_id} AND b.code = '{J613_CODE}'
WHERE l.model_version_id = {baseline_id};
SELECT 'src_j613_collar', COUNT(*), COALESCE(MIN(collar_z_m), 'NULL'), COALESCE(MAX(collar_z_m), 'NULL')
FROM boreholes WHERE model_version_id = {source_id} AND code = '{J613_CODE}';
SELECT 'base_zero_thick', COUNT(*) FROM borehole_log_segments
WHERE model_version_id = {baseline_id} AND top_depth_m = bottom_depth_m;
SELECT 'base_special', b.code, l.sequence_no, l.layer_name, l.top_depth_m, l.bottom_depth_m, l.surface_z_m
FROM borehole_log_segments l
JOIN boreholes b ON b.id = l.borehole_id AND b.model_version_id = {source_id}
WHERE l.model_version_id = {baseline_id} AND b.code IN ('J1303', 'JB15', 'JB16')
ORDER BY b.code, l.sequence_no;
SELECT 'src_holes', COUNT(*) FROM boreholes WHERE model_version_id = {source_id};
"""
    output = run_mysql(args, sql)
    preserved: dict[str, str] = {}
    for line in output.splitlines():
        line = line.rstrip("\r\n")
        if not line:
            continue
        key = line.split("\t", 1)[0]
        if key in preserved:
            preserved[key] += "\n" + line
        else:
            preserved[key] = line
    for key in ("old_log_counts", "old_overrides", "base_j613", "src_j613_collar",
                "base_zero_thick", "base_special", "src_holes"):
        if key not in preserved:
            raise ImportError34(f"基线状态查询缺少 {key}: {output[:800]}")
    return preserved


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
    p, new_v, src_v, base_v = (
        int(project_id),
        int(new_version_id),
        int(source_version_id),
        int(baseline_version_id),
    )
    if len({new_v, src_v, base_v}) != 3:
        raise ImportError34(
            f"目标/资源源/基线版本必须互不相同: new={new_v} source={src_v} baseline={base_v}"
        )
    if p == 0:
        raise ImportError34("project_id 不能为 0")

    preserved_before = collect_preserved_state(args, base_v, src_v, new_v)

    sql = f"""
INSERT INTO borehole_resource_sources (project_id, model_version_id, source_version_id)
SELECT {p}, {new_v}, {src_v}
WHERE NOT EXISTS (SELECT 1 FROM borehole_resource_sources r WHERE r.model_version_id = {new_v});
SELECT 'binding_inserted', ROW_COUNT();

INSERT INTO borehole_log_segments
  (model_version_id, borehole_id, sequence_no, layer_name, asset_code,
   top_depth_m, bottom_depth_m, surface_z_m, source_ref)
SELECT {new_v}, old.borehole_id, old.sequence_no, old.layer_name, old.asset_code,
       old.top_depth_m, old.bottom_depth_m, old.surface_z_m, old.source_ref
FROM borehole_log_segments old
WHERE old.model_version_id = {base_v}
  AND NOT EXISTS (SELECT 1 FROM borehole_log_segments cur WHERE cur.model_version_id = {new_v});
SELECT 'logs_inserted', ROW_COUNT();

UPDATE borehole_log_segments l
JOIN boreholes b ON b.id = l.borehole_id AND b.model_version_id = {src_v} AND b.code = '{J613_CODE}'
SET l.surface_z_m = {J613_CANDIDATE_Z},
    l.collar_override_z_m = {J613_CANDIDATE_Z}
WHERE l.model_version_id = {new_v}
  AND (l.surface_z_m <> {J613_CANDIDATE_Z}
       OR l.collar_override_z_m IS NULL
       OR l.collar_override_z_m <> {J613_CANDIDATE_Z});
SELECT 'j613_updated', ROW_COUNT();

SELECT 'binding_source', source_version_id FROM borehole_resource_sources
WHERE model_version_id = {new_v};
SELECT 'binding_rows', COUNT(*) FROM borehole_resource_sources WHERE model_version_id = {new_v};
SELECT 'new_logs', COUNT(*) FROM borehole_log_segments WHERE model_version_id = {new_v};
SELECT 'new_overrides', COUNT(*) FROM borehole_log_segments
WHERE model_version_id = {new_v} AND collar_override_z_m IS NOT NULL;
SELECT 'new_j613', COUNT(*),
       COALESCE(MIN(l.collar_override_z_m), 'NULL'), COALESCE(MAX(l.collar_override_z_m), 'NULL'),
       COALESCE(MIN(l.surface_z_m), 'NULL'), COALESCE(MAX(l.surface_z_m), 'NULL')
FROM borehole_log_segments l
JOIN boreholes b ON b.id = l.borehole_id AND b.model_version_id = {src_v} AND b.code = '{J613_CODE}'
WHERE l.model_version_id = {new_v};
SELECT 'new_non_j613_overrides', COUNT(*)
FROM borehole_log_segments l
JOIN boreholes b ON b.id = l.borehole_id AND b.model_version_id = {src_v} AND b.code <> '{J613_CODE}'
WHERE l.model_version_id = {new_v} AND l.collar_override_z_m IS NOT NULL;
SELECT 'new_zero_thick', COUNT(*) FROM borehole_log_segments
WHERE model_version_id = {new_v} AND top_depth_m = bottom_depth_m;
SELECT 'new_special', b.code, l.sequence_no, l.layer_name, l.top_depth_m, l.bottom_depth_m, l.surface_z_m
FROM borehole_log_segments l
JOIN boreholes b ON b.id = l.borehole_id AND b.model_version_id = {src_v}
WHERE l.model_version_id = {new_v} AND b.code IN ('J1303', 'JB15', 'JB16')
ORDER BY b.code, l.sequence_no;
"""
    output = run_mysql(args, sql)
    rows = parse_keyed_rows(output, "资源登记")
    # 多行结果单独收集，用于与基线逐行比对。
    grouped: dict[str, list[str]] = {}
    for line in output.splitlines():
        line = line.rstrip("\r\n")
        if not line:
            continue
        key = line.split("\t", 1)[0]
        grouped.setdefault(key, []).append(line)

    def int_value(key: str) -> int:
        raw = rows.get(key)
        try:
            return int(raw)
        except (TypeError, ValueError):
            raise ImportError34(f"MySQL 结果 {key}={raw!r} 不是整数") from None

    binding_inserted = int_value("binding_inserted")
    logs_inserted = int_value("logs_inserted")
    j613_updated = int_value("j613_updated")
    binding_source = int_value("binding_source")
    binding_rows = int_value("binding_rows")
    new_logs = int_value("new_logs")
    new_zero_thick = int_value("new_zero_thick")
    new_overrides = int_value("new_overrides")

    if binding_rows != 1 or binding_source != src_v:
        raise ImportError34(
            f"版本 {new_version_id} 的资源绑定 source={binding_source}（{binding_rows} 行），"
            f"期望唯一绑定到 {src_v}"
        )
    if new_logs != RESOURCE_SEGMENTS:
        raise ImportError34(
            f"版本 {new_version_id} 的 borehole_log_segments 行数为 {new_logs}，"
            f"期望 {RESOURCE_SEGMENTS}"
        )

    if int_value("new_j613") <= 0:
        raise ImportError34("新版本中未找到 J613 日志")
    # 字段顺序：COUNT(*), MIN(override), MAX(override), MIN(surface), MAX(surface)
    new_j613_parts = next(
        (line.split("\t") for line in grouped["new_j613"]), None
    )
    if not new_j613_parts or len(new_j613_parts) < 6:
        raise ImportError34(f"J613 新版本统计解析失败: {grouped.get('new_j613')}")
    try:
        j613_count = int(new_j613_parts[1])
        j613_min_override = float(new_j613_parts[2])
        j613_max_override = float(new_j613_parts[3])
        j613_min_surface = float(new_j613_parts[4])
        j613_max_surface = float(new_j613_parts[5])
    except ValueError as error:
        raise ImportError34(f"J613 新版本统计不是数值: {new_j613_parts}") from error
    if j613_count <= 0 or not (
        near(j613_min_override, J613_CANDIDATE_Z)
        and near(j613_max_override, J613_CANDIDATE_Z)
        and near(j613_min_surface, J613_CANDIDATE_Z)
        and near(j613_max_surface, J613_CANDIDATE_Z)
    ):
        raise ImportError34(
            f"版本 {new_version_id} J613 日志未全部设为 {J613_CANDIDATE_Z}: "
            f"count={j613_count} override=[{j613_min_override}, {j613_max_override}] "
            f"surface=[{j613_min_surface}, {j613_max_surface}]"
        )
    if new_overrides != j613_count:
        raise ImportError34(
            f"版本 {new_version_id} 的 override 行数 {new_overrides} 与 J613 日志数 {j613_count} 不一致"
        )
    if int_value("new_non_j613_overrides") != 0:
        raise ImportError34(f"版本 {new_version_id} 存在非 J613 的 collar_override_z_m")

    baseline_zero_thick = int(preserved_before["base_zero_thick"].split("\t")[1])
    if new_zero_thick != baseline_zero_thick:
        raise ImportError34(
            f"零厚层段计数变化：基线 {baseline_zero_thick}，新版本 {new_zero_thick}"
        )
    def special_payload(lines: list[str] | None) -> list[str]:
        return [
            line.split("\t", 1)[1]
            for line in (lines or [])
            if "\t" in line
        ]

    base_special_lines = preserved_before["base_special"].splitlines()
    if special_payload(grouped.get("new_special")) != special_payload(base_special_lines):
        raise ImportError34(
            "J1303/JB15/JB16 原始层段在新旧版本间不一致：\n"
            f"基线: {preserved_before['base_special']}\n新版本: {grouped.get('new_special')}"
        )
    if not grouped.get("new_special"):
        raise ImportError34("未找到 J1303/JB15/JB16 的原始层段记录")
    for code in ZERO_THICKNESS_CODES:
        if not any(
            line.startswith(f"new_special\t{code}\t")
            for line in grouped.get("new_special", [])
        ):
            raise ImportError34(f"新版本缺少零厚控制孔 {code} 的原始层段")

    preserved_after = collect_preserved_state(args, base_v, src_v, new_v)
    for key in ("old_log_counts", "old_overrides", "base_j613", "src_j613_collar",
                "base_zero_thick", "base_special", "src_holes"):
        if preserved_after[key] != preserved_before[key]:
            raise ImportError34(
                f"旧数据/基线版本在导入后发生变化（{key}）：\n"
                f"前: {preserved_before[key]}\n后: {preserved_after[key]}"
            )
    if int_value("binding_rows") != 1:
        raise ImportError34("资源绑定行数异常")

    # 基线 J613 原值证据（用于摘要）
    base_j613_parts = preserved_before["base_j613"].split("\t")
    try:
        base_j613_surface = float(base_j613_parts[3])
    except (IndexError, ValueError):
        base_j613_surface = None
    src_j613_parts = preserved_before["src_j613_collar"].split("\t")
    try:
        src_j613_collar = float(src_j613_parts[2])
    except (IndexError, ValueError):
        src_j613_collar = None

    log(
        f"版本 {new_version_id} 资源 SQL 完成：binding +{binding_inserted}，"
        f"logs +{logs_inserted}，J613 更新 {j613_updated} 行（现 {new_logs} 行，"
        f"零厚 {new_zero_thick} 行）"
    )
    return {
        "sourceVersionId": str(source_version_id),
        "baselineLogVersionId": str(baseline_version_id),
        "resourceInserted": binding_inserted,
        "logsInserted": logs_inserted,
        "j613RowsUpdated": j613_updated,
        "resourceRows": binding_rows,
        "segmentRows": new_logs,
        "j613Rows": j613_count,
        "j613OverrideZ": J613_CANDIDATE_Z,
        "j613SurfaceZ": J613_CANDIDATE_Z,
        "baselineJ613SurfaceZ": base_j613_surface,
        "sourceJ613CollarZ": src_j613_collar,
        "zeroThickness": {
            "baseline": baseline_zero_thick,
            "new": new_zero_thick,
            "equal": True,
            "preserved": True,
        },
        "specialZeroThicknessCodes": list(ZERO_THICKNESS_CODES),
        "oldDataUnchanged": True,
        "baselineJ613Preserved": preserved_after["base_j613"] == preserved_before["base_j613"],
        "sourceCollarPreserved": preserved_after["src_j613_collar"] == preserved_before["src_j613_collar"],
    }


# ---------------------------------------------------------------------------
# 钻孔 API 断言
# ---------------------------------------------------------------------------


def find_hole(holes: list[dict[str, Any]], code: str) -> dict[str, Any]:
    for hole in holes:
        if hole.get("code") == code:
            return hole
    raise ImportError34(f"钻孔响应缺少 {code}")


def hole_signature(hole: dict[str, Any]) -> dict[str, Any]:
    """比较基线与新版本 RESOURCE 孔时忽略日志行自增 id（其余字段逐项一致）。"""
    return {
        "id": hole.get("id"),
        "code": hole.get("code"),
        "name": hole.get("name"),
        "xM": hole.get("xM"),
        "yM": hole.get("yM"),
        "collarZM": hole.get("collarZM"),
        "totalDepthM": hole.get("totalDepthM"),
        "surfaceZM": hole.get("surfaceZM"),
        "sourceRef": hole.get("sourceRef"),
        "segments": [
            {key: value for key, value in segment.items() if key not in ("id", "colorHex")}
            for segment in (hole.get("segments") or [])
        ],
    }


def verify_resource_api(
    api: Api,
    project_id: str,
    version_id: str,
    baseline_version_id: str,
    source_version_id: str,
) -> dict[str, Any]:
    holes = get_boreholes(api, project_id, version_id, scope="RESOURCE")
    seg_total = sum(len(h.get("segments") or []) for h in holes)
    if (len(holes), seg_total) != (RESOURCE_HOLES, RESOURCE_SEGMENTS):
        raise ImportError34(
            f"版本 {version_id} RESOURCE 钻孔为 {len(holes)} 孔 / {seg_total} 段，"
            f"期望 {RESOURCE_HOLES}/{RESOURCE_SEGMENTS}"
        )
    snap_holes, snap_segments = borehole_counts(api, project_id, version_id)
    if (snap_holes, snap_segments) != (SNAPSHOT_HOLES, SNAPSHOT_SEGMENTS):
        raise ImportError34(
            f"版本 {version_id} 快照钻孔被意外改动为 {snap_holes} 孔 / {snap_segments} 段"
        )

    j613 = find_hole(holes, J613_CODE)
    require_near(j613.get("collarZM"), J613_CANDIDATE_Z, "新版本 J613 collarZM")
    require_near(j613.get("surfaceZM"), J613_CANDIDATE_Z, "新版本 J613 surfaceZM")
    j613_segments = j613.get("segments") or []
    if j613_segments:
        require_near(
            j613.get("totalDepthM"),
            j613_segments[-1].get("bottomDepthM"),
            "新版本 J613 totalDepthM（最后层段底深）",
        )
    for seg in j613_segments:
        collar = float(j613["collarZM"])
        require_near(
            seg.get("topElevationM"),
            collar - float(seg["topDepthM"]),
            f"J613 段 {seg.get('sequenceNo')} topElevationM",
        )
        require_near(
            seg.get("bottomElevationM"),
            collar - float(seg["bottomDepthM"]),
            f"J613 段 {seg.get('sequenceNo')} bottomElevationM",
        )
    coal31 = [
        seg for seg in j613_segments
        if str(seg.get("layerName") or "").startswith("煤3-1")
    ]
    if not coal31:
        raise ImportError34("新版本 J613 缺少煤3-1 层段")
    top_rows = [seg for seg in coal31 if "顶" in str(seg.get("layerName"))] or coal31
    bottom_rows = [seg for seg in coal31 if "底" in str(seg.get("layerName"))] or coal31
    top_seg = top_rows[0]
    bottom_seg = bottom_rows[-1]
    require_near(top_seg.get("topDepthM"), J613_COAL31_TOP_DEPTH, "J613 煤3-1顶 topDepthM")
    require_near(top_seg.get("topElevationM"), J613_COAL31_TOP_ELEVATION, "J613 煤3-1顶 topElevationM")
    require_near(
        bottom_seg.get("bottomDepthM"), J613_COAL31_BOTTOM_DEPTH, "J613 煤3-1底 bottomDepthM"
    )
    require_near(
        bottom_seg.get("bottomElevationM"),
        J613_COAL31_BOTTOM_ELEVATION,
        "J613 煤3-1底 bottomElevationM",
    )

    special: dict[str, Any] = {}
    zero_total = 0
    for hole in holes:
        for seg in hole.get("segments") or []:
            if near(float(seg.get("bottomDepthM") or 0), float(seg.get("topDepthM") or 0), 1e-9):
                zero_total += 1
    baseline_holes: list[dict[str, Any]] | None = None
    try:
        baseline_candidate = get_boreholes(api, project_id, baseline_version_id, scope="RESOURCE")
        if (len(baseline_candidate),
                sum(len(h.get("segments") or []) for h in baseline_candidate)) == (
            RESOURCE_HOLES, RESOURCE_SEGMENTS
        ):
            baseline_holes = baseline_candidate
    except ImportError34:
        baseline_holes = None
    for code in ZERO_THICKNESS_CODES:
        hole = find_hole(holes, code)
        zero_segs = [
            seg for seg in (hole.get("segments") or [])
            if near(float(seg.get("bottomDepthM") or 0), float(seg.get("topDepthM") or 0), 1e-9)
        ]
        if not zero_segs:
            raise ImportError34(f"新版本 {code} 缺少零厚原始层段记录")
        if baseline_holes is not None:
            base_hole = find_hole(baseline_holes, code)
            if hole_signature(base_hole) != hole_signature(hole):
                raise ImportError34(f"{code} 在基线与新版本 RESOURCE 之间不一致")
        special[code] = {
            "collarZM": hole.get("collarZM"),
            "surfaceZM": hole.get("surfaceZM"),
            "segmentCount": len(hole.get("segments") or []),
            "zeroThicknessSegments": len(zero_segs),
            "unchangedFromBaseline": baseline_holes is not None,
        }

    # 源版本快照仍保留原始 J613 孔口高程，未被 override 回写。
    source_holes = get_boreholes(api, project_id, source_version_id)
    source_j613 = find_hole(source_holes, J613_CODE)
    source_j613_collar = float(source_j613.get("collarZM"))
    if near(source_j613_collar, J613_CANDIDATE_Z, 1e-9):
        raise ImportError34("资源源版本的 J613 孔口高程被意外改写为候选值")

    # 基线版本 RESOURCE 的 J613 仍为原孔口高程（未被新版本覆盖污染）。
    baseline_j613_collar = None
    baseline_j613_surface = None
    if baseline_holes is not None:
        base_j613 = find_hole(baseline_holes, J613_CODE)
        baseline_j613_collar = base_j613.get("collarZM")
        baseline_j613_surface = base_j613.get("surfaceZM")
        if baseline_j613_collar is not None and near(
            float(baseline_j613_collar), J613_CANDIDATE_Z, 1e-9
        ):
            raise ImportError34("基线版本的 J613 collarZM 被意外改写为候选值")
        if baseline_j613_surface is not None and near(
            float(baseline_j613_surface), J613_CANDIDATE_Z, 1e-9
        ):
            raise ImportError34("基线版本的 J613 surfaceZM 被意外改写为候选值")

    log(
        f"版本 {version_id} 钻孔 API 校验通过：RESOURCE {len(holes)}/{seg_total}，"
        f"快照 {snap_holes}/{snap_segments}，J613 collar={j613['collarZM']} "
        f"煤3-1={top_seg['topElevationM']}/{bottom_seg['bottomElevationM']}，零厚 {zero_total} 段"
    )
    return {
        "scope": "RESOURCE",
        "holes": len(holes),
        "segments": seg_total,
        "snapshot": {"holes": snap_holes, "segments": snap_segments},
        "zeroThicknessSegments": zero_total,
        "j613": {
            "collarZM": j613.get("collarZM"),
            "surfaceZM": j613.get("surfaceZM"),
            "totalDepthM": j613.get("totalDepthM"),
            "coal31TopDepthM": top_seg.get("topDepthM"),
            "coal31BottomDepthM": bottom_seg.get("bottomDepthM"),
            "coal31TopElevationM": top_seg.get("topElevationM"),
            "coal31BottomElevationM": bottom_seg.get("bottomElevationM"),
            "sourceCollarZM": source_j613_collar,
            "baselineCollarZM": baseline_j613_collar,
            "baselineSurfaceZM": baseline_j613_surface,
        },
        "specialHoles": special,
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


def load_settlement_artifacts(settlement_dir: Path) -> dict[str, Any]:
    manifest_path = require_file(settlement_dir / "manifest.json", f"沉陷场 manifest（{settlement_dir}）")
    data_path = require_file(settlement_dir / "settlement_field.bin", f"沉陷场 bin（{settlement_dir}）")
    npz_path = require_file(settlement_dir / "settlement_field.npz", f"沉陷场 npz（{settlement_dir}）")

    manifest_bytes = manifest_path.read_bytes()
    try:
        manifest = json.loads(manifest_bytes.decode("utf-8"))
    except ValueError as error:
        raise ImportError34(f"沉陷场 manifest JSON 解析失败: {manifest_path}: {error}") from error

    manifest_sha = sha256_hex(manifest_bytes)
    data_sha = sha256_file(data_path)
    npz_sha = sha256_file(npz_path)
    if manifest_sha != SETTLEMENT_MANIFEST_SHA256:
        raise ImportError34(
            f"{settlement_dir} manifest SHA-256 为 {manifest_sha}，期望 {SETTLEMENT_MANIFEST_SHA256}"
        )
    if data_sha != SETTLEMENT_DATA_SHA256:
        raise ImportError34(
            f"{settlement_dir} bin SHA-256 为 {data_sha}，期望 {SETTLEMENT_DATA_SHA256}"
        )
    if npz_sha != SETTLEMENT_NPZ_SHA256:
        raise ImportError34(
            f"{settlement_dir} npz SHA-256 为 {npz_sha}，期望 {SETTLEMENT_NPZ_SHA256}"
        )
    if manifest.get("fieldName") != SETTLEMENT_FIELD_NAME:
        raise ImportError34(
            f"{settlement_dir} manifest.fieldName={manifest.get('fieldName')!r}，期望 {SETTLEMENT_FIELD_NAME}"
        )
    if manifest.get("dataKind") != "simulated":
        raise ImportError34(f"{settlement_dir} manifest.dataKind 不是 simulated")
    stages = manifest.get("stages") or []
    layers = manifest.get("layers") or []
    if len(stages) != SETTLEMENT_STAGE_COUNT or len(layers) != SETTLEMENT_LAYER_COUNT:
        raise ImportError34(
            f"{settlement_dir} manifest 阶段/对象数为 {len(stages)}/{len(layers)}，"
            f"期望 {SETTLEMENT_STAGE_COUNT}/{SETTLEMENT_LAYER_COUNT}"
        )
    catalog_sha = norm_sha((manifest.get("modelPackage") or {}).get("catalogSha256"))
    if catalog_sha != CATALOG_SHA256:
        raise ImportError34(
            f"{settlement_dir} manifest catalogSha256={catalog_sha or '(空)'}，期望 {CATALOG_SHA256}"
        )
    declared_data_sha = norm_sha((manifest.get("data") or {}).get("sha256"))
    if declared_data_sha != data_sha:
        raise ImportError34(
            f"{settlement_dir} manifest.data.sha256={declared_data_sha or '(空)'} 与 bin 实际 {data_sha} 不一致"
        )
    total_vertices = sum(int(layer.get("vertexCount") or 0) for layer in layers)
    if total_vertices != SETTLEMENT_VERTEX_COUNT:
        raise ImportError34(
            f"{settlement_dir} 逐对象顶点数和为 {total_vertices}，期望 {SETTLEMENT_VERTEX_COUNT}"
        )
    declared_total = (manifest.get("modelPackage") or {}).get("totalVertices")
    if declared_total is not None and int(declared_total) != total_vertices:
        raise ImportError34(
            f"{settlement_dir} manifest.totalVertices={declared_total} 与逐对象和 {total_vertices} 不一致"
        )
    return {
        "settlementDir": settlement_dir.as_posix(),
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
    artifacts: dict[str, Any],
) -> tuple[dict[str, Any], str, dict[str, Any]]:
    path = f"/projects/{project_id}/versions/{version_id}/settlement-fields"
    fields = api.data("GET", path)
    if not isinstance(fields, list):
        raise ImportError34("GET settlement-fields 响应 data 不是数组")
    existing = next((f for f in fields if f.get("fieldName") == SETTLEMENT_FIELD_NAME), None)
    if existing is not None:
        if not settlement_field_matches(existing, artifacts):
            raise ImportError34(
                f"版本 {version_id} 已存在同名沉陷场 {SETTLEMENT_FIELD_NAME} 但内容与 "
                f"{artifacts['settlementDir']} 不一致（服务端哈希不同），拒绝覆盖；"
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
# 发布 / env
# ---------------------------------------------------------------------------


def update_env_file(path: Path, values: dict[str, str]) -> dict[str, Any]:
    """原子更新 env 文件中的指定键，保留其它行、换行风格与 UTF-8 BOM。"""
    parent = path.parent
    if not parent.is_dir():
        raise ImportError34(f"--write-env 目标目录不存在: {parent}")
    existing_bytes = path.read_bytes() if path.exists() else b""
    bom = existing_bytes.startswith(b"\xef\xbb\xbf")
    body_bytes = existing_bytes[3:] if bom else existing_bytes
    try:
        text = body_bytes.decode("utf-8")
    except UnicodeDecodeError as error:
        raise ImportError34(f"--write-env 文件不是 UTF-8: {path}: {error}") from error
    newline = "\r\n" if "\r\n" in text else ("\n" if "\n" in text else os.linesep)
    lines = text.splitlines(keepends=True)
    seen: set[str] = set()
    updated_keys: list[str] = []
    out_lines: list[str] = []
    for line in lines:
        stripped = line.lstrip("\ufeff")
        content = stripped.rstrip("\r\n")
        ending = line[len(line.rstrip("\r\n")):]
        matched_key = None
        for key in values:
            if content.startswith(f"{key}="):
                matched_key = key
                break
        if matched_key is not None:
            out_lines.append(f"{matched_key}={values[matched_key]}{ending}")
            seen.add(matched_key)
            updated_keys.append(matched_key)
        else:
            out_lines.append(line)
    new_text = "".join(out_lines)
    appended: list[str] = []
    for key, value in values.items():
        if key in seen:
            continue
        if new_text and not new_text.endswith(("\n", "\r")):
            new_text += newline
        new_text += f"{key}={value}{newline}"
        appended.append(key)
    new_bytes = (b"\xef\xbb\xbf" if bom else b"") + new_text.encode("utf-8")
    if new_bytes == existing_bytes:
        return {
            "path": path.as_posix(),
            "changed": False,
            "updated": sorted(set(updated_keys)),
            "appended": appended,
        }
    fd, temp_name = tempfile.mkstemp(prefix=path.name + ".", suffix=".tmp", dir=str(parent))
    try:
        with os.fdopen(fd, "wb") as handle:
            handle.write(new_bytes)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temp_name, path)
    except Exception:
        try:
            os.unlink(temp_name)
        except OSError:
            pass
        raise
    return {
        "path": path.as_posix(),
        "changed": True,
        "updated": sorted(set(updated_keys)),
        "appended": appended,
        "newline": "CRLF" if newline == "\r\n" else "LF",
        "bom": bom,
    }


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
        description="导入 ch34 C182 核对版 hybrid_V2 并建 READY 新版本（默认不发布、幂等）",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument("--base-url", default="http://127.0.0.1:18080/api/v1",
                        help="Java API 根地址（含 /api/v1）")
    parser.add_argument("--username", default=os.environ.get("DEMO_ADMIN") or "admin",
                        help="管理员用户名（默认环境变量 DEMO_ADMIN 或 admin）")
    parser.add_argument("--password", default=default_password(),
                        help="管理员密码（默认环境变量 DEMO_ADMIN_PASSWORD / ADMIN_PASSWORD 或 Admin@12345）")
    parser.add_argument("--project-id", default=None,
                        help="目标项目 ID（必须已存在；省略时按「锦界煤矿三维地质模型」或唯一项目探测）")
    parser.add_argument("--data-dir", default=str(ROOT / "deploy-data"),
                        help="deploy-data 目录")
    parser.add_argument("--label", default=DEFAULT_LABEL,
                        help="新版本 label")
    parser.add_argument("--settlement-dir", default=None,
                        help="C182 模拟沉陷场生成物目录（默认 <data-dir>/settlement/ch34_C182_hybrid_V2）")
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
                        help="所有断言通过后发布新版本（默认不发布）")
    parser.add_argument("--write-env", default=None,
                        help="发布成功后原子更新该 env 文件的 VITE_JAVA_PROJECT_ID / VITE_JAVA_VERSION_ID")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    data_dir = resolve_data_dir(args.data_dir)
    if not data_dir.is_dir():
        print(f"[失败] deploy-data 目录不存在: {data_dir}", file=sys.stderr)
        return 1
    settlement_dir = resolve_settlement_dir(data_dir, args.settlement_dir)
    env_path = Path(args.write_env).expanduser().resolve() if args.write_env else None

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
        log(
            "项目现有版本: "
            + str(sorted(int(v) if str(v).isdigit() else v for v in initial_version_ids))
        )

        snapshot_path = require_file(data_dir / SNAPSHOT_REL, "12 孔钻孔快照")
        zip_path = verify_delivery_files(data_dir, snapshot_path)
        log(
            f"交付预检通过：ZIP {ZIP_NAME} / catalog {CATALOG_SHA256[:12]}… / "
            f"manifest {MANIFEST_SHA256[:12]}… / snapshot {SNAPSHOT_SHA256[:12]}…"
        )

        source_version: dict[str, Any] | None = None
        baseline_version: dict[str, Any] | None = None
        if not args.skip_resource:
            source_version = detect_resource_source(api, project_id, versions)
            log(f"资源预检通过：sourceVersionId={source_version.get('id')}")

        settlement_artifacts: dict[str, Any] | None = None
        if not args.skip_settlement:
            settlement_artifacts = load_settlement_artifacts(settlement_dir)
            log(
                f"沉陷场预检通过：{settlement_artifacts['settlementDir']} "
                f"（{settlement_artifacts['vertexCount']} 顶点，manifest "
                f"{settlement_artifacts['manifestSha256'][:12]}…）"
            )

        publications_before = api.data("GET", f"/projects/{project_id}/version-publications")
        if not isinstance(publications_before, list):
            raise ImportError34("GET version-publications 响应 data 不是数组")
        publication_ids_before = {str(item.get("id")) for item in publications_before}

        # 1) 复用或导入版本
        existing = find_existing_package_version(versions, args.label)
        if existing is not None:
            version_id = str(existing["id"])
            verify_version_identity(existing, what="C182 已有版本")
            action = "reused"
            import_info: dict[str, Any] = {
                "status": "SUCCESS",
                "reused": True,
                "warnings": [],
                "note": "复用项目内 catalogSha256 + boreholeSnapshotSha256 匹配的 READY 版本",
            }
            log(
                f"复用已有版本 versionId={version_id} versionNo={existing.get('versionNo')} "
                f"label={existing.get('label')}"
            )
        else:
            imported_version, import_info = import_package(
                api, project_id, zip_path, snapshot_path, args.label
            )
            version_id = str(imported_version["id"])
            action = "reused" if import_info.get("reused") else "imported"
        version = get_version(api, project_id, version_id)
        verify_version_identity(version, what="C182 版本")
        codes = assert_assets(api, project_id, version_id)
        if version.get("state") != "READY":
            raise ImportError34(f"版本 {version_id} 状态为 {version.get('state')}，期望 READY")
        log(f"版本 {version_id} 资产校验通过：{codes}")

        # 2) 182 孔资源（含仅新版本 J613 覆盖）
        resource_info: dict[str, Any] | None = None
        if not args.skip_resource:
            assert source_version is not None
            assert version_id not in initial_version_ids or action == "reused"
            baseline_version = detect_baseline_log_version(
                args,
                list_versions(api, project_id),
                version_id,
                str(source_version["id"]),
                active_before_str,
            )
            original = register_resource(
                args,
                project_id,
                version_id,
                str(source_version["id"]),
                str(baseline_version["id"]),
            )
            api_checks = verify_resource_api(
                api,
                project_id,
                version_id,
                str(baseline_version["id"]),
                str(source_version["id"]),
            )
            resource_info = {**original, "api": api_checks}

        # 3) 附属模型
        aux_info: dict[str, Any] | None = None
        if not args.skip_aux:
            aux_rows, aux_action = ensure_auxiliary_models(api, project_id, version_id, data_dir)
            aux_info = {
                "action": aux_action,
                "count": len(aux_rows),
                "kinds": sorted(str(row.get("kind")) for row in aux_rows),
                "shiftM": SHIFT_M,
                "shiftApplied": True,
                "fileSha256": {str(row.get("kind")): norm_sha(row.get("fileSha256"))
                               for row in aux_rows},
                "alignmentSha256": AUX_ALIGNMENT_SHA256,
            }

        # 4) 沉陷场
        settlement_field: dict[str, Any] | None = None
        settlement_action = "skipped"
        etag_info: dict[str, Any] = {}
        if not args.skip_settlement:
            assert settlement_artifacts is not None
            settlement_field, settlement_action, etag_info = ensure_settlement_field(
                api, project_id, version_id, settlement_artifacts
            )

        # 5) 发布与 env
        project_before_publish = api.data("GET", f"/projects/{project_id}")
        active_before_publish = project_before_publish.get("activeVersionId")
        active_before_publish_str = (
            str(active_before_publish) if active_before_publish is not None else None
        )
        publish_info: dict[str, Any] = {
            "requested": bool(args.publish),
            "performed": False,
            "skippedBecauseActive": False,
            "publicationId": None,
        }
        if args.publish:
            if active_before_publish_str == version_id:
                publish_info["skippedBecauseActive"] = True
                log(f"新版本 {version_id} 已是 activeVersionId，跳过 publish")
            else:
                revision = project_before_publish.get("revision")
                if not isinstance(revision, int):
                    raise ImportError34(f"项目 revision 不是整数: {revision!r}")
                log(f"--publish：发布版本 {version_id}（expectedRevision={revision}）")
                publication_payload = api.data(
                    "POST",
                    f"/projects/{project_id}/versions/{version_id}/publish",
                    expected=(200,),
                    json_body={"expectedRevision": revision},
                )
                publish_info["performed"] = True
                publish_info["publicationId"] = str((publication_payload or {}).get("id"))
                publish_info["expectedRevision"] = revision

        project_after = api.data("GET", f"/projects/{project_id}")
        active_after = project_after.get("activeVersionId")
        active_after_str = str(active_after) if active_after is not None else None
        if args.publish:
            if active_after_str != version_id:
                raise ImportError34(
                    f"发布后 activeVersionId={active_after_str}，期望新版本 {version_id}"
                )
        else:
            if active_after_str != active_before_str:
                raise ImportError34(
                    f"未调用发布但 activeVersionId 发生变化：{active_before_str} → {active_after_str}"
                )
            log(f"activeVersionId 保持为 {active_after_str}（未发布）")

        publications_after = api.data("GET", f"/projects/{project_id}/version-publications")
        if not isinstance(publications_after, list):
            raise ImportError34("GET version-publications 响应 data 不是数组")
        publication_ids_after = {str(item.get("id")) for item in publications_after}
        if not publication_ids_before.issubset(publication_ids_after):
            raise ImportError34(
                f"既有发布履历丢失：{sorted(publication_ids_before)} → {sorted(publication_ids_after)}"
            )
        if not args.publish and publication_ids_after != publication_ids_before:
            raise ImportError34("未发布但发布履历发生变化")
        publish_info["publicationsPreserved"] = True
        publish_info["publicationCountBefore"] = len(publication_ids_before)
        publish_info["publicationCountAfter"] = len(publication_ids_after)

        env_info: dict[str, Any] | None = None
        if env_path is not None:
            if active_after_str != version_id:
                raise ImportError34(
                    f"--write-env 需要发布成功后新版本 {version_id} 为 activeVersionId，"
                    f"实际 {active_after_str}（请传入 --publish）"
                )
            env_info = update_env_file(
                env_path,
                {
                    "VITE_JAVA_PROJECT_ID": project_id,
                    "VITE_JAVA_VERSION_ID": version_id,
                },
            )
            log(
                f"已更新 env {env_path}：changed={env_info['changed']} "
                f"updated={env_info['updated']} appended={env_info['appended']}"
            )

        versions_final = {str(v.get("id")) for v in list_versions(api, project_id)}
        created_ids = sorted(
            versions_final - initial_version_ids,
            key=lambda x: int(x) if x.isdigit() else 0,
        )
        if action == "reused" and created_ids:
            raise ImportError34(f"复用已有版本时出现未预期新建版本: {created_ids}")

        final_version = get_version(api, project_id, version_id)
        verify_version_identity(final_version, what="C182 最终版本")
        if final_version.get("state") != "READY":
            raise ImportError34(f"版本 {version_id} 最终状态不是 READY")

        summary: dict[str, Any] = {
            "ok": True,
            "script": "import_ch34_c182.py",
            "baseUrl": args.base_url,
            "projectId": project_id,
            "projectName": project.get("name"),
            "label": version.get("label"),
            "versionId": version_id,
            "versionNo": version.get("versionNo"),
            "state": final_version.get("state"),
            "action": action,
            "catalogSha256": CATALOG_SHA256,
            "packageManifestSha256": MANIFEST_SHA256,
            "boreholeSnapshotSha256": SNAPSHOT_SHA256,
            "snapshotSha256": SNAPSHOT_SHA256,
            "assets": {"count": len(codes), "codes": codes},
            "import": import_info,
            "activeVersionIdBefore": active_before_str,
            "activeVersionIdAfter": active_after_str,
            "activeVersionId": active_after_str,
            "published": bool(args.publish),
            "publish": publish_info,
            "publicationsPreserved": True,
            "publicationsUnchanged": publication_ids_before == publication_ids_after,
            "createdVersionIds": created_ids,
            "resource": resource_info if resource_info is not None else {"skipped": True},
            "auxiliaryModels": aux_info if aux_info is not None else {"skipped": True},
            "settlementField": (
                {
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
                    "settlementDir": settlement_artifacts["settlementDir"],
                    **etag_info,
                }
                if settlement_field is not None and settlement_artifacts is not None
                else {"skipped": True}
            ),
            "env": env_info,
        }
        log(
            f"完成：versionId={version_id}（{action}），activeVersionId={active_after_str}，"
            f"published={bool(args.publish)}"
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

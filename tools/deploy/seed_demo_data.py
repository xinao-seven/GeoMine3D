#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把 deploy-data/ 中的完整演示数据一键登记到 GeoMine3D Java 后端（幂等）。

适用两种部署状态：
  * 全新空库：自动创建目标项目，导入 12-04 正式包（v7）并发布；
  * 已有项目 7 / 版本 7（12 孔 / 268 段）：复用已有项目与版本，逐项补齐其余资源。

流程：
  1. ADMIN 登录；
  2. 解析/创建项目与目标版本（catalog 0f335cc8…、12-04 正式包 + 12 孔快照）；
  3. 解析/导入资源源版本（catalog e28d93c4…，182 孔 / 765 段），不改项目活动版本；
  4. 通过 docker exec 向 MySQL 执行 register-p5b-boreholes.sql +
     deploy-data/sql/borehole_log_segments_3268.sql（3268 条实测层段）；
  5. 登记巷道 / 工作面 / 配准（+0.321506 m）；
  6. 登记模拟沉陷场 formal_8obj_pim_v1（4 阶段 / 8 对象 / 344047 顶点）；
  7. 登记示例书签「B—B′ 主剖面」；
  8. 最终验收断言并输出摘要 JSON 到 stdout（进度日志写 stderr）。

用法::

    python tools/deploy/seed_demo_data.py
    python tools/deploy/seed_demo_data.py --base-url http://127.0.0.1:18080/api/v1
    python tools/deploy/seed_demo_data.py --sql-only > borehole_seed.sql
    python tools/deploy/seed_demo_data.py --mysql-container geomine3d-java-mysql \
        --username admin --password 'Admin@12345'

仅依赖 Python 3 标准库与 requests；不依赖 numpy，也不读取仓库以外的文件。
"""
from __future__ import annotations

import argparse
import contextlib
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any, Iterable

import requests

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
if hasattr(sys.stderr, "reconfigure"):
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")

ROOT = Path(__file__).resolve().parents[2]

PROJECT_NAME = "锦界煤矿三维地质模型"
PROJECT_DESCRIPTION = "12-04 正式三维地质模型"
CRS_KEY = "Gauss-Kruger"

V7_LABEL = "hybrid_five_unit_gpr_engineering_20261204"
V7_CATALOG_SHA256 = "0f335cc82a032dec637b78509fee294826e237b853bab0d2fb007a855573c7aa"
V7_SNAPSHOT_SHA256 = "6dbdabd62f3479176e4aadec93ff48b476983b9a6ba82cb3cc6550f6c7854d69"
V7_EXPECT_HOLES = 12
V7_EXPECT_SEGMENTS = 268

V8_LABEL = "模型生成示例"
V8_CATALOG_SHA256 = "e28d93c49cc2338a8d0acda4feca96e33a4ec21028dcada6636d76584d642339"
V8_SNAPSHOT_SHA256 = "929eeda8dd5861b806564f408f348c316d95a06f42209cec93e213ab0c2843d2"
V8_EXPECT_HOLES = 182
V8_EXPECT_SEGMENTS = 765
V8_CODES = ("L01", "L02", "U04F1", "U04F2", "U04F3", "C22", "L06", "L07")

RESOURCE_EXPECT_HOLES = 182
RESOURCE_EXPECT_SEGMENTS = 3268

ROADWAY_SHA256 = "f5cd2701f0bf3c43b23e39e3b9f2b90811267b7cdd19fd73d4554e772c86ecab"
WORKING_FACE_SHA256 = "e07684004648cc79b66dfdccb5f145d5588702b558ed8295e1d77babb96caca8"
ALIGNMENT_SHA256 = "eac2566fc069c173ffdfee091e5312f07d0b96895977f9733b41c660326524ce"
SHIFT_M = 0.321506
AUX_FINGERPRINTS = {
    "roadway": ROADWAY_SHA256,
    "workingFace": WORKING_FACE_SHA256,
}
AUX_FILES = {
    "roadway": ("roadways.glb", "qa/engineering_layers/roadways.glb", "model/gltf-binary"),
    "workingFace": ("working_faces.glb", "qa/engineering_layers/working_faces.glb", "model/gltf-binary"),
    "alignment": ("engineering_alignment.json", "qa/engineering_alignment.json", "application/json"),
}

SETTLEMENT_FIELD_NAME = "formal_8obj_pim_v1"
SETTLEMENT_MANIFEST_SHA256 = "9fb7c856c69328fa72e0f5a82c9ecd10b8631695e35e0692a28cacd91590080f"
SETTLEMENT_DATA_SHA256 = "413309872fdd10ff1cc3c2f03ebd51179bac29d7b4e6eb481cbf20753af13418"
SETTLEMENT_NPZ_SHA256 = "beed41e0ae854a38e08a7753eae45d4f1138a225069f8922d2dfd65cbaf6715d"
SETTLEMENT_EXPECT = {
    "fieldName": SETTLEMENT_FIELD_NAME,
    "dataKind": "simulated",
    "stageCount": 4,
    "layerCount": 8,
    "vertexCount": 344047,
    "manifestSha256": SETTLEMENT_MANIFEST_SHA256,
    "dataSha256": SETTLEMENT_DATA_SHA256,
    "npzSha256": SETTLEMENT_NPZ_SHA256,
}

BOOKMARK_NAME = "B—B′ 主剖面"
BOOKMARK_REL = "demo/bookmark-bb-prime.json"

HTTP_TIMEOUT = 300
IMPORT_TIMEOUT = 1800


class SeedError(RuntimeError):
    """部署侧种子流程的可读失败。"""


def log(message: str) -> None:
    print(f"[seed] {message}", file=sys.stderr)


def sha_hex(value: Any) -> str:
    return str(value or "").strip().lower()


def resolve_data_dir(raw: str | None) -> Path:
    if raw:
        return Path(raw).expanduser().resolve()
    return (ROOT / "deploy-data").resolve()


def require_file(path: Path, what: str) -> Path:
    if not path.is_file():
        raise SeedError(f"缺少{what}: {path}")
    return path


def require_dir(path: Path, what: str) -> Path:
    if not path.is_dir():
        raise SeedError(f"缺少{what}: {path}")
    return path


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
        timeout: int = HTTP_TIMEOUT,
        auth: bool = True,
    ) -> requests.Response:
        headers: dict[str, str] = {}
        if auth and self.token:
            headers["Authorization"] = f"Bearer {self.token}"
        try:
            response = self.session.request(
                method,
                self.base + path,
                headers=headers,
                json=json_body,
                data=data,
                files=files,
                timeout=timeout,
            )
        except requests.RequestException as error:
            raise SeedError(f"{method} {path} 请求失败: {error}") from error
        if response.status_code not in expected:
            snippet = response.text[:1000].replace("\r", " ").replace("\n", " ")
            raise SeedError(
                f"{method} {path} 返回 HTTP {response.status_code}（期望 {expected}）: {snippet}"
            )
        return response

    def json(self, method: str, path: str, **kwargs: Any) -> Any:
        response = self.request(method, path, **kwargs)
        try:
            payload = response.json()
        except ValueError as error:
            raise SeedError(f"{method} {path} 响应不是 JSON: {response.text[:400]}") from error
        return payload

    def data(self, method: str, path: str, **kwargs: Any) -> Any:
        payload = self.json(method, path, **kwargs)
        if not isinstance(payload, dict) or "data" not in payload:
            raise SeedError(f"{method} {path} 响应缺少 data: {str(payload)[:400]}")
        return payload["data"]

    def paged(self, path: str, *, page_size: int = 100) -> list[Any]:
        sep = "&" if "?" in path else "?"
        items: list[Any] = []
        page = 1
        while True:
            payload = self.json("GET", f"{path}{sep}page={page}&pageSize={page_size}")
            chunk = payload.get("data")
            if not isinstance(chunk, list):
                raise SeedError(f"GET {path} 列表响应缺少 data 数组")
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
            if page > 1000:
                raise SeedError(f"GET {path} 分页超过 1000 页")
        return items

    # -- auth ------------------------------------------------------------

    def login(self, username: str, password: str) -> dict[str, Any]:
        payload = self.json(
            "POST",
            "/auth/login",
            expected=(200,),
            json_body={"username": username, "password": password},
            auth=False,
        )
        data = payload.get("data") or {}
        token = data.get("accessToken")
        user = data.get("user") or {}
        if not token:
            raise SeedError("登录响应缺少 accessToken")
        self.token = str(token)
        if user.get("role") != "ADMIN":
            raise SeedError(
                f"账号 {username} 角色为 {user.get('role')}，需要 ADMIN 才能完成部署数据登记"
            )
        return user


# ---------------------------------------------------------------------------
# 项目 / 版本
# ---------------------------------------------------------------------------


def resolve_project(api: Api, project_id_arg: str | None) -> tuple[dict[str, Any], str]:
    if project_id_arg:
        project = api.data("GET", f"/projects/{project_id_arg}")
        if project.get("archivedAt"):
            raise SeedError(f"项目 {project.get('id')} 已归档，无法登记演示数据")
        log(f"使用 --project-id 指定的项目 id={project.get('id')} name={project.get('name')}")
        return project, "explicit"

    projects = api.paged("/projects")
    exact = [p for p in projects if p.get("name") == PROJECT_NAME]
    if len(exact) == 1:
        project = exact[0]
        log(f"复用同名项目 id={project.get('id')} name={project.get('name')}")
        return project, "reused"
    if len(exact) > 1:
        ids = ", ".join(str(p.get("id")) for p in exact)
        raise SeedError(f"存在多个名为「{PROJECT_NAME}」的项目（id: {ids}），请用 --project-id 指定")
    if len(projects) == 1:
        project = projects[0]
        log(f"未找到同名项目，复用当前唯一项目 id={project.get('id')} name={project.get('name')}")
        return project, "reused"
    if not projects:
        created = api.data(
            "POST",
            "/projects",
            expected=(201,),
            json_body={
                "name": PROJECT_NAME,
                "description": PROJECT_DESCRIPTION,
                "crsKey": CRS_KEY,
            },
        )
        log(f"已创建项目 id={created.get('id')} name={created.get('name')}")
        return created, "created"
    ids = ", ".join(f"{p.get('id')}:{p.get('name')}" for p in projects)
    raise SeedError(
        f"仓库中存在 {len(projects)} 个项目且没有名为「{PROJECT_NAME}」的项目（{ids}），"
        "请用 --project-id 指定目标项目"
    )


def list_versions(api: Api, project_id: str) -> list[dict[str, Any]]:
    versions = api.data("GET", f"/projects/{project_id}/versions")
    if not isinstance(versions, list):
        raise SeedError("GET /projects/{p}/versions 响应 data 不是数组")
    return versions


def get_version(api: Api, project_id: str, version_id: str) -> dict[str, Any]:
    return api.data("GET", f"/projects/{project_id}/versions/{version_id}")


def verify_version_identity(
    version: dict[str, Any],
    *,
    label: str,
    catalog_sha: str,
    snapshot_sha: str,
) -> None:
    version_id = version.get("id")
    if version.get("state") != "READY":
        raise SeedError(f"{label} 版本 {version_id} 状态为 {version.get('state')}，期望 READY")
    actual_catalog = sha_hex(version.get("catalogSha256"))
    actual_snapshot = sha_hex(version.get("boreholeSnapshotSha256"))
    if actual_catalog != catalog_sha or actual_snapshot != snapshot_sha:
        raise SeedError(
            f"{label} 版本 {version_id} 指纹不符："
            f"期望 catalogSha256={catalog_sha}、boreholeSnapshotSha256={snapshot_sha}；"
            f"实际 catalogSha256={actual_catalog or '(空)'}、"
            f"boreholeSnapshotSha256={actual_snapshot or '(空)'}"
        )


def borehole_counts(api: Api, project_id: str, version_id: str, scope: str | None = None) -> tuple[int, int]:
    path = f"/projects/{project_id}/versions/{version_id}/boreholes"
    if scope:
        path += f"?scope={scope}"
    holes = api.data("GET", path)
    if not isinstance(holes, list):
        raise SeedError(f"GET {path} 响应 data 不是数组")
    segments = sum(len(hole.get("segments") or []) for hole in holes)
    return len(holes), segments


def open_upload_files(
    stack: contextlib.ExitStack,
    entries: Iterable[tuple[str, str, Path, str]],
) -> list[tuple[str, tuple[str, Any, str]]]:
    parts: list[tuple[str, tuple[str, Any, str]]] = []
    for field, relative, path, content_type in entries:
        handle = stack.enter_context(path.open("rb"))
        parts.append((field, (relative, handle, content_type)))
    return parts


def package_entries(package_dir: Path, *, recursive: bool) -> list[tuple[str, str, Path, str]]:
    entries: list[tuple[str, str, Path, str]] = []
    if recursive:
        paths = sorted(p for p in package_dir.rglob("*") if p.is_file())
    else:
        paths = sorted(p for p in package_dir.iterdir() if p.is_file())
    for path in paths:
        relative = path.relative_to(package_dir).as_posix()
        content_type = "application/json" if path.suffix.lower() == ".json" else "application/octet-stream"
        entries.append(("files", relative, path, content_type))
    return entries


def import_hybrid_package(api: Api, project_id: str, data_dir: Path) -> dict[str, Any]:
    hybrid_dir = require_dir(
        data_dir / "deliveries/hybrid_five_unit_gpr_engineering_20261204/hybrid",
        "12-04 正式包 hybrid 目录",
    )
    snapshot = require_file(
        ROOT / "backend-java/src/test/resources/boreholes/"
        "hybrid_five_unit_gpr_engineering_20261204.boreholes.json",
        "12-04 钻孔快照（12 孔）",
    )
    entries = package_entries(hybrid_dir, recursive=True)
    if not entries:
        raise SeedError(f"12-04 正式包 hybrid 为空: {hybrid_dir}")
    log(f"导入 12-04 正式包：{len(entries)} 个文件，label={V7_LABEL}")
    with contextlib.ExitStack() as stack:
        parts = open_upload_files(stack, entries)
        snapshot_handle = stack.enter_context(snapshot.open("rb"))
        parts.append(("boreholeSnapshot", ("borehole_snapshot.json", snapshot_handle, "application/json")))
        payload = api.json(
            "POST",
            f"/projects/{project_id}/package-imports",
            expected=(200, 201),
            data={"label": V7_LABEL},
            files=parts,
            timeout=IMPORT_TIMEOUT,
        )
    data = payload.get("data") or {}
    version = data.get("version")
    if not isinstance(version, dict) or not version.get("id"):
        raise SeedError(f"12-04 正式包导入响应缺少 data.version.id: {str(payload)[:600]}")
    log(
        f"12-04 正式包导入完成：versionId={version.get('id')} "
        f"reused={data.get('reused')} warnings={len(data.get('warnings') or [])}"
    )
    return version


def import_v8_package(api: Api, project_id: str, data_dir: Path) -> dict[str, Any]:
    package_dir = data_dir / "packages/modeling-demo-v8"
    snapshot = require_file(package_dir / "borehole_snapshot.json", "v8 钻孔快照（182 孔）")
    require_file(package_dir / "catalog.json", "v8 catalog.json")

    entries: list[tuple[str, str, Path, str]] = [
        ("files", "catalog.json", package_dir / "catalog.json", "application/json")
    ]
    for code in V8_CODES:
        render = require_file(package_dir / f"{code}.glb", f"v8 渲染轨 {code}.glb")
        shell = require_file(package_dir / "shells" / f"{code}_shell.glb", f"v8 闭合壳 {code}_shell.glb")
        entries.append(("files", f"{code}.glb", render, "model/gltf-binary"))
        entries.append(("files", f"shells/{code}_shell.glb", shell, "model/gltf-binary"))

    log(f"导入资源源版本 v8：{len(entries)} 个文件，label={V8_LABEL}")
    with contextlib.ExitStack() as stack:
        parts = open_upload_files(stack, entries)
        snapshot_handle = stack.enter_context(snapshot.open("rb"))
        parts.append(("boreholeSnapshot", ("borehole_snapshot.json", snapshot_handle, "application/json")))
        payload = api.json(
            "POST",
            f"/projects/{project_id}/package-imports",
            expected=(200, 201),
            data={"label": V8_LABEL},
            files=parts,
            timeout=IMPORT_TIMEOUT,
        )
    data = payload.get("data") or {}
    version = data.get("version")
    if not isinstance(version, dict) or not version.get("id"):
        raise SeedError(f"v8 资源包导入响应缺少 data.version.id: {str(payload)[:600]}")
    log(
        f"v8 资源包导入完成：versionId={version.get('id')} "
        f"reused={data.get('reused')} warnings={len(data.get('warnings') or [])}"
    )
    return version


def ensure_target_version(
    api: Api, project_id: str, project: dict[str, Any], version_id_arg: str | None, data_dir: Path
) -> tuple[dict[str, Any], str]:
    versions = list_versions(api, project_id)
    chosen: dict[str, Any] | None = None
    action = "reused"

    if version_id_arg:
        chosen = next((v for v in versions if str(v.get("id")) == str(version_id_arg)), None)
        if chosen is None:
            chosen = get_version(api, project_id, version_id_arg)
        action = "explicit"
        log(f"使用 --version-id 指定的目标版本 id={chosen.get('id')}")
    else:
        def ready_by_no(items: list[dict[str, Any]]) -> list[dict[str, Any]]:
            return sorted(items, key=lambda v: int(v.get("versionNo") or 0))

        ready = [v for v in versions if v.get("state") == "READY"]
        candidates = [v for v in ready if sha_hex(v.get("catalogSha256")) == V7_CATALOG_SHA256]
        chosen: dict[str, Any] | None = None
        if candidates:
            active_id = project.get("activeVersionId")
            chosen = next(
                (v for v in candidates if str(v.get("id")) == str(active_id)), None
            ) or ready_by_no(candidates)[0]
            log(f"复用已有目标版本（12-04 正式包）id={chosen.get('id')} label={chosen.get('label')}")
        elif project.get("activeVersionId"):
            active_id = project.get("activeVersionId")
            chosen = next(
                (v for v in ready if str(v.get("id")) == str(active_id)), None
            )
            if chosen is not None:
                log(
                    f"按 activeVersionId 复用目标版本 id={chosen.get('id')} "
                    f"label={chosen.get('label')}"
                )
        elif ready:
            chosen = ready_by_no(ready)[0]
            log(f"复用项目第一个 READY 版本作为目标版本 id={chosen.get('id')} label={chosen.get('label')}")

        if chosen is None:
            chosen = import_hybrid_package(api, project_id, data_dir)
            action = "imported"

    assert chosen is not None
    if action == "imported":
        chosen = get_version(api, project_id, str(chosen["id"]))

    verify_version_identity(
        chosen,
        label="目标版本（12-04 正式包）",
        catalog_sha=V7_CATALOG_SHA256,
        snapshot_sha=V7_SNAPSHOT_SHA256,
    )
    v7_id = str(chosen["id"])
    holes, segments = borehole_counts(api, project_id, v7_id)
    if (holes, segments) != (V7_EXPECT_HOLES, V7_EXPECT_SEGMENTS):
        raise SeedError(
            f"目标版本 {v7_id} 钻孔快照为 {holes} 孔 / {segments} 段，"
            f"期望 {V7_EXPECT_HOLES} 孔 / {V7_EXPECT_SEGMENTS} 段"
        )
    log(f"目标版本校验通过：id={v7_id} state=READY {holes} 孔 / {segments} 段")
    return chosen, action


def ensure_project_active_version(
    api: Api, project_id: str, target_version_id: str
) -> tuple[bool, str | None]:
    project = api.data("GET", f"/projects/{project_id}")
    active = project.get("activeVersionId")
    if active:
        if str(active) != str(target_version_id):
            log(
                f"[提示] 项目当前活动版本为 {active}（目标版本 {target_version_id} 已是 READY）；"
                "按约定不修改项目活动版本"
            )
        else:
            log(f"项目活动版本已是目标版本 id={target_version_id}")
        return False, str(active)
    revision = project.get("revision")
    if not isinstance(revision, int):
        raise SeedError(f"项目详情 revision 不是整数: {revision!r}")
    log(f"项目尚无活动版本，发布目标版本 {target_version_id}（expectedRevision={revision}）")
    api.data(
        "POST",
        f"/projects/{project_id}/versions/{target_version_id}/publish",
        expected=(200,),
        json_body={"expectedRevision": revision},
    )
    project_after = api.data("GET", f"/projects/{project_id}")
    if str(project_after.get("activeVersionId")) != str(target_version_id):
        raise SeedError(
            f"发布后项目 activeVersionId={project_after.get('activeVersionId')}，"
            f"期望 {target_version_id}"
        )
    return True, str(target_version_id)


def ensure_resource_version(
    api: Api, project_id: str, data_dir: Path
) -> tuple[dict[str, Any], str]:
    versions = list_versions(api, project_id)
    candidates = [
        v
        for v in versions
        if v.get("state") == "READY" and sha_hex(v.get("catalogSha256")) == V8_CATALOG_SHA256
    ]
    problems: list[str] = []
    for candidate in candidates:
        vid = str(candidate.get("id"))
        snapshot_sha = sha_hex(candidate.get("boreholeSnapshotSha256"))
        if snapshot_sha != V8_SNAPSHOT_SHA256:
            problems.append(f"版本 {vid}: boreholeSnapshotSha256={snapshot_sha or '(空)'}")
            continue
        holes, segments = borehole_counts(api, project_id, vid)
        if (holes, segments) != (V8_EXPECT_HOLES, V8_EXPECT_SEGMENTS):
            problems.append(f"版本 {vid}: {holes} 孔 / {segments} 段")
            continue
        log(f"复用已有资源源版本 id={vid}：{holes} 孔 / {segments} 段")
        return candidate, "reused"

    if candidates:
        raise SeedError(
            "存在 catalogSha256 匹配的资源源版本，但快照/钻孔数不符（期望 "
            f"{V8_EXPECT_HOLES} 孔 / {V8_EXPECT_SEGMENTS} 段、快照 {V8_SNAPSHOT_SHA256}）："
            + "；".join(problems)
        )

    version = import_v8_package(api, project_id, data_dir)
    vid = str(version["id"])
    version = get_version(api, project_id, vid)
    verify_version_identity(
        version,
        label="资源源版本（模型生成示例）",
        catalog_sha=V8_CATALOG_SHA256,
        snapshot_sha=V8_SNAPSHOT_SHA256,
    )
    holes, segments = borehole_counts(api, project_id, vid)
    if (holes, segments) != (V8_EXPECT_HOLES, V8_EXPECT_SEGMENTS):
        raise SeedError(
            f"资源源版本 {vid} 钻孔为 {holes} 孔 / {segments} 段，"
            f"期望 {V8_EXPECT_HOLES} 孔 / {V8_EXPECT_SEGMENTS} 段"
        )
    log(f"资源源版本校验通过：id={vid} state=READY {holes} 孔 / {segments} 段")
    return version, "imported"


# ---------------------------------------------------------------------------
# MySQL SQL 种子
# ---------------------------------------------------------------------------


def build_seed_sql(project_id: str, target_id: str, source_id: str, data_dir: Path) -> str:
    for name, value in (("project_id", project_id), ("target_id", target_id), ("source_id", source_id)):
        if not str(value).isdigit():
            raise SeedError(f"{name} 不是数字 ID: {value!r}")
    register_path = require_file(
        ROOT / "backend-java/scripts/register-p5b-boreholes.sql", "register-p5b-boreholes.sql"
    )
    logs_path = require_file(
        data_dir / "sql/borehole_log_segments_3268.sql", "borehole_log_segments_3268.sql"
    )
    register_sql = register_path.read_text(encoding="utf-8").rstrip()
    logs_sql = logs_path.read_text(encoding="utf-8").rstrip()
    return (
        f"SET @project_id={int(project_id)};\n"
        f"SET @target_id={int(target_id)};\n"
        f"SET @source_id={int(source_id)};\n"
        f"{register_sql}\n"
        f"{logs_sql}\n"
    )


def execute_seed_sql(args: argparse.Namespace, sql: str) -> dict[str, Any]:
    container = str(args.mysql_container).strip()
    if container.lower() == "none":
        print(sql, end="" if sql.endswith("\n") else "\n", file=sys.stdout)
        raise SeedError(
            "--mysql-container none：已将完整 SQL 打印到 stdout，未执行。"
            "请将 SQL 手动通过 mysql 执行，或使用 --sql-only 仅生成 SQL。"
        )
    command = [
        "docker",
        "exec",
        "-i",
        "-e",
        "MYSQL_PWD" if not args.mysql_password else f"MYSQL_PWD={args.mysql_password}",
        container,
        "mysql",
        f"-u{args.mysql_user}",
        "--default-character-set=utf8mb4",
        args.mysql_db,
    ]
    log(
        f"通过 docker exec 向容器 {container} 的库 {args.mysql_db} 执行 SQL"
        f"（user={args.mysql_user}，{len(sql.encode('utf-8'))} 字节）"
    )
    try:
        completed = subprocess.run(
            command,
            input=sql.encode("utf-8"),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=600,
            check=False,
        )
    except FileNotFoundError as error:
        raise SeedError(
            "找不到 docker 命令；请改用 --mysql-container none 打印 SQL 手工执行（或 --sql-only）"
        ) from error
    except subprocess.TimeoutExpired as error:
        raise SeedError("docker exec mysql 执行超时（600 秒）") from error
    stdout = completed.stdout.decode("utf-8", "replace")
    stderr = completed.stderr.decode("utf-8", "replace")
    if completed.returncode != 0:
        raise SeedError(
            f"MySQL SQL 执行失败（exit={completed.returncode}）: "
            f"{stderr.strip()[:1200] or stdout.strip()[:1200]}"
        )
    tail = [line for line in stdout.splitlines() if line.strip()][-6:]
    if tail:
        log("MySQL 输出（末尾）: " + " | ".join(tail))
    if "ERROR " in stderr or "ERROR " in stdout:
        raise SeedError(f"MySQL 输出包含错误: {(stderr or stdout).strip()[:1200]}")
    log("SQL 种子执行完成（可重复执行，不产生重复行）")
    return {"executed": True, "container": container, "database": args.mysql_db}


# ---------------------------------------------------------------------------
# 辅助模型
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
        if len(by_kind.get(kind, [])) != 1:
            return False
        row = by_kind[kind][0]
        if sha_hex(row.get("fileSha256")) != fingerprint:
            return False
        if sha_hex(row.get("alignmentSha256")) != ALIGNMENT_SHA256:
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
        raise SeedError("GET auxiliary-models 响应 data 不是数组")
    if aux_rows_match(existing, version_id):
        log(f"附属模型已登记且哈希/配准一致，跳过登记（{len(existing)} 条）")
        return existing, "reused"

    entries: list[tuple[str, str, Path, str]] = []
    for field, (filename, relative, content_type) in AUX_FILES.items():
        file_path = require_file(data_dir / relative, f"附属模型 {relative}")
        entries.append((field, filename, file_path, content_type))
    log("登记附属模型：roadway / workingFace / alignment（+0.321506 m）")
    with contextlib.ExitStack() as stack:
        parts = open_upload_files(stack, entries)
        rows = api.data("POST", path, expected=(200, 201), files=parts, timeout=600)
    if not isinstance(rows, list):
        raise SeedError("POST auxiliary-models 响应 data 不是数组")

    final_rows = api.data("GET", path)
    if not isinstance(final_rows, list) or not aux_rows_match(final_rows, version_id):
        raise SeedError(
            "附属模型登记后校验失败：需要 roadway/workingFace 两条、"
            f"shiftM≈{SHIFT_M}、shiftApplied=true 且文件/配准哈希匹配；"
            f"实际: {json.dumps(final_rows, ensure_ascii=False)[:1000]}"
        )
    log(f"附属模型校验通过：{len(final_rows)} 条（roadway/workingFace，shiftM={SHIFT_M}）")
    return final_rows, "reused" if existing else "registered"


# ---------------------------------------------------------------------------
# 沉陷场
# ---------------------------------------------------------------------------


def settlement_field_matches(field: dict[str, Any]) -> bool:
    return (
        field.get("fieldName") == SETTLEMENT_EXPECT["fieldName"]
        and field.get("dataKind") == SETTLEMENT_EXPECT["dataKind"]
        and int(field.get("stageCount") or 0) == SETTLEMENT_EXPECT["stageCount"]
        and int(field.get("layerCount") or 0) == SETTLEMENT_EXPECT["layerCount"]
        and int(field.get("vertexCount") or 0) == SETTLEMENT_EXPECT["vertexCount"]
        and sha_hex(field.get("manifestSha256")) == SETTLEMENT_MANIFEST_SHA256
        and sha_hex(field.get("dataSha256")) == SETTLEMENT_DATA_SHA256
        and sha_hex(field.get("npzSha256")) == SETTLEMENT_NPZ_SHA256
    )


def ensure_settlement_field(
    api: Api, project_id: str, version_id: str, data_dir: Path
) -> tuple[dict[str, Any], str]:
    path = f"/projects/{project_id}/versions/{version_id}/settlement-fields"
    fields = api.data("GET", path)
    if not isinstance(fields, list):
        raise SeedError("GET settlement-fields 响应 data 不是数组")
    existing = next((f for f in fields if f.get("fieldName") == SETTLEMENT_FIELD_NAME), None)
    if existing is not None and settlement_field_matches(existing):
        log(f"沉陷场 {SETTLEMENT_FIELD_NAME} 已登记且哈希一致，跳过登记")
        return existing, "reused"

    out_dir = data_dir / "settlement/formal_8obj"
    manifest = require_file(out_dir / "manifest.json", "沉陷场 manifest.json")
    data_file = require_file(out_dir / "settlement_field.bin", "沉陷场 settlement_field.bin")
    npz_file = require_file(out_dir / "settlement_field.npz", "沉陷场 settlement_field.npz")
    log(f"登记沉陷场 {SETTLEMENT_FIELD_NAME}（4 阶段 / 8 对象 / 344047 顶点，模拟数据）")
    with contextlib.ExitStack() as stack:
        manifest_handle = stack.enter_context(manifest.open("rb"))
        data_handle = stack.enter_context(data_file.open("rb"))
        npz_handle = stack.enter_context(npz_file.open("rb"))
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
    data = payload.get("data") or {}
    field = data.get("field")
    if not isinstance(field, dict):
        raise SeedError(f"登记沉陷场响应缺少 data.field: {str(payload)[:600]}")
    if not settlement_field_matches(field):
        raise SeedError(
            "登记沉陷场返回结果与预期不符: " + json.dumps(field, ensure_ascii=False)[:1000]
        )
    final_fields = api.data("GET", path)
    saved = next(
        (f for f in (final_fields or []) if f.get("fieldName") == SETTLEMENT_FIELD_NAME), None
    )
    if saved is None or not settlement_field_matches(saved):
        raise SeedError("沉陷场登记后回读校验失败")
    log(
        f"沉陷场校验通过：id={saved.get('id')} stageCount={saved.get('stageCount')} "
        f"layerCount={saved.get('layerCount')} vertexCount={saved.get('vertexCount')} "
        f"dataKind={saved.get('dataKind')} reused={data.get('reused')}"
    )
    return saved, "reused" if existing is not None else "registered"


# ---------------------------------------------------------------------------
# 书签
# ---------------------------------------------------------------------------


def ensure_bookmark(
    api: Api, project_id: str, version_id: str, data_dir: Path
) -> tuple[dict[str, Any] | None, str]:
    path = f"/projects/{project_id}/section-bookmarks"
    bookmarks = api.paged(path, page_size=100)
    existing = next((b for b in bookmarks if b.get("name") == BOOKMARK_NAME), None)
    if existing is not None:
        log(f"书签「{BOOKMARK_NAME}」已存在（id={existing.get('id')}），跳过登记")
        return existing, "reused"

    bookmark_file = require_file(data_dir / BOOKMARK_REL, "示例书签 JSON")
    try:
        body = json.loads(bookmark_file.read_text(encoding="utf-8"))
    except ValueError as error:
        raise SeedError(f"示例书签 JSON 解析失败: {bookmark_file}: {error}") from error
    if not isinstance(body, dict):
        raise SeedError(f"示例书签 JSON 必须是对象: {bookmark_file}")
    body["modelVersionId"] = str(version_id)

    payload = api.json(
        "POST",
        path,
        expected=(200, 201),
        json_body=body,
    )
    created = payload.get("data") or {}
    if created.get("name") != BOOKMARK_NAME or str(created.get("modelVersionId")) != str(version_id):
        raise SeedError(
            "登记书签返回结果与预期不符: " + json.dumps(created, ensure_ascii=False)[:800]
        )
    log(f"已登记书签「{BOOKMARK_NAME}」id={created.get('id')} modelVersionId={version_id}")
    return created, "registered"


# ---------------------------------------------------------------------------
# 最终验收
# ---------------------------------------------------------------------------


def run_final_checks(
    api: Api,
    project_id: str,
    target_version_id: str,
    resource_version_id: str,
    skip_bookmark: bool,
) -> dict[str, Any]:
    target = get_version(api, project_id, target_version_id)
    verify_version_identity(
        target,
        label="目标版本（12-04 正式包）",
        catalog_sha=V7_CATALOG_SHA256,
        snapshot_sha=V7_SNAPSHOT_SHA256,
    )
    target_holes, target_segments = borehole_counts(api, project_id, target_version_id)
    if (target_holes, target_segments) != (V7_EXPECT_HOLES, V7_EXPECT_SEGMENTS):
        raise SeedError(
            f"最终校验失败：目标版本钻孔 {target_holes}/{target_segments}，"
            f"期望 {V7_EXPECT_HOLES}/{V7_EXPECT_SEGMENTS}"
        )

    resource = get_version(api, project_id, resource_version_id)
    verify_version_identity(
        resource,
        label="资源源版本（模型生成示例）",
        catalog_sha=V8_CATALOG_SHA256,
        snapshot_sha=V8_SNAPSHOT_SHA256,
    )
    resource_holes, resource_segments = borehole_counts(api, project_id, resource_version_id)
    if (resource_holes, resource_segments) != (V8_EXPECT_HOLES, V8_EXPECT_SEGMENTS):
        raise SeedError(
            f"最终校验失败：资源源版本钻孔 {resource_holes}/{resource_segments}，"
            f"期望 {V8_EXPECT_HOLES}/{V8_EXPECT_SEGMENTS}"
        )

    res_holes, res_segments = borehole_counts(
        api, project_id, target_version_id, scope="RESOURCE"
    )
    if (res_holes, res_segments) != (RESOURCE_EXPECT_HOLES, RESOURCE_EXPECT_SEGMENTS):
        raise SeedError(
            f"最终校验失败：RESOURCE 钻孔 {res_holes} 孔 / {res_segments} 段，"
            f"期望 {RESOURCE_EXPECT_HOLES} 孔 / {RESOURCE_EXPECT_SEGMENTS} 段。"
            "请确认 SQL 种子已成功执行（borehole_resource_sources 绑定与 3268 层段）。"
        )

    aux_rows = api.data("GET", f"/projects/{project_id}/versions/{target_version_id}/auxiliary-models")
    if not isinstance(aux_rows, list) or not aux_rows_match(aux_rows, target_version_id):
        raise SeedError(
            "最终校验失败：附属模型记录不符合预期（roadway/workingFace，shiftM≈0.321506，"
            f"shiftApplied=true，哈希匹配）；实际: {json.dumps(aux_rows, ensure_ascii=False)[:800]}"
        )

    fields = api.data("GET", f"/projects/{project_id}/versions/{target_version_id}/settlement-fields")
    field = next(
        (f for f in (fields or []) if f.get("fieldName") == SETTLEMENT_FIELD_NAME), None
    ) if isinstance(fields, list) else None
    if field is None or not settlement_field_matches(field):
        raise SeedError(
            f"最终校验失败：未找到或不符合预期的沉陷场 {SETTLEMENT_FIELD_NAME}；"
            f"实际: {json.dumps(fields, ensure_ascii=False)[:800]}"
        )

    bookmark = None
    if not skip_bookmark:
        bookmarks = api.paged(f"/projects/{project_id}/section-bookmarks", page_size=100)
        bookmark = next((b for b in bookmarks if b.get("name") == BOOKMARK_NAME), None)
        if bookmark is None:
            raise SeedError(f"最终校验失败：未找到书签「{BOOKMARK_NAME}」")

    return {
        "targetVersion": {
            "versionId": str(target_version_id),
            "state": target.get("state"),
            "catalogSha256": sha_hex(target.get("catalogSha256")),
            "boreholeSnapshotSha256": sha_hex(target.get("boreholeSnapshotSha256")),
            "holes": target_holes,
            "segments": target_segments,
        },
        "resourceVersion": {
            "versionId": str(resource_version_id),
            "state": resource.get("state"),
            "catalogSha256": sha_hex(resource.get("catalogSha256")),
            "boreholeSnapshotSha256": sha_hex(resource.get("boreholeSnapshotSha256")),
            "holes": resource_holes,
            "segments": resource_segments,
        },
        "resourceBoreholes": {"scope": "RESOURCE", "holes": res_holes, "segments": res_segments},
        "auxiliaryModels": {
            "count": len(aux_rows),
            "kinds": sorted(str(row.get("kind")) for row in aux_rows),
            "shiftM": SHIFT_M,
            "shiftApplied": True,
        },
        "settlementField": {
            "id": str(field.get("id")),
            "fieldName": field.get("fieldName"),
            "stageCount": field.get("stageCount"),
            "layerCount": field.get("layerCount"),
            "vertexCount": field.get("vertexCount"),
            "dataKind": field.get("dataKind"),
            "manifestSha256": sha_hex(field.get("manifestSha256")),
            "dataSha256": sha_hex(field.get("dataSha256")),
            "npzSha256": sha_hex(field.get("npzSha256")),
        },
        "bookmark": None
        if bookmark is None
        else {
            "id": str(bookmark.get("id")),
            "name": bookmark.get("name"),
            "modelVersionId": str(bookmark.get("modelVersionId")),
        },
    }


# ---------------------------------------------------------------------------
# 入口
# ---------------------------------------------------------------------------


def default_password() -> str:
    return (
        os.environ.get("DEMO_ADMIN_PASSWORD")
        or os.environ.get("ADMIN_PASSWORD")
        or ""
    )


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="把 deploy-data/ 完整数据幂等登记到 GeoMine3D Java 后端",
        formatter_class=argparse.ArgumentDefaultsHelpFormatter,
    )
    parser.add_argument("--base-url", default="http://127.0.0.1:18080/api/v1",
                        help="Java API 根地址（含 /api/v1）")
    parser.add_argument("--username", default=os.environ.get("DEMO_ADMIN", "admin"),
                        help="管理员用户名（默认环境变量 DEMO_ADMIN 或 admin）")
    parser.add_argument("--password", default=default_password(),
                        help="管理员密码（默认环境变量 DEMO_ADMIN_PASSWORD / ADMIN_PASSWORD 或 Admin@12345）")
    parser.add_argument("--project-id", default=None,
                        help="目标项目 ID；省略时按项目名「锦界煤矿三维地质模型」或唯一项目探测，无则新建")
    parser.add_argument("--version-id", default=None,
                        help="目标版本 ID（12-04 正式包）；省略时按 catalogSha256 自动探测或导入")
    parser.add_argument("--mysql-container", default="geomine3d-java-mysql",
                        help="执行 SQL 的 MySQL 容器名；none 表示打印 SQL 到 stdout 后退出（非零）")
    parser.add_argument("--mysql-user", default="geomine3d", help="MySQL 用户名")
    parser.add_argument("--mysql-password", default=None, help="MySQL 密码（通过 MYSQL_PWD 传入）")
    parser.add_argument("--mysql-db", default="geomine3d", help="MySQL 数据库名")
    parser.add_argument("--data-dir", default=str(ROOT / "deploy-data"),
                        help="deploy-data 目录（默认仓库根下 deploy-data）")
    parser.add_argument("--skip-bookmark", action="store_true", help="跳过示例书签登记与校验")
    parser.add_argument("--sql-only", action="store_true",
                        help="只生成并打印 SQL 到 stdout 不执行（前置 API 探测/补录仍会执行）")
    return parser


def summary_next_steps(project_id: str, version_id: str, active_version_id: str | None) -> list[str]:
    steps = []
    if str(project_id) != "7" or str(version_id) != "7":
        steps.append(
            "当前项目/版本 ID 与默认 7/7 不同：请将 backend-java/.env 中 "
            f"VITE_JAVA_PROJECT_ID={project_id}、VITE_JAVA_VERSION_ID={version_id}，"
            "然后执行 start-docker.bat rebuild（或 docker compose --profile app up -d --build --wait）"
        )
    else:
        steps.append(
            "项目/版本 ID 为默认 7/7：若 backend-java/.env 已配置 "
            "VITE_JAVA_PROJECT_ID=7、VITE_JAVA_VERSION_ID=7 则无需重新构建前端"
        )
    if active_version_id is not None and str(active_version_id) != str(version_id):
        steps.append(f"注意：项目当前活动版本为 {active_version_id}，不是目标版本 {version_id}")
    return steps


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

        project, project_action = resolve_project(api, args.project_id)
        project_id = str(project["id"])

        target, target_action = ensure_target_version(
            api, project_id, project, args.version_id, data_dir
        )
        target_id = str(target["id"])
        published, active_version_id = ensure_project_active_version(api, project_id, target_id)

        resource, resource_action = ensure_resource_version(api, project_id, data_dir)
        resource_id = str(resource["id"])

        sql = build_seed_sql(project_id, target_id, resource_id, data_dir)
        if args.sql_only:
            log("--sql-only：仅生成并打印 SQL，不执行数据库与后续登记步骤")
            print(sql, end="" if sql.endswith("\n") else "\n", file=sys.stdout)
            return 0

        sql_result = execute_seed_sql(args, sql)

        aux_rows, aux_action = ensure_auxiliary_models(api, project_id, target_id, data_dir)
        settlement, settlement_action = ensure_settlement_field(
            api, project_id, target_id, data_dir
        )
        bookmark = None
        bookmark_action = "skipped"
        if not args.skip_bookmark:
            bookmark, bookmark_action = ensure_bookmark(api, project_id, target_id, data_dir)
        else:
            log("--skip-bookmark：跳过示例书签登记")

        checks = run_final_checks(
            api, project_id, target_id, resource_id, args.skip_bookmark
        )
        summary = {
            "ok": True,
            "baseUrl": args.base_url,
            "projectId": project_id,
            "projectName": project.get("name"),
            "actions": {
                "project": project_action,
                "targetVersion": target_action,
                "published": published,
                "resourceVersion": resource_action,
                "sql": "executed" if sql_result.get("executed") else "skipped",
                "auxiliaryModels": aux_action,
                "settlementField": settlement_action,
                "bookmark": bookmark_action,
            },
            "activeVersionId": active_version_id,
            "checks": checks,
            "nextSteps": summary_next_steps(project_id, target_id, active_version_id),
        }
        log(
            f"完成：project={project_id} target={target_id} source={resource_id} "
            f"RESOURCE={checks['resourceBoreholes']['holes']}/{checks['resourceBoreholes']['segments']} "
            f"aux={checks['auxiliaryModels']['count']} "
            f"settlement={checks['settlementField']['stageCount']}/"
            f"{checks['settlementField']['layerCount']}/"
            f"{checks['settlementField']['vertexCount']}"
        )
        for step in summary["nextSteps"]:
            log(f"下一步: {step}")
        print(json.dumps(summary, ensure_ascii=False, indent=2))
        return 0
    except SeedError as error:
        print(f"[失败] {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

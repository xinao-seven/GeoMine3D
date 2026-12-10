"""从交付包文件夹导入项目:前端选择文件夹整体上传,后端建项目并注册模型。

链路(事务契约与建模任务 run_modeling_job 一致):
1. 校验并流式落盘:上传的每个文件按 ``filename`` 里的包内相对路径写进
   ``projects/<pid>/.tmp-import-<rand>/`` 暂存区(路径穿越/重复/超限都拒绝);
2. 校验并**归一化** ``catalog.json``(包根必含;分层编码兼容 ``layer`` 方言并统一
   为 ``code``、``index`` 按位置补齐后回写,见 DELIVERY_PACKAGE_SPEC.md),且每个
   layer 的 ``<code>.glb`` 必须已上传;
3. ``publish_package`` 把暂存区搬成不可变的 ``packages/<hash>/``;
4. ``origin_restore`` 写回 project(与建模流程同款),再复用
   ``register_models_from_catalog`` 幂等注册分层/合并模型(只 flush 不 commit);
5. ImportRun 流水与项目在**单个事务**里 commit,之后才原子切 ``active.json``
   指针并回收旧包——“先让数据一致,再让产物可见”。
6. 任一步失败:回滚 + 清掉整个 ``projects/<pid>/``(导入必建新项目,回滚后该
   目录必为孤儿;删项目清理逻辑因此天然覆盖本功能)。

锦界专属的 ``workings_glb``(roadways/工作面)、合并场景与 ``z20/`` 预缩放副本
现在作为**辅助模型**与分层一起注册(见 modeling_service._auxiliary_specs):
它们不进入剖面 8 对象契约,只作为独立资产随同一份内容寻址包发布。catalog 未
声明且包内也没有这些文件时,导入行为与旧版完全一致。
"""
from __future__ import annotations

import asyncio
import json
import shutil
import uuid
from pathlib import Path
from typing import Any

from fastapi import UploadFile
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.exceptions import AppError
from app.core.logging import get_logger
from app.models.project import Project
from app.models.workspace import ImportRun
from app.services.model_paths import (
    activate_package,
    project_dir,
    project_staging_dir,
    prune_packages,
    publish_package,
)
from app.services.modeling_service import register_models_from_catalog

logger = get_logger("app.package_import")

# 单次导入允许的文件数上限(交付包远达不到;超限基本说明选错了目录)
MAX_PACKAGE_FILES = 2000


class PackageImportService:
    """交付包导入的请求级操作,随请求会话开关(与 ProjectService 同款)。"""

    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def import_package(
        self, *, name: str, description: str, files: list[UploadFile]
    ) -> Project:
        """把上传的交付包文件集发布为**新项目**:建项目 → 发布 → 注册 → 生效。"""
        if not files:
            raise AppError("PACKAGE_IMPORT_EMPTY", "没有收到任何文件", status_code=400)

        clean_name = (name or "").strip()
        project = Project(
            name=clean_name,
            description=(description or "").strip() or None,
            coordinate_system="Gauss-Kruger",
        )
        self.session.add(project)
        # flush 拿到 id,暂存区/产物目录都挂在它下面;失败由外层回滚。
        await self.session.flush()

        staging = project_staging_dir(project.id, f"import-{uuid.uuid4().hex[:8]}")
        staging.mkdir(parents=True, exist_ok=True)
        try:
            saved = await _save_files(staging, files)
            catalog = await _load_catalog(staging)
            _ensure_layer_files(staging, catalog)

            published = await asyncio.to_thread(publish_package, project.id, staging)

            vertical_scale = _apply_origin(project, published.catalog)
            asset_count = await register_models_from_catalog(
                self.session,
                project,
                published.directory,
                published.catalog,
                vertical_scale,
                published=published,
            )

            summary = {
                "source": "package-import",
                "files": len(saved),
                "bytes": sum(saved.values()),
                "layers": len(catalog.get("layers") or []),
                "model_assets": asset_count,
                "package_hash": published.content_hash,
            }
            self.session.add(
                ImportRun(
                    project_id=project.id,
                    source="package-import",
                    status="completed",
                    summary_json=summary,
                )
            )
            await self.session.commit()
        except Exception:
            # 注册可能已写入部分数据;回滚后整个项目目录都是本次导入的孤儿,一并清掉。
            await self.session.rollback()
            await asyncio.to_thread(
                shutil.rmtree, project_dir(project.id), ignore_errors=True
            )
            raise

        await self.session.refresh(project)
        await asyncio.to_thread(_activate_and_prune, project.id, published.content_hash)
        logger.info(
            "交付包导入完成:项目 %s(%s),内容指纹 %s,%d 个文件 / %.1f MB / %d 个资产",
            project.name,
            project.id,
            published.content_hash[:16],
            len(saved),
            sum(saved.values()) / 1024 / 1024,
            asset_count,
        )
        return project


def _activate_and_prune(project_id: str, content_hash: str) -> None:
    """commit 之后才调用:原子切换生效指针,再回收旧内容目录。"""
    activate_package(project_id, content_hash)
    prune_packages(project_id, content_hash)


def _apply_origin(project: Project, catalog: dict[str, Any]) -> float:
    """把 catalog 的 origin_restore 写回项目(与建模流程 _register_results 一致)。"""
    restore = catalog.get("origin_restore") or {}
    vertical_scale = float(restore.get("display_recommendation", {}).get("z_scale") or 20)
    project.coordinate_system = "Gauss-Kruger"
    project.origin_x = float(restore.get("x_origin_m", 0))
    project.origin_y = float(restore.get("y_origin_m", 0))
    project.origin_z = float(restore.get("z_origin_m", 0))
    project.vertical_scale = vertical_scale
    return vertical_scale


def _sanitize_relative_path(raw: str | None) -> str:
    """把 multipart filename 当作包内 POSIX 相对路径清洗;不合法直接拒绝。

    前端按 ``webkitRelativePath`` 剥掉所选文件夹名后上传,这里仍按“不可信输入”
    防御:拒绝绝对路径、``..`` 上跳、盘符与空路径。
    """
    name = (raw or "").strip().replace("\\", "/")
    if not name:
        raise AppError(
            "PACKAGE_FILE_PATH_INVALID",
            f"上传文件缺少包内相对路径: {raw!r}",
            status_code=400,
        )
    parts = [part for part in name.split("/") if part not in ("", ".")]
    if not parts or name.startswith("/") or any(part == ".." for part in parts):
        raise AppError(
            "PACKAGE_FILE_PATH_INVALID",
            f"上传文件的包内路径不合法: {raw!r}",
            status_code=400,
        )
    if any(":" in part for part in parts):
        # Windows 盘符(C:/)或带冒号的保留名一律不收
        raise AppError(
            "PACKAGE_FILE_PATH_INVALID",
            f"上传文件的包内路径不合法: {raw!r}",
            status_code=400,
        )
    return "/".join(parts)


async def _save_files(staging: Path, files: list[UploadFile]) -> dict[str, int]:
    """逐文件流式落盘到暂存区,返回 ``相对路径 -> 字节数``。

    单文件上限 ``max_upload_size_mb``,整包上限 ``max_package_upload_mb``;
    任一文件为空/超限/路径重复都整体拒绝(外层会清掉暂存区)。
    """
    if len(files) > MAX_PACKAGE_FILES:
        raise AppError(
            "PACKAGE_TOO_LARGE",
            f"文件数量超过限制 {MAX_PACKAGE_FILES}(请确认选择的是交付包目录)",
            status_code=413,
        )
    max_file_bytes = settings.max_upload_size_mb * 1024 * 1024
    max_total_bytes = settings.max_package_upload_mb * 1024 * 1024
    root = staging.resolve()

    saved: dict[str, int] = {}
    total = 0
    for upload in files:
        relative = _sanitize_relative_path(upload.filename)
        if relative in saved:
            raise AppError(
                "PACKAGE_FILE_DUPLICATE",
                f"包内出现重复路径: {relative}",
                status_code=400,
            )
        target = (staging / relative).resolve()
        if root not in target.parents:
            raise AppError(
                "PACKAGE_FILE_PATH_INVALID",
                f"上传文件的包内路径越界: {upload.filename!r}",
                status_code=400,
            )
        target.parent.mkdir(parents=True, exist_ok=True)
        size = 0
        with target.open("wb") as handle:
            while chunk := await upload.read(1024 * 1024):
                size += len(chunk)
                total += len(chunk)
                if size > max_file_bytes:
                    handle.close()
                    target.unlink(missing_ok=True)
                    raise AppError(
                        "PACKAGE_TOO_LARGE",
                        f"文件超过大小限制 {settings.max_upload_size_mb}MB: {relative}",
                        status_code=413,
                    )
                if total > max_total_bytes:
                    handle.close()
                    target.unlink(missing_ok=True)
                    raise AppError(
                        "PACKAGE_TOO_LARGE",
                        f"交付包总大小超过限制 {settings.max_package_upload_mb}MB",
                        status_code=413,
                    )
                handle.write(chunk)
        if size == 0:
            target.unlink(missing_ok=True)
            raise AppError(
                "PACKAGE_IMPORT_EMPTY", f"上传文件为空: {relative}", status_code=400
            )
        saved[relative] = size
    return saved


async def _load_catalog(staging: Path) -> dict[str, Any]:
    """读取包根 catalog.json,校验并**归一化**后回写暂存区(阻塞 I/O 放线程)。

    归一化让"算法方言"与建模引擎的标准 schema 对齐(见
    model-thesis-private/DELIVERY_PACKAGE_SPEC.md):

    - 分层编码兼容 ``code``(标准)与 ``layer``(chapter05 脚本方言),统一写回 ``code``;
      注册阶段遇到没有 ``code`` 的层会**静默跳过**,必须在这里补齐;
    - ``index`` 缺省时按数组位置(1 起)补齐;
    - 编码不得含路径分隔符/``..``( ``<code>.glb`` 要参与文件路径拼接)。

    归一化结果直接覆盖暂存区里的 catalog.json——发布后服务端包副本即标准
    schema,重建脚本等下游工具不需要再认方言;用户原始文件夹不受影响。
    """

    def _read_normalize() -> Any:
        catalog_path = staging / "catalog.json"
        try:
            catalog = json.loads(catalog_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        if not isinstance(catalog, dict):
            return None
        layers = catalog.get("layers")
        if not isinstance(layers, list) or not layers:
            return catalog
        for position, layer in enumerate(layers, start=1):
            if not isinstance(layer, dict):
                return catalog
            code = str(layer.get("code") or layer.get("layer") or "").strip()
            layer["code"] = code
            if layer.get("index") is None:
                layer["index"] = position
        catalog_path.write_text(
            json.dumps(catalog, ensure_ascii=False, indent=2), encoding="utf-8"
        )
        return catalog

    catalog = await asyncio.to_thread(_read_normalize)
    if not isinstance(catalog, dict):
        raise AppError(
            "PACKAGE_CATALOG_INVALID",
            "交付包缺少 catalog.json 或内容不是合法 JSON 对象",
            status_code=400,
        )
    layers = catalog.get("layers")
    if not isinstance(layers, list) or not layers:
        raise AppError(
            "PACKAGE_CATALOG_INVALID",
            "catalog.json 缺少 layers 列表",
            status_code=400,
        )
    for layer in layers:
        if not isinstance(layer, dict):
            raise AppError(
                "PACKAGE_CATALOG_INVALID",
                "catalog.json 的 layers 存在非对象元素",
                status_code=400,
            )
        code = str(layer.get("code") or "").strip()
        if not code:
            raise AppError(
                "PACKAGE_CATALOG_INVALID",
                "catalog.json 存在缺少 code/layer 编码的分层",
                status_code=400,
            )
        if any(bad in code for bad in ("/", "\\", "..")):
            raise AppError(
                "PACKAGE_CATALOG_INVALID",
                f"分层编码不得包含路径分隔符: {code}",
                status_code=400,
            )
    return catalog


def _ensure_layer_files(staging: Path, catalog: dict[str, Any]) -> None:
    """发布前确认每个分层的渲染轨 GLB 都已上传(比注册阶段的报错更友好)。"""
    missing = [
        code
        for code in (str(layer.get("code") or "").strip() for layer in catalog["layers"])
        if not (staging / f"{code}.glb").is_file()
    ]
    if missing:
        raise AppError(
            "PACKAGE_LAYER_FILE_MISSING",
            f"以下分层的 GLB 文件不在所选文件夹中: {', '.join(missing)}",
            status_code=400,
        )

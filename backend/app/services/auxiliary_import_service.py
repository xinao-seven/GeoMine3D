"""显式导入辅助模型：巷道 / 工作面 / 合并浏览模型（12-04 论文展示包）。

为什么单独一条导入链路：

- 正式 12-04 融合包（8 对象）本身只含地层与 shells，不含井巷工程；巷道/工作面
  数据来自 QA 运行时目录（``engineering_layers/roadways.glb`` 等），与历史
  ``web_package_hybrid5`` 的同名文件**哈希不同**，不能混用。
- 这些模型不属于剖面 8 对象契约，只在资源面板作为可独立显隐的辅助图层；
  因此不写入交付包 catalog，也不影响既有分层/合并资产。

存储与版本口径与交付包一致：

1. 文件按内容寻址写入 ``projects/<pid>/auxiliary/<sha256 前 16 位>/<文件名>``；
   同名同内容重复导入直接复用，不产生第二份文件。
2. 资产 identity 仍是 ``(project_id, metadata.catalog_code)``，重复导入只把
   v1 版本重新指向新内容（Python 侧资产版本可变，与建模/交付包注册一致）。
3. ``engineering_alignment.json`` 里的 ``shift_m`` 原样写进 metadata
   ``z_offset_m`` 等字段；前端加载时只按该值做一次垂向配准，避免重复平移。
"""
from __future__ import annotations

import hashlib
import json
import os
import uuid
from pathlib import Path
from typing import Any

from fastapi import UploadFile
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.exceptions import AppError
from app.models.asset import ModelAsset, ModelVersion
from app.models.project import Project
from app.services.model_paths import project_dir, public_url, relative_to_root

# 辅助模型文件名 → (资产编码, model_type, 显示名)
AUXILIARY_ASSETS: dict[str, tuple[str, str, str]] = {
    "roadways.glb": ("ROADWAYS", "roadway", "巷道模型"),
    "working_faces.glb": ("WORKING_FACES", "working_face", "工作面模型"),
    "model_combined.glb": ("COMBINED_AUX", "stratum", "合并浏览模型"),
    "model_combined_z20.glb": ("COMBINED_Z20_AUX", "stratum", "合并浏览模型（20× 预缩放）"),
}


def _safe_filename(raw: str | None) -> str:
    """只保留文件名本身（拒绝路径分隔符/上跳），辅助导入按扁平文件名匹配。"""
    name = Path(str(raw or "").replace("\\", "/")).name.strip()
    if not name or name in (".", ".."):
        raise AppError("AUX_FILE_NAME_INVALID", f"辅助模型文件名不合法: {raw!r}", status_code=400)
    if not name.lower().endswith(".glb"):
        raise AppError("AUX_FILE_NAME_INVALID", f"辅助模型必须是 GLB: {name}", status_code=400)
    return name


def _read_alignment(raw: bytes) -> dict[str, dict[str, Any]]:
    """解析 engineering_alignment.json：``[{asset, shift_m:[x,y,z]}]`` → 按文件名索引。"""
    try:
        payload = json.loads(raw.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise AppError(
            "AUX_ALIGNMENT_INVALID", f"配准文件不是合法 JSON: {exc}", status_code=400
        ) from exc
    if isinstance(payload, dict):
        payload = payload.get("assets") or payload.get("items") or []
    if not isinstance(payload, list):
        raise AppError("AUX_ALIGNMENT_INVALID", "配准文件必须是数组", status_code=400)
    result: dict[str, dict[str, Any]] = {}
    for item in payload:
        if not isinstance(item, dict):
            continue
        asset = Path(str(item.get("asset") or "")).name
        if not asset:
            continue
        shift = item.get("shift_m") or [0, 0, 0]
        if not isinstance(shift, list) or len(shift) != 3:
            shift = [0, 0, 0]
        result[asset] = {
            "shift_m": [float(value or 0) for value in shift],
            "global_z_range_m": item.get("global_z_range_m"),
            "type": item.get("type"),
        }
    return result


class AuxiliaryImportService:
    """辅助模型导入的请求级操作（与 PackageImportService 同款，随会话开关）。"""

    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def import_files(
        self,
        project_id: str,
        files: list[UploadFile],
        *,
        alignment: UploadFile | None = None,
        z_offset_m: float = 0.0,
    ) -> list[ModelAsset]:
        project: Project | None = await self.session.get(Project, project_id)
        if project is None:
            raise AppError("PROJECT_NOT_FOUND", "项目不存在", status_code=404)
        if not files:
            raise AppError("AUX_IMPORT_EMPTY", "没有收到任何辅助模型文件", status_code=400)

        alignment_map: dict[str, dict[str, Any]] = {}
        if alignment is not None:
            alignment_map = _read_alignment(await alignment.read())

        registered: list[ModelAsset] = []
        for upload in files:
            filename = _safe_filename(upload.filename)
            raw = await upload.read()
            if not raw:
                raise AppError("AUX_IMPORT_EMPTY", f"辅助模型文件为空: {filename}", status_code=400)
            if len(raw) > settings.max_upload_size_mb * 1024 * 1024:
                raise AppError(
                    "AUX_FILE_TOO_LARGE",
                    f"辅助模型超过大小限制 {settings.max_upload_size_mb}MB: {filename}",
                    status_code=413,
                )
            digest = hashlib.sha256(raw).hexdigest()
            path = await _store_content(project_id, digest, filename, raw)
            asset = await self._register_asset(
                project, path, digest, filename,
                alignment=alignment_map.get(filename),
                z_offset_m=z_offset_m,
            )
            registered.append(asset)
        await self.session.commit()
        for asset in registered:
            await self.session.refresh(asset)
        return registered

    async def _register_asset(
        self,
        project: Project,
        path: Path,
        digest: str,
        filename: str,
        *,
        alignment: dict[str, Any] | None,
        z_offset_m: float,
    ) -> ModelAsset:
        code, model_type, display_name = AUXILIARY_ASSETS.get(
            filename.lower(), (path.stem.upper(), "other", path.stem)
        )
        # z20 文件名即使不在映射表里，也按预缩放处理
        is_z20 = "z20" in filename.lower()
        relative_path = relative_to_root(path)

        existing = await self.session.scalar(
            select(ModelAsset).where(
                ModelAsset.project_id == project.id,
            )
        )
        rows = list(
            await self.session.scalars(
                select(ModelAsset).where(ModelAsset.project_id == project.id)
            )
        )
        asset = next(
            (
                row
                for row in rows
                if (row.metadata_json or {}).get("catalog_code") == code
            ),
            None,
        )
        if asset is None:
            asset = ModelAsset(project_id=project.id)
            self.session.add(asset)
        asset.name = display_name
        asset.model_type = model_type
        asset.status = "ready"
        shift = (alignment or {}).get("shift_m") or [0.0, 0.0, z_offset_m]
        metadata: dict[str, Any] = {
            "source": "auxiliary-import",
            "source_file": relative_path,
            "catalog_code": code,
            "auxiliary": True,
            "format": "glb",
            "local_coordinates": True,
            # z20 几何已预乘显示倍率；其余辅助模型按项目基准 20× 显示
            "vertical_scale": 1 if is_z20 else project.vertical_scale,
            "render_file": relative_path,
            "variant_urls": {
                "render": public_url(relative_path, digest[:8]),
                "shell": None,
            },
            # 垂向配准：+0.321506 m（QA engineering_alignment.json），只施加一次
            "z_offset_m": float(shift[2] or 0.0),
            "x_offset_m": float(shift[0] or 0.0),
            "y_offset_m": float(shift[1] or 0.0),
            "alignment": alignment or None,
        }
        if is_z20:
            metadata["z20"] = True
            metadata["combined"] = True
        asset.metadata_json = metadata
        await self.session.flush()

        version = await self.session.scalar(
            select(ModelVersion).where(
                ModelVersion.model_id == asset.id,
                ModelVersion.version == 1,
            )
        )
        if version is None:
            version = ModelVersion(model_id=asset.id, version=1)
            self.session.add(version)
        version.file_path = relative_path
        version.storage_scope = "server_static"
        version.file_size = path.stat().st_size
        version.content_hash = digest
        version.draco_compressed = False
        await self.session.flush()
        asset.current_version_id = version.id
        return asset


async def _store_content(project_id: str, digest: str, filename: str, raw: bytes) -> Path:
    """把文件写进 ``projects/<pid>/auxiliary/<sha 前16>/<文件名>``（幂等、原子替换）。"""
    target_dir = project_dir(project_id) / "auxiliary" / digest[:16]
    target = target_dir / filename
    if target.is_file() and target.stat().st_size == len(raw):
        return target
    target_dir.mkdir(parents=True, exist_ok=True)
    tmp = target_dir / f".tmp-{uuid.uuid4().hex}-{filename}"
    tmp.write_bytes(raw)
    os.replace(tmp, target)
    return target

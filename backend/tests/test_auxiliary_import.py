"""辅助模型显式导入：配准解析、文件名防御、内容寻址与幂等。

覆盖：
1. 纯逻辑：engineering_alignment.json 解析、辅助文件名清洗（拒绝路径穿越/非 GLB）；
2. 数据库链路：roadways/working_faces 注册为 roadway/working_face，
   shift_m 写入 metadata，版本指向 projects/<pid>/auxiliary/<hash>/，
   同内容重复导入不新增资产/不产生第二份文件。
"""
from __future__ import annotations

import io
import json
from pathlib import Path

import pytest
from sqlalchemy import delete, select, text
from starlette.datastructures import UploadFile

from app.core.config import settings
from app.core.database import AsyncSessionFactory, engine
from app.core.exceptions import AppError
from app.models.asset import ModelAsset
from app.models.project import Project
from app.services.auxiliary_import_service import (  # noqa: PLC2701 - 单测验证内部实现
    AuxiliaryImportService,
    _read_alignment,
    _safe_filename,
)


@pytest.fixture(autouse=True)
async def _dispose_engine_after_each_test() -> None:
    yield
    await engine.dispose()


@pytest.fixture(autouse=True)
def _isolated_model_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    monkeypatch.setattr(settings, "source_model_dir", tmp_path / "models")
    root = tmp_path / "models"
    root.mkdir(parents=True, exist_ok=True)
    return root


def _upload(name: str, data: bytes) -> UploadFile:
    return UploadFile(file=io.BytesIO(data), filename=name)


async def _open_session_or_skip():
    try:
        async with AsyncSessionFactory() as session:
            await session.execute(text("SELECT 1"))
    except Exception as exc:  # noqa: BLE001 - 任何连接问题都按“不可用”处理
        pytest.skip(f"MySQL 不可用,跳过数据库用例: {exc}")


class TestPureLogic:
    def test_alignment_list_and_object(self) -> None:
        payload = [
            {"asset": "roadways.glb", "shift_m": [0, 0, 0.321506], "type": "roadway"},
            {"asset": "working_faces.glb", "shift_m": [1, 2, 3]},
        ]
        parsed = _read_alignment(json.dumps(payload).encode())
        assert parsed["roadways.glb"]["shift_m"] == [0.0, 0.0, 0.321506]
        assert parsed["working_faces.glb"]["shift_m"] == [1.0, 2.0, 3.0]

        wrapped = _read_alignment(json.dumps({"assets": payload}).encode())
        assert wrapped["roadways.glb"]["type"] == "roadway"

    def test_alignment_invalid_rejected(self) -> None:
        with pytest.raises(AppError) as excinfo:
            _read_alignment(b"not json")
        assert excinfo.value.code == "AUX_ALIGNMENT_INVALID"

    @pytest.mark.parametrize("name", ["../evil.glb", "C:/x/roadways.glb", "", "x.txt"])
    def test_unsafe_filename_rejected_or_flattened(self, name: str) -> None:
        # 纯文件名清洗：路径只保留 basename，扩展名必须 .glb
        if name.endswith(".glb"):
            assert _safe_filename(name) == Path(name.replace("\\", "/")).name
        else:
            with pytest.raises(AppError):
                _safe_filename(name)


class TestImport:
    async def test_import_registers_auxiliary_assets_and_alignment(self) -> None:
        await _open_session_or_skip()
        async with AsyncSessionFactory() as session:
            project = Project(name="单测-辅助模型导入", coordinate_system="Gauss-Kruger")
            project.vertical_scale = 20.0
            session.add(project)
            await session.commit()
            await session.refresh(project)
            try:
                alignment = _upload(
                    "engineering_alignment.json",
                    json.dumps([
                        {"asset": "roadways.glb", "shift_m": [0, 0, 0.321506]},
                        {"asset": "working_faces.glb", "shift_m": [0, 0, 0.321506]},
                    ]).encode(),
                )
                assets = await AuxiliaryImportService(session).import_files(
                    project.id,
                    [
                        _upload("roadways.glb", b"roadway-bytes"),
                        _upload("working_faces.glb", b"faces-bytes"),
                    ],
                    alignment=alignment,
                )
                assert {a.model_type for a in assets} == {"roadway", "working_face"}
                by_code = {a.metadata_json["catalog_code"]: a for a in assets}
                assert by_code["ROADWAYS"].metadata_json["z_offset_m"] == pytest.approx(0.321506)
                assert by_code["WORKING_FACES"].metadata_json["vertical_scale"] == 20.0
                for asset in assets:
                    assert asset.metadata_json["source"] == "auxiliary-import"
                    assert asset.metadata_json["source_file"].startswith(
                        f"projects/{project.id}/auxiliary/"
                    )
                    assert asset.current_version_id

                # 同内容重复导入：资产数不变，文件目录复用
                again = await AuxiliaryImportService(session).import_files(
                    project.id,
                    [_upload("roadways.glb", b"roadway-bytes")],
                )
                assert len(again) == 1
                rows = list(
                    await session.scalars(
                        select(ModelAsset).where(ModelAsset.project_id == project.id)
                    )
                )
                assert len(rows) == 2, "同内容重复导入不能新增资产"
                assert again[0].metadata_json["source_file"] == by_code["ROADWAYS"].metadata_json["source_file"]
            finally:
                await session.execute(
                    text("UPDATE model_assets SET current_version_id = NULL WHERE project_id = :pid"),
                    {"pid": project.id},
                )
                await session.execute(
                    delete(ModelAsset).where(ModelAsset.project_id == project.id)
                )
                await session.execute(
                    text("DELETE FROM projects WHERE id = :pid"), {"pid": project.id}
                )
                await session.commit()

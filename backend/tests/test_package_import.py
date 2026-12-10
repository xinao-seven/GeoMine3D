"""从交付包文件夹导入项目:发布/注册链路与失败清理。

覆盖:
1. 成功导入:项目原点写回、分层+合并模型注册、版本指向不可变产物、指针生效、
   暂存区清空、ImportRun 落行;
2. 失败清理:缺 catalog / 缺分层 GLB / 路径穿越 / 重复路径 → 400,且不留
   半个项目目录(导入必建新项目,回滚后整棵目录都是孤儿,应被清掉);
3. 纯逻辑:包内相对路径清洗。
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
from app.models.asset import ModelAsset, ModelVersion
from app.models.project import Project
from app.models.workspace import ImportRun
from app.services.model_paths import (
    project_dir,
    project_package_pointer,
    project_packages_dir,
)
from app.services.package_import_service import (  # noqa: PLC2701 - 单测验证内部实现
    PackageImportService,
    _sanitize_relative_path,
)

PROJECT_NAME = "单测-交付包导入"


@pytest.fixture(autouse=True)
async def _dispose_engine_after_each_test() -> None:
    """pytest-asyncio 每个用例一个事件循环,连接池必须跟着清,否则下个用例拿到
    上一个已关闭 loop 上的连接(报 Event loop is closed)。"""
    yield
    await engine.dispose()


@pytest.fixture(autouse=True)
def _isolated_model_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """把模型根指到 tmp_path,避免测试往真实 server/static/models 里写东西。"""
    monkeypatch.setattr(settings, "source_model_dir", tmp_path / "models")
    root = tmp_path / "models"
    root.mkdir(parents=True, exist_ok=True)
    return root


# ---------------------------------------------------------------- 造包工具


def _upload(relative: str, data: bytes) -> UploadFile:
    return UploadFile(file=io.BytesIO(data), filename=relative)


def _make_catalog(*, layer_codes: tuple[str, ...] = ("L01",)) -> dict:
    layers = [
        {
            "code": code,
            "name_cn": f"测试层{code}",
            "index": index + 1,
            "color_hex": "#123456",
            "bounds_local": {"min": [0, 0, 0], "max": [1, 1, 1]},
            "stats": {"triangles": 12},
            "lods": [{"name": "lod50", "path": "lods/L01_lod50.glb"}],
        }
        for index, code in enumerate(layer_codes)
    ]
    return {
        "origin_restore": {
            "x_origin_m": 1000.0,
            "y_origin_m": 2000.0,
            "z_origin_m": 900.0,
            "display_recommendation": {"z_scale": 20},
        },
        "layers": layers,
    }


def _package_files(
    *,
    catalog: dict | None = None,
    with_catalog: bool = True,
    with_combined: bool = True,
    extra: list[UploadFile] | None = None,
    layer_codes: tuple[str, ...] = ("L01",),
) -> list[UploadFile]:
    """构造一份最小交付包的上传文件集(filename 为包内相对路径)。"""
    files: list[UploadFile] = []
    for code in layer_codes:
        files.append(_upload(f"{code}.glb", f"render-{code}".encode()))
        files.append(_upload(f"shells/{code}_shell.glb", f"shell-{code}".encode()))
        files.append(_upload(f"lods/{code}_lod50.glb", f"lod-{code}".encode()))
    if with_combined:
        files.append(_upload("model_combined.glb", b"combined"))
        files.append(_upload("model_combined_shell.glb", b"combined-shell"))
    if with_catalog:
        payload = catalog if catalog is not None else _make_catalog(layer_codes=layer_codes)
        files.append(
            _upload("catalog.json", json.dumps(payload, ensure_ascii=False).encode())
        )
    files.extend(extra or [])
    return files


async def _open_session_or_skip():
    """MySQL 不可用时跳过(本地没起 docker compose 也能跑纯逻辑用例)。"""
    try:
        async with AsyncSessionFactory() as session:
            await session.execute(text("SELECT 1"))
    except Exception as exc:  # noqa: BLE001 - 任何连接问题都按"不可用"处理
        pytest.skip(f"MySQL 不可用,跳过数据库用例: {exc}")


async def _project_by_name(session, name: str) -> Project | None:
    return (
        await session.scalars(select(Project).where(Project.name == name))
    ).first()


async def _drop_project(project_id: str) -> None:
    """清掉测试项目。先解掉 model_assets ↔ model_versions 的循环引用再删。"""
    async with AsyncSessionFactory() as session:
        await session.execute(
            text("UPDATE model_assets SET current_version_id = NULL WHERE project_id = :pid"),
            {"pid": project_id},
        )
        await session.execute(delete(ModelAsset).where(ModelAsset.project_id == project_id))
        await session.execute(text("DELETE FROM projects WHERE id = :pid"), {"pid": project_id})
        await session.commit()


# ---------------------------------------------------------------- 纯逻辑


class TestSanitizeRelativePath:
    def test_accepts_normal_relative_paths(self) -> None:
        assert _sanitize_relative_path("L01.glb") == "L01.glb"
        assert _sanitize_relative_path("shells\\L01_shell.glb") == "shells/L01_shell.glb"
        assert _sanitize_relative_path("lods/./L01_lod50.glb") == "lods/L01_lod50.glb"

    @pytest.mark.parametrize(
        "raw",
        ["../evil.glb", "a/../../evil.glb", "/abs/L01.glb", "C:/pkg/L01.glb", "", "  "],
    )
    def test_rejects_unsafe_paths(self, raw: str) -> None:
        with pytest.raises(AppError) as excinfo:
            _sanitize_relative_path(raw)
        assert excinfo.value.code == "PACKAGE_FILE_PATH_INVALID"
        assert excinfo.value.status_code == 400


# ---------------------------------------------------------------- 导入成功


class TestImportPackage:
    async def test_import_creates_project_and_registers_models(self) -> None:
        await _open_session_or_skip()
        async with AsyncSessionFactory() as session:
            project = await PackageImportService(session).import_package(
                name=PROJECT_NAME,
                description="",
                files=_package_files(),
            )
            try:
                assert project.name == PROJECT_NAME
                assert project.coordinate_system == "Gauss-Kruger"
                assert project.origin_x == 1000.0
                assert project.origin_y == 2000.0
                assert project.origin_z == 900.0
                assert project.vertical_scale == 20.0

                assets = list(
                    await session.scalars(
                        select(ModelAsset).where(ModelAsset.project_id == project.id)
                    )
                )
                codes = sorted((a.metadata_json or {}).get("catalog_code") for a in assets)
                assert codes == ["COMBINED", "L01"], "1 层 + 合并场景 = 2 个资产"

                pointer = json.loads(
                    project_package_pointer(project.id).read_text(encoding="utf-8")
                )
                package_dir = project_packages_dir(project.id) / pointer["active"]
                assert package_dir.is_dir()
                assert (package_dir / "L01.glb").is_file()
                assert (package_dir / "catalog.json").is_file()

                for asset in assets:
                    version = await session.scalar(
                        select(ModelVersion).where(ModelVersion.id == asset.current_version_id)
                    )
                    assert version is not None
                    assert version.file_path.startswith(
                        f"projects/{project.id}/packages/"
                    ), "版本必须指向不可变内容目录"
                    assert version.storage_scope == "server_static"

                run = (
                    await session.scalars(
                        select(ImportRun).where(ImportRun.project_id == project.id)
                    )
                ).first()
                assert run is not None
                assert run.source == "package-import"
                assert run.status == "completed"
                assert run.summary_json["layers"] == 1
                assert run.summary_json["files"] == 6
                assert run.summary_json["model_assets"] == 2

                # 暂存区必须清空,目录里只留 packages/ 与 active.json
                leftovers = [
                    p.name
                    for p in project_dir(project.id).iterdir()
                    if p.name.startswith(".tmp-")
                ]
                assert leftovers == []
            finally:
                await _drop_project(project.id)

    async def test_import_registers_auxiliary_models(self) -> None:
        """论文展示包的巷道/工作面/20× 预缩放合并模型注册为辅助资产。

        它们不进入剖面对象契约(8 对象口径),只是同包发布的独立资产:
        - roadways.glb  → model_type=roadway
        - working_faces.glb → model_type=working_face
        - z20/model_combined_z20.glb → 合并地层资产,vertical_scale=1(几何已预乘 20)
        """
        await _open_session_or_skip()
        catalog = _make_catalog()
        catalog["workings_glb"] = {
            "roadways.glb": {"bytes": 6},
            "working_faces.glb": {"bytes": 4},
        }
        catalog["combined_glb"] = {"path": "model_combined.glb", "bytes": 8}
        catalog["z20_models"] = {"dir": "z20/", "scale_z": 20}
        extra = [
            _upload("roadways.glb", b"roadways"),
            _upload("working_faces.glb", b"faces"),
            _upload("z20/model_combined_z20.glb", b"combined-z20"),
        ]
        async with AsyncSessionFactory() as session:
            project = await PackageImportService(session).import_package(
                name=PROJECT_NAME,
                description="",
                files=_package_files(catalog=catalog, extra=extra),
            )
            try:
                assets = list(
                    await session.scalars(
                        select(ModelAsset).where(ModelAsset.project_id == project.id)
                    )
                )
                codes = sorted((a.metadata_json or {}).get("catalog_code") for a in assets)
                assert codes == [
                    "COMBINED",
                    "COMBINED_Z20",
                    "L01",
                    "ROADWAYS",
                    "WORKING_FACES",
                ]
                by_code = {
                    (a.metadata_json or {}).get("catalog_code"): a for a in assets
                }
                assert by_code["ROADWAYS"].model_type == "roadway"
                assert by_code["WORKING_FACES"].model_type == "working_face"
                assert by_code["COMBINED_Z20"].metadata_json["z20"] is True
                assert by_code["COMBINED_Z20"].metadata_json["vertical_scale"] == 1
                assert by_code["COMBINED"].metadata_json["vertical_scale"] == 20

                # 辅助模型同样走内容寻址:版本指向不可变包目录
                for code in ("ROADWAYS", "WORKING_FACES", "COMBINED_Z20"):
                    asset = by_code[code]
                    version = await session.scalar(
                        select(ModelVersion).where(ModelVersion.id == asset.current_version_id)
                    )
                    assert version is not None
                    assert version.file_path.startswith(
                        f"projects/{project.id}/packages/"
                    )
                assert by_code["COMBINED_Z20"].metadata_json["source_file"].endswith(
                    "z20/model_combined_z20.glb"
                )

                run = (
                    await session.scalars(
                        select(ImportRun).where(ImportRun.project_id == project.id)
                    )
                ).first()
                assert run is not None
                assert run.summary_json["files"] == 9
                assert run.summary_json["model_assets"] == 5
            finally:
                await _drop_project(project.id)

    async def test_import_is_idempotent_per_project(self) -> None:
        """同一份包对同一项目重复注册不应多出资产(引擎重建/重试同样复用此路径)。"""
        await _open_session_or_skip()
        async with AsyncSessionFactory() as session:
            service = PackageImportService(session)
            project = await service.import_package(
                name=PROJECT_NAME, description="", files=_package_files()
            )
            try:
                # 模拟"再次对同一项目注册同一份包":直接复用发布目录重跑注册阶段
                from app.services.modeling_service import register_models_from_catalog

                pointer = json.loads(
                    project_package_pointer(project.id).read_text(encoding="utf-8")
                )
                package_dir = project_packages_dir(project.id) / pointer["active"]
                catalog = json.loads((package_dir / "catalog.json").read_text(encoding="utf-8"))
                count = await register_models_from_catalog(
                    session, project, package_dir, catalog, 20.0
                )
                # 注册只 flush 不 commit;这里必须提交,否则未决事务握着行锁,
                # 后面 _drop_project 的跨会话清理会锁等待超时。
                await session.commit()
                assert count == 2
                assets = list(
                    await session.scalars(
                        select(ModelAsset).where(ModelAsset.project_id == project.id)
                    )
                )
                assert len(assets) == 2, "重复注册不能新增资产行"
            finally:
                await _drop_project(project.id)

    async def test_import_normalizes_layer_dialect_catalog(self) -> None:
        """chapter05 方言(编码在 layer 字段、无 index)导入成功,服务端包副本被归一化。

        回归背景:注册阶段对没有 code 的层是**静默跳过**,方言不归一化的话
        导入"成功"却只剩合并场景一个资产。
        """
        await _open_session_or_skip()
        dialect = _make_catalog(layer_codes=("L01",))
        for layer in dialect["layers"]:
            layer["layer"] = layer.pop("code")
            layer.pop("index")
        async with AsyncSessionFactory() as session:
            project = await PackageImportService(session).import_package(
                name=PROJECT_NAME, description="", files=_package_files(catalog=dialect)
            )
            try:
                assets = list(
                    await session.scalars(
                        select(ModelAsset).where(ModelAsset.project_id == project.id)
                    )
                )
                codes = sorted((a.metadata_json or {}).get("catalog_code") for a in assets)
                assert codes == ["COMBINED", "L01"], "方言归一化后 1 层 + 合并 = 2 个资产"

                l01 = next(a for a in assets if (a.metadata_json or {}).get("catalog_code") == "L01")
                assert l01.metadata_json["layer_index"] == 1, "index 应按位置补齐"
                assert l01.name == "测试层L01"

                # 服务端包副本的 catalog.json 已归一化为标准 schema(原方言字段保留)
                pointer = json.loads(
                    project_package_pointer(project.id).read_text(encoding="utf-8")
                )
                published = json.loads(
                    (project_packages_dir(project.id) / pointer["active"] / "catalog.json")
                    .read_text(encoding="utf-8")
                )
                entry = published["layers"][0]
                assert entry["code"] == "L01" and entry["index"] == 1
                assert entry["layer"] == "L01", "方言字段应原样保留"
            finally:
                await _drop_project(project.id)

    async def test_unsafe_layer_code_rejected(self) -> None:
        """分层编码含路径穿越时按 400 拒绝(<code>.glb 要参与路径拼接)。"""
        await _open_session_or_skip()
        catalog = _make_catalog(layer_codes=("L01",))
        catalog["layers"][0]["code"] = "../evil"
        async with AsyncSessionFactory() as session:
            with pytest.raises(AppError) as excinfo:
                await PackageImportService(session).import_package(
                    name=PROJECT_NAME, description="", files=_package_files(catalog=catalog)
                )
            assert excinfo.value.code == "PACKAGE_CATALOG_INVALID"
            assert excinfo.value.status_code == 400
        async with AsyncSessionFactory() as session:
            assert await _project_by_name(session, PROJECT_NAME) is None


# ---------------------------------------------------------------- 失败清理


class TestImportFailures:
    async def _assert_no_leftover(self) -> None:
        """模型根的 projects/ 下不应留下任何项目目录,库中不应留下同名项目。"""
        projects_root = settings.source_model_path / "projects"
        leftovers = list(projects_root.iterdir()) if projects_root.is_dir() else []
        assert leftovers == [], f"失败导入留下了孤儿目录: {leftovers}"
        async with AsyncSessionFactory() as session:
            assert await _project_by_name(session, PROJECT_NAME) is None

    async def test_missing_catalog_cleans_up(self) -> None:
        await _open_session_or_skip()
        async with AsyncSessionFactory() as session:
            with pytest.raises(AppError) as excinfo:
                await PackageImportService(session).import_package(
                    name=PROJECT_NAME,
                    description="",
                    files=_package_files(with_catalog=False),
                )
            assert excinfo.value.code == "PACKAGE_CATALOG_INVALID"
            assert excinfo.value.status_code == 400
        await self._assert_no_leftover()

    async def test_missing_layer_glb_cleans_up(self) -> None:
        await _open_session_or_skip()
        # catalog 声明 L01/L02 两层,但只上传了 L01 的文件
        catalog = _make_catalog(layer_codes=("L01", "L02"))
        files = [f for f in _package_files(catalog=catalog) if not f.filename.startswith("L02")]
        async with AsyncSessionFactory() as session:
            with pytest.raises(AppError) as excinfo:
                await PackageImportService(session).import_package(
                    name=PROJECT_NAME, description="", files=files
                )
            assert excinfo.value.code == "PACKAGE_LAYER_FILE_MISSING"
        await self._assert_no_leftover()

    async def test_path_traversal_cleans_up(self) -> None:
        await _open_session_or_skip()
        async with AsyncSessionFactory() as session:
            with pytest.raises(AppError) as excinfo:
                await PackageImportService(session).import_package(
                    name=PROJECT_NAME,
                    description="",
                    files=_package_files(extra=[_upload("../evil.glb", b"x")]),
                )
            assert excinfo.value.code == "PACKAGE_FILE_PATH_INVALID"
        await self._assert_no_leftover()

    async def test_duplicate_path_cleans_up(self) -> None:
        await _open_session_or_skip()
        async with AsyncSessionFactory() as session:
            with pytest.raises(AppError) as excinfo:
                await PackageImportService(session).import_package(
                    name=PROJECT_NAME,
                    description="",
                    files=_package_files(extra=[_upload("L01.glb", b"dup")]),
                )
            assert excinfo.value.code == "PACKAGE_FILE_DUPLICATE"
        await self._assert_no_leftover()

    async def test_empty_files_rejected(self) -> None:
        await _open_session_or_skip()
        async with AsyncSessionFactory() as session:
            with pytest.raises(AppError) as excinfo:
                await PackageImportService(session).import_package(
                    name=PROJECT_NAME, description="", files=[]
                )
            assert excinfo.value.code == "PACKAGE_IMPORT_EMPTY"

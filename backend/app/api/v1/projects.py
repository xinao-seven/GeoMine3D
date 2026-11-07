"""项目端点：分页列表与 CRUD（删除会连带清理建模产物，见 ProjectService）。

``POST /from-package`` 从上传的交付包文件夹直接建项目（发布/注册复用建模链路）。
"""

from typing import Annotated

from fastapi import APIRouter, File, Form, Query, Response, UploadFile, status

from app.api.dependencies import DbSession
from app.schemas.common import DataResponse, PageResponse
from app.schemas.project import ProjectCreate, ProjectRead, ProjectUpdate
from app.services.package_import_service import PackageImportService
from app.services.project_service import ProjectService

router = APIRouter()


@router.get("", response_model=PageResponse[ProjectRead])
async def list_projects(
    session: DbSession,
    page: int = Query(default=1, ge=1),
    page_size: int = Query(default=20, ge=1, le=100),
) -> PageResponse[ProjectRead]:
    return await ProjectService(session).list(page=page, page_size=page_size)


@router.post("", response_model=DataResponse[ProjectRead], status_code=status.HTTP_201_CREATED)
async def create_project(payload: ProjectCreate, session: DbSession) -> DataResponse[ProjectRead]:
    project = await ProjectService(session).create(payload)
    return DataResponse(data=project)


@router.post(
    "/from-package",
    response_model=DataResponse[ProjectRead],
    status_code=status.HTTP_201_CREATED,
)
async def create_project_from_package(
    session: DbSession,
    name: Annotated[str, Form(min_length=1, max_length=120)],
    files: Annotated[
        list[UploadFile],
        File(description="交付包内的全部文件；filename 为剥掉所选文件夹名后的包内相对路径"),
    ],
    description: Annotated[str, Form()] = "",
) -> DataResponse[ProjectRead]:
    """上传一个交付包文件夹的全部文件，发布为**新项目**并注册其模型资产。"""
    project = await PackageImportService(session).import_package(
        name=name, description=description, files=files
    )
    return DataResponse(data=project)


@router.get("/{project_id}", response_model=DataResponse[ProjectRead])
async def get_project(project_id: str, session: DbSession) -> DataResponse[ProjectRead]:
    project = await ProjectService(session).get_or_404(project_id)
    return DataResponse(data=project)


@router.patch("/{project_id}", response_model=DataResponse[ProjectRead])
async def update_project(
    project_id: str, payload: ProjectUpdate, session: DbSession
) -> DataResponse[ProjectRead]:
    project = await ProjectService(session).update(project_id, payload)
    return DataResponse(data=project)


@router.delete("/{project_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_project(project_id: str, session: DbSession) -> Response:
    await ProjectService(session).delete(project_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)

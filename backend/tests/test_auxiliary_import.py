"""V2 工程资产只能走 Java 的版本绑定、QA 指纹校验与审计。"""

from app.api.v1.router import api_router
from app.services.modeling_service import _auxiliary_specs


def test_no_python_auxiliary_resource_route():
    assert not any("auxiliary-models" in route.path for route in api_router.routes)


def test_package_cannot_register_engineering_models(tmp_path):
    for name in ("roadways.glb", "working_faces.glb"):
        (tmp_path / name).write_bytes(b"not a verified QA file")
    for catalog in ({}, {"auxiliary": {"roadways": "roadways.glb", "working_faces": "working_faces.glb"}}):
        assert _auxiliary_specs(tmp_path, catalog) == []

"""Acceptance tests for project classification normalization and legacy compatibility."""

import os
from importlib import import_module
from types import SimpleNamespace
from unittest.mock import Mock
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from langboard_shared.core.caching import Cache
from langboard_shared.core.caching.InMemoryCache import InMemoryCache
from langboard_shared.core.db import DbSession, SqlBuilder
from langboard_shared.core.db.DbEngine import DbEngine
from langboard_shared.core.routing import AppRouter
from langboard_shared.core.security import AuthSecurity
from langboard_shared.core.types import SafeDateTime
from langboard_shared.domain.models import Project, ProjectAssignedUser, ProjectRole, User, WorkflowStageDefinition
from langboard_shared.domain.models.ProjectRole import ProjectRoleAction
from langboard_shared.Env import Env
from pydantic import ValidationError
from sqlalchemy import create_engine
from sqlalchemy.pool import StaticPool


os.environ.setdefault("PROJECT_NAME", "langboard")

from langboard.middlewares.ApiAuthMiddleware import ApiAuthMiddleware  # noqa: E402
from langboard.middlewares.RoleMiddleware import RoleMiddleware  # noqa: E402
from langboard.routes.board import BoardSettingApi  # noqa: F401, E402
from langboard.routes.board.forms.Project import UpdateProjectDetailsForm  # noqa: E402
from langboard.routes.dashboard import DashboardApi  # noqa: F401, E402
from langboard.routes.dashboard.DashboardForm import DashboardProjectCreateForm  # noqa: E402


def test_project_type_default_is_other_when_omitted():
    create_form = DashboardProjectCreateForm.model_validate({"title": "New Board"})
    update_form = UpdateProjectDetailsForm.model_validate({"title": "Existing Board"})

    assert create_form.project_type == "Other"
    assert update_form.project_type == "Other"


@pytest.mark.parametrize(
    ("raw_value", "expected"),
    [
        ("si", "SI"),
        (" SI ", "SI"),
        ("Si", "SI"),
        ("sw", "SW"),
        (" Sw ", "SW"),
        ("sW", "SW"),
        ("other", "Other"),
        (" OTHER ", "Other"),
        ("Other", "Other"),
    ],
)
def test_project_type_canonical_normalization(raw_value: str, expected: str):
    create_form = DashboardProjectCreateForm.model_validate({"title": "Board", "project_type": raw_value})
    update_form = UpdateProjectDetailsForm.model_validate({"title": "Board", "project_type": raw_value})

    assert create_form.project_type == expected
    assert update_form.project_type == expected


@pytest.mark.parametrize("blank_value", ["", "   ", "\t\n"])
def test_project_type_empty_or_whitespace_raises_validation_error(blank_value: str):
    with pytest.raises(ValidationError):
        DashboardProjectCreateForm.model_validate({"title": "Board", "project_type": blank_value})
    with pytest.raises(ValidationError):
        UpdateProjectDetailsForm.model_validate({"title": "Board", "project_type": blank_value})


@pytest.mark.parametrize(
    ("legacy_value", "expected"),
    [
        ("Web", "Web"),
        ("legacy-custom", "legacy-custom"),
        ("  Web  ", "Web"),
    ],
)
def test_update_project_details_form_preserves_legacy_project_types(legacy_value: str, expected: str):
    update_form = UpdateProjectDetailsForm.model_validate({"title": "Legacy Board", "project_type": legacy_value})

    assert update_form.project_type == expected


@pytest.fixture
def project_type_http_env(monkeypatch, tmp_path):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    User.metadata.create_all(engine)

    monkeypatch.setattr(DbEngine, "get_main_engine", lambda: engine)
    monkeypatch.setattr(DbEngine, "get_readonly_engine", lambda: engine)
    monkeypatch.setattr(Cache, "_cache", InMemoryCache())
    for name, value in {
        "CACHE_DIR": tmp_path / "cache",
        "JWT_SECRET_KEY": "project-type-validation-test-secret",
        "FULL_ADMIN_ACCESS_EMAILS": [],
    }.items():
        monkeypatch.setattr(type(Env), name, property(lambda _, v=value: v))

    project_module = import_module("langboard_shared.domain.services.factory.ProjectService")
    col_module = import_module("langboard_shared.domain.services.factory.ProjectColumnService")
    monkeypatch.setattr(project_module.ProjectPublisher, "updated", Mock())
    monkeypatch.setattr(project_module.ProjectActivityTask, "project_created", Mock())
    monkeypatch.setattr(project_module.ProjectActivityTask, "project_updated", Mock())
    monkeypatch.setattr(project_module.ProjectBotTask, "project_updated", Mock())
    monkeypatch.setattr(col_module.ProjectColumnPublisher, "created", Mock())
    monkeypatch.setattr(col_module.ProjectColumnActivityTask, "project_column_created", Mock())
    monkeypatch.setattr(col_module.ProjectColumnBotTask, "project_column_created", Mock())

    now = SafeDateTime.now()
    with DbSession.atomic() as db:
        for key in ("backlog", "ready", "active", "review", "closed"):
            db.insert(
                WorkflowStageDefinition(
                    key=key,
                    name=key.title(),
                    is_builtin=True,
                    counts_as_completed=key == "closed",
                )
            )
        owner = User(
            firstname="Board",
            lastname="Owner",
            email="owner@example.invalid",
            password="test-password",
            activated_at=now,
        )
        db.insert(owner)

        legacy_board = Project(owner_id=owner.id, title="Legacy Web Board", project_type="Web")
        db.insert(legacy_board)
        db.insert(ProjectAssignedUser(project_id=legacy_board.id, user_id=owner.id))
        db.insert(
            ProjectRole(
                project_id=legacy_board.id,
                user_id=owner.id,
                actions=[ProjectRoleAction.Read.value, ProjectRoleAction.Update.value],
            )
        )

    app = FastAPI()
    app.include_router(AppRouter.api)
    app.add_middleware(RoleMiddleware, routes=AppRouter.api.routes)
    app.add_middleware(ApiAuthMiddleware, routes=AppRouter.api.routes)

    try:
        with TestClient(app) as client:
            access, refresh = AuthSecurity.authenticate(owner.id)
            client.cookies.set(Env.REFRESH_TOKEN_NAME, refresh)
            headers = {"Authorization": f"Bearer {access}"}
            yield SimpleNamespace(client=client, headers=headers, owner=owner, legacy_board=legacy_board)
    finally:
        engine.dispose()


def _reload_project_by_uid(project_uid: str) -> Project:
    with DbSession.use(readonly=False) as db:
        project = db.exec(SqlBuilder.select.table(Project).where(Project.title.is_not(None))).all()
        for item in project:
            if item.get_uid() == project_uid:
                return item
    raise AssertionError(f"Project not found for uid={project_uid}")


def test_create_project_route_defaults_and_normalizes_project_type(project_type_http_env):
    env = project_type_http_env

    res_default = env.client.post(
        "/dashboard/projects/new",
        headers=env.headers,
        json={"title": "Default Type Board"},
    )
    assert res_default.status_code == 201, res_default.text
    default_uid = res_default.json()["project_uid"]
    assert _reload_project_by_uid(default_uid).project_type == "Other"

    res_si = env.client.post(
        "/dashboard/projects/new",
        headers=env.headers,
        json={"title": "Normalized SI Board", "project_type": "si"},
    )
    assert res_si.status_code == 201, res_si.text
    si_uid = res_si.json()["project_uid"]
    assert _reload_project_by_uid(si_uid).project_type == "SI"

    res_blank = env.client.post(
        "/dashboard/projects/new",
        headers=env.headers,
        json={"title": "Invalid Blank Type", "project_type": "   "},
    )
    assert res_blank.status_code == 400, res_blank.text


def test_update_project_details_route_preserves_legacy_type_and_normalizes_canonical(project_type_http_env):
    env = project_type_http_env
    legacy_uid = env.legacy_board.get_uid()

    # Existing board with legacy "Web" project_type can save other settings without 400.
    res_keep_legacy = env.client.put(
        f"/board/{legacy_uid}/settings/details",
        headers=env.headers,
        json={
            "title": "Legacy Web Board Renamed",
            "description": "Preserved legacy classification",
            "project_type": "Web",
            "archive_visible_days": 5,
        },
    )
    assert res_keep_legacy.status_code == 200, res_keep_legacy.text
    saved_legacy = _reload_project_by_uid(legacy_uid)
    assert saved_legacy.title == "Legacy Web Board Renamed"
    assert saved_legacy.project_type == "Web"

    # Re-classifying using lowercase canonical "sw" normalizes to "SW".
    res_normalize = env.client.put(
        f"/board/{legacy_uid}/settings/details",
        headers=env.headers,
        json={
            "title": "Legacy Web Board Renamed",
            "description": "Updated to canonical SW",
            "project_type": "sw",
            "archive_visible_days": 5,
        },
    )
    assert res_normalize.status_code == 200, res_normalize.text
    assert _reload_project_by_uid(legacy_uid).project_type == "SW"

    # Empty/whitespace project_type is rejected with 400 and does not overwrite persisted state.
    res_blank = env.client.put(
        f"/board/{legacy_uid}/settings/details",
        headers=env.headers,
        json={
            "title": "Legacy Web Board Renamed",
            "project_type": "   ",
            "archive_visible_days": 5,
        },
    )
    assert res_blank.status_code == 400, res_blank.text
    assert _reload_project_by_uid(legacy_uid).project_type == "SW"

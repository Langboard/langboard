"""Black-box acceptance tests for description provenance channels and conditional restore."""

import asyncio
import os
from contextlib import contextmanager
from importlib import import_module
from types import SimpleNamespace
from unittest.mock import Mock
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from jwt import encode
from langboard_shared.core.caching import Cache
from langboard_shared.core.caching.InMemoryCache import InMemoryCache
from langboard_shared.core.db import DbSession, EditorContentModel, SqlBuilder
from langboard_shared.core.db.DbEngine import DbEngine
from langboard_shared.core.routing import AppRouter
from langboard_shared.core.security import AuthSecurity
from langboard_shared.core.types import SafeDateTime
from langboard_shared.domain.models import (
    Card,
    Project,
    ProjectActivity,
    ProjectAssignedUser,
    ProjectColumn,
    ProjectRole,
    User,
)
from langboard_shared.domain.models.ProjectActivity import ProjectActivityType
from langboard_shared.domain.models.ProjectRole import ProjectRoleAction
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.services.CardVisibilityPolicy import CardVisibility
from langboard_shared.Env import Env
from langboard_shared.tasks.activities import CardActivityTask
from sqlalchemy import create_engine, text
from sqlalchemy.pool import StaticPool


os.environ.setdefault("PROJECT_NAME", "langboard")

from langboard.card_workspace.domain import projection_revision  # noqa: E402
from langboard.mcp_tools import CardMcp  # noqa: E402
from langboard.middlewares.ApiAuthMiddleware import ApiAuthMiddleware  # noqa: E402
from langboard.middlewares.RoleMiddleware import RoleMiddleware  # noqa: E402
from langboard.routes.board import BoardCardApi  # noqa: E402, F401


@pytest.fixture
def provenance_env(monkeypatch, tmp_path):
    """Isolated SQLite DB, real DomainService, synchronous CardActivityTask, and FastAPI TestClient."""
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    User.metadata.create_all(engine)
    with engine.begin() as conn:
        conn.execute(
            text(
                "CREATE TABLE card_execution_generation (card_id BIGINT PRIMARY KEY, execution_generation BIGINT NOT NULL)"
            )
        )

    monkeypatch.setattr(DbEngine, "get_main_engine", lambda: engine)
    monkeypatch.setattr(DbEngine, "get_readonly_engine", lambda: engine)
    monkeypatch.setattr(Cache, "_cache", InMemoryCache())
    for name, value in {
        "CACHE_DIR": tmp_path / "cache",
        "JWT_SECRET_KEY": "description-provenance-test-secret",
        "CARD_INTERNAL_ACCESS_MODE": "project_members",
        "FULL_ADMIN_ACCESS_EMAILS": [],
    }.items():
        monkeypatch.setattr(type(Env), name, property(lambda _, v=value: v))

    card_module = import_module("langboard_shared.domain.services.factory.CardService")
    user_activity_module = import_module("langboard_shared.tasks.activities.UserActivityTask")
    email_task_module = import_module("langboard_shared.tasks.notifications.ProjectEmailNotificationTask")

    @contextmanager
    def fake_readiness_uow():
        with DbSession.atomic() as db:
            yield SimpleNamespace(
                db=db,
                watch=lambda *_: None,
                watch_new=lambda *_: None,
                watch_card_and_dependents=lambda *_: None,
            )

    monkeypatch.setattr(card_module, "execution_readiness_uow", fake_readiness_uow)
    for attr in ("updated", "metadata_changed"):
        monkeypatch.setattr(card_module.CardPublisher, attr, Mock())
    monkeypatch.setattr(card_module.CardBotTask, "card_updated", Mock())
    monkeypatch.setattr(
        import_module("langboard_shared.domain.services.factory.NotificationService").NotificationService,
        "notify_mentioned_in_card",
        Mock(),
    )
    monkeypatch.setattr(user_activity_module.ProjectPublisher, "activity_recorded", Mock())
    monkeypatch.setattr(email_task_module, "fanout_project_activity_email", Mock())

    # Execute CardActivityTask.card_updated synchronously against the real SQLite DB instead of queuing Celery/threads.
    original_card_updated = CardActivityTask.card_updated.__wrapped__
    monkeypatch.setattr(
        CardActivityTask,
        "card_updated",
        lambda *args, **kwargs: asyncio.run(original_card_updated(*args, **kwargs)),
    )

    now = SafeDateTime.now()
    with DbSession.atomic() as db:
        actor = User(
            firstname="Author",
            lastname="User",
            email="author@example.invalid",
            password="test-password",
            activated_at=now,
        )
        db.insert(actor)

        project = Project(owner_id=actor.id, title="Provenance Board")
        db.insert(project)
        column = ProjectColumn(project_id=project.id, name="Doing")
        db.insert(column)
        db.insert(ProjectAssignedUser(project_id=project.id, user_id=actor.id))
        db.insert(
            ProjectRole(
                project_id=project.id,
                user_id=actor.id,
                actions=[
                    ProjectRoleAction.Read.value,
                    ProjectRoleAction.CardWrite.value,
                    ProjectRoleAction.CardUpdate.value,
                ],
            )
        )
        card = Card(
            project_id=project.id,
            project_column_id=column.id,
            title="Provenance Card",
            visibility=CardVisibility.Internal.value,
            created_by_user_id=actor.id,
            description=EditorContentModel(content="Initial v0"),
        )
        db.insert(card)

    app = FastAPI()
    app.include_router(AppRouter.api)
    app.add_middleware(RoleMiddleware, routes=AppRouter.api.routes)
    app.add_middleware(ApiAuthMiddleware, routes=AppRouter.api.routes)

    service = DomainService()
    try:
        with TestClient(app) as client:
            yield SimpleNamespace(
                engine=engine,
                service=service,
                client=client,
                actor=actor,
                project=project,
                column=column,
                card=card,
            )
    finally:
        service.close()
        engine.dispose()


def _human_ui_headers(client: TestClient, user: User) -> dict[str, str]:
    access, refresh = AuthSecurity.authenticate(user.id)
    client.cookies.set(Env.REFRESH_TOKEN_NAME, refresh)
    return {"Authorization": f"Bearer {access}"}


def _api_token_headers(client: TestClient, user: User) -> dict[str, str]:
    client.cookies.clear()
    token = encode(
        {
            "sub": str(user.id),
            "internal": "bot",
            "api_permission_level": "edit",
            "exp": int(SafeDateTime.now().timestamp()) + 300,
            "iss": Env.PROJECT_NAME,
        },
        Env.JWT_SECRET_KEY,
        algorithm=Env.JWT_ALGORITHM,
    )
    return {"X-Api-Token": token}


def _activities(card_id: int) -> list[ProjectActivity]:
    with DbSession.use(readonly=False) as db:
        return list(
            db.exec(
                SqlBuilder.select.table(ProjectActivity)
                .where(
                    ProjectActivity.card_id == card_id,
                    ProjectActivity.activity_type == ProjectActivityType.CardUpdated.value,
                )
                .order_by(ProjectActivity.id)
            ).all()
        )


def _current_card(card_id: int) -> Card:
    with DbSession.use(readonly=False) as db:
        card = db.exec(SqlBuilder.select.table(Card).where(Card.id == card_id)).first()
        assert card is not None
        return card


def test_activity_channel_provenance_persists_across_human_ui_mcp_and_api(provenance_env):
    env = provenance_env
    project_uid = env.project.get_uid()
    card_uid = env.card.get_uid()

    # 1. HumanUI update via PUT /board/{project_uid}/card/{card_uid}/details (Bearer + refresh cookie).
    res_human = env.client.put(
        f"/board/{project_uid}/card/{card_uid}/details",
        headers=_human_ui_headers(env.client, env.actor),
        json={"description": {"type": "editor", "content": "Human UI v1"}},
    )
    assert res_human.status_code == 200, res_human.text

    activities = _activities(env.card.id)
    assert len(activities) == 1
    human_history = activities[0].activity_history
    assert human_history["channel"] == "human_ui"
    assert human_history["changes"]["before"]["description"]["content"] == "Initial v0"
    assert human_history["changes"]["after"]["description"]["content"] == "Human UI v1"

    # 2. MCP patch_card_description records channel == "mcp".
    CardMcp.patch_card_description(
        project_uid,
        card_uid,
        env.actor,
        env.service,
        old_text="Human UI v1",
        new_text="MCP patched v2",
        expected_revision=projection_revision("Human UI v1"),
    )
    activities = _activities(env.card.id)
    assert len(activities) == 2
    mcp_patch_history = activities[1].activity_history
    assert mcp_patch_history["channel"] == "mcp"
    assert mcp_patch_history["changes"]["before"]["description"]["content"] == "Human UI v1"
    assert mcp_patch_history["changes"]["after"]["description"]["content"] == "MCP patched v2"

    # 3. MCP replace_card_description and change_card_details also record channel == "mcp".
    CardMcp.replace_card_description(
        project_uid,
        card_uid,
        "MCP replaced v3",
        projection_revision("MCP patched v2"),
        env.actor,
        env.service,
    )
    activities = _activities(env.card.id)
    assert len(activities) == 3
    assert activities[2].activity_history["channel"] == "mcp"
    assert activities[2].activity_history["changes"]["before"]["description"]["content"] == "MCP patched v2"
    assert activities[2].activity_history["changes"]["after"]["description"]["content"] == "MCP replaced v3"

    CardMcp.change_card_details(project_uid, card_uid, env.actor, env.service, title="Provenance Card MCP Title")
    activities = _activities(env.card.id)
    assert len(activities) == 4
    assert activities[3].activity_history["channel"] == "mcp"

    # 4. API update via X-Api-Token records channel == "api".
    res_api = env.client.put(
        f"/board/{project_uid}/card/{card_uid}/details",
        headers=_api_token_headers(env.client, env.actor),
        json={"description": {"type": "editor", "content": "API v4"}},
    )
    assert res_api.status_code == 200, res_api.text
    activities = _activities(env.card.id)
    assert len(activities) == 5
    api_history = activities[4].activity_history
    assert api_history["channel"] == "api"
    assert api_history["changes"]["before"]["description"]["content"] == "MCP replaced v3"
    assert api_history["changes"]["after"]["description"]["content"] == "API v4"


def test_conditional_description_restore_conflict_and_field_guard(provenance_env):
    env = provenance_env
    project_uid = env.project.get_uid()
    card_uid = env.card.get_uid()

    # Create an edit history: "Initial v0" -> "Edited v1" -> "Current v2".
    assert (
        env.client.put(
            f"/board/{project_uid}/card/{card_uid}/details",
            headers=_human_ui_headers(env.client, env.actor),
            json={"description": {"type": "editor", "content": "Edited v1"}},
        ).status_code
        == 200
    )
    assert (
        env.client.put(
            f"/board/{project_uid}/card/{card_uid}/details",
            headers=_api_token_headers(env.client, env.actor),
            json={"description": {"type": "editor", "content": "Current v2"}},
        ).status_code
        == 200
    )
    before_count = len(_activities(env.card.id))
    assert before_count == 2

    # Stale expected_description (e.g., historical 'after' "Edited v1" or outdated "Initial v0") returns 409 EX3004.
    for stale_expected in ("Edited v1", "Initial v0"):
        res_conflict = env.client.put(
            f"/board/{project_uid}/card/{card_uid}/details",
            headers=_human_ui_headers(env.client, env.actor),
            json={
                "description": {"type": "editor", "content": "Initial v0"},
                "expected_description": stale_expected,
            },
        )
        assert res_conflict.status_code == 409, res_conflict.text
        assert res_conflict.json()["code"] == "EX3004"
        assert _current_card(env.card.id).description.content == "Current v2"
        assert len(_activities(env.card.id)) == before_count

    # Sending expected_description alongside non-description fields (e.g., title) returns 400 VA0000 without mutation.
    res_bad = env.client.put(
        f"/board/{project_uid}/card/{card_uid}/details",
        headers=_human_ui_headers(env.client, env.actor),
        json={
            "title": "Should Not Rename",
            "description": {"type": "editor", "content": "Initial v0"},
            "expected_description": "Current v2",
        },
    )
    assert res_bad.status_code == 400, res_bad.text
    assert res_bad.json()["code"] == "VA0000"
    persisted = _current_card(env.card.id)
    assert persisted.title == "Provenance Card"
    assert persisted.description.content == "Current v2"
    assert len(_activities(env.card.id)) == before_count

    # Matching expected_description ("Current v2") restores "Initial v0" with 200 and records a new ProjectActivity.
    res_restore = env.client.put(
        f"/board/{project_uid}/card/{card_uid}/details",
        headers=_human_ui_headers(env.client, env.actor),
        json={
            "description": {"type": "editor", "content": "Initial v0"},
            "expected_description": "Current v2",
        },
    )
    assert res_restore.status_code == 200, res_restore.text
    assert _current_card(env.card.id).description.content == "Initial v0"

    activities = _activities(env.card.id)
    assert len(activities) == before_count + 1
    restore_history = activities[-1].activity_history
    assert restore_history["channel"] == "human_ui"
    assert restore_history["changes"]["before"]["description"]["content"] == "Current v2"
    assert restore_history["changes"]["after"]["description"]["content"] == "Initial v0"

"""Tests for card description provenance, conditional restore, and channel recording."""

import asyncio
import os
from contextlib import contextmanager
from importlib import import_module
from types import SimpleNamespace
from unittest.mock import Mock
import pytest


os.environ.setdefault("PROJECT_NAME", "langboard")

from fastapi import Request  # noqa: E402
from langboard.card_workspace.domain import projection_revision  # noqa: E402
from langboard.card_workspace.infrastructure.native import NativeCardWorkspaceAdapter  # noqa: E402
from langboard.mcp_tools import CardMcp  # noqa: E402
from langboard.routes.board import BoardCardApi  # noqa: E402
from langboard.routes.board.forms import ChangeCardDetailsForm  # noqa: E402
from langboard_shared.core.db import DbSession, EditorContentModel  # noqa: E402
from langboard_shared.core.db.DbEngine import DbEngine  # noqa: E402
from langboard_shared.core.exceptions.CardDescriptionConflict import CardDescriptionConflict  # noqa: E402
from langboard_shared.core.routing import ApiErrorCode, ApiException  # noqa: E402
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel  # noqa: E402
from langboard_shared.domain.models import (  # noqa: E402
    Card,
    CardChangeReceipt,
    CardContentBlock,
    Project,
    ProjectActivity,
    ProjectColumn,
    User,
)
from langboard_shared.domain.services.factory.CardService import CardService  # noqa: E402
from langboard_shared.infrastructure.repositories import Repository  # noqa: E402
from langboard_shared.publishers import CardPublisher  # noqa: E402
from langboard_shared.tasks.activities import CardActivityTask  # noqa: E402
from sqlalchemy import create_engine  # noqa: E402
from sqlalchemy.pool import StaticPool  # noqa: E402


@pytest.fixture
def sqlite_env(monkeypatch: pytest.MonkeyPatch, request: pytest.FixtureRequest):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    request.addfinalizer(engine.dispose)
    for model in (User, Project, ProjectColumn, Card, CardChangeReceipt, CardContentBlock, ProjectActivity):
        model.__table__.create(engine)
    monkeypatch.setattr(DbEngine, "get_main_engine", lambda: engine)
    monkeypatch.setattr(DbEngine, "get_readonly_engine", lambda: engine)
    return engine


def test_card_activity_task_records_optional_channel(monkeypatch: pytest.MonkeyPatch) -> None:
    recorded: list[dict] = []

    class FakeHelper:
        def __init__(self, _model_cls):
            pass

        @staticmethod
        def create_project_default_history(_project, card=None):
            return {"project": {"title": "P"}, "card": {"title": card.title}}

        @staticmethod
        def get_card_activity_params(activity_type, project, card):
            return {"activity_type": activity_type, "project_id": project.id, "card_id": card.id}

        def record(self, _actor, activity_history, **_kwargs):
            recorded.append(activity_history)
            return SimpleNamespace(id=1)

    monkeypatch.setattr(CardActivityTask, "ActivityTaskHelper", FakeHelper)
    monkeypatch.setattr(
        CardActivityTask.ActivityHistoryHelper,
        "create_changes",
        lambda old, card: {"changes": {"before": old, "after": {"description": card.description}}},
    )
    monkeypatch.setattr(CardActivityTask, "record_project_activity", lambda *_args: None)

    project = SimpleNamespace(id=10)
    card = SimpleNamespace(id=20, title="Card", description="new")
    actor = SimpleNamespace(id=30)

    asyncio.run(CardActivityTask.card_updated.__wrapped__(actor, project, {"description": "old"}, card))
    assert "channel" not in recorded[-1]

    asyncio.run(
        CardActivityTask.card_updated.__wrapped__(
            actor, project, {"description": "old"}, card, channel=CollaborationChannel.HumanUI
        )
    )
    assert recorded[-1]["channel"] == "human_ui"

    asyncio.run(
        CardActivityTask.card_updated.__wrapped__(
            actor, project, {"description": "old"}, card, channel=CollaborationChannel.Mcp
        )
    )
    assert recorded[-1]["channel"] == "mcp"


def test_card_service_update_forwards_channel_only_when_present(sqlite_env, monkeypatch: pytest.MonkeyPatch) -> None:
    from langboard_shared.domain.services.factory.NotificationService import NotificationService

    repository = Repository()
    services: dict[type, object] = {}

    def get(cls):
        if cls not in services:
            services[cls] = cls(get, lambda name: None, repository)
        return services[cls]

    card_service = get(CardService)
    card_service._raw_get_service = (
        lambda cls: SimpleNamespace(notify_mentioned_in_card=lambda *_a: None)
        if cls is NotificationService
        else get(cls)
    )
    monkeypatch.setattr(card_service, "is_check_card", lambda _c: False)
    monkeypatch.setattr(card_service, "remove_completion_checklist", lambda _c: None)
    monkeypatch.setattr(CardPublisher, "updated", Mock())
    monkeypatch.setattr(CardPublisher, "metadata_changed", Mock())
    module = import_module(CardService.__module__)
    monkeypatch.setattr(module.CardBotTask, "card_updated", Mock())
    recorded_calls: list[tuple[tuple, dict]] = []
    monkeypatch.setattr(
        module.CardActivityTask,
        "card_updated",
        lambda *args, **kwargs: recorded_calls.append((args, kwargs)),
    )

    @contextmanager
    def readiness():
        with DbSession.atomic() as db:
            yield SimpleNamespace(db=db, watch=lambda *_a: None, watch_new=lambda *_a: None)

    monkeypatch.setattr(module, "execution_readiness_uow", readiness)

    with DbSession.atomic() as db:
        user = User(firstname="A", lastname="B", email="a@example.invalid", password="x")
        db.insert(user)
        project = Project(owner_id=user.id, title="P")
        db.insert(project)
        column = ProjectColumn(project_id=project.id, name="Col")
        db.insert(column)
        card = Card(
            project_id=project.id,
            project_column_id=column.id,
            title="Card",
            description=EditorContentModel(content="v0"),
        )
        db.insert(card)

    card_service.update(
        user,
        project,
        card,
        {"description": EditorContentModel(content="v1")},
        expected_description="v0",
    )
    assert recorded_calls[-1][1] == {}

    card_service.update(
        user,
        project,
        card,
        {"description": EditorContentModel(content="v2")},
        expected_description="v1",
        channel=CollaborationChannel.HumanUI,
    )
    assert recorded_calls[-1][1] == {"channel": CollaborationChannel.HumanUI}


def test_board_card_api_change_details_handles_expected_description_and_conflict(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    from inspect import unwrap

    endpoint = unwrap(BoardCardApi.change_card_details)
    monkeypatch.setattr(BoardCardApi, "require_visible_card", lambda *_args: None)

    captured: list[tuple[tuple, dict]] = []

    def fake_update(actor, project_uid, card_uid, form_dict, *, expected_description=None, channel=None):
        captured.append(
            (
                (actor, project_uid, card_uid, form_dict),
                {"expected_description": expected_description, "channel": channel},
            )
        )
        if expected_description == "stale":
            raise CardDescriptionConflict("Card description changed after review: concurrent update")
        return {"description": {"content": form_dict["description"].content}}

    service = SimpleNamespace(card=SimpleNamespace(update=fake_update))
    actor = SimpleNamespace(id=1)
    request = Request({"type": "http", "collaboration_channel": CollaborationChannel.HumanUI})

    form = ChangeCardDetailsForm(
        description=EditorContentModel(content="restored"),
        expected_description="current",
    )
    response = endpoint("p1", "c1", request, form, actor, service)
    assert response.status_code == 200
    assert "expected_description" not in captured[-1][0][3]
    assert captured[-1][1] == {"expected_description": "current", "channel": CollaborationChannel.HumanUI}

    conflict_form = ChangeCardDetailsForm(
        description=EditorContentModel(content="restored"),
        expected_description="stale",
    )
    with pytest.raises(ApiException.Conflict_409) as exc_info:
        endpoint("p1", "c1", request, conflict_form, actor, service)
    assert exc_info.value.detail == ApiErrorCode.EX3004.to_dict()

    bad_form = ChangeCardDetailsForm(title="Only title", expected_description="stale")
    with pytest.raises(ApiException.BadRequest_400):
        endpoint("p1", "c1", request, bad_form, actor, service)


def test_mcp_and_native_adapter_pass_channel_when_supported(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(CardMcp, "_require_task_card", lambda *_args: (SimpleNamespace(id=1), SimpleNamespace(id=2)))
    update_mock = Mock(return_value={"title": "Updated"})
    service = SimpleNamespace(card=SimpleNamespace(update=update_mock))
    actor = object()

    result = CardMcp.change_card_details("p1", "c1", actor, service, title="Updated")
    assert result == {"title": "Updated"}
    assert update_mock.call_args.kwargs == {"channel": CollaborationChannel.Mcp}

    project = SimpleNamespace(id=1)
    card = SimpleNamespace(project_id=1, description=SimpleNamespace(content="old"))
    native_service = SimpleNamespace(
        project=SimpleNamespace(get_by_id_like=lambda _uid: project),
        card=SimpleNamespace(get_by_id_like=lambda _uid: card, update=Mock(return_value=True)),
    )
    NativeCardWorkspaceAdapter(actor, native_service).replace_card_description(
        "p1",
        "c1",
        "new",
        projection_revision("old"),
    )
    assert native_service.card.update.call_args.kwargs == {
        "expected_description": "old",
        "channel": CollaborationChannel.Mcp,
    }

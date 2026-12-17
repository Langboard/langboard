"""Attachment deletion through native HTTP and MCP with persisted uploads and references."""

from base64 import b64decode
from importlib import import_module
from unittest.mock import Mock
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from fastmcp.exceptions import AuthorizationError
from langboard.mcp_tools.CardActionsMcp import DeleteCardAttachment, RestoreCardAttachment, update_card
from langboard.middlewares.ApiAuthMiddleware import ApiAuthMiddleware
from langboard.middlewares.RoleMiddleware import RoleMiddleware
from langboard.routes.board import BoardCardAttachmentApi as api
from langboard_shared.core.db import DbSession, EditorContentModel
from langboard_shared.core.routing import AppRouter
from langboard_shared.core.storage import Storage
from langboard_shared.domain.models import Card, CardAttachment, CardComment, CardContentBlock, ProjectRole
from langboard_shared.domain.models.ProjectRole import ProjectRoleAction
from langboard_shared.domain.services.factory import CardAttachmentService, ProjectService
from langboard_shared.helpers import MiddlewareHelper
from sqlalchemy import update
from test_attachment_duplicate_upload import rows, upload
from test_attachment_duplicate_upload import uploads as uploads
from test_card_mirrors import mirror_board as mirror_board


PNG = b64decode("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=")


@pytest.fixture
def board(uploads, monkeypatch):  # noqa: F811
    b = uploads
    with b.engine.begin() as connection:
        for model in (CardContentBlock, CardComment):
            model.__table__.create(connection)
    monkeypatch.setattr(import_module(CardAttachmentService.__module__), "dispatch_after_commit", Mock())
    monkeypatch.setattr(b.metadata, "publish_update", Mock())
    b.http_service.project = ProjectService(None, None, None)
    b.http_service.close = Mock()

    def authenticate(scope, **kwargs):
        scope["auth"] = b.actor
        return b.actor

    monkeypatch.setattr(MiddlewareHelper, "validate_auth", authenticate)
    monkeypatch.setattr(import_module(ApiAuthMiddleware.__module__), "DomainService", lambda: b.http_service)
    app = FastAPI()
    app.include_router(AppRouter.api)
    for route in AppRouter.api.routes:
        if getattr(getattr(route, "endpoint", None), "__module__", "") == api.__name__:
            for dependency in route.dependant.dependencies:
                if dependency.name == "service":
                    app.dependency_overrides[dependency.call] = lambda: b.http_service
    app.add_middleware(RoleMiddleware, routes=AppRouter.api.routes)
    app.add_middleware(ApiAuthMiddleware, routes=AppRouter.api.routes)
    b.path = f"/board/{b.source_board.get_uid()}/card/{b.source.get_uid()}/attachment"
    with TestClient(app) as b.client:
        yield b


def allow_update(b):
    with b.engine.begin() as db:
        db.execute(
            update(ProjectRole)
            .where(ProjectRole.user_id == b.actor.id)
            .values(actions=["read", ProjectRoleAction.CardUpdate.value])
        )


def mcp(b, change):
    return update_card(b.source_board.get_uid(), b.source.get_uid(), change, b.actor, b.http_service)


def active_uids(b):
    return {item["uid"] for item in b.uploads.get_api_list_by_card(b.source.get_uid())}


@pytest.mark.parametrize("name,content", [("report.txt", b"text"), ("image.png", PNG)], ids=["txt", "png"])
@pytest.mark.parametrize("transport", ["rest", "mcp"])
def test_unreferenced_delete(board, name, content, transport):
    b = board
    uid = upload(b, name, content)["uid"]
    other = upload(b, "other.txt", b"other")["uid"]
    path = f"{b.path}/{uid}"
    if transport == "rest":
        impact = b.client.get(f"{path}/delete-impact")
        assert impact.status_code == 200
        assert impact.json()["attachment_name"] == name
        assert impact.json()["referenced"] is False
        response = b.client.delete(path)
        assert response.status_code == 200
        result = response.json()
    else:
        allow_update(b)
        result = mcp(b, DeleteCardAttachment(action="attachment_delete", attachment_uid=uid))
    assert result == {"deleted": True, "recoverable": True, "attachment_uid": uid}
    assert active_uids(b) == {other}
    assert b.client.get(f"{path}/delete-impact").status_code == 404
    if transport == "mcp":
        with pytest.raises(ValueError, match="Attachment not found in card"):
            mcp(b, DeleteCardAttachment(action="attachment_delete", attachment_uid=uid))
    assert [item["uid"] for item in b.uploads.list_deleted_by_card(b.source)] == [uid]


@pytest.mark.parametrize("transport", ["rest", "mcp"])
def test_referenced_image_confirmation_and_restore(board, transport):
    b = board
    allow_update(b)
    uid = upload(b, "image.png", PNG)["uid"]
    attachment = rows(CardAttachment)[0]
    path = f"{b.path}/{uid}"
    body = f"![diagram]({attachment.file.path})"
    anchor = {
        "type": "ImageRegionSelector",
        "version": 1,
        "source": {"type": "card_attachment", "attachment_uid": uid, "revision": attachment.image_revision},
        "shape": "point",
        "image_width": 1,
        "image_height": 1,
        "x": 0,
        "y": 0,
        "width": 0,
        "height": 0,
    }
    with DbSession.use(readonly=False) as db:
        b.source.description = EditorContentModel(content=body)
        db.update(b.source)
        db.insert(
            CardComment(
                card_id=b.source.id, user_id=b.actor.id, content=EditorContentModel(content=body), anchor=anchor
            )
        )

    response = b.client.delete(path)
    assert response.status_code == 409
    impact = response.json()["impact"]
    assert response.json()["confirmation_required"] is True
    assert impact["description_references"] == impact["image_anchor_count"] == 1
    assert impact["total_references"] == 2
    assert impact["comment_references"][0]["via"] == "both"
    change = DeleteCardAttachment(action="attachment_delete", attachment_uid=uid)
    assert mcp(b, change) == {"deleted": False, "confirmation_required": True, "impact": impact}
    assert active_uids(b) == {uid}
    assert b.uploads.list_deleted_by_card(b.source) == []

    if transport == "rest":
        assert b.client.delete(path, params={"force": True}).json()["deleted"]
    else:
        assert mcp(b, change.model_copy(update={"force": True}))["deleted"]
    assert active_uids(b) == set()
    assert b.uploads.list_deleted_by_card(b.source)[0]["uid"] == uid
    if transport == "rest":
        restored = b.client.post(f"{path}/restore").json()
    else:
        restored = mcp(b, RestoreCardAttachment(action="attachment_restore", attachment_uid=uid))["attachment"]
    assert restored["uid"] == uid
    assert active_uids(b) == {uid}
    assert b.uploads.list_deleted_by_card(b.source) == []
    current = rows(CardAttachment)[0]
    assert current.file.path == attachment.file.path and Storage.get_file(current.file) == PNG
    comment = rows(CardComment)[0]
    assert comment.anchor == anchor and comment.content.content == rows(Card)[0].description.content == body


def test_read_only_actor_cannot_delete_another_users_attachment(board):
    b = board
    uid = upload(b, "report.txt", b"text")["uid"]
    with b.engine.begin() as db:
        db.execute(update(CardAttachment).values(user_id=b.outsider.id))
    assert b.client.delete(f"{b.path}/{uid}").status_code == 403
    with pytest.raises(AuthorizationError, match="Insufficient permissions"):
        mcp(b, DeleteCardAttachment(action="attachment_delete", attachment_uid=uid))
    assert active_uids(b) == {uid}

"""Tests for board archive, restore, 30-day trash, read-only guard, and permanent delete."""

from importlib import import_module
from types import SimpleNamespace
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from langboard.mcp_tools import CardMcp
from langboard.mcp_tools.RoleChecker import McpRoleChecker
from langboard.middlewares.ApiAuthMiddleware import ApiAuthMiddleware
from langboard.middlewares.RoleMiddleware import RoleMiddleware, _project_blocks_write
from langboard.routes.board import BoardSettingApi  # noqa: F401
from langboard.routes.dashboard import DashboardApi  # noqa: F401
from langboard_shared.core.db import DbSession, SqlBuilder
from langboard_shared.core.db.DbEngine import DbEngine
from langboard_shared.core.routing import AppRouter
from langboard_shared.core.security import AuthSecurity
from langboard_shared.domain.models import ProjectAssignedUser, ProjectRole, User
from langboard_shared.domain.models.ProjectRole import ProjectRoleAction
from langboard_shared.domain.services import DomainService
from langboard_shared.Env import Env


@pytest.fixture
def board_lifecycle_env(board):
    _, member, project, _, _, columns, _ = board
    User.metadata.create_all(DbEngine.get_main_engine())
    with DbSession.atomic() as db:
        owner = db.exec(SqlBuilder.select.table(User).where(User.id == project.owner_id)).first()
        assert owner is not None
        db.insert(ProjectAssignedUser(project_id=project.id, user_id=owner.id, starred=True))
        db.insert(
            ProjectRole(
                project_id=project.id,
                user_id=owner.id,
                actions=[
                    ProjectRoleAction.Read.value,
                    ProjectRoleAction.Update.value,
                ],
            )
        )
        member_role = db.exec(SqlBuilder.select.table(ProjectRole).where(ProjectRole.id == 30)).first()
        if member_role is not None:
            member_role.actions = [ProjectRoleAction.Read.value, ProjectRoleAction.Update.value]
            db.update(member_role)

    owner_token, owner_refresh = AuthSecurity.authenticate(owner.id)
    member_token, member_refresh = AuthSecurity.authenticate(member.id)
    return {
        "owner": owner,
        "member": member,
        "project": project,
        "column": columns[0],
        "owner_headers": {
            "Authorization": f"Bearer {owner_token}",
            "Cookie": f"{Env.REFRESH_TOKEN_NAME}={owner_refresh}",
        },
        "member_headers": {
            "Authorization": f"Bearer {member_token}",
            "Cookie": f"{Env.REFRESH_TOKEN_NAME}={member_refresh}",
        },
    }


def test_board_archive_restore_trash_and_confirmed_delete(board_lifecycle_env, monkeypatch):
    env = board_lifecycle_env
    project_uid = env["project"].get_uid()
    owner_headers = env["owner_headers"]
    member_headers = env["member_headers"]
    service = DomainService()

    test_app = FastAPI()
    test_app.include_router(AppRouter.api)
    test_app.add_middleware(RoleMiddleware, routes=AppRouter.api.routes)
    test_app.add_middleware(ApiAuthMiddleware, routes=AppRouter.api.routes)
    monkeypatch.setattr(
        import_module("langboard.middlewares.ApiAuthMiddleware"),
        "DomainService",
        lambda: SimpleNamespace(close=lambda: None),
    )
    monkeypatch.setattr(DbEngine, "get_readonly_engine", DbEngine.get_main_engine)

    with TestClient(test_app) as client:
        # Non-owner member cannot archive
        forbidden = client.post(f"/board/{project_uid}/settings/archive", headers=member_headers)
        assert forbidden.status_code == 403

        # Active board appears in active list and allows writes
        assert not _project_blocks_write(f"/board/{project_uid}/cards", "POST", {"project_uid": project_uid})
        active_list, _ = service.project.get_api_list(env["owner"], lifecycle="active")
        assert [item["uid"] for item in active_list] == [project_uid]

        # Owner archives board -> read-only, excluded from active list, visible in archived list
        archived = client.post(f"/board/{project_uid}/settings/archive", headers=owner_headers)
        assert archived.status_code == 200
        body = archived.json()
        assert body["lifecycle_state"] == "archived"
        assert body["project"]["archived_at"] is not None
        assert body["purge_after_at"] is None

        assert _project_blocks_write(f"/board/{project_uid}/cards", "POST", {"project_uid": project_uid})
        assert not _project_blocks_write(f"/board/{project_uid}/cards", "GET", {"project_uid": project_uid})
        assert not _project_blocks_write(
            f"/board/{project_uid}/settings/restore", "POST", {"project_uid": project_uid}
        )
        checker = McpRoleChecker(service)
        assert not checker.check_permission(CardMcp.create_card, env["owner"], {"project_uid": project_uid})
        assert checker.check_permission(CardMcp.list_project_cards, env["owner"], {"project_uid": project_uid})

        active_after_archive, _ = service.project.get_api_list(env["owner"], lifecycle="active")
        archived_list, _ = service.project.get_api_list(env["owner"], lifecycle="archived")
        assert active_after_archive == []
        assert [item["uid"] for item in archived_list] == [project_uid]

        # Owner restores board -> active & writable again
        restored = client.post(f"/board/{project_uid}/settings/restore", headers=owner_headers)
        assert restored.status_code == 200
        assert restored.json()["lifecycle_state"] == "active"
        assert not _project_blocks_write(f"/board/{project_uid}/cards", "POST", {"project_uid": project_uid})

        # Owner moves board to trash with wrong title -> 400
        bad_trash = client.post(
            f"/board/{project_uid}/settings/trash",
            params={"confirmed_title": "Wrong Name"},
            headers=owner_headers,
        )
        assert bad_trash.status_code == 400

        # Owner moves board to trash with matching title -> trashed + 30-day purge_after_at
        trashed = client.post(
            f"/board/{project_uid}/settings/trash",
            params={"confirmed_title": env["project"].title},
            headers=owner_headers,
        )
        assert trashed.status_code == 200
        trash_body = trashed.json()
        assert trash_body["lifecycle_state"] == "trashed"
        assert trash_body["purge_after_at"] is not None
        assert _project_blocks_write(f"/board/{project_uid}/cards", "POST", {"project_uid": project_uid})

        trashed_list, _ = service.project.get_api_list(env["owner"], lifecycle="trashed")
        assert [item["uid"] for item in trashed_list] == [project_uid]

        # Cannot archive a trashed board without restoring first
        conflict_archive = client.post(f"/board/{project_uid}/settings/archive", headers=owner_headers)
        assert conflict_archive.status_code == 409

        # Permanent delete with wrong title -> 400
        bad_delete = client.delete(
            f"/board/{project_uid}/settings/delete",
            params={"confirmed_title": "Wrong"},
            headers=owner_headers,
        )
        assert bad_delete.status_code == 400

        # Permanent delete with exact title -> 200 and project removed
        deleted = client.delete(
            f"/board/{project_uid}/settings/delete",
            params={"confirmed_title": env["project"].title},
            headers=owner_headers,
        )
        assert deleted.status_code == 200
        assert service.project.get_by_id_like(project_uid) is None

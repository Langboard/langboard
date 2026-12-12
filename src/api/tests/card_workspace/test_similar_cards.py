"""Acceptance tests for visibility-safe pre-create similar card detection."""

import os
from datetime import timedelta
from types import SimpleNamespace
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from langboard_shared.core.caching import Cache
from langboard_shared.core.caching.InMemoryCache import InMemoryCache
from langboard_shared.core.db import DbSession, EditorContentModel
from langboard_shared.core.db.DbEngine import DbEngine
from langboard_shared.core.routing import AppRouter
from langboard_shared.core.security import AuthSecurity
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.core.types import SafeDateTime
from langboard_shared.domain.models import (
    Card,
    Checklist,
    Project,
    ProjectAssignedUser,
    ProjectColumn,
    ProjectRole,
    User,
    WorkflowStageDefinition,
)
from langboard_shared.domain.models.ProjectRole import ProjectRoleAction
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.services.CardVisibilityPolicy import CardVisibility
from langboard_shared.Env import Env
from sqlalchemy import create_engine
from sqlalchemy.pool import StaticPool


os.environ.setdefault("PROJECT_NAME", "langboard")

from langboard.middlewares.ApiAuthMiddleware import ApiAuthMiddleware  # noqa: E402
from langboard.middlewares.RoleMiddleware import RoleMiddleware  # noqa: E402
from langboard.routes.board import BoardCardSimilarApi  # noqa: E402, F401


@pytest.fixture
def similar_env(monkeypatch, tmp_path):
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    User.metadata.create_all(engine)

    monkeypatch.setattr(DbEngine, "get_main_engine", lambda: engine)
    monkeypatch.setattr(DbEngine, "get_readonly_engine", lambda: engine)
    monkeypatch.setattr(Cache, "_cache", InMemoryCache())
    for name, value in {
        "CACHE_DIR": tmp_path / "cache",
        "JWT_SECRET_KEY": "similar-cards-test-secret",
        "CARD_INTERNAL_ACCESS_MODE": "project_members",
        "FULL_ADMIN_ACCESS_EMAILS": [],
    }.items():
        monkeypatch.setattr(type(Env), name, property(lambda _, v=value: v))

    now = SafeDateTime.now()
    with DbSession.atomic() as db:
        owner = User(
            firstname="Board",
            lastname="Owner",
            email="owner@example.invalid",
            password="test-password",
            activated_at=now,
        )
        member = User(
            firstname="Internal",
            lastname="Member",
            email="member@example.invalid",
            password="test-password",
            activated_at=now,
        )
        outsider = User(
            firstname="Board",
            lastname="Outsider",
            email="outsider@example.invalid",
            password="test-password",
            activated_at=now,
        )
        no_read_member = User(
            firstname="NoRead",
            lastname="Member",
            email="noread@example.invalid",
            password="test-password",
            activated_at=now,
        )
        db.insert_all([owner, member, outsider, no_read_member])

        project = Project(owner_id=owner.id, title="Similarity Board")
        other_project = Project(owner_id=owner.id, title="Other Board")
        db.insert_all([project, other_project])

        done_stage = WorkflowStageDefinition(key="done", name="Done", counts_as_completed=True, is_active=True)
        doing_stage = WorkflowStageDefinition(key="doing", name="Doing", counts_as_completed=False, is_active=True)
        db.insert_all([done_stage, doing_stage])

        col_doing = ProjectColumn(project_id=project.id, name="Doing", workflow_stage="doing")
        col_done = ProjectColumn(project_id=project.id, name="Done", workflow_stage="done")
        col_archive = ProjectColumn(project_id=project.id, name="Archive", is_archive=True)
        col_other = ProjectColumn(project_id=other_project.id, name="Doing")
        db.insert_all([col_doing, col_done, col_archive, col_other])

        db.insert_all(
            [
                ProjectAssignedUser(project_id=project.id, user_id=owner.id),
                ProjectAssignedUser(project_id=project.id, user_id=member.id),
                ProjectAssignedUser(project_id=project.id, user_id=no_read_member.id),
                ProjectAssignedUser(project_id=other_project.id, user_id=owner.id),
            ]
        )
        db.insert_all(
            [
                ProjectRole(project_id=project.id, user_id=owner.id, actions=["*"]),
                ProjectRole(project_id=project.id, user_id=member.id, actions=[ProjectRoleAction.Read.value]),
                ProjectRole(project_id=project.id, user_id=no_read_member.id, actions=[]),
                ProjectRole(project_id=other_project.id, user_id=owner.id, actions=["*"]),
            ]
        )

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
                owner=owner,
                member=member,
                outsider=outsider,
                no_read_member=no_read_member,
                project=project,
                other_project=other_project,
                col_doing=col_doing,
                col_done=col_done,
                col_archive=col_archive,
                col_other=col_other,
            )
    finally:
        service.close()
        engine.dispose()


def _auth_headers(client: TestClient, user: User) -> dict[str, str]:
    access, refresh = AuthSecurity.authenticate(user.id)
    client.cookies.set(Env.REFRESH_TOKEN_NAME, refresh)
    return {"Authorization": f"Bearer {access}"}


def _insert_card(
    env: SimpleNamespace,
    *,
    title: str,
    description: str = "",
    visibility: str = CardVisibility.Internal.value,
    owner_user: User | None = None,
    column: ProjectColumn | None = None,
    project: Project | None = None,
    archived_at=None,
    deleted_at=None,
    updated_at=None,
    source_type: str | None = None,
    source_uid: str | None = None,
    system_completed: bool = False,
) -> Card:
    target_project = project or env.project
    target_column = column or env.col_doing
    with DbSession.atomic() as db:
        card = Card(
            project_id=target_project.id,
            project_column_id=target_column.id,
            title=title,
            description=EditorContentModel(content=description),
            visibility=visibility,
            owner_user_id=(
                owner_user.id
                if owner_user is not None
                else (env.owner.id if visibility == CardVisibility.Private.value else None)
            ),
            created_by_user_id=(owner_user or env.owner).id,
            archived_at=archived_at,
            deleted_at=deleted_at,
            updated_at=updated_at or SafeDateTime.now(),
            source_type=source_type,
            source_uid=source_uid,
        )
        db.insert(card)
        if system_completed:
            db.insert(Checklist(card_id=card.id, title="", is_system=True, is_checked=True))
        return card


def test_acl_filters_private_internal_deleted_mirror_and_unauthorized_boards(similar_env, monkeypatch):
    env = similar_env
    now = SafeDateTime.now()

    shared_card = _insert_card(
        env,
        title="OAuth login timeout fix",
        description="Shared investigation for login timeout",
        visibility=CardVisibility.Shared.value,
        updated_at=now - timedelta(hours=2),
    )
    internal_card = _insert_card(
        env,
        title="Internal login timeout audit",
        description="Internal only details",
        visibility=CardVisibility.Internal.value,
        updated_at=now - timedelta(hours=1),
    )
    owner_private = _insert_card(
        env,
        title="Owner private login timeout note",
        visibility=CardVisibility.Private.value,
        owner_user=env.owner,
        updated_at=now,
    )
    member_private = _insert_card(
        env,
        title="Member private login timeout note",
        visibility=CardVisibility.Private.value,
        owner_user=env.member,
        updated_at=now,
    )
    _insert_card(
        env,
        title="Deleted login timeout card",
        visibility=CardVisibility.Shared.value,
        deleted_at=now,
    )
    _insert_card(
        env,
        title="Mirror login timeout card",
        visibility=CardVisibility.Shared.value,
        source_type="project_card",
        source_uid="othercard001",
    )
    _insert_card(
        env,
        title="Foreign board login timeout card",
        visibility=CardVisibility.Shared.value,
        project=env.other_project,
        column=env.col_other,
    )

    project_uid = env.project.get_uid()

    # Outsider gets 403 from RoleMiddleware and None from CardService.
    outsider_res = env.client.get(
        f"/board/{project_uid}/cards/similar",
        params={"q": "login timeout"},
        headers=_auth_headers(env.client, env.outsider),
    )
    assert outsider_res.status_code == 403
    assert env.service.card.find_similar_cards(project_uid, env.outsider, "login timeout") is None
    assert env.service.card.find_similar_cards(project_uid, env.no_read_member, "login timeout") is None
    assert env.service.card.find_similar_cards("invalid-board-uid", env.owner, "login timeout") is None

    # Owner on HumanUI sees shared, internal, and owner's own private card, never member's private/deleted/mirror/foreign.
    owner_cards = env.service.card.find_similar_cards(
        project_uid,
        env.owner,
        "login timeout",
        channel=CollaborationChannel.HumanUI,
        limit=10,
    )
    assert owner_cards is not None
    owner_uids = {c["uid"] for c in owner_cards}
    assert owner_uids == {shared_card.get_uid(), internal_card.get_uid(), owner_private.get_uid()}

    # Member on HumanUI sees shared, internal, and member's own private card, never owner's private card.
    member_cards = env.service.card.find_similar_cards(
        project_uid,
        env.member,
        "login timeout",
        channel=CollaborationChannel.HumanUI,
        limit=10,
    )
    assert member_cards is not None
    member_uids = {c["uid"] for c in member_cards}
    assert member_uids == {shared_card.get_uid(), internal_card.get_uid(), member_private.get_uid()}

    # External member (internal_member=False) on HumanUI sees SHARED and own PRIVATE cards, NEVER INTERNAL or other PRIVATE.
    monkeypatch.setattr(type(env.service.card), "_resolve_internal_access", lambda _self, _user: False)
    external_res = env.client.get(
        f"/board/{project_uid}/cards/similar",
        params={"q": "login timeout"},
        headers=_auth_headers(env.client, env.member),
    )
    assert external_res.status_code == 200
    assert external_res.headers.get("cache-control") == "no-store"
    external_cards = external_res.json()["cards"]
    assert {c["uid"] for c in external_cards} == {shared_card.get_uid(), member_private.get_uid()}
    assert internal_card.get_uid() not in {c["uid"] for c in external_cards}
    assert owner_private.get_uid() not in {c["uid"] for c in external_cards}

    # On API channel, external member sees ONLY SHARED cards (even own PRIVATE is excluded on Api channel).
    external_api_cards = env.service.card.find_similar_cards(
        project_uid,
        env.member,
        "login timeout",
        channel=CollaborationChannel.Api,
        limit=10,
    )
    assert external_api_cards is not None
    assert [c["uid"] for c in external_api_cards] == [shared_card.get_uid()]

    # Verify strict bounded safe payload keys (no visibility, owner_user_id, description, etc.).
    expected_keys = {
        "uid",
        "title",
        "column_name",
        "workflow_stage",
        "is_archived",
        "completed",
        "updated_at",
        "match_source",
    }
    assert set(external_cards[0].keys()) == expected_keys


def test_ranking_korean_unicode_archived_and_completed_cards(similar_env):
    env = similar_env
    now = SafeDateTime.now()

    exact_card = _insert_card(
        env,
        title="로그인 토큰 만료 오류",
        description="세션 갱신 시 401 발생",
        updated_at=now - timedelta(days=2),
    )
    archived_card = _insert_card(
        env,
        title="로그인 토큰 만료 이슈 정리",
        column=env.col_archive,
        archived_at=now - timedelta(days=1),
        updated_at=now - timedelta(days=1),
    )
    done_card = _insert_card(
        env,
        title="토큰 재발급 처리",
        description="로그인 토큰 만료 후 재발급 흐름 구현",
        column=env.col_done,
        updated_at=now,
        system_completed=True,
    )
    desc_only_card = _insert_card(
        env,
        title="인증 미들웨어 리팩터링",
        description="로그인 및 만료 관련 로그 정리",
        updated_at=now,
    )

    project_uid = env.project.get_uid()
    res = env.client.get(
        f"/board/{project_uid}/cards/similar",
        params={"q": "로그인 토큰 만료 오류", "limit": 5},
        headers=_auth_headers(env.client, env.owner),
    )
    assert res.status_code == 200
    cards = res.json()["cards"]
    assert len(cards) == 4

    # Exact full-query title match ranks first, then partial title match, then description matches.
    assert cards[0]["uid"] == exact_card.get_uid()
    assert cards[0]["match_source"] == "title"
    assert cards[0]["completed"] is False
    assert cards[0]["is_archived"] is False

    assert cards[1]["uid"] == archived_card.get_uid()
    assert cards[1]["is_archived"] is True
    assert cards[1]["column_name"] == "Archive"

    assert cards[2]["uid"] == done_card.get_uid()
    assert cards[2]["completed"] is True
    assert cards[2]["workflow_stage"] == "done"
    assert cards[2]["match_source"] == "title_and_description"

    assert cards[3]["uid"] == desc_only_card.get_uid()
    assert cards[3]["match_source"] == "description"

    # Short/punctuation queries under 2 meaningful chars return empty list.
    assert env.service.card.find_similar_cards(project_uid, env.owner, "  a  ") == []
    assert env.service.card.find_similar_cards(project_uid, env.owner, "...") == []

    # HTTP validation rejects < 2 char q and limit > 10 (AppRouter maps validation errors to 400).
    bad_q = env.client.get(
        f"/board/{project_uid}/cards/similar",
        params={"q": "a"},
        headers=_auth_headers(env.client, env.owner),
    )
    assert bad_q.status_code == 400

    bad_limit = env.client.get(
        f"/board/{project_uid}/cards/similar",
        params={"q": "로그인", "limit": 11},
        headers=_auth_headers(env.client, env.owner),
    )
    assert bad_limit.status_code == 400

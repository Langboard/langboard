"""Black-box visibility and query-boundary acceptance tests for pre-create similar cards."""

import os
from datetime import timedelta
from types import SimpleNamespace
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from jwt import encode
from langboard_shared.core.caching import Cache
from langboard_shared.core.caching.InMemoryCache import InMemoryCache
from langboard_shared.core.db import DbSession, EditorContentModel
from langboard_shared.core.db.DbEngine import DbEngine
from langboard_shared.core.routing import AppRouter
from langboard_shared.core.security import AuthSecurity
from langboard_shared.core.types import SafeDateTime
from langboard_shared.domain.models import (
    Card,
    Checklist,
    Project,
    ProjectAssignedUser,
    ProjectColumn,
    ProjectRole,
    User,
    UserIdentityLink,
    WorkflowStageDefinition,
)
from langboard_shared.domain.models.ProjectRole import ProjectRoleAction
from langboard_shared.domain.models.UserIdentityLink import IdentityProvider
from langboard_shared.domain.services.CardVisibilityPolicy import CardVisibility
from langboard_shared.Env import Env
from sqlalchemy import create_engine
from sqlalchemy.pool import StaticPool


os.environ.setdefault("PROJECT_NAME", "langboard")

from langboard.middlewares.ApiAuthMiddleware import ApiAuthMiddleware  # noqa: E402
from langboard.middlewares.RoleMiddleware import RoleMiddleware  # noqa: E402
from langboard.routes.board import BoardCardSimilarApi  # noqa: E402, F401


OIDC_ISSUER = "https://idp.example.invalid"


@pytest.fixture
def visibility_env(monkeypatch, tmp_path):
    """Provision an isolated SQLite DB with internal, external, owner, and outsider actors."""
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    User.metadata.create_all(engine)

    monkeypatch.setattr(DbEngine, "get_main_engine", lambda: engine)
    monkeypatch.setattr(DbEngine, "get_readonly_engine", lambda: engine)
    monkeypatch.setattr(Cache, "_cache", InMemoryCache())
    for name, value in {
        "CACHE_DIR": tmp_path / "cache",
        "JWT_SECRET_KEY": "similar-cards-visibility-secret",
        "CARD_INTERNAL_ACCESS_MODE": "oidc_issuers",
        "CARD_INTERNAL_OIDC_ISSUERS": [OIDC_ISSUER],
        "FULL_ADMIN_ACCESS_EMAILS": [],
    }.items():
        monkeypatch.setattr(type(Env), name, property(lambda _, v=value: v))

    now = SafeDateTime.now()
    with DbSession.atomic() as db:
        internal_owner = User(
            firstname="Internal",
            lastname="Owner",
            email="internal-owner@example.invalid",
            password="test-password",
            activated_at=now,
        )
        internal_peer = User(
            firstname="Internal",
            lastname="Peer",
            email="internal-peer@example.invalid",
            password="test-password",
            activated_at=now,
        )
        external_member = User(
            firstname="External",
            lastname="Customer",
            email="external@example.invalid",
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
        outsider = User(
            firstname="Outside",
            lastname="User",
            email="outsider@example.invalid",
            password="test-password",
            activated_at=now,
        )
        db.insert_all([internal_owner, internal_peer, external_member, no_read_member, outsider])

        # Grant real OIDC employee proof only to internal_owner and internal_peer.
        db.insert_all(
            [
                UserIdentityLink(
                    user_id=internal_owner.id,
                    provider=IdentityProvider.Oidc,
                    issuer=OIDC_ISSUER,
                    external_id="emp-owner",
                ),
                UserIdentityLink(
                    user_id=internal_peer.id,
                    provider=IdentityProvider.Oidc,
                    issuer=OIDC_ISSUER,
                    external_id="emp-peer",
                ),
            ]
        )

        project = Project(owner_id=internal_owner.id, title="Visibility Test Board")
        other_project = Project(owner_id=internal_owner.id, title="Foreign Board")
        db.insert_all([project, other_project])

        db.insert_all(
            [
                WorkflowStageDefinition(key="doing", name="Doing", counts_as_completed=False, is_active=True),
                WorkflowStageDefinition(key="done", name="Done", counts_as_completed=True, is_active=True),
            ]
        )
        col_doing = ProjectColumn(project_id=project.id, name="Doing", workflow_stage="doing")
        col_done = ProjectColumn(project_id=project.id, name="Done", workflow_stage="done")
        col_archive = ProjectColumn(project_id=project.id, name="Archive", is_archive=True)
        col_other = ProjectColumn(project_id=other_project.id, name="Doing", workflow_stage="doing")
        db.insert_all([col_doing, col_done, col_archive, col_other])

        db.insert_all(
            [
                ProjectAssignedUser(project_id=project.id, user_id=internal_owner.id),
                ProjectAssignedUser(project_id=project.id, user_id=internal_peer.id),
                ProjectAssignedUser(project_id=project.id, user_id=external_member.id),
                ProjectAssignedUser(project_id=project.id, user_id=no_read_member.id),
                ProjectAssignedUser(project_id=other_project.id, user_id=internal_owner.id),
            ]
        )
        db.insert_all(
            [
                ProjectRole(project_id=project.id, user_id=internal_owner.id, actions=["*"]),
                ProjectRole(
                    project_id=project.id,
                    user_id=internal_peer.id,
                    actions=[ProjectRoleAction.Read.value, ProjectRoleAction.CardWrite.value],
                ),
                ProjectRole(
                    project_id=project.id,
                    user_id=external_member.id,
                    actions=[ProjectRoleAction.Read.value, ProjectRoleAction.CardWrite.value],
                ),
                ProjectRole(project_id=project.id, user_id=no_read_member.id, actions=[]),
                ProjectRole(project_id=other_project.id, user_id=internal_owner.id, actions=["*"]),
            ]
        )

    app = FastAPI()
    app.include_router(AppRouter.api)
    app.add_middleware(RoleMiddleware, routes=AppRouter.api.routes)
    app.add_middleware(ApiAuthMiddleware, routes=AppRouter.api.routes)

    try:
        with TestClient(app) as client:
            yield SimpleNamespace(
                engine=engine,
                client=client,
                internal_owner=internal_owner,
                internal_peer=internal_peer,
                external_member=external_member,
                no_read_member=no_read_member,
                outsider=outsider,
                project=project,
                other_project=other_project,
                col_doing=col_doing,
                col_done=col_done,
                col_archive=col_archive,
                col_other=col_other,
            )
    finally:
        engine.dispose()


def _human_headers(client: TestClient, user: User) -> dict[str, str]:
    access, refresh = AuthSecurity.authenticate(user.id)
    client.cookies.set(Env.REFRESH_TOKEN_NAME, refresh)
    return {"Authorization": f"Bearer {access}"}


def _api_headers(client: TestClient, user: User) -> dict[str, str]:
    client.cookies.clear()
    token = encode(
        {
            "sub": str(user.id),
            "internal": "bot",
            "api_permission_level": "read",
            "exp": int(SafeDateTime.now().timestamp()) + 300,
            "iss": Env.PROJECT_NAME,
        },
        Env.JWT_SECRET_KEY,
        algorithm=Env.JWT_ALGORITHM,
    )
    return {"X-Api-Token": token}


def _seed_card(
    env: SimpleNamespace,
    *,
    title: str,
    description: str = "",
    visibility: str = CardVisibility.Shared.value,
    owner: User | None = None,
    column: ProjectColumn | None = None,
    project: Project | None = None,
    archived_at=None,
    deleted_at=None,
    source_type: str | None = None,
    source_uid: str | None = None,
    system_completed: bool = False,
    updated_at=None,
) -> Card:
    target_project = project or env.project
    target_column = column or env.col_doing
    creator = owner or env.internal_owner
    with DbSession.atomic() as db:
        card = Card(
            project_id=target_project.id,
            project_column_id=target_column.id,
            title=title,
            description=EditorContentModel(content=description),
            visibility=visibility,
            owner_user_id=creator.id if visibility == CardVisibility.Private.value else None,
            created_by_user_id=creator.id,
            archived_at=archived_at,
            deleted_at=deleted_at,
            source_type=source_type,
            source_uid=source_uid,
            updated_at=updated_at or SafeDateTime.now(),
        )
        db.insert(card)
        if system_completed:
            db.insert(Checklist(card_id=card.id, title="", is_system=True, is_checked=True))
        return card


def test_cross_role_and_visibility_isolation(visibility_env):
    env = visibility_env
    now = SafeDateTime.now()
    project_uid = env.project.get_uid()

    shared = _seed_card(
        env,
        title="Billing webhook retry storm",
        description="Shared incident for webhook retries",
        visibility=CardVisibility.Shared.value,
    )
    internal = _seed_card(
        env,
        title="Internal secret rotation key",
        description="Billing webhook retry storm internal runbook",
        visibility=CardVisibility.Internal.value,
    )
    owner_private = _seed_card(
        env,
        title="Owner private billing webhook draft",
        visibility=CardVisibility.Private.value,
        owner=env.internal_owner,
    )
    external_private = _seed_card(
        env,
        title="External private billing webhook note",
        visibility=CardVisibility.Private.value,
        owner=env.external_member,
    )
    # Excluded cards: deleted, linked project_card, linked project_wiki, foreign board.
    _seed_card(env, title="Deleted billing webhook retry", deleted_at=now)
    _seed_card(
        env,
        title="Linked card billing webhook retry",
        source_type="project_card",
        source_uid="mirrored001",
    )
    _seed_card(
        env,
        title="Linked wiki billing webhook retry",
        source_type="project_wiki",
        source_uid="wiki001",
    )
    _seed_card(
        env,
        title="Foreign board billing webhook retry",
        project=env.other_project,
        column=env.col_other,
    )

    # 1. External member cannot see INTERNAL card even when querying its exact title or description.
    for query in ("Internal secret rotation key", "Billing webhook retry storm"):
        res_ext = env.client.get(
            f"/board/{project_uid}/cards/similar",
            params={"q": query, "limit": 10},
            headers=_human_headers(env.client, env.external_member),
        )
        assert res_ext.status_code == 200, res_ext.text
        ext_uids = {item["uid"] for item in res_ext.json()["cards"]}
        assert internal.get_uid() not in ext_uids
        assert owner_private.get_uid() not in ext_uids
        if query == "Internal secret rotation key":
            assert ext_uids == set()
        else:
            assert ext_uids == {shared.get_uid(), external_private.get_uid()}

    # 2. Internal owner sees SHARED, INTERNAL, and own PRIVATE, never external_private/deleted/linked/foreign.
    res_owner = env.client.get(
        f"/board/{project_uid}/cards/similar",
        params={"q": "billing webhook", "limit": 10},
        headers=_human_headers(env.client, env.internal_owner),
    )
    assert res_owner.status_code == 200, res_owner.text
    owner_uids = {item["uid"] for item in res_owner.json()["cards"]}
    assert owner_uids == {shared.get_uid(), internal.get_uid(), owner_private.get_uid()}

    # 3. Internal peer sees SHARED and INTERNAL, never anyone's PRIVATE card.
    res_peer = env.client.get(
        f"/board/{project_uid}/cards/similar",
        params={"q": "billing webhook", "limit": 10},
        headers=_human_headers(env.client, env.internal_peer),
    )
    assert res_peer.status_code == 200, res_peer.text
    assert {item["uid"] for item in res_peer.json()["cards"]} == {shared.get_uid(), internal.get_uid()}

    # 4. API channel hides even the actor's own PRIVATE card.
    res_api = env.client.get(
        f"/board/{project_uid}/cards/similar",
        params={"q": "billing webhook", "limit": 10},
        headers=_api_headers(env.client, env.internal_owner),
    )
    assert res_api.status_code == 200, res_api.text
    assert {item["uid"] for item in res_api.json()["cards"]} == {shared.get_uid(), internal.get_uid()}

    # 5. Non-member, member without Read role, and missing/foreign project return 403 / 404 without leaking cards.
    for unauthorized_user in (env.outsider, env.no_read_member):
        res_denied = env.client.get(
            f"/board/{project_uid}/cards/similar",
            params={"q": "billing webhook"},
            headers=_human_headers(env.client, unauthorized_user),
        )
        assert res_denied.status_code == 403, res_denied.text
        assert "cards" not in res_denied.json()

    res_missing_board = env.client.get(
        "/board/nonexistent-board/cards/similar",
        params={"q": "billing webhook"},
        headers=_human_headers(env.client, env.internal_owner),
    )
    assert res_missing_board.status_code in (403, 404)
    assert "cards" not in res_missing_board.json()


def test_query_validation_description_supplement_flags_and_limit_bounds(visibility_env):
    env = visibility_env
    now = SafeDateTime.now()
    project_uid = env.project.get_uid()

    # Seed cards for description supplement, archived, and completed flags.
    desc_supplemented = _seed_card(
        env,
        title="SSO login investigation",
        description="Kerberos fallback ticket cache mismatch",
        updated_at=now - timedelta(hours=2),
    )
    partial_only = _seed_card(
        env,
        title="SSO login metrics",
        description="Latency dashboard",
        updated_at=now,
    )
    archived_card = _seed_card(
        env,
        title="Archived SSO runbook",
        column=env.col_archive,
        archived_at=now - timedelta(days=1),
        updated_at=now - timedelta(days=1),
    )
    stage_done_card = _seed_card(
        env,
        title="Completed stage SSO patch",
        column=env.col_done,
        updated_at=now - timedelta(hours=3),
    )
    checkbox_done_card = _seed_card(
        env,
        title="Completed checkbox SSO task",
        column=env.col_doing,
        system_completed=True,
        updated_at=now - timedelta(hours=4),
    )

    headers = _human_headers(env.client, env.internal_owner)

    # 1. Short query (< 2 chars) returns 400; punctuation-only (>= 2 chars) returns 200 with empty list.
    for invalid_q in ("", "a"):
        res_short = env.client.get(
            f"/board/{project_uid}/cards/similar",
            params={"q": invalid_q},
            headers=headers,
        )
        assert res_short.status_code == 400, res_short.text

    for punct_q in ("!!", "a!", "..."):
        res_punct = env.client.get(
            f"/board/{project_uid}/cards/similar",
            params={"q": punct_q},
            headers=headers,
        )
        assert res_punct.status_code == 200, res_punct.text
        assert res_punct.json() == {"cards": []}

    # 2. description parameter supplements matching when title shares only partial tokens.
    res_desc = env.client.get(
        f"/board/{project_uid}/cards/similar",
        params={"q": "SSO", "description": "Kerberos fallback", "limit": 5},
        headers=headers,
    )
    assert res_desc.status_code == 200, res_desc.text
    cards = res_desc.json()["cards"]
    assert cards[0]["uid"] == desc_supplemented.get_uid()
    assert cards[0]["match_source"] == "title_and_description"
    by_uid = {c["uid"]: c for c in cards}
    assert partial_only.get_uid() in by_uid
    assert by_uid[archived_card.get_uid()]["is_archived"] is True
    assert by_uid[stage_done_card.get_uid()]["completed"] is True
    assert by_uid[checkbox_done_card.get_uid()]["completed"] is True

    # 3. SQL LIKE wildcards in query are escaped literally and do not match unrelated cards.
    res_wildcard = env.client.get(
        f"/board/{project_uid}/cards/similar",
        params={"q": "%_%%%"},
        headers=headers,
    )
    assert res_wildcard.status_code == 200
    assert res_wildcard.json() == {"cards": []}

    # 4. Seed enough cards to verify limit bounds 1..10 and rejection of 0 / 11.
    for idx in range(7):
        _seed_card(env, title=f"SSO batch match {idx}")

    res_min = env.client.get(
        f"/board/{project_uid}/cards/similar",
        params={"q": "SSO", "limit": 1},
        headers=headers,
    )
    assert res_min.status_code == 200
    assert len(res_min.json()["cards"]) == 1

    res_max = env.client.get(
        f"/board/{project_uid}/cards/similar",
        params={"q": "SSO", "limit": 10},
        headers=headers,
    )
    assert res_max.status_code == 200
    assert len(res_max.json()["cards"]) == 10

    for bad_limit in (0, 11):
        res_bad = env.client.get(
            f"/board/{project_uid}/cards/similar",
            params={"q": "SSO", "limit": bad_limit},
            headers=headers,
        )
        assert res_bad.status_code == 400, res_bad.text

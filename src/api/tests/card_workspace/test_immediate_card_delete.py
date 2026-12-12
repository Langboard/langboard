"""Black-box acceptance tests for immediate disposable card deletion across Service, REST, and MCP."""

import os
from contextlib import contextmanager
from datetime import timedelta
from importlib import import_module
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from fastmcp.exceptions import ValidationError
from langboard_shared.core.caching import Cache
from langboard_shared.core.caching.InMemoryCache import InMemoryCache
from langboard_shared.core.db import DbSession, EditorContentModel, SqlBuilder
from langboard_shared.core.db.DbEngine import DbEngine
from langboard_shared.core.exceptions.CardDeleteArchiveRequired import CardDeleteArchiveRequired
from langboard_shared.core.exceptions.CardDeleteForbidden import CardDeleteForbidden
from langboard_shared.core.routing import AppRouter
from langboard_shared.core.security import AuthSecurity
from langboard_shared.core.storage import FileModel
from langboard_shared.core.types import SafeDateTime
from langboard_shared.domain.models import (
    AppCardInteraction,
    AppConnection,
    AppExecutionRequest,
    AppResourceBinding,
    BoardAppBinding,
    Bot,
    BotSchedule,
    BotScheduleGraphApprovalRequest,
    Card,
    CardAppOwnership,
    CardAppResourceSelection,
    CardAppSignalBinding,
    CardAssignedUser,
    CardAttachment,
    CardBotSchedule,
    CardBotScope,
    CardComment,
    CardDecisionGate,
    CardRelationship,
    CardReminderRule,
    CardSignalCreation,
    CardVerificationRecord,
    Checkitem,
    Checklist,
    DecisionCase,
    GlobalCardRelationshipType,
    GraphApprovalRequest,
    Project,
    ProjectAssignedUser,
    ProjectColumn,
    ProjectRole,
    User,
    WhisperThread,
)
from langboard_shared.domain.models.Checkitem import CheckitemStatus
from langboard_shared.domain.models.ProjectRole import ProjectRoleAction
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.services.CardVisibilityPolicy import CardVisibility
from langboard_shared.Env import Env
from sqlalchemy import create_engine, select, text
from sqlalchemy.pool import StaticPool


os.environ.setdefault("PROJECT_NAME", "langboard")

from langboard.mcp_tools import CardMcp  # noqa: E402
from langboard.middlewares.ApiAuthMiddleware import ApiAuthMiddleware  # noqa: E402
from langboard.middlewares.RoleMiddleware import RoleMiddleware  # noqa: E402
from langboard.routes.board import BoardCardApi  # noqa: E402, F401


@pytest.fixture
def immediate_delete_env(monkeypatch, tmp_path):
    """Provision an isolated SQLite database, DomainService, and authenticated FastAPI TestClient."""
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    User.metadata.create_all(engine)
    with engine.begin() as conn:
        for ddl in (
            "CREATE TABLE execution_outbox (id INTEGER PRIMARY KEY AUTOINCREMENT, card_id BIGINT NOT NULL)",
            "CREATE TABLE card_execution_generation (card_id BIGINT PRIMARY KEY, execution_generation BIGINT NOT NULL)",
            "CREATE TABLE execution_receipt (card_id BIGINT, execution_generation INTEGER, idempotency_key TEXT, payload_json JSON, created_at TIMESTAMP)",
            "CREATE TABLE execution_checklist_projection (card_id BIGINT, execution_generation INTEGER, item_uid TEXT, evidence_kind TEXT, evidence_refs JSON, is_checked BOOLEAN)",
        ):
            conn.execute(text(ddl))

    monkeypatch.setattr(DbEngine, "get_main_engine", lambda: engine)
    monkeypatch.setattr(DbEngine, "get_readonly_engine", lambda: engine)
    monkeypatch.setattr(Cache, "_cache", InMemoryCache())
    for name, value in {
        "CACHE_DIR": tmp_path / "cache",
        "JWT_SECRET_KEY": "immediate-card-delete-test-secret",
        "CARD_INTERNAL_ACCESS_MODE": "project_members",
        "FULL_ADMIN_ACCESS_EMAILS": [],
    }.items():
        monkeypatch.setattr(type(Env), name, property(lambda _, v=value: v))

    card_module = import_module("langboard_shared.domain.services.factory.CardService")
    rel_module = import_module("langboard_shared.domain.services.factory.CardRelationshipService")

    @contextmanager
    def fake_readiness_uow():
        with DbSession.atomic() as db:
            yield SimpleNamespace(
                db=db,
                watch=lambda *_: None,
                watch_new=lambda *_: None,
                watch_card_and_dependents=lambda *_: None,
            )

    for module in (card_module, rel_module):
        monkeypatch.setattr(module, "execution_readiness_uow", fake_readiness_uow)

    card_deleted_calls = []
    for attr in ("created", "updated", "deleted", "order_changed", "metadata_changed"):
        monkeypatch.setattr(card_module.CardPublisher, attr, Mock())
    for attr in ("card_created", "card_updated", "card_moved"):
        monkeypatch.setattr(card_module.CardActivityTask, attr, Mock())
    monkeypatch.setattr(
        card_module.CardActivityTask,
        "card_deleted",
        lambda user_or_bot, project, card: card_deleted_calls.append((user_or_bot, project, card)),
    )
    for attr in ("card_created", "card_updated", "card_moved", "card_deleted", "enqueue_card_moved_webhook"):
        monkeypatch.setattr(card_module.CardBotTask, attr, Mock())
    monkeypatch.setattr(
        import_module("langboard_shared.domain.services.factory.NotificationService").NotificationService,
        "notify_assigned_to_card",
        Mock(),
    )

    now = SafeDateTime.now()
    with DbSession.atomic() as db:
        author = User(
            firstname="Author",
            lastname="Member",
            email="author@example.invalid",
            password="test-password",
            activated_at=now,
        )
        other_member = User(
            firstname="Other",
            lastname="Member",
            email="other@example.invalid",
            password="test-password",
            activated_at=now,
        )
        admin = User(
            firstname="Board",
            lastname="Admin",
            email="admin@example.invalid",
            password="test-password",
            activated_at=now,
            is_admin=True,
        )
        db.insert_all([author, other_member, admin])

        project = Project(owner_id=author.id, title="Immediate Delete Board")
        db.insert(project)

        column = ProjectColumn(project_id=project.id, name="Doing")
        archive_column = ProjectColumn(project_id=project.id, name="Archive", is_archive=True)
        db.insert_all([column, archive_column])

        db.insert_all(
            [
                ProjectAssignedUser(project_id=project.id, user_id=author.id),
                ProjectAssignedUser(project_id=project.id, user_id=other_member.id),
                ProjectAssignedUser(project_id=project.id, user_id=admin.id),
            ]
        )
        all_actions = [
            ProjectRoleAction.Read.value,
            ProjectRoleAction.CardWrite.value,
            ProjectRoleAction.CardUpdate.value,
            ProjectRoleAction.CardDelete.value,
        ]
        db.insert_all(
            [
                ProjectRole(project_id=project.id, user_id=author.id, actions=all_actions),
                ProjectRole(project_id=project.id, user_id=other_member.id, actions=all_actions),
                ProjectRole(project_id=project.id, user_id=admin.id, actions=["*"]),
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
                author=author,
                other_member=other_member,
                admin=admin,
                project=project,
                column=column,
                archive_column=archive_column,
                card_deleted_calls=card_deleted_calls,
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
    visibility: str = CardVisibility.Internal.value,
    creator: User | None = None,
    title: str = "Test Card",
) -> Card:
    owner_user = creator or env.author
    with DbSession.atomic() as db:
        card = Card(
            project_id=env.project.id,
            project_column_id=env.column.id,
            title=title,
            visibility=visibility,
            owner_user_id=owner_user.id if visibility == CardVisibility.Private.value else None,
            created_by_user_id=owner_user.id,
            description=EditorContentModel(content="Body"),
        )
        db.insert(card)
        return card


def _is_deleted(env: SimpleNamespace, card_id: int) -> bool:
    with env.engine.connect() as conn:
        row = conn.execute(select(Card.deleted_at).where(Card.id == card_id)).first()
        return row is not None and row[0] is not None


@pytest.mark.parametrize(
    "scenario",
    ["commented_internal", "shared_visibility"],
)
def test_unauthorized_non_author_gets_forbidden_before_disposability_and_never_409(immediate_delete_env, scenario):
    env = immediate_delete_env
    if scenario == "shared_visibility":
        card = _insert_card(env, visibility=CardVisibility.Shared.value, title="Shared Blocked")
    else:
        card = _insert_card(env, visibility=CardVisibility.Internal.value, title="Commented Internal")
        with DbSession.atomic() as db:
            db.insert(
                CardComment(
                    card_id=card.id,
                    user_id=env.author.id,
                    content=EditorContentModel(content="Work comment"),
                )
            )

    project_uid = env.project.get_uid()
    card_uid = card.get_uid()

    with pytest.raises(CardDeleteForbidden):
        env.service.card.delete(env.other_member, project_uid, card_uid)

    res = env.client.delete(
        f"/board/{project_uid}/card/{card_uid}",
        headers=_auth_headers(env.client, env.other_member),
    )
    assert res.status_code == 403
    assert res.json()["code"] == "PE2006"

    with pytest.raises(ValidationError) as mcp_exc:
        CardMcp.delete_card(project_uid, card_uid, env.other_member, env.service)
    assert "CARD_DELETE_AUTHOR_OR_ADMIN_REQUIRED" in str(mcp_exc.value)
    assert "CARD_DELETE_ARCHIVE_REQUIRED" not in str(mcp_exc.value)
    assert not _is_deleted(env, card.id)


def test_missing_or_already_deleted_card_returns_false_404_and_mcp_error(immediate_delete_env):
    env = immediate_delete_env
    project_uid = env.project.get_uid()
    missing_uid = "missing-card-uid"

    assert env.service.card.delete(env.author, project_uid, missing_uid) is False
    res_missing = env.client.delete(
        f"/board/{project_uid}/card/{missing_uid}",
        headers=_auth_headers(env.client, env.author),
    )
    assert res_missing.status_code == 404
    assert res_missing.json()["code"] == "NF2003"
    with pytest.raises(ValidationError, match="CARD_UNAVAILABLE"):
        CardMcp.delete_card(project_uid, missing_uid, env.author, env.service)

    card = _insert_card(env, title="Delete Twice")
    card_uid = card.get_uid()
    assert env.service.card.delete(env.author, project_uid, card_uid) is True
    assert _is_deleted(env, card.id)

    assert env.service.card.delete(env.author, project_uid, card_uid) is False
    res_deleted = env.client.delete(
        f"/board/{project_uid}/card/{card_uid}",
        headers=_auth_headers(env.client, env.author),
    )
    assert res_deleted.status_code == 404
    assert res_deleted.json()["code"] == "NF2003"
    with pytest.raises(ValidationError, match="CARD_UNAVAILABLE"):
        CardMcp.delete_card(project_uid, card_uid, env.author, env.service)

    # Also verify the MCP post-read precondition fallback when CardService.delete returns False concurrently.
    stub_service = SimpleNamespace(
        card=SimpleNamespace(
            resolve_readable_card=lambda *_args: (env.project, card, None),
            delete=lambda *_args: False,
        )
    )
    with pytest.raises(ValidationError, match="CARD_DELETE_PRECONDITION_FAILED"):
        CardMcp.delete_card(project_uid, card_uid, env.author, stub_service)


def _attach_disposable_noise(env: SimpleNamespace, card: Card) -> None:
    """Attach non-blocking state: system checklist, empty app resources, creator assignment, soft-deleted rows."""
    now = SafeDateTime.now()
    with DbSession.atomic() as db:
        sys_list = Checklist(card_id=card.id, title="Completion", is_system=True, is_checked=False)
        db.insert(sys_list)
        db.insert(
            Checkitem(
                checklist_id=sys_list.id,
                title="System timer stopped",
                status=CheckitemStatus.Stopped.value,
                accumulated_seconds=0,
            )
        )
        conn = AppConnection(
            ownership="personal",
            app_key="github",
            owner_id=env.author.id,
            instance_url="https://api.github.invalid",
            external_account_id="acct-empty",
            state="connected",
        )
        db.insert(conn)
        db.insert(
            CardAppResourceSelection(
                card_id=card.id,
                app_key="github",
                connection_id=conn.id,
                resource_uids=[],
            )
        )
        if card.visibility != CardVisibility.Private.value:
            author_member = db.exec(
                SqlBuilder.select.table(ProjectAssignedUser).where(
                    ProjectAssignedUser.project_id == env.project.id,
                    ProjectAssignedUser.user_id == env.author.id,
                )
            ).first()
            db.insert(
                CardAssignedUser(
                    project_assigned_id=author_member.id,
                    card_id=card.id,
                    user_id=env.author.id,
                )
            )
        db.insert(
            CardComment(
                card_id=card.id,
                user_id=env.author.id,
                content=EditorContentModel(content="Deleted comment"),
                deleted_at=now,
            )
        )
        db.insert(Checklist(card_id=card.id, title="Deleted checklist", is_system=False, deleted_at=now))
        db.insert(
            CardAttachment(
                user_id=env.author.id,
                card_id=card.id,
                filename="deleted.txt",
                file=FileModel(
                    storage_type="local",
                    storage_name="k",
                    original_filename="deleted.txt",
                    filename="deleted.txt",
                    path="/tmp/deleted.txt",
                ),
                document_text="",
                order=0,
                deleted_at=now,
            )
        )


@pytest.mark.parametrize("visibility", [CardVisibility.Internal.value, CardVisibility.Private.value])
@pytest.mark.parametrize("actor_kind", ["author", "admin"])
@pytest.mark.parametrize("entrypoint", ["service", "rest", "mcp"])
def test_disposable_unarchived_card_immediate_delete_succeeds(immediate_delete_env, visibility, actor_kind, entrypoint):
    env = immediate_delete_env
    if visibility == CardVisibility.Private.value and actor_kind == "admin":
        # Private cards are readable only by their owner unless actor is the creator/owner.
        actor = env.admin
        creator = env.admin
    else:
        actor = env.author if actor_kind == "author" else env.admin
        creator = env.author

    card = _insert_card(env, visibility=visibility, creator=creator, title=f"{visibility}-{actor_kind}-{entrypoint}")
    _attach_disposable_noise(env, card)
    project_uid = env.project.get_uid()
    card_uid = card.get_uid()
    env.card_deleted_calls.clear()

    if entrypoint == "service":
        assert env.service.card.delete(actor, project_uid, card_uid) is True
    elif entrypoint == "rest":
        res = env.client.delete(
            f"/board/{project_uid}/card/{card_uid}",
            headers=_auth_headers(env.client, actor),
        )
        assert res.status_code == 200, res.text
    else:
        result = CardMcp.delete_card(project_uid, card_uid, actor, env.service)
        assert result == {"message": "Deleted"}

    assert _is_deleted(env, card.id)
    assert len(env.card_deleted_calls) == 1
    called_actor, called_project, called_card = env.card_deleted_calls[0]
    assert called_actor.id == actor.id
    assert called_project.id == env.project.id
    assert called_card.id == card.id


def _seed_block_reason(env: SimpleNamespace, case: str) -> tuple[Card, str]:
    """Create an unarchived card and seed a specific blocking condition."""
    if case == "shared_visibility":
        card = _insert_card(env, visibility=CardVisibility.Shared.value, title="Shared card")
        return card, "shared_visibility"

    card = _insert_card(env, visibility=CardVisibility.Internal.value, title=f"Blocked {case}")
    with DbSession.atomic() as db:
        if case == "has_comments":
            db.insert(
                CardComment(
                    card_id=card.id,
                    user_id=env.author.id,
                    content=EditorContentModel(content="Active comment"),
                )
            )
            return card, "has_comments"

        if case == "has_checklists":
            db.insert(Checklist(card_id=card.id, title="User checklist", is_system=False))
            return card, "has_checklists"

        if case == "has_attachments":
            db.insert(
                CardAttachment(
                    user_id=env.author.id,
                    card_id=card.id,
                    filename="spec.txt",
                    file=FileModel(
                        storage_type="local",
                        storage_name="k1",
                        original_filename="spec.txt",
                        filename="spec.txt",
                        path="/tmp/spec.txt",
                    ),
                    document_text="doc",
                    order=0,
                )
            )
            return card, "has_attachments"

        if case in ("has_relationships_parent", "has_relationships_child"):
            other = Card(
                project_id=env.project.id,
                project_column_id=env.column.id,
                title="Related Card",
                visibility=CardVisibility.Internal.value,
                created_by_user_id=env.author.id,
            )
            db.insert(other)
            rel_type = GlobalCardRelationshipType(
                parent_name="Blocks", child_name="Blocked by", machine_semantic="blocks"
            )
            db.insert(rel_type)
            parent_id, child_id = (card.id, other.id) if case == "has_relationships_parent" else (other.id, card.id)
            db.insert(
                CardRelationship(
                    relationship_type_id=rel_type.id,
                    card_id_parent=parent_id,
                    card_id_child=child_id,
                )
            )
            return card, "has_relationships"

        if case == "has_other_assignees":
            other_member_row = db.exec(
                SqlBuilder.select.table(ProjectAssignedUser).where(
                    ProjectAssignedUser.project_id == env.project.id,
                    ProjectAssignedUser.user_id == env.other_member.id,
                )
            ).first()
            db.insert(
                CardAssignedUser(
                    project_assigned_id=other_member_row.id,
                    card_id=card.id,
                    user_id=env.other_member.id,
                )
            )
            return card, "has_other_assignees"

        if case == "has_reminders":
            db.insert(
                CardReminderRule(
                    card_id=card.id,
                    owner_id=env.author.id,
                    schedule={"anchor": "2090-01-05T09:00:00Z", "timezone": "UTC"},
                    request_uid=str(uuid4()),
                )
            )
            return card, "has_reminders"

        if case == "has_bot_scopes":
            bot = Bot(
                platform="default",
                platform_running_type="default",
                name="Scope Bot",
                bot_uname="scope-bot",
                api_url="https://bot.invalid",
                api_key="key",
                app_api_token="token",
                ip_whitelist=[],
                value="{}",
            )
            db.insert(bot)
            db.insert(CardBotScope(card_id=card.id, bot_id=bot.id, conditions=[], is_frozen=False))
            return card, "has_bot_scopes"

        if case == "has_bot_schedules":
            bot = Bot(
                platform="default",
                platform_running_type="default",
                name="Sched Bot",
                bot_uname="sched-bot",
                api_url="https://bot.invalid",
                api_key="key",
                app_api_token="token",
                ip_whitelist=[],
                value="{}",
            )
            db.insert(bot)
            schedule = BotSchedule(bot_id=bot.id, running_type="infinite", status="started", interval_str="0 * * * *")
            db.insert(schedule)
            db.insert(CardBotSchedule(card_id=card.id, bot_schedule_id=schedule.id))
            return card, "has_bot_schedules"

        if case == "has_app_ownership":
            db.insert(CardAppOwnership(card_id=card.id, app_key="github", revision=1))
            return card, "has_app_ownership"

        if case == "has_app_resources":
            conn = AppConnection(
                ownership="personal",
                app_key="github",
                owner_id=env.author.id,
                instance_url="https://api.github.invalid",
                external_account_id="acct-1",
                state="connected",
            )
            db.insert(conn)
            db.insert(
                CardAppResourceSelection(
                    card_id=card.id,
                    app_key="github",
                    connection_id=conn.id,
                    resource_uids=["repo-1"],
                )
            )
            return card, "has_app_resources"

        if case in ("has_app_signals", "has_app_signals_creation"):
            binding = BoardAppBinding(
                project_id=env.project.id,
                app_key="github",
                state="enabled",
                granted_capabilities=["signals.read"],
            )
            db.insert(binding)
            conn = AppConnection(
                ownership="personal",
                app_key="github",
                owner_id=env.author.id,
                instance_url="https://api.github.invalid",
                external_account_id="acct-sig",
                state="connected",
            )
            db.insert(conn)
            res_binding = AppResourceBinding(
                board_binding_id=binding.id,
                connection_id=conn.id,
                resource_type="repo",
                external_resource_id="123",
                resource_path=[{"id": "123", "name": "org/repo"}],
                identity_hash="hash-1",
                is_selected=True,
                access_state="granted",
                access_revision=1,
                health="healthy",
            )
            db.insert(res_binding)
            if case == "has_app_signals":
                db.insert(
                    CardAppSignalBinding(
                        card_id=card.id,
                        resource_id=res_binding.id,
                        external_id="sig-1",
                        commit_sha="abc123",
                        source_change_seq=1,
                    )
                )
            else:
                db.insert(
                    CardSignalCreation(
                        actor_id=env.author.id,
                        resource_id=res_binding.id,
                        external_id="sig-create-1",
                        commit_sha="def456",
                        card_id=card.id,
                    )
                )
            return card, "has_app_signals"

        if case == "has_app_interactions":
            conn = AppConnection(
                ownership="personal",
                app_key="github",
                owner_id=env.author.id,
                instance_url="https://api.github.invalid",
                external_account_id="acct-inter",
                state="connected",
            )
            db.insert(conn)
            db.insert(
                AppCardInteraction(
                    project_id=env.project.id,
                    connection_id=conn.id,
                    card_id=card.id,
                    app_key="github",
                    app_request_key=str(uuid4()),
                    revision=1,
                    state="pending",
                    request={"prompt": "Confirm"},
                    workflow_snapshot={},
                    expires_at=SafeDateTime.now() + timedelta(hours=1),
                )
            )
            return card, "has_app_interactions"

        if case == "has_execution_records_model":
            conn = AppConnection(
                ownership="personal",
                app_key="github",
                owner_id=env.author.id,
                instance_url="https://api.github.invalid",
                external_account_id="acct-exec",
                state="connected",
            )
            db.insert(conn)
            db.insert(
                AppExecutionRequest(
                    project_id=env.project.id,
                    card_id=card.id,
                    app_key="github",
                    connection_id=conn.id,
                    generation=1,
                    authority={},
                )
            )
            return card, "has_execution_records"

        if case == "has_execution_records_outbox":
            db.exec(text("INSERT INTO execution_outbox (card_id) VALUES (:cid)"), params={"cid": int(card.id)})
            return card, "has_execution_records"

        if case == "has_approvals":
            req = GraphApprovalRequest(
                requested_by_user_id=env.author.id,
                thread_id=str(uuid4()),
                run_id=str(uuid4()),
                request_type="schedule",
                action_type="create",
                permission="write",
                request_payload={},
                preview_payload={},
                status="approved",
            )
            db.insert(req)
            db.insert(
                BotScheduleGraphApprovalRequest(
                    approval_request_id=req.id,
                    scope_table=Card.__tablename__,
                    scope_id=card.id,
                )
            )
            return card, "has_approvals"

        if case in ("has_decisions_case", "has_decisions_gate"):
            decision = DecisionCase(
                project_id=env.project.id,
                card_id=card.id,
                creator_id=env.author.id,
                request_id=str(uuid4()),
                request_hash="h",
                round_id="r1",
                source_kind="manual",
                question="Proceed?",
                target_revision="1",
                policy_revision="1",
                snapshot={},
                revision=1,
                response_order=1,
                state="open",
            )
            db.insert(decision)
            if case == "has_decisions_gate":
                db.insert(
                    CardDecisionGate(
                        card_id=card.id,
                        target_stage="review",
                        decision_id=decision.id,
                        round_id="r1",
                        target_revision="1",
                        policy_revision="1",
                    )
                )
            return card, "has_decisions"

        if case == "has_whispers":
            db.insert(
                WhisperThread(
                    project_id=env.project.id,
                    card_id=card.id,
                    creator_id=env.author.id,
                    state="OPEN",
                )
            )
            return card, "has_whispers"

        if case == "has_verification":
            db.insert(
                CardVerificationRecord(
                    card_id=card.id,
                    source_change_seq=1,
                    decision="verified",
                    recorded_by_user_id=env.author.id,
                    evidence=[],
                    required_checkitem_uids=[],
                )
            )
            return card, "has_verification"

        if case in ("has_work_timers_running", "has_work_timers_accumulated"):
            sys_list = Checklist(card_id=card.id, title="Completion", is_system=True)
            db.insert(sys_list)
            db.insert(
                Checkitem(
                    checklist_id=sys_list.id,
                    title="Timer item",
                    status=(
                        CheckitemStatus.Started.value
                        if case == "has_work_timers_running"
                        else CheckitemStatus.Stopped.value
                    ),
                    accumulated_seconds=0 if case == "has_work_timers_running" else 120,
                )
            )
            return card, "has_work_timers"

    raise AssertionError(f"Unhandled block case: {case}")


@pytest.mark.parametrize(
    ("case", "post_archive_via"),
    [
        ("shared_visibility", "rest"),
        ("has_comments", "service"),
        ("has_checklists", "mcp"),
        ("has_attachments", "rest"),
        ("has_relationships_parent", "service"),
        ("has_relationships_child", "mcp"),
        ("has_other_assignees", "rest"),
        ("has_reminders", "service"),
        ("has_bot_scopes", "mcp"),
        ("has_bot_schedules", "rest"),
        ("has_app_ownership", "service"),
        ("has_app_resources", "mcp"),
        ("has_app_signals", "rest"),
        ("has_app_signals_creation", "mcp"),
        ("has_app_interactions", "service"),
        ("has_execution_records_model", "mcp"),
        ("has_execution_records_outbox", "rest"),
        ("has_approvals", "service"),
        ("has_decisions_case", "mcp"),
        ("has_decisions_gate", "rest"),
        ("has_whispers", "service"),
        ("has_verification", "mcp"),
        ("has_work_timers_running", "rest"),
        ("has_work_timers_accumulated", "service"),
    ],
)
def test_blocked_unarchived_card_rejects_immediate_delete_and_succeeds_after_archive(
    immediate_delete_env, case, post_archive_via
):
    env = immediate_delete_env
    card, expected_reason = _seed_block_reason(env, case)
    project_uid = env.project.get_uid()
    card_uid = card.get_uid()

    with pytest.raises(CardDeleteArchiveRequired) as exc_info:
        env.service.card.delete(env.author, project_uid, card_uid)
    assert exc_info.value.reason == expected_reason

    res = env.client.delete(
        f"/board/{project_uid}/card/{card_uid}",
        headers=_auth_headers(env.client, env.author),
    )
    assert res.status_code == 409, res.text
    payload = res.json()
    assert payload["code"] == "CARD_DELETE_ARCHIVE_REQUIRED"
    assert payload["reason"] == expected_reason
    assert payload["message"]

    with pytest.raises(ValidationError) as mcp_exc:
        CardMcp.delete_card(project_uid, card_uid, env.author, env.service)
    mcp_msg = str(mcp_exc.value)
    assert "CARD_DELETE_PRECONDITION_FAILED" in mcp_msg
    assert "must be archived" in mcp_msg
    assert expected_reason in mcp_msg
    assert not _is_deleted(env, card.id)

    assert env.service.card.archive(env.author, env.project, card) is True
    if post_archive_via == "service":
        assert env.service.card.delete(env.author, project_uid, card_uid) is True
    elif post_archive_via == "rest":
        res_ok = env.client.delete(
            f"/board/{project_uid}/card/{card_uid}",
            headers=_auth_headers(env.client, env.author),
        )
        assert res_ok.status_code == 200, res_ok.text
    else:
        assert CardMcp.delete_card(project_uid, card_uid, env.author, env.service) == {"message": "Deleted"}

    assert _is_deleted(env, card.id)


def test_board_card_api_create_and_details_delete_capabilities(immediate_delete_env):
    env = immediate_delete_env
    project_uid = env.project.get_uid()
    author_headers = _auth_headers(env.client, env.author)

    create_res = env.client.post(
        f"/board/{project_uid}/card",
        headers=author_headers,
        json={"title": "Disposable via REST", "project_column_uid": env.column.get_uid()},
    )
    assert create_res.status_code == 201, create_res.text
    created_card = create_res.json()["card"]
    assert created_card["can_delete"] is True
    assert created_card["can_delete_immediately"] is True
    assert created_card["delete_block_reason"] is None

    card_uid = created_card["uid"]
    details_clean = env.client.get(f"/board/{project_uid}/card/{card_uid}", headers=author_headers)
    assert details_clean.status_code == 200, details_clean.text
    clean_card = details_clean.json()["card"]
    assert clean_card["can_delete"] is True
    assert clean_card["can_delete_immediately"] is True
    assert clean_card["delete_block_reason"] is None

    # Non-author sees can_delete=False, can_delete_immediately=False, delete_block_reason=None even on disposable card.
    details_other_clean = env.client.get(
        f"/board/{project_uid}/card/{card_uid}",
        headers=_auth_headers(env.client, env.other_member),
    )
    assert details_other_clean.status_code == 200, details_other_clean.text
    other_clean = details_other_clean.json()["card"]
    assert other_clean["can_delete"] is False
    assert other_clean["can_delete_immediately"] is False
    assert other_clean["delete_block_reason"] is None

    # Adding a comment updates get_card_details to report delete_block_reason="has_comments".
    with DbSession.atomic() as db:
        card_row = db.exec(
            SqlBuilder.select.table(Card).where(Card.project_id == env.project.id, Card.title == "Disposable via REST")
        ).first()
        db.insert(
            CardComment(
                card_id=card_row.id,
                user_id=env.author.id,
                content=EditorContentModel(content="First comment"),
            )
        )

    details_commented = env.client.get(
        f"/board/{project_uid}/card/{card_uid}",
        headers=_auth_headers(env.client, env.author),
    )
    assert details_commented.status_code == 200, details_commented.text
    commented_card = details_commented.json()["card"]
    assert commented_card["can_delete"] is True
    assert commented_card["can_delete_immediately"] is False
    assert commented_card["delete_block_reason"] == "has_comments"

    details_other_commented = env.client.get(
        f"/board/{project_uid}/card/{card_uid}",
        headers=_auth_headers(env.client, env.other_member),
    )
    assert details_other_commented.status_code == 200, details_other_commented.text
    other_commented = details_other_commented.json()["card"]
    assert other_commented["can_delete"] is False
    assert other_commented["can_delete_immediately"] is False
    assert other_commented["delete_block_reason"] is None

    # Archiving clears delete_block_reason while keeping can_delete_immediately=False.
    assert env.service.card.archive(env.author, env.project, card_row) is True
    details_archived = env.client.get(
        f"/board/{project_uid}/card/{card_uid}",
        headers=_auth_headers(env.client, env.author),
    )
    assert details_archived.status_code == 200, details_archived.text
    archived_card = details_archived.json()["card"]
    assert archived_card["can_delete"] is True
    assert archived_card["can_delete_immediately"] is False
    assert archived_card["delete_block_reason"] is None

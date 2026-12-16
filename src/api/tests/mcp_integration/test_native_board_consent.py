"""Persistent native client consent intersects primary board authority at SQL boundary."""

import base64
import importlib
import json
import os
from types import SimpleNamespace
from unittest.mock import AsyncMock
from uuid import uuid4
import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastmcp.exceptions import AuthorizationError
from langboard.mcp_integration import OAuth
from langboard.mcp_integration.NativeConsent import native_call_boundary
from langboard.middlewares.McpAuthMiddleware import mcp_auth_context
from langboard_shared.core.db.DbEngine import DbEngine
from langboard_shared.core.types import SafeDateTime, SnowflakeID
from langboard_shared.domain.models import (
    ApiKeySetting,
    Bot,
    Card,
    CardComment,
    CardRelationship,
    Checkitem,
    Checklist,
    DocumentKeywordIndex,
    EmployeeMembershipPolicy,
    GlobalCardRelationshipType,
    Organization,
    Project,
    ProjectAssignedUser,
    ProjectColumn,
    ProjectRole,
    ProjectWiki,
    User,
    UserIdentityLink,
    UserProfile,
    WorkflowStageDefinition,
)
from langboard_shared.domain.services.AppGovernance import AppGovernanceConflict, AppGovernanceDenied
from langboard_shared.domain.services.NativeMcpBoundary import NativeMcpDenied, native_mcp_boundary
from langboard_shared.domain.services.NativeMcpConsent import (
    connect_native_client,
    effective_board_ids,
    list_native_connections,
    positively_internal,
    read_native_board_consent,
    save_native_board_consent,
)
from langboard_shared.Env import Env
from sqlalchemy import bindparam, create_engine, func, insert, make_url, select, text, update
from sqlalchemy.exc import ProgrammingError
from sqlalchemy.orm import Session, aliased
from sqlalchemy.pool import StaticPool


@pytest.fixture(params=["sqlite://", "postgresql-test"])
def native_engine(request):
    url = request.param
    if url == "postgresql-test":
        url = os.environ.get("LANGBOARD_FILE_TEST_DATABASE_URL")
        if not url:
            pytest.skip("Set LANGBOARD_FILE_TEST_DATABASE_URL to a disposable PostgreSQL database")
    schema = None
    if url == "sqlite://":
        engine = create_engine(url, connect_args={"check_same_thread": False}, poolclass=StaticPool)
    else:
        engine = create_engine(url)
        if engine.dialect.name != "postgresql":
            engine.dispose()
            raise ValueError("Native MCP integration requires a disposable PostgreSQL database")
        schema = "native_mcp_test_" + uuid4().hex
        with engine.begin() as db:
            db.execute(text(f'CREATE SCHEMA "{schema}"'))
        engine.dispose()
        engine = create_engine(url, connect_args={
            "options": f"-csearch_path={schema} -cstatement_timeout=10000 -clock_timeout=3000"
        })
    try:
        yield engine
    finally:
        engine.dispose()
        if schema:
            cleanup = create_engine(url)
            try:
                with cleanup.begin() as db:
                    db.execute(text(f'DROP SCHEMA "{schema}" CASCADE'))
            finally:
                cleanup.dispose()


@pytest.fixture
def native(monkeypatch, native_engine):
    engine = native_engine
    for model in (
        User,
        UserProfile,
        ApiKeySetting,
        Organization,
        Bot,
        Project,
        ProjectAssignedUser,
        ProjectRole,
        ProjectColumn,
        Card,
        Checklist,
        Checkitem,
        WorkflowStageDefinition,
        CardComment,
        ProjectWiki,
        GlobalCardRelationshipType,
        CardRelationship,
        EmployeeMembershipPolicy,
        UserIdentityLink,
    ):
        model.__table__.create(engine)
    migration = importlib.import_module("langboard.migrations.versions.20261025010000-efbc567d8901")
    with engine.begin() as db:
        monkeypatch.setattr(migration, "op", Operations(MigrationContext.configure(db)))
        migration.upgrade()
    monkeypatch.setattr(DbEngine, "get_main_engine", lambda: engine)
    monkeypatch.setattr(DbEngine, "get_readonly_engine", lambda: engine)
    monkeypatch.setattr(type(Env), "CARD_INTERNAL_ACCESS_MODE", property(lambda _: "project_members"))
    monkeypatch.setattr(type(Env), "MCP_EMPLOYEE_GROUP_IDS", property(lambda _: []))
    with Session(engine, expire_on_commit=False) as db:
        user = User(
            id=1,
            firstname="External",
            lastname="User",
            email="external@example.invalid",
            password="test",
            activated_at=SafeDateTime.now(),
        )
        other = User(
            id=2,
            firstname="Other",
            lastname="User",
            email="other@example.invalid",
            password="test",
            activated_at=SafeDateTime.now(),
        )
        boards = [Project(id=i, title=f"Board {i}", owner_id=2) for i in (10, 20)]
        db.add_all([user, other])
        db.flush()
        db.add_all(boards)
        db.flush()
        db.add_all([ProjectAssignedUser(id=i + 30, project_id=i, user_id=1) for i in (10, 20)])
        db.add_all([ProjectRole(id=i + 60, project_id=i, user_id=1, actions=["*"]) for i in (10, 20)])
        db.add_all([ProjectColumn(id=i + 100, project_id=i, name=f"Column {i}") for i in (10, 20)])
        db.flush()
        db.add_all(
            [
                Card(id=i + 200, project_id=i, project_column_id=i + 100, title=f"Card {i}", visibility="SHARED")
                for i in (10, 20)
            ]
        )
        db.flush()
        db.add_all([CardComment(id=i + 300, card_id=i + 200, user_id=1, content={}) for i in (10, 20)])
        db.add_all([ProjectWiki(id=i + 400, project_id=i, title=f"Public Wiki {i}", is_public=True) for i in (10, 20)])
        db.add(GlobalCardRelationshipType(id=600, parent_name="parent", child_name="child"))
        db.flush()
        db.add(CardRelationship(id=610, card_id_parent=210, card_id_child=220, relationship_type_id=600))
        db.commit()
    yield engine, user, other, boards


@pytest.mark.parametrize("internal_access", ["project_members", "oidc_issuers"])
async def test_actual_project_checklists_respect_private_ownership_and_deleted_cards(native, monkeypatch, internal_access):
    from fastmcp import Client, FastMCP
    from langboard.mcp_integration.Providers import create_native_agent_provider
    from langboard.mcp_integration.Server import McpServer
    from langboard.mcp_integration.Tool import McpTool
    from langboard.mcp_tools.ProjectMcp import get_project_checklists

    engine, user, _, boards = native
    monkeypatch.setattr(type(Env), "CARD_INTERNAL_ACCESS_MODE", property(lambda _: internal_access))
    monkeypatch.setattr(type(Env), "CARD_INTERNAL_OIDC_ISSUERS", property(lambda _: []))
    with Session(engine) as db:
        db.add_all([
            Card(id=230, project_id=10, project_column_id=110, title="Own private", visibility="PRIVATE", owner_user_id=1, created_by_user_id=1),
            Card(id=231, project_id=10, project_column_id=110, title="Other private", visibility="PRIVATE", owner_user_id=2, created_by_user_id=2),
            Card(id=232, project_id=10, project_column_id=110, title="Deleted shared", visibility="SHARED", deleted_at=SafeDateTime.now()),
            Card(id=233, project_id=10, project_column_id=110, title="Internal", visibility="INTERNAL"),
        ])
        db.flush()
        db.add_all([
            Checklist(id=700 + index, card_id=card_id, title=title)
            for index, (card_id, title) in enumerate([
                (210, "Visible shared"), (230, "Visible own private"), (231, "Hidden other private"),
                (232, "Hidden deleted"), (220, "Hidden unconsented board"),
                (233, "Internal checklist"),
            ])
        ])
        db.commit()
    connection = connect_native_client(user, "native-checklist-reader")
    save_native_board_consent(user, connection.id, 10, ["read"], None)
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": user, "native_connection_id": connection.id})
    try:
        wrapped = McpServer._wrap_tool("get_project_checklists", get_project_checklists)
        result = await wrapped(project_uid=boards[0].get_uid())
        expected_titles = {"Visible shared", "Visible own private"}
        expected_ids = {210, 230}
        if internal_access == "project_members":
            expected_titles.add("Internal checklist")
            expected_ids.add(233)
        assert {item["title"] for item in result["checklists"]} == expected_titles
        assert {item["card_uid"] for item in result["checklists"]} == {SnowflakeID(value).to_short_code() for value in expected_ids}

        metadata = McpTool.get_tool("get_project_checklists")
        assert metadata["accessible_type"] == "user"
        assert "user" not in metadata["input_schema"]["properties"]
        monkeypatch.setattr(McpTool, "get_tools", lambda: {"get_project_checklists": metadata})
        monkeypatch.setattr(McpTool, "get_tool", lambda name: metadata if name == "get_project_checklists" else None)
        server = FastMCP("Native checklist visibility")
        server.add_provider(create_native_agent_provider(McpServer._wrap_tool))
        async with Client(server) as client:
            raw = await client.call_tool("call_raw_tool", {
                "name": "get_project_checklists", "arguments": {"project_uid": boards[0].get_uid()},
            })
            rendered = str(raw)
            for title in expected_titles:
                assert title in rendered
            for title in ("Hidden other private", "Hidden deleted", "Hidden unconsented board"):
                assert title not in rendered
            if internal_access == "oidc_issuers":
                assert "Internal checklist" not in rendered
        bot_token = mcp_auth_context.set({"transport": "api_key", "user_or_bot": Bot(id=90, name="Scoped bot", bot_uname="scoped", platform="default", platform_running_type="default", app_api_token="fixture-token")})
        try:
            with pytest.raises(AuthorizationError):
                await wrapped(project_uid=boards[0].get_uid())
        finally:
            mcp_auth_context.reset(bot_token)
    finally:
        mcp_auth_context.reset(token)


@pytest.mark.parametrize("dispatch", ["direct", "raw", "nested"])
@pytest.mark.parametrize("target", ["checklist", "checkitem"])
@pytest.mark.parametrize(
    ("visibility", "owner_id", "readable"),
    [("INTERNAL", None, False), ("PRIVATE", 2, False), ("SHARED", None, True), ("PRIVATE", 1, True)],
    ids=["hidden-internal", "hidden-other-private", "shared", "own-private"],
)
async def test_actual_checklist_noop_requires_visible_card(native, monkeypatch, dispatch, target, visibility, owner_id, readable):
    from fastmcp import Client, FastMCP
    from fastmcp.exceptions import ToolError, ValidationError
    from langboard.mcp_integration.Providers import create_native_agent_provider
    from langboard.mcp_integration.Server import McpServer
    from langboard.mcp_integration.Tool import McpTool
    from langboard.mcp_tools.CardMcp import get_card_bundle, update_card_checkitem, update_card_checklist
    from langboard.mcp_tools.ChecklistActionsMcp import change_card_checklist
    from langboard_shared.domain.models import CheckitemTimerRecord

    engine, user, _, boards = native
    monkeypatch.setattr(type(Env), "CARD_INTERNAL_ACCESS_MODE", property(lambda _: "oidc_issuers"))
    monkeypatch.setattr(type(Env), "CARD_INTERNAL_OIDC_ISSUERS", property(lambda _: []))
    CheckitemTimerRecord.__table__.create(engine)
    with Session(engine) as db:
        db.execute(update(Card).where(Card.id == 210).values(
            visibility=visibility, owner_user_id=owner_id, created_by_user_id=owner_id,
        ))
        db.add_all([
            Checklist(id=700, card_id=210, title="Known checklist title", order=0),
            Checklist(id=701, card_id=210, title="Confidential sibling checklist", order=1),
        ])
        db.flush()
        db.add_all([
            Checkitem(id=710, checklist_id=700, title="Known checkitem title"),
            Checkitem(id=711, checklist_id=701, title="Confidential sibling checkitem"),
        ])
        db.commit()
    connection = connect_native_client(user, "native-checklist-noop")
    save_native_board_consent(user, connection.id, 10, ["read", "write"], None)
    registry = {
        name: McpTool.get_tool(name)
        for name in ("get_card_bundle", "update_card_checklist", "update_card_checkitem", "change_card_checklist")
    }
    # Restrict discovery, retaining the real handlers and dependency injection.
    assert all(metadata is not None for metadata in registry.values())
    assert registry["change_card_checklist"]["handler"] is change_card_checklist
    monkeypatch.setattr(McpTool, "get_tools", lambda: registry)
    monkeypatch.setattr(McpTool, "get_tool", lambda name: registry.get(name))
    handlers = {"checklist": update_card_checklist, "checkitem": update_card_checkitem}
    command = f"update_card_{target}"
    arguments = {
        "project_uid": boards[0].get_uid(), "card_uid": SnowflakeID(210).to_short_code(),
        f"{target}_uid": SnowflakeID(700 if target == "checklist" else 710).to_short_code(),
        "title": f"Known {target} title",
    }
    server = FastMCP("Native checklist no-op visibility")
    server.add_provider(create_native_agent_provider(McpServer._wrap_tool))
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": user, "native_connection_id": connection.id})
    try:
        if not readable:
            with pytest.raises(ValidationError, match="CARD_UNAVAILABLE"):
                await McpServer._wrap_tool("get_card_bundle", get_card_bundle)(
                    project_uid=arguments["project_uid"], card_uid=arguments["card_uid"],
                )
        async with Client(server) as client:
            async def invoke():
                if dispatch == "direct":
                    return await McpServer._wrap_tool(command, handlers[target])(**arguments)
                if dispatch == "raw":
                    return await client.call_tool("call_raw_tool", {"name": command, "arguments": arguments})
                return await client.call_tool("change_card_checklist", {
                    "project_uid": arguments["project_uid"], "card_uid": arguments["card_uid"],
                    "change": {
                        "action": "update_list" if target == "checklist" else "update_item",
                        f"{target}_uid": arguments[f"{target}_uid"], "title": arguments["title"],
                    },
                })

            if readable:
                first, second = str(await invoke()), str(await invoke())
                assert first == second
                assert "Confidential sibling checklist" in first
            else:
                with pytest.raises(ValidationError if dispatch == "direct" else ToolError) as denied:
                    await invoke()
                for title in (
                    "Known checklist title", "Known checkitem title",
                    "Confidential sibling checklist", "Confidential sibling checkitem",
                ):
                    assert title not in str(denied.value)
    finally:
        mcp_auth_context.reset(token)
    with Session(engine) as db:
        assert db.get(Card, 210).last_change_seq == 0
        assert [(row.title, row.is_checked) for row in db.scalars(select(Checklist).order_by(Checklist.id))] == [
            ("Known checklist title", False), ("Confidential sibling checklist", False),
        ]
        assert [(row.title, row.is_checked) for row in db.scalars(select(Checkitem).order_by(Checkitem.id))] == [
            ("Known checkitem title", False), ("Confidential sibling checkitem", False),
        ]


async def test_actual_shared_checklist_update_persists_once(native, monkeypatch):
    from langboard.mcp_integration.Server import McpServer
    from langboard.mcp_tools.CardMcp import update_card_checklist
    from langboard_shared.domain.models import CardChangeReceipt
    from langboard_shared.publishers import CardPublisher, ChecklistPublisher
    from langboard_shared.tasks.activities import CardChecklistActivityTask
    from langboard_shared.tasks.bots import CardChecklistBotTask

    engine, user, _, boards = native
    CardChangeReceipt.__table__.create(engine)
    with engine.begin() as db:
        if engine.dialect.name == "postgresql":
            db.execute(text("CREATE SEQUENCE content_change_seq"))
    with Session(engine) as db:
        db.add(Checklist(id=700, card_id=210, title="Original shared checklist"))
        db.commit()
    effects = []
    monkeypatch.setattr(CardPublisher, "metadata_changed", lambda *args: effects.append("card-publish"))
    monkeypatch.setattr(ChecklistPublisher, "title_changed", lambda *args: effects.append("checklist-publish"))
    monkeypatch.setattr(CardChecklistActivityTask, "card_checklist_title_changed", lambda *args: effects.append("activity"))
    monkeypatch.setattr(CardChecklistBotTask, "card_checklist_title_changed", lambda *args: effects.append("bot-event"))
    connection = connect_native_client(user, "native-checklist-editor")
    save_native_board_consent(user, connection.id, 10, ["read", "write"], None)
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": user, "native_connection_id": connection.id})
    try:
        wrapped = McpServer._wrap_tool("update_card_checklist", update_card_checklist)
        arguments = {
            "project_uid": boards[0].get_uid(), "card_uid": SnowflakeID(210).to_short_code(),
            "checklist_uid": SnowflakeID(700).to_short_code(), "title": "Revised shared checklist",
        }
        first, second = await wrapped(**arguments), await wrapped(**arguments)
        assert first["checklists"].items[0]["title"] == second["checklists"].items[0]["title"] == "Revised shared checklist"
    finally:
        mcp_auth_context.reset(token)
    assert sorted(effects) == ["activity", "bot-event", "card-publish", "checklist-publish"]
    with Session(engine) as db:
        assert db.get(Checklist, 700).title == "Revised shared checklist"
        assert db.get(Card, 210).last_change_seq == 1
        assert db.scalars(select(CardChangeReceipt.change_seq)).all() == [1]


@pytest.mark.parametrize("internal_access", ["project_members", "oidc_issuers"])
async def test_actual_project_columns_scope_all_counts_to_visible_cards(native, monkeypatch, internal_access):
    from fastmcp import Client, FastMCP
    from langboard.mcp_integration.Providers import create_native_agent_provider
    from langboard.mcp_integration.Server import McpServer
    from langboard.mcp_integration.Tool import McpTool
    from langboard.mcp_tools.ProjectMcp import get_project_columns

    engine, user, _, boards = native
    monkeypatch.setattr(type(Env), "CARD_INTERNAL_ACCESS_MODE", property(lambda _: internal_access))
    monkeypatch.setattr(type(Env), "CARD_INTERNAL_OIDC_ISSUERS", property(lambda _: []))
    connection = connect_native_client(user, "native-column-reader")
    save_native_board_consent(user, connection.id, 10, ["read"], None)
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": user, "native_connection_id": connection.id})
    try:
        wrapped = McpServer._wrap_tool("get_project_columns", get_project_columns)

        def counts(columns):
            assert len(columns) == 1
            assert columns[0]["uid"] == SnowflakeID(110).to_short_code()
            return {key: columns[0][key] for key in ("count", "open_count", "incomplete_count")}

        assert counts(await wrapped(project_uid=boards[0].get_uid())) == {
            "count": 1, "open_count": 1, "incomplete_count": 1,
        }
        with Session(engine) as db:
            db.add_all([
                Card(id=230, project_id=10, project_column_id=110, title="Own private", visibility="PRIVATE", owner_user_id=1, created_by_user_id=1),
                Card(id=231, project_id=10, project_column_id=110, title="Other private", visibility="PRIVATE", owner_user_id=2, created_by_user_id=2),
                Card(id=232, project_id=10, project_column_id=110, title="Deleted shared", visibility="SHARED", deleted_at=SafeDateTime.now()),
                Card(id=233, project_id=10, project_column_id=110, title="Internal", visibility="INTERNAL"),
            ])
            db.flush()
            # Completed own work still contributes to physical/open counts.
            db.add(Checklist(id=700, card_id=230, title="Own checklist"))
            db.flush()
            db.add(Checkitem(id=710, checklist_id=700, title="Complete", is_checked=True))
            db.commit()
        expected = {"count": 2, "open_count": 2, "incomplete_count": 1}
        if internal_access == "project_members":
            expected = {"count": 3, "open_count": 3, "incomplete_count": 2}
        assert counts(await wrapped(project_uid=boards[0].get_uid())) == expected
        with pytest.raises(AuthorizationError):
            await wrapped(project_uid=boards[1].get_uid())

        metadata = McpTool.get_tool("get_project_columns")
        assert metadata["accessible_type"] == "user"
        assert "user" not in metadata["input_schema"]["properties"]
        monkeypatch.setattr(McpTool, "get_tools", lambda: {"get_project_columns": metadata})
        monkeypatch.setattr(McpTool, "get_tool", lambda name: metadata if name == "get_project_columns" else None)
        server = FastMCP("Native column visibility")
        server.add_provider(create_native_agent_provider(McpServer._wrap_tool))
        async with Client(server) as client:
            raw = await client.call_tool("call_raw_tool", {
                "name": "get_project_columns", "arguments": {"project_uid": boards[0].get_uid()},
            })
            assert counts(json.loads(raw.content[0].text)) == expected
        bot_token = mcp_auth_context.set({"transport": "api_key", "user_or_bot": Bot(id=90, name="Scoped bot", bot_uname="scoped", platform="default", platform_running_type="default", app_api_token="fixture-token")})
        try:
            with pytest.raises(AuthorizationError):
                await wrapped(project_uid=boards[0].get_uid())
        finally:
            mcp_auth_context.reset(bot_token)
    finally:
        mcp_auth_context.reset(token)


def _column_counts(engine):
    """The query a board uses to list its columns with the number of cards in each."""
    from langboard_shared.domain.services.DomainService import DomainService

    service = DomainService()
    try:
        return {column["name"]: column["count"] for column in service.project_column.get_api_list_by_project(10)}
    finally:
        service.close()


async def test_card_less_column_stays_visible_under_board_consent(native):
    """A column with no card yet is still a column: counts must not hide it from an external account."""
    from langboard.mcp_integration.Server import McpServer
    from langboard.mcp_tools.CardMcp import get_project_identity

    engine, user, _, boards = native
    with Session(engine) as db:
        db.add(ProjectColumn(id=111, project_id=10, name="Empty column"))
        db.commit()
    connection = connect_native_client(user, "native-column-reader")
    save_native_board_consent(user, connection.id, 10, ["read"], None)
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": user, "native_connection_id": connection.id})
    try:
        identity = await McpServer._wrap_tool("get_project_identity", get_project_identity)(
            project_uid=boards[0].get_uid()
        )
        assert {column["name"] for column in identity.columns.items} == {"Column 10", "Empty column"}
        boundary = native_mcp_boundary.set({"read": frozenset({10}), "write": frozenset()})
        try:
            assert _column_counts(engine) == {"Column 10": 1, "Empty column": 0}
        finally:
            native_mcp_boundary.reset(boundary)
    finally:
        mcp_auth_context.reset(token)


def test_outer_joined_rows_outside_board_consent_are_withheld(native):
    """A nullable side decides which left rows survive; it never decides what may be read."""
    engine, user, _, boards = native
    with Session(engine) as db:
        db.add_all([
            ProjectColumn(id=111, project_id=10, name="Second column"),
            ProjectColumn(id=112, project_id=10, name="Third column"),
        ])
        db.flush()
        db.add_all([
            # Both cards name a column of board 10; only one belongs to board 10.
            Card(id=240, project_id=20, project_column_id=111, title="Other board", visibility="SHARED"),
            Card(id=241, project_id=10, project_column_id=111, title="This board", visibility="SHARED"),
        ])
        db.commit()
    pairs = select(ProjectColumn.__table__.c.id, Card.__table__.c.id, Card.__table__.c.title).select_from(
        ProjectColumn.__table__.outerjoin(
            Card.__table__, Card.__table__.c.project_column_id == ProjectColumn.__table__.c.id
        )
    )
    token = native_mcp_boundary.set({"read": frozenset({10}), "write": frozenset()})
    try:
        with Session(engine) as db:
            assert set(db.execute(pairs).all()) == {(110, 210, "Card 10"), (111, 241, "This board"), (112, None, None)}
        assert _column_counts(engine) == {"Column 10": 1, "Second column": 1, "Third column": 0}
        # An aliased nullable side is scoped the same way.
        visible_card = aliased(Card.__table__, name="visible_card")
        aliased_pairs = select(ProjectColumn.__table__.c.id, visible_card.c.id).select_from(
            ProjectColumn.__table__.outerjoin(
                visible_card, visible_card.c.project_column_id == ProjectColumn.__table__.c.id
            )
        )
        with Session(engine) as db:
            assert sorted(db.execute(aliased_pairs).all()) == [(110, 210), (111, 241), (112, None)]
    finally:
        native_mcp_boundary.reset(token)


async def test_create_card_accepts_a_card_less_column_under_board_consent(native):
    """`create_card` picks its column through the counted column query; an empty column is a candidate."""
    from langboard.mcp_tools.CardMcp import create_card
    from langboard_shared.domain.services.DomainService import DomainService

    engine, user, _, boards = native
    with Session(engine) as db:
        db.add(ProjectColumn(id=111, project_id=10, name="Empty column"))
        db.commit()
    connection = connect_native_client(user, "native-first-card")
    save_native_board_consent(user, connection.id, 10, ["read", "write"], None)
    # The project and column reads are real and go through the boundary; only the
    # card write is a stand-in, so nothing here needs a broker or a worker.
    service = DomainService()
    created = []
    stand_in = SimpleNamespace(
        project=service.project,
        project_column=service.project_column,
        card=SimpleNamespace(
            default_creation_visibility=lambda *_args, **_kwargs: "SHARED",
            create=lambda *args, **kwargs: created.append(args) or (object(), {"card_uid": "new", "created": True}),
        ),
    )
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": user, "native_connection_id": connection.id})
    try:
        arguments = {
            "project_uid": boards[0].get_uid(), "column_uid": SnowflakeID(111).to_short_code(), "title": "First card"
        }
        async with native_call_boundary("create_card", arguments):
            result = create_card(**arguments, user_or_bot=user, service=stand_in)
        assert result["created"] is True
        assert created[0][2] == SnowflakeID(111).to_short_code()
    finally:
        mcp_auth_context.reset(token)
        service.close()


async def test_savepoints_open_and_roll_back_under_board_consent(native):
    """A savepoint names no row: it must pass so a unit of work can discard part of itself."""
    from langboard_shared.core.db import DbSession

    engine, user, _, boards = native
    connection = connect_native_client(user, "native-savepoint-writer")
    save_native_board_consent(user, connection.id, 10, ["read", "write"], None)
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": user, "native_connection_id": connection.id})
    try:
        async with native_call_boundary("create_card", {"project_uid": boards[0].get_uid()}):
            with DbSession.atomic() as db:
                with db.savepoint():
                    kept = CardComment(card_id=210, user_id=1, content={})
                    db.insert(kept)
                with pytest.raises(RuntimeError, match="discard this part"):
                    with db.savepoint():
                        discarded = CardComment(card_id=210, user_id=1, content={})
                        db.insert(discarded)
                        raise RuntimeError("discard this part")
                after = CardComment(card_id=210, user_id=1, content={})
                db.insert(after)
        with Session(engine) as db:
            stored = {int(value) for value in db.scalars(select(CardComment.id).where(CardComment.card_id == 210))}
        # The fixture's own comment on this card makes the third one.
        assert {int(kept.id), int(after.id)} <= stored
        assert int(discarded.id) not in stored
        assert len(stored) == 3
    finally:
        mcp_auth_context.reset(token)


def test_persistent_own_connections_cas_role_and_membership_revocation(native):
    engine, user, other, boards = native
    a = connect_native_client(user, "native-client-a")
    b = connect_native_client(user, "native-client-b")
    assert connect_native_client(user, "native-client-a").id == a.id
    assert len(list_native_connections(user)) == 2
    assert list_native_connections(other) == []
    assert positively_internal(user) is False  # compatibility project_members is not employee evidence.
    assert read_native_board_consent(user, a.id, 10)["revision"] is None
    consent = save_native_board_consent(user, a.id, 10, ["read"], None)
    assert consent["scopes"] == ["read"] and consent["revision"] == 1
    assert effective_board_ids(user, a.id, "read") == {10}
    assert effective_board_ids(user, a.id, "write") == set()
    assert effective_board_ids(user, b.id, "read") == set()
    with pytest.raises(AppGovernanceConflict):
        save_native_board_consent(user, a.id, 10, ["read", "write"], None)
    with pytest.raises(AppGovernanceDenied):
        read_native_board_consent(other, a.id, 10)
    # Membership on B, including an accepted invitation, never adds consent.
    assert effective_board_ids(user, a.id, "read") == {10}
    revoked = save_native_board_consent(user, a.id, 10, [], 1)
    assert revoked["revision"] == 2 and effective_board_ids(user, a.id, "read") == set()
    with pytest.raises(AppGovernanceConflict):
        save_native_board_consent(user, a.id, 10, ["read"], 1)
    save_native_board_consent(user, a.id, 10, ["read", "write"], 2)
    with engine.begin() as db:
        db.execute(update(ProjectRole).where(ProjectRole.project_id == 10).values(actions=["read"]))
    assert effective_board_ids(user, a.id, "write") == set()
    with engine.begin() as db:
        db.execute(ProjectAssignedUser.__table__.delete().where(ProjectAssignedUser.project_id == 10))
    assert effective_board_ids(user, a.id, "read") == set()
    retained = read_native_board_consent(user, a.id, 10)
    assert retained["scopes"] == ["read", "write"] and retained["available_scopes"] == []
    # The production migration retains existing connection consent on downgrade.
    migration = importlib.import_module("langboard.migrations.versions.20261025010000-efbc567d8901")
    with engine.begin() as db:
        migration.op = Operations(MigrationContext.configure(db))
        with pytest.raises(RuntimeError, match="retained"):
            migration.downgrade()


async def test_new_membership_never_expands_connection_and_read_only_guest_cannot_write(native):
    engine, user, other, boards = native
    with engine.begin() as db:
        db.execute(ProjectAssignedUser.__table__.delete().where(ProjectAssignedUser.project_id == 20))
        db.execute(update(ProjectRole).where(ProjectRole.project_id == 20).values(actions=["read"]))
    connection = connect_native_client(user, "shared-client")
    other_connection = connect_native_client(other, "shared-client")
    assert other_connection.id != connection.id
    assert connect_native_client(user, "shared-client").id == connection.id
    save_native_board_consent(user, connection.id, 10, ["read"], None)
    with pytest.raises(AppGovernanceDenied):
        save_native_board_consent(user, connection.id, 20, ["read"], None)
    # Persist the result of accepting an invitation. Membership alone is no grant.
    with Session(engine) as db:
        db.add(ProjectAssignedUser(id=50, project_id=20, user_id=user.id))
        db.commit()
    assert effective_board_ids(user, connection.id, "read") == {10}
    assert effective_board_ids(other, other_connection.id, "read") == set()
    with pytest.raises(AppGovernanceDenied):
        save_native_board_consent(user, connection.id, 20, ["read", "write"], None)
    save_native_board_consent(user, connection.id, 20, ["read"], None)
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": user,
                                 "native_connection_id": connection.id})
    try:
        async with native_call_boundary("get_card_bundle", {"project_uid": boards[1].get_uid()}):
            with Session(engine) as db:
                assert [card.id for card in db.scalars(select(Card).where(Card.id == 220))] == [220]
        with pytest.raises(AuthorizationError):
            async with native_call_boundary("update_wiki", {"project_uid": boards[1].get_uid()}):
                pytest.fail("read-only external member obtained write authority")
        with engine.begin() as db:
            db.execute(ProjectAssignedUser.__table__.delete().where(ProjectAssignedUser.project_id == 20))
        with pytest.raises(AuthorizationError):
            async with native_call_boundary("get_card_bundle", {"project_uid": boards[1].get_uid()}):
                pytest.fail("removed external member retained board access")
        assert effective_board_ids(user, connection.id, "read") == {10}
        assert list_native_connections(user) == [{"uid": connection.get_uid(), "client_id": "shared-client"}]
    finally:
        mcp_auth_context.reset(token)


@pytest.mark.parametrize("authority_loss", ["membership", "read_role", "deleted_board"])
def test_connection_owner_can_revoke_existing_consent_after_board_authority_loss(native, authority_loss):
    engine, user, other, _ = native
    connection = connect_native_client(user, "revocable-client")
    save_native_board_consent(user, connection.id, 10, ["read", "write"], None)
    with engine.begin() as db:
        if authority_loss == "membership":
            db.execute(ProjectAssignedUser.__table__.delete().where(ProjectAssignedUser.project_id == 10))
        elif authority_loss == "read_role":
            db.execute(update(ProjectRole).where(ProjectRole.project_id == 10).values(actions=[]))
        else:
            db.execute(update(Project).where(Project.id == 10).values(deleted_at=SafeDateTime.now()))
    assert effective_board_ids(user, connection.id, "read") == set()
    receipt = read_native_board_consent(user, connection.id, 10)
    assert receipt["revision"] == 1
    assert receipt["scopes"] == ["read", "write"]
    assert receipt["available_scopes"] == []
    with pytest.raises(AppGovernanceDenied):
        read_native_board_consent(other, connection.id, 10)
    with pytest.raises(AppGovernanceDenied):
        read_native_board_consent(user, connection.id, 999)
    with pytest.raises(AppGovernanceDenied):
        save_native_board_consent(user, connection.id, 999, [], None)
    with pytest.raises(AppGovernanceDenied):
        save_native_board_consent(user, connection.id, 10, ["read"], 1)
    with pytest.raises(AppGovernanceConflict):
        save_native_board_consent(user, connection.id, 10, [], 2)
    revoked = save_native_board_consent(user, connection.id, 10, [], 1)
    assert revoked["revision"] == 2 and revoked["scopes"] == []
    with Session(engine) as db:
        if authority_loss == "membership":
            db.add(ProjectAssignedUser(id=40, project_id=10, user_id=1))
        elif authority_loss == "read_role":
            db.execute(update(ProjectRole).where(ProjectRole.project_id == 10).values(actions=["*"]))
        else:
            db.execute(update(Project).where(Project.id == 10).values(deleted_at=None))
        db.commit()
    assert effective_board_ids(user, connection.id, "read") == set()
    assert effective_board_ids(user, connection.id, "write") == set()
    renewed = save_native_board_consent(user, connection.id, 10, ["read"], 2)
    assert renewed["revision"] == 3
    assert effective_board_ids(user, connection.id, "read") == {10}


def test_sql_boundary_filters_lists_counts_indirect_public_wiki_aliases_relationships(native):
    engine, user, *_ = native
    token = native_mcp_boundary.set({"read": frozenset({10}), "write": frozenset()})
    try:
        with Session(engine) as db:
            assert [r.id for r in db.scalars(select(Project).order_by(Project.id).limit(1).offset(0))] == [10]
            assert db.scalar(select(func.count()).select_from(Project)) == 1
            assert db.scalar(select(func.count()).select_from(select(Project).subquery())) == 1
            assert list(db.scalars(select(CardComment).where(CardComment.id == 320))) == []
            assert (
                list(db.scalars(select(ProjectWiki).where(ProjectWiki.id == 420, ProjectWiki.is_public.is_(True))))
                == []
            )
            assert list(db.scalars(select(CardRelationship))) == []  # A->B does not reveal B's identifier.
            alias = aliased(ProjectWiki)
            assert [r.id for r in db.scalars(select(alias))] == [410]
            assert list(db.scalars(select(Card).where(Card.id == 220))) == []
            with pytest.raises(NativeMcpDenied):
                db.execute(update(Card).where(Card.id == 210).values(title="denied"))
            with pytest.raises(NativeMcpDenied):
                db.execute(text("SELECT title FROM project"))
    finally:
        native_mcp_boundary.reset(token)
    with Session(engine) as db:
        assert db.scalar(select(func.count()).select_from(Project)) == 2  # Legacy and ordinary UI unaffected.


def test_write_boundary_denies_indirect_destination_and_preserves_ungranted_board(native):
    engine, user, *_ = native
    token = native_mcp_boundary.set({"read": frozenset({10}), "write": frozenset({10})})
    try:
        with engine.begin() as db:
            assert db.execute(update(Card).where(Card.id == 220).values(title="denied")).rowcount == 0
            assert db.execute(update(Card).where(Card.id == 210).values(title="allowed")).rowcount == 1
            with pytest.raises(NativeMcpDenied):
                db.execute(update(Card).where(Card.id == 210).values(project_id=20, project_column_id=120))
            with pytest.raises(NativeMcpDenied):
                db.execute(
                    insert(CardRelationship).values(
                        id=620,
                        card_id_parent=210,
                        card_id_child=220,
                        relationship_type_id=600,
                        created_at=SafeDateTime.now(),
                        updated_at=SafeDateTime.now(),
                    )
                )
    finally:
        native_mcp_boundary.reset(token)
    with Session(engine) as db:
        assert db.get(Card, 220).title == "Card 20"
        assert db.get(Card, 210).title == "allowed"


async def test_raw_wrapper_and_read_only_write_denial(native):
    engine, user, *_ = native
    connection = connect_native_client(user, "client")
    save_native_board_consent(user, connection.id, 10, ["read"], None)
    auth = {"transport": "oauth", "user_or_bot": user, "native_connection_id": connection.id}
    token = mcp_auth_context.set(auth)
    try:
        async with native_call_boundary("get_card_bundle", {"project_uid": native[3][0].get_uid()}):
            with Session(engine) as db:
                assert list(db.scalars(select(Card).where(Card.id == 220))) == []
        with pytest.raises(AuthorizationError):
            async with native_call_boundary("update_wiki", {"project_uid": native[3][0].get_uid()}):
                pytest.fail("read grant allowed write")
        with pytest.raises(AuthorizationError):
            async with native_call_boundary("get_card_bundle", {"project_uid": native[3][1].get_uid()}):
                pytest.fail("B allowed")
        with pytest.raises(AuthorizationError):
            async with native_call_boundary("get_shared_user_activities", {}):
                pytest.fail("history leak")
    finally:
        mcp_auth_context.reset(token)


@pytest.mark.parametrize("operation", ["update", "delete"])
@pytest.mark.parametrize("referenced_board", [10, 20])
async def test_mutation_predicate_cannot_probe_unconsented_board(native, operation, referenced_board):
    engine, user, _, boards = native
    connection = connect_native_client(user, "native-predicate-client")
    save_native_board_consent(user, connection.id, 10, ["read", "write"], None)
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": user, "native_connection_id": connection.id})
    try:
        async with native_call_boundary("change_card_comment", {"project_uid": boards[0].get_uid()}):
            # A mutation's result must not reveal whether a public wiki on an
            # unconsented board matches a supplied identifier or title.
            probe = select(ProjectWiki.id).where(
                ProjectWiki.id == referenced_board + 400,
                ProjectWiki.title == f"Public Wiki {referenced_board}",
            ).exists()
            table = CardComment.__table__
            statement = table.update().values(user_id=2) if operation == "update" else table.delete()
            with engine.begin() as db:
                result = db.execute(statement.where(table.c.id == 310, probe))
                assert result.rowcount == (1 if referenced_board == 10 else 0)
    finally:
        mcp_auth_context.reset(token)
    with Session(engine) as db:
        assert db.get(CardComment, 320).user_id == 1
        target = db.get(CardComment, 310)
        if referenced_board == 20:
            assert target.user_id == 1
        elif operation == "update":
            assert target.user_id == 2
        else:
            assert target is None


async def test_signed_downstream_identity_overrides_upstream_claims_after_full_validation(monkeypatch):
    from fastmcp.server.auth.auth import AccessToken
    from fastmcp.server.auth.oidc_proxy import OIDCProxy

    provider = object.__new__(OAuth.LangboardOIDCProxy)
    monkeypatch.setattr(
        OAuth.LangboardOIDCProxy,
        "jwt_issuer",
        property(
            lambda _: SimpleNamespace(
                verify_token=lambda token: {"scope": "mcp:access", "client_id": "verified-native-client"}
            )
        ),
    )
    upstream = AccessToken(
        token="upstream",
        client_id="upstream-app",
        scopes=["mcp:access", "extra"],
        claims={"iss": "https://id.example", "sub": "linked", "langboard_native_client_id": "attacker"},
    )
    validation = AsyncMock(return_value=upstream)
    monkeypatch.setattr(OIDCProxy, "load_access_token", validation)
    validated = await provider.load_access_token("signed-native-token")
    assert validated.client_id == "verified-native-client"
    assert validated.claims["langboard_native_client_id"] == "verified-native-client"
    assert validated.scopes == ["mcp:access"]
    assert upstream.client_id == "upstream-app" and upstream.claims["langboard_native_client_id"] == "attacker"
    validation.return_value = None
    assert await provider.load_access_token("invalid-upstream") is None
    monkeypatch.setattr(
        OAuth.LangboardOIDCProxy,
        "jwt_issuer",
        property(lambda _: SimpleNamespace(verify_token=lambda token: {"scope": "mcp:access"})),
    )
    validation.return_value = upstream
    assert await provider.load_access_token("missing-downstream-client") is None


def test_human_http_consent_routes_enforce_ownership_channel_and_cas(native, monkeypatch):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from langboard.routes.mcp import NativeMcpConsentApi  # noqa: F401
    from langboard_shared.core.routing import AppRouter
    from langboard_shared.core.security.CollaborationChannel import CollaborationChannel

    engine, user, other, boards = native
    connection = connect_native_client(user, "native-desktop")
    app = FastAPI()
    app.include_router(AppRouter.api)
    current = {"user": user, "channel": CollaborationChannel.HumanUI}

    @app.middleware("http")
    async def verified_session(request, call_next):
        request.scope["auth"] = current["user"]
        request.scope["collaboration_channel"] = current["channel"]
        return await call_next(request)

    path = f"/mcp/connections/{connection.get_uid()}/boards/{boards[0].get_uid()}"
    with TestClient(app) as client:
        listing = client.get("/mcp/connections")
        assert listing.status_code == 200
        assert listing.json()["connections"] == [{"uid": connection.get_uid(), "client_id": "native-desktop"}]
        assert listing.json()["server"] == {
            "name": "langboard",
            "enabled": False,
            "transport_url": None,
            "resource": None,
        }
        assert client.get(path).json()["revision"] is None
        saved = client.put(path, json={"scopes": ["read"], "expected_revision": None})
        assert saved.status_code == 200 and saved.json()["revision"] == 1
        assert saved.headers["cache-control"] == "no-store"
        assert client.put(path, json={"scopes": ["read", "write"], "expected_revision": None}).status_code == 409
        assert client.put(path, json={"scopes": ["read", "read"], "expected_revision": 1}).status_code == 400
        current["user"] = other
        assert client.get("/mcp/connections").json()["connections"] == []
        assert client.get(path).status_code == 403
        assert client.put(path, json={"scopes": [], "expected_revision": 1}).status_code == 403
        current["user"], current["channel"] = user, CollaborationChannel.Mcp
        assert client.get(path).status_code == 403
        assert client.put(path, json={"scopes": ["read", "write"], "expected_revision": 1}).status_code == 403
        assert client.get("/mcp/connections").status_code == 403
        current["channel"] = CollaborationChannel.HumanUI
        with engine.begin() as db:
            db.execute(ProjectAssignedUser.__table__.delete().where(ProjectAssignedUser.project_id == 10))
        retained = client.get(path)
        assert retained.status_code == 200
        assert retained.json()["scopes"] == ["read"] and retained.json()["available_scopes"] == []
        assert client.put(path, json={"scopes": ["read"], "expected_revision": 1}).status_code == 403
        revoked = client.put(path, json={"scopes": [], "expected_revision": 1})
        assert revoked.status_code == 200 and revoked.json()["revision"] == 2
        assert revoked.json()["scopes"] == []
        with engine.begin() as db:
            db.execute(update(User).where(User.id == user.id).values(activated_at=None))
        assert client.get(path).status_code == 403
        assert client.put(path, json={"scopes": [], "expected_revision": 2}).status_code == 403


async def test_fastmcp_direct_raw_and_public_resource_use_same_boundary(native, monkeypatch):
    from fastmcp import Client
    from fastmcp.exceptions import ToolError
    from langboard.mcp_integration.Providers import create_native_agent_provider
    from langboard.mcp_integration.Server import McpServer
    from langboard.mcp_integration.Tool import McpTool
    from langboard_shared.domain.services import DomainService

    engine, user, _, boards = native
    connection = connect_native_client(user, "native-client")
    save_native_board_consent(user, connection.id, 10, ["read"], None)

    from langboard_shared.core.types import SnowflakeID

    def get_card_bundle(project_uid: str, card_uid: str, service: DomainService) -> dict:
        with Session(engine) as db:
            card = db.scalar(select(Card).where(Card.id == SnowflakeID.from_short_code(card_uid)))
            if card is None:
                raise ValueError("Card unavailable")
            return {"card_uid": card_uid, "card": {"core": {"title": card.title}, "workflow": {}}}

    def read_wiki_content(project_uid: str, wiki_uid: str) -> dict:
        with Session(engine) as db:
            from langboard_shared.core.types import SnowflakeID

            wiki = db.scalar(select(ProjectWiki).where(ProjectWiki.id == SnowflakeID.from_short_code(wiki_uid)))
            if wiki is None:
                raise ValueError("Wiki unavailable")
            return {"title": wiki.title}

    def metadata(handler):
        return {
            "handler": handler,
            "description": "Fixture read",
            "accessible_type": "user",
            "exclude": ["service"] if handler is get_card_bundle else [],
        }

    registry = {"get_card_bundle": metadata(get_card_bundle), "read_wiki_content": metadata(read_wiki_content)}
    monkeypatch.setattr(McpTool, "get_tools", lambda: registry)
    monkeypatch.setattr(McpTool, "get_tool", lambda name: registry.get(name))
    from fastmcp import FastMCP

    server = FastMCP("Native grant regression")
    server.add_provider(create_native_agent_provider(McpServer._wrap_tool))
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": user, "native_connection_id": connection.id})
    try:
        async with Client(server) as client:
            assert "Card 10" in str(
                await client.call_tool(
                    "get_card_bundle", {"project_uid": boards[0].get_uid(), "card_uid": SnowflakeID(210).to_short_code()}
                )
            )
            # Supplying A's project does not authorize an indirect B card/wiki.
            with pytest.raises(ToolError):
                await client.call_tool(
                    "get_card_bundle", {"project_uid": boards[0].get_uid(), "card_uid": SnowflakeID(220).to_short_code()}
                )
            with pytest.raises(ToolError):
                await client.call_tool(
                    "call_raw_tool",
                    {
                        "name": "get_card_bundle",
                        "arguments": {"project_uid": boards[0].get_uid(), "card_uid": SnowflakeID(220).to_short_code()},
                    },
                )
            with pytest.raises(ToolError):
                await client.call_tool(
                    "call_raw_tool",
                    {
                        "name": "read_wiki_content",
                        "arguments": {"project_uid": boards[0].get_uid(), "wiki_uid": SnowflakeID(420).to_short_code()},
                    },
                )
    finally:
        mcp_auth_context.reset(token)


@pytest.mark.parametrize("assignment", ["bound", "ordered"])
@pytest.mark.parametrize("destination", [10, 20])
@pytest.mark.parametrize("dispatch", ["direct", "raw"])
async def test_native_mutation_authorizes_effective_fk_assignments(native, monkeypatch, assignment, destination, dispatch):
    from fastmcp import Client, FastMCP
    from fastmcp.exceptions import ToolError
    from langboard.mcp_integration.Providers import create_native_agent_provider
    from langboard.mcp_integration.Server import McpServer
    from langboard.mcp_integration.Tool import McpTool

    engine, user, _, boards = native
    connection = connect_native_client(user, "native-mutation-binding")
    save_native_board_consent(user, connection.id, 10, ["read", "write"], None)

    def update_card(project_uid: str, destination_id: int) -> dict:
        statement = Card.__table__.update().where(Card.id == 210)
        if assignment == "bound":
            # Execution parameters override the bind's otherwise allowed default.
            statement = statement.values(
                project_id=bindparam("destination_board", 10),
                project_column_id=bindparam("destination_column", 110),
            )
            parameters = {"destination_board": destination_id, "destination_column": destination_id + 100}
        else:
            statement = statement.ordered_values(
                ("project_id", destination_id), ("project_column_id", destination_id + 100)
            )
            parameters = {}
        with engine.begin() as db:
            return {"changed": db.execute(statement, parameters).rowcount}

    metadata = {"handler": update_card, "description": "Fixture mutation", "accessible_type": "user", "exclude": []}
    monkeypatch.setattr(McpTool, "get_tools", lambda: {"update_card": metadata})
    monkeypatch.setattr(McpTool, "get_tool", lambda name: metadata if name == "update_card" else None)
    server = FastMCP("Native mutation binding regression")
    server.add_provider(create_native_agent_provider(McpServer._wrap_tool))
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": user, "native_connection_id": connection.id})
    try:
        arguments = {"project_uid": boards[0].get_uid(), "destination_id": destination}
        name = "update_card"
        if dispatch == "raw":
            name, arguments = "call_raw_tool", {"name": name, "arguments": arguments}
        async with Client(server) as client:
            if destination == 20:
                with pytest.raises(ToolError):
                    await client.call_tool(name, arguments)
            else:
                assert "1" in str(await client.call_tool(name, arguments))
    finally:
        mcp_auth_context.reset(token)
    with Session(engine) as db:
        assert db.get(Card, 210).project_id == 10
        assert db.get(Card, 210).project_column_id == 110
    # Ordinary internal database operations retain SQLAlchemy's native behavior.
    assert update_card(boards[0].get_uid(), 20) == {"changed": 1}
    with Session(engine) as db:
        assert db.get(Card, 210).project_id == 20


async def test_verified_internal_native_call_retains_existing_board_authority(native, monkeypatch):
    from langboard_shared.domain.models.UserIdentityLink import IdentityProvider

    engine, user, _, boards = native
    monkeypatch.setattr(type(Env), "CARD_INTERNAL_ACCESS_MODE", property(lambda _: "oidc_issuers"))
    monkeypatch.setattr(type(Env), "CARD_INTERNAL_OIDC_ISSUERS", property(lambda _: ["https://employee.example.invalid"]))
    with Session(engine) as db:
        db.add(UserIdentityLink(
            user_id=user.id, provider=IdentityProvider.Oidc, external_id="verified-employee",
            issuer="https://employee.example.invalid",
        ))
        db.commit()
    assert positively_internal(user) is True
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": user})
    try:
        async with native_call_boundary("update_card", {"project_uid": boards[1].get_uid()}):
            assert native_mcp_boundary.get() is None
            with engine.begin() as db:
                assert db.execute(update(Card).where(Card.id == 220).values(title="Internal edit")).rowcount == 1
    finally:
        mcp_auth_context.reset(token)
    assert list_native_connections(user) == []
    with Session(engine) as db:
        assert db.get(Card, 220).title == "Internal edit"


def test_writer_reservation_preserves_board_scope_and_denies_other_expressions(native):
    engine, *_ = native
    token = native_mcp_boundary.set({"read": frozenset({10}), "write": frozenset({10})})
    try:
        with engine.begin() as db:
            assert db.execute(
                update(Project).values(owner_id=Project.owner_id, updated_at=Project.updated_at)
            ).rowcount == 1
            assert db.execute(update(Project).where(Project.id == 20).values(owner_id=Project.owner_id)).rowcount == 0
            assert db.execute(update(Card).values(order=Card.order - 1)).rowcount == 1
            for values in (
                {"project_id": Card.project_column_id},
                {"project_id": Card.project_id + 10},
                {"project_id": bindparam("deferred_board", callable_=lambda: 20)},
                {"title": func.upper(Card.title)},
                {"order": Card.order - 2},
                {"order": Card.project_column_id - 1},
            ):
                with pytest.raises(NativeMcpDenied):
                    db.execute(update(Card).where(Card.id == 210).values(**values))
        native_mcp_boundary.set({"read": frozenset({10}), "write": frozenset()})
        with engine.begin() as db, pytest.raises(NativeMcpDenied):
            db.execute(update(Project).where(Project.id == 10).values(owner_id=Project.owner_id))
    finally:
        native_mcp_boundary.reset(token)
    with Session(engine) as db:
        assert db.get(Card, 210).order == -1
        assert db.get(Card, 220).order == 0


def test_keyword_counter_increment_preserves_board_scope(native):
    engine, *_ = native
    DocumentKeywordIndex.__table__.create(engine)
    with Session(engine) as db:
        for identifier, board_id, card_id in ((710, 10, 210), (720, 20, 220)):
            db.add(DocumentKeywordIndex(
                id=identifier, attachment_id=identifier, project_id=board_id, card_id=card_id,
                destination_fingerprint="fixture", destination={}, source_generation="fixture",
            ))
        db.commit()
    token = native_mcp_boundary.set({"read": frozenset({10}), "write": frozenset({10})})
    try:
        with engine.begin() as db:
            assert db.execute(update(DocumentKeywordIndex).values(version=DocumentKeywordIndex.version + 1)).rowcount == 1
            for expression in (DocumentKeywordIndex.version + 2, DocumentKeywordIndex.card_id + 1):
                with pytest.raises(NativeMcpDenied):
                    db.execute(update(DocumentKeywordIndex).values(version=expression))
            with pytest.raises(NativeMcpDenied):
                db.execute(update(DocumentKeywordIndex).values(project_id=DocumentKeywordIndex.project_id + 1))
    finally:
        native_mcp_boundary.reset(token)
    with Session(engine) as db:
        assert db.get(DocumentKeywordIndex, 710).version == 2
        assert db.get(DocumentKeywordIndex, 720).version == 1


def test_boundary_denies_multirow_select_and_missing_insert_scope(native):
    engine, *_ = native
    token = native_mcp_boundary.set({"read": frozenset({10}), "write": frozenset({10})})
    try:
        with engine.begin() as db:
            with pytest.raises(NativeMcpDenied):
                db.execute(insert(Card).values([{"id": 700, "project_id": 20}, {"id": 701, "project_id": 10}]))
            with pytest.raises(NativeMcpDenied):
                db.execute(insert(CardComment).from_select(["id", "card_id"], select(Card.id, Card.id)))
            with pytest.raises(NativeMcpDenied):
                db.execute(insert(CardComment).values(id=710))
            with pytest.raises(NativeMcpDenied):
                db.execute(update(User).where(User.id == 1).values(is_admin=True))
    finally:
        native_mcp_boundary.reset(token)


async def test_primary_statement_boundary_rereads_midcall_revoke_and_does_not_expand(native):
    engine, user, _, boards = native
    connection = connect_native_client(user, "native-client")
    save_native_board_consent(user, connection.id, 10, ["read", "write"], None)
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": user, "native_connection_id": connection.id})
    try:
        async with native_call_boundary("update_card", {"project_uid": boards[0].get_uid()}):
            with Session(engine) as db:
                assert db.scalar(select(Card.id).where(Card.id == 210)) == 210
            # Simulate a human changing policy while the same native call runs.
            bypass = native_mcp_boundary.set(None)
            try:
                save_native_board_consent(user, connection.id, 10, [], 1)
                save_native_board_consent(user, connection.id, 20, ["read", "write"], None)
            finally:
                native_mcp_boundary.reset(bypass)
            with Session(engine) as db:
                assert list(db.scalars(select(Card))) == []
                with pytest.raises(NativeMcpDenied):
                    db.execute(update(Card).where(Card.id == 210).values(title="revoked"))
    finally:
        mcp_auth_context.reset(token)


def test_every_exposed_tool_has_reviewed_external_policy():
    import ast
    from pathlib import Path
    from langboard.mcp_integration.NativeConsent import EXTERNAL_SUPPORTED_TOOLS, EXTERNAL_UNSUPPORTED_TOOLS

    names = set()
    for path in (Path(__file__).parents[2] / "langboard" / "mcp_tools").glob("*.py"):
        for function in ast.parse(path.read_text()).body:
            if isinstance(function, (ast.FunctionDef, ast.AsyncFunctionDef)) and any(
                isinstance(decorator, ast.Call) and ast.unparse(decorator.func) == "McpTool.add"
                for decorator in function.decorator_list
            ):
                names.add(function.name)
    assert names
    assert not names - EXTERNAL_SUPPORTED_TOOLS - EXTERNAL_UNSUPPORTED_TOOLS
    assert not EXTERNAL_SUPPORTED_TOOLS.intersection(EXTERNAL_UNSUPPORTED_TOOLS)


async def test_actual_wiki_create_handler_persists_with_defaults_and_denies_read_only(native, monkeypatch):
    from langboard.mcp_integration.Server import McpServer
    from langboard.mcp_tools.WikiMcp import create_project_wiki
    from langboard_shared.publishers import ProjectWikiPublisher
    from langboard_shared.tasks.activities import ProjectWikiActivityTask
    from langboard_shared.tasks.bots import ProjectWikiBotTask

    engine, user, _, boards = native
    effects = []
    monkeypatch.setattr(ProjectWikiPublisher, "created", lambda *args: effects.append("publish"))
    monkeypatch.setattr(ProjectWikiActivityTask, "project_wiki_created", lambda *args: effects.append("activity"))
    monkeypatch.setattr(ProjectWikiBotTask, "project_wiki_created", lambda *args: effects.append("bot-event"))
    connection = connect_native_client(user, "native-editor")
    save_native_board_consent(user, connection.id, 10, ["read", "write"], None)
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": user, "native_connection_id": connection.id})
    try:
        wrapped = McpServer._wrap_tool("create_project_wiki", create_project_wiki)
        result = await wrapped(
            project_uid=boards[0].get_uid(), title="Native wiki", content="# Created with human consent"
        )
        assert result["title"] == "Native wiki"
        assert effects == ["publish", "activity", "bot-event"]
        with Session(engine) as db:
            wiki = db.scalar(select(ProjectWiki).where(ProjectWiki.title == "Native wiki"))
            assert wiki.project_id == 10 and wiki.content.content == "# Created with human consent"
        save_native_board_consent(user, connection.id, 10, ["read"], 1)
        with pytest.raises(AuthorizationError):
            await wrapped(project_uid=boards[0].get_uid(), title="Denied", content="No write grant")
        with Session(engine) as db:
            assert db.scalar(select(func.count()).select_from(ProjectWiki).where(ProjectWiki.title == "Denied")) == 0
    finally:
        mcp_auth_context.reset(token)


# A 2x2 picture as an encoder writes it; the upload and image tools treat it as a JPEG.
_FIRST_CARD_JPEG = base64.b64decode(
    "/9j/4AAQSkZJRgABAQAASABIAAD/4QBMRXhpZgAATU0AKgAAAAgAAYdpAAQAAAABAAAAGgAAAAAAA6ABAAMAAAABAAEAAKACAAQAAAABAAAAAqAD"
    "AAQAAAABAAAAAgAAAAD/7QA4UGhvdG9zaG9wIDMuMAA4QklNBAQAAAAAAAA4QklNBCUAAAAAABDUHYzZjwCyBOmACZjs+EJ+/8AAEQgAAgACAwEi"
    "AAIRAQMRAf/EAB8AAAEFAQEBAQEBAAAAAAAAAAABAgMEBQYHCAkKC//EALUQAAIBAwMCBAMFBQQEAAABfQECAwAEEQUSITFBBhNRYQcicRQygZGh"
    "CCNCscEVUtHwJDNicoIJChYXGBkaJSYnKCkqNDU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6g4SFhoeIiYqSk5SVlpeYmZqi"
    "o6Slpqeoqaqys7S1tre4ubrCw8TFxsfIycrS09TV1tfY2drh4uPk5ebn6Onq8fLz9PX29/j5+v/EAB8BAAMBAQEBAQEBAQEAAAAAAAABAgMEBQYH"
    "CAkKC//EALURAAIBAgQEAwQHBQQEAAECdwABAgMRBAUhMQYSQVEHYXETIjKBCBRCkaGxwQkjM1LwFWJy0QoWJDThJfEXGBkaJicoKSo1Njc4OTpD"
    "REVGR0hJSlNUVVZXWFlaY2RlZmdoaWpzdHV2d3h5eoKDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ"
    "2uLj5OXm5+jp6vLz9PX29/j5+v/bAEMAAQEBAQEBAgEBAgMCAgIDBAMDAwMEBQQEBAQEBQYFBQUFBQUGBgYGBgYGBgcHBwcHBwgICAgICQkJCQkJ"
    "CQkJCf/bAEMBAQEBAgICBAICBAkGBQYJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCQkJCf/dAAQAAf/aAAwD"
    "AQACEQMRAD8A+R6KKK/2oP8AI8//2Q=="
)


@pytest.fixture
def first_card_database(monkeypatch, tmp_path):
    """One PostgreSQL database migrated to head, local object storage and nobody in an employee group.

    Six tables exist only in migrations, so models alone cannot build what production runs. A schema
    beside another would answer to that schema's `alembic_version` and run nothing, so the schema is
    a database of its own.
    """
    from pathlib import Path
    from alembic import command
    from alembic.config import Config
    from langboard_shared.core.caching import Cache
    from langboard_shared.core.caching.InMemoryCache import InMemoryCache
    from langboard_shared.core.storage import Storage
    from langboard_shared.core.storage.LocalStorage import LocalStorage

    url = os.environ.get("LANGBOARD_FILE_TEST_DATABASE_URL")
    if not url:
        pytest.skip("Set LANGBOARD_FILE_TEST_DATABASE_URL to a disposable PostgreSQL database")
    url = make_url(url)
    name = "first_card_" + uuid4().hex[:12]
    admin = create_engine(url, isolation_level="AUTOCOMMIT")
    try:
        with admin.connect() as db:
            db.execute(text(f'CREATE DATABASE "{name}"'))
    except ProgrammingError as error:
        admin.dispose()
        if getattr(error.orig, "sqlstate", None) == "42501":
            pytest.skip("Creating a database requires CREATEDB on the test server")
        raise
    engine = create_engine(url.set(database=name))
    migrations = Config()
    migrations.set_main_option("script_location", str(Path(__file__).resolve().parents[2] / "langboard/migrations"))
    try:
        with engine.connect() as db:
            migrations.attributes["connection"] = db
            command.upgrade(migrations, "head")
        monkeypatch.setattr(DbEngine, "get_main_engine", lambda: engine)
        monkeypatch.setattr(DbEngine, "get_readonly_engine", lambda: engine)
        monkeypatch.setattr(type(Env), "CACHE_DIR", property(lambda _: tmp_path / "cache"))
        monkeypatch.setattr(Cache, "_cache", InMemoryCache())
        monkeypatch.setattr(type(Env), "CARD_INTERNAL_ACCESS_MODE", property(lambda _: "project_members"))
        monkeypatch.setattr(type(Env), "MCP_EMPLOYEE_GROUP_IDS", property(lambda _: []))
        monkeypatch.setattr(type(Env), "LOCAL_STORAGE_DIR", property(lambda _: tmp_path / "objects"))
        monkeypatch.setattr(Storage, "_storages", {"local": LocalStorage()})
        yield engine
    finally:
        engine.dispose()
        with admin.connect() as db:
            db.execute(text(f'DROP DATABASE IF EXISTS "{name}" WITH (FORCE)'))
        admin.dispose()


async def test_postgresql_external_member_finishes_a_first_card_through_every_real_tool(first_card_database):
    """Each real tool an outside member uses for a first card stays inside board consent.

    Creation, storage, revision-bound body edits, public metadata, image readback and archival each
    run side effects of their own; one unattributed statement anywhere refuses its step.
    """
    from langboard.mcp_integration.Server import McpServer
    from langboard.mcp_tools import CardActionsMcp, CardImagesMcp, CardMcp
    from langboard_shared.core.db import DbSession
    from langboard_shared.domain.models import CardAttachment

    async def invoke(name, handler, **arguments):
        return await McpServer._wrap_tool(name, handler)(**arguments)

    engine = first_card_database
    with DbSession.use(readonly=False) as db:
        owner = User(
            firstname="Board",
            lastname="Owner",
            email="first-card-owner@example.invalid",
            password="test",
            activated_at=SafeDateTime.now(),
            is_admin=True,
        )
        member = User(
            firstname="Outside",
            lastname="Member",
            email="first-card-member@example.invalid",
            password="test",
            activated_at=SafeDateTime.now(),
        )
        db.insert(owner)
        db.insert(member)
        board = Project(title="First card board", owner_id=owner.id)
        db.insert(board)
        column = ProjectColumn(project_id=board.id, name="Inbox", order=0)
        db.insert(column)
    board_uid, column_uid = board.get_uid(), column.get_uid()
    with DbSession.use(readonly=False) as db:
        db.insert(ProjectAssignedUser(project_id=board.id, user_id=member.id))
        db.insert(ProjectRole(project_id=board.id, user_id=member.id, actions=["read", "card_write"]))
    connection = connect_native_client(member, "native-first-card")
    save_native_board_consent(member, connection.id, board.id, ["read", "write"], None)
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": member, "native_connection_id": connection.id})
    upload = dict(
        project_uid=board_uid,
        card_uid=None,
        filename="tweezer-1-01.jpg",
        file_data_base64=base64.b64encode(_FIRST_CARD_JPEG).decode("ascii"),
        request_uid=str(uuid4()),
    )
    try:
        request = dict(
            project_uid=board_uid,
            column_uid=column_uid,
            title="First card",
            description="Body before files",
            request_uuid=str(uuid4()),
        )
        card = await invoke("create_card", CardMcp.create_card, **request)
        assert card["description"]["content"] == "Body before files"
        assert await invoke("create_card", CardMcp.create_card, **request) == {
            "uid": card["uid"],
            "project_uid": board_uid,
            "replayed": True,
        }
        upload["card_uid"] = card["uid"]
        # Consent to change the board does not lend the board's own card-update permission.
        with pytest.raises(AuthorizationError, match="Insufficient permissions"):
            await invoke("upload_card_attachment", CardMcp.upload_card_attachment, **upload)
    finally:
        mcp_auth_context.reset(token)
    with Session(engine) as db:
        db.execute(
            update(ProjectRole)
            .where(ProjectRole.project_id == board.id)
            .values(actions=["read", "card_write", "card_update"])
        )
        db.commit()
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": member, "native_connection_id": connection.id})
    try:
        uploaded = await invoke("upload_card_attachment", CardMcp.upload_card_attachment, **upload)
        assert uploaded["card_uid"] == card["uid"] and uploaded["is_image"] and uploaded["inline_url"]
        bundle = await invoke(
            "get_card_bundle",
            CardMcp.get_card_bundle,
            project_uid=board_uid,
            card_uid=card["uid"],
            include=["description", "attachments"],
        )
        revision = bundle.card.core["description"]["revision"]
        assert [item["uid"] for item in bundle.card.attachments.items] == [uploaded["uid"]]
        body = "Body after files\n\n![crop](" + uploaded["inline_url"] + ")"
        replaced = await invoke(
            "update_card",
            CardActionsMcp.update_card,
            project_uid=board_uid,
            card_uid=card["uid"],
            change=CardActionsMcp.ReplaceCardDescription(
                action="description_replace", description=body, expected_revision=revision
            ),
        )
        assert replaced["changed"] is True and replaced["description_chars"] == len(body)
        assert replaced["description_revision"] != revision
        entry = dict(project_uid=board_uid, card_uid=card["uid"], key="tweezer.source", value="tweezer-chrome/0.5.1")
        saved = {"key": "tweezer.source", "value": "tweezer-chrome/0.5.1", "total_chars": 20, "truncated": False}
        assert await invoke("save_public_card_metadata", CardMcp.save_public_card_metadata, **entry) == saved
        assert await invoke("save_public_card_metadata", CardMcp.save_public_card_metadata, **entry) == saved
        public = await invoke(
            "get_public_card_metadata", CardMcp.get_public_card_metadata, project_uid=board_uid, card_uid=card["uid"]
        )
        assert [(item["key"], item["value"]) for item in public.items] == [("tweezer.source", "tweezer-chrome/0.5.1")]
        images = await invoke(
            "read_card_images",
            CardImagesMcp.read_card_images,
            project_uid=board_uid,
            card_uid=card["uid"],
            include_attachment_uids=[uploaded["uid"]],
        )
        report = images.structured_content
        # A host without an image decoder reports the picture instead of returning it.
        pictures = [item["attachment_uid"] for item in report["included"]]
        reasons = [item["reason"] for item in report["omitted"]]
        assert pictures == [uploaded["uid"]] or (not pictures and reasons == ["unsupported_type"])
        assert await invoke("archive_card", CardMcp.archive_card, project_uid=board_uid, card_uid=card["uid"]) == {
            "message": "Archived"
        }
    finally:
        mcp_auth_context.reset(token)
    with Session(engine) as db:
        stored = db.scalar(select(Card).where(Card.project_id == board.id))
        assert stored.archived_at is not None and stored.description.content == body
        assert db.scalar(select(func.count()).select_from(Card).where(Card.project_id == board.id)) == 1
        assert (
            db.scalar(select(func.count()).select_from(CardAttachment).where(CardAttachment.card_id == stored.id)) == 1
        )

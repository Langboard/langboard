"""Creation result contracts preserve native state and explicit destinations."""

from types import SimpleNamespace
from uuid import uuid4
import pytest
from fastmcp import Client, FastMCP
from langboard.card_workspace.application.projections import public_card_summary
from langboard.mcp_integration.CreationOutputs import CREATION_OUTPUTS
from langboard.mcp_integration.Providers import create_native_tool
from langboard.mcp_integration.Receipts import MutationReceiptMiddleware
from langboard.mcp_integration.Server import McpServer
from langboard.mcp_integration.Tool import McpTool
from langboard.mcp_tools import CardMcp
from langboard.middlewares.McpAuthMiddleware import mcp_auth_context
from langboard_shared.core.db import EditorContentModel
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.domain.models import Card, User
from langboard_shared.domain.services.factory.CardService import CardService
from pydantic import TypeAdapter


def native_card(empty=False, visibility="INTERNAL"):
    card = Card(
        id=123,
        project_id=456,
        project_column_id=789,
        title="한글",
        description=EditorContentModel(content="" if empty else "Body"),
        last_change_seq=7,
        visibility=visibility,
    )
    creator = CardService._card_creator_projection(
        object(),
        card,
        User(id=222, email="fixture@example.invalid", password="fixture", firstname="User", lastname="Name"),
    )
    return card, card.board_api_response(0, ["assignee"], [], [], creator=creator, is_check_card=empty)


@pytest.mark.parametrize("modern", [False, True])
async def test_creation_retry_schema_and_flat_replay(monkeypatch, modern):
    seen = []
    monkeypatch.setattr(McpServer, "_validate_auth", lambda *args: True)
    monkeypatch.setattr(McpServer, "_validate_role", lambda *args, **kwargs: True)

    def replay(service, actor, project, key, intent, create):
        seen.append((key, intent))
        return {"uid": "existing", "project_uid": project, "replayed": True}

    monkeypatch.setattr(CardMcp, "create_once", replay)
    name = "create_card"
    server = FastMCP("Creation", strict_input_validation=True)
    if modern:
        server.add_middleware(MutationReceiptMiddleware())
    server.add_tool(create_native_tool(name, McpTool.get_tool(name), McpServer._wrap_tool, modern_annotations=modern))
    token = mcp_auth_context.set(
        {"user_or_bot": User(id=1, firstname="QA", lastname="User", email="qa@example.invalid", password="fixture")}
    )
    key = str(uuid4())
    try:
        async with Client(server) as client:
            tool = (await client.list_tools())[0]
            properties = tool.input_schema["properties"]
            assert ("request_uuid" in properties) is modern
            result = await client.call_tool(
                name,
                {
                    "project_uid": "board",
                    "column_uid": "leftmost",
                    "title": "QA",
                    "description": None,
                    "assign_user_uids": None,
                    "request_uuid": key,
                },
                raise_on_error=False,
            )
            if modern:
                assert not result.is_error
                assert result.structured_content == {"uid": "existing", "project_uid": "board", "replayed": True}
                receipt = result.meta["mutation_receipt"]
                assert receipt["request_id"] == key.replace("-", "")
                assert receipt["outcome"] == "applied"
                assert (receipt["project_uid"], receipt["card_uid"]) == ("board", "existing")
                assert seen == [(key, ["leftmost", "QA", None, None, "P2"])]
            else:
                assert result.is_error
                assert seen == []
    finally:
        mcp_auth_context.reset(token)


def _compact_json(value):
    dumped = TypeAdapter(dict).dump_python(value, mode="json")

    def strip(obj):
        if isinstance(obj, dict):
            return {k: strip(v) for k, v in obj.items() if v is not None and v != {}}
        if isinstance(obj, list):
            return [strip(item) for item in obj]
        return obj

    return strip(dumped)


@pytest.mark.parametrize("empty", [False, True])
@pytest.mark.parametrize("visibility", ["INTERNAL", "SHARED", "PRIVATE"])
def test_real_card_result_keeps_creator_body_and_completion_flags(empty, visibility):
    _, expected = native_card(empty, visibility)
    actual = CREATION_OUTPUTS["create_card"].model_validate(expected).model_dump(mode="json")
    assert actual == _compact_json(expected)
    assert actual["creator"]["type"] == "user"
    assert actual["is_check_card"] is empty
    assert actual["last_change_seq"] == 7
    assert actual["visibility"] == visibility


@pytest.mark.parametrize("visibility", ["INTERNAL", "SHARED", "PRIVATE"])
def test_actual_cardification_handler_keeps_public_summary_and_source(monkeypatch, visibility):
    card, full = native_card(visibility=visibility)
    project = SimpleNamespace(id=456)
    item = SimpleNamespace(checklist_id=1, cardified_id=None)
    writes = []
    service = SimpleNamespace(
        checkitem=SimpleNamespace(
            get_by_id_like=lambda _: item,
            cardify=lambda *args: writes.append(args) or setattr(item, "cardified_id", card.id) or True,
        ),
        checklist=SimpleNamespace(get_by_id_like=lambda _: SimpleNamespace(card_id=card.id)),
        project_column=SimpleNamespace(
            get_by_id_like=lambda _: SimpleNamespace(project_id=project.id, is_archive=False)
        ),
        card=SimpleNamespace(get_by_id_like=lambda _: card),
    )
    monkeypatch.setattr(CardMcp, "_require_task_card", lambda *args: (project, card))
    expected = CardMcp.cardify_card_checkitem("board", "card", "item", "column", object(), service)
    actual = CREATION_OUTPUTS["cardify_card_checkitem"].model_validate(expected).model_dump(mode="json")
    assert actual == _compact_json(expected)
    assert actual["source_checkitem_uid"] == "item"
    assert actual["card"]["visibility"] == visibility
    assert "description" not in actual["card"]
    assert "project_column_uid" in actual["card"]
    assert len(writes) == 1
    assert CREATION_OUTPUTS["cardify_card_checkitem"].model_validate(
        {"card": public_card_summary(full), "source_checkitem_uid": "item"}
    )


@pytest.mark.parametrize("profile", ["agent", "raw", "compatibility"])
@pytest.mark.parametrize("case", ["valid", "malformed_result", "invalid_title"])
async def test_creation_native_handler_and_receipt(monkeypatch, profile, case):
    name = "create_card"
    card, native = native_card()
    effects = []

    def create(*args, channel, next_action=None):
        effects.append(args)
        assert args[2] == "left" and args[5] == ["assignee"]
        assert channel is CollaborationChannel.Mcp
        assert next_action is None
        if case == "malformed_result":
            native["title"] = 1
        return card, native

    service = SimpleNamespace(
        project=SimpleNamespace(
            get_by_id_like=lambda _: object(), get_api_assigned_user_list=lambda *args, **kwargs: [{"uid": "assignee"}]
        ),
        project_column=SimpleNamespace(
            get_api_list_by_project=lambda _: [
                {"uid": "archive", "name": "Archive", "order": 0, "is_archive": True},
                {"uid": "right", "name": "Right", "order": 2, "is_archive": False},
                {"uid": "left", "name": "Left", "order": 1, "is_archive": False},
            ]
        ),
        card=SimpleNamespace(create=create, default_creation_visibility=lambda *_: "INTERNAL"),
    )

    def handler(title: str) -> dict:
        return CardMcp.create_card("board", "leftmost", title, "Body", ["assignee"], object(), service)

    metadata = {"handler": handler, "description": "Create", "exclude": [], "accessible_type": "all"}
    monkeypatch.setattr(McpTool, "get_tools", lambda: {name: metadata})
    monkeypatch.setattr(McpTool, "get_tool", lambda key: metadata if key == name else None)
    monkeypatch.setattr(McpServer, "_validate_auth", lambda *args: True)
    monkeypatch.setattr(McpServer, "_validate_role", lambda *args, **kwargs: True)
    _, server = McpServer.get_http_app(profile)
    token = mcp_auth_context.set(
        {"user_or_bot": object(), "tool_group": SimpleNamespace(activated_at=object(), tools=[name])}
    )
    try:
        async with Client(server) as client:
            if profile == "raw":
                search = await client.call_tool("search_raw_tools", {"pattern": "^" + name + r"\b"})
                assert not search.content
            arguments = {"title": " " if case == "invalid_title" else "Card"}
            result = await client.call_tool(
                "call_raw_tool" if profile == "raw" else name,
                {"name": name, "arguments": arguments} if profile == "raw" else arguments,
                raise_on_error=False,
            )
            if profile == "raw":
                assert result.is_error
                assert effects == []
                return
            if case == "invalid_title":
                assert result.is_error
                assert effects == []
                if profile != "compatibility":
                    receipt = result.meta["mutation_receipt"]
                    assert receipt["request_id"]
                    assert receipt["outcome"] == "not_applied"
                    assert receipt["retryable"] is False
                    assert receipt["next_action"] == "read_and_review"
                return
            assert len(effects) == 1
            if case == "malformed_result" and profile != "compatibility":
                assert result.is_error
                assert result.meta["mutation_receipt"]["outcome"] == "unknown"
                assert result.meta["mutation_receipt"]["retryable"] is False
            else:
                assert not result.is_error
                expected = native
                expected_payload = (
                    TypeAdapter(dict).dump_python(expected, mode="json")
                    if profile == "compatibility"
                    else _compact_json(expected)
                )
                assert result.structured_content == expected_payload
    finally:
        mcp_auth_context.reset(token)

"""Unit tests for LangboardQL parser, cost guardrails, MCP wiring, and visibility isolation."""

from __future__ import annotations
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock
import pytest
from langboard.mcp_integration.Annotations import READ_ONLY_TOOLS, tool_annotations
from langboard.mcp_integration.Providers import AGENT_CORE_TOOLS, CUSTOMER_AGENT_TOOLS, OAUTH_DISCOVERY_TOOLS
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.core.types import SnowflakeID
from langboard_shared.domain.services.CardVisibilityPolicy import (
    CardVisibilityContext,
    reset_customer_only_audience,
    set_customer_only_audience,
)
from langboard_shared.domain.services.LangboardQL import (
    LangboardQLError,
    _load_relationships_batch,
    _validate_and_score_query,
    parse_langboardql,
)


def test_parser_accepts_variables_aliases_and_nested_relationships():
    query = """
    query BlockedWork($boardUid: ID!, $limit: Int = 10) {
      blocked: cards(boardUid: $boardUid, filter: { blockerState: BLOCKED }, first: $limit) {
        pageInfo { totalCount hasNextPage endCursor }
        nodes {
          uid
          title
          workState { workflowStage blockerState directBlockerUids }
          relationships(types: ["blocks"], direction: INCOMING, depth: 2) {
            hop
            semantic
            card { uid title }
          }
        }
      }
    }
    """
    parsed = parse_langboardql(query)
    assert parsed.operation_name == "BlockedWork"
    assert parsed.variable_defaults == {"limit": 10}
    assert parsed.selections[0].alias == "blocked"
    assert parsed.selections[0].name == "cards"
    score = _validate_and_score_query(parsed, {"boardUid": "2RRwwB5JNm0"})
    assert 0 < score <= 200


@pytest.mark.parametrize(
    ("query", "expected_code"),
    [
        ('mutation { cards(boardUid: "abc") { nodes { uid } } }', "READ_ONLY"),
        ('subscription { cards(boardUid: "abc") { nodes { uid } } }', "READ_ONLY"),
        ('{ cards(boardUid: "abc") { ...CardFields } }', "UNSUPPORTED_SYNTAX"),
        ('{ unknownRoot(boardUid: "abc") { uid } }', "UNKNOWN_FIELD"),
        ('{ cards(boardUid: "abc", first: 99) { nodes { uid } } }', "LIMIT_EXCEEDED"),
        (
            '{ cards(boardUid: "abc", first: 5) { nodes { uid relationships(depth: 3) { hop } } } }',
            "LIMIT_EXCEEDED",
        ),
        (
            '{ cards(boardUid: "abc", first: 5) { nodes { uid secretField } } }',
            "UNKNOWN_FIELD",
        ),
        (
            '{ cards(boardUid: "abc", first: 5) { nodes { relationships(direction: SIDEWAYS) { hop } } } }',
            "INVALID_ARGUMENT",
        ),
    ],
)
def test_parser_and_validator_reject_unsafe_or_invalid_queries(query: str, expected_code: str):
    with pytest.raises(LangboardQLError) as exc_info:
        parsed = parse_langboardql(query)
        _validate_and_score_query(parsed, {})
    assert exc_info.value.code == expected_code


def test_complexity_guard_blocks_heavy_fanout_query():
    query = """
    {
      a: cards(boardUid: "abc", first: 25) {
        nodes {
          uid title priority visibility deadlineAt createdAt updatedAt
          column { uid name workflowStage order isArchive }
          assignees { uid name }
          labels { uid name color }
          checklistProgress { total completed started paused }
          workState { workflowStage completed blockerState directBlockerUids verificationState executionState materialKind lifecycle reasonCodes }
          relationships(depth: 2) {
            hop direction semantic relationName affectsReadiness viaCardUid
            card { uid title priority column { uid name } assignees { uid name } workState { workflowStage blockerState } }
          }
        }
      }
    }
    """
    parsed = parse_langboardql(query)
    with pytest.raises(LangboardQLError) as exc_info:
        _validate_and_score_query(parsed, {})
    assert exc_info.value.code == "COMPLEXITY_EXCEEDED"


def test_mcp_tool_wiring_and_read_only_annotations():
    assert "query_langboard" in AGENT_CORE_TOOLS
    assert "query_langboard" in OAUTH_DISCOVERY_TOOLS
    assert "query_langboard" in CUSTOMER_AGENT_TOOLS
    assert "query_langboard" in READ_ONLY_TOOLS

    ann = tool_annotations("query_langboard")
    assert ann.read_only_hint is True
    assert ann.destructive_hint is False
    assert ann.idempotent_hint is True


def test_skill_reference_exists_and_is_universal():
    ref_path = (
        Path(__file__).resolve().parents[2]
        / "langboard"
        / "mcp_integration"
        / "skills"
        / "langboard"
        / "references"
        / "langboardql.md"
    )
    assert ref_path.is_file()
    content = ref_path.read_text(encoding="utf-8")
    assert "query_langboard" in content
    from langboard_shared.domain.services.LangboardQL import MAX_COMPLEXITY

    assert f"max complexity `{MAX_COMPLEXITY}`" in content
    # Ensure universal technical tone with zero internal company names
    lowered = content.lower()
    for forbidden in ("yamon", "hermes", "예르메스", "야몬"):
        assert forbidden not in lowered


def test_relationships_batch_terminates_cycles_and_enforces_customer_isolation():
    project_id = SnowflakeID(1001)
    card_a = SimpleNamespace(
        id=SnowflakeID(2001),
        project_id=project_id,
        visibility="SHARED",
        owner_user_id=None,
        title="Card A",
        priority="P1",
        get_uid=lambda: SnowflakeID(2001).to_short_code(),
    )
    card_b_internal = SimpleNamespace(
        id=SnowflakeID(2002),
        project_id=project_id,
        visibility="INTERNAL",
        owner_user_id=None,
        title="Internal Secret Card B",
        priority="P1",
        get_uid=lambda: SnowflakeID(2002).to_short_code(),
    )
    card_c_shared = SimpleNamespace(
        id=SnowflakeID(2003),
        project_id=project_id,
        visibility="SHARED",
        owner_user_id=None,
        title="Shared Card C",
        priority="P2",
        get_uid=lambda: SnowflakeID(2003).to_short_code(),
    )

    rel_type_blocks = SimpleNamespace(
        parent_name="blocks",
        child_name="blocked by",
        machine_semantic="blocks",
        affects_readiness=True,
        is_active=True,
    )
    # Cycle: B -> A, C -> A, and A -> C
    hop1_edges = [
        (SimpleNamespace(card_id_parent=card_b_internal.id, card_id_child=card_a.id), rel_type_blocks),
        (SimpleNamespace(card_id_parent=card_c_shared.id, card_id_child=card_a.id), rel_type_blocks),
    ]
    hop2_edges = [
        (SimpleNamespace(card_id_parent=card_a.id, card_id_child=card_c_shared.id), rel_type_blocks),
    ]

    qctx = MagicMock()
    qctx.exec_readonly.side_effect = [
        hop1_edges,
        hop2_edges,
        [card_b_internal, card_c_shared],
    ]

    parsed = parse_langboardql(
        '{ card(boardUid: "x", cardUid: "y") { relationships(types: ["blocks"], direction: INCOMING, depth: 2) { hop semantic card { uid title } } } }'
    )
    rel_field = parsed.selections[0].selections[0]

    # Even an internal member under customer_only_audience MUST NOT see INTERNAL Card B!
    vis_ctx = CardVisibilityContext(
        channel=CollaborationChannel.Mcp,
        active=True,
        project_member=True,
        internal_member=True,
        actor_user_id=999,
    )
    token = set_customer_only_audience(True)
    try:
        result = _load_relationships_batch(
            qctx,
            [card_a],
            rel_field,
            {"types": ["blocks"], "direction": "INCOMING", "depth": 2},
            visibility_map={int(project_id): vis_ctx},
            variables={},
            defaults={},
        )
    finally:
        reset_customer_only_audience(token)

    edges_for_a = result[int(card_a.id)]
    assert len(edges_for_a) == 1
    assert edges_for_a[0]["hop"] == 1
    assert edges_for_a[0]["semantic"] == "blocks"
    assert edges_for_a[0]["card"]["title"] == "Shared Card C"


def test_uid_parser_rejects_invalid_or_zero_values_and_round_trips():
    from langboard.routes.auth.SocketAuthApi import _decode_socket_uid
    from langboard.routes.notification.NotificationApi import _parse_notification_uid
    from langboard_shared.core.routing import ApiException
    from langboard_shared.domain.services.LangboardQL import _parse_uid

    for raw in (
        "abc",
        "!" * 11,
        SnowflakeID(0).to_short_code(),
        SnowflakeID(SnowflakeID.MAX_VALUE + 1).to_short_code(),
    ):
        with pytest.raises(ApiException.Forbidden_403):
            _decode_socket_uid(raw)
        with pytest.raises(ApiException.BadRequest_400):
            _parse_notification_uid(raw)
        with pytest.raises(LangboardQLError) as error:
            _parse_uid(raw, "card")
        assert error.value.code == "INVALID_ARGUMENT"
    for uid in (1, 42, SnowflakeID.MAX_VALUE):
        assert _parse_uid(f" {SnowflakeID(uid).to_short_code()} ", "card") == uid
        assert _decode_socket_uid(SnowflakeID(uid).to_short_code()) == uid
        assert _parse_notification_uid(SnowflakeID(uid).to_short_code()) == uid


def test_offset_cursor_is_backward_compatible_and_rejects_negative_offsets():
    from langboard_shared.domain.services.LangboardQL import _decode_cursor, _encode_cursor

    assert _encode_cursor(17) == "eyJvIjoxN30"
    assert _decode_cursor("eyJvIjoxN30") == 17
    with pytest.raises(LangboardQLError) as error:
        _decode_cursor(_encode_cursor(-1))
    assert error.value.code == "INVALID_CURSOR"

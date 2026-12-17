"""Measure FastMCP in-process with a disposable SQLite board.

LANGBOARD_QL_BENCHMARK=1 enables 20 warm rounds and o200k_base tokenization
(use a primed tiktoken cache). Run pytest with -s to see the metrics. Bytes cover
compact UTF-8 name/arguments and structuredContent, excluding protocol framing.
The heuristic uses four characters per token. No provider usage is inferred.
"""

import json
import os
from math import ceil
from statistics import median
from time import perf_counter
from types import SimpleNamespace
from typing import NamedTuple
import pytest
from fastmcp import Client
from langboard.mcp_integration.Server import McpServer
from langboard.mcp_integration.Tool import McpTool
from langboard.mcp_tools import CardMcp, LangboardQlMcp, UserMcp
from langboard.middlewares.McpAuthMiddleware import mcp_auth_context
from langboard_shared.core.db import DbSession, EditorContentModel
from langboard_shared.core.db.DbEngine import DbEngine
from langboard_shared.core.types import SnowflakeID
from langboard_shared.domain.models import (
    Card,
    CardAssignedUser,
    CardComment,
    CardExecutionGeneration,
    CardRelationship,
    GlobalCardRelationshipType,
)
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.services.CardVisibilityPolicy import (
    reset_customer_only_audience,
    set_customer_only_audience,
)
from langboard_shared.domain.services.LangboardQL import LangboardQLError, LangboardQLPermissionError
from sqlalchemy import event


BENCHMARK = os.environ.get("LANGBOARD_QL_BENCHMARK") == "1"
pytestmark = pytest.mark.parametrize("board", ["sqlite://"], indirect=True)

QUERY = """query($b:ID!,$n:Int!){
 board(boardUid:$b){uid title}
 cards(boardUid:$b,filter:{search:"Sample"},orderBy:UPDATED_DESC,first:$n){
  pageInfo{totalCount}
  nodes{uid title assignees{uid} workState{workflowStage} relationships{card{uid}}}
 }
}"""


@pytest.fixture
def graph(board, internal_mcp_actor, monkeypatch):
    _, user, project, member, _, columns, _ = board
    engine = DbEngine.get_main_engine()
    monkeypatch.setattr(DbEngine, "get_readonly_engine", lambda: engine)
    Card.metadata.create_all(engine)
    CardExecutionGeneration.__table__.create(engine, checkfirst=True)
    with DbSession.atomic() as db:
        kind = GlobalCardRelationshipType(parent_name="related", child_name="related", machine_semantic="related")
        db.insert(kind)
        cards = []
        for i, visibility in enumerate(["SHARED", "SHARED", "SHARED", "INTERNAL", "PRIVATE", "SHARED"]):
            card = Card(
                project_id=project.id,
                project_column_id=columns[0].id,
                title=f"Sample {i}" if i < 5 else "Target",
                visibility=visibility,
                owner_user_id=project.owner_id if visibility == "PRIVATE" else None,
                created_by_user_id=project.owner_id,
            )
            db.insert(card)
            cards.append(card)
        for card in cards[:4]:
            db.insert(CardAssignedUser(project_assigned_id=member.id, card_id=card.id, user_id=user.id))
            db.insert(
                CardRelationship(card_id_parent=card.id, card_id_child=cards[-1].id, relationship_type_id=kind.id)
            )
            db.insert(
                CardComment(card_id=card.id, user_id=user.id, content=EditorContentModel(content="Large body " * 200))
            )
    service = DomainService()
    try:
        yield user, project.get_uid(), cards, service
    finally:
        service.close()


@pytest.fixture
async def client(graph, monkeypatch):
    names = [
        CardMcp.get_project_identity.__name__,
        UserMcp.search_project_cards.__name__,
        CardMcp.get_card_bundle.__name__,
        LangboardQlMcp.query_langboard.__name__,
    ]
    registry = {name: McpTool.get_tool(name) for name in names}
    monkeypatch.setattr(McpTool, "get_tools", lambda: registry)
    _, server = McpServer.get_http_app("agent")
    token = mcp_auth_context.set(
        {"tool_group": SimpleNamespace(activated_at=object(), tools=names), "user_or_bot": graph[0]}
    )
    try:
        async with Client(server) as client:
            yield client
    finally:
        mcp_auth_context.reset(token)


@pytest.fixture
def statements(graph):
    sql = []

    def capture(_conn, _cursor, statement, *_):
        sql.append(statement)

    engine = DbEngine.get_main_engine()
    event.listen(engine, "before_cursor_execute", capture)
    try:
        yield sql
    finally:
        event.remove(engine, "before_cursor_execute", capture)


class Sample(NamedTuple):
    data: dict
    elapsed_ms: float
    sql_count: int
    requests: list[dict]
    responses: list[dict]


async def _read(client, uid, limit, ql, sql):
    requests, responses = [], []

    async def call(name, **args):
        requests.append({"name": name, "arguments": args})
        result = await client.call_tool(name, args)
        responses.append(result.structured_content)
        return responses[-1]

    sql.clear()
    start = perf_counter()
    if ql:
        response = await call("query_langboard", query=QUERY, variables={"b": uid, "n": limit})
        data = response["data"]
    else:
        board = await call("get_project_identity", project_uid=uid)
        page = await call("search_project_cards", project_uid=uid, query="Sample", limit=limit)
        nodes = []
        for card in page["cards"]:
            detail = await call(
                "get_card_bundle", project_uid=uid, card_uid=card["uid"], include=["people", "classification"]
            )
            bundle = detail["card"]
            nodes.append(
                {
                    "uid": card["uid"],
                    "title": card["title"],
                    "assignees": [{"uid": p["uid"]} for p in bundle["people"]["items"]],
                    "workState": {"workflowStage": card["work_state"]["workflow_stage"]},
                    "relationships": [
                        {"card": {"uid": r["child_card_uid"]}}
                        for r in bundle["classification"]["relationships"]["items"]
                    ],
                }
            )
        data = {
            "board": {"uid": board["uid"], "title": board["title"]},
            "cards": {"pageInfo": {"totalCount": page["total_count"]}, "nodes": nodes},
        }
    elapsed = (perf_counter() - start) * 1000
    return Sample(data, elapsed, len(sql), requests, responses)


def _cost(samples):
    durations = sorted(s.elapsed_ms for s in samples)
    _, _, count, requests, responses = samples[-1]
    metrics = {"calls": len(requests), "sql": count}
    if BENCHMARK:
        metrics.update(
            rounds=len(samples),
            p50_ms=round(median(durations), 2),
            p95_ms=round(durations[ceil(len(samples) * 0.95) - 1], 2),
        )
    for label, values in [("request", requests), ("response", responses)]:
        payloads = [json.dumps(x, ensure_ascii=False, separators=(",", ":")) for x in values]
        metrics[label + "_bytes"] = sum(len(x.encode()) for x in payloads)
        metrics[label + "_tokens_est"] = sum(ceil(len(x) / 4) for x in payloads)
        if BENCHMARK:
            import tiktoken

            tokenizer = tiktoken.get_encoding("o200k_base")
            metrics[label + "_o200k"] = sum(len(tokenizer.encode_ordinary(x)) for x in payloads)
    return metrics


async def test_cost(graph, client, statements):
    _, uid, cards, _ = graph
    ql = await _read(client, uid, 3, True, statements)
    one = await _read(client, uid, 1, True, statements)
    assert len(one.data["cards"]["nodes"]) == 1
    assert 0 < one.sql_count == ql.sql_count
    native = await _read(client, uid, 3, False, statements)
    assert ql.data == native.data
    assert ql.data["cards"]["pageInfo"]["totalCount"] == 4
    assert [node["uid"] for node in ql.data["cards"]["nodes"]] == [card.get_uid() for card in cards[3:0:-1]]
    assert all(node["assignees"] and node["relationships"] for node in ql.data["cards"]["nodes"])
    samples = {True: [], False: []}
    rounds = 20 if BENCHMARK else 1
    for i in range(rounds):
        for path in (True, False) if i % 2 else (False, True):
            sample = await _read(client, uid, 3, path, statements)
            assert sample.data == native.data
            samples[path].append(sample)
    ql_cost, native_cost = _cost(samples[True]), _cost(samples[False])
    if BENCHMARK:
        print(json.dumps({"query_langboard": ql_cost, "multi_call": native_cost}))
    assert ql_cost["sql"] < native_cost["sql"]
    for field in ("calls", "response_bytes"):
        assert ql_cost[field] * 2 <= native_cost[field]


def test_minimal_projection(graph, statements):
    user, uid, cards, service = graph
    result = LangboardQlMcp.query_langboard(
        user,
        service,
        "{card(boardUid:$b,cardUid:$c){uid comments{uid} assignees{uid}}}",
        {"b": uid, "c": cards[0].get_uid()},
    )
    assert result["data"]["card"]["comments"]
    assert result["data"]["card"]["assignees"] == [{"uid": user.get_uid()}]
    assert all("firstname" not in sql for sql in statements if "FROM card_assigned_user" in sql)
    selected = " ".join(s.split("FROM", 1)[0] for s in statements)
    assert "card_comment.content" not in selected
    assert "card.description" not in selected
    assert "card.title" not in selected
    assert "card.source_uid" not in selected
    assert "card.last_change_seq" not in selected


def test_inaccessible_board_and_private_card(graph):
    user, uid, cards, service = graph
    with pytest.raises(LangboardQLPermissionError):
        LangboardQlMcp.query_langboard(
            user, service, "{board(boardUid:$b){title}}", {"b": SnowflakeID(11).to_short_code()}
        )
    hidden = LangboardQlMcp.query_langboard(
        user, service, "{card(boardUid:$b,cardUid:$c){title}}", {"b": uid, "c": cards[4].get_uid()}
    )
    assert hidden["data"] == {"card": None}


def test_pagination_and_count_only(graph, statements):
    user, uid, cards, service = graph
    query = """{cards(boardUid:$b,filter:{search:"Sample"},first:2,after:$after,orderBy:UPDATED_DESC){
        pageInfo{totalCount hasNextPage endCursor} nodes{uid}
    }}"""
    after = None
    for i, expected in enumerate((cards[2:4][::-1], cards[:2][::-1], [])):
        variables = {"b": uid, "after": after}
        page = LangboardQlMcp.query_langboard(user, service, query, variables)["data"]["cards"]
        assert page["nodes"] == [{"uid": card.get_uid()} for card in expected]
        info = page["pageInfo"]
        assert info["totalCount"] == 4 and info["hasNextPage"] == (i == 0)
        assert bool(info["endCursor"]) == bool(expected)
        statements.clear()
        aggregate = LangboardQlMcp.query_langboard(user, service, query.replace("nodes{uid}", ""), variables)
        assert aggregate["data"]["cards"] == {"pageInfo": info}
        assert not any("SELECT card.id" in s for s in statements)
        after = info["endCursor"]


def test_customer_cannot_traverse_internal_card(graph):
    user, uid, cards, service = graph
    with DbSession.atomic() as db:
        kind = GlobalCardRelationshipType(parent_name="via", child_name="via", machine_semantic="custom")
        db.insert(kind)
        for parent, child in [(cards[0], cards[3]), (cards[3], cards[1])]:
            db.insert(CardRelationship(card_id_parent=parent.id, card_id_child=child.id, relationship_type_id=kind.id))
    query = """{
      card(boardUid:$b,cardUid:$c){relationships(types:["via"],direction:OUTGOING,depth:2){hop viaCardUid card{uid}}}
      cards(boardUid:$b,filter:{search:"Sample"}){pageInfo{totalCount} nodes{uid}}
    }"""
    variables = {"b": uid, "c": cards[0].get_uid()}
    assert len(LangboardQlMcp.query_langboard(user, service, query, variables)["data"]["card"]["relationships"]) == 2
    token = set_customer_only_audience(True)
    try:
        result = LangboardQlMcp.query_langboard(user, service, query, variables)["data"]
        page = UserMcp.search_project_cards(uid, "Sample", service, user=user)
        assert result["cards"]["pageInfo"]["totalCount"] == page["total_count"] == 3
        assert (
            {n["uid"] for n in result["cards"]["nodes"]}
            == {n["uid"] for n in page["cards"]}
            == {c.get_uid() for c in cards[:3]}
        )
        assert result["card"]["relationships"] == []
    finally:
        reset_customer_only_audience(token)


def test_complexity_rejected_before_sql_then_bounded_my_work_succeeds(graph, statements):
    user, uid, cards, service = graph
    query = (
        "{"
        + " ".join(
            f"q{i}:cards(boardUid:$b,first:25){{nodes{{uid title relationships(depth:2){{hop}}}}}}" for i in range(3)
        )
        + "}"
    )
    with pytest.raises(LangboardQLError) as exc:
        LangboardQlMcp.query_langboard(user, service, query, {"b": uid})
    assert exc.value.code == "COMPLEXITY_EXCEEDED"
    assert statements == []
    query = """{myWork(filter:{blockerState:CLEAR},first:1){nodes{uid title priority order visibility deadlineAt createdAt updatedAt archivedAt
      column{workflowStage} assignees{uid name} workState{workflowStage} comments{authorName createdAt updatedAt content} description}}}"""
    node = LangboardQlMcp.query_langboard(user, service, query)["data"]["myWork"]["nodes"][0]
    assert node["column"] == node["workState"] == {"workflowStage": "active"}
    assert node["comments"][0]["content"].startswith("Large body")
    assert node["comments"][0]["authorName"] == "Test Reader"
    assert node["assignees"] == [{"uid": user.get_uid(), "name": "Test Reader"}]

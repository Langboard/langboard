"""Exercise the installed OAuth contract against real storage, including concurrent workers."""

import importlib
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta
from pathlib import Path
from threading import Barrier
from types import SimpleNamespace
from unittest.mock import Mock
from uuid import uuid4
from zipfile import ZipFile
import pytest
from alembic.migration import MigrationContext
from alembic.operations import Operations
from fastmcp import Client, FastMCP
from langboard.Loader import ModuleLoader
from langboard.mcp_integration import LeaseTools
from langboard.mcp_integration.Providers import CUSTOMER_AGENT_TOOLS, create_native_agent_provider
from langboard.mcp_integration.Receipts import MutationReceiptMiddleware
from langboard.mcp_integration.Server import McpServer
from langboard.middlewares.McpAuthMiddleware import mcp_auth_context
from langboard_shared.core.db.DbEngine import DbEngine
from langboard_shared.core.types import SafeDateTime
from langboard_shared.domain.services import CardWorkLeaseService as leases
from langboard_shared.Env import Env
from sqlalchemy import inspect


@pytest.fixture
def database(board):
    engine = DbEngine.get_main_engine()
    migration = importlib.import_module("langboard.migrations.versions.20261216190000-4f62a31d9c87")
    with engine.begin() as conn, Operations.context(MigrationContext.configure(conn)):
        migration.upgrade()
        migration.upgrade()
        assert len(inspect(conn).get_indexes("card_work_lease")) == 2
    return engine


def test_concurrent_claims_and_capacity(database):
    if database.dialect.name != "postgresql":
        pytest.skip("SQLite fixture shares one connection")
    barrier = Barrier(2)

    def claim(worker):
        barrier.wait(timeout=10)
        try:
            return leases.claim_card_slot(project_id=10, card_id=1, holder_name=worker)
        except leases.CardLeaseConflictError:
            return None

    with ThreadPoolExecutor(max_workers=2) as pool:
        winners = list(filter(None, pool.map(claim, ["one", "two"])))
    assert len(winners) == 1
    for cid in (2, 3):
        leases.claim_card_slot(project_id=10, card_id=cid, holder_name="other")
    with pytest.raises(leases.BoardSlotCapacityError):
        leases.claim_card_slot(project_id=10, card_id=4, holder_name="fourth")
    leases.release_card_slot(project_id=10, card_id=1, lease_token=winners[0]["lease_token"])
    assert leases.claim_card_slot(project_id=10, card_id=4, holder_name="next")["slot_index"] == 1


def test_expired_and_superseded_tokens_cannot_release(database):
    start = SafeDateTime.now()
    args = dict(project_id=10, card_id=123)
    result = leases.claim_card_slot(**args, holder_name="one", generation=4, ttl_seconds=30, now=start)
    for op in (leases.heartbeat_card_slot, leases.release_card_slot):
        with pytest.raises(leases.CardLeaseInvalidTokenError):
            op(**args, lease_token=result["lease_token"], generation=5, now=start)
        with pytest.raises(leases.CardLeaseInvalidTokenError):
            op(**args, lease_token=result["lease_token"], now=start + timedelta(seconds=30))
    leases.claim_card_slot(**args, holder_name="two", now=start + timedelta(seconds=31))
    with pytest.raises(leases.CardLeaseInvalidTokenError):
        leases.release_card_slot(**args, lease_token=result["lease_token"], now=start + timedelta(seconds=32))


async def test_oauth_work_slots(database, internal_mcp_actor, monkeypatch, caplog):
    ModuleLoader.load("mcp_tools", "Mcp", log=False)
    project, card = SimpleNamespace(id=10), SimpleNamespace(id=111)
    publisher = Mock()
    resolver = Mock(return_value=(project, card, None))
    service = SimpleNamespace(
        card=SimpleNamespace(resolve_readable_card=resolver, publish_work_states=publisher), close=Mock()
    )
    from langboard.mcp_integration import Dependencies

    monkeypatch.setattr(Dependencies, "_factory_dependency", lambda factory: lambda: service)
    allowed = True
    monkeypatch.setattr(McpServer, "_validate_role", lambda *args, **kw: allowed)
    monkeypatch.setattr(type(Env), "MCP_OAUTH_SIGNING_KEY", property(lambda _: "a" * 42))
    generation = 6
    monkeypatch.setattr(LeaseTools, "execution_generations", lambda ids: {111: generation})
    server = FastMCP(
        "Slot acceptance",
        strict_input_validation=True,
        mask_error_details=True,
        middleware=[MutationReceiptMiddleware()],
    )
    server.add_provider(create_native_agent_provider(McpServer._wrap_tool))
    auth = {"transport": "oauth", "user_or_bot": internal_mcp_actor, "native_connection_id": 42}
    reset = mcp_auth_context.set(auth)
    scope = {"project_uid": "p", "card_uid": "c"}
    claim = {**scope, "holder_name": "worker", "ttl_seconds": 30}
    try:
        async with Client(server) as client:
            tools = {t.name: t for t in await client.list_tools()}
            names = set(LeaseTools.OAUTH_LEASE_TOOLS)
            assert not names.intersection(CUSTOMER_AGENT_TOOLS)
            catalog = [tools[n].model_dump(mode="json", by_alias=True, exclude_none=True) for n in names]
            assert len(json.dumps(catalog, ensure_ascii=False, separators=(",", ":")).encode()) <= 2200
            for name in names:
                assert not tools[name].annotations.read_only_hint
                assert "lease_token" not in json.dumps(tools[name].input_schema)

            async def denied(name, args):
                result = await client.call_tool(name, args, raise_on_error=False)
                assert result.is_error
                return result

            await denied("claim_card_slot", {**claim, "max_slots": 4})
            for outcome in ("completed", "paused", "failed"):
                result = await client.call_tool("claim_card_slot", claim)
                assert "lease_token" not in str(result)
                data = result.structured_content
                assert data["generation"] == 6
                assert data["max_slots"] == 3
                assert leases.active_card_leases([111])[111]["holder_name"] == "worker"
                ref = {**scope, "work_ref": data["work_ref"]}
                conflict = await denied("claim_card_slot", claim)
                assert "already leased" in conflict.content[0].text
                assert conflict.meta["mutation_receipt"]["outcome"] == "not_applied"
                await denied("heartbeat_card_slot", {**scope, "work_ref": uuid4().hex})
                auth["native_connection_id"] = 43
                await denied("heartbeat_card_slot", ref)
                auth["native_connection_id"] = 42
                generation += 1
                await denied("release_card_slot", {**ref, "outcome": outcome})
                generation -= 1
                allowed = False
                await denied("heartbeat_card_slot", ref)
                allowed = True
                resolver.return_value = None
                await denied("release_card_slot", {**ref, "outcome": outcome})
                resolver.return_value = (project, card, None)
                extended = await client.call_tool("heartbeat_card_slot", ref)
                assert extended.structured_content["expires_at"] > data["expires_at"]
                done = await client.call_tool("release_card_slot", {**ref, "outcome": outcome})
                assert done.structured_content["outcome"] == outcome
                assert not leases.active_card_leases([111])
                assert data["work_ref"] not in caplog.text
            assert publisher.call_count == 9
    finally:
        mcp_auth_context.reset(reset)


def test_downloaded_plugin_contains_native_work_instructions():
    src = Path(__file__).resolve().parents[3]
    if not (src / "ui").exists():
        pytest.skip("API-only image has no UI package")
    with ZipFile(src / "ui/public/plugins/langboard-chatgpt-plugin.zip") as bundle:
        endpoint = json.loads(bundle.read(".mcp.json"))["mcpServers"]["langboard"]["url"]
        assert endpoint.endswith("/mcp/oauth/stream")
        for path in ("SKILL.md", "references/work.md"):
            content = bundle.read(f"skills/langboard/{path}")
            assert content == (src / "api/langboard/mcp_integration/skills/langboard" / path).read_bytes()
            assert all(name.encode() in content for name in LeaseTools.OAUTH_LEASE_TOOLS)

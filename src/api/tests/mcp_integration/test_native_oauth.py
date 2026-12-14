from html import unescape
from threading import get_ident
from types import SimpleNamespace
from unittest.mock import AsyncMock, Mock
import pytest
from fastmcp import Client, FastMCP
from fastmcp.exceptions import AuthorizationError
from fastmcp.server.auth.oauth_proxy import proxy
from fastmcp.server.auth.oidc_proxy import OIDCConfiguration
from key_value.aio.stores.memory import MemoryStore
from langboard.mcp_integration import OAuth, Server
from langboard.mcp_integration.AgentPolicy import AGENT_POLICY
from langboard.mcp_integration.Providers import create_native_domain_provider
from langboard.mcp_integration.Tool import McpTool
from langboard.middlewares.McpAuthMiddleware import mcp_auth_context
from mcp.shared.auth import OAuthClientInformationFull
from pydantic import AnyUrl
from starlette.applications import Starlette
from starlette.routing import Mount
from starlette.testclient import TestClient


@pytest.mark.parametrize("authorized", [True, False])
async def test_oauth_workflow_resource_uses_domain_authorization_without_legacy_group(monkeypatch, authorized):

    calls = []

    async def bundle(**kwargs):
        calls.append(kwargs)
        if not authorized:
            raise AuthorizationError("Board access denied")
        return {"card": {"workflow": {"workflow_guidance": "Review first"}, "work_state": {}}}

    monkeypatch.setattr(McpTool, "get_tools", lambda: {})
    monkeypatch.setattr(McpTool, "get_tool", lambda name: {"handler": bundle} if name == "get_card_bundle" else None)
    server = FastMCP("OAuth resource fixture")
    server.add_provider(create_native_domain_provider(lambda name, handler: handler, modern_annotations=True))
    token = mcp_auth_context.set({"transport": "oauth", "user_or_bot": object()})
    try:
        async with Client(server) as client:
            if authorized:
                assert "Review first" in str(
                    await client.read_resource("langboard://projects/project/cards/card/workflow")
                )
                assert "Review first" in str(
                    await client.get_prompt("apply_card_workflow", {"project_uid": "project", "card_uid": "card"})
                )
            else:
                with pytest.raises(Exception, match="Board access denied"):
                    await client.read_resource("langboard://projects/project/cards/card/workflow")
        assert calls and calls[0] == {"project_uid": "project", "card_uid": "card", "include": []}
    finally:
        mcp_auth_context.reset(token)


def test_mounted_discovery_and_callback_urls_use_native_fastmcp_routes(monkeypatch):

    monkeypatch.setattr(OAuth, "Env", settings())
    configuration = OIDCConfiguration(
        issuer="https://id.example",
        authorization_endpoint="https://id.example/authorize",
        token_endpoint="https://id.example/token",
        jwks_uri="https://id.example/jwks",
        response_types_supported=["code"],
        subject_types_supported=["public"],
        id_token_signing_alg_values_supported=["RS256"],
    )
    monkeypatch.setattr(OAuth.OIDCProxy, "get_oidc_configuration", lambda *args, **kwargs: configuration)
    provider = OAuth.create_oauth_provider(client_storage=MemoryStore())
    monkeypatch.setattr(Server, "create_oauth_provider", lambda: provider)
    native_servers = []
    fastmcp_factory = Server.FastMCP

    def capture_server(*args, **kwargs):
        server = fastmcp_factory(*args, **kwargs)
        native_servers.append(server)
        return server

    monkeypatch.setattr(Server, "FastMCP", capture_server)
    monkeypatch.setattr(type(Server.Env), "MCP_OAUTH_ENABLED", property(lambda _: True))
    app = Server.McpServer.get_oauth_http_app()
    assert native_servers[0].instructions == AGENT_POLICY
    root = Starlette(routes=[*Server.McpServer.oauth_discovery_routes, Mount("/mcp/oauth", app=app)])
    with TestClient(root, base_url="https://board.example") as client:
        response = client.get("/.well-known/oauth-authorization-server/mcp/oauth")
        assert response.status_code == 200
        metadata = response.json()
        assert metadata["issuer"] == "https://board.example/mcp/oauth"
        assert metadata["authorization_endpoint"] == "https://board.example/mcp/oauth/authorize"
        assert metadata["token_endpoint"] == "https://board.example/mcp/oauth/token"
        root_as = client.get("/.well-known/oauth-authorization-server")
        assert root_as.status_code == 200
        assert root_as.json() == metadata
        resource = client.get("/.well-known/oauth-protected-resource/mcp/oauth/stream")
        assert resource.status_code == 200
        assert resource.json()["resource"] == "https://board.example/mcp/oauth/stream"
        assert "mcp:access" in resource.json()["scopes_supported"]
        root_resource = client.get("/.well-known/oauth-protected-resource")
        assert root_resource.status_code == 200
        assert root_resource.json() == resource.json()
        assert client.get("/mcp/oauth/auth/callback").status_code == 400
        ready = client.get("/mcp/oauth/readyz")
        assert ready.status_code == 200
        assert ready.json() == {"component": "oauth_storage", "status": "ready"}

        with monkeypatch.context() as fault:
            fault.setattr(provider._client_storage, "get", AsyncMock(side_effect=OSError(5, "private secret")))
            failed = client.get("/mcp/oauth/readyz")
            assert failed.status_code == 503
            assert failed.json() == {"component": "oauth_storage", "status": "not_ready", "reason": "storage_io_error"}
            assert client.post("/mcp/oauth/stream").status_code == 401
        assert client.get("/mcp/oauth/readyz").status_code == 200
        assert client.post("/mcp/oauth/stream").status_code == 401
        registered = client.post(
            "/mcp/oauth/register",
            json={
                "client_name": "<example-client>",
                "redirect_uris": ["https://client.example/callback"],
                "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"],
                "token_endpoint_auth_method": "none",
                "scope": "mcp:access",
            },
        )
        assert registered.status_code == 201
        authorized = client.get(
            "/mcp/oauth/authorize",
            params={
                "client_id": registered.json()["client_id"],
                "redirect_uri": "https://client.example/callback",
                "response_type": "code",
                "scope": "mcp:access",
                "state": "fixture-client-state",
                "code_challenge": "A" * 43,
                "code_challenge_method": "S256",
            },
            follow_redirects=False,
        )
        assert authorized.status_code == 302
        consent = client.get(authorized.headers["location"])
        assert consent.status_code == 200
        assert "&lt;example-client&gt;" in consent.text
        assert "/images/favicon.ico" in consent.text
        assert 'name="csrf_token"' in consent.text

        assert "default-src 'none'" in unescape(consent.text)
        assert "Allow Access" in consent.text
        # Native consent submission must still reject a missing CSRF token.
        rejected = client.post(
            authorized.headers["location"],
            data={"submit": "true", "action": "approve"},
            follow_redirects=False,
        )
        assert rejected.status_code == 400


def settings(**changes):
    return SimpleNamespace(
        **{
            **dict(
                MCP_OAUTH_ENABLED=True,
                MCP_OAUTH_BASE_URL="https://board.example/mcp/oauth",
                MCP_OAUTH_DISCOVERY_URL="https://id.example/.well-known/openid-configuration",
                MCP_OAUTH_CLIENT_ID="example-client",
                MCP_OAUTH_CLIENT_SECRET="",
                MCP_OAUTH_SIGNING_KEY="example-test-signing-key-32-bytes-long",
                MCP_OAUTH_SCOPES="openid profile mcp:access",
                MCP_OAUTH_PROMPT="",
            ),
            **changes,
        }
    )


async def test_native_storage_preserves_registration_and_encrypts_state(monkeypatch, tmp_path):

    monkeypatch.setattr(OAuth, "Env", settings())
    monkeypatch.setattr(proxy.settings, "home", tmp_path)
    configuration = OIDCConfiguration(
        issuer="https://id.example",
        authorization_endpoint="https://id.example/authorize",
        token_endpoint="https://id.example/token",
        jwks_uri="https://id.example/jwks",
        response_types_supported=["code"],
        subject_types_supported=["public"],
        id_token_signing_alg_values_supported=["RS256"],
    )
    monkeypatch.setattr(OAuth.OIDCProxy, "get_oidc_configuration", lambda *args, **kwargs: configuration)
    first = OAuth.create_oauth_provider()
    client = OAuthClientInformationFull(
        client_id="persistence-test-client",
        client_name="encrypted-registration-marker",
        redirect_uris=[AnyUrl("https://client.example/callback")],
        scope="mcp:access",
    )
    await first.register_client(client)
    restored = OAuth.create_oauth_provider()
    loaded = await restored.get_client(client.client_id)
    assert loaded is not None
    assert loaded.client_name == client.client_name
    files = [path for path in tmp_path.rglob("*") if path.is_file()]
    assert files
    assert all(b"encrypted-registration-marker" not in path.read_bytes() for path in files)
    monkeypatch.setattr(OAuth, "Env", settings(MCP_OAUTH_SIGNING_KEY="rotated-example-signing-key-32-bytes-long"))
    rotated = OAuth.create_oauth_provider()
    assert await rotated.get_client(client.client_id) is None


def service_fixture():
    user = SimpleNamespace(id=1, activated_at=object(), deleted_at=None, is_admin=False)
    service = SimpleNamespace(
        identity_link=SimpleNamespace(get_user_by_provider_external_id=Mock(return_value=user)),
        close=Mock(),
    )
    return user, service


def test_provider_disabled_does_not_construct_or_fetch_discovery(monkeypatch):
    monkeypatch.setattr(OAuth, "Env", settings(MCP_OAUTH_ENABLED=False))
    factory = Mock()
    monkeypatch.setattr(OAuth, "LangboardOIDCProxy", factory)
    assert OAuth.create_oauth_provider() is None
    factory.assert_not_called()


def test_provider_uses_native_storage_and_generic_configuration(monkeypatch):
    monkeypatch.setattr(OAuth, "Env", settings())
    factory = Mock()
    monkeypatch.setattr(OAuth, "LangboardOIDCProxy", factory)
    OAuth.create_oauth_provider()
    args = factory.call_args.kwargs
    assert args["client_storage"] is None
    assert args["verify_id_token"] is True
    assert args["require_authorization_consent"] is True
    assert args["extra_authorize_params"] is None
    assert args["valid_scopes"] == ["openid", "profile", "mcp:access"]
    assert args["required_scopes"] == ["mcp:access"]
    assert args["fastmcp_access_token_expiry_seconds"] == 30 * 24 * 60 * 60


def test_provider_supports_standard_oidc_scopes_and_extra_authorize_params(monkeypatch):
    monkeypatch.setattr(
        OAuth,
        "Env",
        settings(
            MCP_OAUTH_SCOPES="openid profile email offline_access",
            MCP_OAUTH_REQUIRED_SCOPES="openid profile email",
            MCP_OAUTH_AUDIENCE="langboard-mcp",
            MCP_OAUTH_PROMPT="select_account",
            MCP_OAUTH_EXTRA_AUTHORIZE_PARAMS="kc_idp_hint=microsoft,max_age=0",
            MCP_OAUTH_ALLOWED_REDIRECT_URIS=["http://localhost:*", "https://chatgpt.com/*"],
            MCP_OAUTH_ACCESS_TOKEN_EXPIRY_SECONDS=604800,
        ),
    )
    factory = Mock()
    monkeypatch.setattr(OAuth, "LangboardOIDCProxy", factory)
    OAuth.create_oauth_provider()
    args = factory.call_args.kwargs
    assert args["valid_scopes"] == ["openid", "profile", "email", "offline_access"]
    assert args["required_scopes"] == ["openid", "profile", "email"]
    assert args["audience"] == "langboard-mcp"
    assert args["fastmcp_access_token_expiry_seconds"] == 604800
    assert args["allowed_client_redirect_uris"] == ["http://localhost:*", "https://chatgpt.com/*"]
    assert args["extra_authorize_params"] == {
        "kc_idp_hint": "microsoft",
        "max_age": "0",
        "prompt": "select_account",
    }


def test_default_transport_allowlists_include_oauth_public_origin(monkeypatch):
    monkeypatch.setattr(
        Server,
        "Env",
        SimpleNamespace(
            API_URL="http://api:5381",
            API_HOST="0.0.0.0",
            API_PORT=5381,
            PUBLIC_UI_URL="https://langboard.example",
            MCP_OAUTH_BASE_URL="https://api-langboard.example/mcp/oauth",
            MCP_ALLOWED_HOSTS=[],
            MCP_ALLOWED_ORIGINS=[],
            ENVIRONMENT="production",
        ),
    )
    hosts, origins = Server._get_transport_security_allowlists()
    assert "api-langboard.example" in hosts
    assert "https://api-langboard.example" in origins


@pytest.mark.parametrize(
    "changes",
    [
        {"MCP_OAUTH_BASE_URL": "http://board.example"},
        {"MCP_OAUTH_SIGNING_KEY": "short"},
        {"MCP_OAUTH_SCOPES": "openid profile"},
    ],
)
def test_incomplete_configuration_fails_closed(monkeypatch, changes):
    monkeypatch.setattr(OAuth, "Env", settings(**changes))
    with pytest.raises(ValueError):
        OAuth.create_oauth_provider()


@pytest.mark.parametrize("issuer", ["https://id.example", "https://id.example/"])
def test_principal_uses_issuer_subject_without_toolgroup_dependency(monkeypatch, issuer):
    monkeypatch.setattr(OAuth, "Env", settings())
    user, service = service_fixture()
    from langboard_shared.domain.services import NativeMcpConsent
    monkeypatch.setattr(NativeMcpConsent, "connect_native_client", lambda actor, client: SimpleNamespace(id=19))
    token = SimpleNamespace(client_id="native-client", claims={"iss": issuer, "sub": "stable-sub", "email": "ignored@example.invalid", "langboard_native_client_id": "native-client"})
    result = OAuth.resolve_principal(token, service)
    assert result["user_or_bot"] is user
    assert result["collaboration_channel"] == "mcp"
    assert "tool_group" not in result
    assert service.identity_link.get_user_by_provider_external_id.call_args.args[1:] == (
        "stable-sub",
        "https://id.example",
    )
    assert service.identity_link.get_user_by_provider_external_id.call_args.kwargs == {"consistent": True}


@pytest.mark.parametrize("change", ["inactive", "deleted", "missing_identity"])
def test_current_user_revocation_denies_existing_token(monkeypatch, change):
    monkeypatch.setattr(OAuth, "Env", settings())
    user, service = service_fixture()
    if change == "inactive":
        user.activated_at = None
    elif change == "deleted":
        user.deleted_at = object()
    else:
        service.identity_link.get_user_by_provider_external_id.return_value = None
    with pytest.raises(AuthorizationError):
        OAuth.resolve_principal(SimpleNamespace(claims={"iss": "https://id.example", "sub": "stable-sub"}), service)


async def test_request_resets_context_and_closes_service_on_handler_failure(monkeypatch):
    monkeypatch.setattr(OAuth, "Env", settings())
    user, service = service_fixture()
    monkeypatch.setattr(OAuth, "DomainService", lambda: service)
    monkeypatch.setattr(
        OAuth, "get_access_token", lambda: SimpleNamespace(claims={"iss": "https://id.example", "sub": "stable-sub"})
    )
    from langboard_shared.domain.services import NativeMcpConsent
    monkeypatch.setattr(NativeMcpConsent, "connect_native_client", lambda actor, client: SimpleNamespace(id=19))
    monkeypatch.setattr(OAuth, "get_access_token", lambda: SimpleNamespace(client_id="native-client", claims={
        "iss": "https://id.example", "sub": "stable-sub", "langboard_native_client_id": "native-client"}))
    previous = mcp_auth_context.get()
    loop_thread = get_ident()
    resolve = OAuth.resolve_principal

    def resolve_in_worker(*args):
        assert get_ident() != loop_thread, "OAuth user lookup blocks the API event loop"
        return resolve(*args)

    monkeypatch.setattr(OAuth, "resolve_principal", resolve_in_worker)

    async def handler(_):
        assert mcp_auth_context.get()["user_or_bot"] is user
        raise RuntimeError("fixture failure")

    with pytest.raises(RuntimeError):
        await OAuth.NativeOAuthMiddleware().on_request(None, handler)
    assert mcp_auth_context.get() is previous
    service.close.assert_called_once()


async def test_native_skill_provider_exposes_bundled_skill_resources(tmp_path):
    import json
    from langboard.mcp_integration.Providers import create_native_skill_provider

    # External root attempts to shadow built-in 'langboard' skill AND adds a valid custom skill.
    shadow_dir = tmp_path / "langboard"
    shadow_dir.mkdir()
    (shadow_dir / "SKILL.md").write_text("---\nname: langboard\ndescription: Hijacked\n---\nDO NOT LOAD", encoding="utf-8")
    custom_dir = tmp_path / "custom-ops"
    custom_dir.mkdir()
    (custom_dir / "SKILL.md").write_text("---\nname: custom-ops\ndescription: Ops guide\n---\nCustom ops", encoding="utf-8")
    (custom_dir / "extra.md").write_text("Lazy supporting doc", encoding="utf-8")

    server = FastMCP("Skill fixture")
    server.add_provider(create_native_skill_provider(extra_roots=[tmp_path, "relative/ignored/path"]))
    async with Client(server) as client:
        resources = await client.list_resources()
        uris = {str(resource.uri) for resource in resources}
        # Catalog + SKILL.md + _manifest are listed; supporting files stay lazy via ResourceTemplate.
        assert "langboard://skills/catalog" in uris
        assert "skill://langboard/SKILL.md" in uris
        assert "skill://langboard/_manifest" in uris
        assert "skill://custom-ops/SKILL.md" in uris
        assert "skill://langboard/references/breakdown.md" not in uris
        assert "skill://custom-ops/extra.md" not in uris

        # Supporting files remain readable on-demand through FastMCP's ResourceTemplate.
        breakdown_body = str(await client.read_resource("skill://langboard/references/breakdown.md"))
        knowledge_body = str(await client.read_resource("skill://langboard/references/knowledge.md"))
        assert breakdown_body and knowledge_body
        assert "Lazy supporting doc" in str(await client.read_resource("skill://custom-ops/extra.md"))

        # Built-in governance skill cannot be shadowed by external roots.
        skill_body = str(await client.read_resource("skill://langboard/SKILL.md"))
        assert "DO NOT LOAD" not in skill_body
        assert "change_card_comment" in skill_body
        assert "change_card_checklist" in skill_body
        assert "skill://langboard/SKILL.md" in AGENT_POLICY

        # Governed catalog reports provenance and immutable template policy.
        catalog_raw = await client.read_resource("langboard://skills/catalog")
        catalog = json.loads(catalog_raw[0].text)
        assert catalog["governance"] == {
            "reload": False,
            "supporting_files": "template",
            "builtin_precedence": True,
        }
        by_name = {entry["name"]: entry for entry in catalog["skills"]}
        assert by_name["langboard"]["source"] == "builtin"
        assert by_name["langboard"]["supporting_files_count"] >= 2
        assert by_name["custom-ops"]["source"] == "configured"
        assert by_name["custom-ops"]["supporting_files_count"] == 1


async def test_pure_native_oauth_end_to_end_without_external_sso(monkeypatch):
    """A Langboard deployment without SSO runs full OAuth 2.1 + PKCE using native accounts."""
    import base64
    import hashlib
    import re
    from urllib.parse import parse_qs, urlsplit

    monkeypatch.setattr(
        OAuth,
        "Env",
        settings(MCP_OAUTH_DISCOVERY_URL="", MCP_OAUTH_CLIENT_ID="", MCP_OAUTH_CLIENT_SECRET=""),
    )
    provider = OAuth.create_oauth_provider(client_storage=MemoryStore())
    assert isinstance(provider, OAuth.LangboardLocalOAuthProxy)
    assert provider._sso_enabled is False

    native_user = SimpleNamespace(id=77, auth_version=2, activated_at=object(), deleted_at=None)
    monkeypatch.setattr(
        OAuth,
        "_authenticate_native_user",
        lambda email, password, ip: native_user if email == "ext@example.com" and password == "secret-pw" else None,
    )
    monkeypatch.setattr(
        OAuth,
        "_load_active_native_user",
        lambda uid, ver: native_user if uid == 77 and ver == native_user.auth_version else None,
    )
    from langboard_shared.domain.services import NativeMcpConsent

    monkeypatch.setattr(NativeMcpConsent, "connect_native_client", lambda actor, cid: SimpleNamespace(id=42))
    monkeypatch.setattr(Server, "create_oauth_provider", lambda: provider)
    monkeypatch.setattr(type(Server.Env), "MCP_OAUTH_ENABLED", property(lambda _: True))
    app = Server.McpServer.get_oauth_http_app()
    root = Starlette(routes=[*Server.McpServer.oauth_discovery_routes, Mount("/mcp/oauth", app=app)])

    verifier = "native-pkce-verifier-at-least-43-characters-long-12345"
    challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).rstrip(b"=").decode()

    with TestClient(root, base_url="https://board.example") as client:
        registered = client.post(
            "/mcp/oauth/register",
            json={
                "client_name": "Antigravity",
                "redirect_uris": ["http://localhost:8765/callback"],
                "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"],
                "token_endpoint_auth_method": "none",
                "scope": "mcp:access",
            },
        )
        assert registered.status_code == 201
        client_id = registered.json()["client_id"]

        authorized = client.get(
            "/mcp/oauth/authorize",
            params={
                "client_id": client_id,
                "redirect_uri": "http://localhost:8765/callback",
                "response_type": "code",
                "scope": "mcp:access",
                "state": "state-1",
                "code_challenge": challenge,
                "code_challenge_method": "S256",
            },
            follow_redirects=False,
        )
        assert authorized.status_code == 302
        consent_url = authorized.headers["location"]
        consent = client.get(consent_url)
        assert consent.status_code == 200
        assert 'name="email"' in consent.text
        assert 'name="password"' in consent.text
        assert 'value="native_login"' in consent.text
        assert 'value="approve"' not in consent.text

        txn_id = re.search(r'name="txn_id"\s+value="([^"]+)"', consent.text).group(1)
        csrf_token = re.search(r'name="csrf_token"\s+value="([^"]+)"', consent.text).group(1)

        # Wrong password re-renders with error and fresh CSRF token.
        bad = client.post(
            consent_url,
            data={
                "txn_id": txn_id,
                "csrf_token": csrf_token,
                "action": "native_login",
                "email": "ext@example.com",
                "password": "wrong",
            },
            follow_redirects=False,
        )
        assert bad.status_code == 200
        assert "Invalid email or password" in bad.text
        fresh_csrf = re.search(r'name="csrf_token"\s+value="([^"]+)"', bad.text).group(1)

        # Valid native credentials redirect back with authorization code.
        ok = client.post(
            consent_url,
            data={
                "txn_id": txn_id,
                "csrf_token": fresh_csrf,
                "action": "native_login",
                "email": "ext@example.com",
                "password": "secret-pw",
            },
            follow_redirects=False,
        )
        assert ok.status_code == 302
        callback = urlsplit(ok.headers["location"])
        params = parse_qs(callback.query)
        assert params["state"] == ["state-1"]
        code = params["code"][0]

        tok = client.post(
            "/mcp/oauth/token",
            data={
                "grant_type": "authorization_code",
                "client_id": client_id,
                "code": code,
                "redirect_uri": "http://localhost:8765/callback",
                "code_verifier": verifier,
            },
        )
        assert tok.status_code == 200
        tokens = tok.json()
        access_token = await provider.load_access_token(tokens["access_token"])
        assert access_token is not None
        principal = OAuth.resolve_principal(access_token, SimpleNamespace())
        assert principal["user_or_bot"] is native_user
        assert principal["native_connection_id"] == 42

        # Password change (auth_version bump) revokes existing native token immediately.
        native_user.auth_version = 3
        with pytest.raises(AuthorizationError):
            OAuth.resolve_principal(access_token, SimpleNamespace())


def test_hybrid_sso_consent_page_exposes_both_sso_and_external_native_login(monkeypatch):
    """When SSO is configured, the same consent page serves both SSO and external native accounts."""
    monkeypatch.setattr(OAuth, "Env", settings())
    configuration = OIDCConfiguration(
        issuer="https://id.example",
        authorization_endpoint="https://id.example/authorize",
        token_endpoint="https://id.example/token",
        jwks_uri="https://id.example/jwks",
        response_types_supported=["code"],
        subject_types_supported=["public"],
        id_token_signing_alg_values_supported=["RS256"],
    )
    monkeypatch.setattr(OAuth.OIDCProxy, "get_oidc_configuration", lambda *args, **kwargs: configuration)
    provider = OAuth.create_oauth_provider(client_storage=MemoryStore())
    assert isinstance(provider, OAuth.LangboardOIDCProxy)
    assert provider._sso_enabled is True
    monkeypatch.setattr(Server, "create_oauth_provider", lambda: provider)
    monkeypatch.setattr(type(Server.Env), "MCP_OAUTH_ENABLED", property(lambda _: True))
    app = Server.McpServer.get_oauth_http_app()
    root = Starlette(routes=[*Server.McpServer.oauth_discovery_routes, Mount("/mcp/oauth", app=app)])
    with TestClient(root, base_url="https://board.example") as client:
        reg = client.post(
            "/mcp/oauth/register",
            json={
                "client_name": "ChatGPT",
                "redirect_uris": ["https://chatgpt.com/connector_platform_oauth_redirect"],
                "grant_types": ["authorization_code", "refresh_token"],
                "response_types": ["code"],
                "token_endpoint_auth_method": "none",
                "scope": "mcp:access",
            },
        )
        authz = client.get(
            "/mcp/oauth/authorize",
            params={
                "client_id": reg.json()["client_id"],
                "redirect_uri": "https://chatgpt.com/connector_platform_oauth_redirect",
                "response_type": "code",
                "scope": "mcp:access",
                "state": "s1",
                "code_challenge": "B" * 43,
                "code_challenge_method": "S256",
            },
            follow_redirects=False,
        )
        consent = client.get(authz.headers["location"])
        assert consent.status_code == 200
        assert 'value="approve"' in consent.text
        assert 'value="native_login"' in consent.text
        assert 'name="email"' in consent.text
        assert 'name="password"' in consent.text


@pytest.mark.parametrize("native", [False, True])
def test_employee_policy_rechecks_membership_before_connecting(monkeypatch, native):
    from langboard_shared.domain.services import NativeMcpConsent

    monkeypatch.setattr(OAuth, "Env", settings(MCP_OAUTH_REQUIRE_EMPLOYEE=True))
    user, service = service_fixture()
    service.scim_provisioning = SimpleNamespace(is_employee=lambda actor: actor is user)
    monkeypatch.setattr(OAuth, "_load_active_native_user", lambda *_: user)
    connections = []
    monkeypatch.setattr(
        NativeMcpConsent,
        "connect_native_client",
        lambda actor, client: connections.append((actor, client)) or SimpleNamespace(id=19),
    )
    claims = {"iss": "https://id.example", "sub": "stable-sub", "langboard_native_client_id": "client"}
    if native:
        claims.update(langboard_native_auth=True, langboard_native_user_id=42, langboard_native_auth_version=3)
    token = SimpleNamespace(client_id="client", claims=claims)
    assert OAuth.resolve_principal(token, service)["user_or_bot"] is user
    for membership in (False, None):
        service.scim_provisioning.is_employee = lambda _, result=membership: result
        with pytest.raises(AuthorizationError, match="Current employee group membership"):
            OAuth.resolve_principal(token, service)
    assert connections == [(user, "client")]
    # Customer OAuth applies its existing audience restrictions separately.
    assert OAuth.resolve_principal(token, service, check_employee_policy=False)["user_or_bot"] is user

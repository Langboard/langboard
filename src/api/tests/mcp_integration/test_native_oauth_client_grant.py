"""Keep the verified OIDC identity and the MCP client's consent on their own grants."""

import time
from contextlib import asynccontextmanager
from types import SimpleNamespace
from urllib.parse import parse_qs, urlsplit
import pytest
from fastmcp.server.auth.oauth_proxy.models import ClientCode
from fastmcp.server.auth.oidc_proxy import OIDCConfiguration, OIDCProxy
from key_value.aio.stores.memory import MemoryStore
from langboard.mcp_integration.OAuth import LangboardOIDCProxy
from mcp.shared.auth import OAuthClientInformationFull


@pytest.mark.parametrize(
    ("requested", "idp_grant", "expected"),
    [
        (["mcp:access"], "openid profile mcp:access", ["mcp:access"]),
        (["openid", "mcp:access"], "openid profile mcp:access", ["openid", "mcp:access"]),
        (["profile", "mcp:access"], "openid mcp:access", ["mcp:access"]),
    ],
)
async def test_upstream_identity_and_client_grant(monkeypatch, requested, idp_grant, expected):
    discovery = OIDCConfiguration(
        issuer="https://id.example",
        authorization_endpoint="https://id.example/authorize",
        token_endpoint="https://id.example/token",
        jwks_uri="https://id.example/jwks",
        response_types_supported=["code"],
        subject_types_supported=["public"],
        id_token_signing_alg_values_supported=["RS256"],
    )
    monkeypatch.setattr(OIDCProxy, "get_oidc_configuration", lambda *args, **kwargs: discovery)
    provider = LangboardOIDCProxy(
        config_url="https://id.example/discovery",
        client_id="oidc-fixture",
        client_secret="isolated-fixture",
        base_url="https://board.example/mcp/oauth",
        jwt_signing_key="isolated-test-signing-material-not-production",
        verify_id_token=True,
        valid_scopes=["openid", "profile", "mcp:access"],
        client_storage=MemoryStore(),
    )
    provider.set_mcp_path("/stream")
    transaction = {"scopes": requested.copy()}
    upstream_url = provider._build_upstream_authorize_url("test-transaction", transaction)
    upstream_scopes = parse_qs(urlsplit(upstream_url).query)["scope"][0].split()
    assert set(upstream_scopes) == set(requested) | {"openid"}
    assert upstream_scopes.count("openid") == 1
    assert transaction["scopes"] == requested
    assert provider._prepare_scopes_for_token_exchange(requested) == upstream_scopes

    client = OAuthClientInformationFull(client_id="public-fixture", redirect_uris=["https://app.example/callback"])
    now = time.time()
    code = ClientCode(
        code="fixture-code",
        client_id=client.client_id,
        redirect_uri=str(client.redirect_uris[0]),
        code_challenge="A" * 43,
        code_challenge_method="S256",
        scopes=requested,
        idp_tokens={
            "access_token": "fixture-upstream",
            "refresh_token": "fixture-refresh",
            "expires_in": 600,
            "scope": idp_grant,
        },
        created_at=now,
        expires_at=now + 60,
    )
    await provider._code_store.put(key=code.code, value=code)
    authorization = await provider.load_authorization_code(client, code.code)
    assert authorization is not None
    tokens = await provider.exchange_authorization_code(client, authorization)
    assert tokens.scope.split() == expected
    assert provider.jwt_issuer.verify_token(tokens.access_token)["scope"].split() == expected
    refresh = await provider.load_refresh_token(client, tokens.refresh_token)
    assert refresh is not None and refresh.scopes == expected

    async def refresh_token(**kwargs):
        assert set(kwargs["scope"].split()) == set(expected) | {"openid"}
        return {
            "access_token": "fixture-refreshed",
            "refresh_token": "fixture-rotated",
            "expires_in": 600,
            "scope": idp_grant,
        }

    @asynccontextmanager
    async def upstream_client():
        yield SimpleNamespace(refresh_token=refresh_token)

    monkeypatch.setattr(provider, "_upstream_oauth_client", upstream_client)
    refreshed = await provider.exchange_refresh_token(client, refresh, expected)
    assert refreshed.scope.split() == expected
    assert provider.jwt_issuer.verify_token(refreshed.access_token)["scope"].split() == expected

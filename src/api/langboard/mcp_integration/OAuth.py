"""Optional native OAuth using FastMCP and existing Langboard identity policy."""

import json
import logging
from contextvars import ContextVar
from urllib.parse import urlsplit
from uuid import uuid4
import anyio
from fastmcp.exceptions import AuthorizationError
from fastmcp.server.auth.oidc_proxy import OIDCProxy
from fastmcp.server.dependencies import get_access_token
from fastmcp.server.middleware import Middleware
from fastmcp.utilities.async_utils import call_sync_fn_in_threadpool
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.domain.models import IdentityProvider
from langboard_shared.domain.services import DomainService
from langboard_shared.Env import Env
from mcp.server.auth.provider import RefreshToken, TokenError
from mcp.shared.auth import OAuthClientInformationFull, OAuthToken
from starlette.routing import Route
from ..middlewares.McpAuthMiddleware import mcp_auth_context


_refresh_scope_limit = ContextVar("native_oauth_refresh_scope_limit", default=None)
DEFAULT_REQUIRED_OAUTH_SCOPE = "mcp:access"
DEFAULT_ACCESS_TOKEN_EXPIRY_SECONDS = 30 * 24 * 60 * 60
DEFAULT_READINESS_TIMEOUT_SECONDS = 8.0


def _split_tokens(raw: str | list[str] | tuple[str, ...] | None) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, (list, tuple)):
        return [str(item).strip() for item in raw if str(item).strip()]
    return [token for token in str(raw).replace(",", " ").split() if token]


def get_oauth_scopes() -> list[str]:
    """Return configured valid OAuth scopes without duplicates."""
    return list(dict.fromkeys(_split_tokens(getattr(Env, "MCP_OAUTH_SCOPES", ""))))


def get_required_oauth_scopes() -> list[str]:
    """Return required OAuth scopes, preserving legacy mcp:access default."""
    configured = _split_tokens(getattr(Env, "MCP_OAUTH_REQUIRED_SCOPES", ""))
    return list(dict.fromkeys(configured)) if configured else [DEFAULT_REQUIRED_OAUTH_SCOPE]


def _parse_extra_authorize_params() -> dict[str, str] | None:
    """Merge generic extra authorize params with optional MCP_OAUTH_PROMPT."""
    params: dict[str, str] = {}
    raw = str(getattr(Env, "MCP_OAUTH_EXTRA_AUTHORIZE_PARAMS", "") or "").strip()
    if raw:
        if raw.startswith("{"):
            parsed = json.loads(raw)
            if not isinstance(parsed, dict):
                raise ValueError("MCP_OAUTH_EXTRA_AUTHORIZE_PARAMS JSON must be an object")
            for key, value in parsed.items():
                k = str(key).strip()
                v = str(value).strip()
                if not k or not v:
                    raise ValueError("MCP_OAUTH_EXTRA_AUTHORIZE_PARAMS entries must be non-empty")
                params[k] = v
        else:
            for item in raw.split(","):
                entry = item.strip()
                if not entry:
                    continue
                if "=" not in entry:
                    raise ValueError("MCP_OAUTH_EXTRA_AUTHORIZE_PARAMS entries must use key=value format")
                key, value = entry.split("=", 1)
                k, v = key.strip(), value.strip()
                if not k or not v:
                    raise ValueError("MCP_OAUTH_EXTRA_AUTHORIZE_PARAMS entries must be non-empty")
                params[k] = v
    prompt = str(getattr(Env, "MCP_OAUTH_PROMPT", "") or "").strip()
    if prompt and "prompt" not in params:
        params["prompt"] = prompt
    return params or None


class LangboardOIDCProxy(OIDCProxy):
    """Keep upstream scopes within the MCP client's verified consent grant."""

    def get_well_known_routes(self, mcp_path: str | None = None) -> list[Route]:
        """Expose RFC 8414/9728 path-aware routes plus root fallbacks for all MCP clients."""
        routes = list(super().get_well_known_routes(mcp_path))
        existing_paths = {route.path for route in routes}
        aliases: list[Route] = []
        for route in routes:
            if (
                route.path.startswith("/.well-known/oauth-authorization-server/")
                and "/.well-known/oauth-authorization-server" not in existing_paths
            ):
                aliases.append(
                    Route(
                        "/.well-known/oauth-authorization-server",
                        endpoint=route.endpoint,
                        methods=route.methods,
                    )
                )
                existing_paths.add("/.well-known/oauth-authorization-server")
            elif (
                route.path.startswith("/.well-known/oauth-protected-resource/")
                and "/.well-known/oauth-protected-resource" not in existing_paths
            ):
                aliases.append(
                    Route(
                        "/.well-known/oauth-protected-resource",
                        endpoint=route.endpoint,
                        methods=route.methods,
                    )
                )
                existing_paths.add("/.well-known/oauth-protected-resource")
        return [*routes, *aliases]

    async def exchange_refresh_token(
        self, client: OAuthClientInformationFull, refresh_token: RefreshToken, scopes: list[str]
    ) -> OAuthToken:
        if not hasattr(self, "_exchange_lock"):
            # ponytail: serialize one provider process; shared atomic claims required before replica scaling.
            self._exchange_lock = anyio.Lock()
        async with self._exchange_lock:
            current = await self.load_refresh_token(client, refresh_token.token)
            if current is None:
                raise TokenError("invalid_grant", "Refresh token was already consumed or expired")
            try:
                granted = self.jwt_issuer.verify_token(current.token, expected_token_use="refresh").get("scope", "")
            except Exception as error:
                raise TokenError("invalid_grant", "Invalid refresh token") from error
            if not isinstance(granted, str):
                raise TokenError("invalid_grant", "Invalid refresh scope grant")
            allowed = set(granted.split()).intersection(current.scopes)
            if not set(scopes).issubset(allowed):
                raise TokenError("invalid_scope", "Refresh scope exceeds the approved grant")
            scope_token = _refresh_scope_limit.set(frozenset(scopes))
            try:
                return await super().exchange_refresh_token(client, current, scopes)
            finally:
                _refresh_scope_limit.reset(scope_token)

    def _translate_scopes_from_idp(self, scopes: list[str]) -> list[str]:
        translated = super()._translate_scopes_from_idp(scopes)
        limit = _refresh_scope_limit.get()
        return translated if limit is None else [scope for scope in translated if scope in limit]

    async def storage_readiness(self, *, timeout=None):
        """Probe the existing encrypted store without touching client credentials."""
        if timeout is None:
            timeout = float(getattr(Env, "MCP_OAUTH_READINESS_TIMEOUT_SECONDS", DEFAULT_READINESS_TIMEOUT_SECONDS))
        if not hasattr(self, "_readiness_lock"):
            self._readiness_lock = anyio.Lock()
        result = {"component": "oauth_storage", "status": "ready"}
        key = str(uuid4())
        collection = "langboard_oauth_readiness"
        payload = {"probe": key}
        try:
            with anyio.fail_after(timeout):
                async with self._readiness_lock:
                    try:
                        await self._client_storage.put(key, payload, collection=collection, ttl=60)
                        if await self._client_storage.get(key, collection=collection) != payload:
                            result.update(status="not_ready", reason="round_trip_mismatch")
                    finally:
                        await self._client_storage.delete(key, collection=collection)
        except TimeoutError:
            result.update(status="not_ready", reason="storage_timeout")
        except OSError:
            result.update(status="not_ready", reason="storage_io_error")
        except Exception:
            result.update(status="not_ready", reason="storage_error")
        state = result.get("reason", "ready")
        if getattr(self, "_readiness_state", None) != state:
            logging.getLogger(__name__).log(
                logging.INFO if state == "ready" else logging.WARNING,
                "Native MCP OAuth storage readiness: %s",
                state,
            )
            self._readiness_state = state
        return result

    async def load_access_token(self, token: str):
        validated = await super().load_access_token(token)
        if validated is None:
            return None
        try:
            granted = self.jwt_issuer.verify_token(token).get("scope", "")
        except Exception:
            return None
        if not isinstance(granted, str):
            return None
        allowed = set(granted.split())
        return validated.model_copy(update={"scopes": [scope for scope in validated.scopes if scope in allowed]})


def create_oauth_provider(*, client_storage=None):
    """Keep provider choice and persistent storage under operator control."""
    if not Env.MCP_OAUTH_ENABLED:
        return None
    for value in (Env.MCP_OAUTH_BASE_URL, Env.MCP_OAUTH_DISCOVERY_URL):
        parsed = urlsplit(value)
        if parsed.scheme != "https" or not parsed.netloc or parsed.username or parsed.password:
            raise ValueError("Native MCP OAuth requires HTTPS public and discovery URLs")
    if not Env.MCP_OAUTH_CLIENT_ID or len(Env.MCP_OAUTH_SIGNING_KEY) < 32:
        raise ValueError("Native MCP OAuth requires a client and stable signing key")
    valid_scopes = get_oauth_scopes()
    required_scopes = get_required_oauth_scopes()
    if not valid_scopes or not set(required_scopes).issubset(valid_scopes):
        raise ValueError(
            f"Native MCP OAuth scopes must include all required scopes: {', '.join(required_scopes)}"
        )
    expiry_seconds = int(
        getattr(Env, "MCP_OAUTH_ACCESS_TOKEN_EXPIRY_SECONDS", DEFAULT_ACCESS_TOKEN_EXPIRY_SECONDS)
    )
    if expiry_seconds < 300:
        raise ValueError("Native MCP OAuth access token expiry must be at least 300 seconds")
    audience = str(getattr(Env, "MCP_OAUTH_AUDIENCE", "") or "").strip() or None
    allowed_redirect_uris = _split_tokens(getattr(Env, "MCP_OAUTH_ALLOWED_REDIRECT_URIS", None)) or None
    return LangboardOIDCProxy(
        config_url=Env.MCP_OAUTH_DISCOVERY_URL,
        client_id=Env.MCP_OAUTH_CLIENT_ID,
        client_secret=Env.MCP_OAUTH_CLIENT_SECRET or None,
        audience=audience,
        base_url=Env.MCP_OAUTH_BASE_URL,
        jwt_signing_key=Env.MCP_OAUTH_SIGNING_KEY,
        fastmcp_access_token_expiry_seconds=expiry_seconds,
        verify_id_token=True,
        required_scopes=required_scopes,
        valid_scopes=valid_scopes,
        allowed_client_redirect_uris=allowed_redirect_uris,
        extra_authorize_params=_parse_extra_authorize_params(),
        require_authorization_consent=True,
        client_storage=client_storage,
    )


def resolve_principal(access_token, service):
    """Resolve verified OIDC claims; never infer identity from names or email."""
    claims = access_token.claims if access_token else None
    issuer = claims.get("iss") if isinstance(claims, dict) else None
    subject = claims.get("sub") if isinstance(claims, dict) else None
    if not isinstance(issuer, str) or not issuer or not isinstance(subject, str) or not subject:
        raise AuthorizationError("A verified OIDC identity is required")
    issuer = issuer.strip().rstrip("/")
    if not issuer:
        raise AuthorizationError("A verified OIDC identity is required")
    user = service.identity_link.get_user_by_provider_external_id(
        IdentityProvider.Oidc, subject, issuer, consistent=True
    )
    require_employee = getattr(Env, "MCP_OAUTH_REQUIRE_EMPLOYEE", False)
    if (
        not user
        and not require_employee
        and getattr(Env, "OIDC_AUTO_LINK_BY_EMAIL", False)
        and claims.get("email_verified") is True
    ):
        email = str(claims.get("email", "")).strip().lower()
        if email:
            user, _ = service.user.get_by_email(email)
            if user and user.activated_at and not user.deleted_at:
                return {
                    "user_or_bot": user,
                    "api_key": None,
                    "transport": "oauth",
                    "collaboration_channel": CollaborationChannel.Mcp,
                }
    if not user or not user.activated_at or user.deleted_at:
        raise AuthorizationError("An active linked user is required")
    if require_employee and service.scim_provisioning.is_employee(user) is not True:
        raise AuthorizationError("Current employee group membership is required")
    return {
        "user_or_bot": user,
        "api_key": None,
        "transport": "oauth",
        "collaboration_channel": CollaborationChannel.Mcp,
    }


class NativeOAuthMiddleware(Middleware):
    """Refresh linked-user status on each authenticated MCP request."""

    async def on_request(self, context, call_next):
        service = DomainService()
        try:
            principal = await call_sync_fn_in_threadpool(resolve_principal, get_access_token(), service)
        finally:
            service.close()
        token = mcp_auth_context.set(principal)
        try:
            return await call_next(context)
        finally:
            mcp_auth_context.reset(token)

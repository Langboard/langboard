"""Optional native OAuth using FastMCP and existing Langboard identity policy."""

import asyncio
import hmac
import html
import json
import logging
import re
import secrets
import threading
import time
from contextvars import ContextVar
from hashlib import sha256
from urllib.parse import urlsplit
from uuid import uuid4
from weakref import WeakKeyDictionary
import anyio
from fastmcp.exceptions import AuthorizationError
from fastmcp.server.auth import AccessToken, TokenVerifier
from fastmcp.server.auth.oauth_proxy import OAuthProxy
from fastmcp.server.auth.oauth_proxy.consent import _consent_state_base_name, _hash_token
from fastmcp.server.auth.oauth_proxy.models import (
    DEFAULT_AUTH_CODE_EXPIRY_SECONDS,
    ClientCode,
    JTIMapping,
    RefreshTokenMetadata,
)
from fastmcp.server.auth.oidc_proxy import OIDCProxy
from fastmcp.server.auth.redirect_validation import build_client_redirect
from fastmcp.server.dependencies import get_access_token
from fastmcp.server.middleware import Middleware
from fastmcp.utilities.async_utils import call_sync_fn_in_threadpool
from fastmcp.utilities.ui import create_secure_html_response
from langboard_shared.core.db import DbSession, SqlBuilder
from langboard_shared.core.db.DbEngine import DbEngine
from langboard_shared.core.security import AuthSecurity
from langboard_shared.core.security.CollaborationChannel import CollaborationChannel
from langboard_shared.domain.models import IdentityProvider, User
from langboard_shared.domain.models.UserSignInHistory import SignInErrorCode
from langboard_shared.domain.services import DomainService
from langboard_shared.Env import Env
from mcp.server.auth.provider import RefreshToken, TokenError
from mcp.shared.auth import OAuthClientInformationFull, OAuthToken
from sqlalchemy import text
from sqlalchemy.exc import OperationalError
from sqlalchemy.pool import StaticPool
from starlette.responses import HTMLResponse, RedirectResponse
from starlette.routing import Route
from ..middlewares.McpAuthMiddleware import mcp_auth_context


_refresh_fence_failure = ContextVar("native_oauth_refresh_fence_failure", default=None)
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

_sqlite_connection_guards = WeakKeyDictionary()
_sqlite_guard_registry_lock = threading.Lock()


class _NativeRefreshConnection:
    def __init__(self, connection, guard):
        self.connection = connection
        self.guard = guard

    def close(self):
        try:
            self.connection.close()
        finally:
            if self.guard is not None:
                self.guard.release()


class _NativeRefreshFence:
    """Own the DB transaction even when cancellation interrupts acquisition."""

    def __init__(self, provider):
        self.provider = provider
        self.connection = None

    @staticmethod
    async def _database_call(function):
        # Uvicorn uses asyncio. Native task.cancel() must also wait for the
        # non-abandonable database operation, not just AnyIO cancel scopes.
        with anyio.CancelScope(shield=True):
            operation = asyncio.create_task(anyio.to_thread.run_sync(function))
            cancelled = False
            while not operation.done():
                try:
                    await asyncio.shield(operation)
                except asyncio.CancelledError:
                    cancelled = True
            result = operation.result()
            if cancelled:
                raise asyncio.CancelledError
            return result

    def _acquire(self):
        self.connection = self.provider._try_refresh_fence()

    async def __aenter__(self):
        try:
            with anyio.fail_after(self.provider._refresh_fence_timeout):
                while self.connection is None:
                    # A shielded handoff never abandons an acquiring database thread.
                    await self._database_call(self._acquire)
                    if self.connection is None:
                        await anyio.sleep(0.01)
                await anyio.lowlevel.checkpoint()
            return self
        except BaseException:
            await self.__aexit__(BaseException, None, None)
            raise

    async def __aexit__(self, error_type, error, traceback):
        if error_type is not None:
            failure = _refresh_fence_failure.get()
            if failure is not None:
                failure.append(True)
        if self.connection is not None:
            try:
                await self._database_call(self.connection.close)
            finally:
                self.connection = None


class _NativeOnlyTokenVerifier(TokenVerifier):
    """Fail-closed placeholder verifier for deployments running without an external SSO IdP."""

    async def verify_token(self, token: str) -> AccessToken | None:
        return None


def _authenticate_native_user(email: str, password: str, ip_address: str | None) -> User | None:
    """Authenticate an active Langboard native user using the same password/activation policy as AuthApi."""
    normalized_email = (email or "").strip()
    if not normalized_email or not password:
        return None
    service = DomainService()
    try:
        user, subemail = service.user.get_by_email(normalized_email)
        if not user or user.deleted_at:
            return None
        if subemail and not subemail.verified_at:
            service.user.log_sign_in(
                user=user, is_success=False, ip_address=ip_address, error_code=SignInErrorCode.EmailNotVerified
            )
            return None
        if not user.check_password(password):
            service.user.log_sign_in(
                user=user, is_success=False, ip_address=ip_address, error_code=SignInErrorCode.InvalidPassword
            )
            return None
        if not user.activated_at:
            service.user.log_sign_in(
                user=user, is_success=False, ip_address=ip_address, error_code=SignInErrorCode.AccountNotActivated
            )
            return None
        service.user.log_sign_in(user=user, is_success=True, ip_address=ip_address)
        return user
    finally:
        service.close()


def _load_active_native_user(user_id: int, expected_auth_version: int) -> User | None:
    """Read native user status from primary DB and verify password/session version."""
    with DbSession.use(readonly=False) as db:
        user = db.exec(
            SqlBuilder.select.table(User).where(User.id == user_id).execution_options(populate_existing=True)
        ).first()
    if not user or not user.activated_at or user.deleted_at:
        return None
    if int(user.auth_version) != int(expected_auth_version):
        return None
    return user


def _inject_native_login_html(
    consent_html: str,
    *,
    txn_id: str,
    csrf_token: str,
    sso_enabled: bool,
    error_message: str | None = None,
) -> str:
    """Augment FastMCP's CSP-safe consent HTML with native email/password sign-in."""
    error_block = (
        f'<div style="margin:12px 0;padding:10px 12px;border-radius:8px;background:#fef2f2;'
        f'border:1px solid #fecaca;color:#991b1b;font-size:13px;">{html.escape(error_message)}</div>'
        if error_message
        else ""
    )
    fields_html = (
        f"{error_block}"
        '<div style="display:flex;flex-direction:column;gap:8px;margin:12px 0;text-align:left;">'
        '<label style="font-size:12px;font-weight:600;color:#374151;">Email'
        '<input type="email" name="email" required autocomplete="username" '
        'style="width:100%;box-sizing:border-box;margin-top:4px;padding:8px 10px;'
        'border:1px solid #d1d5db;border-radius:6px;font-size:14px;" /></label>'
        '<label style="font-size:12px;font-weight:600;color:#374151;">Password'
        '<input type="password" name="password" required autocomplete="current-password" '
        'style="width:100%;box-sizing:border-box;margin-top:4px;padding:8px 10px;'
        'border:1px solid #d1d5db;border-radius:6px;font-size:14px;" /></label>'
        "</div>"
    )
    if sso_enabled:
        native_section = (
            '<div style="margin-top:18px;padding-top:16px;border-top:1px solid #e5e7eb;">'
            '<div style="font-size:13px;font-weight:600;color:#374151;margin-bottom:6px;">'
            "External / Native Account Sign-In</div>"
            '<form id="nativeLoginForm" method="POST" action="">'
            f'<input type="hidden" name="txn_id" value="{html.escape(txn_id, quote=True)}" />'
            f'<input type="hidden" name="csrf_token" value="{html.escape(csrf_token, quote=True)}" />'
            f"{fields_html}"
            '<div class="button-group">'
            '<button type="submit" name="action" value="native_login" class="btn-approve">'
            "Sign in with Email &amp; Password</button>"
            "</div>"
            "</form>"
            "</div>"
        )
        return consent_html.replace("</form>", "</form>" + native_section, 1)

    # Pure native mode (no external SSO configured): replace SSO approve button with email/password + Allow Access.
    approve_pattern = re.compile(
        r'<button[^>]*name="action"[^>]*value="approve"[^>]*>.*?</button>',
        re.DOTALL,
    )
    native_button = (
        '<button type="submit" name="action" value="native_login" class="btn-approve">Allow Access</button>'
    )
    updated = approve_pattern.sub(native_button, consent_html, count=1)
    return updated.replace('<div class="button-group">', fields_html + '<div class="button-group">', 1)


class _LangboardOAuthMixin:
    """Shared OAuth 2.1 behavior for Hybrid (SSO + Native) and Pure Native Langboard servers."""

    _sso_enabled: bool = True
    _refresh_fence_timeout = 5.0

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

    async def _show_consent_page(self, request, *, error_message: str | None = None):
        response = await super()._show_consent_page(request)
        if not isinstance(response, HTMLResponse) or response.status_code != 200:
            return response
        body = response.body.decode("utf-8", errors="replace")
        txn_match = re.search(r'name="txn_id"\s+value="([^"]+)"', body)
        csrf_match = re.search(r'name="csrf_token"\s+value="([^"]+)"', body)
        if not txn_match or not csrf_match:
            return response
        augmented = _inject_native_login_html(
            body,
            txn_id=html.unescape(txn_match.group(1)),
            csrf_token=html.unescape(csrf_match.group(1)),
            sso_enabled=self._sso_enabled,
            error_message=error_message,
        )
        new_response = create_secure_html_response(augmented)
        for header_name, header_value in response.raw_headers:
            if header_name.lower() == b"set-cookie":
                new_response.raw_headers.append((header_name, header_value))
        return new_response

    async def _verify_consent_csrf(self, request, txn_id: str, txn_model, csrf_token: str) -> tuple[bool, int]:
        csrf_record = await self._consent_csrf_store.get(key=_hash_token(csrf_token)) if csrf_token else None
        if csrf_record is not None:
            legacy_csrf = False
            csrf_valid = hmac.compare_digest(csrf_record.txn_id, txn_id) and time.time() <= csrf_record.expires_at
        else:
            stored = txn_model.csrf_token
            csrf_valid = bool(csrf_token and stored) and (
                hmac.compare_digest(stored or "", csrf_token) and time.time() <= (txn_model.csrf_expires_at or 0)
            )
            legacy_csrf = csrf_valid
        if not csrf_valid:
            return False, 400
        if legacy_csrf:
            cookie_ok = csrf_token in self._decode_list_cookie(request, "MCP_CONSENT_STATE")
        else:
            entry = self._read_consent_state_cookies(request).get(
                self._cookie_name(_consent_state_base_name(csrf_token))
            )
            cookie_ok = entry is not None and hmac.compare_digest(entry[0], txn_id)
        if not cookie_ok:
            return False, 403
        return True, 200

    async def _submit_consent(self, request):
        form = await request.form()
        action = str(form.get("action", ""))
        if action != "native_login":
            if action == "approve" and not self._sso_enabled:
                return create_secure_html_response(
                    "<h1>Error</h1><p>External SSO is not configured on this server</p>", status_code=400
                )
            return await super()._submit_consent(request)

        txn_id = str(form.get("txn_id", ""))
        csrf_token = str(form.get("csrf_token", ""))
        if not txn_id:
            return create_secure_html_response(
                "<h1>Error</h1><p>Invalid or expired transaction</p>", status_code=400
            )
        txn_model = await self._transaction_store.get(key=txn_id)
        if not txn_model:
            return create_secure_html_response(
                "<h1>Error</h1><p>Invalid or expired transaction</p>", status_code=400
            )
        csrf_ok, status_code = await self._verify_consent_csrf(request, txn_id, txn_model, csrf_token)
        if not csrf_ok:
            msg = (
                "Authorization session mismatch. Please try authenticating again."
                if status_code == 403
                else "Invalid or expired consent token"
            )
            return create_secure_html_response(f"<h1>Error</h1><p>{msg}</p>", status_code=status_code)

        email = str(form.get("email", ""))
        password = str(form.get("password", ""))
        ip_address = AuthSecurity.get_client_ip(request.headers)
        user = await call_sync_fn_in_threadpool(_authenticate_native_user, email, password, ip_address)
        if user is None:
            # Re-render consent page with fresh CSRF token so the user can retry immediately.
            return await self._show_consent_page(
                request,
                error_message="Invalid email or password, or account is not active.",
            )

        txn = txn_model.model_dump()
        if not self._validate_client_redirect_uri(txn["client_redirect_uri"]):
            return create_secure_html_response("<h1>Error</h1><p>Invalid redirect URI</p>", status_code=400)

        client_code = secrets.token_urlsafe(32)
        code_expires_at = int(time.time() + DEFAULT_AUTH_CODE_EXPIRY_SECONDS)
        scopes = list(txn.get("scopes") or [])
        expiry_seconds = int(
            getattr(self, "_fastmcp_access_token_expiry_seconds", DEFAULT_ACCESS_TOKEN_EXPIRY_SECONDS)
        )
        idp_tokens = {
            "access_token": f"langboard-native:{int(user.id)}:{int(user.auth_version)}",
            "token_type": "Bearer",
            "expires_in": expiry_seconds,
            "refresh_token": f"langboard-native-refresh:{secrets.token_urlsafe(24)}",
            "scope": " ".join(scopes),
            "langboard_native_auth": True,
            "langboard_native_user_id": int(user.id),
            "langboard_native_auth_version": int(user.auth_version),
        }
        await self._code_store.put(
            key=client_code,
            value=ClientCode(
                code=client_code,
                client_id=txn["client_id"],
                redirect_uri=txn["client_redirect_uri"],
                code_challenge=txn["code_challenge"],
                code_challenge_method=txn["code_challenge_method"],
                scopes=scopes,
                idp_tokens=idp_tokens,
                expires_at=code_expires_at,
                created_at=time.time(),
            ),
            ttl=DEFAULT_AUTH_CODE_EXPIRY_SECONDS,
        )
        await self._transaction_store.delete(key=txn_id)
        callback_url = build_client_redirect(
            txn["client_redirect_uri"],
            {"code": client_code, "state": txn.get("client_state") or ""},
            iss=str(self.issuer_url),
        )
        response = RedirectResponse(url=callback_url, status_code=302)
        self._clear_consent_binding_cookie(request, response, txn_id)
        return response

    def _refresh_fence_key(self):
        namespace = "\0".join(
            (
                "langboard-native-oauth",
                str(self.base_url).rstrip("/"),
                getattr(self, "_upstream_client_id", "local"),
                getattr(self, "_upstream_token_endpoint", "local"),
            )
        )
        return int.from_bytes(sha256(namespace.encode()).digest()[:8], "big", signed=True)

    def _try_refresh_fence(self):
        """Attempt once without waiting in a database thread; caller owns the connection."""
        engine = DbEngine.get_main_engine()
        guard = None
        # StaticPool shares one DBAPI connection. Prevent another OAuth checkout
        # from rolling back that same connection while its owner holds the fence.
        if engine.dialect.name == "sqlite" and isinstance(engine.pool, StaticPool):
            with _sqlite_guard_registry_lock:
                guard = _sqlite_connection_guards.setdefault(engine, threading.Lock())
            if not guard.acquire(blocking=False):
                return None
        connection = None
        try:
            connection = engine.connect()
            dialect = connection.dialect.name
            if dialect == "postgresql":
                acquired = connection.execute(
                    text("SELECT pg_try_advisory_xact_lock(:key)"),
                    {"key": self._refresh_fence_key()},
                ).scalar_one()
            elif dialect == "sqlite":
                timeout = connection.exec_driver_sql("PRAGMA busy_timeout").scalar_one()
                try:
                    connection.exec_driver_sql("PRAGMA busy_timeout=0")
                    connection.exec_driver_sql("BEGIN IMMEDIATE")
                    acquired = True
                except OperationalError as error:
                    if "locked" not in str(error.orig).lower():
                        raise
                    acquired = False
                finally:
                    connection.exec_driver_sql(f"PRAGMA busy_timeout={int(timeout)}")
            else:
                raise RuntimeError("Native OAuth refresh supports PostgreSQL and SQLite")
            if acquired:
                return _NativeRefreshConnection(connection, guard)
        except BaseException:
            try:
                if connection is not None:
                    connection.close()
            finally:
                if guard is not None:
                    guard.release()
            raise
        try:
            connection.close()
        finally:
            if guard is not None:
                guard.release()
        return None

    def _refresh_fence(self):
        return _NativeRefreshFence(self)

    def _get_refresh_lock(self, token_id):
        # FastMCP enters this before its authoritative upstream-token reread.
        return self._refresh_fence()

    async def exchange_refresh_token(
        self, client: OAuthClientInformationFull, refresh_token: RefreshToken, scopes: list[str]
    ) -> OAuthToken:
        async with self._refresh_fence():
            current = await self.load_refresh_token(client, refresh_token.token)
            if current is None:
                raise TokenError("invalid_grant", "Refresh token was already consumed or expired")
            try:
                payload = self.jwt_issuer.verify_token(current.token, expected_token_use="refresh")
                granted = payload.get("scope", "")
                refresh_jti = payload.get("jti")
            except Exception as error:
                raise TokenError("invalid_grant", "Invalid refresh token") from error
            if not isinstance(granted, str):
                raise TokenError("invalid_grant", "Invalid refresh scope grant")
            allowed = set(granted.split()).intersection(current.scopes)
            if not set(scopes).issubset(allowed):
                raise TokenError("invalid_scope", "Refresh scope exceeds the approved grant")

            # Native Langboard account refresh: rotate tokens directly without external IdP.
            if isinstance(refresh_jti, str) and refresh_jti:
                jti_mapping = await self._jti_mapping_store.get(key=refresh_jti)
                if jti_mapping is not None:
                    upstream = await self._upstream_token_store.get(key=jti_mapping.upstream_token_id)
                    raw = (upstream.raw_token_data or {}) if upstream is not None else {}
                    if raw.get("langboard_native_auth") is True:
                        user = await call_sync_fn_in_threadpool(
                            _load_active_native_user,
                            int(raw["langboard_native_user_id"]),
                            int(raw["langboard_native_auth_version"]),
                        )
                        if user is None:
                            raise TokenError("invalid_grant", "Account is inactive or credentials changed")
                        refreshed_scopes = list(scopes)
                        access_ttl = int(
                            getattr(self, "_fastmcp_access_token_expiry_seconds", DEFAULT_ACCESS_TOKEN_EXPIRY_SECONDS)
                        )
                        refresh_ttl = max(access_ttl, 30 * 24 * 60 * 60)
                        new_access_jti = secrets.token_urlsafe(32)
                        new_refresh_jti = secrets.token_urlsafe(32)
                        new_access = self.jwt_issuer.issue_access_token(
                            client_id=client.client_id,
                            scopes=refreshed_scopes,
                            jti=new_access_jti,
                            expires_in=access_ttl,
                        )
                        new_refresh = self.jwt_issuer.issue_refresh_token(
                            client_id=client.client_id,
                            scopes=refreshed_scopes,
                            jti=new_refresh_jti,
                            expires_in=refresh_ttl,
                        )
                        now = time.time()
                        await self._jti_mapping_store.put(
                            key=new_access_jti,
                            value=JTIMapping(
                                jti=new_access_jti,
                                upstream_token_id=upstream.upstream_token_id,
                                created_at=now,
                            ),
                            ttl=access_ttl,
                        )
                        await self._jti_mapping_store.put(
                            key=new_refresh_jti,
                            value=JTIMapping(
                                jti=new_refresh_jti,
                                upstream_token_id=upstream.upstream_token_id,
                                created_at=now,
                            ),
                            ttl=refresh_ttl,
                        )
                        await self._jti_mapping_store.delete(key=refresh_jti)
                        await self._refresh_token_store.put(
                            key=_hash_token(new_refresh),
                            value=RefreshTokenMetadata(
                                client_id=client.client_id,
                                scopes=refreshed_scopes,
                                expires_at=int(now + refresh_ttl),
                                created_at=now,
                            ),
                            ttl=refresh_ttl,
                        )
                        await self._refresh_token_store.delete(key=_hash_token(current.token))
                        return OAuthToken(
                            access_token=new_access,
                            token_type="Bearer",
                            expires_in=access_ttl,
                            refresh_token=new_refresh,
                            scope=" ".join(refreshed_scopes),
                        )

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
        try:
            signed = self.jwt_issuer.verify_token(token)
            granted = signed.get("scope", "")
            client_id = signed.get("client_id")
            jti = signed.get("jti")
        except Exception:
            return None
        if not isinstance(granted, str) or not isinstance(client_id, str) or not client_id:
            return None

        # Native Langboard account tokens do not call an external IdP.
        if isinstance(jti, str) and jti:
            jti_mapping = await self._jti_mapping_store.get(key=jti)
            if jti_mapping is not None:
                upstream = await self._upstream_token_store.get(key=jti_mapping.upstream_token_id)
                raw = (upstream.raw_token_data or {}) if upstream is not None else {}
                if raw.get("langboard_native_auth") is True:
                    scopes = granted.split()
                    return AccessToken(
                        token=token,
                        client_id=client_id,
                        scopes=scopes,
                        expires_at=int(signed["exp"]) if signed.get("exp") else None,
                        claims={
                            "langboard_native_auth": True,
                            "langboard_native_user_id": int(raw["langboard_native_user_id"]),
                            "langboard_native_auth_version": int(raw["langboard_native_auth_version"]),
                            "langboard_native_client_id": client_id,
                        },
                    )

        if not self._sso_enabled:
            return None

        failure = []
        marker = _refresh_fence_failure.set(failure)
        try:
            validated = await super().load_access_token(token)
        finally:
            _refresh_fence_failure.reset(marker)
        if failure or validated is None:
            return None
        allowed = set(granted.split())
        return validated.model_copy(
            update={
                "client_id": client_id,
                "claims": {**(validated.claims or {}), "langboard_native_client_id": client_id},
                "scopes": [scope for scope in validated.scopes if scope in allowed],
            }
        )


class LangboardOIDCProxy(_LangboardOAuthMixin, OIDCProxy):
    """Hybrid OAuth 2.1 server supporting both external OIDC SSO and native email/password sign-in."""

    _sso_enabled = True


class LangboardLocalOAuthProxy(_LangboardOAuthMixin, OAuthProxy):
    """Pure native OAuth 2.1 server for Langboard deployments without an external SSO IdP."""

    _sso_enabled = False


def create_oauth_provider(*, client_storage=None):
    """Keep provider choice and persistent storage under operator control."""
    if not Env.MCP_OAUTH_ENABLED:
        return None
    base_parsed = urlsplit(Env.MCP_OAUTH_BASE_URL)
    if base_parsed.scheme != "https" or not base_parsed.netloc or base_parsed.username or base_parsed.password:
        raise ValueError("Native MCP OAuth requires an HTTPS public base URL")
    if len(Env.MCP_OAUTH_SIGNING_KEY) < 32:
        raise ValueError("Native MCP OAuth requires a stable signing key of at least 32 characters")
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
    allowed_redirect_uris = _split_tokens(getattr(Env, "MCP_OAUTH_ALLOWED_REDIRECT_URIS", None)) or None

    discovery_url = (Env.MCP_OAUTH_DISCOVERY_URL or "").strip()
    if not discovery_url:
        # Pure native Langboard deployment without external SSO IdP.
        base = Env.MCP_OAUTH_BASE_URL.rstrip("/")
        return LangboardLocalOAuthProxy(
            upstream_authorization_endpoint=f"{base}/_local_unused_authorize",
            upstream_token_endpoint=f"{base}/_local_unused_token",
            upstream_client_id="langboard-local-native",
            upstream_client_secret=None,
            token_verifier=_NativeOnlyTokenVerifier(required_scopes=required_scopes),
            base_url=Env.MCP_OAUTH_BASE_URL,
            jwt_signing_key=Env.MCP_OAUTH_SIGNING_KEY,
            fastmcp_access_token_expiry_seconds=expiry_seconds,
            valid_scopes=valid_scopes,
            allowed_client_redirect_uris=allowed_redirect_uris,
            require_authorization_consent=True,
            client_storage=client_storage,
        )

    disc_parsed = urlsplit(discovery_url)
    if disc_parsed.scheme != "https" or not disc_parsed.netloc or disc_parsed.username or disc_parsed.password:
        raise ValueError("Native MCP OAuth requires HTTPS public and discovery URLs")
    if not Env.MCP_OAUTH_CLIENT_ID:
        raise ValueError("Native MCP OAuth requires a client ID when SSO discovery is configured")
    audience = str(getattr(Env, "MCP_OAUTH_AUDIENCE", "") or "").strip() or None
    return LangboardOIDCProxy(
        config_url=discovery_url,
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


def create_customer_oauth_provider(*, client_storage=None):
    """Public native OAuth 2.1 provider for Langboard Customer (/mcp/customer).

    Uses pure native Langboard email/password authentication so external customers
    outside the organization's internal SSO can sign in directly.
    """
    if not Env.MCP_OAUTH_ENABLED:
        return None
    base_parsed = urlsplit(Env.MCP_OAUTH_BASE_URL)
    if base_parsed.scheme != "https" or not base_parsed.netloc or base_parsed.username or base_parsed.password:
        raise ValueError("Native MCP OAuth requires an HTTPS public base URL")
    if len(Env.MCP_OAUTH_SIGNING_KEY) < 32:
        raise ValueError("Native MCP OAuth requires a stable signing key of at least 32 characters")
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
    allowed_redirect_uris = _split_tokens(getattr(Env, "MCP_OAUTH_ALLOWED_REDIRECT_URIS", None)) or None

    raw_base = Env.MCP_OAUTH_BASE_URL.rstrip("/")
    if raw_base.endswith("/mcp/oauth"):
        customer_base = raw_base[: -len("/mcp/oauth")] + "/mcp/customer"
    else:
        customer_base = f"{base_parsed.scheme}://{base_parsed.netloc}/mcp/customer"

    return LangboardLocalOAuthProxy(
        upstream_authorization_endpoint=f"{customer_base}/_local_unused_authorize",
        upstream_token_endpoint=f"{customer_base}/_local_unused_token",
        upstream_client_id="langboard-customer-native",
        upstream_client_secret=None,
        token_verifier=_NativeOnlyTokenVerifier(required_scopes=required_scopes),
        base_url=customer_base,
        jwt_signing_key=Env.MCP_OAUTH_SIGNING_KEY,
        fastmcp_access_token_expiry_seconds=expiry_seconds,
        valid_scopes=valid_scopes,
        allowed_client_redirect_uris=allowed_redirect_uris,
        require_authorization_consent=True,
        client_storage=client_storage,
    )


def resolve_principal(access_token, service, check_employee_policy=True):
    """Resolve verified native or OIDC claims; never infer identity from names or email."""
    claims = access_token.claims if access_token else None
    if not isinstance(claims, dict):
        raise AuthorizationError("A verified identity is required")
    client_id = claims.get("langboard_native_client_id")
    if not isinstance(client_id, str) or not client_id or client_id != access_token.client_id:
        raise AuthorizationError("A verified native OAuth client is required")

    if claims.get("langboard_native_auth") is True:
        user_id = claims.get("langboard_native_user_id")
        auth_version = claims.get("langboard_native_auth_version")
        if not isinstance(user_id, int) or not isinstance(auth_version, int):
            raise AuthorizationError("A verified native user identity is required")
        user = _load_active_native_user(user_id, auth_version)
        if not user:
            raise AuthorizationError("An active native user is required")
    else:
        issuer = claims.get("iss")
        subject = claims.get("sub")
        if not isinstance(issuer, str) or not issuer or not isinstance(subject, str) or not subject:
            raise AuthorizationError("A verified OIDC identity is required")
        issuer = issuer.strip().rstrip("/")
        if not issuer:
            raise AuthorizationError("A verified OIDC identity is required")
        user = service.identity_link.get_user_by_provider_external_id(
            IdentityProvider.Oidc, subject, issuer, consistent=True
        )
        if not user or not user.activated_at or user.deleted_at:
            raise AuthorizationError("An active linked user is required")

    if (
        check_employee_policy
        and getattr(Env, "MCP_OAUTH_REQUIRE_EMPLOYEE", False)
        and service.scim_provisioning.is_employee(user) is not True
    ):
        raise AuthorizationError("Current employee group membership is required")

    from langboard_shared.domain.services.NativeMcpConsent import connect_native_client

    connection = connect_native_client(user, client_id)
    return {
        "native_connection_id": connection.id,
        "user_or_bot": user,
        "api_key": None,
        "transport": "oauth",
        "collaboration_channel": CollaborationChannel.Mcp,
    }


class NativeOAuthMiddleware(Middleware):
    """Refresh linked-user status on each authenticated MCP request."""

    def __init__(self, *, check_employee_policy: bool = True):
        self._check_employee_policy = check_employee_policy

    async def on_request(self, context, call_next):
        service = DomainService()
        try:
            principal = await call_sync_fn_in_threadpool(
                resolve_principal, get_access_token(), service, self._check_employee_policy
            )
        finally:
            service.close()
        token = mcp_auth_context.set(principal)
        try:
            return await call_next(context)
        finally:
            mcp_auth_context.reset(token)

"""Identity proof authenticates the credential owner, never an inferred account."""

import base64
import hashlib
import json
from contextlib import contextmanager
from datetime import datetime, timezone
from types import SimpleNamespace
from uuid import uuid4
import jwt
import pytest
import sqlalchemy as sa
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric.ed25519 import Ed25519PrivateKey
from cryptography.hazmat.primitives.asymmetric.rsa import generate_private_key
from fastmcp.exceptions import AuthorizationError
from jwt.algorithms import RSAAlgorithm
from langboard.mcp_tools import EmployeeIdentityMcp as proof
from langboard.middlewares.McpAuthMiddleware import mcp_auth_context
from langboard_shared.core.db import DbSession
from langboard_shared.core.security import OidcClient
from langboard_shared.domain.models import Bot, IdentityProvider, User, UserIdentityLink
from langboard_shared.Env import Env
from langboard_shared.helpers.MiddlewareHelper import MiddlewareHelper
from langboard_shared.security import Auth, OidcMcpIdentity
from langboard_shared.security import OidcMcpIdentity as identity
from langboard_shared.security.OidcMcpIdentity import resolve_oidc_mcp_identity
from sqlalchemy.orm import Session


ISSUER = "https://identity.example/realm"


@pytest.fixture(autouse=True)
def proof_configuration(monkeypatch):
    monkeypatch.setattr(type(Env), "IDENTITY_PROOF_ISSUER", property(lambda _: "https://proof.example"))
    monkeypatch.setattr(type(Env), "IDENTITY_PROOF_AUDIENCE", property(lambda _: "example-relying-party"))


def test_production_signer_derives_public_jwks_from_pem(monkeypatch, tmp_path):
    key = Ed25519PrivateKey.generate()
    path = tmp_path / "signer.pem"
    path.write_bytes(
        key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption())
    )
    monkeypatch.setattr(type(Env), "IDENTITY_PROOF_SIGNING_KEY_PATH", property(lambda _: str(path)))
    monkeypatch.setattr(type(Env), "IDENTITY_PROOF_ISSUER", property(lambda _: "https://proof.example"))
    monkeypatch.setattr(type(Env), "IDENTITY_PROOF_AUDIENCE", property(lambda _: "example-relying-party"))
    public = key.public_key().public_bytes(serialization.Encoding.Raw, serialization.PublicFormat.Raw)
    jwk = proof.employee_identity_jwks()["keys"][0]
    assert jwk["x"] == base64.urlsafe_b64encode(public).rstrip(b"=").decode("ascii")
    assert jwk["kid"] == hashlib.sha256(public).hexdigest()[:32]
    restored = jwt.PyJWK.from_dict(jwk).key
    restored.verify(key.sign(b"proof-boundary"), b"proof-boundary")


@pytest.mark.parametrize("case", ["unconfigured", "missing", "malformed", "encrypted", "rsa"])
def test_production_signer_rejects_unusable_keys(monkeypatch, tmp_path, case):
    path = tmp_path / "signer.pem"
    if case == "malformed":
        path.write_bytes(b"not a PEM key")
    elif case in {"encrypted", "rsa"}:
        key = Ed25519PrivateKey.generate() if case == "encrypted" else generate_private_key(65537, 2048)
        encryption = (
            serialization.BestAvailableEncryption(b"fixture") if case == "encrypted" else serialization.NoEncryption()
        )
        path.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, encryption))
    configured = "" if case == "unconfigured" else str(path)
    monkeypatch.setattr(type(Env), "IDENTITY_PROOF_SIGNING_KEY_PATH", property(lambda _: configured))
    with pytest.raises((RuntimeError, FileNotFoundError, ValueError, TypeError)):
        proof.employee_identity_jwks()


@pytest.mark.parametrize("case", ["oidc", "disabled", "invalid", "native", "api_key", "bot"])
def test_validate_auth_preserves_native_credentials_and_gates_oidc(monkeypatch, case):
    user = User.model_construct(id=123)
    bot = Bot.model_construct(id=456)
    calls = []
    claims = {"iss": ISSUER, "sub": "verified-user"}

    def resolve(token):
        calls.append(token)
        if case == "invalid":
            raise PermissionError("invalid OIDC credential")
        return user, claims

    if case != "disabled":
        monkeypatch.setattr(
            MiddlewareHelper, "_validate_oidc_user", lambda _: pytest.fail("MCP must not retry general bearer auth")
        )
    monkeypatch.setattr(OidcMcpIdentity, "resolve_oidc_mcp_identity", resolve)
    monkeypatch.setattr(Auth, "validate", lambda _: user if case == "native" else 401)
    monkeypatch.setattr(Auth, "validate_user_by_api_key", lambda _, client_ip=None: (user, "fixture-api-key"))
    monkeypatch.setattr(Auth, "validate_user_by_api_token", lambda _: 401)
    monkeypatch.setattr(Auth, "validate_bot", lambda _, client_ip=None: bot)
    headers = [(b"authorization", b"Bearer fixture-token")]
    if case == "api_key":
        headers.append((b"x-api-key", b"fixture-api-key"))
    if case == "bot":
        headers.append((b"x-api-token", b"fixture-bot-token"))
    scope = {"type": "http", "headers": headers, "oidc_claims": {"sub": "stale"}}
    result = MiddlewareHelper.validate_auth(scope, allow_oidc=case != "disabled")
    if case == "oidc":
        assert result is user and scope["oidc_claims"] is claims
        assert calls == ["fixture-token"]
    elif case == "invalid":
        assert result == 401 and "oidc_claims" not in scope
        assert calls == ["fixture-token"]
    else:
        assert result is (bot if case == "bot" else user) if case != "disabled" else result == 401
        assert "oidc_claims" not in scope and not calls


def configure(monkeypatch):
    monkeypatch.setattr(type(Env), "OIDC_ISSUER", property(lambda _: ISSUER))
    monkeypatch.setattr(type(Env), "OIDC_RESOURCE_AUDIENCE", property(lambda _: "langboard-api"))


@pytest.mark.parametrize(
    "case",
    [
        "valid",
        "api_key",
        "no_claims",
        "wrong_user",
        "wrong_link",
        "inactive",
        "expired",
        "wrong_audience",
        "wrong_issuer",
    ],
)
def test_identity_proof_is_scoped_and_bounded(monkeypatch, case):
    configure(monkeypatch)
    key = Ed25519PrivateKey.generate()
    monkeypatch.setattr(proof, "identity_signer", lambda: (key, "public", "test"))
    user = SimpleNamespace(id=123)
    now = int(datetime.now(timezone.utc).timestamp())
    claims = {"iss": ISSUER, "sub": "keycloak-user", "aud": "langboard-api", "exp": now + 30}
    link = SimpleNamespace(user_id=123, issuer=ISSUER, external_id="keycloak-user")
    active = SimpleNamespace(id=123, activated_at=object(), deleted_at=None)
    context = {"user_or_bot": user, "api_key": None, "oidc_claims": claims}
    if case == "api_key":
        context["api_key"] = object()
    if case == "no_claims":
        context["oidc_claims"] = None
    if case == "wrong_user":
        context["user_or_bot"] = SimpleNamespace(id=456)
    if case == "wrong_link":
        link.external_id = "other-user"
    if case == "inactive":
        active.activated_at = None
    if case == "expired":
        claims["exp"] = now - 1
    if case == "wrong_audience":
        claims["aud"] = "other-api"
    if case == "wrong_issuer":
        claims["iss"] = "https://evil.example"
    service = SimpleNamespace(
        user=SimpleNamespace(get_by_id_like=lambda _: active),
        identity_link=SimpleNamespace(
            get_by_provider_external_id=lambda provider, subject, issuer: link
            if issuer == ISSUER and subject == "keycloak-user"
            else None
        ),
    )

    def current_identity(_claims):
        if not active.activated_at or link.external_id != _claims.get("sub") or link.issuer != _claims.get("iss"):
            raise PermissionError("Current identity unavailable")
        return active

    monkeypatch.setattr(proof, "current_oidc_user", current_identity)
    nonce = str(uuid4())
    token = mcp_auth_context.set(context)
    try:
        if case != "valid":
            with pytest.raises(AuthorizationError):
                proof.get_employee_identity_proof(user, service, nonce)
            return
        result = proof.get_employee_identity_proof(user, service, nonce)
        decoded = jwt.decode(
            result.attestation,
            key.public_key(),
            algorithms=["EdDSA"],
            issuer=Env.IDENTITY_PROOF_ISSUER,
            audience=Env.IDENTITY_PROOF_AUDIENCE,
        )
        assert decoded["oidc_sub"] == "keycloak-user"
        assert decoded["sub"] == "123"
        assert decoded["request_nonce"] == nonce
        assert decoded["exp"] == claims["exp"]
        assert "email" not in decoded
    finally:
        mcp_auth_context.reset(token)


@pytest.mark.parametrize("required", [False, True])
@pytest.mark.parametrize("membership", ["employee", "non-member", "unclassified", "unavailable"])
def test_identity_proof_requires_current_employee_only_where_the_installation_asks(monkeypatch, required, membership):
    """Entrance no longer checks employment, so the proof itself does where it is required."""
    configure(monkeypatch)
    monkeypatch.setattr(type(Env), "MCP_OAUTH_REQUIRE_EMPLOYEE", property(lambda _: required))
    key = Ed25519PrivateKey.generate()
    monkeypatch.setattr(proof, "identity_signer", lambda: (key, "public", "test"))
    user = SimpleNamespace(id=123)
    active = SimpleNamespace(id=123, activated_at=object(), deleted_at=None)
    claims = {
        "iss": ISSUER,
        "sub": "keycloak-user",
        "aud": "langboard-api",
        "exp": int(datetime.now(timezone.utc).timestamp()) + 30,
    }
    checks = []
    results = {"employee": True, "non-member": False, "unclassified": None}
    service = SimpleNamespace(
        identity_link=SimpleNamespace(
            get_by_provider_external_id=lambda provider, subject, issuer: SimpleNamespace(
                user_id=123, issuer=ISSUER, external_id="keycloak-user"
            )
        )
    )
    if membership != "unavailable":
        service.scim_provisioning = SimpleNamespace(
            is_employee=lambda actor: checks.append(actor) or results[membership]
        )
    monkeypatch.setattr(proof, "current_oidc_user", lambda _claims: active)
    token = mcp_auth_context.set({"user_or_bot": user, "api_key": None, "oidc_claims": claims})
    try:
        if required and membership != "employee":
            with pytest.raises(AuthorizationError, match="Current employee group membership"):
                proof.get_employee_identity_proof(user, service, str(uuid4()))
        else:
            assert proof.get_employee_identity_proof(user, service, str(uuid4())).attestation
        # Where it is not required, employment is never even consulted.
        assert checks == ([user] if required and membership != "unavailable" else [])
    finally:
        mcp_auth_context.reset(token)


@pytest.mark.parametrize(
    "overrides", [{}, {"aud": "other-api"}, {"iss": "https://evil.example"}, {"exp": 1}, {"typ": "ID"}]
)
def test_native_oidc_access_validation_rejects_wrong_credential(monkeypatch, overrides):
    configure(monkeypatch)
    monkeypatch.setattr(type(Env), "OIDC_BEARER_ENABLED", property(lambda _: True))
    key = generate_private_key(public_exponent=65537, key_size=2048)
    monkeypatch.setattr(OidcClient, "is_enabled", lambda: True)
    monkeypatch.setattr(OidcClient, "get_discovery", lambda: {"issuer": ISSUER})

    monkeypatch.setattr(OidcClient, "_find_jwk", lambda _: json.loads(RSAAlgorithm.to_jwk(key.public_key())))
    now = int(datetime.now(timezone.utc).timestamp())
    claims = {
        "iss": ISSUER,
        "sub": "keycloak-user",
        "aud": "langboard-api",
        "exp": now + 60,
        "iat": now,
        "typ": "Bearer",
        **overrides,
    }
    token = jwt.encode(claims, key, algorithm="RS256", headers={"kid": "test"})
    if overrides:
        with pytest.raises(Exception):
            resolve_oidc_mcp_identity(token)
    else:
        assert OidcClient.validate_access_token(token)["sub"] == "keycloak-user"
        forged = jwt.encode(claims, generate_private_key(public_exponent=65537, key_size=2048), algorithm="RS256")
        with pytest.raises(jwt.InvalidSignatureError):
            OidcClient.validate_access_token(forged)


@pytest.mark.parametrize("revocation", ["none", "unlink", "inactive", "deleted", "issuer", "relink"])
def test_resolution_and_proof_reject_primary_revocation_despite_stale_replica(monkeypatch, revocation):
    """Authenticate first, then revoke only on primary before proof issuance."""
    configure(monkeypatch)
    engines = {False: sa.create_engine("sqlite://"), True: sa.create_engine("sqlite://")}
    for engine in engines.values():
        User.__table__.create(engine)
        UserIdentityLink.__table__.create(engine)
        with Session(engine) as session:
            session.add(
                User(
                    id=123,
                    firstname="Test",
                    lastname="User",
                    email="test@example.com",
                    username="test-user",
                    password="fixture-password",
                    activated_at=datetime.now(timezone.utc),
                )
            )
            session.add(
                UserIdentityLink(
                    user_id=123, provider=IdentityProvider.Oidc, external_id="keycloak-user", issuer=ISSUER
                )
            )
            session.commit()
    reads = []

    @contextmanager
    def use(*, readonly=True, **kwargs):
        reads.append(readonly)
        with Session(engines[readonly], expire_on_commit=False) as session:
            yield SimpleNamespace(exec=lambda statement: session.scalars(statement))

    monkeypatch.setattr(DbSession, "use", use)
    claims = {
        "iss": ISSUER,
        "sub": "keycloak-user",
        "aud": "langboard-api",
        "exp": int(datetime.now(timezone.utc).timestamp()) + 30,
    }
    monkeypatch.setattr(OidcClient, "validate_access_token", lambda _: claims)
    user, _ = identity.resolve_oidc_mcp_identity("fixture")
    assert user.id == 123
    with Session(engines[False]) as session:
        if revocation == "unlink":
            session.execute(sa.delete(UserIdentityLink))
        elif revocation == "inactive":
            session.execute(sa.update(User).values(activated_at=None))
        elif revocation == "deleted":
            session.execute(sa.update(User).values(deleted_at=datetime.now(timezone.utc)))
        elif revocation == "issuer":
            session.execute(sa.update(UserIdentityLink).values(issuer="https://other.example"))
        elif revocation == "relink":
            session.execute(sa.update(UserIdentityLink).values(external_id="another-person"))
        session.commit()
    with Session(engines[True]) as session:
        assert session.get(User, 123).activated_at is not None
        assert session.scalars(sa.select(UserIdentityLink)).one().external_id == "keycloak-user"
    monkeypatch.setattr(proof, "identity_signer", lambda: (Ed25519PrivateKey.generate(), "public", "fixture"))
    context = mcp_auth_context.set({"user_or_bot": user, "api_key": None, "oidc_claims": claims})
    try:
        if revocation == "none":
            assert identity.resolve_oidc_mcp_identity("fixture")[0].id == user.id
            assert proof.get_employee_identity_proof(user, object(), str(uuid4())).attestation
        else:
            with pytest.raises(PermissionError):
                identity.resolve_oidc_mcp_identity("fixture")
            with pytest.raises(AuthorizationError):
                proof.get_employee_identity_proof(user, object(), str(uuid4()))
        assert reads == [False, False, False]
    finally:
        mcp_auth_context.reset(context)
        for engine in engines.values():
            engine.dispose()


@pytest.mark.parametrize("allow_oidc", [True, False])
def test_oidc_database_failure_is_not_misreported_as_invalid_credentials(monkeypatch, allow_oidc):
    monkeypatch.setattr(type(Env), "OIDC_BEARER_ENABLED", property(lambda _: True))
    monkeypatch.setattr(Auth, "validate", lambda _: 401)

    def unavailable(_):
        raise sa.exc.OperationalError("identity lookup", {}, RuntimeError("database unavailable"))

    monkeypatch.setattr(identity, "resolve_oidc_mcp_identity", unavailable)
    with pytest.raises(sa.exc.OperationalError):
        MiddlewareHelper.validate_auth(
            {"type": "http", "headers": [(b"authorization", b"Bearer fixture")]}, allow_oidc=allow_oidc
        )


@pytest.mark.parametrize("field", ["IDENTITY_PROOF_ISSUER", "IDENTITY_PROOF_AUDIENCE"])
def test_identity_proof_requires_explicit_relying_party(monkeypatch, field):
    monkeypatch.setattr(type(Env), field, property(lambda _: ""))
    with pytest.raises(RuntimeError, match="issuer and audience"):
        proof.identity_signer()

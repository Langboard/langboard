from hashlib import sha256
from secrets import token_urlsafe
from uuid import uuid4

from pydantic import Field, SecretStr
from sqlalchemy.exc import IntegrityError

from langboard_shared.Env import Env
from langboard_shared.core.db import DbSession, SqlBuilder
from langboard_shared.core.filter import AuthFilter
from langboard_shared.core.routing import ApiErrorCode, ApiException, AppRouter, BaseFormModel, JsonResponse, form_model
from langboard_shared.core.security import KeyVault, OidcClient
from langboard_shared.core.security.OidcClient import use_oidc_connection
from langboard_shared.domain.models import GroupDirectoryAudit, IdentityConnection, ScimGroup, User
from langboard_shared.domain.services.IdentityConnections import get_connection, list_connections, normalize_issuer
from langboard_shared.security import Auth


@form_model
class IdentityConnectionForm(BaseFormModel):
    name: str = Field(min_length=1, max_length=100)
    issuer: str = Field(min_length=1, max_length=500)
    client_id: str = Field(default="", max_length=256)
    client_secret: SecretStr | None = None
    oidc_enabled: bool = False
    scim_enabled: bool = False
    rotate_scim_token: bool = False
    group_external_ids: list[str] = Field(default_factory=list, max_length=200)
    version: int = Field(default=0, ge=0)


def public_connection(connection: IdentityConnection) -> dict:
    with DbSession.use(readonly=False) as db:
        groups = db.exec(SqlBuilder.select.table(ScimGroup).where(*ScimGroup.authority_filters(connection.issuer))).all()
    return {
        "name": connection.name,
        "issuer": connection.issuer,
        "client_id": connection.client_id,
        "oidc_enabled": connection.oidc_enabled,
        "scim_enabled": connection.scim_enabled,
        "has_client_secret": bool(connection.client_secret_locator),
        "has_scim_token": bool(connection.scim_token_digest),
        "group_external_ids": connection.group_external_ids,
        "group_count": len(groups),
        "version": connection.version,
        "scim_url": f"{Env.API_URL.rstrip('/')}/scim/v2",
    }


@AppRouter.api.get("/settings/identity-connections", tags=["AppSettings.Identity"])
@AuthFilter.add("admin")
def get_identity_connections() -> JsonResponse:
    return JsonResponse(content={
        "connections": [public_connection(connection) for connection in list_connections()],
        "deployment": {
            "oidc_issuer": Env.OIDC_ISSUER,
            "scim_issuer": Env.SCIM_ISSUER,
            "oidc_enabled": OidcClient.is_enabled(),
            "scim_enabled": Env.SCIM_ENABLED,
        },
        "redirect_uri": Env.OIDC_REDIRECT_URI,
    })


@AppRouter.api.put("/settings/identity-connections", tags=["AppSettings.Identity"])
@AuthFilter.add("admin")
def save_identity_connection(form: IdentityConnectionForm, actor: User = Auth.scope("user")) -> JsonResponse:
    try:
        issuer = normalize_issuer(form.issuer)
        name = form.name.strip()
        client_id = form.client_id.strip()
        group_ids = list(dict.fromkeys(value.strip() for value in form.group_external_ids if value.strip()))
        if not name or any(len(value) > 500 for value in group_ids) or (form.oidc_enabled and not client_id):
            raise ValueError
        if issuer in {Env.OIDC_ISSUER.rstrip("/"), Env.SCIM_ISSUER.rstrip("/")}:
            raise ValueError("Deployment-managed sources are reserved")
        if any(value.startswith("project-role:") for value in group_ids):
            raise ValueError("Project-role mappings are deployment-managed")
    except ValueError:
        raise ApiException.BadRequest_400(ApiErrorCode.VA0000) from None

    locator = None
    old_locator = None
    token = token_urlsafe(32) if form.rotate_scim_token else None
    try:
        if form.client_secret is not None:
            secret = form.client_secret.get_secret_value()
            if not secret or len(secret) > 4096:
                raise ApiException.BadRequest_400(ApiErrorCode.VA0000)
            locator = KeyVault.store_secret(f"identity-connection-{uuid4().hex}", secret)
        with DbSession.atomic() as db:
            connection = db.exec(SqlBuilder.select.table(IdentityConnection).where(IdentityConnection.issuer == issuer).with_for_update()).first()
            if (connection.version if connection else 0) != form.version:
                raise ApiException.Conflict_409(ApiErrorCode.VA0000)
            creating = connection is None
            if connection is None:
                connection = IdentityConnection(name=name, issuer=issuer, version=0)
            if form.scim_enabled and not (token or connection.scim_token_digest):
                raise ApiException.BadRequest_400(ApiErrorCode.VA0000)
            connection.name = name
            connection.client_id = client_id
            connection.oidc_enabled = form.oidc_enabled
            connection.scim_enabled = form.scim_enabled
            connection.group_external_ids = group_ids
            connection.version += 1
            if locator:
                old_locator = connection.client_secret_locator
                connection.client_secret_locator = locator
            if token:
                connection.scim_token_digest = sha256(token.encode()).hexdigest()
            db.insert(connection) if creating else db.update(connection)
            db.insert(GroupDirectoryAudit(
                actor_uid=actor.get_uid(),
                group_uid=connection.get_uid(),
                action="identity.connection.save",
                revision=connection.version,
                change_facts={"oidc_enabled": form.oidc_enabled, "scim_enabled": form.scim_enabled, "group_count": len(group_ids)},
            ))
    except Exception as error:
        if locator:
            KeyVault.delete_key(locator)
        if isinstance(error, IntegrityError):
            raise ApiException.Conflict_409(ApiErrorCode.VA0000) from None
        raise
    if old_locator:
        try:
            KeyVault.delete_key(old_locator)
        except Exception:
            from logging import getLogger
            getLogger(__name__).warning("Unable to retire an old identity connection credential")
    return JsonResponse(content={"connection": public_connection(connection), "scim_token": token},
                        headers={"Cache-Control": "no-store"})


@AppRouter.api.post("/settings/identity-connections/test", tags=["AppSettings.Identity"])
@AuthFilter.add("admin")
def check_identity_connection(issuer: str) -> JsonResponse:
    connection = get_connection(issuer)
    if not connection or not connection.client_id:
        raise ApiException.NotFound_404()
    try:
        with use_oidc_connection(connection.issuer, connection.client_id, connection.client_secret_locator):
            OidcClient.get_discovery()
            OidcClient.get_jwks()
    except Exception:
        raise ApiException.ServiceUnavailable_503(ApiErrorCode.OP0000) from None
    return JsonResponse(content={"discovery_ok": True})

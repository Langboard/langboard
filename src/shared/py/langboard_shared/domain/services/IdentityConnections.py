from contextvars import ContextVar
from hashlib import sha256
from urllib.parse import urlsplit


from ...Env import Env
from ...core.db import DbSession, SqlBuilder
from ..models import IdentityConnection


scim_authority: ContextVar[IdentityConnection | None] = ContextVar("scim_authority", default=None)


def normalize_issuer(value: str) -> str:
    issuer = value.strip().rstrip("/")
    parsed = urlsplit(issuer)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError("Use an HTTPS issuer URL without credentials, query or fragment")
    return issuer


def get_connection(issuer: str) -> IdentityConnection | None:
    with DbSession.use(readonly=False) as db:
        return db.exec(SqlBuilder.select.table(IdentityConnection).where(IdentityConnection.issuer == issuer)).first()


def list_connections() -> list[IdentityConnection]:
    with DbSession.use(readonly=False) as db:
        return list(db.exec(SqlBuilder.select.table(IdentityConnection).order_by(IdentityConnection.name, IdentityConnection.id)).all())


def scim_connection(token: str) -> IdentityConnection | None:
    digest = sha256(token.encode()).hexdigest()
    with DbSession.use(readonly=False) as db:
        return db.exec(SqlBuilder.select.table(IdentityConnection).where(
            IdentityConnection.scim_enabled.is_(True), IdentityConnection.scim_token_digest == digest
        )).first()


def legacy_scim_issuer() -> str:
    return Env.SCIM_ISSUER.strip().rstrip("/")


def current_scim_connection() -> IdentityConnection | None:
    return scim_authority.get()


def current_scim_issuer() -> str:
    connection = current_scim_connection()
    return connection.issuer if connection else legacy_scim_issuer()

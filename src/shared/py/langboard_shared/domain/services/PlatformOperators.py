from re import fullmatch

from sqlalchemy import and_, func, or_, select

from ...Env import Env
from ...core.db import DbSession, SqlBuilder
from ...helpers import InfraHelper
from ..models import DirectoryGroupEdge, IdentityConnection, IdentityProvider, ScimGroup, ScimGroupMember, User, UserIdentityLink


def normalized_domains(values: list[str]) -> list[str]:
    domains = []
    for value in values:
        domain = value.strip().lower().encode("idna").decode()
        if not fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+", domain):
            raise ValueError("Invalid email domain")
        domains.append(domain)
    return list(dict.fromkeys(domains))


def eligible_groups():
    active_connection = select(IdentityConnection.id).where(
        IdentityConnection.issuer == ScimGroup.issuer, IdentityConnection.scim_enabled.is_(True)
    ).exists()
    return or_(
        ScimGroup.source == "local",
        and_(ScimGroup.source == "scim", or_(ScimGroup.issuer == Env.SCIM_ISSUER.strip().rstrip("/"), active_connection)),
    )


def group_tree(root_ids):
    tree = select(ScimGroup.id.label("id")).where(ScimGroup.id.in_(root_ids), eligible_groups()).cte(recursive=True)
    return tree.union(
        select(DirectoryGroupEdge.child_id)
        .join(tree, tree.c.id == DirectoryGroupEdge.parent_id)
        .join(ScimGroup, ScimGroup.id == DirectoryGroupEdge.child_id)
        .where(eligible_groups())
    )


def operator_user_ids(policy):
    if policy:
        roots = [InfraHelper.convert_id(uid) for uid in policy.group_uids]
    else:
        roots = select(ScimGroup.id).where(
            *ScimGroup.authority_filters(Env.SCIM_ISSUER), ScimGroup.external_id.in_(Env.MCP_EMPLOYEE_GROUP_IDS)
        )
    tree = group_tree(roots)
    scim_link = select(UserIdentityLink.id).where(
        UserIdentityLink.user_id == User.id,
        UserIdentityLink.provider == IdentityProvider.Scim,
        UserIdentityLink.issuer == ScimGroup.issuer,
    ).exists()
    query = (
        select(User.id)
        .join(ScimGroupMember, ScimGroupMember.user_id == User.id)
        .join(ScimGroup, ScimGroup.id == ScimGroupMember.group_id)
        .where(
            ScimGroup.id.in_(select(tree.c.id)),
            User.deleted_at.is_(None),
            User.activated_at.is_not(None),
            or_(ScimGroup.source == "local", scim_link),
        )
    )
    if policy and policy.email_domains:
        verified_email = select(UserIdentityLink.id).where(
            UserIdentityLink.user_id == User.id,
            UserIdentityLink.provider == IdentityProvider.Oidc,
            UserIdentityLink.email_verified.is_(True),
            func.lower(UserIdentityLink.email) == func.lower(User.email),
        ).exists()
        query = query.where(
            verified_email,
            or_(*(func.lower(User.email).like(f"%@{domain}") for domain in policy.email_domains)),
        )
    return query


def contains_group(parent_id, child_id) -> bool:
    tree = group_tree([parent_id])
    with DbSession.use(readonly=False) as db:
        return db.exec(SqlBuilder.select.table(ScimGroup).where(
            ScimGroup.id.in_(select(tree.c.id)), ScimGroup.id == child_id
        )).first() is not None

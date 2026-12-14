"""Reconcile one Keycloak staff group into the configured SCIM directory."""

import asyncio
import fcntl
import json
import logging
import os
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.error import HTTPError
from urllib.parse import quote, urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener
from langboard_shared.core.db import DbSession
from langboard_shared.domain.models import IdentityProvider
from langboard_shared.domain.services import DomainService


logger = logging.getLogger(__name__)


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def fetch(url, *, token=None, form=None):
    headers = {"Authorization": f"Bearer {token}"} if token else {}
    request = Request(url, data=urlencode(form).encode() if form else None, headers=headers)
    with build_opener(NoRedirect()).open(request, timeout=12) as result:
        return json.load(result)


def snapshot(config):
    issuer = config["issuer"].rstrip("/")
    parsed = urlsplit(issuer)
    if (
        parsed.scheme != "https"
        or not parsed.hostname
        or parsed.username
        or parsed.password
        or parsed.query
        or parsed.fragment
    ):
        raise ValueError("Directory issuer must be HTTPS")
    front, realm = issuer.rsplit("/realms/", 1)
    if not realm or "/" in realm:
        raise ValueError("A single Keycloak realm is required")
    token = fetch(
        issuer + "/protocol/openid-connect/token",
        form={
            "grant_type": "client_credentials",
            "client_id": config["client_id"],
            "client_secret": config["client_secret"],
        },
    )["access_token"]
    admin = f"{front}/admin/realms/{quote(realm, safe='')}"
    path = config["group_path"]
    group = fetch(admin + "/group-by-path/" + quote(path.strip("/"), safe="/"), token=token)
    if group.get("path") != path or group.get("subGroupCount", 0) or group.get("subGroups"):
        raise ValueError("Employee source must be the exact leaf group")
    group_id = quote(group["id"], safe="")
    members = {}
    for offset in range(0, 10000, 100):
        page = fetch(f"{admin}/groups/{group_id}/members?first={offset}&max=100", token=token)
        if not isinstance(page, list) or len(page) > 100:
            raise ValueError("Unexpected membership page")
        for user in page:
            subject = user["id"]
            if subject in members:
                raise ValueError("Membership changed while paging")
            members[subject] = user
        if len(page) < 100:
            break
    else:
        raise ValueError("Directory snapshot exceeded its bound")
    allowed = set(config["email_domains"])
    eligible = {
        subject: row
        for subject, row in members.items()
        if row.get("enabled") is True
        and row.get("emailVerified") is True
        and (row.get("email") or "").lower().rpartition("@")[2] in allowed
    }
    return issuer, group["id"], eligible


def reconcile(config):
    issuer, group_id, source = snapshot(config)
    service = DomainService()
    try:
        scim = service.scim_provisioning
        settings = scim.get_employee_membership_settings()
        selected = [g for g in settings["groups"] if g["external_id"] == group_id and g["issuer"] == settings["issuer"]]
        if len(selected) != 1 or selected[0]["uid"] not in settings["group_uids"]:
            raise ValueError("The source group is not selected in the SCIM employee policy")
        bindings = []
        for subject, row in source.items():
            email = row["email"].lower()
            user = service.identity_link.get_user_by_provider_external_id(
                IdentityProvider.Oidc, subject, issuer, consistent=True
            )
            if not user:
                existing, _ = service.user.get_by_email(email)
                if existing:
                    # Existing accounts must link company SSO before automatic access.
                    continue
            elif not user.activated_at or user.deleted_at or user.email.lower() != email:
                continue
            if user:
                identity = service.identity_link.get_by_user_provider(user, IdentityProvider.Scim)
                if identity and (identity.external_id != subject or identity.issuer != settings["issuer"]):
                    continue
            bindings.append((subject, row, user))
        with DbSession.atomic():
            member_uids = []
            for subject, row, user in bindings:
                if not user:
                    user = scim.create_or_upsert_user(
                        {
                            "externalId": subject,
                            "userName": row["email"].lower(),
                            "active": True,
                            "name": {
                                "givenName": row.get("firstName") or "Employee",
                                "familyName": row.get("lastName") or "YAMON",
                            },
                        }
                    )
                else:
                    scim.apply_user_mutations(user, {"externalId": subject})
                service.identity_link.upsert_user_link(
                    user, IdentityProvider.Oidc, subject, issuer, row["email"].lower(), email_verified=True
                )
                member_uids.append(user.get_uid())
            group = scim.create_or_upsert_group(
                {
                    "externalId": group_id,
                    "displayName": selected[0]["display_name"],
                    "members": [{"value": uid} for uid in member_uids],
                }
            )
            if group.get_uid() != selected[0]["uid"]:
                raise RuntimeError("Unexpected SCIM group identity")
        logger.info("Staff directory reconciled: source=%d matched=%d", len(source), len(member_uids))
    finally:
        service.close()


def run(config_path):
    # A shared mounted configuration directory also serializes overlapping workers.
    lock = config_path.with_suffix(".lock")
    with lock.open("a") as handle:
        try:
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        reconcile(json.loads(config_path.read_text()))


@asynccontextmanager
async def staff_directory_lifespan():
    filename = os.getenv("LANGBOARD_STAFF_DIRECTORY_CONFIG")
    if not filename:
        yield
        return

    async def loop():
        while True:
            try:
                await asyncio.to_thread(run, Path(filename))
            except HTTPError as error:
                logger.warning("Staff directory reconciliation failed (HTTP %d)", error.code)
            except Exception as error:
                logger.warning("Staff directory reconciliation failed (%s)", type(error).__name__)
            await asyncio.sleep(300)

    task = asyncio.create_task(loop())
    try:
        yield
    finally:
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)

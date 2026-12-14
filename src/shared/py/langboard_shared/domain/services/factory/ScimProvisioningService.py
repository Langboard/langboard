from re import IGNORECASE, search
from typing import Any
from sqlalchemy import func
from sqlalchemy.exc import IntegrityError
from ....core.db import DbSession, SqlBuilder
from ....core.domain import BaseDomainService
from ....core.exceptions import ScimProvisioningException
from ....core.types import SafeDateTime, SnowflakeID
from ....core.utils.String import generate_random_string
from ....Env import Env
from ....helpers import InfraHelper
from ....security import Auth
from ...models import (
    DirectoryGroupEdge,
    EmployeeMembershipPolicy,
    GroupDirectoryAudit,
    IdentityProvider,
    Project,
    ScimGroup,
    ScimGroupMember,
    User,
    UserIdentityLink,
)
from ...models.ProjectRole import ProjectRoleAction
from ..IdentityConnections import current_scim_connection, current_scim_issuer
from ..PlatformOperators import contains_group, eligible_groups, normalized_domains, operator_user_ids
from .IdentityLinkService import IdentityLinkService
from .UserService import UserService


class ScimProvisioningService(BaseDomainService):
    PROJECT_ROLE_GROUP_PREFIX = "project-role"
    PROJECT_ROLE_KEYS = ("viewer", "contributor", "owner")

    @staticmethod
    def name() -> str:
        """DO NOT EDIT THIS METHOD"""
        return "scim_provisioning"

    @property
    def SCIM_USER_SCHEMA(self) -> str:
        return "urn:ietf:params:scim:schemas:core:2.0:User"

    @property
    def SCIM_GROUP_SCHEMA(self) -> str:
        return "urn:ietf:params:scim:schemas:core:2.0:Group"

    @property
    def SCIM_LIST_SCHEMA(self) -> str:
        return "urn:ietf:params:scim:api:messages:2.0:ListResponse"

    def _employee_policy(self) -> EmployeeMembershipPolicy | None:
        with DbSession.use(readonly=False) as db:
            return db.exec(
                SqlBuilder.select.table(EmployeeMembershipPolicy).where(EmployeeMembershipPolicy.key == "global")
            ).first()

    def classify_members(self, user_ids: list[SnowflakeID]) -> dict[str, str]:
        if not user_ids:
            return {}
        policy = self._employee_policy()
        configured = policy is not None or bool(Env.MCP_EMPLOYEE_GROUP_IDS and Env.SCIM_ISSUER)
        with DbSession.use(readonly=False) as db:
            users = db.exec(SqlBuilder.select.table(User).where(User.id.in_(user_ids))).all()
            if configured:
                internal = {user.id for user in db.exec(SqlBuilder.select.table(User).where(
                    User.id.in_(user_ids), User.id.in_(operator_user_ids(policy))
                )).all()}
            elif Env.CARD_INTERNAL_ACCESS_MODE == "oidc_issuers" and Env.CARD_INTERNAL_OIDC_ISSUERS:
                links = db.exec(SqlBuilder.select.table(UserIdentityLink).where(
                    UserIdentityLink.user_id.in_(user_ids),
                    UserIdentityLink.provider == IdentityProvider.Oidc,
                    UserIdentityLink.issuer.in_(Env.CARD_INTERNAL_OIDC_ISSUERS),
                    UserIdentityLink.external_id != "",
                )).all()
                configured = True
                internal = {link.user_id for link in links}
            else:
                internal = set()
        return {
            user.get_uid(): (
                "unknown" if not configured or not user.activated_at or user.deleted_at
                else "internal" if user.id in internal else "external"
            )
            for user in users
        }

    def get_employee_membership_settings(self) -> dict[str, Any]:
        policy = self._employee_policy()
        with DbSession.use(readonly=False) as db:
            groups = db.exec(SqlBuilder.select.table(ScimGroup).where(eligible_groups()).order_by(
                ScimGroup.display_name, ScimGroup.id
            )).all()
        issuer = Env.SCIM_ISSUER.strip().rstrip("/")
        selected = policy.group_uids if policy else [
            group.get_uid() for group in groups
            if group.belongs_to_scim(issuer) and group.external_id in Env.MCP_EMPLOYEE_GROUP_IDS
        ]
        return {
            "issuer": issuer,
            "configured": policy is not None,
            "revision": policy.revision if policy else 0,
            "email_domains": policy.email_domains if policy else [],
            "group_uids": [uid for uid in selected if uid in {group.get_uid() for group in groups}],
            "groups": [
                {"uid": group.get_uid(), "display_name": group.display_name, "external_id": group.external_id,
                 "source": group.source, "issuer": group.issuer}
                for group in groups
            ],
        }

    def save_employee_membership_settings(
        self, group_uids: list[str], email_domains: list[str] | None = None,
        expected_revision: int | None = None, actor_uid: str | None = None,
    ) -> dict[str, Any]:
        selected = list(dict.fromkeys(group_uids))
        domains = normalized_domains(email_domains) if email_domains is not None else None
        with DbSession.atomic() as db:
            groups = db.exec(SqlBuilder.select.table(ScimGroup).where(eligible_groups())).all()
            if not set(selected).issubset({group.get_uid() for group in groups}):
                raise ValueError("Select existing directory groups")
            policy = db.exec(SqlBuilder.select.table(EmployeeMembershipPolicy).where(
                EmployeeMembershipPolicy.key == "global"
            ).with_for_update()).first()
            if expected_revision is not None and expected_revision != (policy.revision if policy else 0):
                raise ValueError("Platform operator policy changed")
            previous_groups = policy.group_uids if policy else []
            previous_domains = policy.email_domains if policy else []
            creating = policy is None
            if policy is None:
                policy = EmployeeMembershipPolicy(key="global", issuer=Env.SCIM_ISSUER.strip().rstrip("/"))
            policy.group_uids = selected
            policy.email_domains = domains if domains is not None else previous_domains
            policy.revision += 1
            if creating:
                db.insert(policy)
            else:
                db.update(policy)
            if actor_uid:
                db.insert(GroupDirectoryAudit(
                    actor_uid=actor_uid,
                    group_uid=policy.get_uid(),
                    action="platform_operators.update",
                    revision=policy.revision,
                    change_facts={
                        "group_uids": {"before": previous_groups, "after": selected},
                        "email_domains": {"before": previous_domains, "after": policy.email_domains},
                    },
                ))
        return self.get_employee_membership_settings()

    def employee_policy_status(self) -> str:
        return "configured" if self._employee_policy() or (Env.MCP_EMPLOYEE_GROUP_IDS and Env.SCIM_ISSUER) else "unknown"

    def is_employee(self, user: User) -> bool | None:
        policy = self._employee_policy()
        if policy is None and not (Env.MCP_EMPLOYEE_GROUP_IDS and Env.SCIM_ISSUER):
            return None
        with DbSession.use(readonly=False) as db:
            return db.exec(SqlBuilder.select.table(User).where(
                User.id == user.id, User.id.in_(operator_user_ids(policy))
            )).first() is not None

    def list_employees(self, *, page: int = 1, limit: int = 50) -> dict[str, Any]:
        if not 1 <= page <= 10000 or not 1 <= limit <= 50:
            raise ValueError("page must be between 1 and 10000 and limit between 1 and 50")
        policy = self._employee_policy()
        if policy is None and not (Env.MCP_EMPLOYEE_GROUP_IDS and Env.SCIM_ISSUER):
            return {"policy_status": "unknown", "items": [], "page": page, "limit": limit, "has_more": False}
        with DbSession.use(readonly=False) as db:
            selected = db.exec(SqlBuilder.select.table(User).where(
                User.id.in_(operator_user_ids(policy))
            ).order_by(User.id).offset((page - 1) * limit).limit(limit + 1)).all()
        return {
            "policy_status": "configured",
            "items": [
                {"uid": user.get_uid(), "username": user.username, "firstname": user.firstname, "lastname": user.lastname}
                for user in selected[:limit]
            ],
            "page": page,
            "limit": limit,
            "has_more": len(selected) > limit,
        }

    def resolve_user(self, identifier: str) -> User | None:
        identity_link = self._get_service(IdentityLinkService)
        user = identity_link.get_user_by_provider_external_id(
            IdentityProvider.Scim,
            identifier,
            ScimGroup.normalize_issuer(current_scim_issuer()),
        )
        if user:
            return user

        user_service = self._get_service(UserService)
        user = user_service.get_by_id_like(identifier)
        if user:
            link = self.repo.user_identity_link.get_by_user_provider(user, IdentityProvider.Scim, consistent=True)
            if (link and link.issuer != current_scim_issuer()) or (current_scim_connection() and not link):
                return None
        return user

    def build_scim_user(self, user: User) -> dict[str, Any]:
        identity_link = self._get_service(IdentityLinkService)
        link = identity_link.get_by_user_provider(user, IdentityProvider.Scim)
        content = {
            "schemas": [self.SCIM_USER_SCHEMA],
            "id": user.get_uid(),
            "userName": user.email,
            "name": {
                "givenName": user.firstname,
                "familyName": user.lastname,
            },
            "displayName": user.get_fullname(),
            "active": bool(user.activated_at),
            "emails": [{"value": user.email, "primary": True}],
            "meta": {
                "resourceType": "User",
                "created": user.created_at,
                "lastModified": user.updated_at,
            },
        }
        if link and link.issuer == current_scim_issuer():
            content["externalId"] = link.external_id
        return content

    def _ensure_group_authority(self, group: ScimGroup) -> None:
        if not group.belongs_to_scim(current_scim_issuer()):
            raise ScimProvisioningException.InvalidRequest()

    def resolve_group(self, identifier: str) -> ScimGroup | None:
        group = self.repo.scim_group.get_by_external_id(identifier)
        if group:
            return group

        group = InfraHelper.get_by_id_like(ScimGroup, identifier)
        return group if group and group.belongs_to_scim(current_scim_issuer()) else None

    def build_scim_group(self, group: ScimGroup) -> dict[str, Any]:
        self._ensure_group_authority(group)
        members = self.repo.scim_group_member.get_users_by_group(group)
        return self._build_scim_group(group, members)

    def get_api_group_list(self) -> list[dict[str, Any]]:
        groups = self.repo.scim_group.get_all()
        members = self.repo.scim_group_member.get_users_by_groups([group.id for group in groups])
        members_by_group: dict[int, list[tuple[ScimGroupMember, User]]] = {}
        for group_member, user in members:
            members_by_group.setdefault(group_member.group_id, []).append((group_member, user))

        return [self._build_scim_group(group, members_by_group.get(group.id, [])) for group in groups]

    def _build_scim_group(self, group: ScimGroup, members: list[tuple[ScimGroupMember, User]]) -> dict[str, Any]:
        member_resources = [
            {
                "value": user.get_uid(),
                "display": user.get_fullname(),
                "$ref": f"/scim/v2/Users/{user.get_uid()}",
            }
            for _, user in members
        ]
        for child in self._group_children(group):
            member_resources.append({
                "value": child.get_uid(), "display": child.display_name, "type": "Group",
                "$ref": f"/scim/v2/Groups/{child.get_uid()}",
            })
        content = {
            "schemas": [self.SCIM_GROUP_SCHEMA],
            "id": group.get_uid(),
            "displayName": group.display_name,
            "members": member_resources,
            "meta": {
                "resourceType": "Group",
                "created": group.created_at,
                "lastModified": group.updated_at,
            },
        }
        if group.external_id:
            content["externalId"] = group.external_id
        return content

    def list_users(self, start_index: int, count: int, filter_value: str | None) -> dict[str, Any]:
        normalized_start = self._coerce_int(start_index, default=1, min_value=1, max_value=100000)
        normalized_count = self._coerce_int(count, default=100, min_value=1, max_value=200)
        user_name_filter = self._parse_scim_filter(filter_value, "userName")
        user_service = self._get_service(UserService)

        if current_scim_connection():
            scope = (
                UserIdentityLink.provider == IdentityProvider.Scim,
                UserIdentityLink.issuer == current_scim_issuer(),
                User.deleted_at.is_(None),
            )
            query = SqlBuilder.select.table(User).join(UserIdentityLink, UserIdentityLink.user_id == User.id).where(*scope)
            if user_name_filter:
                query = query.where(func.lower(User.email) == user_name_filter.lower())
            with DbSession.use(readonly=False) as db:
                total = db.exec(SqlBuilder.select.count(User, User.id).where(User.id.in_(query.with_only_columns(User.id)))).first() or 0
                users = db.exec(query.order_by(User.id).offset(normalized_start - 1).limit(normalized_count)).all()
            resources = [self.build_scim_user(user) for user in users]
            return self._build_list_response(resources, normalized_start, normalized_count, total)

        if user_name_filter:
            user, _ = user_service.get_by_email(user_name_filter.lower())
            user = self.resolve_user(user.get_uid()) if user else None
            resources = [self.build_scim_user(user)] if user else []
            return self._build_list_response(resources, 1, len(resources), len(resources))

        other_authority = SqlBuilder.select.table(UserIdentityLink).where(
            UserIdentityLink.user_id == User.id, UserIdentityLink.provider == IdentityProvider.Scim,
            UserIdentityLink.issuer != current_scim_issuer(),
        ).exists()
        with DbSession.use(readonly=False) as db:
            total = db.exec(SqlBuilder.select.count(User, User.id).where(~other_authority)).first() or 0
            users = db.exec(SqlBuilder.select.table(User).where(~other_authority).order_by(
                User.created_at.desc(), User.id.desc()
            ).offset(normalized_start - 1).limit(normalized_count)).all()

        resources = [self.build_scim_user(user) for user in users]
        return self._build_list_response(resources, normalized_start, normalized_count, int(total))

    def list_groups(self, start_index: int, count: int, filter_value: str | None) -> dict[str, Any]:
        normalized_start = self._coerce_int(start_index, default=1, min_value=1, max_value=100000)
        normalized_count = self._coerce_int(count, default=100, min_value=1, max_value=200)
        display_name_filter = self._parse_scim_filter(filter_value, "displayName")
        external_id_filter = self._parse_scim_filter(filter_value, "externalId")

        if display_name_filter:
            group = self.repo.scim_group.get_by_display_name(display_name_filter)
            resources = [self.build_scim_group(group)] if group else []
            return self._build_list_response(resources, 1, len(resources), len(resources))

        if external_id_filter:
            group = self.repo.scim_group.get_by_external_id(external_id_filter)
            resources = [self.build_scim_group(group)] if group else []
            return self._build_list_response(resources, 1, len(resources), len(resources))

        total = self.repo.scim_group.count_all()
        groups = self.repo.scim_group.get_page(normalized_start - 1, normalized_count)
        resources = [self.build_scim_group(group) for group in groups]
        return self._build_list_response(resources, normalized_start, normalized_count, int(total))

    def create_or_upsert_user(self, payload: dict[str, Any]) -> User:
        email = self._extract_email(payload)
        external_id = self._extract_external_id(payload)
        identity_link = self._get_service(IdentityLinkService)
        user_service = self._get_service(UserService)
        if current_scim_connection() and not external_id:
            # RFC 7643 makes externalId optional. A provider without it can
            # create a new account but cannot adopt an existing email match.
            existing, _ = user_service.get_by_email(email) if email else (None, None)
            if existing:
                if not self._is_current_scim_user(existing):
                    raise ScimProvisioningException.IdentityLinkRequired()
                self.apply_user_mutations(existing, payload)
                return existing
            return self.create_user(payload)

        if external_id:
            user = identity_link.get_user_by_provider_external_id(
                IdentityProvider.Scim,
                external_id,
                ScimGroup.normalize_issuer(current_scim_issuer()),
            )
            if user:
                self.apply_user_mutations(user, payload)
                return user

            existing, _ = user_service.get_by_email(email) if email else (None, None)
            if existing:
                # Linking an existing account is an explicit administrative action via
                # PUT /Users/{uid}; a matching email is mutable metadata, not identity.
                if identity_link.get_by_user_provider(existing, IdentityProvider.Scim):
                    raise ScimProvisioningException.ExternalIdentityConflict()
                raise ScimProvisioningException.IdentityLinkRequired()

        user, _ = user_service.get_by_email(email) if email else (None, None)

        if user:
            if self.resolve_user(user.get_uid()) is None:
                raise ScimProvisioningException.ExternalIdentityConflict()
            self.apply_user_mutations(user, payload)
            return user

        return self.create_user(payload)

    def create_user(self, payload: dict[str, Any]) -> User:
        email = self._extract_email(payload)
        if not email:
            raise ScimProvisioningException.InvalidRequest()

        firstname, lastname = self._extract_names(payload)
        firstname = firstname or "SCIM"
        lastname = lastname or "User"

        now = SafeDateTime.now()
        active = payload.get("active")
        should_activate = bool(active) if isinstance(active, bool) else True

        form = {
            "firstname": firstname,
            "lastname": lastname,
            "email": email,
            "password": generate_random_string(48),
            "industry": "SCIM",
            "purpose": "Provisioning",
            "affiliation": None,
            "position": None,
        }
        if should_activate:
            form["created_at"] = now
            form["updated_at"] = now
            form["activated_at"] = now

        user_service = self._get_service(UserService)
        with DbSession.atomic():
            user, _ = user_service.create(form)
            self._upsert_identity_link(
                user, payload.get("externalId") or (user.get_uid() if current_scim_connection() else None), email
            )
        return user

    def apply_user_mutations(self, user: User, payload: dict[str, Any]) -> None:
        external_id = self._extract_external_id(payload)
        email = self._extract_email(payload)
        if external_id:
            identity_link = self._get_service(IdentityLinkService)
            current_link = identity_link.get_by_user_provider(user, IdentityProvider.Scim)
            linked_user = identity_link.get_user_by_provider_external_id(
                IdentityProvider.Scim,
                external_id,
                ScimGroup.normalize_issuer(current_scim_issuer()),
            )
            if (current_link and (current_link.external_id != external_id or current_link.issuer != current_scim_issuer())) or (
                linked_user and linked_user.id != user.id
            ):
                raise ScimProvisioningException.ExternalIdentityConflict()
        if email and email != user.email:
            existing, _ = self._get_service(UserService).get_by_email(email)
            if existing and existing.id != user.id:
                raise ScimProvisioningException.Conflict()

        firstname, lastname = self._extract_names(payload)
        active = payload.get("active")

        update_form: dict[str, Any] = {}
        if firstname is not None and firstname != "" and firstname != user.firstname:
            update_form["firstname"] = firstname
        if lastname is not None and lastname != "" and lastname != user.lastname:
            update_form["lastname"] = lastname
        if update_form:
            self._get_service(UserService).update(user, update_form)

        if isinstance(active, bool):
            user_service = self._get_service(UserService)
            if active and not user.activated_at:
                user_service.update(user, {"activated_at": SafeDateTime.now()}, from_setting=True)
            elif not active and user.activated_at:
                self.deactivate_user(user)

        if email and email != user.email:
            user.email = email
            self.repo.user.update(user)
            Auth.reset_user(user)

        self._upsert_identity_link(user, external_id, user.email)

    def deactivate_user(self, user: User) -> None:
        affected_projects = self._bound_projects_for_user(user)
        if user.activated_at:
            self._get_service(UserService).update(user, {"activated_at": None}, from_setting=True)
        self.repo.scim_group_member.delete_all_by_user(user)
        for project in affected_projects:
            self._reconcile_project_entitlements(project)

    def delete_user(self, user: User) -> None:
        self.deactivate_user(user)

    def _validate_connection_group(self, external_id: str) -> None:
        connection = current_scim_connection()
        if connection and (
            external_id.startswith(f"{self.PROJECT_ROLE_GROUP_PREFIX}:")
            or (connection.group_external_ids and external_id not in connection.group_external_ids)
        ):
            raise ScimProvisioningException.InvalidRequest()

    def create_or_upsert_group(self, payload: dict[str, Any]) -> ScimGroup:
        external_id = self._extract_external_id(payload)

        self._validate_connection_group(external_id)

        # Names are mutable labels; matching one must not replace another group's members or identity.
        group = self.repo.scim_group.get_by_external_id(external_id, consistent=True) if external_id else None

        if group:
            self.apply_group_mutations(group, payload)
            return group

        try:
            return self.create_group(payload)
        except ScimProvisioningException.Conflict:
            # Another request may have committed the same external ID after our
            # lookup. Only recover after its failed create transaction rolled back.
            if not external_id or DbSession.has_active_transaction():
                raise
            group = self.repo.scim_group.get_by_external_id(external_id, consistent=True)
            if group is None:
                raise
            self.apply_group_mutations(group, payload)
            return group

    def create_group(self, payload: dict[str, Any]) -> ScimGroup:
        if not ScimGroup.normalize_issuer(current_scim_issuer()):
            raise ScimProvisioningException.InvalidRequest()
        display_name = self._extract_display_name(payload)
        if not display_name:
            raise ScimProvisioningException.InvalidRequest()

        external_id = self._extract_external_id(payload)
        self._validate_connection_group(external_id)
        if external_id and self.repo.scim_group.get_by_external_id(external_id, consistent=True):
            raise ScimProvisioningException.Conflict()

        user_ids, child_ids = self._resolve_group_members(payload) if "members" in payload else ([], [])
        if child_ids and self._parse_project_role_external_id(external_id):
            raise ScimProvisioningException.InvalidRequest()
        self._validate_project_role_members(external_id, user_ids)

        group = ScimGroup(
            display_name=display_name,
            external_id=external_id or None,
            source="scim",
            issuer=ScimGroup.normalize_issuer(current_scim_issuer()),
        )
        try:
            with DbSession.atomic():
                if child_ids:
                    self._lock_group_hierarchy(group.issuer)
                self.repo.scim_group.insert(group)
                if "members" in payload:
                    self.repo.scim_group_member.replace_group_members(group, user_ids)
                    self._replace_group_children(group, child_ids)
        except IntegrityError as error:
            if (
                external_id
                and not DbSession.has_active_transaction()
                and self.repo.scim_group.get_by_external_id(external_id, consistent=True) is not None
            ):
                raise ScimProvisioningException.Conflict() from error
            raise
        # Keep the desired directory state committed when entitlement verification
        # is temporarily unavailable; the existing retry contract relies on it.
        self._reconcile_bound_external_ids(external_id)
        return group

    def apply_group_mutations(self, group: ScimGroup, payload: dict[str, Any]) -> None:
        self._ensure_group_authority(group)
        old_external_id = group.external_id or ""
        display_name = self._extract_display_name(payload)
        external_id = self._extract_external_id(payload)
        has_external_id = "externalId" in payload
        next_external_id = external_id if has_external_id else old_external_id
        self._validate_connection_group(next_external_id)
        next_user_ids, child_ids = (
            self._resolve_group_members(payload)
            if "members" in payload
            else ([member.user_id for member, _ in self.repo.scim_group_member.get_users_by_group(group)], [])
        )
        if (child_ids or ("members" not in payload and self._group_children(group))) and self._parse_project_role_external_id(next_external_id):
            raise ScimProvisioningException.InvalidRequest()
        self._validate_project_role_members(next_external_id, next_user_ids)

        if display_name and display_name != group.display_name:
            group.display_name = display_name

        if has_external_id and not external_id:
            group.external_id = None
        elif external_id and external_id != group.external_id:
            existing = self.repo.scim_group.get_by_external_id(external_id, consistent=True)
            if existing and existing.id != group.id:
                raise ScimProvisioningException.Conflict()
            group.external_id = external_id

        with DbSession.atomic():
            if "members" in payload:
                self._lock_group_hierarchy(group.issuer)
            self.repo.scim_group.update(group)
            if "members" in payload:
                self.repo.scim_group_member.replace_group_members(group, next_user_ids)
                self._replace_group_children(group, child_ids)
        self._reconcile_bound_external_ids(old_external_id, group.external_id or "")

    def delete_group(self, group: ScimGroup) -> None:
        self._ensure_group_authority(group)
        old_external_id = group.external_id or ""
        with DbSession.atomic():
            self.repo.scim_group_member.delete_all_by_group(group)
            self.repo.scim_group.delete(group, purge=True)
        self._reconcile_bound_external_ids(old_external_id)

    def normalize_patch_payload(self, operations: list[dict[str, Any]]) -> dict[str, Any]:
        payload: dict[str, Any] = {}
        for operation in operations:
            op = str(operation.get("op", "")).strip().lower()
            path = str(operation.get("path", "")).strip()
            path_lower = path.lower()
            value = operation.get("value")

            if op not in {"add", "replace", "remove"}:
                continue

            if not path and isinstance(value, dict):
                payload.update(value)
                continue

            if path_lower == "active":
                payload["active"] = False if op == "remove" else bool(value)
                continue

            if path_lower in {"username", "emails.value"}:
                if op != "remove" and value is not None:
                    payload["userName"] = str(value)
                continue

            if path_lower == "name.givenname":
                payload.setdefault("name", {})
                if op != "remove" and value is not None:
                    payload["name"]["givenName"] = str(value)
                continue

            if path_lower == "name.familyname":
                payload.setdefault("name", {})
                if op != "remove" and value is not None:
                    payload["name"]["familyName"] = str(value)
                continue

            if path_lower == "externalid":
                if op != "remove" and value is not None:
                    payload["externalId"] = str(value)
                continue

        return payload

    def apply_group_patch(self, group: ScimGroup, operations: list[dict[str, Any]]) -> None:
        self._ensure_group_authority(group)
        payload: dict[str, Any] = {}
        current_members = [
            {"value": user.get_uid(), "display": user.get_fullname()}
            for _, user in self.repo.scim_group_member.get_users_by_group(group)
        ]
        current_members.extend({"value": child.get_uid(), "type": "Group"} for child in self._group_children(group))
        next_members = current_members
        members_changed = False

        for operation in operations:
            op = str(operation.get("op", "")).strip().lower()
            path = str(operation.get("path", "")).strip()
            path_lower = path.lower()
            value = operation.get("value")

            if op not in {"add", "replace", "remove"}:
                continue

            if not path and isinstance(value, dict):
                for key in ("displayName", "externalId", "members"):
                    if key in value:
                        payload[key] = value[key]
                continue

            if path_lower == "displayname":
                if op != "remove" and value is not None:
                    payload["displayName"] = str(value)
                continue

            if path_lower == "externalid":
                if op == "remove":
                    payload["externalId"] = None
                elif value is not None:
                    payload["externalId"] = str(value)
                continue

            if path_lower == "members":
                members_changed = True
                if op == "remove":
                    next_members = []
                elif op == "replace":
                    next_members = self._normalize_member_payload(value)
                elif op == "add":
                    next_members = [*next_members, *self._normalize_member_payload(value)]
                continue

            member_value = self._parse_member_filter_value(path)
            if member_value:
                members_changed = True
                if op == "remove":
                    next_members = [member for member in next_members if member.get("value") != member_value]
                elif value is not None:
                    next_members = [*next_members, *self._normalize_member_payload(value)]

        if members_changed:
            payload["members"] = next_members
        self.apply_group_mutations(group, payload)

    def _upsert_identity_link(self, user: User, external_id: Any, email: str | None) -> None:
        external_id_str = str(external_id).strip() if external_id else ""
        if not external_id_str:
            return

        self._get_service(IdentityLinkService).upsert_user_link(
            user=user,
            provider=IdentityProvider.Scim,
            external_id=external_id_str,
            issuer=current_scim_issuer() or None,
            email=email,
        )

    def _parse_project_role_external_id(self, external_id: str) -> tuple[str, str] | None:
        parts = str(external_id or "").strip().split(":")
        if not parts or parts[0] != self.PROJECT_ROLE_GROUP_PREFIX:
            return None
        if len(parts) != 3 or not parts[1] or parts[2] not in self.PROJECT_ROLE_KEYS:
            raise ScimProvisioningException.InvalidRequest()
        return parts[1], parts[2]

    def _resolve_project_role_external_id(self, external_id: str) -> tuple[Project, str] | None:
        parsed = self._parse_project_role_external_id(external_id)
        if not parsed:
            return None
        project = InfraHelper.get_by_id_like(Project, parsed[0])
        if not project:
            raise ScimProvisioningException.InvalidRequest()
        return project, parsed[1]

    def _project_role_external_id(self, project: Project, role_key: str) -> str:
        return f"{self.PROJECT_ROLE_GROUP_PREFIX}:{project.get_uid()}:{role_key}"

    def _is_current_scim_user(self, user: User) -> bool:
        link = self.repo.user_identity_link.get_by_user_provider(user, IdentityProvider.Scim, consistent=True)
        if not link:
            return False
        expected_issuer = ScimGroup.normalize_issuer(current_scim_issuer())
        return bool(expected_issuer) and (link.issuer or "").rstrip("/") == expected_issuer

    def _validate_project_role_members(self, external_id: str, user_ids: list[SnowflakeID]) -> None:
        if not self._resolve_project_role_external_id(external_id):
            return
        for user_id in user_ids:
            user = InfraHelper.get_by_id_like(User, user_id)
            if not user or not self._is_current_scim_user(user):
                raise ScimProvisioningException.InvalidRequest()

    def _bound_projects_for_user(self, user: User) -> list[Project]:
        projects: dict[SnowflakeID, Project] = {}
        for _, group in self.repo.scim_group_member.get_groups_by_user(user, consistent=True):
            binding = self._resolve_project_role_external_id(group.external_id or "")
            if binding:
                projects[binding[0].id] = binding[0]
        return list(projects.values())

    def _reconcile_bound_external_ids(self, *external_ids: str) -> None:
        projects: dict[SnowflakeID, Project] = {}
        for external_id in external_ids:
            binding = self._resolve_project_role_external_id(external_id)
            if binding:
                projects[binding[0].id] = binding[0]
        for project in projects.values():
            self._reconcile_project_entitlements(project)

    def _desired_project_roles(self, project: Project) -> dict[SnowflakeID, tuple[User, str]]:
        desired: dict[SnowflakeID, tuple[User, str]] = {}
        for role_key in self.PROJECT_ROLE_KEYS:
            group = self.repo.scim_group.get_by_external_id(
                self._project_role_external_id(project, role_key), consistent=True
            )
            if not group:
                continue
            for _, user in self.repo.scim_group_member.get_users_by_group(group, consistent=True):
                if not self._is_current_scim_user(user):
                    raise ScimProvisioningException.InvalidRequest()
                # Iteration order is lowest to highest privilege, so the highest
                # group wins deterministically when an upstream sends duplicates.
                desired[user.id] = (user, role_key)
        return desired

    def _project_role_actions(self, role_key: str) -> list[str]:
        if role_key == "viewer":
            return [ProjectRoleAction.Read.value]
        if role_key == "contributor":
            return [
                ProjectRoleAction.Read.value,
                ProjectRoleAction.CardWrite.value,
                ProjectRoleAction.CardUpdate.value,
            ]
        return ["*"]

    def _reconcile_project_entitlements(self, project: Project) -> None:
        desired = self._desired_project_roles(project)
        assigned_rows = self.repo.project_assigned_user.get_all_by_project(project, consistent=True)
        managed_current = {
            user.id: user
            for user, _ in assigned_rows
            if user.id != project.owner_id and self._is_current_scim_user(user)
        }

        for user_id, (user, role_key) in desired.items():
            if user_id == project.owner_id:
                continue
            self.repo.project_assigned_user.ensure_assigned(project, user)
            actions = self._project_role_actions(role_key)
            if actions == ["*"]:
                self.repo.role.project.grant_all(user_id=user_id, project_id=project.id)
            else:
                self.repo.role.project.grant(actions=actions, user_id=user_id, project_id=project.id)

        stale_users = [user for user_id, user in managed_current.items() if user_id not in desired]
        if stale_users:
            self.repo.project_assigned_user.delete_all_by_project_and_users(project, stale_users)

        final_rows = self.repo.project_assigned_user.get_all_by_project(project, consistent=True)
        final_user_ids = {user.id for user, _ in final_rows}
        self.repo.project_user_relationship.ensure_project_relationships(project, list(final_user_ids))
        self._verify_project_entitlements(project, desired, final_user_ids, set(managed_current))

    def _verify_project_entitlements(
        self,
        project: Project,
        desired: dict[SnowflakeID, tuple[User, str]],
        final_user_ids: set[SnowflakeID],
        previously_managed: set[SnowflakeID],
    ) -> None:
        for user_id, (_, role_key) in desired.items():
            if user_id == project.owner_id:
                continue
            role = self.repo.role.project.get_one(user_id=user_id, project_id=project.id, consistent=True)
            if user_id not in final_user_ids or not role:
                raise ScimProvisioningException.Unavailable()
            expected = self._project_role_actions(role_key)
            if expected == ["*"]:
                if not role.is_all_granted():
                    raise ScimProvisioningException.Unavailable()
            elif set(role.actions) != set(expected):
                raise ScimProvisioningException.Unavailable()

        stale_user_ids = previously_managed - set(desired) - {project.owner_id}
        if stale_user_ids & final_user_ids:
            raise ScimProvisioningException.Unavailable()

    def _extract_email(self, payload: dict[str, Any]) -> str:
        emails = payload.get("emails")
        if isinstance(emails, list):
            for item in emails:
                if not isinstance(item, dict):
                    continue
                value = item.get("value")
                if value:
                    return str(value).strip().lower()

        user_name = payload.get("userName", "")
        return str(user_name).strip().lower()

    def _extract_external_id(self, payload: dict[str, Any]) -> str:
        external_id = payload.get("externalId")
        return str(external_id).strip() if external_id is not None else ""

    def _extract_display_name(self, payload: dict[str, Any]) -> str:
        display_name = payload.get("displayName")
        return str(display_name).strip() if display_name is not None else ""

    def _group_children(self, group: ScimGroup) -> list[ScimGroup]:
        with DbSession.use(readonly=False) as db:
            return db.exec(SqlBuilder.select.table(ScimGroup)
                           .join(DirectoryGroupEdge, DirectoryGroupEdge.child_id == ScimGroup.id)
                           .where(DirectoryGroupEdge.parent_id == group.id)).all()

    def _lock_group_hierarchy(self, issuer: str) -> None:
        # Acquire the ordered locks before mutating either group in an edge.
        with DbSession.atomic() as db:
            db.exec(SqlBuilder.select.table(ScimGroup).where(
                *ScimGroup.authority_filters(issuer)
            ).order_by(ScimGroup.id).with_for_update()).all()

    def _replace_group_children(self, group: ScimGroup, child_ids: list[SnowflakeID]) -> None:
        with DbSession.atomic() as db:
            if any(contains_group(child_id, group.id) for child_id in child_ids):
                raise ScimProvisioningException.InvalidRequest()
            db.exec(SqlBuilder.delete.table(DirectoryGroupEdge).where(DirectoryGroupEdge.parent_id == group.id))
            for child_id in child_ids:
                db.insert(DirectoryGroupEdge(parent_id=group.id, child_id=child_id))

    def _resolve_group_members(self, payload: dict[str, Any]) -> tuple[list[SnowflakeID], list[SnowflakeID]]:
        user_ids: list[SnowflakeID] = []
        child_ids: list[SnowflakeID] = []
        for member in self._normalize_member_payload(payload.get("members")):
            value = str(member.get("value", "")).strip()
            if not value:
                continue
            ref = str(member.get("$ref") or member.get("ref") or "")
            if str(member.get("type") or "").lower() == "group" or "/Groups/" in ref:
                child = self.resolve_group(value)
                if not child:
                    raise ScimProvisioningException.InvalidRequest()
                child_ids.append(child.id)
            else:
                user = self.resolve_user(value)
                if not user:
                    raise ScimProvisioningException.InvalidRequest()
                user_ids.append(user.id)
        return list(dict.fromkeys(user_ids)), list(dict.fromkeys(child_ids))

    def _normalize_member_payload(self, value: Any) -> list[dict[str, Any]]:
        if value is None:
            return []
        if isinstance(value, str):
            return [{"value": value}]
        if isinstance(value, dict):
            return [value]
        if isinstance(value, list):
            return [item for item in value if isinstance(item, dict)]
        return []

    def _extract_names(self, payload: dict[str, Any]) -> tuple[str | None, str | None]:
        name = payload.get("name", {})
        if not isinstance(name, dict):
            name = {}

        firstname = name.get("givenName")
        lastname = name.get("familyName")

        firstname = str(firstname).strip() if firstname is not None else None
        lastname = str(lastname).strip() if lastname is not None else None
        return firstname, lastname

    def _parse_scim_filter(self, filter_value: str | None, attr: str) -> str | None:
        if not filter_value:
            return None
        match = search(rf"{attr}\s+eq\s+[\"']([^\"']+)[\"']", filter_value, IGNORECASE)
        if not match:
            return None
        return match.group(1).strip()

    def _parse_member_filter_value(self, path: str) -> str | None:
        match = search(r"members\s*\[\s*value\s+eq\s+[\"']([^\"']+)[\"']\s*\]", path, IGNORECASE)
        if not match:
            return None
        return match.group(1).strip()

    def _build_list_response(
        self, resources: list[dict[str, Any]], start_index: int, items_per_page: int, total: int
    ) -> dict[str, Any]:
        return {
            "schemas": [self.SCIM_LIST_SCHEMA],
            "totalResults": total,
            "startIndex": start_index,
            "itemsPerPage": items_per_page,
            "Resources": resources,
        }

    def _coerce_int(self, value: int, default: int, min_value: int, max_value: int) -> int:
        return max(min_value, min(max_value, value if isinstance(value, int) else default))

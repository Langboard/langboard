"""Persistent external app approval. Current primary admin authority on every edit."""

import re
from contextlib import ExitStack
from dataclasses import replace
from langboard_sdk.definition import validate_app_definition
from langboard_sdk.governance import update_consent
from langboard_sdk.workflow import WorkflowRequirements
from ...core.db import DbSession, SqlBuilder
from ...publishers import AppSettingPublisher
from ..models import AppConnection, AppDefinition, BoardAppBinding, User
from ..models.BoardAppBinding import SUBMISSION_SCOPES
from .AppGovernance import lock_policy_mutation
from .AppManifest import APP_MANIFESTS, AppManifest, AppSignalPolicy


class AppRegistryConflict(Exception):
    pass


class AppRegistryDenied(Exception):
    pass


def _admin(db, actor):
    current = db.exec(SqlBuilder.select.table(User).where(User.id == actor.id).with_for_update()).first()
    if current is None or not current.is_admin or current.deleted_at or not current.activated_at:
        raise AppRegistryDenied()


def list_definitions(actor, *, after_key=None, limit=None):
    """Preserve legacy reads; bounded callers receive a stable key cursor."""
    if limit is not None and (type(limit) is not int or not 1 <= limit <= 50):
        raise ValueError("Registry page limit must be 1 to 50")
    if after_key is not None and limit is None:
        raise ValueError("A registry cursor requires a page limit")
    with DbSession.atomic() as db:
        lock_policy_mutation(db)
        _admin(db, actor)
        statement = SqlBuilder.select.table(AppDefinition)
        if after_key is not None:
            statement = statement.where(AppDefinition.key > after_key)
        statement = statement.order_by(AppDefinition.key)
        rows = db.exec(statement.limit(limit + 1) if limit is not None else statement).all()
        if limit is None:
            return [row.registry_response() for row in rows]
        page = rows[:limit]
        return {"items": [row.registry_response() for row in page],
                "next_cursor": page[-1].key if len(rows) > limit else None}


def save_definition(actor, declaration, expected_revision=None, *, package=None):
    declaration = validate_app_definition(declaration)
    key = declaration["key"]
    if key in APP_MANIFESTS:
        raise ValueError("Built-in app declarations are host-owned")
    with ExitStack() as cleanup:
        with DbSession.atomic() as db:
            lock_policy_mutation(db, exclusive=True)
            _admin(db, actor)
            # Old approved definitions remain readable. Any new approval/update
            # producing cards must explicitly define their lifecycle, even in v1.
            if "cards.create" in declaration["capabilities"] and not declaration.get("card_lifecycle"):
                raise ValueError("Card-producing app approval requires lifecycle policies")
            row = db.exec(SqlBuilder.select.table(AppDefinition).where(AppDefinition.key == key).with_for_update()).first()
            had_event_webhook = row is not None and "event_webhook" in row.declaration
            if row is None:
                if expected_revision is not None:
                    raise AppRegistryConflict()
                row = AppDefinition(key=key, declaration=declaration, approved_by=actor.id, package=package)
                db.insert(row)
            else:
                if expected_revision is None or row.edit_revision() != expected_revision:
                    raise AppRegistryConflict()
                if tuple(map(int, declaration["version"].split("."))) <= tuple(map(int, row.declaration["version"].split("."))):
                    raise ValueError("An app update needs a newer version")
                _update_bindings(db, key, row.declaration, declaration)
                row.declaration = declaration
                if package is not None:
                    row.package = package
                row.is_enabled = True
                row.generation += 1
                row.approved_by = actor.id
                db.update(row)
            db.after_commit(AppSettingPublisher.apps_changed)
            from .AppManagedWebhook import reconcile_declared_webhook
            webhook = reconcile_declared_webhook(db, row, cleanup)
            if had_event_webhook and "event_webhook" not in declaration:
                from .AppManagedWebhook import withdraw_declared_webhook
                withdraw_declared_webhook(db, key)
            result = row.registry_response()
            if webhook is not None:
                result["event_webhook"] = webhook
        cleanup.pop_all()
    return result


def read_definition_webhook(actor, key):
    """Read reconciliation metadata, never reveal or rotate a signing key."""
    from ..models import WebhookSetting
    from ..models.AppEventDestinationTemplate import AppEventDestinationTemplate
    with DbSession.atomic() as db:
        lock_policy_mutation(db)
        _admin(db, actor)
        definition = db.exec(SqlBuilder.select.table(AppDefinition).where(AppDefinition.key == key)).first()
        if definition is None:
            raise AppRegistryDenied()
        template = db.exec(SqlBuilder.select.table(AppEventDestinationTemplate).where(
            AppEventDestinationTemplate.app_key == key)).first()
        setting = None if template is None else db.exec(SqlBuilder.select.table(WebhookSetting).where(
            WebhookSetting.id == template.webhook_id)).first()
        if setting is None:
            return {"app_key": key, "webhook": None, "app_revision": definition.edit_revision()}
        return {"app_key": key, "app_revision": definition.edit_revision(), "webhook": {
            "uid": setting.get_uid(), "app_key": key, "url": setting.url, "events": setting.events,
            "revision": template.revision, "is_enabled": definition.is_enabled and template.is_enabled and setting.is_enabled}}


def ensure_definition_webhook(actor, key, expected_revision):
    """Reconcile an approved declaration; never accept a runtime's target or identity."""
    from .AppManagedWebhook import reconcile_declared_webhook
    with ExitStack() as cleanup:
        with DbSession.atomic() as db:
            lock_policy_mutation(db, exclusive=True)
            _admin(db, actor)
            row = db.exec(SqlBuilder.select.table(AppDefinition).where(AppDefinition.key == key).with_for_update()).first()
            if row is None or not row.is_enabled:
                raise AppRegistryDenied()
            if row.edit_revision() != expected_revision:
                raise AppRegistryConflict()
            result = reconcile_declared_webhook(db, row, cleanup)
            if result is None:
                raise ValueError("The installed app has no declared event webhook")
        cleanup.pop_all()
    return result


def disable_definition(actor, key, expected_revision):
    with DbSession.atomic() as db:
        lock_policy_mutation(db)
        _admin(db, actor)
        row = db.exec(SqlBuilder.select.table(AppDefinition).where(AppDefinition.key == key).with_for_update()).first()
        if row is None:
            return None
        if row.edit_revision() != expected_revision:
            raise AppRegistryConflict()
        _disable_bindings(db, key)
        from .AppMcpConnectionConsent import revoke_mcp_consents
        if row.declaration.get("mcp"):
            revoke_mcp_consents(db, key)
        row.is_enabled = False
        row.generation += 1
        row.approved_by = actor.id
        db.update(row)
        db.after_commit(AppSettingPublisher.apps_changed)
        return row.registry_response()


def _served_without_archive(declaration):
    """Leave the installed archive out of a package panel address.

    The host rewrites a package panel URL to a content address that names the
    installed archive and serves only the archive installed under that key, so
    the origin, the key and the panel path are the trust target, not its version.
    """
    panel = declaration.get("panel")
    if not isinstance(panel, dict) or not isinstance(panel.get("url"), str):
        return declaration
    address = re.compile(rf"(/apps/packages/{re.escape(declaration['key'])}/)[0-9a-f]{{64}}/")
    return {**declaration, "panel": {**panel, "url": address.sub(r"\1", panel["url"])}}


def _update_bindings(db, key, previous, current):
    """Keep existing consent only across updates to the same trust targets."""
    previous, current = _served_without_archive(previous), _served_without_archive(current)
    trust_changed = update_consent(previous, current, [])["trust_changed"]
    # Withdraw affected connection scopes durably: returning to an older tool
    # set must not resurrect consent without another explicit owner approval.
    from .AppMcpConnectionConsent import MCP_SCOPES, _scope_tools, revoke_mcp_consents

    old_tools, new_tools = _scope_tools(previous), _scope_tools(current)
    changed_scopes = {
        scope
        for scope in old_tools
        if old_tools[scope] != new_tools[scope]
        or (
            f"mcp.{scope}" in previous.get("capabilities", []) and f"mcp.{scope}" not in current.get("capabilities", [])
        )
    }
    # Lock ordering matches owner consent: definition -> connection -> consent.
    if trust_changed:
        for connection in db.exec(
            SqlBuilder.select.table(AppConnection)
            .where(AppConnection.app_key == key)
            .order_by(AppConnection.id)
            .with_for_update()
        ).all():
            connection.state = "revoked"
            db.update(connection)
    if (trust_changed or changed_scopes) and (previous.get("mcp") or current.get("mcp")):
        revoke_mcp_consents(db, key, MCP_SCOPES if trust_changed else changed_scopes)
    for binding in db.exec(
        SqlBuilder.select.table(BoardAppBinding).where(BoardAppBinding.app_key == key).with_for_update()
    ).all():
        decision = update_consent(previous, current, binding.granted_capabilities)
        binding.granted_capabilities = sorted(decision["retained"])
        if (
            trust_changed
            or previous.get("card_lifecycle") != current.get("card_lifecycle")
            or "events.receive" not in binding.granted_capabilities
        ):
            if binding.archive_sync_types:
                binding.archive_sync_revision += 1
            binding.archive_sync_types = []
        if decision["trust_changed"] or not binding.granted_capabilities:
            binding.state = "needs_attention" if decision["trust_changed"] else "disabled"
            binding.stage_transitions_enabled = False
        if "workflow.transition" not in binding.granted_capabilities:
            binding.stage_transitions_enabled = False
        db.update(binding)


def _disable_bindings(db, key):
    for binding in db.exec(SqlBuilder.select.table(BoardAppBinding).where(BoardAppBinding.app_key == key).with_for_update()).all():
        binding.state = "disabled"
        binding.granted_capabilities = []
        binding.stage_transitions_enabled = False
        if binding.archive_sync_types:
            binding.archive_sync_revision += 1
        binding.archive_sync_types = []
        db.update(binding)


def signal_app_allowed(db, key, *, lock=False):
    """Explicit registry overrides fence native adapters; absence retains built-in compatibility."""
    query = SqlBuilder.select.table(AppDefinition).where(AppDefinition.key == key)
    row = db.exec(query.with_for_update() if lock else query).first()
    if row is not None:
        return row.is_enabled and "signals.read" in row.declaration.get("capabilities", [])
    manifest = APP_MANIFESTS.get(key)
    return manifest is not None and "signals.read" in manifest.capabilities


def approved_manifests(*, retained_keys=()):
    """No signal adapter or connection route is inferred from an app declaration."""
    result = dict(APP_MANIFESTS)
    with DbSession.use(readonly=False) as db:
        rows = db.exec(SqlBuilder.select.table(AppDefinition)).all()
        for row in rows:
            if not row.is_enabled and row.key not in retained_keys:
                result.pop(row.key, None)
                continue
            if row.key in APP_MANIFESTS:
                manifest = APP_MANIFESTS[row.key]
                result[row.key] = replace(manifest, capabilities=tuple(
                    capability for capability in manifest.capabilities
                    if row.is_enabled and capability in row.declaration.get("capabilities", [])
                ))
                continue
            item = validate_app_definition(row.declaration)
            workflow = item.get("workflow_requirements")
            requirements = WorkflowRequirements(tuple(workflow["required"]), tuple(workflow["optional"])) if workflow else None
            declared_policy = item.get("signal_policy")
            policy = None if declared_policy is None else AppSignalPolicy(
                event_types=tuple(declared_policy["event_types"]), resource_types=tuple(declared_policy["resource_types"]),
                requires_empty_commit=declared_policy["commit_mode"] == "empty",
                requires_commit=declared_policy["commit_mode"] == "required",
                time_basis=declared_policy["time_basis"] if isinstance(declared_policy["time_basis"], str) else None,
                event_time_bases=tuple(sorted(declared_policy["time_basis"].items()))
                if isinstance(declared_policy["time_basis"], dict) else (),
                evidence_kind="external_observation" if declared_policy["time_basis"] == "observation" else "external_event",
                outcome_states=tuple(declared_policy["outcome_states"].items()),
            )
            result[row.key] = AppManifest(row.key, item["name"], tuple(item["resource_types"]), tuple(item["capabilities"]) if row.is_enabled else (), requirements,
                version=item["version"], description=item["description"], panel=item.get("panel"), signal_policy=policy)
    return result

def prepare_board_consent(service, actor, project_uid, app_key, app_revision):
    """Create a disabled binding without granting capabilities or workflow effects."""
    from ..models.ProjectRole import ProjectRoleAction
    with DbSession.atomic() as db:
        board = service._authorized_app_board(actor, project_uid, ProjectRoleAction.Update, lock=True)
        if board is None:
            raise AppRegistryDenied()
        definition = db.exec(SqlBuilder.select.table(AppDefinition).where(
            AppDefinition.key == app_key).with_for_update()).first()
        if definition is None or not definition.is_enabled:
            raise AppRegistryDenied()
        if definition.edit_revision() != app_revision:
            raise AppRegistryConflict()
        binding = db.exec(SqlBuilder.select.table(BoardAppBinding).where(
            BoardAppBinding.project_id == board.id, BoardAppBinding.app_key == app_key,
        ).with_for_update()).first()
        if binding is None:
            binding = BoardAppBinding(project_id=board.id, app_key=app_key)
            db.insert(binding)
            db.after_commit(AppSettingPublisher.apps_changed)
        return {"uid": binding.get_uid(), "state": binding.state,
                "revision": binding.edit_revision(), "granted_capabilities": binding.granted_capabilities,
                "stage_transitions_enabled": binding.stage_transitions_enabled,
                "submission_scope": binding.submission_scope}


def set_board_consent(
    service, actor, project_uid, app_key, app_revision, binding_uid, expected_revision, capabilities, submission_scope=None
):
    """Explicitly replace an external app's board grants; never infer them from its declaration.

    ``submission_scope`` is omitted when a caller keeps the current scope. "users"
    lets every active account submit this app's cards here through its own connection.
    """
    from ...helpers import InfraHelper
    from ..models import Project
    from ..models.ProjectRole import ProjectRoleAction

    if (
        not isinstance(capabilities, list)
        or any(not isinstance(v, str) for v in capabilities)
        or len(capabilities) != len(set(capabilities))
    ):
        raise ValueError("Consent capabilities must be a unique list")
    if submission_scope is not None and submission_scope not in SUBMISSION_SCOPES:
        raise ValueError("Invalid board submission scope")
    if submission_scope == "users" and "cards.create" not in capabilities:
        raise ValueError("Open submissions require the cards.create capability")
    with DbSession.atomic() as db:
        board = db.exec(
            SqlBuilder.select.table(Project).where(Project.id == InfraHelper.convert_id(project_uid)).with_for_update()
        ).first()
        if (
            board is None
            or service._authorized_app_board(
                actor, board.id, ProjectRoleAction.Update, lock=True, revocation=not capabilities
            )
            is None
        ):
            raise AppRegistryDenied()
        definition = db.exec(
            SqlBuilder.select.table(AppDefinition).where(AppDefinition.key == app_key).with_for_update()
        ).first()
        if definition is None or (capabilities and not definition.is_enabled):
            raise AppRegistryDenied()
        if definition.edit_revision() != app_revision:
            raise AppRegistryConflict()
        if "signals.read" in capabilities and not definition.declaration.get("signal_sources"):
            raise ValueError("Signal consent requires explicit approved sources")
        if not set(capabilities).issubset(definition.declaration.get("capabilities", [])):
            raise ValueError("Consent exceeds the approved app declaration")
        binding = db.exec(
            SqlBuilder.select.table(BoardAppBinding)
            .where(BoardAppBinding.project_id == board.id, BoardAppBinding.app_key == app_key)
            .with_for_update()
        ).first()
        if binding is None or binding.get_uid() != binding_uid:
            raise AppRegistryDenied()
        if binding.edit_revision() != expected_revision:
            raise AppRegistryConflict()
        binding.granted_capabilities = sorted(capabilities)
        binding.state = "enabled" if capabilities else "disabled"
        if submission_scope is not None:
            binding.submission_scope = submission_scope
        # Consent grants capabilities; only the workflow editor can enable transitions.
        if "workflow.transition" not in capabilities:
            binding.stage_transitions_enabled = False
        if "events.receive" not in capabilities:
            if binding.archive_sync_types:
                binding.archive_sync_revision += 1
            binding.archive_sync_types = []
        db.update(binding)
        db.after_commit(AppSettingPublisher.apps_changed)
        return {
            "uid": binding.get_uid(),
            "state": binding.state,
            "revision": binding.edit_revision(),
            "granted_capabilities": binding.granted_capabilities,
            "stage_transitions_enabled": binding.stage_transitions_enabled,
            "submission_scope": binding.submission_scope,
        }

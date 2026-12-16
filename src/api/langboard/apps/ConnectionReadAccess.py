"""Shared consent and signal checks for metadata connections."""

from dataclasses import dataclass
from langboard_shared.core.db import DbSession, SqlBuilder
from langboard_shared.domain.models import AppConnection, AppResourceBinding, BoardAppBinding
from langboard_shared.domain.services.AppRegistry import signal_app_allowed
from langboard_shared.helpers import InfraHelper
from langboard_shared.publishers import AppSettingPublisher


@dataclass(frozen=True)
class ConnectionReadAccess:
    app_key: str
    resource_types: tuple[str, ...]
    capabilities: tuple[str, ...]
    signal_capabilities: frozenset[str]
    unavailable: type[Exception]
    conflict: type[Exception]

    def check_revision(self, connection, expected_revision):
        if AppConnection.edit_revision(connection) != expected_revision:
            raise self.conflict()

    def _binding(self, db, board, *, lock):
        query = SqlBuilder.select.table(BoardAppBinding).where(
            BoardAppBinding.project_id == board.id,
            BoardAppBinding.app_key == self.app_key,
        )
        binding = db.exec(query.with_for_update() if lock else query).first()
        if binding is None:
            raise self.unavailable()
        return binding

    def _selected_resources(self, binding, connection):
        return SqlBuilder.select.table(AppResourceBinding).where(
            AppResourceBinding.board_binding_id == binding.id,
            AppResourceBinding.connection_id == connection.id,
            AppResourceBinding.resource_type.in_(self.resource_types),
            AppResourceBinding.is_selected == True,  # noqa: E712
            AppResourceBinding.access_state == "granted",
        )

    def set_enabled(self, db, board, connection, expected_binding_revision, *, enabled):
        binding = self._binding(db, board, lock=True)
        if binding.edit_revision() != expected_binding_revision:
            raise self.conflict()
        if enabled:
            if db.exec(self._selected_resources(binding, connection).limit(1)).first() is None:
                raise self.unavailable()
            binding.state = "enabled"
            binding.granted_capabilities = list(dict.fromkeys([*binding.granted_capabilities, *self.capabilities]))
        else:
            binding.granted_capabilities = [
                grant for grant in binding.granted_capabilities if grant not in self.capabilities
            ]
            if not binding.granted_capabilities:
                binding.state = "disabled"
        db.update(binding)
        revision = binding.edit_revision()
        if not enabled and revision != expected_binding_revision:
            db.after_commit(AppSettingPublisher.apps_changed)
        return {
            "uid": binding.get_uid(),
            "revision": revision,
            "state": binding.state,
            "granted_capabilities": list(binding.granted_capabilities),
        }

    def signal_scope(self, provider, service, actor, project_uid, connection_uid, resource_uid, *, lock=False):
        board = provider._board(service, actor, project_uid)
        with DbSession.use(readonly=False) as db:
            if not signal_app_allowed(db, self.app_key, lock=lock):
                raise self.unavailable()
            connection = provider._connection(db, actor, connection_uid, lock=lock)
            provider._access(db, actor, board, connection)
            binding = self._binding(db, board, lock=lock)
            if binding.state not in {"enabled", "needs_attention"} or not self.signal_capabilities.issubset(
                binding.granted_capabilities
            ):
                raise self.unavailable()
            query = self._selected_resources(binding, connection).where(
                AppResourceBinding.id == InfraHelper.convert_id(resource_uid)
            )
            resource = db.exec(query.with_for_update() if lock else query).first()
            if resource is None:
                raise self.unavailable()
        return connection, binding.edit_revision(), resource

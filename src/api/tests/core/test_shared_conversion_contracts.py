from base64 import urlsafe_b64encode
from datetime import datetime, timedelta, timezone
from json import dumps
import pytest
from langboard_shared.core.schema.Cursor import decode_cursor, encode_cursor
from langboard_shared.core.types import SafeDateTime


def test_database_timestamps_normalize_to_the_same_instant():
    naive = datetime(2026, 12, 16, 0)
    seoul = datetime(2026, 12, 16, 9, tzinfo=timezone(timedelta(hours=9)))
    assert SafeDateTime.as_utc(naive) == SafeDateTime.as_utc(seoul) == naive.replace(tzinfo=timezone.utc)


@pytest.mark.parametrize("padded,compact,ordered", [(True, False, False), (False, True, True), (False, False, False)])
def test_existing_cursor_wire_forms(padded, compact, ordered):
    payload = {"v": 1, "offset": 17, "context": "board"}
    raw = dumps(payload, sort_keys=ordered, separators=(",", ":") if compact else None)
    expected = urlsafe_b64encode(raw.encode()).decode()
    if not padded:
        expected = expected.rstrip("=")
    assert encode_cursor(payload, padded=padded, compact=compact, sort_keys=ordered) == expected
    assert decode_cursor(expected, padded=padded) == payload
    with pytest.raises(ValueError):
        decode_cursor("!!!!" + expected, padded=padded)


def test_workflow_archive_rejects_stale_verification_before_movement(monkeypatch):
    from contextlib import nullcontext
    from types import SimpleNamespace
    from unittest.mock import Mock, patch
    from langboard_shared.core.db import DbSession
    from langboard_shared.domain.services.factory import WorkflowRuleService
    from langboard_shared.domain.services.factory.CardService import CardService

    now = SafeDateTime.now()
    stage = SimpleNamespace(key="closed", is_active=True)
    project = SimpleNamespace(id=10, owner_id=42)
    card = SimpleNamespace(
        id=7,
        project_column_id=11,
        archived_at=None,
        last_change_seq=3,
        workflow_stage_entered_at=now,
        workflow_stage_entered_key="closed",
    )
    stale = SimpleNamespace(decision="verified", evidence="reviewed", source_change_seq=2)
    db = Mock()
    db.exec.return_value.first.side_effect = [project, card, SimpleNamespace(workflow_stage="closed"), stage, stale]
    policy = (object(), SimpleNamespace(config={"require_verification": True}))
    monkeypatch.setattr(WorkflowRuleService, "action_policy", lambda *args: policy)
    monkeypatch.setattr(WorkflowRuleService, "originating_run_is_current", lambda *args: True)
    service = CardService(Mock(), Mock(), Mock())
    monkeypatch.setattr(service, "_change_order", Mock())
    with patch.object(DbSession, "atomic", return_value=nullcontext(db)):
        result = service.archive_by_workflow_rule(10, 7, rule_id=1, now=now)
    assert result == {"status": "skipped", "reason": "verification_required"}
    service._change_order.assert_not_called()

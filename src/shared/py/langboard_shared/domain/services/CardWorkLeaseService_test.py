"""Unit tests for atomic AI work slot leases, non-overlapping micro-glyphs, and work_state projection."""

from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import pytest
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from langboard_shared.core.db import DbSession
from langboard_shared.domain.models import CardWorkLease
from langboard_shared.domain.services.CardWorkLeaseService import (
    SUBAGENT_GLYPH_IDS,
    BoardSlotCapacityError,
    CardLeaseConflictError,
    CardLeaseInvalidTokenError,
    active_card_leases,
    claim_card_slot,
    force_release_card_slot,
    heartbeat_card_slot,
    list_board_active_leases,
    release_card_slot,
)
from langboard_shared.domain.services.CardWorkState import project_work_state


class _CompatSession:
    def __init__(self, session: Session):
        self._session = session

    def exec(self, stmt, *args, **kwargs):
        result = self._session.execute(stmt, *args, **kwargs)
        return result.scalars() if getattr(result, "returns_rows", True) else result

    def insert(self, obj):
        from langboard_shared.core.types import SnowflakeID

        if obj.is_new():
            obj.id = SnowflakeID()
            self._session.add(obj)
            self._session.flush()
        return obj


@pytest.fixture()
def lease_db(monkeypatch):
    engine = create_engine("sqlite://")
    CardWorkLease.__table__.create(engine)

    @contextmanager
    def atomic():
        with Session(engine) as session:
            with session.begin():
                yield _CompatSession(session)

    @contextmanager
    def use(*, readonly=False):
        with Session(engine) as session:
            yield _CompatSession(session)

    monkeypatch.setattr(DbSession, "atomic", atomic)
    monkeypatch.setattr(DbSession, "use", use)
    return engine


def test_claim_conflict_slot_cap_and_non_overlapping_glyphs(lease_db):
    t0 = datetime(2026, 12, 9, 10, 0, tzinfo=timezone.utc)
    # Same holder name across 3 cards must still get distinct non-overlapping glyphs & slots.
    a = claim_card_slot(project_id=100, card_id=1, holder_name="antigravity-worker", max_slots=3, now=t0)
    b = claim_card_slot(project_id=100, card_id=2, holder_name="antigravity-worker", max_slots=3, now=t0)
    c = claim_card_slot(project_id=100, card_id=3, holder_name="antigravity-worker", max_slots=3, now=t0)

    assert {a["slot_index"], b["slot_index"], c["slot_index"]} == {1, 2, 3}
    assert len({a["glyph_id"], b["glyph_id"], c["glyph_id"]}) == 3
    assert {a["glyph_id"], b["glyph_id"], c["glyph_id"]} <= set(SUBAGENT_GLYPH_IDS)

    # Duplicate claim on same card raises conflict with current holder info.
    with pytest.raises(CardLeaseConflictError) as conflict:
        claim_card_slot(project_id=100, card_id=1, holder_name="other-agent", max_slots=3, now=t0)
    assert conflict.value.current_lease["holder_name"] == "antigravity-worker"
    assert conflict.value.current_lease["slot_index"] == 1

    # 4th card exceeds max_slots=3.
    with pytest.raises(BoardSlotCapacityError) as cap:
        claim_card_slot(project_id=100, card_id=4, holder_name="fourth-agent", max_slots=3, now=t0)
    assert cap.value.max_slots == 3
    assert cap.value.active_slots == 3

    board_state = list_board_active_leases(100, max_slots=3, now=t0)
    assert board_state["active_slots"] == 3
    assert len(board_state["leases"]) == 3


def test_heartbeat_expiry_release_force_release_and_work_state(lease_db):
    t0 = datetime(2026, 12, 9, 10, 0, tzinfo=timezone.utc)
    claimed = claim_card_slot(project_id=200, card_id=10, holder_name="codex-1", ttl_seconds=60, now=t0)

    # Active lease projects execution_state="agent_active" into work_state.
    leases = active_card_leases([10], now=t0 + timedelta(seconds=10))
    assert 10 in leases
    ws = project_work_state(
        card_uid="card10",
        workflow_stage="active",
        workflow_policy={"key": "active", "counts_as_completed": False, "active_queue_policy": "include", "overdue_policy": "normal"},
        archived=False,
        linked_resource=False,
        total=0,
        completed=0,
        started=0,
        paused=0,
        active_lease=leases[10],
    )
    assert ws["execution_state"] == "agent_active"
    assert ws["active_lease"]["holder_name"] == "codex-1"
    assert ws["active_lease"]["glyph_id"] in SUBAGENT_GLYPH_IDS

    # Bad token rejected on heartbeat.
    with pytest.raises(CardLeaseInvalidTokenError):
        heartbeat_card_slot(project_id=200, card_id=10, lease_token="0" * 64, now=t0 + timedelta(seconds=30))

    # Valid heartbeat extends TTL.
    extended = heartbeat_card_slot(
        project_id=200,
        card_id=10,
        lease_token=claimed["lease_token"],
        ttl_seconds=120,
        now=t0 + timedelta(seconds=30),
    )
    assert extended["expires_at"] == (t0 + timedelta(seconds=150)).isoformat()

    # Release frees slot immediately.
    rel = release_card_slot(project_id=200, card_id=10, lease_token=claimed["lease_token"], outcome="completed", now=t0 + timedelta(seconds=40))
    assert rel["released"] is True
    assert active_card_leases([10], now=t0 + timedelta(seconds=41)) == {}

    # Re-claim and let it expire; another agent can take slot 1 after expiry.
    claim_card_slot(project_id=200, card_id=10, holder_name="codex-2", ttl_seconds=60, now=t0 + timedelta(seconds=50))
    reclaimed = claim_card_slot(project_id=200, card_id=10, holder_name="codex-3", ttl_seconds=60, now=t0 + timedelta(seconds=120))
    assert reclaimed["slot_index"] == 1
    assert reclaimed["holder_name"] == "codex-3"

    # Human force-release clears active lease without needing secret token.
    forced = force_release_card_slot(project_id=200, card_id=10, now=t0 + timedelta(seconds=130))
    assert forced == {"released": True, "released_count": 1}
    assert active_card_leases([10], now=t0 + timedelta(seconds=131)) == {}

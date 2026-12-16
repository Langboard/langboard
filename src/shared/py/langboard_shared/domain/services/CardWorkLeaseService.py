"""Atomic AI work slot lease management with non-overlapping board slots and micro-glyphs."""

from __future__ import annotations
import hashlib
import secrets
from datetime import datetime, timedelta
from typing import Any
from sqlalchemy import func, select, update
from sqlalchemy.exc import OperationalError, ProgrammingError
from ...core.db import DbSession
from ...core.db.DbEngine import DbEngine
from ...core.types import SafeDateTime, SnowflakeID
from ..models import CardWorkLease


DEFAULT_MAX_SLOTS = 3
MIN_LEASE_TTL_SECONDS = 30
DEFAULT_LEASE_TTL_SECONDS = 300
MAX_LEASE_TTL_SECONDS = 3600

# 16 understated geometric micro-glyphs assigned without collisions across active board slots.
SUBAGENT_GLYPH_IDS: tuple[str, ...] = (
    "orbit",
    "prism",
    "hex",
    "diamond",
    "spark",
    "ring",
    "cross",
    "clover",
    "arc",
    "grid",
    "kite",
    "wave",
    "delta",
    "lens",
    "node",
    "crest",
)


class CardLeaseError(ValueError):
    """Base error for card work lease operations."""


class CardLeaseConflictError(CardLeaseError):
    """Raised when a card already has a live non-expired lease."""

    def __init__(self, message: str, current_lease: dict[str, Any]):
        super().__init__(message)
        self.current_lease = current_lease


class BoardSlotCapacityError(CardLeaseError):
    """Raised when a board has reached its concurrent AI slot cap."""

    def __init__(self, message: str, *, max_slots: int, active_slots: int):
        super().__init__(message)
        self.max_slots = max_slots
        self.active_slots = active_slots


class CardLeaseInvalidTokenError(CardLeaseError):
    """Raised when a heartbeat/release token is missing, mismatched, or expired."""


_utc = SafeDateTime.as_utc


def _hash_token(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _validate_ttl(ttl_seconds: int) -> int:
    if not isinstance(ttl_seconds, int) or isinstance(ttl_seconds, bool):
        raise CardLeaseError("ttl_seconds must be an integer")
    if not (MIN_LEASE_TTL_SECONDS <= ttl_seconds <= MAX_LEASE_TTL_SECONDS):
        raise CardLeaseError(f"ttl_seconds must be between {MIN_LEASE_TTL_SECONDS} and {MAX_LEASE_TTL_SECONDS}")
    return ttl_seconds


def _pick_non_overlapping_glyph(holder_name: str, used_glyphs: set[str]) -> str:
    digest = hashlib.sha256(holder_name.strip().lower().encode("utf-8")).digest()
    start = int.from_bytes(digest[:2], "big") % len(SUBAGENT_GLYPH_IDS)
    for offset in range(len(SUBAGENT_GLYPH_IDS)):
        candidate = SUBAGENT_GLYPH_IDS[(start + offset) % len(SUBAGENT_GLYPH_IDS)]
        if candidate not in used_glyphs:
            return candidate
    return SUBAGENT_GLYPH_IDS[start]


def _unwrap(row: Any) -> Any:
    if row is None:
        return None
    if isinstance(row, CardWorkLease):
        return row
    return row[0]


def _serialize_lease(row: CardWorkLease) -> dict[str, Any]:
    return {
        "lease_uid": row.get_uid(),
        "card_uid": SnowflakeID(int(row.card_id)).to_short_code(),
        "holder_name": row.holder_name,
        "slot_index": int(row.slot_index),
        "glyph_id": row.glyph_id,
        "generation": int(row.generation),
        "expires_at": _utc(row.expires_at).isoformat(),
    }


def _lock_board(db, project_id: int) -> None:
    # PostgreSQL cannot row-lock an empty set of slots. SQLite serializes the
    # first UPDATE in the transaction, including when there is no stale row.
    if DbEngine.get_main_engine().dialect.name == "postgresql":
        db.exec(select(func.pg_advisory_xact_lock(func.hashtextextended(f"langboard_slots:{project_id}", 0))))


def _expire_stale_project_leases(db, project_id: int, now: datetime) -> None:
    db.exec(
        update(CardWorkLease)
        .where(
            CardWorkLease.project_id == project_id,
            CardWorkLease.state == "active",
            CardWorkLease.expires_at <= now,
        )
        .values(state="expired", released_at=now)
    )


def claim_card_slot(
    *,
    project_id: int,
    card_id: int,
    holder_name: str,
    holder_user_id: int | None = None,
    ttl_seconds: int = DEFAULT_LEASE_TTL_SECONDS,
    max_slots: int = DEFAULT_MAX_SLOTS,
    generation: int = 0,
    managed_token: str | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Atomically claim one board work slot and non-overlapping micro-glyph for a card."""
    clean_holder = holder_name.strip()
    if not clean_holder or len(clean_holder) > 120:
        raise CardLeaseError("holder_name must be 1..120 characters")
    ttl = _validate_ttl(ttl_seconds)
    if not isinstance(max_slots, int) or not (1 <= max_slots <= 20):
        raise CardLeaseError("max_slots must be between 1 and 20")
    with DbSession.atomic() as db:
        _lock_board(db, project_id)
        current_time = _utc(now or SafeDateTime.now())
        _expire_stale_project_leases(db, int(project_id), current_time)
        active_rows = [
            _unwrap(row)
            for row in db.exec(
                select(CardWorkLease)
                .where(
                    CardWorkLease.project_id == int(project_id),
                    CardWorkLease.state == "active",
                    CardWorkLease.expires_at > current_time,
                )
                .order_by(CardWorkLease.slot_index)
            ).all()
        ]
        for existing in active_rows:
            if int(existing.card_id) == int(card_id):
                raise CardLeaseConflictError(
                    f"Card already leased by {existing.holder_name} (slot {existing.slot_index})",
                    _serialize_lease(existing),
                )
        if len(active_rows) >= max_slots:
            raise BoardSlotCapacityError(
                f"Board AI slot capacity reached ({len(active_rows)}/{max_slots})",
                max_slots=max_slots,
                active_slots=len(active_rows),
            )
        used_slots = {int(row.slot_index) for row in active_rows}
        used_glyphs = {row.glyph_id for row in active_rows}
        slot_index = next(idx for idx in range(1, max_slots + 1) if idx not in used_slots)
        glyph_id = _pick_non_overlapping_glyph(clean_holder, used_glyphs)

        raw_token = managed_token or secrets.token_hex(32)
        lease = CardWorkLease(
            project_id=int(project_id),
            card_id=int(card_id),
            slot_index=slot_index,
            glyph_id=glyph_id,
            holder_name=clean_holder,
            holder_user_id=int(holder_user_id) if holder_user_id is not None else None,
            lease_token_hash=_hash_token(raw_token),
            generation=int(generation),
            state="active",
            expires_at=current_time + timedelta(seconds=ttl),
        )
        db.insert(lease)
        payload = _serialize_lease(lease)
        if managed_token is None:
            payload["lease_token"] = raw_token
        payload["max_slots"] = max_slots
        payload["active_slots"] = len(active_rows) + 1
        return payload


def _live_lease(db, project_id, card_id, lease_token, current_time, generation):
    if not lease_token or len(lease_token) < 16:
        raise CardLeaseInvalidTokenError("Invalid lease_token")
    lease = _unwrap(
        db.exec(
            select(CardWorkLease)
            .where(
                CardWorkLease.project_id == int(project_id),
                CardWorkLease.card_id == int(card_id),
                CardWorkLease.state == "active",
                CardWorkLease.expires_at > current_time,
            )
            .with_for_update()
        ).first()
    )
    if (
        lease is None
        or not secrets.compare_digest(lease.lease_token_hash, _hash_token(lease_token))
        or (generation is not None and lease.generation != generation)
    ):
        raise CardLeaseInvalidTokenError("No matching live lease for this execution")
    return lease


def heartbeat_card_slot(
    *,
    project_id: int,
    card_id: int,
    lease_token: str,
    ttl_seconds: int = DEFAULT_LEASE_TTL_SECONDS,
    generation: int | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Extend a live lease without shortening an existing deadline."""
    ttl = _validate_ttl(ttl_seconds)
    with DbSession.atomic() as db:
        _lock_board(db, project_id)
        current_time = _utc(now or SafeDateTime.now())
        _expire_stale_project_leases(db, project_id, current_time)
        lease = _live_lease(db, project_id, card_id, lease_token, current_time, generation)
        new_expiry = max(_utc(lease.expires_at), current_time + timedelta(seconds=ttl))
        db.exec(update(CardWorkLease).where(CardWorkLease.id == lease.id).values(expires_at=new_expiry))
        payload = _serialize_lease(lease)
        payload["expires_at"] = new_expiry.isoformat()
        return payload


def release_card_slot(
    *,
    project_id: int,
    card_id: int,
    lease_token: str,
    outcome: str = "completed",
    generation: int | None = None,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Release an active card work lease immediately."""
    if outcome not in {"completed", "paused", "failed"}:
        raise CardLeaseError("outcome must be one of completed, paused, failed")
    with DbSession.atomic() as db:
        _lock_board(db, project_id)
        current_time = _utc(now or SafeDateTime.now())
        _expire_stale_project_leases(db, project_id, current_time)
        lease = _live_lease(db, project_id, card_id, lease_token, current_time, generation)
        db.exec(
            update(CardWorkLease)
            .where(CardWorkLease.id == lease.id)
            .values(state="released", outcome=outcome, released_at=current_time)
        )
        return {"released": True, "lease_uid": lease.get_uid(), "outcome": outcome}


def force_release_card_slot(
    *,
    project_id: int,
    card_id: int,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Allow an authorized human/board member to force-release a stuck AI lease."""
    with DbSession.atomic() as db:
        _lock_board(db, project_id)
        current_time = _utc(now or SafeDateTime.now())
        _expire_stale_project_leases(db, project_id, current_time)
        rows = [
            _unwrap(row)
            for row in db.exec(
                select(CardWorkLease).where(
                    CardWorkLease.project_id == int(project_id),
                    CardWorkLease.card_id == int(card_id),
                    CardWorkLease.state == "active",
                )
            ).all()
        ]
        if rows:
            db.exec(
                update(CardWorkLease)
                .where(CardWorkLease.id.in_([row.id for row in rows]))
                .values(state="force_released", outcome="force_released", released_at=current_time)
            )
        return {"released": bool(rows), "released_count": len(rows)}


def active_card_leases(card_ids: list[int], *, now: datetime | None = None) -> dict[int, dict[str, Any]]:
    """Batch-read currently active non-expired leases for work_state projection."""
    if not card_ids:
        return {}
    current_time = _utc(now or SafeDateTime.now())
    try:
        with DbSession.use(readonly=False) as db:
            rows = [
                _unwrap(row)
                for row in db.exec(
                    select(CardWorkLease)
                    .where(
                        CardWorkLease.card_id.in_([int(cid) for cid in card_ids]),
                        CardWorkLease.state == "active",
                        CardWorkLease.expires_at > current_time,
                    )
                    .order_by(CardWorkLease.id.desc())
                ).all()
            ]
    except (OperationalError, ProgrammingError):
        # Minimal SQLite unit-test schemas may not include card_work_lease.
        return {}
    result: dict[int, dict[str, Any]] = {}
    for row in rows:
        cid = int(row.card_id)
        if cid not in result:
            result[cid] = _serialize_lease(row)
    return result


def list_board_active_leases(
    project_id: int,
    *,
    max_slots: int = DEFAULT_MAX_SLOTS,
    now: datetime | None = None,
) -> dict[str, Any]:
    """Return active AI leases and slot capacity for a board."""
    current_time = _utc(now or SafeDateTime.now())
    try:
        with DbSession.use(readonly=False) as db:
            rows = [
                _unwrap(row)
                for row in db.exec(
                    select(CardWorkLease)
                    .where(
                        CardWorkLease.project_id == int(project_id),
                        CardWorkLease.state == "active",
                        CardWorkLease.expires_at > current_time,
                    )
                    .order_by(CardWorkLease.slot_index)
                ).all()
            ]
    except (OperationalError, ProgrammingError):
        rows = []
    items = [_serialize_lease(row) for row in rows]
    return {
        "max_slots": max_slots,
        "active_slots": len(items),
        "leases": items,
    }

"""Provide explicit relationship meanings without reclassifying existing edges."""

import json
from pathlib import Path
from sqlalchemy import func, select
from ...core.db import DbSession, SqlBuilder
from ..models import GlobalCardRelationshipType


DEFAULTS_PATH = Path(__file__).parents[2] / "core/resources/locales/relationship_types.json"


def bootstrap_relationship_types():
    defaults = json.loads(DEFAULTS_PATH.read_text(encoding="utf-8"))
    with DbSession.atomic() as db:
        db.exec(select(func.pg_advisory_xact_lock(7104389251164)))
        rows = db.exec(SqlBuilder.select.table(GlobalCardRelationshipType)).all()
        existing_semantics = {row.machine_semantic for row in rows if row.is_system_default}
        existing_pairs = {
            (row.machine_semantic, row.parent_name.strip(), row.child_name.strip())
            for row in rows
            if row.is_system_default
        }
        seen_core_semantics: set[str | None] = set()
        inserted = 0
        for definition in defaults:
            semantic = definition["machine_semantic"]
            pair = (semantic, definition["parent_name"].strip(), definition["child_name"].strip())
            is_first_for_semantic = semantic not in seen_core_semantics
            seen_core_semantics.add(semantic)
            # Keep the first canonical row per semantic matched by semantic (preserving renamed defaults),
            # and deduplicate additional built-in relationship presets by (semantic, parent_name, child_name).
            if is_first_for_semantic and semantic in existing_semantics:
                continue
            if pair in existing_pairs:
                continue
            db.insert(GlobalCardRelationshipType(**definition, is_system_default=True))
            existing_semantics.add(semantic)
            existing_pairs.add(pair)
            inserted += 1
        return {"inserted": inserted}

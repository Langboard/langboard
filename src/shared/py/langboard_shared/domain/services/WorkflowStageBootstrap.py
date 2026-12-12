"""Idempotent owner of built-in workflow defaults; migrations only own schema."""

import json
from pathlib import Path
from sqlalchemy import func, select
from ...core.db import DbSession, SqlBuilder
from ..models import WorkflowStageDefinition


DEFAULTS_PATH = Path(__file__).parents[2] / "core/resources/locales/workflow_stages.json"


def bootstrap_workflow_stages():
    defaults = json.loads(DEFAULTS_PATH.read_text(encoding="utf-8"))
    with DbSession.atomic() as db:
        db.exec(select(func.pg_advisory_xact_lock(7104389251163)))
        existing_rows = {row.key: row for row in db.exec(SqlBuilder.select.table(WorkflowStageDefinition)).all()}
        inserted = 0
        seeded_rules = 0
        from ..models import WorkflowRule
        from .factory.WorkflowRuleService import replace_rules, rows
        from .WorkflowRuleRegistry import default_rules_for_stage

        for definition in defaults:
            key = definition["key"]
            default_rules = definition.get("rules") or default_rules_for_stage(key)
            if key not in existing_rows:
                payload = dict(definition)
                payload.pop("rules", None)
                stage = WorkflowStageDefinition(**payload)
                db.insert(stage)
                replace_rules(db, stage, default_rules)
                inserted += 1
                if default_rules:
                    seeded_rules += 1
            elif default_rules:
                stage = existing_rows[key]
                # Only seed defaults on built-in stages that have never had any rules (active or retired),
                # so admin edits or explicit deletions are always respected.
                if stage.is_builtin and not rows(db, WorkflowRule, stage_id=stage.id):
                    replace_rules(db, stage, default_rules)
                    seeded_rules += 1
        return {"inserted": inserted, "seeded_rules": seeded_rules}

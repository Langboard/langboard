"""Modular workflow rule registry: condition specs, action specs, presets, and built-in stage defaults.

Adding a new workflow policy, action, condition, or stage default only requires registering
it here (plus its executor/evaluator hook when introducing a brand-new primitive).
"""

from __future__ import annotations

from copy import deepcopy
from dataclasses import dataclass, field
from typing import Any


DAY_SECONDS = 86_400
HOUR_SECONDS = 3_600


@dataclass(frozen=True)
class ConditionSpec:
    kind: str
    value_type: str  # "int" | "bool"
    operator: str  # "gte" | "eq"
    upper: int | None = None
    unit: str | None = None  # "duration_seconds" | "count" | None
    is_compaction_threshold: bool = False


@dataclass(frozen=True)
class ActionSpec:
    kind: str
    allowed_executors: frozenset[str]
    allowed_triggers: frozenset[str]
    is_native: bool = False
    allowed_config_keys: frozenset[str] = field(default_factory=frozenset)
    required_config_keys: frozenset[str] = field(default_factory=frozenset)


@dataclass(frozen=True)
class RulePreset:
    id: str
    name: dict[str, str]
    description: dict[str, str]
    recommended_stages: tuple[str, ...]
    rule: dict[str, Any]

    def materialize(self, locale: str = "ko") -> dict[str, Any]:
        rule = deepcopy(self.rule)
        rule["name"] = self.name.get(locale) or self.name.get("en") or rule["name"]
        return rule

    def to_catalog_entry(self) -> dict[str, Any]:
        return {
            "id": self.id,
            "name": dict(self.name),
            "description": dict(self.description),
            "recommended_stages": list(self.recommended_stages),
            "rule": deepcopy(self.rule),
        }


CONDITION_SPECS: dict[str, ConditionSpec] = {
    "stage_residency_seconds": ConditionSpec(
        kind="stage_residency_seconds",
        value_type="int",
        operator="gte",
        upper=31_536_000,
        unit="duration_seconds",
    ),
    "uncompacted_characters": ConditionSpec(
        kind="uncompacted_characters",
        value_type="int",
        operator="gte",
        upper=500_000,
        unit="count",
        is_compaction_threshold=True,
    ),
    "uncompacted_comments": ConditionSpec(
        kind="uncompacted_comments",
        value_type="int",
        operator="gte",
        upper=100_000,
        unit="count",
        is_compaction_threshold=True,
    ),
    "uncompacted_turns": ConditionSpec(
        kind="uncompacted_turns",
        value_type="int",
        operator="gte",
        upper=100_000,
        unit="count",
        is_compaction_threshold=True,
    ),
    "actor_is_not_author": ConditionSpec(kind="actor_is_not_author", value_type="bool", operator="eq"),
    "has_unfinished_items": ConditionSpec(kind="has_unfinished_items", value_type="bool", operator="eq"),
    "timers_stopped": ConditionSpec(kind="timers_stopped", value_type="bool", operator="eq"),
    "approvals_clear": ConditionSpec(kind="approvals_clear", value_type="bool", operator="eq"),
    "dependencies_clear": ConditionSpec(kind="dependencies_clear", value_type="bool", operator="eq"),
}


ACTION_SPECS: dict[str, ActionSpec] = {
    "checkitems.complete": ActionSpec(
        kind="checkitems.complete",
        allowed_executors=frozenset({"event_actor"}),
        allowed_triggers=frozenset({"stage_entered", "event"}),
        is_native=True,
    ),
    "timers.stop": ActionSpec(
        kind="timers.stop",
        allowed_executors=frozenset({"event_actor"}),
        allowed_triggers=frozenset({"stage_entered", "event"}),
        is_native=True,
    ),
    "author.notify": ActionSpec(
        kind="author.notify",
        allowed_executors=frozenset({"event_actor"}),
        allowed_triggers=frozenset({"stage_entered", "event"}),
        is_native=True,
    ),
    "stakeholders.notify": ActionSpec(
        kind="stakeholders.notify",
        allowed_executors=frozenset({"system", "event_actor"}),
        allowed_triggers=frozenset({"stage_entered", "event", "interval"}),
        is_native=True,
        allowed_config_keys=frozenset({"include_author", "include_subscribers"}),
    ),
    "card.complete": ActionSpec(
        kind="card.complete",
        allowed_executors=frozenset({"system", "event_actor"}),
        allowed_triggers=frozenset({"stage_entered", "event", "interval"}),
        is_native=True,
        allowed_config_keys=frozenset({"move_to_closed_stage", "complete_checkitems"}),
    ),
    "bot.invoke": ActionSpec(
        kind="bot.invoke",
        allowed_executors=frozenset({"bot"}),
        allowed_triggers=frozenset({"stage_entered", "event", "interval"}),
        is_native=False,
        allowed_config_keys=frozenset({"bot_uid", "schedule_uid"}),
        required_config_keys=frozenset({"bot_uid"}),
    ),
    "comments.compact": ActionSpec(
        kind="comments.compact",
        allowed_executors=frozenset({"compactor"}),
        allowed_triggers=frozenset({"stage_entered", "event", "interval"}),
        is_native=False,
        allowed_config_keys=frozenset({"best_effort"}),
    ),
    "card.archive": ActionSpec(
        kind="card.archive",
        allowed_executors=frozenset({"compactor", "system"}),
        allowed_triggers=frozenset({"stage_entered", "event", "interval"}),
        is_native=False,
        allowed_config_keys=frozenset({"archive_after_seconds", "require_verification"}),
        required_config_keys=frozenset({"archive_after_seconds"}),
    ),
}


NUMERIC_CONDITIONS = {k for k, spec in CONDITION_SPECS.items() if spec.value_type == "int"}
BOOLEAN_CONDITIONS = {k for k, spec in CONDITION_SPECS.items() if spec.value_type == "bool"}
COMPACTION_CONDITIONS = {k for k, spec in CONDITION_SPECS.items() if spec.is_compaction_threshold}
NATIVE_ACTIONS = {k for k, spec in ACTION_SPECS.items() if spec.is_native}
ACTION_KINDS = set(ACTION_SPECS.keys())


WORKFLOW_RULE_PRESETS: tuple[RulePreset, ...] = (
    RulePreset(
        id="review_stale_notify",
        name={
            "ko": "검토 2일 경과 시 작성자·구독자 알림",
            "en": "Notify author & subscribers after 2 days in review",
        },
        description={
            "ko": "카드가 검토 단계에 2일 이상 머물면 작성자와 카드 구독자에게 확인 알림을 보냅니다.",
            "en": "Remind the card author and subscribers when a card stays in review for 2+ days.",
        },
        recommended_stages=("review",),
        rule={
            "name": "검토 2일 경과 시 작성자·구독자 알림",
            "is_enabled": True,
            "trigger": {"kind": "interval", "interval_seconds": HOUR_SECONDS},
            "condition_match": "all",
            "conditions": [
                {"kind": "stage_residency_seconds", "operator": "gte", "value": 2 * DAY_SECONDS},
            ],
            "actions": [
                {
                    "kind": "stakeholders.notify",
                    "executor": {"kind": "system"},
                    "config": {"include_author": True, "include_subscribers": True},
                    "requires_previous_success": False,
                }
            ],
        },
    ),
    RulePreset(
        id="review_auto_complete",
        name={
            "ko": "검토 10일 경과 시 자동 완료",
            "en": "Auto-complete after 10 days in review",
        },
        description={
            "ko": "카드가 검토 단계에 10일 이상 머물면 완료 단계 칼럼으로 이동하고 완료 처리합니다.",
            "en": "Move to the board's Closed column and mark completed after 10+ days in review.",
        },
        recommended_stages=("review",),
        rule={
            "name": "검토 10일 경과 시 자동 완료",
            "is_enabled": True,
            "trigger": {"kind": "interval", "interval_seconds": HOUR_SECONDS},
            "condition_match": "all",
            "conditions": [
                {"kind": "stage_residency_seconds", "operator": "gte", "value": 10 * DAY_SECONDS},
            ],
            "actions": [
                {
                    "kind": "card.complete",
                    "executor": {"kind": "system"},
                    "config": {"move_to_closed_stage": True, "complete_checkitems": True},
                    "requires_previous_success": False,
                }
            ],
        },
    ),
    RulePreset(
        id="closed_compact_archive",
        name={
            "ko": "완료 3일 경과 시 자동 압축 후 아카이브",
            "en": "Auto-compact & archive after 3 days in closed",
        },
        description={
            "ko": "카드가 완료 단계에 3일 이상 머물면 댓글을 압축(모델 미설정·비정상 시 건너뜀)한 뒤 자동 아카이브합니다.",
            "en": "After 3+ days in Closed, compact comments if the compactor is healthy (otherwise skip) and archive.",
        },
        recommended_stages=("closed",),
        rule={
            "name": "완료 3일 경과 시 자동 압축 후 아카이브",
            "is_enabled": True,
            "trigger": {"kind": "interval", "interval_seconds": HOUR_SECONDS},
            "condition_match": "all",
            "conditions": [
                {"kind": "stage_residency_seconds", "operator": "gte", "value": 3 * DAY_SECONDS},
            ],
            "actions": [
                {
                    "kind": "comments.compact",
                    "executor": {"kind": "compactor"},
                    "config": {"best_effort": True},
                    "requires_previous_success": False,
                },
                {
                    "kind": "card.archive",
                    "executor": {"kind": "system"},
                    "config": {"archive_after_seconds": 0, "require_verification": False},
                    "requires_previous_success": False,
                },
            ],
        },
    ),
    RulePreset(
        id="stage_entry_notify_author",
        name={
            "ko": "단계 진입 시 작성자 알림",
            "en": "Notify author on stage entry",
        },
        description={
            "ko": "작성자가 아닌 다른 사람이 카드를 이 단계로 옮기면 작성자에게 알림을 보냅니다.",
            "en": "Notify the card author whenever someone else moves the card into this stage.",
        },
        recommended_stages=("review", "closed", "waiting_customer_reply"),
        rule={
            "name": "단계 진입 시 작성자 알림",
            "is_enabled": True,
            "trigger": {"kind": "stage_entered"},
            "condition_match": "all",
            "conditions": [
                {"kind": "actor_is_not_author", "operator": "eq", "value": True},
            ],
            "actions": [
                {
                    "kind": "author.notify",
                    "executor": {"kind": "event_actor"},
                    "config": {},
                    "requires_previous_success": False,
                }
            ],
        },
    ),
    RulePreset(
        id="stage_entry_complete_checkitems",
        name={
            "ko": "단계 진입 시 미완료 체크항목 일괄 완료",
            "en": "Complete unchecked items on stage entry",
        },
        description={
            "ko": "카드가 이 단계로 들어오면 남아 있는 미완료 체크항목을 자동으로 완료 처리합니다.",
            "en": "Automatically check off any remaining checklist items when entering this stage.",
        },
        recommended_stages=("closed",),
        rule={
            "name": "단계 진입 시 미완료 체크항목 일괄 완료",
            "is_enabled": True,
            "trigger": {"kind": "stage_entered"},
            "condition_match": "all",
            "conditions": [
                {"kind": "has_unfinished_items", "operator": "eq", "value": True},
            ],
            "actions": [
                {
                    "kind": "checkitems.complete",
                    "executor": {"kind": "event_actor"},
                    "config": {},
                    "requires_previous_success": False,
                }
            ],
        },
    ),
    RulePreset(
        id="stage_entry_stop_timers",
        name={
            "ko": "단계 진입 시 실행 중인 타이머 정지",
            "en": "Stop running timers on stage entry",
        },
        description={
            "ko": "카드가 이 단계로 이동하면 실행 중인 작업 타이머를 모두 중지합니다.",
            "en": "Stop any running work timers when a card enters this stage.",
        },
        recommended_stages=("review", "closed", "waiting_customer_reply"),
        rule={
            "name": "단계 진입 시 실행 중인 타이머 정지",
            "is_enabled": True,
            "trigger": {"kind": "stage_entered"},
            "condition_match": "all",
            "conditions": [],
            "actions": [
                {
                    "kind": "timers.stop",
                    "executor": {"kind": "event_actor"},
                    "config": {},
                    "requires_previous_success": False,
                }
            ],
        },
    ),
)

PRESETS_BY_ID: dict[str, RulePreset] = {preset.id: preset for preset in WORKFLOW_RULE_PRESETS}

STAGE_DEFAULT_PRESET_IDS: dict[str, tuple[str, ...]] = {
    "backlog": (),
    "ready": (),
    "active": (),
    "review": ("review_stale_notify", "review_auto_complete"),
    "closed": ("closed_compact_archive",),
    "reference": (),
    "waiting_customer_reply": (),
}


def default_rules_for_stage(stage_key: str, *, locale: str = "ko") -> list[dict[str, Any]]:
    preset_ids = STAGE_DEFAULT_PRESET_IDS.get(stage_key, ())
    return [PRESETS_BY_ID[pid].materialize(locale=locale) for pid in preset_ids if pid in PRESETS_BY_ID]


def build_rule_catalog(*, locale: str = "ko") -> dict[str, Any]:
    return {
        "presets": [preset.to_catalog_entry() for preset in WORKFLOW_RULE_PRESETS],
        "stage_defaults": {
            stage_key: default_rules_for_stage(stage_key, locale=locale)
            for stage_key in STAGE_DEFAULT_PRESET_IDS
        },
        "conditions": [
            {
                "kind": spec.kind,
                "value_type": spec.value_type,
                "operator": spec.operator,
                "upper": spec.upper,
                "unit": spec.unit,
                "is_compaction_threshold": spec.is_compaction_threshold,
            }
            for spec in CONDITION_SPECS.values()
        ],
        "actions": [
            {
                "kind": spec.kind,
                "allowed_executors": sorted(spec.allowed_executors),
                "allowed_triggers": sorted(spec.allowed_triggers),
                "is_native": spec.is_native,
            }
            for spec in ACTION_SPECS.values()
        ],
    }

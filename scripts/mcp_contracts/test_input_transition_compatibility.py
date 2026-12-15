"""Check legacy sample arguments and rollback boundaries against captured schemas."""

import json
import sys
from pathlib import Path
from jsonschema import Draft202012Validator


def main(baseline_path: Path, candidate_path: Path) -> None:
    baseline = json.loads(baseline_path.read_text())
    candidate = json.loads(candidate_path.read_text())
    old = {tool["name"]: tool["input_schema"] for tool in baseline["contract"]["tools"]}
    new = {tool["name"]: tool["input_schema"] for tool in candidate["contract"]["tools"]}
    cases = {
        "change_card_details": {"project_uid": "p", "card_uid": "c"},
        "create_card": {
            "project_uid": "p",
            "column_uid": "column",
            "title": "title",
            "description": None,
            "assign_user_uids": None,
        },
        "search_project_cards": {"project_uid": "p", "query": "query"},
        "update_bot_hook": {
            "project_uid": "p",
            "bot_uid": "b",
            "target_table": "card",
            "hook_uid": "h",
            "events": None,
            "active": None,
        },
        "upsert_bot_hook": {
            "project_uid": "p",
            "bot_uid": "b",
            "target_table": "card",
            "target_uid": "t",
            "events": [],
            "active": True,
        },
    }
    leftmost_args = {"project_uid": "p", "title": "title"}
    Draft202012Validator(old["create_card_in_leftmost_column"]).validate(leftmost_args)
    assert "create_card_in_leftmost_column" not in new
    Draft202012Validator(new["create_card"]).validate({**cases["create_card"], "column_uid": "leftmost"})
    for name, payload in cases.items():
        Draft202012Validator(old[name]).validate(payload)
        Draft202012Validator(new[name]).validate(payload)
    for name in ("update_bot_hook", "upsert_bot_hook"):
        old_events = old[name]["$defs"]["BotTriggerCondition"]["enum"]
        for event in old_events:
            payload = {**cases[name], "events": [event]}
            Draft202012Validator(old[name]).validate(payload)
            Draft202012Validator(new[name]).validate(payload)
    for name in ("create_card", "change_card_details"):
        assert "next_action" not in new[name]["properties"]
    for action, fields in (
        ("add", {"content": "example"}),
        ("edit", {"comment_uid": "m", "content": "example"}),
        ("delete", {"comment_uid": "m"}),
        ("react", {"comment_uid": "m", "reaction": "heart"}),
    ):
        Draft202012Validator(new["change_card_comment"]).validate(
            {"project_uid": "p", "card_uid": "c", "change": {"action": action, **fields}}
        )
    for name, field, value in (("search_project_cards", "limit", 10),):
        payload = {**cases[name], field: value}
        assert Draft202012Validator(new[name]).is_valid(payload)
        assert not Draft202012Validator(old[name]).is_valid(payload)
    for name in ("create_card", "change_card_details"):
        for priority in ("P0", "P1", "P2", "P3"):
            payload = {**cases[name], "priority": priority}
            Draft202012Validator(new[name]).validate(payload)
            assert not Draft202012Validator(old[name]).is_valid(payload)
        Draft202012Validator(new[name]).validate({**cases[name], "priority": None})
        for priority in ("P4", "high", 1, False):
            assert not Draft202012Validator(new[name]).is_valid({**cases[name], "priority": priority})
    print("Retained legacy examples and canonical leftmost creation accepted; rollback rejection confirmed.")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("usage: test_input_transition_compatibility.py BASELINE CANDIDATE")
    main(Path(sys.argv[1]), Path(sys.argv[2]))

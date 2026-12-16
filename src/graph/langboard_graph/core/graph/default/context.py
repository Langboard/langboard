from typing import Any
from .privacy import redact_graph_credentials
from .state import DefaultGraphState


def resolve_runtime_scope(rest_data: dict[str, Any], variables: dict[str, Any]) -> tuple[str, str | None]:
    """Approval type and identifier must select the same runtime document."""
    keys = {
        "card": "card_uid",
        "project_wiki": "project_wiki_uid",
        "project_column": "project_column_uid",
        "project": "project_uid",
    }
    scope = rest_data.get("chat_scope")
    if not isinstance(scope, str) or scope not in keys:
        scope = next((name for name, key in keys.items() if rest_data.get(key)), "project")
    uid = rest_data.get(keys[scope])
    if scope == "project" and (not isinstance(uid, str) or not uid):
        uid = variables.get("project_uid")
    return scope, uid if isinstance(uid, str) and uid else None


def create_runtime_context_state(tweaks: dict[str, Any]) -> DefaultGraphState:
    tweaks = redact_graph_credentials(tweaks)
    variables = get_variables(tweaks)
    rest_data = get_rest_data(variables)
    related_cards = rest_data.get("related_cards")
    related_cards = related_cards if isinstance(related_cards, dict) else {}

    parent_cards = _get_related_cards(related_cards, "parents")
    child_cards = _get_related_cards(related_cards, "children")
    relationship_context = [{"direction": "parent", **parent_card} for parent_card in parent_cards] + [
        {"direction": "child", **child_card} for child_card in child_cards
    ]

    return {
        "project_context": _create_project_context(variables, rest_data),
        "card_context": _create_card_context(rest_data),
        "parent_cards": parent_cards,
        "child_cards": child_cards,
        "relationship_context": relationship_context,
        "ontology_context": _get_ontology_context(tweaks, variables, rest_data),
    }


def get_variables(tweaks: dict[str, Any]) -> dict[str, Any]:
    variables = tweaks.get("LangboardCalledVariablesComponent")
    return variables if isinstance(variables, dict) else {}


def get_rest_data(variables: dict[str, Any]) -> dict[str, Any]:
    rest_data = variables.get("rest_data")
    return rest_data if isinstance(rest_data, dict) else {}


def get_origin_type(variables: dict[str, Any], rest_data: dict[str, Any]) -> str:
    origin_type = rest_data.get("origin_type")
    if isinstance(origin_type, str) and origin_type:
        return origin_type

    event = variables.get("event")
    if event == "chat":
        return "chat"
    if event == "bot_cron_scheduled":
        return "schedule"
    if event == "bot_mentioned":
        return "manual_scope_run"
    if event in {"trigger", "schedule", "editor", "manual_scope_run"}:
        return str(event)
    if isinstance(event, str) and event:
        return "trigger"
    return "chat"


def get_document_name(rest_data: dict[str, Any]) -> str | None:
    value = rest_data.get("document_name")
    if isinstance(value, str) and value:
        return value
    return None


def _get_related_cards(related_cards: dict[str, Any], key: str) -> list[dict[str, Any]]:
    records = related_cards.get(key)
    if not isinstance(records, list):
        return []
    return [record for record in records if isinstance(record, dict)]


def _create_project_context(variables: dict[str, Any], rest_data: dict[str, Any]) -> dict[str, Any]:
    return {
        "project_uid": variables.get("project_uid") or rest_data.get("project_uid"),
        "event": variables.get("event") or "chat",
        "current_runner_type": variables.get("current_runner_type"),
        "current_runner_data": variables.get("current_runner_data"),
    }


def _create_card_context(rest_data: dict[str, Any]) -> dict[str, Any] | None:
    card_uid = rest_data.get("card_uid")
    if not card_uid:
        return None
    return {
        "card_uid": card_uid,
        "project_uid": rest_data.get("project_uid"),
        "project_column_uid": rest_data.get("project_column_uid"),
    }


def _get_ontology_context(
    tweaks: dict[str, Any],
    variables: dict[str, Any],
    rest_data: dict[str, Any],
) -> dict[str, Any] | None:
    graph_config = tweaks.get("Graph")
    candidates = [
        graph_config.get("ontology_context") if isinstance(graph_config, dict) else None,
        variables.get("ontology_context"),
        rest_data.get("ontology_context"),
    ]
    for candidate in candidates:
        if isinstance(candidate, dict):
            return candidate
    return None

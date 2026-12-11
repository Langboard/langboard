"""LangboardQL v1 — read-only, bounded, batched GraphQL query engine.

Reuses native Langboard domain models, CardVisibilityPolicy (including customer-only
audience isolation), workflow stage definitions, and CardService.get_work_states
without introducing a separate graph store or N+1 query paths.
"""

from __future__ import annotations

import base64
import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from time import perf_counter
from typing import Any

from sqlalchemy import and_, func, or_
from sqlalchemy.orm import load_only

from ...core.db import DbSession, SqlBuilder
from ...core.security.CollaborationChannel import CollaborationChannel
from ...core.types import SnowflakeID
from ..models import (
    Bot,
    Card,
    CardAssignedProjectLabel,
    CardAssignedUser,
    CardComment,
    CardRelationship,
    GlobalCardRelationshipType,
    Project,
    ProjectColumn,
    ProjectLabel,
    User,
    WorkflowStageDefinition,
)
from .CardVisibilityPolicy import CardVisibility, CardVisibilityContext, card_visibility_scope


# ---------------------------------------------------------------------------
# Hard execution limits (server-enforced before touching the database)
# ---------------------------------------------------------------------------

MAX_QUERY_BYTES = 8_192
MAX_QUERY_DEPTH = 5
MAX_FIRST = 25
DEFAULT_FIRST = 20
MAX_BOARDS_FIRST = 50
DEFAULT_BOARDS_FIRST = 20
MAX_COMMENTS_LAST = 10
DEFAULT_COMMENTS_LAST = 3
DEFAULT_COMMENT_MAX_LENGTH = 400
MAX_COMMENT_MAX_LENGTH = 2_000
MAX_RELATIONSHIP_DEPTH = 2
MAX_RELATIONSHIPS_PER_CARD = 25
MAX_COMPLEXITY = 220
MAX_RESPONSE_BYTES = 32_768
DEFAULT_DESCRIPTION_MAX_LENGTH = 1_200
MAX_DESCRIPTION_MAX_LENGTH = 4_000


class LangboardQLError(ValueError):
    """Structured query syntax, validation, or safety-limit error."""

    def __init__(self, message: str, *, code: str = "BAD_QUERY") -> None:
        super().__init__(message)
        self.code = code


class LangboardQLPermissionError(PermissionError):
    """Raised when the caller has no read access to a requested board."""


# ---------------------------------------------------------------------------
# Zero-dependency strict read-only GraphQL parser
# ---------------------------------------------------------------------------

_TOKEN_RE = re.compile(
    r"""
    (?P<WS>[\s,]+)
  | (?P<COMMENT>\#[^\n]*)
  | (?P<PUNCT>[{}\(\)\[\]:=!])
  | (?P<SPREAD>\.\.\.)
  | (?P<VAR>\$[A-Za-z_][A-Za-z0-9_]*)
  | (?P<STRING>"(?:\\["\\/bfnrt]|\\u[0-9A-Fa-f]{4}|[^"\\\n])*")
  | (?P<FLOAT>-?(?:0|[1-9][0-9]*)(?:\.[0-9]+(?:[eE][+-]?[0-9]+)?|[eE][+-]?[0-9]+))
  | (?P<INT>-?(?:0|[1-9][0-9]*))
  | (?P<NAME>[A-Za-z_][A-Za-z0-9_]*)
    """,
    re.VERBOSE,
)


@dataclass(frozen=True)
class _Token:
    kind: str
    value: str
    pos: int


@dataclass(frozen=True)
class FieldNode:
    name: str
    alias: str | None = None
    arguments: dict[str, Any] = field(default_factory=dict)
    selections: tuple[FieldNode, ...] = ()

    @property
    def output_key(self) -> str:
        return self.alias or self.name


@dataclass(frozen=True)
class VariableRef:
    name: str


@dataclass(frozen=True)
class ParsedQuery:
    operation_name: str | None
    variable_defaults: dict[str, Any]
    selections: tuple[FieldNode, ...]


def _tokenize(source: str) -> list[_Token]:
    tokens: list[_Token] = []
    pos = 0
    length = len(source)
    while pos < length:
        match = _TOKEN_RE.match(source, pos)
        if not match:
            snippet = source[pos : pos + 20].replace("\n", " ")
            raise LangboardQLError(f"Unexpected token near {snippet!r} at offset {pos}", code="SYNTAX_ERROR")
        kind = match.lastgroup
        value = match.group()
        pos = match.end()
        if kind in ("WS", "COMMENT"):
            continue
        if kind == "SPREAD":
            raise LangboardQLError(
                "Fragments and inline spreads (...) are not supported in LangboardQL v1; select fields directly.",
                code="UNSUPPORTED_SYNTAX",
            )
        tokens.append(_Token(kind=kind or "", value=value, pos=match.start()))
    return tokens


class _Parser:
    def __init__(self, tokens: list[_Token]) -> None:
        self.tokens = tokens
        self.idx = 0

    def peek(self, offset: int = 0) -> _Token | None:
        target = self.idx + offset
        return self.tokens[target] if 0 <= target < len(self.tokens) else None

    def consume(self, expected_kind: str | None = None, expected_value: str | None = None) -> _Token:
        tok = self.peek()
        if tok is None:
            raise LangboardQLError("Unexpected end of query", code="SYNTAX_ERROR")
        if expected_kind is not None and tok.kind != expected_kind:
            raise LangboardQLError(
                f"Expected {expected_kind} but got {tok.value!r} at offset {tok.pos}", code="SYNTAX_ERROR"
            )
        if expected_value is not None and tok.value != expected_value:
            raise LangboardQLError(
                f"Expected {expected_value!r} but got {tok.value!r} at offset {tok.pos}", code="SYNTAX_ERROR"
            )
        self.idx += 1
        return tok

    def parse_document(self) -> ParsedQuery:
        tok = self.peek()
        if tok is None:
            raise LangboardQLError("Query is empty", code="SYNTAX_ERROR")
        op_name: str | None = None
        var_defaults: dict[str, Any] = {}
        if tok.kind == "NAME":
            if tok.value in ("mutation", "subscription"):
                raise LangboardQLError(
                    f"LangboardQL v1 is strictly read-only; {tok.value!r} operations are not allowed.",
                    code="READ_ONLY",
                )
            if tok.value != "query":
                raise LangboardQLError(
                    f"Expected 'query' or '{{' at offset {tok.pos}, got {tok.value!r}", code="SYNTAX_ERROR"
                )
            self.consume("NAME", "query")
            if self.peek() and self.peek().kind == "NAME":
                op_name = self.consume("NAME").value
            if self.peek() and self.peek().value == "(":
                var_defaults = self._parse_variable_definitions()
        selections = self._parse_selection_set()
        if self.peek() is not None:
            extra = self.peek()
            raise LangboardQLError(
                f"Unexpected trailing token {extra.value!r} at offset {extra.pos}", code="SYNTAX_ERROR"
            )
        if not selections:
            raise LangboardQLError("Query selection set cannot be empty", code="SYNTAX_ERROR")
        return ParsedQuery(operation_name=op_name, variable_defaults=var_defaults, selections=selections)

    def _parse_variable_definitions(self) -> dict[str, Any]:
        defaults: dict[str, Any] = {}
        self.consume("PUNCT", "(")
        while self.peek() and self.peek().value != ")":
            var_tok = self.consume("VAR")
            var_name = var_tok.value[1:]
            self.consume("PUNCT", ":")
            self._skip_type_ref()
            if self.peek() and self.peek().value == "=":
                self.consume("PUNCT", "=")
                defaults[var_name] = self._parse_value(allow_var=False)
        self.consume("PUNCT", ")")
        return defaults

    def _skip_type_ref(self) -> None:
        tok = self.peek()
        if tok is None:
            raise LangboardQLError("Unexpected end of query in variable type", code="SYNTAX_ERROR")
        if tok.value == "[":
            self.consume("PUNCT", "[")
            self._skip_type_ref()
            self.consume("PUNCT", "]")
        else:
            self.consume("NAME")
        if self.peek() and self.peek().value == "!":
            self.consume("PUNCT", "!")

    def _parse_selection_set(self) -> tuple[FieldNode, ...]:
        self.consume("PUNCT", "{")
        fields: list[FieldNode] = []
        while self.peek() and self.peek().value != "}":
            fields.append(self._parse_field())
        self.consume("PUNCT", "}")
        return tuple(fields)

    def _parse_field(self) -> FieldNode:
        first_name = self.consume("NAME").value
        alias: str | None = None
        if self.peek() and self.peek().value == ":":
            self.consume("PUNCT", ":")
            alias = first_name
            field_name = self.consume("NAME").value
        else:
            field_name = first_name

        arguments: dict[str, Any] = {}
        if self.peek() and self.peek().value == "(":
            self.consume("PUNCT", "(")
            while self.peek() and self.peek().value != ")":
                arg_name = self.consume("NAME").value
                self.consume("PUNCT", ":")
                arguments[arg_name] = self._parse_value(allow_var=True)
            self.consume("PUNCT", ")")

        selections: tuple[FieldNode, ...] = ()
        if self.peek() and self.peek().value == "{":
            selections = self._parse_selection_set()
        return FieldNode(name=field_name, alias=alias, arguments=arguments, selections=selections)

    def _parse_value(self, *, allow_var: bool) -> Any:
        tok = self.peek()
        if tok is None:
            raise LangboardQLError("Unexpected end of query while reading value", code="SYNTAX_ERROR")
        if tok.kind == "VAR":
            if not allow_var:
                raise LangboardQLError(f"Variables not allowed in default value at offset {tok.pos}", code="SYNTAX_ERROR")
            self.consume("VAR")
            return VariableRef(tok.value[1:])
        if tok.kind == "STRING":
            self.consume("STRING")
            return json.loads(tok.value)
        if tok.kind == "INT":
            self.consume("INT")
            return int(tok.value)
        if tok.kind == "FLOAT":
            self.consume("FLOAT")
            return float(tok.value)
        if tok.kind == "NAME":
            self.consume("NAME")
            if tok.value == "true":
                return True
            if tok.value == "false":
                return False
            if tok.value == "null":
                return None
            return tok.value  # Enum literal
        if tok.value == "[":
            self.consume("PUNCT", "[")
            items: list[Any] = []
            while self.peek() and self.peek().value != "]":
                items.append(self._parse_value(allow_var=allow_var))
            self.consume("PUNCT", "]")
            return items
        if tok.value == "{":
            self.consume("PUNCT", "{")
            obj: dict[str, Any] = {}
            while self.peek() and self.peek().value != "}":
                key = self.consume("NAME").value
                self.consume("PUNCT", ":")
                obj[key] = self._parse_value(allow_var=allow_var)
            self.consume("PUNCT", "}")
            return obj
        raise LangboardQLError(f"Unexpected value token {tok.value!r} at offset {tok.pos}", code="SYNTAX_ERROR")


def parse_langboardql(query: str) -> ParsedQuery:
    if not isinstance(query, str) or not query.strip():
        raise LangboardQLError("Query must be a non-empty string", code="SYNTAX_ERROR")
    if len(query.encode("utf-8")) > MAX_QUERY_BYTES:
        raise LangboardQLError(f"Query exceeds maximum size of {MAX_QUERY_BYTES} bytes", code="LIMIT_EXCEEDED")
    return _Parser(_tokenize(query)).parse_document()


def _resolve_value(value: Any, variables: dict[str, Any], defaults: dict[str, Any]) -> Any:
    if isinstance(value, VariableRef):
        if value.name in variables:
            return variables[value.name]
        if value.name in defaults:
            return defaults[value.name]
        return None
    if isinstance(value, list):
        return [_resolve_value(item, variables, defaults) for item in value]
    if isinstance(value, dict):
        return {k: _resolve_value(v, variables, defaults) for k, v in value.items()}
    return value


def _resolve_field_args(node: FieldNode, variables: dict[str, Any], defaults: dict[str, Any]) -> dict[str, Any]:
    return {k: _resolve_value(v, variables, defaults) for k, v in node.arguments.items()}


# ---------------------------------------------------------------------------
# Schema catalog & static cost / depth validation
# ---------------------------------------------------------------------------

ROOT_FIELDS = frozenset({"board", "boards", "card", "cards", "myWork"})
BOARD_SCALARS = frozenset({"uid", "title", "projectType", "starred"})
COLUMN_SCALARS = frozenset({"uid", "name", "workflowStage", "order", "isArchive"})
ASSIGNEE_SCALARS = frozenset({"uid", "name"})
LABEL_SCALARS = frozenset({"uid", "name", "color"})
CHECKLIST_SCALARS = frozenset({"total", "completed", "started", "paused"})
COMMENT_SCALARS = frozenset({"uid", "authorName", "createdAt", "updatedAt", "content"})
ORDER_BY_VALUES = frozenset({"PRIORITY", "UPDATED_DESC", "CREATED_DESC", "DEADLINE_ASC"})
WORK_STATE_SCALARS = frozenset(
    {
        "workflowStage",
        "completed",
        "blockerState",
        "directBlockerUids",
        "verificationState",
        "executionState",
        "materialKind",
        "lifecycle",
        "reasonCodes",
    }
)
PAGE_INFO_SCALARS = frozenset({"endCursor", "hasNextPage", "totalCount"})
CARD_SCALARS = frozenset(
    {
        "uid",
        "boardUid",
        "title",
        "priority",
        "order",
        "visibility",
        "nextAction",
        "deadlineAt",
        "createdAt",
        "updatedAt",
        "archivedAt",
        "url",
        "description",
        "commentCount",
    }
)
CARD_OBJECTS = frozenset({"column", "assignees", "labels", "checklistProgress", "workState", "relationships", "comments"})
REL_SCALARS = frozenset({"hop", "direction", "semantic", "relationName", "affectsReadiness", "viaCardUid"})
REL_CARD_SCALARS = CARD_SCALARS - {"description", "commentCount"}
REL_CARD_OBJECTS = frozenset({"column", "assignees", "workState"})


def _validate_and_score_query(
    parsed: ParsedQuery,
    variables: dict[str, Any],
) -> int:
    """Validate field names, nesting depth, argument bounds, and compute complexity."""
    total_complexity = 0

    for root in parsed.selections:
        if root.name not in ROOT_FIELDS:
            raise LangboardQLError(
                f"Unknown root field {root.name!r}. Supported roots: {', '.join(sorted(ROOT_FIELDS))}.",
                code="UNKNOWN_FIELD",
            )
        if not root.selections:
            raise LangboardQLError(f"Root field {root.name!r} requires a selection set.", code="SYNTAX_ERROR")
        args = _resolve_field_args(root, variables, parsed.variable_defaults)
        if root.name == "board":
            total_complexity += _validate_board(root, depth=1)
        elif root.name == "boards":
            first = args.get("first", DEFAULT_BOARDS_FIRST)
            if not isinstance(first, int) or isinstance(first, bool) or first < 1 or first > MAX_BOARDS_FIRST:
                raise LangboardQLError(
                    f"Argument 'first' on 'boards' must be an integer between 1 and {MAX_BOARDS_FIRST}.",
                    code="LIMIT_EXCEEDED",
                )
            total_complexity += _validate_board(root, depth=1) * max(1, (first + 9) // 10)
        elif root.name == "card":
            total_complexity += _validate_card(root.selections, variables, parsed.variable_defaults, depth=2, allow_rel=True)
        elif root.name in ("cards", "myWork"):
            first = args.get("first", DEFAULT_FIRST)
            if not isinstance(first, int) or isinstance(first, bool) or first < 1 or first > MAX_FIRST:
                raise LangboardQLError(
                    f"Argument 'first' on {root.name!r} must be an integer between 1 and {MAX_FIRST}.",
                    code="LIMIT_EXCEEDED",
                )
            order_by = args.get("orderBy")
            if order_by is not None and str(order_by).upper() not in ORDER_BY_VALUES:
                raise LangboardQLError(
                    f"Argument 'orderBy' on {root.name!r} must be one of {', '.join(sorted(ORDER_BY_VALUES))}.",
                    code="INVALID_ARGUMENT",
                )
            total_complexity += _validate_connection(
                root.selections, variables, parsed.variable_defaults, first=first
            )

    if total_complexity > MAX_COMPLEXITY:
        raise LangboardQLError(
            f"Query complexity {total_complexity} exceeds maximum limit of {MAX_COMPLEXITY}. "
            "Reduce 'first', 'relationships.depth', or the number of nested fields.",
            code="COMPLEXITY_EXCEEDED",
        )
    return total_complexity


def _validate_board(node: FieldNode, *, depth: int) -> int:
    cost = 2
    for child in node.selections:
        if child.name in BOARD_SCALARS:
            if child.selections:
                raise LangboardQLError(f"Scalar field 'board.{child.name}' cannot have sub-selections.", code="INVALID_SELECTION")
            cost += 1
        elif child.name == "columns":
            if depth + 1 > MAX_QUERY_DEPTH:
                raise LangboardQLError(f"Query depth exceeds maximum of {MAX_QUERY_DEPTH}.", code="DEPTH_EXCEEDED")
            cost += 2 + _validate_scalar_object(child, COLUMN_SCALARS, "board.columns")
        else:
            raise LangboardQLError(f"Unknown field 'board.{child.name}'.", code="UNKNOWN_FIELD")
    return cost


def _validate_connection(
    selections: tuple[FieldNode, ...],
    variables: dict[str, Any],
    defaults: dict[str, Any],
    *,
    first: int,
) -> int:
    cost = 2
    scale = max(1, (first + 4) // 5)  # 1..5 for first=1..25
    for child in selections:
        if child.name == "pageInfo":
            cost += 1 + _validate_scalar_object(child, PAGE_INFO_SCALARS, "pageInfo")
        elif child.name == "nodes":
            if not child.selections:
                raise LangboardQLError("Field 'nodes' requires a selection set.", code="SYNTAX_ERROR")
            node_cost = _validate_card(child.selections, variables, defaults, depth=2, allow_rel=True)
            cost += node_cost * scale
        else:
            raise LangboardQLError(f"Unknown connection field {child.name!r}. Expected 'pageInfo' or 'nodes'.", code="UNKNOWN_FIELD")
    return cost


def _validate_card(
    selections: tuple[FieldNode, ...],
    variables: dict[str, Any],
    defaults: dict[str, Any],
    *,
    depth: int,
    allow_rel: bool,
) -> int:
    if depth > MAX_QUERY_DEPTH:
        raise LangboardQLError(f"Query depth exceeds maximum of {MAX_QUERY_DEPTH}.", code="DEPTH_EXCEEDED")
    allowed_scalars = CARD_SCALARS if allow_rel else REL_CARD_SCALARS
    allowed_objects = CARD_OBJECTS if allow_rel else REL_CARD_OBJECTS
    cost = 1
    for child in selections:
        if child.name in allowed_scalars:
            if child.selections:
                raise LangboardQLError(f"Scalar field 'Card.{child.name}' cannot have sub-selections.", code="INVALID_SELECTION")
            if child.name == "description":
                args = _resolve_field_args(child, variables, defaults)
                max_len = args.get("maxLength", DEFAULT_DESCRIPTION_MAX_LENGTH)
                if not isinstance(max_len, int) or isinstance(max_len, bool) or max_len < 1 or max_len > MAX_DESCRIPTION_MAX_LENGTH:
                    raise LangboardQLError(
                        f"'description(maxLength)' must be between 1 and {MAX_DESCRIPTION_MAX_LENGTH}.",
                        code="LIMIT_EXCEEDED",
                    )
                cost += 3
            else:
                cost += 1
        elif child.name in allowed_objects:
            if depth + 1 > MAX_QUERY_DEPTH:
                raise LangboardQLError(f"Query depth exceeds maximum of {MAX_QUERY_DEPTH}.", code="DEPTH_EXCEEDED")
            if child.name == "column":
                cost += 2 + _validate_scalar_object(child, COLUMN_SCALARS, "Card.column")
            elif child.name == "assignees":
                cost += 2 + _validate_scalar_object(child, ASSIGNEE_SCALARS, "Card.assignees")
            elif child.name == "labels":
                cost += 2 + _validate_scalar_object(child, LABEL_SCALARS, "Card.labels")
            elif child.name == "checklistProgress":
                cost += 2 + _validate_scalar_object(child, CHECKLIST_SCALARS, "Card.checklistProgress")
            elif child.name == "workState":
                cost += 4 + _validate_scalar_object(child, WORK_STATE_SCALARS, "Card.workState")
            elif child.name == "comments":
                args = _resolve_field_args(child, variables, defaults)
                last = args.get("last", DEFAULT_COMMENTS_LAST)
                if not isinstance(last, int) or isinstance(last, bool) or last < 1 or last > MAX_COMMENTS_LAST:
                    raise LangboardQLError(
                        f"'comments(last)' must be between 1 and {MAX_COMMENTS_LAST}.",
                        code="LIMIT_EXCEEDED",
                    )
                max_len = args.get("maxLength", DEFAULT_COMMENT_MAX_LENGTH)
                if not isinstance(max_len, int) or isinstance(max_len, bool) or max_len < 1 or max_len > MAX_COMMENT_MAX_LENGTH:
                    raise LangboardQLError(
                        f"'comments(maxLength)' must be between 1 and {MAX_COMMENT_MAX_LENGTH}.",
                        code="LIMIT_EXCEEDED",
                    )
                cost += 3 + _validate_scalar_object(child, COMMENT_SCALARS, "Card.comments")
            elif child.name == "relationships":
                args = _resolve_field_args(child, variables, defaults)
                rel_depth = args.get("depth", 1)
                if not isinstance(rel_depth, int) or isinstance(rel_depth, bool) or rel_depth < 1 or rel_depth > MAX_RELATIONSHIP_DEPTH:
                    raise LangboardQLError(
                        f"'relationships(depth)' must be between 1 and {MAX_RELATIONSHIP_DEPTH}.",
                        code="LIMIT_EXCEEDED",
                    )
                direction = str(args.get("direction", "BOTH")).upper()
                if direction not in ("BOTH", "INCOMING", "OUTGOING"):
                    raise LangboardQLError(
                        "'relationships(direction)' must be one of BOTH, INCOMING, OUTGOING.",
                        code="INVALID_ARGUMENT",
                    )
                cost += (6 if rel_depth == 1 else 14) + _validate_relationship(
                    child, variables, defaults, depth=depth + 1
                )
        else:
            raise LangboardQLError(f"Unknown field 'Card.{child.name}'.", code="UNKNOWN_FIELD")
    return cost


def _validate_relationship(
    node: FieldNode,
    variables: dict[str, Any],
    defaults: dict[str, Any],
    *,
    depth: int,
) -> int:
    if not node.selections:
        raise LangboardQLError("Field 'relationships' requires a selection set.", code="SYNTAX_ERROR")
    cost = 1
    for child in node.selections:
        if child.name in REL_SCALARS:
            if child.selections:
                raise LangboardQLError(f"Scalar field 'Relationship.{child.name}' cannot have sub-selections.", code="INVALID_SELECTION")
            cost += 1
        elif child.name == "card":
            if not child.selections:
                raise LangboardQLError("Field 'relationships.card' requires a selection set.", code="SYNTAX_ERROR")
            cost += _validate_card(child.selections, variables, defaults, depth=depth + 1, allow_rel=False)
        else:
            raise LangboardQLError(f"Unknown field 'Relationship.{child.name}'.", code="UNKNOWN_FIELD")
    return cost


def _validate_scalar_object(node: FieldNode, allowed: frozenset[str], path: str) -> int:
    if not node.selections:
        raise LangboardQLError(f"Object field '{path}' requires a selection set.", code="SYNTAX_ERROR")
    for child in node.selections:
        if child.name not in allowed:
            raise LangboardQLError(
                f"Unknown field '{path}.{child.name}'. Allowed: {', '.join(sorted(allowed))}.",
                code="UNKNOWN_FIELD",
            )
        if child.selections:
            raise LangboardQLError(
                f"Scalar field '{path}.{child.name}' cannot have sub-selections.", code="INVALID_SELECTION"
            )
    return len(node.selections)


# ---------------------------------------------------------------------------
# Cursor helpers & formatting
# ---------------------------------------------------------------------------

def _encode_cursor(offset: int) -> str:
    raw = json.dumps({"o": offset}, separators=(",", ":")).encode("utf-8")
    return base64.urlsafe_b64encode(raw).decode("ascii").rstrip("=")


def _decode_cursor(cursor: str | None) -> int:
    if not cursor:
        return 0
    try:
        padded = cursor + "=" * ((4 - len(cursor) % 4) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded.encode("ascii")).decode("utf-8"))
        offset = int(payload.get("o", 0))
        if offset < 0:
            raise ValueError("negative offset")
        return offset
    except Exception as exc:
        raise LangboardQLError("Invalid pagination cursor.", code="INVALID_CURSOR") from exc


def _iso_dt(value: datetime | None) -> str | None:
    if value is None:
        return None
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc).isoformat()
    return value.astimezone(timezone.utc).isoformat()


def _parse_uid(raw: Any, field_name: str) -> SnowflakeID:
    if not isinstance(raw, str) or not raw.strip():
        raise LangboardQLError(f"Argument '{field_name}' must be a non-empty UID string.", code="INVALID_ARGUMENT")
    try:
        return SnowflakeID.from_short_code(raw.strip())
    except Exception as exc:
        raise LangboardQLError(f"Invalid UID for '{field_name}': {raw!r}", code="INVALID_ARGUMENT") from exc


def _card_url(project_uid: str, card_uid: str) -> str:
    return f"/board/{project_uid}/{card_uid}"


# ---------------------------------------------------------------------------
# Batched SQLAlchemy execution engine
# ---------------------------------------------------------------------------

class _QueryContext:
    def __init__(self, user: User, service: Any, channel: CollaborationChannel) -> None:
        self.user = user
        self.service = service
        self.channel = channel
        self.query_count = 0
        self._project_cache: dict[int, Project | None] = {}
        self._visibility_cache: dict[int, CardVisibilityContext] = {}

    def exec_readonly(self, stmt) -> list[Any]:
        self.query_count += 1
        with DbSession.use(readonly=True) as db:
            return list(db.exec(stmt).all())

    def get_project_and_visibility(self, project_id: SnowflakeID) -> tuple[Project, CardVisibilityContext]:
        pid = int(project_id)
        if pid not in self._visibility_cache or pid not in self._project_cache:
            resolved = self.service.card.resolve_visibility_context(project_id, self.user, channel=self.channel)
            self.query_count += 1
            if resolved is None:
                raise LangboardQLPermissionError("Board not found or access denied.")
            project, ctx = resolved
            if project.deleted_at is not None:
                raise LangboardQLPermissionError("Board not found or access denied.")
            self._project_cache[pid] = project
            self._visibility_cache[pid] = ctx
        project = self._project_cache[pid]
        ctx = self._visibility_cache[pid]
        if project is None or not (ctx.active and ctx.project_member):
            raise LangboardQLPermissionError("Board not found or access denied.")
        return project, ctx

    def resolve_visibility_map(self, project_ids: set[int]) -> dict[int, CardVisibilityContext]:
        missing = {pid for pid in project_ids if pid not in self._visibility_cache}
        if missing:
            resolved = self.service.card.resolve_work_visibility_contexts(
                self.user, self.channel, project_ids=missing
            )
            self.query_count += 1
            for pid, ctx in resolved.items():
                self._visibility_cache[int(pid)] = ctx
        return {pid: self._visibility_cache[pid] for pid in project_ids if pid in self._visibility_cache}


def execute_langboardql(
    query: str,
    *,
    user: User,
    service: Any,
    variables: dict[str, Any] | None = None,
    channel: CollaborationChannel = CollaborationChannel.Mcp,
) -> dict[str, Any]:
    """Parse, validate, and execute a read-only LangboardQL query."""
    started_at = perf_counter()
    vars_dict = variables if isinstance(variables, dict) else {}
    parsed = parse_langboardql(query)
    complexity = _validate_and_score_query(parsed, vars_dict)

    qctx = _QueryContext(user=user, service=service, channel=channel)
    data: dict[str, Any] = {}

    for root in parsed.selections:
        args = _resolve_field_args(root, vars_dict, parsed.variable_defaults)
        if root.name == "board":
            data[root.output_key] = _resolve_board_root(qctx, root, args)
        elif root.name == "boards":
            data[root.output_key] = _resolve_boards_root(qctx, root, args)
        elif root.name == "card":
            data[root.output_key] = _resolve_card_root(qctx, root, args, vars_dict, parsed.variable_defaults)
        elif root.name == "cards":
            data[root.output_key] = _resolve_cards_root(qctx, root, args, vars_dict, parsed.variable_defaults)
        elif root.name == "myWork":
            data[root.output_key] = _resolve_my_work_root(qctx, root, args, vars_dict, parsed.variable_defaults)

    duration_ms = round((perf_counter() - started_at) * 1000, 2)
    payload = {
        "data": data,
        "meta": {
            "complexity": complexity,
            "query_count": qctx.query_count,
            "duration_ms": duration_ms,
        },
    }
    encoded_size = len(json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    if encoded_size > MAX_RESPONSE_BYTES:
        raise LangboardQLError(
            f"Response size ({encoded_size} bytes) exceeds {MAX_RESPONSE_BYTES} byte limit. "
            "Reduce 'first', omit 'description', or select fewer fields.",
            code="RESPONSE_TOO_LARGE",
        )
    payload["meta"]["response_bytes"] = encoded_size
    return payload


# ---------------------------------------------------------------------------
# Root resolvers
# ---------------------------------------------------------------------------

def _resolve_board_root(qctx: _QueryContext, node: FieldNode, args: dict[str, Any]) -> dict[str, Any]:
    project_id = _parse_uid(args.get("boardUid"), "boardUid")
    project, _ = qctx.get_project_and_visibility(project_id)
    need_columns = any(c.name == "columns" for c in node.selections)
    columns: list[ProjectColumn] = []
    if need_columns:
        columns = qctx.exec_readonly(
            SqlBuilder.select.table(ProjectColumn)
            .options(
                load_only(
                    ProjectColumn.id,
                    ProjectColumn.name,
                    ProjectColumn.workflow_stage,
                    ProjectColumn.order,
                    ProjectColumn.is_archive,
                    raiseload=True,
                )
            )
            .where(
                ProjectColumn.column("project_id") == project.id,
                ProjectColumn.column("deleted_at").is_(None),
            )
            .order_by(ProjectColumn.column("order").asc())
        )
    out: dict[str, Any] = {}
    for child in node.selections:
        if child.name == "uid":
            out[child.output_key] = project.get_uid()
        elif child.name == "title":
            out[child.output_key] = project.title
        elif child.name == "projectType":
            out[child.output_key] = getattr(project, "project_type", None)
        elif child.name == "starred":
            out[child.output_key] = None
        elif child.name == "columns":
            out[child.output_key] = [_project_column(col, child.selections) for col in columns]
    return out


def _resolve_boards_root(qctx: _QueryContext, node: FieldNode, args: dict[str, Any]) -> list[dict[str, Any]]:
    raw_query = args.get("query")
    query_filter = raw_query.strip().casefold() if isinstance(raw_query, str) and raw_query.strip() else None
    first = int(args.get("first", DEFAULT_BOARDS_FIRST))

    projects, _ = qctx.service.project.get_api_list(qctx.user, channel=qctx.channel)
    qctx.query_count += 1
    if query_filter is not None:
        projects = [p for p in projects if query_filter in str(p.get("title") or "").casefold()]
    projects = projects[:first]

    need_columns = any(c.name == "columns" for c in node.selections)
    cols_by_project: dict[int, list[ProjectColumn]] = {}
    if need_columns and projects:
        project_ids = [SnowflakeID.from_short_code(p["uid"]) for p in projects if p.get("uid")]
        col_rows = qctx.exec_readonly(
            SqlBuilder.select.table(ProjectColumn)
            .options(
                load_only(
                    ProjectColumn.id,
                    ProjectColumn.project_id,
                    ProjectColumn.name,
                    ProjectColumn.workflow_stage,
                    ProjectColumn.order,
                    ProjectColumn.is_archive,
                    raiseload=True,
                )
            )
            .where(
                ProjectColumn.column("project_id").in_(project_ids),
                ProjectColumn.column("deleted_at").is_(None),
            )
            .order_by(ProjectColumn.column("order").asc())
        )
        for col in col_rows:
            cols_by_project.setdefault(int(col.project_id), []).append(col)

    results: list[dict[str, Any]] = []
    for proj in projects:
        uid = proj.get("uid")
        pid = int(SnowflakeID.from_short_code(uid)) if uid else 0
        out: dict[str, Any] = {}
        for child in node.selections:
            if child.name == "uid":
                out[child.output_key] = uid
            elif child.name == "title":
                out[child.output_key] = proj.get("title")
            elif child.name == "projectType":
                out[child.output_key] = proj.get("project_type")
            elif child.name == "starred":
                out[child.output_key] = bool(proj.get("starred", False))
            elif child.name == "columns":
                out[child.output_key] = [_project_column(col, child.selections) for col in cols_by_project.get(pid, ())]
        results.append(out)
    return results


def _order_by_clauses(order_by: Any, *, default_my_work: bool = False) -> list[Any]:
    mode = str(order_by or "PRIORITY").upper()
    if mode == "UPDATED_DESC":
        return [Card.column("updated_at").desc(), Card.column("id").desc()]
    if mode == "CREATED_DESC":
        return [Card.column("created_at").desc(), Card.column("id").desc()]
    if mode == "DEADLINE_ASC":
        return [Card.column("deadline_at").asc().nullslast(), Card.column("priority").asc(), Card.column("id").desc()]
    if default_my_work:
        return [Card.column("priority").asc(), Card.column("updated_at").desc(), Card.column("id").desc()]
    return [Card.column("priority").asc(), Card.column("order").asc(), Card.column("id").desc()]


def _resolve_card_root(
    qctx: _QueryContext,
    node: FieldNode,
    args: dict[str, Any],
    variables: dict[str, Any],
    defaults: dict[str, Any],
) -> dict[str, Any] | None:
    project_id = _parse_uid(args.get("boardUid"), "boardUid")
    card_id = _parse_uid(args.get("cardUid"), "cardUid")
    _, visibility_ctx = qctx.get_project_and_visibility(project_id)
    need_desc = _needs_description(node.selections)
    cards = qctx.exec_readonly(
        SqlBuilder.select.table(Card)
        .options(_card_load_only(include_description=need_desc))
        .where(
            Card.column("project_id") == project_id,
            Card.column("id") == card_id,
            Card.column("deleted_at").is_(None),
            card_visibility_scope(visibility_ctx),
        )
    )
    if not cards:
        return None
    projected = _project_cards_batch(
        qctx,
        cards,
        node.selections,
        visibility_map={int(project_id): visibility_ctx},
        variables=variables,
        defaults=defaults,
    )
    return projected[0] if projected else None


def _resolve_cards_root(
    qctx: _QueryContext,
    node: FieldNode,
    args: dict[str, Any],
    variables: dict[str, Any],
    defaults: dict[str, Any],
) -> dict[str, Any]:
    project_id = _parse_uid(args.get("boardUid"), "boardUid")
    _, visibility_ctx = qctx.get_project_and_visibility(project_id)
    first = int(args.get("first", DEFAULT_FIRST))
    offset = _decode_cursor(args.get("after"))
    card_filter = args.get("filter") or {}
    if not isinstance(card_filter, dict):
        raise LangboardQLError("Argument 'filter' must be an input object.", code="INVALID_ARGUMENT")

    nodes_field = next((c for c in node.selections if c.name == "nodes"), None)
    page_info_field = next((c for c in node.selections if c.name == "pageInfo"), None)
    need_total_count = bool(page_info_field and any(f.name == "totalCount" for f in page_info_field.selections))
    need_desc = _needs_description(nodes_field.selections) if nodes_field else False

    conditions = [
        Card.column("project_id") == project_id,
        Card.column("deleted_at").is_(None),
        card_visibility_scope(visibility_ctx),
    ]
    conditions.extend(_build_sql_filter_conditions(qctx, card_filter, project_ids={project_id}))
    order_clauses = _order_by_clauses(args.get("orderBy"), default_my_work=False)
    visibility_map = {int(project_id): visibility_ctx}

    # Fast SQL pagination path when no post-filter (blockerState) is requested.
    if not card_filter.get("blockerState"):
        total_count: int | None = None
        if need_total_count:
            count_rows = qctx.exec_readonly(
                SqlBuilder.select.table(Card)
                .with_only_columns(func.count(Card.column("id")))
                .where(*conditions)
            )
            total_count = int(count_rows[0]) if count_rows else 0

        page_rows: list[Card] = (
            qctx.exec_readonly(
                SqlBuilder.select.table(Card)
                .options(_card_load_only(include_description=need_desc))
                .where(*conditions)
                .order_by(*order_clauses)
                .offset(offset)
                .limit(first + 1)
            )
            if nodes_field is not None or (page_info_field is not None and not need_total_count)
            else []
        )
        has_next_page = len(page_rows) > first
        page_cards = page_rows[:first]
        if total_count is None:
            total_count = offset + len(page_cards) + (1 if has_next_page else 0)
        return _project_connection_page(
            qctx,
            node,
            page_cards,
            total_count=total_count,
            has_next_page=has_next_page,
            offset=offset,
            visibility_map=visibility_map,
            precomputed_work_states=None,
            variables=variables,
            defaults=defaults,
        )

    all_matching: list[Card] = qctx.exec_readonly(
        SqlBuilder.select.table(Card)
        .options(_card_load_only(include_description=need_desc))
        .where(*conditions)
        .order_by(*order_clauses)
    )

    all_matching, precomputed_ws = _apply_post_filters(qctx, all_matching, card_filter, visibility_map)
    return _paginate_and_project_connection(
        qctx,
        node,
        all_matching,
        offset=offset,
        first=first,
        visibility_map=visibility_map,
        precomputed_work_states=precomputed_ws,
        variables=variables,
        defaults=defaults,
    )


def _resolve_my_work_root(
    qctx: _QueryContext,
    node: FieldNode,
    args: dict[str, Any],
    variables: dict[str, Any],
    defaults: dict[str, Any],
) -> dict[str, Any]:
    first = int(args.get("first", DEFAULT_FIRST))
    offset = _decode_cursor(args.get("after"))
    card_filter = dict(args.get("filter") or {})
    if not isinstance(card_filter, dict):
        raise LangboardQLError("Argument 'filter' must be an input object.", code="INVALID_ARGUMENT")

    # Fetch candidate cards assigned to or owned by current user across active boards.
    assigned_rows = qctx.exec_readonly(
        SqlBuilder.select.table(CardAssignedUser)
        .options(load_only(CardAssignedUser.card_id, raiseload=True))
        .where(CardAssignedUser.column("user_id") == qctx.user.id)
    )
    assigned_card_ids = {row.card_id for row in assigned_rows}

    nodes_field = next((c for c in node.selections if c.name == "nodes"), None)
    need_desc = _needs_description(nodes_field.selections) if nodes_field else False

    ownership_clause = (
        or_(Card.column("id").in_(assigned_card_ids), Card.column("owner_user_id") == qctx.user.id)
        if assigned_card_ids
        else Card.column("owner_user_id") == qctx.user.id
    )
    # Scope myWork SQL conditions without scanning all columns across the entire database.
    conditions = [
        Card.column("deleted_at").is_(None),
        ownership_clause,
    ]
    conditions.extend(_build_sql_filter_conditions(qctx, card_filter, project_ids=None, defer_column_filter=True))
    order_clauses = _order_by_clauses(args.get("orderBy"), default_my_work=True)

    raw_cards: list[Card] = qctx.exec_readonly(
        SqlBuilder.select.table(Card)
        .options(_card_load_only(include_description=need_desc))
        .where(*conditions)
        .order_by(*order_clauses)
    )

    # Filter columns strictly for the candidate cards' own column IDs (never full DB scan).
    if raw_cards:
        allowed_col_ids = _resolve_allowed_column_ids_for_ids(
            qctx,
            card_filter,
            column_ids={card.project_column_id for card in raw_cards},
        )
        if allowed_col_ids is not None:
            raw_cards = [card for card in raw_cards if card.project_column_id in allowed_col_ids]

    project_ids = {int(c.project_id) for c in raw_cards}
    visibility_map = qctx.resolve_visibility_map(project_ids)
    visible_cards = [
        card
        for card in raw_cards
        if (ctx := visibility_map.get(int(card.project_id))) is not None
        and ctx.can_read_card(CardVisibility(card.visibility), owner_user_id=card.owner_user_id)
    ]

    visible_cards, precomputed_ws = _apply_post_filters(qctx, visible_cards, card_filter, visibility_map)
    return _paginate_and_project_connection(
        qctx,
        node,
        visible_cards,
        offset=offset,
        first=first,
        visibility_map=visibility_map,
        precomputed_work_states=precomputed_ws,
        variables=variables,
        defaults=defaults,
    )


def _project_connection_page(
    qctx: _QueryContext,
    conn_node: FieldNode,
    page_cards: list[Card],
    *,
    total_count: int,
    has_next_page: bool,
    offset: int,
    visibility_map: dict[int, CardVisibilityContext],
    precomputed_work_states: dict[int, dict[str, Any]] | None,
    variables: dict[str, Any],
    defaults: dict[str, Any],
) -> dict[str, Any]:
    end_cursor = _encode_cursor(offset + len(page_cards)) if page_cards else None

    out: dict[str, Any] = {}
    for child in conn_node.selections:
        if child.name == "pageInfo":
            pi: dict[str, Any] = {}
            for pi_field in child.selections:
                if pi_field.name == "endCursor":
                    pi[pi_field.output_key] = end_cursor
                elif pi_field.name == "hasNextPage":
                    pi[pi_field.output_key] = has_next_page
                elif pi_field.name == "totalCount":
                    pi[pi_field.output_key] = total_count
            out[child.output_key] = pi
        elif child.name == "nodes":
            out[child.output_key] = _project_cards_batch(
                qctx,
                page_cards,
                child.selections,
                visibility_map=visibility_map,
                precomputed_work_states=precomputed_work_states,
                variables=variables,
                defaults=defaults,
            )
    return out


def _paginate_and_project_connection(
    qctx: _QueryContext,
    conn_node: FieldNode,
    cards: list[Card],
    *,
    offset: int,
    first: int,
    visibility_map: dict[int, CardVisibilityContext],
    precomputed_work_states: dict[int, dict[str, Any]] | None,
    variables: dict[str, Any],
    defaults: dict[str, Any],
) -> dict[str, Any]:
    total_count = len(cards)
    page_cards = cards[offset : offset + first]
    has_next_page = (offset + first) < total_count
    return _project_connection_page(
        qctx,
        conn_node,
        page_cards,
        total_count=total_count,
        has_next_page=has_next_page,
        offset=offset,
        visibility_map=visibility_map,
        precomputed_work_states=precomputed_work_states,
        variables=variables,
        defaults=defaults,
    )


# ---------------------------------------------------------------------------
# Filter compilation (SQL + native workState post-filters)
# ---------------------------------------------------------------------------

def _build_sql_filter_conditions(
    qctx: _QueryContext,
    card_filter: dict[str, Any],
    *,
    project_ids: set[SnowflakeID] | None,
    defer_column_filter: bool = False,
) -> list[Any]:
    conds: list[Any] = []
    include_archived = bool(card_filter.get("includeArchived", False))
    if not include_archived:
        conds.append(Card.column("archived_at").is_(None))

    column_uids = card_filter.get("columnUids")
    if column_uids:
        raw_cols = [column_uids] if isinstance(column_uids, str) else list(column_uids)
        col_ids = [_parse_uid(uid, "filter.columnUids") for uid in raw_cols]
        if col_ids:
            conds.append(Card.column("project_column_id").in_(col_ids))

    priorities = card_filter.get("priorities")
    if priorities:
        if isinstance(priorities, str):
            priorities = [priorities]
        valid = [str(p).upper() for p in priorities if str(p).upper() in ("P0", "P1", "P2", "P3")]
        if valid:
            conds.append(Card.column("priority").in_(valid))

    search = card_filter.get("search")
    if isinstance(search, str) and search.strip():
        pattern = f"%{search.strip()}%"
        conds.append(or_(Card.column("title").ilike(pattern), Card.column("next_action").ilike(pattern)))

    assigned_to = card_filter.get("assignedTo")
    if assigned_to:
        raw_targets = [assigned_to] if isinstance(assigned_to, str) else list(assigned_to)
        user_ids: list[SnowflakeID] = []
        for target in raw_targets:
            if isinstance(target, str) and target.upper() == "ME":
                user_ids.append(qctx.user.id)
            else:
                user_ids.append(_parse_uid(target, "filter.assignedTo"))
        if user_ids:
            assigned_subq = (
                SqlBuilder.select.table(CardAssignedUser)
                .with_only_columns(CardAssignedUser.column("card_id"))
                .where(CardAssignedUser.column("user_id").in_(user_ids))
            )
            conds.append(Card.column("id").in_(assigned_subq))

    label_uids = card_filter.get("labelUids")
    if label_uids:
        raw_labels = [label_uids] if isinstance(label_uids, str) else list(label_uids)
        label_ids = [_parse_uid(uid, "filter.labelUids") for uid in raw_labels]
        if label_ids:
            label_subq = (
                SqlBuilder.select.table(CardAssignedProjectLabel)
                .with_only_columns(CardAssignedProjectLabel.column("card_id"))
                .where(CardAssignedProjectLabel.column("project_label_id").in_(label_ids))
            )
            conds.append(Card.column("id").in_(label_subq))

    # Workflow stage & archive-column exclusion
    workflow_stages = card_filter.get("workflowStages")
    include_closed = bool(card_filter.get("includeClosed", False))
    if not defer_column_filter and (workflow_stages or not include_closed or not include_archived):
        col_query = (
            SqlBuilder.select.tables(ProjectColumn, WorkflowStageDefinition)
            .outerjoin(WorkflowStageDefinition, ProjectColumn.workflow_stage == WorkflowStageDefinition.key)
            .options(
                load_only(ProjectColumn.id, ProjectColumn.workflow_stage, ProjectColumn.is_archive, raiseload=True),
                load_only(WorkflowStageDefinition.key, WorkflowStageDefinition.counts_as_completed, raiseload=True),
            )
            .where(ProjectColumn.column("deleted_at").is_(None))
        )
        if project_ids is not None:
            col_query = col_query.where(ProjectColumn.column("project_id").in_(project_ids))
        col_rows = qctx.exec_readonly(col_query)

        wanted_stages = (
            {str(s).lower() for s in ([workflow_stages] if isinstance(workflow_stages, str) else workflow_stages)}
            if workflow_stages
            else None
        )
        allowed_col_ids: list[SnowflakeID] = []
        for col, stage_def in col_rows:
            if not include_archived and col.is_archive:
                continue
            stage_key = (col.workflow_stage or "").lower()
            if wanted_stages is not None and stage_key not in wanted_stages:
                continue
            if not include_closed and stage_def is not None and stage_def.counts_as_completed and wanted_stages is None:
                continue
            allowed_col_ids.append(col.id)

        if allowed_col_ids:
            conds.append(Card.column("project_column_id").in_(allowed_col_ids))
        else:
            # Guaranteed empty result set
            conds.append(Card.column("id") == SnowflakeID(0))

    return conds


def _resolve_allowed_column_ids_for_ids(
    qctx: _QueryContext,
    card_filter: dict[str, Any],
    *,
    column_ids: set[SnowflakeID],
) -> set[SnowflakeID] | None:
    include_archived = bool(card_filter.get("includeArchived", False))
    workflow_stages = card_filter.get("workflowStages")
    include_closed = bool(card_filter.get("includeClosed", False))
    if not (workflow_stages or not include_closed or not include_archived):
        return None
    if not column_ids:
        return set()

    col_rows = qctx.exec_readonly(
        SqlBuilder.select.tables(ProjectColumn, WorkflowStageDefinition)
        .outerjoin(WorkflowStageDefinition, ProjectColumn.workflow_stage == WorkflowStageDefinition.key)
        .options(
            load_only(ProjectColumn.id, ProjectColumn.workflow_stage, ProjectColumn.is_archive, raiseload=True),
            load_only(WorkflowStageDefinition.key, WorkflowStageDefinition.counts_as_completed, raiseload=True),
        )
        .where(
            ProjectColumn.column("id").in_(list(column_ids)),
            ProjectColumn.column("deleted_at").is_(None),
        )
    )
    wanted_stages = (
        {str(s).lower() for s in ([workflow_stages] if isinstance(workflow_stages, str) else workflow_stages)}
        if workflow_stages
        else None
    )
    allowed: set[SnowflakeID] = set()
    for col, stage_def in col_rows:
        if not include_archived and col.is_archive:
            continue
        stage_key = (col.workflow_stage or "").lower()
        if wanted_stages is not None and stage_key not in wanted_stages:
            continue
        if not include_closed and stage_def is not None and stage_def.counts_as_completed and wanted_stages is None:
            continue
        allowed.add(col.id)
    return allowed


def _apply_post_filters(
    qctx: _QueryContext,
    cards: list[Card],
    card_filter: dict[str, Any],
    visibility_map: dict[int, CardVisibilityContext],
) -> tuple[list[Card], dict[int, dict[str, Any]] | None]:
    blocker_filter = card_filter.get("blockerState")
    if not blocker_filter or not cards:
        return cards, None

    wanted = str(blocker_filter).upper()
    if wanted not in ("BLOCKED", "NEEDS_APPROVAL", "CLEAR"):
        raise LangboardQLError(
            "'filter.blockerState' must be one of BLOCKED, NEEDS_APPROVAL, CLEAR.",
            code="INVALID_ARGUMENT",
        )
    work_states = _load_work_states_grouped(qctx, cards, visibility_map)
    filtered: list[Card] = []
    for card in cards:
        ws = work_states.get(int(card.id), {})
        bstate = (ws.get("blocker_state") or "clear").upper()
        if bstate == wanted:
            filtered.append(card)
    return filtered, work_states


# ---------------------------------------------------------------------------
# Batched card projection (zero N+1)
# ---------------------------------------------------------------------------

def _needs_description(selections: tuple[FieldNode, ...]) -> bool:
    return any(f.name == "description" for f in selections)


def _card_load_only(*, include_description: bool):
    cols = [
        Card.id,
        Card.project_id,
        Card.project_column_id,
        Card.owner_user_id,
        Card.visibility,
        Card.title,
        Card.priority,
        Card.order,
        Card.next_action,
        Card.deadline_at,
        Card.created_at,
        Card.updated_at,
        Card.archived_at,
        Card.source_type,
        Card.source_uid,
        Card.last_change_seq,
    ]
    if include_description:
        cols.append(Card.description)
    return load_only(*cols, raiseload=True)


def _load_work_states_grouped(
    qctx: _QueryContext,
    cards: list[Card],
    visibility_map: dict[int, CardVisibilityContext],
) -> dict[int, dict[str, Any]]:
    by_project: dict[int, list[Card]] = {}
    for card in cards:
        by_project.setdefault(int(card.project_id), []).append(card)
    merged: dict[int, dict[str, Any]] = {}
    for pid, group in by_project.items():
        ctx = visibility_map.get(pid)
        if ctx is None:
            continue
        states = qctx.service.card.get_work_states(group, context=ctx)
        qctx.query_count += 1
        for cid, state in states.items():
            merged[int(cid)] = state
    return merged


def _project_cards_batch(
    qctx: _QueryContext,
    cards: list[Card],
    selections: tuple[FieldNode, ...],
    *,
    visibility_map: dict[int, CardVisibilityContext],
    precomputed_work_states: dict[int, dict[str, Any]] | None = None,
    variables: dict[str, Any],
    defaults: dict[str, Any],
) -> list[dict[str, Any]]:
    if not cards:
        return []

    card_ids = [card.id for card in cards]
    requested_names = {f.name for f in selections}

    # 1. Columns (batched)
    columns_by_id: dict[int, ProjectColumn] = {}
    if "column" in requested_names:
        col_ids = {card.project_column_id for card in cards}
        cols = qctx.exec_readonly(
            SqlBuilder.select.table(ProjectColumn)
            .options(
                load_only(
                    ProjectColumn.id,
                    ProjectColumn.name,
                    ProjectColumn.workflow_stage,
                    ProjectColumn.order,
                    ProjectColumn.is_archive,
                    raiseload=True,
                )
            )
            .where(ProjectColumn.column("id").in_(col_ids))
        )
        columns_by_id = {int(c.id): c for c in cols}

    # 2. Assignees (batched)
    assignees_by_card: dict[int, list[User]] = {}
    if "assignees" in requested_names:
        rows = qctx.exec_readonly(
            SqlBuilder.select.tables(CardAssignedUser, User)
            .join(User, CardAssignedUser.user_id == User.id)
            .options(
                load_only(CardAssignedUser.card_id, CardAssignedUser.user_id, raiseload=True),
                load_only(User.id, User.firstname, User.lastname, raiseload=True),
            )
            .where(CardAssignedUser.column("card_id").in_(card_ids))
        )
        for assign_row, user_row in rows:
            assignees_by_card.setdefault(int(assign_row.card_id), []).append(user_row)

    # 3. Labels (batched)
    labels_by_card: dict[int, list[ProjectLabel]] = {}
    if "labels" in requested_names:
        rows = qctx.exec_readonly(
            SqlBuilder.select.tables(CardAssignedProjectLabel, ProjectLabel)
            .join(ProjectLabel, CardAssignedProjectLabel.project_label_id == ProjectLabel.id)
            .options(
                load_only(CardAssignedProjectLabel.card_id, raiseload=True),
                load_only(ProjectLabel.id, ProjectLabel.name, ProjectLabel.color, raiseload=True),
            )
            .where(
                CardAssignedProjectLabel.column("card_id").in_(card_ids),
                ProjectLabel.column("deleted_at").is_(None),
            )
        )
        for link_row, label_row in rows:
            labels_by_card.setdefault(int(link_row.card_id), []).append(label_row)

    # 4. Checklist progress (batched)
    checklist_counts: dict[int, tuple[int, int, int, int]] = {}
    if "checklistProgress" in requested_names:
        raw_counts = qctx.service.card.repo.checkitem.get_work_state_counts(card_ids)
        qctx.query_count += 1
        checklist_counts = {int(cid): vals for cid, vals in raw_counts.items()}

    # 5. Native workState (batched via CardService.get_work_states)
    work_states: dict[int, dict[str, Any]] = {}
    if "workState" in requested_names:
        if precomputed_work_states is not None and all(int(c.id) in precomputed_work_states for c in cards):
            work_states = precomputed_work_states
        else:
            work_states = _load_work_states_grouped(qctx, cards, visibility_map)

    # 6. Comment counts (single batched GROUP BY)
    comment_counts: dict[int, int] = {}
    if "commentCount" in requested_names:
        count_rows = qctx.exec_readonly(
            SqlBuilder.select.table(CardComment)
            .with_only_columns(CardComment.column("card_id"), func.count(CardComment.column("id")))
            .where(
                CardComment.column("card_id").in_(card_ids),
                CardComment.column("deleted_at").is_(None),
            )
            .group_by(CardComment.column("card_id"))
        )
        for cid_val, cnt in count_rows:
            comment_counts[int(cid_val)] = int(cnt)

    # 7. Recent comments (single batched window query + batched author lookup)
    comment_fields = [f for f in selections if f.name == "comments"]
    comments_by_field: dict[int, dict[int, list[dict[str, Any]]]] = {}
    if comment_fields:
        max_last = max(
            int(_resolve_field_args(cf, variables, defaults).get("last", DEFAULT_COMMENTS_LAST))
            for cf in comment_fields
        )
        ranked_subq = (
            SqlBuilder.select.table(CardComment)
            .with_only_columns(
                CardComment.column("id").label("cid"),
                func.row_number()
                .over(
                    partition_by=CardComment.column("card_id"),
                    order_by=CardComment.column("created_at").desc(),
                )
                .label("rn"),
            )
            .where(
                CardComment.column("card_id").in_(card_ids),
                CardComment.column("deleted_at").is_(None),
            )
            .subquery()
        )
        recent_comments: list[CardComment] = qctx.exec_readonly(
            SqlBuilder.select.table(CardComment)
            .join(ranked_subq, CardComment.id == ranked_subq.c.cid)
            .options(
                load_only(
                    CardComment.id,
                    CardComment.card_id,
                    CardComment.user_id,
                    CardComment.bot_id,
                    CardComment.content,
                    CardComment.created_at,
                    CardComment.updated_at,
                    raiseload=True,
                )
            )
            .where(ranked_subq.c.rn <= max_last)
            .order_by(CardComment.column("created_at").desc())
        )
        author_names_by_user: dict[int, str] = {}
        author_names_by_bot: dict[int, str] = {}
        need_author = any(any(sf.name == "authorName" for sf in cf.selections) for cf in comment_fields)
        if need_author and recent_comments:
            u_ids = {c.user_id for c in recent_comments if c.user_id is not None}
            if u_ids:
                u_rows = qctx.exec_readonly(
                    SqlBuilder.select.table(User)
                    .options(load_only(User.id, User.firstname, User.lastname, raiseload=True))
                    .where(User.column("id").in_(list(u_ids)))
                )
                for u in u_rows:
                    author_names_by_user[int(u.id)] = f"{u.firstname or ''} {u.lastname or ''}".strip() or u.get_uid()
            b_ids = {c.bot_id for c in recent_comments if c.bot_id is not None}
            if b_ids:
                b_rows = qctx.exec_readonly(
                    SqlBuilder.select.table(Bot)
                    .options(load_only(Bot.id, Bot.name, raiseload=True))
                    .where(Bot.column("id").in_(list(b_ids)))
                )
                for b in b_rows:
                    author_names_by_bot[int(b.id)] = b.name or b.get_uid()

        grouped_comments: dict[int, list[CardComment]] = {}
        for cm in recent_comments:
            grouped_comments.setdefault(int(cm.card_id), []).append(cm)

        for cf in comment_fields:
            cf_args = _resolve_field_args(cf, variables, defaults)
            want_last = int(cf_args.get("last", DEFAULT_COMMENTS_LAST))
            want_max_len = int(cf_args.get("maxLength", DEFAULT_COMMENT_MAX_LENGTH))
            per_card: dict[int, list[dict[str, Any]]] = {}
            for card in cards:
                cid_int = int(card.id)
                sliced = grouped_comments.get(cid_int, [])[:want_last]
                projected_cms: list[dict[str, Any]] = []
                for cm in sliced:
                    cm_out: dict[str, Any] = {}
                    for sf in cf.selections:
                        if sf.name == "uid":
                            cm_out[sf.output_key] = cm.get_uid()
                        elif sf.name == "authorName":
                            if cm.user_id is not None:
                                cm_out[sf.output_key] = author_names_by_user.get(int(cm.user_id))
                            elif cm.bot_id is not None:
                                cm_out[sf.output_key] = author_names_by_bot.get(int(cm.bot_id))
                            else:
                                cm_out[sf.output_key] = None
                        elif sf.name == "createdAt":
                            cm_out[sf.output_key] = _iso_dt(cm.created_at)
                        elif sf.name == "updatedAt":
                            cm_out[sf.output_key] = _iso_dt(cm.updated_at)
                        elif sf.name == "content":
                            raw_cm = (cm.content.content if getattr(cm, "content", None) else "") or ""
                            cm_out[sf.output_key] = raw_cm[:want_max_len] + ("…" if len(raw_cm) > want_max_len else "")
                    projected_cms.append(cm_out)
                per_card[cid_int] = projected_cms
            comments_by_field[id(cf)] = per_card

    # 8. Relationships (batched 1-hop / 2-hop with cycle termination & visibility enforcement)
    rel_fields = [f for f in selections if f.name == "relationships"]
    rel_results_by_field: dict[int, dict[int, list[dict[str, Any]]]] = {}
    for rel_field in rel_fields:
        rel_args = _resolve_field_args(rel_field, variables, defaults)
        rel_results_by_field[id(rel_field)] = _load_relationships_batch(
            qctx,
            cards,
            rel_field,
            rel_args,
            visibility_map=visibility_map,
            variables=variables,
            defaults=defaults,
        )

    # Assemble strictly requested fields only (token-minimal)
    output: list[dict[str, Any]] = []
    for card in cards:
        cid = int(card.id)
        project_uid = card.project_id.to_short_code()
        card_uid = card.get_uid()
        item: dict[str, Any] = {}
        for f in selections:
            key = f.output_key
            name = f.name
            if name == "uid":
                item[key] = card_uid
            elif name == "boardUid":
                item[key] = project_uid
            elif name == "title":
                item[key] = card.title
            elif name == "priority":
                item[key] = card.priority
            elif name == "order":
                item[key] = card.order
            elif name == "visibility":
                item[key] = card.visibility
            elif name == "nextAction":
                item[key] = card.next_action
            elif name == "deadlineAt":
                item[key] = _iso_dt(card.deadline_at)
            elif name == "createdAt":
                item[key] = _iso_dt(card.created_at)
            elif name == "updatedAt":
                item[key] = _iso_dt(card.updated_at)
            elif name == "archivedAt":
                item[key] = _iso_dt(card.archived_at)
            elif name == "url":
                item[key] = _card_url(project_uid, card_uid)
            elif name == "description":
                f_args = _resolve_field_args(f, variables, defaults)
                max_len = int(f_args.get("maxLength", DEFAULT_DESCRIPTION_MAX_LENGTH))
                raw_text = (card.description.content if getattr(card, "description", None) else "") or ""
                item[key] = raw_text[:max_len] + ("…" if len(raw_text) > max_len else "")
            elif name == "commentCount":
                item[key] = comment_counts.get(cid, 0)
            elif name == "comments":
                item[key] = comments_by_field.get(id(f), {}).get(cid, [])
            elif name == "column":
                col = columns_by_id.get(int(card.project_column_id))
                item[key] = _project_column(col, f.selections) if col else None
            elif name == "assignees":
                item[key] = [_project_assignee(u, f.selections) for u in assignees_by_card.get(cid, ())]
            elif name == "labels":
                item[key] = [_project_label(lbl, f.selections) for lbl in labels_by_card.get(cid, ())]
            elif name == "checklistProgress":
                total, completed, started, paused = checklist_counts.get(cid, (0, 0, 0, 0))
                cp: dict[str, Any] = {}
                for cf in f.selections:
                    if cf.name == "total":
                        cp[cf.output_key] = total
                    elif cf.name == "completed":
                        cp[cf.output_key] = completed
                    elif cf.name == "started":
                        cp[cf.output_key] = started
                    elif cf.name == "paused":
                        cp[cf.output_key] = paused
                item[key] = cp
            elif name == "workState":
                item[key] = _project_work_state_fields(work_states.get(cid, {}), f.selections)
            elif name == "relationships":
                item[key] = rel_results_by_field[id(f)].get(cid, [])
        output.append(item)
    return output


def _load_relationships_batch(
    qctx: _QueryContext,
    root_cards: list[Card],
    rel_field: FieldNode,
    rel_args: dict[str, Any],
    *,
    visibility_map: dict[int, CardVisibilityContext],
    variables: dict[str, Any],
    defaults: dict[str, Any],
) -> dict[int, list[dict[str, Any]]]:
    max_depth = int(rel_args.get("depth", 1))
    direction_filter = str(rel_args.get("direction", "BOTH")).upper()
    raw_types = rel_args.get("types")
    type_filter = (
        {str(t).strip().lower() for t in ([raw_types] if isinstance(raw_types, str) else raw_types)}
        if raw_types
        else None
    )

    # Track per-root-card visited sets so cycles terminate cleanly and never duplicate edges.
    root_ids = [int(c.id) for c in root_cards]
    visited_by_root: dict[int, set[int]] = {rid: {rid} for rid in root_ids}
    # frontier maps current_card_id -> set of root_card_ids reaching it
    frontier: dict[int, set[int]] = {rid: {rid} for rid in root_ids}

    # Collected raw edges per root_card_id: list of dicts before projecting neighbor Card objects
    raw_edges_by_root: dict[int, list[dict[str, Any]]] = {rid: [] for rid in root_ids}
    all_neighbor_ids: set[int] = set()

    for hop in range(1, max_depth + 1):
        if not frontier:
            break
        frontier_ids = [SnowflakeID(cid) for cid in frontier.keys()]
        edge_clauses = []
        if direction_filter in ("BOTH", "OUTGOING"):
            edge_clauses.append(CardRelationship.column("card_id_parent").in_(frontier_ids))
        if direction_filter in ("BOTH", "INCOMING"):
            edge_clauses.append(CardRelationship.column("card_id_child").in_(frontier_ids))

        edge_rows = qctx.exec_readonly(
            SqlBuilder.select.tables(CardRelationship, GlobalCardRelationshipType)
            .join(GlobalCardRelationshipType, CardRelationship.relationship_type_id == GlobalCardRelationshipType.id)
            .options(
                load_only(
                    CardRelationship.card_id_parent,
                    CardRelationship.card_id_child,
                    CardRelationship.relationship_type_id,
                    raiseload=True,
                ),
                load_only(
                    GlobalCardRelationshipType.id,
                    GlobalCardRelationshipType.parent_name,
                    GlobalCardRelationshipType.child_name,
                    GlobalCardRelationshipType.machine_semantic,
                    GlobalCardRelationshipType.affects_readiness,
                    GlobalCardRelationshipType.is_active,
                    raiseload=True,
                ),
            )
            .where(
                or_(*edge_clauses),
                GlobalCardRelationshipType.column("is_active").is_(True),
            )
        )

        next_frontier: dict[int, set[int]] = {}
        for rel_row, rel_type in edge_rows:
            semantic = (rel_type.machine_semantic or "custom").lower()
            if type_filter is not None:
                candidates = {
                    semantic,
                    rel_type.parent_name.strip().lower(),
                    rel_type.child_name.strip().lower(),
                }
                if not (candidates & type_filter):
                    continue

            parent_id = int(rel_row.card_id_parent)
            child_id = int(rel_row.card_id_child)
            traversals: list[tuple[int, int, str, str]] = []
            if direction_filter in ("BOTH", "OUTGOING") and parent_id in frontier:
                traversals.append((parent_id, child_id, "OUTGOING", rel_type.parent_name))
            if direction_filter in ("BOTH", "INCOMING") and child_id in frontier:
                traversals.append((child_id, parent_id, "INCOMING", rel_type.child_name))

            for via_id, neighbor_id, edge_dir, rel_name in traversals:
                for rid in frontier[via_id]:
                    if len(raw_edges_by_root[rid]) >= MAX_RELATIONSHIPS_PER_CARD:
                        continue
                    if neighbor_id in visited_by_root[rid]:
                        continue
                    visited_by_root[rid].add(neighbor_id)
                    all_neighbor_ids.add(neighbor_id)
                    raw_edges_by_root[rid].append(
                        {
                            "hop": hop,
                            "direction": edge_dir,
                            "semantic": semantic,
                            "relationName": rel_name,
                            "affectsReadiness": bool(rel_type.affects_readiness),
                            "viaCardUid": SnowflakeID(via_id).to_short_code(),
                            "neighbor_id": neighbor_id,
                        }
                    )
                    if hop < max_depth:
                        next_frontier.setdefault(neighbor_id, set()).add(rid)
        frontier = next_frontier

    if not all_neighbor_ids:
        return {rid: [] for rid in root_ids}

    # Batch-fetch all neighbor cards and enforce visibility strictly on EVERY neighbor!
    neighbor_cards: list[Card] = qctx.exec_readonly(
        SqlBuilder.select.table(Card)
        .options(_card_load_only(include_description=False))
        .where(
            Card.column("id").in_([SnowflakeID(nid) for nid in all_neighbor_ids]),
            Card.column("deleted_at").is_(None),
        )
    )
    neighbor_project_ids = {int(c.project_id) for c in neighbor_cards}
    full_vis_map = dict(visibility_map)
    missing_pids = neighbor_project_ids - set(full_vis_map.keys())
    if missing_pids:
        full_vis_map.update(qctx.resolve_visibility_map(missing_pids))

    readable_neighbors = [
        card
        for card in neighbor_cards
        if (ctx := full_vis_map.get(int(card.project_id))) is not None
        and ctx.can_read_card(CardVisibility(card.visibility), owner_user_id=card.owner_user_id)
    ]
    readable_neighbor_ids = {int(c.id) for c in readable_neighbors}

    # Batch-project neighbor cards if `card { ... }` was selected
    card_sub_field = next((f for f in rel_field.selections if f.name == "card"), None)
    projected_neighbors: dict[int, dict[str, Any]] = {}
    if card_sub_field is not None and readable_neighbors:
        projected_list = _project_cards_batch(
            qctx,
            readable_neighbors,
            card_sub_field.selections,
            visibility_map=full_vis_map,
            variables=variables,
            defaults=defaults,
        )
        for card_obj, proj_dict in zip(readable_neighbors, projected_list):
            projected_neighbors[int(card_obj.id)] = proj_dict

    # Assemble per-root relationship lists, silently omitting any hidden neighbor (zero existence leak)
    result: dict[int, list[dict[str, Any]]] = {}
    for rid in root_ids:
        items: list[dict[str, Any]] = []
        for edge in raw_edges_by_root[rid]:
            nid = edge["neighbor_id"]
            if nid not in readable_neighbor_ids:
                continue
            entry: dict[str, Any] = {}
            for rf in rel_field.selections:
                if rf.name == "card":
                    entry[rf.output_key] = projected_neighbors.get(nid)
                else:
                    entry[rf.output_key] = edge[rf.name]
            items.append(entry)
        result[rid] = items
    return result


# ---------------------------------------------------------------------------
# Sub-object projectors
# ---------------------------------------------------------------------------

def _project_column(col: ProjectColumn, selections: tuple[FieldNode, ...]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for f in selections:
        if f.name == "uid":
            out[f.output_key] = col.get_uid()
        elif f.name == "name":
            out[f.output_key] = col.name
        elif f.name == "workflowStage":
            out[f.output_key] = col.workflow_stage
        elif f.name == "order":
            out[f.output_key] = col.order
        elif f.name == "isArchive":
            out[f.output_key] = col.is_archive
    return out


def _project_assignee(user: User, selections: tuple[FieldNode, ...]) -> dict[str, Any]:
    full_name = f"{user.firstname or ''} {user.lastname or ''}".strip() or user.get_uid()
    out: dict[str, Any] = {}
    for f in selections:
        if f.name == "uid":
            out[f.output_key] = user.get_uid()
        elif f.name == "name":
            out[f.output_key] = full_name
    return out


def _project_label(label: ProjectLabel, selections: tuple[FieldNode, ...]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for f in selections:
        if f.name == "uid":
            out[f.output_key] = label.get_uid()
        elif f.name == "name":
            out[f.output_key] = label.name
        elif f.name == "color":
            out[f.output_key] = label.color
    return out


def _project_work_state_fields(ws: dict[str, Any], selections: tuple[FieldNode, ...]) -> dict[str, Any]:
    dep = ws.get("dependency_state") or {}
    direct_blockers = dep.get("direct_blockers") or []
    blocker_uids = [b.get("card_uid") for b in direct_blockers if isinstance(b, dict) and b.get("card_uid")]
    out: dict[str, Any] = {}
    for f in selections:
        if f.name == "workflowStage":
            out[f.output_key] = ws.get("workflow_stage")
        elif f.name == "completed":
            out[f.output_key] = bool(ws.get("completed", False))
        elif f.name == "blockerState":
            out[f.output_key] = (ws.get("blocker_state") or "clear").upper()
        elif f.name == "directBlockerUids":
            out[f.output_key] = blocker_uids
        elif f.name == "verificationState":
            out[f.output_key] = ws.get("verification_state")
        elif f.name == "executionState":
            out[f.output_key] = ws.get("execution_state")
        elif f.name == "materialKind":
            out[f.output_key] = ws.get("material_kind")
        elif f.name == "lifecycle":
            out[f.output_key] = ws.get("lifecycle")
        elif f.name == "reasonCodes":
            out[f.output_key] = list(ws.get("reason_codes") or [])
    return out

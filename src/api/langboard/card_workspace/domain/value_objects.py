from base64 import b64decode, urlsafe_b64encode
from binascii import Error as Base64DecodeError
from dataclasses import dataclass
from datetime import datetime
from enum import StrEnum
from hashlib import sha256
from json import JSONDecodeError, dumps, loads
import re
from typing import Any


MAX_SECTION_LIMIT = 25
MAX_COMMENT_LIMIT = 20
MAX_CHECKITEMS_PER_CHECKLIST = 25
MAX_TEXT_CHARS = 8_000
MAX_METADATA_VALUE_CHARS = 4_000
MAX_METADATA_KEY_CHARS = 128
MAX_PROJECTION_KEY_CHARS = 64
MAX_CURSOR_CHARS = 1_024
MAX_GRAPH_NEW_CARDS = 7
MAX_GRAPH_EDGE_CHANGES = 25
MAX_DESCRIPTION_PATCH_EDITS = 20

_COMPACT_SECRET_FRAGMENTS = (
    "accesskey",
    "accesstoken",
    "apikey",
    "authorization",
    "clientsecret",
    "cookie",
    "credential",
    "password",
    "passwd",
    "privatekey",
    "refreshtoken",
    "secret",
    "session",
    "token",
)


class CardBundleInclude(StrEnum):
    """Optional sections available in the bounded card aggregate."""

    Description = "description"
    People = "people"
    Classification = "classification"
    Checklists = "checklists"
    Comments = "comments"
    Attachments = "attachments"
    Metadata = "metadata"
    Automation = "automation"
    ContentBlocks = "content_blocks"


class CardBundleSection(StrEnum):
    """Independently pageable sections in an agent card projection."""

    CoreDescription = "core.description"
    People = "people"
    Labels = "classification.labels"
    Relationships = "classification.relationships"
    Checklists = "checklists"
    ContentBlocks = "content_blocks"
    Comments = "comments"
    Attachments = "attachments"
    Metadata = "metadata"
    BotScopes = "automation.bot_scopes"
    BotSchedules = "automation.bot_schedules"


class WorkPlanConflict(ValueError):
    """A reviewed work plan was rejected before any writes."""


class ActiveWorkTimerConflict(ValueError):
    """A timer start or resume was rejected before any writes."""


_A2UI_FENCE_RE = re.compile(r"```(?:a2ui|a2ui-json)\s*\n([\s\S]*?)```", re.IGNORECASE)
_VALID_A2UI_VERSIONS = frozenset({"1.0", "0.9", "0.8"})
_VALID_A2UI_V1_TEXT_VARIANTS = frozenset({"body", "caption"})


def validate_a2ui_markdown_blocks(text: str | None) -> None:
    """Validate any fenced ```a2ui blocks before persisting MCP writes."""
    if not text or "```" not in text:
        return
    for idx, match in enumerate(_A2UI_FENCE_RE.finditer(text), start=1):
        raw = match.group(1).strip()
        if not raw:
            raise ValueError(f"Invalid A2UI block #{idx}: empty ```a2ui block.")
        messages: list[Any]
        try:
            parsed = loads(raw)
            messages = parsed if isinstance(parsed, list) else [parsed]
        except JSONDecodeError as first_err:
            # Support NDJSON (one JSON object per line) like the frontend parser.
            lines = [line.strip() for line in raw.splitlines() if line.strip()]
            try:
                messages = [loads(line) for line in lines]
            except JSONDecodeError:
                raise ValueError(
                    f"Invalid A2UI block #{idx}: malformed JSON ({first_err.msg}). "
                    "Fix the JSON inside ```a2ui before saving."
                ) from first_err
        for msg in messages:
            if not isinstance(msg, dict):
                raise ValueError(f"Invalid A2UI block #{idx}: every message must be a JSON object.")
            if "version" in msg and msg["version"] not in _VALID_A2UI_VERSIONS:
                raise ValueError(
                    f"Invalid A2UI block #{idx}: 'version' must be \"1.0\" (got {msg['version']!r})."
                )
            for container_key in ("createSurface", "updateComponents"):
                container = msg.get(container_key)
                if not isinstance(container, dict):
                    continue
                components = container.get("components")
                if not isinstance(components, list):
                    continue
                for comp in components:
                    if not isinstance(comp, dict) or comp.get("component") != "Text":
                        continue
                    variant = comp.get("variant")
                    if variant is not None and variant not in _VALID_A2UI_V1_TEXT_VARIANTS:
                        raise ValueError(
                            f"Invalid A2UI block #{idx}: component 'Text' ({comp.get('id', '?')}) "
                            f"variant must be 'body' or 'caption' (got {variant!r}). "
                            "Use Markdown headings (e.g. '### Title') with variant 'body'."
                        )


class DescriptionPatchConflict(ValueError):
    """A reviewed description patch was rejected before persistence."""


@dataclass(frozen=True)
class ExactTextReplacement:
    """One conflict-detecting replacement inside a card description."""

    old_text: str
    new_text: str

    def __post_init__(self) -> None:
        if not isinstance(self.old_text, str) or not self.old_text:
            raise ValueError("old_text must not be empty")
        if not isinstance(self.new_text, str):
            raise ValueError("new_text must be a string")
        if self.old_text == self.new_text:
            raise ValueError("old_text and new_text must differ")

    def apply(self, content: str) -> str:
        """Replace exactly one match or fail without changing content."""

        matches = content.count(self.old_text)
        if matches == 0:
            raise DescriptionPatchConflict("Card description changed after review: old_text was not found")
        if matches > 1:
            raise DescriptionPatchConflict("Card description patch is ambiguous: old_text occurs more than once")
        return content.replace(self.old_text, self.new_text, 1)


@dataclass(frozen=True)
class CardDescriptionPatch:
    """One atomic, revision-bound set of exact Markdown replacements."""

    edits: tuple[ExactTextReplacement, ...]
    expected_revision: str | None = None

    def __post_init__(self) -> None:
        if not self.edits:
            raise ValueError("Description patch must contain at least one edit")
        if len(self.edits) > MAX_DESCRIPTION_PATCH_EDITS:
            raise ValueError(f"Description patch cannot contain more than {MAX_DESCRIPTION_PATCH_EDITS} edits")
        if self.expected_revision is not None and (
            len(self.expected_revision) != 64
            or any(character not in "0123456789abcdef" for character in self.expected_revision.lower())
        ):
            raise ValueError("expected_revision must be a SHA-256 hex digest")

    def apply(self, content: str) -> str:
        """Apply every edit in memory or fail before the caller persists anything."""

        if self.expected_revision is not None and projection_revision(content) != self.expected_revision.lower():
            raise DescriptionPatchConflict("Card description changed after review: revision does not match")
        patched = content
        for edit in self.edits:
            patched = edit.apply(patched)
        return patched


@dataclass(frozen=True)
class ChecklistProjectionItem:
    """One caller-owned desired item in an idempotent checklist projection."""

    key: str
    title: str
    is_checked: bool = False
    deadline_at: str | None = None

    def __post_init__(self) -> None:
        if not _is_projection_key(self.key):
            raise ValueError("Checklist projection item key is invalid")
        if not isinstance(self.title, str) or not self.title.strip() or len(self.title) > 500:
            raise ValueError("Checklist projection item title is invalid")
        if not isinstance(self.is_checked, bool):
            raise ValueError("Checklist projection item checked state must be boolean")
        if self.deadline_at is not None:
            datetime.fromisoformat(self.deadline_at)


@dataclass(frozen=True)
class CardGraphNewCard:
    """One not-yet-persisted card addressed by a request-local reference."""

    client_ref: str
    title: str
    description: str | None = None

    def __post_init__(self) -> None:
        if (
            not isinstance(self.client_ref, str)
            or self.client_ref != self.client_ref.strip()
            or not self.client_ref.startswith("new:")
        ):
            raise ValueError("New card client_ref must start with 'new:'")
        if len(self.client_ref) > 80 or not self.client_ref[4:]:
            raise ValueError("New card client_ref is invalid")
        if not isinstance(self.title, str) or not self.title.strip() or len(self.title) > 500:
            raise ValueError("New card title is invalid")


@dataclass(frozen=True)
class CardGraphEdge:
    """One typed parent-to-child relationship between existing or new cards."""

    parent_ref: str
    child_ref: str
    relationship_type_uid: str

    def __post_init__(self) -> None:
        if not all(isinstance(value, str) and value and value == value.strip() for value in self.__dict__.values()):
            raise ValueError("Graph edge references and relationship type are required")
        if self.parent_ref == self.child_ref:
            raise ValueError("A card cannot relate to itself")


def require_projection_key(value: str) -> str:
    """Normalize a caller-owned stable key for one card integration."""

    normalized = value.strip() if isinstance(value, str) else ""
    if not _is_projection_key(normalized):
        raise ValueError("Checklist projection key is invalid")
    return normalized


def _is_projection_key(value: str) -> bool:
    return (
        bool(value)
        and len(value) <= MAX_PROJECTION_KEY_CHARS
        and all(character.isalnum() or character in ":._-" for character in value)
    )


@dataclass(frozen=True)
class CommentPage:
    """Validated comment page request for an agent card read."""

    limit: int = 5
    cursor: str | None = None

    def __post_init__(self) -> None:
        if isinstance(self.limit, bool) or not 1 <= self.limit <= MAX_COMMENT_LIMIT:
            raise ValueError(f"comments_limit must be between 1 and {MAX_COMMENT_LIMIT}")


@dataclass(frozen=True)
class CommentCursor:
    """Opaque, stable cursor built from the native comment ordering key."""

    created_at: str
    comment_uid: str

    def __post_init__(self) -> None:
        datetime.fromisoformat(self.created_at)
        if not self.comment_uid:
            raise ValueError("Comment cursor UID is required")

    def encode(self) -> str:
        """Encode the cursor without exposing its internal shape."""

        payload = dumps(
            {"v": 1, "created_at": self.created_at, "comment_uid": self.comment_uid},
            separators=(",", ":"),
            sort_keys=True,
        ).encode()
        return urlsafe_b64encode(payload).decode().rstrip("=")

    @classmethod
    def decode(cls, value: str) -> "CommentCursor":
        """Decode and validate an opaque comment cursor."""

        try:
            payload = _decode_cursor_payload(value)
            if payload.get("v") != 1:
                raise ValueError("Unsupported cursor version")
            return cls(created_at=payload["created_at"], comment_uid=payload["comment_uid"])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError("Invalid comments_cursor") from exc


@dataclass(frozen=True)
class SectionPage:
    """Validated page request shared by bounded card sections."""

    limit: int = 10
    cursor: str | None = None

    def __post_init__(self) -> None:
        if isinstance(self.limit, bool) or not 1 <= self.limit <= MAX_SECTION_LIMIT:
            raise ValueError(f"section_limit must be between 1 and {MAX_SECTION_LIMIT}")


@dataclass(frozen=True)
class SectionCursor:
    """Opaque continuation for one immutable projection revision."""

    section: str
    offset: int
    revision: str

    def __post_init__(self) -> None:
        if not self.section or len(self.section) > 160:
            raise ValueError("Section cursor name is invalid")
        if isinstance(self.offset, bool) or self.offset < 1:
            raise ValueError("Section cursor offset is invalid")
        if len(self.revision) != 64 or any(char not in "0123456789abcdef" for char in self.revision):
            raise ValueError("Section cursor revision is invalid")

    def encode(self) -> str:
        """Encode a versioned section continuation."""

        payload = dumps(
            {"v": 1, "section": self.section, "offset": self.offset, "revision": self.revision},
            separators=(",", ":"),
            sort_keys=True,
        ).encode()
        return urlsafe_b64encode(payload).decode().rstrip("=")

    @classmethod
    def decode(cls, value: str) -> "SectionCursor":
        """Decode a section continuation and reject malformed values."""

        try:
            payload = _decode_cursor_payload(value)
            if payload.get("v") != 1:
                raise ValueError("Unsupported cursor version")
            return cls(
                section=payload["section"],
                offset=payload["offset"],
                revision=payload["revision"],
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError("Invalid section_cursor") from exc


class CardQueryCursorRejected(ValueError):
    """A malformed or rebound card cursor rejected before querying card data."""


@dataclass(frozen=True)
class ProjectCardCursor:
    """Opaque keyset cursor for a project card list."""

    updated_at: str
    card_uid: str
    context: str | None = None

    priority: str | None = None

    def __post_init__(self) -> None:
        if self.priority is not None:
            from langboard_shared.domain.contracts.CardPriority import validate_card_priority
            validate_card_priority(self.priority)
        datetime.fromisoformat(self.updated_at)
        if not self.card_uid:
            raise ValueError("Project card cursor UID is required")

    def encode(self) -> str:
        """Encode a project-card keyset cursor."""

        payload = dumps(
            {
                "v": 2 if self.context else 1,
                "updated_at": self.updated_at,
                "card_uid": self.card_uid,
                "priority": self.priority,
                "context": self.context,
            },
            separators=(",", ":"),
            sort_keys=True,
        ).encode()
        return urlsafe_b64encode(payload).decode().rstrip("=")

    @classmethod
    def decode(cls, value: str) -> "ProjectCardCursor":
        """Decode and validate a project-card cursor."""

        try:
            payload = _decode_cursor_payload(value)
            if not isinstance(payload, dict) or payload.get("v") not in (1, 2):
                raise ValueError("Unsupported cursor version")
            return cls(
                updated_at=payload["updated_at"], card_uid=payload["card_uid"],
                context=payload.get("context"), priority=payload.get("priority"),
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise CardQueryCursorRejected("Invalid cards_cursor") from exc


@dataclass(frozen=True)
class ArchivedCardCursor:
    """Opaque keyset cursor for the archive-only card list."""

    archived_at: str
    card_uid: str

    def __post_init__(self) -> None:
        datetime.fromisoformat(self.archived_at)
        if not self.card_uid:
            raise ValueError("Archived card cursor UID is required")

    def encode(self) -> str:
        payload = dumps(
            {"v": 1, "archived_at": self.archived_at, "card_uid": self.card_uid},
            separators=(",", ":"),
            sort_keys=True,
        ).encode()
        return urlsafe_b64encode(payload).decode().rstrip("=")

    @classmethod
    def decode(cls, value: str) -> "ArchivedCardCursor":
        try:
            payload = _decode_cursor_payload(value)
            if payload.get("v") != 1:
                raise ValueError("Unsupported cursor version")
            return cls(archived_at=payload["archived_at"], card_uid=payload["card_uid"])
        except (KeyError, TypeError, ValueError) as exc:
            raise ValueError("Invalid archive cursor") from exc


def projection_revision(value: Any) -> str:
    """Return a stable content hash used to detect stale offset cursors."""

    encoded = dumps(value, ensure_ascii=False, separators=(",", ":"), sort_keys=True, default=str).encode()
    return sha256(encoded).hexdigest()


def _decode_cursor_payload(value: str) -> dict[str, Any]:
    if not isinstance(value, str) or not value or len(value) > MAX_CURSOR_CHARS:
        raise ValueError("Cursor is invalid")

    try:
        padding = "=" * (-len(value) % 4)
        payload = loads(b64decode(value + padding, altchars=b"-_", validate=True))
    except (Base64DecodeError, JSONDecodeError, UnicodeDecodeError) as exc:
        raise ValueError("Cursor is invalid") from exc
    if not isinstance(payload, dict):
        raise ValueError("Cursor is invalid")
    return payload


def is_public_metadata_key(key: str) -> bool:
    """Return whether a metadata key is safe for an external agent contract."""

    normalized = key.strip().lower()
    if not normalized or len(normalized) > MAX_METADATA_KEY_CHARS:
        return False
    if normalized.startswith(
        (
            "__",
            "system.",
            "system_",
            "system-",
            "_system",
            "internal.",
            "internal_",
            "internal-",
            "private.",
            "private_",
            "private-",
        )
    ):
        return False
    compact = "".join(char for char in normalized if char.isalnum())
    if any(fragment in compact for fragment in _COMPACT_SECRET_FRAGMENTS):
        return False
    return True


def require_public_metadata_key(key: str) -> str:
    """Normalize one public metadata key or fail closed."""

    normalized = key.strip()
    if not is_public_metadata_key(normalized):
        raise ValueError("Metadata key is reserved or secret-like")
    return normalized


class CardInputRejected(ValueError):
    """Invalid card details rejected before any mutation owner is called."""


class CardUnavailableError(ValueError):
    """The requested card is absent from the authorized project query."""


@dataclass(frozen=True)
class CardQueryFilters:
    """AND across filter groups, OR within each normalized group."""

    include_closed: bool = False
    workflow_stages: tuple[str, ...] | None = None
    visibility: tuple[str, ...] | None = None
    created_by: tuple[str, ...] | None = None
    assigned_to: tuple[str, ...] | None = None

    @classmethod
    def normalize(
        cls, *, include_closed=False, workflow_stages=None, visibility=None, created_by=None, assigned_to=None
    ):
        groups = {}
        for name, values in dict(
            workflow_stages=workflow_stages, visibility=visibility, created_by=created_by, assigned_to=assigned_to
        ).items():
            if values is not None:
                if (
                    not isinstance(values, (list, tuple))
                    or len(values) > 30
                    or any(not isinstance(value, str) or not value or len(value) > 64 for value in values)
                ):
                    raise ValueError(f"{name} must contain at most 30 nonempty values of at most 64 characters")
                values = tuple(sorted(set(values)))
            groups[name] = values
        if groups["visibility"] is not None and set(groups["visibility"]) - {"INTERNAL", "SHARED", "PRIVATE"}:
            raise ValueError("visibility must contain INTERNAL, SHARED, or PRIVATE")
        return cls(include_closed=include_closed, **groups)

    def binding(self, actor: str, scope: str | None, **extra) -> str:
        return sha256(
            dumps({"actor": actor, "scope": scope, **self.__dict__, **extra}, sort_keys=True).encode()
        ).hexdigest()

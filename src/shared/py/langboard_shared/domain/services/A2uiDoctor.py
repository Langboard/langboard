"""Official-schema A2UI Doctor / Linter for write-time validation.

Validates fenced ```a2ui blocks against the exact official @a2ui/web_core v1.0 and v0.9
JSON Schemas bundled in src/resources/a2ui_schemas/, plus surface/component graph
integrity checks (root node, dangling child refs, cycles, supported catalogId).
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache
from json import JSONDecodeError, loads
from pathlib import Path
import re
from typing import Any

from jsonschema import Draft202012Validator
from referencing import Registry, Resource

MAX_A2UI_BYTES = 64 * 1024

V1_BASIC_CATALOG_ID = "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"
V09_BASIC_CATALOG_ID = "https://a2ui.org/specification/v0_9/catalogs/basic/catalog.json"
SUPPORTED_CATALOG_IDS = frozenset({V1_BASIC_CATALOG_ID, V09_BASIC_CATALOG_ID})

_FENCE_OPEN_RE = re.compile(r"^ {0,3}(`{3,}|~{3,})([^\r\n]*)$")


@dataclass(frozen=True)
class A2uiDiagnostic:
    block_index: int
    code: str
    message: str
    path: str | None = None
    hint: str | None = None

    def format(self) -> str:
        loc = f"block #{self.block_index}"
        if self.path:
            loc = f"{loc} ({self.path})"
        out = f"[{self.code}] {loc}: {self.message}"
        if self.hint:
            out = f"{out} — {self.hint}"
        return out


def _is_a2ui_info(info: str) -> bool:
    first = info.strip().split(None, 1)[0].lower() if info.strip() else ""
    return first in ("a2ui", "a2ui-json")


def extract_a2ui_blocks(markdown: str) -> list[str]:
    """Extract all fenced ```a2ui / ~~~a2ui blocks matching frontend splitMarkdownAndA2uiSegments."""
    blocks: list[str] = []
    lines = markdown.splitlines()
    active_char = ""
    active_len = 0
    active_is_a2ui = False
    buf: list[str] = []

    for line in lines:
        if not active_char:
            m = _FENCE_OPEN_RE.match(line)
            if m:
                fence, info = m.group(1), m.group(2)
                active_char = fence[0]
                active_len = len(fence)
                active_is_a2ui = _is_a2ui_info(info)
                buf = []
            continue

        close_re = re.compile(rf"^ {{0,3}}{re.escape(active_char)}{{{active_len},}}[ \t]*$")
        if close_re.match(line):
            if active_is_a2ui:
                blocks.append("\n".join(buf))
            active_char = ""
            active_len = 0
            active_is_a2ui = False
            buf = []
            continue

        if active_is_a2ui:
            buf.append(line)

    return blocks


def _find_schema_dir() -> Path:
    here = Path(__file__).resolve()
    candidates = [
        here.parents[5] / "resources" / "a2ui_schemas",  # src/shared/py/... -> src/resources/a2ui_schemas
        Path("/app/src/resources/a2ui_schemas"),
        Path.cwd() / "src" / "resources" / "a2ui_schemas",
    ]
    for candidate in candidates:
        if candidate.is_dir():
            return candidate
    raise FileNotFoundError(f"A2UI schema directory not found in {[str(c) for c in candidates]}")


@lru_cache(maxsize=1)
def _load_schema_bundle() -> dict[str, Any]:
    root = _find_schema_dir()

    def _read(rel: str) -> dict[str, Any]:
        return loads((root / rel).read_text(encoding="utf-8"))

    v1_msg = _read("v1_0/agent_to_renderer.json")
    v1_common = _read("v1_0/common_types.json")
    v1_cat = _read("v1_0/catalog_basic.json")

    v09_msg = _read("v0_9/server_to_client.json")
    v09_common = _read("v0_9/common_types.json")
    v09_cat = _read("v0_9/catalog_basic.json")

    registry = Registry().with_resources(
        [
            ("https://a2ui.org/specification/v1_0/agent_to_renderer.json", Resource.from_contents(v1_msg)),
            ("https://a2ui.org/specification/v1_0/common_types.json", Resource.from_contents(v1_common)),
            (
                "https://a2ui.org/specification/v1_0/catalogs/basic/common_types.json",
                Resource.from_contents(v1_common),
            ),
            (V1_BASIC_CATALOG_ID, Resource.from_contents(v1_cat)),
            ("https://a2ui.org/specification/v1_0/catalog.json", Resource.from_contents(v1_cat)),
            ("https://a2ui.org/specification/v0_9/server_to_client.json", Resource.from_contents(v09_msg)),
            ("https://a2ui.org/specification/v0_9/common_types.json", Resource.from_contents(v09_common)),
            (
                "https://a2ui.org/specification/v0_9/catalogs/basic/common_types.json",
                Resource.from_contents(v09_common),
            ),
            (V09_BASIC_CATALOG_ID, Resource.from_contents(v09_cat)),
            ("https://a2ui.org/specification/v0_9/catalog.json", Resource.from_contents(v09_cat)),
        ]
    )

    v1_comp_validators: dict[str, Draft202012Validator] = {}
    for comp_name, comp_schema in (v1_cat.get("components") or {}).items():
        # Anchor component schema to catalog $id so relative #/$defs/... and common_types.json refs resolve.
        wrapped = {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "$id": f"https://a2ui.org/specification/v1_0/catalogs/basic/_component_{comp_name}.json",
            "allOf": [
                {"$ref": "common_types.json#/$defs/ComponentCommon"},
                {"$ref": f"catalog.json#/components/{comp_name}"},
            ],
        }
        v1_comp_validators[comp_name] = Draft202012Validator(wrapped, registry=registry)

    v09_comp_validators: dict[str, Draft202012Validator] = {}
    for comp_name in (v09_cat.get("components") or {}).keys():
        wrapped = {
            "$schema": "https://json-schema.org/draft/2020-12/schema",
            "$id": f"https://a2ui.org/specification/v0_9/catalogs/basic/_component_{comp_name}.json",
            "$ref": f"catalog.json#/components/{comp_name}",
        }
        v09_comp_validators[comp_name] = Draft202012Validator(wrapped, registry=registry)

    return {
        "v1_msg_validator": Draft202012Validator(v1_msg, registry=registry),
        "v09_msg_validator": Draft202012Validator(v09_msg, registry=registry),
        "v1_comp_validators": v1_comp_validators,
        "v09_comp_validators": v09_comp_validators,
    }


def _parse_block_messages(raw: str, block_index: int) -> tuple[list[dict[str, Any]] | None, list[A2uiDiagnostic]]:
    if len(raw.encode("utf-8")) > MAX_A2UI_BYTES:
        return None, [
            A2uiDiagnostic(
                block_index,
                "LIMIT_EXCEEDED",
                f"A2UI block exceeds {MAX_A2UI_BYTES} byte limit.",
                hint="Split into smaller surfaces or trim verbose text.",
            )
        ]

    trimmed = raw.strip()
    if not trimmed:
        return None, [A2uiDiagnostic(block_index, "EMPTY_BLOCK", "Empty ```a2ui block.")]

    parsed: Any
    try:
        parsed = loads(trimmed)
    except JSONDecodeError as first_err:
        lines = [line.strip() for line in trimmed.splitlines() if line.strip()]
        if len(lines) > 1:
            try:
                parsed = [loads(line) for line in lines]
            except JSONDecodeError:
                return None, [
                    A2uiDiagnostic(
                        block_index,
                        "MALFORMED_JSON",
                        f"Malformed JSON ({first_err.msg} at line {first_err.lineno}, col {first_err.colno}).",
                        hint="Ensure valid JSON array or NDJSON inside ```a2ui.",
                    )
                ]
        else:
            return None, [
                A2uiDiagnostic(
                    block_index,
                    "MALFORMED_JSON",
                    f"Malformed JSON ({first_err.msg} at line {first_err.lineno}, col {first_err.colno}).",
                    hint="Ensure valid JSON array or NDJSON inside ```a2ui.",
                )
            ]

    messages = parsed if isinstance(parsed, list) else [parsed]
    if not messages:
        return None, [A2uiDiagnostic(block_index, "EMPTY_MESSAGES", "A2UI message array is empty.")]

    diags: list[A2uiDiagnostic] = []
    for idx, msg in enumerate(messages):
        if not isinstance(msg, dict):
            diags.append(
                A2uiDiagnostic(block_index, "INVALID_MESSAGE", "Every A2UI message must be a JSON object.", path=f"[{idx}]")
            )
    if diags:
        return None, diags
    return messages, []


def _extract_child_refs(comp: dict[str, Any]) -> list[tuple[str, str]]:
    """Return list of (field_name, referenced_component_id) from a component."""
    refs: list[tuple[str, str]] = []
    for key in ("child", "trigger", "content"):
        val = comp.get(key)
        if isinstance(val, str) and val:
            refs.append((key, val))
    children = comp.get("children")
    if isinstance(children, list):
        for item in children:
            if isinstance(item, str) and item:
                refs.append(("children", item))
    elif isinstance(children, dict):
        # Template child list: {"componentId": "...", "path": "..."}
        cid = children.get("componentId")
        if isinstance(cid, str) and cid:
            refs.append(("children.componentId", cid))
    for tab_key in ("tabs", "tabItems"):
        tabs = comp.get(tab_key)
        if isinstance(tabs, list):
            for idx, tab in enumerate(tabs):
                if isinstance(tab, dict) and isinstance(tab.get("child"), str) and tab["child"]:
                    refs.append((f"{tab_key}[{idx}].child", tab["child"]))
    return refs


def _detect_cycle(components: dict[str, dict[str, Any]]) -> list[str] | None:
    visiting: set[str] = set()
    visited: set[str] = set()

    def dfs(cid: str, trail: list[str]) -> list[str] | None:
        if cid in visiting:
            start = trail.index(cid)
            return trail[start:] + [cid]
        if cid in visited or cid not in components:
            return None
        visiting.add(cid)
        for _, target in _extract_child_refs(components[cid]):
            cycle = dfs(target, trail + [cid])
            if cycle:
                return cycle
        visiting.remove(cid)
        visited.add(cid)
        return None

    for cid in components:
        if cid not in visited:
            cycle = dfs(cid, [])
            if cycle:
                return cycle
    return None


def _format_schema_error(err: Any) -> tuple[str, str | None]:
    path_parts = [str(p) for p in err.absolute_path]
    subpath = ".".join(path_parts) if path_parts else None
    msg = err.message
    if err.validator == "enum" and isinstance(err.validator_value, list):
        allowed = ", ".join(repr(v) for v in err.validator_value)
        msg = f"Invalid value {err.instance!r}; allowed values: [{allowed}]"
    return msg, subpath


def lint_a2ui_block(raw: str, *, block_index: int = 1) -> list[A2uiDiagnostic]:
    """Run full official-schema + component-graph doctor checks on one A2UI block."""
    messages, parse_diags = _parse_block_messages(raw, block_index)
    if parse_diags or messages is None:
        return parse_diags

    bundle = _load_schema_bundle()
    v1_msg_validator: Draft202012Validator = bundle["v1_msg_validator"]
    v09_msg_validator: Draft202012Validator = bundle["v09_msg_validator"]
    v1_comp_validators: dict[str, Draft202012Validator] = bundle["v1_comp_validators"]
    v09_comp_validators: dict[str, Draft202012Validator] = bundle["v09_comp_validators"]

    diags: list[A2uiDiagnostic] = []
    # Track live surfaces: surfaceId -> {"version": "1.0"|"v0.9", "catalogId": str, "components": dict[id, comp]}
    surfaces: dict[str, dict[str, Any]] = {}

    for msg_idx, msg in enumerate(messages):
        ver = msg.get("version")
        if ver == "1.0":
            msg_validator = v1_msg_validator
            comp_validators = v1_comp_validators
        elif ver == "v0.9":
            msg_validator = v09_msg_validator
            comp_validators = v09_comp_validators
        else:
            diags.append(
                A2uiDiagnostic(
                    block_index,
                    "INVALID_VERSION",
                    f"Unsupported A2UI message version {ver!r}.",
                    path=f"[{msg_idx}].version",
                    hint='Use "version": "1.0" (not "v1.0").',
                )
            )
            continue

        # 1. Official message envelope validation
        envelope_errors = sorted(msg_validator.iter_errors(msg), key=lambda e: list(e.absolute_path))
        # Filter noisy oneOf wrapper errors if we also report component-level details below
        for err in envelope_errors[:3]:
            emsg, subpath = _format_schema_error(err)
            full_path = f"[{msg_idx}].{subpath}" if subpath else f"[{msg_idx}]"
            diags.append(A2uiDiagnostic(block_index, "SCHEMA_ERROR", emsg, path=full_path))

        # 2. Surface lifecycle + component schema validation
        if "createSurface" in msg and isinstance(msg["createSurface"], dict):
            cs = msg["createSurface"]
            sid = cs.get("surfaceId")
            cid = cs.get("catalogId")
            if isinstance(cid, str) and cid not in SUPPORTED_CATALOG_IDS:
                diags.append(
                    A2uiDiagnostic(
                        block_index,
                        "UNSUPPORTED_CATALOG",
                        f"Unsupported catalogId {cid!r}.",
                        path=f"[{msg_idx}].createSurface.catalogId",
                        hint=f"Use {V1_BASIC_CATALOG_ID!r}.",
                    )
                )
            if isinstance(sid, str) and sid:
                surfaces[sid] = {"version": ver, "catalogId": cid, "components": {}}
                if isinstance(cs.get("components"), list):
                    _validate_components_list(
                        cs["components"],
                        surface=surfaces[sid],
                        comp_validators=comp_validators,
                        block_index=block_index,
                        path_prefix=f"[{msg_idx}].createSurface.components",
                        diags=diags,
                    )

        if "updateComponents" in msg and isinstance(msg["updateComponents"], dict):
            uc = msg["updateComponents"]
            sid = uc.get("surfaceId")
            if not isinstance(sid, str) or sid not in surfaces:
                diags.append(
                    A2uiDiagnostic(
                        block_index,
                        "UNKNOWN_SURFACE",
                        f"updateComponents references unknown surfaceId {sid!r}.",
                        path=f"[{msg_idx}].updateComponents.surfaceId",
                        hint="Emit a createSurface message with this surfaceId first.",
                    )
                )
            elif isinstance(uc.get("components"), list):
                _validate_components_list(
                    uc["components"],
                    surface=surfaces[sid],
                    comp_validators=comp_validators,
                    block_index=block_index,
                    path_prefix=f"[{msg_idx}].updateComponents.components",
                    diags=diags,
                )

        if "updateDataModel" in msg and isinstance(msg["updateDataModel"], dict):
            sid = msg["updateDataModel"].get("surfaceId")
            if not isinstance(sid, str) or sid not in surfaces:
                diags.append(
                    A2uiDiagnostic(
                        block_index,
                        "UNKNOWN_SURFACE",
                        f"updateDataModel references unknown surfaceId {sid!r}.",
                        path=f"[{msg_idx}].updateDataModel.surfaceId",
                    )
                )

        if "deleteSurface" in msg and isinstance(msg["deleteSurface"], dict):
            sid = msg["deleteSurface"].get("surfaceId")
            if isinstance(sid, str):
                surfaces.pop(sid, None)

    # 3. Surface graph integrity checks
    if not surfaces:
        diags.append(
            A2uiDiagnostic(
                block_index,
                "NO_SURFACE",
                "No active A2UI surface was created.",
                hint="Include a createSurface message with surfaceId and catalogId.",
            )
        )
    else:
        for sid, sdata in surfaces.items():
            comps: dict[str, dict[str, Any]] = sdata["components"]
            if "root" not in comps:
                diags.append(
                    A2uiDiagnostic(
                        block_index,
                        "MISSING_ROOT",
                        f"Surface {sid!r} has no component with id 'root'.",
                        path=f"surface:{sid}",
                        hint="Add a top-level component (e.g. Column or Card) with \"id\": \"root\".",
                    )
                )
            for comp_id, comp in comps.items():
                for field_name, target_id in _extract_child_refs(comp):
                    if target_id not in comps:
                        diags.append(
                            A2uiDiagnostic(
                                block_index,
                                "DANGLING_REF",
                                f"Component {comp_id!r}.{field_name} references missing component id {target_id!r}.",
                                path=f"surface:{sid}.{comp_id}.{field_name}",
                            )
                        )
            cycle = _detect_cycle(comps)
            if cycle:
                diags.append(
                    A2uiDiagnostic(
                        block_index,
                        "COMPONENT_CYCLE",
                        f"Component hierarchy contains a cycle: {' -> '.join(cycle)}.",
                        path=f"surface:{sid}",
                    )
                )

    return diags


def _validate_components_list(
    components: list[Any],
    *,
    surface: dict[str, Any],
    comp_validators: dict[str, Draft202012Validator],
    block_index: int,
    path_prefix: str,
    diags: list[A2uiDiagnostic],
) -> None:
    seen_in_batch: set[str] = set()
    allowed_names = ", ".join(sorted(comp_validators.keys()))

    for idx, comp in enumerate(components):
        cpath = f"{path_prefix}[{idx}]"
        if not isinstance(comp, dict):
            diags.append(A2uiDiagnostic(block_index, "INVALID_COMPONENT", "Component must be a JSON object.", path=cpath))
            continue

        comp_id = comp.get("id")
        if not isinstance(comp_id, str) or not comp_id.strip():
            diags.append(A2uiDiagnostic(block_index, "MISSING_ID", "Component requires a non-empty string 'id'.", path=cpath))
        elif comp_id in seen_in_batch:
            diags.append(
                A2uiDiagnostic(
                    block_index,
                    "DUPLICATE_ID",
                    f"Duplicate component id {comp_id!r} in the same message.",
                    path=f"{cpath}({comp_id})",
                )
            )
        else:
            seen_in_batch.add(comp_id)
            surface["components"][comp_id] = comp

        comp_type = comp.get("component")
        if not isinstance(comp_type, str) or comp_type not in comp_validators:
            diags.append(
                A2uiDiagnostic(
                    block_index,
                    "UNKNOWN_COMPONENT",
                    f"Unknown component {comp_type!r}.",
                    path=f"{cpath}({comp_id or '?'})",
                    hint=f"Allowed Basic Catalog components: {allowed_names}.",
                )
            )
            continue

        validator = comp_validators[comp_type]
        for err in sorted(validator.iter_errors(comp), key=lambda e: list(e.absolute_path)):
            emsg, subpath = _format_schema_error(err)
            full_path = f"{cpath}({comp_id or '?'}).{subpath}" if subpath else f"{cpath}({comp_id or '?'})"
            hint = None
            if comp_type == "Text" and subpath == "variant":
                hint = "Use Markdown headings (e.g. '### Title') inside 'text' with variant 'body'."
            diags.append(A2uiDiagnostic(block_index, "COMPONENT_SCHEMA", emsg, path=full_path, hint=hint))


def lint_a2ui_markdown(markdown: str | None) -> list[A2uiDiagnostic]:
    """Validate every fenced ```a2ui block in a Markdown document."""
    if not markdown or ("```" not in markdown and "~~~" not in markdown):
        return []
    blocks = extract_a2ui_blocks(markdown)
    all_diags: list[A2uiDiagnostic] = []
    for idx, block in enumerate(blocks, start=1):
        all_diags.extend(lint_a2ui_block(block, block_index=idx))
    return all_diags


def assert_valid_a2ui_markdown(markdown: str | None) -> None:
    """Raise ValueError with full A2UI Doctor diagnostics if any ```a2ui block is invalid."""
    diags = lint_a2ui_markdown(markdown)
    if not diags:
        return
    # Deduplicate identical formatted lines while preserving order
    unique_lines = list(dict.fromkeys(d.format() for d in diags))
    summary = "\n".join(f"- {line}" for line in unique_lines[:15])
    extra = f"\n... and {len(unique_lines) - 15} more issue(s)." if len(unique_lines) > 15 else ""
    raise ValueError(f"A2UI Doctor validation failed ({len(unique_lines)} issue(s)):\n{summary}{extra}")

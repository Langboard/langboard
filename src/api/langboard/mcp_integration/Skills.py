"""Governed FastMCP SkillsDirectoryProvider and skill catalog."""

from __future__ import annotations
import json
import logging
import os
from collections.abc import Iterable
from pathlib import Path
from fastmcp.resources import Resource
from fastmcp.server.providers import AggregateProvider, LocalProvider
from fastmcp.server.providers.skills import SkillProvider, SkillsDirectoryProvider


logger = logging.getLogger(__name__)

NATIVE_SKILLS_ROOT = Path(__file__).resolve().parent / "skills"
SKILL_CATALOG_URI = "langboard://skills/catalog"
_EXTRA_SKILL_DIRS_ENV = "MCP_EXTRA_SKILL_DIRS"


def resolve_governed_skill_roots(extra_roots: Iterable[str | Path] | None = None) -> tuple[Path, ...]:
    """Return ordered skill roots with built-in governance skills always first.

    External roots must be absolute existing directories and are appended after
    NATIVE_SKILLS_ROOT so FastMCP's first-root-wins policy prevents shadowing
    built-in governance skills.
    """
    builtin = NATIVE_SKILLS_ROOT.resolve()
    roots: list[Path] = [builtin]
    seen: set[Path] = {builtin}

    raw_extras: list[str | Path]
    if extra_roots is not None:
        raw_extras = list(extra_roots)
    else:
        env_value = os.getenv(_EXTRA_SKILL_DIRS_ENV, "").strip()
        raw_extras = [part.strip() for part in env_value.split(os.pathsep) if part.strip()] if env_value else []

    for candidate in raw_extras:
        path = Path(candidate)
        if not path.is_absolute():
            logger.warning("Ignoring non-absolute MCP extra skill root: %s", candidate)
            continue
        resolved = path.resolve()
        if not resolved.exists() or not resolved.is_dir():
            logger.warning("Ignoring missing or non-directory MCP extra skill root: %s", candidate)
            continue
        if resolved in seen:
            continue
        roots.append(resolved)
        seen.add(resolved)

    return tuple(roots)


def build_skill_catalog(directory_provider: SkillsDirectoryProvider) -> dict:
    """Build a compact, provenance-annotated catalog of discovered skills."""
    builtin_root = NATIVE_SKILLS_ROOT.resolve()
    entries = []
    for child in directory_provider.providers:
        if not isinstance(child, SkillProvider):
            continue
        info = child.skill_info
        source = "builtin" if info.path.resolve().is_relative_to(builtin_root) else "configured"
        supporting_count = sum(1 for item in info.files if item.path != info.main_file)
        entries.append(
            {
                "name": info.name,
                "description": info.description,
                "source": source,
                "entry_uri": f"skill://{info.name}/{info.main_file}",
                "manifest_uri": f"skill://{info.name}/_manifest",
                "supporting_files_count": supporting_count,
            }
        )
    entries.sort(key=lambda item: (0 if item["source"] == "builtin" else 1, item["name"]))
    return {
        "governance": {
            "reload": False,
            "supporting_files": "template",
            "builtin_precedence": True,
        },
        "skills": entries,
    }


def create_governed_skill_provider(extra_roots: Iterable[str | Path] | None = None) -> AggregateProvider:
    """Expose governed skills via FastMCP SkillsDirectoryProvider plus a catalog resource.

    - reload=False locks skill discovery to startup (prevents runtime filesystem drift).
    - supporting_files="template" keeps list_resources() compact; supporting files are
      discovered via skill://{name}/_manifest and read on-demand through ResourceTemplate.
    - NATIVE_SKILLS_ROOT is always first so external roots cannot shadow built-in skills.
    """
    directory = SkillsDirectoryProvider(
        roots=resolve_governed_skill_roots(extra_roots),
        reload=False,
        supporting_files="template",
    )

    def read_skill_catalog() -> str:
        """Return the governed Langboard MCP skill catalog with provenance metadata."""
        return json.dumps(build_skill_catalog(directory), ensure_ascii=False)

    catalog = LocalProvider()
    catalog.add_resource(
        Resource.from_function(
            read_skill_catalog,
            uri=SKILL_CATALOG_URI,
            name="skill_catalog",
            mime_type="application/json",
        )
    )
    return AggregateProvider(providers=[directory, catalog])

"""Portable native MCP views; domain tools remain useful without an Apps host."""

from functools import lru_cache
from pathlib import Path
from fastmcp.apps import AppConfig, ResourceCSP
from fastmcp.resources import Resource


WORK_PLAN_URI = "ui://langboard/work-plan-v1.html"
WORK_PLAN_TOOL_META = {"ui": AppConfig(resource_uri=WORK_PLAN_URI).model_dump(by_alias=True, exclude_none=True)}


def add_native_app_resources(provider):
    provider.add_resource(
        Resource.from_function(
            work_plan_view,
            uri=WORK_PLAN_URI,
            name="work_plan_view",
            mime_type="text/html;profile=mcp-app",
            meta={
                "ui": AppConfig(
                    csp=ResourceCSP(connect_domains=[], resource_domains=[]), prefers_border=False
                ).model_dump(by_alias=True, exclude_none=True)
            },
        )
    )


@lru_cache(maxsize=1)
def _load_work_plan_html() -> str:
    return Path(__file__).with_name("work_plan.html").read_text(encoding="utf-8")


def work_plan_view() -> str:
    """Serve a static self-contained view; all private data arrives through the host."""
    return _load_work_plan_html()

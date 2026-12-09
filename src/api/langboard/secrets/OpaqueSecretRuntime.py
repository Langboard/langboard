"""Trusted host execution surface for opaque secret_ref binding.

Agents (ChatGPT, Codex, Claude, or any MCP client) pass only opaque `secret://`
URIs and target slots. The trusted runtime verifies live authorization, resolves
values inside the host boundary, injects them into outbound HTTPS requests, and
redacts any echoed secret material before returning a bounded response.
"""

from __future__ import annotations

import base64
import copy
import ipaddress
import json
import re
import socket
from collections.abc import Sequence
from typing import Any, Literal
from urllib.parse import quote, quote_plus, urlsplit

import httpx
from langboard_shared.domain.models import User
from langboard_shared.domain.services import DomainService
from langboard_shared.domain.services.factory.SecretReferenceService import (
    SecretAuditSource,
    SecretReferenceUnavailable,
)
from pydantic import BaseModel, ConfigDict, Field

ALLOWED_HTTP_METHODS = frozenset({"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"})
MAX_BINDINGS = 4
MAX_RESPONSE_BODY_BYTES = 16_384
MAX_JSON_BODY_BYTES = 32_768
MAX_HEADERS = 24
MAX_QUERY_PARAMS = 24
FORBIDDEN_REQUEST_HEADERS = frozenset(
    {
        "host",
        "content-length",
        "transfer-encoding",
        "connection",
        "keep-alive",
        "proxy-connection",
        "upgrade",
        "te",
    }
)
STRIPPED_RESPONSE_HEADERS = frozenset(
    {
        "set-cookie",
        "authorization",
        "proxy-authorization",
        "www-authenticate",
        "proxy-authenticate",
    }
)
HEADER_NAME_RE = re.compile(r"^[A-Za-z0-9-]{1,64}$")
FIELD_NAME_RE = re.compile(r"^[A-Za-z0-9_.-]{1,128}$")
REDACTED_TOKEN = "[REDACTED_SECRET]"


class OpaqueSecretBinding(BaseModel):
    model_config = ConfigDict(extra="forbid")

    uri: str = Field(min_length=1, max_length=320)
    target: Literal["header", "query", "json_field"]
    name: str = Field(min_length=1, max_length=128)
    prefix: str = Field(default="", max_length=32)


def _is_forbidden_ip(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    return bool(
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def validate_outbound_https_url(url: str, *, resolve_dns: bool = True) -> str:
    """Validate an outbound HTTPS URL and block loopback/private/link-local SSRF targets."""
    if not isinstance(url, str) or not url or len(url) > 2048 or any(ch in url for ch in ("\r", "\n", "\x00")):
        raise ValueError("Invalid outbound URL")
    parsed = urlsplit(url)
    if parsed.scheme != "https":
        raise ValueError("Only https:// URLs are allowed for opaque secret binding")
    if parsed.username or parsed.password:
        raise ValueError("Embedded URL credentials are not allowed")
    hostname = (parsed.hostname or "").strip().lower()
    if not hostname or hostname in {"localhost", "localhost.localdomain"} or hostname.endswith(".local") or hostname.endswith(".internal"):
        raise ValueError("Target host is not allowed")

    try:
        literal_ip = ipaddress.ip_address(hostname)
    except ValueError:
        literal_ip = None

    if literal_ip is not None:
        if _is_forbidden_ip(literal_ip):
            raise ValueError("Private or local IP targets are not allowed")
        return url

    if resolve_dns:
        try:
            infos = socket.getaddrinfo(hostname, parsed.port or 443, type=socket.SOCK_STREAM)
        except OSError:
            raise ValueError("Target host could not be resolved") from None
        if not infos:
            raise ValueError("Target host could not be resolved")
        for info in infos:
            addr = info[4][0]
            ip = ipaddress.ip_address(addr.split("%", 1)[0])
            if _is_forbidden_ip(ip):
                raise ValueError("Target host resolves to a restricted IP address")
    return url


def _validate_binding_slot(binding: OpaqueSecretBinding) -> None:
    if any(ch in binding.prefix for ch in ("\r", "\n", "\x00")):
        raise ValueError("Invalid binding prefix")
    if binding.target == "header":
        if not HEADER_NAME_RE.fullmatch(binding.name) or binding.name.lower() in FORBIDDEN_REQUEST_HEADERS:
            raise ValueError("Invalid header binding target")
    elif not FIELD_NAME_RE.fullmatch(binding.name):
        raise ValueError("Invalid field binding target")


def _set_nested_json_field(payload: dict[str, Any], dotted_path: str, value: str) -> None:
    parts = [p for p in dotted_path.split(".") if p]
    if not parts or len(parts) > 6:
        raise ValueError("Invalid json_field path")
    cursor: dict[str, Any] = payload
    for segment in parts[:-1]:
        existing = cursor.get(segment)
        if existing is None:
            cursor[segment] = {}
        elif not isinstance(existing, dict):
            raise ValueError("Cannot bind json_field into non-object segment")
        cursor = cursor[segment]
    cursor[parts[-1]] = value


def scrub_secret_material(text: str, secret_values: Sequence[str]) -> str:
    """Redact raw, URL-encoded, and base64-encoded variants of resolved secret values."""
    if not text or not secret_values:
        return text
    needles: list[str] = []
    for raw in secret_values:
        if not raw or len(raw) < 3:
            continue
        variants = {
            raw,
            quote(raw, safe=""),
            quote_plus(raw),
            base64.b64encode(raw.encode("utf-8")).decode("ascii"),
        }
        for variant in variants:
            if variant and len(variant) >= 3:
                needles.append(variant)
    # Replace longest needles first to prevent partial-match remnants.
    redacted = text
    for needle in sorted(set(needles), key=len, reverse=True):
        if needle in redacted:
            redacted = redacted.replace(needle, REDACTED_TOKEN)
    return redacted


def execute_http_with_opaque_secrets(
    service: DomainService,
    user: User,
    *,
    method: str,
    url: str,
    bindings: Sequence[OpaqueSecretBinding],
    headers: dict[str, str] | None = None,
    query: dict[str, str] | None = None,
    json_body: dict[str, Any] | None = None,
    timeout_seconds: float = 10.0,
    http_client: httpx.Client | None = None,
    resolve_dns: bool = True,
) -> dict[str, Any]:
    """Execute one bounded HTTPS request injecting authorized opaque secrets at runtime."""
    normalized_method = (method or "").strip().upper()
    if normalized_method not in ALLOWED_HTTP_METHODS:
        raise ValueError("Unsupported HTTP method")
    validate_outbound_https_url(url, resolve_dns=resolve_dns)

    if not bindings or len(bindings) > MAX_BINDINGS:
        raise ValueError(f"Between 1 and {MAX_BINDINGS} secret bindings are required")

    safe_headers: dict[str, str] = {}
    if headers is not None:
        if len(headers) > MAX_HEADERS:
            raise ValueError("Too many headers")
        for key, value in headers.items():
            if not isinstance(key, str) or not isinstance(value, str):
                raise ValueError("Header keys and values must be strings")
            if not HEADER_NAME_RE.fullmatch(key) or key.lower() in FORBIDDEN_REQUEST_HEADERS:
                raise ValueError("Invalid request header")
            if any(ch in value for ch in ("\r", "\n", "\x00")):
                raise ValueError("Invalid request header value")
            safe_headers[key] = value

    safe_query: dict[str, str] = {}
    if query is not None:
        if len(query) > MAX_QUERY_PARAMS:
            raise ValueError("Too many query parameters")
        for key, value in query.items():
            if not isinstance(key, str) or not isinstance(value, str) or not FIELD_NAME_RE.fullmatch(key):
                raise ValueError("Invalid query parameter")
            safe_query[key] = value

    safe_json: dict[str, Any] | None = None
    if json_body is not None:
        if not isinstance(json_body, dict):
            raise ValueError("json_body must be a JSON object")
        encoded = json.dumps(json_body).encode("utf-8")
        if len(encoded) > MAX_JSON_BODY_BYTES:
            raise ValueError("json_body exceeds size limit")
        safe_json = copy.deepcopy(json_body)

    for binding in bindings:
        _validate_binding_slot(binding)

    resolved_values: list[str] = []
    bound_uris: list[str] = []
    source = SecretAuditSource(kind="runtime", reason_code="runtime_use")
    for binding in bindings:
        try:
            meta = service.secret_reference.get_metadata(user, binding.uri)
            secret = service.secret_reference.resolve_for_runtime(user, binding.uri, source=source)
        except (SecretReferenceUnavailable, ValueError):
            raise ValueError("Secret reference unavailable") from None
        material = secret.get_secret_value()
        resolved_values.append(material)
        bound_uris.append(meta["uri"])
        injected = f"{binding.prefix}{material}"
        if binding.target == "header":
            safe_headers[binding.name] = injected
        elif binding.target == "query":
            safe_query[binding.name] = injected
        elif binding.target == "json_field":
            if safe_json is None:
                safe_json = {}
            _set_nested_json_field(safe_json, binding.name, injected)

    owns_client = http_client is None
    client = http_client or httpx.Client(
        timeout=min(max(float(timeout_seconds), 1.0), 15.0),
        follow_redirects=False,
        trust_env=False,
    )
    try:
        response = client.request(
            normalized_method,
            url,
            headers=safe_headers or None,
            params=safe_query or None,
            json=safe_json,
        )
    except httpx.HTTPError:
        raise ValueError("Outbound HTTPS request failed") from None
    finally:
        if owns_client:
            client.close()

    raw_bytes = response.content[: MAX_RESPONSE_BODY_BYTES + 1]
    truncated = len(raw_bytes) > MAX_RESPONSE_BODY_BYTES
    body_text = raw_bytes[:MAX_RESPONSE_BODY_BYTES].decode("utf-8", errors="replace")
    redacted_body = scrub_secret_material(body_text, resolved_values)

    redacted_headers: dict[str, str] = {}
    for key, value in response.headers.items():
        if key.lower() in STRIPPED_RESPONSE_HEADERS:
            continue
        redacted_headers[key] = scrub_secret_material(value, resolved_values)

    return {
        "status_code": response.status_code,
        "content_type": redacted_headers.get("content-type", response.headers.get("content-type", "")),
        "headers": redacted_headers,
        "body_preview": redacted_body,
        "truncated": truncated,
        "bound_secret_refs": bound_uris,
    }

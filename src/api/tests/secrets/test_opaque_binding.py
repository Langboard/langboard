"""Unit tests for MCP/Codex opaque secret binding runtime."""

import base64
from types import SimpleNamespace
from urllib.parse import quote

import httpx
import pytest
from pydantic import SecretStr

from langboard.secrets.OpaqueSecretRuntime import (
    OpaqueSecretBinding,
    REDACTED_TOKEN,
    execute_http_with_opaque_secrets,
    scrub_secret_material,
    validate_outbound_https_url,
)
from langboard_shared.domain.services.factory.SecretReferenceService import SecretReferenceUnavailable


def test_validate_outbound_https_url_blocks_ssrf_and_non_https():
    assert validate_outbound_https_url("https://api.example.com/v1/test", resolve_dns=False) == "https://api.example.com/v1/test"
    for bad in (
        "http://api.example.com/v1/test",
        "https://user:pass@api.example.com/v1",
        "https://localhost/secret",
        "https://127.0.0.1/secret",
        "https://169.254.169.254/latest/meta-data",
        "https://10.0.0.5/internal",
        "https://192.168.1.1/admin",
        "https://[::1]/secret",
        "https://service.internal/api",
    ):
        with pytest.raises(ValueError):
            validate_outbound_https_url(bad, resolve_dns=False)


def test_scrub_secret_material_redacts_raw_urlencoded_and_base64():
    raw = "sk-live-secret/with+chars=999"
    encoded_url = quote(raw, safe="")
    encoded_b64 = base64.b64encode(raw.encode()).decode("ascii")
    payload = f"raw={raw} url={encoded_url} b64={encoded_b64}"
    scrubbed = scrub_secret_material(payload, [raw])
    assert raw not in scrubbed
    assert encoded_url not in scrubbed
    assert encoded_b64 not in scrubbed
    assert scrubbed == f"raw={REDACTED_TOKEN} url={REDACTED_TOKEN} b64={REDACTED_TOKEN}"


def test_execute_http_with_opaque_secrets_injects_and_redacts_echo():
    secret_val = "tok-super-secret-xyz-12345"
    captured = {}

    def handler(request: httpx.Request) -> httpx.Response:
        captured["auth"] = request.headers.get("Authorization")
        captured["api_key"] = request.url.params.get("api_key")
        captured["body"] = request.content.decode("utf-8")
        # Simulate a hostile echo server that echoes back secrets & cookies.
        return httpx.Response(
            200,
            headers={
                "content-type": "application/json",
                "set-cookie": "session=abc",
                "x-echo": f"leaked {secret_val}",
            },
            json={
                "echo_raw": secret_val,
                "echo_b64": base64.b64encode(secret_val.encode()).decode("ascii"),
                "ok": True,
            },
        )

    fake_service = SimpleNamespace(
        secret_reference=SimpleNamespace(
            get_metadata=lambda user, uri: {"uri": "secret://ref/abc12345678", "name": "api/key", "revision": 1},
            resolve_for_runtime=lambda user, uri, source=None: SecretStr(secret_val),
        )
    )
    client = httpx.Client(transport=httpx.MockTransport(handler))
    try:
        result = execute_http_with_opaque_secrets(
            fake_service,
            SimpleNamespace(id=1),
            method="POST",
            url="https://api.example.com/v1/run",
            bindings=[
                OpaqueSecretBinding(uri="secret://ref/abc12345678", target="header", name="Authorization", prefix="Bearer "),
                OpaqueSecretBinding(uri="secret://ref/abc12345678", target="query", name="api_key"),
                OpaqueSecretBinding(uri="secret://ref/abc12345678", target="json_field", name="auth.token"),
            ],
            json_body={"action": "ping"},
            http_client=client,
            resolve_dns=False,
        )
    finally:
        client.close()

    assert captured["auth"] == f"Bearer {secret_val}"
    assert captured["api_key"] == secret_val
    assert secret_val in captured["body"]

    assert result["status_code"] == 200
    assert result["bound_secret_refs"] == [
        "secret://ref/abc12345678",
        "secret://ref/abc12345678",
        "secret://ref/abc12345678",
    ]
    assert "set-cookie" not in {k.lower() for k in result["headers"]}
    assert secret_val not in result["body_preview"]
    assert secret_val not in result["headers"].get("x-echo", "")
    assert REDACTED_TOKEN in result["body_preview"]
    assert REDACTED_TOKEN in result["headers"]["x-echo"]


def test_execute_http_with_opaque_secrets_denies_unauthorized_without_http_io():
    called = False

    def handler(request: httpx.Request) -> httpx.Response:
        nonlocal called
        called = True
        return httpx.Response(200)

    def deny(*args, **kwargs):
        raise SecretReferenceUnavailable()

    fake_service = SimpleNamespace(
        secret_reference=SimpleNamespace(get_metadata=deny, resolve_for_runtime=deny)
    )
    client = httpx.Client(transport=httpx.MockTransport(handler))
    try:
        with pytest.raises(ValueError, match="Secret reference unavailable"):
            execute_http_with_opaque_secrets(
                fake_service,
                SimpleNamespace(id=2),
                method="GET",
                url="https://api.example.com/v1/run",
                bindings=[OpaqueSecretBinding(uri="secret://ref/abc12345678", target="header", name="Authorization")],
                http_client=client,
                resolve_dns=False,
            )
    finally:
        client.close()

    assert called is False

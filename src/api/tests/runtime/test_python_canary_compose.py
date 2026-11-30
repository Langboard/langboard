"""The Dokploy canary must reuse the retained OpenBao network."""

from pathlib import Path

import yaml


ROOT = Path(__file__).resolve().parents[4]


def test_python_canary_uses_retained_openbao_network_for_all_python_services():
    compose = yaml.safe_load((ROOT / "docker/python-canary-development.compose.yaml").read_text())

    assert compose["networks"]["langboard_network"] == {
        "external": True,
        "name": "langboard_network",
    }
    for service_name in ("api", "worker", "graph"):
        service = compose["services"][service_name]
        assert "langboard_network" in service["networks"]
        assert service["environment"]["KEY_PROVIDER_OPENBAO_URL"] == "http://langboard_vault:8200"

    assert compose["services"]["api"]["env_file"] == [
        "/etc/dokploy/compose/langboard-backend-qrsc2a/files/runtime/api.env",
        "/etc/dokploy/compose/langboard-staging-uvwefz/files/runtime/api.env",
    ]
    assert compose["services"]["api"]["environment"]["API_HOST"] == "0.0.0.0"
    assert compose["services"]["api"]["environment"]["CACHE_KEY_PREFIX"] == "langboard_canary_cache:"
    assert compose["services"]["api"]["environment"]["BROKER_KEY_PREFIX"] == "langboard_canary_broker:"
    assert compose["services"]["worker"]["env_file"] == compose["services"]["api"]["env_file"]
    assert compose["services"]["graph"]["env_file"] == compose["services"]["api"]["env_file"]
    web = compose["services"]["web"]
    assert web["environment"]["API_URL"] == "https://api-canary-langboard.yamon.io"
    assert web["environment"]["PUBLIC_UI_URL"] == "https://langboard-canary.yamon.io"
    assert web["labels"]["traefik.http.services.langboard-canary-ui.loadbalancer.server.port"] == "8080"

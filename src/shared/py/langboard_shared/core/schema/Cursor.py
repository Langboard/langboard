"""Opaque JSON cursor transport. Individual readers validate version and scope."""

from base64 import b64decode, urlsafe_b64encode
from json import dumps, loads
from typing import Any


def encode_cursor(payload: Any, *, padded: bool = False, compact: bool = True, sort_keys: bool = False) -> str:
    separators = (",", ":") if compact else None
    raw = dumps(payload, separators=separators, sort_keys=sort_keys).encode()
    encoded = urlsafe_b64encode(raw).decode()
    return encoded if padded else encoded.rstrip("=")


def decode_cursor(value: str, *, padded: bool = False, strict: bool = True) -> Any:
    if not padded:
        value += "=" * (-len(value) % 4)
    return loads(b64decode(value, altchars=b"-_", validate=strict))

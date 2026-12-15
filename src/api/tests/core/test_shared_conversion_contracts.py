from base64 import urlsafe_b64encode
from datetime import datetime, timedelta, timezone
from json import dumps
import pytest
from langboard_shared.core.schema.Cursor import decode_cursor, encode_cursor
from langboard_shared.core.types import SafeDateTime


def test_database_timestamps_normalize_to_the_same_instant():
    naive = datetime(2026, 12, 16, 0)
    seoul = datetime(2026, 12, 16, 9, tzinfo=timezone(timedelta(hours=9)))
    assert SafeDateTime.as_utc(naive) == SafeDateTime.as_utc(seoul) == naive.replace(tzinfo=timezone.utc)


@pytest.mark.parametrize("padded,compact,ordered", [(True, False, False), (False, True, True), (False, False, False)])
def test_existing_cursor_wire_forms(padded, compact, ordered):
    payload = {"v": 1, "offset": 17, "context": "board"}
    raw = dumps(payload, sort_keys=ordered, separators=(",", ":") if compact else None)
    expected = urlsafe_b64encode(raw.encode()).decode()
    if not padded:
        expected = expected.rstrip("=")
    assert encode_cursor(payload, padded=padded, compact=compact, sort_keys=ordered) == expected
    assert decode_cursor(expected, padded=padded) == payload
    with pytest.raises(ValueError):
        decode_cursor("!!!!" + expected, padded=padded)

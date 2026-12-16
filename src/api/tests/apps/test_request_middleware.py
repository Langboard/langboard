"""Exercise real ASGI request streaming without a network server."""

from gzip import compress
from unittest.mock import AsyncMock
import pytest
from langboard.middlewares.GZipDecompressMiddleware import GZipDecompressMiddleware
from langboard.middlewares.QueryStringMiddleware import QueryStringMiddleware
from langboard_shared.Env import Env


def _scope():
    return {"type": "http", "path": "/upload", "headers": [(b"content-encoding", b"gzip")], "query_string": b"?a=1"}


@pytest.mark.parametrize(
    "data,status",
    [(b"invalid", 400), (compress(b"incomplete")[:-1], 400), (compress(b"x" * (1024 * 1024 + 1)), 413)],
)
async def test_invalid_or_excessive_stream_is_not_forwarded(monkeypatch, data, status):
    monkeypatch.setattr(type(Env), "MAX_FILE_SIZE_MB", property(lambda _: 1))
    app = AsyncMock()
    send = AsyncMock()
    receive = AsyncMock(return_value={"type": "http.request", "body": data})
    await GZipDecompressMiddleware(app)(_scope(), receive, send)
    app.assert_not_awaited()
    assert send.await_args_list[0].args[0]["status"] == status


@pytest.mark.parametrize("disconnected", [False, True])
async def test_replay_preserves_disconnect_and_query(disconnected):
    data = compress(b"request")
    messages = [{"type": "http.request", "body": data[:4], "more_body": True}]
    messages.append({"type": "http.request", "body": data[4:], "more_body": disconnected})
    if disconnected:
        messages.append({"type": "http.disconnect"})

    async def app(scope, receive, send):
        assert scope["query_string"] == b"a=1"
        assert await receive() == {"type": "http.request", "body": b"request", "more_body": disconnected}
        assert await receive() == {"type": "http.disconnect"}

    await GZipDecompressMiddleware(QueryStringMiddleware(app))(_scope(), AsyncMock(side_effect=messages), AsyncMock())

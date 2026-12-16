import re
from tempfile import TemporaryFile
from typing import override
from langboard_shared.core.utils.RequestMiddleware import BaseGZipDecompressMiddleware
from starlette.datastructures import Headers
from starlette.types import Receive, Scope, Send


class GZipDecompressMiddleware(BaseGZipDecompressMiddleware):
    @override
    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return

        headers = Headers(scope=scope)
        if "gzip" not in headers.getlist("content-encoding"):
            await self.app(scope, receive, send)
            return

        if re.search(r"(?:^|/)secret-input(?:/|$)", scope.get("path", "")):
            # Credential bodies must not reach the generic disk spool.
            await self._send_invalid_body(scope, receive, send)
            return

        with TemporaryFile() as decompressed_body:
            await self._decompress(scope, receive, send, decompressed_body)

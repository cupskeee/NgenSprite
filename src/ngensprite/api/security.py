"""HTTP security boundary: host/origin validation, authentication, body limits, headers.

* Host header must name the engine (DNS-rebinding protection).
* State-changing requests and cookie-authenticated requests must be same-origin (CSRF).
* Every API/MCP request needs the bearer token or the HttpOnly SameSite=Strict session cookie.
"""

from __future__ import annotations

import hmac
from collections.abc import Awaitable, Callable
from urllib.parse import urlsplit

from starlette.middleware.base import BaseHTTPMiddleware
from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Receive, Scope, Send

from ..config import Settings

COOKIE = "ngensprite_session"
PUBLIC_PATHS = {"/api/v1/health", "/api/v1/auth/session"}
UNSAFE = {"POST", "PUT", "PATCH", "DELETE"}
INTERNAL_HOST = "ngensprite.internal"


def allowed_hosts(s: Settings) -> set[str]:
    names = {"localhost", "127.0.0.1", "::1", "[::1]", INTERNAL_HOST, s.host}
    if not s.is_loopback and s.host in ("0.0.0.0", "::"):
        # binding all interfaces requires the operator to list the public names explicitly
        names.discard(s.host)
    names |= set(s.allowed_hosts)
    return {n.lower() for n in names}


def _host_only(h: str) -> str:
    h = h.strip().lower()
    if h.startswith("["):
        return h[: h.index("]") + 1] if "]" in h else h
    return h.rsplit(":", 1)[0] if h.count(":") == 1 else h


def token_ok(supplied: str | None, token: str) -> bool:
    return bool(supplied) and hmac.compare_digest(supplied.encode(), token.encode())  # type: ignore[union-attr]


class SecurityMiddleware(BaseHTTPMiddleware):
    def __init__(self, app: ASGIApp, settings: Settings, token: str) -> None:
        super().__init__(app)
        self.s = settings
        self.token = token
        self.hosts = allowed_hosts(settings)

    def _origin_ok(self, request: Request) -> bool:
        origin = request.headers.get("origin")
        if not origin:
            return True  # non-browser clients; browsers always send Origin on unsafe requests
        if origin in self.s.allowed_origins:
            return True
        o = urlsplit(origin)
        host = request.headers.get("host", "")
        return (o.netloc.lower() == host.lower()) and _host_only(o.netloc) in self.hosts

    async def dispatch(self, request: Request, call_next: Callable[[Request], Awaitable[Response]]) -> Response:
        host = _host_only(request.headers.get("host", ""))
        if host not in self.hosts:
            return JSONResponse({"error": {"code": "invalid_host", "message": "Host header not allowed"}},
                                status_code=421)
        path = request.url.path
        guarded = path.startswith("/api/") or path.startswith("/mcp")
        if guarded and path not in PUBLIC_PATHS:
            bearer = request.headers.get("authorization", "")
            via_bearer = bearer.lower().startswith("bearer ") and token_ok(bearer[7:].strip(), self.token)
            via_cookie = token_ok(request.cookies.get(COOKIE), self.token)
            if not (via_bearer or via_cookie):
                return JSONResponse({"error": {"code": "unauthorized", "message": "missing or invalid token"}},
                                    status_code=401, headers={"WWW-Authenticate": "Bearer"})
            if via_cookie and not via_bearer and (request.method in UNSAFE or "origin" in request.headers) \
                    and not self._origin_ok(request):
                return JSONResponse({"error": {"code": "invalid_origin", "message": "cross-origin request refused"}},
                                    status_code=403)
        elif request.method in UNSAFE and not self._origin_ok(request):
            return JSONResponse({"error": {"code": "invalid_origin", "message": "cross-origin request refused"}},
                                status_code=403)
        response = await call_next(request)
        h = response.headers
        h.setdefault("X-Content-Type-Options", "nosniff")
        h.setdefault("Referrer-Policy", "no-referrer")
        h.setdefault("X-Frame-Options", "DENY")
        h.setdefault("Cross-Origin-Opener-Policy", "same-origin")
        if not path.startswith("/api/") and not path.startswith("/mcp"):
            # cross-origin isolation enables multithreaded WASM for in-browser inference
            h.setdefault("Cross-Origin-Embedder-Policy", "require-corp")
            h.setdefault("Cross-Origin-Resource-Policy", "same-origin")
            h.setdefault("Content-Security-Policy",
                         "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; "
                         "script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' https://huggingface.co "
                         "https://*.hf.co https://cdn-lfs.huggingface.co; worker-src 'self' blob:; "
                         "frame-ancestors 'none'; base-uri 'none'; form-action 'self'")
        if self.s.tls_certfile:
            h.setdefault("Strict-Transport-Security", "max-age=31536000")
        return response


class BodyLimitMiddleware:
    """Reject request bodies larger than the configured limit (pure ASGI, streams are counted)."""

    def __init__(self, app: ASGIApp, limit: int) -> None:
        self.app = app
        self.limit = limit

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        for k, v in scope.get("headers", []):
            if k == b"content-length" and v.isdigit() and int(v) > self.limit:
                resp = JSONResponse({"error": {"code": "payload_too_large", "message": "request body too large"}},
                                    status_code=413)
                await resp(scope, receive, send)
                return
        seen = 0

        async def limited() -> dict:  # type: ignore[type-arg]
            nonlocal seen
            msg = await receive()
            if msg["type"] == "http.request":
                seen += len(msg.get("body", b""))
                if seen > self.limit:
                    raise ValueError("request body too large")
            return msg

        await self.app(scope, limited, send)

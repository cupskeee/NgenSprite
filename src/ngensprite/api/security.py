"""HTTP security boundary: host/origin validation, authentication, body limits, headers.

* Host header must name the engine (DNS-rebinding protection).
* State-changing requests and cookie-authenticated requests must be same-origin (CSRF).
* Every API/MCP request needs the bearer token or the HttpOnly SameSite=Strict session cookie.
"""

from __future__ import annotations

import hmac
from urllib.parse import urlsplit

from starlette.requests import Request
from starlette.responses import JSONResponse, Response
from starlette.types import ASGIApp, Message, Receive, Scope, Send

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


class SecurityMiddleware:
    """Pure ASGI middleware (no BaseHTTPMiddleware): streaming responses such as MCP Streamable HTTP
    and SSE pass through untouched; only the response-start message gets security headers."""

    def __init__(self, app: ASGIApp, settings: Settings, token: str) -> None:
        self.app = app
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

    def _reject(self, request: Request) -> Response | None:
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
        return None

    def _headers(self, path: str) -> list[tuple[bytes, bytes]]:
        h = [(b"x-content-type-options", b"nosniff"), (b"referrer-policy", b"no-referrer"),
             (b"x-frame-options", b"DENY"), (b"cross-origin-opener-policy", b"same-origin")]
        if not path.startswith("/api/") and not path.startswith("/mcp"):
            # cross-origin isolation enables multithreaded WASM for in-browser inference
            h += [(b"cross-origin-embedder-policy", b"require-corp"),
                  (b"cross-origin-resource-policy", b"same-origin"),
                  (b"content-security-policy", CSP.encode())]
        if self.s.tls_certfile:
            h.append((b"strict-transport-security", b"max-age=31536000"))
        return h

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        request = Request(scope)
        rejection = self._reject(request)
        if rejection is not None:
            await rejection(scope, receive, send)
            return
        extra = self._headers(scope.get("path", ""))

        async def send_with_headers(message: Message) -> None:
            if message["type"] == "http.response.start":
                existing = {k.lower() for k, _ in message.get("headers", [])}
                message["headers"] = list(message.get("headers", [])) + [(k, v) for k, v in extra if k not in existing]
            await send(message)

        await self.app(scope, receive, send_with_headers)


CSP = ("default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; "
       "script-src 'self' 'wasm-unsafe-eval'; connect-src 'self' https://huggingface.co "
       "https://*.hf.co https://cdn-lfs.huggingface.co; worker-src 'self' blob:; "
       "frame-ancestors 'none'; base-uri 'none'; form-action 'self'")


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

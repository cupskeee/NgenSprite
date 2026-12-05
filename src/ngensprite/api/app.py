"""FastAPI application: REST + SSE API, MCP (Streamable HTTP) and the locally served studio."""

from __future__ import annotations

import asyncio
import contextlib
import json
import logging
from collections.abc import AsyncIterator
from importlib import resources
from pathlib import Path
from typing import Any

import httpx
from fastapi import APIRouter, Depends, FastAPI, File, Query, Request, UploadFile
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from starlette.staticfiles import StaticFiles

from .. import __version__
from ..config import Settings
from ..pixel.io import ImageDecodeError, decode_b64, load_rgba, preview_png
from ..schemas import (
    AssetMeta,
    AssetSave,
    AssetUpdate,
    BenchmarkRequest,
    ConvertRequest,
    GenerateRequest,
    InstallRequest,
    JobAccepted,
    ProjectCreate,
)
from ..service import EngineService, ServiceError
from ..storage import StorageError, new_id, now
from ..storage.exports import FORMATS, export_asset
from .security import COOKIE, INTERNAL_HOST, BodyLimitMiddleware, SecurityMiddleware, token_ok

log = logging.getLogger("ngensprite.api")


def _err(code: str, message: str, status: int) -> JSONResponse:
    return JSONResponse({"error": {"code": code, "message": message}}, status_code=status)


def find_webui() -> Path | None:
    """Built studio bundle: packaged copy first, then the repo's web/dist (development)."""
    with contextlib.suppress(Exception):
        p = Path(str(resources.files("ngensprite") / "webui"))
        if (p / "index.html").exists():
            return p
    repo = Path(__file__).resolve().parents[3] / "web" / "dist"
    return repo if (repo / "index.html").exists() else None


def create_app(settings: Settings | None = None, service: EngineService | None = None,
               loopback_url: str | None = None) -> FastAPI:
    """``loopback_url``: when the app is served on a real socket, MCP-over-HTTP tool calls reach the
    REST API through it (the same path as the stdio proxy) instead of nesting an in-process ASGI
    request inside the MCP request."""
    settings = settings or Settings()
    token = settings.resolve_token()
    svc = service or EngineService(settings)

    from ..mcp import build_mcp

    def internal_client() -> httpx.AsyncClient:
        headers = {"Authorization": f"Bearer {token}"}
        if loopback_url:
            # loopback only; a self-signed local certificate is acceptable for the engine calling itself
            return httpx.AsyncClient(base_url=loopback_url, headers=headers, timeout=120,
                                     verify=not loopback_url.startswith("https://"))
        return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=f"http://{INTERNAL_HOST}",
                                 headers=headers, timeout=120)

    mcp_server = build_mcp(internal_client)
    mcp_http = mcp_server.streamable_http_app(streamable_http_path="/", stateless_http=False, json_response=False)

    @contextlib.asynccontextmanager
    async def lifespan(_: FastAPI) -> AsyncIterator[None]:
        await svc.start()
        async with mcp_server.session_manager.run():
            try:
                yield
            finally:
                await svc.stop()

    app = FastAPI(title="NgenSprite Engine API", version=__version__, lifespan=lifespan,
                  docs_url="/api/docs", redoc_url=None, openapi_url="/api/openapi.json")
    app.state.service = svc
    app.state.settings = settings
    app.add_middleware(SecurityMiddleware, settings=settings, token=token)
    app.add_middleware(BodyLimitMiddleware, limit=settings.max_upload_bytes * 2 + 1024 * 1024)

    @app.exception_handler(ServiceError)
    async def _svc_err(_: Request, e: ServiceError) -> JSONResponse:
        return _err(e.code, e.message, e.status)

    @app.exception_handler(StorageError)
    async def _sto_err(_: Request, e: StorageError) -> JSONResponse:
        return _err(e.code, e.message, 404 if e.code == "not_found" else 400)

    @app.exception_handler(RequestValidationError)
    async def _val_err(_: Request, e: RequestValidationError) -> JSONResponse:
        errs = [{"loc": list(x.get("loc", [])), "msg": x.get("msg")} for x in e.errors()]
        return JSONResponse({"error": {"code": "validation_error", "message": "invalid request", "details": errs}},
                            status_code=422)

    api = APIRouter(prefix="/api/v1")

    def get_service() -> EngineService:
        return svc

    # ------------------------------------------------------------------ meta / auth
    @api.get("/health")
    async def health() -> dict[str, Any]:
        return {"status": "ok", "version": __version__, "runtime": "native"}

    @api.post("/auth/session")
    async def auth_session(request: Request) -> Response:
        body = await request.json()
        if not token_ok(str(body.get("token", "")), token):
            return _err("unauthorized", "invalid token", 401)
        resp = JSONResponse({"ok": True})
        resp.set_cookie(COOKIE, token, httponly=True, samesite="strict", secure=bool(settings.tls_certfile),
                        max_age=30 * 86400, path="/")
        return resp

    @api.post("/auth/logout")
    async def logout() -> Response:
        resp = JSONResponse({"ok": True})
        resp.delete_cookie(COOKIE, path="/")
        return resp

    @api.get("/capabilities")
    async def capabilities(s: EngineService = Depends(get_service)) -> dict[str, Any]:
        return await s.capabilities()

    @api.get("/hardware")
    async def hardware(refresh: bool = False, s: EngineService = Depends(get_service)) -> dict[str, Any]:
        return await asyncio.to_thread(s.hardware.report, refresh)

    @api.get("/profiles")
    async def profiles(s: EngineService = Depends(get_service)) -> list[dict[str, Any]]:
        return (await s.capabilities())["profiles"]

    @api.get("/preferences")
    async def get_prefs(s: EngineService = Depends(get_service)) -> dict[str, Any]:
        return s.prefs.data

    @api.put("/preferences")
    async def put_prefs(body: dict[str, Any], s: EngineService = Depends(get_service)) -> dict[str, Any]:
        if "profile" in body and body["profile"] not in (None, "low", "medium", "high", "extra-high", "max"):
            raise ServiceError("invalid_preference", "unknown profile")
        return s.prefs.update(body)

    # ------------------------------------------------------------------ engines
    @api.get("/engines")
    async def engines(s: EngineService = Depends(get_service)) -> list[dict[str, Any]]:
        return (await s.capabilities())["engines"]

    @api.get("/engines/{engine_id}")
    async def engine(engine_id: str, s: EngineService = Depends(get_service)) -> dict[str, Any]:
        for e in (await s.capabilities())["engines"]:
            if e["id"] == engine_id:
                e["benchmarks"] = [q.model_dump(mode="json") for q in s.quals.for_engine(engine_id)]
                return e
        raise ServiceError("not_found", "unknown engine", 404)

    @api.post("/engines/{engine_id}/install", status_code=202)
    async def install(engine_id: str, body: InstallRequest | None = None,
                      s: EngineService = Depends(get_service)) -> JobAccepted:
        b = body or InstallRequest(engine_id=engine_id)
        return await s.submit_install(engine_id, b.variant, b.benchmark)

    @api.post("/engines/{engine_id}/benchmark", status_code=202)
    async def benchmark(engine_id: str, body: BenchmarkRequest | None = None,
                        s: EngineService = Depends(get_service)) -> JobAccepted:
        b = body or BenchmarkRequest(engine_id=engine_id)
        return await s.submit_benchmark(engine_id, b.variant, b.quick)

    @api.post("/engines/{engine_id}/verify")
    async def verify(engine_id: str, deep: bool = False, s: EngineService = Depends(get_service)) -> dict[str, Any]:
        m = s._manifest(engine_id)
        problems = await asyncio.to_thread(s.packages.verify, m, deep)
        return {"engine_id": engine_id, "ok": not problems, "problems": problems, "deep": deep}

    @api.delete("/engines/{engine_id}")
    async def remove(engine_id: str, s: EngineService = Depends(get_service)) -> dict[str, Any]:
        m = s._manifest(engine_id)
        for w in s.workers.values():
            if w.loaded == engine_id:
                await asyncio.to_thread(w.unload)
        freed = await asyncio.to_thread(s.packages.remove, m)
        s.quals.remove_engine(engine_id)
        return {"engine_id": engine_id, "removed": True, "freed_bytes": freed}

    # ------------------------------------------------------------------ jobs
    @api.post("/generate", status_code=202)
    async def generate(req: GenerateRequest, s: EngineService = Depends(get_service)) -> JobAccepted:
        return await s.submit_generate(req)

    @api.post("/convert", status_code=202)
    async def convert(req: ConvertRequest, s: EngineService = Depends(get_service)) -> JobAccepted:
        return await s.submit_convert(req)

    @api.get("/jobs")
    async def jobs(status: str | None = None, limit: int = Query(50, ge=1, le=500), offset: int = Query(0, ge=0),
                   s: EngineService = Depends(get_service)) -> list[dict[str, Any]]:
        return [j.model_dump(mode="json") for j in s.jobs.list(status, limit, offset)]

    @api.get("/jobs/{job_id}")
    async def job(job_id: str, s: EngineService = Depends(get_service)) -> dict[str, Any]:
        j = s.jobs.get(job_id)
        if j is None:
            raise ServiceError("not_found", "job not found", 404)
        return j.model_dump(mode="json")

    @api.post("/jobs/{job_id}/cancel")
    async def cancel(job_id: str, s: EngineService = Depends(get_service)) -> dict[str, Any]:
        return s.cancel(job_id).model_dump(mode="json")

    @api.get("/events")
    async def events(request: Request, job_id: str | None = None,
                     s: EngineService = Depends(get_service)) -> StreamingResponse:
        q = s.subscribe()

        async def stream() -> AsyncIterator[bytes]:
            try:
                yield b": connected\n\n"
                if job_id:
                    j = s.jobs.get(job_id)
                    if j:
                        yield f"event: job\ndata: {j.model_dump_json(exclude={'request'})}\n\n".encode()
                while not await request.is_disconnected():
                    try:
                        evt = await asyncio.wait_for(q.get(), timeout=15)
                    except TimeoutError:
                        yield b": keepalive\n\n"
                        continue
                    if job_id and evt["job"]["id"] != job_id:
                        continue
                    yield f"event: {evt['type']}\ndata: {json.dumps(evt['job'], default=str)}\n\n".encode()
            finally:
                s.unsubscribe(q)

        return StreamingResponse(stream(), media_type="text/event-stream",
                                 headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"})

    # ------------------------------------------------------------------ projects & assets
    @api.get("/projects")
    async def projects(s: EngineService = Depends(get_service)) -> list[dict[str, Any]]:
        usage = await asyncio.to_thread(s.workspace.project_usage)
        return [{**p, "size_bytes": usage.get(p["name"], 0)} for p in s.workspace.projects()]

    @api.post("/projects", status_code=201)
    async def create_project(body: ProjectCreate, s: EngineService = Depends(get_service)) -> dict[str, Any]:
        s.workspace.ensure_project(body.name)
        return {"name": body.name}

    @api.get("/projects/{name}/export")
    async def export_project(name: str, s: EngineService = Depends(get_service)) -> Response:
        data = await asyncio.to_thread(s.workspace.export_project, name)
        return Response(data, media_type="application/zip",
                        headers={"Content-Disposition": f'attachment; filename="{name}.zip"'})

    @api.post("/projects/import")
    async def import_project(file: UploadFile = File(...), name: str | None = None,
                             s: EngineService = Depends(get_service)) -> dict[str, Any]:
        data = await file.read(settings.max_upload_bytes * 10 + 1)
        if len(data) > settings.max_upload_bytes * 10:
            raise ServiceError("payload_too_large", "archive too large", 413)
        return await asyncio.to_thread(s.workspace.import_project, data, name)

    @api.get("/assets")
    async def assets(project: str | None = None, q: str | None = None, asset_type: str | None = None,
                     source: str | None = None, limit: int = Query(50, ge=1, le=500), offset: int = Query(0, ge=0),
                     s: EngineService = Depends(get_service)) -> dict[str, Any]:
        items, total = s.workspace.find(project, q, asset_type, source, limit, offset)
        return {"total": total, "items": [m.model_dump(mode="json") for m in items]}

    @api.get("/assets/{asset_id}")
    async def asset(asset_id: str, s: EngineService = Depends(get_service)) -> dict[str, Any]:
        return s.workspace.get_meta(asset_id).model_dump(mode="json")

    @api.get("/assets/{asset_id}/image")
    async def asset_image(asset_id: str, scale: str = "1", s: EngineService = Depends(get_service)) -> Response:
        if scale == "1":
            data = s.workspace.read_png(asset_id)
        else:
            img = s.workspace.read_image(asset_id)
            if scale == "auto":
                data = preview_png(img, 256)
            else:
                if not scale.isdigit() or not 1 <= int(scale) <= 32:
                    raise ServiceError("invalid_scale", "scale must be 1..32 or auto")
                from ..pixel.io import encode_png
                from ..storage.exports import scaled

                data = encode_png(scaled(img, int(scale)))
        return Response(data, media_type="image/png", headers={"Cache-Control": "private, max-age=60"})

    @api.get("/assets/{asset_id}/export")
    async def asset_export(asset_id: str, format: str = "png", scale: int = Query(1, ge=1, le=32),
                           s: EngineService = Depends(get_service)) -> Response:
        if format not in FORMATS:
            raise ServiceError("invalid_format", f"format must be one of {', '.join(FORMATS)}")
        meta = s.workspace.get_meta(asset_id)
        img = s.workspace.read_image(asset_id)
        data, media, fname = await asyncio.to_thread(export_asset, img, meta, format, scale)
        return Response(data, media_type=media, headers={"Content-Disposition": f'attachment; filename="{fname}"'})

    @api.post("/assets", status_code=201)
    async def save_asset(body: AssetSave, s: EngineService = Depends(get_service)) -> dict[str, Any]:
        try:
            img = load_rgba(decode_b64(body.data, settings.max_upload_bytes))
        except ImageDecodeError as e:
            raise ServiceError("invalid_image", str(e)) from e
        if max(img.shape[:2]) > 4096:
            raise ServiceError("limit", "image too large")
        if body.overwrite and body.parent_id:
            prev = s.workspace.get_meta(body.parent_id)
            prev.updated_at = now()
            prev.name = body.name or prev.name
            prev.frames, prev.frame_width, prev.frame_height = body.frames, body.frame_width, body.frame_height
            prev.validation = None
            prev.source = "edited"
            meta = s.workspace.save_asset(img, prev, overwrite=True)
        else:
            parent = s.workspace.get_meta(body.parent_id) if body.parent_id else None
            meta = AssetMeta(id=new_id(), name=body.name or (parent.name + " (edit)" if parent else "untitled"),
                             project=body.project, file="", width=img.shape[1], height=img.shape[0],
                             asset_type=body.asset_type or (parent.asset_type if parent else None),
                             source="edited" if parent else "imported", created_at=now(),
                             parent_id=body.parent_id, frames=body.frames, frame_width=body.frame_width,
                             frame_height=body.frame_height, tags=body.tags,
                             prompt=parent.prompt if parent else None, palette=parent.palette if parent else [])
            meta = s.workspace.save_asset(img, meta)
        return meta.model_dump(mode="json")

    @api.patch("/assets/{asset_id}")
    async def update_asset(asset_id: str, body: AssetUpdate, s: EngineService = Depends(get_service)) -> dict[str, Any]:
        return s.workspace.update_meta(asset_id, name=body.name, tags=body.tags).model_dump(mode="json")

    @api.delete("/assets/{asset_id}")
    async def delete_asset(asset_id: str, s: EngineService = Depends(get_service)) -> dict[str, Any]:
        s.workspace.delete_asset(asset_id)
        return {"deleted": asset_id}

    # ------------------------------------------------------------------ storage
    @api.get("/storage")
    async def storage(s: EngineService = Depends(get_service)) -> dict[str, Any]:
        usage = await asyncio.to_thread(s.workspace.project_usage)
        return {"workspace": str(s.workspace.root), "projects": usage,
                "models": await asyncio.to_thread(s.packages.usage),
                "installed": [{"engine_id": i.engine_id, "version": i.version, "size": i.size}
                              for i in s.packages.installed()]}

    @api.post("/storage/index/rebuild")
    async def rebuild(s: EngineService = Depends(get_service)) -> dict[str, Any]:
        return {"indexed": await asyncio.to_thread(s.workspace.rebuild_index)}

    @api.post("/storage/backup")
    async def backup(s: EngineService = Depends(get_service)) -> dict[str, Any]:
        out = await asyncio.to_thread(s.workspace.backup, settings.data_dir.expanduser() / "backups")
        return {"backup": out.name, "size": out.stat().st_size}

    @api.post("/storage/models/gc")
    async def gc(s: EngineService = Depends(get_service)) -> dict[str, Any]:
        freed = await asyncio.to_thread(s.packages.gc)
        freed += await asyncio.to_thread(s.packages.clear_partial)
        return {"freed_bytes": freed}

    app.include_router(api)
    app.mount("/mcp", mcp_http)

    webui = find_webui()
    if webui:
        app.mount("/assets-ui", StaticFiles(directory=webui / "assets-ui", check_dir=False), name="assets-ui")

        @app.get("/{path:path}", include_in_schema=False)
        async def spa(path: str) -> Response:
            if path.startswith(("api/", "mcp")):
                return _err("not_found", "not found", 404)
            f = (webui / path).resolve()
            if path and f.is_file() and webui in f.parents:
                return FileResponse(f)
            return FileResponse(webui / "index.html", headers={"Cache-Control": "no-store"})
    else:
        @app.get("/", include_in_schema=False)
        async def no_ui() -> Response:
            return Response("<h1>NgenSprite engine</h1><p>The studio bundle is not built. Run "
                            "<code>scripts/build.sh</code>. API docs: <a href='/api/docs'>/api/docs</a></p>",
                            media_type="text/html")

    return app

"""MCP adapter.

One tool implementation, two transports:

* Streamable HTTP, mounted at ``/mcp`` inside the engine (in-process ASGI client to the REST API).
* stdio (``ngensprite mcp``), a thin proxy that forwards every call to the running engine over HTTP,
  so MCP clients share the engine's scheduler, loaded models and storage instead of loading their own.

Tools never expose filesystem paths, shell execution, package installation or deletion.
"""

from __future__ import annotations

import asyncio
import base64
import json
from collections.abc import Callable
from typing import Annotated, Any, Literal

import httpx
from mcp.server.mcpserver import Image, MCPServer
from mcp.server.mcpserver.exceptions import ToolError
from pydantic import Field

from .. import __version__

INSTRUCTIONS = """NgenSprite generates and processes pixel art locally.
Workflow: call get_capabilities once, then generate (or convert_image). Both return a job_id
immediately; poll get_job until status is succeeded/failed (or pass wait_seconds to block briefly).
Finished jobs return asset ids, validation results and image previews. Use find_assets to browse
the workspace. Assets are also readable as resources: ngensprite://assets/{asset_id}."""

AssetTypeLit = Literal["sprite", "character", "object", "item", "icon", "tile", "tileset", "environment", "animation"]
ModeLit = Literal["auto", "fast", "quality", "precision", "consistency", "custom"]


class EngineClient:
    """Async REST client for the engine API (shared by both transports)."""

    def __init__(self, factory: Callable[[], httpx.AsyncClient]) -> None:
        self._factory = factory
        self._client: httpx.AsyncClient | None = None

    @property
    def c(self) -> httpx.AsyncClient:
        if self._client is None:
            self._client = self._factory()
        return self._client

    async def req(self, method: str, path: str, **kw: Any) -> Any:
        r = await self.c.request(method, f"/api/v1{path}", **kw)
        ctype = r.headers.get("content-type", "")
        if r.status_code >= 400:
            try:
                err = r.json().get("error", {})
            except ValueError:
                err = {"code": str(r.status_code), "message": r.text[:300]}
            raise ToolError(f"{err.get('code')}: {err.get('message')}")
        if ctype.startswith("application/json"):
            return r.json()
        return r.content




def _preview(png: bytes) -> Image:
    return Image(data=png, format="png")


def build_mcp(factory: Callable[[], httpx.AsyncClient], name: str = "ngensprite") -> MCPServer:
    api = EngineClient(factory)
    server: MCPServer = MCPServer(name=name, instructions=INSTRUCTIONS, version=__version__)

    async def job_payload(job: dict[str, Any], include_previews: bool, max_previews: int = 4) -> list[Any]:
        out: list[Any] = []
        summary: dict[str, Any] = {k: job.get(k) for k in ("id", "kind", "status", "progress", "stage", "engine",
                                                            "device", "error", "fallbacks", "created_at",
                                                            "finished_at")}
        res = job.get("result") or {}
        summary["warnings"] = res.get("warnings", [])
        summary["data"] = {k: v for k, v in (res.get("data") or {}).items() if k != "cases"}
        assets = []
        for aid in res.get("asset_ids", []):
            meta = await api.req("GET", f"/assets/{aid}")
            v = meta.get("validation") or {}
            assets.append({"asset_id": aid, "name": meta["name"], "project": meta["project"],
                           "width": meta["width"], "height": meta["height"], "seed": meta.get("seed"),
                           "frames": meta.get("frames", 1), "palette": meta.get("palette", [])[:64],
                           "compliant": v.get("compliant"), "validation_warnings": v.get("warnings", []),
                           "resource_uri": f"ngensprite://assets/{aid}",
                           "download_path": f"/api/v1/assets/{aid}/image"})
        summary["assets"] = assets
        out.append(json.dumps(summary, indent=1, default=str))
        if include_previews:
            for a in assets[:max_previews]:
                png = await api.req("GET", f"/assets/{a['asset_id']}/image", params={"scale": "auto"})
                out.append(_preview(png))
        return out

    async def wait_for(job_id: str, seconds: float) -> dict[str, Any]:
        loop = asyncio.get_running_loop()
        deadline = loop.time() + max(0.0, min(seconds, 600.0))
        while True:
            job = await api.req("GET", f"/jobs/{job_id}")
            if job["status"] in ("succeeded", "failed", "cancelled") or loop.time() >= deadline:
                return job
            await asyncio.sleep(0.5)

    @server.tool(description="Retrieve qualified engines, installed models, hardware profiles, limits and "
                             "supported features (asset types, modes, palettes).")
    async def get_capabilities() -> dict[str, Any]:
        cap = await api.req("GET", "/capabilities")
        return {
            "version": cap["version"], "deployment": cap["deployment"],
            "engines": [{
                "id": e["id"], "name": e["name"], "role": e["role"], "installed": e["installed"],
                "status": e["status"], "qualification": (e["qualification"] or {}).get("status", "untested"),
                "seconds_per_image": (e["qualification"] or {}).get("seconds_per_image"),
                "asset_types": e["asset_types"], "resolutions": e["resolutions"],
                "features": {k: v for k, v in e["features"].items() if v},
            } for e in cap["engines"] if e["status"] == "active"],
            "profiles": [{"profile": p["profile"], "state": p["state"], "default": p["default"]}
                         for p in cap["profiles"]],
            "limits": cap["limits"], "asset_types": cap["asset_types"], "modes": cap["modes"],
            "palette_presets": sorted(cap["palettes"]),
        }

    @server.tool(structured_output=False, description="Submit a pixel-art generation job (text-to-pixel-art, sprites, items, icons, "
                             "tiles, tilesets, environments, animations, or reference-based editing via "
                             "reference_asset_ids). Returns a job_id immediately; set wait_seconds to block "
                             "until done and receive previews.")
    async def generate(
        prompt: Annotated[str, Field(description="What to draw (long prompts are cut to the engine's token limit, with a note)")] = "",
        asset_type: AssetTypeLit = "sprite",
        width: Annotated[int, Field(ge=4, le=512)] = 32,
        height: Annotated[int, Field(ge=4, le=512)] = 32,
        max_colors: Annotated[int | None, Field(ge=2, le=256)] = None,
        palette: Annotated[list[str] | None, Field(description="Explicit #RRGGBB palette")] = None,
        palette_preset: Annotated[str | None, Field(description="e.g. pico-8, gameboy, endesga-32")] = None,
        transparent_background: bool = True,
        seed: Annotated[int | None, Field(ge=0, le=2**32 - 1)] = None,
        variants: Annotated[int, Field(ge=1, le=16)] = 1,
        mode: ModeLit = "auto",
        engine: Annotated[str | None, Field(description="Optional engine override (see get_capabilities)")] = None,
        style: str | None = None,
        frames: Annotated[int, Field(ge=1, le=32)] = 1,
        reference_asset_ids: Annotated[list[str] | None, Field(max_length=4)] = None,
        reference_strength: Annotated[float, Field(ge=0, le=1)] = 0.6,
        steps: Annotated[int | None, Field(ge=1, le=150)] = None,
        guidance: Annotated[float | None, Field(ge=0, le=30)] = None,
        negative_prompt: str | None = None,
        outline: bool = False,
        dither: Literal["none", "ordered", "floyd-steinberg"] = "none",
        seamless: bool = False,
        project: str = "default",
        idempotency_key: Annotated[str | None, Field(max_length=128)] = None,
        allow_unverified: bool = False,
        wait_seconds: Annotated[float, Field(ge=0, le=600)] = 0,
    ) -> list[Any]:
        body: dict[str, Any] = {
            "prompt": prompt, "asset_type": asset_type, "width": width, "height": height, "max_colors": max_colors,
            "palette": palette, "palette_preset": palette_preset, "transparent_background": transparent_background,
            "seed": seed, "variants": variants, "mode": mode, "engine": engine, "style": style, "frames": frames,
            "reference_images": [{"asset_id": a} for a in (reference_asset_ids or [])],
            "reference_strength": reference_strength,
            "engine_options": {k: v for k, v in {"steps": steps, "guidance": guidance,
                                                 "negative_prompt": negative_prompt}.items() if v is not None},
            "processing": {"outline": outline, "dither": dither, "seamless": seamless},
            "project": project, "idempotency_key": idempotency_key, "allow_unverified": allow_unverified,
        }
        acc = await api.req("POST", "/generate", json=body)
        if wait_seconds > 0:
            job = await wait_for(acc["job_id"], wait_seconds)
            return await job_payload(job, include_previews=True)
        return [json.dumps({**acc, "hint": "poll get_job with this job_id"})]

    @server.tool(structured_output=False, description="Convert, process, repair or validate an image as pixel art: grid detection, "
                             "pixel-aware downsampling, palette quantisation/mapping, background removal, "
                             "outline, dithering, seamless tiling. Provide asset_id or image_base64.")
    async def convert_image(
        asset_id: str | None = None,
        image_base64: Annotated[str | None, Field(description="PNG/JPEG/WebP bytes, base64 or data: URI")] = None,
        width: Annotated[int | None, Field(ge=4, le=512)] = None,
        height: Annotated[int | None, Field(ge=4, le=512)] = None,
        max_colors: Annotated[int | None, Field(ge=2, le=256)] = 16,
        palette: list[str] | None = None,
        palette_preset: str | None = None,
        transparent_background: bool = False,
        remove_background: bool | None = None,
        outline: bool = False,
        dither: Literal["none", "ordered", "floyd-steinberg"] = "none",
        seamless: bool = False,
        validate_only: bool = False,
        project: str = "default",
        idempotency_key: str | None = None,
        wait_seconds: Annotated[float, Field(ge=0, le=600)] = 30,
    ) -> list[Any]:
        if (asset_id is None) == (image_base64 is None):
            raise ToolError("provide exactly one of asset_id or image_base64")
        body = {
            "image": {"asset_id": asset_id} if asset_id else {"data": image_base64},
            "width": width, "height": height, "max_colors": max_colors, "palette": palette,
            "palette_preset": palette_preset, "transparent_background": transparent_background,
            "processing": {"remove_background": remove_background, "outline": outline, "dither": dither,
                           "seamless": seamless},
            "validate_only": validate_only, "project": project, "idempotency_key": idempotency_key,
        }
        acc = await api.req("POST", "/convert", json=body)
        if wait_seconds > 0:
            job = await wait_for(acc["job_id"], wait_seconds)
            if validate_only and job["status"] == "succeeded":
                return [json.dumps(job["result"]["data"]["validation"], indent=1)]
            return await job_payload(job, include_previews=True)
        return [json.dumps(acc)]

    @server.tool(structured_output=False, description="Get a job's status, progress, errors, fallbacks and results (asset ids, "
                             "validation, previews).")
    async def get_job(job_id: str, include_previews: bool = True,
                      wait_seconds: Annotated[float, Field(ge=0, le=600)] = 0) -> list[Any]:
        job = await wait_for(job_id, wait_seconds) if wait_seconds else await api.req("GET", f"/jobs/{job_id}")
        return await job_payload(job, include_previews=include_previews and job["status"] == "succeeded")

    @server.tool(description="Cancel a queued or running job.")
    async def cancel_job(job_id: str) -> dict[str, Any]:
        job = await api.req("POST", f"/jobs/{job_id}/cancel")
        return {"job_id": job["id"], "status": job["status"], "stage": job.get("stage")}

    @server.tool(structured_output=False, description="Search workspace assets by text (name, prompt, tags), project and asset type. "
                             "Returns metadata, resource URIs and optional previews.")
    async def find_assets(
        query: str | None = None, project: str | None = None, asset_type: AssetTypeLit | None = None,
        limit: Annotated[int, Field(ge=1, le=100)] = 20, offset: Annotated[int, Field(ge=0)] = 0,
        include_previews: bool = False,
    ) -> list[Any]:
        params = {k: v for k, v in {"q": query, "project": project, "asset_type": asset_type, "limit": limit,
                                    "offset": offset}.items() if v is not None}
        res = await api.req("GET", "/assets", params=params)
        items = [{"asset_id": a["id"], "name": a["name"], "project": a["project"], "asset_type": a.get("asset_type"),
                  "width": a["width"], "height": a["height"], "prompt": a.get("prompt"), "seed": a.get("seed"),
                  "engine": (a.get("engine") or {}).get("engine_id"), "created_at": a["created_at"],
                  "compliant": (a.get("validation") or {}).get("compliant"),
                  "resource_uri": f"ngensprite://assets/{a['id']}"} for a in res["items"]]
        out: list[Any] = [json.dumps({"total": res["total"], "items": items}, indent=1, default=str)]
        if include_previews:
            for a in items[:8]:
                out.append(_preview(await api.req("GET", f"/assets/{a['asset_id']}/image", params={"scale": "auto"})))
        return out

    @server.resource("ngensprite://assets/{asset_id}", mime_type="image/png",
                     description="Native-resolution PNG of a workspace asset")
    async def asset_png(asset_id: str) -> bytes:
        return await api.req("GET", f"/assets/{asset_id}/image")

    @server.resource("ngensprite://assets/{asset_id}/metadata", mime_type="application/json",
                     description="Asset metadata sidecar (generation parameters, validation, palette)")
    async def asset_meta(asset_id: str) -> str:
        return json.dumps(await api.req("GET", f"/assets/{asset_id}"), indent=1)

    return server


def encode_image_file(path: str) -> str:
    with open(path, "rb") as fh:
        return base64.b64encode(fh.read()).decode()

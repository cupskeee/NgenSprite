"""``ngensprite`` command-line interface (headless operation, automation and MCP stdio)."""

from __future__ import annotations

import base64
import json
import os
import sys
import time
import webbrowser
from pathlib import Path
from typing import Annotated, Any

import typer

from . import __version__
from .config import Settings

app = typer.Typer(add_completion=False, no_args_is_help=True,
                  help="NgenSprite: local-first pixel art generation engine, studio, API and MCP server.")
engines_app = typer.Typer(no_args_is_help=True, help="Engine packages: list, install, benchmark, verify, remove.")
jobs_app = typer.Typer(no_args_is_help=True, help="Inspect and cancel jobs.")
assets_app = typer.Typer(no_args_is_help=True, help="Search and export workspace assets.")
project_app = typer.Typer(no_args_is_help=True, help="Project export/import and workspace maintenance.")
app.add_typer(engines_app, name="engines")
app.add_typer(jobs_app, name="jobs")
app.add_typer(assets_app, name="assets")
app.add_typer(project_app, name="project")

UrlOpt = Annotated[str | None, typer.Option("--url", help="Engine URL (default: discover running engine)")]


def _settings(**over: Any) -> Settings:
    return Settings(**{k: v for k, v in over.items() if v is not None})


def _out(obj: Any) -> None:
    typer.echo(json.dumps(obj, indent=2, default=str))


def _client(url: str | None = None, embedded: bool = True):  # type: ignore[no-untyped-def]
    from .client import connect

    return connect(_settings(), url, embedded)


def _size(s: str) -> tuple[int, int]:
    try:
        w, _, h = s.lower().partition("x")
        return int(w), int(h or w)
    except ValueError as e:
        raise typer.BadParameter("size must look like 32x32") from e


# ====================================================================== serve
@app.command()
def serve(
    host: Annotated[str, typer.Option(help="Bind address (loopback by default)")] = "127.0.0.1",
    port: Annotated[int, typer.Option()] = 7860,
    open_browser: Annotated[bool, typer.Option("--open/--no-open", help="Open the studio in a browser")] = False,
    allow_remote: Annotated[bool, typer.Option(help="Permit binding a non-loopback interface")] = False,
    tls_cert: Annotated[Path | None, typer.Option()] = None,
    tls_key: Annotated[Path | None, typer.Option()] = None,
    insecure_no_tls: Annotated[bool, typer.Option(help="Remote access without TLS (behind a TLS proxy)")] = False,
    allowed_host: Annotated[list[str] | None, typer.Option(help="Extra accepted Host names (repeatable)")] = None,
    workspace: Annotated[Path | None, typer.Option(help="Project storage directory")] = None,
    models: Annotated[Path | None, typer.Option(help="Model cache directory")] = None,
    self_hosted: Annotated[bool, typer.Option(help="Mark this deployment as self-hosted")] = False,
    offline: Annotated[bool, typer.Option(help="Disable all downloads")] = False,
    device: Annotated[str | None, typer.Option(help="Force a device (cuda, cuda:1, mps, xpu, cpu)")] = None,
) -> None:
    """Start the engine service and locally served studio."""
    import uvicorn

    from .api.app import create_app
    from .client import clear_discovery, write_discovery

    env = Settings()
    s = _settings(
        host=host if host != "127.0.0.1" else env.host, port=port if port != 7860 else env.port,
        allow_remote=allow_remote or env.allow_remote, tls_certfile=tls_cert or env.tls_certfile,
        tls_keyfile=tls_key or env.tls_keyfile, insecure_no_tls=insecure_no_tls or env.insecure_no_tls,
        allowed_hosts=(allowed_host or []) + env.allowed_hosts, workspace_dir=workspace or env.workspace_dir,
        model_cache_dir=models or env.model_cache_dir, deployment="self-hosted" if self_hosted else env.deployment,
        offline=offline or env.offline, device=device or env.device,
    )
    try:
        s.check_bind_policy()
    except ValueError as e:
        typer.echo(f"error: {e}", err=True)
        raise typer.Exit(2) from e
    token = s.resolve_token()
    scheme = "https" if s.tls_certfile else "http"
    shown_host = "127.0.0.1" if s.host in ("0.0.0.0", "::") else s.host
    url = f"{scheme}://{shown_host}:{s.port}"
    # address the engine can reach itself on (wildcard binds listen on loopback too)
    self_host = "127.0.0.1" if s.host in ("0.0.0.0", "localhost") else ("[::1]" if s.host in ("::", "::1") else s.host)
    loopback = f"{scheme}://{self_host}:{s.port}"
    application = create_app(s, loopback_url=loopback)
    write_discovery(s, url)
    typer.echo(f"NgenSprite {__version__} engine")
    if sys.stdout.isatty():
        typer.echo(f"  Studio:    {url}/#token={token}")
    else:
        # output goes to a file or pipe (logs get shared): never write the token there
        typer.echo(f"  Studio:    {url}/   (sign in with the output of `ngensprite token`)")
    typer.echo(f"  API:       {url}/api/v1   (docs: {url}/api/docs)")
    typer.echo(f"  MCP HTTP:  {url}/mcp/   (Authorization: Bearer <token>; `ngensprite token`)")
    typer.echo(f"  Workspace: {s.workspace}")
    typer.echo(f"  Models:    {s.models}")
    if open_browser:
        webbrowser.open(f"{url}/#token={token}")
    import logging

    for noisy in ("httpx", "httpcore", "httpx2", "httpcore2"):  # per-request download logs
        logging.getLogger(noisy).setLevel(logging.WARNING)
    try:
        uvicorn.run(application, host=s.host, port=s.port, log_level="info",
                    ssl_certfile=str(s.tls_certfile) if s.tls_certfile else None,
                    ssl_keyfile=str(s.tls_keyfile) if s.tls_keyfile else None, proxy_headers=False,
                    server_header=False)
    finally:
        clear_discovery(s)


@app.command()
def token(rotate: Annotated[bool, typer.Option(help="Generate a new token (restart the engine)")] = False) -> None:
    """Print the API token used by the studio, REST clients and MCP."""
    s = Settings()
    if rotate:
        (s.state_dir / "token").unlink(missing_ok=True)
        s.token = None
    typer.echo(s.resolve_token())


@app.command()
def status(url: UrlOpt = None) -> None:
    """Show whether an engine is running and its workers."""
    from .client import running_url

    live = running_url(Settings(), url)
    if not live:
        typer.echo("no running engine")
        raise typer.Exit(1)
    with _client(url, embedded=False) as c:
        cap = c.get("/api/v1/capabilities").json()
        _out({"url": live, "version": cap["version"], "workers": cap["workers"],
              "installed": [e["id"] for e in cap["engines"] if e["installed"]]})


# ====================================================================== hardware
@app.command()
def hardware(refresh: bool = False, as_json: Annotated[bool, typer.Option("--json")] = False) -> None:
    """Detect hardware, acceleration backends and profile recommendations."""
    from .hardware import HardwareService

    s = Settings()
    s.ensure_dirs()
    rep = HardwareService(s.state_dir, {"models": s.models, "workspace": s.workspace}).report(refresh)
    if as_json:
        _out(rep)
        return
    t = rep["torch"]
    typer.echo(f"OS: {rep['os']['system']} {rep['os']['release']} ({rep['os']['machine']})")
    typer.echo(f"CPU: {rep['cpu']['brand']} — {rep['cpu']['physical_cores']} cores")
    typer.echo(f"RAM: {rep['memory']['total_bytes'] / 1e9:.1f} GB ({rep['memory']['available_bytes'] / 1e9:.1f} GB free)")
    if not t.get("installed"):
        typer.echo("PyTorch: not installed (procedural engine only; install the 'ml' extra for AI engines)")
    else:
        typer.echo(f"PyTorch {t['version']}")
        for d in t["devices"]:
            mem = (d.get("memory_total_bytes") or 0) / 1e9
            b = d.get("bench", {})
            typer.echo(f"  {d['id']:7s} {d['name']} — {mem:.1f} GB{' unified' if d.get('unified_memory') else ''}, "
                       f"{'/'.join(d['precisions'])}, "
                       + (f"{b.get('gflops')} GFLOP/s" if b.get("ok") else f"FAILED: {b.get('error')}"))
    for k, v in rep["storage"].items():
        typer.echo(f"Storage[{k}]: {v['free_bytes'] / 1e9:.1f} GB free at {v['path']}")


# ====================================================================== engines
@engines_app.command("list")
def engines_list(url: UrlOpt = None, as_json: Annotated[bool, typer.Option("--json")] = False) -> None:
    """List engines with install, compatibility and qualification status."""
    with _client(url) as c:
        cap = c.get("/api/v1/capabilities").json()
    if as_json:
        _out({"engines": cap["engines"], "profiles": cap["profiles"]})
        return
    for e in cap["engines"]:
        q = (e.get("qualification") or {})
        comp = e["compatibility"]
        typer.echo(f"{e['id']:22s} {e['status']:9s} {('-' if e['status'] == 'deferred' else 'installed' if e['installed'] else 'available'):9s} "
                   f"{q.get('status', 'untested'):9s} {e['download_size'] / 1e9:6.2f} GB  "
                   f"{'compatible' if comp['compatible'] else 'incompatible: ' + '; '.join(comp['reasons'])}")
    typer.echo("\nProfiles: " + ", ".join(f"{p['profile']}={p['state']}{'*' if p['default'] else ''}"
                                         for p in cap["profiles"]))


def _follow(c: Any, job_id: str) -> dict[str, Any]:
    from .client import wait_job

    last = [""]

    def show(j: dict[str, Any]) -> None:
        line = f"[{j['status']}] {j['progress'] * 100:5.1f}% {j.get('stage', '')}"
        if line != last[0]:
            typer.echo(line, err=True)
            last[0] = line

    return wait_job(c, job_id, on_progress=show)


@engines_app.command("install")
def engines_install(engine_id: str, url: UrlOpt = None, benchmark: bool = True, yes: Annotated[
        bool, typer.Option("--yes", "-y", help="Skip the size/license confirmation")] = False) -> None:
    """Download, verify, install and (by default) benchmark an engine package."""
    from .client import check

    with _client(url) as c:
        e = check(c.get(f"/api/v1/engines/{engine_id}"))
        typer.echo(f"{e['name']} {e['version']}: {e['download_size'] / 1e9:.2f} GB")
        for lic in e["licenses"]:
            typer.echo(f"  license: {lic['component']}: {lic['license']}"
                       f"{'' if lic['open_source'] else ' (not OSI open source)'}")
        if not e["compatibility"]["compatible"]:
            typer.echo("  warning: " + "; ".join(e["compatibility"]["reasons"]))
        if not yes and not typer.confirm("Download and install?"):
            raise typer.Exit(1)
        acc = check(c.post(f"/api/v1/engines/{engine_id}/install", json={"engine_id": engine_id,
                                                                         "benchmark": benchmark}))
        job = _follow(c, acc["job_id"])
        if job["status"] != "succeeded":
            _out(job.get("error"))
            raise typer.Exit(1)
        bj = (job["result"]["data"] or {}).get("benchmark_job_id")
        if bj:
            typer.echo("benchmarking...")
            _out(_follow(c, bj).get("result", {}).get("data"))


@engines_app.command("benchmark")
def engines_benchmark(engine_id: str, url: UrlOpt = None, full: bool = False) -> None:
    """Run the qualification benchmark and record Verified/Slow/Failed."""
    from .client import check

    with _client(url) as c:
        acc = check(c.post(f"/api/v1/engines/{engine_id}/benchmark", json={"engine_id": engine_id, "quick": not full}))
        job = _follow(c, acc["job_id"])
        _out(job.get("result", {}).get("data") if job["status"] == "succeeded" else job.get("error"))


@engines_app.command("verify")
def engines_verify(engine_id: str, deep: bool = False, url: UrlOpt = None) -> None:
    """Check installed files (``--deep`` re-hashes every file)."""
    from .client import check

    with _client(url) as c:
        _out(check(c.post(f"/api/v1/engines/{engine_id}/verify", params={"deep": deep})))


@engines_app.command("remove")
def engines_remove(engine_id: str, url: UrlOpt = None, yes: Annotated[bool, typer.Option("--yes", "-y")] = False) -> None:
    """Remove an installed engine package and free unreferenced files."""
    from .client import check

    if not yes and not typer.confirm(f"Remove {engine_id}?"):
        raise typer.Exit(1)
    with _client(url) as c:
        _out(check(c.delete(f"/api/v1/engines/{engine_id}")))


# ====================================================================== generation
def _save_results(c: Any, job: dict[str, Any], out: Path | None, scale: int) -> None:
    from .client import check

    res = job.get("result") or {}
    for w in res.get("warnings", []):
        typer.echo(f"warning: {w}", err=True)
    for f in job.get("fallbacks", []):
        typer.echo(f"note: {f}", err=True)
    for aid in res.get("asset_ids", []):
        meta = check(c.get(f"/api/v1/assets/{aid}"))
        v = meta.get("validation") or {}
        line = f"{aid}  {meta['width']}x{meta['height']}  seed={meta.get('seed')}  " \
               f"{'compliant' if v.get('compliant') else 'NOT COMPLIANT'}"
        if out:
            out.mkdir(parents=True, exist_ok=True)
            data = check(c.get(f"/api/v1/assets/{aid}/image", params={"scale": str(scale)}))
            p = out / f"{aid}.png"
            p.write_bytes(data)
            line += f"  -> {p}"
        typer.echo(line)


@app.command()
def generate(
    prompt: str,
    asset_type: Annotated[str, typer.Option("--type", "-t")] = "sprite",
    size: Annotated[str, typer.Option("--size", "-s")] = "32x32",
    colors: Annotated[int | None, typer.Option("--colors", "-c", help="Maximum colours")] = None,
    palette: Annotated[str | None, typer.Option(help="Preset name or comma-separated #hex colours")] = None,
    opaque: Annotated[bool, typer.Option(help="Keep the background (no transparency)")] = False,
    seed: int | None = None,
    variants: Annotated[int, typer.Option("--variants", "-n")] = 1,
    mode: str = "auto",
    engine: str | None = None,
    style: str | None = None,
    frames: int = 1,
    reference: Annotated[list[Path] | None, typer.Option(help="Reference image(s)")] = None,
    steps: int | None = None,
    guidance: float | None = None,
    outline: bool = False,
    seamless: bool = False,
    dither: str = "none",
    pixel_size: Annotated[int, typer.Option(help="Each art pixel becomes NxN output pixels (size must divide)")] = 1,
    project: str = "default",
    allow_unverified: bool = False,
    out: Annotated[Path | None, typer.Option("--out", "-o", help="Write PNGs to this directory")] = None,
    scale: Annotated[int, typer.Option(help="Upscale factor for written PNGs (nearest neighbour)")] = 1,
    url: UrlOpt = None,
    no_wait: bool = False,
) -> None:
    """Generate pixel art (shares the running engine's models and queue)."""
    from .client import check

    w, h = _size(size)
    pal, preset = None, None
    if palette:
        if "," in palette or palette.startswith("#"):
            pal = [p.strip() for p in palette.split(",") if p.strip()]
        else:
            preset = palette
    body: dict[str, Any] = {
        "prompt": prompt, "asset_type": asset_type, "width": w, "height": h, "max_colors": colors, "palette": pal,
        "palette_preset": preset, "transparent_background": not opaque, "seed": seed, "variants": variants,
        "mode": mode, "engine": engine, "style": style, "frames": frames, "project": project,
        "allow_unverified": allow_unverified,
        "reference_images": [{"data": base64.b64encode(p.read_bytes()).decode()} for p in (reference or [])],
        "engine_options": {k: v for k, v in {"steps": steps, "guidance": guidance}.items() if v is not None},
        "processing": {"outline": outline, "seamless": seamless, "dither": dither, "pixel_scale": pixel_size},
    }
    with _client(url) as c:
        acc = check(c.post("/api/v1/generate", json=body))
        if no_wait:
            _out(acc)
            return
        job = _follow(c, acc["job_id"])
        if job["status"] != "succeeded":
            _out({"status": job["status"], "error": job.get("error"), "fallbacks": job.get("fallbacks")})
            raise typer.Exit(1)
        typer.echo(f"engine: {job['engine']} on {job['device']}", err=True)
        _save_results(c, job, out, scale)


@app.command()
def convert(
    image: Path,
    size: Annotated[str | None, typer.Option("--size", "-s", help="Target size; omit to auto-detect the grid")] = None,
    colors: Annotated[int | None, typer.Option("--colors", "-c")] = 16,
    palette: str | None = None,
    transparent: bool = False,
    remove_background: bool | None = None,
    outline: bool = False,
    seamless: bool = False,
    dither: str = "none",
    validate_only: bool = False,
    project: str = "default",
    out: Annotated[Path | None, typer.Option("--out", "-o")] = None,
    url: UrlOpt = None,
) -> None:
    """Convert/repair an image into clean pixel art, or validate it (``--validate-only``)."""
    from .client import check

    w = h = None
    if size:
        w, h = _size(size)
    pal, preset = None, None
    if palette:
        pal = [p.strip() for p in palette.split(",")] if "," in palette or palette.startswith("#") else None
        preset = None if pal else palette
    body = {"image": {"data": base64.b64encode(image.read_bytes()).decode()}, "width": w, "height": h,
            "max_colors": colors, "palette": pal, "palette_preset": preset, "transparent_background": transparent,
            "processing": {"remove_background": remove_background, "outline": outline, "seamless": seamless,
                           "dither": dither}, "validate_only": validate_only, "project": project}
    with _client(url) as c:
        acc = check(c.post("/api/v1/convert", json=body))
        job = _follow(c, acc["job_id"])
        if job["status"] != "succeeded":
            _out(job.get("error"))
            raise typer.Exit(1)
        if validate_only:
            _out(job["result"]["data"]["validation"])
            return
        _save_results(c, job, out, 1)


# ====================================================================== jobs / assets / projects
@jobs_app.command("list")
def jobs_list(status: str | None = None, limit: int = 20, url: UrlOpt = None) -> None:
    from .client import check

    with _client(url, embedded=False) as c:
        for j in check(c.get("/api/v1/jobs", params={k: v for k, v in {"status": status, "limit": limit}.items() if v})):
            typer.echo(f"{j['id']}  {j['kind']:9s} {j['status']:9s} {j.get('engine') or '-':22s} {j['created_at']}")


@jobs_app.command("get")
def jobs_get(job_id: str, url: UrlOpt = None) -> None:
    from .client import check

    with _client(url, embedded=False) as c:
        _out(check(c.get(f"/api/v1/jobs/{job_id}")))


@jobs_app.command("cancel")
def jobs_cancel(job_id: str, url: UrlOpt = None) -> None:
    from .client import check

    with _client(url, embedded=False) as c:
        _out(check(c.post(f"/api/v1/jobs/{job_id}/cancel")))


@assets_app.command("list")
def assets_list(query: Annotated[str | None, typer.Option("--query", "-q")] = None, project: str | None = None,
                limit: int = 20, url: UrlOpt = None) -> None:
    from .client import check

    with _client(url) as c:
        res = check(c.get("/api/v1/assets", params={k: v for k, v in {"q": query, "project": project,
                                                                       "limit": limit}.items() if v}))
        typer.echo(f"{res['total']} assets")
        for a in res["items"]:
            typer.echo(f"{a['id']}  {a['project']:12s} {a['width']}x{a['height']:<4} {a['name'][:40]}")


@assets_app.command("export")
def assets_export(asset_id: str, out: Path, fmt: Annotated[str, typer.Option("--format", "-f")] = "png",
                  scale: int = 1, url: UrlOpt = None) -> None:
    """Export as png, sheet (PNG + Aseprite JSON), gif, gpl, hex or zip."""
    from .client import check

    with _client(url) as c:
        r = c.get(f"/api/v1/assets/{asset_id}/export", params={"format": fmt, "scale": scale})
        data = check(r)
        out.write_bytes(data if isinstance(data, bytes) else json.dumps(data).encode())
        typer.echo(str(out))


@project_app.command("export")
def project_export(name: str, out: Path, url: UrlOpt = None) -> None:
    from .client import check

    with _client(url) as c:
        out.write_bytes(check(c.get(f"/api/v1/projects/{name}/export")))
        typer.echo(str(out))


@project_app.command("import")
def project_import(archive: Path, name: str | None = None, url: UrlOpt = None) -> None:
    from .client import check

    with _client(url) as c:
        files = {"file": (archive.name, archive.read_bytes(), "application/zip")}
        _out(check(c.post("/api/v1/projects/import", files=files, params={"name": name} if name else None)))


@project_app.command("rebuild-index")
def rebuild_index() -> None:
    """Rebuild the SQLite index from project files."""
    from .storage import Workspace

    s = Settings()
    n = Workspace(s.workspace).rebuild_index()
    typer.echo(f"indexed {n} assets")


@project_app.command("backup")
def backup() -> None:
    from .storage import Workspace

    s = Settings()
    p = Workspace(s.workspace).backup(s.data_dir.expanduser() / "backups")
    typer.echo(str(p))


# ====================================================================== MCP
@app.command()
def mcp(
    url: UrlOpt = None,
    autostart: Annotated[bool, typer.Option(help="Start a background engine if none is running")] = True,
) -> None:
    """Run the MCP server over stdio, proxying to the shared engine service."""
    import subprocess

    import httpx

    from .client import running_url
    from .mcp import build_mcp

    s = Settings()
    live = running_url(s, url)
    if not live and autostart and not url:
        log = s.state_dir / "engine.log"
        with open(log, "ab") as fh:
            subprocess.Popen([sys.executable, "-m", "ngensprite", "serve"], stdout=fh, stderr=fh,
                             stdin=subprocess.DEVNULL, start_new_session=True)
        for _ in range(240):
            time.sleep(0.5)
            live = running_url(s)
            if live:
                break
    if not live:
        typer.echo("error: no NgenSprite engine reachable (start one with `ngensprite serve`)", err=True)
        raise typer.Exit(2)
    tok = os.environ.get("NGENSPRITE_TOKEN") or s.resolve_token()

    def factory() -> httpx.AsyncClient:
        return httpx.AsyncClient(base_url=live, headers={"Authorization": f"Bearer {tok}"}, timeout=120)

    build_mcp(factory).run("stdio")


@app.command("mcp-config")
def mcp_config(client: Annotated[str, typer.Option(help="claude-code | claude-desktop | cursor | vscode | http")]
               = "claude-desktop") -> None:
    """Print a client configuration template for this machine."""
    exe = sys.executable
    stdio = {"command": exe, "args": ["-m", "ngensprite", "mcp"]}
    s = Settings()
    if client == "claude-code":
        typer.echo(f"claude mcp add ngensprite -- {exe} -m ngensprite mcp")
    elif client in ("claude-desktop", "cursor"):
        _out({"mcpServers": {"ngensprite": stdio}})
    elif client == "vscode":
        _out({"servers": {"ngensprite": {"type": "stdio", **stdio}}})
    elif client == "http":
        _out({"mcpServers": {"ngensprite": {"type": "http", "url": f"http://127.0.0.1:{s.port}/mcp/",
                                            "headers": {"Authorization": "Bearer <output of `ngensprite token`>"}}}})
    else:
        raise typer.BadParameter("unknown client")


# ====================================================================== benchmark harness
@app.command()
def benchmark(
    engines: Annotated[list[str] | None, typer.Option("--engine", "-e")] = None,
    seeds: int = 2,
    out: Annotated[Path, typer.Option("--out", "-o")] = Path("benchmarks/results"),
    url: UrlOpt = None,
) -> None:
    """Run the standard benchmark suite and write a JSON + contact-sheet report."""
    from .bench_runner import run_suite

    with _client(url) as c:
        report = run_suite(c, engines, seeds, out)
    typer.echo(f"wrote {report}")


@app.command()
def version() -> None:
    typer.echo(__version__)


def main() -> None:
    app()


if __name__ == "__main__":
    main()

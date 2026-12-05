"""Synchronous engine client used by the CLI.

Connects to a running engine (shared models/queue) using the discovery file written by
``ngensprite serve``; when no engine is running it can start an embedded, headless engine
in-process for the duration of the command.
"""

from __future__ import annotations

import contextlib
import json
import os
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx

from .config import Settings


class EngineUnavailable(Exception):
    pass


def discovery_path(s: Settings) -> Path:
    return s.state_dir / "server.json"


def write_discovery(s: Settings, url: str) -> None:
    p = discovery_path(s)
    p.write_text(json.dumps({"url": url, "pid": os.getpid(), "started_at": time.time()}))
    with contextlib.suppress(OSError):
        p.chmod(0o600)


def clear_discovery(s: Settings) -> None:
    with contextlib.suppress(OSError):
        p = discovery_path(s)
        data = json.loads(p.read_text())
        if data.get("pid") == os.getpid():
            p.unlink()


def running_url(s: Settings, explicit: str | None = None) -> str | None:
    url = explicit or os.environ.get("NGENSPRITE_URL")
    if not url:
        p = discovery_path(s)
        if not p.exists():
            return None
        try:
            url = json.loads(p.read_text())["url"]
        except (ValueError, KeyError, OSError):
            return None
    try:
        r = httpx.get(f"{url.rstrip('/')}/api/v1/health", timeout=2.0, verify=_verify(url))
        if r.status_code == 200:
            return url.rstrip("/")
    except httpx.HTTPError:
        return None
    return None


def _verify(url: str) -> bool:
    # self-signed local certificates are common for TLS-enabled self-hosting on a LAN
    return os.environ.get("NGENSPRITE_TLS_VERIFY", "1") != "0" or not url.startswith("https://")


@contextlib.contextmanager
def connect(s: Settings, url: str | None = None, embedded: bool = True) -> Iterator[httpx.Client]:
    token = os.environ.get("NGENSPRITE_TOKEN") or s.resolve_token()
    live = running_url(s, url)
    if live:
        with httpx.Client(base_url=live, headers={"Authorization": f"Bearer {token}"}, timeout=120,
                          verify=_verify(live)) as c:
            yield c
        return
    if url:
        raise EngineUnavailable(f"no engine reachable at {url}")
    if not embedded:
        raise EngineUnavailable("no running engine found; start one with `ngensprite serve`")
    from fastapi.testclient import TestClient

    from .api.app import create_app

    app = create_app(s)
    with TestClient(app, base_url="http://127.0.0.1", headers={"Authorization": f"Bearer {token}"}) as c:
        c.embedded = True  # type: ignore[attr-defined]
        yield c  # type: ignore[misc]


def check(r: httpx.Response) -> Any:
    if r.status_code >= 400:
        try:
            e = r.json().get("error", {})
            msg = f"{e.get('code')}: {e.get('message')}"
            if e.get("details"):
                msg += " " + json.dumps(e["details"])
        except ValueError:
            msg = r.text[:300]
        raise RuntimeError(msg)
    if r.headers.get("content-type", "").startswith("application/json"):
        return r.json()
    return r.content


def wait_job(c: httpx.Client, job_id: str, timeout: float = 3600, on_progress: Any = None) -> dict[str, Any]:
    deadline = time.monotonic() + timeout
    while True:
        job = check(c.get(f"/api/v1/jobs/{job_id}"))
        if on_progress:
            on_progress(job)
        if job["status"] in ("succeeded", "failed", "cancelled"):
            return job
        if time.monotonic() > deadline:
            raise TimeoutError(f"job {job_id} still {job['status']}")
        time.sleep(0.4)

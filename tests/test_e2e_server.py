"""End-to-end: real `ngensprite serve` process, CLI client sharing it, MCP over stdio and HTTP."""

import json
import os
import socket
import subprocess
import sys
import time

import anyio
import httpx
import pytest


def free_port() -> int:
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


@pytest.fixture(scope="module")
def server(tmp_path_factory):
    tmp = tmp_path_factory.mktemp("e2e")
    port = free_port()
    env = {**os.environ, "NGENSPRITE_DATA_DIR": str(tmp / "data"), "NGENSPRITE_MODEL_CACHE_DIR": str(tmp / "models"),
           "NGENSPRITE_PORT": str(port)}
    env.pop("NGENSPRITE_URL", None)
    proc = subprocess.Popen([sys.executable, "-m", "ngensprite", "serve"], env=env, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True)
    url = f"http://127.0.0.1:{port}"
    for _ in range(120):
        try:
            if httpx.get(f"{url}/api/v1/health", timeout=1).status_code == 200:
                break
        except httpx.HTTPError:
            time.sleep(0.25)
    else:
        proc.kill()
        raise RuntimeError(proc.stdout.read())
    token = subprocess.run([sys.executable, "-m", "ngensprite", "token"], env=env, capture_output=True, text=True,
                           check=True).stdout.strip()
    yield {"url": url, "env": env, "token": token, "tmp": tmp}
    proc.terminate()
    proc.wait(10)


def cli(server, *args):
    return subprocess.run([sys.executable, "-m", "ngensprite", *args], env=server["env"], capture_output=True,
                          text=True, timeout=300)


def test_cli_uses_running_engine(server):
    out = server["tmp"] / "out"
    r = cli(server, "generate", "green slime monster", "-t", "sprite", "-s", "24x24", "-n", "2", "--seed", "3",
            "-o", str(out))
    assert r.returncode == 0, r.stderr
    assert len(list(out.glob("*.png"))) == 2
    # the job is visible on the shared engine (proves the CLI did not start its own)
    jobs = httpx.get(f"{server['url']}/api/v1/jobs", headers={"Authorization": f"Bearer {server['token']}"}).json()
    assert any(j["request"].get("prompt") == "green slime monster" for j in jobs)
    r = cli(server, "status")
    assert r.returncode == 0 and server["url"] in r.stdout


def test_cli_convert_validate(server, tmp_path):
    import numpy as np
    from PIL import Image

    rng = np.random.default_rng(0)
    pal = np.array([[200, 30, 30, 255], [30, 200, 30, 255], [30, 30, 200, 255], [240, 240, 240, 255]], np.uint8)
    img = pal[rng.integers(0, 4, (16, 16))]  # 16x16 native sprite with many pixel edges
    p = tmp_path / "in.png"
    Image.fromarray(np.repeat(np.repeat(img, 8, 0), 8, 1)).save(p)
    r = cli(server, "convert", str(p), "--validate-only")
    assert r.returncode == 0, r.stderr
    assert json.loads(r.stdout)["compliant"] is False
    r = cli(server, "convert", str(p), "--transparent", "-o", str(tmp_path / "o"))
    assert r.returncode == 0, r.stderr
    out = next((tmp_path / "o").glob("*.png"))
    assert Image.open(out).size == (16, 16)


async def _exercise(client):
    async with client as c:
        r = await c.call_tool("get_capabilities", {})
        assert not r.is_error
        r = await c.call_tool("generate", {"prompt": "blue gem", "asset_type": "icon", "width": 16,
                                           "height": 16, "wait_seconds": 30, "idempotency_key": "e2e-1"})
        assert any(x.type == "image" for x in r.content)
        summary = json.loads(r.content[0].text)
        aid = summary["assets"][0]["asset_id"]
        res = await c.read_resource(f"ngensprite://assets/{aid}")
        assert res.contents


def test_mcp_http_requires_auth(server):
    assert httpx.post(f"{server['url']}/mcp/", json={}, timeout=60).status_code == 401


def test_mcp_stdio(server):
    from mcp import Client, StdioServerParameters

    params = StdioServerParameters(command=sys.executable, args=["-m", "ngensprite", "mcp", "--url", server["url"]],
                                   env=server["env"])
    # generous timeout: cold subprocess start-up is slow on Windows CI runners
    anyio.run(_exercise, Client(params, read_timeout_seconds=180))


@pytest.mark.xfail(sys.platform == "win32", strict=False,
                   reason="known issue: Streamable HTTP tool call hangs on Windows CI and wedges the engine "
                          "(docs/MCP.md); stdio works. Kept last in this module for that reason.")
def test_mcp_streamable_http(server):
    import httpx2
    from mcp import Client
    from mcp.client.streamable_http import streamable_http_client

    hc = httpx2.AsyncClient(headers={"Authorization": f"Bearer {server['token']}"}, timeout=120)
    anyio.run(_exercise, Client(streamable_http_client(f"{server['url']}/mcp/", http_client=hc), read_timeout_seconds=120))

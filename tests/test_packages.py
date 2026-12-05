"""Package manager: verified, resumable, segmented downloads with rollback (mock HTTP transport)."""

import hashlib
import shutil
from collections import namedtuple

import httpx
import pytest

import ngensprite.packages as pk
from ngensprite.packages import PackageError, PackageManager
from ngensprite.registry import EngineManifest


def manifest(files: dict[str, bytes], version: str = "1.0.0") -> EngineManifest:
    return EngineManifest.model_validate({
        "id": "test-engine", "name": "Test", "version": version, "adapter": "procedural", "role": "t",
        "qualification": "benchmark", "status": "active",
        "files": [{"source": "hf", "repo": "org/repo", "revision": "abc", "path": k, "dest": f"pkg/{k}",
                   "size": len(v), "sha256": hashlib.sha256(v).hexdigest()} for k, v in files.items()],
        "download_size": sum(len(v) for v in files.values()),
    })


class Server:
    """Mock HF server supporting Range; can corrupt or drop responses on demand."""

    def __init__(self, files: dict[str, bytes]) -> None:
        self.files = files
        self.requests: list[str] = []
        self.fail_after: dict[str, int] = {}  # path -> bytes before connection drop (once)
        self.corrupt_once: set[str] = set()

    def handler(self, req: httpx.Request) -> httpx.Response:
        path = req.url.path.split("/resolve/abc/")[1]
        self.requests.append(f"{path} {req.headers.get('range', '')}")
        data = self.files[path]
        if path in self.corrupt_once:
            self.corrupt_once.discard(path)
            data = b"X" * len(data)
        rng = req.headers.get("range")
        status, start = 200, 0
        end = len(data) - 1
        if rng:
            a, _, b = rng.removeprefix("bytes=").partition("-")
            start, end = int(a), int(b) if b else len(data) - 1
            status = 206
        body = data[start : end + 1]
        if path in self.fail_after:
            n = self.fail_after.pop(path)

            def gen():
                yield body[:n]
                raise httpx.ReadError("connection reset")

            return httpx.Response(status, stream=_Stream(gen()))
        return httpx.Response(status, content=body)


class _Stream(httpx.SyncByteStream):
    def __init__(self, it):
        self.it = it

    def __iter__(self):
        yield from self.it


FILES = {"a.bin": b"alpha" * 1000, "b.json": b'{"x": 1}', "big.bin": bytes(range(256)) * 4000}


def pm(tmp_path, server, segments=1):
    return PackageManager(tmp_path / "models", transport=httpx.MockTransport(server.handler), segments=segments)


def test_install_verifies_and_links(tmp_path):
    s = Server(FILES)
    m = manifest(FILES)
    mgr = pm(tmp_path, s)
    st = mgr.install(m)
    assert mgr.is_installed(m)
    assert (st.path / "pkg/a.bin").read_bytes() == FILES["a.bin"]
    assert mgr.verify(m, deep=True) == []


def test_interrupted_download_resumes_with_range(tmp_path):
    s = Server(FILES)
    s.fail_after["big.bin"] = 300_000
    m = manifest(FILES)
    mgr = pm(tmp_path, s)
    with pytest.raises(PackageError) as e:
        mgr.install(m)
    assert e.value.code == "download_interrupted" and e.value.retryable
    mgr.install(m)
    assert any(r.startswith("big.bin bytes=300000-") for r in s.requests)
    assert mgr.verify(m, deep=True) == []


def test_segmented_download_and_resume(tmp_path, monkeypatch):
    monkeypatch.setattr(pk, "SEGMENT_THRESHOLD", 1000)
    s = Server(FILES)
    s.fail_after["big.bin"] = 50_000  # one segment drops
    m = manifest(FILES)
    mgr = pm(tmp_path, s, segments=4)
    with pytest.raises(PackageError) as e:
        mgr.install(m)
    assert e.value.code == "download_interrupted"  # not misreported as a cancellation
    mgr.install(m)
    assert mgr.verify(m, deep=True) == []
    assert sum(1 for r in s.requests if r.startswith("big.bin")) >= 5


def test_corrupt_file_rejected_and_redownloaded(tmp_path):
    s = Server(FILES)
    s.corrupt_once.add("a.bin")
    m = manifest(FILES)
    mgr = pm(tmp_path, s)
    mgr.install(m)
    assert mgr.verify(m, deep=True) == []
    assert sum(1 for r in s.requests if r.startswith("a.bin")) == 2


def test_persistent_corruption_fails(tmp_path):
    s = Server(FILES)
    m = manifest(FILES)
    bad = m.model_copy(deep=True)
    bad.files[0].sha256 = "0" * 64
    mgr = pm(tmp_path, s)
    with pytest.raises(PackageError) as e:
        mgr.install(bad)
    assert e.value.code == "corrupt_package"
    assert not mgr.is_installed(bad)


def test_insufficient_storage_blocks_install(tmp_path, monkeypatch):
    s = Server(FILES)
    mgr = pm(tmp_path, s)
    usage = namedtuple("u", "total used free")
    monkeypatch.setattr(shutil, "disk_usage", lambda p: usage(10**9, 10**9, 1000))
    with pytest.raises(PackageError) as e:
        mgr.install(manifest(FILES))
    assert e.value.code == "insufficient_storage"
    assert s.requests == []


def test_offline_mode_refuses(tmp_path):
    mgr = PackageManager(tmp_path / "models", offline=True)
    with pytest.raises(PackageError) as e:
        mgr.install(manifest(FILES))
    assert e.value.code == "offline"


def test_reinstall_rollback_and_remove_gc(tmp_path, monkeypatch):
    s = Server(FILES)
    m = manifest(FILES)
    mgr = pm(tmp_path, s)
    mgr.install(m)
    target = mgr.install_dir(m)
    # a failure while swapping the new install in restores the previous one
    real_replace = pk.os.replace
    calls = {"n": 0}

    def flaky(src, dst):
        calls["n"] += 1
        if str(src).find(".staging") >= 0:
            raise OSError("disk error")
        return real_replace(src, dst)

    monkeypatch.setattr(pk.os, "replace", flaky)
    with pytest.raises(OSError):
        mgr._assemble(m)
    monkeypatch.setattr(pk.os, "replace", real_replace)
    assert mgr.is_installed(m) and (target / "pkg/a.bin").exists()
    freed = mgr.remove(m)
    assert not mgr.is_installed(m)
    assert freed >= sum(len(v) for v in FILES.values())


def test_manifest_rejects_escaping_dest():
    with pytest.raises(ValueError):
        EngineManifest.model_validate({
            "id": "x", "name": "x", "version": "1", "adapter": None, "role": "x", "qualification": "deferred",
            "status": "deferred", "files": [{"source": "hf", "repo": "a/b", "revision": "c", "path": "f",
                                             "dest": "../../evil", "size": 1, "sha256": "0" * 64}]})


def test_shipped_manifests_are_valid_and_pinned():
    from ngensprite.registry import Registry

    reg = Registry.load()
    for m in reg.all():
        for f in m.files:
            assert f.revision and len(f.revision) == 40, f"{m.id}: {f.path} must pin a commit"
            assert f.path.endswith((".safetensors", ".json", ".txt", ".md", ".jinja")) or "tokenizer" in f.path \
                or f.path.endswith(("merges.txt", "vocab.json")), f"{m.id}: unexpected file type {f.path}"
            assert not f.path.endswith((".bin", ".pt", ".ckpt", ".pkl", ".py")), "only data-only formats"
        assert m.download_size == sum(f.size for f in m.files)

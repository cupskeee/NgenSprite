"""Maintainer tool: pin Hugging Face files (revision, size, SHA-256) into an engine manifest.

Usage:
  uv run python scripts/build_manifest.py src/ngensprite/registry/manifests/<engine>.json

The manifest's ``sources`` section lists repos, pinned revisions and file globs. This script
resolves them into the ``files`` list with sizes and SHA-256 checksums. LFS files use the
checksum published by the Hub; small non-LFS files are downloaded and hashed locally.
Run it only when intentionally updating a pinned revision, then review the diff.
"""

from __future__ import annotations

import fnmatch
import hashlib
import json
import sys
from pathlib import Path

import httpx

HUB = "https://huggingface.co"


def tree(client: httpx.Client, repo: str, rev: str) -> list[dict]:
    r = client.get(f"{HUB}/api/models/{repo}/tree/{rev}", params={"recursive": "true"})
    r.raise_for_status()
    return [e for e in r.json() if e["type"] == "file"]


def main(path: str) -> None:
    p = Path(path)
    m = json.loads(p.read_text())
    files = []
    with httpx.Client(timeout=60, follow_redirects=True) as client:
        for src in m["sources"]:
            entries = tree(client, src["repo"], src["revision"])
            for e in entries:
                rel = e["path"]
                if not any(fnmatch.fnmatch(rel, g) for g in src["include"]):
                    continue
                if any(fnmatch.fnmatch(rel, g) for g in src.get("exclude", [])):
                    continue
                if e.get("lfs"):
                    sha, size = e["lfs"]["oid"], e["lfs"]["size"]
                else:
                    data = client.get(f"{HUB}/{src['repo']}/resolve/{src['revision']}/{rel}").content
                    sha, size = hashlib.sha256(data).hexdigest(), len(data)
                files.append({
                    "source": "hf",
                    "repo": src["repo"],
                    "revision": src["revision"],
                    "path": rel,
                    "dest": f"{src['dest']}/{rel}" if src.get("dest") else rel,
                    "size": size,
                    "sha256": sha,
                })
    m["files"] = files
    m["download_size"] = sum(f["size"] for f in files)
    p.write_text(json.dumps(m, indent=2) + "\n")
    print(f"{p.name}: {len(files)} files, {m['download_size'] / 1e9:.2f} GB")


if __name__ == "__main__":
    for a in sys.argv[1:]:
        main(a)

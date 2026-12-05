"""Workspace storage: portable project directories with PNG + JSON sidecars as the source of truth
and a rebuildable SQLite index.

Layout::

    <workspace>/<project>/project.json
    <workspace>/<project>/assets/<asset_id>.png
    <workspace>/<project>/assets/<asset_id>.json      (AssetMeta sidecar)
    <workspace>/.ngensprite/index.sqlite             (derived; safe to delete)
"""

from __future__ import annotations

import io
import json
import os
import secrets
import shutil
import sqlite3
import stat
import threading
import zipfile
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np

from .. import FORMAT_VERSION
from ..pixel.io import encode_png, load_rgba
from ..schemas import ID_RE, SAFE_NAME, AssetMeta

ALLOWED_IMPORT_EXT = {".png", ".json"}
MAX_IMPORT_FILES = 20000
MAX_IMPORT_BYTES = 2 * 1024**3


class StorageError(Exception):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def new_id() -> str:
    # time-sortable prefix + randomness, lowercase alnum (matches ID_RE)
    ts = int(datetime.now(UTC).timestamp() * 1000)
    return f"{ts:012x}{secrets.token_hex(6)}"


def now() -> datetime:
    return datetime.now(UTC)


class Workspace:
    def __init__(self, root: Path) -> None:
        self.root = root.resolve()
        self.root.mkdir(parents=True, exist_ok=True)
        self.meta_dir = self.root / ".ngensprite"
        self.meta_dir.mkdir(exist_ok=True)
        self._lock = threading.RLock()
        self._closed = False
        self._db_path = self.meta_dir / "index.sqlite"
        self._db = self._open_index()

    # ------------------------------------------------------------------ path safety
    def _safe(self, *parts: str) -> Path:
        """Join under the workspace, rejecting traversal and symlink escapes."""
        for p in parts:
            if not p or p in (".", "..") or "/" in p or "\\" in p or "\x00" in p:
                raise StorageError("invalid_path", f"invalid path component {p!r}")
        candidate = self.root.joinpath(*parts)
        # reject any symlink along the path
        cur = self.root
        for p in parts:
            cur = cur / p
            if cur.is_symlink():
                raise StorageError("symlink_rejected", "symbolic links are not allowed in the workspace")
        resolved = candidate.resolve()
        if resolved != self.root and self.root not in resolved.parents:
            raise StorageError("path_escape", "path escapes the workspace")
        return candidate

    @staticmethod
    def check_project(name: str) -> str:
        if not SAFE_NAME.match(name) or name.startswith("."):
            raise StorageError("invalid_project", "invalid project name")
        return name

    @staticmethod
    def check_id(asset_id: str) -> str:
        if not ID_RE.match(asset_id):
            raise StorageError("invalid_id", "invalid asset id")
        return asset_id

    # ------------------------------------------------------------------ index
    def _open_index(self, _retry: bool = True) -> sqlite3.Connection:
        db: sqlite3.Connection | None = None
        try:
            db = sqlite3.connect(self._db_path, check_same_thread=False)
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("""CREATE TABLE IF NOT EXISTS assets (
                id TEXT PRIMARY KEY, project TEXT NOT NULL, name TEXT, created_at TEXT, asset_type TEXT,
                source TEXT, prompt TEXT, tags TEXT, engine TEXT, width INT, height INT, compliant INT,
                meta TEXT NOT NULL)""")
            db.execute("CREATE INDEX IF NOT EXISTS ix_assets_project ON assets(project, created_at)")
            db.execute("PRAGMA integrity_check").fetchone()
            empty = db.execute("SELECT COUNT(*) FROM assets").fetchone()[0] == 0
        except sqlite3.DatabaseError:
            # corrupt index: rebuild from project files. Close first: Windows cannot delete open files.
            if db is not None:
                db.close()
            if not _retry:
                raise
            for suffix in ("", "-wal", "-shm"):
                Path(f"{self._db_path}{suffix}").unlink(missing_ok=True)
            return self._open_index(_retry=False)
        self._db = db
        if empty:
            self.rebuild_index()
        return db

    def _exec(self, sql: str, args: tuple | list = (), commit: bool = False) -> sqlite3.Cursor:
        """Run one statement under the workspace lock. close() takes the same lock, so a shutdown never
        closes the connection while another thread is using it."""
        with self._lock:
            if self._closed:
                raise StorageError("closed", "workspace is closed")
            cur = self._db.execute(sql, args)
            if commit:
                self._db.commit()
            return cur

    def _index_put(self, m: AssetMeta) -> None:
        self._exec(
            "INSERT OR REPLACE INTO assets VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (m.id, m.project, m.name, m.created_at.isoformat(), m.asset_type.value if m.asset_type else None,
             m.source, m.prompt, " ".join(m.tags), m.engine.engine_id if m.engine else None, m.width, m.height,
             int(m.validation.compliant) if m.validation else None, m.model_dump_json()),
            commit=True,
        )

    def rebuild_index(self) -> int:
        """Rebuild the SQLite index from sidecars (missing/corrupt index recovery)."""
        with self._lock:
            self._exec("DELETE FROM assets")
            n = 0
            for proj in self.projects():
                adir = self.root / proj["name"] / "assets"
                if not adir.is_dir():
                    continue
                for side in adir.glob("*.json"):
                    try:
                        m = AssetMeta.model_validate_json(side.read_text())
                    except Exception:
                        continue
                    if m.project != proj["name"]:
                        m.project = proj["name"]
                    if not (adir / m.file.split("/")[-1]).exists():
                        continue
                    self._index_put(m)
                    n += 1
            return n

    # ------------------------------------------------------------------ projects
    def projects(self) -> list[dict[str, Any]]:
        out = []
        for d in sorted(self.root.iterdir()):
            if d.name.startswith(".") or not d.is_dir() or d.is_symlink():
                continue
            pj = d / "project.json"
            meta: dict[str, Any] = {}
            if pj.exists():
                try:
                    meta = json.loads(pj.read_text())
                except ValueError:
                    meta = {}
            out.append({"name": d.name, "created_at": meta.get("created_at"),
                        "format_version": meta.get("format_version", FORMAT_VERSION)})
        return out

    def ensure_project(self, name: str) -> Path:
        self.check_project(name)
        d = self._safe(name)
        (d / "assets").mkdir(parents=True, exist_ok=True)
        pj = d / "project.json"
        if not pj.exists():
            pj.write_text(json.dumps({"format_version": FORMAT_VERSION, "name": name,
                                      "created_at": now().isoformat(), "generator": "ngensprite"}, indent=2))
        return d

    def project_usage(self) -> dict[str, int]:
        out = {}
        for p in self.projects():
            total = 0
            for root, _, files in os.walk(self.root / p["name"]):
                for f in files:
                    total += os.lstat(os.path.join(root, f)).st_size
            out[p["name"]] = total
        return out

    # ------------------------------------------------------------------ assets
    def save_asset(self, img: np.ndarray, meta: AssetMeta, overwrite: bool = False) -> AssetMeta:
        with self._lock:
            pdir = self.ensure_project(meta.project)
            self.check_id(meta.id)
            png = self._safe(meta.project, "assets", f"{meta.id}.png")
            side = self._safe(meta.project, "assets", f"{meta.id}.json")
            if png.exists() and not overwrite:
                raise StorageError("exists", "asset already exists")
            meta.file = f"assets/{meta.id}.png"
            meta.width = int(img.shape[1])
            meta.height = int(img.shape[0])
            data = encode_png(img, {"ngensprite:asset": meta.id})
            tmp = png.with_suffix(".png.tmp")
            tmp.write_bytes(data)
            os.replace(tmp, png)
            tmp2 = side.with_suffix(".json.tmp")
            tmp2.write_text(meta.model_dump_json(indent=2))
            os.replace(tmp2, side)
            del pdir
            self._index_put(meta)
            return meta

    def _locate(self, asset_id: str) -> tuple[AssetMeta, Path]:
        self.check_id(asset_id)
        row = self._exec("SELECT meta FROM assets WHERE id=?", (asset_id,)).fetchone()
        if row:
            m = AssetMeta.model_validate_json(row[0])
            png = self._safe(m.project, "assets", f"{asset_id}.png")
            if png.exists():
                return m, png
        # index miss: fall back to scanning sidecars (and repair the index)
        for proj in self.projects():
            side = self.root / proj["name"] / "assets" / f"{asset_id}.json"
            if side.exists() and not side.is_symlink():
                m = AssetMeta.model_validate_json(side.read_text())
                m.project = proj["name"]
                self._index_put(m)
                return m, self._safe(proj["name"], "assets", f"{asset_id}.png")
        raise StorageError("not_found", f"asset {asset_id} not found")

    def get_meta(self, asset_id: str) -> AssetMeta:
        return self._locate(asset_id)[0]

    def read_png(self, asset_id: str) -> bytes:
        _, p = self._locate(asset_id)
        st = os.lstat(p)
        if stat.S_ISLNK(st.st_mode):
            raise StorageError("symlink_rejected", "symbolic links are not allowed")
        return p.read_bytes()

    def read_image(self, asset_id: str) -> np.ndarray:
        return load_rgba(self.read_png(asset_id))

    def update_meta(self, asset_id: str, **changes: Any) -> AssetMeta:
        with self._lock:
            m, _ = self._locate(asset_id)
            data = m.model_dump()
            data.update({k: v for k, v in changes.items() if v is not None})
            data["updated_at"] = now()
            m2 = AssetMeta.model_validate(data)
            side = self._safe(m2.project, "assets", f"{asset_id}.json")
            side.write_text(m2.model_dump_json(indent=2))
            self._index_put(m2)
            return m2

    def delete_asset(self, asset_id: str) -> None:
        with self._lock:
            m, png = self._locate(asset_id)
            png.unlink(missing_ok=True)
            self._safe(m.project, "assets", f"{asset_id}.json").unlink(missing_ok=True)
            self._exec("DELETE FROM assets WHERE id=?", (asset_id,), commit=True)

    def find(self, project: str | None = None, query: str | None = None, asset_type: str | None = None,
             source: str | None = None, limit: int = 50, offset: int = 0) -> tuple[list[AssetMeta], int]:
        where, args = [], []
        if project:
            where.append("project=?")
            args.append(project)
        if asset_type:
            where.append("asset_type=?")
            args.append(asset_type)
        if source:
            where.append("source=?")
            args.append(source)
        if query:
            for term in query.split()[:8]:
                like = f"%{term.replace('%', '').replace('_', '')}%"
                where.append("(name LIKE ? OR prompt LIKE ? OR tags LIKE ? OR id LIKE ?)")
                args += [like, like, like, like]
        sql_where = (" WHERE " + " AND ".join(where)) if where else ""
        total = self._exec(f"SELECT COUNT(*) FROM assets{sql_where}", args).fetchone()[0]  # noqa: S608
        rows = self._exec(
            f"SELECT meta FROM assets{sql_where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?",  # noqa: S608
            [*args, max(1, min(limit, 500)), max(0, offset)],
        ).fetchall()
        return [AssetMeta.model_validate_json(r[0]) for r in rows], total

    # ------------------------------------------------------------------ export / import / backup
    def export_project(self, name: str) -> bytes:
        self.check_project(name)
        d = self._safe(name)
        if not d.is_dir():
            raise StorageError("not_found", "project not found")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            for root, _, files in os.walk(d):
                for f in files:
                    p = Path(root) / f
                    if p.is_symlink() or p.suffix not in (".png", ".json"):
                        continue
                    zf.write(p, f"{name}/{p.relative_to(d).as_posix()}")
        return buf.getvalue()

    def import_project(self, data: bytes, rename_to: str | None = None) -> dict[str, Any]:
        """Import a project zip. Validates every member (no traversal, links or unknown files) and
        re-validates images and sidecars before writing."""
        try:
            zf = zipfile.ZipFile(io.BytesIO(data))
        except zipfile.BadZipFile as e:
            raise StorageError("invalid_archive", "not a zip archive") from e
        infos = zf.infolist()
        if len(infos) > MAX_IMPORT_FILES or sum(i.file_size for i in infos) > MAX_IMPORT_BYTES:
            raise StorageError("archive_too_large", "archive exceeds import limits")
        tops = {i.filename.split("/")[0] for i in infos if i.filename}
        if len(tops) != 1:
            raise StorageError("invalid_archive", "archive must contain exactly one project directory")
        src_name = tops.pop()
        name = self.check_project(rename_to or src_name)
        target = self._safe(name)
        if target.exists() and any((target / "assets").glob("*.png")):
            raise StorageError("exists", f"project {name} already exists; import with a different name")
        imported, skipped = 0, 0
        staged: dict[str, tuple[np.ndarray, AssetMeta]] = {}
        for i in infos:
            if i.is_dir():
                continue
            mode = (i.external_attr >> 16) & 0o170000
            if mode == stat.S_IFLNK:
                raise StorageError("invalid_archive", "archives with symbolic links are rejected")
            rel = Path(i.filename)
            if rel.is_absolute() or ".." in rel.parts or "\\" in i.filename:
                raise StorageError("invalid_archive", f"unsafe path in archive: {i.filename}")
            if rel.suffix not in ALLOWED_IMPORT_EXT:
                skipped += 1
                continue
            parts = rel.parts[1:]
            if parts == ("project.json",):
                continue
            if len(parts) != 2 or parts[0] != "assets":
                skipped += 1
                continue
            stem = Path(parts[1]).stem
            if not ID_RE.match(stem):
                skipped += 1
                continue
            raw = zf.read(i)
            if rel.suffix == ".png":
                staged.setdefault(stem, (None, None))  # type: ignore[arg-type]
                staged[stem] = (load_rgba(raw), staged[stem][1])
            else:
                m = AssetMeta.model_validate_json(raw)
                staged.setdefault(stem, (None, None))  # type: ignore[arg-type]
                staged[stem] = (staged[stem][0], m)
        for aid, (img, m) in staged.items():
            if img is None:
                skipped += 1
                continue
            if m is None or m.id != aid:
                m = AssetMeta(id=aid, name=aid, project=name, file=f"assets/{aid}.png", width=img.shape[1],
                              height=img.shape[0], source="imported", created_at=now())
            m.project = name
            self.save_asset(img, m, overwrite=True)
            imported += 1
        return {"project": name, "imported": imported, "skipped": skipped}

    def backup(self, dest_dir: Path) -> Path:
        dest_dir.mkdir(parents=True, exist_ok=True)
        stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
        out = dest_dir / f"workspace-{stamp}.zip"
        with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as zf:
            for p in self.projects():
                d = self.root / p["name"]
                for root, _, files in os.walk(d):
                    for f in files:
                        fp = Path(root) / f
                        if fp.is_symlink() or fp.suffix not in (".png", ".json"):
                            continue
                        zf.write(fp, fp.relative_to(self.root).as_posix())
        return out

    def close(self) -> None:
        with self._lock:
            if not self._closed:
                self._closed = True
                self._db.close()


def copy_tree_safe(src: Path, dst: Path) -> None:
    shutil.copytree(src, dst, symlinks=False, dirs_exist_ok=True)

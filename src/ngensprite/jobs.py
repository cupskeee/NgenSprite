"""Persistent job store with idempotency keys (SQLite)."""

from __future__ import annotations

import builtins
import hashlib
import json
import sqlite3
import threading
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .schemas import Job, JobStatus

TERMINAL = {JobStatus.succeeded, JobStatus.failed, JobStatus.cancelled}


def request_hash(kind: str, payload: dict[str, Any]) -> str:
    clean = {k: v for k, v in payload.items() if k != "idempotency_key"}
    return hashlib.sha256((kind + json.dumps(clean, sort_keys=True, default=str)).encode()).hexdigest()


class JobStore:
    def __init__(self, path: Path, retention: int = 500) -> None:
        self.retention = retention
        self._lock = threading.RLock()
        self._db = sqlite3.connect(path, check_same_thread=False)
        self._db.execute("PRAGMA journal_mode=WAL")
        self._db.execute("""CREATE TABLE IF NOT EXISTS jobs (
            id TEXT PRIMARY KEY, created_at TEXT, status TEXT, idem_key TEXT, req_hash TEXT, data TEXT)""")
        self._db.execute("CREATE UNIQUE INDEX IF NOT EXISTS ix_jobs_idem ON jobs(idem_key) WHERE idem_key IS NOT NULL")
        self._db.commit()
        self._cache: dict[str, Job] = {}
        self._closed = False

    def put(self, job: Job, req_hash: str | None = None) -> None:
        with self._lock:
            self._cache[job.id] = job
            if self._closed:
                return  # service shutting down: unfinished jobs are recovered on the next start
            self._db.execute(
                "INSERT INTO jobs VALUES (?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status, "
                "data=excluded.data",
                (job.id, job.created_at.isoformat(), job.status.value, job.idempotency_key, req_hash,
                 job.model_dump_json()),
            )
            self._db.commit()

    def get(self, job_id: str) -> Job | None:
        with self._lock:
            if job_id in self._cache:
                return self._cache[job_id]
            row = self._db.execute("SELECT data FROM jobs WHERE id=?", (job_id,)).fetchone()
            return Job.model_validate_json(row[0]) if row else None

    def by_idempotency(self, key: str) -> tuple[Job, str | None] | None:
        with self._lock:
            row = self._db.execute("SELECT data, req_hash FROM jobs WHERE idem_key=?", (key,)).fetchone()
            if not row:
                return None
            job = self._cache.get(Job.model_validate_json(row[0]).id) or Job.model_validate_json(row[0])
            return job, row[1]

    def list(self, status: str | None = None, limit: int = 50, offset: int = 0) -> builtins.list[Job]:
        with self._lock:
            if status:
                rows = self._db.execute(
                    "SELECT id, data FROM jobs WHERE status=? ORDER BY created_at DESC LIMIT ? OFFSET ?",
                    (status, limit, offset)).fetchall()
            else:
                rows = self._db.execute("SELECT id, data FROM jobs ORDER BY created_at DESC LIMIT ? OFFSET ?",
                                        (limit, offset)).fetchall()
            return [self._cache.get(r[0]) or Job.model_validate_json(r[1]) for r in rows]

    def unfinished(self) -> builtins.list[Job]:
        with self._lock:
            rows = self._db.execute("SELECT data FROM jobs WHERE status IN ('queued','running') ORDER BY created_at"
                                    ).fetchall()
            return [Job.model_validate_json(r[0]) for r in rows]

    def prune(self) -> None:
        with self._lock:
            self._db.execute(
                "DELETE FROM jobs WHERE status IN ('succeeded','failed','cancelled') AND id NOT IN "
                "(SELECT id FROM jobs ORDER BY created_at DESC LIMIT ?)", (self.retention,))
            self._db.commit()
            for jid in [j for j, job in self._cache.items() if job.status in TERMINAL]:
                if len(self._cache) > self.retention:
                    self._cache.pop(jid, None)

    def close(self) -> None:
        with self._lock:
            if not self._closed:
                self._closed = True
                self._db.close()


def utcnow() -> datetime:
    return datetime.now(UTC)

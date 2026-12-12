"""Runtime configuration.

Every value can be overridden with an ``NGENSPRITE_<NAME>`` environment variable or CLI flag.
Defaults are local-first: loopback binding, per-user data directories, no telemetry.
"""

from __future__ import annotations

import os
import secrets
import stat
from functools import cached_property
from pathlib import Path
from typing import Annotated, Literal

from platformdirs import PlatformDirs
from pydantic import Field, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

_DIRS = PlatformDirs("ngensprite", appauthor=False)

DeploymentKind = Literal["local", "self-hosted"]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="NGENSPRITE_", extra="ignore")

    host: str = "127.0.0.1"
    port: int = Field(default=7860, ge=1, le=65535)
    deployment: DeploymentKind = "local"

    # Storage locations. Model cache is deliberately separate from project data.
    data_dir: Path = Path(_DIRS.user_data_dir)
    workspace_dir: Path | None = None
    model_cache_dir: Path | None = None

    # Security
    allow_remote: bool = False
    """Must be set explicitly to bind a non-loopback interface."""
    allowed_hosts: Annotated[list[str], NoDecode] = Field(default_factory=list)
    """Extra Host header values accepted in addition to the bind address and loopback names."""
    allowed_origins: Annotated[list[str], NoDecode] = Field(default_factory=list)
    tls_certfile: Path | None = None
    tls_keyfile: Path | None = None
    insecure_no_tls: bool = False
    """Allow remote binding without TLS (only for deployments behind a TLS-terminating proxy)."""
    token: str | None = None
    """API token. Generated and persisted on first run when unset."""

    # Resource limits
    max_queue: int = Field(default=64, ge=1)
    max_variants: int = Field(default=16, ge=1, le=64)
    max_dimension: int = Field(default=1024, ge=8, le=2048)
    max_upload_bytes: int = Field(default=20 * 1024 * 1024, ge=1024)
    job_retention: int = Field(default=500, ge=10)
    job_retries: int = Field(default=1, ge=0, le=5)

    # Inference
    workers: Literal["auto", "inline"] = "auto"
    """``auto`` runs inference in an isolated worker process per device; ``inline`` runs in-process (tests)."""
    device: str | None = None
    """Force an acceleration device (cuda, cuda:1, mps, xpu, cpu). Autodetected when unset."""
    hf_endpoint: str = "https://huggingface.co"
    """Configurable model download source (mirror) for manifests that use the Hugging Face resolver."""
    offline: bool = False

    @field_validator("allowed_hosts", "allowed_origins", mode="before")
    @classmethod
    def _split_csv(cls, v: object) -> object:
        if isinstance(v, str):
            return [p.strip() for p in v.split(",") if p.strip()]
        return v

    @cached_property
    def workspace(self) -> Path:
        return (self.workspace_dir or self.data_dir / "workspace").expanduser().resolve()

    @cached_property
    def models(self) -> Path:
        return (self.model_cache_dir or Path(_DIRS.user_cache_dir) / "models").expanduser().resolve()

    @property
    def state_dir(self) -> Path:
        return self.data_dir.expanduser().resolve() / "state"

    @property
    def is_loopback(self) -> bool:
        return self.host in {"127.0.0.1", "::1", "localhost"}

    def ensure_dirs(self) -> None:
        for d in (self.workspace, self.models, self.state_dir):
            d.mkdir(parents=True, exist_ok=True)

    def resolve_token(self) -> str:
        """Return the API token, creating a private token file on first use."""
        if self.token:
            return self.token
        self.ensure_dirs()
        path = self.state_dir / "token"
        if path.exists():
            tok = path.read_text().strip()
            if len(tok) >= 32:
                self.token = tok
                return tok
        tok = secrets.token_urlsafe(32)
        fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, stat.S_IRUSR | stat.S_IWUSR)
        with os.fdopen(fd, "w") as fh:
            fh.write(tok)
        self.token = tok
        return tok

    def check_bind_policy(self) -> None:
        """Refuse insecure network exposure unless the operator opted in explicitly."""
        if self.is_loopback:
            return
        if not self.allow_remote:
            raise ValueError(
                f"Refusing to bind {self.host}: remote access requires --allow-remote "
                "(NGENSPRITE_ALLOW_REMOTE=1)."
            )
        has_tls = bool(self.tls_certfile and self.tls_keyfile)
        if not has_tls and not self.insecure_no_tls:
            raise ValueError(
                "Remote access requires TLS (--tls-cert/--tls-key) or --insecure-no-tls when a "
                "TLS-terminating reverse proxy is in front of the engine."
            )

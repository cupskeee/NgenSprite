"""Engine registry: versioned manifests describing engines, files, licenses and requirements."""

from __future__ import annotations

import json
from importlib import resources
from pathlib import Path
from typing import Any, Literal

from pydantic import BaseModel, Field, field_validator

PROFILES = ["low", "medium", "high", "extra-high", "max"]


class ManifestFile(BaseModel):
    source: Literal["hf", "url"] = "hf"
    repo: str | None = None
    revision: str | None = None
    path: str | None = None
    url: str | None = None
    dest: str
    size: int = Field(ge=0)
    sha256: str

    @field_validator("sha256")
    @classmethod
    def _sha(cls, v: str) -> str:
        if len(v) != 64 or any(c not in "0123456789abcdef" for c in v):
            raise ValueError("sha256 must be 64 lowercase hex chars")
        return v

    @field_validator("dest")
    @classmethod
    def _dest(cls, v: str) -> str:
        p = Path(v)
        if p.is_absolute() or ".." in p.parts or v.startswith(("/", "\\")):
            raise ValueError("manifest dest must be a relative path inside the package")
        return v

    def resolve_url(self, hf_endpoint: str) -> str:
        if self.source == "url":
            if not self.url or not self.url.startswith("https://"):
                raise ValueError("direct manifest URLs must use https")
            return self.url
        return f"{hf_endpoint.rstrip('/')}/{self.repo}/resolve/{self.revision}/{self.path}"


class Variant(BaseModel):
    id: str
    precision: str
    backends: list[str]
    est_memory_mb: int = 0
    offload: bool = False
    #: Inference runtime: PyTorch (default) or Apple's MLX (Apple Silicon, optional 'mlx' extra).
    runtime: Literal["torch", "mlx"] = "torch"
    #: Largest working (render) size this variant may use, in pixels per side; None = the manifest's working size.
    #: Measured: larger renders on PyTorch/MPS stalled a 48 GB Mac (see DECISIONS D15).
    max_working: int | None = None


class License(BaseModel):
    component: str
    license: str
    open_source: bool
    url: str | None = None
    restrictions: str | None = None


class EngineManifest(BaseModel):
    schema_version: int = 1
    id: str
    name: str
    version: str
    adapter: str | None
    role: str
    qualification: Literal["baseline", "benchmark", "experimental", "deferred"]
    status: Literal["active", "deferred"]
    profiles: list[str] = Field(default_factory=list)
    runtime: dict[str, Any] = Field(default_factory=dict)
    platforms: dict[str, list[str]] = Field(default_factory=dict)
    asset_types: list[str] = Field(default_factory=list)
    resolutions: dict[str, Any] = Field(default_factory=dict)
    features: dict[str, Any] = Field(default_factory=dict)
    defaults: dict[str, Any] = Field(default_factory=dict)
    variants: list[Variant] = Field(default_factory=list)
    sources: list[dict[str, Any]] = Field(default_factory=list)
    files: list[ManifestFile] = Field(default_factory=list)
    download_size: int = 0
    licenses: list[License] = Field(default_factory=list)
    known_limitations: list[str] = Field(default_factory=list)

    @property
    def needs_download(self) -> bool:
        return bool(self.files)

    @property
    def requires_ml(self) -> bool:
        return "ml" in self.runtime.get("python_extras", [])

    def variant(self, vid: str | None) -> Variant | None:
        if not self.variants:
            return None
        if vid is None:
            return self.variants[0]
        return next((v for v in self.variants if v.id == vid), None)


class Registry:
    def __init__(self, manifests: list[EngineManifest]) -> None:
        self._m = {m.id: m for m in manifests}

    @classmethod
    def load(cls, extra_dir: Path | None = None) -> Registry:
        items: list[EngineManifest] = []
        pkg = resources.files("ngensprite.registry") / "manifests"
        for entry in sorted(pkg.iterdir(), key=lambda e: e.name):
            if entry.name.endswith(".json"):
                items.append(EngineManifest.model_validate(json.loads(entry.read_text())))
        if extra_dir and extra_dir.is_dir():
            # Operator-reviewed manifests (data only; adapters must already exist in the codebase).
            for p in sorted(extra_dir.glob("*.json")):
                items.append(EngineManifest.model_validate(json.loads(p.read_text())))
        return cls(items)

    def get(self, engine_id: str) -> EngineManifest:
        if engine_id not in self._m:
            raise KeyError(engine_id)
        return self._m[engine_id]

    def all(self) -> list[EngineManifest]:
        return list(self._m.values())

    def active(self) -> list[EngineManifest]:
        return [m for m in self._m.values() if m.status == "active"]

    def __contains__(self, engine_id: str) -> bool:
        return engine_id in self._m

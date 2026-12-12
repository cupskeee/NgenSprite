"""Shared, versioned request/response contracts.

These pydantic models are the single source of truth for the REST API, MCP tools, CLI and the
browser runtime (TypeScript types are generated from the exported JSON Schema, see
``scripts/gen_schema.py``).
"""

from __future__ import annotations

import re
from datetime import datetime
from enum import StrEnum
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

HEX_COLOR = re.compile(r"^#?[0-9a-fA-F]{6}$")
SAFE_NAME = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 _.-]{0,63}$")
ID_RE = re.compile(r"^[a-z0-9]{8,40}$")


class Strict(BaseModel):
    model_config = ConfigDict(extra="forbid", populate_by_name=True)


class AssetType(StrEnum):
    sprite = "sprite"
    character = "character"
    object = "object"
    item = "item"
    icon = "icon"
    tile = "tile"
    tileset = "tileset"
    environment = "environment"
    animation = "animation"


class GenerationMode(StrEnum):
    auto = "auto"
    fast = "fast"
    quality = "quality"
    precision = "precision"
    consistency = "consistency"
    custom = "custom"


class AlphaMode(StrEnum):
    binary = "binary"
    graded = "graded"


class DitherMode(StrEnum):
    none = "none"
    ordered = "ordered"
    floyd_steinberg = "floyd-steinberg"


class JobStatus(StrEnum):
    queued = "queued"
    running = "running"
    succeeded = "succeeded"
    failed = "failed"
    cancelled = "cancelled"


class JobKind(StrEnum):
    generate = "generate"
    convert = "convert"
    install = "install"
    benchmark = "benchmark"


def normalize_hex(c: str) -> str:
    if not HEX_COLOR.match(c):
        raise ValueError(f"invalid colour {c!r}; expected #RRGGBB")
    return "#" + c.lstrip("#").lower()


class ImageRef(Strict):
    """An input image: either an existing workspace asset or inline base64 PNG/JPEG/WebP data."""

    asset_id: str | None = None
    data: str | None = Field(default=None, description="Base64 data, optionally a data: URI")

    @model_validator(mode="after")
    def _one(self) -> ImageRef:
        if (self.asset_id is None) == (self.data is None):
            raise ValueError("exactly one of asset_id or data is required")
        if self.asset_id is not None and not ID_RE.match(self.asset_id):
            raise ValueError("invalid asset_id")
        return self


class ProcessingOptions(Strict):
    outline: bool = False
    outline_color: str | None = None
    dither: DitherMode = DitherMode.none
    seamless: bool = False
    remove_background: bool | None = None
    """None = decide from the asset type and transparency request."""
    alpha_mode: AlphaMode = AlphaMode.binary
    repair: bool = True
    """Run a repair pass when technical validation fails."""
    pixel_scale: int = Field(default=1, ge=1, le=16)
    """Each art pixel becomes pixel_scale x pixel_scale output pixels: the engine generates (and the pipeline
    snaps and quantizes) at width/pixel_scale x height/pixel_scale, then scales up with nearest neighbour."""

    @field_validator("outline_color")
    @classmethod
    def _c(cls, v: str | None) -> str | None:
        return normalize_hex(v) if v else v


class EngineOptions(Strict):
    """Engine-specific controls. Each engine advertises which of these it supports."""

    steps: int | None = Field(default=None, ge=1, le=150)
    guidance: float | None = Field(default=None, ge=0.0, le=30.0)
    negative_prompt: str | None = Field(default=None, max_length=1000)
    precision: Literal["auto", "fp32", "fp16", "bf16"] | None = None
    lora_scale: float | None = Field(default=None, ge=0.0, le=2.0)
    native_size: int | None = Field(default=None, ge=16, le=2048)
    """Working resolution for diffusion engines before pixel reconstruction."""


class GenerateRequest(Strict):
    prompt: str = ""  # no length cap: engines read up to their token limit and say so when they truncate
    asset_type: AssetType = AssetType.sprite
    style: str | None = Field(default=None, max_length=64)
    width: int = Field(default=32, ge=4, le=2048)
    height: int = Field(default=32, ge=4, le=2048)
    palette: list[str] | None = Field(default=None, max_length=256)
    palette_preset: str | None = Field(default=None, max_length=64)
    max_colors: int | None = Field(default=None, ge=2, le=256)
    transparent_background: bool = True
    seed: int | None = Field(default=None, ge=0, le=2**32 - 1)
    variants: int = Field(default=1, ge=1, le=64)
    reference_images: list[ImageRef] = Field(default_factory=list, max_length=4)
    reference_strength: float = Field(default=0.6, ge=0.0, le=1.0)
    mode: GenerationMode = GenerationMode.auto
    engine: str | None = Field(default=None, max_length=64, description="Optional engine override")
    engine_options: EngineOptions = Field(default_factory=EngineOptions)
    processing: ProcessingOptions = Field(default_factory=ProcessingOptions)
    frames: int = Field(default=1, ge=1, le=32, description="Animation frame count (animation assets)")
    project: str = Field(default="default", max_length=64)
    name: str | None = Field(default=None, max_length=64)
    idempotency_key: str | None = Field(default=None, max_length=128)
    allow_unverified: bool = False
    """Permit engines whose qualification is not Verified (a warning is attached)."""

    @field_validator("palette")
    @classmethod
    def _pal(cls, v: list[str] | None) -> list[str] | None:
        return [normalize_hex(c) for c in v] if v else v

    @field_validator("project")
    @classmethod
    def _proj(cls, v: str) -> str:
        if not SAFE_NAME.match(v):
            raise ValueError("project names use letters, digits, space, '_', '.', '-' (max 64)")
        return v


    @model_validator(mode="after")
    def _pixel_scale_divides(self) -> GenerateRequest:
        ps = self.processing.pixel_scale
        if ps > 1 and (self.width % ps or self.height % ps):
            raise ValueError(f"width and height must be multiples of the pixel size ({ps})")
        return self

    def art_request(self) -> GenerateRequest:
        """The request at art resolution (what engines generate) when pixel_scale > 1."""
        ps = self.processing.pixel_scale
        if ps <= 1:
            return self
        return self.model_copy(update={"width": self.width // ps, "height": self.height // ps})

class ConvertRequest(Strict):
    image: ImageRef
    width: int | None = Field(default=None, ge=4, le=2048)
    height: int | None = Field(default=None, ge=4, le=2048)
    """Target native size. Omit both to auto-detect the pixel grid."""
    palette: list[str] | None = Field(default=None, max_length=256)
    palette_preset: str | None = None
    max_colors: int | None = Field(default=16, ge=2, le=256)
    processing: ProcessingOptions = Field(default_factory=ProcessingOptions)
    transparent_background: bool = False
    validate_only: bool = False
    project: str = Field(default="default", max_length=64)
    name: str | None = Field(default=None, max_length=64)
    idempotency_key: str | None = Field(default=None, max_length=128)

    @field_validator("palette")
    @classmethod
    def _pal(cls, v: list[str] | None) -> list[str] | None:
        return [normalize_hex(c) for c in v] if v else v

    @field_validator("project")
    @classmethod
    def _proj(cls, v: str) -> str:
        if not SAFE_NAME.match(v):
            raise ValueError("invalid project name")
        return v


class Out(BaseModel):
    """Response models: fields with defaults are always present when serialised."""

    model_config = ConfigDict(json_schema_serialization_defaults_required=True)


class ValidationCheck(Out):
    name: str
    passed: bool
    severity: Literal["error", "warning", "info"] = "error"
    detail: str = ""
    value: Any = None


class ValidationReport(Out):
    compliant: bool
    checks: list[ValidationCheck]
    metrics: dict[str, float] = Field(default_factory=dict)
    repaired: bool = False
    warnings: list[str] = Field(default_factory=list)


class EngineInfo(Out):
    engine_id: str
    version: str
    revision: str | None = None


class AssetMeta(Out):
    format_version: int = 1
    id: str
    name: str
    project: str
    file: str
    """Path relative to the project directory."""
    width: int
    height: int
    asset_type: AssetType | None = None
    source: Literal["generated", "converted", "imported", "edited", "procedural"] = "generated"
    created_at: datetime
    updated_at: datetime | None = None
    prompt: str | None = None
    seed: int | None = None
    engine: EngineInfo | None = None
    pipeline_version: str | None = None
    request: dict[str, Any] | None = None
    validation: ValidationReport | None = None
    palette: list[str] = Field(default_factory=list)
    frames: int = 1
    frame_width: int | None = None
    frame_height: int | None = None
    parent_id: str | None = None
    tags: list[str] = Field(default_factory=list)
    job_id: str | None = None
    timings: dict[str, float] = Field(default_factory=dict)


class JobError(Out):
    code: str
    message: str
    retryable: bool = False
    alternatives: list[str] = Field(default_factory=list)


class JobResult(Out):
    asset_ids: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)
    data: dict[str, Any] = Field(default_factory=dict)


class Job(Out):
    id: str
    kind: JobKind
    status: JobStatus
    progress: float = 0.0
    stage: str = ""
    created_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
    engine: str | None = None
    device: str | None = None
    attempts: int = 0
    idempotency_key: str | None = None
    request: dict[str, Any] = Field(default_factory=dict)
    result: JobResult | None = None
    error: JobError | None = None
    fallbacks: list[str] = Field(default_factory=list)


class JobAccepted(Out):
    job_id: str
    status: JobStatus
    deduplicated: bool = False


class AssetUpdate(Strict):
    name: str | None = Field(default=None, max_length=64)
    tags: list[Annotated[str, Field(max_length=32)]] | None = Field(default=None, max_length=32)


class AssetSave(Strict):
    """Save an edited image (from the studio editor) as a new asset or new revision."""

    data: str
    project: str = "default"
    name: str | None = Field(default=None, max_length=64)
    parent_id: str | None = None
    overwrite: bool = False
    frames: int = Field(default=1, ge=1, le=256)
    frame_width: int | None = None
    frame_height: int | None = None
    asset_type: AssetType | None = None
    tags: list[str] = Field(default_factory=list, max_length=32)


class ProjectCreate(Strict):
    name: str

    @field_validator("name")
    @classmethod
    def _n(cls, v: str) -> str:
        if not SAFE_NAME.match(v):
            raise ValueError("invalid project name")
        return v


class InstallRequest(Strict):
    engine_id: str
    variant: str | None = None
    benchmark: bool = True


class BenchmarkRequest(Strict):
    engine_id: str
    variant: str | None = None
    quick: bool = True

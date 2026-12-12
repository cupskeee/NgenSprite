"""Engine adapter interface.

Every engine implements capability discovery, compatibility verification, loading/unloading,
request translation, inference with progress and cancellation, resource reporting and structured
errors. Adapters run inside a per-device worker process (AI engines) or a thread (procedural).
"""

from __future__ import annotations

import abc
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import numpy as np

from ..registry import EngineManifest


class EngineError(Exception):
    """Structured engine failure. ``code`` is stable and machine readable."""

    def __init__(self, code: str, message: str, retryable: bool = False, alternatives: list[str] | None = None):
        super().__init__(message)
        self.code = code
        self.message = message
        self.retryable = retryable
        self.alternatives = alternatives or []

    def to_dict(self) -> dict[str, Any]:
        return {"code": self.code, "message": self.message, "retryable": self.retryable,
                "alternatives": self.alternatives}


class OutOfMemory(EngineError):
    def __init__(self, message: str) -> None:
        super().__init__("out_of_memory", message, retryable=True)


class Cancelled(EngineError):
    def __init__(self) -> None:
        super().__init__("cancelled", "job cancelled")


class Unsupported(EngineError):
    def __init__(self, message: str, alternatives: list[str] | None = None) -> None:
        super().__init__("unsupported", message, alternatives=alternatives)


@dataclass
class EngineContext:
    device: str
    model_dir: Path | None
    variant: str | None
    progress: Callable[[float, str], None] = lambda p, s: None
    cancelled: Callable[[], bool] = lambda: False


@dataclass
class EngineTask:
    """Engine-level request produced by ``translate`` (picklable, crosses process boundaries)."""

    prompt: str
    width: int
    height: int
    gen_width: int
    gen_height: int
    seeds: list[int]
    asset_type: str
    transparent: bool
    seamless: bool = False
    frames: int = 1
    steps: int | None = None
    guidance: float | None = None
    negative_prompt: str | None = None
    precision: str | None = None
    lora_scale: float | None = None
    references: list[bytes] = field(default_factory=list)
    reference_strength: float = 0.6
    extra: dict[str, Any] = field(default_factory=dict)


@dataclass
class RawOutput:
    images: list[np.ndarray]
    native: bool
    info: dict[str, Any] = field(default_factory=dict)
    peak_memory_bytes: int | None = None


class EngineAdapter(abc.ABC):
    def __init__(self, manifest: EngineManifest) -> None:
        self.manifest = manifest
        self.loaded_key: tuple[str, str | None] | None = None

    # --- capability discovery -----------------------------------------------------------
    def capabilities(self) -> dict[str, Any]:
        m = self.manifest
        return {"engine_id": m.id, "asset_types": m.asset_types, "resolutions": m.resolutions,
                "features": m.features, "defaults": m.defaults}

    # --- request translation ------------------------------------------------------------
    @abc.abstractmethod
    def translate(self, req: Any, seeds: list[int], refs: list[np.ndarray] | None = None,
                  variant: str | None = None) -> EngineTask:
        """Map a GenerateRequest to engine parameters, raising Unsupported for missing features."""

    # --- model lifecycle ----------------------------------------------------------------
    def load(self, ctx: EngineContext) -> None:  # noqa: B027 - optional for engines without models
        """Load weights onto ``ctx.device``."""

    def unload(self) -> None:  # noqa: B027
        """Release weights and device memory."""

    @property
    def is_loaded(self) -> bool:
        return self.loaded_key is not None

    # --- inference ----------------------------------------------------------------------
    @abc.abstractmethod
    def generate(self, task: EngineTask, ctx: EngineContext) -> RawOutput:
        ...

    def resource_usage(self) -> dict[str, Any]:
        return {}

    # --- helpers ------------------------------------------------------------------------
    def check_features(self, req: Any) -> None:
        f = self.manifest.features
        if req.reference_images and not f.get("reference"):
            raise Unsupported(f"{self.manifest.id} does not support reference images",
                              alternatives=["sd15-pixel", "sdxl-pixel", "flux2-klein-4b-pixel"])
        if req.asset_type not in self.manifest.asset_types:
            raise Unsupported(f"{self.manifest.id} does not generate '{req.asset_type}' assets",
                              alternatives=["procedural"])
        eo = req.engine_options
        unsupported = []
        if eo.negative_prompt and not f.get("negative_prompt"):
            unsupported.append("negative_prompt")
        if eo.steps is not None and not f.get("steps"):
            unsupported.append("steps")
        if eo.guidance is not None and not f.get("guidance"):
            unsupported.append("guidance")
        if eo.lora_scale is not None and not f.get("lora"):
            unsupported.append("lora_scale")
        if unsupported:
            raise Unsupported(f"{self.manifest.id} does not support: {', '.join(unsupported)}")

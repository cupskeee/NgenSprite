"""Inference engines. Adapters are reviewed, in-tree code; manifests only select among them."""

from __future__ import annotations

from ..registry import EngineManifest
from .base import EngineAdapter, EngineError


def create_adapter(m: EngineManifest) -> EngineAdapter:
    if m.adapter == "procedural":
        from .procedural import ProceduralAdapter

        return ProceduralAdapter(m)
    if m.adapter == "lilipixel":
        from .lilipixel import LiliPixelAdapter

        return LiliPixelAdapter(m)
    if m.adapter in ("sd15", "sdxl", "flux2", "zimage"):
        from . import diffusion

        cls = {"sd15": diffusion.SD15Adapter, "sdxl": diffusion.SDXLAdapter, "flux2": diffusion.Flux2Adapter,
               "zimage": diffusion.ZImageAdapter}[m.adapter]
        return cls(m)
    raise EngineError("no_adapter", f"engine {m.id} has no implemented adapter ({m.status})")

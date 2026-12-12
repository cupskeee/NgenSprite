"""Procedural baseline engine adapter."""

from __future__ import annotations

from typing import Any

import numpy as np

from ..base import EngineAdapter, EngineContext, EngineTask, RawOutput, Unsupported
from .generators import GENERATOR_VERSION, generate


class ProceduralAdapter(EngineAdapter):
    def translate(self, req: Any, seeds: list[int], refs: list[np.ndarray] | None = None,
                  variant: str | None = None) -> EngineTask:
        if req.reference_images:
            raise Unsupported("procedural engine does not support reference images",
                              alternatives=["sd15-pixel", "sdxl-pixel", "flux2-klein-4b-pixel"])
        eo = req.engine_options
        if eo.negative_prompt or eo.steps is not None or eo.guidance is not None or eo.lora_scale is not None:
            raise Unsupported("procedural engine has no sampler controls (steps/guidance/negative prompt/LoRA)")
        return EngineTask(prompt=req.prompt, width=req.width, height=req.height, gen_width=req.width,
                          gen_height=req.height, seeds=seeds, asset_type=req.asset_type.value,
                          transparent=req.transparent_background, seamless=req.processing.seamless,
                          frames=req.frames)

    def generate(self, task: EngineTask, ctx: EngineContext) -> RawOutput:
        images = []
        info: dict[str, Any] = {"generator_version": GENERATOR_VERSION}
        for i, seed in enumerate(task.seeds):
            if ctx.cancelled():
                from ..base import Cancelled

                raise Cancelled()
            raw, w, h, gi = generate(task.asset_type, task.prompt, task.width, task.height, seed, task.frames)
            img = np.frombuffer(raw, dtype=np.uint8).reshape(h, w, 4).copy()
            if not task.transparent and task.asset_type not in ("tile", "environment", "tileset"):
                pass  # the pipeline flattens onto a background colour
            images.append(img)
            info.update(gi)
            ctx.progress((i + 1) / len(task.seeds), f"generated {i + 1}/{len(task.seeds)}")
        return RawOutput(images=images, native=True, info=info)

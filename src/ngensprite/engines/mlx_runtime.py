"""Diffusion engines on Apple's MLX runtime (Apple Silicon, optional ``mlx`` extra): FLUX.2 [klein], Z-Image Turbo.

Reviewed in-tree glue around the ``mflux`` library (MIT). It reads the same verified, installed
safetensors package as the PyTorch adapter, with nothing downloaded and no remote code, and quantizes the
weights to the variant's bit width at load. The pixel-art LoRA is baked in at load (the key includes its
scale). Measured on an Apple M4 Pro (48 GB), FLUX.2 klein + pixel LoRA, 4 steps (DECISIONS D15):

* 1024x1024 render: MLX 8-bit ~23 s/image vs PyTorch bf16 24 s, same quality; 4-bit dropped prompt detail.
* 2048x2048 render (1024 px output): MLX 8-bit with tiled VAE decoding, 17.9 GB peak; the same render on
  PyTorch/MPS exhausted memory and stalled macOS.
"""

from __future__ import annotations

import contextlib
import time
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import numpy as np

from .base import Cancelled, EngineContext, EngineError, EngineTask, OutOfMemory, RawOutput

#: Renders larger than this (pixels per side) decode the latents in tiles to bound peak memory.
TILED_DECODE_ABOVE = 1024
#: MLX buffer cache kept between steps (mflux's low-RAM default); larger caches only hold freed memory.
CACHE_LIMIT_BYTES = 1 << 30


@contextlib.contextmanager
def mlx_errors() -> Iterator[None]:
    """Translate MLX/Metal failures into structured EngineErrors."""
    try:
        yield
    except (EngineError, Cancelled):
        raise
    except Exception as e:
        msg = str(e)
        low = msg.lower()
        if any(k in low for k in ("out of memory", "resource limit", "metal::malloc", "insufficient memory")):
            with contextlib.suppress(Exception):
                import mlx.core as mx

                mx.clear_cache()
            raise OutOfMemory(f"mlx: {msg[:300]}") from e
        raise EngineError("inference_failed", f"mlx: {type(e).__name__}: {msg[:500]}", retryable=False) from e


class _Progress:
    """mflux in-loop callback: reports per-step progress and stops the loop when the job is cancelled."""

    def __init__(self) -> None:
        self.ctx: EngineContext | None = None
        self.index = 0
        self.count = 1
        self.steps = 1

    def call_in_loop(self, t: int, seed: int, prompt: str, latents: Any, config: Any, time_steps: Any) -> None:
        ctx = self.ctx
        if ctx is None:
            return
        if ctx.cancelled():
            raise Cancelled()
        ctx.progress((self.index + (t + 1) / self.steps) / self.count,
                     f"variant {self.index + 1}/{self.count}: step {t + 1}/{self.steps}")


def _model_class(kind: str) -> Any:
    if kind == "flux2":
        from mflux.models.flux2.variants.txt2img.flux2_klein import Flux2Klein

        return Flux2Klein
    if kind == "zimage":
        from mflux.models.z_image.variants.z_image import ZImage

        return ZImage
    raise EngineError("no_adapter", f"no MLX implementation for {kind}")


class MlxDiffusion:
    """Text-to-image on MLX for one mflux model kind. Reference images stay on PyTorch (the service routes them)."""

    def __init__(self, kind: str, lora_file: str | None) -> None:
        self.kind = kind
        self.lora_file = lora_file
        self.model: Any = None
        self.key: tuple[Any, ...] | None = None
        self._progress = _Progress()

    def load(self, model_dir: Path, bits: int | None, lora_scale: float) -> None:
        key = (str(model_dir), bits, lora_scale)
        if self.key == key:
            return
        self.unload()
        import mlx.core as mx

        lora = [str(model_dir / "lora" / self.lora_file)] if self.lora_file else None
        with mlx_errors():
            model = _model_class(self.kind)(quantize=bits, model_path=str(model_dir / "base"), lora_paths=lora,
                               lora_scales=[float(lora_scale)] if lora else None)
            model.callbacks.register(self._progress)
            mx.set_cache_limit(CACHE_LIMIT_BYTES)
        self.model, self.key = model, key

    def unload(self) -> None:
        if self.model is None:
            return
        self.model = None
        self.key = None
        with contextlib.suppress(Exception):
            import gc

            import mlx.core as mx

            gc.collect()
            mx.clear_cache()

    def generate(self, task: EngineTask, ctx: EngineContext) -> RawOutput:
        import mlx.core as mx
        from mflux.models.common.vae.tiling_config import TilingConfig

        if self.model is None:
            raise EngineError("not_loaded", "engine not loaded")
        steps = int(task.steps or 4)
        big = max(task.gen_width, task.gen_height) > TILED_DECODE_ABOVE
        self.model.tiling_config = TilingConfig(vae_decode_tile_size=512) if big else None
        p = self._progress
        p.ctx, p.count, p.steps = ctx, len(task.seeds), steps
        images: list[np.ndarray] = []
        t0 = time.perf_counter()
        mx.reset_peak_memory()
        try:
            with mlx_errors():
                for i, seed in enumerate(task.seeds):
                    if ctx.cancelled():
                        raise Cancelled()
                    p.index = i
                    out = self.model.generate_image(
                        seed=int(seed), prompt=task.prompt, num_inference_steps=steps,
                        width=task.gen_width, height=task.gen_height,
                        guidance=float(task.guidance if task.guidance is not None else 1.0))
                    images.append(np.array(out.image.convert("RGBA"), dtype=np.uint8))
        finally:
            p.ctx = None
        return RawOutput(images=images, native=False, peak_memory_bytes=int(mx.get_peak_memory()),
                         info={"steps": steps, "guidance": task.guidance, "runtime": "mlx",
                               "gen_size": [task.gen_width, task.gen_height], "tiled_decode": big,
                               "lora_scale": task.lora_scale, "prompt_used": task.prompt,
                               "inference_seconds": round(time.perf_counter() - t0, 3)})

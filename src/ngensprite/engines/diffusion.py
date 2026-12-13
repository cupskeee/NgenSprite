"""Diffusers-based adapters: SD 1.5, SDXL, FLUX.2 [klein] 4B and Z-Image Turbo, each with a
pixel-art LoRA. They generate at a working resolution that is an integer multiple of the requested
logical grid; the pixel pipeline then reconstructs the grid."""

from __future__ import annotations

import math
import time
from pathlib import Path
from typing import Any

import numpy as np

from ..pixel.io import load_rgba
from .base import Cancelled, EngineAdapter, EngineContext, EngineError, EngineTask, RawOutput, Unsupported
from .torch_utils import MemoryTracker, empty_cache, map_errors

TYPE_HINTS = {
    "sprite": "game sprite", "character": "full body game character sprite, front view",
    "object": "game object sprite", "item": "inventory item icon", "icon": "game icon",
    "tile": "seamless tileable texture, top-down", "environment": "game background scene, wide landscape",
}

# Sentence-prompt nouns for subject assets (FLUX.2 klein): what the model is asked to draw.
SUBJECT_NOUNS = {
    "sprite": "sprite", "character": "character sprite, front view", "object": "object sprite",
    "item": "inventory item icon", "icon": "icon",
}


def sized_subject_prompt(tag: str, req: Any) -> str:
    """Size-aware sentence prompt for subject assets on natural-language models.

    Naming the art grid ("a 32x32 pixel art sprite") and asking for a frame-filling, readable silhouette fixed
    framing and readability in a Sprite Fusion A/B test (FLUX, 2026-12-13); it does not change how
    chunky the LoRA draws pixels. `tag` is the LoRA trigger sentence (e.g. "PXART4.")."""
    at = req.asset_type.value
    subject = req.prompt.strip() or "a simple object"
    whole = "Full body" if at in ("sprite", "character") else "The whole object"
    s = [f"{tag} A {req.width}x{req.height} pixel art {SUBJECT_NOUNS[at]} of {subject}"
         + (f", in {req.style} style" if req.style else "") + ".",
         f"{whole}, fills the frame, clear silhouette, chunky readable pixels, detailed shading."]
    if req.max_colors and req.max_colors <= 16:
        s.append("Limited flat color palette.")
    s.append("Centered on a plain solid background." if req.transparent_background else "Centered.")
    return " ".join(s)


def trigger_tag(trigger: str) -> str:
    """The trigger's first sentence: "PXART4. A pixel art of" -> "PXART4."."""
    head = trigger.strip().split(". ", 1)[0]
    return head if head.endswith(".") else head + "."


class DiffusersAdapter(EngineAdapter):
    pipeline_cls: str = ""
    #: Prompt tokens the text encoder reads; None = the tokenizer's model_max_length (77 for CLIP).
    max_prompt_tokens: int | None = None
    #: Encode the prompt once per job, then free the text encoder during denoising and reload it from disk
    #: for the next job. Worth it for large encoders (FLUX.2 klein: Qwen3-4B, ~8 GB in bf16).
    release_text_encoder: bool = False
    lora_file: str = ""
    vae_subdir: str | None = None
    supports_negative = True
    loop_variants = True

    def __init__(self, manifest: Any) -> None:
        super().__init__(manifest)
        self.pipe: Any = None
        self.device = "cpu"
        self.dtype: Any = None
        self._img2img: Any = None

    # ------------------------------------------------------------------ translate
    #: mflux model kind for variants with runtime "mlx" (engines/mlx_runtime.py); None = PyTorch only.
    mlx_model: str | None = None
    _mlx: Any = None
    _mlx_dir: Path | None = None
    _mlx_bits: int | None = None

    def load(self, ctx: EngineContext) -> None:
        v = self.manifest.variant(ctx.variant)
        if not (v and v.runtime == "mlx" and self.mlx_model):
            if self._mlx is not None:
                self._mlx.unload()
            self._torch_load(ctx)
            return
        key = (ctx.device, ctx.variant)
        if self.loaded_key == key and self._mlx is not None and self._mlx.model is not None:
            return
        self._torch_unload()  # free the PyTorch pipeline before loading the MLX weights
        if ctx.model_dir is None:
            raise EngineError("not_installed", f"{self.manifest.id} is not installed")
        from .mlx_runtime import MlxDiffusion

        if self._mlx is None:
            self._mlx = MlxDiffusion(self.mlx_model, self.lora_file)
        self._mlx_dir = Path(ctx.model_dir)
        self._mlx_bits = int(v.precision.removeprefix("int")) if v.precision.startswith("int") else None
        self._mlx.load(self._mlx_dir, self._mlx_bits, float(self.manifest.defaults.get("lora_scale", 1.0)))
        self.device, self.loaded_key = ctx.device, key

    def unload(self) -> None:
        if self._mlx is not None:
            self._mlx.unload()
        self._torch_unload()

    def generate(self, task: EngineTask, ctx: EngineContext) -> RawOutput:
        if self._mlx is None or self._mlx.model is None:
            return self._torch_generate(task, ctx)
        scale = float(1.0 if task.lora_scale is None else task.lora_scale)
        self._mlx.load(self._mlx_dir, self._mlx_bits, scale)  # no-op unless the LoRA scale changed (baked in)
        out = self._mlx.generate(task, ctx)
        out.info["notes"] = self._truncation_notes(task.prompt)
        return out

    def max_side(self, variant: str | None) -> int:
        """Largest logical output size for a variant: at least 2x2 rendered pixels per output pixel."""
        v = self.manifest.variant(variant)
        working = int(self.manifest.resolutions.get("working", 512))
        top = max(working, v.max_working or 0) if v else working
        return min(int(self.manifest.resolutions.get("max", 256)), top // 2)

    def working_size(self, w: int, h: int, variant: str | None = None, quality: bool = False) -> tuple[int, int]:
        res = self.manifest.resolutions
        working = int(res.get("working", 512))
        side = max(w, h)
        # Small art renders at the engine's small_working size (if any) unless Quality mode asks for the full
        # working size: measured on Z-Image Turbo, a 512 render is ~4x faster than 1024 for 64 px sprites.
        if res.get("small_working") and not quality and side <= int(res.get("small_max_side", 64)):
            working = int(res["small_working"])
        v = self.manifest.variant(variant)
        # Large outputs render above the usual working size (2x2 rendered pixels per output pixel),
        # up to the variant's measured max_working.
        if v and v.max_working and side * 2 > working:
            working = min(v.max_working, side * 2)
        s = max(1, working // side)
        gw = max(64, int(math.ceil(w * s / 16)) * 16)
        gh = max(64, int(math.ceil(h * s / 16)) * 16)
        return gw, gh

    def build_prompt(self, req: Any) -> str:
        d = self.manifest.defaults
        at = req.asset_type.value
        subject = req.prompt.strip() or "a simple object"
        single = at in ("sprite", "character", "object", "item", "icon")
        parts = [d.get("trigger", "pixel art")]
        parts.append(f"a single {subject}" if single else subject)
        hint = TYPE_HINTS.get(at)
        if hint:
            parts.append(hint)
        if req.style:
            parts.append(f"{req.style} style")
        if single:
            parts.append("one object, centered, full view")
        if req.transparent_background and single:
            parts.append("isolated on a plain white background")
        if req.max_colors and req.max_colors <= 16:
            parts.append("limited color palette, flat colors")
        return ", ".join(p for p in parts if p)

    def translate(self, req: Any, seeds: list[int], refs: list[np.ndarray] | None = None,
                  variant: str | None = None) -> EngineTask:
        self.check_features(req)
        side = max(req.width, req.height)
        top = self.max_side(variant)
        if side > top:
            msg = f"{self.manifest.name} supports at most {top} px"
            v = self.manifest.variant(variant)
            bigger = [x for x in self.manifest.variants if x.max_working and x.max_working // 2 >= side]
            if v and v.runtime == "torch" and any(x.runtime == "mlx" for x in bigger):
                msg += " with PyTorch; on Apple Silicon the MLX runtime renders larger (install the 'mlx' extra" \
                       " and run the engine's benchmark)"
            raise Unsupported(msg)
        if req.asset_type.value in ("tileset", "animation"):
            raise Unsupported(f"{self.manifest.id} does not generate {req.asset_type.value} assets",
                              alternatives=["procedural"])
        gw, gh = self.working_size(req.width, req.height, variant, quality=req.mode.value == "quality")
        d, eo = self.manifest.defaults, req.engine_options
        steps = eo.steps or d.get("steps", 25)
        if req.mode.value == "fast" and not eo.steps:
            steps = max(4, int(steps * 0.6))
        elif req.mode.value == "quality" and not eo.steps:
            steps = int(steps * 1.3)
        neg = eo.negative_prompt if eo.negative_prompt is not None else d.get("negative_prompt")
        if neg is not None and eo.negative_prompt is None and req.asset_type.value in (
                "sprite", "character", "object", "item", "icon"):
            neg += ", multiple objects, pattern, collage, sprite sheet, grid, repeated, border, frame, scenery"
        from ..pixel.io import encode_png

        ref_png = [encode_png(r) for r in (refs or [])]
        return EngineTask(
            prompt=self.build_prompt(req), width=req.width, height=req.height, gen_width=gw, gen_height=gh,
            seeds=seeds, asset_type=req.asset_type.value, transparent=req.transparent_background,
            seamless=req.processing.seamless or req.asset_type.value == "tile", steps=steps,
            guidance=eo.guidance if eo.guidance is not None else d.get("guidance"),
            negative_prompt=neg if self.supports_negative else None, precision=eo.precision,
            lora_scale=eo.lora_scale if eo.lora_scale is not None else d.get("lora_scale", 1.0),
            references=ref_png, reference_strength=req.reference_strength,
        )

    # ------------------------------------------------------------------ lifecycle
    def _dtype_for(self, ctx: EngineContext) -> Any:
        import torch

        v = self.manifest.variant(ctx.variant)
        prec = v.precision if v else "fp16"
        if ctx.device == "cpu" and prec == "fp16":
            prec = "fp32"
        return {"fp16": torch.float16, "bf16": torch.bfloat16, "fp32": torch.float32}[prec]

    def _from_pretrained(self, ctx: EngineContext, dtype: Any) -> Any:
        import diffusers

        cls = getattr(diffusers, self.pipeline_cls)
        kw: dict[str, Any] = {"torch_dtype": dtype, "local_files_only": True, "use_safetensors": True}
        if self.manifest.id in ("sd15-pixel", "sdxl-pixel"):
            kw["variant"] = "fp16"
        if self.manifest.id == "sd15-pixel":
            kw.update(safety_checker=None, requires_safety_checker=False)
        if self.vae_subdir:
            from diffusers import AutoencoderKL

            kw["vae"] = AutoencoderKL.from_pretrained(str(ctx.model_dir / self.vae_subdir), torch_dtype=dtype,
                                                      local_files_only=True, use_safetensors=True)
        return cls.from_pretrained(str(ctx.model_dir / "base"), **kw)

    def _torch_load(self, ctx: EngineContext) -> None:
        key = (ctx.device, ctx.variant)
        if self.loaded_key == key:
            return
        self._torch_unload()
        if ctx.model_dir is None:
            raise EngineError("not_installed", f"{self.manifest.id} is not installed")
        dtype = self._dtype_for(ctx)
        with map_errors(ctx.device):
            pipe = self._from_pretrained(ctx, dtype)
            if self.lora_file:
                pipe.load_lora_weights(str(ctx.model_dir / "lora"), weight_name=self.lora_file, adapter_name="pixel")
            v = self.manifest.variant(ctx.variant)
            if v and v.offload and ctx.device.startswith("cuda"):
                pipe.enable_model_cpu_offload(device=ctx.device)
            else:
                pipe = pipe.to(ctx.device)
            if ctx.device == "mps" and hasattr(pipe, "enable_attention_slicing") and self.manifest.id == "sdxl-pixel":
                pass  # M-series unified memory handles SDXL without slicing; slicing costs ~20% speed
            pipe.set_progress_bar_config(disable=True)
        if self.release_text_encoder:
            self._te_cls = type(pipe.text_encoder)
            self._te_dir = ctx.model_dir / "base" / "text_encoder"
        self.pipe, self.device, self.dtype = pipe, ctx.device, dtype
        self._img2img = None
        self.loaded_key = key

    def _torch_unload(self) -> None:
        self.pipe = None
        self._img2img = None
        self.loaded_key = None
        empty_cache(self.device)

    def resource_usage(self) -> dict[str, Any]:
        return {"loaded": self.is_loaded, "device": self.device}

    # ------------------------------------------------------------------ inference
    def _set_circular(self, on: bool) -> None:
        import torch

        for comp in ("unet", "vae", "transformer"):
            mod = getattr(self.pipe, comp, None)
            if mod is None:
                continue
            for m in mod.modules():
                if isinstance(m, torch.nn.Conv2d):
                    if on:
                        m._orig_padding_mode = getattr(m, "_orig_padding_mode", m.padding_mode)
                        m.padding_mode = "circular"
                    elif hasattr(m, "_orig_padding_mode"):
                        m.padding_mode = m._orig_padding_mode

    def _prompt_embeds(self, task: EngineTask) -> dict[str, Any]:
        """Encode the prompt once, then free the text encoder (see release_text_encoder). Returns pipeline kwargs."""
        import gc

        import torch

        if not self.release_text_encoder or not hasattr(self.pipe, "encode_prompt"):
            return {}
        if self.pipe.text_encoder is None:  # freed after the previous job: reload (weights come from the page cache)
            te = self._te_cls.from_pretrained(str(self._te_dir), torch_dtype=self.dtype, local_files_only=True,
                                              use_safetensors=True)
            self.pipe.text_encoder = te.to(self.device)
        with torch.no_grad():
            embeds, _ = self.pipe.encode_prompt(prompt=task.prompt, device=self.device, num_images_per_prompt=1,
                                                max_sequence_length=self.max_prompt_tokens or 512)
        cfg = task.guidance is not None and task.guidance > 1 and not getattr(self.pipe.config, "is_distilled", True)
        if not cfg:  # with classifier-free guidance the pipeline still needs the encoder for its empty prompt
            self.pipe.text_encoder = None
            gc.collect()
            empty_cache(self.device)
        return {"prompt_embeds": embeds}

    def _call_kwargs(self, task: EngineTask) -> dict[str, Any]:
        kw: dict[str, Any] = {"prompt": task.prompt, "width": task.gen_width, "height": task.gen_height,
                              "num_inference_steps": int(task.steps or 25)}
        if task.guidance is not None:
            kw["guidance_scale"] = float(task.guidance)
        if task.negative_prompt and self.supports_negative:
            kw["negative_prompt"] = task.negative_prompt
        return kw

    def _reference_kwargs(self, task: EngineTask, kw: dict[str, Any]) -> Any:
        """Default reference handling: img2img from the first reference image."""
        from diffusers import AutoPipelineForImage2Image
        from PIL import Image

        if self._img2img is None:
            self._img2img = AutoPipelineForImage2Image.from_pipe(self.pipe)
            self._img2img.set_progress_bar_config(disable=True)
        ref = load_rgba(task.references[0])
        rgb = Image.fromarray(ref).convert("RGBA")
        bg = Image.new("RGBA", rgb.size, (255, 255, 255, 255))
        bg.alpha_composite(rgb)
        init = bg.convert("RGB").resize((task.gen_width, task.gen_height), Image.NEAREST)
        kw.pop("width", None)
        kw.pop("height", None)
        kw["image"] = init
        kw["strength"] = float(min(0.95, max(0.15, 1.0 - task.reference_strength)))
        return self._img2img

    def _torch_generate(self, task: EngineTask, ctx: EngineContext) -> RawOutput:
        import torch

        if self.pipe is None:
            raise EngineError("not_loaded", "engine not loaded")
        n = len(task.seeds)
        steps = int(task.steps or 25)
        images: list[np.ndarray] = []
        t0 = time.perf_counter()
        if self.lora_file and hasattr(self.pipe, "set_adapters"):
            self.pipe.set_adapters(["pixel"], adapter_weights=[float(1.0 if task.lora_scale is None else task.lora_scale)])
        with map_errors(ctx.device), MemoryTracker(ctx.device) as mem:
            self._set_circular(task.seamless and self.manifest.features.get("seamless") == "native-circular")
            try:
                embeds = self._prompt_embeds(task)
                for i, seed in enumerate(task.seeds):
                    if ctx.cancelled():
                        raise Cancelled()
                    kw = self._call_kwargs(task)
                    if embeds:
                        kw.pop("prompt", None)
                        kw.update(embeds)
                    pipe = self.pipe
                    if task.references:
                        pipe = self._reference_kwargs(task, kw)

                    def cb(p: Any, step: int, t: Any, cbk: dict[str, Any], i: int = i) -> dict[str, Any]:
                        if ctx.cancelled():
                            raise Cancelled()
                        mem.sample()
                        ctx.progress((i + (step + 1) / steps) / n, f"variant {i + 1}/{n}: step {step + 1}/{steps}")
                        return cbk

                    kw["generator"] = torch.Generator("cpu").manual_seed(int(seed))
                    kw["callback_on_step_end"] = cb
                    out = pipe(**kw)
                    im = out.images[0]
                    images.append(np.array(im.convert("RGBA"), dtype=np.uint8))
            finally:
                self._set_circular(False)
        return RawOutput(images=images, native=False, peak_memory_bytes=mem.peak,
                         info={"steps": steps, "guidance": task.guidance, "gen_size": [task.gen_width, task.gen_height],
                               "lora_scale": task.lora_scale, "prompt_used": task.prompt,
                               "inference_seconds": round(time.perf_counter() - t0, 3),
                               "notes": self._truncation_notes(task.prompt)})

    def _counting_tokenizer(self) -> Any:
        """Tokenizer for counting prompt tokens when no PyTorch pipeline is loaded (e.g. the MLX runtime)."""
        base = getattr(self, "_mlx_dir", None)
        if base is None:
            return None
        if getattr(self, "_count_tok", None) is None:
            try:
                from transformers import AutoTokenizer

                self._count_tok = AutoTokenizer.from_pretrained(str(Path(base) / "base" / "tokenizer"),
                                                                local_files_only=True)
            except Exception:  # counting is best-effort; it must not fail the job
                return None
        return self._count_tok

    def _truncation_notes(self, prompt: str) -> list[str]:
        """Say when the text encoder will ignore the end of a long prompt (it truncates silently)."""
        tok = getattr(self.pipe, "tokenizer", None) or self._counting_tokenizer()
        if tok is None:
            return []
        limit = self.max_prompt_tokens or getattr(tok, "model_max_length", None)
        if not limit or limit > 100_000:
            return []
        try:
            n = len(tok(prompt, truncation=False)["input_ids"])
        except Exception:  # a counting failure must not fail the job
            return []
        if n <= limit:
            return []
        return [f"the prompt is about {n} tokens; {self.manifest.name} reads only the first {limit}, "
                "so the rest was ignored"]


class SD15Adapter(DiffusersAdapter):
    pipeline_cls = "StableDiffusionPipeline"
    lora_file = "PixelArtRedmond15V-PixelArt-PIXARFK.safetensors"


class SDXLAdapter(DiffusersAdapter):
    pipeline_cls = "StableDiffusionXLPipeline"
    lora_file = "pixel-art-xl.safetensors"
    vae_subdir = "vae"


class Flux2Adapter(DiffusersAdapter):
    pipeline_cls = "Flux2KleinPipeline"
    release_text_encoder = True
    mlx_model = "flux2"
    max_prompt_tokens = 512  # Flux2KleinPipeline max_sequence_length default
    lora_file = "pixelart_lora.safetensors"
    supports_negative = False

    def build_prompt(self, req: Any) -> str:
        trig = self.manifest.defaults.get("trigger", "PXART4. A pixel art of")
        if req.asset_type.value in SUBJECT_NOUNS:
            return sized_subject_prompt(trigger_tag(trig), req)
        hint = TYPE_HINTS.get(req.asset_type.value, "game sprite")
        subject = req.prompt.strip() or "a simple object"
        extra = []
        if req.style:
            extra.append(f"in {req.style} style")
        if req.transparent_background and req.asset_type.value not in ("tile", "environment"):
            extra.append("centered on a plain solid background")
        if req.max_colors and req.max_colors <= 16:
            extra.append("with a limited flat color palette")
        return f"{trig} {subject}, {hint}" + (", " + ", ".join(extra) if extra else "") + "."

    def _reference_kwargs(self, task: EngineTask, kw: dict[str, Any]) -> Any:
        """FLUX.2 klein supports multi-reference editing natively."""
        from PIL import Image

        imgs = []
        for raw in task.references:
            ref = Image.fromarray(load_rgba(raw)).convert("RGBA")
            bg = Image.new("RGBA", ref.size, (255, 255, 255, 255))
            bg.alpha_composite(ref)
            imgs.append(bg.convert("RGB").resize((task.gen_width, task.gen_height), Image.NEAREST))
        kw["image"] = imgs if len(imgs) > 1 else imgs[0]
        return self.pipe


class ZImageAdapter(DiffusersAdapter):
    pipeline_cls = "ZImagePipeline"
    mlx_model = "zimage"
    lora_file = "pixel_art_style_z_image_turbo.safetensors"
    supports_negative = False
    # No sized_subject_prompt here: on Z-Image Turbo it made sprites noisier and broke silhouettes (3-prompt
    # A/B vs Sprite Fusion, 2026-12-13), while the comma-list prompt stays clean.


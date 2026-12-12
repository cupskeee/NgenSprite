"""LiliPixel V1 adapter: native-resolution text-to-pixel-art (16/32/64 px)."""

from __future__ import annotations

import json
import time
from typing import Any

import numpy as np

from ...pixel.grid import downsample_blocks
from ..base import Cancelled, EngineAdapter, EngineContext, EngineError, EngineTask, RawOutput, Unsupported
from ..torch_utils import MemoryTracker, empty_cache, map_errors

NATIVE = (16, 32, 64)
TRANSPARENT_SUFFIX = ", transparent background"


class LiliPixelAdapter(EngineAdapter):
    def __init__(self, manifest: Any) -> None:
        super().__init__(manifest)
        self.dit: Any = None
        self.encoder: Any = None
        self.tokenizer: Any = None
        self.device = "cpu"
        self.dtype: Any = None
        self.text_len = 96
        self.pad_id = 151643

    # ------------------------------------------------------------------ translate
    def translate(self, req: Any, seeds: list[int], refs: list[np.ndarray] | None = None,
                  variant: str | None = None) -> EngineTask:
        self.check_features(req)
        side = max(req.width, req.height)
        if side > 64:
            raise Unsupported("LiliPixel generates at most 64x64 px", alternatives=["sd15-pixel", "sdxl-pixel",
                                                                                    "procedural"])
        if req.asset_type.value in ("tile", "tileset", "animation"):
            raise Unsupported(f"LiliPixel does not generate {req.asset_type.value} assets",
                              alternatives=["procedural"])
        gen = next(s for s in NATIVE if s >= side)
        prompt = req.prompt.strip()
        transparent = req.transparent_background and gen <= 32
        if transparent and not prompt.lower().endswith("transparent background"):
            prompt += TRANSPARENT_SUFFIX
        d = self.manifest.defaults
        eo = req.engine_options
        steps = eo.steps or (d.get("steps_64", 50) if gen == 64 else d.get("steps", 30))
        if req.mode.value == "fast":
            steps = eo.steps or max(12, steps // 2)
        return EngineTask(prompt=prompt, width=req.width, height=req.height, gen_width=gen, gen_height=gen,
                          seeds=seeds, asset_type=req.asset_type.value, transparent=req.transparent_background,
                          steps=steps, guidance=eo.guidance if eo.guidance is not None else d.get("guidance", 3.0),
                          precision=eo.precision)

    # ------------------------------------------------------------------ lifecycle
    def load(self, ctx: EngineContext) -> None:
        key = (ctx.device, ctx.variant)
        if self.loaded_key == key:
            return
        self.unload()
        import torch
        from safetensors.torch import load_file
        from tokenizers import Tokenizer

        from .model import BidirectionalQwen3Encoder, PixelArtDiT

        if ctx.model_dir is None:
            raise EngineError("not_installed", "LiliPixel weights are not installed")
        root = ctx.model_dir
        variant = self.manifest.variant(ctx.variant)
        prec = variant.precision if variant else ("fp32" if ctx.device == "cpu" else "fp16")
        self.dtype = {"bf16": torch.bfloat16, "fp16": torch.float16, "fp32": torch.float32}[prec]
        self.device = ctx.device
        with map_errors(ctx.device):
            cfg = json.loads((root / "lilipixel/transformer/config.json").read_text())
            cfg = {k: v for k, v in cfg.items() if not k.startswith("_") and k != "text_encoder_id"}
            self.text_len = cfg.get("text_len", 96)
            dit = PixelArtDiT(**cfg)
            sd = load_file(str(root / "lilipixel/transformer/diffusion_pytorch_model.safetensors"))
            sd = {k[len("inner."):] if k.startswith("inner.") else k: v for k, v in sd.items()}
            dit.load_state_dict(sd, strict=True)
            self.dit = dit.to(device=ctx.device, dtype=self.dtype).eval().requires_grad_(False)
            ecfg = json.loads((root / "text_encoder/config.json").read_text())
            enc = BidirectionalQwen3Encoder(ecfg)
            esd = load_file(str(root / "text_encoder/model.safetensors"))
            if "linear.weight" not in esd:
                raise EngineError("invalid_weights", "text encoder head missing")
            if "model.embed_tokens.weight" not in esd and "embed_tokens.weight" in esd:
                esd = {f"model.{k}" if not k.startswith("linear") else k: v for k, v in esd.items()}
            missing, unexpected = enc.load_state_dict(esd, strict=False)
            missing = [m for m in missing if not m.endswith("lm_head.weight")]
            if missing:
                raise EngineError("invalid_weights", f"text encoder missing weights: {missing[:5]}")
            enc_dtype = torch.float32 if ctx.device == "cpu" and prec == "fp32" else self.dtype
            self.encoder = enc.to(device=ctx.device, dtype=enc_dtype).eval().requires_grad_(False)
            tok = Tokenizer.from_file(str(root / "text_encoder/tokenizer.json"))
            tcfg = json.loads((root / "text_encoder/tokenizer_config.json").read_text())
            pad = tcfg.get("pad_token") or "<|endoftext|>"
            if isinstance(pad, dict):
                pad = pad.get("content", "<|endoftext|>")
            pid = tok.token_to_id(pad)
            self.pad_id = pid if pid is not None else 151643
            tok.no_padding()
            tok.enable_truncation(self.text_len)
            self.tokenizer = tok
        self.loaded_key = key

    def unload(self) -> None:
        dev = self.device
        self.dit = self.encoder = self.tokenizer = None
        self.loaded_key = None
        empty_cache(dev)

    # ------------------------------------------------------------------ inference
    def _truncation_notes(self, prompt: str) -> list[str]:
        n = self.prompt_tokens(prompt)
        if n <= self.text_len:
            return []
        return [f"the prompt is {n} tokens; LiliPixel reads only the first {self.text_len}, so the rest was ignored"]

    def prompt_tokens(self, prompt: str) -> int:
        """Token count of a prompt before truncation to text_len."""
        enc = self.tokenizer.encode(prompt if prompt.strip() else ".", add_special_tokens=False)
        return len(enc.ids) + sum(len(o.ids) for o in enc.overflowing)

    def _encode(self, prompts: list[str]) -> tuple[Any, Any]:
        import torch

        ids = np.full((len(prompts), self.text_len), self.pad_id, dtype=np.int64)
        mask = np.zeros((len(prompts), self.text_len), dtype=np.int64)
        for i, p in enumerate(prompts):
            enc = self.tokenizer.encode(p if p.strip() else ".", add_special_tokens=False)
            t = enc.ids[: self.text_len]
            ids[i, : len(t)] = t
            mask[i, : len(t)] = 1
        ids_t = torch.from_numpy(ids).to(self.device)
        mask_t = torch.from_numpy(mask).to(self.device)
        with torch.no_grad():
            feats = self.encoder(ids_t, mask_t)
        return feats, mask_t.bool()

    def generate(self, task: EngineTask, ctx: EngineContext) -> RawOutput:
        import torch

        if self.dit is None:
            raise EngineError("not_loaded", "engine not loaded")
        size = task.gen_width
        b = len(task.seeds)
        steps = int(task.steps or 30)
        cfg_scale = float(task.guidance if task.guidance is not None else 3.0)
        t0 = time.perf_counter()
        with map_errors(ctx.device), MemoryTracker(ctx.device) as mem, torch.no_grad():
            feats, mask = self._encode([task.prompt] * b)
            noise = torch.stack([
                torch.randn(4, size, size, generator=torch.Generator("cpu").manual_seed(int(s)))
                for s in task.seeds
            ]).to(self.device)
            x = noise.float()
            sigmas = torch.cat([torch.linspace(1.0, 1.0 / 1000.0, steps), torch.zeros(1)]).tolist()
            use_cfg = cfg_scale != 1.0
            if use_cfg:
                feats_in = torch.cat([feats, feats])
                mask_in = torch.cat([mask, mask])
                drop = torch.cat([torch.zeros(b, dtype=torch.bool), torch.ones(b, dtype=torch.bool)]).to(self.device)
            for i in range(steps):
                if ctx.cancelled():
                    raise Cancelled()
                sig = sigmas[i]
                if use_cfg:
                    xin = torch.cat([x, x]).to(self.dtype)
                    t = torch.full((2 * b,), sig, device=self.device)
                    v = self.dit(xin, t, feats_in, mask_in, drop).float()
                    vc, vu = v.chunk(2)
                    v = vu + cfg_scale * (vc - vu)
                else:
                    t = torch.full((b,), sig, device=self.device)
                    v = self.dit(x.to(self.dtype), t, feats, mask, None).float()
                x = x + (sigmas[i + 1] - sig) * v
                if i % 5 == 0:
                    mem.sample()
                ctx.progress((i + 1) / steps, f"sampling step {i + 1}/{steps}")
            arr = x.clamp(-1, 1).add(1).mul(127.5).round().to(torch.uint8).cpu().numpy()
        images = []
        for a in arr:
            img = np.ascontiguousarray(a.transpose(1, 2, 0))
            if size == 64:
                img[..., 3] = 255  # 64 px mode is RGB only
            images.append(self._fit(img, task.width, task.height))
        native = size == task.width == task.height
        return RawOutput(images=images, native=native, peak_memory_bytes=mem.peak,
                         info={"steps": steps, "guidance": cfg_scale, "gen_size": size,
                               "inference_seconds": round(time.perf_counter() - t0, 3),
                               "prompt_used": task.prompt, "notes": self._truncation_notes(task.prompt)})

    @staticmethod
    def _fit(img: np.ndarray, w: int, h: int) -> np.ndarray:
        s = img.shape[0]
        side = max(w, h)
        if s != side:
            img = downsample_blocks(img, side, side, max_colors=64)
        if w != h:
            y0 = (side - h) // 2
            x0 = (side - w) // 2
            img = img[y0:y0 + h, x0:x0 + w]
        return img

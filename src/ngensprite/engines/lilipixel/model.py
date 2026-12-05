"""LiliPixel V1 diffusion transformer and its frozen text encoder, vendored for audit.

Architecture re-implemented from the reviewed upstream sources so no remote code is executed
(``trust_remote_code`` is never used):

* DiT: ``pipeline.py`` of Pinkstack/LiliPixel-V1-190M @ b0a3cfa5 (OpenMDW-1.1).
* Encoder: ``modeling_qwen3_bidirectional.py`` of MongoDB/voyage-4-nano @ 587d8d6 (Apache-2.0):
  a Qwen3 decoder with causal masking disabled plus a 1024->2048 linear head.

Both are pure PyTorch and load weights from safetensors only.
"""

from __future__ import annotations

import math
from typing import Any

import torch
import torch.nn.functional as F
from torch import nn

SIZES = (16, 32, 64)


# --------------------------------------------------------------------------------- shared
class RMSNorm(nn.Module):
    def __init__(self, dim: int, eps: float = 1e-6) -> None:
        super().__init__()
        self.weight = nn.Parameter(torch.ones(dim))
        self.eps = eps

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        dtype = x.dtype
        x = x.float()
        x = x * torch.rsqrt(x.pow(2).mean(-1, keepdim=True) + self.eps)
        return x.to(dtype) * self.weight


def rotate_half(x: torch.Tensor) -> torch.Tensor:
    a, b = x.chunk(2, dim=-1)
    return torch.cat([-b, a], dim=-1)


# --------------------------------------------------------------------------------- DiT
def timestep_embedding(t: torch.Tensor, dim: int, max_period: float = 10000.0) -> torch.Tensor:
    half = dim // 2
    freqs = torch.exp(-math.log(max_period) * torch.arange(half, device=t.device, dtype=torch.float32) / half)
    args = t.float()[:, None] * freqs[None, :]
    return torch.cat([torch.cos(args), torch.sin(args)], dim=-1)


def _rope_angles(pos: torch.Tensor, n_freq: int, theta: float = 10000.0) -> torch.Tensor:
    inv = 1.0 / (theta ** (torch.arange(n_freq, device=pos.device, dtype=torch.float32) / n_freq))
    return pos.float()[:, None] * inv[None, :]


def build_rope(n: int, text_len: int, head_dim: int, device: torch.device, p: int = 1) -> tuple[torch.Tensor, torch.Tensor]:
    """2D RoPE: image tokens at pixel-centre coordinates, text tokens at (y=-(i+1), x=0)."""
    n_freq = head_dim // 4
    coords = torch.arange(n, device=device, dtype=torch.float32) * p + (p - 1) / 2.0
    ys, xs = torch.meshgrid(coords, coords, indexing="ij")
    txt_y = -(torch.arange(text_len, device=device, dtype=torch.float32) + 1.0)
    pos_y = torch.cat([txt_y, ys.reshape(-1)])
    pos_x = torch.cat([torch.zeros(text_len, device=device), xs.reshape(-1)])
    ang = torch.cat([_rope_angles(pos_y, n_freq), _rope_angles(pos_x, n_freq)], dim=-1)
    return torch.cat([ang.cos(), ang.cos()], dim=-1), torch.cat([ang.sin(), ang.sin()], dim=-1)


class DiTBlock(nn.Module):
    def __init__(self, dim: int, n_heads: int, mlp_hidden: int) -> None:
        super().__init__()
        self.n_heads = n_heads
        self.head_dim = dim // n_heads
        self.norm1 = RMSNorm(dim)
        self.qkv = nn.Linear(dim, dim * 3, bias=False)
        self.proj_out = nn.Linear(dim, dim, bias=False)
        self.norm2 = RMSNorm(dim)
        self.fc1 = nn.Linear(dim, mlp_hidden, bias=False)
        self.fc3 = nn.Linear(dim, mlp_hidden, bias=False)
        self.fc2 = nn.Linear(mlp_hidden, dim, bias=False)
        self.table = nn.Parameter(torch.zeros(6, dim))

    def forward(self, x: torch.Tensor, cos: torch.Tensor, sin: torch.Tensor, mod: tuple[torch.Tensor, ...]) -> torch.Tensor:
        s1, sc1, g1, s2, sc2, g2 = [m + self.table[i].to(m.dtype) for i, m in enumerate(mod)]
        h = self.norm1(x) * (1 + sc1) + s1
        b, s, _ = h.shape
        qkv = self.qkv(h).view(b, s, 3, self.n_heads, self.head_dim).permute(2, 0, 3, 1, 4)
        q, k, v = qkv.unbind(0)
        qf, kf = q.float(), k.float()
        q = (qf * cos + rotate_half(qf) * sin).to(v.dtype)
        k = (kf * cos + rotate_half(kf) * sin).to(v.dtype)
        o = F.scaled_dot_product_attention(q, k, v)
        o = o.transpose(1, 2).reshape(b, s, -1)
        x = x + self.proj_out(o) * g1
        h = self.norm2(x) * (1 + sc2) + s2
        return x + self.fc2(F.silu(self.fc1(h)) * self.fc3(h)) * g2


class PixelArtDiT(nn.Module):
    def __init__(self, dim: int = 768, n_layers: int = 24, n_heads: int = 16, mlp_ratio: float = 3.0,
                 patch_small: int = 1, patch_large: int = 2, large_from: int = 64, in_channels: int = 4,
                 text_len: int = 96, enc_dim: int = 2048) -> None:
        super().__init__()
        self.dim, self.n_heads = dim, n_heads
        self.patch_small, self.patch_large, self.large_from = patch_small, patch_large, large_from
        self.in_channels, self.text_len, self.enc_dim = in_channels, text_len, enc_dim
        patch_set = sorted({patch_small, patch_large})
        self.x_projs = nn.ModuleDict({str(p): nn.Linear(in_channels * p * p, dim, bias=False) for p in patch_set})
        self.outs = nn.ModuleDict({str(p): nn.Linear(dim, in_channels * p * p) for p in patch_set})
        self.res_emb = nn.Embedding(len(SIZES), dim)
        self.txt_norm = RMSNorm(enc_dim)
        self.txt_proj = nn.Linear(enc_dim, dim, bias=False)
        self.pad_emb = nn.Parameter(torch.zeros(dim))
        self.null_txt = nn.Parameter(torch.zeros(text_len, dim))
        self.time_mlp = nn.Sequential(nn.Linear(dim, dim), nn.SiLU(), nn.Linear(dim, dim))
        self.mod = nn.Linear(dim, 6 * dim)
        self.blocks = nn.ModuleList([DiTBlock(dim, n_heads, int(dim * mlp_ratio)) for _ in range(n_layers)])
        self.norm_out = RMSNorm(dim)
        self._rope: dict[Any, tuple[torch.Tensor, torch.Tensor]] = {}

    def patch_for(self, size: int) -> int:
        return self.patch_large if size >= self.large_from else self.patch_small

    def forward(self, x: torch.Tensor, t: torch.Tensor, txt: torch.Tensor, txt_mask: torch.Tensor,
                drop: torch.Tensor | None = None) -> torch.Tensor:
        b, _, h, w = x.shape
        if h not in SIZES:
            raise ValueError(f"unsupported size {h}")
        p = self.patch_for(h)
        proj = self.x_projs[str(p)]
        nh, nw = h // p, w // p
        img = x.reshape(b, self.in_channels, nh, p, nw, p).permute(0, 2, 4, 1, 3, 5).reshape(b, nh * nw, -1)
        img = proj(img.to(proj.weight.dtype))
        txt = self.txt_proj(self.txt_norm(txt.to(self.txt_proj.weight.dtype)))
        mask = txt_mask.bool()
        txt = torch.where(mask.unsqueeze(-1), txt, self.pad_emb)
        if drop is not None:
            d = drop.bool()
            txt = torch.where(d.view(b, 1, 1), self.null_txt.unsqueeze(0), txt)
            mask = torch.where(d.view(b, 1), torch.ones_like(mask), mask)
        seq = torch.cat([txt, img], dim=1)
        t_emb = timestep_embedding(t * 1000.0, self.dim).to(self.time_mlp[0].weight.dtype)
        keep = mask.unsqueeze(-1).to(txt.dtype)
        pooled = (txt * keep).sum(dim=1) / keep.sum(dim=1).clamp(min=1.0)
        cond = self.time_mlp(t_emb) + pooled + self.res_emb.weight[SIZES.index(h)]
        mod = self.mod(F.silu(cond)).view(b, 6, 1, self.dim).unbind(1)
        key = (nh, str(x.device), p)
        if key not in self._rope:
            self._rope[key] = build_rope(nh, self.text_len, self.dim // self.n_heads, x.device, p)
        cos, sin = self._rope[key]
        hdn = seq
        for blk in self.blocks:
            hdn = blk(hdn, cos, sin, mod)
        hdn = self.norm_out(hdn)[:, self.text_len:]
        out = self.outs[str(p)](hdn)
        return out.reshape(b, nh, nw, self.in_channels, p, p).permute(0, 3, 1, 4, 2, 5).reshape(
            b, self.in_channels, nh * p, nw * p)


# --------------------------------------------------------------------------------- encoder
class Qwen3Attention(nn.Module):
    def __init__(self, hidden: int, n_heads: int, n_kv: int, head_dim: int, eps: float) -> None:
        super().__init__()
        self.n_heads, self.n_kv, self.head_dim = n_heads, n_kv, head_dim
        self.q_proj = nn.Linear(hidden, n_heads * head_dim, bias=False)
        self.k_proj = nn.Linear(hidden, n_kv * head_dim, bias=False)
        self.v_proj = nn.Linear(hidden, n_kv * head_dim, bias=False)
        self.o_proj = nn.Linear(n_heads * head_dim, hidden, bias=False)
        self.q_norm = RMSNorm(head_dim, eps)
        self.k_norm = RMSNorm(head_dim, eps)

    def forward(self, x: torch.Tensor, cos: torch.Tensor, sin: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
        b, s, _ = x.shape
        q = self.q_norm(self.q_proj(x).view(b, s, self.n_heads, self.head_dim)).transpose(1, 2)
        k = self.k_norm(self.k_proj(x).view(b, s, self.n_kv, self.head_dim)).transpose(1, 2)
        v = self.v_proj(x).view(b, s, self.n_kv, self.head_dim).transpose(1, 2)
        q = q * cos + rotate_half(q) * sin
        k = k * cos + rotate_half(k) * sin
        rep = self.n_heads // self.n_kv
        k = k.repeat_interleave(rep, dim=1)
        v = v.repeat_interleave(rep, dim=1)
        o = F.scaled_dot_product_attention(q, k, v, attn_mask=mask, is_causal=False)
        return self.o_proj(o.transpose(1, 2).reshape(b, s, -1))


class Qwen3Layer(nn.Module):
    def __init__(self, cfg: dict[str, Any]) -> None:
        super().__init__()
        hd = cfg.get("head_dim") or cfg["hidden_size"] // cfg["num_attention_heads"]
        eps = cfg.get("rms_norm_eps", 1e-6)
        self.self_attn = Qwen3Attention(cfg["hidden_size"], cfg["num_attention_heads"],
                                        cfg["num_key_value_heads"], hd, eps)
        self.mlp = nn.Module()
        self.mlp.gate_proj = nn.Linear(cfg["hidden_size"], cfg["intermediate_size"], bias=False)
        self.mlp.up_proj = nn.Linear(cfg["hidden_size"], cfg["intermediate_size"], bias=False)
        self.mlp.down_proj = nn.Linear(cfg["intermediate_size"], cfg["hidden_size"], bias=False)
        self.input_layernorm = RMSNorm(cfg["hidden_size"], eps)
        self.post_attention_layernorm = RMSNorm(cfg["hidden_size"], eps)

    def forward(self, x: torch.Tensor, cos: torch.Tensor, sin: torch.Tensor, mask: torch.Tensor) -> torch.Tensor:
        x = x + self.self_attn(self.input_layernorm(x), cos, sin, mask)
        h = self.post_attention_layernorm(x)
        return x + self.mlp.down_proj(F.silu(self.mlp.gate_proj(h)) * self.mlp.up_proj(h))


class BidirectionalQwen3Encoder(nn.Module):
    """voyage-4-nano: Qwen3 body with full (non-causal) attention + linear projection head."""

    def __init__(self, cfg: dict[str, Any]) -> None:
        super().__init__()
        self.cfg = cfg
        self.model = nn.Module()
        self.model.embed_tokens = nn.Embedding(cfg["vocab_size"], cfg["hidden_size"])
        self.model.layers = nn.ModuleList([Qwen3Layer(cfg) for _ in range(cfg["num_hidden_layers"])])
        self.model.norm = RMSNorm(cfg["hidden_size"], cfg.get("rms_norm_eps", 1e-6))
        self.linear = nn.Linear(cfg["hidden_size"], cfg["num_labels"], bias=False)
        self.head_dim = cfg.get("head_dim") or cfg["hidden_size"] // cfg["num_attention_heads"]
        self.theta = float(cfg.get("rope_theta", 1_000_000))

    def forward(self, input_ids: torch.Tensor, attention_mask: torch.Tensor) -> torch.Tensor:
        b, s = input_ids.shape
        x = self.model.embed_tokens(input_ids)
        pos = torch.arange(s, device=x.device, dtype=torch.float32)
        inv = 1.0 / (self.theta ** (torch.arange(0, self.head_dim, 2, device=x.device, dtype=torch.float32)
                                    / self.head_dim))
        freqs = pos[:, None] * inv[None, :]
        emb = torch.cat([freqs, freqs], dim=-1)
        cos, sin = emb.cos().to(x.dtype)[None, None], emb.sin().to(x.dtype)[None, None]
        mask = attention_mask.bool()[:, None, None, :]  # keys only; queries attend to every real token
        for layer in self.model.layers:
            x = layer(x, cos, sin, mask)
        x = self.model.norm(x)
        return self.linear(x)

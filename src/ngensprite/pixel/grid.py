"""Pixel grid detection, reconstruction and pixel-aware downsampling.

Diffusion models emit "fake pixel art": large images where each logical pixel is an approximately
uniform block whose borders are blurred and slightly irregular. Reconstruction recovers the
logical grid and collapses each block to exactly one colour.
"""

from __future__ import annotations

from dataclasses import dataclass

import numpy as np

from .palette import kmeans_palette, map_to_palette, rgb_to_oklab


@dataclass(frozen=True)
class GridEstimate:
    scale_x: float
    scale_y: float
    offset_x: float
    offset_y: float
    confidence: float

    @property
    def is_native(self) -> bool:
        return self.scale_x <= 1.05 and self.scale_y <= 1.05


def _edge_profile(rgba: np.ndarray, axis: int) -> np.ndarray:
    lab = rgb_to_oklab(rgba[..., :3]).astype(np.float32)
    a = rgba[..., 3:4].astype(np.float32) / 255.0
    feat = np.concatenate([lab * 4.0, a], axis=-1)
    d = np.abs(np.diff(feat, axis=1 - axis)).sum(-1)  # axis=0 -> columns (x), uses diff along x
    prof = d.sum(axis=0) if axis == 0 else d.sum(axis=1)
    return prof.astype(np.float64)


def _score_period(profile: np.ndarray, period: float) -> tuple[float, float]:
    """Return (score, best_offset) for edges aligned to a lattice with the given period."""
    n = len(profile)
    total = profile.sum() + 1e-9
    best = (0.0, 0.0)
    steps = max(4, int(round(period * 2)))
    for k in range(steps):
        off = period * k / steps
        pos = np.arange(off - 1, n, period)
        pos = pos[(pos >= 0) & (pos < n)]
        if len(pos) < 2:
            continue
        idx = np.round(pos).astype(int)
        idx = np.clip(idx, 0, n - 1)
        # tolerate +-1 px jitter at block borders
        hits = np.maximum.reduce([profile[np.clip(idx + j, 0, n - 1)] for j in (-1, 0, 1)])
        # expected fraction of edge energy on lattice for random edges = 3/period
        frac = hits.sum() / total
        baseline = min(1.0, 3.0 / period)
        score = (frac - baseline) / (1 - baseline + 1e-9)
        if score > best[0]:
            best = (score, off)
    return best


def detect_grid(rgba: np.ndarray, min_scale: float = 2.0, max_scale: float = 64.0) -> GridEstimate:
    """Estimate the logical pixel size of an up-scaled pixel-art image.

    Tests fractional candidate periods (diffusion grids are rarely integral) and returns the
    smallest period whose lattice explains most edge energy.
    """
    h, w = rgba.shape[:2]
    if min(h, w) < 8:
        return GridEstimate(1, 1, 0, 0, 1.0)
    res = []
    for axis, length in ((0, w), (1, h)):
        prof = _edge_profile(rgba, axis)
        if prof.sum() <= 1e-6:
            res.append((1.0, 0.0, 0.0))
            continue
        hi = min(max_scale, length / 4)
        cands = np.unique(np.round(np.concatenate([np.arange(min_scale, hi, 0.25)]), 2))
        scored = [(p, *_score_period(prof, p)) for p in cands]
        if not scored:
            res.append((1.0, 0.0, 0.0))
            continue
        top = max(s for _, s, _ in scored)
        if top < 0.25:
            res.append((1.0, 0.0, top))
            continue
        # prefer the smallest period that is nearly as good as the best (multiples also score high)
        for p, s, off in scored:
            if s >= top * 0.85:
                res.append((p, off, s))
                break
    (sx, ox, cx), (sy, oy, cy) = res
    if sx == 1.0 or sy == 1.0:
        s = max(sx, sy)
        sx = sy = s
    return GridEstimate(sx, sy, ox, oy, float(min(cx, cy)) if sx > 1 else 1.0)


def downsample_blocks(
    rgba: np.ndarray,
    out_w: int,
    out_h: int,
    max_colors: int | None = None,
    palette_rgb: np.ndarray | None = None,
    seed: int = 0,
    center_weight: float = 2.0,
) -> np.ndarray:
    """Pixel-aware downsampling: quantize first, then pick each cell's dominant colour.

    Each output pixel is the weighted mode of the source pixels inside its cell, with pixels near
    the cell centre weighted higher (block borders are where diffusion blur lives). Unlike
    area-averaging this never invents in-between colours, so edges stay crisp.
    """
    src_h, src_w = rgba.shape[:2]
    if (src_w, src_h) == (out_w, out_h):
        img = rgba.copy()
        if palette_rgb is not None:
            return map_to_palette(img, palette_rgb)
        return img
    work = rgba.copy()
    alpha = work[..., 3]
    opaque = work.reshape(-1, 4)[alpha.reshape(-1) > 127, :3]
    if palette_rgb is None:
        k = max_colors or 64
        k = min(max(k * 2, 16), 256)  # over-segment; final quantization happens later
        palette_rgb = kmeans_palette(opaque, k, seed=seed) if len(opaque) else np.zeros((1, 3), np.uint8)
    work = map_to_palette(work, palette_rgb) if len(opaque) else work
    # colour id per pixel; transparent pixels get id = len(palette)
    flat = work.reshape(-1, 4)
    pal_ids = {tuple(c): i for i, c in enumerate(palette_rgb.tolist())}
    ids = np.full(flat.shape[0], len(palette_rgb), dtype=np.int64)
    op = flat[:, 3] > 127
    if op.any():
        keys = flat[op, :3].astype(np.int64)
        uniq, inv = np.unique(keys, axis=0, return_inverse=True)
        lut = np.array([pal_ids.get(tuple(u), 0) for u in uniq.tolist()], dtype=np.int64)
        ids[op] = lut[inv.reshape(-1)]
    ids = ids.reshape(src_h, src_w)
    nlab = len(palette_rgb) + 1

    xs = np.linspace(0, src_w, out_w + 1)
    ys = np.linspace(0, src_h, out_h + 1)
    out = np.zeros((out_h, out_w, 4), dtype=np.uint8)
    for j in range(out_h):
        y0, y1 = int(np.floor(ys[j])), max(int(np.ceil(ys[j + 1])), int(np.floor(ys[j])) + 1)
        cy = (ys[j] + ys[j + 1]) / 2
        hy = max((ys[j + 1] - ys[j]) / 2, 0.5)
        wy = 1 + center_weight * (1 - np.abs((np.arange(y0, y1) + 0.5 - cy) / hy)).clip(0, 1)
        for i in range(out_w):
            x0, x1 = int(np.floor(xs[i])), max(int(np.ceil(xs[i + 1])), int(np.floor(xs[i])) + 1)
            cx = (xs[i] + xs[i + 1]) / 2
            hx = max((xs[i + 1] - xs[i]) / 2, 0.5)
            wx = 1 + center_weight * (1 - np.abs((np.arange(x0, x1) + 0.5 - cx) / hx)).clip(0, 1)
            cell = ids[y0:y1, x0:x1]
            wts = (wy[: cell.shape[0], None] * wx[None, : cell.shape[1]]).ravel()
            votes = np.bincount(cell.ravel(), weights=wts, minlength=nlab)
            win = int(votes.argmax())
            if win == nlab - 1:
                out[j, i] = (0, 0, 0, 0)
            else:
                out[j, i, :3] = palette_rgb[win]
                out[j, i, 3] = 255
    # graded alpha: carry mean alpha for opaque cells when source alpha is graded
    return out


def reconstruct_grid(rgba: np.ndarray, est: GridEstimate, **kw: object) -> np.ndarray:
    """Collapse an up-scaled image to its detected logical resolution."""
    h, w = rgba.shape[:2]
    if est.is_native:
        return rgba.copy()
    ox, oy = int(round(est.offset_x)) % max(1, int(est.scale_x)), int(round(est.offset_y)) % max(
        1, int(est.scale_y)
    )
    crop = rgba[oy:, ox:]
    out_w = max(1, int(round(crop.shape[1] / est.scale_x)))
    out_h = max(1, int(round(crop.shape[0] / est.scale_y)))
    return downsample_blocks(crop, out_w, out_h, **kw)  # type: ignore[arg-type]


def is_single_color_per_cell(rgba: np.ndarray, scale: int) -> bool:
    """True when an image is an exact integer nearest-neighbour upscale (used by the validator)."""
    h, w = rgba.shape[:2]
    if scale <= 1 or h % scale or w % scale:
        return scale <= 1
    blocks = rgba.reshape(h // scale, scale, w // scale, scale, 4)
    ref = blocks[:, :1, :, :1, :]
    return bool((blocks == ref).all())

"""Outline, dithering, seamless tiles, frame alignment and sprite-sheet packing."""

from __future__ import annotations

from typing import Any

import numpy as np

from .background import bbox
from .palette import hex_to_rgb, nearest_index, rgb_to_oklab, sort_palette

BAYER4 = np.array([[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]], dtype=np.float64) / 16.0


def add_outline(rgba: np.ndarray, color: str | None = None, palette_rgb: np.ndarray | None = None) -> np.ndarray:
    """Draw a 1px outline on transparent pixels 4-adjacent to the opaque silhouette.

    Default colour is the darkest palette/image colour, which keeps the outline inside the palette.
    """
    out = rgba.copy()
    op = out[..., 3] > 0
    if not op.any() or op.all():
        return out
    if color:
        c = hex_to_rgb([color])[0]
    else:
        src = palette_rgb if palette_rgb is not None and len(palette_rgb) else np.unique(
            out[op][:, :3], axis=0
        )
        c = sort_palette(src)[0]
    nb = np.zeros_like(op)
    nb[1:, :] |= op[:-1, :]
    nb[:-1, :] |= op[1:, :]
    nb[:, 1:] |= op[:, :-1]
    nb[:, :-1] |= op[:, 1:]
    ring = nb & ~op
    out[ring, :3] = c
    out[ring, 3] = 255
    return out


def dither(rgba: np.ndarray, palette_rgb: np.ndarray, mode: str) -> np.ndarray:
    """Dither opaque pixels to the palette (``ordered`` Bayer 4x4 or ``floyd-steinberg``)."""
    if mode == "none" or len(palette_rgb) == 0:
        return rgba
    out = rgba.copy()
    h, w = out.shape[:2]
    op = out[..., 3] > 0
    if mode == "ordered":
        # spread = typical distance between palette neighbours in RGB
        pal = palette_rgb.astype(np.float64)
        d = np.sqrt(((pal[:, None] - pal[None]) ** 2).sum(-1))
        d[d == 0] = np.inf
        spread = float(np.median(d.min(1))) if len(pal) > 1 else 0.0
        thr = (BAYER4[np.arange(h)[:, None] % 4, np.arange(w)[None, :] % 4] - 0.5) * spread
        src = out[..., :3].astype(np.float64) + thr[..., None]
        src = np.clip(src, 0, 255).astype(np.uint8)
        idx = nearest_index(src[op], palette_rgb)
        out[op, :3] = palette_rgb[idx]
        return out
    if mode == "floyd-steinberg":
        buf = out[..., :3].astype(np.float64)
        pal = palette_rgb.astype(np.float64)
        pal_lab = rgb_to_oklab(palette_rgb).astype(np.float64)
        for y in range(h):
            for x in range(w):
                if not op[y, x]:
                    continue
                old = np.clip(buf[y, x], 0, 255)
                lab = rgb_to_oklab(old[None])[0]
                k = int(((pal_lab - lab) ** 2).sum(1).argmin())
                new = pal[k]
                buf[y, x] = new
                err = old - new
                for dy, dx, f in ((0, 1, 7 / 16), (1, -1, 3 / 16), (1, 0, 5 / 16), (1, 1, 1 / 16)):
                    ny, nx = y + dy, x + dx
                    if 0 <= ny < h and 0 <= nx < w and op[ny, nx]:
                        buf[ny, nx] += err * f
        out[..., :3] = np.clip(buf, 0, 255).astype(np.uint8)
        return out
    raise ValueError(f"unknown dither mode {mode!r}")


def make_seamless(rgba: np.ndarray) -> np.ndarray:
    """Make an image tile seamlessly by cross-fading with its half-offset copy near the borders.

    The result contains blended colours, so callers re-quantize afterwards.
    """
    h, w = rgba.shape[:2]
    a = rgba.astype(np.float64)
    b = np.roll(np.roll(a, h // 2, axis=0), w // 2, axis=1)
    yy = np.minimum(np.arange(h), h - 1 - np.arange(h)) / max(1, h / 2 - 1)
    xx = np.minimum(np.arange(w), w - 1 - np.arange(w)) / max(1, w / 2 - 1)
    wa = np.clip(np.minimum(yy[:, None], xx[None, :]) * 2.0, 0, 1)  # 1 in centre, 0 on borders
    out = a * wa[..., None] + b * (1 - wa[..., None])
    return np.clip(np.round(out), 0, 255).astype(np.uint8)


def tile_continuity(rgba: np.ndarray) -> float:
    """Wrap-around seam discontinuity relative to interior pixel boundaries (lower is better).

    Each row/column boundary gets a mean OKLab+alpha difference. The wrap seam is compared with the
    strongest interior boundary of the same orientation ("the seam is no worse than any edge already
    inside the tile"), so regular structure such as mortar lines or plank seams is not mistaken for a
    seam. <= ~1.0 means seamless.
    """
    lab = rgb_to_oklab(rgba[..., :3]).astype(np.float64)
    alpha = rgba[..., 3:4].astype(np.float64) / 255.0
    f = np.concatenate([lab, alpha], -1)
    col_bounds = np.abs(np.diff(f, axis=1)).sum(-1).mean(axis=0)  # per vertical boundary
    row_bounds = np.abs(np.diff(f, axis=0)).sum(-1).mean(axis=1)  # per horizontal boundary
    seam_x = np.abs(f[:, 0] - f[:, -1]).sum(-1).mean()
    seam_y = np.abs(f[0, :] - f[-1, :]).sum(-1).mean()
    ref_x = float(col_bounds.max()) if len(col_bounds) else 0.0
    ref_y = float(row_bounds.max()) if len(row_bounds) else 0.0
    eps = 1e-3
    return float(max(seam_x / (ref_x + eps), seam_y / (ref_y + eps)))


def align_frames(frames: list[np.ndarray], anchor: str = "bottom-center") -> list[np.ndarray]:
    """Align frame contents to a shared anchor so animation does not jitter.

    All frames must share dimensions. Content is translated (never resampled).
    """
    if not frames:
        return frames
    h, w = frames[0].shape[:2]
    for f in frames:
        if f.shape[:2] != (h, w):
            raise ValueError("all frames must share dimensions")
    boxes = [bbox(f) for f in frames]
    valid = [b for b in boxes if b]
    if not valid:
        return [f.copy() for f in frames]
    ref_bottom = int(np.median([b[3] for b in valid]))
    ref_cx = float(np.median([(b[0] + b[2]) / 2 for b in valid]))
    out = []
    for f, b in zip(frames, boxes, strict=True):
        if b is None:
            out.append(f.copy())
            continue
        dy = ref_bottom - b[3] if anchor.startswith("bottom") else 0
        dx = int(round(ref_cx - (b[0] + b[2]) / 2))
        g = np.zeros_like(f)
        ys0, ys1 = max(0, dy), min(h, h + dy)
        xs0, xs1 = max(0, dx), min(w, w + dx)
        g[ys0:ys1, xs0:xs1] = f[ys0 - dy : ys1 - dy, xs0 - dx : xs1 - dx]
        out.append(g)
    return out


def frame_consistency(frames: list[np.ndarray]) -> dict[str, float]:
    """Metrics for animation frames: dimension match, anchor drift and palette overlap."""
    if not frames:
        return {}
    dims_ok = float(all(f.shape == frames[0].shape for f in frames))
    boxes = [bbox(f) for f in frames]
    valid = [b for b in boxes if b]
    drift = 0.0
    if len(valid) > 1:
        bottoms = np.array([b[3] for b in valid])
        cxs = np.array([(b[0] + b[2]) / 2 for b in valid])
        drift = float(max(bottoms.max() - bottoms.min(), cxs.max() - cxs.min()))
    pals = [set(map(tuple, np.unique(f[f[..., 3] > 0][:, :3], axis=0).tolist())) for f in frames]
    union = set().union(*pals) if pals else set()
    inter = set.intersection(*pals) if pals and all(pals) else set()
    overlap = len(inter) / len(union) if union else 1.0
    return {"dimensions_match": dims_ok, "anchor_drift_px": drift, "palette_overlap": overlap}


def pack_sheet(
    frames: list[np.ndarray], columns: int | None = None, names: list[str] | None = None,
    image_name: str = "sheet.png", duration_ms: int = 100,
) -> tuple[np.ndarray, dict[str, Any]]:
    """Pack equally sized frames into a grid sheet plus an Aseprite-compatible JSON (hash) atlas."""
    if not frames:
        raise ValueError("no frames")
    fh, fw = frames[0].shape[:2]
    n = len(frames)
    cols = columns or int(np.ceil(np.sqrt(n)))
    rows = int(np.ceil(n / cols))
    sheet = np.zeros((rows * fh, cols * fw, 4), dtype=np.uint8)
    atlas_frames: dict[str, Any] = {}
    for i, f in enumerate(frames):
        if f.shape[:2] != (fh, fw):
            raise ValueError("all frames must share dimensions")
        r, c = divmod(i, cols)
        sheet[r * fh : (r + 1) * fh, c * fw : (c + 1) * fw] = f
        key = names[i] if names else f"frame {i}"
        atlas_frames[key] = {
            "frame": {"x": c * fw, "y": r * fh, "w": fw, "h": fh},
            "rotated": False,
            "trimmed": False,
            "spriteSourceSize": {"x": 0, "y": 0, "w": fw, "h": fh},
            "sourceSize": {"w": fw, "h": fh},
            "duration": duration_ms,
        }
    atlas = {
        "frames": atlas_frames,
        "meta": {
            "app": "https://github.com/ngensprite/ngensprite",
            "version": "1",
            "image": image_name,
            "format": "RGBA8888",
            "size": {"w": cols * fw, "h": rows * fh},
            "scale": "1",
            "frameTags": [{"name": "all", "from": 0, "to": n - 1, "direction": "forward"}],
        },
    }
    return sheet, atlas


def split_sheet(sheet: np.ndarray, frame_w: int, frame_h: int, count: int | None = None) -> list[np.ndarray]:
    h, w = sheet.shape[:2]
    cols, rows = w // frame_w, h // frame_h
    frames = []
    for r in range(rows):
        for c in range(cols):
            if count is not None and len(frames) >= count:
                return frames
            frames.append(sheet[r * frame_h : (r + 1) * frame_h, c * frame_w : (c + 1) * frame_w].copy())
    return frames

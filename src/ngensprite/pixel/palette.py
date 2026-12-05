"""Palette presets, perceptual colour math, extraction and mapping.

All colour distances are computed in OKLab, which tracks perceived difference far better than RGB
for small palettes.
"""

from __future__ import annotations

import numpy as np

PRESETS: dict[str, list[str]] = {
    "pico-8": [
        "#000000", "#1d2b53", "#7e2553", "#008751", "#ab5236", "#5f574f", "#c2c3c7", "#fff1e8",
        "#ff004d", "#ffa300", "#ffec27", "#00e436", "#29adff", "#83769c", "#ff77a8", "#ffccaa",
    ],
    "gameboy": ["#0f380f", "#306230", "#8bac0f", "#9bbc0f"],
    "sweetie-16": [
        "#1a1c2c", "#5d275d", "#b13e53", "#ef7d57", "#ffcd75", "#a7f070", "#38b764", "#257179",
        "#29366f", "#3b5dc9", "#41a6f6", "#73eff7", "#f4f4f4", "#94b0c2", "#566c86", "#333c57",
    ],
    "db16": [
        "#140c1c", "#442434", "#30346d", "#4e4a4e", "#854c30", "#346524", "#d04648", "#757161",
        "#597dce", "#d27d2c", "#8595a1", "#6daa2c", "#d2aa99", "#6dc2ca", "#dad45e", "#deeed6",
    ],
    "endesga-32": [
        "#be4a2f", "#d77643", "#ead4aa", "#e4a672", "#b86f50", "#733e39", "#3e2731", "#a22633",
        "#e43b44", "#f77622", "#feae34", "#fee761", "#63c74d", "#3e8948", "#265c42", "#193c3e",
        "#124e89", "#0099db", "#2ce8f5", "#ffffff", "#c0cbdc", "#8b9bb4", "#5a6988", "#3a4466",
        "#262b44", "#181425", "#ff0044", "#68386c", "#b55088", "#f6757a", "#e8b796", "#c28569",
    ],
    "grayscale-4": ["#000000", "#555555", "#aaaaaa", "#ffffff"],
    "1-bit": ["#000000", "#ffffff"],
}


def hex_to_rgb(colors: list[str]) -> np.ndarray:
    out = np.zeros((len(colors), 3), dtype=np.uint8)
    for i, c in enumerate(colors):
        c = c.lstrip("#")
        out[i] = (int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16))
    return out


def rgb_to_hex(rgb: np.ndarray) -> list[str]:
    return [f"#{int(r):02x}{int(g):02x}{int(b):02x}" for r, g, b in np.asarray(rgb).reshape(-1, 3)]


def resolve_palette(palette: list[str] | None, preset: str | None) -> np.ndarray | None:
    if palette:
        return hex_to_rgb(palette)
    if preset:
        key = preset.lower()
        if key not in PRESETS:
            raise ValueError(f"unknown palette preset {preset!r}; available: {', '.join(sorted(PRESETS))}")
        return hex_to_rgb(PRESETS[key])
    return None


def _srgb_to_linear(c: np.ndarray) -> np.ndarray:
    c = c / 255.0
    return np.where(c <= 0.04045, c / 12.92, ((c + 0.055) / 1.055) ** 2.4)


def rgb_to_oklab(rgb: np.ndarray) -> np.ndarray:
    """Convert (..., 3) uint8/float sRGB to OKLab float32."""
    lin = _srgb_to_linear(np.asarray(rgb, dtype=np.float64))
    m1 = np.array(
        [[0.4122214708, 0.5363325363, 0.0514459929],
         [0.2119034982, 0.6806995451, 0.1073969566],
         [0.0883024619, 0.2817188376, 0.6299787005]]
    )
    lms = lin @ m1.T
    lms = np.cbrt(lms)
    m2 = np.array(
        [[0.2104542553, 0.7936177850, -0.0040720468],
         [1.9779984951, -2.4285922050, 0.4505937099],
         [0.0259040371, 0.7827717662, -0.8086757660]]
    )
    return (lms @ m2.T).astype(np.float32)


def nearest_index(colors_rgb: np.ndarray, palette_rgb: np.ndarray) -> np.ndarray:
    """Index of the perceptually nearest palette entry for each colour (N,3) -> (N,)."""
    if len(colors_rgb) == 0:
        return np.zeros(0, dtype=np.int64)
    a = rgb_to_oklab(colors_rgb)
    b = rgb_to_oklab(palette_rgb)
    out = np.empty(len(a), dtype=np.int64)
    chunk = 65536
    for s in range(0, len(a), chunk):
        d = ((a[s : s + chunk, None, :] - b[None, :, :]) ** 2).sum(-1)
        out[s : s + chunk] = d.argmin(1)
    return out


def map_to_palette(rgba: np.ndarray, palette_rgb: np.ndarray) -> np.ndarray:
    """Map every opaque pixel to its nearest palette colour (alpha preserved)."""
    out = rgba.copy()
    flat = out.reshape(-1, 4)
    mask = flat[:, 3] > 0
    if not mask.any():
        return out
    uniq, inv = np.unique(flat[mask, :3], axis=0, return_inverse=True)
    idx = nearest_index(uniq, palette_rgb)
    flat[mask, :3] = palette_rgb[idx][inv.reshape(-1)]
    return out


def unique_colors(rgba: np.ndarray, include_transparent: bool = False) -> np.ndarray:
    flat = rgba.reshape(-1, 4)
    if not include_transparent:
        flat = flat[flat[:, 3] > 0]
    if len(flat) == 0:
        return np.zeros((0, 3), dtype=np.uint8)
    return np.unique(flat[:, :3], axis=0)


def kmeans_palette(
    colors_rgb: np.ndarray, k: int, weights: np.ndarray | None = None, seed: int = 0, iters: int = 24
) -> np.ndarray:
    """Weighted k-means in OKLab with k-means++ init. Returns (<=k, 3) uint8 RGB centroids.

    Centroids are snapped to the closest real input colour so the palette only contains colours
    that actually appear in the source (keeps hues crisp, avoids muddy averages).
    """
    colors_rgb = np.asarray(colors_rgb, dtype=np.uint8).reshape(-1, 3)
    if weights is None:
        uniq, counts = np.unique(colors_rgb, axis=0, return_counts=True)
    else:
        uniq, counts = colors_rgb, np.asarray(weights, dtype=np.float64)
    if len(uniq) <= k:
        return uniq.astype(np.uint8)
    rng = np.random.default_rng(seed)
    if len(uniq) > 40000:
        sel = rng.choice(len(uniq), 40000, replace=False, p=counts / counts.sum())
        uniq, counts = uniq[sel], np.ones(len(sel))
    pts = rgb_to_oklab(uniq).astype(np.float64)
    w = counts.astype(np.float64)
    centers = [pts[int(np.argmax(w))]]
    d2 = ((pts - centers[0]) ** 2).sum(1)
    for _ in range(1, k):
        p = d2 * w
        if p.sum() <= 0:
            break
        i = rng.choice(len(pts), p=p / p.sum())
        centers.append(pts[i])
        d2 = np.minimum(d2, ((pts - pts[i]) ** 2).sum(1))
    c = np.array(centers)
    for _ in range(iters):
        dist = ((pts[:, None, :] - c[None, :, :]) ** 2).sum(-1)
        lab = dist.argmin(1)
        newc = c.copy()
        for j in range(len(c)):
            m = lab == j
            if m.any():
                newc[j] = (pts[m] * w[m, None]).sum(0) / w[m].sum()
        if np.allclose(newc, c, atol=1e-6):
            c = newc
            break
        c = newc
    # snap to nearest real colour
    snap = ((pts[None, :, :] - c[:, None, :]) ** 2).sum(-1).argmin(1)
    result = np.unique(uniq[snap], axis=0)
    return result.astype(np.uint8)


def quantize(rgba: np.ndarray, max_colors: int, seed: int = 0) -> tuple[np.ndarray, np.ndarray]:
    """Reduce opaque pixels to at most ``max_colors`` colours. Returns (image, palette)."""
    flat = rgba.reshape(-1, 4)
    opaque = flat[flat[:, 3] > 0, :3]
    if len(opaque) == 0:
        return rgba.copy(), np.zeros((0, 3), dtype=np.uint8)
    pal = kmeans_palette(opaque, max_colors, seed=seed)
    return map_to_palette(rgba, pal), pal


def sort_palette(palette_rgb: np.ndarray) -> np.ndarray:
    """Sort by perceived lightness (useful for display and ramps)."""
    if len(palette_rgb) == 0:
        return palette_rgb
    lab = rgb_to_oklab(palette_rgb)
    return palette_rgb[np.argsort(lab[:, 0], kind="stable")]

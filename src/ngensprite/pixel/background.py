"""Background removal and alpha cleanup."""

from __future__ import annotations

from collections import deque

import numpy as np

from .palette import rgb_to_oklab


def border_color(rgba: np.ndarray) -> tuple[np.ndarray, float]:
    """Dominant opaque border colour and the fraction of border pixels it covers."""
    top, bot = rgba[0], rgba[-1]
    left, right = rgba[1:-1, 0], rgba[1:-1, -1]
    border = np.concatenate([top, bot, left, right])
    op = border[border[:, 3] > 127]
    if len(op) == 0:
        return np.zeros(3, np.uint8), 0.0
    lab = rgb_to_oklab(op[:, :3])
    # cluster by coarse quantisation of OKLab
    keys = np.round(lab / np.array([0.04, 0.03, 0.03])).astype(np.int64)
    uniq, inv, counts = np.unique(keys, axis=0, return_inverse=True, return_counts=True)
    win = counts.argmax()
    members = op[inv.reshape(-1) == win, :3]
    return np.median(members, axis=0).astype(np.uint8), float(counts[win] / len(border))


def remove_background(
    rgba: np.ndarray, tolerance: float = 0.08, min_border_fraction: float = 0.35
) -> tuple[np.ndarray, bool]:
    """Flood-fill the border-connected background colour to transparent.

    Returns (image, removed). Only removes when one colour dominates the border, which avoids
    eating into subjects that touch the frame on busy backgrounds.
    """
    h, w = rgba.shape[:2]
    out = rgba.copy()
    if (out[..., 3] < 128).mean() > 0.2 and (out[0, :, 3] < 128).all():
        return out, False  # already transparent
    bg, frac = border_color(out)
    if frac < min_border_fraction:
        return out, False
    lab = rgb_to_oklab(out[..., :3])
    bg_lab = rgb_to_oklab(bg[None, :])[0]
    close = (np.sqrt(((lab - bg_lab) ** 2).sum(-1)) < tolerance) | (out[..., 3] < 128)
    seen = np.zeros((h, w), dtype=bool)
    q: deque[tuple[int, int]] = deque()
    for x in range(w):
        for y in (0, h - 1):
            if close[y, x] and not seen[y, x]:
                seen[y, x] = True
                q.append((y, x))
    for y in range(h):
        for x in (0, w - 1):
            if close[y, x] and not seen[y, x]:
                seen[y, x] = True
                q.append((y, x))
    while q:
        y, x = q.popleft()
        for dy, dx in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            ny, nx = y + dy, x + dx
            if 0 <= ny < h and 0 <= nx < w and close[ny, nx] and not seen[ny, nx]:
                seen[ny, nx] = True
                q.append((ny, nx))
    if seen.mean() > 0.998:  # nothing would remain: not a subject-on-background image
        return rgba.copy(), False
    out[seen] = 0
    return out, True


def binarize_alpha(rgba: np.ndarray, threshold: int = 128) -> np.ndarray:
    out = rgba.copy()
    a = out[..., 3]
    out[..., 3] = np.where(a >= threshold, 255, 0).astype(np.uint8)
    out[out[..., 3] == 0] = 0
    return out


def clean_alpha(rgba: np.ndarray, binary: bool = True, min_island: int = 1) -> np.ndarray:
    """Normalise transparency: binary (or graded) alpha, zeroed RGB under transparent pixels and
    removal of isolated opaque specks smaller than ``min_island`` pixels that touch nothing."""
    out = binarize_alpha(rgba) if binary else rgba.copy()
    out[out[..., 3] == 0] = 0
    if min_island > 0:
        op = out[..., 3] > 0
        h, w = op.shape
        if op.sum() > 4 * (min_island + 1):
            labels = _components(op)
            counts = np.bincount(labels.ravel())
            small = np.where(counts <= min_island)[0]
            small = small[small != 0]
            if len(small):
                out[np.isin(labels, small)] = 0
    return out


def _components(mask: np.ndarray) -> np.ndarray:
    """4-connected component labelling (0 = background)."""
    h, w = mask.shape
    labels = np.zeros((h, w), dtype=np.int32)
    cur = 0
    for y in range(h):
        for x in range(w):
            if mask[y, x] and labels[y, x] == 0:
                cur += 1
                labels[y, x] = cur
                stack = [(y, x)]
                while stack:
                    cy, cx = stack.pop()
                    for ny, nx in ((cy + 1, cx), (cy - 1, cx), (cy, cx + 1), (cy, cx - 1)):
                        if 0 <= ny < h and 0 <= nx < w and mask[ny, nx] and labels[ny, nx] == 0:
                            labels[ny, nx] = cur
                            stack.append((ny, nx))
    return labels


def bbox(rgba: np.ndarray) -> tuple[int, int, int, int] | None:
    """Bounding box (x0, y0, x1, y1) exclusive of opaque pixels."""
    ys, xs = np.nonzero(rgba[..., 3] > 0)
    if len(xs) == 0:
        return None
    return int(xs.min()), int(ys.min()), int(xs.max()) + 1, int(ys.max()) + 1

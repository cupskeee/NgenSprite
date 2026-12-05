"""Deterministic primitives for procedural pixel art.

CROSS-RUNTIME CONTRACT: this module is mirrored line-for-line by
``web/src/runtime/procedural/core.ts``. Both implementations must produce bit-identical output
for the same seed; ``tests/test_procedural_parity.py`` checks this through golden hashes.
Rules: use only the PRNG below, ``fround`` (round-half-up), floor/ceil, + - * / and sqrt. Never use
Python's ``round`` (banker's rounding) or transcendental functions.
"""

from __future__ import annotations

import math

M32 = 0xFFFFFFFF


def _imul(a: int, b: int) -> int:
    return (a * b) & M32


class Rng:
    """mulberry32 — identical to the TypeScript implementation."""

    def __init__(self, seed: int) -> None:
        self.s = seed & M32

    def next_u32(self) -> int:
        self.s = (self.s + 0x6D2B79F5) & M32
        t = self.s
        t = _imul(t ^ (t >> 15), t | 1)
        t ^= (t + _imul(t ^ (t >> 7), t | 61)) & M32
        t &= M32
        return (t ^ (t >> 14)) & M32

    def random(self) -> float:
        return self.next_u32() / 4294967296.0

    def int(self, lo: int, hi: int) -> int:
        """Inclusive range."""
        return lo + int(math.floor(self.random() * (hi - lo + 1)))

    def chance(self, p: float) -> bool:
        return self.random() < p

    def pick(self, seq: list):  # type: ignore[no-untyped-def]
        return seq[int(math.floor(self.random() * len(seq)))]


def fround(x: float) -> int:
    return int(math.floor(x + 0.5))


def hash_str(s: str) -> int:
    """FNV-1a 32-bit over UTF-8 bytes."""
    h = 0x811C9DC5
    for b in s.encode("utf-8"):
        h ^= b
        h = _imul(h, 0x01000193)
    return h


def hex_rgb(c: str) -> tuple[int, int, int]:
    c = c.lstrip("#")
    return int(c[0:2], 16), int(c[2:4], 16), int(c[4:6], 16)


RAMPS: dict[str, list[str]] = {
    "red": ["#5a1a26", "#9c2a33", "#d64b3c", "#f08a68"],
    "orange": ["#6b2e14", "#b0521c", "#e8862e", "#f8c26a"],
    "yellow": ["#6e5414", "#b39024", "#e8c840", "#fff07a"],
    "green": ["#1e4a2a", "#2f7a35", "#5bb04a", "#a6e07a"],
    "teal": ["#15434a", "#1f7a78", "#3cb8a8", "#8ae8d0"],
    "blue": ["#1c2a5e", "#2c4fa0", "#4a88d8", "#92c4f4"],
    "purple": ["#3a1e5a", "#6a35a0", "#9e5cd0", "#d29af0"],
    "pink": ["#6a1e4a", "#b03a78", "#e86aa8", "#f8aed2"],
    "brown": ["#3a2418", "#6a4228", "#9a6a3c", "#c89a60"],
    "gray": ["#2e3038", "#5a5e6a", "#8e94a0", "#c8ccd4"],
    "white": ["#7a8494", "#aab4c2", "#d6dce6", "#ffffff"],
    "black": ["#0e0e14", "#22222e", "#3a3a4a", "#5a5a6e"],
    "gold": ["#6a4a10", "#b08020", "#e8c040", "#fff0a0"],
    "silver": ["#4a5060", "#7c8494", "#b4bcc8", "#eef2f8"],
    "skin": ["#7a4a32", "#b87a58", "#e0a882", "#f8d0b0"],
}
OUTLINE = "#141018"
COLOR_WORDS = {
    "red": "red", "crimson": "red", "scarlet": "red", "ruby": "red", "fire": "orange", "orange": "orange",
    "yellow": "yellow", "lemon": "yellow", "green": "green", "emerald": "green", "forest": "green",
    "teal": "teal", "cyan": "teal", "aqua": "teal", "blue": "blue", "azure": "blue", "sapphire": "blue",
    "ice": "blue", "purple": "purple", "violet": "purple", "magic": "purple", "pink": "pink",
    "brown": "brown", "wooden": "brown", "wood": "brown", "gray": "gray", "grey": "gray", "stone": "gray",
    "white": "white", "snow": "white", "black": "black", "dark": "black", "shadow": "black",
    "gold": "gold", "golden": "gold", "silver": "silver", "iron": "silver", "steel": "silver",
}
RAMP_NAMES = ["red", "orange", "yellow", "green", "teal", "blue", "purple", "pink", "brown", "gray"]


def words(prompt: str) -> list[str]:
    out: list[str] = []
    cur = ""
    for ch in prompt.lower():
        if "a" <= ch <= "z":
            cur += ch
        else:
            if cur:
                out.append(cur)
            cur = ""
    if cur:
        out.append(cur)
    return out


def prompt_colors(prompt: str) -> list[str]:
    seen: list[str] = []
    for w in words(prompt):
        r = COLOR_WORDS.get(w)
        if r and r not in seen:
            seen.append(r)
    return seen


class Canvas:
    """RGBA canvas stored as a flat list of (r, g, b, a) tuples; (0,0,0,0) is transparent."""

    def __init__(self, w: int, h: int) -> None:
        self.w = w
        self.h = h
        self.px: list[tuple[int, int, int, int]] = [(0, 0, 0, 0)] * (w * h)

    def inside(self, x: int, y: int) -> bool:
        return 0 <= x < self.w and 0 <= y < self.h

    def get(self, x: int, y: int) -> tuple[int, int, int, int]:
        return self.px[y * self.w + x] if self.inside(x, y) else (0, 0, 0, 0)

    def set(self, x: int, y: int, c: tuple[int, int, int] | tuple[int, int, int, int]) -> None:
        if self.inside(x, y):
            self.px[y * self.w + x] = (c[0], c[1], c[2], 255 if len(c) == 3 else c[3])  # type: ignore[misc]

    def opaque(self, x: int, y: int) -> bool:
        return self.inside(x, y) and self.px[y * self.w + x][3] > 0

    def fill_rect(self, x0: int, y0: int, x1: int, y1: int, c: tuple[int, int, int]) -> None:
        for y in range(max(0, y0), min(self.h, y1)):
            for x in range(max(0, x0), min(self.w, x1)):
                self.set(x, y, c)

    def fill_ellipse(self, cx: float, cy: float, rx: float, ry: float, c: tuple[int, int, int]) -> None:
        if rx <= 0 or ry <= 0:
            return
        for y in range(max(0, int(math.floor(cy - ry))), min(self.h, int(math.ceil(cy + ry)) + 1)):
            for x in range(max(0, int(math.floor(cx - rx))), min(self.w, int(math.ceil(cx + rx)) + 1)):
                dx = (x + 0.5 - cx) / rx
                dy = (y + 0.5 - cy) / ry
                if dx * dx + dy * dy <= 1.0:
                    self.set(x, y, c)

    def line(self, x0: int, y0: int, x1: int, y1: int, c: tuple[int, int, int], thick: int = 1) -> None:
        dx = abs(x1 - x0)
        dy = -abs(y1 - y0)
        sx = 1 if x0 < x1 else -1
        sy = 1 if y0 < y1 else -1
        err = dx + dy
        while True:
            for oy in range(thick):
                for ox in range(thick):
                    self.set(x0 + ox, y0 + oy, c)
            if x0 == x1 and y0 == y1:
                break
            e2 = 2 * err
            if e2 >= dy:
                err += dy
                x0 += sx
            if e2 <= dx:
                err += dx
                y0 += sy

    def fill_poly(self, pts: list[tuple[float, float]], c: tuple[int, int, int]) -> None:
        """Even-odd scanline fill sampling pixel centres."""
        n = len(pts)
        for y in range(self.h):
            yc = y + 0.5
            xs: list[float] = []
            for i in range(n):
                ax, ay = pts[i]
                bx, by = pts[(i + 1) % n]
                if (ay <= yc < by) or (by <= yc < ay):
                    xs.append(ax + (yc - ay) * (bx - ax) / (by - ay))
            xs.sort()
            for k in range(0, len(xs) - 1, 2):
                for x in range(max(0, int(math.ceil(xs[k] - 0.5))), min(self.w, int(math.floor(xs[k + 1] - 0.5)) + 1)):
                    self.set(x, y, c)

    def shade(self, ramp: list[tuple[int, int, int]], base_index: int = 2) -> None:
        """Re-colour pixels that use ramp[base_index]: highlight top-left edges, shadow bottom-right."""
        base = ramp[base_index]
        src = list(self.px)
        for y in range(self.h):
            for x in range(self.w):
                p = src[y * self.w + x]
                if p[3] == 0 or (p[0], p[1], p[2]) != base:
                    continue
                up = y > 0 and src[(y - 1) * self.w + x][3] > 0
                left = x > 0 and src[y * self.w + x - 1][3] > 0
                down = y < self.h - 1 and src[(y + 1) * self.w + x][3] > 0
                right = x < self.w - 1 and src[y * self.w + x + 1][3] > 0
                if not up or not left:
                    self.set(x, y, ramp[min(len(ramp) - 1, base_index + 1)])
                elif not down or not right:
                    self.set(x, y, ramp[max(0, base_index - 1)])

    def outline(self, c: tuple[int, int, int]) -> None:
        src = [p[3] > 0 for p in self.px]
        for y in range(self.h):
            for x in range(self.w):
                if src[y * self.w + x]:
                    continue
                for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                    nx, ny = x + dx, y + dy
                    if 0 <= nx < self.w and 0 <= ny < self.h and src[ny * self.w + nx]:
                        self.set(x, y, c)
                        break

    def blit(self, other: Canvas, ox: int, oy: int) -> None:
        for y in range(other.h):
            for x in range(other.w):
                p = other.px[y * other.w + x]
                if p[3] > 0:
                    self.set(x + ox, y + oy, p)

    def to_bytes(self) -> bytes:
        out = bytearray()
        for p in self.px:
            out.extend(p)
        return bytes(out)


def ramp_rgb(name: str) -> list[tuple[int, int, int]]:
    return [hex_rgb(c) for c in RAMPS[name]]


def value_noise_periodic(rng: Rng, w: int, h: int, cell: int) -> list[float]:
    """Seamless value noise: lattice values wrap around, smoothstep interpolation, range [0,1)."""
    gw = max(1, w // cell)
    gh = max(1, h // cell)
    lat = [rng.random() for _ in range(gw * gh)]
    out = [0.0] * (w * h)
    for y in range(h):
        fy = y * gh / h
        y0 = int(math.floor(fy))
        ty = fy - y0
        ty = ty * ty * (3 - 2 * ty)
        for x in range(w):
            fx = x * gw / w
            x0 = int(math.floor(fx))
            tx = fx - x0
            tx = tx * tx * (3 - 2 * tx)
            a = lat[(y0 % gh) * gw + (x0 % gw)]
            b = lat[(y0 % gh) * gw + ((x0 + 1) % gw)]
            c = lat[((y0 + 1) % gh) * gw + (x0 % gw)]
            d = lat[((y0 + 1) % gh) * gw + ((x0 + 1) % gw)]
            top = a + (b - a) * tx
            bot = c + (d - c) * tx
            out[y * w + x] = top + (bot - top) * ty
    return out


def fbm_periodic(rng: Rng, w: int, h: int, base_cell: int, octaves: int = 3) -> list[float]:
    total = [0.0] * (w * h)
    amp = 1.0
    norm = 0.0
    cell = base_cell
    for _ in range(octaves):
        n = value_noise_periodic(rng, w, h, max(1, cell))
        for i in range(w * h):
            total[i] += n[i] * amp
        norm += amp
        amp *= 0.5
        cell = max(1, cell // 2)
    return [v / norm for v in total]

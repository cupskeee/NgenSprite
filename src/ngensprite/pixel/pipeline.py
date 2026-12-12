"""Pixel processing pipeline shared by AI, procedural and imported images.

Stages are chosen from the source image and the requested output contract; native-resolution
sources skip grid reconstruction entirely.
"""

from __future__ import annotations

from dataclasses import dataclass, field, replace

import numpy as np

from .background import clean_alpha, remove_background
from .effects import add_outline, dither, make_seamless
from .grid import GridEstimate, detect_grid, downsample_blocks
from .palette import map_to_palette, quantize, resolve_palette


@dataclass
class OutputContract:
    width: int
    height: int
    palette_rgb: np.ndarray | None = None
    max_colors: int | None = None
    transparent: bool = True
    alpha_mode: str = "binary"
    outline: bool = False
    outline_color: str | None = None
    dither: str = "none"
    seamless: bool = False
    remove_background: bool | None = None
    frames: int = 1
    columns: int = 0
    pixel_scale: int = 1
    """Each art pixel becomes pixel_scale x pixel_scale output pixels (final nearest-neighbour upscale)."""
    fit_subject: bool = False
    """Crop diffusion outputs to the isolated subject before downsampling (single-object sprites)."""
    """Sheet layout for multi-frame outputs (0 = all frames in one row)."""

    @property
    def cols(self) -> int:
        return self.columns or self.frames

    @property
    def total_w(self) -> int:
        return self.width * (self.cols if self.frames > 1 else 1)

    @property
    def total_h(self) -> int:
        if self.frames <= 1:
            return self.height
        return self.height * (-(-self.frames // self.cols))

    @property
    def color_limit(self) -> int | None:
        if self.palette_rgb is not None:
            return len(self.palette_rgb)
        return self.max_colors

    @classmethod
    def from_request(cls, req: object) -> OutputContract:
        p = req.processing  # type: ignore[attr-defined]
        pal = resolve_palette(getattr(req, "palette", None), getattr(req, "palette_preset", None))
        return cls(
            width=req.width,  # type: ignore[attr-defined]
            height=req.height,  # type: ignore[attr-defined]
            palette_rgb=pal,
            max_colors=getattr(req, "max_colors", None),
            transparent=req.transparent_background,  # type: ignore[attr-defined]
            alpha_mode=str(p.alpha_mode.value if hasattr(p.alpha_mode, "value") else p.alpha_mode),
            outline=p.outline,
            outline_color=p.outline_color,
            dither=str(p.dither.value if hasattr(p.dither, "value") else p.dither),
            seamless=p.seamless,
            remove_background=p.remove_background,
            frames=getattr(req, "frames", 1),
            pixel_scale=int(getattr(p, "pixel_scale", 1) or 1),
        )


@dataclass
class ProcessResult:
    image: np.ndarray
    stages: list[str] = field(default_factory=list)
    grid: GridEstimate | None = None
    palette_rgb: np.ndarray | None = None
    notes: list[str] = field(default_factory=list)


def _quantize_stage(img: np.ndarray, c: OutputContract, seed: int, res: ProcessResult) -> np.ndarray:
    if c.palette_rgb is not None:
        if c.dither != "none":
            img = dither(img, c.palette_rgb, c.dither)
            res.stages.append(f"dither:{c.dither}")
        img = map_to_palette(img, c.palette_rgb)
        res.palette_rgb = c.palette_rgb
        res.stages.append("palette-map")
    elif c.max_colors:
        opaque = img[img[..., 3] > 0]
        n = len(np.unique(opaque[:, :3], axis=0)) if len(opaque) else 0
        if n > c.max_colors:
            q, pal = quantize(img, c.max_colors, seed=seed)
            if c.dither != "none":
                q = dither(img, pal, c.dither)
                q = map_to_palette(q, pal)
                res.stages.append(f"dither:{c.dither}")
            img = q
            res.palette_rgb = pal
            res.stages.append(f"quantize:{c.max_colors}")
    return img


def frame_subject(img: np.ndarray, out_w: int, out_h: int, margin: float = 0.08) -> tuple[np.ndarray, tuple] | None:
    """Find a subject on a flat background (coarse pass) and crop the full-resolution image around it,
    keeping the target aspect ratio and a margin. Returns None when no isolated subject is found."""
    h, w = img.shape[:2]
    k = max(1, min(w // (out_w * 4), h // (out_h * 4)))
    if k < 2:
        return None
    small = img[::k, ::k]
    removed, ok = remove_background(small)
    if not ok:
        return None
    ys, xs = np.nonzero(removed[..., 3] > 0)
    if len(xs) < 4:
        return None
    x0, x1 = xs.min() * k, (xs.max() + 1) * k
    y0, y1 = ys.min() * k, (ys.max() + 1) * k
    bw, bh = x1 - x0, y1 - y0
    if bw * bh > 0.8 * w * h:
        return None  # subject already fills the frame
    # expand to the target aspect ratio with margin, clamp inside the image
    aspect = out_w / out_h
    cw = max(bw, bh * aspect) * (1 + 2 * margin)
    ch = cw / aspect
    cw, ch = min(cw, w), min(ch, h)
    cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
    left = int(max(0, min(w - cw, cx - cw / 2)))
    top = int(max(0, min(h - ch, cy - ch / 2)))
    crop = img[top:top + int(ch), left:left + int(cw)]
    if crop.shape[0] < out_h or crop.shape[1] < out_w:
        return None
    return crop, (left, top, int(cw), int(ch))


def process(
    src: np.ndarray, c: OutputContract, seed: int = 0, native: bool = False, auto_size: bool = False
) -> ProcessResult:
    """Run the pipeline. ``native`` marks sources already at logical resolution (procedural,
    LiliPixel); ``auto_size`` lets grid detection choose the output size (image conversion)."""
    ps = max(1, int(c.pixel_scale or 1))
    if ps > 1:
        # Snap, quantize and clean at the true art grid, then scale each art pixel to ps x ps.
        art = replace(c, width=max(1, c.width // ps), height=max(1, c.height // ps), pixel_scale=1)
        res = process(src, art, seed=seed, native=native, auto_size=auto_size)
        if auto_size:
            c.width, c.height = art.width * ps, art.height * ps
        res.image = np.repeat(np.repeat(res.image, ps, 0), ps, 1)
        res.stages.append(f"pixel-scale:x{ps}")
        return res
    res = ProcessResult(image=src)
    img = src.astype(np.uint8, copy=True)
    h, w = img.shape[:2]

    if auto_size:
        est = detect_grid(img)
        res.grid = est
        if not est.is_native and est.confidence > 0.3:
            c.width = max(1, int(round(w / est.scale_x)))
            c.height = max(1, int(round(h / est.scale_y)))
            res.stages.append(f"grid-detect:{est.scale_x:.2f}x{est.scale_y:.2f}")
        else:
            c.width, c.height = w, h
            res.stages.append("grid-detect:native")

    want_bg_removal = c.remove_background if c.remove_background is not None else c.transparent
    has_alpha = (img[..., 3] < 255).mean() > 0.01

    if c.fit_subject and not native and c.frames <= 1 and (w, h) != (c.total_w, c.total_h):
        framed = frame_subject(img, c.total_w, c.total_h)
        if framed is not None:
            img, box = framed
            h, w = img.shape[:2]
            res.stages.append(f"subject-frame:{box[0]},{box[1]},{box[2]}x{box[3]}")

    if (w, h) != (c.total_w, c.total_h):
        if native:
            res.notes.append("native source resized to match the requested dimensions")
        if w < c.total_w or h < c.total_h:
            # Upscaling a native image: nearest neighbour keeps one colour per logical pixel only
            # for integer factors; otherwise mode-sample from a nearest-neighbour expansion.
            fy, fx = max(1, -(-c.total_h // h)), max(1, -(-c.total_w // w))
            img = np.repeat(np.repeat(img, fy, 0), fx, 1)
            h, w = img.shape[:2]
        if not native and not auto_size:
            est = detect_grid(img)
            res.grid = est
            expect = w / c.total_w
            if not est.is_native and est.confidence > 0.3 and abs(est.scale_x - expect) < 0.25 * expect:
                ox = int(round(est.offset_x)) % max(1, int(round(est.scale_x)))
                oy = int(round(est.offset_y)) % max(1, int(round(est.scale_y)))
                if ox or oy:
                    img = img[oy:, ox:]
                    res.stages.append(f"grid-align:{ox},{oy}")
        img = downsample_blocks(img, c.total_w, c.total_h, max_colors=c.color_limit, palette_rgb=c.palette_rgb,
                                seed=seed)
        res.stages.append(f"pixel-downsample:{w}x{h}->{c.total_w}x{c.total_h}")
    else:
        res.stages.append("native-resolution")

    if c.transparent and want_bg_removal and not has_alpha:
        img, removed = remove_background(img)
        res.stages.append("background-removal" if removed else "background-removal:skipped")
        if not removed:
            res.notes.append("no uniform background found to remove; output left opaque")
    elif not c.transparent:
        # flatten transparency onto the dominant colour so opaque outputs are truly opaque
        if (img[..., 3] < 255).any():
            op = img[img[..., 3] > 0]
            fill = np.median(op[:, :3], axis=0).astype(np.uint8) if len(op) else np.zeros(3, np.uint8)
            a = img[..., 3:4].astype(np.float64) / 255.0
            img[..., :3] = (img[..., :3] * a + fill * (1 - a)).astype(np.uint8)
            img[..., 3] = 255
            res.stages.append("flatten-alpha")

    if c.seamless and c.frames <= 1:
        img = make_seamless(img)
        res.stages.append("seamless")

    img = _quantize_stage(img, c, seed, res)
    img = clean_alpha(img, binary=c.alpha_mode == "binary", min_island=0)
    res.stages.append(f"alpha:{c.alpha_mode}")

    if c.outline and c.transparent:
        img = add_outline(img, c.outline_color, res.palette_rgb)
        res.stages.append("outline")

    res.image = img
    return res

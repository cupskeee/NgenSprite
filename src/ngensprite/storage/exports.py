"""Portable export formats for interoperability with Aseprite, LibreSprite, Pixelorama, Tiled, etc."""

from __future__ import annotations

import io
import json
import zipfile

import numpy as np
from PIL import Image

from ..pixel.effects import pack_sheet, split_sheet
from ..pixel.io import encode_png
from ..pixel.palette import rgb_to_hex, sort_palette, unique_colors
from ..schemas import AssetMeta

FORMATS = {
    "png": "image/png",
    "sheet": "application/zip",
    "gif": "image/gif",
    "gpl": "text/plain",
    "hex": "text/plain",
    "zip": "application/zip",
}


def scaled(img: np.ndarray, scale: int) -> np.ndarray:
    scale = max(1, min(int(scale), 64))
    return np.repeat(np.repeat(img, scale, 0), scale, 1) if scale > 1 else img


def frames_of(img: np.ndarray, meta: AssetMeta) -> list[np.ndarray]:
    if meta.frames > 1 and meta.frame_width and meta.frame_height:
        return split_sheet(img, meta.frame_width, meta.frame_height, meta.frames)
    return [img]


def to_gif(frames: list[np.ndarray], duration_ms: int = 120) -> bytes:
    """Animated GIF with binary transparency (GIF has no alpha channel)."""
    ims = []
    for f in frames:
        im = Image.fromarray(f, "RGBA")
        alpha = im.getchannel("A")
        p = im.convert("RGB").quantize(colors=255, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.NONE)
        mask = Image.eval(alpha, lambda a: 255 if a < 128 else 0)
        p.paste(255, mask=mask)
        ims.append(p)
    buf = io.BytesIO()
    ims[0].save(buf, format="GIF", save_all=True, append_images=ims[1:], duration=duration_ms, loop=0,
                transparency=255, disposal=2)
    return buf.getvalue()


def palette_of(img: np.ndarray, meta: AssetMeta) -> list[str]:
    if meta.palette:
        return meta.palette
    return rgb_to_hex(sort_palette(unique_colors(img)))


def to_gpl(colors: list[str], name: str) -> str:
    lines = ["GIMP Palette", f"Name: {name}", "Columns: 8", "#"]
    for c in colors:
        r, g, b = int(c[1:3], 16), int(c[3:5], 16), int(c[5:7], 16)
        lines.append(f"{r:3d} {g:3d} {b:3d}\t{c[1:]}")
    return "\n".join(lines) + "\n"


def export_asset(img: np.ndarray, meta: AssetMeta, fmt: str, scale: int = 1) -> tuple[bytes, str, str]:
    """Return (bytes, media_type, filename)."""
    base = "".join(ch if ch.isalnum() or ch in "-_" else "_" for ch in meta.name)[:48] or meta.id
    if fmt == "png":
        return encode_png(scaled(img, scale)), "image/png", f"{base}{'@' + str(scale) + 'x' if scale > 1 else ''}.png"
    if fmt == "gif":
        return to_gif([scaled(f, scale) for f in frames_of(img, meta)]), "image/gif", f"{base}.gif"
    if fmt == "gpl":
        return to_gpl(palette_of(img, meta), meta.name).encode(), "text/plain", f"{base}.gpl"
    if fmt == "hex":
        return ("\n".join(c[1:] for c in palette_of(img, meta)) + "\n").encode(), "text/plain", f"{base}.hex"
    if fmt == "sheet":
        frames = frames_of(img, meta)
        sheet, atlas = pack_sheet([scaled(f, scale) for f in frames], columns=len(frames) if len(frames) <= 16 else None,
                                  image_name=f"{base}.png")
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr(f"{base}.png", encode_png(sheet))
            zf.writestr(f"{base}.json", json.dumps(atlas, indent=2))
        return buf.getvalue(), "application/zip", f"{base}_sheet.zip"
    if fmt == "zip":
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as zf:
            zf.writestr(f"{base}.png", encode_png(img))
            zf.writestr(f"{base}.json", meta.model_dump_json(indent=2))
        return buf.getvalue(), "application/zip", f"{base}.zip"
    raise ValueError(f"unknown export format {fmt!r}; choose from {', '.join(FORMATS)}")

"""Safe image decoding/encoding."""

from __future__ import annotations

import base64
import binascii
import io

import numpy as np
from PIL import Image

MAX_PIXELS = 4096 * 4096
Image.MAX_IMAGE_PIXELS = MAX_PIXELS  # decompression-bomb guard
ALLOWED_FORMATS = {"PNG", "JPEG", "WEBP", "GIF", "BMP"}


class ImageDecodeError(ValueError):
    pass


def decode_b64(data: str, max_bytes: int) -> bytes:
    if data.startswith("data:"):
        _, _, data = data.partition(",")
    try:
        raw = base64.b64decode(data, validate=True)
    except (binascii.Error, ValueError) as e:
        raise ImageDecodeError("invalid base64 image data") from e
    if len(raw) > max_bytes:
        raise ImageDecodeError(f"image exceeds {max_bytes} bytes")
    return raw


def load_rgba(raw: bytes) -> np.ndarray:
    try:
        with Image.open(io.BytesIO(raw)) as im:
            if im.format not in ALLOWED_FORMATS:
                raise ImageDecodeError(f"unsupported image format {im.format}")
            if im.width * im.height > MAX_PIXELS:
                raise ImageDecodeError("image too large")
            im.seek(0)
            return np.array(im.convert("RGBA"), dtype=np.uint8)
    except ImageDecodeError:
        raise
    except Exception as e:  # PIL raises many types for corrupt input
        raise ImageDecodeError(f"cannot decode image: {e}") from e


def pil_to_rgba(im: Image.Image) -> np.ndarray:
    return np.array(im.convert("RGBA"), dtype=np.uint8)


def encode_png(rgba: np.ndarray, metadata: dict[str, str] | None = None) -> bytes:
    from PIL import PngImagePlugin

    im = Image.fromarray(np.ascontiguousarray(rgba), "RGBA")
    info = PngImagePlugin.PngInfo()
    for k, v in (metadata or {}).items():
        info.add_text(k, v)
    buf = io.BytesIO()
    im.save(buf, format="PNG", pnginfo=info, optimize=True)
    return buf.getvalue()


def to_b64_png(rgba: np.ndarray) -> str:
    return base64.b64encode(encode_png(rgba)).decode()


def preview_png(rgba: np.ndarray, target: int = 256) -> bytes:
    """Nearest-neighbour upscaled preview (never used as the native output)."""
    h, w = rgba.shape[:2]
    s = max(1, target // max(h, w))
    return encode_png(np.repeat(np.repeat(rgba, s, axis=0), s, axis=1))

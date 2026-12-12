"""Pixel size (processing.pixel_scale): generate at the art grid, scale each art pixel up exactly."""

import numpy as np
import pytest
from pydantic import ValidationError

from ngensprite.pixel.pipeline import OutputContract, process
from ngensprite.schemas import GenerateRequest
from ngensprite.validate import validate, validate_and_repair


def soft_render(side: int, cell: int) -> np.ndarray:
    """A 'diffusion-like' render: 8x8 blocks of colour with blurred block edges (no exact grid)."""
    rng = np.random.default_rng(3)
    n = side // cell
    art = rng.integers(0, 255, (n, n, 3), dtype=np.uint8)
    img = np.repeat(np.repeat(art, cell, 0), cell, 1).astype(np.float32)
    img[1:-1, 1:-1] = (img[:-2, 1:-1] + img[2:, 1:-1] + img[1:-1, :-2] + img[1:-1, 2:] + img[1:-1, 1:-1]) / 5
    out = np.dstack([img.astype(np.uint8), np.full((side, side), 255, np.uint8)])
    return out


def test_request_requires_multiples_and_derives_art_size():
    req = GenerateRequest(prompt="potion", width=1024, height=1024, processing={"pixel_scale": 8})
    art = req.art_request()
    assert (art.width, art.height) == (128, 128) and req.width == 1024
    with pytest.raises(ValidationError):
        GenerateRequest(prompt="potion", width=100, height=100, processing={"pixel_scale": 8})


def test_pipeline_snaps_at_art_grid_then_scales_exactly():
    c = OutputContract(width=512, height=512, max_colors=16, transparent=False, pixel_scale=4)
    res = process(soft_render(1024, 8), c, seed=1)
    img = res.image
    assert img.shape[:2] == (512, 512) and "pixel-scale:x4" in res.stages
    art = img[::4, ::4]
    assert (np.repeat(np.repeat(art, 4, 0), 4, 1) == img).all()  # every art pixel is exactly 4x4
    assert len(np.unique(img[..., :3].reshape(-1, 3), axis=0)) <= 16
    rep = validate(img, c)
    assert rep.compliant and rep.checks[0].name == "pixel_scale" and rep.checks[0].passed


def test_scaled_image_fails_without_declared_pixel_size():
    c = OutputContract(width=512, height=512, max_colors=16, transparent=False, pixel_scale=4)
    img = process(soft_render(1024, 8), c, seed=1).image
    plain = OutputContract(width=512, height=512, max_colors=16, transparent=False)
    assert not validate(img, plain).compliant  # an undeclared up-scale is still an error


def test_repair_keeps_the_scale():
    c = OutputContract(width=256, height=256, max_colors=4, transparent=False, pixel_scale=4)
    art = soft_render(64, 1)  # 64x64 art with too many colours
    img = np.repeat(np.repeat(art, 4, 0), 4, 1)
    fixed, rep = validate_and_repair(img, c)
    assert rep.repaired and rep.compliant and fixed.shape[:2] == (256, 256)
    assert (np.repeat(np.repeat(fixed[::4, ::4], 4, 0), 4, 1) == fixed).all()

import numpy as np
import pytest

from ngensprite.engines.procedural.core import Rng, fround, hash_str
from ngensprite.engines.procedural.generators import generate, item_kind
from ngensprite.pixel.palette import PRESETS, hex_to_rgb
from ngensprite.pixel.pipeline import OutputContract, process
from ngensprite.validate import validate, validate_and_repair

from .conftest import palette_image


def test_validator_detects_violations(rng):
    c = OutputContract(width=32, height=32, max_colors=4, transparent=True)
    img = palette_image(rng, 32, 32, 20, transparent=True)
    img[10, 10, 3] = 77  # graded alpha
    rep = validate(img, c)
    failed = {ch.name for ch in rep.checks if not ch.passed}
    assert "palette" in failed and "alpha_binary" in failed
    assert not rep.compliant
    fixed, rep2 = validate_and_repair(img, c)
    assert rep2.compliant and rep2.repaired
    assert len(np.unique(fixed[fixed[..., 3] > 0][:, :3], axis=0)) <= 4


def test_validator_flags_fake_pixels_and_dimensions(rng):
    small = palette_image(rng, 8, 8, 4)
    fake = np.repeat(np.repeat(small, 4, 0), 4, 1)  # 32x32 made of exact 4x4 blocks
    c = OutputContract(width=32, height=32, transparent=False)
    rep = validate(fake, c)
    assert any(ch.name == "pixel_grid" and not ch.passed for ch in rep.checks)
    rep = validate(small, OutputContract(width=16, height=16, transparent=False))
    assert any(ch.name == "dimensions" and not ch.passed for ch in rep.checks)


def test_palette_contract_against_supplied_palette(rng):
    pal = hex_to_rgb(PRESETS["gameboy"])
    c = OutputContract(width=16, height=16, palette_rgb=pal, transparent=False)
    out, rep = validate_and_repair(palette_image(rng, 16, 16, 10), c)
    assert rep.compliant
    used = {tuple(x) for x in np.unique(out[..., :3].reshape(-1, 3), axis=0).tolist()}
    assert used <= {tuple(x) for x in pal.tolist()}


def test_rng_and_helpers_are_stable():
    r = Rng(42)
    assert [r.next_u32() for _ in range(3)] == [2581720956, 1925393290, 3661312704]
    assert fround(2.5) == 3 and fround(-2.5) == -2
    assert hash_str("abc") == 0x1A47E90B


@pytest.mark.parametrize("asset_type,prompt,w,h,frames", [
    ("sprite", "green slime monster", 32, 32, 1), ("character", "wizard", 32, 32, 1), ("item", "red health potion", 16, 16, 1),
    ("icon", "blue gem", 24, 24, 1), ("object", "wooden chest", 32, 32, 1), ("tile", "cobblestone", 32, 32, 1),
    ("environment", "forest at sunset", 96, 54, 1), ("tileset", "grass and dirt", 16, 16, 1), ("animation", "knight", 24, 24, 4),
])
def test_procedural_outputs_meet_contract(asset_type, prompt, w, h, frames):
    raw, W, H, info = generate(asset_type, prompt, w, h, seed=9, frames=frames)
    img = np.frombuffer(raw, np.uint8).reshape(H, W, 4)
    raw2, *_ = generate(asset_type, prompt, w, h, seed=9, frames=frames)
    assert raw == raw2, "deterministic for equal seeds"
    opaque = asset_type in ("tile", "environment", "tileset")
    c = OutputContract(width=w, height=h, max_colors=32, transparent=not opaque,
                       frames=info.get("frames", 1), columns=info.get("columns", 0))
    res = process(img, c, seed=9, native=True)
    out, rep = validate_and_repair(res.image, c, asset_type)
    assert rep.compliant, rep.warnings
    assert out.shape[:2] == (c.total_h, c.total_w)


def test_item_keyword_priority():
    assert item_kind("red health potion") == "potion"
    assert item_kind("gold coin") == "coin"
    assert item_kind("a ruby") == "gem"


def test_procedural_tiles_are_seamless():
    from ngensprite.pixel.effects import tile_continuity

    for mat in ("grass", "stone", "water", "brick wall", "wooden planks", "cobblestone"):
        raw, w, h, _ = generate("tile", mat, 32, 32, seed=3)
        img = np.frombuffer(raw, np.uint8).reshape(h, w, 4)
        assert tile_continuity(img) < 1.25, mat


def test_tile_seam_metric_flags_non_tileable():
    from ngensprite.pixel.effects import make_seamless, tile_continuity

    img = np.zeros((32, 32, 4), np.uint8)
    img[..., 0] = np.linspace(0, 255, 32)[None, :].astype(np.uint8)
    img[..., 3] = 255
    assert tile_continuity(img) > 3
    assert tile_continuity(make_seamless(img)) < 1.25

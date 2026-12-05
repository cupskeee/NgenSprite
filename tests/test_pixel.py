import numpy as np
from PIL import Image, ImageFilter

from ngensprite.pixel.background import clean_alpha, remove_background
from ngensprite.pixel.effects import (
    add_outline,
    align_frames,
    dither,
    make_seamless,
    pack_sheet,
    split_sheet,
    tile_continuity,
)
from ngensprite.pixel.grid import detect_grid, downsample_blocks, is_single_color_per_cell
from ngensprite.pixel.palette import PRESETS, hex_to_rgb, map_to_palette, quantize, unique_colors
from ngensprite.pixel.pipeline import OutputContract, process

from .conftest import palette_image


def fake_pixel_art(native: np.ndarray, scale: float, blur: float = 0.8, jpeg: bool = False) -> np.ndarray:
    """Simulate a diffusion output: fractional upscale + blurred block edges (+ JPEG noise)."""
    h, w = native.shape[:2]
    im = Image.fromarray(native, "RGBA").resize((int(w * scale), int(h * scale)), Image.NEAREST)
    rgb = im.convert("RGB").filter(ImageFilter.GaussianBlur(blur))
    if jpeg:
        import io

        buf = io.BytesIO()
        rgb.save(buf, "JPEG", quality=80)
        rgb = Image.open(buf).convert("RGB")
    out = np.array(rgb.convert("RGBA"))
    return out


def test_palette_mapping_is_compliant(rng):
    img = palette_image(rng, 24, 24, 40)
    pal = hex_to_rgb(PRESETS["pico-8"])
    out = map_to_palette(img, pal)
    used = {tuple(c) for c in unique_colors(out).tolist()}
    assert used <= {tuple(c) for c in pal.tolist()}


def test_quantize_respects_max_colors(rng):
    img = palette_image(rng, 32, 32, 60)
    out, pal = quantize(img, 8, seed=1)
    assert len(unique_colors(out)) <= 8
    assert len(pal) <= 8


def test_grid_detection_and_reconstruction_recovers_native_image(rng):
    native = palette_image(rng, 16, 16, 5)
    # make larger uniform regions like real sprites so the lattice is observable
    native = np.repeat(np.repeat(palette_image(rng, 8, 8, 5), 2, 0), 2, 1)
    up = fake_pixel_art(native, 8.0, blur=0.6)
    est = detect_grid(up)
    assert abs(est.scale_x - 8.0) < 0.6 or abs(est.scale_x - 16.0) < 1.0
    rec = downsample_blocks(up, 16, 16, max_colors=5, seed=0)
    q, _ = quantize(rec, 5)
    # every recovered pixel equals the source colour after palette snap (allow tiny drift)
    src_pal = unique_colors(native)
    snapped = map_to_palette(q, src_pal)
    match = (snapped[..., :3] == native[..., :3]).all(-1).mean()
    assert match > 0.97


def test_reconstruct_fractional_scale_with_jpeg_noise(rng):
    native = np.repeat(np.repeat(palette_image(rng, 10, 10, 4), 3, 0), 3, 1)  # 30x30, 3px features
    up = fake_pixel_art(native, 512 / 30, blur=1.0, jpeg=True)
    rec = downsample_blocks(up, 30, 30, max_colors=4, seed=0)
    snapped = map_to_palette(rec, unique_colors(native))
    assert (snapped[..., :3] == native[..., :3]).all(-1).mean() > 0.93


def test_single_color_per_cell():
    a = np.zeros((4, 4, 4), np.uint8)
    a[:2, :2] = (255, 0, 0, 255)
    assert is_single_color_per_cell(np.repeat(np.repeat(a, 3, 0), 3, 1), 3)
    b = np.repeat(np.repeat(a, 3, 0), 3, 1)
    b[1, 1] = (0, 255, 0, 255)
    assert not is_single_color_per_cell(b, 3)


def test_background_removal_and_alpha():
    img = np.zeros((32, 32, 4), np.uint8)
    img[...] = (250, 250, 250, 255)
    img[8:24, 10:22] = (200, 30, 30, 255)
    out, removed = remove_background(img)
    assert removed
    assert out[0, 0, 3] == 0 and out[16, 16, 3] == 255
    graded = out.copy()
    graded[16, 16, 3] = 100
    cleaned = clean_alpha(graded, binary=True)
    assert set(np.unique(cleaned[..., 3]).tolist()) <= {0, 255}


def test_background_removal_skips_busy_borders(rng):
    img = palette_image(rng, 32, 32, 30)
    _, removed = remove_background(img)
    assert not removed


def test_outline_uses_palette_and_stays_in_bounds():
    img = np.zeros((16, 16, 4), np.uint8)
    img[5:10, 5:10] = (255, 200, 0, 255)
    out = add_outline(img, "#000000")
    assert out[4, 7, 3] == 255 and tuple(out[4, 7, :3]) == (0, 0, 0)
    assert out[0, 0, 3] == 0


def test_dither_stays_in_palette(rng):
    grad = np.zeros((16, 32, 4), np.uint8)
    grad[..., 0] = np.linspace(0, 255, 32)[None, :].astype(np.uint8)
    grad[..., 3] = 255
    pal = hex_to_rgb(["#000000", "#ff0000", "#ffffff"])
    for mode in ("ordered", "floyd-steinberg"):
        out = map_to_palette(dither(grad, pal, mode), pal)
        assert {tuple(c) for c in unique_colors(out).tolist()} <= {tuple(c) for c in pal.tolist()}


def test_seamless_reduces_seam(rng):
    img = np.zeros((32, 32, 4), np.uint8)
    img[..., 0] = np.linspace(0, 255, 32)[None, :].astype(np.uint8)
    img[..., 1] = np.linspace(0, 255, 32)[:, None].astype(np.uint8)
    img[..., 3] = 255
    before = tile_continuity(img)
    after = tile_continuity(make_seamless(img))
    assert after < before / 3


def test_sheet_pack_split_roundtrip(rng):
    frames = [palette_image(rng, 8, 12, 3) for _ in range(5)]
    sheet, atlas = pack_sheet(frames, columns=3)
    assert sheet.shape == (24, 24, 4)
    assert atlas["meta"]["size"] == {"w": 24, "h": 24}
    back = split_sheet(sheet, 8, 12, 5)
    assert all(np.array_equal(a, b) for a, b in zip(frames, back, strict=True))


def test_align_frames_removes_drift():
    frames = []
    for dy in (0, 2, 1, 3):
        f = np.zeros((16, 16, 4), np.uint8)
        f[4 + dy : 10 + dy, 5:11] = (10, 200, 10, 255)
        frames.append(f)
    aligned = align_frames(frames)
    bottoms = {int(np.nonzero(f[..., 3])[0].max()) for f in aligned}
    assert len(bottoms) == 1


def test_pipeline_output_contract(rng):
    native = np.repeat(np.repeat(palette_image(rng, 16, 16, 6), 2, 0), 2, 1)
    up = fake_pixel_art(native, 16)
    c = OutputContract(width=32, height=32, max_colors=6, transparent=False)
    res = process(up, c, seed=3)
    assert res.image.shape == (32, 32, 4)
    assert len(unique_colors(res.image)) <= 6
    assert (res.image[..., 3] == 255).all()


def test_subject_framing_uses_full_output_resolution():
    img = np.zeros((512, 512, 4), np.uint8)
    img[...] = (240, 240, 240, 255)
    img[200:300, 220:290] = (200, 30, 30, 255)  # small subject in a big frame
    img[230:250, 240:270] = (30, 30, 200, 255)
    c = OutputContract(width=32, height=32, max_colors=8, transparent=True, fit_subject=True)
    res = process(img, c, seed=0)
    assert any(s.startswith("subject-frame") for s in res.stages)
    ys, xs = np.nonzero(res.image[..., 3])
    assert ys.max() - ys.min() + 1 >= 24  # subject now spans most of the 32px canvas

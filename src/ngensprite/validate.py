"""Output quality contract: technical validation and repair.

Artistic quality is evaluated separately (human review in the studio and benchmark sheets);
passing these checks does not imply a good-looking asset.
"""

from __future__ import annotations

import io
from dataclasses import replace

import numpy as np
from PIL import Image

from .pixel.background import clean_alpha
from .pixel.effects import frame_consistency, split_sheet, tile_continuity
from .pixel.grid import detect_grid, downsample_blocks, is_single_color_per_cell
from .pixel.io import encode_png
from .pixel.palette import map_to_palette, quantize
from .pixel.pipeline import OutputContract
from .schemas import ValidationCheck, ValidationReport

# Provisional thresholds: recorded as warnings until benchmarks establish release values (spec §11).
TILE_SEAM_RATIO_WARN = 1.25
FRAME_DRIFT_WARN_PX = 2.0


def _art_view(img: np.ndarray, c: OutputContract) -> tuple[np.ndarray, OutputContract, ValidationCheck] | None:
    """For pixel_scale > 1: the art-resolution image and contract, plus the check that the scale-up is exact."""
    ps = max(1, int(c.pixel_scale or 1))
    if ps <= 1:
        return None
    h, w = img.shape[:2]
    exact = h % ps == 0 and w % ps == 0 and is_single_color_per_cell(img, ps)
    check = ValidationCheck(name="pixel_scale", passed=exact, value=ps,
                            detail=f"each art pixel is exactly {ps}x{ps}" if exact
                            else f"not an exact {ps}x scale-up of the art grid")
    return img[::ps, ::ps], replace(c, width=c.width // ps, height=c.height // ps, pixel_scale=1), check


def validate(img: np.ndarray, c: OutputContract, asset_type: str | None = None) -> ValidationReport:
    art = _art_view(img, c)
    if art is not None:  # validate the art grid; the declared scale-up is intentional
        art_img, art_c, check = art
        rep = validate(art_img, art_c, asset_type)
        rep.checks.insert(0, check)
        rep.compliant = rep.compliant and check.passed
        return rep
    checks: list[ValidationCheck] = []
    metrics: dict[str, float] = {}
    h, w = img.shape[:2]
    frame_w = c.width
    total_w, total_h = c.total_w, c.total_h

    ok = (w, h) == (total_w, total_h) and img.ndim == 3 and img.shape[2] == 4
    checks.append(ValidationCheck(name="dimensions", passed=ok, value=[w, h],
                                  detail=f"expected {total_w}x{total_h}, got {w}x{h}"))

    alpha = img[..., 3]
    opaque = img[alpha > 0]
    colors = np.unique(opaque[:, :3], axis=0) if len(opaque) else np.zeros((0, 3), np.uint8)
    metrics["color_count"] = float(len(colors))
    metrics["coverage"] = float((alpha > 0).mean())

    if c.palette_rgb is not None:
        pal = {tuple(x) for x in c.palette_rgb.tolist()}
        outside = [tuple(x) for x in colors.tolist() if tuple(x) not in pal]
        checks.append(ValidationCheck(name="palette", passed=not outside, value=len(outside),
                                      detail=f"{len(outside)} colours outside the supplied palette"))
    elif c.max_colors:
        checks.append(ValidationCheck(name="palette", passed=len(colors) <= c.max_colors, value=len(colors),
                                      detail=f"{len(colors)} colours (limit {c.max_colors})"))

    # one colour per logical pixel: an exact integer up-scale means the logical resolution is lower than
    # declared (error); a softer lattice found by the heuristic grid detector is only a warning.
    exact = 0
    if len(colors) >= 3:
        for sc in range(2, 9):
            if h % sc == 0 and w % sc == 0 and is_single_color_per_cell(img, sc):
                exact = sc
    checks.append(ValidationCheck(
        name="pixel_grid", passed=exact == 0, value=exact or 1,
        detail=f"image is an exact {exact}x up-scale of a smaller grid" if exact else "one colour per logical pixel"))
    if min(h, w) >= 16 and not exact:
        est = detect_grid(img)
        soft = (not est.is_native) and est.confidence > 0.8 and est.scale_x >= 3 and est.scale_y >= 3
        metrics["grid_scale"] = float(est.scale_x)
        if soft:
            checks.append(ValidationCheck(name="pixel_grid_heuristic", passed=False, severity="warning",
                                          value=round(est.scale_x, 2),
                                          detail=f"pixel clusters look like a {est.scale_x:.1f}x grid"))

    uniq_a = np.unique(alpha)
    if c.alpha_mode == "binary":
        bad = [int(a) for a in uniq_a if a not in (0, 255)]
        checks.append(ValidationCheck(name="alpha_binary", passed=not bad, value=len(bad),
                                      detail="alpha is 0/255" if not bad else f"{len(bad)} graded alpha levels"))
    if c.transparent:
        has_t = bool((alpha == 0).any())
        checks.append(ValidationCheck(name="transparency", passed=has_t, severity="warning",
                                      detail="transparent background present" if has_t
                                      else "no transparent pixels although transparency was requested"))
        border = np.concatenate([alpha[0], alpha[-1], alpha[:, 0], alpha[:, -1]])
        metrics["border_opaque"] = float((border > 0).mean())
    else:
        opaque_all = bool((alpha == 255).all())
        checks.append(ValidationCheck(name="opaque", passed=opaque_all,
                                      detail="fully opaque" if opaque_all else "contains transparency"))

    checks.append(ValidationCheck(
        name="non_empty", passed=metrics["coverage"] > 0.01,
        detail=f"{metrics['coverage'] * 100:.1f}% of pixels opaque"))

    # PNG round-trip
    try:
        png = encode_png(img)
        back = np.array(Image.open(io.BytesIO(png)).convert("RGBA"))
        rt = bool(np.array_equal(back, img))
    except Exception:  # pragma: no cover - defensive
        rt = False
    checks.append(ValidationCheck(name="format_png", passed=rt, detail="lossless PNG round-trip"))

    # style-dependent information (never failures)
    if len(opaque) and min(h, w) >= 3:
        rgb = img[..., :3].astype(np.int32)
        key = (rgb[..., 0] << 16) | (rgb[..., 1] << 8) | rgb[..., 2]
        key = np.where(alpha > 0, key, -1)
        pad = np.pad(key, 1, constant_values=-2)
        same = np.zeros_like(key, dtype=bool)
        for dy, dx in ((0, 1), (2, 1), (1, 0), (1, 2)):
            same |= pad[dy : dy + h, dx : dx + w] == key
        isolated = (~same) & (alpha > 0)
        metrics["isolated_pixel_ratio"] = float(isolated.sum() / max(1, (alpha > 0).sum()))

    if (c.seamless or asset_type == "tile") and c.frames <= 1:
        ratio = tile_continuity(img)
        metrics["tile_seam_ratio"] = ratio
        checks.append(ValidationCheck(name="tile_continuity", passed=ratio <= TILE_SEAM_RATIO_WARN,
                                      severity="warning", value=round(ratio, 3),
                                      detail=f"wrap seam/interior ratio {ratio:.2f} (provisional limit "
                                             f"{TILE_SEAM_RATIO_WARN})"))
    if c.frames > 1 and w == total_w and asset_type == "animation":
        frames = split_sheet(img, frame_w, c.height, c.frames)
        fc = frame_consistency(frames)
        metrics.update({f"frames_{k}": v for k, v in fc.items()})
        drift = fc.get("anchor_drift_px", 0.0)
        checks.append(ValidationCheck(name="frame_consistency", passed=drift <= FRAME_DRIFT_WARN_PX,
                                      severity="warning", value=drift,
                                      detail=f"anchor drift {drift:.1f}px, palette overlap "
                                             f"{fc.get('palette_overlap', 1):.2f}"))

    compliant = all(ch.passed for ch in checks if ch.severity == "error")
    warnings = [f"{ch.name}: {ch.detail}" for ch in checks if not ch.passed]
    return ValidationReport(compliant=compliant, checks=checks, metrics=metrics, warnings=warnings)


def repair(img: np.ndarray, c: OutputContract, report: ValidationReport, seed: int = 0) -> np.ndarray:
    """Attempt to fix failed technical checks without changing compliant aspects."""
    failed = {ch.name for ch in report.checks if not ch.passed and ch.severity == "error"}
    out = img
    if "dimensions" in failed or "pixel_grid" in failed:
        out = downsample_blocks(out, c.total_w, c.total_h, max_colors=c.color_limit, palette_rgb=c.palette_rgb,
                                seed=seed)
    if "palette" in failed or "pixel_grid" in failed or "dimensions" in failed:
        if c.palette_rgb is not None:
            out = map_to_palette(out, c.palette_rgb)
        elif c.max_colors:
            out, _ = quantize(out, c.max_colors, seed=seed)
    if "alpha_binary" in failed:
        out = clean_alpha(out, binary=True, min_island=0)
    if "opaque" in failed:
        out = out.copy()
        out[..., 3] = 255
    return out


def validate_and_repair(
    img: np.ndarray, c: OutputContract, asset_type: str | None = None, allow_repair: bool = True, seed: int = 0
) -> tuple[np.ndarray, ValidationReport]:
    art = _art_view(img, c)
    if art is not None:  # repair at the art grid, then scale back up
        ps = c.pixel_scale
        art_img, art_c, _ = art
        fixed_art, rep = validate_and_repair(art_img, art_c, asset_type, allow_repair, seed)
        if not rep.repaired:
            return img, validate(img, c, asset_type)
        fixed = np.repeat(np.repeat(fixed_art, ps, 0), ps, 1)
        out = validate(fixed, c, asset_type)
        out.repaired, out.warnings = True, rep.warnings + out.warnings
        return fixed, out
    report = validate(img, c, asset_type)
    if report.compliant or not allow_repair:
        return img, report
    fixed = repair(img, c, report, seed)
    rep2 = validate(fixed, c, asset_type)
    rep2.repaired = True
    rep2.warnings.insert(0, "repair pass applied: " + ", ".join(
        ch.name for ch in report.checks if not ch.passed and ch.severity == "error"))
    if not rep2.compliant:
        rep2.warnings.append("output still fails technical validation after repair")
    return fixed, rep2

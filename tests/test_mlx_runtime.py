"""MLX runtime variant for FLUX.2 klein: compatibility, per-variant render limits, error mapping (no MLX needed)."""

import pytest

from ngensprite.engines.base import OutOfMemory, Unsupported
from ngensprite.engines.diffusion import Flux2Adapter
from ngensprite.engines.mlx_runtime import mlx_errors
from ngensprite.hardware import compatibility
from ngensprite.registry import Registry
from ngensprite.schemas import GenerateRequest

GB = 1024**3
MPS_48 = {"id": "mps", "backend": "mps", "memory_total_bytes": 48 * GB, "unified_memory": True,
          "precisions": ["fp32", "fp16", "bf16"], "bench": {"ok": True}}
CUDA_24 = {"id": "cuda:0", "backend": "cuda", "memory_total_bytes": 24 * GB, "unified_memory": False,
           "precisions": ["fp32", "fp16", "bf16"], "bench": {"ok": True}}


def hw(devices, mlx):
    return {"os": {"system": "Darwin"}, "torch": {"installed": True, "devices": devices},
            "mlx": {"installed": mlx}}


@pytest.fixture
def flux():
    return Registry.load().get("flux2-klein-4b-pixel")


def adapter(m):
    a = Flux2Adapter.__new__(Flux2Adapter)
    a.manifest = m
    return a


def req(side):
    return GenerateRequest(prompt="red potion", asset_type="item", width=side, height=side,
                           engine="flux2-klein-4b-pixel")


def test_mlx_variant_preferred_only_when_installed(flux):
    assert compatibility(flux, hw([MPS_48], mlx=True), 100 * GB, True).variant == "mlx-q8"
    assert compatibility(flux, hw([MPS_48], mlx=False), 100 * GB, True).variant == "bf16"
    # MLX is Apple-only: CUDA machines keep the PyTorch variant even if the flag were set
    assert compatibility(flux, hw([CUDA_24], mlx=True), 100 * GB, True).variant == "bf16"


def test_per_variant_render_limits(flux):
    a = adapter(flux)
    assert a.max_side("bf16") == 512 and a.max_side("mlx-q8") == 1024
    assert a.working_size(256, 256, "bf16") == (512, 512)  # usual working size, 2x2 per pixel
    assert a.working_size(512, 512, "bf16") == (1024, 1024)  # measured-safe PyTorch maximum
    assert a.working_size(1024, 1024, "mlx-q8") == (2048, 2048)  # MLX: tiled decode keeps this in memory
    task = a.translate(req(1024), [1], variant="mlx-q8")
    assert (task.gen_width, task.gen_height) == (2048, 2048)


def test_pytorch_refuses_sizes_only_mlx_can_render(flux):
    with pytest.raises(Unsupported) as e:
        adapter(flux).translate(req(1024), [1], variant="bf16")
    assert "512 px" in e.value.message and "MLX" in e.value.message


def test_mlx_out_of_memory_maps_to_structured_error():
    with pytest.raises(OutOfMemory), mlx_errors():
        raise RuntimeError("[metal::malloc] Resource limit (499000) exceeded.")


def test_zimage_uses_mlx_when_installed_and_shares_the_render_limits():
    zi = Registry.load().get("z-image-turbo-pixel")
    assert compatibility(zi, hw([MPS_48], mlx=True), 100 * GB, False).variant == "mlx-q8"
    assert compatibility(zi, hw([MPS_48], mlx=False), 100 * GB, False).variant == "bf16"
    from ngensprite.engines.diffusion import ZImageAdapter

    a = ZImageAdapter.__new__(ZImageAdapter)
    a.manifest = zi
    assert a.mlx_model == "zimage" and a.max_side("bf16") == 512 and a.max_side("mlx-q8") == 1024


def test_zimage_small_art_renders_at_512_unless_quality():
    zi = Registry.load().get("z-image-turbo-pixel")
    from ngensprite.engines.diffusion import ZImageAdapter

    a = ZImageAdapter.__new__(ZImageAdapter)
    a.manifest = zi
    assert a.working_size(64, 64, "mlx-q8") == (512, 512)  # small art: fast 512 render
    assert a.working_size(64, 64, "mlx-q8", quality=True) == (1024, 1024)  # Quality: full 1024 render
    assert a.working_size(128, 128, "mlx-q8") == (1024, 1024)  # larger art keeps the full working size
    q = a.translate(GenerateRequest(prompt="potion", asset_type="item", width=64, height=64, mode="quality",
                                    engine="z-image-turbo-pixel", transparent_background=False), [1], variant="mlx-q8")
    assert (q.gen_width, q.gen_height) == (1024, 1024)


def test_subject_prompts_name_the_art_grid_and_ask_for_a_readable_silhouette(flux):
    from ngensprite.engines.diffusion import ZImageAdapter

    zi = ZImageAdapter.__new__(ZImageAdapter)
    zi.manifest = Registry.load().get("z-image-turbo-pixel")
    cat = GenerateRequest(prompt="a black cat", asset_type="sprite", width=32, height=32,
                          engine="flux2-klein-4b-pixel", transparent_background=True)
    assert adapter(flux).build_prompt(cat) == (
        "PXART4. A 32x32 pixel art sprite of a black cat. Full body, fills the frame, clear silhouette, "
        "chunky readable pixels, detailed shading. Centered on a plain solid background.")
    assert zi.build_prompt(cat).startswith("Pixel art style., a single a black cat")  # Z-Image keeps the comma list
    item = adapter(flux).build_prompt(req(64))
    assert "64x64 pixel art inventory item icon of red potion" in item and "The whole object" in item
    tile = GenerateRequest(prompt="grass", asset_type="tile", width=32, height=32, engine="flux2-klein-4b-pixel")
    assert "32x32" not in adapter(flux).build_prompt(tile) and "32x32" not in zi.build_prompt(tile)

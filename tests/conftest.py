from __future__ import annotations

import os
from pathlib import Path

import numpy as np
import pytest

from ngensprite.config import Settings

MODEL_CACHE = Path(os.environ.get("NGENSPRITE_TEST_MODEL_CACHE", Path.home() / "Library/Caches/ngensprite/models"))


def pytest_collection_modifyitems(config, items):  # noqa: ANN001
    if os.environ.get("NGENSPRITE_RUN_INFERENCE") == "1":
        return
    skip = pytest.mark.skip(reason="real inference tests run with NGENSPRITE_RUN_INFERENCE=1")
    for item in items:
        if "inference" in item.keywords:
            item.add_marker(skip)


@pytest.fixture
def settings(tmp_path: Path) -> Settings:
    s = Settings(data_dir=tmp_path / "data", workspace_dir=tmp_path / "ws", model_cache_dir=tmp_path / "models",
                 workers="inline", port=7999)
    s.ensure_dirs()
    return s


@pytest.fixture
def rng() -> np.random.Generator:
    return np.random.default_rng(1234)


def palette_image(rng: np.random.Generator, w: int, h: int, colors: int = 6, transparent: bool = False) -> np.ndarray:
    pal = rng.integers(0, 256, size=(colors, 3), dtype=np.uint8)
    idx = rng.integers(0, colors, size=(h, w))
    img = np.zeros((h, w, 4), np.uint8)
    img[..., :3] = pal[idx]
    img[..., 3] = 255
    if transparent:
        img[: h // 4] = 0
    return img

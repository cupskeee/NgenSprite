"""Benchmark suites used for engine qualification and the reproducible benchmark harness.

Prompts, sizes and seeds are fixed so results are comparable across engines and machines.
Categories follow spec §18.
"""

from __future__ import annotations

from typing import Any

# Used by qualification (installation-time benchmark). Kept small so it completes quickly.
QUICK_SUITE: list[dict[str, Any]] = [
    {"prompt": "red health potion", "asset_type": "item", "width": 32, "height": 32, "max_colors": 16},
    {"prompt": "green slime monster", "asset_type": "sprite", "width": 32, "height": 32, "max_colors": 16},
    {"prompt": "knight with a sword", "asset_type": "character", "width": 64, "height": 64, "max_colors": 24},
    {"prompt": "grass", "asset_type": "tile", "width": 32, "height": 32, "max_colors": 8,
     "transparent_background": False},
]

# Full benchmark harness (benchmarks/run.py): categories from spec §18.
STANDARD_SUITE: list[dict[str, Any]] = [
    # small sprites and inventory icons
    {"category": "icons", "prompt": "red health potion", "asset_type": "item", "width": 16, "height": 16, "max_colors": 8},
    {"category": "icons", "prompt": "blue sapphire gem", "asset_type": "icon", "width": 16, "height": 16, "max_colors": 8},
    {"category": "icons", "prompt": "gold coin", "asset_type": "item", "width": 32, "height": 32, "max_colors": 12},
    {"category": "icons", "prompt": "iron sword", "asset_type": "item", "width": 32, "height": 32, "max_colors": 12},
    # characters and monsters
    {"category": "characters", "prompt": "green slime monster", "asset_type": "sprite", "width": 32, "height": 32,
     "max_colors": 16},
    {"category": "characters", "prompt": "wizard in a purple robe", "asset_type": "character", "width": 32,
     "height": 32, "max_colors": 16},
    {"category": "characters", "prompt": "knight with a sword", "asset_type": "character", "width": 64, "height": 64,
     "max_colors": 24},
    {"category": "characters", "prompt": "purple bat", "asset_type": "sprite", "width": 32, "height": 32,
     "max_colors": 16},
    # objects and equipment
    {"category": "objects", "prompt": "wooden treasure chest", "asset_type": "object", "width": 32, "height": 32,
     "max_colors": 16},
    {"category": "objects", "prompt": "steel shield", "asset_type": "object", "width": 32, "height": 32,
     "max_colors": 16},
    # environments
    {"category": "environments", "prompt": "forest at sunset", "asset_type": "environment", "width": 128,
     "height": 72, "max_colors": 32, "transparent_background": False},
    {"category": "environments", "prompt": "snowy mountains at night", "asset_type": "environment", "width": 128,
     "height": 72, "max_colors": 32, "transparent_background": False},
    # seamless tiles
    {"category": "tiles", "prompt": "grass", "asset_type": "tile", "width": 32, "height": 32, "max_colors": 8,
     "transparent_background": False},
    {"category": "tiles", "prompt": "cobblestone", "asset_type": "tile", "width": 32, "height": 32, "max_colors": 8,
     "transparent_background": False},
]

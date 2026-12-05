"""Write golden hashes for the procedural generators (cross-runtime parity fixture).

The browser runtime's TypeScript port (web/src/runtime/browser/procedural) must reproduce these
RGBA outputs bit-for-bit; web/src/runtime/browser/procedural/procedural.test.ts checks them.

Usage: uv run python scripts/procedural_golden.py [web/tests/fixtures/procedural_golden.json]
"""

from __future__ import annotations

import hashlib
import json
import sys
from pathlib import Path

from ngensprite.engines.procedural.generators import GENERATOR_VERSION, generate

CASES: list[tuple[str, str, int, int, int, int]] = [
    # (asset_type, prompt, width, height, seed, frames)
    ("sprite", "green slime monster", 32, 32, 1, 1),
    ("sprite", "purple bat", 32, 32, 2, 1),
    ("sprite", "", 16, 16, 0, 1),
    ("sprite", "fire spirit with blue spots", 24, 24, 4294967295, 1),
    ("sprite", "tiny", 4, 4, 3, 1),
    ("sprite", "knight hero", 32, 32, 9, 1),
    ("sprite", "golden key", 16, 16, 9, 1),
    ("character", "knight", 32, 32, 1, 1),
    ("character", "wizard", 32, 32, 2, 1),
    ("character", "red witch", 24, 32, 3, 1),
    ("character", "ninja rogue", 13, 21, 4, 1),
    ("character", "king", 48, 48, 5, 1),
    ("character", "robot", 32, 32, 6, 1),
    ("character", "zombie villager", 32, 32, 7, 1),
    ("character", "pirate captain", 20, 28, 8, 1),
    ("character", "skeleton archer", 64, 64, 11, 1),
    ("character", "a random person", 32, 32, 12, 1),
    ("item", "red health potion", 16, 16, 5, 1),
    ("item", "iron sword", 32, 32, 6, 1),
    ("icon", "blue gem", 16, 16, 7, 1),
    ("item", "gold coin", 16, 16, 8, 1),
    ("item", "wooden shield", 32, 32, 9, 1),
    ("item", "mushroom", 32, 32, 10, 1),
    ("item", "golden key", 32, 32, 11, 1),
    ("item", "yellow star", 24, 24, 12, 1),
    ("item", "apple", 20, 20, 13, 1),
    ("item", "treasure chest", 32, 24, 14, 1),
    ("item", "bomb", 16, 16, 15, 1),
    ("item", "purple spellbook", 32, 32, 16, 1),
    ("item", "magic staff", 32, 32, 17, 1),
    ("item", "battle axe", 32, 32, 18, 1),
    ("item", "heart", 13, 21, 19, 1),
    ("item", "unknown thing", 32, 32, 20, 1),
    ("object", "steel shield", 32, 32, 21, 1),
    ("object", "rock golem", 32, 32, 22, 1),
    ("tile", "grass", 32, 32, 1, 1),
    ("tile", "brick wall", 32, 32, 2, 1),
    ("tile", "cobblestone", 32, 32, 3, 1),
    ("tile", "water", 32, 32, 4, 1),
    ("tile", "wooden planks", 32, 32, 5, 1),
    ("tile", "lava", 16, 16, 6, 1),
    ("tile", "sand", 13, 21, 7, 1),
    ("tile", "snow", 24, 24, 8, 1),
    ("tile", "ice", 32, 32, 9, 1),
    ("tile", "stone", 64, 64, 10, 1),
    ("tile", "dirt", 8, 8, 11, 1),
    ("tileset", "grass and dirt", 16, 16, 1, 1),
    ("tileset", "sand water", 12, 12, 2, 1),
    ("environment", "forest at sunset", 160, 90, 3, 1),
    ("environment", "night snow", 160, 90, 4, 1),
    ("environment", "desert dunes", 96, 54, 5, 1),
    ("environment", "ocean beach", 64, 36, 6, 1),
    ("environment", "dark cave", 80, 48, 7, 1),
    ("environment", "plains", 33, 17, 8, 1),
    ("animation", "knight", 32, 32, 3, 4),
    ("animation", "slime", 24, 24, 3, 4),
    ("animation", "wizard", 16, 24, 5, 6),
    ("animation", "  Green Slime  ", 24, 24, 3, 2),
]


def main(out: str) -> None:
    rows = []
    for asset_type, prompt, w, h, seed, frames in CASES:
        data, ow, oh, info = generate(asset_type, prompt, w, h, seed, frames)
        rows.append({"asset_type": asset_type, "prompt": prompt, "width": w, "height": h, "seed": seed,
                     "frames": frames, "out_width": ow, "out_height": oh,
                     "sha256": hashlib.sha256(data).hexdigest(), "info": info})
    p = Path(out)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps({"generator_version": GENERATOR_VERSION, "cases": rows}, indent=1) + "\n")
    print(f"wrote {len(rows)} cases to {p}")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else "web/tests/fixtures/procedural_golden.json")

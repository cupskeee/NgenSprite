# NgenSprite vs Sprite Fusion

A blind visual-quality comparison against [Sprite Fusion](https://www.spritefusion.com/pixel-art-gallery), a paid
pixel-art generator, on prompts taken from its public gallery. The gallery lists each image's prompt and size;
Sprite Fusion generates at most 256×256, so only sizes up to 256 are compared.

Sprite Fusion's images are downloaded into `data/` (gitignored) and **never committed**: their redistribution terms
are unclear. Only the prompt list, metrics and blind-test picks are kept in the repo.

## Method
- `prompts.json`: 12 gallery entries, 6 at 32×32 and 6 at 64×64 (the 2026-12-13 set, pinned).
- Each NgenSprite engine generates every prompt as asset type `sprite`, transparent background, uncapped colours,
  seed 1000, 4 variants. The blind sheet shows only the **first seed**, next to the Sprite Fusion image, in a
  shuffled letter column per row; the key is written to `data/blind_key.json`, not shown.
- A person picks the best image per row (ties as `B/C`), then `score` reveals the key and counts wins.
- `analyze` also reports validator metrics: declared size, technical compliance, transparency, colour count.

## Run
```sh
uv run ngensprite serve &                    # with the engines installed
S=benchmarks/vs-sprite-fusion/sf_bench.py
uv run python $S fetch                       # gallery index + the Sprite Fusion PNGs in prompts.json
uv run python $S generate --engine flux2-klein-4b-pixel
uv run python $S generate --engine z-image-turbo-pixel
uv run python $S analyze                     # data/summary.json + data/blind_sheet.png
uv run python $S score A,B,B,B,C,C,B/C,B,C,C,B,B/C   # one pick per row -> results/<date>/
```
`draw --seed N` picks a new prompt set from the gallery (it overwrites `prompts.json`). The 2026-12-13 set came from
an earlier ad-hoc draw that no longer reproduces from its seed, so it is pinned rather than redrawn.

## Results
See [`docs/BENCHMARKS.md`](../../docs/BENCHMARKS.md#2026-12-13--blind-test-vs-sprite-fusion-apple-m4-pro) and
`results/<date>/` (`summary.json`, `blind_result.json` with picks and key).

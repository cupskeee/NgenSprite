# Benchmarks

All numbers below were measured on one machine and are **not** projections for other hardware.
Every installation qualifies its own engines (Engines → Benchmark, or `ngensprite engines benchmark <id>`).

Reproduce:
```sh
ngensprite serve &                      # with the engines installed
ngensprite engines benchmark <engine>   # qualification (quick suite, 4 cases)
ngensprite benchmark -e <engine> ... --seeds 2 -o benchmarks/results   # standard suite (14 cases × seeds)
```
**No GPU? Benchmark on a free Kaggle T4:** [![Open in Kaggle](https://kaggle.com/static/images/open-in-kaggle.svg)](https://kaggle.com/kernels/welcome?src=https://github.com/cupskeee/NgenSprite/blob/main/benchmarks/notebooks/kaggle_benchmark.ipynb)
([`benchmarks/notebooks/kaggle_benchmark.ipynb`](../benchmarks/notebooks/kaggle_benchmark.ipynb)): set *GPU T4* and
*Internet on*, pick an engine, *Run All*, then share the results zip.
If the button doesn't open the notebook: on Kaggle, choose **Create → New Notebook → File → Import Notebook**
and paste `https://github.com/cupskeee/NgenSprite/blob/main/benchmarks/notebooks/kaggle_benchmark.ipynb`
(or upload the downloaded `.ipynb`).

The standard suite (`src/ngensprite/benchmark.py`) uses fixed prompts, sizes, colour limits and seeds
(7 and 8) across the spec §18 categories: icons, characters/monsters, objects, environments and
seamless tiles. Reference-based variations are covered by `tests/test_inference.py`; animation is
procedural only.

## 2026-12-05 — Apple M4 Pro (20-core GPU), 48 GiB unified memory, macOS 27.2, PyTorch 2.15, MPS

Raw data: [`docs/benchmarks/2026-12-05-m4pro/`](benchmarks/2026-12-05-m4pro/) (`report.json`, `report.md`, contact sheets).

### Qualification (quick suite, recorded by the engine)

| Engine | Device / variant | Status | s/image | Load (cold) | Peak memory | Technical pass |
|---|---|---|---|---|---|---|
| procedural | cpu | **Verified** | 0.0015 | 0 | — | 100% |
| lilipixel-v1 | mps / fp16 (30 steps, CFG 3) | **Verified** | 12.0 | 3.1 s | 2.0 GB | 100% |
| sd15-pixel | mps / fp16 (25 steps) | **Verified** | 15.3 | 4.7 s | 7.4 GB | 100% |
| sdxl-pixel | mps / fp16 (25 steps, 1024 px) | **Slow** (> 60 s) | 69.2 | 7.1 s | 16.9 GB | 100% |
| flux2-klein-4b-pixel | mps / bf16 (4 steps, 512 px) | **Verified** | 9.1 | 13.3 s | 19.4 GB | 100% |

Resulting profiles on this machine: Low, Medium and Extra High are **recommended**, High is **slow**
(SDXL), and Max is **unverified** (Z-Image Turbo was not downloaded; it needs about 33 GB of disk,
more than was free). The default suggestion is Extra High (FLUX.2 klein).

### Standard suite (2 seeds × 14 cases, through the full API/scheduler/pipeline)

| Engine | Outputs | Technical pass | Median s/image | Peak memory | Visual review (AI reviewer)* |
|---|---|---|---|---|---|
| procedural | 28 | 100% | 0.002 | — | 28/28 clean; simple, template-like |
| lilipixel-v1 | 20 (sizes ≤ 64) | 100% | 11.3 | 3.6 GB | 18/20 usable; the 64 px transparent knight fails |
| sd15-pixel | 28 | 100% | 15.1 | 8.5 GB | ~10/28 usable; weak single-object adherence |
| sdxl-pixel | 28 | 100% | 56.4 | 18.7 GB | ~19/28 usable; excellent environments; gems and multi-figure outputs fail |
| flux2-klein-4b-pixel | 28 | 100% | 9.4 | 19.5 GB | ~25/28 usable; best overall |

\* **Artistic acceptance has not been human-evaluated yet.** The last column is a visual review of
the contact sheets by the AI assistant that built this release, offered as the "optional automated
visual assessment" of spec §11. Human acceptance rates should be recorded in `report.json`
(`artistic_acceptance`) before they are published as release metrics (§21).

"Technical pass" means the output met the contract after the repair pass: exact dimensions, colour
limit, binary alpha, PNG round trip, no exact up-scale grids. That does not imply artistic quality.

### Findings that changed the implementation
- LiliPixel's 64 px mode renders opaque scenes, so 64 px transparent sprites fail. The selector no
  longer routes transparent sprites larger than 32 px to it.
- SDXL (and SD 1.5) place small subjects in large frames. The pipeline now crops to the isolated
  subject before downsampling (`subject-frame` stage). The run above *included* this stage.
- LiliPixel on CPU: bf16 is ~13× slower than fp32 on Apple silicon, so variants are ordered fp16 → bf16 → fp32.
- SD 1.5 at LoRA scale 0 and 1 both ignore "white background" for item prompts. This is a base-model
  limitation; Auto mode prefers LiliPixel or FLUX for small sprites when they are verified.
- Procedural: "snowy" is not recognised as the snow biome keyword (only "snow" is); queued as a
  generator fix (it needs the TS port and golden fixtures regenerated together).

## 2026-12-06 — Kaggle, NVIDIA Tesla T4 (16 GB), Linux x86_64, Python 3.13, PyTorch 2.11 + CUDA 13

Run with the [Kaggle notebook](../benchmarks/notebooks/kaggle_benchmark.ipynb) from the published
v0.1.0 wheel; LiliPixel only (one engine per session). Raw data:
[`docs/benchmarks/2026-12-06-kaggle-t4/`](benchmarks/2026-12-06-kaggle-t4/).

| Engine | Device / variant | Status | s/image (qualification) | Median s/image (suite) | Peak memory | Technical pass |
|---|---|---|---|---|---|---|
| lilipixel-v1 | cuda:0 / fp16 | **Verified** | 5.2 | 3.1 | 1.3 GB | 18/18 |

- **First NVIDIA run.** The T4 is about 2.3× faster than the M4 Pro (MPS) in qualification (5.2 vs 12.0
  s/image) and about 3.6× faster on the standard suite median (3.1 vs 11.3).
- **Cross-device reproducibility confirmed:** for the same seeds, the T4 outputs are the same images as
  the M4 Pro run, because initial noise is drawn on the CPU.
- Both T4s were detected (`cuda:0`, `cuda:1`); one inference worker ran on `cuda:0`, as designed.
- The 64 px transparent "knight" case was **rejected** by the selector rule added after the M4 Pro run
  (LiliPixel's 64 px mode renders opaque scenes), so 18 outputs instead of 20.
- PyTorch reports `bf16` on the T4 through emulation (no native bf16 on Turing). FLUX.2 klein's bf16-only
  variants would therefore probably be accepted as compatible but run slowly; that is unmeasured.
- Visual review (AI reviewer): 18/18 usable, identical to the M4 Pro outputs for these prompts.

### Browser runtime (No Local Engine), 2026-12-06, same machine, headless Chromium 158

| Measurement | Result |
|---|---|
| Model install (1,081,821,028 bytes, OPFS/Cache API, SHA-256 per file) via the studio UI | 78.4 s, all checksums verified |
| LiliPixel ONNX, WASM f32, **not** cross-origin isolated (1 thread) | 5.5 s/step at 16 px, 20.2 s/step at 32 px |
| LiliPixel ONNX, WASM f32, cross-origin isolated (multithreaded) | 0.78 s/step at 16 px, 2.80 s/step at 32 px |
| LiliPixel ONNX, WebGPU f32 (headless adapter, no `shader-f16`) | 51.4 s/step at 16 px, 176 s/step at 32 px |
| Backend chosen by the browser benchmark | wasm-f32 (0.913 s per 16 px CFG step) |
| Qualification | **Slow** |
| End-to-end generate, 4 variants at 16 px, 30 steps, through the studio UI | 5.0 min total (~75 s/image), 4/4 pass the technical contract |
| Procedural in the production build (`vite preview`) | 4 variants generated and persisted, no errors |

Screenshot of the real in-browser outputs: [`browser_lilipixel_onnx_generate.png`](benchmarks/2026-12-05-m4pro/browser_lilipixel_onnx_generate.png).
These are the first in-browser AI images: recognisable red potions at 16×16. Quality matches the
native engine's 16 px outputs, although the noise differs because the seeded generators differ.

Notes:
- WebGPU was ~65× slower than multithreaded WASM in headless Chromium on this machine. The cause is
  not diagnosed: likely CPU fallback for some ONNX operators or the headless adapter's limits. Headed
  Chrome or other GPUs were not measured. The runtime therefore **measures** the backends and keeps
  the fastest instead of assuming WebGPU is faster.
- Multithreading requires cross-origin isolation. The engine and `vite preview` send
  `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`.
  Static hosts must send the same headers, or WASM runs single-threaded (about 7× slower).

## 2026-12-13 — Blind test vs Sprite Fusion, Apple M4 Pro

Visual quality against [Sprite Fusion](https://www.spritefusion.com/pixel-art-gallery), a paid generator, on 12
prompts from its public gallery (6 at 32×32, 6 at 64×64). Harness, method and prompts:
[`benchmarks/vs-sprite-fusion/`](../benchmarks/vs-sprite-fusion/); raw numbers in its `results/2026-12-13/`.
Sprite Fusion's images are not committed. NgenSprite ran on MLX 8-bit, seed 1000, 4 variants, asset type
`sprite`, transparent, uncapped colours, **before** the size-aware FLUX prompt below was adopted.

| | Blind picks (12 rows, 1 judge) | At declared size | Compliant | Median colours | s/image |
|---|---|---|---|---|---|
| Sprite Fusion (gallery image) | **10** | 7/12 | 7/12 | 863 | not published |
| FLUX.2 klein (first seed) | 1.5 | 48/48 | 48/48 | 80 | 8.1 |
| Z-Image Turbo (first seed) | 0.5 | 48/48 | 48/48 | 72 | 18.4 |

- **Sprite Fusion wins clearly on visual quality.** The judge's diagnosis: the local models "look like a
  photorealistic image scaled down extremely", while Sprite Fusion "fits more detail on a small frame".
- Sprite Fusion's "64×64" gallery images are often 65–68 px and use hundreds of colours, so they fail
  NgenSprite's technical contract; ours always meet it. That is a contract difference, not a quality win.
- One judge and 12 rows: a direction, not a precise score.

Follow-up tests (3 prompts: a 32 px cat, a 32 px frog wizard, a 64 px samurai; seed 1000, 512 render):
- **Size-aware prompt** ("A 32x32 pixel art sprite of … Full body, fills the frame, clear silhouette, chunky
  readable pixels, detailed shading") improves framing and readability on FLUX.2 klein; now the default for
  subject assets. On Z-Image Turbo it made sprites noisier and broke silhouettes, so Z-Image keeps its prompt.
- **Render size does not fix chunkiness:** FLUX's pixel LoRA draws art pixels about 4 rendered px wide at any
  render size, so a 32 px target would need a ~128 px render to land 1:1. Naming the size in the prompt
  changes framing only, not pixel size.
- **Limbicnation/pixel-art-lora** (Apache-2.0, FLUX.2-klein-4B): produces noise on our base model in both
  mflux and diffusers at its recommended strength; at 0.05 it barely changes the output. Not usable as is.
- The remaining gap is the model's invention of detail (accessories, patterns, poses), not the pixel pipeline.

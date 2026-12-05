# Benchmarks

All numbers below were measured on one machine and are **not** projections for other hardware.
Every installation qualifies its own engines (Engines → Benchmark, or `ngensprite engines benchmark <id>`).

Reproduce:
```sh
ngensprite serve &                      # with the engines installed
ngensprite engines benchmark <engine>   # qualification (quick suite, 4 cases)
ngensprite benchmark -e <engine> ... --seeds 2 -o benchmarks/results   # standard suite (14 cases × seeds)
```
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

### Browser runtime (No Local Engine)
See the "Browser" section of the final report / `web/src/runtime/browser` notes. Its numbers are
recorded separately because they depend on the browser, the WebGPU adapter and the execution provider.

# Implementation decisions and deviations from the specification

Each entry gives the affected requirement, the decision, the justification and its consequences.

## D1. LiliPixel runs from vendored, audited code, not `trust_remote_code`
* **Requirement:** §6 LiliPixel engine; §7 and §15 forbid unaudited remote model code.
* **Decision:** The upstream DiT (`pipeline.py`) and the voyage-4-nano bidirectional Qwen3 wrapper
  are re-implemented in plain PyTorch (`engines/lilipixel/model.py`). Weights load from safetensors
  only, and the tokenizer comes from `tokenizer.json` through the `tokenizers` library.
* **Evidence:** Encoder parity against `transformers.Qwen3Model` with bidirectional masking: cosine
  ≥ 0.9999996 on real weights. Real images were generated and reviewed (see BENCHMARKS.md).
* **Consequence:** No dependency on `transformers` for LiliPixel. A new upstream architecture
  revision requires a reviewed code update.

## D2. Pixel processing without PixelOE/OpenCV
* **Requirement:** §17 proposes PixelOE, Pillow, OpenCV and NumPy.
* **Decision:** NumPy and Pillow only. The project has its own grid detection (fractional-period
  lattice scoring), pixel-aware downsampling (pre-quantise, then a centre-weighted majority vote per
  cell), OKLab palette maths, background removal, dithering and seamless processing.
* **Justification:** OpenCV is a large native dependency. The same algorithms must also run in
  TypeScript for the browser runtime, so one portable design serves both.
* **Consequence:** PixelOE's contrast-aware outline expansion is not reproduced. Outlines are an
  explicit option instead.

## D3. Inference workers are processes; procedural runs in threads
* **Requirement:** §5 one inference worker per device; §16 worker crash recovery.
* **Decision:** A spawned process per accelerator device (`engines/worker.py`), with a shared
  `Event` for cancellation. Procedural generation and image conversion are CPU-light and run in a
  thread pool lane, so they never queue behind AI jobs.

## D4. LiliPixel precision variants are chosen by measurement
* **Finding:** On Apple M4 Pro, bf16 on the CPU is about 13× slower than fp32, while MPS fp16 and
  fp32 run at the same speed. The variant order is therefore fp16 (GPU), then bf16 (CUDA/XPU), then
  fp32 (CPU and any device).

## D5. Pixel-grid validation: exact error, heuristic warning
* **Requirement:** §11 "one colour value per logical pixel".
* **Decision:** An output that is an exact integer up-scale (2–8×) of a smaller grid fails the
  contract. Softer lattices found by the heuristic detector only produce a warning, because flat
  procedural art produced false positives in testing.

## D6. Tile continuity metric
* **Requirement:** §11 measured wrap-around edge compatibility.
* **Decision:** The wrap seam is compared with the strongest interior boundary of the same
  orientation. Mean-based metrics flagged regular structure, such as mortar lines, as seams.
  Provisional warning threshold: 1.25 (pending §21 calibration).

## D7. Diffusion engines generate at an integer multiple of the logical grid
* SD 1.5 and FLUX.2 generate at about 512 px and SDXL at about 1024 px, rounded to multiples of 16.
  Tiles use circular padding on every Conv2d of the UNet and VAE (SD 1.5 and SDXL), which is a known
  technique for seamless textures.

## D8. SD 1.5 safety checker not downloaded
* The safety checker weights (608 MB) are excluded from the manifest. This is documented in the
  manifest's known limitations. The operator controls the content policy of a local tool.

## D9. Self-Hosted option links to the repository
* **Requirement:** §1 and §4 "Redirect to the GitHub repository".
* The Self-Hosted option opens https://github.com/cupskeee/NgenSprite. Forks can override this at
  build time with `VITE_REPO_URL`.

## D10. stable-diffusion.cpp, Blender and video models
* stable-diffusion.cpp (an *Experimental* candidate in the spec) is not integrated. The spec allows
  new runtimes only when benchmarks show a benefit. The PyTorch path is benchmarked first, and
  Diffusers already covers MPS, CUDA, ROCm, XPU and CPU.
* Blender and video models are *Deferred* in the spec. They appear as a deferred manifest entry that
  is never offered for install. Animation strips are available from the procedural engine.

## D11. ComfyUI not integrated
* The spec lists it as optional and subject to review. It would add a second orchestrator and its
  custom-node ecosystem executes arbitrary code, so it is not integrated.

## D12. Profiles are capped, not enforced
* The user can cap automatic routing at a profile (Settings → Engines). Explicit engine overrides
  remain possible, with warnings for unverified configurations (§3).

## D13. Browser AI uses an ONNX export of LiliPixel
* `CharlZKP/LiliPixel-V1-190M-ONNX` (OpenMDW-1.1) is pinned to a commit. onnxruntime-web runs it
  on WebGPU when available, with a WASM fallback. Downloads go to OPFS, falling back to the Cache
  API, with per-file SHA-256 checks. This is an unofficial export; see LICENSES.md.

## D14. Studio first-run flow: explicit AI choice, install without a blocking benchmark
* **Requirement:** §3 "attempt unverified configurations with warnings"; engines are qualified by
  measured benchmarks.
* Generate offers an engine switch (Auto on the local engine, Procedural, AI). Choosing **AI** is an
  explicit override: an installed engine that has not been benchmarked yet runs with a recorded
  warning in `job.fallbacks`, without a separate "allow unverified" tick. An engine whose benchmark
  *failed* still needs an explicit "Run anyway".
* Choosing AI before it is installed offers one action: accept the licences, download, then run the
  pending request. That install skips the automatic benchmark (`benchmark: false`), so the first
  sprite isn't queued behind a multi-minute suite. Automatic routing (Auto) still uses only
  benchmarked engines; the benchmark stays available on Engines.
* Time estimates in the UI come from finished jobs on this device, else the benchmark. They never
  change the qualification.

## D15. FLUX.2 klein on Apple's MLX runtime; per-variant render limits
* **Requirement:** engines are qualified by measured benchmarks; one engine process owns one inference
  worker per device; data-only weights, no remote code.
* FLUX.2 klein gains an `mlx-q8` variant (`runtime: "mlx"`, Apple Silicon, optional `mlx` extra = `mflux`,
  MIT). It reuses the installed, hash-checked safetensors package (no extra download) and quantizes to
  8-bit at load; the pixel LoRA is baked in. It runs in the same `mps` worker as PyTorch; the adapter loads
  one runtime at a time. The variant is listed first, so a benchmark on a Mac with MLX installed qualifies
  it, and routing follows that measured qualification. Reference images stay on PyTorch (mflux needs a
  separate edit model), recorded in `job.fallbacks`.
* Why: on an M4 Pro (48 GB) a 2048x2048 render (1024 px output) on PyTorch/MPS exhausted memory and once
  stalled macOS into a watchdog reboot. MLX 8-bit with tiled VAE decoding rendered it in 17.9 GB (152 s
  through the engine, 12 GB MLX peak). At 1024x1024 the runtimes are comparable (MLX 8-bit ~23 s vs PyTorch
  bf16 24 s per image, same quality); 4-bit dropped prompt detail, so it is not offered.
* Variants carry `max_working`, the largest measured-safe render: PyTorch FLUX 1024 (512 px output), MLX
  2048 (1024 px output). Outputs keep at least 2x2 rendered pixels per output pixel. The PyTorch cap is
  conservative on large CUDA GPUs (not measured there).
* Z-Image Turbo gets the same treatment (`mlx-q8` first, PyTorch `bf16` capped at a 1024 render). Its
  transformer is published in float32 (~25 GB on disk); the old 34 GB memory estimate assumed that size in
  memory and wrongly marked it incompatible on a 48 GB Mac. Estimates (MLX ~16 GB, PyTorch ~24 GB) are
  provisional until its benchmark runs. Measured after install: MLX 8-bit 12.2 GB peak.
* `resolutions.small_working` lets an engine render small art (up to `small_max_side`, default 64 px) at a
  smaller size unless the request uses Quality mode. Z-Image Turbo uses 512 (trained near 1024): ~18 s instead
  of ~75 s per 64 px sprite; on two test seeds the 512 renders stayed clean pixel art but drifted more
  (loud backgrounds, one stray detail), which a re-roll or Quality mode fixes.
* Adding `mflux` resolves `huggingface-hub` to 1.x (mflux requires <2.0), which moves `transformers` from
  5.26 to 5.24.1 for all installs. The unit and real-model inference suites pass on these versions.

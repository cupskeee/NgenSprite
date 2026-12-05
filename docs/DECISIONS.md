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

## D9. Self-Hosted option links to the repository only when configured
* **Requirement:** §1 and §4 "Redirect to the GitHub repository".
* **Decision:** The repository URL is injected at build time (`VITE_REPO_URL`). This repository has
  no published remote, so the default build shows the self-hosting instructions instead of guessing
  a URL that might belong to someone else.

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

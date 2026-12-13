# Changelog

All notable changes to NgenSprite. The format follows [Keep a Changelog](https://keepachangelog.com/),
and versions follow [Semantic Versioning](https://semver.org/). 0.x releases are pre-releases.

## [Unreleased]

### Fixed
- Browser studio: installing LiliPixel ONNX could leave the engine unusable ("tokenizer.json missing
  (browser cache evicted?)"). The page and the jobs worker raced on a shared storage probe, so one of
  them looked for the model in the wrong browser storage. The store now uses the backend an install
  already lives in, and probes with a unique name only when nothing is installed.
- Browser studio: multithreaded WASM inference for LiliPixel hung forever at 0% CPU. The bundled
  onnxruntime glue started its worker threads from our own jobs-worker script, so they never became
  ready. The glue is now served as its own file and onnxruntime is pointed at it.

- Browser studio: progress, Cancel and new submissions froze while LiliPixel was generating (the
  worker never returned to its message loop between sampling steps). Progress now updates every step
  and Cancel takes effect within a second.
- Opening the browser studio in a second tab no longer marks the first tab's running download or
  generation as interrupted (only one tab recovers jobs, via a Web Lock).

### Changed
- FLUX.2 klein: the prompt is encoded once per job (not once per variant) and the ~8 GB text encoder is
  freed while the image renders, then reloaded for the next job. Peak GPU memory at 512 px fell from
  25.7 GB to 19.3 GB (Apple M-series, 2 variants); outputs are pixel-identical.
- Apple GPUs: the inference worker caps PyTorch's GPU memory at the recommended working set
  (`PYTORCH_MPS_HIGH_WATERMARK_RATIO=1.0`, low 0.8), so an oversized render fails with an out-of-memory
  error instead of pushing macOS into swap. Set either variable yourself to override.
- Studio time estimates only use measurements taken near the requested size.
- Prompts are no longer capped at 1000 characters (API, MCP, CLI, studio). Each engine still reads only
  up to its text encoder's limit (LiliPixel 96 tokens, SD 1.5/SDXL 77, FLUX.2 klein 512); when a prompt
  is longer, the job now says so in its notes instead of silently ignoring the rest.
- Studio first-run flow (decision D14): Generate has an engine switch (Procedural · instant / AI,
  plus Auto on the local engine). Choosing AI when it isn't installed downloads it and then makes
  your sprite in one step, with an honest size/speed note and a download indicator on every page.
  AI defaults to 1 variant, size and type choices follow the engine, and the Generate button shows
  a time estimate measured on this device.
- Results stay on the Generate page across reloads and page switches; each result has a PNG
  download. Notes are shown once, errors are explained in plain language, empty prompts are blocked.
- Engines page: engines first, live progress with Cancel and resume, honest install dialog,
  readable benchmark results; hardware details and routing profiles are collapsed.
- Auto now says why it skipped an installed AI engine (fallbacks are never silent).
- Settings: clearer storage labels and a "Keep my data" (persistent storage) button. Assets:
  "Export all projects" from the default view. Mobile layout fits the screen; modals manage focus.

### Added
- **Pixel size** (`processing.pixel_scale`, studio "Pixel size" 1x/2x/4x/8x, CLI `--pixel-size`): each art pixel
  becomes NxN output pixels. Engines generate at the art size (output / N) and the pipeline snaps, quantizes and
  validates at that true grid, then scales up exactly, so large outputs come out crisp and generate much faster
  (1024 px at 8x is 128-pixel art). Works for every engine in both runtimes; e.g. SD 1.5 makes 1024 px outputs
  in ~17 s/image, LiliPixel 64-pixel art at 512 px.
- Z-Image Turbo on Apple's MLX runtime as well (8-bit), and a corrected memory estimate: its transformer is stored
  in float32 on disk, so the old estimate wrongly marked it incompatible on 48 GB Macs. Small art (up to 64 px)
  renders at 512 instead of 1024 unless Quality mode is chosen (`resolutions.small_working`): 4x faster, so Z-Image
  qualifies as Verified at 18.4 s/image on an M4 Pro (79.5 s before).
- FLUX.2 klein on Apple's MLX runtime (Apple Silicon, `mlx` extra), decision D15. It renders FLUX outputs up
  to **1024 px** (2048x2048 renders) in ~18 GB, where PyTorch on Apple GPUs is capped at 512 px. Routing
  switches to it after FLUX's benchmark (measured 7.8 s/image on an M4 Pro); reference images keep using
  PyTorch, with a note. The server accepts up to 1024 px by default (`max_dimension`).
- Hosted No Local Engine studio at https://ngensprite.yusuframadhan.dev (Cloudflare static assets,
  in-browser LiliPixel on WebGPU or WASM). Assets over the host's 25 MiB per-file limit (the WebGPU
  onnxruntime wasm) are published as checksummed parts and joined in the browser
  (`web/scripts/split-assets.mjs`).

## [0.1.1] - 2026-12-06

### Fixed
- `ngensprite convert --validate-only` (and the `convert_image` MCP tool with `validate_only`) reported
  correctly transparent sprites as non-compliant: it assumed opaque images unless told otherwise.
  Validate-only now reads transparency from the image itself.
- `ngensprite serve` no longer writes the access token to its output when that output is not an
  interactive terminal (log files, pipes, `nohup`, notebooks), so shared logs don't leak it.
- The MCP server and the browser runtime reported a hardcoded version (`0.1.0`). Both now read the
  real one, and the release workflow refuses to publish if `pyproject.toml`, `__init__.py` and
  `web/package.json` disagree.
- `ngensprite engines list` showed the deferred Blender/video entry as "installed".

### Changed
- Model downloads no longer log every HTTP request at INFO level.

### Added
- Kaggle benchmark notebook (`benchmarks/notebooks/kaggle_benchmark.ipynb`): benchmark NgenSprite on a
  free NVIDIA T4, with an internet preflight check that explains how to enable access.
- First NVIDIA results: LiliPixel is **Verified** on a Tesla T4 at 5.2 s/image (2.3× the M4 Pro),
  and the same seeds reproduce the same sprites across CUDA and MPS
  ([docs/BENCHMARKS.md](docs/BENCHMARKS.md)).
- New README with a gallery of real outputs and studio screenshots; this changelog.

### Project
- CI skips docs-only commits, runs the engine and studio checks separately, caches dependencies,
  and cancels superseded runs.

## [0.1.0] - 2026-12-05

First public pre-release.

- Native engine (FastAPI) with studio, REST/SSE API, CLI and MCP (stdio + Streamable HTTP).
- Hardware detection, benchmark-based qualification (Verified / Slow / Untested / Failed) and
  generation profiles derived from measurements.
- Engines: procedural, LiliPixel 190M, SD 1.5 + PixelArtRedmond, SDXL + Pixel Art XL,
  FLUX.2 klein 4B + pixel LoRA, Z-Image Turbo (experimental), all with pinned manifests and verified
  downloads.
- Pixel pipeline and output validator; pixel editor with layers, frames, selection and palettes.
- No Local Engine browser studio with bit-identical procedural generation and LiliPixel via ONNX.
- Portable PNG + JSON projects, exports for Aseprite/LibreSprite/Pixelorama, Docker self-hosting.

[0.1.1]: https://github.com/cupskeee/NgenSprite/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/cupskeee/NgenSprite/releases/tag/v0.1.0

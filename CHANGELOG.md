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

### Added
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

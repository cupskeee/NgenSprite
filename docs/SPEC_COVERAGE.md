# Specification coverage audit

Status legend: **Done (verified)** means implemented and exercised by an automated test or a
measured run on real hardware. **Done (unverified here)** means implemented, but the required
hardware or environment was not available. **Partial** means part of the requirement is
implemented and the gap is stated. **Deferred** means deferred by the spec itself.

| § | Requirement | Status | Evidence / notes |
|---|---|---|---|
| 1 | Local Engine | Done (verified) | `ngensprite serve`; studio on loopback; e2e tests (`tests/test_e2e_server.py`, `web/e2e/studio.spec.ts`) |
| 1 | No Local Engine | Done (verified: procedural, processing, storage, exports, model install, real in-browser LiliPixel generation, qualified Slow) | `web/src/runtime/browser`; 88 vitest tests; headless Chromium runs |
| 1 | Self-Hosted | Done (verified: Docker CPU image, TLS/remote-bind policy) | `Dockerfile`, `docker-compose.yml`, docs/SELF_HOSTING.md. Repository link is injected at publish time (D9) |
| 2 | OS/CPU/GPU/driver/backend/memory/storage/precision detection | Done (verified on macOS arm64 + Linux arm64 container) | `hardware/probe.py` (subprocess, backend init benchmark) |
| 2 | Qualification process (8 steps) | Done (verified) | compatibility → install → benchmark → Verified/Slow/Untested/Failed (`service._run_benchmark`), BENCHMARKS.md |
| 2 | Browser qualification via browser APIs/WebGPU/storage/benchmarks | Done (verified) | `browser/hardware.ts`; benchmark job measures each backend and keeps the fastest |
| 3 | Profiles from measurements, multiple configs, lower-profile selection, unverified with warnings | Done (verified) | `hardware.assign_profiles`, selector profile cap, `allow_unverified` (tests/test_selector.py) |
| 4 | User flows (all three) | Done (verified) | Landing → Local / No Local / Self-Hosted; Connect screen; Engines page install, licence and benchmark flow |
| 5 | Component architecture, one worker per device | Done (verified) | docs/ARCHITECTURE.md; worker crash test |
| 6 | Procedural (baseline) | Done (verified) | 28/28 benchmark outputs; native ≡ browser (58/58 bit-identical) |
| 6 | LiliPixel 190M | Done (verified, MPS + CUDA) | Verified 12.0 s/image (M4 Pro), 5.2 s/image (Tesla T4); vendored, audited code (D1) |
| 6 | SD 1.5 | Done (verified, MPS) | Verified 15.3 s/image; weak artistic adherence for single objects |
| 6 | SDXL + Pixel Art XL | Done (verified, MPS) | qualified **Slow** (69 s/image) on M4 Pro |
| 6 | FLUX.2 klein 4B + LoRA | Done (verified, MPS) | Verified 9.1 s/image; multi-reference editing test passes |
| 6 | Z-Image Turbo | Done (unverified here) | adapter + pinned manifest; 33 GB download not performed (disk) |
| 6 | stable-diffusion.cpp | Not integrated | experimental candidate; spec allows runtimes only when benchmarks justify (D10) |
| 6 | Blender / video models | Deferred | deferred manifest entry, never installable |
| 6 | Adapter interface (8 capabilities) | Done (verified) | `engines/base.py` |
| 6 | No automatic third-party executables | Done | adapters are in-tree; manifests are data only |
| 7 | Manifests: ids, deps, platforms, features, precisions, URLs, sizes, SHA-256, licences, status | Done (verified) | `registry/manifests/*.json`, `scripts/build_manifest.py`, test that pins are commits |
| 7 | Resume, integrity, disk preflight, staging, rollback | Done (verified) | `tests/test_packages.py`; real 27 GB of downloads over an unstable link |
| 7 | Data-only weights; audited code | Done | safetensors/ONNX only; `trust_remote_code` never used |
| 8 | Text-to-pixel, sprites, icons, procedural, image-to-pixel, palettes, transparency, batch, reference | Done (verified) | API/inference tests; reference via SD 1.5 img2img and FLUX multi-reference |
| 8 ext | Environments, variations, seamless tiles, tilesets, animation strips, custom LoRA weight | Partial | environments, tiles, Wang tilesets and animation strips (procedural) exist. Directional sprites, equipment layering, custom model training: **not implemented** (extended, need quality benchmarks first) |
| 9 | Generation controls + modes, engine-specific controls only where supported | Done (verified) | `schemas.GenerateRequest`, `check_features`, selector modes |
| 10 | Grid detection/reconstruction, downsampling, palettes, background, alpha, outline, dithering, seamless, frame alignment, sheets | Done (verified) | `pixel/*`, tests/test_pixel.py; TS mirror |
| 11 | Technical contract + repair or warning, metadata | Done (verified) | `validate.py`; every benchmark output validated |
| 11 | Artistic evaluation (human primary) | Partial | AI visual review recorded; **human acceptance not yet collected** |
| 12 | Editor initial set | Done (verified) | Playwright editor test |
| 12 ext | Layers, animation timeline, sheet editing, tile preview | Done (verified in UI test) | full tilemap editor not implemented (3×3 tile preview only) |
| 12 | Interop (Pixelorama/LibreSprite/Aseprite) | Done (formats) | PNG, sheet + JSON, GIF, GPL, HEX. Opened in those apps? **Not verified** |
| 13 | Deployment-dependent storage, portability, rebuildable index, backups, usage monitoring, eviction handling | Done (verified) | storage tests; browser eviction detected and reported in a real run |
| 14 | MCP stdio + Streamable HTTP, 6 tools, resources, idempotency, async jobs, previews, scoped access | Done (verified with the official Python MCP client) | tests/test_api.py, tests/test_e2e_server.py |
| 14 | Client templates/docs | Done | `ngensprite mcp-config`, docs/MCP.md |
| 15 | Security list | Done (verified where testable) | SECURITY.md; tests for auth, host, origin, traversal, symlinks, zip, integrity, bind policy |
| 16 | Recovery table | Done (verified: worker crash, interrupted/corrupt download, storage, duplicate, missing index, validation repair, eviction); OOM/backend fallback paths implemented, not triggered on this machine | |
| 17 | Proposed stack | Followed, with deviations D2 (no OpenCV/PixelOE) and D10 (no sd.cpp) | |
| 18 | Benchmark suite, metrics | Partial | latency, peak memory, technical pass rate, installation footprint measured; artistic acceptance, prompt adherence, reference consistency and time per usable asset need human review |
| 19 | Open-source requirements | Done | Apache-2.0, licence matrix, docs, CONTRIBUTING, pinned manifests, configurable download source (`NGENSPRITE_HF_ENDPOINT`) |
| 21 | Acceptance criteria | See final report | clean-machine install verified for macOS (isolated `uv tool`) and the Docker CPU image only |

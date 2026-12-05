# NgenSprite

Local-first, open-source pixel art generation and editing. NgenSprite runs on your own hardware with
no accounts, credits, cloud inference or telemetry.

- **Three ways to run:** the **Local Engine** (native service plus a studio at `http://127.0.0.1:7860`),
  **No Local Engine** (the studio runs entirely in the browser, with procedural generation, pixel
  processing and LiliPixel on WebGPU or WASM), or **Self-Hosted** (the same native runtime on your
  server, with TLS and token auth).
- **Hardware-adaptive:** the engine detects OS, CPU, GPU, memory, storage, precisions and backends.
  It benchmarks each engine on *your* machine (Verified / Slow / Untested / Failed) and derives the
  Low, Medium, High, Extra High and Max profiles from those measurements.
- **Interchangeable engines:** procedural generators, LiliPixel 190M (native 16/32/64 px),
  SD 1.5 + PixelArtRedmond, SDXL + Pixel Art XL, FLUX.2 [klein] 4B + pixel LoRA, and Z-Image Turbo
  (experimental). Each engine has a versioned manifest with pinned revisions and SHA-256 checksums.
- **Output contract:** each image goes through pixel-grid reconstruction, palette quantisation or
  mapping, background and alpha cleanup, optional outline, dithering and seamless processing. It is
  then validated (exact size, one colour per pixel, palette, alpha, PNG, tile seams, frame
  consistency) and repaired or flagged.
- **Editor:** pencil, eraser, fill, picker, line, rectangle, selection with move, flip and rotate,
  mirror drawing, palettes and colour replacement, layers, animation frames with onion skin and
  playback, a 3×3 tile preview, undo and redo, and import and export.
- **Portable storage:** projects are PNG files with JSON sidecars plus a rebuildable SQLite index.
  Zip projects move between native and browser runtimes. Exports include PNG, sprite sheets with
  Aseprite-style JSON, GIF, `.gpl` and `.hex`.
- **MCP:** a built-in MCP server (stdio and Streamable HTTP) with `get_capabilities`, `generate`,
  `convert_image`, `get_job`, `cancel_job` and `find_assets`. It shares the engine's queue, models
  and workspace with the studio, REST API and CLI.

## Quick start

```sh
scripts/install.sh            # macOS / Linux (Windows: scripts\install.ps1)
ngensprite serve --open       # prints http://127.0.0.1:7860/#token=...
```

In the studio, open **Engines**, install an engine (for example LiliPixel, 1.5 GB), and let the
benchmark qualify it. Then use **Generate**. The procedural engine works immediately, with no download.

CLI:
```sh
ngensprite generate "red health potion" -t item -s 32x32 -n 4 --colors 12 -o out/
ngensprite convert screenshot.png --colors 16 -o out/       # auto-detects the pixel grid
ngensprite mcp-config --client claude-desktop
```

## Documentation

| | |
|---|---|
| [docs/INSTALL.md](docs/INSTALL.md) | installation for every deployment |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | components, request lifecycle, isolation and recovery |
| [docs/DECISIONS.md](docs/DECISIONS.md) | implementation decisions and deviations from [SPEC.md](SPEC.md) |
| [docs/HARDWARE.md](docs/HARDWARE.md) | backends, verified and unverified compatibility |
| [docs/BENCHMARKS.md](docs/BENCHMARKS.md) | measured results and how to reproduce them |
| [docs/API.md](docs/API.md) | REST and SSE API |
| [docs/MCP.md](docs/MCP.md) | MCP transports, tools and client configuration |
| [docs/STORAGE.md](docs/STORAGE.md) | project and asset formats, interoperability |
| [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md) | remote and self-hosted deployment, Docker |
| [docs/LICENSES.md](docs/LICENSES.md) | model, runtime and dependency licence matrix |
| [docs/RELEASING.md](docs/RELEASING.md) | release workflow and assets |
| [SECURITY.md](SECURITY.md) · [CONTRIBUTING.md](CONTRIBUTING.md) | |

## Development

```sh
uv sync --all-extras && (cd web && npm ci)
uv run pytest                                         # unit, API, security, e2e
NGENSPRITE_RUN_INFERENCE=1 uv run pytest tests/test_inference.py   # real models (installed ones)
cd web && npx vitest run && npx tsc --noEmit -p . && npx playwright test
```

## License

Apache-2.0. Model weights are not distributed. They are downloaded from their upstream repositories
under their own licenses, some of which are not OSI open source. See [docs/LICENSES.md](docs/LICENSES.md).

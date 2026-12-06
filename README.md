<p align="center">
  <img src="docs/readme/hero.png" alt="NgenSprite: local-first pixel art studio" width="100%">
</p>

<p align="center">
  <a href="https://github.com/cupskeee/NgenSprite/actions/workflows/ci.yml"><img src="https://github.com/cupskeee/NgenSprite/actions/workflows/ci.yml/badge.svg" alt="CI (engine)"></a>
  <a href="https://github.com/cupskeee/NgenSprite/actions/workflows/ci-web.yml"><img src="https://github.com/cupskeee/NgenSprite/actions/workflows/ci-web.yml/badge.svg" alt="CI (studio)"></a>
  <a href="https://github.com/cupskeee/NgenSprite/releases"><img src="https://img.shields.io/github/v/release/cupskeee/NgenSprite?include_prereleases&label=release&color=ffb347" alt="Release"></a>
  <img src="https://img.shields.io/badge/python-3.11%E2%80%933.14-41a6f6" alt="Python 3.11–3.14">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-7bd88f" alt="Apache-2.0"></a>
  <img src="https://img.shields.io/badge/telemetry-none-73eff7" alt="No telemetry">
</p>

<p align="center">
  <b>Generate, clean up, edit and export game-ready pixel art on your own hardware.</b><br>
  No accounts, no credits, no cloud inference. Your GPU, your models, your files.
</p>

---

## Why NgenSprite exists

**I got tired of paying to make pixel art.**

Sprite Fusion, PixelLab, SpriteCook, Sprite AI, Ludo.ai, AutoSprite: I'm done with credit meters,
monthly subscriptions and "upgrade to Pro" buttons for pixel-art generation. Paying per sprite for
compute your own GPU can do. Renting access to your own workflow from someone else's servers.

**NgenSprite is my middle finger to all of that. 🖕**

It's free and open source, and it runs on your own hardware. No accounts, no credits, no
subscriptions, no telemetry, no paywalled features. Once the models are downloaded it works
offline, and nobody can take it away, reprice it or shut it down.

### What you get

Most AI "pixel art" is a large blurry image that only *looks* like pixel art. NgenSprite gives you
**real pixel art**: the exact size you asked for, one colour per pixel, a bounded palette and clean
transparency. Every output passes through a pixel pipeline and a validator before it is saved.

- 🧪 **Measured, not guessed.** NgenSprite benchmarks every engine on *your* machine and routes
  requests to configurations that are actually Verified there.
- 🔌 **Interchangeable engines.** Procedural generators, LiliPixel 190M, SD 1.5, SDXL and FLUX.2 klein,
  behind one API. Pick an engine or let the selected mode choose.
- 🎨 **A real editor.** Layers, animation frames with onion skin, selection and transforms, palette
  replacement, and a seamless-tile preview.
- 🤖 **Built for agents.** A built-in MCP server lets Claude, Cursor or any MCP client generate and
  process sprites, sharing the same queue and models as the studio.
- 🌐 **Three ways to run.** Local Engine, a no-install browser studio, or self-hosted.

## What it makes

<p align="center">
  <img src="docs/readme/gallery.png" alt="Real NgenSprite outputs from FLUX.2 klein, LiliPixel, procedural generators and SDXL" width="90%">
</p>
<p align="center"><sub>Real outputs from the <a href="docs/BENCHMARKS.md">benchmark run</a> (fixed prompts, seeds 7 and 8; the better of the two seeds was picked by hand), shown at native resolution scaled up with nearest-neighbour. Nothing was retouched.</sub></p>

## Quick start

**Try it in your browser**, nothing to install: [ngensprite.yusuframadhan.dev](https://ngensprite.yusuframadhan.dev)
(procedural generation, editing and in-browser LiliPixel; the AI model downloads only when you ask).

**From a release** (no clone, no Node.js):

```sh
uv tool install "ngensprite[ml] @ https://github.com/cupskeee/NgenSprite/releases/download/v0.1.1/ngensprite-0.1.1-py3-none-any.whl"
ngensprite serve --open
```

Drop `[ml]` for a procedural-only install without PyTorch. Then open **Engines**, install a model
(LiliPixel is 1.5 GB) and let the benchmark qualify it. The procedural engine works immediately.

<details>
<summary><b>From source</b></summary>

```sh
git clone https://github.com/cupskeee/NgenSprite.git && cd NgenSprite
scripts/install.sh            # Windows: powershell -File scripts\install.ps1
ngensprite serve --open
```
</details>

<details>
<summary><b>Docker (self-hosting, CPU)</b></summary>

```sh
docker compose up -d --build
docker compose exec ngensprite ngensprite token   # open http://127.0.0.1:7860/#token=<token>
```
See [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md) for TLS, remote access and GPU notes.
</details>

## Three ways to run

| | **Local Engine** | **No Local Engine** | **Self-Hosted** |
|---|---|---|---|
| Install | `ngensprite serve` | none: [open it in your browser](https://ngensprite.yusuframadhan.dev) | native or Docker on your server |
| AI engines | LiliPixel, SD 1.5, SDXL, FLUX.2 klein (Z-Image experimental) | LiliPixel via WASM (WebGPU when served by the engine) | same as Local Engine |
| Acceleration | CUDA · MPS · ROCm · XPU · CPU | browser | your server's hardware |
| Storage | project folders (PNG + JSON) | browser storage, with zip export | your volumes |
| API · CLI · MCP | ✓ | — | ✓ (token + TLS) |

## The studio

<table>
  <tr>
    <td width="50%"><img src="docs/readme/studio-generate.png" alt="Generate page"><br><sub><b>Generate.</b> In Auto mode this request ran on the Verified LiliPixel engine; each variant is validated.</sub></td>
    <td width="50%"><img src="docs/readme/studio-editor.png" alt="Pixel editor"><br><sub><b>Edit.</b> A FLUX.2 output open in the pixel editor: layers, frames, palette tools, undo.</sub></td>
  </tr>
  <tr>
    <td colspan="2"><img src="docs/readme/studio-engines.png" alt="Engines page"><br><sub><b>Engines.</b> Measured hardware, backend init benchmarks, and profiles derived from per-engine qualification.</sub></td>
  </tr>
</table>

## Engines

Measured on an Apple M4 Pro (48 GB, MPS), plus LiliPixel on an NVIDIA Tesla T4 (free Kaggle GPU). Your machine measures its own; see [docs/BENCHMARKS.md](docs/BENCHMARKS.md).

| Engine | Best at | Status here | Speed | Peak memory | Download |
|---|---|---|---|---|---|
| **Procedural** | icons, tiles, tilesets, backgrounds, animation strips | Verified | instant | — | built in |
| **LiliPixel 190M** | native 16/32 px sprites and icons | Verified | 12 s/image (M4 Pro) · **5 s/image (T4)** | 2 GB · 1.3 GB | 1.5 GB |
| **FLUX.2 klein 4B** + pixel LoRA | best overall, reference editing | Verified | 9 s/image | 19 GB | 16 GB |
| **SD 1.5** + PixelArtRedmond | environments | Verified | 15 s/image | 7 GB | 2.2 GB |
| **SDXL** + Pixel Art XL | detailed environments | Slow | 69 s/image | 17 GB | 7.3 GB |
| **LiliPixel** in the browser | no-install sprites | Slow | ~75 s/image at 16 px | — | 1.1 GB |

Every model download is pinned to an upstream commit and checked against SHA-256. Licences are shown
before you download; some weights (SD 1.5, SDXL) are not OSI open source. See [docs/LICENSES.md](docs/LICENSES.md).

## Use it from the CLI

```sh
ngensprite generate "red health potion" -t item -s 32x32 -n 4 --colors 12 -o out/
ngensprite generate "knight" -t animation --frames 4 -s 32x32 -o out/
ngensprite convert screenshot.png --colors 16 -o out/      # auto-detects the pixel grid
ngensprite convert sprite.png --validate-only               # check the output contract
```

## Use it from an AI agent (MCP)

```sh
claude mcp add ngensprite -- ngensprite mcp        # Claude Code
ngensprite mcp-config --client claude-desktop      # or cursor, vscode, http
```

Tools: `get_capabilities` · `generate` · `convert_image` · `get_job` · `cancel_job` · `find_assets`.
Jobs return immediately with an id and finish with image previews, validation results and asset URIs.
No filesystem, shell or delete access is exposed. See [docs/MCP.md](docs/MCP.md).

## How it works

```mermaid
flowchart LR
  UI[Studio] --> API
  CLI --> API
  MCP[MCP stdio / HTTP] --> API
  API[Engine service] --> SEL[Selector: measured qualification]
  SEL --> W[Worker per device]
  W --> ENG[Engine adapters]
  ENG --> PIPE[Pixel pipeline]
  PIPE --> VAL[Validator + repair]
  VAL --> STORE[(PNG + JSON workspace)]
```

One engine process owns the inference workers, so the studio, CLI and agents all share the same
loaded models and queue. Details are in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

## Documentation

| | |
|---|---|
| [Install](docs/INSTALL.md) · [Self-hosting](docs/SELF_HOSTING.md) | every deployment option |
| [Architecture](docs/ARCHITECTURE.md) · [Decisions](docs/DECISIONS.md) | design and deviations from [SPEC.md](SPEC.md) |
| [Hardware](docs/HARDWARE.md) · [Benchmarks](docs/BENCHMARKS.md) | what was measured, and on what |
| [API](docs/API.md) · [MCP](docs/MCP.md) · [Storage](docs/STORAGE.md) | interfaces and file formats |
| [Licences](docs/LICENSES.md) · [Security](SECURITY.md) · [Releasing](docs/RELEASING.md) | |
| [Spec coverage](docs/SPEC_COVERAGE.md) | requirement-by-requirement status |

## Status

**v0.1 pre-release.** Verified on macOS (Apple silicon, MPS), on an NVIDIA Tesla T4 (LiliPixel, via
Kaggle), on Linux CPU in Docker, and in CI on Ubuntu, macOS and Windows. Not yet measured on other
NVIDIA GPUs or on AMD or Intel GPUs. Artistic quality has been
reviewed by eye, not yet by a human study. Known issues: MCP over HTTP on Windows
([details](docs/MCP.md#known-issues)); use stdio there.

## Contributing

Contributions are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md); new engines need a pinned
manifest, a reviewed adapter and benchmark results. Running `ngensprite benchmark` on hardware we
have not measured (especially NVIDIA and AMD) is one of the most useful contributions. No GPU? Run
the benchmark on a free Kaggle T4:

[![Open in Kaggle](https://kaggle.com/static/images/open-in-kaggle.svg)](https://kaggle.com/kernels/welcome?src=https://github.com/cupskeee/NgenSprite/blob/main/benchmarks/notebooks/kaggle_benchmark.ipynb)

<sub>If the button doesn't open the notebook: on Kaggle, choose **Create → New Notebook → File → Import Notebook** and paste `https://github.com/cupskeee/NgenSprite/blob/main/benchmarks/notebooks/kaggle_benchmark.ipynb` (or upload the downloaded `.ipynb`).</sub>

## License

Apache-2.0. Model weights are not distributed. They are downloaded from their upstream repositories
under their own licences.

<sub>The banner illustration was generated with an image model (OpenAI Codex image generation). Every
sprite in "What it makes" and every studio screenshot is real NgenSprite output.</sub>

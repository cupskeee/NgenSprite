# Installation

## Requirements
- Python 3.11–3.14 (the installer uses 3.12 through `uv`)
- [uv](https://docs.astral.sh/uv/)
- Node.js 20+ to build the studio bundle from source. Release builds ship it prebuilt.
- For AI engines: PyTorch with one of these backends: CUDA (NVIDIA), MPS (Apple silicon), ROCm (AMD
  Linux), XPU (Intel) or CPU. Disk space depends on the engines you install, from 1.5 GB (LiliPixel)
  to 16 GB (FLUX.2 klein).

## Local Engine

### From a release (no clone, no Node.js)
Download the wheel from https://github.com/cupskeee/NgenSprite/releases and install it with uv:
```sh
uv tool install "ngensprite[ml] @ <path-or-URL-of>/ngensprite-<version>-py3-none-any.whl"
ngensprite serve --open
```
Drop `[ml]` for a procedural-only install without PyTorch. Each release lists `SHA256SUMS`.

On Apple Silicon, add the `mlx` extra (`ngensprite[ml,mlx]`) to run FLUX.2 klein on Apple's MLX runtime: about
the same speed at small sizes, but it renders up to 1024 px outputs (2048x2048) in ~18 GB where PyTorch tops out at
512 px. After installing it, run FLUX's benchmark on **Engines** so routing switches to the MLX variant.

### From source

macOS / Linux:
```sh
git clone https://github.com/cupskeee/NgenSprite.git ngensprite && cd ngensprite
scripts/install.sh            # add --no-ml for procedural-only (no PyTorch)
ngensprite serve --open
```
Windows (PowerShell):
```powershell
git clone https://github.com/cupskeee/NgenSprite.git ngensprite; cd ngensprite
powershell -ExecutionPolicy Bypass -File scripts\install.ps1
ngensprite serve --open
```

`ngensprite serve` prints a studio URL that contains the access token
(`http://127.0.0.1:7860/#token=…`). The studio then:
1. detects hardware (Engines → Hardware),
2. shows profiles and engine packages with their size, licenses and compatibility,
3. downloads, verifies and benchmarks the engines you choose,
4. generates, edits, saves and exports assets.

Headless / CLI only:
```sh
ngensprite hardware
ngensprite engines list
ngensprite engines install lilipixel-v1 -y
ngensprite generate "red health potion" -t item -s 32x32 -n 4 -o out/
```

## No Local Engine
Open the static studio (the same `web/dist` bundle, hostable anywhere) and choose **No Local Engine**.
Static hosts should send `Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp`. Without them, in-browser AI runs single-threaded and
about 7× slower.
Nothing is installed. LiliPixel's browser model (~1.1 GB) downloads only when you click Install on
the Engines page.

## From source (development)
```sh
uv sync --all-extras
(cd web && npm ci)
scripts/build.sh
uv run ngensprite serve --open
```

## Uninstall
`uv tool uninstall ngensprite`. Data stays in the platform data and cache directories that
`ngensprite serve` prints (workspace and models). Delete them by hand to remove everything.

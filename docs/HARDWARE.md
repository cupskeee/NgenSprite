# Hardware compatibility

NgenSprite never assumes capability from a hardware name. On first use, and on **Re-detect**, the
engine:

1. probes the OS, CPU, RAM, storage, GPU name and driver (`nvidia-smi` and `system_profiler` when
   present) in a subprocess, and inspects PyTorch backends (CUDA, ROCm via HIP, MPS, XPU, CPU);
2. **initialises** each backend and times a 1024² matmul, recording failures instead of assuming
   support;
3. records supported precisions (fp32, fp16, bf16, fp8 where measured) and available quantisation
   libraries;
4. checks each engine variant against usable memory (unified memory gets 25–30% headroom), backend
   support and free storage before any download;
5. after installation, runs a representative generation benchmark that records seconds per image,
   load time, peak memory (CUDA allocator, MPS driver memory, or process RSS on CPU) and technical
   pass rate, then marks the configuration **Verified** (≤ 60 s/image), **Slow**, **Untested** or
   **Failed**.

Profiles and Auto-mode routing use only those measurements.

## Backends

| Backend | Code path | Status in this repository |
|---|---|---|
| Apple MPS (Metal) | PyTorch MPS; MLX for FLUX.2 klein (optional `mlx` extra) | Measured on Apple M4 Pro, 48 GiB unified memory (macOS 27.2): procedural, LiliPixel, SD 1.5 and FLUX.2 klein **Verified**; SDXL **Slow** (69 s/image). FLUX.2 klein on MLX (8-bit): **Verified**, 7.8 s/image quick suite, 1024 px outputs in 152 s at 12 GB MLX peak — see BENCHMARKS.md |
| CPU (arm64 macOS) | PyTorch CPU | Probe and procedural verified. LiliPixel fp32 measured at the same per-step speed as MPS in a profiling run. bf16 on CPU is ~13× slower, so the variant order avoids it |
| CPU (Linux arm64, Docker) | PyTorch CPU wheels | Container built and run: probe, API, auth, procedural generation, studio. AI engines not benchmarked in the container |
| NVIDIA CUDA | PyTorch CUDA, fp16/bf16, optional model CPU offload | **Measured on Tesla T4** (Kaggle, Linux x86_64, CUDA 13): LiliPixel **Verified**, 5.2 s/image, 1.3 GB peak. SD 1.5, SDXL and FLUX.2 not yet run on CUDA. T4 bf16 is emulated |
| AMD ROCm | PyTorch HIP build (reported as `rocm`) | **Untested here** |
| Intel XPU | PyTorch XPU | **Untested here** |
| Windows | install.ps1, CUDA or CPU wheels | Python test suite passes in Windows CI (CPU). GPU inference on Windows not measured |
| Browser WASM (multithreaded) | onnxruntime-web | Measured in headless Chromium 158 on M4 Pro: LiliPixel ONNX **Slow** (~75 s/image at 16 px). WebGPU path ran but was much slower in headless mode; other browsers and GPUs not measured |

"Untested here" means the code supports the backend, but this release includes no measured results
for it. On such machines the engine itself measures and qualifies configurations before
recommending them.

## Memory guidance (from manifests; measured peaks are in BENCHMARKS.md)

| Engine | Download | Estimated memory (variant) |
|---|---|---|
| procedural | 0 | < 100 MB |
| lilipixel-v1 | 1.47 GB | ~2.5 GB fp16 / 3.5 GB fp32 |
| sd15-pixel | 2.16 GB | ~3.5 GB fp16 / 5.5 GB fp32 |
| sdxl-pixel | 7.28 GB | ~10 GB fp16, ~6 GB with CUDA offload |
| flux2-klein-4b-pixel | 16.35 GB | ~18 GB bf16, ~9 GB with CUDA offload |
| z-image-turbo-pixel | 33.0 GB | ~34 GB (experimental, not downloaded or benchmarked here) |

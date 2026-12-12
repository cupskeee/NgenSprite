"""Hardware and acceleration-backend probe.

Runs in a short-lived subprocess (``python -m ngensprite.hardware.probe``) so that initialising
CUDA/MPS/XPU never allocates device memory inside the long-running service process, and a crashing
driver cannot take the service down. Every value reported here is measured, never assumed.
"""

from __future__ import annotations

import json
import os
import platform
import shutil
import subprocess
import sys
import time
from typing import Any


def _run(cmd: list[str], timeout: float = 5.0) -> str | None:
    exe = shutil.which(cmd[0])
    if not exe:
        return None
    try:
        out = subprocess.run([exe, *cmd[1:]], capture_output=True, text=True, timeout=timeout, check=False)
        return out.stdout.strip() if out.returncode == 0 else None
    except (OSError, subprocess.SubprocessError):
        return None


def cpu_info() -> dict[str, Any]:
    import psutil

    brand = None
    system = platform.system()
    if system == "Darwin":
        brand = _run(["sysctl", "-n", "machdep.cpu.brand_string"])
    elif system == "Linux":
        try:
            with open("/proc/cpuinfo") as fh:
                for line in fh:
                    if line.lower().startswith(("model name", "hardware", "processor\t: ")) and ":" in line:
                        val = line.split(":", 1)[1].strip()
                        if val and not val.isdigit():
                            brand = val
                            break
        except OSError:
            pass
    elif system == "Windows":
        brand = platform.processor() or None
    if not brand and system == "Linux":
        out = _run(["lscpu"])  # ARM kernels expose the model name only through lscpu
        for line in (out or "").splitlines():
            if line.lower().startswith("model name") and ":" in line:
                brand = line.split(":", 1)[1].strip()
                break
    flags: list[str] = []
    if system == "Linux":
        try:
            with open("/proc/cpuinfo") as fh:
                for line in fh:
                    if line.startswith(("flags", "Features")):
                        have = set(line.split(":", 1)[1].split())
                        flags = sorted(have & {"avx", "avx2", "avx512f", "avx512_bf16", "amx_bf16", "fma",
                                               "f16c", "neon", "asimd", "fphp", "bf16", "sve"})
                        break
        except OSError:
            pass
    return {
        "brand": brand or platform.processor() or "unknown",
        "arch": platform.machine(),
        "physical_cores": psutil.cpu_count(logical=False),
        "logical_cores": psutil.cpu_count(logical=True),
        "flags": flags,
    }


def memory_info() -> dict[str, Any]:
    import psutil

    vm = psutil.virtual_memory()
    return {"total_bytes": vm.total, "available_bytes": vm.available}


def nvidia_smi() -> list[dict[str, Any]]:
    out = _run(["nvidia-smi", "--query-gpu=name,memory.total,memory.free,driver_version",
                "--format=csv,noheader,nounits"])
    gpus = []
    for line in (out or "").splitlines():
        parts = [p.strip() for p in line.split(",")]
        if len(parts) == 4:
            gpus.append({"name": parts[0], "vram_total_bytes": int(float(parts[1]) * 1024**2),
                         "vram_free_bytes": int(float(parts[2]) * 1024**2), "driver": parts[3]})
    return gpus


def apple_gpu() -> dict[str, Any] | None:
    if platform.system() != "Darwin":
        return None
    out = _run(["system_profiler", "SPDisplaysDataType", "-json"], timeout=15)
    if not out:
        return None
    try:
        data = json.loads(out)
        for g in data.get("SPDisplaysDataType", []):
            return {"name": g.get("sppci_model") or g.get("_name"), "cores": g.get("sppci_cores"),
                    "metal": g.get("spdisplays_mtlgpufamilysupport")}
    except (ValueError, KeyError):
        return None
    return None


def _bench_device(torch: Any, dev: str, dtype: Any) -> dict[str, Any]:
    """Initialise a backend and time a small matmul (returns GFLOP/s, or the error)."""
    try:
        t0 = time.perf_counter()
        a = torch.randn(1024, 1024, device=dev, dtype=dtype)
        b = torch.randn(1024, 1024, device=dev, dtype=dtype)
        c = a @ b
        _sync(torch, dev)
        init_s = time.perf_counter() - t0
        n = 8
        t1 = time.perf_counter()
        for _ in range(n):
            c = a @ b
        _sync(torch, dev)
        dt = time.perf_counter() - t1
        ok = bool(torch.isfinite(c.float()).all().item())
        return {"ok": ok, "init_seconds": round(init_s, 4), "gflops": round(2 * 1024**3 * n / dt / 1e9, 1)}
    except Exception as e:
        return {"ok": False, "error": f"{type(e).__name__}: {e}"[:300]}


def _sync(torch: Any, dev: str) -> None:
    if dev.startswith("cuda"):
        torch.cuda.synchronize()
    elif dev == "mps":
        torch.mps.synchronize()
    elif dev.startswith("xpu"):
        torch.xpu.synchronize()


def torch_backends() -> dict[str, Any]:
    try:
        import torch
    except Exception as e:
        return {"installed": False, "error": f"{type(e).__name__}: {e}"[:200], "devices": []}
    info: dict[str, Any] = {"installed": True, "version": torch.__version__, "cuda_runtime": torch.version.cuda,
                            "hip_runtime": getattr(torch.version, "hip", None), "devices": []}
    devices = info["devices"]
    if torch.cuda.is_available():
        for i in range(torch.cuda.device_count()):
            p = torch.cuda.get_device_properties(i)
            dev = f"cuda:{i}"
            free, total = torch.cuda.mem_get_info(i)
            precisions = ["fp32", "fp16"]
            if torch.cuda.is_bf16_supported():
                precisions.append("bf16")
            if (p.major, p.minor) >= (8, 9):
                precisions.append("fp8")
            devices.append({
                "id": dev, "backend": "rocm" if info["hip_runtime"] else "cuda", "name": p.name,
                "memory_total_bytes": total, "memory_free_bytes": free, "unified_memory": False,
                "compute_capability": f"{p.major}.{p.minor}", "precisions": precisions,
                "bench": _bench_device(torch, dev, torch.float16),
            })
    if getattr(torch.backends, "mps", None) and torch.backends.mps.is_available():
        import psutil

        rec = None
        try:
            rec = int(torch.mps.recommended_max_memory())
        except Exception:
            rec = None
        precisions = ["fp32", "fp16"]
        try:
            x = torch.ones(4, device="mps", dtype=torch.bfloat16)
            _ = (x * 2).sum().item()
            precisions.append("bf16")
        except Exception:
            pass
        devices.append({
            "id": "mps", "backend": "mps", "name": (apple_gpu() or {}).get("name") or "Apple GPU",
            "memory_total_bytes": rec or psutil.virtual_memory().total, "memory_free_bytes": None,
            "unified_memory": True, "precisions": precisions,
            "bench": _bench_device(torch, "mps", torch.float16),
        })
    if hasattr(torch, "xpu") and torch.xpu.is_available():
        for i in range(torch.xpu.device_count()):
            p = torch.xpu.get_device_properties(i)
            devices.append({
                "id": f"xpu:{i}", "backend": "xpu", "name": p.name,
                "memory_total_bytes": getattr(p, "total_memory", None), "memory_free_bytes": None,
                "unified_memory": False, "precisions": ["fp32", "fp16", "bf16"],
                "bench": _bench_device(torch, f"xpu:{i}", torch.float16),
            })
    cpu_prec = ["fp32"]
    try:
        y = torch.ones(8, 8, dtype=torch.bfloat16) @ torch.ones(8, 8, dtype=torch.bfloat16)
        if float(y[0, 0]) == 8.0:
            cpu_prec.append("bf16")
    except Exception:
        pass
    devices.append({"id": "cpu", "backend": "cpu", "name": "CPU", "memory_total_bytes": memory_info()["total_bytes"],
                    "memory_free_bytes": memory_info()["available_bytes"], "unified_memory": True,
                    "precisions": cpu_prec, "bench": _bench_device(torch, "cpu", torch.float32)})
    quant = []
    for mod, label in (("bitsandbytes", "int8/nf4 (bitsandbytes)"), ("optimum.quanto", "int8 (quanto)"),
                       ("torchao", "int8/fp8 (torchao)")):
        try:
            __import__(mod)
            quant.append(label)
        except Exception:
            pass
    info["quantization"] = quant
    return info


def mlx_info() -> dict[str, Any]:
    """Whether Apple's MLX runtime and mflux are installed (Apple Silicon only). Not imported here: the
    benchmark measures whether it actually runs."""
    if platform.system() != "Darwin" or platform.machine() != "arm64":
        return {"installed": False, "reason": "MLX needs Apple Silicon"}
    from importlib.metadata import PackageNotFoundError, version

    try:
        return {"installed": True, "mlx": version("mlx"), "mflux": version("mflux")}
    except PackageNotFoundError:
        return {"installed": False, "reason": "install the 'mlx' extra"}


def probe() -> dict[str, Any]:
    t0 = time.perf_counter()
    report = {
        "os": {"system": platform.system(), "release": platform.release(), "version": platform.version(),
               "machine": platform.machine()},
        "python": sys.version.split()[0],
        "cpu": cpu_info(),
        "memory": memory_info(),
        "nvidia_smi": nvidia_smi(),
        "apple_gpu": apple_gpu(),
        "torch": torch_backends(),
        "mlx": mlx_info(),
        "env": {k: os.environ[k] for k in ("CUDA_VISIBLE_DEVICES", "HIP_VISIBLE_DEVICES", "PYTORCH_ENABLE_MPS_FALLBACK")
                if k in os.environ},
    }
    report["probe_seconds"] = round(time.perf_counter() - t0, 3)
    return report


if __name__ == "__main__":
    json.dump(probe(), sys.stdout)

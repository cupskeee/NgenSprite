"""PyTorch helpers shared by AI adapters: dtype selection, memory tracking, OOM mapping."""

from __future__ import annotations

import contextlib
import gc
import sys
from collections.abc import Iterator
from typing import Any

from .base import Cancelled, EngineError, OutOfMemory


def torch_dtype(precision: str | None, device: str) -> Any:
    import torch

    p = (precision or "auto").lower()
    if p == "auto":
        if device == "cpu":
            return torch.float32
        if device == "mps":
            return torch.float16
        return torch.float16
    return {"fp32": torch.float32, "fp16": torch.float16, "bf16": torch.bfloat16}[p]


def empty_cache(device: str) -> None:
    import torch

    gc.collect()
    with contextlib.suppress(Exception):
        if device.startswith("cuda"):
            torch.cuda.empty_cache()
        elif device == "mps":
            torch.mps.empty_cache()
        elif device.startswith("xpu"):
            torch.xpu.empty_cache()


class MemoryTracker:
    """Track peak device (or process) memory across a generation."""

    def __init__(self, device: str) -> None:
        self.device = device
        self.peak = 0

    def __enter__(self) -> MemoryTracker:
        import torch

        if self.device.startswith("cuda"):
            torch.cuda.reset_peak_memory_stats(self.device)
        self.sample()
        return self

    def sample(self) -> None:
        import torch

        try:
            if self.device.startswith("cuda"):
                v = torch.cuda.max_memory_allocated(self.device)
            elif self.device == "mps":
                v = int(torch.mps.driver_allocated_memory())
            elif self.device.startswith("xpu"):
                v = torch.xpu.max_memory_allocated(self.device)
            elif sys.platform == "win32":  # no `resource` module on Windows: peak working set instead
                import psutil

                v = psutil.Process().memory_info().peak_wset
            else:
                import resource

                ru = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
                v = ru if sys.platform == "darwin" else ru * 1024
        except Exception:
            return
        self.peak = max(self.peak, int(v))

    def __exit__(self, *a: object) -> None:
        self.sample()


@contextlib.contextmanager
def map_errors(device: str) -> Iterator[None]:
    """Translate framework exceptions into structured EngineErrors."""
    try:
        yield
    except (EngineError, Cancelled):
        raise
    except Exception as e:  # torch raises RuntimeError subclasses for most device failures
        msg = str(e)
        low = msg.lower()
        name = type(e).__name__
        if "outofmemory" in name.lower() or "out of memory" in low or "mps backend out of memory" in low:
            empty_cache(device)
            raise OutOfMemory(f"{device}: {msg[:300]}") from e
        raise EngineError("inference_failed", f"{name}: {msg[:500]}", retryable=False) from e


def cpu_generator(seed: int) -> Any:
    import torch

    return torch.Generator("cpu").manual_seed(int(seed))

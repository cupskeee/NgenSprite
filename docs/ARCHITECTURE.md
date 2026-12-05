# Architecture

NgenSprite is one native service (Python, FastAPI) plus one frontend (React, TypeScript, Vite) that runs
on two runtimes:

```
                 ┌──────────────── browser ────────────────┐
                 │ Studio UI (React)                       │
                 │   ├─ NativeRuntime ── REST + SSE ───────┼──┐
                 │   └─ BrowserRuntime (No Local Engine)   │  │
                 │        procedural (TS, bit-identical)   │  │
                 │        pixel pipeline + validator (TS)  │  │
                 │        LiliPixel ONNX (WebGPU / WASM)   │  │
                 │        IndexedDB + OPFS / Cache API     │  │
                 └─────────────────────────────────────────┘  │
 MCP stdio client ── ngensprite mcp (proxy) ── HTTP ──────────┤
 MCP HTTP client ───────────────────────────── /mcp/ ─────────┤
 CLI / scripts ─────────────────────────────── /api/v1 ───────┤
                                                              ▼
 ┌──────────────────────── Engine service (one process) ─────────────────────────┐
 │ api/        security middleware (Host/Origin, token/cookie, body limit, CSP)    │
 │ service.py  orchestrator: submission, idempotency, lanes, recovery, events       │
 │ jobs.py     persistent job store (SQLite)                                        │
 │ selector.py engine routing by mode + measured qualification + profile cap        │
 │ hardware/   probe (subprocess), compatibility, qualification store, profiles     │
 │ registry/   versioned engine manifests (pinned revisions, sizes, SHA-256)        │
 │ packages/   resumable, segmented, verified downloads, staging, rollback, GC     │
 │ pixel/      grid detection, pixel-aware downsampling, palettes, alpha, effects  │
 │ validate.py output contract + repair                                             │
 │ storage/    workspace: PNG + JSON sidecars, rebuildable SQLite index, exports   │
 │ mcp/        MCP tools/resources (one implementation, two transports)            │
 └───────────────┬───────────────────────────────────────────────────────────────┘
                 │ pipe + shared cancel event          (one worker per device)
        ┌────────▼─────────┐   ┌──────────────────┐
        │ worker: mps/cuda │   │ worker: cpu ...  │   engines/: lilipixel, diffusion (SD1.5,
        │ adapters + models│   │                  │   SDXL, FLUX.2 klein, Z-Image), procedural
        └──────────────────┘   └──────────────────┘   (procedural runs in a thread pool)
```

## Responsibilities (spec §5)

| Component | Module |
|---|---|
| Studio | `web/src` (pages, editor, runtimes) |
| Engine Service | `api/app.py`, `service.py` |
| Hardware Qualification | `hardware/probe.py` (subprocess probe), `hardware/__init__.py`, benchmark jobs in `service.py` |
| Engine Registry | `registry/` + `registry/manifests/*.json` |
| Package Manager | `packages/` |
| Engine Selector | `selector.py` |
| Job Scheduler | `service.py` (lanes, queue, retries, dedup) + `jobs.py` (persistence) |
| Inference Adapter | `engines/base.py` interface; `engines/worker.py` process isolation |
| Pixel Pipeline | `pixel/` |
| Validator | `validate.py` |
| Storage Adapter | `storage/` (native), `web/src/runtime/browser/store.ts` (browser) |
| MCP Adapter | `mcp/` |

These are modules in one service, not microservices.

## Request lifecycle (generate)

1. The request is validated against the pydantic contract (`schemas.py`). The same JSON Schema
   generates the TypeScript types (`scripts/gen_schema.py`, `web/scripts/gen-types.mjs`).
2. If an `idempotency_key` was already used, the original job is returned. If the same key arrives
   with a different payload, the request is rejected with 409.
3. The selector picks the engine, variant and device, and records notes for fallbacks and for
   unverified or slow configurations. Errors surface synchronously as 422 with alternatives.
4. The job is persisted, then queued on a lane: `procedural` (thread pool), `device:<id>` (that
   device's worker process) or `install`.
5. The adapter translates the request into an `EngineTask`. The worker loads the model (cached
   between jobs), runs inference with progress and cancellation, and reports peak memory.
6. Each output goes through the pixel pipeline, then validation, then a repair pass if needed. It
   is saved as PNG plus a JSON sidecar with all metadata.
7. Progress and the final state are published over SSE (`/api/v1/events`).

## Isolation and recovery

* The hardware probe runs in a short-lived subprocess, so the service never initialises CUDA or MPS.
* Each device gets its own spawned worker process. A crash, such as a driver fault or a hard kill,
  is detected through the pipe: the worker restarts and the job is retried (configurable). A
  test kills the worker mid-job.
* OOM: the job is retried with a lower-memory variant from the manifest (for example the SDXL
  offload variant).
* Accelerator failure while loading: the job is retried on the CPU when the engine supports it. The
  fallback is recorded in `job.fallbacks`.
* Service restart: queued jobs are restored. Running jobs are re-queued once, or failed as
  `interrupted`.
* A missing or corrupt index is rebuilt from the project files.

## Shared inference resources

Exactly one engine process owns the workers. The CLI connects to it through the discovery file
`state/server.json`, or starts an embedded engine when none is running. MCP stdio is a proxy to the
running engine and auto-starts one in the background if needed. MCP HTTP is mounted inside the
engine. Every client therefore shares the same queue, loaded models and workspace.

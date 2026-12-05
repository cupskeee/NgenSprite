# CLAUDE.md — context for coding sessions

NgenSprite is a local-first pixel art generation and editing platform. `SPEC.md` is the original
product specification; `docs/DECISIONS.md` records every deviation from it. Read both before
changing behaviour.

## Layout
- `src/ngensprite/` — Python engine service (FastAPI). Entry points: `cli.py` (`ngensprite` command),
  `api/app.py` (`create_app`), `service.py` (orchestrator), `mcp/` (MCP tools).
- `src/ngensprite/registry/manifests/*.json` — engine manifests with pinned revisions, sizes and SHA-256.
  Regenerate pins only with `scripts/build_manifest.py`, then review the diff.
- `web/` — React + TypeScript studio. `src/runtime/native` (REST client), `src/runtime/browser`
  (No Local Engine runtime: TS procedural port, TS pixel pipeline, IndexedDB/OPFS, ONNX LiliPixel).
- `tests/` — pytest. `tests/test_inference.py` is opt-in real inference (`NGENSPRITE_RUN_INFERENCE=1`).
- `benchmarks/` — benchmark results (`ngensprite benchmark`); `docs/BENCHMARKS.md` summarises them.

## Commands
- Setup: `uv sync --all-extras` and `cd web && npm ci`
- Tests: `uv run pytest` · `NGENSPRITE_RUN_INFERENCE=1 uv run pytest tests/test_inference.py` ·
  `cd web && npx vitest run && npx tsc --noEmit -p . && npx playwright test`
- Lint: `uv run ruff check src tests`
- Run: `scripts/build.sh` (studio bundle) then `uv run ngensprite serve --open`
- Contracts: after changing `schemas.py`, run `uv run python scripts/gen_schema.py && (cd web && npm run gen:types)`.
- Procedural parity: after changing `engines/procedural/*.py`, mirror the change in
  `web/src/runtime/browser/procedural/*.ts` and regenerate `web/tests/fixtures/procedural_golden.json`
  with `uv run python scripts/procedural_golden.py`. The vitest parity test must stay bit-identical.

## Constraints (do not break)
- Local-first: no telemetry, no accounts, no required cloud. Downloads only on explicit request.
- Never `trust_remote_code`, never load pickle weights. Data-only formats (safetensors, ONNX, GGUF).
  Model architectures that need code are vendored and reviewed (`engines/lilipixel/model.py`).
- Security boundary (`api/security.py`): loopback by default, token or cookie auth, Host and Origin
  validation, TLS or an explicit flag for remote binding. Workspace path safety lives in `storage/`.
- MCP must not expose filesystem paths, shell, package installs or deletion.
- One engine process owns inference workers (one per device); the CLI and MCP stdio proxy to it.
- Every output goes through `pixel/pipeline.py` + `validate.py`. Fallbacks are recorded in
  `job.fallbacks`, never silent.
- Profiles and engine routing derive from *measured* qualifications (`hardware/`, `selector.py`),
  never from hardware names.
- Cross-runtime determinism rules for procedural code: mulberry32 PRNG, `fround` (half-up), no
  Python `round`, no transcendental functions.
- Never commit weights, caches, tokens, `web/dist` or `src/ngensprite/webui`.

## Conventions
- Python ≥ 3.11, typed, ruff (line length 120). Pydantic models in `schemas.py` are the contract.
- Errors: raise `EngineError`/`ServiceError`/`StorageError`/`PackageError` with stable `code`s.
- Keep docs in `docs/` in sync with behaviour; state honestly what has been verified (see `docs/HARDWARE.md`).

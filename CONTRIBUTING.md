# Contributing

Thanks for helping. Contributions are reviewed, and anything that adds code or model sources must
meet the project's security and licensing rules.

## Development setup
```sh
uv sync --all-extras          # Python 3.12 env with dev tools and AI extras
(cd web && npm ci)            # studio dependencies
scripts/build.sh              # build the studio bundle into the package
uv run ngensprite serve --open
```
For frontend work, run `cd web && npm run dev` (proxies `/api` and `/mcp` to `127.0.0.1:7860`).

## Before opening a pull request
- `uv run ruff check src tests` and `uv run pytest`
- `cd web && npx tsc --noEmit -p . && npx vitest run`
- When you touch inference adapters, also run `NGENSPRITE_RUN_INFERENCE=1 uv run pytest tests/test_inference.py`
  on the hardware you have, and say which hardware in the PR.
- Update `docs/` when behaviour changes. Never claim compatibility you have not measured.

## Adding an engine
1. Write a manifest in `src/ngensprite/registry/manifests/` with `sources` pinned to commit hashes,
   then run `uv run python scripts/build_manifest.py <manifest>` to fill sizes and SHA-256. Use
   safetensors, ONNX or GGUF only.
2. Implement an adapter (`engines/base.py`: capabilities, translate, load/unload, generate with
   progress and cancellation, resource reporting, structured errors). Executable model code must
   be vendored and reviewed; never use `trust_remote_code`.
3. Add the engine's licenses to `docs/LICENSES.md` and state whether each one is OSI open source.
4. Add qualification data: run `ngensprite engines benchmark <id>` and `ngensprite benchmark -e <id>`,
   then record the results in `docs/BENCHMARKS.md`.

Arbitrary third-party plugins are never installed automatically. Community engines are merged as
reviewed, versioned code.

## Benchmarks
Community benchmark submissions are optional. `ngensprite benchmark` writes `report.json` with
machine details (CPU and GPU model, memory, OS), and no personal data. Review it before sharing.

## License
By contributing you agree that your contributions are licensed under Apache-2.0.

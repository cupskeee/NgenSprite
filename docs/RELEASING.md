# Releasing

Releases are built and published by `.github/workflows/release.yml`.

## Assets per release

| File | Contents |
|---|---|
| `ngensprite-<v>-py3-none-any.whl` | engine + CLI + MCP, **with the studio bundled** (install without Node.js) |
| `ngensprite-<v>.tar.gz` | source distribution (also contains the built studio) |
| `ngensprite-studio-static-<v>.zip` | the static studio for the No Local Engine website |
| `SHA256SUMS` | checksums of the files above |

0.x versions and versions with a suffix (`-rc.1`) are published as **pre-releases**.

## Steps

1. Optional dry run: Actions → **release** → *Run workflow* on `main`. It runs the tests, builds
   everything, smoke-tests a clean install of the wheel and uploads the files as a workflow
   artifact. Nothing is published.
2. Bump the version in `pyproject.toml`, `src/ngensprite/__init__.py` and `web/package.json`
   (`npm version X.Y.Z --no-git-tag-version`), run `uv lock`, add a `## [X.Y.Z]` section to
   `CHANGELOG.md` (it becomes the release notes), update the pinned install URLs in `README.md` and the
   Kaggle notebook, then commit and push. The workflow refuses to publish when any of these disagree.
3. Tag and push. This publishes the release:
   ```sh
   git tag -a vX.Y.Z -m "NgenSprite X.Y.Z"
   git push origin vX.Y.Z
   ```
4. The workflow fails without publishing when the tag does not match the version, a test fails, or
   the wheel does not contain the studio and manifests.

## Not published (yet)
PyPI and container images are deliberately not part of this workflow yet. Publishing a PyPI name
is irreversible, so add a PyPI trusted-publishing job once the 0.x line has had real-world use.

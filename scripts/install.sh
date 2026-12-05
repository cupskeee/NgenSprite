#!/usr/bin/env sh
# NgenSprite native engine installer (macOS / Linux).
#   scripts/install.sh            install with AI engines (PyTorch, Diffusers)
#   scripts/install.sh --no-ml    procedural + pixel processing only (no PyTorch)
# Installs the `ngensprite` command with `uv tool` into an isolated environment. Nothing is
# downloaded besides Python packages; models are downloaded later, only when you ask for them.
set -eu
EXTRAS="[ml]"
for a in "$@"; do
  case "$a" in
    --no-ml) EXTRAS="" ;;
    -h|--help) sed -n '2,6p' "$0"; exit 0 ;;
  esac
done
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
if ! command -v uv >/dev/null 2>&1; then
  echo "NgenSprite needs 'uv' (https://docs.astral.sh/uv/). Install it, e.g.:" >&2
  echo "  curl -LsSf https://astral.sh/uv/install.sh | sh" >&2
  exit 1
fi
if [ ! -f "$ROOT/src/ngensprite/webui/index.html" ]; then
  if command -v npm >/dev/null 2>&1; then
    "$ROOT/scripts/build.sh"
  else
    echo "warning: Node.js/npm not found and no prebuilt studio bundle; the API, CLI and MCP will work," >&2
    echo "         but the browser studio needs 'scripts/build.sh' (Node 20+) or a release build." >&2
  fi
fi
EXTRA_INDEX=""
if [ "$(uname -s)" = "Linux" ] && [ -n "$EXTRAS" ] && ! command -v nvidia-smi >/dev/null 2>&1 \
   && ! command -v rocminfo >/dev/null 2>&1; then
  # No NVIDIA/AMD GPU tooling detected: use CPU-only PyTorch wheels (much smaller download).
  EXTRA_INDEX="--index https://download.pytorch.org/whl/cpu --index-strategy unsafe-best-match"
fi
# shellcheck disable=SC2086
uv tool install --force --python 3.12 $EXTRA_INDEX --from "$ROOT" "ngensprite$EXTRAS"
echo
echo "Installed. Start the engine and open the studio with:"
echo "  ngensprite serve --open"
echo "Check hardware:   ngensprite hardware"
echo "MCP config:       ngensprite mcp-config --client claude-desktop"

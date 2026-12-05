#!/usr/bin/env sh
# Build the studio bundle and copy it into the Python package (src/ngensprite/webui), then
# optionally build distributable wheels/sdists with `scripts/build.sh dist`.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$ROOT/web"
if [ ! -d node_modules ]; then npm ci --no-audit --no-fund; fi
npm run build
rm -rf "$ROOT/src/ngensprite/webui"
cp -R "$ROOT/web/dist" "$ROOT/src/ngensprite/webui"
echo "studio bundle -> src/ngensprite/webui"
if [ "${1:-}" = "dist" ]; then
  cd "$ROOT" && uv build
fi

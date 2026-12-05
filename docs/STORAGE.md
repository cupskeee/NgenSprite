# Storage and portable formats

## Native workspace (Local Engine / Self-Hosted)

```
<workspace>/<project>/project.json                 {"format_version":1,"name":...,"created_at":...}
<workspace>/<project>/assets/<asset_id>.png        native-resolution RGBA PNG (source of truth)
<workspace>/<project>/assets/<asset_id>.json       AssetMeta sidecar (source of truth)
<workspace>/.ngensprite/index.sqlite               derived index; safe to delete, rebuilt automatically
<model cache>/.blobs/<sha256>                       verified, content-addressed model files
<model cache>/<engine>/<version>/...               installed package (hard links into .blobs)
<data dir>/state/{token,jobs.sqlite,qualifications.json,hardware.json,preferences.json,server.json}
```

Default locations come from `platformdirs`, for example on macOS `~/Library/Application Support/ngensprite`
and `~/Library/Caches/ngensprite/models`. Override them with `--workspace` / `--models` or `NGENSPRITE_*`.

* Paths are relative inside projects, so a project directory or its zip export can be moved anywhere.
* Asset ids are `^[a-z0-9]{8,40}$` (time-sortable). Project names are restricted to a safe character
  set. Every path is resolved under the workspace, and symlinks are rejected.
* Imports accept only `project.json`, `assets/*.png` and `assets/*.json`. Archives containing
  traversal paths or symlink entries are rejected.

### AssetMeta (sidecar)
Includes: id, name, project, file, width, height, asset_type, source, timestamps, prompt, seed,
engine `{engine_id, version, revision}`, pipeline_version, the full request plus pipeline stages
and engine info, the validation report (checks, metrics, repaired, warnings), palette, frames and
frame size, parent_id, tags, job_id, and timings.

## Browser workspace (No Local Engine)

The same AssetMeta JSON and PNG bytes are stored in IndexedDB. Model files are stored in OPFS, or
the Cache API as a fallback. Project export and import use the **same zip layout** as the native
engine, so projects move between runtimes. Browser storage can be evicted: the studio requests
persistent storage, shows whether it was granted, and asks you to export projects as backups.

## Interoperability with other editors

| Export | Format | Works with |
|---|---|---|
| `png` (scale 1–32) | RGBA PNG, nearest-neighbour scaling | everything |
| `sheet` | PNG sheet + JSON (hash) atlas with `frameTags` | Aseprite / LibreSprite JSON importers, Phaser, Godot importers, TexturePacker-style loaders |
| `gif` | animated GIF, binary transparency | Pixelorama, LibreSprite, browsers |
| `gpl` | GIMP palette | Aseprite, Pixelorama, LibreSprite, GIMP, Krita |
| `hex` | one hex colour per line | Lospec, Pixelorama |
| `zip` | PNG + metadata sidecar | NgenSprite import |

Tilesets are exported as 4×4 Wang-corner sheets (`frame_names` wang_00..15, bit order NW=1, NE=2,
SW=4, SE=8).

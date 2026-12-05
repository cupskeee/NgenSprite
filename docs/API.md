# REST API (`/api/v1`)

Interactive OpenAPI docs are served by a running engine at `/api/docs`, and the schema at
`/api/openapi.json`. Every endpoint except `GET /health` and `POST /auth/session` needs either
`Authorization: Bearer <token>` (print it with `ngensprite token`) or the studio session cookie.
Cookie-authenticated requests must be same-origin.

Errors always use this shape: `{"error": {"code": "...", "message": "...", "details"?: [...]}}`.

## Generation and jobs

| Method | Path | Notes |
|---|---|---|
| POST | `/generate` | `GenerateRequest` → 202 `{job_id, status, deduplicated}` |
| POST | `/convert` | `ConvertRequest` (convert, repair or `validate_only`) → 202 |
| GET | `/jobs?status=&limit=&offset=` | recent jobs |
| GET | `/jobs/{id}` | status, progress, stage, result, error, fallbacks |
| POST | `/jobs/{id}/cancel` | cancels a queued or running job |
| GET | `/events[?job_id=]` | SSE stream, `event: job` |

### GenerateRequest (main fields)
```json
{
  "prompt": "red health potion",
  "asset_type": "sprite|character|object|item|icon|tile|tileset|environment|animation",
  "width": 32, "height": 32,
  "palette": ["#1a1c2c", "..."], "palette_preset": "pico-8", "max_colors": 16,
  "transparent_background": true, "seed": 7, "variants": 4,
  "reference_images": [{"asset_id": "..."}, {"data": "<base64 or data: URI>"}],
  "reference_strength": 0.6,
  "mode": "auto|fast|quality|precision|consistency|custom",
  "engine": "lilipixel-v1",
  "engine_options": {"steps": 30, "guidance": 3.0, "negative_prompt": "...", "precision": "fp16", "lora_scale": 1.0},
  "processing": {"outline": false, "dither": "none|ordered|floyd-steinberg", "seamless": false,
                 "remove_background": null, "alpha_mode": "binary|graded", "repair": true},
  "frames": 4, "project": "default", "name": "potion", "idempotency_key": "client-123",
  "allow_unverified": false
}
```
Engine-specific options are rejected (`unsupported`) when the selected engine does not support them.
Variant *i* uses seed `seed + i`.

## Engines, hardware and profiles

| Method | Path |
|---|---|
| GET | `/capabilities` (engines with install, compatibility and qualification state; profiles; limits; palettes) |
| GET | `/hardware?refresh=true` |
| GET | `/profiles` |
| GET/PUT | `/preferences` (`{"profile": "medium"}` caps automatic routing) |
| GET | `/engines`, `/engines/{id}` (includes benchmark records) |
| POST | `/engines/{id}/install` (job; benchmarks afterwards by default) |
| POST | `/engines/{id}/benchmark` (job → Verified / Slow / Failed) |
| POST | `/engines/{id}/verify?deep=true` (SHA-256 re-check) |
| DELETE | `/engines/{id}` |

## Assets and projects

| Method | Path |
|---|---|
| GET | `/assets?project=&q=&asset_type=&source=&limit=&offset=` |
| GET/PATCH/DELETE | `/assets/{id}` |
| GET | `/assets/{id}/image?scale=1..32\|auto` (nearest-neighbour previews; scale 1 is the native PNG) |
| GET | `/assets/{id}/export?format=png\|sheet\|gif\|gpl\|hex\|zip&scale=` |
| POST | `/assets` (save an edited image: `{data, project, name, parent_id, overwrite, frames, frame_width, frame_height}`) |
| GET/POST | `/projects` |
| GET | `/projects/{name}/export` (zip) |
| POST | `/projects/import?name=` (multipart `file`) |
| GET | `/storage`; POST `/storage/index/rebuild`, `/storage/backup`, `/storage/models/gc` |

## Example

```sh
TOKEN=$(ngensprite token)
curl -s -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"prompt":"blue gem","asset_type":"icon","width":16,"height":16,"variants":4}' \
  http://127.0.0.1:7860/api/v1/generate
```

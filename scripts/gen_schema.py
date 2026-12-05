"""Export the shared request/response JSON Schema consumed by the TypeScript runtimes."""

from __future__ import annotations

import json
import sys
from pathlib import Path

from pydantic.json_schema import models_json_schema

from ngensprite import schemas as s

MODELS = [s.GenerateRequest, s.ConvertRequest, s.Job, s.JobAccepted, s.AssetMeta, s.AssetSave, s.AssetUpdate,
          s.ValidationReport, s.ProjectCreate, s.InstallRequest, s.BenchmarkRequest]

if __name__ == "__main__":
    _, top = models_json_schema([(m, "serialization") for m in MODELS], title="NgenSprite contracts")
    out = Path(sys.argv[1] if len(sys.argv) > 1 else "web/src/api/schema.json")
    out.write_text(json.dumps(top, indent=2) + "\n")
    print(f"wrote {out}")

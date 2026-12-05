"""Reproducible benchmark harness: fixed prompts/sizes/seeds per engine, measured through the
running engine (so it exercises the real scheduler, workers, pipeline and validator).

Outputs ``<out>/<timestamp>/report.json``, ``report.md`` and one contact sheet per engine. The
artistic-acceptance column is left for human review (spec §11, §18)."""

from __future__ import annotations

import io
import json
import platform
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

from .benchmark import STANDARD_SUITE
from .client import check, wait_job


def _sheet(images: list[np.ndarray], labels: list[str], cell: int = 128) -> Image.Image:
    cols = min(6, max(1, len(images)))
    rows = -(-len(images) // cols)
    sheet = Image.new("RGBA", (cols * cell, rows * (cell + 14)), (40, 42, 54, 255))
    from PIL import ImageDraw

    d = ImageDraw.Draw(sheet)
    for i, (img, lab) in enumerate(zip(images, labels, strict=True)):
        h, w = img.shape[:2]
        s = max(1, min(cell // max(w, 1), cell // max(h, 1)))
        im = Image.fromarray(np.repeat(np.repeat(img, s, 0), s, 1))
        x, y = (i % cols) * cell, (i // cols) * (cell + 14)
        sheet.alpha_composite(im, (x + (cell - im.width) // 2, y + (cell - im.height) // 2))
        d.text((x + 2, y + cell), lab[:22], fill=(220, 220, 220, 255))
    return sheet


def run_suite(c: Any, engines: list[str] | None, seeds: int, out_root: Path) -> Path:
    cap = check(c.get("/api/v1/capabilities"))
    hw = check(c.get("/api/v1/hardware"))
    installed = [e for e in cap["engines"] if e["installed"] and e["status"] == "active"]
    sel = [e for e in installed if not engines or e["id"] in engines]
    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    out = out_root / stamp
    out.mkdir(parents=True, exist_ok=True)
    report: dict[str, Any] = {
        "created_at": stamp, "app_version": cap["version"], "pipeline_version": cap["pipeline_version"],
        "machine": {"os": hw["os"], "cpu": hw["cpu"]["brand"], "memory_bytes": hw["memory"]["total_bytes"],
                    "devices": [{k: d.get(k) for k in ("id", "name", "memory_total_bytes", "precisions")}
                                for d in hw.get("torch", {}).get("devices", [])],
                    "python": platform.python_version(), "torch": hw.get("torch", {}).get("version")},
        "seeds_per_case": seeds, "engines": {},
    }
    for e in sel:
        rows: list[dict[str, Any]] = []
        imgs, labels = [], []
        for case in STANDARD_SUITE:
            if case["asset_type"] not in e["asset_types"]:
                continue
            if max(case["width"], case["height"]) > e["resolutions"].get("max", 4096):
                continue
            body = {k: v for k, v in case.items() if k != "category"}
            body.update({"engine": e["id"], "seed": 7, "variants": seeds, "project": "benchmarks",
                         "allow_unverified": True})
            t0 = time.perf_counter()
            try:
                acc = check(c.post("/api/v1/generate", json=body))
                job = wait_job(c, acc["job_id"], timeout=7200)
            except RuntimeError as err:
                rows.append({**case, "status": "rejected", "error": str(err)})
                continue
            wall = time.perf_counter() - t0
            res = job.get("result") or {}
            row = {**case, "status": job["status"], "wall_seconds": round(wall, 3),
                   "device": job.get("device"), "error": job.get("error"),
                   "inference_seconds": (res.get("data") or {}).get("inference_seconds"),
                   "peak_memory_bytes": (res.get("data") or {}).get("peak_memory_bytes"), "assets": []}
            for aid in res.get("asset_ids", []):
                meta = check(c.get(f"/api/v1/assets/{aid}"))
                png = check(c.get(f"/api/v1/assets/{aid}/image"))
                (out / f"{e['id']}_{aid}.png").write_bytes(png)
                img = np.array(Image.open(io.BytesIO(png)).convert("RGBA"))
                imgs.append(img)
                labels.append(f"{case['prompt'][:14]} s{meta.get('seed')}")
                v = meta.get("validation") or {}
                row["assets"].append({"asset_id": aid, "seed": meta.get("seed"), "compliant": v.get("compliant"),
                                      "repaired": v.get("repaired"), "colors": v.get("metrics", {}).get("color_count"),
                                      "warnings": v.get("warnings"), "artistic_acceptance": None})
            rows.append(row)
        done = [a for r in rows for a in r.get("assets", [])]
        lat = [r["inference_seconds"] / max(1, len(r["assets"])) for r in rows if r.get("inference_seconds")]
        summary = {
            "cases": len(rows), "outputs": len(done),
            "technical_pass_rate": round(sum(1 for a in done if a["compliant"]) / len(done), 3) if done else None,
            "median_seconds_per_image": round(float(np.median(lat)), 3) if lat else None,
            "peak_memory_bytes": max((r.get("peak_memory_bytes") or 0) for r in rows) if rows else None,
            "failures": [r for r in rows if r["status"] != "succeeded"],
        }
        report["engines"][e["id"]] = {"summary": summary, "rows": rows,
                                      "qualification": e.get("qualification")}
        if imgs:
            _sheet(imgs, labels).save(out / f"sheet_{e['id']}.png")
    (out / "report.json").write_text(json.dumps(report, indent=2, default=str))
    md = [f"# Benchmark {stamp}", "", f"App {report['app_version']} / pipeline {report['pipeline_version']}",
          f"Machine: {report['machine']['cpu']}, {report['machine']['memory_bytes'] / 1e9:.0f} GB RAM, "
          f"devices: {', '.join(d['id'] for d in report['machine']['devices']) or 'cpu'}", "",
          "| Engine | Outputs | Technical pass | Median s/image | Peak memory |", "|---|---|---|---|---|"]
    for eid, d in report["engines"].items():
        s = d["summary"]
        pm = f"{s['peak_memory_bytes'] / 1e9:.2f} GB" if s.get("peak_memory_bytes") else "n/a"
        md.append(f"| {eid} | {s['outputs']} | {s['technical_pass_rate']} | {s['median_seconds_per_image']} | {pm} |")
    md += ["", "Artistic acceptance requires human review of the contact sheets (`sheet_<engine>.png`); "
           "record decisions in `report.json` (`artistic_acceptance`)."]
    (out / "report.md").write_text("\n".join(md) + "\n")
    return out

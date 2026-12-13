"""NgenSprite vs Sprite Fusion: a blind visual-quality benchmark on Sprite Fusion's public gallery prompts.

Sprite Fusion's gallery (https://www.spritefusion.com/pixel-art-gallery) lists prompt, size and PNG per entry.
Its images are fetched into data/ (gitignored) and never committed: redistribution terms are unclear.

  uv run python benchmarks/vs-sprite-fusion/sf_bench.py fetch                   # gallery index + PNGs for prompts.json
  uv run python benchmarks/vs-sprite-fusion/sf_bench.py draw --seed 2027        # optional: draw a new prompt set
  uv run python benchmarks/vs-sprite-fusion/sf_bench.py generate --engine flux2-klein-4b-pixel   # engine running
  uv run python benchmarks/vs-sprite-fusion/sf_bench.py analyze                 # metrics + blind sheet (key hidden)
  uv run python benchmarks/vs-sprite-fusion/sf_bench.py score A,B,C,...         # your picks, one per row
"""

from __future__ import annotations

import argparse
import datetime as dt
import glob
import html
import json
import random
import re
import urllib.request
from collections import defaultdict
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

HERE = Path(__file__).resolve().parent
DATA = HERE / "data"
PROMPTS = HERE / "prompts.json"
GALLERY = "https://www.spritefusion.com/pixel-art-gallery"
UA = {"User-Agent": "Mozilla/5.0 (compatible; ngensprite-benchmark)"}
ENGINES = {"flux2-klein-4b-pixel": "FLUX.2 klein", "z-image-turbo-pixel": "Z-Image Turbo"}
SF = "Sprite Fusion"
ENTRY = re.compile(r'<a href="/pixel-art-gallery/([0-9a-f-]{36})"[^>]*aria-label="View (\d+)x(\d+) pixel art of '
                   r'([^"]*)"(?:(?!</a>).)*?<img src="([^"?]+\.png)', re.S)


def _get(url: str) -> bytes:
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
        return r.read()


def parse_gallery(page: str) -> list[dict]:
    return [{"id": m[0], "width": int(m[1]), "height": int(m[2]), "prompt": html.unescape(m[3]).strip(), "src": m[4]}
            for m in ENTRY.findall(page)]


def fetch(args: argparse.Namespace) -> None:
    DATA.mkdir(exist_ok=True)
    entries = parse_gallery(_get(GALLERY).decode())
    (DATA / "entries.json").write_text(json.dumps(entries, indent=1))
    print(f"{len(entries)} gallery entries")
    by_id = {e["id"]: e for e in entries}
    want = entries if args.all else json.loads(PROMPTS.read_text())
    (DATA / "img").mkdir(exist_ok=True)
    for b in want:
        p = DATA / "img" / f"{b['id']}.png"
        src = b.get("src") or by_id.get(b["id"], {}).get("src")
        if p.exists() or not src:
            print(("have " if p.exists() else "MISSING from gallery ") + b["id"])
            continue
        p.write_bytes(_get(src))
        print("got", b["id"])


def draw(args: argparse.Namespace) -> None:
    entries = json.loads((DATA / "entries.json").read_text())
    rng = random.Random(args.seed)
    out: list[dict] = []
    for size in (int(s) for s in args.sizes.split(",")):
        pool = sorted((e for e in entries if e["width"] == e["height"] == size), key=lambda e: e["id"])
        out += rng.sample(pool, args.per_size)
    for i, b in enumerate(out, 1):
        b["n"] = i
    PROMPTS.write_text(json.dumps(out, indent=1) + "\n")
    print(f"{len(out)} prompts -> {PROMPTS}")


def generate(args: argparse.Namespace) -> None:
    from ngensprite.cli import _client
    from ngensprite.client import check, wait_job

    bench = json.loads(PROMPTS.read_text())
    runs = DATA / "runs.jsonl"
    with _client(None) as c, runs.open("a") as log:
        for b in bench:
            body = {"prompt": b["prompt"], "asset_type": "sprite", "width": b["width"], "height": b["height"],
                    "transparent_background": True, "seed": args.seed, "variants": args.variants,
                    "engine": args.engine, "mode": args.mode}
            job = wait_job(c, check(c.post("/api/v1/generate", json=body))["job_id"])
            res = job.get("result") or {}
            out = DATA / "ngs" / args.engine / str(b["n"])
            out.mkdir(parents=True, exist_ok=True)
            for aid in res.get("asset_ids", []):
                (out / f"{aid}.png").write_bytes(check(c.get(f"/api/v1/assets/{aid}/image")))
            rec = {"engine": args.engine, "n": b["n"], "status": job["status"], "device": job.get("device"),
                   "variants": args.variants, "inference_seconds": (res.get("data") or {}).get("inference_seconds"),
                   "error": job.get("error"), "at": dt.datetime.now().isoformat(timespec="seconds")}
            log.write(json.dumps(rec) + "\n")
            log.flush()
            print(f"#{b['n']} {job['status']} {rec['inference_seconds']}")


def metrics(path: str, w: int, h: int) -> dict:
    from ngensprite.pixel.pipeline import OutputContract
    from ngensprite.validate import validate

    im = np.array(Image.open(path).convert("RGBA"))
    a = im[..., 3]
    rep = validate(im, OutputContract(width=w, height=h, transparent=bool((a == 0).any())))
    ok = {c.name: c.passed for c in rep.checks}
    return {"size_ok": ok.get("dimensions", False), "compliant": rep.compliant, "transparent": bool((a == 0).any()),
            "colors": int(len(np.unique(im[a > 0][:, :3], axis=0))) if (a > 0).any() else 0}


def analyze(args: argparse.Namespace) -> None:
    bench = json.loads(PROMPTS.read_text())
    engines = {e: ENGINES.get(e, e) for e in args.engines.split(",")}
    runs = [json.loads(x) for x in (DATA / "runs.jsonl").read_text().splitlines()] if (DATA / "runs.jsonl").exists() else []
    table: dict[str, list[dict]] = defaultdict(list)
    for b in bench:
        table[SF].append(metrics(str(DATA / "img" / f"{b['id']}.png"), b["width"], b["height"]))
        for eid, name in engines.items():
            for p in sorted(glob.glob(str(DATA / "ngs" / eid / str(b["n"]) / "*.png"))):
                table[name].append(metrics(p, b["width"], b["height"]))
    summary: dict[str, dict] = {}
    for name, ms in table.items():
        n = len(ms)
        summary[name] = {"images": n, "declared_size": f"{sum(m['size_ok'] for m in ms)}/{n}",
                         "compliant": f"{sum(m['compliant'] for m in ms)}/{n}",
                         "transparent": f"{sum(m['transparent'] for m in ms)}/{n}",
                         "colours_median": int(np.median([m["colors"] for m in ms])) if ms else None}
    for eid, name in engines.items():
        rs = [r for r in runs if r["engine"] == eid]
        secs = [r["inference_seconds"] / r.get("variants", 4) for r in rs if r.get("inference_seconds")]
        summary.setdefault(name, {})["seconds_per_image_median"] = round(float(np.median(secs)), 1) if secs else None
        summary[name]["failed_jobs"] = sum(1 for r in rs if r["status"] != "succeeded")
    (DATA / "summary.json").write_text(json.dumps(summary, indent=1))
    print(json.dumps(summary, indent=1))
    blind_sheet(bench, engines, args.shuffle_seed)


def blind_sheet(bench: list[dict], engines: dict[str, str], seed: int) -> None:
    """Per prompt: Sprite Fusion + the first seed of each engine, shuffled into letter columns. Key hidden."""
    rng = random.Random(seed)
    cols = 1 + len(engines)
    W, lab = 192, 330
    sheet = Image.new("RGB", (lab + cols * (W + 12) + 10, len(bench) * (W + 14) + 40), (40, 42, 54))
    d = ImageDraw.Draw(sheet)
    key: dict[int, dict[str, str]] = {}
    for r, b in enumerate(bench):
        srcs = [(SF, str(DATA / "img" / f"{b['id']}.png"))]
        for eid, name in engines.items():
            fs = sorted(glob.glob(str(DATA / "ngs" / eid / str(b["n"]) / "*.png")))
            srcs.append((name, fs[0] if fs else None))
        rng.shuffle(srcs)
        y = 34 + r * (W + 14)
        d.text((10, y + 6), f"{b['n']}. {b['width']}x{b['height']}", fill=(230, 230, 230))
        line, ly = "", y + 24
        for wd in b["prompt"].split():
            if len(line) + len(wd) > 44:
                d.text((10, ly), line, fill=(190, 190, 200))
                ly, line = ly + 14, ""
            line += wd + " "
        d.text((10, ly), line, fill=(190, 190, 200))
        key[b["n"]] = {}
        for c, (name, path) in enumerate(srcs):
            letter = "ABCDEFGH"[c]
            key[b["n"]][letter] = name
            x = lab + c * (W + 12)
            bg = Image.new("RGBA", (W, W), (92, 94, 108, 255))
            if path:
                bg.alpha_composite(Image.open(path).convert("RGBA").resize((W, W), Image.NEAREST))
            sheet.paste(bg.convert("RGB"), (x, y))
            if r == 0:
                d.text((x + W // 2 - 4, 12), letter, fill=(255, 210, 120))
    sheet.save(DATA / "blind_sheet.png")
    (DATA / "blind_key.json").write_text(json.dumps(key, indent=1))
    print(f"blind sheet -> {DATA / 'blind_sheet.png'} (key in {DATA / 'blind_key.json'}: don't open it before scoring)")


def score(args: argparse.Namespace) -> None:
    """Picks are one letter per prompt row, comma-separated; "B/C" splits the point for a tie."""
    key = json.loads((DATA / "blind_key.json").read_text())
    picks = [p.strip().upper() for p in args.picks.split(",")]
    if len(picks) != len(key):
        raise SystemExit(f"need {len(key)} picks, got {len(picks)}")
    wins: dict[str, float] = defaultdict(float)
    for n, pick in zip(key, picks, strict=True):
        letters = pick.split("/")
        for letter in letters:
            wins[key[n][letter]] += 1 / len(letters)
    out = HERE / "results" / (args.date or dt.date.today().isoformat())
    out.mkdir(parents=True, exist_ok=True)
    result = {"picks": dict(zip(key, picks, strict=True)), "wins": dict(wins), "key": key}
    (out / "blind_result.json").write_text(json.dumps(result, indent=1) + "\n")
    if (DATA / "summary.json").exists():
        (out / "summary.json").write_text((DATA / "summary.json").read_text())
    print(json.dumps(result["wins"], indent=1), f"\n-> {out}")


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(required=True)
    p = sub.add_parser("fetch", help="gallery index + Sprite Fusion PNGs into data/")
    p.add_argument("--all", action="store_true", help="every gallery image, not only prompts.json")
    p.set_defaults(fn=fetch)
    p = sub.add_parser("draw", help="draw a new prompt set from data/entries.json into prompts.json")
    p.add_argument("--seed", type=int, required=True)
    p.add_argument("--sizes", default="32,64")
    p.add_argument("--per-size", type=int, default=6)
    p.set_defaults(fn=draw)
    p = sub.add_parser("generate", help="generate every prompt on one engine (engine service must be running)")
    p.add_argument("--engine", required=True)
    p.add_argument("--seed", type=int, default=1000)
    p.add_argument("--variants", type=int, default=4)
    p.add_argument("--mode", default="auto")
    p.set_defaults(fn=generate)
    p = sub.add_parser("analyze", help="validator metrics + blind sheet")
    p.add_argument("--engines", default=",".join(ENGINES))
    p.add_argument("--shuffle-seed", type=int, default=13)
    p.set_defaults(fn=analyze)
    p = sub.add_parser("score", help="score your blind picks")
    p.add_argument("picks", help="e.g. A,B,B,C,... (B/C = tie)")
    p.add_argument("--date", help="results folder name (default today)")
    p.set_defaults(fn=score)
    a = ap.parse_args()
    a.fn(a)


if __name__ == "__main__":
    main()

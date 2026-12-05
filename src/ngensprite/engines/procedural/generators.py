"""Procedural pixel-art generators (baseline engine; also mirrored in the browser runtime).

See ``core.py`` for the cross-runtime determinism rules.
"""

from __future__ import annotations

import math
from collections.abc import Callable

from .core import (
    OUTLINE,
    RAMP_NAMES,
    Canvas,
    Rng,
    fbm_periodic,
    fround,
    hash_str,
    hex_rgb,
    prompt_colors,
    ramp_rgb,
    value_noise_periodic,
    words,
)

GENERATOR_VERSION = "1.0.0"


def _pick_ramp(rng: Rng, prompt: str, index: int = 0, exclude: str | None = None) -> str:
    cols = [c for c in prompt_colors(prompt) if c != exclude]
    if len(cols) > index:
        return cols[index]
    choices = [c for c in RAMP_NAMES if c != exclude]
    return rng.pick(choices)


def _keep_largest(cv: Canvas) -> None:
    w, h = cv.w, cv.h
    label = [0] * (w * h)
    best, best_n, cur = 0, 0, 0
    for i in range(w * h):
        if cv.px[i][3] == 0 or label[i]:
            continue
        cur += 1
        label[i] = cur
        stack = [i]
        n = 0
        while stack:
            j = stack.pop()
            n += 1
            x, y = j % w, j // w
            for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
                if 0 <= nx < w and 0 <= ny < h:
                    k = ny * w + nx
                    if cv.px[k][3] > 0 and not label[k]:
                        label[k] = cur
                        stack.append(k)
        if n > best_n:
            best, best_n = cur, n
    for i in range(w * h):
        if cv.px[i][3] > 0 and label[i] != best:
            cv.px[i] = (0, 0, 0, 0)


# ---------------------------------------------------------------------------------------------
# Creatures / generic sprites
# ---------------------------------------------------------------------------------------------
def creature(prompt: str, w: int, h: int, rng: Rng, phase: int = 0) -> Canvas:
    cv = Canvas(w, h)
    bw, bh = w - 2, h - 2
    if bw < 3 or bh < 3:
        cv.fill_rect(0, 0, w, h, ramp_rgb("gray")[2])
        return cv
    main = _pick_ramp(rng, prompt, 0)
    accent = _pick_ramp(rng, prompt, 1, exclude=main)
    m, a = ramp_rgb(main), ramp_rgb(accent)
    cell = max(2, min(bw, bh) // 5)
    noise = value_noise_periodic(rng, bw, bh, cell)
    spots = value_noise_periodic(rng, bw, bh, max(2, cell // 2))
    squash = 1 if phase % 4 in (1, 2) else 0
    half = (bw + 1) // 2
    for y in range(bh):
        for x in range(half):
            nx = (half - x - 0.5) / half
            ny = (y + 0.5) / bh * 2 - 1
            d = nx * nx * 0.85 + ny * ny
            v = noise[y * bw + x] * 0.65 + (1 - d) * 0.75
            if v > 0.62:
                col = m[2]
                if spots[y * bw + x] > 0.68:
                    col = a[2]
                elif ny > 0.35 and nx < 0.45:
                    col = m[3]
                yy = y + 1 + (squash if y < bh // 2 else 0)
                cv.set(x + 1, yy, col)
                cv.set(w - 2 - x, yy, col)
    _keep_largest(cv)
    # eyes on the upper third
    ey = 1 + bh * 35 // 100
    for x in range(half):
        xl = 1 + half - 1 - x - max(1, half // 3)
        if xl < 1:
            break
        if cv.opaque(xl, ey) and cv.opaque(xl, ey + 1) and cv.opaque(xl - 1, ey):
            white, dark = hex_rgb("#f4f4f4"), hex_rgb(OUTLINE)
            for px_ in (xl, w - 1 - xl):
                cv.set(px_, ey, white)
                if bh >= 10:
                    cv.set(px_, ey + 1, dark)
            break
    cv.shade(m, 2)
    cv.shade(a, 2)
    cv.outline(hex_rgb(OUTLINE))
    return cv


# ---------------------------------------------------------------------------------------------
# Characters (front view humanoids)
# ---------------------------------------------------------------------------------------------
ROLES: dict[str, tuple[str, str]] = {
    # keyword -> (outfit ramp, headgear)
    "knight": ("silver", "helmet"), "warrior": ("red", "none"), "soldier": ("green", "helmet"),
    "wizard": ("purple", "hat"), "mage": ("blue", "hat"), "witch": ("black", "hat"),
    "rogue": ("black", "hood"), "ninja": ("black", "hood"), "thief": ("gray", "hood"),
    "archer": ("green", "hood"), "ranger": ("green", "hood"), "king": ("red", "crown"),
    "queen": ("purple", "crown"), "robot": ("gray", "antenna"), "zombie": ("brown", "none"),
    "skeleton": ("white", "none"), "villager": ("brown", "none"), "farmer": ("yellow", "none"),
    "pirate": ("red", "bandana"), "princess": ("pink", "crown"), "priest": ("white", "none"),
}


def character(prompt: str, w: int, h: int, rng: Rng, phase: int = 0) -> Canvas:
    cv = Canvas(w, h)
    ws = words(prompt)
    outfit, gear = None, "none"
    for wd in ws:
        if wd in ROLES:
            outfit, gear = ROLES[wd]
            break
    cols = prompt_colors(prompt)
    if cols:
        outfit = cols[0]
    if outfit is None:
        outfit = rng.pick(RAMP_NAMES)
    skin_name = "green" if "zombie" in ws else ("white" if "skeleton" in ws else "skin")
    if "robot" in ws:
        skin_name = "silver"
    o, s = ramp_rgb(outfit), ramp_rgb(skin_name)
    hair = ramp_rgb(rng.pick(["brown", "black", "yellow", "orange", "gray"]))
    pants = ramp_rgb("brown" if outfit != "brown" else "black")
    bw, bh = w - 2, h - 2
    cx = w / 2
    head_h = max(3, fround(bh * 0.32))
    head_w = max(3, fround(bw * 0.46))
    torso_h = max(2, fround(bh * 0.33))
    torso_w = max(3, fround(bw * 0.42))
    leg_h = max(1, bh - head_h - torso_h)
    top = 1
    # legs (walk cycle alternates)
    lw = max(1, torso_w // 2 - (1 if torso_w >= 6 else 0))
    lx0 = fround(cx - torso_w / 2)
    lx1 = fround(cx + torso_w / 2) - lw
    step = phase % 4
    l_off = 1 if step == 1 else 0
    r_off = 1 if step == 3 else 0
    ly = top + head_h + torso_h
    cv.fill_rect(lx0, ly, lx0 + lw, ly + leg_h - l_off, pants[2])
    cv.fill_rect(lx1, ly, lx1 + lw, ly + leg_h - r_off, pants[2])
    # torso
    tx0 = fround(cx - torso_w / 2)
    ty = top + head_h
    cv.fill_rect(tx0, ty, tx0 + torso_w, ty + torso_h, o[2])
    if gear == "hat" and bh >= 12:  # robe
        cv.fill_rect(tx0, ty + torso_h, tx0 + torso_w, ty + torso_h + max(1, leg_h // 2), o[2])
    belt = ty + torso_h - max(1, torso_h // 4)
    cv.fill_rect(tx0, belt, tx0 + torso_w, belt + 1, pants[1])
    # arms
    aw = max(1, bw // 10)
    arm_h = max(2, torso_h - 1)
    swing = 1 if step in (1, 3) else 0
    cv.fill_rect(tx0 - aw, ty + swing, tx0, ty + arm_h + swing, o[1])
    cv.fill_rect(tx0 + torso_w, ty + 1 - swing, tx0 + torso_w + aw, ty + arm_h + 1 - swing, o[1])
    cv.set(tx0 - aw, ty + arm_h + swing, s[2])
    cv.set(tx0 + torso_w + aw - 1, ty + arm_h + 1 - swing, s[2])
    # head
    hx0 = fround(cx - head_w / 2)
    cv.fill_rect(hx0, top, hx0 + head_w, top + head_h, s[2])
    # hair / headgear
    if gear == "helmet":
        cv.fill_rect(hx0, top, hx0 + head_w, top + max(1, head_h // 2), o[3])
        cv.fill_rect(hx0, top + head_h // 2, hx0 + 1, top + head_h, o[3])
        cv.fill_rect(hx0 + head_w - 1, top + head_h // 2, hx0 + head_w, top + head_h, o[3])
    elif gear == "hood":
        cv.fill_rect(hx0, top, hx0 + head_w, top + max(1, head_h // 3), o[1])
        cv.fill_rect(hx0, top, hx0 + 1, top + head_h, o[1])
        cv.fill_rect(hx0 + head_w - 1, top, hx0 + head_w, top + head_h, o[1])
    elif gear == "hat":
        hh = max(2, head_h // 2)
        for i in range(hh):
            half = (head_w + 2) * (i + 1) / (2 * hh)
            cv.fill_rect(fround(cx - half), top + i - hh + 1, fround(cx + half), top + i - hh + 2, o[2])
        cv.fill_rect(hx0 - 1, top, hx0 + head_w + 1, top + 1, o[1])
    elif gear == "crown":
        g = ramp_rgb("gold")
        cv.fill_rect(hx0, top, hx0 + head_w, top + 1, g[2])
        for x in range(hx0, hx0 + head_w, 2):
            cv.set(x, top - 1 if top > 0 else top, g[3])
    elif gear == "bandana":
        cv.fill_rect(hx0, top, hx0 + head_w, top + max(1, head_h // 3), o[2])
    elif gear == "antenna":
        cv.set(fround(cx), top - 1 if top > 0 else top, ramp_rgb("red")[2])
    else:
        cv.fill_rect(hx0, top, hx0 + head_w, top + max(1, head_h // 3), hair[1])
        cv.fill_rect(hx0, top, hx0 + 1, top + head_h * 2 // 3, hair[1])
    # eyes
    ey = top + head_h // 2 + (1 if head_h >= 6 else 0)
    ex = max(1, head_w // 4)
    dark = hex_rgb(OUTLINE)
    cv.set(fround(cx) - ex - (1 if head_w % 2 == 0 else 0), ey, dark)
    cv.set(fround(cx) + ex - 1 + (1 if head_w % 2 == 1 else 0), ey, dark)
    cv.shade(o, 2)
    cv.shade(s, 2)
    cv.shade(pants, 2)
    cv.outline(dark)
    return cv


# ---------------------------------------------------------------------------------------------
# Items and icons
# ---------------------------------------------------------------------------------------------
ITEM_WORDS = {
    "sword": "sword", "blade": "sword", "dagger": "sword", "katana": "sword", "axe": "axe",
    "hammer": "axe", "staff": "staff", "wand": "staff", "rod": "staff", "potion": "potion",
    "flask": "potion", "bottle": "potion", "elixir": "potion", "gem": "gem", "crystal": "gem",
    "diamond": "gem", "jewel": "gem", "ruby": "gem", "emerald": "gem", "sapphire": "gem",
    "coin": "coin", "money": "coin", "gold": "coin", "shield": "shield", "key": "key", "heart": "heart",
    "health": "heart", "life": "heart", "star": "star", "apple": "apple", "fruit": "apple",
    "berry": "apple", "cherry": "apple", "mushroom": "mushroom", "chest": "chest", "treasure": "chest",
    "bomb": "bomb", "book": "book", "tome": "book", "spellbook": "book", "scroll": "book",
}
ITEM_DEFAULT_RAMP = {
    "sword": "silver", "axe": "silver", "staff": "purple", "potion": "red", "gem": "blue", "coin": "gold",
    "shield": "blue", "key": "gold", "heart": "red", "star": "yellow", "apple": "red", "mushroom": "red",
    "chest": "brown", "bomb": "black", "book": "purple",
}
ITEMS = list(ITEM_DEFAULT_RAMP)


WEAK_ITEM_WORDS = {"health", "life", "gold", "money", "treasure", "ruby", "emerald", "sapphire", "fruit"}


def item_kind(prompt: str) -> str | None:
    """Strong object nouns win over modifiers ("health potion" -> potion, "gold coin" -> coin)."""
    weak = None
    for wd in words(prompt):
        if wd in ITEM_WORDS:
            if wd not in WEAK_ITEM_WORDS:
                return ITEM_WORDS[wd]
            weak = weak or ITEM_WORDS[wd]
    return weak


def item(prompt: str, w: int, h: int, rng: Rng) -> Canvas:
    kind = item_kind(prompt)
    if kind is None:
        kind = rng.pick(ITEMS)
    cols = prompt_colors(prompt)
    ramp_name = cols[0] if cols else ITEM_DEFAULT_RAMP[kind]
    if kind == "coin" and cols and cols[0] not in ("gold", "silver", "yellow"):
        ramp_name = "gold"
    r = ramp_rgb(ramp_name)
    wood, gold = ramp_rgb("brown"), ramp_rgb("gold")
    cv = Canvas(w, h)
    S = min(w, h) - 2
    ox, oy = (w - S) / 2, (h - S) / 2

    def P(u: float, v: float) -> tuple[float, float]:
        return (ox + u * S, oy + v * S)

    def poly(pts: list[tuple[float, float]], c: tuple[int, int, int]) -> None:
        cv.fill_poly([P(u, v) for u, v in pts], c)

    def ell(u: float, v: float, ru: float, rv: float, c: tuple[int, int, int]) -> None:
        cx, cy = P(u, v)
        cv.fill_ellipse(cx, cy, ru * S, rv * S, c)

    def rect(u0: float, v0: float, u1: float, v1: float, c: tuple[int, int, int]) -> None:
        a, b = P(u0, v0)
        c2, d = P(u1, v1)
        cv.fill_rect(fround(a), fround(b), max(fround(a) + 1, fround(c2)), max(fround(b) + 1, fround(d)), c)

    if kind == "sword":
        poly([(0.82, 0.08), (0.92, 0.18), (0.42, 0.68), (0.32, 0.58)], r[2])
        poly([(0.22, 0.56), (0.30, 0.48), (0.52, 0.70), (0.44, 0.78)], gold[2])
        poly([(0.30, 0.66), (0.36, 0.72), (0.18, 0.90), (0.12, 0.84)], wood[2])
        ell(0.12, 0.90, 0.06, 0.06, gold[2])
    elif kind == "axe":
        poly([(0.62, 0.10), (0.70, 0.14), (0.24, 0.92), (0.16, 0.88)], wood[2])
        poly([(0.50, 0.12), (0.88, 0.06), (0.92, 0.40), (0.58, 0.34)], r[2])
    elif kind == "staff":
        poly([(0.60, 0.26), (0.68, 0.30), (0.26, 0.94), (0.18, 0.90)], wood[2])
        ell(0.70, 0.22, 0.17, 0.17, r[2])
        ell(0.65, 0.17, 0.05, 0.05, r[3])
    elif kind == "potion":
        ell(0.5, 0.64, 0.32, 0.30, r[2])
        rect(0.40, 0.18, 0.60, 0.40, hex_rgb("#d6dce6"))
        rect(0.37, 0.10, 0.63, 0.20, wood[2])
        ell(0.40, 0.56, 0.06, 0.08, hex_rgb("#ffffff"))
    elif kind == "gem":
        poly([(0.5, 0.08), (0.88, 0.38), (0.5, 0.94), (0.12, 0.38)], r[2])
        poly([(0.5, 0.08), (0.68, 0.38), (0.5, 0.94), (0.32, 0.38)], r[3])
        poly([(0.12, 0.38), (0.88, 0.38), (0.76, 0.28), (0.24, 0.28)], r[1])
    elif kind == "coin":
        ell(0.5, 0.5, 0.42, 0.42, r[2])
        ell(0.5, 0.5, 0.28, 0.28, r[1])
        rect(0.46, 0.32, 0.56, 0.68, r[3])
    elif kind == "shield":
        poly([(0.14, 0.10), (0.86, 0.10), (0.86, 0.50), (0.5, 0.92), (0.14, 0.50)], r[2])
        rect(0.44, 0.14, 0.56, 0.80, gold[2])
        rect(0.18, 0.36, 0.82, 0.46, gold[2])
    elif kind == "key":
        ell(0.30, 0.30, 0.20, 0.20, r[2])
        ell(0.30, 0.30, 0.08, 0.08, (0, 0, 0))
        poly([(0.40, 0.36), (0.48, 0.30), (0.90, 0.80), (0.82, 0.86)], r[2])
        poly([(0.70, 0.66), (0.78, 0.60), (0.86, 0.68), (0.78, 0.74)], r[2])
        _clear_color(cv, (0, 0, 0))
    elif kind == "heart":
        ell(0.32, 0.36, 0.22, 0.22, r[2])
        ell(0.68, 0.36, 0.22, 0.22, r[2])
        poly([(0.11, 0.42), (0.89, 0.42), (0.5, 0.90)], r[2])
        ell(0.28, 0.30, 0.06, 0.06, r[3])
    elif kind == "star":
        pts = []
        for i in range(10):
            ang = [0.0, 0.31, 0.63, 0.94, 1.26, 1.57, 1.88, 2.2, 2.51, 2.83][i]
            rad = 0.46 if i % 2 == 0 else 0.2
            # cos/sin via fixed table (avoids transcendental functions across runtimes)
            cs = [(0.0, -1.0), (0.588, -0.809), (0.951, -0.309), (0.951, 0.309), (0.588, 0.809),
                  (0.0, 1.0), (-0.588, 0.809), (-0.951, 0.309), (-0.951, -0.309), (-0.588, -0.809)][i]
            del ang
            pts.append((0.5 + cs[0] * rad, 0.54 + cs[1] * rad))
        poly(pts, r[2])
    elif kind == "apple":
        ell(0.5, 0.58, 0.38, 0.34, r[2])
        rect(0.47, 0.12, 0.55, 0.30, wood[1])
        ell(0.66, 0.20, 0.12, 0.06, ramp_rgb("green")[2])
    elif kind == "mushroom":
        rect(0.38, 0.50, 0.62, 0.90, hex_rgb("#e8dcc8"))
        ell(0.5, 0.42, 0.42, 0.26, r[2])
        rect(0.08, 0.42, 0.92, 0.52, (0, 0, 0))
        _clear_color(cv, (0, 0, 0))
        rect(0.38, 0.50, 0.62, 0.90, hex_rgb("#e8dcc8"))
        ell(0.36, 0.32, 0.06, 0.05, hex_rgb("#ffffff"))
        ell(0.62, 0.38, 0.05, 0.04, hex_rgb("#ffffff"))
    elif kind == "chest":
        rect(0.10, 0.34, 0.90, 0.86, r[2])
        rect(0.10, 0.22, 0.90, 0.40, r[1])
        rect(0.10, 0.46, 0.90, 0.52, gold[2])
        rect(0.44, 0.42, 0.56, 0.62, gold[3])
    elif kind == "bomb":
        ell(0.46, 0.60, 0.34, 0.34, r[2])
        rect(0.56, 0.20, 0.70, 0.32, ramp_rgb("gray")[1])
        poly([(0.66, 0.20), (0.72, 0.16), (0.84, 0.06), (0.80, 0.14)], ramp_rgb("orange")[2])
        ell(0.36, 0.50, 0.06, 0.06, r[3])
    elif kind == "book":
        rect(0.16, 0.12, 0.84, 0.90, r[2])
        rect(0.22, 0.80, 0.84, 0.88, hex_rgb("#e8dcc8"))
        rect(0.16, 0.12, 0.26, 0.90, r[1])
        rect(0.44, 0.36, 0.66, 0.50, gold[2])
    for ramp in (r, wood, gold):
        cv.shade(ramp, 2)
    cv.outline(hex_rgb(OUTLINE))
    return cv


def _clear_color(cv: Canvas, c: tuple[int, int, int]) -> None:
    for i, p in enumerate(cv.px):
        if p[3] > 0 and (p[0], p[1], p[2]) == c:
            cv.px[i] = (0, 0, 0, 0)


# ---------------------------------------------------------------------------------------------
# Seamless tiles and textures
# ---------------------------------------------------------------------------------------------
TILE_WORDS = {
    "grass": "grass", "meadow": "grass", "lawn": "grass", "dirt": "dirt", "soil": "dirt", "mud": "dirt",
    "stone": "stone", "rock": "stone", "cobble": "cobble", "cobblestone": "cobble", "brick": "brick",
    "bricks": "brick", "wall": "brick", "wood": "planks", "wooden": "planks", "plank": "planks",
    "planks": "planks", "floor": "planks", "water": "water", "ocean": "water", "sea": "water",
    "lake": "water", "river": "water", "sand": "sand", "desert": "sand", "beach": "sand", "lava": "lava",
    "magma": "lava", "snow": "snow", "ice": "ice", "frozen": "ice",
}
TILE_RAMPS = {
    "grass": "green", "dirt": "brown", "stone": "gray", "cobble": "gray", "brick": "red", "planks": "brown",
    "water": "blue", "sand": "yellow", "lava": "orange", "snow": "white", "ice": "teal",
}


def tile_material(prompt: str, index: int = 0, default: str = "grass") -> str:
    found: list[str] = []
    for wd in words(prompt):
        m = TILE_WORDS.get(wd)
        if m and m not in found:
            found.append(m)
    return found[index] if len(found) > index else default


def texture(material: str, w: int, h: int, rng: Rng) -> Canvas:
    r = ramp_rgb(TILE_RAMPS[material])
    cv = Canvas(w, h)
    base = max(2, min(w, h) // 4)
    n = fbm_periodic(rng, w, h, base, 3)
    fine = value_noise_periodic(rng, w, h, max(1, min(w, h) // 8))
    for y in range(h):
        for x in range(w):
            v = n[y * w + x]
            f = fine[y * w + x]
            if material in ("grass", "dirt", "sand", "snow", "stone", "ice"):
                idx = 0 if v < 0.36 else 1 if v < 0.48 else 2 if v < 0.62 else 3
                if material == "grass" and f > 0.72:
                    idx = 3
                if material in ("stone", "ice") and f < 0.22:
                    idx = 0
                if material == "sand":
                    idx = max(1, idx)
                if material == "snow":
                    idx = max(2, idx)
            elif material == "water":
                band = (y + fround(v * h / 3)) % max(4, h // 4)
                idx = 3 if band == 0 and f > 0.5 else (2 if v > 0.45 else 1)
            elif material == "lava":
                idx = 3 if v > 0.62 else 2 if v > 0.48 else 1 if v > 0.38 else 0
            else:
                idx = 2
            cv.set(x, y, r[idx])
    if material in ("brick", "cobble", "planks"):
        _pattern(cv, material, r, rng, n)
    return cv


def _pattern(cv: Canvas, material: str, r: list[tuple[int, int, int]], rng: Rng, n: list[float]) -> None:
    w, h = cv.w, cv.h
    mortar = ramp_rgb("gray")[1] if material != "planks" else r[0]
    if material == "brick":
        bh = max(2, h // 4)
        bw = max(4, w // 2)
        for y in range(h):
            row = y // bh
            off = (bw // 2) if row % 2 else 0
            for x in range(w):
                ly = y % bh
                lx = (x + off) % bw
                if ly == bh - 1 or lx == bw - 1:
                    cv.set(x, y, mortar)
                else:
                    v = n[y * w + x]
                    cv.set(x, y, r[3] if ly == 0 else (r[1] if v < 0.4 else r[2]))
    elif material == "planks":
        ph = max(3, h // 4)
        for y in range(h):
            for x in range(w):
                ly = y % ph
                row = y // ph
                seam = (x + row * w // 3) % w == 0
                if ly == ph - 1 or seam:
                    cv.set(x, y, r[0])
                elif ly == 0:
                    cv.set(x, y, r[3])
                else:
                    cv.set(x, y, r[1] if n[y * w + x] < 0.42 else r[2])
    elif material == "cobble":
        # Voronoi-style stones with wrap-around distances
        k = max(3, (w * h) // 48)
        pts = [(rng.random() * w, rng.random() * h) for _ in range(k)]
        for y in range(h):
            for x in range(w):
                d1, d2 = 1e9, 1e9
                for px, py in pts:
                    dx = abs(x + 0.5 - px)
                    dy = abs(y + 0.5 - py)
                    dx = min(dx, w - dx)
                    dy = min(dy, h - dy)
                    d = dx * dx + dy * dy
                    if d < d1:
                        d1, d2 = d, d1
                    elif d < d2:
                        d2 = d
                gap = math.sqrt(d2) - math.sqrt(d1)
                if gap < 0.9:
                    cv.set(x, y, ramp_rgb("black")[2])
                else:
                    cv.set(x, y, r[1] if n[y * w + x] < 0.45 else r[2])


def tile(prompt: str, w: int, h: int, rng: Rng) -> Canvas:
    return texture(tile_material(prompt), w, h, rng)


def tileset(prompt: str, w: int, h: int, rng: Rng) -> tuple[Canvas, list[str]]:
    """16 Wang corner tiles (4x4). Bit order per tile index: NW=1, NE=2, SW=4, SE=8 (1 = upper terrain)."""
    upper = tile_material(prompt, 0, "grass")
    lower = tile_material(prompt, 1, "dirt" if upper != "dirt" else "stone")
    tu = texture(upper, w, h, rng)
    tl = texture(lower, w, h, rng)
    edge = ramp_rgb(TILE_RAMPS[upper])[0]
    noise = value_noise_periodic(rng, w, h, max(2, min(w, h) // 4))
    sheet = Canvas(w * 4, h * 4)
    names = []
    for idx in range(16):
        nw, ne, sw, se = idx & 1, (idx >> 1) & 1, (idx >> 2) & 1, (idx >> 3) & 1
        names.append(f"wang_{idx:02d}")
        ox, oy = (idx % 4) * w, (idx // 4) * h
        mask = [False] * (w * h)
        for y in range(h):
            v = (y + 0.5) / h
            for x in range(w):
                u = (x + 0.5) / w
                top = nw + (ne - nw) * u
                bot = sw + (se - sw) * u
                val = top + (bot - top) * v
                val += (noise[y * w + x] - 0.5) * 0.35
                mask[y * w + x] = val > 0.5
        for y in range(h):
            for x in range(w):
                i = y * w + x
                if mask[i]:
                    boundary = False
                    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                        nx, ny = x + dx, y + dy
                        if 0 <= nx < w and 0 <= ny < h and not mask[ny * w + nx]:
                            boundary = True
                    sheet.set(ox + x, oy + y, edge if boundary else tu.px[i])
                else:
                    sheet.set(ox + x, oy + y, tl.px[i])
    return sheet, names


# ---------------------------------------------------------------------------------------------
# Environments / backgrounds
# ---------------------------------------------------------------------------------------------
def environment(prompt: str, w: int, h: int, rng: Rng) -> Canvas:
    ws = words(prompt)
    cv = Canvas(w, h)
    night = any(x in ws for x in ("night", "moon", "midnight", "stars", "starry"))
    sunset = any(x in ws for x in ("sunset", "dusk", "dawn", "sunrise", "evening"))
    biome = "plains"
    for b, keys in (("forest", ("forest", "woods", "jungle", "trees")), ("desert", ("desert", "dunes")),
                    ("snow", ("snow", "snowy", "winter", "arctic", "tundra")), ("ocean", ("ocean", "sea", "beach", "coast")),
                    ("cave", ("cave", "dungeon", "cavern", "underground"))):
        if any(k in ws for k in keys):
            biome = b
            break
    if night:
        sky = [hex_rgb(c) for c in ("#0b0e24", "#141a3a", "#1f2a52", "#2c3c6a")]
    elif sunset:
        sky = [hex_rgb(c) for c in ("#3a1e5a", "#9c3a5a", "#e8704a", "#f8b85a")]
    else:
        sky = [hex_rgb(c) for c in ("#2c5aa0", "#3f78c8", "#62a0e0", "#9ccff4")]
    if biome == "cave":
        sky = [hex_rgb(c) for c in ("#0e0c14", "#1a1622", "#262232", "#322e42")]
    bands = len(sky)
    for y in range(h):
        t = y / max(1, h * 0.7) * (bands - 1)
        for x in range(w):
            bayer = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]][y % 4][x % 4] / 16
            i = int(math.floor(t + bayer - 0.5 + 0.5))
            cv.set(x, y, sky[max(0, min(bands - 1, i))])
    if night and biome != "cave":
        for _ in range(max(4, w * h // 300)):
            cv.set(rng.int(0, w - 1), rng.int(0, h // 2), hex_rgb("#f4f4f4"))
        cv.fill_ellipse(w * 0.78, h * 0.2, max(2, h * 0.08), max(2, h * 0.08), hex_rgb("#f0ecd0"))
    elif biome != "cave":
        sun = hex_rgb("#fff0a0") if not sunset else hex_rgb("#ffd070")
        cv.fill_ellipse(w * 0.8, h * (0.42 if sunset else 0.2), max(2, h * 0.09), max(2, h * 0.09), sun)
        for _ in range(max(1, w // 48)):
            cx, cy = rng.random() * w, h * (0.1 + rng.random() * 0.25)
            for k in range(3):
                cv.fill_ellipse(cx + k * h * 0.06, cy - (k % 2) * h * 0.02, h * 0.07, h * 0.04, hex_rgb("#f4f8ff"))
    layer_cols = {
        "plains": (("#4a5a8a", "#3a4a72"), ("#3e8948", "#2f7a35")),
        "forest": (("#3a5a5a", "#2e4a4a"), ("#1e4a2a", "#163a20")),
        "desert": (("#c88a50", "#a86a3a"), ("#e8c070", "#d8a858")),
        "snow": (("#8a9ab8", "#6a7a98"), ("#dce6f0", "#c0cede")),
        "ocean": (("#4a6a9a", "#3a5a8a"), ("#2c5aa0", "#24498a")),
        "cave": (("#3a3448", "#2c2838"), ("#4a4258", "#3a3448")),
    }[biome]
    if night:
        layer_cols = (("#1a2038", "#141a2e"), ("#16301e", "#102618")) if biome != "snow" else (
            ("#3a4660", "#2e3a52"), ("#7a88a8", "#6a7898"))
    for li, (base_y, amp, cell) in enumerate(((0.55, 0.22, max(4, w // 6)), (0.72, 0.1, max(4, w // 10)))):
        line = value_noise_periodic(rng, w, 1, cell)
        top_c, body_c = hex_rgb(layer_cols[li][0]), hex_rgb(layer_cols[li][1])
        for x in range(w):
            ytop = fround(h * base_y - line[x] * h * amp)
            for y in range(max(0, ytop), h):
                cv.set(x, y, top_c if y - ytop < 1 + li else body_c)
    if biome == "forest":
        tree = ramp_rgb("green")
        for _ in range(max(2, w // 12)):
            tx = rng.int(0, w - 1)
            th = max(4, fround(h * (0.12 + rng.random() * 0.1)))
            base = fround(h * 0.8)
            for i in range(th):
                half = (i + 1) * th / (2 * th) * 0.8 + 0.5
                cv.fill_rect(fround(tx - half), base - th + i, fround(tx + half), base - th + i + 1,
                             tree[0] if night else tree[1])
            cv.fill_rect(tx, base, tx + 1, base + max(1, th // 4), ramp_rgb("brown")[1])
    if biome == "cave":
        for _ in range(max(2, w // 16)):
            sx = rng.int(0, w - 1)
            ln = rng.int(2, max(3, h // 5))
            for i in range(ln):
                hw = (ln - i) / ln * 2
                cv.fill_rect(fround(sx - hw), i, fround(sx + hw) + 1, i + 1, hex_rgb("#4a4258"))
    return cv


# ---------------------------------------------------------------------------------------------
# Dispatcher
# ---------------------------------------------------------------------------------------------
CHAR_WORDS = set(ROLES) | {"character", "person", "hero", "human", "man", "woman", "boy", "girl", "npc",
                           "adventurer", "player"}


def is_character_prompt(prompt: str) -> bool:
    return any(w in CHAR_WORDS for w in words(prompt))


def is_item_prompt(prompt: str) -> bool:
    return any(w in ITEM_WORDS for w in words(prompt))


Result = tuple[bytes, int, int, dict]


def generate(asset_type: str, prompt: str, width: int, height: int, seed: int, frames: int = 1) -> Result:
    """Return (rgba bytes, width, height, info). Output size equals the request except tilesets
    (4x4 tiles) and animations (frames laid out horizontally)."""
    rng = Rng((seed ^ hash_str(asset_type + "|" + prompt.strip().lower())) & 0xFFFFFFFF)
    info: dict = {"generator": asset_type, "generator_version": GENERATOR_VERSION}
    fn: Callable[..., Canvas]
    if asset_type == "tileset":
        sheet, names = tileset(prompt, width, height, rng)
        info.update(frames=16, columns=4, frame_names=names, layout="wang-corner-4x4")
        return sheet.to_bytes(), sheet.w, sheet.h, info
    if asset_type == "animation":
        fn = character if is_character_prompt(prompt) else creature
        n = max(1, frames)
        sheet = Canvas(width * n, height)
        base_state = rng.s
        for i in range(n):
            rng.s = base_state  # same design every frame, only the pose changes
            fr = fn(prompt, width, height, rng, phase=i)
            sheet.blit(fr, i * width, 0)
        info.update(frames=n, columns=n, animation="walk" if fn is character else "idle")
        return sheet.to_bytes(), sheet.w, sheet.h, info
    if asset_type in ("tile",):
        cv = tile(prompt, width, height, rng)
    elif asset_type == "environment":
        cv = environment(prompt, width, height, rng)
    elif asset_type in ("item", "icon"):
        cv = item(prompt, width, height, rng)
    elif asset_type == "character":
        cv = character(prompt, width, height, rng)
    elif asset_type == "object":
        cv = item(prompt, width, height, rng) if is_item_prompt(prompt) else creature(prompt, width, height, rng)
    else:  # sprite
        if is_character_prompt(prompt):
            cv = character(prompt, width, height, rng)
        elif is_item_prompt(prompt):
            cv = item(prompt, width, height, rng)
        else:
            cv = creature(prompt, width, height, rng)
    return cv.to_bytes(), cv.w, cv.h, info

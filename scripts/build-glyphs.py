# Letter shapes for the street names drawn along roads on the watch map (page/labels.js),
# made from a TrueType font once, here. The watch never loads a font: it gets each
# letter's outline as rings of points, which it turns and fills like a lake.
#
#   pip3 install --user fonttools
#   python3 scripts/build-glyphs.py scripts/fonts/BeVietnamPro-Medium.ttf
#
# Another font: run it on another .ttf (a variable font is cut at --weight, default 500).
# Writes page/glyphs.js:
#   GLYPHS[char] = [advance, ring, ring, ...]
#   coordinates in 1/1000 em, y up, baseline at 0; advance likewise
#   a ring: its points delta-encoded, zigzag, 5-bit chunks + 63 (Google's polyline
#   encoding), so a letter is a short string; decodeRing() in page/labels.js reads it

import argparse
import json
import unicodedata
from fontTools.pens.basePen import BasePen
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

UNITS = 1000
# curves flattened into this many lines each, then points within TOLERANCE of the
# outline dropped (0.045 em = 0.7 px at 16 px: fewer points to turn on the watch)
CURVE_STEPS = 4
TOLERANCE = 45

VOWELS = 'aăâeêioôơuưy'
TONES = ['', '́', '̀', '̉', '̃', '̣']  # sắc huyền hỏi ngã nặng


def charset():
    chars = {chr(c) for c in range(32, 127)}
    for v in VOWELS + VOWELS.upper():
        for t in TONES:
            chars.add(unicodedata.normalize('NFC', v + t))
    chars |= set('đĐ·–')
    return sorted(chars)


class Flat(BasePen):
    def __init__(self, glyphs):
        super().__init__(glyphs)
        self.rings, self.cur = [], None

    def _moveTo(self, p):
        self.cur = [p]

    def _lineTo(self, p):
        self.cur.append(p)

    def _qCurveToOne(self, p1, p2):
        p0 = self.cur[-1]
        for i in range(1, CURVE_STEPS + 1):
            t = i / CURVE_STEPS
            u = 1 - t
            self.cur.append((u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0], u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1]))

    def _curveToOne(self, p1, p2, p3):
        p0 = self.cur[-1]
        for i in range(1, CURVE_STEPS + 1):
            t = i / CURVE_STEPS
            u = 1 - t
            self.cur.append((u**3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t**3 * p3[0],
                             u**3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t**3 * p3[1]))

    def _closePath(self):
        if self.cur and len(self.cur) > 2:
            self.rings.append(self.cur)
        self.cur = None

    _endPath = _closePath


def simplify_open(pts, tol):
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        a, b = stack.pop()
        (ax, ay), (bx, by) = pts[a], pts[b]
        dx, dy = bx - ax, by - ay
        length = (dx * dx + dy * dy) ** 0.5 or 1
        best, bd = -1, tol
        for i in range(a + 1, b):
            d = abs((pts[i][0] - ax) * dy - (pts[i][1] - ay) * dx) / length
            if d > bd:
                best, bd = i, d
        if best > 0:
            keep[best] = True
            stack += [(a, best), (best, b)]
    return [p for p, k in zip(pts, keep) if k]


def simplify_ring(ring, tol):
    # start and end coincide: split at the farthest point, or every point looks close
    far = max(range(len(ring)), key=lambda i: (ring[i][0] - ring[0][0]) ** 2 + (ring[i][1] - ring[0][1]) ** 2)
    if far == 0:
        return ring
    return simplify_open(ring[: far + 1], tol)[:-1] + simplify_open(ring[far:] + [ring[0]], tol)[:-1]


def encode(values):
    out = []
    for v in values:
        v = ~(v << 1) if v < 0 else v << 1
        while v >= 0x20:
            out.append(chr((0x20 | (v & 0x1F)) + 63))
            v >>= 5
        out.append(chr(v + 63))
    return ''.join(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('font')
    ap.add_argument('--weight', type=float, default=500)
    ap.add_argument('--out', default='page/glyphs.js')
    args = ap.parse_args()

    font = TTFont(args.font)
    if 'fvar' in font:
        font = instantiateVariableFont(font, {'wght': args.weight})
    scale = UNITS / font['head'].unitsPerEm
    cmap, glyphs, hmtx = font.getBestCmap(), font.getGlyphSet(), font['hmtx']
    family = font['name'].getDebugName(1)
    style = font['name'].getDebugName(2)

    out, missing, points = {}, [], 0
    for ch in charset():
        name = cmap.get(ord(ch))
        if not name:
            missing.append(ch)
            continue
        pen = Flat(glyphs)
        glyphs[name].draw(pen)
        entry = [round(hmtx[name][0] * scale)]
        for ring in pen.rings:
            pts = [(round(x * scale), round(y * scale)) for x, y in ring]
            pts = simplify_ring(pts, TOLERANCE)
            if len(pts) < 3:
                continue
            points += len(pts)
            flat, px, py = [], 0, 0
            for x, y in pts:
                flat += [x - px, y - py]
                px, py = x, y
            entry.append(encode(flat))
        out[ch] = entry

    body = ',\n'.join(f'  {json.dumps(ch, ensure_ascii=False)}: {json.dumps(e, ensure_ascii=False)}' for ch, e in out.items())
    with open(args.out, 'w', encoding='utf-8') as f:
        f.write(f'// Generated by scripts/build-glyphs.py from {family} {style}: do not edit.\n')
        f.write('// Letter outlines for street names on the map (page/labels.js): [advance, ring...],\n')
        f.write('// 1/1000 em, y up, baseline 0; rings polyline-encoded.\n')
        f.write(f'export const GLYPH_FONT = {json.dumps(family + " " + style)}\n')
        f.write(f'export const GLYPHS = {{\n{body},\n}}\n')
    print(f'{len(out)} letters, {points} points, missing {"".join(missing) or "none"} -> {args.out}')


main()

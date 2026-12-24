import { GLYPHS } from './glyphs.js'

// Names of the roads the route crosses next, laid along those roads beside the route,
// like Google's. The phone finds the crossings (shared/crossings.js); each letter of a
// name sits on the crossing road's centerline and is turned to the road's direction
// there, so a name follows a curve. The letters are outlines from page/glyphs.js (no
// font on the watch); all the names are joined into one polygon: one draw call.
//
// Which names: they come along the route in order, each new one the nearest crossing
// beyond the farthest already named, among those whose road tier shows at this zoom
// step; at most MAX_LABELS on the map. A name stays where it was put (on its road,
// moving with the map), also once its crossing is passed, until a new crossing ahead
// needs its place (the oldest name of a passed crossing gives way): names up are not
// checked again. A new name is checked once, when it is placed: on screen, and not
// running into a name already up. The UI panels may cover names. Letters keep their pixel size: when the zoom changes, the name is laid out once
// for the new step and, while the map eases there, each letter slides between its old
// and new place. No new names are placed while zooming.

// one em in px (16 is about the smallest readable on the watch)
const SIZE = 20
const MAX_LABELS = 2
// the road's direction under a letter is taken over this many px around it
const CHORD_PX = 8
// the baseline this far below the road line (in em): the letters sit across the road
const BASELINE = 0.33
// a name starts this far (px) from the route along its road
const OFF_ROUTE_PX = 20
// crossings closer than this ahead are about to be passed: no new name for them
const SOON_M = 20
// a crossing whose name had no room is tried again after this long (the map moved)
const RETRY_MS = 1000
// a name keeps this far inside the screen edges (the UI panels may cover it)
const EDGE_PX = 4

// a glyphs.js ring -> absolute coordinates [x, y, x, y, ..] in 1/1000 em
export function decodeRing(str) {
  const out = []
  let i = 0
  while (i < str.length) {
    let shift = 0
    let v = 0
    let b
    do {
      b = str.charCodeAt(i++) - 63
      v |= (b & 0x1f) << shift
      shift += 5
    } while (b >= 0x20)
    const acc = out.length > 1 ? out[out.length - 2] : 0
    out.push(acc + (v & 1 ? ~(v >> 1) : v >> 1))
  }
  return out
}

// letter outlines, decoded on first use: { adv, rings: [[x, y, ..]] }
const shapes = new Map()
function shape(ch) {
  if (!shapes.has(ch)) {
    const g = GLYPHS[ch] || GLYPHS['?'] || [500]
    shapes.set(ch, { adv: g[0], rings: g.slice(1).map(decodeRing) })
  }
  return shapes.get(ch)
}

// a centerline, measured: { pts: [x, y][], cum, length }
export function measure(pts) {
  const cum = [0]
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]))
  return { pts, cum, length: cum[cum.length - 1] }
}

// the point `s` meters along; past either end it goes on straight
function pointAt({ pts, cum, length }, s) {
  let i = 1
  if (s >= length) i = pts.length - 1
  else if (s > 0) while (cum[i] < s) i++
  const a = pts[i - 1]
  const b = pts[i]
  const k = (s - cum[i - 1]) / (cum[i] - cum[i - 1] || 1)
  return [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]
}

// meters along the path of its point nearest p
function nearestAlong({ pts, cum }, p) {
  let best = 0
  let bd = Infinity
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]
    const b = pts[i]
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const l2 = dx * dx + dy * dy || 1
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2))
    const d = Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1])
    if (d < bd) {
      bd = d
      best = cum[i - 1] + (cum[i] - cum[i - 1]) * t
    }
  }
  return best
}

// Where text point t (0 = start, 1 = end) goes on the path, for text lengthPx long on
// screen at mpp meters per px, centered `center` meters along: { x, y, angle } (meters,
// radians, the road's direction there). reverse lays it from the path's end.
export function alongPath(path, t, center, lengthPx, mpp, reverse) {
  const dir = reverse ? -1 : 1
  const s = center + dir * (t - 0.5) * lengthPx * mpp
  const half = (CHORD_PX / 2) * mpp
  const [x, y] = pointAt(path, s)
  const p0 = pointAt(path, s - dir * half)
  const p1 = pointAt(path, s + dir * half)
  return { x, y, angle: Math.atan2(p1[1] - p0[1], p1[0] - p0[0]) }
}

// letter centers along the path for these meters per px: the name starts OFF_ROUTE_PX
// from the route on its side
function lettersAt(label, mpp) {
  const k = SIZE / 1000
  const center = label.c.cross + label.side * (OFF_ROUTE_PX * mpp + (label.width * mpp) / 2)
  let before = 0
  return label.letters.map((g) => {
    const t = (before + (g.adv * k) / 2) / label.width
    before += g.adv * k
    return alongPath(label.path, t, center, label.width, mpp, label.reverse)
  })
}

function layout(label, mpp) {
  label.at = lettersAt(label, mpp)
  label.mpp = mpp
  label.to = null
}

// While the zoom eases from label.mpp towards v.mppTarget: each letter part way from its
// place at the old step to the one at the new (laid out once)
function slide(label, v) {
  if (!label.to || label.toMpp !== v.mppTarget) {
    label.from = label.at
    label.fromMpp = label.mpp
    label.to = lettersAt(label, v.mppTarget)
    label.toMpp = v.mppTarget
  }
  const f = Math.max(0, Math.min(1, (v.mpp - label.fromMpp) / (label.toMpp - label.fromMpp || 1)))
  label.at = label.from.map((a, i) => {
    const b = label.to[i]
    const da = ((b.angle - a.angle + 3 * Math.PI) % (2 * Math.PI)) - Math.PI
    return { x: a.x + (b.x - a.x) * f, y: a.y + (b.y - a.y) * f, angle: a.angle + da * f }
  })
}

// Whether a laid-out name is on screen: its first, middle and last letters
function onScreen(label, v) {
  const half = SIZE * 0.55
  const at = label.at
  for (const g of [at[0], at[at.length >> 1], at[at.length - 1]]) {
    const [x, y] = v.toScreen(g.x, g.y)
    if (x < EDGE_PX + half || x > v.w - EDGE_PX - half || y < EDGE_PX + half || y > v.h - EDGE_PX - half) return false
  }
  return true
}

// Whether two names would touch at the farthest zoom step both show at: letters keep
// their pixel size, so zooming out brings names closer, and clear there means clear at
// every step. Laid out at that step's meters per px, some letter of one within a letter
// of the other's (the map's turn and shift don't matter: both names share them).
// stepMpp: meters per px of zoom steps 1-4.
function clash(a, b, stepMpp) {
  const mpp = stepMpp[Math.min(a.c.step, b.c.step, stepMpp.length) - 1]
  const pa = lettersAt(a, mpp)
  const pb = lettersAt(b, mpp)
  const d = SIZE * 0.9 * mpp
  for (const p of pa) for (const q of pb) if (Math.abs(p.x - q.x) < d && Math.abs(p.y - q.y) < d) return true
  return false
}

// reading left to right on screen (bottom to top when nearly vertical); laid from the
// other end otherwise
// v.tilt: degrees the screen is read turned clockwise (the map tilt setting): upright is
// judged in the reader's frame
function needsFlip(label, v) {
  const at = label.at
  const a = v.toScreen(at[0].x, at[0].y)
  const b = v.toScreen(at[at.length - 1].x, at[at.length - 1].y)
  const t = ((v.tilt || 0) * Math.PI) / 180
  const sx = b[0] - a[0]
  const sy = b[1] - a[1]
  const dx = sx * Math.cos(t) + sy * Math.sin(t)
  const dy = -sx * Math.sin(t) + sy * Math.cos(t)
  return Math.abs(dx) < Math.abs(dy) * 0.15 ? dy > 0 : dx < 0
}

// A name for crossing c (route meters: c.at, c.path): on the crossing road beside the
// route, on whichever side fits on screen, or null. Names may overlap each other.
function place(c, v) {
  const letters = [...c.text].map(shape)
  const width = letters.reduce((s, g) => s + g.adv, 0) * (SIZE / 1000)
  const span = width * v.mpp
  if (c.cross === undefined) c.cross = nearestAlong(c.path, c.at)
  const off = OFF_ROUTE_PX * v.mpp + span / 2
  for (const side of [1, -1]) {
    // the route turns onto the road on this side: the name goes on the other
    if (c.busy && c.busy[side > 0 ? 0 : 1]) continue
    const center = c.cross + side * off
    if (center - span / 2 < 0 || center + span / 2 > c.path.length) continue
    const label = { c, letters, width, path: c.path, side, reverse: false }
    layout(label, v.mpp)
    if (needsFlip(label, v)) {
      label.reverse = true
      layout(label, v.mpp)
    }
    if (!onScreen(label, v)) continue
    return label
  }
  return null
}

export function createLabeler() {
  // the names on the map, oldest first; crossing -> when its name last had no room
  let shown = []
  let failed = new Map()

  // keep a name where it is: follow the zoom, read the right way
  function keep(label, v) {
    if (v.zooming) slide(label, v)
    // the zoom has settled: the new step's places (already worked out while sliding)
    else if (label.to) {
      label.at = label.to
      label.mpp = v.mpp
      label.to = null
    } else if (label.mpp !== v.mpp) layout(label, v.mpp)
    if (needsFlip(label, v)) {
      label.reverse = !label.reverse
      layout(label, v.mpp)
    }
  }

  // v: { crossings: [{ along, text, step, at: [x, y], path (measure()), busy }] in route
  // meters, by along; along (the rider, meters along the route), toScreen(x, y) ->
  // [px, py], rot (radians), mpp, step (zoom step 1-4), ahead (meters of route ahead on
  // screen), w, h, zooming, mppTarget, stepMpp (meters per px of zoom steps 1-4),
  // color, now }
  function draw(canvas, v) {
    // names already up stay, passed crossings too, while they fit on screen
    for (const label of shown) keep(label, v)

    // The next name: names come along the route in order: the nearest crossing beyond
    // the farthest one named (or the rider), still on screen, among those showing at this
    // zoom step (the road tiers decide that). One a frame. When the map is full the
    // oldest name of a crossing already passed gives way; names ahead stay.
    let frontier = v.along + SOON_M
    for (const l of shown) frontier = Math.max(frontier, l.c.along)
    const next = []
    for (const c of v.crossings || []) {
      if (c.along <= frontier) continue
      if (c.along > v.along + v.ahead) break
      if (c.step >= v.step && !shown.some((l) => l.c.text === c.text)) next.push(c)
    }
    next.sort((a, b) => a.along - b.along)
    for (const c of next) {
      if (v.zooming) break
      if (v.now - failed.get(c) < RETRY_MS) continue
      let out = null
      if (shown.length >= MAX_LABELS) {
        out = shown.find((l) => l.c.along < v.along)
        if (!out) break
      }
      const label = place(c, v)
      const rest = shown.filter((l) => l !== out)
      // no room, or it would run into a name already up: skip it, try the next one
      if (!label || rest.some((l) => clash(l, label, v.stepMpp))) {
        failed.set(c, v.now)
        continue
      }
      failed.delete(c)
      shown = [...rest, label]
      break
    }
    for (const c of failed.keys()) if (c.along < v.along) failed.delete(c)

    // every ring of every letter of every name in one polygon, bridged from the first
    // point and back
    const k = SIZE / 1000
    const base = BASELINE * SIZE
    const data = []
    let start = null
    for (const label of shown) {
      label.letters.forEach((g, i) => {
        const at = label.at[i]
        const [cx, cy] = v.toScreen(at.x, at.y)
        const th = at.angle + v.rot
        const c = Math.cos(th)
        const s = Math.sin(th)
        for (const ring of g.rings) {
          let first = null
          for (let j = 0; j < ring.length; j += 2) {
            const gx = (ring[j] - g.adv / 2) * k
            const gy = ring[j + 1] * k - base
            const p = { x: (cx + gx * c - gy * s + 0.5) | 0, y: (cy - (gx * s + gy * c) + 0.5) | 0 }
            if (!first) first = p
            data.push(p)
          }
          if (!first) continue
          data.push(first)
          if (!start) start = first
          else data.push(start)
        }
      })
    }
    if (data.length > 2) canvas.drawPoly({ color: v.color, data_array: data })
  }

  return { draw }
}

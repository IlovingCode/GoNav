import { projectPoint } from '../shared/geo.js'
import { PEN_UP } from '../shared/cells.js'

// Full-screen vector map: the route around the rider, drawn as lines.
// The map is turned by view.rotation (the caller eases it towards the travel
// direction); the rider marker points along the real heading, so it stays right
// while the map is still catching up.

// view.theme picks the palette. Road classes (shared/water.js ROADS): [colour, width],
// drawn minor first so major roads end on top.
export const MAP_THEMES = {
  // Google Maps' night style (bg #242f3e, roads #38414e, highways #746855, water
  // #17263c); road classes step up from Google's road grey
  dark: {
    C: {
      bg: 0x242f3e,
      done: 0x5f6368,
      ahead: 0x669df6,
      me: 0x4285f4,
      meEdge: 0xffffff,
      rejoin: 0xfcad70,
      water: 0x17263c,
      waterLine: 0x1f3a5c,
      label: 0xd5d9de,
    },
    roads: {
      k: [0x544a3b, 2],
      u: [0x38414e, 2],
      t: [0x444d5c, 3],
      s: [0x505a69, 4],
      p: [0x5d6777, 5],
      m: [0x746855, 6],
    },
  },
  // Google Maps' day style: grey land, white streets, yellow main roads, blue water;
  // a darker land than Google's so white streets still stand out in the sun
  light: {
    C: {
      bg: 0xe3e1dc,
      done: 0x9aa0a6,
      ahead: 0x1a73e8,
      me: 0x1a73e8,
      meEdge: 0xffffff,
      rejoin: 0xe8710a,
      water: 0x9fcbf5,
      waterLine: 0x7fb6ec,
      label: 0x3c4043,
    },
    roads: {
      k: [0xcbb994, 2],
      u: [0xffffff, 2],
      t: [0xffffff, 3],
      s: [0xffffff, 4],
      p: [0xfde293, 5],
      m: [0xf9c25c, 6],
    },
  },
}
const ROAD_ORDER = ['k', 'u', 't', 's', 'p', 'm']
// zoomed out the small stuff is noise and draw calls: town streets fade into the
// background between these m/px and are gone past the second (they dim rather than pop);
// dirt roads stay at every zoom
const FADE = { u: [3, 4] }

// colour a of b, f of the way towards b (0..1)
function mix(a, b, f) {
  const ch = (c, sh) => (c >> sh) & 0xff
  const m = (sh) => Math.round(ch(a, sh) + (ch(b, sh) - ch(a, sh)) * f) << sh
  return m(16) | m(8) | m(0)
}
// vertices closer than this on screen are merged: the eye can't tell, the watch draws less
const MIN_STEP_PX = 3
const ROUTE_W = 9
// bends in the route are drawn as curves starting this far before the corner
const BEND_PX = 14
// points per curve; each curve is one filled band (drawPoly), so more steps cost no
// extra calls (drawArc/strokeArc would be simpler but draw nothing on this firmware)
const BEND_STEPS = 6
const BAND_OVERLAP = 2
const REJOIN_W = 4

// Screen polyline with each bend replaced by a quadratic curve through the corner,
// starting and ending up to BEND_PX before/after it. The point at `split` (the rider)
// stays as it is; the result carries the new index of that point as `.split`.
// `.bends` lists each curve as [first, last] indices into the result, so it can be
// filled as one band instead of drawn as several lines.
function smoothBends(pts, split) {
  const out = []
  out.split = -1
  out.bends = []
  for (let j = 0; j < pts.length; j++) {
    const p = pts[j]
    if (j === 0 || j === pts.length - 1 || j === split) {
      out.push(p)
      if (j === split) out.split = out.length - 1
      continue
    }
    const a = pts[j - 1]
    const b = pts[j + 1]
    const la = Math.hypot(a[0] - p[0], a[1] - p[1])
    const lb = Math.hypot(b[0] - p[0], b[1] - p[1])
    const u = [(a[0] - p[0]) / la, (a[1] - p[1]) / la]
    const v = [(b[0] - p[0]) / lb, (b[1] - p[1]) / lb]
    // under ~10° of turn: nothing to round (a band there shows as a 1 px jog, worse
    // than the kink)
    if (u[0] * v[0] + u[1] * v[1] < -0.985) {
      out.push(p)
      continue
    }
    const r = Math.min(BEND_PX, la / 2, lb / 2)
    const s0 = [p[0] + u[0] * r, p[1] + u[1] * r]
    const s1 = [p[0] + v[0] * r, p[1] + v[1] * r]
    const from = out.length
    for (let t = 0; t <= BEND_STEPS; t++) {
      const q = t / BEND_STEPS
      const m0 = (1 - q) * (1 - q)
      const m1 = 2 * q * (1 - q)
      const m2 = q * q
      out.push([m0 * s0[0] + m1 * p[0] + m2 * s1[0], m0 * s0[1] + m1 * p[1] + m2 * s1[1]])
    }
    out.bends.push([from, out.length - 1])
  }
  return out
}

// A curve as a filled band `width` wide: one drawPoly instead of a line per piece.
function bandPoly(path, from, to, width) {
  const left = []
  const right = []
  const half = width / 2
  for (let k = from; k <= to; k++) {
    // direction from the neighbours (one-sided at the ends)
    const a = path[Math.max(from, k - 1)]
    const b = path[Math.min(to, k + 1)]
    const dx = b[0] - a[0]
    const dy = b[1] - a[1]
    const l = Math.hypot(dx, dy) || 1
    const nx = (-dy / l) * half
    const ny = (dx / l) * half
    // reach 2 px into the straight lines on both ends so no light seam shows where
    // the band meets them
    const ext = k === from ? -BAND_OVERLAP : k === to ? BAND_OVERLAP : 0
    const x = path[k][0] + (dx / l) * ext
    const y = path[k][1] + (dy / l) * ext
    left.push({ x: Math.round(x + nx), y: Math.round(y + ny) })
    right.push({ x: Math.round(x - nx), y: Math.round(y - ny) })
  }
  return left.concat(right.reverse())
}

// Polygon with its corners rounded to `r`: each corner becomes a short arc.
function roundCorners(pts, r, steps) {
  const out = []
  const n = pts.length
  for (let k = 0; k < n; k++) {
    const p = pts[k]
    const a = pts[(k + n - 1) % n]
    const b = pts[(k + 1) % n]
    const ul = Math.hypot(a[0] - p[0], a[1] - p[1])
    const vl = Math.hypot(b[0] - p[0], b[1] - p[1])
    const u = [(a[0] - p[0]) / ul, (a[1] - p[1]) / ul]
    const v = [(b[0] - p[0]) / vl, (b[1] - p[1]) / vl]
    const half = Math.acos(u[0] * v[0] + u[1] * v[1]) / 2
    const d = r / Math.tan(half)
    const bis = [u[0] + v[0], u[1] + v[1]]
    const bl = Math.hypot(bis[0], bis[1])
    const c = [p[0] + (bis[0] / bl) * (r / Math.sin(half)), p[1] + (bis[1] / bl) * (r / Math.sin(half))]
    const from = Math.atan2(p[1] + u[1] * d - c[1], p[0] + u[0] * d - c[0])
    let to = Math.atan2(p[1] + v[1] * d - c[1], p[0] + v[0] * d - c[0])
    // the short way round
    while (to - from > Math.PI) to -= 2 * Math.PI
    while (from - to > Math.PI) to += 2 * Math.PI
    for (let j = 0; j <= steps; j++) {
      const t = from + ((to - from) * j) / steps
      out.push([c[0] + Math.cos(t) * r, c[1] + Math.sin(t) * r])
    }
  }
  return out
}

// rider marker, pointing up, computed once: a rounded triangle and its outline
// (the same shape grown ~3 px on every side, about the incenter)
const RIDER = roundCorners([[0, -19], [13, 12], [-13, 12]], 3, 3)
const RIDER_EDGE = roundCorners([[0, -26.8], [17.5, 15], [-17.5, 15]], 5, 3)
// previewing a step: a red dot of this radius (px) with a white ring
const PREVIEW_DOT = 11
const PREVIEW_RED = 0xea4335

export function drawMap(canvas, nav, state, view) {
  const { w, h, cx: ox, cy: oy, metersPerPx, rotation } = view
  const { C, roads: ROAD_STYLE } = MAP_THEMES[view.theme] || MAP_THEMES.dark
  // the fill covers the whole canvas: no clear() needed first
  canvas.drawRect({ x1: 0, y1: 0, x2: w, y2: h, color: C.bg })
  if (!state || !state.pos) return

  // Lines need their width set with setPaint (drawLine ignores line_width on this
  // firmware); track it here so a run of same-style lines costs one call
  let paintColor = -1
  let paintWidth = -1
  const line = (x1, y1, x2, y2, color, width) => {
    if (color !== paintColor || width !== paintWidth) {
      canvas.setPaint({ color, line_width: width })
      paintColor = color
      paintWidth = width
    }
    canvas.drawLine({ x1, y1, x2, y2, color, line_width: width })
  }

  // route points out to the farthest screen corner from the rider, ahead and behind
  const reach = Math.hypot(Math.max(ox, w - ox), Math.max(oy, h - oy)) * metersPerPx

  // route points are pre-projected to flat meters (nav.projected), so drawing is arithmetic only.
  // nav = null: free ride, no route; view.free is the rider in the cells' own meters.
  const pr = nav ? nav.projected : null
  const { xs, ys, cum } = pr || {}
  const along = state.along
  const i = nav ? state.snapped.index : 0
  // on route the rider is drawn on the road (like Google), so the route can split
  // into done/ahead exactly under the marker; off route, at the GPS position
  let px
  let py
  if (!nav) {
    px = view.free[0]
    py = view.free[1]
  } else if (state.offRoute) {
    const p = projectPoint(pr, state.pos)
    px = p[0]
    py = p[1]
  } else {
    const t = cum[i + 1] > cum[i] ? (along - cum[i]) / (cum[i + 1] - cum[i]) : 0
    px = xs[i] + (xs[i + 1] - xs[i]) * t
    py = ys[i] + (ys[i + 1] - ys[i]) * t
  }
  const rot = (rotation * Math.PI) / 180
  const cos = Math.cos(rot)
  const sin = Math.sin(rot)
  const toScreen = (x, y) => {
    x -= px
    y -= py
    // turn so the `rotation` bearing points up
    const rx = x * cos - y * sin
    const ry = x * sin + y * cos
    return [ox + rx / metersPerPx, oy - ry / metersPerPx]
  }
  const project = (p) => {
    const [x, y] = projectPoint(pr, p)
    return toScreen(x, y)
  }
  const outside = (a, b) =>
    (a[0] < 0 && b[0] < 0) || (a[0] > w && b[0] > w) || (a[1] < 0 && b[1] < 0) || (a[1] > h && b[1] > h)

  // map cells under the route (shared/cells.js, packed by compactCell in the page): one
  // strip per draw style, summed while drawing; view.frame moves them into the route
  // frame. Water areas first, then rivers and canals, then roads. Plain numbers only.
  if (view.layers && view.layers.length && view.frame) {
    const { sx, dx: fx, dy: fy } = view.frame
    // screen = origin + rotation / scale, folded into a few numbers
    const kc = cos / metersPerPx
    const ks = sin / metersPerPx
    const bx = fx - px
    const by = fy - py
    // A strip (shared/cells.js): lines one after another, each starting after PEN_UP at
    // x, y meters from the cell corner, then dx, dy steps. Points closer than
    // MIN_STEP_PX on screen are merged (a line's last point always kept); segments wholly
    // off screen are skipped.
    const stroke = (strip, cell, color, width) => {
      const n = strip.length
      let mx = 0
      let my = 0
      let lx = 0
      let ly = 0
      for (let k = 0; k < n; ) {
        let start = false
        if (strip[k] === PEN_UP) {
          mx = cell.ox + strip[k + 1]
          my = cell.oy + strip[k + 2]
          start = true
          k += 3
        } else {
          mx += strip[k]
          my += strip[k + 1]
          k += 2
        }
        const ex = mx * sx + bx
        const ey = my + by
        const x = ox + ex * kc - ey * ks
        const y = oy - ex * ks - ey * kc
        if (!start) {
          const last = k >= n || strip[k] === PEN_UP
          if (!last && Math.abs(x - lx) + Math.abs(y - ly) < MIN_STEP_PX) continue
          if (!((lx < 0 && x < 0) || (lx > w && x > w) || (ly < 0 && y < 0) || (ly > h && y > h))) {
            line(lx, ly, x, y, color, width)
          }
        }
        lx = x
        ly = y
      }
    }
    // water areas: each ring of the strip as one filled polygon
    for (const cell of view.layers) {
      const strip = cell.data.a
      const n = strip.length
      let pts = null
      let mx = 0
      let my = 0
      let lx = 0
      let ly = 0
      for (let k = 0; k <= n; ) {
        if (k === n || strip[k] === PEN_UP) {
          if (pts && pts.length > 2) canvas.drawPoly({ color: C.water, data_array: pts })
          if (k === n) break
          pts = []
          mx = cell.ox + strip[k + 1]
          my = cell.oy + strip[k + 2]
          lx = -1e9
          ly = -1e9
          k += 3
        } else {
          mx += strip[k]
          my += strip[k + 1]
          k += 2
        }
        const ex = mx * sx + bx
        const ey = my + by
        const x = ox + ex * kc - ey * ks
        const y = oy - ex * ks - ey * kc
        if (Math.abs(x - lx) + Math.abs(y - ly) < MIN_STEP_PX) continue
        pts.push({ x: Math.round(x), y: Math.round(y) })
        lx = x
        ly = y
      }
    }
    // water lines: { w: width, p: points }
    for (const cell of view.layers) for (const l of cell.data.l) stroke(l.p, cell, C.waterLine, l.w)
    // roads: { c: class, p: points }, drawn class by class
    for (const cls of ROAD_ORDER) {
      let [color, width] = ROAD_STYLE[cls]
      const fade = FADE[cls]
      if (fade) {
        const f = (metersPerPx - fade[0]) / (fade[1] - fade[0])
        if (f >= 1) continue
        if (f > 0) color = mix(color, C.bg, f)
      }
      for (const cell of view.layers) for (const r of cell.data.r) if (r.c === cls) stroke(r.p, cell, color, width)
    }
  }

  if (nav) {
    // walk back/forward from the snapped point only as far as we can see
    let first = i
    while (first > 0 && along - cum[first] < reach) first--
    let last = i + 1
    while (last < xs.length - 1 && cum[last] - along < reach) last++

    // screen polyline of the visible stretch; on route the rider's point is inserted
    // so the route turns from done to ahead exactly under the marker
    const pts = []
    let split = -1
    let prev = null
    for (let k = first; k <= last; k++) {
      const cur = toScreen(xs[k], ys[k])
      // keep the vertex where "done" turns into "ahead", and the ends
      const keep = k === first || k === i || k === last
      if (!keep && Math.abs(cur[0] - prev[0]) + Math.abs(cur[1] - prev[1]) < MIN_STEP_PX) continue
      pts.push(cur)
      prev = cur
      if (k === i) {
        if (!state.offRoute) pts.push([ox, oy])
        split = pts.length - 1
      }
    }

    // round every bend into a short curve, then draw; a dot as wide as the line
    // where the direction still changes sharply fills the gap butt ends leave
    const path = smoothBends(pts, split)
    const cap = ROUTE_W / 2
    // curves are drawn as one band each, straight pieces as lines
    const bendTo = {}
    for (const [from, to] of path.bends) bendTo[from] = to
    for (let k = 1; k < path.length; k++) {
      const color = k <= path.split ? C.done : C.ahead
      const to = bendTo[k - 1]
      if (to !== undefined) {
        if (!outside(path[k - 1], path[to])) canvas.drawPoly({ color, data_array: bandPoly(path, k - 1, to, ROUTE_W) })
        k = to
        continue
      }
      const a = path[k - 1]
      const b = path[k]
      if (outside(a, b)) continue
      // a filled quad rather than drawLine: drawLine rasterizes ~1 px thinner than
      // drawPoly, which showed as a step wherever a line met a curve band
      canvas.drawPoly({ color, data_array: bandPoly(path, k - 1, k, ROUTE_W) })
    }
    // round both ends of the visible route
    if (path.length > 1) {
      const s0 = path[0]
      const e0 = path[path.length - 1]
      canvas.drawCircle({ center_x: s0[0], center_y: s0[1], radius: cap, color: path.split > 0 ? C.done : C.ahead })
      canvas.drawCircle({ center_x: e0[0], center_y: e0[1], radius: cap, color: C.ahead })
    }

    // off route: a line from the rider back to where to rejoin
    if (state.offRoute && state.rejoin) {
      const r = project(state.rejoin.point)
      line(ox, oy, r[0], r[1], C.rejoin, REJOIN_W)
      canvas.drawCircle({ center_x: r[0], center_y: r[1], radius: 8, color: C.rejoin })
    }
  }

  // names of the roads the route crosses next (page/labels.js), over the route, under
  // the rider
  if (view.labeler && view.labels) {
    view.labeler.draw(canvas, { ...view.labels, toScreen, rot, tilt: view.tilt, mpp: metersPerPx, w, h, color: C.label })
  }

  // previewing a step (the page's startPreview): a red dot where the rider would stand,
  // so it can't be taken for the real position
  if (view.preview) {
    canvas.drawCircle({ center_x: ox, center_y: oy, radius: PREVIEW_DOT + 3, color: C.meEdge })
    canvas.drawCircle({ center_x: ox, center_y: oy, radius: PREVIEW_DOT, color: PREVIEW_RED })
    return
  }
  // rider marker: triangle pointing along the heading, relative to the turned map
  const mr = ((state.heading === null ? view.tilt || 0 : state.heading - rotation) * Math.PI) / 180
  const mc = Math.cos(mr)
  const ms = Math.sin(mr)
  const corner = (x, y) => ({ x: Math.round(ox + x * mc - y * ms), y: Math.round(oy + x * ms + y * mc) })
  // outline: the same triangle grown ~3 px on every side (scaled about its incenter)
  canvas.drawPoly({ color: C.meEdge, data_array: RIDER_EDGE.map((p) => corner(p[0], p[1])) })
  canvas.drawPoly({ color: C.me, data_array: RIDER.map((p) => corner(p[0], p[1])) })
}

// Bearing of the route from `along` to `ahead` meters further on: steadier than the
// GPS course, and it starts turning the map as the rider enters a bend.
// `index` is the snapped segment, so the walk starts there instead of at the route start.
export function routeBearing(nav, index, along, ahead) {
  const { xs, ys, cum } = nav.projected
  const at = (d) => {
    let k = Math.min(index, cum.length - 2)
    while (k < cum.length - 2 && cum[k + 1] < d) k++
    const t = cum[k + 1] > cum[k] ? Math.min(1, Math.max(0, (d - cum[k]) / (cum[k + 1] - cum[k]))) : 0
    return [xs[k] + (xs[k + 1] - xs[k]) * t, ys[k] + (ys[k + 1] - ys[k]) * t]
  }
  const a = at(along)
  const b = at(along + ahead)
  if (a[0] === b[0] && a[1] === b[1]) return null
  return ((Math.atan2(b[0] - a[0], b[1] - a[1]) * 180) / Math.PI + 360) % 360
}

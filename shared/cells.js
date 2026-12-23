// Draw-ready map cells, made on the phone for the watch.
//
// The watch's map works in the route's flat meters (geo.js projectRoute, origin = the
// route's first point). The phone takes the z14 tiles (water + roads, shared/water.js),
// projects them into that frame and cuts them into CELL_M square cells, each point an
// integer meter offset from the cell's corner. The watch then only adds the corner,
// turns and scales: no decoding of lat/lon, no projection, and per frame it walks just
// the few cells on screen.
//
// cell payload, batched by how it is drawn (the watch keeps one array per style, not an
// object per road):
//   a: strip of all water area rings
//   l: { [width]: strip } rivers, canals, streams
//   r: { [class]: strip } roads (classes as in shared/water.js ROADS)
//   n: [text, step, [x, y, x, y, ..]][]  street-name lines whose middle is in this cell,
//      whole (not clipped), meters from the cell corner (page/labels.js lays the name
//      along them); step = the farthest zoom step it shows at
// strip = [PEN_UP, x, y, dx, dy, dx, dy, .., PEN_UP, x, y, ..]: each line or ring starts
// after PEN_UP at x, y meters from the cell corner, then steps by dx, dy meters
// (one level of detail: the watch's memory is tight, and zoomed out it just leaves the
// town streets out while drawing)

import { tileOf } from './mvt.js'
import { decodeTileData } from './water.js'

export const CELL_M = 600
// starts a new line in a strip; never a real offset (Int16 minimum)
export const PEN_UP = -32768
// cells within this distance of the route are part of the trip
export const CELL_RADIUS_M = 400
const SAMPLE_M = 100

// river, canal, stream (rạch) widths in px
const WATER_W = { r: 6, c: 4, s: 2 }

export const cellKey = (cx, cy) => `${cx}/${cy}`

// flat meters around `origin` ([lat, lon]) and back, the same as geo.js projectRoute
export function projector(origin) {
  const RAD = Math.PI / 180
  const kx = RAD * 6371000 * Math.cos(origin[0] * RAD)
  const ky = RAD * 6371000
  return {
    toXY: (p) => [(p[1] - origin[1]) * kx, (p[0] - origin[0]) * ky],
    toLatLon: (x, y) => [origin[0] + y / ky, origin[1] + x / kx],
  }
}

// Cells the route passes near, in route order: [{ key, from, to }] (meters along).
// xs/ys/cum: the route in flat meters (projectRoute)
export function cellsAlong(xs, ys, cum, radius = CELL_RADIUS_M) {
  const seen = new Map()
  const touch = (x, y, at) => {
    const key = cellKey(Math.floor(x / CELL_M), Math.floor(y / CELL_M))
    const c = seen.get(key)
    if (c) c.to = Math.max(c.to, at)
    else seen.set(key, { key, from: at, to: at })
  }
  for (let i = 1; i < xs.length; i++) {
    const len = cum[i] - cum[i - 1]
    const n = Math.max(1, Math.ceil(len / SAMPLE_M))
    for (let k = 0; k <= n; k++) {
      const t = k / n
      const x = xs[i - 1] + (xs[i] - xs[i - 1]) * t
      const y = ys[i - 1] + (ys[i] - ys[i - 1]) * t
      const at = cum[i - 1] + len * t
      touch(x, y, at)
      touch(x + radius, y, at)
      touch(x - radius, y, at)
      touch(x, y + radius, at)
      touch(x, y - radius, at)
    }
  }
  return [...seen.values()].sort((a, b) => a.from - b.from)
}

// z14 tile keys that overlap a cell
export function tilesForCell(origin, key, z) {
  const [cx, cy] = key.split('/').map(Number)
  const { toLatLon } = projector(origin)
  const [s, w] = toLatLon(cx * CELL_M, cy * CELL_M)
  const [n, e] = toLatLon((cx + 1) * CELL_M, (cy + 1) * CELL_M)
  const [x0, y0] = tileOf(n, w, z)
  const [x1, y1] = tileOf(s, e, z)
  const out = []
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push(`${x}/${y}`)
  return out
}

// Sutherland–Hodgman clip of a closed ring of [x, y] to a box
function clipRing(ring, x0, y0, x1, y1) {
  let pts = ring.slice(0, -1)
  const sides = [
    [(p) => p[0] >= x0, (a, b) => [x0, a[1] + ((b[1] - a[1]) * (x0 - a[0])) / (b[0] - a[0])]],
    [(p) => p[0] <= x1, (a, b) => [x1, a[1] + ((b[1] - a[1]) * (x1 - a[0])) / (b[0] - a[0])]],
    [(p) => p[1] >= y0, (a, b) => [a[0] + ((b[0] - a[0]) * (y0 - a[1])) / (b[1] - a[1]), y0]],
    [(p) => p[1] <= y1, (a, b) => [a[0] + ((b[0] - a[0]) * (y1 - a[1])) / (b[1] - a[1]), y1]],
  ]
  for (const [inside, cut] of sides) {
    if (!pts.length) break
    const out = []
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i + pts.length - 1) % pts.length]
      const b = pts[i]
      if (inside(b)) {
        if (!inside(a)) out.push(cut(a, b))
        out.push(b)
      } else if (inside(a)) out.push(cut(a, b))
    }
    pts = out
  }
  return pts.length > 2 ? [...pts, pts[0]] : null
}

// pieces of a line of [x, y] whose segments touch a box
function clipLine(line, x0, y0, x1, y1) {
  const touches = (a, b) =>
    Math.max(a[0], b[0]) >= x0 && Math.min(a[0], b[0]) <= x1 && Math.max(a[1], b[1]) >= y0 && Math.min(a[1], b[1]) <= y1
  const pieces = []
  let cur = []
  for (let i = 1; i < line.length; i++) {
    if (touches(line[i - 1], line[i])) {
      if (!cur.length) cur.push(line[i - 1])
      cur.push(line[i])
    } else if (cur.length) {
      pieces.push(cur)
      cur = []
    }
  }
  if (cur.length) pieces.push(cur)
  return pieces
}

// [x, y] meters -> delta-encoded integer offsets from (ox, oy)
function encode(pts, ox, oy) {
  const out = []
  let px = 0
  let py = 0
  for (const [x, y] of pts) {
    const ix = Math.round(x - ox)
    const iy = Math.round(y - oy)
    out.push(ix - px, iy - py)
    px = ix
    py = iy
  }
  return out
}

// One z14 tile (raw JSON, null = empty) in the frame's flat meters. A tile lies under
// many cells: the phone does this once per tile and keeps it.
export function projectTileData(origin, tile) {
  const { toXY } = projector(origin)
  const { lines, areas, roads, names } = decodeTileData(tile)
  return {
    names: names.map((n) => ({ text: n.text, step: n.step, points: n.points.map(toXY) })),
    areas: areas.map((ring) => ring.map(toXY)),
    lines: lines.map((l) => ({ width: WATER_W[l.type] || 2, points: l.points.map(toXY) })),
    roads: roads.map((r) => ({ cls: r.cls, points: r.points.map(toXY) })),
  }
}

// Build one cell from the z14 tiles over it (raw tile JSON objects, null = empty)
export function buildCell(origin, key, tiles) {
  return buildCellFrom(key, tiles.filter(Boolean).map((t) => projectTileData(origin, t)))
}

// Build one cell from tiles already in the frame's meters (projectTileData)
export function buildCellFrom(key, projected) {
  const [cx, cy] = key.split('/').map(Number)
  const x0 = cx * CELL_M
  const y0 = cy * CELL_M
  const x1 = x0 + CELL_M
  const y1 = y0 + CELL_M
  const cell = { a: [], l: {}, r: {}, n: [] }
  // encode starts from the corner, so its first pair is the line's start
  const add = (strip, pts) => {
    strip.push(PEN_UP)
    for (const v of encode(pts, x0, y0)) strip.push(v)
  }
  for (const { lines, areas, roads, names = [] } of projected) {
    // each name line is in one tile only; here it goes to the cell under its middle
    for (const { text, step, points } of names) {
      const [mx, my] = points[points.length >> 1]
      if (mx < x0 || mx >= x1 || my < y0 || my >= y1) continue
      const flat = []
      for (const [x, y] of points) flat.push(Math.round(x - x0), Math.round(y - y0))
      cell.n.push([text, step, flat])
    }
    for (const ring of areas) {
      const clipped = clipRing(ring, x0, y0, x1, y1)
      if (clipped) add(cell.a, clipped)
    }
    for (const l of lines) {
      for (const piece of clipLine(l.points, x0, y0, x1, y1)) add((cell.l[l.width] = cell.l[l.width] || []), piece)
    }
    for (const r of roads) {
      for (const piece of clipLine(r.points, x0, y0, x1, y1)) add((cell.r[r.cls] = cell.r[r.cls] || []), piece)
    }
  }
  return cell
}

// a strip -> its lines as absolute route meters [{ xs, ys }], starting at the cell corner (ox, oy)
export function readStrip(strip, ox, oy) {
  const out = []
  let cur = null
  let x = 0
  let y = 0
  for (let i = 0; i < strip.length; ) {
    if (strip[i] === PEN_UP) {
      x = ox + strip[i + 1]
      y = oy + strip[i + 2]
      cur = { xs: [x], ys: [y] }
      out.push(cur)
      i += 3
    } else {
      x += strip[i]
      y += strip[i + 1]
      cur.xs.push(x)
      cur.ys.push(y)
      i += 2
    }
  }
  return out
}

// a cell -> absolute route meters: { areas: [{xs, ys}], lines: [{width, xs, ys}],
// roads: { [class]: [{xs, ys}] } }
export function decodeCell(key, cell) {
  const [cx, cy] = key.split('/').map(Number)
  const ox = cx * CELL_M
  const oy = cy * CELL_M
  const roads = { k: [], u: [], t: [], s: [], p: [], m: [] }
  for (const [cls, strip] of Object.entries(cell.r)) roads[cls] = readStrip(strip, ox, oy)
  const lines = []
  for (const [width, strip] of Object.entries(cell.l)) {
    for (const l of readStrip(strip, ox, oy)) lines.push({ width: Number(width), ...l })
  }
  return { areas: readStrip(cell.a, ox, oy), lines, roads }
}

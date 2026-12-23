// Named roads crossing the route ahead, for the street names on the watch map
// (page/labels.js). The phone works them out from the street-name lines in the tiles
// (scripts/road-names.mjs); the watch then only shows the next few.

import { projector } from './cells.js'

// a road meeting the route at a shallower angle runs along it (or is the route itself)
const MIN_ANGLE_DEG = 25
// the same name crossing again this soon after (a dual carriageway's second half, a
// road wiggling across) is left out
const SAME_NAME_M = 150
// how much of the crossing road is kept on each side of the crossing: room for a name
// beside the route at the farthest zoom step
const ROAD_HALF_M = 700
// a side of the crossing road the route itself takes (it turns onto that road) is
// "busy": the route stays within BUSY_M of the road BUSY_AT_M from the crossing
const BUSY_AT_M = 40
const BUSY_M = 15

// a-b against c-d in flat meters: [t along a-b, u along c-d] or null
function hit(a, b, c, d) {
  const rx = b[0] - a[0]
  const ry = b[1] - a[1]
  const sx = d[0] - c[0]
  const sy = d[1] - c[1]
  const den = rx * sy - ry * sx
  if (Math.abs(den) < 1e-9) return null
  const qx = c[0] - a[0]
  const qy = c[1] - a[1]
  const t = (qx * sy - qy * sx) / den
  const u = (qx * ry - qy * rx) / den
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? [t, u] : null
}

const len = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1])

// the road around point (index i of the line, t of its way to i + 1): up to ROAD_HALF_M
// each side, in the line's own direction
function around(xy, i, t) {
  const p = [xy[i][0] + (xy[i + 1][0] - xy[i][0]) * t, xy[i][1] + (xy[i + 1][1] - xy[i][1]) * t]
  const back = [p]
  let left = ROAD_HALF_M
  for (let k = i; k >= 0 && left > 0; k--) {
    const d = len(back[back.length - 1], xy[k])
    if (d > left) {
      const q = back[back.length - 1]
      back.push([q[0] + ((xy[k][0] - q[0]) * left) / d, q[1] + ((xy[k][1] - q[1]) * left) / d])
      break
    }
    left -= d
    back.push(xy[k])
  }
  const ahead = [p]
  left = ROAD_HALF_M
  for (let k = i + 1; k < xy.length && left > 0; k++) {
    const d = len(ahead[ahead.length - 1], xy[k])
    if (d > left) {
      const q = ahead[ahead.length - 1]
      ahead.push([q[0] + ((xy[k][0] - q[0]) * left) / d, q[1] + ((xy[k][1] - q[1]) * left) / d])
      break
    }
    left -= d
    ahead.push(xy[k])
  }
  return back.reverse().concat(ahead.slice(1))
}

// the point `d` meters from point (i, t) along line xy, dir +1 forward or -1 back
function walk(xy, i, t, d, dir) {
  let p = [xy[i][0] + (xy[i + 1][0] - xy[i][0]) * t, xy[i][1] + (xy[i + 1][1] - xy[i][1]) * t]
  for (let k = dir > 0 ? i + 1 : i; dir > 0 ? k < xy.length : k >= 0; k += dir) {
    const l = len(p, xy[k])
    if (l >= d) return [p[0] + ((xy[k][0] - p[0]) * d) / l, p[1] + ((xy[k][1] - p[1]) * d) / l]
    d -= l
    p = xy[k]
  }
  return p
}

// distance from p to a line
function toLine(p, line) {
  let best = Infinity
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1]
    const dx = line[i][0] - a[0]
    const dy = line[i][1] - a[1]
    const t = Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / (dx * dx + dy * dy || 1)))
    best = Math.min(best, Math.hypot(a[0] + dx * t - p[0], a[1] + dy * t - p[1]))
  }
  return best
}

// section: the route ahead, [lat, lon][]; from: meters along the route at its start;
// roads: [{ text, step, points: [lat, lon][] }] (tiles' `n`, decoded)
// -> [{ along, text, step, at: [lat, lon], road: [lat, lon][], busy: [forward, back] }]
// by along; busy: whether the route takes that side of the road (in `road`'s direction)
export function findCrossings(section, from, roads) {
  if (section.length < 2) return []
  const { toXY, toLatLon } = projector(section[0])
  const route = section.map(toXY)
  const cum = [0]
  for (let i = 1; i < route.length; i++) cum.push(cum[i - 1] + len(route[i - 1], route[i]))
  // route box, to skip far roads quickly
  let x0 = Infinity
  let y0 = Infinity
  let x1 = -Infinity
  let y1 = -Infinity
  for (const [x, y] of route) {
    x0 = Math.min(x0, x)
    y0 = Math.min(y0, y)
    x1 = Math.max(x1, x)
    y1 = Math.max(y1, y)
  }
  const found = []
  for (const road of roads) {
    const xy = road.points.map(toXY)
    let rx0 = Infinity
    let ry0 = Infinity
    let rx1 = -Infinity
    let ry1 = -Infinity
    for (const [x, y] of xy) {
      rx0 = Math.min(rx0, x)
      ry0 = Math.min(ry0, y)
      rx1 = Math.max(rx1, x)
      ry1 = Math.max(ry1, y)
    }
    if (rx1 < x0 || rx0 > x1 || ry1 < y0 || ry0 > y1) continue
    for (let j = 0; j + 1 < xy.length; j++) {
      for (let i = 0; i + 1 < route.length; i++) {
        const h = hit(route[i], route[i + 1], xy[j], xy[j + 1])
        if (!h) continue
        const a1 = Math.atan2(route[i + 1][1] - route[i][1], route[i + 1][0] - route[i][0])
        const a2 = Math.atan2(xy[j + 1][1] - xy[j][1], xy[j + 1][0] - xy[j][0])
        let d = (Math.abs(a1 - a2) * 180) / Math.PI
        d = d % 180
        if (Math.min(d, 180 - d) < MIN_ANGLE_DEG) continue
        const at = [route[i][0] + (route[i + 1][0] - route[i][0]) * h[0], route[i][1] + (route[i + 1][1] - route[i][1]) * h[0]]
        found.push({
          along: from + cum[i] + (cum[i + 1] - cum[i]) * h[0],
          text: road.text,
          step: road.step,
          at: toLatLon(at[0], at[1]),
          road: around(xy, j, h[1]).map(([x, y]) => toLatLon(x, y)),
          busy: [1, -1].map((dir) => toLine(walk(xy, j, h[1], BUSY_AT_M, dir), route) < BUSY_M),
        })
      }
    }
  }
  found.sort((a, b) => a.along - b.along)
  const last = new Map()
  return found.filter((c) => {
    const prev = last.get(c.text)
    if (prev !== undefined && c.along - prev < SAME_NAME_M) return false
    last.set(c.text, c.along)
    return true
  })
}

// a named road within this of the rider, heading within this of their heading, is the
// road being ridden (free ride: no route)
const ON_ROAD_M = 30
const ON_ROAD_DEG = 35
// how far ahead along it crossings are looked for
const ROAD_AHEAD_M = 2000

// The road a rider at pos ([lat, lon]) heading `heading` (degrees from north) is on,
// from their spot onwards: { text, section: [lat, lon][] } or null. roads as in
// findCrossings.
export function roadAhead(roads, pos, heading) {
  const { toXY, toLatLon } = projector(pos)
  let best = null
  for (const road of roads) {
    const xy = road.points.map(toXY)
    for (let j = 0; j + 1 < xy.length; j++) {
      const [ax, ay] = xy[j]
      const [bx, by] = xy[j + 1]
      const dx = bx - ax
      const dy = by - ay
      const l2 = dx * dx + dy * dy || 1
      const t = Math.max(0, Math.min(1, -(ax * dx + ay * dy) / l2))
      const d = Math.hypot(ax + dx * t, ay + dy * t)
      if (d > ON_ROAD_M || (best && d >= best.d)) continue
      // the segment's bearing, either way along it
      const b = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360
      const diff = Math.abs(((b - heading + 540) % 360) - 180)
      if (diff <= ON_ROAD_DEG) best = { d, road, xy, j, t, forward: true }
      else if (180 - diff <= ON_ROAD_DEG) best = { d, road, xy, j, t, forward: false }
    }
  }
  if (!best) return null
  const { xy, j, t, forward } = best
  const p = [xy[j][0] + (xy[j + 1][0] - xy[j][0]) * t, xy[j][1] + (xy[j + 1][1] - xy[j][1]) * t]
  const out = [p]
  let left = ROAD_AHEAD_M
  for (let k = forward ? j + 1 : j; forward ? k < xy.length : k >= 0; k += forward ? 1 : -1) {
    const q = out[out.length - 1]
    const d = len(q, xy[k])
    if (d >= left) {
      out.push([q[0] + ((xy[k][0] - q[0]) * left) / d, q[1] + ((xy[k][1] - q[1]) * left) / d])
      break
    }
    left -= d
    out.push(xy[k])
  }
  return out.length > 1 ? { text: best.road.text, section: out.map(([x, y]) => toLatLon(x, y)) } : null
}

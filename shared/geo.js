// Geometry helpers. Points are [lat, lon] in degrees (WGS-84), distances in meters.

const R = 6371000
const RAD = Math.PI / 180

export function distance(a, b) {
  const dLat = (b[0] - a[0]) * RAD
  const dLon = (b[1] - a[1]) * RAD
  const s =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[0] * RAD) * Math.cos(b[0] * RAD) * Math.sin(dLon / 2) ** 2
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)))
}

// Initial bearing from a to b, 0..360 (0 = north, 90 = east)
export function bearing(a, b) {
  const lat1 = a[0] * RAD
  const lat2 = b[0] * RAD
  const dLon = (b[1] - a[1]) * RAD
  const y = Math.sin(dLon) * Math.cos(lat2)
  const x = Math.cos(lat1) * Math.sin(lat2) - Math.sin(lat1) * Math.cos(lat2) * Math.cos(dLon)
  return (Math.atan2(y, x) / RAD + 360) % 360
}

// Equirectangular projection around origin: x = east, y = north (meters).
// Accurate enough within a few km, which is all the watch ever draws.
export function toXY(origin, p) {
  return [
    (p[1] - origin[1]) * RAD * R * Math.cos(origin[0] * RAD),
    (p[0] - origin[0]) * RAD * R,
  ]
}

export function cumulative(coords) {
  const cum = [0]
  for (let i = 1; i < coords.length; i++) {
    cum.push(cum[i - 1] + distance(coords[i - 1], coords[i]))
  }
  return cum
}

// A route projected once to flat meters around its first point, so the per-fix
// searches below are plain arithmetic (no trig): the watch runs them every second
// on a slow interpreter. Over a 150 km route the scale error is well under 1%.
export function projectRoute(coords, cum) {
  const origin = coords[0]
  const kx = RAD * R * Math.cos(origin[0] * RAD)
  const ky = RAD * R
  const n = coords.length
  const xs = new Float64Array(n)
  const ys = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    xs[i] = (coords[i][1] - origin[1]) * kx
    ys[i] = (coords[i][0] - origin[0]) * ky
  }
  return { coords, cum, xs, ys, origin, kx, ky }
}

export function projectPoint(pr, p) {
  return [(p[1] - pr.origin[1]) * pr.kx, (p[0] - pr.origin[0]) * pr.ky]
}

// closest point of segment i to (px, py): [t, distance]
function segmentDistance(pr, i, px, py) {
  const ax = pr.xs[i] - px
  const ay = pr.ys[i] - py
  const dx = pr.xs[i + 1] - pr.xs[i]
  const dy = pr.ys[i + 1] - pr.ys[i]
  const len2 = dx * dx + dy * dy
  let t = len2 > 0 ? -(ax * dx + ay * dy) / len2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const x = ax + t * dx
  const y = ay + t * dy
  return [t, Math.sqrt(x * x + y * y)]
}

function snapRange(pr, px, py, from, to) {
  const { xs, ys, cum } = pr
  let best = null
  for (let i = from; i < to; i++) {
    // cheap reject: both ends of the segment further than the best on one axis
    if (best) {
      const b = best.dist
      const ax = xs[i] - px
      const bx = xs[i + 1] - px
      if ((ax > b && bx > b) || (ax < -b && bx < -b)) continue
      const ay = ys[i] - py
      const by = ys[i + 1] - py
      if ((ay > b && by > b) || (ay < -b && by < -b)) continue
    }
    const [t, d] = segmentDistance(pr, i, px, py)
    if (!best || d < best.dist) {
      best = { index: i, dist: d, along: cum[i] + t * (cum[i + 1] - cum[i]) }
    }
  }
  return best
}

// Find the closest point on the route to p. Searches a window after `hint`
// first (cheap, the normal case while riding) and falls back to the whole route.
export function snapToRoute(pr, p, hint = 0) {
  const last = pr.coords.length - 1
  if (last < 1) return { index: 0, dist: distance(p, pr.coords[0]), along: 0 }
  const [px, py] = projectPoint(pr, p)
  const from = Math.max(0, hint - 3)
  const near = snapRange(pr, px, py, from, Math.min(last, hint + 150))
  if (near && near.dist < 60) return near
  const all = snapRange(pr, px, py, 0, last)
  return near && near.dist <= all.dist ? near : all
}

// Where to rejoin the route after leaving it, without a phone: the closest point
// at or after `fromAlong`, with every meter of route skipped beyond that costing
// `skipPenalty` m. Keeps a hairpin's other leg (close, but far along the route)
// from winning over the road we actually left. The penalty also bounds the
// search: once the skipped distance alone costs more than the best, stop.
export function rejoinPoint(pr, p, fromAlong, skipPenalty = 0.2) {
  const { coords, cum } = pr
  const [px, py] = projectPoint(pr, p)
  let start = 0
  while (start < coords.length - 2 && cum[start + 1] < fromAlong) start++
  let best = null
  for (let i = start; i < coords.length - 1; i++) {
    if (best && (cum[i] - fromAlong) * skipPenalty > best.cost) break
    const [t, d] = segmentDistance(pr, i, px, py)
    const along = cum[i] + t * (cum[i + 1] - cum[i])
    if (along < fromAlong) continue
    const cost = d + (along - fromAlong) * skipPenalty
    if (!best || cost < best.cost) {
      const point = [coords[i][0] + t * (coords[i + 1][0] - coords[i][0]), coords[i][1] + t * (coords[i + 1][1] - coords[i][1])]
      best = { cost, dist: d, along, point }
    }
  }
  return best
}

// Douglas-Peucker on [lat, lon] points, tolerance in meters
export function simplify(points, tolerance) {
  if (points.length < 3) return points.slice()
  const origin = points[0]
  const xy = points.map((p) => toXY(origin, p))
  const keep = new Uint8Array(points.length)
  keep[0] = keep[points.length - 1] = 1
  const stack = [[0, points.length - 1]]
  while (stack.length) {
    const [s, e] = stack.pop()
    const [ax, ay] = xy[s]
    const dx = xy[e][0] - ax
    const dy = xy[e][1] - ay
    const len = Math.sqrt(dx * dx + dy * dy)
    let maxD = 0
    let idx = -1
    for (let i = s + 1; i < e; i++) {
      const px = xy[i][0] - ax
      const py = xy[i][1] - ay
      const d = len > 0 ? Math.abs(px * dy - py * dx) / len : Math.sqrt(px * px + py * py)
      if (d > maxD) {
        maxD = d
        idx = i
      }
    }
    if (maxD > tolerance && idx > 0) {
      keep[idx] = 1
      stack.push([s, idx], [idx, e])
    }
  }
  return points.filter((_, i) => keep[i])
}

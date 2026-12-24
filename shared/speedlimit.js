import { distance } from './geo.js'

// Limits, Thông tư 38/2024/TT-BGTVT Điều 6-7, km/h:
//                         đường đôi / 1 chiều ≥2 làn   đường hai chiều / 1 chiều 1 làn
//   trong khu đông dân cư            60                            50     (any vehicle)
//   ngoài khu đông dân cư: xe mô tô  70                            60
//                          ô tô con  90                            80
// Cao tốc only by its signs (up to 120); without one a car gets CAR_MOTORWAY.
// Posted signs win where they exist, which only OSM knows about (sparsely in VN).
// "Khu đông dân cư" is legally set by signs; we guess it from Valhalla's road
// density (0-15): Hà Giang city ≈ 5, mountain passes 0-3.
export const URBAN_DENSITY = 5
const MIN_RUN_M = 150

const CAR_MOTORWAY = 90

// car: an ô tô con, else a xe mô tô
export function legalLimit(urban, divided, car = false) {
  if (urban) return divided ? 60 : 50
  if (car) return divided ? 90 : 80
  return divided ? 70 : 60
}

// -> [limit, estimated]
export function edgeLimit(edge, car = false) {
  const divided =
    edge.traversability !== undefined &&
    edge.traversability !== 'both' &&
    (edge.lane_count >= 2 || ['motorway', 'trunk', 'primary'].includes(edge.road_class))
  const urban = (edge.density || 0) >= URBAN_DENSITY
  const tagged = edge.speed_limit
  if (tagged > 0 && tagged < 200) {
    // OSM values are usually the car limit; a motorbike never gets more than its own maximum
    return [car ? tagged : Math.min(tagged, legalLimit(false, divided)), false]
  }
  if (car && edge.road_class === 'motorway') return [CAR_MOTORWAY, true]
  return [legalLimit(urban, divided, car), true]
}

// Valhalla trace_attributes result for the route points -> runs [startIdx, limit, est].
// limit 0 = unknown. Runs shorter than MIN_RUN_M are absorbed by the previous run
// so the sign doesn't flicker when the density estimate wobbles inside a town.
export function limitRuns(trace, points, car = false) {
  const perPoint = points.map((_, i) => {
    const m = trace.matched_points && trace.matched_points[i]
    const edge = m && m.edge_index !== undefined ? trace.edges[m.edge_index] : null
    return edge ? edgeLimit(edge, car) : [0, true]
  })

  const runs = []
  let runStart = 0
  for (let i = 1; i <= points.length; i++) {
    const a = perPoint[runStart]
    const b = perPoint[i]
    if (i < points.length && b[0] === a[0] && b[1] === a[1]) continue
    const prev = runs[runs.length - 1]
    let len = 0
    for (let k = runStart; k < Math.min(i, points.length - 1); k++) len += distance(points[k], points[k + 1])
    if (prev && (len < MIN_RUN_M || (prev[1] === a[0] && prev[2] === a[1]))) {
      // too short, or same as the previous run after merging: extend it
    } else {
      runs.push([runStart, a[0], a[1]])
    }
    runStart = i
  }
  return runs
}

export function limitAt(runs, index) {
  if (!runs || !runs.length) return null
  let found = null
  for (const r of runs) {
    if (r[0] > index) break
    found = r
  }
  return found && found[1] > 0 ? { limit: found[1], estimated: !!found[2] } : null
}

// Ground speed from consecutive GPS fixes, lightly smoothed (km/h). Zepp OS
// doesn't expose the chip's Doppler speed, only positions. A gap longer than
// MAX_GAP_S (tunnel, lost signal) is not averaged over: the speed becomes
// unknown (0) and is measured afresh from the next pair of fixes.
const MAX_GAP_S = 3

export function createSpeedometer() {
  let last = null
  let speed = 0
  return {
    update(pos, t) {
      if (last) {
        const dt = (t - last.t) / 1000
        if (dt < 0.8) return speed
        if (dt > MAX_GAP_S) {
          speed = 0
        } else {
          const v = (distance(last.pos, pos) / dt) * 3.6
          // GPS jumps: ignore physically silly values for a motorbike
          if (v < 160) speed = speed ? speed * 0.4 + v * 0.6 : v
        }
      }
      last = { pos, t }
      return speed
    },
    // no fix for a while: forget the last position and speed
    reset() {
      last = null
      speed = 0
    },
  }
}

// How far over the limit before buzzing: 6% of the limit, 3-5 km/h
// (40-50 → 3, 60-70 → 4, 80+ → 5). Tighter on slow roads through towns.
export function overspeedMargin(limit) {
  return Math.min(5, Math.max(3, Math.round(limit * 0.06)))
}

// Vibrate once per overspeed episode: `fixes` readings above limit + margin,
// re-armed after dropping back under the limit, at most every cooldownMs.
export function createOverspeedMonitor({ fixes = 3, cooldownMs = 30000 } = {}) {
  let over = 0
  let armed = true
  let lastAlert = -Infinity
  return {
    check(speed, limit, now) {
      if (!limit) {
        over = 0
        return false
      }
      if (speed <= limit) {
        over = 0
        armed = true
        return false
      }
      if (speed > limit + overspeedMargin(limit)) over++
      if (armed && over >= fixes && now - lastAlert > cooldownMs) {
        armed = false
        lastAlert = now
        return true
      }
      return false
    },
    // the alert couldn't be delivered (another vibration was playing): try again next fix
    retry() {
      armed = true
      lastAlert = -Infinity
    },
  }
}

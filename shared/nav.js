import { bearing, cumulative, distance, projectRoute, rejoinPoint, snapToRoute } from './geo.js'
import { decodeCoords, decodeSteps } from './route.js'

// Two buzzes per maneuver, each once, both timed at the current speed:
//   "soon": ~10 s ahead, kept within 80-200 m (30 km/h ≈ 85 m, 72 km/h → 200 m)
//   "now":  ~4 s ahead, kept within 25-50 m (riders slow to 20-30 km/h before a
//           turn, where a fixed 50 m would be 6-9 s, nearly the same as "soon")
// A maneuver that comes up already inside a mark (short step) gets that mark
// right away; marks already passed are skipped.
const TURN_SOON = { seconds: 10, min: 80, max: 200 }
const TURN_NOW = { seconds: 4, min: 25, max: 50 }
const TOO_LATE_M = 15
const OFF_ROUTE_M = 45
const OFF_ROUTE_FIXES = 3
const REJOIN_BACK_M = 150

function aheadDistance(speedKmh, { seconds, min, max }) {
  const d = ((speedKmh || 0) / 3.6) * seconds
  return Math.round(Math.min(max, Math.max(min, d)))
}

export const soonDistance = (speedKmh) => aheadDistance(speedKmh, TURN_SOON)
export const nowDistance = (speedKmh) => aheadDistance(speedKmh, TURN_NOW)

// keeping straight on a road that changes name is not worth a buzz
function isSilent(step) {
  return (step.type === 'new name' || step.type === 'continue') && (!step.modifier || step.modifier === 'straight')
}
const ARRIVED_M = 30

export function createNavigator(route) {
  const coords = decodeCoords(route.c)
  const cum = cumulative(coords)
  const steps = decodeSteps(route.s)
  const total = cum[cum.length - 1]
  const projected = projectRoute(coords, cum)

  let hint = 0
  let offCount = 0
  let lastPos = null
  let heading = null
  // how far along the route we were when last on it, for rejoining offline
  let lastOnAlong = 0
  // steps already announced
  const fired = {}

  // speedKmh: current ground speed, sets how early the "soon" buzz comes
  function update(pos, speedKmh) {
    if (lastPos && distance(lastPos, pos) > 4) heading = bearing(lastPos, pos)
    if (!lastPos || distance(lastPos, pos) > 4) lastPos = pos

    const snap = snapToRoute(projected, pos, hint)
    hint = snap.index
    offCount = snap.dist > OFF_ROUTE_M ? offCount + 1 : 0
    if (offCount === 0) lastOnAlong = snap.along

    // Off route: point back to the road we left (works without the phone).
    // Searching from a bit behind where we left lets a missed turn point back to it.
    let rejoin = null
    if (offCount >= OFF_ROUTE_FIXES) {
      const r = rejoinPoint(projected, pos, Math.max(0, lastOnAlong - REJOIN_BACK_M))
      if (r) {
        const b = bearing(pos, r.point)
        rejoin = {
          point: r.point,
          distance: r.dist,
          bearing: b,
          // relative to the travel direction; null when we don't know it yet
          relative: heading === null ? null : (((b - heading) % 360) + 540) % 360 - 180,
        }
      }
    }
    const remaining = Math.max(0, total - snap.along)

    let next = -1
    for (let i = 1; i < steps.length; i++) {
      if (cum[steps[i].idx] > snap.along + 5) {
        next = i
        break
      }
    }
    const toNext = next >= 0 ? cum[steps[next].idx] - snap.along : remaining

    // Alerts look past silent steps, so a "road changes name" step just before a
    // turn doesn't hide the turn's 200 m alert.
    let alertStep = next
    while (alertStep >= 0 && alertStep < steps.length - 1 && isSilent(steps[alertStep])) alertStep++
    let alert = null
    if (alertStep >= 0 && offCount === 0 && !isSilent(steps[alertStep])) {
      const toAlert = cum[steps[alertStep].idx] - snap.along
      const done = fired[alertStep] || (fired[alertStep] = {})
      const marks = [
        { key: 'soon', at: soonDistance(speedKmh) },
        { key: 'now', at: nowDistance(speedKmh) },
      ]
      const crossed = marks.filter((m) => toAlert <= m.at)
      const tightest = crossed[crossed.length - 1]
      if (tightest && !done[tightest.key]) {
        crossed.forEach((m) => (done[m.key] = true))
        if (toAlert > TOO_LATE_M) alert = tightest.key
      }
    }

    // stops of the whole trip passed so far, so a reroute doesn't send us back to one
    const passed = (route.w || []).filter((idx) => cum[idx] <= snap.along + 30).length

    return {
      pos,
      stopsPassed: (route.w0 || 0) + passed,
      heading,
      snapped: snap,
      along: snap.along,
      offRoute: offCount >= OFF_ROUTE_FIXES,
      offDistance: snap.dist,
      rejoin,
      // a partial route (long trip, see app-side/routing.js) ends mid-road
      arrived: !route.partial && remaining < ARRIVED_M && snap.dist < OFF_ROUTE_M,
      chunkRemaining: remaining,
      remaining: remaining + (route.rest || 0),
      remainingTime: (total > 0 ? (route.dur * remaining) / total : 0) + (route.restDur || 0),
      step: next >= 0 ? steps[next] : steps[steps.length - 1],
      stepIndex: next,
      toNext,
      alert,
      // the maneuver the alert is about (may be past a silent next step)
      alertFor: alert ? steps[alertStep] : null,
    }
  }

  return { coords, cum, steps, total, projected, update }
}

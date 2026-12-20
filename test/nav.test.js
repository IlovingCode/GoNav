import { test } from 'node:test'
import assert from 'node:assert/strict'
import { distance, simplify, cumulative, rejoinPoint, projectRoute } from '../shared/geo.js'
import { encodeCoords, decodeCoords } from '../shared/route.js'
import { createNavigator, soonDistance, nowDistance } from '../shared/nav.js'
import { buildRoute, decodePolyline6, valhallaSegments } from '../app-side/routing.js'
import { instruction, formatDistance, compassName } from '../shared/text.js'
import { parseCoords } from '../shared/coords.js'

// ~1.1 km north, then ~1.1 km east, around Hanoi. Points every ~11 m.
const START = [21.0, 105.8]
const CORNER = [21.01, 105.8]
const END = [21.01, 105.81]
function line(a, b, n) {
  const out = []
  for (let i = 0; i <= n; i++) out.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n])
  return out
}
const segments = [
  { points: line(START, CORNER, 100), step: ['depart', '', 0, 'Phố A'] },
  { points: line(CORNER, END, 100), step: ['turn', 'right', 0, 'Phố B'] },
  { points: [END], step: ['arrive', '', 0, ''] },
]

function makeRoute() {
  const built = buildRoute(segments, 6)
  return { id: 'x', dest: 'Test', dist: 2200, dur: 300, c: encodeCoords(built.points), s: built.steps }
}

function encodePolyline6(points) {
  let out = ''
  let prev = [0, 0]
  for (const p of points) {
    for (const k of [0, 1]) {
      const v = Math.round(p[k] * 1e6)
      let d = v - Math.round(prev[k] * 1e6)
      d = d < 0 ? ~(d << 1) : d << 1
      while (d >= 0x20) {
        out += String.fromCharCode((0x20 | (d & 0x1f)) + 63)
        d >>= 5
      }
      out += String.fromCharCode(d + 63)
    }
    prev = p
  }
  return out
}

test('coords round-trip through the compact encoding', () => {
  const pts = [[21.02851, 105.85421], [21.03, 105.86], [10.7769, 106.7009]]
  const back = decodeCoords(encodeCoords(pts))
  pts.forEach((p, i) => assert.ok(distance(p, back[i]) < 1.5))
})

test('simplify keeps corners and drops collinear points', () => {
  const pts = [...line(START, CORNER, 50), ...line(CORNER, END, 50).slice(1)]
  const s = simplify(pts, 5)
  assert.equal(s.length, 3)
  assert.deepEqual(s[1], CORNER)
})

test('buildRoute anchors each maneuver on a route point', () => {
  const built = buildRoute(segments, 6)
  const turn = built.steps[1]
  assert.equal(turn[1], 'turn')
  assert.ok(distance(built.points[turn[0]], CORNER) < 1)
  assert.equal(built.steps[0][0], 0)
})

test('riding at 72 km/h: buzz at 200 m and 50 m before the turn and before arrival', () => {
  const nav = createNavigator(makeRoute())
  const ride = [...line(START, CORNER, 220), ...line(CORNER, END, 220).slice(1)]
  const alerts = []
  let last
  for (const p of ride) {
    last = nav.update(p, 72)
    if (last.alert) alerts.push([last.alert === 'soon' ? 200 : 50, Math.round(last.toNext)])
    assert.equal(last.offRoute, false)
  }
  // corner then destination, each at 200 and 50, fired just inside the distance
  assert.deepEqual(alerts.map((a) => a[0]), [200, 50, 200, 50])
  alerts.forEach(([th, d]) => assert.ok(d <= th && d > th - 15, `alert ${th} fired at ${d}`))
  assert.ok(last.arrived)
  assert.ok(last.remaining < 5)
})

test('toNext and instruction point at the right turn', () => {
  const nav = createNavigator(makeRoute())
  const st = nav.update([21.005, 105.8])
  assert.ok(Math.abs(st.toNext - 556) < 10, `toNext ${st.toNext}`)
  assert.equal(instruction(st.step), 'Rẽ phải vào Phố B')
  assert.equal(st.stepIndex, 1)
})

test('going off route is flagged after 3 bad fixes and recovers', () => {
  const nav = createNavigator(makeRoute())
  nav.update([21.002, 105.8])
  // 200 m east of the road
  const off = [21.003, 105.802]
  assert.equal(nav.update(off).offRoute, false)
  assert.equal(nav.update(off).offRoute, false)
  const st = nav.update(off)
  assert.equal(st.offRoute, true)
  assert.ok(st.offDistance > 150)
  assert.equal(nav.update([21.004, 105.8]).offRoute, false)
})

test('resuming mid-route snaps to the right place (full search)', () => {
  const nav = createNavigator(makeRoute())
  const st = nav.update([21.01, 105.805])
  assert.ok(Math.abs(st.remaining - distance([21.01, 105.805], END)) < 10)
  assert.equal(st.step.type, 'arrive')
})

test('polyline6 decodes what we encode', () => {
  const pts = [[21.028511, 105.854211], [21.03, 105.86], [23.240654, 105.262299]]
  assert.deepEqual(decodePolyline6(encodePolyline6(pts)), pts)
})

test('valhalla maneuvers map to watch steps; roundabout exit folds into entry', () => {
  // north 100 pts, roundabout, then east: shape indices 0..100 north, 100..200 east
  const shape = [...line(START, CORNER, 100), ...line(CORNER, END, 100).slice(1)]
  const trip = {
    legs: [
      {
        shape: encodePolyline6(shape),
        maneuvers: [
          { type: 1, begin_shape_index: 0, end_shape_index: 95, street_names: ['Phố A'] },
          { type: 26, begin_shape_index: 95, end_shape_index: 100, roundabout_exit_count: 2, bearing_before: 0 },
          { type: 27, begin_shape_index: 100, end_shape_index: 105, bearing_after: 90, street_names: ['Phố B'] },
          { type: 8, begin_shape_index: 105, end_shape_index: 200, street_names: ['Phố B'] },
          { type: 4, begin_shape_index: 200, end_shape_index: 200 },
        ],
      },
    ],
  }
  const segs = valhallaSegments(trip)
  assert.deepEqual(segs.map((x) => x.step[0]), ['depart', 'roundabout', 'continue', 'arrive'])
  assert.deepEqual(segs[1].step, ['roundabout', 'right', 2, ''])
  assert.equal(segs[1].points.length, 11)
  const built = buildRoute(segs, 6)
  const nav = createNavigator({ id: 'v', dest: 'T', dist: 2200, dur: 300, c: encodeCoords(built.points), s: built.steps })
  const st = nav.update([21.005, 105.8])
  assert.equal(st.step.type, 'roundabout')
  assert.equal(instruction(st.step), 'Vòng xuyến, lối ra thứ 2')
})

test('short steps are announced at once; keeping straight is silent', () => {
  const pts = line(START, [21.004, 105.8], 40)
  const built = buildRoute(
    [
      { points: pts.slice(0, 11), step: ['depart', '', 0, 'A'] },
      { points: pts.slice(10, 15), step: ['new name', 'straight', 0, 'B'] },
      { points: pts.slice(14, 41), step: ['turn', 'left', 0, 'C'] },
      { points: [pts[40]], step: ['arrive', '', 0, ''] },
    ],
    1,
  )
  const nav = createNavigator({ id: 's', dest: 'T', dist: 440, dur: 60, c: encodeCoords(built.points), s: built.steps })
  const alerts = []
  for (const p of pts) {
    const st = nav.update(p, 72)
    if (st.alert) alerts.push(`${st.alertFor.type}@${st.alert}`)
  }
  // "new name" never buzzes and doesn't hide the left turn behind it (~155 m
  // from the start, so its 200 m alert fires at once), then the destination
  assert.deepEqual(alerts, ['turn@soon', 'turn@now', 'arrive@soon', 'arrive@now'])
})

// Turn first seen `firstSeen` m away (the step before it is shorter than 200 m)
function alertsWhenTurnFirstSeenAt(firstSeen) {
  const before = 400 // depart segment length
  const turnAt = before + firstSeen
  const step = 0.00001 // ~1.1 m of latitude
  const total = turnAt + 300
  const pts = Array.from({ length: Math.round(total / 1.11) + 1 }, (_, i) => [21 + i * step, 105.8])
  const iTurn = Math.round(turnAt / 1.11)
  const iTurn0 = Math.round(before / 1.11)
  const built = buildRoute(
    [
      { points: pts.slice(0, iTurn0 + 1), step: ['depart', '', 0, 'A'] },
      { points: pts.slice(iTurn0, iTurn + 1), step: ['turn', 'right', 0, 'B'] },
      { points: pts.slice(iTurn), step: ['turn', 'left', 0, 'C'] },
      { points: [pts[pts.length - 1]], step: ['arrive', '', 0, ''] },
    ],
    0.5,
  )
  const nav = createNavigator({ id: 'g', dest: 'T', dist: total, dur: 60, c: encodeCoords(built.points), s: built.steps })
  const out = []
  // ride from just past the first turn (B) toward the left turn (C), 5 m per fix
  for (let d = before + 6; d < turnAt; d += 5) {
    const st = nav.update([21 + (d / 1.11) * step, 105.8], 72)
    if (st.alert && st.alertFor.name === 'C') out.push(`${st.alert}@${Math.round(st.toNext)}`)
  }
  return out
}

test('inside a mark: fire the closest crossed mark at once unless within 15 m of the turn', () => {
  const marks = (d) => alertsWhenTurnFirstSeenAt(d).map((a) => a.split('@')[0])
  assert.deepEqual(marks(120), ['soon', 'now'])
  assert.deepEqual(marks(65), ['soon', 'now'])
  assert.deepEqual(marks(30), ['now'])
  assert.deepEqual(marks(12), [])
})

test('buzzes come ~10 s and ~4 s ahead at the current speed (80-200 m, 25-50 m)', () => {
  assert.equal(soonDistance(0), 80)
  assert.equal(soonDistance(30), 83)
  assert.equal(soonDistance(45), 125)
  assert.equal(soonDistance(60), 167)
  assert.equal(soonDistance(90), 200)
  assert.equal(nowDistance(0), 25)
  assert.equal(nowDistance(20), 25)
  assert.equal(nowDistance(30), 33)
  assert.equal(nowDistance(45), 50)
  assert.equal(nowDistance(70), 50)

  // riding toward a turn at 30 km/h in town: first buzz ~83 m before it, second ~33 m
  const nav = createNavigator(makeRoute())
  const ride = line(START, CORNER, 220)
  const fired = []
  for (const p of ride) {
    const st = nav.update(p, 30)
    if (st.alert) fired.push([st.alert, Math.round(st.toNext)])
  }
  assert.equal(fired[0][0], 'soon')
  assert.ok(fired[0][1] <= 83 && fired[0][1] > 70, `soon at ${fired[0][1]}`)
  assert.equal(fired[1][0], 'now')
  assert.ok(fired[1][1] <= 33 && fired[1][1] > 20, `now at ${fired[1][1]}`)
})

test('off route without a phone: arrow points back to the road we left', () => {
  const nav = createNavigator(makeRoute())
  // riding north on the route…
  for (const lat of [21.001, 21.0015, 21.002]) nav.update([lat, 105.8], 40)
  // …then wandering east onto another road, still heading north
  let st
  for (const p of [[21.0025, 105.8015], [21.003, 105.802], [21.0035, 105.802]]) st = nav.update(p, 40)
  assert.equal(st.offRoute, true)
  const r = st.rejoin
  assert.ok(r, 'rejoin guidance')
  assert.ok(Math.abs(r.distance - 207) < 15, `distance ${r.distance}`)
  // road is due west; we're heading north, so the arrow points left (~ -90°)
  assert.ok(Math.abs(r.bearing - 270) < 10, `bearing ${r.bearing}`)
  assert.ok(Math.abs(r.relative + 90) < 10, `relative ${r.relative}`)
  assert.equal(compassName(r.bearing), 'Tây')
  // back on the road: guidance goes away
  assert.equal(nav.update([21.004, 105.8], 40).rejoin, null)
})

test('hairpin: rejoin the leg we left, not the closer-along-the-road other leg', () => {
  // up 1 km, across 300 m west, back down 1 km (a hairpin with legs 300 m apart)
  const up = line([21.0, 105.8], [21.009, 105.8], 90)
  const across = line([21.009, 105.8], [21.009, 105.7971], 30).slice(1)
  const down = line([21.009, 105.7971], [21.0, 105.7971], 90).slice(1)
  const pts = [...up, ...across, ...down]
  const pr = projectRoute(pts, cumulative(pts))
  // left the up-leg at 500 m, now 140 m west of it (160 m from the down-leg)
  const p = [21.0045, 105.79865]
  const r = rejoinPoint(pr, p, 500 - 150)
  assert.ok(Math.abs(r.point[1] - 105.8) < 0.0001, `rejoined at lon ${r.point[1]}`)
  // with no penalty the other leg is nearly as close; the penalty is what decides
  const greedy = rejoinPoint(pr, [21.0045, 105.7983], 350, 0)
  assert.ok(Math.abs(greedy.point[1] - 105.7971) < 0.0001)
})

test('text helpers', () => {
  assert.equal(formatDistance(1234), '1.2 km')
  assert.equal(formatDistance(347), '350 m')
  assert.equal(formatDistance(42), '40 m')
  assert.equal(instruction({ type: 'roundabout', modifier: 'left', exit: 2, name: '' }), 'Vòng xuyến, lối ra thứ 2')
  assert.equal(instruction({ type: 'arrive' }), 'Đến nơi')
})

test('parseCoords reads pasted Google Maps coordinates and URLs', () => {
  assert.deepEqual(parseCoords('23.2786, 105.3626'), { lat: 23.2786, lon: 105.3626 })
  assert.deepEqual(parseCoords('https://www.google.com/maps/place/X/@21.0285,105.8542,15z'), {
    lat: 21.0285,
    lon: 105.8542,
  })
  assert.equal(parseCoords('Đồng Văn'), null)
  assert.ok(cumulative([[0, 0]]).length === 1)
})

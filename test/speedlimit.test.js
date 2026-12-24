import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  legalLimit,
  edgeLimit,
  limitRuns,
  limitAt,
  createSpeedometer,
  createOverspeedMonitor,
  overspeedMargin,
} from '../shared/speedlimit.js'

test('Thông tư 38/2024 motorcycle limits', () => {
  assert.equal(legalLimit(true, true), 60)
  assert.equal(legalLimit(true, false), 50)
  assert.equal(legalLimit(false, true), 70)
  assert.equal(legalLimit(false, false), 60)
})

test('edge limits: OSM tag capped at the motorbike maximum, otherwise estimated', () => {
  // QL.4C tagged 80 (car limit) on a two-way mountain road -> 60 for motorbikes
  assert.deepEqual(edgeLimit({ speed_limit: 80, traversability: 'both', density: 2 }), [60, false])
  // QL1 dual carriageway tagged 90 -> 70
  assert.deepEqual(
    edgeLimit({ speed_limit: 90, traversability: 'forward', road_class: 'trunk', lane_count: 2, density: 6 }),
    [70, false],
  )
  // a posted 50 through a town stays 50
  assert.deepEqual(edgeLimit({ speed_limit: 50, traversability: 'forward', road_class: 'trunk', density: 9 }), [50, false])
  // untagged: town two-way 50, pass two-way 60, town dual 60
  assert.deepEqual(edgeLimit({ traversability: 'both', density: 5 }), [50, true])
  assert.deepEqual(edgeLimit({ traversability: 'both', density: 1 }), [60, true])
  assert.deepEqual(edgeLimit({ traversability: 'forward', road_class: 'primary', density: 8 }), [60, true])
  // a one-way, one-lane town street is the two-way column
  assert.deepEqual(edgeLimit({ traversability: 'forward', road_class: 'residential', lane_count: 1, density: 8 }), [50, true])
})

// points every ~111 m going north
const points = Array.from({ length: 40 }, (_, i) => [21 + i * 0.001, 105.8])

function trace(edgeForPoint) {
  const edges = []
  const matched_points = points.map((_, i) => {
    edges.push(edgeForPoint(i))
    return { edge_index: edges.length - 1 }
  })
  return { edges, matched_points }
}

test('runs follow the road and short wobbles are absorbed', () => {
  const t = trace((i) => {
    if (i < 10) return { traversability: 'both', density: 6 } // town: 50 est
    if (i === 15) return { traversability: 'both', density: 5 } // one point of "town": absorbed
    if (i >= 25 && i < 30) return { traversability: 'both', density: 1, speed_limit: 40 } // posted 40
    return { traversability: 'both', density: 1 } // open road: 60 est
  })
  const runs = limitRuns(t, points)
  assert.deepEqual(runs, [
    [0, 50, true],
    [10, 60, true],
    [25, 40, false],
    [30, 60, true],
  ])
  assert.deepEqual(limitAt(runs, 5), { limit: 50, estimated: true })
  assert.deepEqual(limitAt(runs, 27), { limit: 40, estimated: false })
  assert.deepEqual(limitAt(runs, 39), { limit: 60, estimated: true })
  assert.equal(limitAt([], 3), null)
  assert.equal(limitAt([[0, 0, 1]], 3), null)
})

test('unmatched points give an unknown limit', () => {
  const t = { edges: [{ traversability: 'both', density: 1 }], matched_points: points.map((_, i) => (i < 20 ? { edge_index: 0 } : {})) }
  const runs = limitRuns(t, points)
  assert.deepEqual(runs, [
    [0, 60, true],
    [20, 0, true],
  ])
})

test('speedometer: ~60 km/h from fixes 1 s apart, ignores GPS jumps', () => {
  const sp = createSpeedometer()
  let t = 0
  let v = 0
  for (let i = 0; i < 10; i++) {
    // 60 km/h = 16.67 m/s ≈ 0.00015 deg latitude per second
    v = sp.update([21 + i * 0.00015, 105.8], t)
    t += 1000
  }
  assert.ok(Math.abs(v - 60) < 2, `speed ${v}`)
  // a 1 km jump in one second is ignored
  const jumped = sp.update([21.02, 105.8], t)
  assert.ok(Math.abs(jumped - 60) < 2)
})

test('speedometer: a GPS gap is not averaged over, speed comes back from the next fixes', () => {
  const sp = createSpeedometer()
  let v
  for (let i = 0; i < 5; i++) v = sp.update([21 + i * 0.00015, 105.8], i * 1000)
  assert.ok(Math.abs(v - 60) < 2)
  // 6 s tunnel, came out 100 m further: unknown, not "60 km/h average"
  assert.equal(sp.update([21.0015, 105.8], 10000), 0)
  // next fix 1 s later at 30 km/h: measured straight away
  v = sp.update([21.0015 + 0.000075, 105.8], 11000)
  assert.ok(Math.abs(v - 30) < 2, `speed ${v}`)
  sp.reset()
  assert.equal(sp.update([21, 105.8], 20000), 0)
})

test('overspeed margin: 6% of the limit, 3-5 km/h', () => {
  assert.deepEqual([30, 40, 50, 60, 70, 80, 90].map(overspeedMargin), [3, 3, 3, 4, 4, 5, 5])
  // in a 50 zone, 53 is fine but three readings of 54 buzz
  const m = createOverspeedMonitor()
  assert.deepEqual([53, 53, 53].map((v, i) => m.check(v, 50, i * 1000)), [false, false, false])
  assert.deepEqual([54, 54, 54].map((v, i) => m.check(v, 50, 5000 + i * 1000)), [false, false, true])
})

test('overspeed: one buzz per episode after 3 fixes over limit + margin', () => {
  const m = createOverspeedMonitor()
  const buzz = []
  const speeds = [58, 66, 67, 68, 69, 70, 55, 66, 66, 66]
  speeds.forEach((s, i) => buzz.push(m.check(s, 60, i * 20000)))
  // fires on the 3rd reading above 65, not again until slowing below 60, then again
  assert.deepEqual(buzz, [false, false, false, true, false, false, false, false, false, true])
  assert.equal(m.check(90, null, 999999), false)
})

test('a car: Thông tư 38 car limits outside towns, OSM tags as they are, cao tốc 90 unsigned', () => {
  assert.equal(legalLimit(true, true, true), 60)
  assert.equal(legalLimit(true, false, true), 50)
  assert.equal(legalLimit(false, true, true), 90)
  assert.equal(legalLimit(false, false, true), 80)
  assert.deepEqual(edgeLimit({ speed_limit: 80, traversability: 'both', density: 2 }, true), [80, false])
  assert.deepEqual(edgeLimit({ traversability: 'forward', road_class: 'motorway', lane_count: 2, density: 1 }, true), [90, true])
  assert.deepEqual(edgeLimit({ speed_limit: 120, traversability: 'forward', road_class: 'motorway', lane_count: 3 }, true), [120, false])
  assert.deepEqual(edgeLimit({ traversability: 'both', density: 9 }, true), [50, true])
})

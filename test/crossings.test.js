import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findCrossings, roadAhead } from '../shared/crossings.js'
import { distance } from '../shared/geo.js'

const O = [11.94, 108.44]
const at = (x, y) => [O[0] + y / 111195, O[1] + x / (111195 * Math.cos((O[0] * Math.PI) / 180))]

// the route: due north for 2 km
const section = [at(0, 0), at(0, 1000), at(0, 2000)]

test('named roads crossing the route ahead, in order, with the road around the crossing', () => {
  const roads = [
    { text: 'Trần Phú', step: 2, points: [at(-500, 1500), at(500, 1500)] },
    { text: 'Quốc lộ 20', step: 4, points: [at(-300, 300), at(300, 360)] },
    { text: 'Xa lắm', step: 1, points: [at(5000, 0), at(6000, 0)] },
  ]
  const c = findCrossings(section, 10000, roads)
  assert.deepEqual(c.map((x) => x.text), ['Quốc lộ 20', 'Trần Phú'])
  assert.ok(Math.abs(c[0].along - 10330) < 1)
  assert.ok(Math.abs(c[1].along - 11500) < 1)
  assert.equal(c[1].step, 2)
  // the crossing road kept around the crossing point, both sides
  assert.ok(distance(c[1].at, at(0, 1500)) < 1)
  assert.ok(distance(c[1].road[0], at(-500, 1500)) < 1)
  assert.ok(distance(c[1].road[c[1].road.length - 1], at(500, 1500)) < 1)
})

test('roads along the route, a name crossing twice in a row, and far roads are left out', () => {
  const roads = [
    // runs with the route (shallow angle): the route's own road
    { text: 'Dọc tuyến', step: 2, points: [at(-20, 0), at(20, 1800)] },
    // a dual carriageway: two halves 40 m apart
    { text: 'Đại lộ', step: 3, points: [at(-300, 800), at(300, 800)] },
    { text: 'Đại lộ', step: 3, points: [at(300, 840), at(-300, 840)] },
  ]
  assert.deepEqual(findCrossings(section, 0, roads).map((x) => x.text), ['Đại lộ'])
})

test('the side of a crossing road the route turns onto is busy', () => {
  // the route turns right (east) onto Rẽ at y = 1000
  const turn = [at(0, 0), at(0, 1000), at(800, 1000)]
  const c = findCrossings(turn, 0, [{ text: 'Rẽ', step: 2, points: [at(-500, 1000 - 0.5), at(900, 1000 - 0.5)] }])
  assert.equal(c.length, 1)
  // the road runs west to east: forward (east) is where the route goes on
  assert.deepEqual(c[0].busy, [true, false])
  // a plain crossing: neither side
  assert.deepEqual(findCrossings(section, 0, [{ text: 'Ngang', step: 2, points: [at(-300, 500), at(300, 500)] }])[0].busy, [false, false])
})

test('a long crossing road is cut to 700 m each side of the crossing', () => {
  const c = findCrossings(section, 0, [{ text: 'Dài', step: 4, points: [at(-3000, 1000), at(3000, 1000)] }])
  assert.equal(c.length, 1)
  assert.ok(Math.abs(distance(c[0].road[0], c[0].at) - 700) < 1)
  assert.ok(Math.abs(distance(c[0].road[c[0].road.length - 1], c[0].at) - 700) < 1)
})

test('free ride: the named road being ridden, from the rider onwards, in their direction', () => {
  const roads = [
    { text: 'Trần Phú', step: 2, points: [at(0, -500), at(0, 500)] },
    { text: 'Ngang', step: 3, points: [at(-300, 200), at(300, 200)] },
  ]
  // riding north on Trần Phú, 10 m east of its line
  const north = roadAhead(roads, at(10, 0), 0)
  assert.equal(north.text, 'Trần Phú')
  assert.ok(distance(north.section[north.section.length - 1], at(0, 500)) < 1)
  assert.deepEqual(findCrossings(north.section, 0, roads).map((c) => [c.text, Math.round(c.along)]), [['Ngang', 200]])
  // riding south: the other way along the same road, and nothing crossed ahead
  const south = roadAhead(roads, at(10, 0), 180)
  assert.ok(distance(south.section[south.section.length - 1], at(0, -500)) < 1)
  assert.deepEqual(findCrossings(south.section, 0, roads), [])
  // heading across it, or far from any road: not on a known road
  assert.equal(roadAhead(roads, at(10, 0), 90), null)
  assert.equal(roadAhead(roads, at(200, -300), 0), null)
})

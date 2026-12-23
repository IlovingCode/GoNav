import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cutAtBends, labelLines, labelOf, parseRef, shortName, splitLong, stitch } from '../scripts/road-names.mjs'
import { distance } from '../shared/geo.js'

// meters east / north of a point in Đà Lạt -> [lat, lon]
const O = [11.94, 108.44]
const at = (x, y) => [O[0] + y / 111195, O[1] + x / (111195 * Math.cos((O[0] * Math.PI) / 180))]
const len = (pts) => pts.slice(1).reduce((s, p, i) => s + distance(pts[i], p), 0)

test('"Đường" and "Phố" are dropped from names, other kinds of road kept', () => {
  assert.equal(shortName('Đường Lê Lợi'), 'Lê Lợi')
  assert.equal(shortName('đường 3 Tháng 2'), '3 Tháng 2')
  assert.equal(shortName('Phố Hàng Bạc'), 'Hàng Bạc')
  for (const n of ['Quốc lộ 20', 'Đèo Prenn', 'Cầu Rồng', 'Hẻm 12', 'Đại lộ Thăng Long', 'Đường']) assert.equal(shortName(n), n)
  assert.equal(labelOf({ name: 'Đường Nguyễn Văn Linh', ref: 'QL.5', cls: 'm' }).text, 'Nguyễn Văn Linh · QL5')
})

test('route numbers: prefix, short form, the first of several', () => {
  assert.deepEqual(parseRef('QL.20'), { prefix: 'QL', short: 'QL20', number: '20' })
  assert.equal(parseRef('CT.01;CT.37;QL.1').short, 'CT01')
  assert.equal(parseRef('ĐT.725').prefix, 'ĐT')
  assert.equal(parseRef(''), null)
})

test('labels: steps by route number before class, number added to a street name', () => {
  assert.deepEqual(labelOf({ name: 'Quốc lộ 20', ref: 'QL.20', cls: 'p' }), { text: 'Quốc lộ 20', step: 4 })
  assert.deepEqual(labelOf({ name: 'Nguyễn Văn Linh', ref: 'QL.5', cls: 'm' }), { text: 'Nguyễn Văn Linh · QL5', step: 4 })
  // a route number without a name: no label
  assert.equal(labelOf({ ref: 'CT.01', cls: 'm' }), null)
  assert.equal(labelOf({ name: 'Đường 3 Tháng 2', ref: 'ĐT.725', cls: 's' }).step, 3)
  assert.equal(labelOf({ name: 'Hẻm 12', cls: 'u' }).step, 1)
  assert.equal(labelOf({ cls: 'u' }), null)
})

test('pieces meeting end to end join, in either direction; a fork stays apart', () => {
  const a = [at(0, 0), at(100, 0)]
  const b = [at(200, 0), at(100, 0)] // drawn backwards
  const c = [at(200, 0), at(300, 0)]
  const chains = stitch([a, b, c])
  assert.equal(chains.length, 1)
  assert.equal(chains[0].length, 4)
  // three pieces meeting at one point: a fork, not one road
  const fork = stitch([a, [at(100, 0), at(200, 0)], [at(100, 0), at(100, 100)]])
  assert.equal(fork.length, 3)
})

test('chains are cut at corners and hairpins, not on gentle curves', () => {
  // an L corner
  assert.equal(cutAtBends([at(0, 0), at(200, 0), at(200, 200)]).length, 2)
  // a gentle arc: 10° per 50 m
  const arc = []
  for (let k = 0; k <= 10; k++) {
    const a = (k * 10 * Math.PI) / 180
    arc.push(at(Math.sin(a) * 300, 300 - Math.cos(a) * 300))
  }
  assert.equal(cutAtBends(arc).length, 1)
  // a hairpin of small steps: 15° every 10 m
  const pin = [at(0, -100)]
  let x = 0, y = 0, h = 90
  pin.push(at(x, y))
  for (let k = 0; k < 12; k++) {
    h -= 15
    x += Math.cos((h * Math.PI) / 180) * 10
    y += Math.sin((h * Math.PI) / 180) * 10
    pin.push(at(x, y))
  }
  assert.ok(cutAtBends(pin).length > 1)
})

test('long stretches become ~1 km parts, short bits get no label', () => {
  const parts = splitLong([at(0, 0), at(3100, 0)])
  assert.equal(parts.length, 3)
  for (const p of parts) assert.ok(Math.abs(len(p) - 3100 / 3) < 1)
  const lines = labelLines([
    { name: 'Trần Phú', cls: 's', points: [at(0, 0), at(500, 0)] },
    { name: 'Trần Phú', cls: 's', points: [at(500, 0), at(900, 0)] },
    { name: 'Hẻm 3', cls: 'u', points: [at(0, 50), at(40, 50)] },
  ])
  assert.deepEqual(lines.map((l) => [l.text, l.step, l.points.length]), [['Trần Phú', 2, 2]])
})

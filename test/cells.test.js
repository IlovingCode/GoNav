import { test } from 'node:test'
import assert from 'node:assert/strict'
import { CELL_M, cellsAlong, tilesForCell, buildCell, decodeCell, projector } from '../shared/cells.js'
import { projectRoute, cumulative } from '../shared/geo.js'
import { encodeCoords } from '../shared/route.js'
import { tileOf } from '../shared/mvt.js'

const origin = [11.5, 107.0]
const route = [origin, [11.5, 107.05]] // ~5.4 km east
const pr = projectRoute(route, cumulative(route))

test('cells along a route are in route order, 600 m squares in the watch frame', () => {
  const list = cellsAlong(pr.xs, pr.ys, pr.cum)
  for (let i = 1; i < list.length; i++) assert.ok(list[i].from >= list[i - 1].from)
  // ~5.4 km long, 800 m wide corridor around y = 0: 10 cells along, 2-3 rows
  const rows = new Set(list.map((c) => c.key.split('/')[1]))
  assert.ok(rows.size >= 2 && rows.size <= 3, [...rows].join(','))
  assert.ok(list.length >= 18 && list.length <= 33, `${list.length}`)
})

test('the projection matches the watch route frame', () => {
  const { toXY, toLatLon } = projector(origin)
  const [x, y] = toXY(route[1])
  assert.ok(Math.abs(x - pr.xs[1]) < 1e-6 && Math.abs(y - pr.ys[1]) < 1e-6)
  const back = toLatLon(x, y)
  assert.ok(Math.abs(back[0] - 11.5) < 1e-9 && Math.abs(back[1] - 107.05) < 1e-9)
})

test('a cell lists the z14 tiles under it', () => {
  const keys = tilesForCell(origin, '0/0', 14)
  assert.ok(keys.includes(tileOf(11.5 + 0.001, 107.001, 14).join('/')))
  assert.ok(keys.length >= 1 && keys.length <= 4)
})

test('a road through a cell is clipped to it and decodes to route meters', () => {
  const { toLatLon } = projector(origin)
  // a primary road along y = 300 m, from x = -500 to 1100 m: crosses cell 0/0 fully
  const road = [toLatLon(-500, 300), toLatLon(1100, 300)]
  const lake = [toLatLon(100, 100), toLatLon(400, 100), toLatLon(400, 250), toLatLon(100, 250), toLatLon(100, 100)]
  const tile = { l: [], a: [encodeCoords(lake)], r: [['p', encodeCoords(road)], ['u', encodeCoords(road)]] }
  const cell = buildCell(origin, '0/0', [tile, null])
  const d = decodeCell('0/0', cell)
  assert.equal(d.roads.p.length, 1)
  assert.equal(d.roads.u.length, 1)
  // whole segment kept (it touches the cell); y stays at 300 m
  assert.ok(d.roads.p[0].ys.every((y) => Math.abs(y - 300) <= 1))
  assert.equal(d.areas.length, 1)
  const xs = d.areas[0].xs
  assert.ok(Math.min(...xs) >= 99 && Math.max(...xs) <= 401)
  // and a cell away from everything is empty
  const far = buildCell(origin, '5/5', [tile])
  assert.equal(Object.keys(far.r).length + far.a.length, 0)
  // batched: one strip per road class, both roads in it
  assert.deepEqual(Object.keys(cell.r).sort(), ['p', 'u'])
  assert.ok(CELL_M === 600)
})

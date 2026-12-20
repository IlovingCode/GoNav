import { test } from 'node:test'
import assert from 'node:assert/strict'
import { tilesAlong, tilesWanted, bufferAhead } from '../shared/tiles.js'
import { tileOf } from '../shared/mvt.js'

// ~33 km due east along 11.5 N (QL20 latitudes); z14 tiles are ~2.4 km wide here
const route = [
  [11.5, 107.0],
  [11.5, 107.3],
]

test('tiles along a route come in route order and cover its whole length', () => {
  const list = tilesAlong(route)
  assert.ok(list.length >= 14, `${list.length} tiles`)
  for (let i = 1; i < list.length; i++) assert.ok(list[i].from >= list[i - 1].from)
  const [x0, y0] = tileOf(11.5, 107.0, 14)
  const [x1] = tileOf(11.5, 107.3, 14)
  assert.equal(list[0].from, 0)
  assert.ok(list.some((t) => t.key === `${x0}/${y0}`))
  assert.ok(list.some((t) => t.key.startsWith(`${x1}/`)))
  assert.ok(list[list.length - 1].to > 32000)
})

test('a corridor 400 m wide picks up the tile row above or below when close', () => {
  // a route hugging a tile row edge touches both rows
  const [x, y] = tileOf(11.5, 107.0, 14)
  const n = 2 ** 14
  const edgeLat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * y) / n))) * 180) / Math.PI - 0.001
  const rows = new Set(tilesAlong([[edgeLat, 107.0], [edgeLat, 107.05]]).map((t) => t.key.split('/')[1]))
  assert.ok(rows.size >= 2, [...rows].join(','))
  assert.ok(x > 0)
})

test('the watch wants everything ahead, nearest first, and a little behind', () => {
  const list = tilesAlong([[11.5, 107.0], [11.5, 108.0]]) // ~109 km
  const at = 20000
  const wanted = tilesWanted(list, at)
  assert.ok(wanted.every((t) => t.to >= at - 2000))
  assert.ok(!list.some((t) => t.to < at - 2000 && wanted.includes(t)))
  assert.equal(wanted[wanted.length - 1], list[list.length - 1])
  for (let i = 1; i < wanted.length; i++) assert.ok(wanted[i].from >= wanted[i - 1].from)
})

test('buffer ahead stops at the first missing tile', () => {
  const list = tilesAlong(route)
  const all = new Set(list.map((t) => t.key))
  assert.ok(bufferAhead(list, 0, (k) => all.has(k)) > 32000)
  const gap = list.find((t) => t.from > 10000)
  const has = (k) => k !== gap.key
  const b = bufferAhead(list, 0, has)
  assert.ok(b >= 9000 && b <= gap.from + 1, `${b}`)
})

// Map tiles (water + roads) built by scripts/build-tiles.mjs, on the standard z/x/y
// grid. The phone prefetches every tile along the route; the watch asks for them a
// few at a time, in route order, until it holds its byte budget (TILE_MAX_KB).

import { tileOf } from './mvt.js'
import { cumulative } from './geo.js'

export const TILE_Z = 14
// tiles within this distance of the route are part of the trip
export const TILE_RADIUS_M = 400
// tiles the rider left less than this far behind stay (a U-turn, a missed exit)
export const BUFFER_BEHIND_M = 2000

const SAMPLE_M = 100

// Tiles the route passes near, in route order: [{ key: 'x/y', from, to }], where
// from/to are the first and last distance along the route (m) that touch the tile.
export function tilesAlong(coords, radius = TILE_RADIUS_M) {
  const cum = cumulative(coords)
  const seen = new Map()
  const touch = (lat, lon, at) => {
    const [x, y] = tileOf(lat, lon, TILE_Z)
    const key = `${x}/${y}`
    const t = seen.get(key)
    if (t) t.to = Math.max(t.to, at)
    else seen.set(key, { key, from: at, to: at })
  }
  const dLat = radius / 111320
  for (let i = 1; i < coords.length; i++) {
    const [aLat, aLon] = coords[i - 1]
    const [bLat, bLon] = coords[i]
    const len = cum[i] - cum[i - 1]
    const n = Math.max(1, Math.ceil(len / SAMPLE_M))
    const dLon = radius / (111320 * Math.cos((aLat * Math.PI) / 180))
    for (let k = 0; k <= n; k++) {
      const t = k / n
      const lat = aLat + (bLat - aLat) * t
      const lon = aLon + (bLon - aLon) * t
      const at = cum[i - 1] + len * t
      touch(lat, lon, at)
      touch(lat + dLat, lon, at)
      touch(lat - dLat, lon, at)
      touch(lat, lon + dLon, at)
      touch(lat, lon - dLon, at)
    }
  }
  return [...seen.values()].sort((a, b) => a.from - b.from)
}

// The tiles still useful with the rider `along` m into the route, nearest first:
// those just behind and everything ahead. The watch fills them in this order until
// its budget is spent, and drops the rest.
export function tilesWanted(list, along, behind = BUFFER_BEHIND_M) {
  return list.filter((t) => t.to >= along - behind)
}

// How many meters ahead of `along` the loaded tiles cover without a gap
export function bufferAhead(list, along, has) {
  for (const t of list) {
    if (t.to < along) continue
    if (!has(t.key)) return Math.max(0, t.from - along)
  }
  // everything to the end of the route is loaded
  return list.length ? Math.max(0, list[list.length - 1].to - along) : 0
}

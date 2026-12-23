// Water and roads in our map tiles (scripts/build-tiles.mjs), in the same compact form
// as the route (see shared/route.js):
//
// {
//   l: [type, c][]   water lines: type 'r' river, 'c' canal, 's' stream / creek (rạch)
//   a: c[]           water areas: lakes, reservoirs, wide rivers, as closed rings
//   r: [class, c][]  roads: class from ROADS
//   n: [text, step, c][]  street-name lines (scripts/road-names.mjs), step = farthest
//                     zoom step (1-4) the name shows at
// }
// c = delta-encoded [lat, lon] * 1e5

import { decodeCoords } from './route.js'

// OSM waterway -> line type
export const WATERWAYS = { river: 'r', canal: 'c', stream: 's' }

// OSM highway -> road class, major to minor; service roads, footways and paths are left out
export const ROADS = {
  motorway: 'm', motorway_link: 'm', trunk: 'm', trunk_link: 'm',
  primary: 'p', primary_link: 'p',
  secondary: 's', secondary_link: 's',
  tertiary: 't', tertiary_link: 't',
  unclassified: 'u', residential: 'u', living_street: 'u',
  // dirt roads matter on mountain trips (Lâm Đồng's gardens, passes, waterfalls)
  track: 'k',
}

// one tile -> { lines: [{ type, points }], areas: [points], roads: [{ cls, points }],
// names: [{ text, step, points }] }, [lat, lon] points
export function decodeTileData(t) {
  if (!t) return { lines: [], areas: [], roads: [], names: [] }
  return {
    lines: (t.l || []).map(([type, c]) => ({ type, points: decodeCoords(c) })),
    areas: (t.a || []).map((c) => decodeCoords(c)),
    roads: (t.r || []).map(([cls, c]) => ({ cls, points: decodeCoords(c) })),
    names: (t.n || []).map(([text, step, c]) => ({ text, step, points: decodeCoords(c) })),
  }
}

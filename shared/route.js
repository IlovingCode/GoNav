// Compact route format sent over BLE from the side service to the watch.
//
// {
//   id:   string            identifies destination + route request
//   dest: string            destination name
//   dist: number            total meters
//   dur:  number            total seconds
//   c:    number[]          delta-encoded [lat, lon] * 1e5 integers
//   s:    [idx, type, modifier, exit, name, text?][]   maneuvers, idx = point index in c;
//         text = ready-made instruction (Google routes)
//   v:    [idx, limit, estimated][]   speed limit runs from point idx on (limit 0 = unknown),
//         see shared/speedlimit.js
//   water: { l, a }         rivers and lakes near the route, added by the watch after a
//                           separate request, see shared/water.js
// }

const SCALE = 1e5

export function encodeCoords(points) {
  const out = []
  let pLat = 0
  let pLon = 0
  for (const [lat, lon] of points) {
    const iLat = Math.round(lat * SCALE)
    const iLon = Math.round(lon * SCALE)
    out.push(iLat - pLat, iLon - pLon)
    pLat = iLat
    pLon = iLon
  }
  return out
}

export function decodeCoords(flat) {
  const out = []
  let lat = 0
  let lon = 0
  for (let i = 0; i + 1 < flat.length; i += 2) {
    lat += flat[i]
    lon += flat[i + 1]
    out.push([lat / SCALE, lon / SCALE])
  }
  return out
}

export function decodeSteps(s) {
  return s.map(([idx, type, modifier, exit, name, text]) => ({ idx, type, modifier, exit, name, text }))
}

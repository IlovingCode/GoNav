import { distance, simplify } from '../shared/geo.js'
import { encodeCoords } from '../shared/route.js'
import { limitRuns } from '../shared/speedlimit.js'

// Valhalla (FOSSGIS public server, no key). Its motor_scooter profile keeps
// motorbikes off cao tốc, `auto` is for cars; the public OSRM server can't exclude
// motorways at all.
// the public server; a server of one's own can stand in for it (app-side/index.js)
export const VALHALLA_BASE = 'https://valhalla1.openstreetmap.de'

// "https://my.host:8002/route/" -> "https://my.host:8002"; empty -> the public server
export function valhallaBase(server) {
  const s = String(server || '').trim().replace(/\/+$/, '').replace(/\/(route|trace_attributes)$/, '')
  if (!s) return VALHALLA_BASE
  return /^https?:\/\//.test(s) ? s : `http://${s}`
}

// POST to `path` on the rider's server; when that can't be reached, the public one
async function valhalla(fetch, server, path, body) {
  const base = valhallaBase(server)
  const post = (b) =>
    fetch({
      url: `${b}/${path}`,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'User-Agent': USER_AGENT },
      body,
    })
  if (base === VALHALLA_BASE) return post(base)
  try {
    return await post(base)
  } catch (e) {
    return post(VALHALLA_BASE)
  }
}
const USER_AGENT = 'GoNav/0.1 (personal Zepp OS mini app)'
const MAX_POINTS = 3000

function parseBody(res) {
  return typeof res.body === 'string' ? JSON.parse(res.body) : res.body
}

// Encoded polyline, 6 decimals for Valhalla
export function decodePolyline(str, factor) {
  const out = []
  let index = 0
  let lat = 0
  let lon = 0
  while (index < str.length) {
    for (const which of [0, 1]) {
      let result = 0
      let shift = 0
      let b
      do {
        b = str.charCodeAt(index++) - 63
        result |= (b & 0x1f) << shift
        shift += 5
      } while (b >= 0x20)
      const delta = result & 1 ? ~(result >> 1) : result >> 1
      if (which === 0) lat += delta
      else lon += delta
    }
    out.push([lat / factor, lon / factor])
  }
  return out
}

export const decodePolyline6 = (str) => decodePolyline(str, 1e6)

function turnModifier(before, after) {
  const d = (((after - before) % 360) + 360) % 360
  if (d < 20 || d > 340) return 'straight'
  if (d < 60) return 'slight right'
  if (d < 120) return 'right'
  if (d < 170) return 'sharp right'
  if (d < 190) return 'uturn'
  if (d < 240) return 'sharp left'
  if (d < 300) return 'left'
  return 'slight left'
}

// Valhalla maneuver type -> [type, modifier] in the OSRM-style vocabulary the watch uses
const TYPES = {
  1: ['depart', ''],
  2: ['depart', ''],
  3: ['depart', ''],
  4: ['arrive', ''],
  5: ['arrive', 'right'],
  6: ['arrive', 'left'],
  7: ['new name', 'straight'],
  8: ['continue', 'straight'],
  9: ['turn', 'slight right'],
  10: ['turn', 'right'],
  11: ['turn', 'sharp right'],
  12: ['turn', 'uturn'],
  13: ['turn', 'uturn'],
  14: ['turn', 'sharp left'],
  15: ['turn', 'left'],
  16: ['turn', 'slight left'],
  17: ['on ramp', 'straight'],
  18: ['on ramp', 'right'],
  19: ['on ramp', 'left'],
  20: ['off ramp', 'slight right'],
  21: ['off ramp', 'slight left'],
  22: ['fork', 'straight'],
  23: ['fork', 'slight right'],
  24: ['fork', 'slight left'],
  25: ['merge', 'straight'],
  26: ['roundabout', ''],
  27: ['exit roundabout', 'straight'],
  28: ['ferry', 'straight'],
  29: ['continue', 'straight'],
  37: ['merge', 'slight right'],
  38: ['merge', 'slight left'],
}

// One segment per maneuver: the shape from this maneuver to the next one.
// stopNames: names of the intermediate stops, one per leg boundary.
export function valhallaSegments(trip, stopNames = []) {
  const segments = []
  trip.legs.forEach((leg, legIdx) => {
    const shape = decodePolyline6(leg.shape)
    const ms = leg.maneuvers
    const lastLeg = legIdx === trip.legs.length - 1
    for (let i = 0; i < ms.length; i++) {
      const m = ms[i]
      // folded into the previous step: the roundabout exit (the entry arrow already
      // shows it) and the "depart" that restarts each leg after a stop
      if ((m.type === 27 || (legIdx > 0 && m.type >= 1 && m.type <= 3)) && segments.length) {
        const prev = segments[segments.length - 1]
        prev.points.push(...shape.slice(m.begin_shape_index + 1, m.end_shape_index + 1))
        continue
      }
      let [type, modifier] = TYPES[m.type] || ['continue', 'straight']
      let exit = 0
      let name = (m.street_names && m.street_names[0]) || ''
      if (!lastLeg && type === 'arrive') {
        type = 'waypoint'
        modifier = 'straight'
        name = stopNames[legIdx] || ''
      }
      if (m.type === 26) {
        exit = m.roundabout_exit_count || 0
        const out = ms[i + 1] && ms[i + 1].type === 27 ? ms[i + 1] : null
        modifier = out ? turnModifier(m.bearing_before, out.bearing_after) : 'straight'
      }
      segments.push({
        points: shape.slice(m.begin_shape_index, Math.max(m.end_shape_index, m.begin_shape_index) + 1),
        step: [type, modifier, exit, name],
      })
    }
  })
  return segments
}

// Each segment is simplified on its own so every maneuver point survives and
// can be referenced by index.
export function buildRoute(segments, tolerance) {
  const points = []
  const steps = []
  for (const { points: seg, step } of segments) {
    const simple = simplify(seg, tolerance)
    const start = points.length ? points.length - 1 : 0
    steps.push([start, ...step])
    points.push(...(points.length ? simple.slice(1) : simple))
  }
  return { points, steps }
}

// The public Valhalla server refuses paths over 200 km. Long trips are routed
// in chunks: as many stops as fit in ~CHUNK_M, or, when the next stop alone is
// too far, a point ~CHUNK_M along OSRM's corridor (OSRM has no length limit but
// no motorbike profile). The watch asks for the next chunk as it gets close.
const CHUNK_M = 140000
const DETOUR = 1.3 // road distance vs straight line, for chunk planning
const OSRM = 'https://router.project-osrm.org/route/v1/driving/'

async function corridorWaypoint(fetch, from, dest) {
  const url = `${OSRM}${from[1]},${from[0]};${dest.lon},${dest.lat}?overview=full&geometries=geojson`
  const data = parseBody(await fetch({ url, method: 'GET', headers: { 'User-Agent': USER_AGENT } }))
  if (!data || data.code !== 'Ok') throw new Error('Không tìm được đường')
  const r = data.routes[0]
  const line = r.geometry.coordinates.map(([lon, lat]) => [lat, lon])
  let along = 0
  for (let i = 1; i < line.length; i++) {
    along += distance(line[i - 1], line[i])
    if (along >= CHUNK_M) return { lat: line[i][0], lon: line[i][1] }
  }
  return null
}

function straightLength(from, stops) {
  let d = 0
  let prev = from
  for (const s of stops) {
    d += distance(prev, [s.lat, s.lon])
    prev = [s.lat, s.lon]
  }
  return d
}

// point index of each stop on the built route, searching forward in order
function stopIndices(points, stops) {
  const out = []
  let from = 0
  for (const s of stops) {
    let best = from
    let bestD = Infinity
    for (let i = from; i < points.length; i++) {
      const d = distance(points[i], [s.lat, s.lon])
      if (d < bestD) {
        bestD = d
        best = i
      }
    }
    out.push(best)
    from = best
  }
  return out
}

// stops: [{lat, lon, name, via?}] still ahead, destination last.
// offset: how many stops of the full trip were already passed (echoed back as w0).
// server: the Valhalla server picked in the settings (valhallaBase), or none
// car: route a car (avoidMotorway then keeps it off cao tốc where it can), not a motorbike
export async function fetchRoute(fetch, from, stops, avoidMotorway, offset = 0, server, car = false) {
  let take = stops.length
  while (take > 1 && straightLength(from, stops.slice(0, take)) * DETOUR > CHUNK_M) take--

  for (; take >= 1; take--) {
    const chunk = stops.slice(0, take)
    try {
      const route = await valhallaRoute(fetch, from, chunk, avoidMotorway, server, car)
      return finishRoute(route, from, stops, chunk, offset)
    } catch (e) {
      if (!e.tooFar) throw e
    }
  }

  // even the next stop is too far: drive toward it along OSRM's corridor
  const point = await corridorWaypoint(fetch, from, stops[0])
  if (!point) throw new Error('Không tìm được đường')
  const route = await valhallaRoute(fetch, from, [{ ...point, via: true }], avoidMotorway, server, car)
  return finishRoute(route, from, stops, [], offset, point)
}

function finishRoute(route, from, stops, chunk, offset, corridorEnd) {
  const partial = chunk.length < stops.length
  const end = corridorEnd || chunk[chunk.length - 1]
  const result = { ...route, w0: offset, w: stopIndices(route.points, chunk) }
  delete result.points
  if (partial) {
    // the chunk ends at a stop or mid-road, not at the destination
    const last = result.s[result.s.length - 1]
    const stop = corridorEnd ? null : end
    last[1] = stop && !stop.via ? 'waypoint' : 'continue'
    last[2] = 'straight'
    last[4] = stop && !stop.via ? stop.name || '' : ''
    const rest = straightLength([end.lat, end.lon], stops.slice(chunk.length)) * DETOUR
    result.partial = true
    result.rest = Math.round(rest)
    result.restDur = Math.round((rest * route.dur) / Math.max(1, route.dist))
  }
  return result
}

async function valhallaRoute(fetch, from, stops, avoidMotorway, server, car) {
  const costing = car ? 'auto' : avoidMotorway ? 'motor_scooter' : 'motorcycle'
  const last = stops.length - 1
  const query = {
    locations: [
      { lat: from[0], lon: from[1] },
      // drag points shape the route without splitting it; real stops get their own leg
      ...stops.map((s, i) => ({
        lat: s.lat,
        lon: s.lon,
        type: i === last ? 'break' : s.via ? 'through' : 'break_through',
      })),
    ],
    costing,
    // default scooter top speed is 45 km/h; 70 gives realistic ETAs on quốc lộ
    // a car avoiding cao tốc: use_highways 0 takes them only where there's no other way
    costing_options: { motor_scooter: { top_speed: 70 }, auto: { use_highways: car && avoidMotorway ? 0 : 1 } },
    directions_options: { units: 'kilometers', language: 'vi-VN' },
  }
  // POST, not ?json=: the Zepp app on iPhone encodes the URL again and Valhalla then
  // "Failed to parse json request"
  const res = await valhalla(fetch, server, 'route', JSON.stringify(query))
  const data = parseBody(res)
  if (!data || !data.trip) {
    const msg = data && data.error_code === 442 ? 'Không tìm được đường' : 'Lỗi tính đường'
    const err = new Error(data && data.error ? `${msg} (${data.error})` : msg)
    // 154: "Path distance exceeds the max distance limit"
    err.tooFar = !!data && (data.error_code === 154 || /max distance/i.test(data.error || ''))
    throw err
  }

  const legStops = stops.filter((s, i) => i < last && !s.via).map((s) => s.name || '')
  const segments = valhallaSegments(data.trip, legStops)
  let tolerance = 6
  let built = buildRoute(segments, tolerance)
  while (built.points.length > MAX_POINTS) {
    tolerance *= 2
    built = buildRoute(segments, tolerance)
  }
  return {
    dist: Math.round(data.trip.summary.length * 1000),
    dur: Math.round(data.trip.summary.time),
    c: encodeCoords(built.points),
    s: built.steps,
    points: built.points,
  }
}

// --- Speed limits along a route ---
// Valhalla map-matches the route points and reports per edge: OSM speed_limit
// (often missing in VN), road density, one-way and lanes; shared/speedlimit.js
// turns that into limits. Done in pieces to stay under the public server's limits.
const TRACE_PIECE_M = 120000

export async function fetchSpeedLimits(fetch, points, server, car = false) {
  const runs = []
  let start = 0
  while (start < points.length - 1) {
    let end = start
    let len = 0
    while (end < points.length - 1 && len < TRACE_PIECE_M) {
      len += distance(points[end], points[end + 1])
      end++
    }
    const piece = points.slice(start, end + 1)
    const res = await valhalla(
      fetch,
      server,
      'trace_attributes',
      JSON.stringify({
        shape: piece.map(([lat, lon]) => ({ lat, lon })),
        shape_match: 'map_snap',
        costing: car ? 'auto' : 'motor_scooter',
        filters: {
          attributes: [
            'edge.speed_limit',
            'edge.density',
            'edge.road_class',
            'edge.traversability',
            'edge.lane_count',
            'matched.edge_index',
          ],
          action: 'include',
        },
      }),
    )
    const data = parseBody(res)
    const pieceRuns = data && data.edges ? limitRuns(data, piece, car) : [[0, 0, 1]]
    for (const [idx, limit, est] of pieceRuns) {
      const prev = runs[runs.length - 1]
      if (prev && prev[1] === limit && prev[2] === est) continue
      runs.push([start + idx, limit, est])
    }
    start = end
  }
  return runs
}

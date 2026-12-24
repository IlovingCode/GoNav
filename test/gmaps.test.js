import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseDirectionsUrl, isGoogleMapsUrl, isFullMapsUrl, extractUrl, decodeGeocodeToken } from '../shared/gmaps.js'
import { fetchRoute } from '../app-side/routing.js'
import { createNavigator } from '../shared/nav.js'
import { instruction } from '../shared/text.js'

// Hand-built in the /maps/dir/ format (desktop browser links).
const PLAIN =
  'https://www.google.com/maps/dir/H%E1%BB%93+Ho%C3%A0n+Ki%E1%BA%BFm,+H%C3%A0+N%E1%BB%99i/Tam+C%E1%BB%91c,+Ninh+B%C3%ACnh/@20.6,105.9,10z/' +
  'data=!3m1!4b1!4m14!4m13!1m5!1m1!1s0x3135ab9:0x1!2m2!1d105.8522!2d21.0288!1m5!1m1!1s0x3136:0x2!2m2!1d105.9306!2d20.2167!3e0?entry=ttu'

const WITH_STOP_AND_DRAG =
  'https://www.google.com/maps/dir/21.0285,105.8542/Ph%E1%BB%A7+L%C3%BD/Tam+C%E1%BB%91c/@20.6,105.9,10z/' +
  'data=!4m21!4m20!1m0!1m10!1m1!1s0x3135:0x3!2m2!1d105.9122!2d20.5411!3m4!1m2!1d105.95!2d20.40!3s0x0:0x0!1m5!1m1!1s0x3136:0x2!2m2!1d105.9306!2d20.2167!3e0'

// Link shared from Google Maps on iPhone (maps.app.goo.gl/… → 302 →), with the start
// moved to Nhà thờ Đức Bà (re-encoded in Google's geocode format) for privacy
const IPHONE_SHARED =
  'https://maps.google.com/?geocode=FTlxpAAdBiBcBg%3D%3D;FZrMpAAds4JbBilNTj7vMCl1MTFbXWWBUJrAvA%3D%3D&daddr=190A+%C4%90%C6%B0%E1%BB%9Dng+Ho%C3%A0ng+V%C4%83n+Th%E1%BB%A5,+Tan+Son+Nhat,+Ho+Chi+Minh&saddr=10.7768890,106.7008060&dirflg=d&ftid=0x31752930ef3e4e4d:0xbcc09a5081655d5b&g_st=ic'

test('real iPhone share link: stops and exact coordinates from geocode', () => {
  assert.ok(isFullMapsUrl(IPHONE_SHARED))
  assert.ok(isFullMapsUrl(IPHONE_SHARED.replace('https://maps.google.com/?', 'https://www.google.com/maps?')))
  assert.equal(isFullMapsUrl('https://maps.app.goo.gl/ZzYyXx123?g_st=ic'), false)
  const stops = parseDirectionsUrl(IPHONE_SHARED)
  assert.deepEqual(stops, [
    { name: '10.7768890,106.7008060', lat: 10.776889, lon: 106.700806 },
    { name: '190A Đường Hoàng Văn Thụ, Tan Son Nhat, Ho Chi Minh', lat: 10.800282, lon: 106.660531 },
  ])
})

test('legacy format with extra stops, drag points and a missing token', () => {
  const url =
    'https://maps.google.com/?saddr=A&daddr=V%C5%A9ng+T%C3%A0u+to:10.5,107.2+to:Phan+Thi%E1%BA%BFt&via=2&geocode=;FTlxpAAdBiBcBg%3D%3D;;'
  const stops = parseDirectionsUrl(url)
  assert.deepEqual(stops.map((s) => s.name), ['A', 'Vũng Tàu', '10.5,107.2', 'Phan Thiết'])
  assert.deepEqual([stops[1].lat, stops[1].lon], [10.776889, 106.700806])
  assert.deepEqual([stops[2].lat, stops[2].via], [10.5, true])
  assert.equal(stops[3].lat, undefined) // left for Nominatim
  assert.equal(decodeGeocodeToken(''), null)
})

test('recognizes Google Maps links inside shared text', () => {
  const shared = 'Chỉ đường tới Tam Cốc https://maps.app.goo.gl/AbCdEf123 '
  assert.ok(isGoogleMapsUrl(shared))
  assert.equal(extractUrl(shared), 'https://maps.app.goo.gl/AbCdEf123')
  assert.equal(isGoogleMapsUrl('Đồng Văn'), false)
})

test('plain directions link: names and coordinates of both ends', () => {
  const stops = parseDirectionsUrl(PLAIN)
  assert.equal(stops.length, 2)
  assert.equal(stops[0].name, 'Hồ Hoàn Kiếm, Hà Nội')
  assert.deepEqual([stops[1].lat, stops[1].lon], [20.2167, 105.9306])
  assert.equal(stops[1].name, 'Tam Cốc, Ninh Bình')
})

test('stop + dragged route: coordinate origin, stop, drag point, destination in order', () => {
  const stops = parseDirectionsUrl(WITH_STOP_AND_DRAG)
  assert.deepEqual(
    stops.map((s) => [s.name, s.lat, s.lon, !!s.via]),
    [
      ['21.0285,105.8542', 21.0285, 105.8542, false],
      ['Phủ Lý', 20.5411, 105.9122, false],
      ['', 20.4, 105.95, true],
      ['Tam Cốc', 20.2167, 105.9306, false],
    ],
  )
})

test('api=1 links and links without data', () => {
  const api = parseDirectionsUrl(
    'https://www.google.com/maps/dir/?api=1&origin=H%C3%A0+N%E1%BB%99i&destination=20.2167,105.9306&waypoints=Ph%E1%BB%A7+L%C3%BD',
  )
  assert.deepEqual(api.map((s) => s.name), ['Hà Nội', 'Phủ Lý', '20.2167,105.9306'])
  assert.equal(api[2].lat, 20.2167)
  const bare = parseDirectionsUrl('https://www.google.com/maps/dir//Sa+Pa/')
  assert.deepEqual(bare.map((s) => s.name), ['', 'Sa Pa'])
  assert.equal(parseDirectionsUrl('https://www.google.com/maps/place/Sa+Pa/@22.3,103.8,13z'), null)
})

// Fake Valhalla: a straight line through the requested locations, one leg per
// break/break_through location, so the multi-stop plumbing can be checked offline.
function encodePolyline6(points) {
  let out = ''
  let prev = [0, 0]
  for (const p of points) {
    for (const k of [0, 1]) {
      let d = Math.round(p[k] * 1e6) - Math.round(prev[k] * 1e6)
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

function fakeValhalla(calls) {
  return async ({ url, body }) => {
    if (url.includes('?')) throw new Error('route query must go in the body')
    const q = JSON.parse(body)
    calls.push(q)
    const locs = q.locations
    const legs = []
    let cur = [[locs[0].lat, locs[0].lon]]
    for (let i = 1; i < locs.length; i++) {
      const a = locs[i - 1]
      const b = locs[i]
      for (let k = 1; k <= 20; k++) cur.push([a.lat + ((b.lat - a.lat) * k) / 20, a.lon + ((b.lon - a.lon) * k) / 20])
      if (locs[i].type !== 'through') {
        const n = cur.length - 1
        legs.push({
          shape: encodePolyline6(cur),
          maneuvers: [
            { type: 1, begin_shape_index: 0, end_shape_index: n, street_names: ['QL.1'] },
            { type: 4, begin_shape_index: n, end_shape_index: n },
          ],
        })
        cur = [[b.lat, b.lon]]
      }
    }
    return { status: 200, body: JSON.stringify({ trip: { legs, summary: { length: 100, time: 7200 } } }) }
  }
}

test('multi-stop route: stops become legs, drag points stay inside a leg', async () => {
  const calls = []
  const stops = parseDirectionsUrl(WITH_STOP_AND_DRAG).slice(1)
  const route = await fetchRoute(fakeValhalla(calls), [21.0285, 105.8542], stops, true, 0)
  assert.deepEqual(calls[0].locations.map((l) => l.type), [undefined, 'break_through', 'through', 'break'])
  assert.equal(calls[0].costing, 'motor_scooter')
  assert.deepEqual(route.s.map((s) => s[1]), ['depart', 'waypoint', 'arrive'])
  assert.equal(route.s[1][4], 'Phủ Lý')
  assert.equal(route.w.length, 3)
  assert.equal(route.partial, undefined)

  const nav = createNavigator(route)
  const st = nav.update([20.8, 105.88])
  assert.equal(instruction(st.step), 'Qua điểm dừng: Phủ Lý')
  assert.equal(st.stopsPassed, 0)
  // past Phủ Lý and the drag point
  assert.equal(nav.update([20.3, 105.94]).stopsPassed, 2)
})

test('long multi-stop trip is chunked at a stop that fits the server limit', async () => {
  const calls = []
  const stops = [
    { name: 'Phủ Lý', lat: 20.5411, lon: 105.9122 },
    { name: 'Thanh Hoá', lat: 19.8067, lon: 105.7852 },
    { name: 'Vinh', lat: 18.6796, lon: 105.6813 },
  ]
  const route = await fetchRoute(fakeValhalla(calls), [21.0285, 105.8542], stops, true, 1)
  // Hà Nội → Phủ Lý → Thanh Hoá is ~150 km straight, too much with detours: only Phủ Lý
  assert.equal(calls[0].locations.length, 2)
  assert.equal(route.partial, true)
  assert.equal(route.w0, 1)
  const last = route.s[route.s.length - 1]
  assert.deepEqual([last[1], last[4]], ['waypoint', 'Phủ Lý'])
  assert.ok(route.rest > 250000)
})

test('own Valhalla server from the settings, the public one when it cannot be reached', async () => {
  const urls = []
  const valhalla = fakeValhalla([])
  const fetch = (o) => {
    urls.push(o.url)
    if (o.url.startsWith('http://10.0.0.2')) throw new Error('unreachable')
    return valhalla(o)
  }
  const stops = [{ name: 'Phủ Lý', lat: 20.5411, lon: 105.9122 }]
  await fetchRoute(fetch, [21.0285, 105.8542], stops, true, 0, 'https://my.host:8002/route/')
  assert.deepEqual(urls, ['https://my.host:8002/route'])
  urls.length = 0
  await fetchRoute(fetch, [21.0285, 105.8542], stops, true, 0, '10.0.0.2:8002')
  assert.deepEqual(urls, ['http://10.0.0.2:8002/route', 'https://valhalla1.openstreetmap.de/route'])
})

test('a car is routed as a car, kept off cao tốc only when asked', async () => {
  const calls = []
  const stops = [{ name: 'Phủ Lý', lat: 20.5411, lon: 105.9122 }]
  await fetchRoute(fakeValhalla(calls), [21.0285, 105.8542], stops, false, 0, '', true)
  await fetchRoute(fakeValhalla(calls), [21.0285, 105.8542], stops, true, 0, '', true)
  assert.deepEqual(calls.map((c) => [c.costing, c.costing_options.auto.use_highways]), [['auto', 1], ['auto', 0]])
})

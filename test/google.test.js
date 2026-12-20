import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fetchRoute, googleSegments } from '../app-side/routing.js'
import { createNavigator } from '../shared/nav.js'
import { instruction } from '../shared/text.js'

function encodePolyline(points, factor) {
  let out = ''
  let prev = [0, 0]
  for (const p of points) {
    for (const k of [0, 1]) {
      let d = Math.round(p[k] * factor) - Math.round(prev[k] * factor)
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

function line(a, b, n) {
  const out = []
  for (let i = 0; i <= n; i++) out.push([a[0] + ((b[0] - a[0]) * i) / n, a[1] + ((b[1] - a[1]) * i) / n])
  return out
}

const step = (pts, maneuver, instructions) => ({
  polyline: { encodedPolyline: encodePolyline(pts, 1e5) },
  navigationInstruction: { maneuver, instructions },
})

// Shaped like the documented computeRoutes response (routes[].legs[].steps[])
const A = [10.9673, 106.8443]
const B = [10.9673, 106.8]
const C = [10.93, 106.8]
const D = [10.9203, 106.6605]
const googleResponse = {
  routes: [
    {
      distanceMeters: 26000,
      duration: '3960s',
      legs: [
        {
          steps: [
            step(line(A, B, 30), 'DEPART', 'Đi về hướng tây trên Quốc lộ 13'),
            step(line(B, C, 30), 'TURN_LEFT', 'Rẽ trái vào Võ Nguyên Giáp\nĐi qua Circle K (ở bên phải)'),
          ],
        },
        {
          steps: [
            step(line(C, [10.925, 106.7], 20), 'DEPART', 'Đi về hướng tây'),
            step(line([10.925, 106.7], D, 30), 'ROUNDABOUT_RIGHT', 'Tại vòng xuyến, đi theo lối ra thứ 3 vào Hoàng Văn Thụ'),
          ],
        },
      ],
    },
  ],
}

test('google legs/steps map to watch steps with Google text kept', () => {
  const segs = googleSegments(googleResponse.routes[0], ['Cầu Sài Gòn'])
  assert.deepEqual(
    segs.map((x) => x.step[0]),
    ['depart', 'turn', 'waypoint', 'roundabout', 'arrive'],
  )
  assert.equal(segs[1].step[4], 'Rẽ trái vào Võ Nguyên Giáp')
  assert.equal(segs[2].step[3], 'Cầu Sài Gòn')
  // the second leg's DEPART is folded into the waypoint segment
  assert.equal(segs[2].points.length, 21)
})

test('fetchRoute with a key calls Google and the watch shows its instructions', async () => {
  const calls = []
  const fetch = async (req) => {
    calls.push(req)
    return { status: 200, body: JSON.stringify(googleResponse) }
  }
  const stops = [
    { lat: C[0], lon: C[1], name: 'Cầu Sài Gòn' },
    { lat: 10.82, lon: 106.75, name: '', via: true },
    { lat: D[0], lon: D[1], name: '190A Hoàng Văn Thụ' },
  ]
  const route = await fetchRoute(fetch, A, stops, true, 0, { key: 'K', twoWheeler: true })

  const req = calls[0]
  assert.equal(req.method, 'POST')
  assert.equal(req.headers['X-Goog-Api-Key'], 'K')
  assert.match(req.headers['X-Goog-FieldMask'], /routes\.legs\.steps\.navigationInstruction/)
  const body = JSON.parse(req.body)
  assert.equal(body.travelMode, 'TWO_WHEELER')
  assert.equal(body.routeModifiers.avoidHighways, true)
  assert.equal(body.intermediates.length, 2)
  assert.deepEqual(body.intermediates.map((i) => i.via), [false, true])
  assert.deepEqual(body.destination.location.latLng, { latitude: D[0], longitude: D[1] })

  assert.equal(route.by, 'google')
  assert.equal(route.dur, 3960)
  assert.equal(route.partial, undefined)
  const nav = createNavigator(route)
  const st = nav.update([10.9673, 106.82])
  assert.equal(instruction(st.step), 'Rẽ trái vào Võ Nguyên Giáp')
  assert.equal(instruction(nav.update([10.95, 106.8]).step), 'Qua điểm dừng: Cầu Sài Gòn')
})

test('google errors surface with their message', async () => {
  const fetch = async () => ({
    status: 403,
    body: JSON.stringify({ error: { code: 403, message: 'API key not valid', status: 'PERMISSION_DENIED' } }),
  })
  await assert.rejects(
    fetchRoute(fetch, A, [{ lat: D[0], lon: D[1], name: 'x' }], true, 0, { key: 'bad', twoWheeler: true }),
    /Google: API key not valid/,
  )
})

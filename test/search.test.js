import { test } from 'node:test'
import assert from 'node:assert/strict'
import { plainQuery, searchPlaces } from '../app-side/routing.js'

const VUNG_TAU = [{ name: 'Thành phố Vũng Tàu', display_name: 'Thành phố Vũng Tàu, Việt Nam', lat: '10.40', lon: '107.13' }]

test('plainQuery drops tones and spaces', () => {
  assert.equal(plainQuery('vũng tàu'), 'vung,tau')
  assert.equal(plainQuery(' Đà Lạt '), 'Da,Lat')
  assert.equal(plainQuery('Hồ Tuyền Lâm, Đà Lạt'), 'Ho,Tuyen,Lam,Da,Lat')
})

test('search retries without tones when the phone double-encodes the URL', async () => {
  const asked = []
  // like the Zepp app re-encoding: %C5%A9 arrives as %25C5%25A9, Nominatim finds nothing
  const fetch = async ({ url }) => {
    const q = /q=([^&]*)/.exec(url)[1]
    asked.push(q)
    return { status: 200, body: JSON.stringify(q.includes('%') ? [] : VUNG_TAU) }
  }
  const places = await searchPlaces(fetch, 'vũng tàu')
  assert.deepEqual(asked, ['v%C5%A9ng%20t%C3%A0u', 'vung,tau'])
  assert.equal(places[0].name, 'Thành phố Vũng Tàu')
})

test('search asks once when the first answer has places', async () => {
  let calls = 0
  const fetch = async () => (calls++, { status: 200, body: JSON.stringify(VUNG_TAU) })
  await searchPlaces(fetch, 'vũng tàu')
  assert.equal(calls, 1)
})

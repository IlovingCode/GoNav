import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sunElevation, isDaylight } from '../shared/sun.js'

const HCM = [10.7769, 106.7009]
// local time in Việt Nam (UTC+7) -> ms
const vn = (iso) => Date.parse(`${iso}+07:00`)

test('sun is high at noon and below the horizon at night in Sài Gòn', () => {
  // 21 Dec: the sun is low in the south, ~56° up at solar noon (~11:45)
  const noon = sunElevation(...HCM, vn('2026-12-21T11:45:00'))
  assert.ok(noon > 52 && noon < 60, `noon ${noon}`)
  assert.ok(sunElevation(...HCM, vn('2026-12-21T23:00:00')) < -40)
})

test('sunrise and sunset in Sài Gòn come at about 06:06 and 17:36 on 21 Dec', () => {
  // published sunrise/sunset is the sun's center 0.83° down (refraction + its radius)
  assert.ok(Math.abs(sunElevation(...HCM, vn('2026-12-21T06:06:00'))) < 1)
  assert.ok(Math.abs(sunElevation(...HCM, vn('2026-12-21T17:36:00'))) < 1)
})

test('daylight switches a little after sunset, with hysteresis', () => {
  assert.equal(isDaylight(...HCM, vn('2026-12-21T12:00:00')), true)
  assert.equal(isDaylight(...HCM, vn('2026-12-21T20:00:00')), false)
  // ~5 min after sunset the sun is ~1.2° down: still day colours
  assert.equal(isDaylight(...HCM, vn('2026-12-21T17:41:00')), true)
  // around the switch the current theme sticks
  const t = vn('2026-12-21T17:50:00') // ~3.4° down
  assert.equal(isDaylight(...HCM, t, true), true)
  assert.equal(isDaylight(...HCM, t, false), false)
})

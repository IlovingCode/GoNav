import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALERTS, OFF, SCENE_TIMES, alertFor, turnAlert } from '../shared/haptics.js'
import { createOverspeedMonitor } from '../shared/speedlimit.js'

test('only built-in scenes, each alert a different one, none of the 20 ms SHORT_* scenes', () => {
  const builtIn = ['DURATION', 'DURATION_LONG', 'STRONG_REMINDER', 'NOTIFICATION', 'CALL', 'TIMER']
  const scenes = Object.values(ALERTS).map((a) => a.scene)
  scenes.forEach((s) => assert.ok(builtIn.includes(s), s))
  assert.equal(new Set(scenes).size, scenes.length)
  // every alert is stopped: CALL and TIMER never stop on their own, and on the device
  // the turn scenes kept going as well
  Object.values(ALERTS).forEach((a) => assert.ok(a.stopAfterMs >= a.durationMs))
})

test('the "soon" and "now" turn buzzes feel different', () => {
  assert.notEqual(turnAlert('soon').scene, turnAlert('now').scene)
  assert.deepEqual(turnAlert('now'), ALERTS.turnNow)
})

test('a scene per event from the settings, its own timing, or none', () => {
  const vibes = { turnSoon: 'NOTIFICATION', overspeed: OFF, offRoute: 'NOPE' }
  assert.deepEqual(turnAlert('soon', vibes), { scene: 'NOTIFICATION', durationMs: 800, stopAfterMs: 1000 })
  // not chosen, or an unknown name: the default
  assert.deepEqual(turnAlert('now', vibes), ALERTS.turnNow)
  assert.deepEqual(alertFor('offRoute', vibes), ALERTS.offRoute)
  assert.equal(alertFor('overspeed', vibes), null)
  Object.values(SCENE_TIMES).forEach(([d, stop]) => assert.ok(stop >= d))
})

test('an overspeed alert that could not be delivered is retried', () => {
  const m = createOverspeedMonitor()
  assert.equal(m.check(70, 60, 0), false)
  assert.equal(m.check(70, 60, 1000), false)
  assert.equal(m.check(70, 60, 2000), true)
  // vibrator was busy with a turn alert
  m.retry()
  assert.equal(m.check(70, 60, 3000), true)
  assert.equal(m.check(70, 60, 4000), false)
})

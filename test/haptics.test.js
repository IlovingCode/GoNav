import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ALERTS, turnAlert } from '../shared/haptics.js'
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
  assert.equal(turnAlert('now'), ALERTS.turnNow)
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

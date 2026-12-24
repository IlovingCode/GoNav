// Alerts use the watch's built-in vibration scenes only (names from @zos/sensor
// VIBRATOR_SCENE_*). The 20 ms SHORT_* scenes are too weak on a running motorbike.
// Every alert is stopped after stopAfterMs: CALL and TIMER vibrate until stopped, and on
// a real Bip 6 the turn scenes kept going too (the simulator can't show it). durationMs
// is roughly how long the scene plays, used to keep two alerts from overlapping.

// built-in scenes riders can pick: [roughly how long it plays, when it is stopped] (ms)
export const SCENE_TIMES = {
  DURATION: [600, 800], // one long buzz
  DURATION_LONG: [1000, 1200], // one longer buzz
  STRONG_REMINDER: [1200, 1400], // four strong
  NOTIFICATION: [800, 1000], // two short, length not documented
  CALL: [1500, 1500],
  TIMER: [1500, 1500],
}
// a rider's choice: no buzz for that event
export const OFF = 'OFF'

// the events and their scenes unless the settings say otherwise (`vibes`)
export const DEFAULT_SCENES = {
  turnSoon: 'DURATION', // ~10 s before a maneuver
  turnNow: 'STRONG_REMINDER', // ~4 s before
  overspeed: 'CALL',
  offRoute: 'TIMER',
}

// the alert for an event with the rider's choices: { scene, durationMs, stopAfterMs },
// or null when they turned it off
export function alertFor(event, chosen = {}) {
  let scene = chosen[event] || DEFAULT_SCENES[event]
  if (scene === OFF) return null
  if (!SCENE_TIMES[scene]) scene = DEFAULT_SCENES[event]
  const [durationMs, stopAfterMs] = SCENE_TIMES[scene]
  return { scene, durationMs, stopAfterMs }
}

export const ALERTS = Object.fromEntries(Object.keys(DEFAULT_SCENES).map((e) => [e, alertFor(e)]))

// mark: 'soon' or 'now', the nav.js alert that fired
export function turnAlert(mark, chosen) {
  return alertFor(mark === 'now' ? 'turnNow' : 'turnSoon', chosen)
}

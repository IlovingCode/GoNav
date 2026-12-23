// Alerts use the watch's built-in vibration scenes only (names from @zos/sensor
// VIBRATOR_SCENE_*). The 20 ms SHORT_* scenes are too weak on a running motorbike.
// Every alert is stopped after stopAfterMs: CALL and TIMER vibrate until stopped, and on
// a real Bip 6 the turn scenes kept going too (the simulator can't show it). durationMs
// is roughly how long the scene plays, used to keep two alerts from overlapping.

export const ALERTS = {
  turnSoon: { scene: 'DURATION', durationMs: 600, stopAfterMs: 800 }, // ~10 s before a maneuver: one long buzz
  turnNow: { scene: 'STRONG_REMINDER', durationMs: 1200, stopAfterMs: 1400 }, // ~4 s before: four strong
  overspeed: { scene: 'CALL', durationMs: 1500, stopAfterMs: 1500 },
  offRoute: { scene: 'TIMER', durationMs: 1500, stopAfterMs: 1500 },
}

// mark: 'soon' or 'now', the nav.js alert that fired
export function turnAlert(mark) {
  return mark === 'now' ? ALERTS.turnNow : ALERTS.turnSoon
}

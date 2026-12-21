// Sun elevation above the horizon, in degrees, for picking the map's day or night colours
// from the GPS position alone (no weather data or light sensor needed). NOAA's simplified
// solar position: good to well under a degree, plenty for dawn and dusk.

const RAD = Math.PI / 180

// lat, lon in degrees; time in ms since the epoch (UTC)
export function sunElevation(lat, lon, time) {
  const days = time / 86400000 - 10957.5 // days since J2000.0 (2000-01-01 12:00 UTC)
  const meanLon = (280.46 + 0.9856474 * days) % 360
  const anomaly = ((357.528 + 0.9856003 * days) % 360) * RAD
  const eclLon = (meanLon + 1.915 * Math.sin(anomaly) + 0.02 * Math.sin(2 * anomaly)) * RAD
  const obliquity = (23.439 - 0.0000004 * days) * RAD
  const ra = Math.atan2(Math.cos(obliquity) * Math.sin(eclLon), Math.cos(eclLon))
  const dec = Math.asin(Math.sin(obliquity) * Math.sin(eclLon))
  // sidereal time at Greenwich, then the hour angle at lon
  const gmst = (280.46061837 + 360.98564736629 * days) % 360
  const hourAngle = (gmst + lon) * RAD - ra
  const elev = Math.asin(
    Math.sin(lat * RAD) * Math.sin(dec) + Math.cos(lat * RAD) * Math.cos(dec) * Math.cos(hourAngle),
  )
  return elev / RAD
}

// Day colours from shortly before sunrise to shortly after sunset (the sky is still
// bright while the sun is a few degrees down). `wasLight` keeps the current theme
// within HYSTERESIS_DEG of the switch so it doesn't flicker at dusk.
const SWITCH_DEG = -3
const HYSTERESIS_DEG = 1

export function isDaylight(lat, lon, time, wasLight) {
  const elev = sunElevation(lat, lon, time)
  if (wasLight === undefined) return elev > SWITCH_DEG
  return wasLight ? elev > SWITCH_DEG - HYSTERESIS_DEG : elev > SWITCH_DEG + HYSTERESIS_DEG
}

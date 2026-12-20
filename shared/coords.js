// Pull "lat, lon" out of free text: plain coordinates copied from Google Maps
// ("21.0285, 105.8542") or a full Google Maps URL ("...@21.0285,105.8542,15z").
export function parseCoords(text) {
  const m = /(-?\d{1,2}\.\d+)\s*,\s*(-?\d{1,3}\.\d+)/.exec(text || '')
  if (!m) return null
  const lat = parseFloat(m[1])
  const lon = parseFloat(m[2])
  if (Math.abs(lat) > 90 || Math.abs(lon) > 180) return null
  return { lat, lon }
}

export function placeId(place) {
  return `${place.lat.toFixed(5)},${place.lon.toFixed(5)}`
}

import { parseCoords } from './coords.js'

// Read the stops of a Google Maps directions link.
//
// Besides the legacy query format below (what the iPhone app shares), two URL shapes exist:
//   https://www.google.com/maps/dir/?api=1&origin=..&destination=..&waypoints=a|b
//   https://www.google.com/maps/dir/<stop>/<stop>/.../@lat,lon,zoom/data=!4m..!4m..!1m5!1m1!1s..!2m2!1d<lon>!2d<lat>...
//
// In the second shape each path segment is a stop (a name, "lat,lon", or empty
// for "your location"). `data=` is Google's "!<field><type><value>" encoding,
// where type m is a message holding the next <value> tokens. Its directions
// message has one 1m child per stop: 2m = the stop's coordinates (1d lon,
// 2d lat), 3m = points the route was dragged through on the way to the next stop.
//
// Returns [{ name, lat?, lon?, via? }] in travel order, origin first.
// Stops without coordinates need geocoding; `via` marks drag points.

export function isGoogleMapsUrl(text) {
  return /(maps\.app\.goo\.gl|goo\.gl\/maps|maps\.google\.[a-z.]+|google\.[a-z.]+\/maps)/i.test(text || '')
}

// a full (not shortened) Google Maps URL that carries the route itself
export function isFullMapsUrl(url) {
  return !/goo\.gl/i.test(url) && /(maps\.google\.[a-z.]+|google\.[a-z.]+\/maps)/i.test(url)
}

// --- Legacy query format: what Google Maps on iPhone shares (seen 2026-12) ---
//   https://maps.google.com/?saddr=<origin>&daddr=<stop>+to:<stop>&geocode=<tok>;<tok>&dirflg=d
// geocode has one base64 protobuf per stop (origin first): field 2 = lat * 1e6,
// field 3 = lon * 1e6, both fixed32. A token can be empty when Google had none.

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'

function base64Bytes(s) {
  const clean = s.replace(/-/g, '+').replace(/_/g, '/').replace(/[^A-Za-z0-9+/]/g, '')
  const out = []
  let buf = 0
  let bits = 0
  for (const ch of clean) {
    buf = (buf << 6) | B64.indexOf(ch)
    bits += 6
    if (bits >= 8) {
      bits -= 8
      out.push((buf >> bits) & 0xff)
    }
  }
  return out
}

export function decodeGeocodeToken(token) {
  const b = base64Bytes(token || '')
  const fields = {}
  let i = 0
  while (i < b.length) {
    const key = b[i++]
    const field = key >> 3
    const wire = key & 7
    if (wire === 5) {
      fields[field] = (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24)) | 0
      i += 4
    } else if (wire === 1) {
      i += 8
    } else if (wire === 0) {
      while (i < b.length && b[i++] & 0x80);
    } else {
      break
    }
  }
  if (fields[2] === undefined || fields[3] === undefined) return null
  return { lat: fields[2] / 1e6, lon: fields[3] / 1e6 }
}

function parseLegacyUrl(url) {
  const params = {}
  for (const part of (url.split('?')[1] || '').split('#')[0].split('&')) {
    const eq = part.indexOf('=')
    if (eq > 0) params[part.slice(0, eq)] = decode(part.slice(eq + 1))
  }
  if (!params.daddr) return null
  const names = [params.saddr || '', ...params.daddr.split(/\s+to:/)].map((s) => s.trim())
  const tokens = (params.geocode || '').split(';')
  // via=1,2: indices (into the stop list) of points the route was dragged through
  const via = (params.via || '').split(',').filter(Boolean).map(Number)
  return names.map((name, i) => ({
    name,
    ...(decodeGeocodeToken(tokens[i]) || parseCoords(name) || {}),
    ...(via.includes(i) ? { via: true } : {}),
  }))
}

export function extractUrl(text) {
  const m = /https?:\/\/[^\s<>"']+/.exec(text || '')
  return m ? m[0] : null
}

function decode(s) {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' ')).trim()
  } catch (e) {
    return s.replace(/\+/g, ' ').trim()
  }
}

function parseTokens(data) {
  const tokens = data
    .split('!')
    .filter(Boolean)
    .map((t) => {
      const m = /^(\d+)([a-zA-Z])(.*)$/.exec(t)
      return m ? { field: +m[1], type: m[2], value: m[3] } : null
    })
    .filter(Boolean)
  let i = 0
  function readMessage(count) {
    const children = []
    const end = i + count
    while (i < end && i < tokens.length) {
      const t = tokens[i++]
      if (t.type === 'm') children.push({ ...t, children: readMessage(+t.value) })
      else children.push(t)
    }
    return children
  }
  return readMessage(tokens.length)
}

function child(node, field, type) {
  return node.children.find((c) => c.field === field && c.type === type)
}

function pointOf(node) {
  const lon = child(node, 1, 'd')
  const lat = child(node, 2, 'd')
  return lon && lat ? { lat: parseFloat(lat.value), lon: parseFloat(lon.value) } : null
}

// the message whose 1m children are the stops: it is the one carrying the travel mode (3e)
function findDirections(nodes) {
  for (const n of nodes) {
    if (n.type !== 'm') continue
    const stops = n.children.filter((c) => c.field === 1 && c.type === 'm')
    if (stops.length >= 2 && child(n, 3, 'e')) return stops
    const inner = findDirections(n.children)
    if (inner) return inner
  }
  return null
}

function parseApiUrl(url) {
  const q = url.split('?')[1] || ''
  const params = {}
  for (const part of q.split('&')) {
    const [k, v = ''] = part.split('=')
    params[k] = decode(v)
  }
  const names = [params.origin || '', ...(params.waypoints ? params.waypoints.split('|') : []), params.destination || '']
  return names.map((name) => ({ name, ...(parseCoords(name) || {}) }))
}

export function parseDirectionsUrl(url) {
  if (/[?&]daddr=/.test(url)) return parseLegacyUrl(url)
  if (/\/maps\/dir\/?\?/.test(url) && /[?&]api=1/.test(url)) return parseApiUrl(url)

  const m = /\/maps\/dir\/(.*)$/.exec(url)
  if (!m) return null
  const rest = m[1].split('?')[0]
  const dataIdx = rest.indexOf('/data=')
  const data = dataIdx >= 0 ? rest.slice(dataIdx + 6) : ''
  const path = (dataIdx >= 0 ? rest.slice(0, dataIdx) : rest).split('/').filter((s) => !s.startsWith('@'))
  // a trailing slash leaves an empty last segment; leading empty = "your location"
  while (path.length > 1 && path[path.length - 1] === '') path.pop()

  const blocks = (data && findDirections(parseTokens(data))) || []
  const out = []
  path.forEach((seg, i) => {
    const name = decode(seg)
    const block = blocks[i]
    const fromData = block && child(block, 2, 'm') ? pointOf(child(block, 2, 'm')) : null
    const fromName = parseCoords(name)
    out.push({ name, ...(fromData || fromName || {}) })
    if (block) {
      for (const via of block.children.filter((c) => c.field === 3 && c.type === 'm')) {
        const inner = child(via, 1, 'm')
        const p = inner && pointOf(inner)
        if (p) out.push({ name: '', via: true, ...p })
      }
    }
  })
  return out.length >= 2 ? out : null
}

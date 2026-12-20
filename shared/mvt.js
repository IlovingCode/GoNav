// Minimal Mapbox Vector Tile (MVT, protobuf) reader: enough to pull water and roads
// out of OpenFreeMap / OpenMapTiles tiles in the side service. No dependencies.
//
// decodeTile(bytes) -> { [layerName]: { extent, features: [{ type, props, rings }] } }
//   type: 1 point, 2 line, 3 polygon; rings: [[x, y], ...][] in tile units (0..extent)

function reader(buf) {
  let pos = 0
  const varint = () => {
    let v = 0
    let shift = 0
    let b
    do {
      b = buf[pos++]
      v += (b & 0x7f) * 2 ** shift
      shift += 7
    } while (b & 0x80)
    return v
  }
  return {
    get pos() {
      return pos
    },
    set pos(p) {
      pos = p
    },
    end: buf.length,
    varint,
    bytes() {
      const len = varint()
      const out = buf.subarray(pos, pos + len)
      pos += len
      return out
    },
    skip(wire) {
      if (wire === 0) varint()
      else if (wire === 1) pos += 8
      else if (wire === 2) pos += varint()
      else if (wire === 5) pos += 4
      else throw new Error(`mvt: wire type ${wire}`)
    },
  }
}

const utf8 = (b) => {
  let s = ''
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i])
  try {
    return decodeURIComponent(escape(s))
  } catch (e) {
    return s
  }
}

function value(b) {
  const r = reader(b)
  let v = null
  while (r.pos < r.end) {
    const tag = r.varint()
    const field = tag >> 3
    const wire = tag & 7
    if (field === 1) v = utf8(r.bytes())
    else if (field === 2) {
      v = new DataView(b.buffer, b.byteOffset + r.pos, 4).getFloat32(0, true)
      r.pos += 4
    } else if (field === 3) {
      v = new DataView(b.buffer, b.byteOffset + r.pos, 8).getFloat64(0, true)
      r.pos += 8
    } else if (field === 4 || field === 5) v = r.varint()
    else if (field === 6) {
      const z = r.varint()
      v = z % 2 ? -(z + 1) / 2 : z / 2
    } else if (field === 7) v = !!r.varint()
    else r.skip(wire)
  }
  return v
}

function packed(b) {
  const r = reader(b)
  const out = []
  while (r.pos < r.end) out.push(r.varint())
  return out
}

// geometry commands -> rings of [x, y]
function geometry(cmds) {
  const rings = []
  let ring = null
  let x = 0
  let y = 0
  let i = 0
  while (i < cmds.length) {
    const c = cmds[i++]
    const id = c & 7
    const count = c >> 3
    if (id === 7) {
      if (ring && ring.length) ring.push(ring[0].slice())
      continue
    }
    for (let k = 0; k < count; k++) {
      const dx = cmds[i++]
      const dy = cmds[i++]
      x += dx % 2 ? -(dx + 1) / 2 : dx / 2
      y += dy % 2 ? -(dy + 1) / 2 : dy / 2
      if (id === 1) {
        ring = [[x, y]]
        rings.push(ring)
      } else ring.push([x, y])
    }
  }
  return rings
}

function layer(b) {
  const r = reader(b)
  let name = ''
  let extent = 4096
  const keys = []
  const values = []
  const raw = []
  while (r.pos < r.end) {
    const tag = r.varint()
    const field = tag >> 3
    if (field === 1) name = utf8(r.bytes())
    else if (field === 2) raw.push(r.bytes())
    else if (field === 3) keys.push(utf8(r.bytes()))
    else if (field === 4) values.push(value(r.bytes()))
    else if (field === 5) extent = r.varint()
    else r.skip(tag & 7)
  }
  const features = raw.map((fb) => {
    const f = reader(fb)
    let type = 0
    let tags = []
    let geom = []
    while (f.pos < f.end) {
      const tag = f.varint()
      const field = tag >> 3
      if (field === 2) tags = packed(f.bytes())
      else if (field === 3) type = f.varint()
      else if (field === 4) geom = packed(f.bytes())
      else f.skip(tag & 7)
    }
    const props = {}
    for (let k = 0; k < tags.length; k += 2) props[keys[tags[k]]] = values[tags[k + 1]]
    return { type, props, rings: geometry(geom) }
  })
  return { name, extent, features }
}

export function decodeTile(bytes) {
  const r = reader(bytes)
  const layers = {}
  while (r.pos < r.end) {
    const tag = r.varint()
    if (tag >> 3 === 3) {
      const l = layer(r.bytes())
      layers[l.name] = l
    } else r.skip(tag & 7)
  }
  return layers
}

// slippy-map tile containing a point, and a tile pixel back to [lat, lon]
export function tileOf(lat, lon, z) {
  const n = 2 ** z
  const x = Math.floor(((lon + 180) / 360) * n)
  const r = (lat * Math.PI) / 180
  const y = Math.floor(((1 - Math.log(Math.tan(r) + 1 / Math.cos(r)) / Math.PI) / 2) * n)
  return [x, y]
}

export function tileToLatLon(z, tx, ty, px, py, extent) {
  const n = 2 ** z
  const lon = ((tx + px / extent) / n) * 360 - 180
  const lat = (Math.atan(Math.sinh(Math.PI * (1 - (2 * (ty + py / extent)) / n))) * 180) / Math.PI
  return [lat, lon]
}

// Build our own map tiles (water + roads) for a region from an OpenStreetMap extract.
//
//   brew install osmium-tool
//   curl -L -o data/vietnam-latest.osm.pbf https://download.geofabrik.de/asia/vietnam-latest.osm.pbf
//   node scripts/build-tiles.mjs nam-trung-bo [more regions...]
//
// Regions are named boxes in scripts/regions.json; add one there to cover a new area
// ("vietnam" builds the whole country). The extract is filtered once, then
// only tiles inside the chosen regions are (re)written. One global tile grid serves the
// whole country, so regions can be built one at a time: earlier tiles are kept.
//
// Output: data/tiles/<z>/<x>/<y>.json, each { l, a, r, n }, clipped to the tile:
//   l, a  water lines and areas, in the format of shared/water.js
//   r     roads: [class, c][], class from ROADS in shared/water.js
//   n     street-name lines (scripts/road-names.mjs): [text, step, c][], whole (not
//         clipped), in the tile holding their middle; step = farthest zoom step to show at
// The side service fetches the tiles along a route instead of asking Overpass.

import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { simplify, toXY } from '../shared/geo.js'
import { encodeCoords } from '../shared/route.js'
import { tileOf, tileToLatLon } from '../shared/mvt.js'
import { ROADS, WATERWAYS } from '../shared/water.js'
import { labelLines } from './road-names.mjs'

const REGIONS = JSON.parse(readFileSync(new URL('./regions.json', import.meta.url), 'utf8'))
// smallest OSM-style tiles (~2.4 km here): detail comes from the simplify tolerances below,
// the tile size only sets how much beyond the route a trip downloads (z14: least)
const Z = 14
const SOURCE = 'data/vietnam-latest.osm.pbf'
const WORK = 'data/build'
const OUT = 'data/tiles'

const LINE_TOLERANCE_M = 4
const ROAD_TOLERANCE_M = 3
const AREA_TOLERANCE_M = 6
const MIN_AREA_M2 = 2500
// overlap tiles a little so a clipped lake edge never shows a seam
const PAD_DEG = 0.0005

function run(cmd, args) {
  console.log('$', cmd, args.join(' '))
  execFileSync(cmd, args, { stdio: 'inherit' })
}

function ringArea(ring) {
  const o = ring[0]
  let s = 0
  let prev = [0, 0]
  for (let i = 1; i < ring.length; i++) {
    const p = toXY(o, ring[i])
    s += prev[0] * p[1] - p[0] * prev[1]
    prev = p
  }
  return Math.abs(s / 2)
}

// Sutherland–Hodgman clip of a closed ring ([lat, lon][]) to a lat/lon box
function clipRing(ring, [s, w, n, e]) {
  let pts = ring.slice(0, -1)
  const edges = [
    (p) => p[1] >= w,
    (p) => p[1] <= e,
    (p) => p[0] >= s,
    (p) => p[0] <= n,
  ]
  const cut = [
    (a, b) => { const t = (w - a[1]) / (b[1] - a[1]); return [a[0] + (b[0] - a[0]) * t, w] },
    (a, b) => { const t = (e - a[1]) / (b[1] - a[1]); return [a[0] + (b[0] - a[0]) * t, e] },
    (a, b) => { const t = (s - a[0]) / (b[0] - a[0]); return [s, a[1] + (b[1] - a[1]) * t] },
    (a, b) => { const t = (n - a[0]) / (b[0] - a[0]); return [n, a[1] + (b[1] - a[1]) * t] },
  ]
  for (let k = 0; k < 4 && pts.length; k++) {
    const inside = edges[k]
    const out = []
    for (let i = 0; i < pts.length; i++) {
      const a = pts[(i + pts.length - 1) % pts.length]
      const b = pts[i]
      if (inside(b)) {
        if (!inside(a)) out.push(cut[k](a, b))
        out.push(b)
      } else if (inside(a)) out.push(cut[k](a, b))
    }
    pts = out
  }
  return pts.length > 2 ? [...pts, pts[0]] : null
}

// pieces of a line ([lat, lon][]) whose segments touch the box (kept whole, not cut)
function clipLine(line, [s, w, n, e]) {
  const touches = (a, b) =>
    Math.max(a[0], b[0]) >= s && Math.min(a[0], b[0]) <= n && Math.max(a[1], b[1]) >= w && Math.min(a[1], b[1]) <= e
  const pieces = []
  let cur = []
  for (let i = 1; i < line.length; i++) {
    if (touches(line[i - 1], line[i])) {
      if (!cur.length) cur.push(line[i - 1])
      cur.push(line[i])
    } else if (cur.length) {
      pieces.push(cur)
      cur = []
    }
  }
  if (cur.length) pieces.push(cur)
  return pieces
}

function tileBox(x, y) {
  const [n, w] = tileToLatLon(Z, x, y, 0, 0, 1)
  const [s, e] = tileToLatLon(Z, x, y, 1, 1, 1)
  return [s - PAD_DEG, w - PAD_DEG, n + PAD_DEG, e + PAD_DEG]
}

function tilesOf(coords) {
  let s = 90
  let w = 180
  let n = -90
  let e = -180
  for (const [lat, lon] of coords) {
    s = Math.min(s, lat)
    n = Math.max(n, lat)
    w = Math.min(w, lon)
    e = Math.max(e, lon)
  }
  const [x0, y0] = tileOf(n, w, Z)
  const [x1, y1] = tileOf(s, e, Z)
  const out = []
  for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) out.push([x, y])
  return out
}

async function main() {
  const names = process.argv.slice(2)
  if (!names.length) throw new Error(`name the regions to build: ${Object.keys(REGIONS).filter((k) => k[0] !== '_').join(', ')}`)
  const boxes = names.map((name) => {
    if (!REGIONS[name] || name[0] === '_') throw new Error(`unknown region ${name}, see scripts/regions.json`)
    return REGIONS[name]
  })
  // the tiles the chosen regions cover
  const wanted = new Set()
  for (const [w, s, e, n] of boxes) {
    const [x0, y0] = tileOf(n, w, Z)
    const [x1, y1] = tileOf(s, e, Z)
    for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) wanted.add(`${x}/${y}`)
  }

  if (!existsSync(SOURCE)) throw new Error(`missing ${SOURCE}, see the header of this script`)
  mkdirSync(WORK, { recursive: true })
  // zeus dev rewrites the root .gitignore, dropping its data/ line: keep data/ out of git
  // from inside it
  if (!existsSync('data/.gitignore')) writeFileSync('data/.gitignore', '*\n')
  const water = `${WORK}/water.osm.pbf`
  const roads = `${WORK}/roads.osm.pbf`
  const geo = `${WORK}/water.geojsonseq`
  const roadGeo = `${WORK}/roads.geojsonseq`
  run('osmium', [
    'tags-filter', SOURCE,
    'nwr/natural=water', 'nwr/landuse=reservoir', 'nwr/waterway=riverbank',
    'w/waterway=river,canal,stream',
    '-o', water, '--overwrite',
  ])
  run('osmium', ['tags-filter', SOURCE, `w/highway=${Object.keys(ROADS).join(',')}`, '-o', roads, '--overwrite'])
  // osmium assembles multipolygon relations into proper (multi)polygons here
  run('osmium', ['export', water, '-f', 'geojsonseq', '-o', geo, '--overwrite', '--geometry-types=linestring,polygon'])
  run('osmium', ['export', roads, '-f', 'geojsonseq', '-o', roadGeo, '--overwrite', '--geometry-types=linestring'])

  const tiles = new Map()
  // features reaching outside the chosen regions go to a throwaway bucket
  const skip = { l: [], a: [], r: [], n: [] }
  const tile = (x, y) => {
    const k = `${x}/${y}`
    if (!wanted.has(k)) return skip
    if (!tiles.has(k)) tiles.set(k, { l: [], a: [], r: [], n: [] })
    return tiles.get(k)
  }
  const inRegions = (coords) => tilesOf(coords).some(([x, y]) => wanted.has(`${x}/${y}`))
  const stats = { lines: 0, areas: 0, smallAreas: 0, roads: {}, labels: 0 }
  // named roads, for the street-name lines
  const named = []
  // a line split into the tiles it crosses
  const addLine = (line, push) => {
    for (const [x, y] of tilesOf(line)) {
      for (const piece of clipLine(line, tileBox(x, y))) if (piece.length > 1) push(tile(x, y), piece)
    }
  }

  for await (const raw of createInterface({ input: createReadStream(roadGeo) })) {
    const text = raw.replace(/^\x1e/, '').trim()
    if (!text) continue
    const f = JSON.parse(text)
    const cls = f.geometry && f.geometry.type === 'LineString' && ROADS[(f.properties || {}).highway]
    if (!cls) continue
    const line = simplify(f.geometry.coordinates.map(([lon, lat]) => [lat, lon]), ROAD_TOLERANCE_M)
    if (!inRegions(line)) continue
    stats.roads[cls] = (stats.roads[cls] || 0) + 1
    addLine(line, (t, piece) => t.r.push([cls, piece]))
    const p = f.properties
    const name = p['name:vi'] || p.name
    // only named roads get a street-name line (the number alone is no label)
    if (name) named.push({ name, ref: p.ref, cls, points: line })
  }
  // street names: whole lines, each in the tile under its middle
  const labels = labelLines(named)
  for (const { text, step, points } of labels) {
    const mid = points[points.length >> 1]
    const [x, y] = tileOf(mid[0], mid[1], Z)
    tile(x, y).n.push([text, step, points])
  }
  stats.labels = labels.length

  const rl = createInterface({ input: createReadStream(geo) })
  for await (const raw of rl) {
    const text = raw.replace(/^\x1e/, '').trim()
    if (!text) continue
    const f = JSON.parse(text)
    const g = f.geometry
    const props = f.properties || {}
    if (!g) continue
    if (g.type === 'LineString') {
      const type = WATERWAYS[props.waterway]
      if (!type) continue
      const line = simplify(g.coordinates.map(([lon, lat]) => [lat, lon]), LINE_TOLERANCE_M)
      if (!inRegions(line)) continue
      stats.lines++
      addLine(line, (t, piece) => t.l.push([type, piece]))
    } else if (g.type === 'Polygon' || g.type === 'MultiPolygon') {
      const polys = g.type === 'Polygon' ? [g.coordinates] : g.coordinates
      for (const poly of polys) {
        // outer ring only: islands are drawn as water, a fair trade for one draw call
        const ring = poly[0].map(([lon, lat]) => [lat, lon])
        if (ringArea(ring) < MIN_AREA_M2) {
          stats.smallAreas++
          continue
        }
        const simple = simplify(ring, AREA_TOLERANCE_M)
        if (simple.length < 4 || !inRegions(simple)) continue
        stats.areas++
        for (const [x, y] of tilesOf(simple)) {
          const clipped = clipRing(simple, tileBox(x, y))
          if (clipped) tile(x, y).a.push(clipped)
        }
      }
    }
  }

  // replace this run's tiles; a wanted tile with nothing left loses its old file
  for (const k of wanted) rmSync(`${OUT}/${Z}/${k}.json`, { force: true })
  let bytes = 0
  let biggest = ['', 0]
  for (const [k, t] of tiles) {
    const json = JSON.stringify({
      l: t.l.map(([type, pts]) => [type, encodeCoords(pts)]),
      a: t.a.map((pts) => encodeCoords(pts)),
      r: t.r.map(([cls, pts]) => [cls, encodeCoords(pts)]),
      ...(t.n.length ? { n: t.n.map(([text, step, pts]) => [text, step, encodeCoords(pts)]) } : {}),
    })
    const [x, y] = k.split('/')
    mkdirSync(`${OUT}/${Z}/${x}`, { recursive: true })
    writeFileSync(`${OUT}/${Z}/${x}/${y}.json`, json)
    bytes += json.length
    if (json.length > biggest[1]) biggest = [k, json.length]
  }

  // index of every tile on disk (this run's and earlier ones), and which regions are built
  const index = []
  for (const x of readdirSync(`${OUT}/${Z}`)) {
    for (const f of readdirSync(`${OUT}/${Z}/${x}`)) index.push(`${x}/${f.replace('.json', '')}`)
  }
  let built = {}
  try {
    built = JSON.parse(readFileSync(`${OUT}/index.json`, 'utf8')).regions || {}
  } catch (e) {
    // first build
  }
  const when = new Date().toISOString()
  for (const name of names) built[name] = { box: REGIONS[name], built: when }
  writeFileSync(`${OUT}/index.json`, JSON.stringify({ z: Z, regions: built, tiles: index.sort() }))
  console.log(
    `\n${stats.lines} rivers/canals/streams, ${stats.areas} water areas (${stats.smallAreas} ponds under ${MIN_AREA_M2} m² dropped)`,
  )
  console.log(`roads by class: ${JSON.stringify(stats.roads)}`)
  console.log(`street-name lines: ${stats.labels}`)
  console.log(`${tiles.size} tiles at z${Z}, ${(bytes / 1024 / 1024).toFixed(1)} MB, biggest ${biggest[0]} ${(biggest[1] / 1024).toFixed(0)} KB`)
  console.log(`source ${(statSync(SOURCE).size / 1024 / 1024).toFixed(0)} MB`)
}

main().catch((e) => {
  console.error(e)
  process.exit(1)
})

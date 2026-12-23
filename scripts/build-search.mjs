// Build our own place search for the whole country, so the phone doesn't need Nominatim.
//
//   brew install osmium-tool duckdb
//   node --max-old-space-size=6144 scripts/build-search.mjs [overture release, e.g. 2026-12-16.0]
//
// Sources:
//   OpenStreetMap (data/vietnam-latest.osm.pbf): cities, towns, wards, villages; sights
//     (waterfalls, passes, peaks, viewpoints…); named streets; house numbers (addr:*)
//   Overture Maps places (shops, hotels, cafés… ~1.2 million in Việt Nam, read straight
//     from their public S3 bucket with DuckDB; the newest release unless one is given)
//
// Output, data/search/ (published next to the tiles by scripts/publish-tiles.sh):
//   index.json  { built, release, kinds: [[label, weight]],
//                 leaves: { p, s, h: [[key, w, s, e, n]] } }  places, streets, house numbers
//   top.json    the country-wide list: provinces, cities, towns, famous sights
//               { a: [area], p: [[name, kind, lat, lon, area]] }
//   l/<key>.json one leaf of a quadtree (key starts with p, s or h), at most LEAF_MAX entries:
//               { a: [area], p: [[name, kind, lat, lon, area]],   places
//                             s: [[name, lat, lon, area]],         streets
//                             h: [[street, number, lat, lon]] }    house numbers
// lat/lon are integers * 1e5; area is an index into `a` (-1 = none), a label like
// "Phường 1, Đà Lạt" from the nearest OSM places. shared/search.js reads these.

import { execFileSync } from 'node:child_process'
import { createReadStream, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { createInterface } from 'node:readline'
import { fold } from '../shared/search.js'

const SOURCE = 'data/vietnam-latest.osm.pbf'
const WORK = 'data/build/search'
const OUT = 'data/search'
const OVERTURE = 's3://overturemaps-us-west-2/release'
// Overture places below this are often closed or duplicates
const MIN_CONFIDENCE = 0.5
// Việt Nam (Overture rows are also kept to addresses in VN)
const BOX = [102.1, 8.3, 109.7, 23.5]
// quadtree: start from ROOT_DEG cells, split in four while over LEAF_MAX entries
const ROOT_DEG = 0.8
const LEAF_MAX = 3000
const MAX_DEPTH = 7
// an Overture place with the same name as an OSM one this close is the same place
const DUP_DEG = 0.002

// kinds: [label shown under a result, ranking weight]. Weight 5+ goes in top.json.
const KINDS = [
  ['', 0],
  ['Tỉnh, thành phố', 7],
  ['Thành phố', 6],
  ['Thị xã, thị trấn', 5],
  ['Phường, xã', 3],
  ['Thôn, ấp, khu phố', 2],
  ['Điểm tham quan', 3],
  ['Điểm ngắm cảnh', 3],
  ['Thác', 3],
  ['Đèo', 3],
  ['Đỉnh núi', 3],
  ['Hồ', 3],
  ['Bãi biển', 3],
  ['Hang động', 3],
  ['Di tích', 2],
  ['Bảo tàng', 2],
  ['Chùa, nhà thờ', 1],
  ['Khách sạn', 1],
  ['Nhà nghỉ, homestay', 1],
  ['Khu nghỉ dưỡng', 1],
  ['Cắm trại', 1],
  ['Nhà hàng', 1],
  ['Quán ăn', 1],
  ['Cà phê', 1],
  ['Quán bar', 0],
  ['Cây xăng', 2],
  ['Sửa xe máy', 2],
  ['Bệnh viện', 2],
  ['Nhà thuốc', 1],
  ['Ngân hàng, ATM', 1],
  ['Chợ', 1],
  ['Siêu thị, cửa hàng', 0],
  ['Trường học', 0],
  ['Công viên', 1],
  ['Ga tàu', 2],
  ['Sân bay', 4],
  ['Bến xe, bến phà', 2],
  ['Cơ quan', 0],
  ['Đường', 1],
  ['Quận, huyện', 4],
]
const K = Object.fromEntries(KINDS.map(([label], i) => [label, i]))
// famous OSM sights (with a Wikidata entry) of these kinds also go in top.json
const SIGHTS = new Set(['Điểm tham quan', 'Điểm ngắm cảnh', 'Thác', 'Đèo', 'Đỉnh núi', 'Hồ', 'Bãi biển', 'Hang động', 'Di tích', 'Bảo tàng', 'Chùa, nhà thờ', 'Khu nghỉ dưỡng', 'Công viên'])

function osmKind(t) {
  const place = {
    city: 'Thành phố', state: 'Tỉnh, thành phố', province: 'Tỉnh, thành phố', town: 'Thị xã, thị trấn',
    suburb: 'Phường, xã', village: 'Phường, xã', municipality: 'Phường, xã',
    quarter: 'Thôn, ấp, khu phố', neighbourhood: 'Thôn, ấp, khu phố', hamlet: 'Thôn, ấp, khu phố', isolated_dwelling: 'Thôn, ấp, khu phố',
  }
  if (t.place) return place[t.place] || null
  if (t.mountain_pass === 'yes' || t.natural === 'saddle') return 'Đèo'
  const nat = { peak: 'Đỉnh núi', volcano: 'Đỉnh núi', waterfall: 'Thác', beach: 'Bãi biển', cave_entrance: 'Hang động', bay: 'Bãi biển', cape: 'Điểm ngắm cảnh', hot_spring: 'Điểm tham quan', spring: 'Điểm tham quan' }
  if (nat[t.natural]) return nat[t.natural]
  if (t.waterway === 'waterfall') return 'Thác'
  if (t.natural === 'water' && t.name) return 'Hồ'
  const tour = { attraction: 'Điểm tham quan', viewpoint: 'Điểm ngắm cảnh', hotel: 'Khách sạn', motel: 'Nhà nghỉ, homestay', guest_house: 'Nhà nghỉ, homestay', hostel: 'Nhà nghỉ, homestay', apartment: 'Nhà nghỉ, homestay', chalet: 'Nhà nghỉ, homestay', camp_site: 'Cắm trại', museum: 'Bảo tàng', theme_park: 'Điểm tham quan', zoo: 'Điểm tham quan' }
  if (tour[t.tourism]) return tour[t.tourism]
  if (t.historic) return 'Di tích'
  const amen = { fuel: 'Cây xăng', restaurant: 'Nhà hàng', fast_food: 'Quán ăn', food_court: 'Quán ăn', cafe: 'Cà phê', bar: 'Quán bar', pub: 'Quán bar', hospital: 'Bệnh viện', clinic: 'Bệnh viện', pharmacy: 'Nhà thuốc', bank: 'Ngân hàng, ATM', atm: 'Ngân hàng, ATM', marketplace: 'Chợ', place_of_worship: 'Chùa, nhà thờ', school: 'Trường học', university: 'Trường học', college: 'Trường học', bus_station: 'Bến xe, bến phà', ferry_terminal: 'Bến xe, bến phà', townhall: 'Cơ quan', police: 'Cơ quan' }
  if (amen[t.amenity]) return amen[t.amenity]
  if (t.shop === 'motorcycle_repair' || t.shop === 'motorcycle' || t.craft === 'motorcycle_repair') return 'Sửa xe máy'
  if (t.shop) return t.shop === 'supermarket' || t.shop === 'convenience' || t.shop === 'mall' ? 'Siêu thị, cửa hàng' : null
  if (t.leisure === 'park' || t.leisure === 'garden' || t.leisure === 'nature_reserve') return 'Công viên'
  if (t.railway === 'station' || t.railway === 'halt') return 'Ga tàu'
  if (t.aeroway === 'aerodrome') return 'Sân bay'
  if (t.amenity || t.tourism || t.leisure) return ''
  return null
}

const OVERTURE_KINDS = {
  hotel: 'Khách sạn', lodging: 'Nhà nghỉ, homestay', resort: 'Khu nghỉ dưỡng', campground: 'Cắm trại',
  restaurant: 'Nhà hàng', casual_eatery: 'Quán ăn', fast_food_restaurant: 'Quán ăn', food_and_drink: 'Quán ăn',
  coffee_shop: 'Cà phê', cafe: 'Cà phê', non_alcoholic_beverage_venue: 'Cà phê', bar: 'Quán bar',
  gas_station: 'Cây xăng', automotive_service: 'Sửa xe máy', vehicle_parts_store: 'Sửa xe máy',
  hospital: 'Bệnh viện', health_care: 'Bệnh viện', pharmacy_and_drug_store: 'Nhà thuốc',
  bank_or_credit_union: 'Ngân hàng, ATM', atm: 'Ngân hàng, ATM', financial_service: 'Ngân hàng, ATM',
  historic_site: 'Di tích', museum: 'Bảo tàng', buddhist_place_of_worship: 'Chùa, nhà thờ',
  christian_place_of_worship: 'Chùa, nhà thờ', religious_organization: 'Chùa, nhà thờ',
  tourist_attraction: 'Điểm tham quan', park: 'Công viên', national_park: 'Công viên', beach: 'Bãi biển', waterfall: 'Thác',
  supermarket: 'Siêu thị, cửa hàng', convenience_store: 'Siêu thị, cửa hàng', shopping_mall: 'Siêu thị, cửa hàng', warehouse_club_store: 'Siêu thị, cửa hàng',
  market: 'Chợ', elementary_school: 'Trường học', college_university: 'Trường học', government_office: 'Cơ quan',
  train_station: 'Ga tàu', airport: 'Sân bay', bus_station: 'Bến xe, bến phà',
}

function run(cmd, args) {
  console.log('$', cmd, args.join(' '))
  execFileSync(cmd, args, { stdio: 'inherit', maxBuffer: 1 << 30 })
}

async function* features(path) {
  const rl = createInterface({ input: createReadStream(path), crlfDelay: Infinity })
  for await (let line of rl) {
    line = line.replace(/^\x1e/, '').trim()
    if (line) yield JSON.parse(line)
  }
}

// a representative [lat, lon]: the point, a line's middle vertex, a ring's mean
function center(g) {
  if (!g) return null
  const c = g.coordinates
  if (g.type === 'Point') return [c[1], c[0]]
  if (g.type === 'LineString') return [c[c.length >> 1][1], c[c.length >> 1][0]]
  const ring = g.type === 'Polygon' ? c[0] : g.type === 'MultiPolygon' ? c[0][0] : null
  if (!ring) return null
  let la = 0
  let lo = 0
  for (const [x, y] of ring) {
    lo += x
    la += y
  }
  return [la / ring.length, lo / ring.length]
}

// names in Chinese script: the Chinese side of the northern border
const foreign = (name) => /[\u3040-\u30ff\u3400-\u9fff]/.test(name)
const inBox = ([lat, lon]) => lon >= BOX[0] && lon <= BOX[2] && lat >= BOX[1] && lat <= BOX[3]
const int5 = (v) => Math.round(v * 1e5)

// --- areas: the nearest local place (ward, village…) and town or city ---
const AREA_DEG = 0.1
const areaGrid = new Map()
function addArea(kind, name, lat, lon) {
  const key = `${Math.floor(lat / AREA_DEG)},${Math.floor(lon / AREA_DEG)}`
  if (!areaGrid.has(key)) areaGrid.set(key, [])
  areaGrid.get(key).push({ kind, name, lat, lon })
}
function nearestArea(lat, lon, kinds, maxKm) {
  const gy = Math.floor(lat / AREA_DEG)
  const gx = Math.floor(lon / AREA_DEG)
  const r = Math.ceil(maxKm / 111 / AREA_DEG)
  const k = Math.cos((lat * Math.PI) / 180)
  let best = null
  let bestD = (maxKm / 111) ** 2
  for (let y = gy - r; y <= gy + r; y++) {
    for (let x = gx - r; x <= gx + r; x++) {
      for (const a of areaGrid.get(`${y},${x}`) || []) {
        if (!kinds.includes(a.kind)) continue
        const d = (a.lat - lat) ** 2 + ((a.lon - lon) * k) ** 2
        if (d < bestD) {
          bestD = d
          best = a
        }
      }
    }
  }
  return best
}
function areaLabel(lat, lon, self, kind) {
  // a town, city or province: just the province it is in
  if (KINDS[kind] && KINDS[kind][1] >= 4) {
    const prov = nearestArea(lat, lon, [K['Tỉnh, thành phố']], 150)
    return prov && prov.name !== self ? prov.name : ''
  }
  // the ward or commune first; a hamlet or khu phố only where none is near
  const local = nearestArea(lat, lon, [K['Phường, xã']], 6) || nearestArea(lat, lon, [K['Thôn, ấp, khu phố']], 3)
  const big = nearestArea(lat, lon, [K['Thành phố'], K['Thị xã, thị trấn']], 25) || nearestArea(lat, lon, [K['Tỉnh, thành phố']], 120)
  const parts = [local, big].filter((a) => a && a.name !== self).map((a) => a.name)
  return [...new Set(parts)].join(', ')
}

async function main() {
  mkdirSync(WORK, { recursive: true })
  // zeus dev rewrites the root .gitignore, dropping its data/ line: keep data/ out of git
  // from inside it
  if (!existsSync('data/.gitignore')) writeFileSync('data/.gitignore', '*\n')

  // Overture: newest release unless given
  let release = process.argv[2]
  if (!release) {
    const list = await (await fetch('https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com/?list-type=2&prefix=release/&delimiter=/')).text()
    release = [...list.matchAll(/<Prefix>release\/([^<]+)\/<\/Prefix>/g)].map((m) => m[1]).sort().pop()
  }
  const overtureFile = `${WORK}/overture-${release}.ndjson`
  if (!existsSync(overtureFile)) {
    run('duckdb', ['-no-agent', '-c', `
      INSTALL httpfs; LOAD httpfs; SET s3_region='us-west-2';
      COPY (SELECT names.primary AS name, basic_category AS cat,
                   round((bbox.ymin + bbox.ymax) / 2, 5) AS lat, round((bbox.xmin + bbox.xmax) / 2, 5) AS lon
            FROM read_parquet('${OVERTURE}/${release}/theme=places/type=place/*')
            WHERE bbox.xmin > ${BOX[0]} AND bbox.xmax < ${BOX[2]} AND bbox.ymin > ${BOX[1]} AND bbox.ymax < ${BOX[3]}
              AND addresses[1].country = 'VN' AND confidence >= ${MIN_CONFIDENCE} AND names.primary IS NOT NULL
              AND (operating_status IS NULL OR operating_status = 'open'))
      TO '${overtureFile}' (FORMAT JSON);`])
  }

  // OSM: places and sights, streets, house numbers
  const osm = {
    places: ['n/place', 'w/place', 'r/place', 'nwr/tourism', 'nwr/historic', 'nwr/amenity', 'nwr/shop=supermarket,convenience,mall,motorcycle,motorcycle_repair',
      'nwr/craft=motorcycle_repair', 'nwr/leisure=park,garden,nature_reserve', 'n/natural=peak,volcano,waterfall,cave_entrance,beach,bay,cape,hot_spring,spring,saddle',
      'w/natural=beach,bay,water', 'r/natural=water,bay', 'nwr/waterway=waterfall', 'n/mountain_pass=yes', 'n/railway=station,halt', 'nwr/aeroway=aerodrome'],
    streets: ['w/highway'],
    houses: ['nwr/addr:housenumber'],
    // provinces, districts, wards: since the 2025 merges some towns exist only as these
    admin: ['r/boundary=administrative'],
  }
  for (const [name, filters] of Object.entries(osm)) {
    const seq = `${WORK}/${name}.geojsonseq`
    if (existsSync(seq)) continue
    run('osmium', ['tags-filter', SOURCE, ...filters, '-o', `${WORK}/${name}.osm.pbf`, '--overwrite'])
    if (name === 'streets') {
      // named ones only (tags-filter ORs its expressions, so a second pass)
      run('osmium', ['tags-filter', `${WORK}/streets.osm.pbf`, 'w/name', '-o', `${WORK}/streets-named.osm.pbf`, '--overwrite'])
      run('mv', [`${WORK}/streets-named.osm.pbf`, `${WORK}/streets.osm.pbf`])
    }
    run('osmium', ['export', `${WORK}/${name}.osm.pbf`, '-f', 'geojsonseq', '-o', seq, '--overwrite'])
  }

  // places first: they label everything else
  const places = []
  for await (const f of features(`${WORK}/places.geojsonseq`)) {
    const t = f.properties
    const name = t['name:vi'] || t.name
    if (!name || foreign(name)) continue
    const kind = osmKind(t)
    if (kind === null) continue
    const c = center(f.geometry)
    if (!c || !inBox(c)) continue
    const k = K[kind]
    places.push({ name, kind: k, lat: c[0], lon: c[1], famous: !!t.wikidata })
    if (k >= K['Tỉnh, thành phố'] && k <= K['Thôn, ấp, khu phố']) addArea(k, name, c[0], c[1])
  }
  for await (const f of features(`${WORK}/admin.geojsonseq`)) {
    const t = f.properties
    const name = t['name:vi'] || t.name
    const level = Number(t.admin_level)
    // borders are mapped as admin relations too ("Ranh giới Khánh Hòa - Lâm Đồng")
    if (!name || foreign(name) || !(level === 4 || level === 6 || level === 8) || fold(name).startsWith('ranh gioi')) continue
    const c = center(f.geometry)
    if (!c || !inBox(c)) continue
    const f0 = fold(name)
    const kind =
      level === 4 ? 'Tỉnh, thành phố'
      : level === 8 ? 'Phường, xã'
      : f0.startsWith('thanh pho') ? 'Thành phố'
      : f0.startsWith('thi xa') ? 'Thị xã, thị trấn'
      : f0.startsWith('phuong') || f0.startsWith('xa ') ? 'Phường, xã'
      : 'Quận, huyện'
    const k = K[kind]
    places.push({ name, kind: k, lat: c[0], lon: c[1], admin: true })
    // wards label what lies around them; provinces label cities
    if (k === K['Phường, xã'] || k === K['Tỉnh, thành phố']) addArea(k, name, c[0], c[1])
  }
  console.log('OSM places, sights and admin areas', places.length)

  // Overture, minus places OSM already has nearby under the same name
  const seen = new Set(places.map((p) => `${fold(p.name)}|${Math.round(p.lat / DUP_DEG)}|${Math.round(p.lon / DUP_DEG)}`))
  let overture = 0
  for await (const r of features(overtureFile)) {
    const key = `${fold(r.name)}|${Math.round(r.lat / DUP_DEG)}|${Math.round(r.lon / DUP_DEG)}`
    if (seen.has(key)) continue
    seen.add(key)
    places.push({ name: r.name, kind: K[OVERTURE_KINDS[r.cat] || ''], lat: r.lat, lon: r.lon })
    overture++
  }
  console.log('Overture places', overture)

  // streets: one entry per name per ~1 km, at the middle of its first piece there
  const streets = new Map()
  for await (const f of features(`${WORK}/streets.geojsonseq`)) {
    const t = f.properties
    const name = t['name:vi'] || t.name
    if (!name || f.geometry.type !== 'LineString') continue
    const c = center(f.geometry)
    if (!c || !inBox(c)) continue
    const key = `${fold(name)}|${Math.round(c[0] * 100)}|${Math.round(c[1] * 100)}`
    if (!streets.has(key)) streets.set(key, { name, lat: c[0], lon: c[1] })
  }
  console.log('streets', streets.size)

  const houses = []
  for await (const f of features(`${WORK}/houses.geojsonseq`)) {
    const t = f.properties
    const number = t['addr:housenumber']
    const street = t['addr:street']
    if (!number || !street) continue
    const c = center(f.geometry)
    if (!c || !inBox(c)) continue
    houses.push({ street, number: String(number), lat: c[0], lon: c[1] })
  }
  console.log('house numbers', houses.length)

  // top.json: provinces, cities, towns, famous sights
  const top = []
  const rest = []
  for (const p of places) {
    // every admin area too: a name like "Vũng Tàu" is now a ward of Hồ Chí Minh City
    const big = (p.kind && KINDS[p.kind][1] >= 5) || p.admin
    const famous = p.famous && SIGHTS.has(KINDS[p.kind][0])
    ;(big || famous ? top : rest).push(p)
  }

  const areaTable = (list) => {
    const index = new Map()
    const a = []
    const idx = (label) => {
      if (!label) return -1
      if (!index.has(label)) {
        index.set(label, a.length)
        a.push(label)
      }
      return index.get(label)
    }
    return { a, idx }
  }

  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(`${OUT}/l`, { recursive: true })
  {
    const { a, idx } = areaTable()
    const p = top.map((x) => [x.name, x.kind, int5(x.lat), int5(x.lon), idx(areaLabel(x.lat, x.lon, x.name, x.kind))])
    writeFileSync(`${OUT}/top.json`, JSON.stringify({ a, p }))
    console.log('top', p.length)
  }

  // three quadtrees, as dense as each kind is: places (shops are thick in a city, a leaf
  // there is a few km), streets (sparser, a leaf covers a district), house numbers
  // (fetched only for a query with a number)
  const leaves = { p: [], s: [], h: [] }
  const split = (items, w, s, size, depth, key) => {
    if (!items.length) return
    if (items.length > LEAF_MAX && depth < MAX_DEPTH) {
      const h = size / 2
      const parts = [[], [], [], []]
      for (const it of items) parts[(it.x.lat >= s + h ? 2 : 0) + (it.x.lon >= w + h ? 1 : 0)].push(it)
      parts.forEach((part, q) => split(part, w + (q & 1) * h, s + (q >> 1) * h, h, depth + 1, key + q))
      return
    }
    const { a, idx } = areaTable()
    const leaf = { a, p: [], s: [], h: [] }
    for (const { t, x } of items) {
      if (t === 'p') leaf.p.push([x.name, x.kind, int5(x.lat), int5(x.lon), idx(areaLabel(x.lat, x.lon, x.name, x.kind))])
      else if (t === 's') leaf.s.push([x.name, int5(x.lat), int5(x.lon), idx(areaLabel(x.lat, x.lon, x.name))])
      else leaf.h.push([x.street, x.number, int5(x.lat), int5(x.lon)])
    }
    for (const t of ['p', 's', 'h']) if (!leaf[t].length) delete leaf[t]
    writeFileSync(`${OUT}/l/${key}.json`, JSON.stringify(leaf))
    leaves[key[0]].push([key, +w.toFixed(5), +s.toFixed(5), +(w + size).toFixed(5), +(s + size).toFixed(5)])
  }
  const trees = {
    p: rest.map((x) => ({ t: 'p', x })),
    s: [...streets.values()].map((x) => ({ t: 's', x })),
    h: houses.map((x) => ({ t: 'h', x })),
  }
  for (const [t, all] of Object.entries(trees)) {
    const roots = new Map()
    for (const it of all) {
      const k = `${t}${Math.floor(it.x.lon / ROOT_DEG)}_${Math.floor(it.x.lat / ROOT_DEG)}_`
      if (!roots.has(k)) roots.set(k, [])
      roots.get(k).push(it)
    }
    for (const [k, items] of roots) {
      const [gx, gy] = k.slice(1).split('_').map(Number)
      split(items, gx * ROOT_DEG, gy * ROOT_DEG, ROOT_DEG, 0, k)
    }
  }
  writeFileSync(`${OUT}/index.json`, JSON.stringify({ built: new Date().toISOString().slice(0, 10), release, kinds: KINDS, leaves }))
  console.log('leaves', leaves.p.length, leaves.s.length, leaves.h.length)
}

main()

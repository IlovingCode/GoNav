// Our own place search over the files from scripts/build-search.mjs (no Nominatim).
//
// A query is matched word by word with the tones dropped ("da lat" finds Đà Lạt), each
// word a prefix of a word in the name or its area. Generic words (phường, quận, đường,
// P., Q., TP…) help when they match but are not required. A leading house number
// ("123 Trần Hưng Đạo") looks the street up, then the number on it: the house itself
// when OSM has it, else a guess between the nearest numbers on the same side, else the
// street.

// lower case, no tones, đ -> d, anything else -> spaces
export function fold(s) {
  return String(s || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

const words = (s) => (s ? fold(s).split(' ') : [])
// lower case words keeping the tones: "phở" and "phố" (as in thành phố) fold alike
const toned = (s) => (s ? s.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ') : [])

// folded word -> as typed, for the words typed with tones
function tonesOf(query) {
  const out = new Map()
  for (const t of toned(query)) if (fold(t) !== t) out.set(fold(t), t)
  return out
}

// words of an administrative title ("Thành phố Đà Lạt", "Phường 1"): a name is also
// the same name without them
const ADMIN = new Set(['thanh', 'pho', 'tp', 'tinh', 'thi', 'xa', 'tran', 'huyen', 'quan', 'phuong'])

const NONE = new Set()

// matched if present, never required
const OPTIONAL = new Set(['p', 'q', 'tp', 'tx', 'tt', 'h', 'd', 'so', 'duong', 'phuong', 'quan', 'huyen', 'xa', 'tinh', 'thanh', 'pho', 'thi', 'o', 'tai', 'gan'])

// "123/4B Trần Hưng Đạo, P.10" -> { number: '123/4b', words: ['tran', 'hung', 'dao', 'p', '10'] }
export function parseQuery(q) {
  // "123/4" kept as one word through fold ("zz": no Vietnamese word has it)
  const all = words(String(q || '').replace(/(\d)\s*\/\s*(\d)/g, '$1zz$2'))
  if (all[0] === 'so' && /^\d/.test(all[1] || '')) all.shift()
  let number = null
  const m = /^(\d+[a-z]?(?:zz\d+[a-z]?)*)$/.exec(all[0] || '')
  if (m && all.length > 1) {
    number = m[1].replace(/zz/g, '/')
    all.shift()
  }
  return { number, words: all.map((w) => w.replace(/zz/g, '')) }
}

// one leaf or top.json as fetched -> items with their words, kept by the caller.
// kinds: index.json's [[label, weight]]; the label's words match too ("cây xăng").
export function prepare(raw, kinds = []) {
  // Memory: one folded string per item (" khach san doi thong "), and one per area and
  // kind shared by the items of that area; words and the toned form are taken from these
  // only while matching (a city's ~50,000 items held as word arrays took ~60 MB)
  const label = (kind) => (kind < 0 ? 'đường' : (kinds[kind] || [''])[0])
  const shared = new Map()
  const around = (a, kind) => {
    const key = `${a}|${kind}`
    if (!shared.has(key)) {
      const area = a >= 0 ? raw.a[a] : ''
      shared.set(key, { area, f: ` ${fold(area)} ${fold(label(kind))} `, toned: ` ${toned(area).join(' ')} ${toned(label(kind)).join(' ')} ` })
    }
    return shared.get(key)
  }
  const items = []
  for (const [name, kind, lat, lon, a] of raw.p || []) {
    items.push({ name, kind, lat: lat / 1e5, lon: lon / 1e5, at: around(a, kind), f: ` ${fold(name)} `, street: false })
  }
  for (const [name, lat, lon, a] of raw.s || []) {
    items.push({ name, kind: -1, lat: lat / 1e5, lon: lon / 1e5, at: around(a, -1), f: ` ${fold(name)} `, street: true })
  }
  const houses = (raw.h || []).map(([street, number, lat, lon]) => ({
    street: fold(street),
    number: fold(number).replace(/ /g, '/'),
    lat: lat / 1e5,
    lon: lon / 1e5,
  }))
  return { items, houses }
}

// an item's area label (for results)
const areaOf = (it) => it.at.area
// its name's words without an administrative title ("Thành phố Đà Lạt" -> da lat)
const coreWords = (it) => it.f.trim().split(' ').filter((x) => x && !ADMIN.has(x))

function km(a, b) {
  const k = Math.cos((a[0] * Math.PI) / 180)
  return Math.hypot(a[0] - b[0], (a[1] - b[1]) * k) * 111
}

// how well `item` matches the query words, 0 = not at all. Generic words are optional
// unless the query is only those ("phở" folds to "pho", as in "thành phố").
function match(item, qwords, tones) {
  const optional = qwords.some((w) => !OPTIONAL.has(w)) ? OPTIONAL : NONE
  let score = 0
  let required = 0
  let tonedCheck = null
  for (const w of qwords) {
    // a short word must match whole: "pho" (phở) is not the start of "phong"
    const key = w.length < 4 ? ` ${w} ` : ` ${w}`
    const inName = item.f.includes(key)
    const inArea = !inName && item.at.f.includes(key)
    if (inName) score += item.f.includes(` ${w} `) ? 3 : 2
    else if (inArea) score += 1
    else if (!optional.has(w)) {
      // "dalat" for "Đà Lạt": the name's words run together
      const joined = qwords.length === 1 ? coreWords(item).join('') : ''
      if (joined && joined === w) score += 9
      else if (joined && w.length >= 4 && joined.startsWith(w)) score += 2
      else return 0
    }
    if (!optional.has(w)) required++
    // typed with tones, a short word must match them too: "phở" is not "phố"
    const t = w.length < 4 && tones && tones.get(w)
    if (t && (inName || inArea)) (tonedCheck = tonedCheck || []).push([t, optional.has(w)])
  }
  if (!required) return 0
  if (tonedCheck) {
    const all = ` ${toned(item.name).join(' ')}${item.at.toned}`
    for (const [t, opt] of tonedCheck) if (!opt && !all.includes(` ${t} `)) return 0
  }
  const q = qwords.filter((w) => !optional.has(w)).join(' ')
  const name = coreWords(item).join(' ')
  if (name === q) score += 6
  else if (name.startsWith(q)) score += 3
  return score
}

// kinds: index.json's [[label, weight]]; center: [lat, lon] or null
function rank(sources, qwords, kinds, center, streetsOnly, tones) {
  const out = []
  for (const src of sources) {
    for (const it of src.items) {
      if (streetsOnly && !it.street) continue
      const m = match(it, qwords, tones)
      if (!m) continue
      const weight = it.street ? 1 : (kinds[it.kind] || [])[1] || 0
      const dist = center ? km(center, [it.lat, it.lon]) : 0
      // a town or ward far away is still what a name usually means; a shop rarely
      const far = Math.log10(1 + dist) * (weight >= 3 ? 1 : 2)
      out.push({ it, score: m * 2 + weight - far, dist })
    }
  }
  out.sort((a, b) => b.score - a.score)
  return out
}

const numberOf = (n) => parseInt(n, 10)

// The house `number` on the street of `hit`: exact, interpolated, or null
function findHouse(number, hit, sources) {
  const street = fold(hit.it.name)
  const near = []
  for (const src of sources) {
    for (const h of src.houses) {
      if (h.street === street && km([h.lat, h.lon], [hit.it.lat, hit.it.lon]) < 5) near.push(h)
    }
  }
  const exact = near.find((h) => h.number === number)
  if (exact) return { lat: exact.lat, lon: exact.lon, exact: true }
  const n = numberOf(number)
  if (!(n > 0)) return null
  // Vietnamese streets: odd numbers on one side, even on the other
  const side = near.filter((h) => numberOf(h.number) % 2 === n % 2 && numberOf(h.number) > 0)
  let below = null
  let above = null
  for (const h of side) {
    const v = numberOf(h.number)
    if (v < n && (!below || v > numberOf(below.number))) below = h
    if (v > n && (!above || v < numberOf(above.number))) above = h
  }
  if (below && above && numberOf(above.number) - numberOf(below.number) <= 200) {
    const t = (n - numberOf(below.number)) / (numberOf(above.number) - numberOf(below.number))
    return { lat: below.lat + (above.lat - below.lat) * t, lon: below.lon + (above.lon - below.lon) * t, exact: false }
  }
  const one = below && n - numberOf(below.number) <= 10 ? below : above && numberOf(above.number) - n <= 10 ? above : null
  return one ? { lat: one.lat, lon: one.lon, exact: false } : null
}

const detail = (it, kinds) => [it.street ? 'Đường' : (kinds[it.kind] || [''])[0], areaOf(it)].filter(Boolean).join(' · ')

// The street a query with a house number is about, or null: its house-number leaves
// are loaded before search() looks the number up
export function streetFor(query, sources, kinds, center) {
  const { number, words: qwords } = parseQuery(query)
  if (!number || !qwords.length) return null
  const hit = rank(sources, qwords, kinds, center, true, tonesOf(query))[0]
  return hit ? [hit.it.lat, hit.it.lon] : null
}

// -> [{ name, detail, lat, lon }], best first
export function search(query, sources, kinds, center, limit = 8) {
  const { number, words: qwords } = parseQuery(query)
  if (!qwords.length) return []
  const tones = tonesOf(query)
  if (number) {
    const streets = rank(sources, qwords, kinds, center, true, tones)
    if (streets.length) {
      const hit = streets[0]
      const house = findHouse(number, hit, sources)
      const name = `${number} ${hit.it.name}`
      if (house) {
        return [{ name, detail: [house.exact ? 'Số nhà' : 'Số nhà (ước tính)', areaOf(hit.it)].filter(Boolean).join(' · '), lat: house.lat, lon: house.lon }]
      }
      return [{ name: hit.it.name, detail: ['Không có dữ liệu số nhà, chỉ tới đường', areaOf(hit.it)].filter(Boolean).join(' · '), lat: hit.it.lat, lon: hit.it.lon }]
    }
  }
  let words2 = number ? [number.split('/')[0], ...qwords] : qwords
  let hits = rank(sources, words2, kinds, center, false, tones)
  // nothing for all the words: drop the last ones, which are most often an old or
  // differently written area ("Phạm Văn Đồng, Thủ Đức")
  while (!hits.length && words2.length > 1 && words2.length > Math.ceil(qwords.length / 2)) {
    words2 = words2.slice(0, -1)
    hits = rank(sources, words2, kinds, center, false, tones)
  }
  const seen = new Set()
  const out = []
  for (const { it } of hits) {
    // one result per name and place (a street comes in pieces, ~1 km each)
    const grid = it.street ? 20 : 50
    const key = `${fold(it.name)}|${Math.round(it.lat * grid)}|${Math.round(it.lon * grid)}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ name: it.name, detail: detail(it, kinds), lat: it.lat, lon: it.lon })
    if (out.length >= limit) break
  }
  return out
}

// Cities and provinces of top.json named in the query ("homestay Đà Lạt" -> Đà Lạt), the
// most important first: their surroundings are searched too. The name (without "Thành
// phố", "Tỉnh"…) must appear in the query as a whole, words in a row.
export function placesNamed(query, top, kinds, max = 2) {
  const q = ` ${parseQuery(query).words.join(' ')} `
  return top.items
    .filter((it) => {
      const own = coreWords(it)
      return own.length && (kinds[it.kind] || [])[1] >= 6 && q.includes(` ${own.join(' ')} `)
    })
    .sort((a, b) => kinds[b.kind][1] - kinds[a.kind][1])
    .slice(0, max)
}

// Leaves to load around `center`: nearest first, until about `maxItems` are covered or
// `maxKm` is reached. leaves: index.json's [[key, w, s, e, n]]; counts unknown, so the
// count of leaves stands in (each holds up to LEAF_MAX).
export function leavesNear(leaves, center, maxLeaves = 12, maxKm = 60) {
  const [lat, lon] = center
  const dist = ([, w, s, e, n]) => km([Math.min(Math.max(lat, s), n), Math.min(Math.max(lon, w), e)], [lat, lon])
  return leaves
    .map((l) => ({ key: l[0], d: dist(l) }))
    .filter((l) => l.d <= maxKm)
    .sort((a, b) => a.d - b.d)
    .slice(0, maxLeaves)
    .map((l) => l.key)
}

// The whole search: `file(path)` gives index.json as is, and top.json or l/<key>.json
// prepared (prepare()). `here`: the rider's last [lat, lon], or null.
export async function findPlaces(query, here, file) {
  const [index, top] = await Promise.all([file('index.json'), file('top.json')])
  const named = placesNamed(query, top, index.kinds)
  const centers = [...named.map((it) => [it.lat, it.lon]), ...(here ? [here] : [])]
  const center = centers[0] || null
  const load = async (keys) =>
    (await Promise.all([...new Set(keys)].map((k) => file(`l/${k}.json`).catch(() => null)))).filter(Boolean)
  // place leaves are small where shops are dense (a city: a few km each), so take a fair number
  const sources = [
    top,
    ...(await load(centers.flatMap((c, i) => [...leavesNear(index.leaves.p, c, i === 0 ? 24 : 8), ...leavesNear(index.leaves.s, c, 6)]))),
  ]
  // "123 Trần Hưng Đạo": the house numbers around that street too
  const street = streetFor(query, sources, index.kinds, center)
  if (street) sources.push(...(await load(leavesNear(index.leaves.h, street, 4, 5))))
  return search(query, sources, index.kinds, center)
}

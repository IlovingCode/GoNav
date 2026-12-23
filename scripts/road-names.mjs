// Road centerlines for street-name labels, built with the map tiles (build-tiles.mjs).
//
// OSM draws a road as its centerline, but in many pieces (cut at junctions, bridges, lane
// changes). Pieces with the same label text that meet end to end are joined into chains,
// the chains are cut where they bend sharply (a label can't follow a hairpin or an L
// corner), and long stretches are cut into ~1 km parts. The watch later picks a few of
// these and lays the letters along them itself.

import { distance, simplify, toXY } from '../shared/geo.js'

// a corner this sharp at one point ends a stretch
const CORNER_DEG = 40
// ...as does turning this much within BEND_WINDOW_M (a hairpin made of gentle steps)
const BEND_DEG = 50
const BEND_WINDOW_M = 30
// stretches shorter than this carry no label; longer ones are cut into ~PART_M parts
const MIN_M = 80
const PART_M = 1000
const SIMPLIFY_M = 5

// Zoom steps (1-4, near to far) a label shows at, by its road: route number first
// (quốc lộ, cao tốc everywhere; đường tỉnh, đường huyện less far out), else the class
const REF_STEPS = { QL: 4, CT: 4, 'ĐT': 3, DT: 3, 'ĐH': 2, DH: 2 }
const CLASS_STEPS = { m: 4, p: 3, s: 2, t: 2, u: 1, k: 1 }

// "QL.20;CT.01" -> { prefix: 'QL', short: 'QL20' } (the first number)
export function parseRef(ref) {
  const first = String(ref || '').split(';')[0].trim()
  const m = /^([A-ZĐa-zđ]+)\.?\s*([0-9A-Za-z]+)/.exec(first)
  if (!m) return null
  const prefix = m[1].toUpperCase().replace('đ', 'Đ')
  return { prefix, short: `${prefix}${m[2]}`, number: m[2] }
}

// "Đường Lê Lợi" -> "Lê Lợi", "Phố Hàng Bạc" -> "Hàng Bạc": on the map the word says
// nothing (it is on the road) and costs room; "Quốc lộ", "Đèo", "Cầu", "Hẻm" stay
export function shortName(name) {
  const rest = String(name).replace(/^\s*(đường|phố)\s+/i, '')
  return rest.trim() ? rest : name
}

// What a road's label says and the farthest zoom step it shows at; null = no label.
// Only named roads get one: a route number alone (an unnamed stretch of QL20) doesn't.
export function labelOf({ name: full, ref, cls }) {
  if (!full) return null
  const name = shortName(full)
  const r = parseRef(ref)
  const step = Math.max((r && REF_STEPS[r.prefix]) || 0, CLASS_STEPS[cls] || 1)
  const big = r && (r.prefix === 'QL' || r.prefix === 'CT')
  // "Nguyễn Văn Linh · QL5"; not "Quốc lộ 20 · QL20"
  const text = big && !new RegExp(`(^|\\D)${r.number}(\\D|$)`).test(name) ? `${name} · ${r.short}` : name
  return { text, step }
}

// Join pieces ([lat, lon][], same label) that meet end to end into chains
export function stitch(lines) {
  const key = (p) => `${p[0]},${p[1]}`
  const ends = new Map()
  const add = (k, i) => (ends.get(k) || ends.set(k, []).get(k)).push(i)
  lines.forEach((l, i) => {
    add(key(l[0]), i)
    add(key(l[l.length - 1]), i)
  })
  const used = new Uint8Array(lines.length)
  // the other piece at this point, if exactly two meet here (the road just goes on, no
  // fork or junction) and it isn't used yet
  const next = (p) => {
    const at = ends.get(key(p))
    if (at.length !== 2) return -1
    const j = used[at[0]] ? at[1] : at[0]
    return used[j] ? -1 : j
  }
  const chains = []
  for (let i = 0; i < lines.length; i++) {
    if (used[i]) continue
    used[i] = 1
    let chain = lines[i].slice()
    for (let j = next(chain[chain.length - 1]); j >= 0; j = next(chain[chain.length - 1])) {
      used[j] = 1
      const l = key(lines[j][0]) === key(chain[chain.length - 1]) ? lines[j] : lines[j].slice().reverse()
      chain = chain.concat(l.slice(1))
    }
    for (let j = next(chain[0]); j >= 0; j = next(chain[0])) {
      used[j] = 1
      const l = key(lines[j][lines[j].length - 1]) === key(chain[0]) ? lines[j] : lines[j].slice().reverse()
      chain = l.slice(0, -1).concat(chain)
    }
    chains.push(chain)
  }
  return chains
}

// Cut a chain where it bends sharply: at a corner, or where it turns a lot within a
// short way (hairpins on passes). -> stretches sharing their end points
export function cutAtBends(chain) {
  if (chain.length < 3) return [chain]
  const o = chain[0]
  const xy = chain.map((p) => toXY(o, p))
  const heading = (a, b) => (Math.atan2(xy[b][1] - xy[a][1], xy[b][0] - xy[a][0]) * 180) / Math.PI
  const turnAt = (i) => {
    const d = heading(i, i + 1) - heading(i - 1, i)
    return Math.abs(((d + 540) % 360) - 180)
  }
  const out = []
  let start = 0
  let recent = [] // [meters along, turn] within the window
  let along = 0
  for (let i = 1; i < chain.length - 1; i++) {
    along += Math.hypot(xy[i][0] - xy[i - 1][0], xy[i][1] - xy[i - 1][1])
    const turn = turnAt(i)
    recent.push([along, turn])
    // (half a meter of slack: points exactly BEND_WINDOW_M back count)
    recent = recent.filter(([at]) => along - at < BEND_WINDOW_M + 0.5)
    const windowTurn = recent.reduce((s, [, t]) => s + t, 0)
    if (turn > CORNER_DEG || windowTurn > BEND_DEG) {
      out.push(chain.slice(start, i + 1))
      start = i
      recent = []
    }
  }
  out.push(chain.slice(start))
  return out
}

const lengthOf = (pts) => {
  let s = 0
  for (let i = 1; i < pts.length; i++) s += distance(pts[i - 1], pts[i])
  return s
}

// A stretch longer than PART_M -> about equal parts, cut at interpolated points
export function splitLong(pts) {
  const total = lengthOf(pts)
  const n = Math.max(1, Math.round(total / PART_M))
  if (n === 1) return [pts]
  const step = total / n
  const parts = []
  let cur = [pts[0]]
  let along = 0
  let target = step
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]
    const b = pts[i]
    const d = distance(a, b)
    while (parts.length < n - 1 && along + d >= target) {
      const k = (target - along) / (d || 1)
      const p = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]
      cur.push(p)
      parts.push(cur)
      cur = [p]
      target += step
    }
    cur.push(b)
    along += d
  }
  parts.push(cur)
  return parts
}

// roads: [{ name, ref, cls, points: [lat, lon][] }] -> [{ text, step, points }]
export function labelLines(roads) {
  const groups = new Map()
  for (const r of roads) {
    const label = labelOf(r)
    if (!label) continue
    const g = groups.get(label.text) || groups.set(label.text, { step: 0, lines: [] }).get(label.text)
    g.step = Math.max(g.step, label.step)
    g.lines.push(r.points)
  }
  const out = []
  for (const [text, { step, lines }] of groups) {
    for (const chain of stitch(lines)) {
      for (const stretch of cutAtBends(chain)) {
        if (lengthOf(stretch) < MIN_M) continue
        for (const part of splitLong(stretch)) out.push({ text, step, points: simplify(part, SIMPLIFY_M) })
      }
    }
  }
  return out
}

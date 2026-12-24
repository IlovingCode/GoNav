import { BaseSideService } from '@zeppos/zml/base-side'
import { parseCoords, placeId } from '../shared/coords.js'
import { extractUrl, isFullMapsUrl, isGoogleMapsUrl, parseDirectionsUrl } from '../shared/gmaps.js'
import { decodeCoords, decodeSteps } from '../shared/route.js'
import { cumulative } from '../shared/geo.js'
import { instruction } from '../shared/text.js'
import { fetchRoute, fetchSpeedLimits } from './routing.js'
import { findPlaces, prepare } from '../shared/search.js'
import { tilesAlong, TILE_Z } from '../shared/tiles.js'
import { buildCellFrom, projectTileData, tilesForCell } from '../shared/cells.js'
import { findCrossings, roadAhead } from '../shared/crossings.js'
import { decodeTileData } from '../shared/water.js'
import { tileOf } from '../shared/mvt.js'

// Settings keys shared with setting/index.js. Values are JSON strings.
//   dest           {name, detail, lat, lon, id, stops?}   chosen destination, or
//                  {free: true, name} to ride without one (map only);
//                  stops = [{lat, lon, name, via?}] from a Google Maps link, destination last
//   query          {q, t}                          search request from settings
//   results        place[]                         search results shown in settings
//   searchStatus   string
//   vehicle        'motorbike' | 'car'             default motorbike: routing and speed limits
//   avoidMotorway  'true' | 'false'                motorbike, default true (they can't use cao tốc)
//   carAvoidMotorway 'true' | 'false'              car, default false
//   lastPos        [lat, lon]                      last watch position
//   speedAlert     'true' | 'false'                default true: speed limit sign + vibration
//   theme          'auto' | 'light' | 'dark'       default auto: map colours by the sun
//   vibes          {turnSoon, turnNow, overspeed, offRoute}: scene name or 'OFF' each
//                  (shared/haptics.js); missing ones use the defaults
//   mapTilt        degrees, -60..60                 travel direction drawn turned clockwise from up
//   frames         '1' '2' '4' '8' '16'            default 4: map frames a second (moving + easing)
//   steps          {at, steps: [{i, t, d}]}        the route's steps (index, text, meters from
//                  its start) for the settings list; at: when it was computed
//   preview        {at, i, t}                      a step tapped in that list, shown on the watch
//   mode           'nav' | 'preview'               watch follows the rider, or shows a step (paused)
//   zoom           'auto' | '0.5' '1' '1.5' '2' '3'  meters per px fixed, or by the speed
//   screen         'map' | 'guide'                 navigating: the map, or the turn arrow alone
//   valhallaUrl    string                          own Valhalla server; empty: the public one

function readJSON(settings, key, fallback) {
  try {
    const v = settings.getItem(key)
    return v ? JSON.parse(v) : fallback
  } catch (e) {
    return fallback
  }
}

// where scripts/build-tiles.mjs output is served: the gh-pages branch of the GitHub repo
// (scripts/publish-tiles.sh). For local testing: python3 -m http.server 8765 --bind 0.0.0.0
// in the project and 'http://<mac on the same Wi-Fi>:8765/data/tiles'
const TILE_HOST = 'https://raw.githubusercontent.com/IlovingCode/GoNav/gh-pages/tiles'
// our own place search (scripts/build-search.mjs), published next to the tiles
const SEARCH_HOST = TILE_HOST.replace(/\/tiles$/, '/search')
// search files kept in memory between searches
const SEARCH_CACHE = 40
// parallel tile downloads
const TILE_FETCHES = 6
// one Bluetooth reply carries about this much cell JSON at most: the watch parses it on
// the thread that draws the map, and the parsed reply briefly needs ~5x its size in
// memory, so replies stay small
const TILE_REPLY_BYTES = 16000

AppSideService(
  BaseSideService({
    onRequest(req, res) {
      if (req.method === 'cells') {
        // draw-ready map cells (shared/cells.js) in the watch's route frame (origin = the
        // route's first point), in key order, up to TILE_REPLY_BYTES per reply. Keys left
        // out are simply asked for again.
        const { origin, keys = [] } = req.params || {}
        this.getCells(origin, keys, TILE_REPLY_BYTES).then((cells) => res(null, { cells }))
        return
      }
      if (req.method === 'crossings') {
        // named roads crossing the route section the watch sent (its next few km)
        this.getCrossings(req.params || {}).then(
          (result) => res(null, result),
          () => res(null, { crossings: [] }),
        )
        return
      }
      if (req.method === 'prefs') {
        // the watch just opened, following the rider
        this.settings.setItem('mode', 'nav')
        res(null, this.prefs())
        return
      }
      if (req.method !== 'route') return
      this.route(req.params || {}).then(
        (result) => res(null, result),
        (e) => res(null, { error: e.message || 'Lỗi tính đường' }),
      )
    },

    // stopsPassed: stops of the trip already behind the rider (reported by the watch)
    async route({ from, have, stopsPassed }) {
      const settings = this.settings
      if (from) settings.setItem('lastPos', JSON.stringify(from))
      const dest = readJSON(settings, 'dest', null)
      // no destination (never picked, or the trip was ended in the settings): the watch
      // drops any route it still holds
      if (!dest || dest.free) settings.setItem('steps', '')
      if (!dest) return { noDest: true, error: 'Chưa chọn điểm đến. Mở app Zepp › cài đặt của app' }
      // free ride picked in the settings: the watch shows the map around the rider
      if (dest.free) return { free: true }

      const car = settings.getItem('vehicle') === 'car'
      const avoid = car ? settings.getItem('carAvoidMotorway') === 'true' : settings.getItem('avoidMotorway') !== 'false'
      const id = `${dest.id}|${car ? 'c' : ''}${avoid ? 'a' : 'm'}|v`
      if (have === id) return { unchanged: true }

      const stops = dest.stops || [{ lat: dest.lat, lon: dest.lon, name: dest.name }]
      const offset = Math.min(Math.max(0, stopsPassed || 0), stops.length - 1)
      const fetch = (o) => this.fetch(o)
      const server = settings.getItem('valhallaUrl')
      const route = await fetchRoute(fetch, from, stops.slice(offset), avoid, offset, server, car)
      if (settings.getItem('speedAlert') !== 'false') {
        try {
          route.v = await fetchSpeedLimits(fetch, decodeCoords(route.c), server, car)
        } catch (e) {
          // navigation works without limits
        }
      }
      // fetch every map tile along this route now, while the phone has signal, so the
      // watch can keep asking for them over Bluetooth further on
      this.getTiles(tilesAlong(decodeCoords(route.c)).map((t) => t.key)).catch(() => {})
      // `at` tells this computation apart from a reroute to the same destination (same id)
      const at = Date.now()
      this.saveSteps(route, at)
      return { route: { id, at, dest: dest.name, ...route } }
    },

    // The route's steps for the list in the settings, each with how far it is from where
    // the route starts; tapping one shows it on the watch ('preview')
    saveSteps(route, at) {
      const cum = cumulative(decodeCoords(route.c))
      const steps = decodeSteps(route.s)
        .map((st, i) => ({ i, t: instruction(st), d: Math.round(cum[Math.min(st.idx, cum.length - 1)]), type: st.type }))
        .filter((st) => st.type !== 'depart')
        .map(({ i, t, d }) => ({ i, t, d }))
      this.settings.setItem('steps', JSON.stringify({ at, steps }))
      // a new route on the watch follows the rider
      this.settings.setItem('mode', 'nav')
    },

    // cells built from the z14 tiles under them, remembered per route frame
    // Cells for `keys` in order, built one at a time until they fill `budget` bytes of
    // JSON (at least one): nothing past what fits in the reply is built
    async getCells(origin, keys, budget) {
      if (!this.cellCache || this.cellOrigin !== String(origin)) {
        this.cellCache = new Map()
        // z14 tiles decoded and projected into this frame, shared by the cells over them
        this.projectedTiles = new Map()
        this.cellOrigin = String(origin)
      }
      const out = {}
      let size = 0
      for (const key of keys) {
        if (!this.cellCache.has(key)) {
          const tileKeys = tilesForCell(origin, key, TILE_Z)
          const tiles = await this.getTiles(tileKeys)
          // a tile that failed to download (offline): don't remember an incomplete cell
          if (tileKeys.some((k) => tiles[k] === undefined)) continue
          const projected = []
          for (const k of tileKeys) {
            if (!tiles[k]) continue
            if (!this.projectedTiles.has(k)) this.projectedTiles.set(k, projectTileData(origin, tiles[k]))
            projected.push(this.projectedTiles.get(k))
          }
          const cell = buildCellFrom(key, projected)
          cell.size = JSON.stringify(cell).length
          this.cellCache.set(key, cell)
        }
        const cell = this.cellCache.get(key)
        if (size && size + cell.size > budget) break
        // (the street-name lines stay here: the watch gets names as crossings)
        out[key] = { a: cell.a, l: cell.l, r: cell.r }
        size += cell.size
      }
      return out
    },

    // tile JSON objects by key, from memory or the tile server, a few downloads at once;
    // null = no tile there, undefined = couldn't download it
    async getTiles(keys) {
      if (!this.tileCache) this.tileCache = new Map()
      const out = {}
      let next = 0
      const worker = async () => {
        while (next < keys.length) {
          const key = keys[next++]
          out[key] = await this.tile(key)
        }
      }
      await Promise.all(Array.from({ length: TILE_FETCHES }, worker))
      return out
    },

    tile(key) {
      const cache = this.tileCache
      if (cache.has(key)) return cache.get(key)
      const p = this.fetch({ url: `${TILE_HOST}/${TILE_Z}/${key}.json`, method: 'GET' })
        .then((res) => {
          // no tile there: nothing mapped, or outside the built regions
          if (res.status === 404) return null
          const body = typeof res.body === 'string' ? JSON.parse(res.body) : res.body
          if (!body || !Array.isArray(body.l)) throw new Error('not a tile')
          return body
        })
        .catch(() => {
          // offline or a bad answer: forget it, so a later ask can try again
          cache.delete(key)
          return undefined
        })
      cache.set(key, p)
      return p
    },

    // Named roads crossing a route section: { pts: [lat, lon][], from: meters along the
    // route at pts[0] } -> { crossings: [{ along, text, step, at, road }], to }, in order,
    // as many as fit a reply; `to` is how far along they are complete.
    // Free ride, { pos, heading }: the same along the named road being ridden, from the
    // rider onwards (shared/crossings.js roadAhead), with `road` its name (null: not on one)
    async getCrossings({ pts = [], from = 0, pos, heading }) {
      if (pos) {
        // the road ahead runs up to 2 km from the rider
        const roads = await this.namesAround([pos], 0.025)
        const ahead = roadAhead(roads, pos, heading || 0)
        if (!ahead) return { crossings: [], road: null }
        return { ...this.packCrossings(findCrossings(ahead.section, 0, roads)), road: ahead.text }
      }
      if (pts.length < 2) return { crossings: [], to: from }
      const result = this.packCrossings(findCrossings(pts, from, await this.namesAround(pts)))
      if (result.to !== undefined) return result
      let length = 0
      for (let i = 1; i < pts.length; i++) {
        const k = Math.cos((pts[i][0] * Math.PI) / 180)
        length += Math.hypot(pts[i][0] - pts[i - 1][0], (pts[i][1] - pts[i - 1][1]) * k) * 111195
      }
      return { crossings: result.crossings, to: from + length }
    },

    // the street-name lines (tiles' `n`) of the tiles under these points and `pad`
    // degrees around (a road's length: names are whole lines filed under their middle)
    async namesAround(pts, pad = 0.01) {
      let s = 90
      let w = 180
      let n = -90
      let e = -180
      for (const [lat, lon] of pts) {
        s = Math.min(s, lat)
        n = Math.max(n, lat)
        w = Math.min(w, lon)
        e = Math.max(e, lon)
      }
      const [x0, y0] = tileOf(n + pad, w - pad, TILE_Z)
      const [x1, y1] = tileOf(s - pad, e + pad, TILE_Z)
      const keys = []
      for (let x = x0; x <= x1; x++) for (let y = y0; y <= y1; y++) keys.push(`${x}/${y}`)
      const tiles = await this.getTiles(keys)
      const roads = []
      for (const k of keys) if (tiles[k]) roads.push(...decodeTileData(tiles[k]).names)
      return roads
    },

    // crossings for a reply, in order, as many as fit; `to` = along of the last one when
    // some were left out
    packCrossings(all) {
      const round = ([lat, lon]) => [Math.round(lat * 1e5) / 1e5, Math.round(lon * 1e5) / 1e5]
      const crossings = []
      let size = 0
      for (const c of all) {
        const item = { along: Math.round(c.along), text: c.text, step: c.step, at: round(c.at), road: c.road.map(round), busy: c.busy }
        const bytes = JSON.stringify(item).length
        if (crossings.length && size + bytes > TILE_REPLY_BYTES) return { crossings, to: crossings[crossings.length - 1].along }
        crossings.push(item)
        size += bytes
      }
      return { crossings }
    },

    // one search file (index.json, top.json, l/<key>.json), parsed and kept
    searchFile(path) {
      if (!this.searchCache) this.searchCache = new Map()
      const cache = this.searchCache
      if (cache.has(path)) return cache.get(path)
      const p = this.fetch({ url: `${SEARCH_HOST}/${path}`, method: 'GET' })
        .then(async (res) => {
          if (res.status !== 200) throw new Error(`search ${res.status}`)
          const body = typeof res.body === 'string' ? JSON.parse(res.body) : res.body
          if (path === 'index.json') return body
          return prepare(body, (await this.searchFile('index.json')).kinds)
        })
        .catch((e) => {
          cache.delete(path)
          throw e
        })
      cache.set(path, p)
      // forget the oldest leaves (the index and top list stay)
      for (const k of cache.keys()) {
        if (cache.size <= SEARCH_CACHE) break
        if (k.startsWith('l/')) cache.delete(k)
      }
      return p
    },

    // what the watch shows and buzzes by: map colours, a scene per event, map tilt, frame rate
    prefs() {
      return {
        theme: this.settings.getItem('theme') || 'auto',
        vibes: readJSON(this.settings, 'vibes', {}),
        tilt: Number(this.settings.getItem('mapTilt')) || 0,
        frames: Number(this.settings.getItem('frames')) || 4,
        zoom: this.settings.getItem('zoom') || 'auto',
        screen: this.settings.getItem('screen') || 'map',
      }
    },

    // Places for `q` (shared/search.js), around the rider's last position
    findPlaces(q) {
      return findPlaces(q, readJSON(this.settings, 'lastPos', null), (path) => this.searchFile(path))
    },

    onSettingsChange({ key }) {
      if (key === 'query') return this.search()
      if (key === 'theme' || key === 'vibes' || key === 'mapTilt' || key === 'frames' || key === 'zoom' || key === 'screen') {
        this.call({ method: 'prefs', params: this.prefs() }).catch(() => {})
        return
      }
      if (key === 'mode') {
        const steps = readJSON(this.settings, 'steps', null)
        if (this.settings.getItem('mode') === 'preview') {
          if (steps) this.call({ method: 'preview', params: { at: steps.at, i: -1 } }).catch(() => {})
        } else {
          this.call({ method: 'follow' }).catch(() => {})
        }
        return
      }
      if (key === 'preview') {
        const p = readJSON(this.settings, 'preview', null)
        if (p) this.call({ method: 'preview', params: { at: p.at, i: p.i } }).catch(() => {})
        return
      }
      if (key === 'dest' || key === 'vehicle' || key === 'avoidMotorway' || key === 'carAvoidMotorway' || key === 'speedAlert') {
        // only reaches the watch if the nav page is open and has talked to us
        this.call({ method: 'dest' }).catch(() => {})
      }
    },

    async search() {
      const settings = this.settings
      const query = readJSON(settings, 'query', null)
      const q = query && query.q ? query.q.trim() : ''
      if (!q) return

      if (isGoogleMapsUrl(q)) return this.importGoogleMaps(q)

      const coords = parseCoords(q)
      if (coords) {
        const place = { name: q, detail: 'Toạ độ', ...coords, id: placeId(coords) }
        settings.setItem('results', JSON.stringify([place]))
        settings.setItem('searchStatus', '')
        return
      }

      settings.setItem('searchStatus', 'Đang tìm…')
      try {
        const results = await this.findPlaces(q)
        settings.setItem('results', JSON.stringify(results.map((p) => ({ ...p, id: placeId(p) }))))
        settings.setItem('searchStatus', results.length ? '' : 'Không tìm thấy. Thử tên khác hoặc dán toạ độ')
      } catch (e) {
        settings.setItem('searchStatus', 'Lỗi tìm kiếm, kiểm tra mạng')
      }
    },

    // Short share links (maps.app.goo.gl) redirect to the full URL, which holds the stops.
    async resolveShortLink(url) {
      for (let hop = 0; hop < 4 && !isFullMapsUrl(url); hop++) {
        const res = await this.fetch({ url, method: 'GET' })
        const headers = res.headers || {}
        const loc = headers.location || headers.Location
        if (loc) {
          url = Array.isArray(loc) ? loc[0] : loc
          continue
        }
        // redirect already followed by the HTTP stack: hope the page echoes the URL
        const body = typeof res.body === 'string' ? res.body : ''
        const m = /https?:(?:\\?\/){2}(?:maps|www)\.google\.[a-z.]+(?:\\?\/)(?:maps)?[^"'\s<>]*(?:daddr=|\/dir\/|\/place\/)[^"'\s<>]+/.exec(body)
        if (!m) return null
        url = m[0].replace(/\\\//g, '/').replace(/\\u0026/g, '&')
      }
      return url
    },

    async importGoogleMaps(text) {
      const settings = this.settings
      const status = (msg) => settings.setItem('searchStatus', msg)
      const fetch = (o) => this.fetch(o)
      status('Đang đọc link Google Maps…')
      try {
        let url = extractUrl(text)
        if (url && !isFullMapsUrl(url)) url = await this.resolveShortLink(url)
        if (!url) return status('Không mở được link. Mở link trong Safari, copy địa chỉ đầy đủ rồi dán lại')

        // a single place: "/maps/place/<name>/@..../data=...!3d<lat>!4d<lon>"
        if (/\/maps\/place\//.test(url)) {
          const m = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(url) || /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(url)
          if (!m) return status('Link địa điểm không có toạ độ')
          const name = decodeURIComponent((/\/place\/([^/]+)/.exec(url) || [])[1] || 'Địa điểm').replace(/\+/g, ' ')
          const place = { name, detail: 'Từ Google Maps', lat: parseFloat(m[1]), lon: parseFloat(m[2]) }
          settings.setItem('results', JSON.stringify([{ ...place, id: placeId(place) }]))
          return status('')
        }

        const all = parseDirectionsUrl(url)
        if (!all) return status('Link không phải chỉ đường. Dùng nút Chia sẻ trong màn hình Chỉ đường')
        // the rider starts wherever they are: drop the origin, keep drag points after it
        const stops = all.slice(1)
        for (const s of stops) {
          if (s.lat !== undefined) continue
          status(`Đang tìm "${s.name}"…`)
          const found = await this.findPlaces(s.name)
          if (!found.length) return status(`Không tìm thấy điểm "${s.name}" trong link`)
          s.lat = found[0].lat
          s.lon = found[0].lon
        }
        const named = stops.filter((s) => !s.via)
        const last = stops[stops.length - 1]
        const dest = {
          name: last.name || 'Điểm đến',
          detail: `Google Maps · ${named.length - 1} điểm dừng · ${stops.length - named.length} điểm kéo tuyến`,
          lat: last.lat,
          lon: last.lon,
          stops: stops.map((s) => ({ lat: s.lat, lon: s.lon, name: s.name, ...(s.via ? { via: true } : {}) })),
          id: stops.map(placeId).join(';'),
          t: Date.now(),
        }
        settings.setItem('dest', JSON.stringify(dest))
        settings.setItem('results', '[]')
        const recent = readJSON(settings, 'recent', []).filter((p) => p.id !== dest.id)
        settings.setItem('recent', JSON.stringify([dest, ...recent].slice(0, 8)))
        status(`Đã nhập lộ trình: ${named.map((s) => s.name).join(' → ')}`)
      } catch (e) {
        status('Lỗi đọc link Google Maps, kiểm tra mạng')
      }
    },
  }),
)

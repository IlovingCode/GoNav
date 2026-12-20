import { BaseSideService } from '@zeppos/zml/base-side'
import { parseCoords, placeId } from '../shared/coords.js'
import { extractUrl, isFullMapsUrl, isGoogleMapsUrl, parseDirectionsUrl } from '../shared/gmaps.js'
import { decodeCoords } from '../shared/route.js'
import { fetchRoute, fetchSpeedLimits, searchPlaces } from './routing.js'
import { tilesAlong, TILE_Z } from '../shared/tiles.js'
import { buildCellFrom, projectTileData, tilesForCell } from '../shared/cells.js'

// Settings keys shared with setting/index.js. Values are JSON strings.
//   dest           {name, detail, lat, lon, id, stops?}   chosen destination;
//                  stops = [{lat, lon, name, via?}] from a Google Maps link, destination last
//   query          {q, t}                          search request from settings
//   results        place[]                         search results shown in settings
//   searchStatus   string
//   avoidMotorway  'true' | 'false'                default true (motorbikes can't use cao tốc)
//   lastPos        [lat, lon]                      last watch position
//   googleKey      string                          optional Google Routes API key
//   googleTwoWheeler 'true' | 'false'              default true: Google's motorbike mode
//   routeStatus    string                          last routing note shown in settings
//   speedAlert     'true' | 'false'                default true: speed limit sign + vibration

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
        this.getCells(origin, keys).then((all) => {
          const cells = {}
          let size = 0
          for (const key of keys) {
            if (!(key in all)) continue
            const n = JSON.stringify(all[key]).length
            if (size && size + n > TILE_REPLY_BYTES) break
            cells[key] = all[key]
            size += n
          }
          res(null, { cells })
        })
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
      if (!dest) throw new Error('Chưa chọn điểm đến. Mở app Zepp › cài đặt của app')

      const avoid = settings.getItem('avoidMotorway') !== 'false'
      const key = (settings.getItem('googleKey') || '').trim()
      const google = key ? { key, twoWheeler: settings.getItem('googleTwoWheeler') !== 'false' } : null
      const provider = google ? (google.twoWheeler ? 'g2' : 'g4') : 'v'
      const id = `${dest.id}|${avoid ? 'a' : 'm'}|${provider}`
      if (have === id) return { unchanged: true }

      const stops = dest.stops || [{ lat: dest.lat, lon: dest.lon, name: dest.name }]
      const offset = Math.min(Math.max(0, stopsPassed || 0), stops.length - 1)
      const fetch = (o) => this.fetch(o)
      let route
      try {
        route = await fetchRoute(fetch, from, stops.slice(offset), avoid, offset, google)
        settings.setItem('routeStatus', google ? 'Tuyến gần nhất: Google ✓' : '')
      } catch (e) {
        if (!google) throw e
        // bad key, quota, Google down…: still get the rider a route
        settings.setItem('routeStatus', `${e.message}. Đã dùng Valhalla thay thế`)
        route = await fetchRoute(fetch, from, stops.slice(offset), avoid, offset)
      }
      if (settings.getItem('speedAlert') !== 'false') {
        try {
          route.v = await fetchSpeedLimits(fetch, decodeCoords(route.c))
        } catch (e) {
          // navigation works without limits
        }
      }
      // fetch every map tile along this route now, while the phone has signal, so the
      // watch can keep asking for them over Bluetooth further on
      this.getTiles(tilesAlong(decodeCoords(route.c)).map((t) => t.key)).catch(() => {})
      return { route: { id, dest: dest.name, ...route } }
    },

    // cells built from the z14 tiles under them, remembered per route frame
    async getCells(origin, keys) {
      if (!this.cellCache || this.cellOrigin !== String(origin)) {
        this.cellCache = new Map()
        // z14 tiles decoded and projected into this frame, shared by the cells over them
        this.projectedTiles = new Map()
        this.cellOrigin = String(origin)
      }
      const out = {}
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
          this.cellCache.set(key, buildCellFrom(key, projected))
        }
        out[key] = this.cellCache.get(key)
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

    onSettingsChange({ key }) {
      if (key === 'query') return this.search()
      if (key === 'dest' || key === 'avoidMotorway' || key === 'googleKey' || key === 'googleTwoWheeler' || key === 'speedAlert') {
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
        const results = await searchPlaces((o) => this.fetch(o), q)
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
          // Nominatim allows 1 request/second
          await new Promise((r) => setTimeout(r, 1100))
          const found = await searchPlaces(fetch, s.name)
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

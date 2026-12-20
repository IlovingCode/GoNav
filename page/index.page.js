import { BasePage } from '@zeppos/zml/base-page'
import { createWidget, widget, prop, align, text_style, setStatusBarVisible, getTextLayout } from '@zos/ui'
import {
  Geolocation,
  Vibrator,
  VIBRATOR_SCENE_DURATION,
  VIBRATOR_SCENE_STRONG_REMINDER,
  VIBRATOR_SCENE_CALL,
  VIBRATOR_SCENE_TIMER,
} from '@zos/sensor'
import {
  setPageBrightTime,
  resetPageBrightTime,
  pauseDropWristScreenOff,
  resetDropWristScreenOff,
  setWakeUpRelaunch,
} from '@zos/display'
import { readFileSync, writeFileSync } from '@zos/fs'
import { px } from '@zos/utils'
import { createNavigator } from '../shared/nav.js'
import { distance, projectPoint } from '../shared/geo.js'
import { tilesWanted, bufferAhead } from '../shared/tiles.js'
import { CELL_M, cellsAlong, projector } from '../shared/cells.js'
import { connectStatus } from '@zos/ble'
import { limitAt, createSpeedometer, createOverspeedMonitor } from '../shared/speedlimit.js'
import { ALERTS, turnAlert } from '../shared/haptics.js'

const SCENES = {
  DURATION: VIBRATOR_SCENE_DURATION,
  STRONG_REMINDER: VIBRATOR_SCENE_STRONG_REMINDER,
  CALL: VIBRATOR_SCENE_CALL,
  TIMER: VIBRATOR_SCENE_TIMER,
}
import { instruction, formatDistance, formatDuration, formatClock, compassName } from '../shared/text.js'
import { drawManeuver, drawPointer } from './arrow.js'
import { drawMap, routeBearing } from './map.js'
import { FAKE_DRIVE } from './dev.js'

const ROUTE_FILE = 'route.json'
const REROUTE_EVERY_MS = 20000
// no route yet (no destination, phone away): ask again this often, not on every fix
const RETRY_EVERY_MS = 15000
// map cells (water + roads, built on the phone, shared/cells.js): how often to top up
// the buffer ahead, how many to ask for at once
const CELL_ASK_EVERY_MS = 3000
const CELL_BATCH = 24
// the map buffer: cells ahead are fetched in route order until they take this much
// memory on the watch (coordinates as 16-bit integers, see compactCell). Mountain roads
// are light (the buffer runs far past 50 km), a city centre is dense streets (shorter
// there, where the phone has signal anyway). Larger ran the watch out of memory.
const MAP_BUFFER_KB = 128
// slack around the screen when picking cells (the map centres on the snapped point,
// a few dozen meters from the GPS fix)
const CELL_SCREEN_MARGIN_M = 50
// cells use one frame for a whole trip (reroutes start elsewhere every time); a new
// frame only when a route starts this far from it
const FRAME_KEEP_M = 100000
// standing off route (parking, café, a start away from any road): the new route would
// start at the same road again, so only reroute after moving this far from the last ask
const REROUTE_MOVED_M = 50
const EXTEND_AT_M = 15000
const EXTEND_EVERY_MS = 60000
const FIX_LOST_MS = 3000

const W = px(390)
const ARROW = px(84)
const H = px(450)
// rider sits low in the map area so more of the road ahead is visible
const RIDER_Y = px(320)
// map turns and zooms towards its targets gradually, like Google Maps: an animation
// ticking every VIEW_TICK_MS covers VIEW_EASE of what is left each tick, until within
// ROTATE_DONE_DEG / ZOOM_DONE. Without animation the map is drawn only on a new fix.
const VIEW_TICK_MS = 250
// ~90% of a turn or zoom step in 1 s, settled in under 2 s
const VIEW_EASE = 0.44
const ROTATE_DONE_DEG = 2
// zoom steps with the speed only: [up to km/h, meters per pixel]. Moving between steps
// is eased like the rotation. Zooming out waits until ZOOM_UP_MARGIN_KMH past the
// boundary (riding right at 50 doesn't flip the zoom back and forth); zooming back in
// happens as soon as the speed drops under it.
const ZOOM_STEPS = [
  [20, 1],
  [50, 2],
  [80, 3],
  [Infinity, 4],
]
const ZOOM_UP_MARGIN_KMH = 10
const ZOOM_DONE = 0.03
// skip a map redraw while the rider moved less than this on screen and the map and
// marker turned less than this
const REDRAW_MOVE_PX = 2
const REDRAW_TURN_DEG = 2
// below this speed the direction is GPS noise: keep the map still
const ROTATE_MIN_KMH = 5
// on route, aim the map at the road this far ahead instead of the raw GPS course
const ROTATE_AHEAD_M = 40
const SIGN = px(56)
// tucked into the rounded bottom-left corner of the screen
const SIGN_X = px(14)
// dim panels behind the text: 0 = clear, 255 = solid COLOR.panel
const PANEL_ALPHA = 102 // 40%
const PANEL_PAD = px(8)
// height of the lost-connection warning pill
const CONN_H = px(34)
// panels: rounded cards this far in from the screen edges
const R = px(22)
// distance to the turn (36 px text), then the instruction under it, up to two lines
const DIST_H = px(42)
const INSTR_Y = px(8) + DIST_H
const INSTR_SIZE = px(20)
const INSET = px(6)
// top of the two bottom panels (sign + speed, remaining)
const BOTTOM_PANEL_Y = px(370)
const SIGN_Y = px(380)
// Google Maps dark theme greys/accents; the sign keeps a road-sign red
const COLOR = { text: 0xe8eaed, sub: 0x9aa0a6, warn: 0xfcad70, dim: 0x5f6368, red: 0xe02020, over: 0xf28b82, panel: 0x0d1117 }

// A cell as received (plain arrays: ~16 bytes a number in QuickJS) packed into 16-bit
// integer arrays (2 bytes; offsets inside a cell always fit), one per draw style:
// { a: Int16Array, l: [{ w, p }], r: [{ c, p }], bytes } (strips, shared/cells.js)
function compactCell(raw) {
  let bytes = 0
  const pack = (arr) => {
    const p = Int16Array.from(arr)
    bytes += p.length * 2 + 64
    return p
  }
  const cell = {
    a: pack(raw.a),
    l: Object.keys(raw.l).map((w) => ({ w: Number(w), p: pack(raw.l[w]) })),
    r: Object.keys(raw.r).map((c) => ({ c, p: pack(raw.r[c]) })),
  }
  cell.bytes = bytes
  return cell
}

function cellBytes(cell) {
  return cell ? cell.bytes : 0
}

// rendered width of one line of text, to fit a panel to it
function textWidth(text, size) {
  if (!text) return 0
  try {
    return getTextLayout(text, { text_size: size, text_width: px(390), wrapped: 0 }).width
  } catch (e) {
    // no layout API: a rough guess for digits and Latin text
    return text.length * size * 0.55
  }
}

// rendered height of a wrapped text, to fit the top panel to it
function measure(text, size, maxWidth) {
  try {
    return getTextLayout(text, { text_size: size, text_width: maxWidth, wrapped: 1 }).height
  } catch (e) {
    // no layout API: assume one line
    return size * 1.3
  }
}

// signed shortest turn from b to a, in degrees (-180, 180]
function angleDiff(a, b) {
  return ((((a - b) % 360) + 540) % 360) - 180
}

function loadRoute() {
  try {
    return JSON.parse(readFileSync({ path: ROUTE_FILE, options: { encoding: 'utf8' } }))
  } catch (e) {
    return null
  }
}

function saveRoute(route) {
  try {
    writeFileSync({ path: ROUTE_FILE, data: JSON.stringify(route), options: { encoding: 'utf8' } })
  } catch (e) {
    // keep navigating even if the cache can't be written
  }
}

Page(
  BasePage({
    state: {
      nav: null,
      route: null,
      lastPos: null,
      lastState: null,
      requesting: false,
      destChecked: false,
      lastReroute: 0,
      lastRequest: 0,
      // what the map last showed (renderMap skips redraws that would look the same), and
      // the cells under the screen then
      lastDrawn: null,
      screenKeys: new Set(),
      // map cells: their frame origin ([lat, lon]) and its offset into the route frame,
      // the trip's cells in route order, cells held (drawn straight from what came over
      // Bluetooth, map.js), asks in flight
      cellFrame: null,
      frame: null,
      cellList: [],
      cells: new Map(),
      cellsPending: new Set(),
      // memory taken by the cells held, against MAP_BUFFER_KB
      mapBytes: 0,
      cellAskedAt: 0,
      connected: true,
      askedFrom: null,
      lastExtend: 0,
      arrowKey: '',
      signKey: '',
      buzzUntil: 0,
      lastFixAt: 0,
      buzzPriority: 0,
      // meters per pixel shown now, and the one it is easing towards
      mpp: ZOOM_STEPS[0][1],
      mppTarget: ZOOM_STEPS[0][1],
      speed: 0,
      // map rotation shown now, and the direction it is easing towards (degrees from north)
      mapRotation: null,
      rotationTarget: null,
      arrived: false,
    },

    build() {
      setPageBrightTime({ brightTime: 2147483000 })
      pauseDropWristScreenOff({ duration: 0 })
      setWakeUpRelaunch({ relaunch: true })
      // the system title bar would cover the top ~80 px, where the turn arrow is
      setStatusBarVisible(false)

      this.buildUI()
      this.vibrator = new Vibrator()
      this.speedometer = createSpeedometer()
      this.overspeed = createOverspeedMonitor()

      // simulator with a fake start: a cached route from elsewhere would drive there instead
      const route = FAKE_DRIVE.kmh && FAKE_DRIVE.from ? null : loadRoute()
      if (route) this.setRoute(route, false)
      this.setStatus('Đang chờ GPS…', route ? route.dest : '')

      this.geo = new Geolocation()
      this.onGeo = () => {
        // fake drive takes over once there is a route to drive along
        if (this.fake && this.state.nav) return
        if (this.geo.getStatus() !== 'A') return this.lostFix()
        this.state.lastFixAt = Date.now()
        // simulator: pretend to stand at FAKE_DRIVE.from until there is a route
        if (this.fake && FAKE_DRIVE.from) return this.handleFix(FAKE_DRIVE.from)
        this.handleFix([this.geo.getLatitude(), this.geo.getLongitude()])
      }
      // the GPS may simply stop calling back when the signal goes: check every second
      this.fixWatchdog = setInterval(() => {
        if (this.state.lastFixAt && Date.now() - this.state.lastFixAt > FIX_LOST_MS) this.lostFix()
        this.checkConnection()
      }, 1000)
      this.geo.onChange(this.onGeo)
      this.geo.start()
      if (FAKE_DRIVE.kmh) this.startFakeDrive()
    },

    // simulator only (page/dev.js): once a route is in, ride along it at a fixed speed
    startFakeDrive() {
      const fake = { route: null, along: 0, kmh: 0, at: Date.now() }
      this.fake = fake
      this.fakeTimer = setInterval(() => {
        const s = this.state
        if (!s.nav) return
        if (fake.route !== s.route) {
          // a new route starts where the rider is; the first one may start further on
          const end = s.nav.cum[s.nav.cum.length - 1]
          const start = FAKE_DRIVE.startM < 0 ? end + FAKE_DRIVE.startM : FAKE_DRIVE.startM
          fake.along = fake.route ? 0 : Math.max(0, start)
          fake.route = s.route
        }
        const { coords, cum } = s.nav
        // ride like a person: slow for the next turn, up to FAKE_DRIVE.kmh on long
        // stretches, speeding up and braking gradually; distance from the real time
        // passed (the simulator's timer runs late), so the measured speed matches
        const toNext = s.lastState ? s.lastState.toNext : Infinity
        const want = Math.min(FAKE_DRIVE.kmh, toNext < 120 ? 20 : toNext < 300 ? 35 : toNext < 600 ? 55 : Infinity)
        fake.kmh = Math.max(fake.kmh - 8, Math.min(fake.kmh + 4, want))
        const now = Date.now()
        const dt = Math.min(3, (now - fake.at) / 1000)
        fake.at = now
        fake.along = Math.min(fake.along + (fake.kmh / 3.6) * dt, cum[cum.length - 1])
        let i = 0
        while (i < cum.length - 2 && cum[i + 1] < fake.along) i++
        const t = cum[i + 1] > cum[i] ? (fake.along - cum[i]) / (cum[i + 1] - cum[i]) : 0
        const a = coords[i]
        const b = coords[i + 1]
        s.lastFixAt = Date.now()
        this.handleFix([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])
      }, 1000)
    },

    buildUI() {
      // full-screen map first so everything else is drawn on top of it
      this.mapCanvas = createWidget(widget.CANVAS, { x: 0, y: 0, w: W, h: H })
      // dim panels between the map and the text, so a route running under the text
      // doesn't make it hard to read
      const panel = (x, y, w, h, radius) =>
        createWidget(widget.FILL_RECT, { x, y, w, h, radius, color: COLOR.panel, alpha: PANEL_ALPHA })
      // edge to edge at the top, as tall as the text in it (fitTop); the screen's own
      // rounded corners round it off
      // three separate rounded cards, inset from the screen edges
      this.topPanel = panel(INSET, INSET, W - 2 * INSET, px(92), R)
      // the two bottom ones keep their place and height; their width follows the text
      this.speedPanel = panel(INSET, BOTTOM_PANEL_Y, px(152), H - BOTTOM_PANEL_Y - INSET, R)
      this.footPanel = panel(px(214), BOTTOM_PANEL_Y, W - INSET - px(214), H - BOTTOM_PANEL_Y - INSET, R)

      // compact top bar so most of the screen is map: arrow, distance, instruction
      // vertically centered on the distance + first instruction line beside it
      this.arrowCanvas = createWidget(widget.CANVAS, { x: px(8), y: px(5), w: ARROW, h: ARROW })
      this.distText = createWidget(widget.TEXT, {
        x: px(100),
        y: px(8),
        w: px(282),
        h: DIST_H,
        color: COLOR.text,
        text_size: px(36),
        align_h: align.LEFT,
        align_v: align.CENTER_V,
        text: '',
      })
      this.instrText = createWidget(widget.TEXT, {
        x: px(100),
        y: INSTR_Y,
        w: px(282),
        // two lines with room for descenders (g, y)
        h: px(58),
        color: COLOR.text,
        text_size: INSTR_SIZE,
        align_h: align.LEFT,
        align_v: align.TOP,
        text_style: text_style.WRAP,
        text: '',
      })
      // speed limit sign in the bottom-left corner, speed beside it: red ring = known limit,
      // grey ring = estimated from the law (no sign data for this road)
      this.signCanvas = createWidget(widget.CANVAS, { x: SIGN_X, y: SIGN_Y, w: SIGN, h: SIGN })
      // the font's metrics leave the number ~2 px up and left of the ring's center
      this.signText = createWidget(widget.TEXT, {
        x: SIGN_X + px(2),
        y: SIGN_Y + px(2),
        w: SIGN,
        h: SIGN,
        color: 0x000000,
        text_size: px(26),
        align_h: align.CENTER_H,
        align_v: align.CENTER_V,
        text: '',
      })
      this.speedText = createWidget(widget.TEXT, {
        x: SIGN_X + SIGN + px(8),
        y: SIGN_Y,
        w: px(80),
        h: SIGN,
        color: COLOR.text,
        text_size: px(26),
        align_h: align.LEFT,
        align_v: align.CENTER_V,
        text: '',
      })
      // remaining distance on top, time and arrival under it, in the bottom-right corner
      this.footText = createWidget(widget.TEXT, {
        x: px(170),
        y: px(380),
        w: px(200),
        h: px(56),
        color: COLOR.sub,
        text_size: px(20),
        align_h: align.RIGHT,
        align_v: align.BOTTOM,
        text_style: text_style.WRAP,
        text: '',
      })

      // Bluetooth warning pill, under the top bar (placed by fitTop), hidden when connected
      this.connPanel = createWidget(widget.FILL_RECT, { x: INSET, y: px(124), w: W - 2 * INSET, h: CONN_H, radius: CONN_H / 2, color: COLOR.panel, alpha: 235 })
      this.connText = createWidget(widget.TEXT, {
        x: INSET,
        y: px(124),
        w: W - 2 * INSET,
        h: CONN_H,
        color: COLOR.warn,
        text_size: px(20),
        align_h: align.CENTER_H,
        align_v: align.CENTER_V,
        text: '',
      })
      this.connPanel.setProperty(prop.VISIBLE, false)
      this.connText.setProperty(prop.VISIBLE, false)
    },

    // Set a text widget only when its text or colour changes: render runs every second,
    // and a new text means a relayout (plus measuring it to fit its panel, `fit`)
    setText(name, text, color, fit) {
      if (!this.shown) this.shown = {}
      const key = `${text}|${color}`
      if (this.shown[name] === key) return
      this.shown[name] = key
      this[name].setProperty(prop.MORE, { text, color })
      if (fit) fit.call(this, text)
    },

    setStatus(main, sub) {
      this.state.arrowKey = ''
      this.arrowCanvas.clear({ x: 0, y: 0, w: ARROW, h: ARROW })
      this.setText('distText', '', COLOR.text)
      this.setText('instrText', main, COLOR.text, this.fitTop)
      this.setText('footText', sub || '', COLOR.sub, this.fitFoot)
      this.renderSpeed(0, null)
    },

    setRoute(route, persist) {
      this.state.route = route
      this.state.nav = createNavigator(route)
      // the old state indexes the old route's points
      this.state.lastState = null
      this.state.arrived = false
      this.state.arrowKey = ''
      this.setCellFrame()
      if (persist) saveRoute(route)
    },

    // Cells keep their frame across reroutes, so the ones held stay valid; only the
    // route frame they are drawn into changes: x_route = x_cell * sx + dx, y_route = y_cell + dy
    setCellFrame() {
      const s = this.state
      const nav = s.nav
      const start = nav.coords[0]
      if (!s.cellFrame || distance(start, s.cellFrame) > FRAME_KEEP_M) {
        s.cellFrame = start
        s.cells.clear()
        s.mapBytes = 0
      }
      const { toXY } = projector(s.cellFrame)
      const xy = nav.coords.map(toXY)
      s.cellList = cellsAlong(xy.map((p) => p[0]), xy.map((p) => p[1]), nav.cum)
      const rad = Math.PI / 180
      const [dx, dy] = projectPoint(nav.projected, s.cellFrame)
      s.frame = { sx: Math.cos(nav.projected.origin[0] * rad) / Math.cos(s.cellFrame[0] * rad), dx, dy }
      s.cellAskedAt = 0
    },

    // Fill the map buffer: drop cells left behind, then ask the phone for the next
    // missing cells in route order, a batch at a time, until MAP_BUFFER_KB is held.
    // Works without signal as long as the phone fetched the tiles earlier (it does,
    // right after computing the route).
    feedCells(along) {
      const s = this.state
      const now = Date.now()
      // not while the map is turning or zooming (it redraws on every tick then): receiving
      // a reply runs on the same thread as drawing
      if (now - s.cellAskedAt < CELL_ASK_EVERY_MS || s.cellsPending.size || this.viewTimer) return
      s.cellAskedAt = now
      const wanted = tilesWanted(s.cellList, along)
      const keep = new Set(wanted.map((t) => t.key))
      for (const [k, c] of s.cells) {
        if (keep.has(k)) continue
        s.mapBytes -= cellBytes(c)
        s.cells.delete(k)
      }
      if (!s.connected || s.mapBytes > MAP_BUFFER_KB * 1024) return
      const keys = wanted.filter((t) => !s.cells.has(t.key)).slice(0, CELL_BATCH).map((t) => t.key)
      if (!keys.length) return
      const frame = s.cellFrame
      keys.forEach((k) => s.cellsPending.add(k))
      this.request({ method: 'cells', params: { origin: frame, keys } }, { timeout: 60000 })
        .then((res) => {
          // a new frame meanwhile: these cells belong to the old one
          if (s.cellFrame !== frame) return
          const got = (res && res.cells) || {}
          for (const k of keys) {
            if (!(k in got) || s.cells.has(k)) continue
            const cell = compactCell(got[k])
            s.cells.set(k, cell)
            s.mapBytes += cellBytes(cell)
          }
          // redraw only if one of them is on screen (most arrive for the road ahead)
          if (keys.some((k) => s.screenKeys.has(k) && s.cells.has(k))) this.renderMap(true)
        })
        .catch(() => {})
        .finally(() => keys.forEach((k) => s.cellsPending.delete(k)))
    },

    // Cells under the screen, for the map: the four screen corners, turned and
    // scaled as the map is now, give the box of cells to draw (usually 1-4)
    visibleCells(pos) {
      const s = this.state
      if (!s.cellFrame) return []
      const [x, y] = projector(s.cellFrame).toXY(pos)
      const rot = ((s.mapRotation || 0) * Math.PI) / 180
      const c = Math.cos(rot)
      const sn = Math.sin(rot)
      // the rider is drawn on the road, a few dozen meters from the GPS fix
      const m = CELL_SCREEN_MARGIN_M
      const mpx = m / s.mpp
      let x0 = x
      let x1 = x
      let y0 = y
      let y1 = y
      for (const [px, py] of [[-mpx, -mpx], [W + mpx, -mpx], [-mpx, H + mpx], [W + mpx, H + mpx]]) {
        // screen px from the rider -> meters east / north (map.js turns the other way)
        const u = (px - W / 2) * s.mpp
        const v = (RIDER_Y - py) * s.mpp
        const ex = u * c + v * sn
        const ey = -u * sn + v * c
        x0 = Math.min(x0, x + ex)
        x1 = Math.max(x1, x + ex)
        y0 = Math.min(y0, y + ey)
        y1 = Math.max(y1, y + ey)
      }
      // a cell of that box may still miss the turned screen (its corners): check it
      // against the screen's own axes too
      const onScreen = (cx, cy) => {
        let left = 0
        let right = 0
        let above = 0
        let below = 0
        for (const [kx, ky] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
          const ex = (cx + kx) * CELL_M - x
          const ey = (cy + ky) * CELL_M - y
          const sx = W / 2 + (ex * c - ey * sn) / s.mpp
          const sy = RIDER_Y - (ex * sn + ey * c) / s.mpp
          if (sx < -mpx) left++
          if (sx > W + mpx) right++
          if (sy < -mpx) above++
          if (sy > H + mpx) below++
        }
        return left < 4 && right < 4 && above < 4 && below < 4
      }
      const out = []
      // every cell under the screen, held or not (a cell arriving for one of them redraws)
      s.screenKeys = new Set()
      for (let cx = Math.floor((x0 - m) / CELL_M); cx <= Math.floor((x1 + m) / CELL_M); cx++) {
        for (let cy = Math.floor((y0 - m) / CELL_M); cy <= Math.floor((y1 + m) / CELL_M); cy++) {
          if (!onScreen(cx, cy)) continue
          const k = `${cx}/${cy}`
          s.screenKeys.add(k)
          const cell = s.cells.get(k)
          if (!cell) continue
          // the cell as received: its corner plus delta-encoded meter offsets
          out.push({ ox: cx * CELL_M, oy: cy * CELL_M, data: cell })
        }
      }
      return out
    },

    // warning under the top bar while the watch has no Bluetooth link to the phone
    checkConnection() {
      let c = true
      try {
        c = connectStatus()
      } catch (e) {
        // no Bluetooth API: assume connected
      }
      if (c !== this.state.connected) {
        this.state.connected = c
        this.renderConnection()
      }
    },

    renderConnection() {
      const s = this.state
      if (s.connected) {
        this.connPanel.setProperty(prop.VISIBLE, false)
        this.connText.setProperty(prop.VISIBLE, false)
        return
      }
      let text = 'Mất kết nối điện thoại'
      if (s.lastState && s.cellList.length) {
        const km = bufferAhead(s.cellList, s.lastState.along, (k) => s.cells.has(k)) / 1000
        text += ` · bản đồ còn ${km < 10 ? km.toFixed(1).replace('.', ',') : Math.round(km)} km`
      }
      this.connText.setProperty(prop.TEXT, text)
      this.connPanel.setProperty(prop.VISIBLE, true)
      this.connText.setProperty(prop.VISIBLE, true)
    },

    handleFix(pos) {
      const s = this.state
      s.lastPos = pos

      if (!s.nav) {
        if (!s.requesting && Date.now() - s.lastRequest > RETRY_EVERY_MS) this.requestRoute(pos)
        return
      }

      // a cached route was loaded: ask once whether the destination changed
      if (!s.destChecked && !s.requesting) {
        s.destChecked = true
        this.requestRoute(pos, s.route.id)
      }

      const now = Date.now()
      const speed = this.speedometer.update(pos, now)
      const st = s.nav.update(pos, speed)
      s.lastState = st
      s.speed = speed
      this.feedCells(st.along)
      this.render(st)
      if (!s.connected) this.renderConnection()

      const limit = st.offRoute || st.arrived ? null : limitAt(s.route.v, st.snapped.index)
      this.renderSpeed(speed, limit)
      const tooFast = this.overspeed.check(speed, limit && limit.limit, now)

      // arrival was already announced with the two turn buzzes, like any turn
      if (st.arrived) s.arrived = true
      if (st.alert) {
        this.buzz(turnAlert(st.alert), 3)
        if (tooFast) this.overspeed.retry()
      } else if (tooFast && !this.buzz(ALERTS.overspeed, 1)) {
        this.overspeed.retry()
      }

      if (
        st.offRoute &&
        !s.arrived &&
        !s.requesting &&
        Date.now() - s.lastReroute > REROUTE_EVERY_MS &&
        (!s.askedFrom || distance(pos, s.askedFrom) > REROUTE_MOVED_M)
      ) {
        s.lastReroute = Date.now()
        this.buzz(ALERTS.offRoute, 2)
        this.requestRoute(pos)
      }

      // long trips come in chunks: fetch the next one well before this one ends
      if (
        s.route.partial &&
        st.chunkRemaining < EXTEND_AT_M &&
        !s.requesting &&
        Date.now() - s.lastExtend > EXTEND_EVERY_MS
      ) {
        s.lastExtend = Date.now()
        this.requestRoute(pos)
      }
    },

    // fresh: a new destination was picked, so no stops of it are behind us yet
    requestRoute(pos, have, fresh) {
      const s = this.state
      s.requesting = true
      s.lastRequest = Date.now()
      s.askedFrom = pos
      if (!s.nav) this.setStatus('Đang tính đường…', '')
      let stopsPassed = 0
      if (!fresh) stopsPassed = s.lastState ? s.lastState.stopsPassed : (s.route && s.route.w0) || 0
      this.request(
        { method: 'route', params: { from: pos, have: have || null, stopsPassed } },
        { timeout: 30000 },
      )
        .then((res) => {
          if (res.error) {
            if (!s.nav) this.setStatus(res.error, '')
            return
          }
          if (res.unchanged) return
          this.setRoute(res.route, true)
          if (s.lastPos) this.handleFix(s.lastPos)
        })
        .catch(() => {
          if (!s.nav) this.setStatus('Không kết nối được điện thoại', 'Mở app Zepp rồi thử lại')
        })
        .finally(() => {
          s.requesting = false
          s.destChecked = true
        })
    },

    // the side service pings us when a new destination is picked in settings
    onCall(data) {
      if (data && data.method === 'dest' && this.state.lastPos && !this.state.requesting) {
        this.requestRoute(this.state.lastPos, null, true)
      }
    },

    render(st) {
      const step = st.step
      if (st.arrived) {
        this.drawArrow({ type: 'arrive' }, 'arrive')
        this.setText('distText', '', COLOR.text)
        this.setText('instrText', 'Đã đến nơi', COLOR.text, this.fitTop)
      } else if (st.offRoute) {
        // point back to the route; works without the phone while a reroute is pending or impossible
        const r = st.rejoin
        const deg = r ? (r.relative !== null ? r.relative : r.bearing) : 0
        if (r) this.drawPointerArrow(deg)
        else this.drawArrow(null, 'off')
        this.setText('distText', formatDistance(r ? r.distance : st.offDistance), COLOR.warn)
        let text = this.state.requesting ? 'Lệch tuyến · đang tính lại…' : 'Lệch tuyến · quay lại tuyến'
        // no travel direction yet (standing still): the arrow is north-up, say so
        if (r && r.relative === null) text = `Quay lại tuyến: hướng ${compassName(r.bearing)}`
        this.setText('instrText', text, COLOR.warn, this.fitTop)
      } else {
        this.drawArrow(step, `${st.stepIndex}`)
        this.setText('distText', formatDistance(st.toNext), COLOR.text)
        this.setText('instrText', instruction(step), COLOR.text, this.fitTop)
      }
      const eta = new Date(Date.now() + st.remainingTime * 1000)
      // a long trip is fetched in chunks: past this chunk the rest is only a straight-line
      // guess, often well short on winding roads, so mark it as approximate
      const approx = this.state.route.partial ? '~' : ''
      const foot =
        `${approx}${formatDistance(st.remaining)}` +
        (this.state.route.by === 'google' ? ' · Google' : '') +
        `\n${approx}${formatDuration(st.remainingTime)} · ${approx}${formatClock(eta)}`
      this.setText('footText', foot, COLOR.sub, this.fitFoot)
      this.aimMap(st)
      this.renderMap()
    },

    // Higher priority interrupts an alert still playing; lower/equal is dropped
    // so two alerts never blur together. Turn > off-route > speed.
    buzz(alert, priority) {
      const now = Date.now()
      if (now < this.state.buzzUntil && priority <= this.state.buzzPriority) return false
      this.state.buzzUntil = now + alert.durationMs
      this.state.buzzPriority = priority
      if (this.stopTimer) clearTimeout(this.stopTimer)
      this.stopTimer = null
      this.vibrator.stop()
      this.vibrator.start({ mode: SCENES[alert.scene] })
      if (alert.stopAfterMs) {
        this.stopTimer = setTimeout(() => {
          this.stopTimer = null
          this.vibrator.stop()
        }, alert.stopAfterMs)
      }
      return true
    },

    // no GPS: hide the speed instead of showing a stale number
    lostFix() {
      this.state.lastFixAt = 0
      this.speedometer.reset()
      this.setText('speedText', '', COLOR.text, this.fitSpeed)
    },

    // bottom-left panel: around the sign, and the speed when there is one
    fitSpeed(speed) {
      const right = speed ? SIGN_X + SIGN + px(8) + textWidth(speed, px(26)) : SIGN_X + SIGN
      this.speedPanel.setProperty(prop.MORE, {
        x: INSET,
        y: BOTTOM_PANEL_Y,
        w: right + PANEL_PAD - INSET,
        h: H - BOTTOM_PANEL_Y - INSET,
      })
    },

    // bottom-right panel: as wide as the longer of the two foot lines (right-aligned at 370)
    fitFoot(foot) {
      let w = 0
      for (const t of foot.split('\n')) w = Math.max(w, textWidth(t, px(20)))
      const left = px(370) - w - PANEL_PAD - px(4)
      this.footPanel.setProperty(prop.VISIBLE, !!foot)
      this.footPanel.setProperty(prop.MORE, {
        x: left,
        y: BOTTOM_PANEL_Y,
        w: W - INSET - left,
        h: H - BOTTOM_PANEL_Y - INSET,
      })
    },

    // top panel ends just under the instruction: one line or two
    fitTop(instr) {
      const bottom = Math.max(INSTR_Y + (instr ? measure(instr, INSTR_SIZE, px(282)) : 0), px(5) + ARROW)
      this.topPanel.setProperty(prop.MORE, { x: INSET, y: INSET, w: W - 2 * INSET, h: bottom + PANEL_PAD - INSET })
      const y = bottom + PANEL_PAD + px(6)
      this.connPanel.setProperty(prop.MORE, { x: INSET, y, w: W - 2 * INSET, h: CONN_H })
      this.connText.setProperty(prop.MORE, { x: INSET, y, w: W - 2 * INSET, h: CONN_H })
    },

    renderSpeed(speed, limit) {
      const key = limit ? `${limit.limit}${limit.estimated ? 'e' : ''}` : ''
      if (key !== this.state.signKey) {
        this.state.signKey = key
        this.signCanvas.clear({ x: 0, y: 0, w: SIGN, h: SIGN })
        if (limit) {
          const c = SIGN / 2
          this.signCanvas.drawCircle({ center_x: c, center_y: c, radius: c, color: limit.estimated ? 0x8a8a8a : COLOR.red })
          this.signCanvas.drawCircle({ center_x: c, center_y: c, radius: c * 0.78, color: 0xffffff })
        }
        this.signText.setProperty(prop.TEXT, limit ? String(limit.limit) : '')
      }
      const over = limit && speed > limit.limit
      const speedText = speed >= 3 ? String(Math.round(speed)) : ''
      this.setText('speedText', speedText, over ? COLOR.over : COLOR.text, this.fitSpeed)
    },

    drawPointerArrow(deg) {
      // redraw only when the direction moved noticeably
      const key = `p${Math.round(deg / 10)}`
      if (this.state.arrowKey === key) return
      this.state.arrowKey = key
      drawPointer(this.arrowCanvas, deg, ARROW, COLOR.warn)
    },

    drawArrow(step, key) {
      if (this.state.arrowKey === key) return
      this.state.arrowKey = key
      if (step) drawManeuver(this.arrowCanvas, step, ARROW, COLOR.text, COLOR.dim)
      else this.arrowCanvas.clear({ x: 0, y: 0, w: ARROW, h: ARROW })
    },

    // pick the direction and scale the map should move to, then ease towards them on the
    // animation's own ticks
    aimMap(st) {
      const s = this.state
      if (s.speed >= ROTATE_MIN_KMH) {
        const target = st.offRoute
          ? st.heading
          : routeBearing(s.nav, st.snapped.index, st.along, ROTATE_AHEAD_M)
        if (target !== null) s.rotationTarget = target
      }
      if (s.rotationTarget !== null && s.mapRotation === null) s.mapRotation = s.rotationTarget

      // speed picks the zoom step: out only once ZOOM_UP_MARGIN_KMH past a boundary,
      // back in as soon as it is under it
      let step = ZOOM_STEPS.findIndex(([upTo]) => s.speed < upTo)
      const cur = s.zoomStep === undefined ? step : s.zoomStep
      if (step > cur) {
        // the farthest step whose lower boundary is cleared by the margin
        step = cur
        while (step + 1 < ZOOM_STEPS.length && s.speed >= ZOOM_STEPS[step][0] + ZOOM_UP_MARGIN_KMH) step++
      }
      s.zoomStep = step
      s.mppTarget = ZOOM_STEPS[step][1]

      const turning = () => s.rotationTarget !== null && Math.abs(angleDiff(s.rotationTarget, s.mapRotation)) > ROTATE_DONE_DEG
      const zooming = () => Math.abs(s.mppTarget - s.mpp) > ZOOM_DONE
      if (this.viewTimer || !(turning() || zooming())) return
      this.viewTimer = setInterval(() => {
        const t = turning()
        const z = zooming()
        if (!t && !z) {
          clearInterval(this.viewTimer)
          this.viewTimer = null
          return
        }
        if (t) s.mapRotation = (s.mapRotation + angleDiff(s.rotationTarget, s.mapRotation) * VIEW_EASE + 360) % 360
        if (z) s.mpp += (s.mppTarget - s.mpp) * VIEW_EASE
        this.renderMap()
      }, VIEW_TICK_MS)
    },

    // Redraw the map, unless nothing visible changed since the last time: the rider moved
    // under REDRAW_MOVE_PX, the map and marker turned under REDRAW_TURN_DEG, same zoom and
    // route state (standing at a light costs nothing). `force` for new map data or a new route.
    renderMap(force) {
      const s = this.state
      const st = s.lastState
      if (!s.nav || !st) return
      const view = {
        along: st.along,
        lat: st.pos[0],
        lon: st.pos[1],
        rot: s.mapRotation || 0,
        heading: st.heading === null ? null : st.heading,
        mpp: s.mpp,
        off: st.offRoute,
        route: s.route,
      }
      const last = s.lastDrawn
      if (!force && last && last.route === view.route && last.off === view.off && last.mpp === view.mpp) {
        const moved = (st.offRoute ? distance([last.lat, last.lon], st.pos) : Math.abs(view.along - last.along)) / s.mpp
        const turned = Math.abs(angleDiff(view.rot, last.rot))
        const marker = view.heading === null || last.heading === null ? 0 : Math.abs(angleDiff(view.heading, last.heading))
        if (moved < REDRAW_MOVE_PX && turned < REDRAW_TURN_DEG && marker < REDRAW_TURN_DEG) return
      }
      s.lastDrawn = view
      drawMap(this.mapCanvas, s.nav, st, {
        w: W,
        h: H,
        // rider sits low between the top bar and the footer (RIDER_Y)
        cx: W / 2,
        cy: RIDER_Y,
        metersPerPx: s.mpp,
        rotation: s.mapRotation || 0,
        // tiles out to the farthest screen corner from the rider: all the turning map can show
        layers: this.visibleCells(s.lastState.pos),
        // cell meters -> route meters
        frame: s.frame,
      })
    },

    onDestroy() {
      if (this.geo) {
        this.geo.offChange(this.onGeo)
        this.geo.stop()
      }
      if (this.fixWatchdog) clearInterval(this.fixWatchdog)
      if (this.fakeTimer) clearInterval(this.fakeTimer)
      if (this.viewTimer) clearInterval(this.viewTimer)
      if (this.stopTimer) clearTimeout(this.stopTimer)
      if (this.vibrator) this.vibrator.stop()
      resetDropWristScreenOff()
      resetPageBrightTime()
      setWakeUpRelaunch({ relaunch: false })
    },
  }),
)

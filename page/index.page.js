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
import { distance, bearing, projectPoint } from '../shared/geo.js'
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
import { createLabeler, measure as measurePath } from './labels.js'
import { isDaylight } from '../shared/sun.js'
import { FAKE_DRIVE } from './dev.js'

const ROUTE_FILE = 'route.json'
const REROUTE_EVERY_MS = 20000
// no route yet (no destination, phone away): ask again this often, not on every fix
const RETRY_EVERY_MS = 15000
// map cells (water + roads, built on the phone, shared/cells.js): how often to top up
// the buffer ahead. There is no count per ask: the phone fills each reply up to its byte
// limit in the order asked. Only the list of keys sent is kept to about this many
// characters (a long trip has thousands of cells ahead, most far past the buffer).
const CELL_ASK_EVERY_MS = 3000
// street names (page/labels.js): crossings are known this far ahead, asked again when
// less than CROSSINGS_REFILL_M of them is left
const CROSSINGS_AHEAD_M = 4000
const CROSSINGS_REFILL_M = 1500
// free ride: ask again for the crossings of the road being ridden after moving this far
// or turning this much, at most every FREE_CROSSINGS_MS
const FREE_CROSSINGS_M = 150
const FREE_CROSSINGS_DEG = 45
const FREE_CROSSINGS_MS = 3000
const CELL_ASK_CHARS = 2000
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
// free ride (no destination): the map is the cells within FREE_RADIUS_M of the rider,
// nearest first; cells past FREE_DROP_M are let go. 1.5 km covers the screen at the
// widest zoom (4 m/px) with room for the next few minutes.
const FREE_RADIUS_M = 1500
const FREE_DROP_M = 2500
// standing off route (parking, café, a start away from any road): the new route would
// start at the same road again, so only reroute after moving this far from the last ask
const REROUTE_MOVED_M = 50
const EXTEND_AT_M = 15000
const EXTEND_EVERY_MS = 60000
const FIX_LOST_MS = 3000

const W = px(390)
const H = px(450)
// rider sits low, just above the next-turn block, so more of the road ahead is visible
const RIDER_Y = px(280)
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
// meters per px of each zoom step, for the street names (page/labels.js)
const ZOOM_STEP_MPP = ZOOM_STEPS.map((z) => z[1])
const ZOOM_DONE = 0.03
// skip a map redraw while the rider moved less than this on screen and the map and
// marker turned less than this
const REDRAW_MOVE_PX = 2
const REDRAW_TURN_DEG = 2
// below this speed the direction is GPS noise: keep the map still
const ROTATE_MIN_KMH = 5
// on route, aim the map at the road this far ahead instead of the raw GPS course
const ROTATE_AHEAD_M = 40
// After Google Maps on a watch, on dim panels so a road under the text doesn't hurt reading:
//   top:    "time · distance · arrival" on one line
//   left:   speed limit sign, current speed in a blue disc under it
//   bottom: turn arrow + distance to the turn (amber), the street or instruction under it
// Content keeps CORNER_PAD from the screen edges near its rounded corners.
const CORNER_PAD = px(30)
const TOP_Y = px(8)
const TOP_SIZE = px(22)
const TOP_H = px(30)
const SIGN = px(64)
const SIGN_X = px(14)
const SIGN_Y = px(130)
const SIGN_SIZE = px(28)
const SPEED_Y = SIGN_Y + SIGN + px(10)
const SPEED_SIZE = px(28)
const KMH_SIZE = px(13)
// next turn: arrow and distance on one row, the street (one line) under it, down against
// the bottom edge (centered text stays clear of the rounded corners). A status message
// has no arrow row and takes that room too (setStatus). The arrow is fixed: a CANVAS
// can't be moved with prop.MORE on this firmware.
const ARROW = px(56)
const DIST_SIZE = px(43)
const INSTR_SIZE = px(30)
// a longer instruction: smaller on one line, then two lines smaller still (fitInstr)
const INSTR_SMALL = px(24)
const INSTR_TWO_LINES = px(20)
const INSTR_W = W - 2 * CORNER_PAD
const INSTR_H = px(40)
const BOTTOM_PAD = px(12)
const INSTR_Y = H - BOTTOM_PAD - INSTR_H
// a little room between the arrow row and the street under it
const TURN_Y = INSTR_Y - ARROW - px(6)
// arrow + distance roughly centered for a typical distance ("150 m"); not re-centered
// per text since the arrow can't move
const TURN_X = Math.round((W - ARROW - px(10) - px(134)) / 2)
const DIST_X = TURN_X + ARROW + px(10)
// dim panels, square, flush against the screen edges (colour and alpha from the theme)
const PANEL_PAD = px(10)
// lost-connection warning pill (two lines), under the top line
const INSET = px(6)
const CONN_SIZE = px(24)
const CONN_H = px(68)
const CONN_Y = TOP_Y + TOP_H + px(6)
// Google Maps' greys and accents for night and day; the sign keeps a road-sign red.
// panelAlpha: 0 = clear, 255 = solid panel. Map colours: map.js MAP_THEMES.
const UI_THEMES = {
  dark: { text: 0xe8eaed, sub: 0x9aa0a6, warn: 0xfcad70, dist: 0xf9ab00, dim: 0x5f6368, red: 0xe02020, speed: 0x1a73e8, panel: 0x0d1117, panelAlpha: 102 },
  light: { text: 0x202124, sub: 0x5f6368, warn: 0xb06000, dist: 0xe37400, dim: 0x9aa0a6, red: 0xe02020, speed: 0x1a73e8, panel: 0xffffff, panelAlpha: 179 },
}
// the current theme's colours (applyTheme)
let COLOR = UI_THEMES.dark
// how often 'auto' looks at the sun again
const THEME_CHECK_MS = 60000
// The theme picked in the settings is asked once when the page opens; the phone's side
// service may still be starting then, so a failed ask is retried this often until it
// answers. Later changes arrive as a push from the phone (onCall).
const THEME_RETRY_MS = 3000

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
    // street-name lines: { text, step, p: x, y, x, y.. from the corner }
    n: (raw.n || []).map(([text, step, pts]) => {
      bytes += text.length * 2
      return { text, step, p: pack(pts) }
    }),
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
      // named roads crossing the route ahead (shared/crossings.js), in route meters, by
      // along; how far along they are complete; an ask in flight
      crossings: [],
      crossingsTo: 0,
      crossingsAsking: false,
      // free ride: crossings of the road being ridden (cells' frame meters), and where
      // and when they were asked for
      freeCrossings: [],
      freeAsked: null,
      connected: true,
      askedFrom: null,
      // 'auto' | 'light' | 'dark' from the settings, and the theme shown
      themeMode: 'auto',
      theme: 'dark',
      themeCheckedAt: 0,
      // last setStatus() message, to redraw it in a new theme
      statusArgs: null,
      // free ride: no destination, the map around the rider (startFree)
      free: false,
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
      this.labeler = createLabeler()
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
        if (Date.now() - this.state.themeCheckedAt > THEME_CHECK_MS) this.checkTheme()
      }, 1000)
      this.askTheme()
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
      const panel = (x, y, w, h) => createWidget(widget.FILL_RECT, { x, y, w, h, color: COLOR.panel, alpha: COLOR.panelAlpha })
      // top band and the block under the next turn; the signs stand on the map
      this.panels = [panel(0, 0, W, TOP_Y + TOP_H + px(4))]
      // starts a bit inside the arrow row: arrow and digits don't reach its top
      this.panels.push(panel(0, TURN_Y + px(4), W, H - TURN_Y - px(4)))

      // remaining time, distance and arrival, one line across the top
      this.footText = createWidget(widget.TEXT, {
        x: CORNER_PAD,
        y: TOP_Y,
        w: W - 2 * CORNER_PAD,
        h: TOP_H,
        color: COLOR.text,
        text_size: TOP_SIZE,
        align_h: align.CENTER_H,
        align_v: align.CENTER_V,
        text_style: text_style.ELLIPSIS,
        text: '',
      })

      // speed limit sign on the left: red ring = known limit, grey ring = estimated from
      // the law (no sign data for this road)
      this.signCanvas = createWidget(widget.CANVAS, { x: SIGN_X, y: SIGN_Y, w: SIGN, h: SIGN })
      // the font's metrics leave the number ~2 px up of the ring's center
      this.signText = createWidget(widget.TEXT, {
        x: SIGN_X,
        y: SIGN_Y + px(2),
        w: SIGN,
        h: SIGN,
        color: 0x000000,
        text_size: SIGN_SIZE,
        align_h: align.CENTER_H,
        align_v: align.CENTER_V,
        text: '',
      })
      // current speed under it, white on a blue disc (red when over the limit); a CIRCLE
      // widget, not a canvas: a fourth canvas on the page fails on this firmware
      this.speedDisc = createWidget(widget.CIRCLE, { center_x: SIGN_X + SIGN / 2, center_y: SPEED_Y + SIGN / 2, radius: SIGN / 2, color: COLOR.speed })
      this.speedDisc.setProperty(prop.VISIBLE, false)
      this.speedText = createWidget(widget.TEXT, {
        x: SIGN_X,
        y: SPEED_Y + px(6),
        w: SIGN,
        h: px(34),
        color: 0xffffff,
        text_size: SPEED_SIZE,
        align_h: align.CENTER_H,
        align_v: align.CENTER_V,
        text: '',
      })
      this.kmhText = createWidget(widget.TEXT, {
        x: SIGN_X,
        y: SPEED_Y + px(38),
        w: SIGN,
        h: px(16),
        color: 0xffffff,
        text_size: KMH_SIZE,
        align_h: align.CENTER_H,
        align_v: align.CENTER_V,
        text: '',
      })

      // next turn at the bottom, centered: arrow + distance, then the instruction
      this.arrowCanvas = createWidget(widget.CANVAS, { x: TURN_X, y: TURN_Y, w: ARROW, h: ARROW })
      this.distText = createWidget(widget.TEXT, {
        x: DIST_X,
        y: TURN_Y,
        w: W - DIST_X - px(8),
        h: ARROW,
        color: COLOR.dist,
        text_size: DIST_SIZE,
        align_h: align.LEFT,
        align_v: align.CENTER_V,
        text: '',
      })
      this.instrText = createWidget(widget.TEXT, {
        x: CORNER_PAD,
        y: INSTR_Y,
        w: INSTR_W,
        // up to two lines with room for descenders (g, y)
        h: INSTR_H,
        color: COLOR.text,
        text_size: INSTR_SIZE,
        align_h: align.CENTER_H,
        align_v: align.TOP,
        text_style: text_style.WRAP,
        text: '',
      })

      // Bluetooth warning pill, under the top line, hidden when connected
      this.connPanel = createWidget(widget.FILL_RECT, { x: INSET, y: CONN_Y, w: W - 2 * INSET, h: CONN_H, radius: px(26), color: COLOR.panel, alpha: 235 })
      this.connText = createWidget(widget.TEXT, {
        x: INSET,
        y: CONN_Y,
        w: W - 2 * INSET,
        h: CONN_H,
        color: COLOR.warn,
        text_size: CONN_SIZE,
        align_h: align.CENTER_H,
        align_v: align.CENTER_V,
        text_style: text_style.WRAP,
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
      this.state.statusArgs = [main, sub]
      this.state.arrowKey = ''
      this.arrowCanvas.clear({ x: 0, y: 0, w: ARROW, h: ARROW })
      this.setText('distText', '', COLOR.text)
      // no arrow row now: the message may use its room, up to three lines (fitInstr)
      if (!this.state.instrTall && this.shown) this.shown.instrText = null
      this.state.instrTall = true
      this.setText('instrText', main, COLOR.text, this.fitInstr)
      this.setText('footText', sub || '', COLOR.text)
      this.renderSpeed(0, null)
    },

    // the trip was ended in the settings: forget the route, here and in the saved file
    endTrip() {
      const s = this.state
      s.route = null
      s.nav = null
      s.lastState = null
      s.lastDrawn = null
      s.arrived = false
      s.cellList = []
      saveRoute(null)
      drawMap(this.mapCanvas, null, null, { w: W, h: H, theme: s.theme })
    },

    // Free ride, picked in the settings: the map around the rider, no turn block. A
    // destination picked (or the trip ended) in the settings ends it (the phone's 'dest'
    // push, or the next time the app opens).
    startFree() {
      const s = this.state
      s.free = true
      s.freeCrossings = []
      s.freeAsked = null
      s.statusArgs = null
      s.arrowKey = 'free'
      this.arrowCanvas.clear({ x: 0, y: 0, w: ARROW, h: ARROW })
      this.setText('distText', '', COLOR.text)
      this.setText('instrText', '', COLOR.text)
      this.panels[1].setProperty(prop.VISIBLE, false)
      this.renderFreeText()
      if (s.lastPos) this.handleFree(s.lastPos)
    },

    stopFree() {
      const s = this.state
      s.free = false
      s.freeCrossings = []
      s.arrowKey = ''
      s.lastState = null
      s.lastDrawn = null
      this.panels[1].setProperty(prop.VISIBLE, true)
      drawMap(this.mapCanvas, null, null, { w: W, h: H, theme: s.theme })
    },

    // Free ride: the named roads crossing the road being ridden, ahead (the phone finds
    // that road from the position and heading)
    feedFreeCrossings(pos, heading) {
      const s = this.state
      if (heading === null || s.crossingsAsking || !s.connected) return
      const a = s.freeAsked
      const now = Date.now()
      if (a && (now - a.at < FREE_CROSSINGS_MS || (distance(a.pos, pos) < FREE_CROSSINGS_M && Math.abs(angleDiff(a.heading, heading)) < FREE_CROSSINGS_DEG))) return
      s.freeAsked = { pos, heading, at: now }
      s.crossingsAsking = true
      const frame = s.cellFrame
      this.request({ method: 'crossings', params: { pos, heading } }, { timeout: 30000 })
        .then((res) => {
          if (!s.free || s.cellFrame !== frame || !res) return
          const { toXY } = projector(frame)
          s.freeCrossings = (res.crossings || []).map((c) => ({
            along: 0,
            text: c.text,
            step: c.step,
            at: toXY(c.at),
            path: measurePath(c.road.map(toXY)),
            busy: c.busy,
          }))
        })
        .catch(() => {})
        .finally(() => {
          s.crossingsAsking = false
        })
    },

    renderFreeText() {
      this.setText('footText', `Đi tự do · ${formatClock(new Date())}`, COLOR.text)
    },

    handleFree(pos) {
      const s = this.state
      const now = Date.now()
      const speed = this.speedometer.update(pos, now)
      s.speed = speed
      // heading from the last point at least a few meters back (GPS jitter when slow)
      const prev = s.lastState && s.lastState.anchor
      const moved = !prev || distance(prev, pos) > 4
      const heading = prev && moved ? bearing(prev, pos) : s.lastState ? s.lastState.heading : null
      const st = { pos, heading, anchor: moved ? pos : prev, offRoute: true, along: 0 }
      s.lastState = st
      // the cells' frame starts at the rider; the map draws straight in its meters
      if (!s.cellFrame || distance(pos, s.cellFrame) > FRAME_KEEP_M) {
        s.cellFrame = pos
        s.cells.clear()
        s.mapBytes = 0
      }
      s.frame = { sx: 1, dx: 0, dy: 0 }
      this.feedFreeCells(pos)
      this.feedFreeCrossings(pos, heading)
      this.renderSpeed(speed, null)
      this.renderFreeText()
      if (!s.connected) this.renderConnection()
      this.aimMap(st)
      this.renderMap()
    },

    setRoute(route, persist) {
      if (this.state.free) {
        this.state.free = false
        this.state.arrowKey = ''
        this.panels[1].setProperty(prop.VISIBLE, true)
      }
      this.state.route = route
      this.state.nav = createNavigator(route)
      // the old state indexes the old route's points
      this.state.lastState = null
      this.state.arrived = false
      this.state.arrowKey = ''
      this.state.crossings = []
      this.state.crossingsTo = 0
      this.setCellFrame()
      if (persist) saveRoute(route)
    },

    // Keep the crossings known CROSSINGS_AHEAD_M past the rider: ask the phone for the
    // next stretch of route (sending its points) when what is known runs short
    feedCrossings(along) {
      const s = this.state
      const nav = s.nav
      if (s.crossingsAsking || !s.connected || s.crossingsTo - along > CROSSINGS_REFILL_M) return
      const from = Math.max(along, s.crossingsTo)
      const to = from + CROSSINGS_AHEAD_M
      if (from >= nav.cum[nav.cum.length - 1]) return
      let i = 0
      while (i < nav.cum.length - 1 && nav.cum[i + 1] <= from) i++
      const pts = []
      for (let k = i; k < nav.coords.length && (k === i || nav.cum[k - 1] < to); k++) pts.push(nav.coords[k])
      if (pts.length < 2) return
      const route = s.route
      s.crossingsAsking = true
      this.request({ method: 'crossings', params: { pts, from: nav.cum[i] } }, { timeout: 30000 })
        .then((res) => {
          // a new route meanwhile: these belong to the old one
          if (s.route !== route || !res) return
          const keep = s.crossings.filter((c) => c.along > along - 100)
          for (const c of res.crossings || []) {
            if (keep.some((k) => k.text === c.text && Math.abs(k.along - c.along) < 1)) continue
            keep.push({
              along: c.along,
              text: c.text,
              step: c.step,
              at: projectPoint(nav.projected, c.at),
              path: measurePath(c.road.map((p) => projectPoint(nav.projected, p))),
              busy: c.busy,
            })
          }
          keep.sort((a, b) => a.along - b.along)
          s.crossings = keep
          s.crossingsTo = Math.max(s.crossingsTo, res.to || to)
        })
        .catch(() => {})
        .finally(() => {
          s.crossingsAsking = false
        })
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
      this.askCells(wanted.map((t) => t.key))
    },

    // Free ride: the cells around the rider, nearest first, dropping those left far behind
    feedFreeCells(pos) {
      const s = this.state
      const now = Date.now()
      if (now - s.cellAskedAt < CELL_ASK_EVERY_MS || s.cellsPending.size || this.viewTimer) return
      s.cellAskedAt = now
      const [x, y] = projector(s.cellFrame).toXY(pos)
      const near = (key, max) => {
        const [cx, cy] = key.split('/').map(Number)
        return Math.hypot((cx + 0.5) * CELL_M - x, (cy + 0.5) * CELL_M - y) <= max
      }
      for (const [k, c] of s.cells) {
        if (near(k, FREE_DROP_M)) continue
        s.mapBytes -= cellBytes(c)
        s.cells.delete(k)
      }
      const n = Math.ceil(FREE_RADIUS_M / CELL_M)
      const x0 = Math.floor(x / CELL_M)
      const y0 = Math.floor(y / CELL_M)
      const wanted = []
      for (let cx = x0 - n; cx <= x0 + n; cx++) {
        for (let cy = y0 - n; cy <= y0 + n; cy++) {
          const d = Math.hypot((cx + 0.5) * CELL_M - x, (cy + 0.5) * CELL_M - y)
          if (d <= FREE_RADIUS_M + CELL_M / 2) wanted.push({ key: `${cx}/${cy}`, d })
        }
      }
      wanted.sort((a, b) => a.d - b.d)
      this.askCells(wanted.map((t) => t.key))
    },

    // ask the phone for the cells of `wanted` not held yet, in order, while the buffer has room
    askCells(wanted) {
      const s = this.state
      if (!s.connected || s.mapBytes > MAP_BUFFER_KB * 1024) return
      const keys = []
      let chars = 0
      for (const k of wanted) {
        if (s.cells.has(k)) continue
        chars += k.length + 3
        if (chars > CELL_ASK_CHARS) break
        keys.push(k)
      }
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
        text += `\nbản đồ còn ${km < 10 ? km.toFixed(1).replace('.', ',') : Math.round(km)} km`
      }
      this.connText.setProperty(prop.TEXT, text)
      this.connPanel.setProperty(prop.VISIBLE, true)
      this.connText.setProperty(prop.VISIBLE, true)
    },

    handleFix(pos) {
      const s = this.state
      s.lastPos = pos

      if (!s.nav) {
        // free ride asks for a route only when the phone says a destination was picked
        if (s.free) return this.handleFree(pos)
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
      this.feedCrossings(st.along)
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
      if (!s.nav && !s.free) this.setStatus('Đang tính đường…', '')
      let stopsPassed = 0
      if (!fresh) stopsPassed = s.lastState ? s.lastState.stopsPassed : (s.route && s.route.w0) || 0
      this.request(
        { method: 'route', params: { from: pos, have: have || null, stopsPassed } },
        { timeout: 30000 },
      )
        .then((res) => {
          if (res.noDest) {
            if (s.nav) this.endTrip()
            if (s.free) this.stopFree()
            this.setStatus('Chưa chọn điểm đến', 'Chọn trong app Zepp › GoNav')
            return
          }
          if (res.free) {
            if (s.nav) this.endTrip()
            if (!s.free) this.startFree()
            return
          }
          if (res.error) {
            if (!s.nav && !s.free) this.setStatus(res.error, '')
            return
          }
          if (res.unchanged) return
          this.setRoute(res.route, true)
          if (s.lastPos) this.handleFix(s.lastPos)
        })
        .catch(() => {
          if (!s.nav && !s.free) this.setStatus('Không kết nối được điện thoại', 'Mở app Zepp rồi thử lại')
        })
        .finally(() => {
          s.requesting = false
          s.destChecked = true
        })
    },

    // the side service pings us when a new destination is picked in settings
    onCall(data) {
      if (data && data.method === 'theme') return this.setThemeMode(data.params && data.params.theme)
      if (data && data.method === 'dest' && this.state.lastPos && !this.state.requesting) {
        this.requestRoute(this.state.lastPos, null, true)
      }
    },

    askTheme() {
      this.request({ method: 'theme' }, { timeout: 10000 })
        .then((res) => this.setThemeMode(res && res.theme))
        .catch(() => {
          this.themeTimer = setTimeout(() => this.askTheme(), THEME_RETRY_MS)
        })
    },

    setThemeMode(mode) {
      if (mode !== 'light' && mode !== 'dark') mode = 'auto'
      this.state.themeMode = mode
      this.checkTheme()
    },

    // 'auto': day colours while the sun is up at the rider's position (shared/sun.js)
    checkTheme() {
      const s = this.state
      let theme = s.themeMode
      if (theme === 'auto') {
        if (!s.lastPos) return
        s.themeCheckedAt = Date.now()
        theme = isDaylight(s.lastPos[0], s.lastPos[1], Date.now(), s.theme === 'light') ? 'light' : 'dark'
      }
      if (theme !== s.theme) this.applyTheme(theme)
    },

    applyTheme(theme) {
      const s = this.state
      s.theme = theme
      COLOR = UI_THEMES[theme]
      for (const p of this.panels) p.setProperty(prop.MORE, { color: COLOR.panel, alpha: COLOR.panelAlpha })
      this.connPanel.setProperty(prop.MORE, { color: COLOR.panel })
      this.connText.setProperty(prop.MORE, { color: COLOR.warn })
      // every text, the arrow and the map again in the new colours
      this.shown = {}
      s.arrowKey = ''
      if (s.nav && s.lastState) {
        this.render(s.lastState)
        this.renderMap(true)
      } else if (s.free) {
        this.renderFreeText()
        if (s.lastState) this.renderMap(true)
        else drawMap(this.mapCanvas, null, null, { w: W, h: H, theme })
      } else {
        drawMap(this.mapCanvas, null, null, { w: W, h: H, theme })
        if (s.statusArgs) this.setStatus(...s.statusArgs)
      }
    },

    render(st) {
      const step = st.step
      if (this.state.instrTall) {
        this.state.instrTall = false
        if (this.shown) this.shown.instrText = null
      }
      if (st.arrived) {
        this.drawArrow({ type: 'arrive' }, 'arrive')
        this.setText('distText', '', COLOR.text)
        this.setText('instrText', 'Đã đến nơi', COLOR.text, this.fitInstr)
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
        this.setText('instrText', text, COLOR.warn, this.fitInstr)
      } else {
        this.drawArrow(step, `${st.stepIndex}`)
        this.setText('distText', formatDistance(st.toNext), COLOR.dist)
        // the street to take, like Google; the full sentence when the step has no name
        this.setText('instrText', (step && step.name) || instruction(step), COLOR.text, this.fitInstr)
      }
      const eta = new Date(Date.now() + st.remainingTime * 1000)
      // a long trip is fetched in chunks: past this chunk the rest is only a straight-line
      // guess, often well short on winding roads, so mark it as approximate
      const approx = this.state.route.partial ? '~' : ''
      const foot = `${approx}${formatDuration(st.remainingTime)} · ${approx}${formatDistance(st.remaining)} · ${approx}${formatClock(eta)}`
      this.setText('footText', foot, COLOR.text)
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
      // always stopped by us: some scenes repeat until stopped on the device
      this.stopTimer = setTimeout(() => {
        this.stopTimer = null
        this.vibrator.stop()
      }, alert.stopAfterMs || alert.durationMs)
      return true
    },

    // no GPS: hide the speed instead of showing a stale number
    lostFix() {
      this.state.lastFixAt = 0
      this.speedometer.reset()
      this.renderSpeedDisc(null, false)
    },

    // The instruction line: one line at INSTR_SIZE if it fits, else one line smaller, else
    // two small lines reaching into the bottom padding. A status message (instrTall) has
    // the arrow row's room too and sits in the middle of the bottom panel.
    fitInstr(text) {
      let size = INSTR_SIZE
      let y = INSTR_Y
      let h = INSTR_H
      if (this.state.instrTall) {
        // centered up and down in the bottom panel (it starts just inside the arrow row)
        const top = TURN_Y + px(4)
        h = Math.min(H - top, text ? measure(text, INSTR_SIZE, INSTR_W) + px(6) : 0)
        y = top + Math.round((H - top - h) / 2)
      } else if (textWidth(text, INSTR_SIZE) > INSTR_W) {
        if (textWidth(text, INSTR_SMALL) <= INSTR_W) size = INSTR_SMALL
        else {
          size = INSTR_TWO_LINES
          // up towards the distance row, keeping BOTTOM_PAD under the second line
          y = INSTR_Y - px(8)
          h = H - BOTTOM_PAD - y
        }
      }
      this.instrText.setProperty(prop.MORE, { x: CORNER_PAD, y, w: INSTR_W, h, text_size: size })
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
      this.renderSpeedDisc(this.state.lastFixAt ? Math.round(speed) : null, !!limit && speed > limit.limit)
    },

    // speed = null: no GPS, hide the disc instead of showing a stale number
    renderSpeedDisc(speed, over) {
      const key = speed === null ? '' : over ? 'o' : 's'
      if (key !== this.state.discKey) {
        this.state.discKey = key
        this.speedDisc.setProperty(prop.VISIBLE, !!key)
        if (key) this.speedDisc.setProperty(prop.MORE, { color: over ? COLOR.red : COLOR.speed })
        this.kmhText.setProperty(prop.TEXT, key ? 'km/h' : '')
      }
      this.setText('speedText', speed === null ? '' : String(speed), 0xffffff)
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
      if ((!s.nav && !s.free) || !st) return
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
        // free ride: the rider in the cells' own meters (no route frame)
        free: s.nav ? null : projector(s.cellFrame).toXY(st.pos),
        theme: s.theme,
        // names of the roads the route crosses next (page/labels.js); on a free ride,
        // of those crossing the road being ridden
        labeler: this.labeler,
        labels: !s.nav && s.free ? this.freeLabels(st) : s.nav
          ? {
              crossings: s.crossings,
              along: st.along,
              // the route ahead the screen can show, above the rider
              ahead: (RIDER_Y - TOP_Y - TOP_H) * s.mpp,
              // zoom steps 1-4, near to far (ZOOM_STEPS)
              step: (s.zoomStep || 0) + 1,
              zooming: Math.abs(s.mppTarget - s.mpp) > ZOOM_DONE,
              mppTarget: s.mppTarget,
              stepMpp: ZOOM_STEP_MPP,
              now: Date.now(),
            }
          : null,
      })
    },

    // free ride: the crossings ahead in the rider's direction (how far ahead, worked out
    // again each frame), for the labeler
    freeLabels(st) {
      const s = this.state
      if (st.heading === null || !s.freeCrossings.length) return null
      const [x, y] = projector(s.cellFrame).toXY(st.pos)
      const h = (st.heading * Math.PI) / 180
      for (const c of s.freeCrossings) c.along = (c.at[0] - x) * Math.sin(h) + (c.at[1] - y) * Math.cos(h)
      s.freeCrossings.sort((a, b) => a.along - b.along)
      return {
        crossings: s.freeCrossings,
        along: 0,
        ahead: (RIDER_Y - TOP_Y - TOP_H) * s.mpp,
        step: (s.zoomStep || 0) + 1,
        zooming: Math.abs(s.mppTarget - s.mpp) > ZOOM_DONE,
        mppTarget: s.mppTarget,
        stepMpp: ZOOM_STEP_MPP,
        now: Date.now(),
      }
    },

    onDestroy() {
      if (this.themeTimer) clearTimeout(this.themeTimer)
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

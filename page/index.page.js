import { BasePage } from '@zeppos/zml/base-page'
import { createWidget, widget, prop, align, text_style, setStatusBarVisible, getTextLayout } from '@zos/ui'
import {
  Geolocation,
  Vibrator,
  VIBRATOR_SCENE_DURATION,
  VIBRATOR_SCENE_DURATION_LONG,
  VIBRATOR_SCENE_NOTIFICATION,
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
import { alertFor, turnAlert } from '../shared/haptics.js'

const SCENES = {
  DURATION: VIBRATOR_SCENE_DURATION,
  DURATION_LONG: VIBRATOR_SCENE_DURATION_LONG,
  NOTIFICATION: VIBRATOR_SCENE_NOTIFICATION,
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
// with the map tilted (settings: mapTilt), the rider moves this far sideways, away from
// where the road ahead points, times sin(tilt)
const TILT_SHIFT_X = px(120)
// map turns and zooms towards its targets at an even pace, on frames drawn `fps` times
// a second (settings: frames, 1/2/4/8/16): a new target is reached VIEW_ANIM_MS later, the same
// share of the way each frame. Between fixes the frames also move the rider on by the
// speed (predicted, at most PREDICT_MAX_MS past the fix). With nothing to animate and
// fps 1 the map is drawn only on a new fix.
const DEFAULT_FPS = 4
const VIEW_ANIM_MS = 1000
const PREDICT_MAX_MS = 1500
// a step tapped in the phone's list (or paused there): shown as if the rider stood this
// far before it, until Start is pressed, with the cells PREVIEW_AROUND_M either side
const PREVIEW_BEFORE_M = 100
const PREVIEW_AROUND_M = 600
const ROTATE_DONE_DEG = 2
// zoom steps with the speed only: [up to km/h, meters per pixel]. Moving between steps
// is eased like the rotation. Zooming out waits until ZOOM_UP_MARGIN_KMH past the
// boundary (riding right at 50 doesn't flip the zoom back and forth); zooming back in
// happens as soon as the speed drops under it.
const ZOOM_STEPS = [
  [20, 0.5],
  [50, 1],
  [80, 1.5],
  [100, 2],
  // a car on cao tốc
  [Infinity, 3],
]
const ZOOM_UP_MARGIN_KMH = 10
// Street names have 4 tiers (page/labels.js, scripts/road-names.mjs): tier n shows at
// label steps 1..n. The two nearest zoom steps share label step 1, so each tier shows one
// zoom step further out: every name at 0.5-1 m/px, ĐH and streets to 1.5, ĐT to 2,
// QL/CT at every zoom. Meters per px of each label step: its farthest zoom step, where
// names are kept apart
const labelStep = (zoomStep) => Math.max(1, zoomStep || 0)
const ZOOM_STEP_MPP = ZOOM_STEPS.slice(1).map((z) => z[1])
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
const TOP_SIZE = px(24)
const TOP_H = px(33)
const SIGN = px(64)
const SIGN_X = px(14)
const SIGN_Y = px(90)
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
// Guidance screen (settings: screen = 'guide'): no map; the turn arrow big (drawn on the
// map canvas), the distance and the instruction stacked under it, the stack centered up
// and down below the top line; the speed sign and top line stay where they are
const GUIDE_ARROW = px(190)
const GUIDE_DIST_SIZE = px(64)
const GUIDE_DIST_H = px(80)
const GUIDE_BG = 0x000000
const GUIDE_TOP = TOP_Y + TOP_H + px(4)
const GUIDE_ARROW_X = Math.round((W - GUIDE_ARROW) / 2)
// a turn arrow leaves about this share of its box empty above it: center what is seen
const GUIDE_ARROW_GAP = 0.24
const GUIDE_ARROW_Y =
  GUIDE_TOP +
  Math.round((H - GUIDE_TOP - (GUIDE_ARROW * (1 - GUIDE_ARROW_GAP) + GUIDE_DIST_H + INSTR_H)) / 2) -
  Math.round(GUIDE_ARROW * GUIDE_ARROW_GAP)
const GUIDE_DIST_Y = GUIDE_ARROW_Y + GUIDE_ARROW
const GUIDE_INSTR_Y = GUIDE_DIST_Y + GUIDE_DIST_H

// A canvas seen `ox, oy` further in, for the arrow drawings (they draw from 0, 0);
// clearing paints `bg` (the map canvas shows no map then)
function shifted(canvas, ox, oy, bg) {
  const pt = (p) => ({ x: p.x + ox, y: p.y + oy })
  return {
    clear: (r) => canvas.drawRect({ x1: r.x + ox, y1: r.y + oy, x2: r.x + ox + r.w, y2: r.y + oy + r.h, color: bg }),
    drawPoly: (o) => canvas.drawPoly({ ...o, data_array: o.data_array.map(pt) }),
    drawCircle: (o) => canvas.drawCircle({ ...o, center_x: o.center_x + ox, center_y: o.center_y + oy }),
    strokeCircle: (o) => canvas.strokeCircle({ ...o, center_x: o.center_x + ox, center_y: o.center_y + oy }),
  }
}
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
      // scene per event from the settings (shared/haptics.js alertFor)
      vibes: {},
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
      // degrees the travel direction is drawn turned from straight up, clockwise (the
      // settings' mapTilt: a watch on the wrist read at an angle); the rider's x for it
      tilt: 0,
      riderX: W / 2,
      // map frames a second (settings: frames); the map is turning or zooming
      fps: DEFAULT_FPS,
      easing: false,
      // ZOOM_STEPS index fixed in the settings (zoom), -1: by the speed
      fixedZoom: -1,
      // the settings' screen is the guidance one (no map), and whether it is laid out
      guidePicked: false,
      guideShown: false,
      // frames left to reach the targets, and the targets they were counted for
      animLeft: 0,
      animTo: null,
      arrived: false,
      // {i, idx, along, keys}: the step shown instead of the rider (startPreview)
      preview: null,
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
        if (!s.nav) {
          // stand at FAKE_DRIVE.from without waiting for a real fix (indoors there is none)
          if (FAKE_DRIVE.from) {
            s.lastFixAt = Date.now()
            this.handleFix(FAKE_DRIVE.from)
          }
          return
        }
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
        y: SPEED_Y + px(10),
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
        y: SPEED_Y + px(42),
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
      this.layoutScreen()
      drawMap(this.mapCanvas, null, null, { w: W, h: H, theme: s.theme })
    },

    // Free ride, picked in the settings: the map around the rider, no turn block. A
    // destination picked (or the trip ended) in the settings ends it (the phone's 'dest'
    // push, or the next time the app opens).
    startFree() {
      const s = this.state
      s.free = true
      this.layoutScreen()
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
      this.endPreview(true)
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
      const asked = this.askCrossings(from, to)
      if (!asked) return
      s.crossingsAsking = true
      asked
        .then((res) => {
          if (!res) return
          const keep = s.crossings.filter((c) => c.along > along - 100)
          for (const c of res.crossings) {
            if (keep.some((k) => k.text === c.text && Math.abs(k.along - c.along) < 1)) continue
            keep.push(c)
          }
          keep.sort((a, b) => a.along - b.along)
          s.crossings = keep
          s.crossingsTo = Math.max(s.crossingsTo, res.to)
        })
        .catch(() => {})
        .finally(() => {
          s.crossingsAsking = false
        })
    },

    // The named roads crossing the route from `from` to `to` meters along it, ready for
    // the labeler: a promise of {crossings, to}, null once the route changed meanwhile;
    // or null when there is nothing to ask
    askCrossings(from, to) {
      const s = this.state
      const nav = s.nav
      if (from >= nav.cum[nav.cum.length - 1]) return null
      let i = 0
      while (i < nav.cum.length - 1 && nav.cum[i + 1] <= from) i++
      const pts = []
      for (let k = i; k < nav.coords.length && (k === i || nav.cum[k - 1] < to); k++) pts.push(nav.coords[k])
      if (pts.length < 2) return null
      const route = s.route
      return this.request({ method: 'crossings', params: { pts, from: nav.cum[i] } }, { timeout: 30000 }).then((res) => {
        // a new route meanwhile: these belong to the old one
        if (s.route !== route || !res) return null
        const crossings = (res.crossings || []).map((c) => ({
          along: c.along,
          text: c.text,
          step: c.step,
          at: projectPoint(nav.projected, c.at),
          path: measurePath(c.road.map((p) => projectPoint(nav.projected, p))),
          busy: c.busy,
        }))
        return { crossings, to: res.to || to }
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
      if (now - s.cellAskedAt < CELL_ASK_EVERY_MS || s.cellsPending.size || s.easing) return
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
      if (now - s.cellAskedAt < CELL_ASK_EVERY_MS || s.cellsPending.size || s.easing) return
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
    // force: past MAP_BUFFER_KB (a preview's few cells)
    askCells(wanted, force) {
      const s = this.state
      if (!s.connected || (!force && s.mapBytes > MAP_BUFFER_KB * 1024)) return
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
      const rot = (this.shownRotation() * Math.PI) / 180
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
        const u = (px - s.riderX) * s.mpp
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
          const sx = s.riderX + (ex * c - ey * sn) / s.mpp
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
      // no map on the guidance screen: no map data either
      if (!this.isGuide()) {
        this.feedCells(st.along)
        this.feedCrossings(st.along)
      }
      this.render(st)
      if (!s.connected) this.renderConnection()

      const limit = st.offRoute || st.arrived ? null : limitAt(s.route.v, st.snapped.index)
      // previewing: the sign where the preview stands
      this.renderSpeed(speed, s.preview ? limitAt(s.route.v, s.preview.state.snapped.index) : limit)
      const tooFast = this.overspeed.check(speed, limit && limit.limit, now)

      // arrival was already announced with the two turn buzzes, like any turn
      if (st.arrived) s.arrived = true
      if (st.alert) {
        this.buzz(turnAlert(st.alert, s.vibes), 3)
        if (tooFast) this.overspeed.retry()
      } else if (tooFast && !this.buzz(alertFor('overspeed', s.vibes), 1)) {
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
        this.buzz(alertFor('offRoute', s.vibes), 2)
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
      if (data && data.method === 'prefs') return this.setPrefs(data.params)
      if (data && data.method === 'preview') {
        const s = this.state
        const p = data.params || {}
        if (!s.route || s.route.at !== p.at) return
        // paused without a step: stay on the one shown, or show the next one
        if (p.i >= 0) this.startPreview(p.i)
        else if (!s.preview) this.startPreview(s.lastState && s.lastState.stepIndex >= 0 ? s.lastState.stepIndex : 1)
        return
      }
      if (data && data.method === 'follow') return this.endPreview()
      if (data && data.method === 'dest' && this.state.lastPos && !this.state.requesting) {
        this.requestRoute(this.state.lastPos, null, true)
      }
    },

    askTheme() {
      this.request({ method: 'prefs' }, { timeout: 10000 })
        .then((res) => this.setPrefs(res))
        .catch(() => {
          this.themeTimer = setTimeout(() => this.askTheme(), THEME_RETRY_MS)
        })
    },

    // the settings' theme and vibration scenes ({theme, vibes}), asked or pushed
    setPrefs(prefs) {
      const s = this.state
      s.vibes = (prefs && prefs.vibes) || {}
      const tilt = Math.max(-90, Math.min(90, Number(prefs && prefs.tilt) || 0))
      if (tilt !== s.tilt) {
        // turn the map by the difference now, no easing
        const d = tilt - s.tilt
        if (s.mapRotation !== null) s.mapRotation = (s.mapRotation - d + 360) % 360
        if (s.rotationTarget !== null) s.rotationTarget = (s.rotationTarget - d + 360) % 360
        s.tilt = tilt
        s.riderX = Math.round(W / 2 - Math.sin((tilt * Math.PI) / 180) * TILT_SHIFT_X)
        this.renderMap(true)
      }
      s.fps = Math.max(1, Math.min(16, Math.round(Number(prefs && prefs.frames)) || DEFAULT_FPS))
      const guide = !!prefs && prefs.screen === 'guide'
      if (guide !== s.guidePicked) {
        s.guidePicked = guide
        if (s.nav && (s.lastState || s.preview)) this.render(s.lastState)
      }
      const fixed = ZOOM_STEPS.findIndex((z) => z[1] === Number(prefs && prefs.zoom))
      if (fixed !== s.fixedZoom) {
        s.fixedZoom = fixed
        const st = s.preview ? s.preview.state : s.lastState
        if (st) this.aimMap(st)
      }
      this.setThemeMode(prefs && prefs.theme)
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
      // the guidance screen is black (dark colours on it): the least the screen can light
      if (this.isGuide()) theme = 'dark'
      else if (theme === 'auto') {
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
        // the guidance screen has no map to repaint the background
        if (this.isGuide()) this.wipeMap()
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
      if (this.state.instrTall) {
        this.state.instrTall = false
        if (this.shown) this.shown.instrText = null
      }
      this.layoutScreen()
      // previewing a step: its own standing state, whatever the GPS says
      const preview = this.state.preview
      if (preview) st = preview.state
      const step = st.step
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
      const left = `${approx}${formatDuration(st.remainingTime)} · ${approx}${formatDistance(st.remaining)}`
      // previewing: say so instead of the arrival time (which would be a guess from now);
      // the rest of the screen looks like riding
      const foot = preview ? `Xem trước · ${left}` : `${left} · ${approx}${formatClock(eta)}`
      this.setText('footText', foot, COLOR.text)
      this.aimMap(st)
      this.renderMap()
    },

    // A step tapped in the phone's list, or Pause there (app-side 'preview'): everything
    // shows as if the rider stood PREVIEW_BEFORE_M before it on the route (map, marker,
    // turn block, names, speed sign, time left) until Start; navigation (and its buzzes)
    // carries on underneath
    startPreview(i) {
      const s = this.state
      const nav = s.nav
      if (!nav || !nav.steps[i]) return
      this.endPreview(true)
      const p = { i, state: this.standingAt(i), keys: [], crossings: [] }
      const along = p.state.along
      // the cells around it, nearest first; dropped again afterwards so the buffer stays
      // for the road ahead of the rider
      const mid = (t) => Math.abs((t.from + t.to) / 2 - along)
      p.keys = s.cellList
        .filter((t) => t.to >= along - PREVIEW_AROUND_M && t.from <= along + PREVIEW_AROUND_M && !s.cells.has(t.key))
        .sort((a, b) => mid(a) - mid(b))
        .map((t) => t.key)
      s.preview = p
      this.askCells(p.keys, true)
      // its street names: a fresh labeler (names come one a frame, so draw a few times)
      this.previewLabeler = createLabeler()
      const asked = this.askCrossings(along, along + CROSSINGS_AHEAD_M)
      if (asked) {
        asked
          .then((res) => {
            if (!res || s.preview !== p) return
            p.crossings = res.crossings
            this.renderMap(true)
            setTimeout(() => s.preview === p && this.renderMap(true), 300)
          })
          .catch(() => {})
      }
      s.arrowKey = ''
      this.render(p.state)
    },

    // What nav.update() would say for a rider PREVIEW_BEFORE_M before step i, on the
    // route, heading along it (no alerts)
    standingAt(i) {
      const s = this.state
      const nav = s.nav
      const route = s.route
      const cum = nav.cum
      const total = cum[cum.length - 1]
      const at = cum[Math.min(nav.steps[i].idx, cum.length - 1)]
      const along = Math.max(0, at - PREVIEW_BEFORE_M)
      let index = 0
      while (index < cum.length - 2 && cum[index + 1] <= along) index++
      const t = cum[index + 1] > cum[index] ? (along - cum[index]) / (cum[index + 1] - cum[index]) : 0
      const a = nav.coords[index]
      const b = nav.coords[index + 1]
      const remaining = total - along
      return {
        pos: [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t],
        heading: routeBearing(nav, index, along, ROTATE_AHEAD_M),
        snapped: { index, along },
        along,
        offRoute: false,
        arrived: false,
        step: nav.steps[i],
        stepIndex: i,
        toNext: at - along,
        chunkRemaining: remaining,
        remaining: remaining + (route.rest || 0),
        remainingTime: (total > 0 ? (route.dur * remaining) / total : 0) + (route.restDur || 0),
      }
    },

    // back to the rider; quiet: the caller redraws
    endPreview(quiet) {
      const s = this.state
      if (!s.preview) return
      for (const k of s.preview.keys) {
        const c = s.cells.get(k)
        if (!c) continue
        s.mapBytes -= cellBytes(c)
        s.cells.delete(k)
      }
      s.preview = null
      s.arrowKey = ''
      if (quiet) return
      if (s.lastState) this.render(s.lastState)
      else this.renderMap(true)
    },

    // Higher priority interrupts an alert still playing; lower/equal is dropped
    // so two alerts never blur together. Turn > off-route > speed.
    // alert: null when the rider turned that event off; counts as delivered
    buzz(alert, priority) {
      if (!alert) return true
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
      const guide = this.isGuide()
      let size = INSTR_SIZE
      let y = guide ? GUIDE_INSTR_Y : INSTR_Y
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
          // up towards the distance row, keeping BOTTOM_PAD under the second line (the
          // guidance screen has room below)
          if (!guide) y = INSTR_Y - px(8)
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
      if (this.isGuide()) drawPointer(this.guideCanvas(), deg, GUIDE_ARROW, COLOR.warn)
      else drawPointer(this.arrowCanvas, deg, ARROW, COLOR.warn)
    },

    drawArrow(step, key) {
      if (this.state.arrowKey === key) return
      this.state.arrowKey = key
      if (this.isGuide()) return drawManeuver(this.guideCanvas(), step, GUIDE_ARROW, COLOR.text, COLOR.dim)
      if (step) drawManeuver(this.arrowCanvas, step, ARROW, COLOR.text, COLOR.dim)
      else this.arrowCanvas.clear({ x: 0, y: 0, w: ARROW, h: ARROW })
    },

    // the guidance screen is shown: picked in the settings, and navigating (free ride
    // keeps its map)
    isGuide() {
      const s = this.state
      return s.guidePicked && !!s.nav && !s.free
    },

    // the map canvas as the big arrow's box
    guideCanvas() {
      return shifted(this.mapCanvas, GUIDE_ARROW_X, GUIDE_ARROW_Y, GUIDE_BG)
    },

    // Switch between the map and the guidance screen when that changed: the bottom panel
    // and small arrow go, the distance moves under the big arrow, the map is wiped
    layoutScreen() {
      const s = this.state
      const guide = this.isGuide()
      if (guide === s.guideShown) return
      s.guideShown = guide
      // plain black: no see-through bands either
      this.panels[0].setProperty(prop.VISIBLE, !guide)
      this.panels[1].setProperty(prop.VISIBLE, !guide && !s.free)
      // (hiding a canvas doesn't take on this firmware: wipe it instead)
      this.arrowCanvas.clear({ x: 0, y: 0, w: ARROW, h: ARROW })
      this.distText.setProperty(
        prop.MORE,
        guide
          ? { x: 0, y: GUIDE_DIST_Y, w: W, h: GUIDE_DIST_H, text_size: GUIDE_DIST_SIZE, align_h: align.CENTER_H }
          : { x: DIST_X, y: TURN_Y, w: W - DIST_X - px(8), h: ARROW, text_size: DIST_SIZE, align_h: align.LEFT },
      )
      if (this.shown) {
        this.shown.distText = null
        this.shown.instrText = null
      }
      s.arrowKey = ''
      s.lastDrawn = null
      this.wipeMap()
      // black and dark colours on the guidance screen, the settings' theme on the map
      this.checkTheme()
    },

    // the map canvas without a map: black on the guidance screen, else the map's colour
    wipeMap() {
      if (this.isGuide()) this.mapCanvas.drawRect({ x1: 0, y1: 0, x2: W, y2: H, color: GUIDE_BG })
      else drawMap(this.mapCanvas, null, null, { w: W, h: H, theme: this.state.theme })
    },

    // pick the direction and scale the map should move to, then ease towards them on the
    // animation's own ticks
    aimMap(st) {
      const s = this.state
      if (this.isGuide()) return
      // previewing: turned along the route there even when standing still
      if (s.speed >= ROTATE_MIN_KMH || s.preview) {
        const target = st.offRoute
          ? st.heading
          : routeBearing(s.nav, st.snapped.index, st.along, ROTATE_AHEAD_M)
        if (target !== null) s.rotationTarget = (target - s.tilt + 360) % 360
      }
      if (s.rotationTarget !== null && s.mapRotation === null) s.mapRotation = s.rotationTarget

      // speed picks the zoom step: out only once ZOOM_UP_MARGIN_KMH past a boundary,
      // back in as soon as it is under it; or the one fixed in the settings
      let step = s.fixedZoom >= 0 ? s.fixedZoom : ZOOM_STEPS.findIndex(([upTo]) => s.speed < upTo)
      const cur = s.zoomStep === undefined ? step : s.zoomStep
      if (step > cur && !(s.fixedZoom >= 0)) {
        // the farthest step whose lower boundary is cleared by the margin
        step = cur
        while (step + 1 < ZOOM_STEPS.length && s.speed >= ZOOM_STEPS[step][0] + ZOOM_UP_MARGIN_KMH) step++
      }
      s.zoomStep = step
      s.mppTarget = ZOOM_STEPS[step][1]

      if (!this.viewTimer) this.nextFrame(1000 / s.fps)
    },

    // turning, zooming, or (fps over 1) moving on since the fix: draw a frame now and then
    // and ease towards the targets. Each frame waits for the last one to be drawn.
    nextFrame(delay) {
      const s = this.state
      const turning = s.rotationTarget !== null && Math.abs(angleDiff(s.rotationTarget, s.mapRotation)) > ROTATE_DONE_DEG
      const zooming = Math.abs(s.mppTarget - s.mpp) > ZOOM_DONE
      const moving = s.fps > 1 && !s.preview && s.speed >= ROTATE_MIN_KMH && Date.now() - s.lastFixAt < PREDICT_MAX_MS
      s.easing = turning || zooming
      if (!turning && !zooming && !moving) {
        this.viewTimer = null
        return
      }
      const tick = 1000 / s.fps
      this.viewTimer = setTimeout(() => {
        const start = Date.now()
        if (s.easing) {
          // a new target: VIEW_ANIM_MS of frames from where the map is now
          const to = `${s.rotationTarget}|${s.mppTarget}`
          if (to !== s.animTo || s.animLeft < 1) {
            s.animTo = to
            s.animLeft = Math.max(1, Math.round(VIEW_ANIM_MS / tick))
          }
          const share = 1 / s.animLeft
          s.animLeft--
          if (s.rotationTarget !== null) {
            s.mapRotation = (s.mapRotation + angleDiff(s.rotationTarget, s.mapRotation) * share + 360) % 360
          }
          s.mpp += (s.mppTarget - s.mpp) * share
        }
        this.renderMap()
        this.nextFrame(Math.max(0, tick - (Date.now() - start)))
      }, delay)
    },

    // the rider as drawn now: the last fix moved on by the speed since then (fps over 1),
    // along the route when on it, else straight along the heading
    shownState() {
      const s = this.state
      const p = s.preview
      if (p) return p.state
      const st = s.lastState
      if (s.fps <= 1 || s.speed < ROTATE_MIN_KMH || !s.lastFixAt) return st
      const m = ((s.speed / 3.6) * Math.min(Date.now() - s.lastFixAt, PREDICT_MAX_MS)) / 1000
      if (m < 0.5) return st
      if (s.nav && !st.offRoute) {
        const cum = s.nav.cum
        const along = Math.min(st.along + m, cum[cum.length - 1])
        let i = st.snapped.index
        while (i < cum.length - 2 && cum[i + 1] < along) i++
        return { ...st, along, snapped: { ...st.snapped, index: i, along } }
      }
      if (st.heading === null) return st
      const h = (st.heading * Math.PI) / 180
      const lat = st.pos[0] + (m * Math.cos(h)) / 111195
      const lon = st.pos[1] + (m * Math.sin(h)) / (111195 * Math.cos((st.pos[0] * Math.PI) / 180))
      return { ...st, pos: [lat, lon] }
    },

    // Redraw the map, unless nothing visible changed since the last time: the rider moved
    // under REDRAW_MOVE_PX, the map and marker turned under REDRAW_TURN_DEG, same zoom and
    // route state (standing at a light costs nothing). `force` for new map data or a new route.
    renderMap(force) {
      const s = this.state
      if ((!s.nav && !s.free) || (!s.lastState && !s.preview) || this.isGuide()) return
      const st = this.shownState()
      const view = {
        along: st.along,
        lat: st.pos[0],
        lon: st.pos[1],
        rot: this.shownRotation(),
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
        cx: s.riderX,
        cy: RIDER_Y,
        metersPerPx: s.mpp,
        rotation: this.shownRotation(),
        tilt: s.tilt,
        // tiles out to the farthest screen corner from the rider: all the turning map can show
        layers: this.visibleCells(st.pos),
        // cell meters -> route meters
        frame: s.frame,
        // free ride: the rider in the cells' own meters (no route frame)
        free: s.nav ? null : projector(s.cellFrame).toXY(st.pos),
        theme: s.theme,
        // a red dot instead of the rider's triangle
        preview: !!s.preview,
        // names of the roads the route crosses next (page/labels.js); on a free ride,
        // of those crossing the road being ridden
        labeler: s.preview ? this.previewLabeler : this.labeler,
        labels: s.preview ? this.previewLabels() : !s.nav && s.free ? this.freeLabels(st) : s.nav
          ? {
              crossings: s.crossings,
              along: st.along,
              // the route ahead the screen can show, above the rider
              ahead: (RIDER_Y - TOP_Y - TOP_H) * s.mpp,
              // zoom steps 1-4, near to far (ZOOM_STEPS)
              step: labelStep(s.zoomStep),
              zooming: Math.abs(s.mppTarget - s.mpp) > ZOOM_DONE,
              mppTarget: s.mppTarget,
              stepMpp: ZOOM_STEP_MPP,
              now: Date.now(),
            }
          : null,
      })
    },

    // the bearing drawn straight up: before any heading, north tilted like the travel
    // direction would be
    shownRotation() {
      const s = this.state
      return s.mapRotation === null ? (360 - s.tilt) % 360 : s.mapRotation
    },

    // a previewed step: the names ahead of where the rider would stand
    previewLabels() {
      const s = this.state
      return {
        crossings: s.preview.crossings,
        along: s.preview.state.along,
        ahead: (RIDER_Y - TOP_Y - TOP_H) * s.mpp,
        step: labelStep(s.zoomStep),
        zooming: Math.abs(s.mppTarget - s.mpp) > ZOOM_DONE,
        mppTarget: s.mppTarget,
        stepMpp: ZOOM_STEP_MPP,
        now: Date.now(),
      }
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
        step: labelStep(s.zoomStep),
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
      if (this.viewTimer) clearTimeout(this.viewTimer)
      if (this.stopTimer) clearTimeout(this.stopTimer)
      if (this.vibrator) this.vibrator.stop()
      resetDropWristScreenOff()
      resetPageBrightTime()
      setWakeUpRelaunch({ relaunch: false })
    },
  }),
)

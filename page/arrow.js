// Vector maneuver arrows drawn on a CANVAS widget, so they stay sharp at any size.

import { quad } from './draw.js'

const ANGLE = {
  straight: 0,
  'slight right': 45,
  right: 90,
  'sharp right': 135,
  'slight left': -45,
  left: -90,
  'sharp left': -135,
}

function dir(deg) {
  const r = (deg * Math.PI) / 180
  return [Math.sin(r), -Math.cos(r)]
}

function thickLine(canvas, x1, y1, x2, y2, w, color) {
  quad(canvas, x1, y1, x2, y2, color, w)
  canvas.drawCircle({ center_x: x1, center_y: y1, radius: w / 2, color })
}

// Line from (x, y) going `len` in direction `deg`, finished with an arrowhead
function arrowSegment(canvas, x, y, deg, len, w, color) {
  const [dx, dy] = dir(deg)
  const head = w * 1.9
  const bx = x + dx * (len - head)
  const by = y + dy * (len - head)
  // the shaft runs 2 px into the head so no seam shows between them
  thickLine(canvas, x, y, bx + dx * 2, by + dy * 2, w, color)
  const [px, py] = [-dy, dx]
  canvas.drawPoly({
    color,
    data_array: [
      { x: Math.round(x + dx * len), y: Math.round(y + dy * len) },
      { x: Math.round(bx + px * w * 1.3), y: Math.round(by + py * w * 1.3) },
      { x: Math.round(bx - px * w * 1.3), y: Math.round(by - py * w * 1.3) },
    ],
  })
}

export function drawManeuver(canvas, step, size, color, dim) {
  canvas.clear({ x: 0, y: 0, w: size, h: size })
  if (!step) return
  const w = Math.round(size * 0.11)
  const cx = size / 2
  const cy = size * 0.52
  const bottom = size * 0.95
  const { type, modifier } = step

  if (type === 'arrive' || type === 'waypoint') {
    // destination pin
    const r = size * 0.24
    const top = size * 0.3
    canvas.drawPoly({
      color,
      data_array: [
        { x: Math.round(cx - r * 0.85), y: Math.round(top + r * 0.5) },
        { x: Math.round(cx + r * 0.85), y: Math.round(top + r * 0.5) },
        { x: Math.round(cx), y: Math.round(bottom) },
      ],
    })
    canvas.drawCircle({ center_x: cx, center_y: top, radius: r, color })
    canvas.drawCircle({ center_x: cx, center_y: top, radius: r * 0.42, color: 0x000000 })
    return
  }

  if (type === 'roundabout' || type === 'rotary' || type === 'roundabout turn') {
    const r = size * 0.2
    canvas.strokeCircle({ center_x: cx, center_y: cy, radius: r, color: dim, line_width: w * 0.8 })
    thickLine(canvas, cx, bottom, cx, cy + r, w, color)
    // VN drives on the right: counter-clockwise from the entry to the exit
    const exitDeg = ANGLE[modifier] !== undefined ? ANGLE[modifier] : 0
    const steps = 12
    const start = 180
    // angles grow clockwise, so counter-clockwise means end in (start - 360, start)
    let end = exitDeg
    while (end >= start) end -= 360
    while (end <= start - 360) end += 360
    let prev = null
    for (let i = 0; i <= steps; i++) {
      const a = start + ((end - start) * i) / steps
      const [dx, dy] = dir(a)
      const p = [cx + dx * r, cy + dy * r]
      if (prev) thickLine(canvas, prev[0], prev[1], p[0], p[1], w, color)
      prev = p
    }
    arrowSegment(canvas, prev[0], prev[1], exitDeg, size * 0.28, w, color)
    return
  }

  if (modifier === 'uturn') {
    const r = size * 0.17
    const lx = cx + r
    const top = size * 0.35
    thickLine(canvas, lx, bottom, lx, top, w, color)
    let prev = [lx, top]
    for (let i = 1; i <= 10; i++) {
      const a = (Math.PI * i) / 10
      const p = [cx + r * Math.cos(a), top - r * Math.sin(a)]
      thickLine(canvas, prev[0], prev[1], p[0], p[1], w, color)
      prev = p
    }
    arrowSegment(canvas, prev[0], prev[1], 180, size * 0.38, w, color)
    return
  }

  const deg = ANGLE[modifier] !== undefined ? ANGLE[modifier] : 0
  if (deg === 0) {
    // same height as the turn arrows, centered
    arrowSegment(canvas, cx, size * 0.79, 0, size * 0.58, w, color)
    return
  }
  // stem then turn, placed so the whole glyph's bounding box sits in the middle
  // of the canvas (otherwise it hangs low and to one side, off the text beside it)
  const stem = size * 0.38
  const len = size * 0.4
  const [dx, dy] = dir(deg)
  const head = w * 1.9
  const half = w * 1.3
  // glyph points relative to the stem's foot
  const bx = dx * (len - head)
  const by = -stem + dy * (len - head)
  const pts = [
    [-w / 2, 0],
    [w / 2, 0],
    [-w / 2, -stem],
    [w / 2, -stem],
    [dx * len, -stem + dy * len],
    [bx - dy * half, by + dx * half],
    [bx + dy * half, by - dx * half],
  ]
  const xs = pts.map((p) => p[0])
  const ys = pts.map((p) => p[1])
  const footX = size / 2 - (Math.min(...xs) + Math.max(...xs)) / 2
  const footY = size / 2 - (Math.min(...ys) + Math.max(...ys)) / 2
  thickLine(canvas, footX, footY, footX, footY - stem, w, color)
  arrowSegment(canvas, footX, footY - stem, deg, len, w, color)
}

// Straight arrow pointing `deg` degrees from screen-up (clockwise), centered.
// Used off route to point back to the road.
export function drawPointer(canvas, deg, size, color) {
  canvas.clear({ x: 0, y: 0, w: size, h: size })
  const w = Math.round(size * 0.11)
  const len = size * 0.78
  const [dx, dy] = dir(deg)
  const c = size / 2
  arrowSegment(canvas, c - (dx * len) / 2, c - (dy * len) / 2, deg, len, w, color)
}

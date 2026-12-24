import { test } from 'node:test'
import assert from 'node:assert/strict'
import { alongPath, createLabeler, decodeRing, measure } from '../page/labels.js'
import { GLYPHS } from '../page/glyphs.js'

const W = 390
const H = 450

test('glyph rings decode to closed outlines in em units', () => {
  for (const ch of ['a', 'Đ', 'ữ', 'ệ', '9']) {
    const [adv, ...rings] = GLYPHS[ch]
    assert.ok(adv > 200 && adv < 900, ch)
    for (const r of rings) {
      const pts = decodeRing(r)
      assert.equal(pts.length % 2, 0)
      for (let i = 0; i < pts.length; i += 2) {
        assert.ok(pts[i] > -150 && pts[i] < 1100, `${ch} x ${pts[i]}`)
        assert.ok(pts[i + 1] > -350 && pts[i + 1] < 1300, `${ch} y ${pts[i + 1]}`)
      }
    }
  }
  // "Đ" has its outline plus the bar's notch: more than one ring or a long one
  assert.ok(GLYPHS['o'].length - 1 === 2, 'o has an inside')
})

test('letters stay a fixed number of pixels apart whatever the zoom', () => {
  const path = measure([[0, 0], [1000, 0]])
  for (const mpp of [1, 2, 3, 4]) {
    const a = alongPath(path, 0.25, 500, 120, mpp, false)
    const b = alongPath(path, 0.75, 500, 120, mpp, false)
    assert.ok(Math.abs((b.x - a.x) / mpp - 60) < 1e-9)
  }
  // reversed: laid from the other end, facing back along the road
  const r = alongPath(path, 0, 500, 120, 1, true)
  assert.ok(r.x > 500 && Math.abs(Math.abs(r.angle) - Math.PI) < 1e-9)
})

// Route due north through the screen; the rider at (0, 0) drawn at (W/2, 280), 1 m/px,
// north up. Crossing roads run east-west at `y` meters ahead.
const crossing = (text, step, y, along = y) => ({
  along,
  text,
  step,
  at: [0, y],
  path: measure([[-400, y], [0, y], [400, y]]),
})
function view(extra = {}) {
  return {
    crossings: [crossing('Trần Hưng Đạo', 2, 120), crossing('Quốc lộ 20', 4, 180), crossing('Hẻm 3', 1, 60)],
    along: 0,
    ahead: 230,
    toScreen: (x, y) => [W / 2 + x, 280 - y],
    rot: 0,
    mpp: 1,
    step: 1,
    w: W,
    h: H,
    zooming: false,
    stepMpp: [1, 2, 3, 4],
    color: 0xffffff,
    now: 10000,
    ...extra,
  }
}
const canvasLog = () => {
  const polys = []
  return { polys, drawPoly: (o) => polys.push(o.data_array) }
}
test('the nearest crossings ahead whose tier shows at this zoom, two at most', () => {
  const labeler = createLabeler()
  const crossings = view().crossings
  labeler.draw(canvasLog(), view({ crossings }))
  const c = canvasLog()
  labeler.draw(c, view({ crossings, now: 10250 }))
  assert.equal(c.polys.length, 1)
  const ys = c.polys[0].map((p) => p.y)
  // Hẻm 3 (y 60 -> screen 220) and Trần Hưng Đạo (y 120 -> 160), the two nearest
  assert.ok(Math.min(...ys) > 160 - 20 && Math.max(...ys) < 220 + 20)
  // farther out (step 2) Hẻm 3 doesn't show: Trần Hưng Đạo and Quốc lộ 20
  const far = createLabeler()
  far.draw(canvasLog(), view({ crossings, step: 2 }))
  const f = canvasLog()
  far.draw(f, view({ crossings, step: 2, now: 10250 }))
  const fy = f.polys[0].map((p) => p.y)
  assert.ok(Math.min(...fy) > 100 - 20 && Math.max(...fy) < 160 + 20)
  // beside the route, not across it: no letter on x = W/2 ± 10
  assert.ok(c.polys[0].every((p) => Math.abs(p.x - W / 2) > 10))
})

test('passed crossings, past their zoom step, or new while zooming: no new name', () => {
  const passed = canvasLog()
  createLabeler().draw(passed, view({ along: 200 }))
  assert.equal(passed.polys.length, 0)
  const far = canvasLog()
  createLabeler().draw(far, view({ step: 3, crossings: [crossing('Trần Hưng Đạo', 2, 120)] }))
  assert.equal(far.polys.length, 0)
  const zooming = canvasLog()
  createLabeler().draw(zooming, view({ zooming: true }))
  assert.equal(zooming.polys.length, 0)
})

test('while zooming the letters slide from the old step\'s places to the new step\'s', () => {
  const labeler = createLabeler()
  // one crossing, kept frame after frame as the page keeps them
  const crossings = [crossing('Trần Hưng Đạo', 2, 120)]
  labeler.draw(canvasLog(), view({ crossings }))
  // half way to 2 m/px: same letters, same road positions, drawn closer to the route
  const mid = canvasLog()
  labeler.draw(mid, view({ crossings, zooming: true, mpp: 1.5, mppTarget: 2, toScreen: (x, y) => [W / 2 + x / 1.5, 280 - y / 1.5] }))
  assert.equal(mid.polys.length, 1)
  // settled at 2 m/px: laid out again (letters back to their pixel spacing)
  const done = canvasLog()
  labeler.draw(done, view({ crossings, mpp: 2, ahead: 460, toScreen: (x, y) => [W / 2 + x / 2, 280 - y / 2] }))
  assert.equal(done.polys.length, 1)
  // the letters keep their pixel spacing throughout: a name is about as wide on screen
  // half way as at either end
  const spread = (poly) => Math.max(...poly.map((p) => p.x)) - Math.min(...poly.map((p) => p.x))
  assert.ok(Math.abs(spread(mid.polys[0]) - spread(done.polys[0])) < spread(done.polys[0]) * 0.35)
})

test('a name stays put from frame to frame', () => {
  const labeler = createLabeler()
  const crossings = view().crossings
  // a name a frame: both up after two frames, then nothing moves
  labeler.draw(canvasLog(), view({ crossings }))
  const a = canvasLog()
  labeler.draw(a, view({ crossings, now: 10250 }))
  const b = canvasLog()
  labeler.draw(b, view({ crossings, now: 10500 }))
  assert.deepEqual(a.polys[0], b.polys[0])
})

test('a passed crossing keeps its name until a new crossing ahead needs the place', () => {
  const labeler = createLabeler()
  const crossings = [crossing('Trần Hưng Đạo', 2, 120), crossing('Quốc lộ 20', 4, 180)]
  labeler.draw(canvasLog(), view({ crossings }))
  // past Trần Hưng Đạo (rider 30 m beyond it): both names still up
  const shift = (y0) => (x, y) => [W / 2 + x, 280 - (y - y0)]
  const after = canvasLog()
  labeler.draw(after, view({ crossings, along: 150, toScreen: shift(150) }))
  const rowsOf = (poly) => new Set(poly.map((p) => Math.round(p.y / 20)))
  assert.ok(rowsOf(after.polys[0]).size >= 2)
  // a new crossing comes into view: the passed one gives way, Quốc lộ 20 stays
  const more = [...crossings, crossing('Lê Lợi', 2, 300)]
  const later = canvasLog()
  labeler.draw(later, view({ crossings: more, along: 150, toScreen: shift(150) }))
  const ys = later.polys[0].map((p) => p.y)
  // Quốc lộ 20 at 30 m ahead (screen ~250) and Lê Lợi at 150 m (screen ~130); not Trần
  // Hưng Đạo behind (screen ~310)
  assert.ok(Math.max(...ys) < 290 && Math.min(...ys) > 100)
})

test('a new name that would run into one already up is skipped', () => {
  const labeler = createLabeler()
  // two crossings at the same spot (one junction): their names would sit on each other
  const crossings = [crossing('Lý Tự Trọng', 2, 120), { ...crossing('Pasteur', 2, 120), along: 121 }]
  // a name a frame: Lý Tự Trọng first; Pasteur would cover it, so it stays out
  labeler.draw(canvasLog(), view({ crossings }))
  const c = canvasLog()
  labeler.draw(c, view({ crossings, now: 10250 }))
  const alone = canvasLog()
  createLabeler().draw(alone, view({ crossings: [crossings[0]] }))
  assert.deepEqual(c.polys[0], alone.polys[0])
})

test('names come in route order: never one nearer than the farthest already named', () => {
  const labeler = createLabeler()
  // at zoom step 3 only Hai Bà Trưng and Nguyễn Du show; Lý Tự Trọng (between them)
  // doesn't, and stays skipped when the map comes in to step 2 past Hai Bà Trưng
  const crossings = [crossing('Hai Bà Trưng', 3, 60), crossing('Lý Tự Trọng', 2, 120), crossing('Nguyễn Du', 3, 180), crossing('Lê Lợi', 2, 260)]
  const names = (along, step) => {
    const c = canvasLog()
    labeler.draw(c, view({ crossings, along, step, ahead: 300, toScreen: (x, y) => [W / 2 + x, 280 - (y - along)] }))
    return c.polys[0] ? new Set(c.polys[0].map((p) => Math.round((280 - p.y + along) / 60))) : new Set()
  }
  names(0, 3)
  // rows (crossing y / 60): 1 = Hai Bà Trưng, 3 = Nguyễn Du
  assert.deepEqual([...names(0, 3)].sort(), [1, 3])
  // past Hai Bà Trưng: the next name is Lê Lợi (row 4, beyond Nguyễn Du), not Lý Tự Trọng
  names(80, 2)
  const later = names(80, 2)
  assert.ok(!later.has(2), 'Lý Tự Trọng')
  assert.ok(later.has(3) && later.has(4))
})

test('names are kept apart at the farthest zoom step both show at', () => {
  // 40 m apart: clear at 1 m/px (40 px), touching at 4 m/px (10 px) where both show
  const crossings = [crossing('Quốc lộ 1', 4, 120), crossing('Quốc lộ 20', 4, 160)]
  const labeler = createLabeler()
  labeler.draw(canvasLog(), view({ crossings }))
  const c = canvasLog()
  labeler.draw(c, view({ crossings, now: 10250 }))
  const alone = canvasLog()
  createLabeler().draw(alone, view({ crossings: [crossings[0]] }))
  assert.deepEqual(c.polys[0], alone.polys[0])
  // the same two at step 2 at most: 20 px apart there, both named
  const low = crossings.map((x) => ({ ...x, step: 2 }))
  const l2 = createLabeler()
  l2.draw(canvasLog(), view({ crossings: low }))
  const b = canvasLog()
  l2.draw(b, view({ crossings: low, now: 10250 }))
  assert.ok(b.polys[0].length > alone.polys[0].length)
})

test('upright for the reader: with the screen read turned, a name may read the other way', () => {
  // a road going up-left to down-right at 60° on screen: reads downwards as it is
  const path = measure([[-100, 173], [100, -173]])
  const c = { along: 120, text: 'Lê Lợi', step: 2, at: [0, 120], path: measure([[-400, 120], [0, 120], [400, 120]]) }
  const first = (tilt) => {
    const l = createLabeler()
    const log = canvasLog()
    l.draw(log, view({ crossings: [{ ...c, path }], tilt }))
    return log.polys[0]
  }
  // read turned 60° clockwise the same name goes the other way along its road
  const plain = first(0)
  const turned = first(-60)
  assert.ok(plain && turned)
  assert.notDeepEqual(plain, turned)
})

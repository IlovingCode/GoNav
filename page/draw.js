// A thick straight stroke as a filled quad. On the Bip 6 firmware drawLine ignores
// line_width (it has to come from setPaint, see map.js) and rasterizes ~1 px thinner
// than drawPoly, so strokes that meet polygons (arrowheads, curves) use this instead.
export function quad(canvas, x1, y1, x2, y2, color, width) {
  const l = Math.hypot(x2 - x1, y2 - y1) || 1
  const nx = (-(y2 - y1) / l) * (width / 2)
  const ny = ((x2 - x1) / l) * (width / 2)
  canvas.drawPoly({
    color,
    data_array: [
      { x: Math.round(x1 + nx), y: Math.round(y1 + ny) },
      { x: Math.round(x2 + nx), y: Math.round(y2 + ny) },
      { x: Math.round(x2 - nx), y: Math.round(y2 - ny) },
      { x: Math.round(x1 - nx), y: Math.round(y1 - ny) },
    ],
  })
}

/** Straight RGBA editing. All geometry is expressed in original-image pixels. */
export type Point = { x: number; y: number }
export type ManualTool = 'erase' | 'restore' | 'paint'
export type SelectionOperation = 'replace' | 'add' | 'subtract' | 'intersect'
export type Stroke = { tool: ManualTool; points: Point[]; radius: number; hardness: number; opacity: number; color: readonly number[] }
const clamp = (n: number, low = 0, high = 1) => Math.max(low, Math.min(high, n))

export function polygonSelection(width: number, height: number, points: readonly Point[]): Uint8Array {
  const mask = new Uint8Array(width * height)
  if (points.length < 3) return mask
  const minY = Math.max(0, Math.floor(Math.min(...points.map(p => p.y))))
  const maxY = Math.min(height - 1, Math.ceil(Math.max(...points.map(p => p.y))))
  for (let y = minY; y <= maxY; y++) {
    const intersections: number[] = []
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const a = points[i], b = points[j], scan = y + .5
      if ((a.y > scan) !== (b.y > scan)) intersections.push(a.x + (scan - a.y) * (b.x - a.x) / (b.y - a.y))
    }
    intersections.sort((a, b) => a - b)
    for (let i = 0; i + 1 < intersections.length; i += 2) {
      const start = Math.max(0, Math.ceil(intersections[i] - .5)), end = Math.min(width - 1, Math.ceil(intersections[i + 1] - .5) - 1)
      for (let x = start; x <= end; x++) mask[y * width + x] = 255
    }
  }
  return mask
}

export function combineSelection(current: Uint8Array | null, next: Uint8Array, operation: SelectionOperation): Uint8Array {
  if (!current || operation === 'replace') return next.slice()
  if (current.length !== next.length) throw new Error('选区尺寸不一致')
  return Uint8Array.from(next, (v, i) => operation === 'add' ? Math.max(v, current[i]) : operation === 'subtract' ? Math.max(0, current[i] - v) : Math.min(v, current[i]))
}

/** Coverage is accumulated with max, so overlapping stamps in one stroke cannot darken an edge. */
export function strokeCoverage(width: number, height: number, stroke: Stroke, accumulated?: Uint8Array): Uint8Array {
  if (accumulated && accumulated.length !== width * height) throw new Error('笔画覆盖尺寸不一致')
  const mask = accumulated ?? new Uint8Array(width * height), radius = Math.max(.5, stroke.radius), inner = radius * clamp(stroke.hardness)
  const stamp = (p: Point) => {
    for (let y = Math.max(0, Math.floor(p.y - radius)); y <= Math.min(height - 1, Math.ceil(p.y + radius)); y++) {
      for (let x = Math.max(0, Math.floor(p.x - radius)); x <= Math.min(width - 1, Math.ceil(p.x + radius)); x++) {
        const d = Math.hypot(x + .5 - p.x, y + .5 - p.y)
        if (d > radius) continue
        const v = Math.round(255 * clamp(stroke.opacity) * (d <= inner ? 1 : (radius - d) / Math.max(.001, radius - inner)))
        const index = y * width + x
        mask[index] = Math.max(mask[index], v)
      }
    }
  }
  if (stroke.points[0]) stamp(stroke.points[0])
  for (let i = 1; i < stroke.points.length; i++) {
    const a = stroke.points[i - 1], b = stroke.points[i], count = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / Math.max(.5, radius / 3)))
    for (let s = 1; s <= count; s++) stamp({ x: a.x + (b.x - a.x) * s / count, y: a.y + (b.y - a.y) * s / count })
  }
  return mask
}

export function applyStroke(base: Uint8ClampedArray, original: Uint8ClampedArray, coverage: Uint8Array, stroke: Stroke, selection?: Uint8Array | null): Uint8ClampedArray {
  if (base.length !== original.length || coverage.length * 4 !== base.length) throw new Error('笔画尺寸不一致')
  const result = base.slice()
  for (let p = 0; p < coverage.length; p++) {
    const amount = coverage[p] / 255 * (selection ? selection[p] / 255 : 1)
    if (!amount) continue
    const i = p * 4, a = base[i + 3] / 255
    if (stroke.tool === 'erase') { result[i + 3] = Math.round(base[i + 3] * (1 - amount)); continue }
    if (stroke.tool === 'restore') {
      const targetA = original[i + 3] / 255, outA = a * (1 - amount) + targetA * amount
      for (let c = 0; c < 3; c++) result[i + c] = outA ? Math.round((base[i + c] * a * (1 - amount) + original[i + c] * targetA * amount) / outA) : 0
      result[i + 3] = Math.round(outA * 255)
    } else {
      const outA = amount + a * (1 - amount)
      for (let c = 0; c < 3; c++) result[i + c] = outA ? Math.round((stroke.color[c] * amount + base[i + c] * a * (1 - amount)) / outA) : 0
      result[i + 3] = Math.round(outA * 255)
    }
  }
  return result
}

export function colorRegion(rgba: Uint8ClampedArray, width: number, height: number, point: Point, tolerance: number, connected: boolean, selection?: Uint8Array | null): Uint8Array {
  const mask = new Uint8Array(width * height), sx = Math.floor(point.x), sy = Math.floor(point.y)
  if (sx < 0 || sx >= width || sy < 0 || sy >= height) return mask
  const seed = sy * width + sx, color = rgba.slice(seed * 4, seed * 4 + 3), limit = clamp(tolerance, 0, 442) ** 2
  const matches = (p: number) => rgba[p * 4 + 3] > 0 && (!selection || selection[p] > 0) && (rgba[p * 4] - color[0]) ** 2 + (rgba[p * 4 + 1] - color[1]) ** 2 + (rgba[p * 4 + 2] - color[2]) ** 2 <= limit
  if (!connected) { for (let p = 0; p < mask.length; p++) if (matches(p)) mask[p] = selection?.[p] ?? 255; return mask }
  const visited = new Uint8Array(mask.length), queue = new Int32Array(mask.length)
  let read = 0, write = 0
  queue[write++] = seed; visited[seed] = 1
  while (read < write) {
    const p = queue[read++]
    if (!matches(p)) continue
    mask[p] = selection?.[p] ?? 255
    const x = p % width, neighbors = [x > 0 ? p - 1 : -1, x + 1 < width ? p + 1 : -1, p >= width ? p - width : -1, p + width < mask.length ? p + width : -1]
    for (const n of neighbors) if (n >= 0 && !visited[n]) { visited[n] = 1; queue[write++] = n }
  }
  return mask
}

/** Minimal alpha with an RGB reconstruction; unlike the reference it preserves input alpha. */
export { colorToAlpha } from '../cutout-processing/colorToAlpha'

export function moveSelection(rgba: Uint8ClampedArray, width: number, height: number, selection: Uint8Array, dx: number, dy: number): { rgba: Uint8ClampedArray; selection: Uint8Array } {
  dx = Math.round(dx); dy = Math.round(dy)
  for (let p = 0; p < selection.length; p++) if (selection[p] && (p % width + dx < 0 || p % width + dx >= width || Math.floor(p / width) + dy < 0 || Math.floor(p / width) + dy >= height)) throw new Error('移动会超出画布；请缩小位移，避免裁掉选区')
  const result = rgba.slice(), moved = new Uint8Array(selection.length)
  for (let p = 0; p < selection.length; p++) if (selection[p]) result[p * 4 + 3] = Math.round(rgba[p * 4 + 3] * (1 - selection[p] / 255))
  for (let p = 0; p < selection.length; p++) if (selection[p]) {
    const target = p + dx + dy * width, from = p * 4, to = target * 4, amount = selection[p] / 255, a = rgba[from + 3] / 255 * amount, b = result[to + 3] / 255, out = a + b * (1 - a)
    for (let c = 0; c < 3; c++) result[to + c] = out ? Math.round((rgba[from + c] * a + result[to + c] * b * (1 - a)) / out) : 0
    result[to + 3] = Math.round(out * 255); moved[target] = selection[p]
  }
  return { rgba: result, selection: moved }
}

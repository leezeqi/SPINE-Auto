export type ColorClearOptions = {
  color: [number, number, number]
  tolerance: number
  connected: boolean
  point?: { x: number; y: number }
  softness: number
}

const MAX_RGB_DISTANCE = 442

function assertFiniteRange(value: number, name: string, minimum: number, maximum: number): void {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    throw new RangeError(`${name} must be between ${minimum} and ${maximum}`)
  }
}

function validateInput(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: ColorClearOptions,
  selection?: Uint8Array | null,
): void {
  if (!(rgba instanceof Uint8ClampedArray)) throw new TypeError('rgba must be a Uint8ClampedArray')
  if (!Number.isInteger(width) || width <= 0 || !Number.isInteger(height) || height <= 0) {
    throw new RangeError('width and height must be positive integers')
  }
  const pixels = width * height
  if (!Number.isSafeInteger(pixels) || rgba.length !== pixels * 4) throw new RangeError('rgba dimensions do not match width and height')
  if (!options || typeof options !== 'object') throw new TypeError('options are required')
  if (!Array.isArray(options.color) || options.color.length !== 3) throw new TypeError('color must contain three RGB channels')
  for (const channel of options.color) {
    if (!Number.isInteger(channel) || channel < 0 || channel > 255) throw new RangeError('color channels must be integers between 0 and 255')
  }
  assertFiniteRange(options.tolerance, 'tolerance', 0, MAX_RGB_DISTANCE)
  assertFiniteRange(options.softness, 'softness', 0, MAX_RGB_DISTANCE)
  if (typeof options.connected !== 'boolean') throw new TypeError('connected must be a boolean')
  if (selection !== undefined && selection !== null) {
    if (!(selection instanceof Uint8Array) || selection.length !== pixels) throw new RangeError('selection dimensions do not match width and height')
  }
  if (options.connected && !options.point) throw new TypeError('point is required for connected color clearing')
  if (options.point) {
    if (!Number.isFinite(options.point.x) || !Number.isFinite(options.point.y)) throw new TypeError('point coordinates must be finite')
    const x = Math.floor(options.point.x)
    const y = Math.floor(options.point.y)
    if (x < 0 || x >= width || y < 0 || y >= height) throw new RangeError('point is outside the image')
  }
}

function smoothstep(value: number): number {
  return value * value * (3 - 2 * value)
}

/**
 * Clears pixels by RGB Euclidean distance while retaining their source RGB.
 * The input is a frozen preview baseline: it is never mutated or reused as a
 * previous preview result.
 */
export function clearColor(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  options: ColorClearOptions,
  selection?: Uint8Array | null,
): Uint8ClampedArray {
  validateInput(rgba, width, height, options, selection)
  const result = rgba.slice()
  const pixels = width * height
  const [red, green, blue] = options.color
  const inner = options.tolerance
  const outer = Math.min(MAX_RGB_DISTANCE, inner + options.softness)
  const innerSquared = inner * inner
  const outerSquared = outer * outer

  const removalAt = (pixel: number): number => {
    const offset = pixel * 4
    if (rgba[offset + 3] === 0 || (selection && selection[pixel] === 0)) return 0
    const redDelta = rgba[offset] - red
    const greenDelta = rgba[offset + 1] - green
    const blueDelta = rgba[offset + 2] - blue
    const distanceSquared = redDelta * redDelta + greenDelta * greenDelta + blueDelta * blueDelta
    if (distanceSquared <= innerSquared) return 1
    if (options.softness === 0 || distanceSquared >= outerSquared) return 0
    const distance = Math.sqrt(distanceSquared)
    const normalized = Math.min(1, Math.max(0, (distance - inner) / options.softness))
    return 1 - smoothstep(normalized)
  }

  const applyRemoval = (pixel: number, removal: number): void => {
    if (removal <= 0) return
    const selectionStrength = selection ? selection[pixel] / 255 : 1
    const offset = pixel * 4
    result[offset + 3] = Math.round(rgba[offset + 3] * (1 - removal * selectionStrength))
  }

  if (!options.connected) {
    for (let pixel = 0; pixel < pixels; pixel += 1) applyRemoval(pixel, removalAt(pixel))
    return result
  }

  const point = options.point as { x: number; y: number }
  const seedX = Math.floor(point.x)
  const seedY = Math.floor(point.y)
  const seed = seedY * width + seedX
  if (rgba[seed * 4 + 3] === 0 || (selection && selection[seed] === 0)) return result
  const seedRemoval = removalAt(seed)
  if (seedRemoval <= 0) return result

  const visited = new Uint8Array(pixels)
  const queue = new Uint32Array(pixels)
  let read = 0
  let write = 0
  queue[write++] = seed
  visited[seed] = 1
  const enqueue = (next: number): void => {
    if (!visited[next]) {
      visited[next] = 1
      queue[write++] = next
    }
  }

  while (read < write) {
    const pixel = queue[read++]
    const removal = removalAt(pixel)
    if (removal <= 0) continue
    applyRemoval(pixel, removal)

    const x = pixel % width
    if (x > 0) enqueue(pixel - 1)
    if (x + 1 < width) enqueue(pixel + 1)
    if (pixel >= width) enqueue(pixel - width)
    if (pixel + width < pixels) enqueue(pixel + width)
  }

  return result
}

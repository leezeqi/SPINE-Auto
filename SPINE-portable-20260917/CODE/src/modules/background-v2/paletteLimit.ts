import type { Raster } from '../cutout-processing/types.ts'
import * as v from './validationPrimitives.ts'

export const PALETTE_LIMIT_VERSION = 'palette-limit-v2'

export type PaletteLimitStats = {
  requestedColors: number
  inputColors: number
  outputColors: number
  visiblePixels: number
  alphaWeight: number
}

export type PaletteLimitResult = {
  raster: Raster
  stats: PaletteLimitStats
}

type Bucket = {
  start: number
  end: number
  minR: number
  maxR: number
  minG: number
  maxG: number
  minB: number
  maxB: number
  weight: number
  weightedR: number
  weightedG: number
  weightedB: number
}

const MAX_PIXELS = 16_000_000
const SMALL_UNIQUE_LIMIT = 65_536
const DENSE_RGB_COUNT = 1 << 24
const ABORT_INTERVAL_MASK = 65_535

function abortIfNeeded(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw v.invalid('BG_PIPELINE_ABORTED', 'Background processing was cancelled')
  }
}

function validateRaster(source: Raster): void {
  if (!source || typeof source !== 'object') {
    throw v.invalid('BG_PALETTE_RASTER_INVALID', 'Palette source must be a raster')
  }
  v.integer(source.width, 'palette.source.width', 1)
  v.integer(source.height, 'palette.source.height', 1)
  const pixels = source.width * source.height
  if (!Number.isSafeInteger(pixels) || pixels > MAX_PIXELS) {
    throw v.invalid('BG_PIXEL_BUDGET', `Palette source exceeds the ${MAX_PIXELS} pixel budget`)
  }
  if (!(source.rgba instanceof Uint8ClampedArray)) {
    throw v.invalid('BG_PALETTE_RASTER_INVALID', 'Palette source rgba must be Uint8ClampedArray')
  }
  if (typeof SharedArrayBuffer !== 'undefined' && source.rgba.buffer instanceof SharedArrayBuffer) {
    throw v.invalid('BG_SHARED_BYTES_REJECTED', 'Shared palette source bytes are not allowed')
  }
  if (source.rgba.length !== pixels * 4) {
    throw v.invalid('BG_PALETTE_RASTER_INVALID', 'Palette source rgba length does not match its dimensions')
  }
}

function nextPowerOfTwo(value: number): number {
  let result = 8
  while (result < value) result *= 2
  return result
}

function packedRgb(r: number, g: number, b: number): number {
  return (r << 16) | (g << 8) | b
}

function channelValue(key: number, channel: number): number {
  if (channel === 0) return (key >>> 16) & 255
  if (channel === 1) return (key >>> 8) & 255
  return key & 255
}

function hashSlot(key: number, mask: number): number {
  const mixed = Math.imul(key ^ (key >>> 12), 0x9e3779b1)
  return mixed & mask
}

export function paletteLimitV2(
  source: Raster,
  colors: number,
  signal?: AbortSignal,
): PaletteLimitResult {
  abortIfNeeded(signal)
  validateRaster(source)
  v.integer(colors, 'palette.colors', 2, 256)

  const pixelCount = source.width * source.height
  const smallKeyCapacity = Math.min(pixelCount, SMALL_UNIQUE_LIMIT)
  const smallSlotCapacity = nextPowerOfTwo(Math.max(2, smallKeyCapacity * 2))
  let smallSlots: Uint32Array | undefined = new Uint32Array(smallSlotCapacity)
  let smallWeights: Uint32Array | undefined = new Uint32Array(smallSlotCapacity)
  let uniqueKeys: Uint32Array = new Uint32Array(smallKeyCapacity)
  let denseWeights: Uint32Array | undefined
  let uniqueCount = 0
  let visiblePixels = 0
  let alphaWeight = 0
  const smallMask = smallSlotCapacity - 1

  const findSmallSlot = (key: number): number => {
    let slot = hashSlot(key, smallMask)
    const storedKey = key + 1
    let probes = 0
    while (smallSlots![slot] !== 0 && smallSlots![slot] !== storedKey) {
      slot = (slot + 1) & smallMask
      probes += 1
      if ((probes & ABORT_INTERVAL_MASK) === 0) abortIfNeeded(signal)
    }
    return slot
  }

  const promoteToDense = (): void => {
    const promotedWeights = new Uint32Array(DENSE_RGB_COUNT)
    const promotedKeys = new Uint32Array(pixelCount)
    for (let index = 0; index < uniqueCount; index += 1) {
      if ((index & ABORT_INTERVAL_MASK) === 0) abortIfNeeded(signal)
      const key = uniqueKeys[index]
      const slot = findSmallSlot(key)
      promotedKeys[index] = key
      promotedWeights[key] = smallWeights![slot]
    }
    denseWeights = promotedWeights
    uniqueKeys = promotedKeys
    smallSlots = undefined
    smallWeights = undefined
  }

  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    if ((pixel & ABORT_INTERVAL_MASK) === 0) abortIfNeeded(signal)
    const offset = pixel * 4
    const alpha = source.rgba[offset + 3]
    if (alpha === 0) continue
    visiblePixels += 1
    alphaWeight += alpha
    const key = packedRgb(source.rgba[offset], source.rgba[offset + 1], source.rgba[offset + 2])

    if (denseWeights) {
      if (denseWeights[key] === 0) {
        uniqueKeys[uniqueCount] = key
        uniqueCount += 1
      }
      denseWeights[key] += alpha
      continue
    }

    const slot = findSmallSlot(key)
    if (smallSlots![slot] === 0) {
      if (uniqueCount === smallKeyCapacity) {
        promoteToDense()
        uniqueKeys[uniqueCount] = key
        uniqueCount += 1
        denseWeights![key] = alpha
        continue
      }
      smallSlots![slot] = key + 1
      uniqueKeys[uniqueCount] = key
      uniqueCount += 1
    }
    smallWeights![slot] += alpha
  }
  abortIfNeeded(signal)

  const baseStats = {
    requestedColors: colors,
    inputColors: uniqueCount,
    visiblePixels,
    alphaWeight,
  }
  if (uniqueCount <= colors) {
    return {
      raster: {
        width: source.width,
        height: source.height,
        rgba: new Uint8ClampedArray(source.rgba),
      },
      stats: { ...baseStats, outputColors: uniqueCount },
    }
  }

  const orderedKeys = denseWeights ? uniqueKeys : new Uint32Array(uniqueCount)
  if (!denseWeights) orderedKeys.set(uniqueKeys.subarray(0, uniqueCount))
  const scratch = new Uint32Array(uniqueCount)

  const getWeight = (key: number): number => {
    if (denseWeights) return denseWeights[key]
    return smallWeights![findSmallSlot(key)]
  }

  const makeBucket = (start: number, end: number): Bucket => {
    let minR = 255
    let maxR = 0
    let minG = 255
    let maxG = 0
    let minB = 255
    let maxB = 0
    let weight = 0
    let weightedR = 0
    let weightedG = 0
    let weightedB = 0
    for (let index = start; index < end; index += 1) {
      if (((index - start) & ABORT_INTERVAL_MASK) === 0) abortIfNeeded(signal)
      const key = orderedKeys[index]
      const r = (key >>> 16) & 255
      const g = (key >>> 8) & 255
      const b = key & 255
      const keyWeight = getWeight(key)
      if (r < minR) minR = r
      if (r > maxR) maxR = r
      if (g < minG) minG = g
      if (g > maxG) maxG = g
      if (b < minB) minB = b
      if (b > maxB) maxB = b
      weight += keyWeight
      weightedR += r * keyWeight
      weightedG += g * keyWeight
      weightedB += b * keyWeight
    }
    return {
      start,
      end,
      minR,
      maxR,
      minG,
      maxG,
      minB,
      maxB,
      weight,
      weightedR,
      weightedG,
      weightedB,
    }
  }

  const radixCounts = new Uint32Array(256)
  const radixPass = (
    from: Uint32Array,
    to: Uint32Array,
    start: number,
    end: number,
    channel: number,
  ): void => {
    radixCounts.fill(0)
    for (let index = start; index < end; index += 1) {
      if (((index - start) & ABORT_INTERVAL_MASK) === 0) abortIfNeeded(signal)
      radixCounts[channelValue(from[index], channel)] += 1
    }
    let writeOffset = start
    for (let value = 0; value < 256; value += 1) {
      const count = radixCounts[value]
      radixCounts[value] = writeOffset
      writeOffset += count
    }
    for (let index = start; index < end; index += 1) {
      if (((index - start) & ABORT_INTERVAL_MASK) === 0) abortIfNeeded(signal)
      const key = from[index]
      const value = channelValue(key, channel)
      to[radixCounts[value]] = key
      radixCounts[value] += 1
    }
  }

  const sortBucket = (bucket: Bucket, channel: number): void => {
    const { start, end } = bucket
    radixPass(orderedKeys, scratch, start, end, 2)
    radixPass(scratch, orderedKeys, start, end, 1)
    radixPass(orderedKeys, scratch, start, end, 0)
    radixPass(scratch, orderedKeys, start, end, channel)
  }

  const bins: Bucket[] = [makeBucket(0, uniqueCount)]
  while (bins.length < colors) {
    abortIfNeeded(signal)
    let choiceIndex = -1
    let choiceChannel = 0
    let choiceRange = -1
    for (let index = 0; index < bins.length; index += 1) {
      const bin = bins[index]
      if (bin.end - bin.start < 2) continue
      const ranges = [bin.maxR - bin.minR, bin.maxG - bin.minG, bin.maxB - bin.minB]
      for (let channel = 0; channel < 3; channel += 1) {
        if (ranges[channel] > choiceRange) {
          choiceIndex = index
          choiceChannel = channel
          choiceRange = ranges[channel]
        }
      }
    }
    if (choiceIndex < 0) break

    const chosen = bins.splice(choiceIndex, 1)[0]
    sortBucket(chosen, choiceChannel)
    const half = chosen.weight / 2
    let cumulative = 0
    let split = chosen.start + 1
    for (; split < chosen.end; split += 1) {
      cumulative += getWeight(orderedKeys[split - 1])
      if (cumulative >= half) break
    }
    split = Math.min(chosen.end - 1, split)
    bins.push(makeBucket(chosen.start, split), makeBucket(split, chosen.end))
  }

  const representatives = new Uint32Array(bins.length)
  const outputColorSet = new Set<number>()
  for (let binIndex = 0; binIndex < bins.length; binIndex += 1) {
    const bin = bins[binIndex]
    const representative = packedRgb(
      Math.round(bin.weightedR / bin.weight),
      Math.round(bin.weightedG / bin.weight),
      Math.round(bin.weightedB / bin.weight),
    )
    representatives[binIndex] = representative
    outputColorSet.add(representative)
  }

  for (let binIndex = 0; binIndex < bins.length; binIndex += 1) {
    const bin = bins[binIndex]
    const storedRepresentative = representatives[binIndex] + 1
    for (let index = bin.start; index < bin.end; index += 1) {
      if (((index - bin.start) & ABORT_INTERVAL_MASK) === 0) abortIfNeeded(signal)
      const key = orderedKeys[index]
      if (denseWeights) denseWeights[key] = storedRepresentative
      else smallWeights![findSmallSlot(key)] = storedRepresentative
    }
  }

  const output = new Uint8ClampedArray(source.rgba)
  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    if ((pixel & ABORT_INTERVAL_MASK) === 0) abortIfNeeded(signal)
    const offset = pixel * 4
    if (output[offset + 3] === 0) continue
    const key = packedRgb(output[offset], output[offset + 1], output[offset + 2])
    const storedRepresentative = denseWeights
      ? denseWeights[key]
      : smallWeights![findSmallSlot(key)]
    const representative = storedRepresentative - 1
    output[offset] = (representative >>> 16) & 255
    output[offset + 1] = (representative >>> 8) & 255
    output[offset + 2] = representative & 255
  }
  abortIfNeeded(signal)

  return {
    raster: { width: source.width, height: source.height, rgba: output },
    stats: { ...baseStats, outputColors: outputColorSet.size },
  }
}

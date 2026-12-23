import type { Raster } from '../cutout-processing/types.ts'
import type { ColorAdjustments } from './documentTypes.ts'
import { validateStage } from './recipeValidation.ts'
import * as v from './validationPrimitives.ts'

export const COLOR_ADJUSTMENTS_VERSION = 'color-adjustments-v2'

const MAX_PIXELS = 16_000_000
const ABORT_INTERVAL_MASK = 65_535
const DEGREES_TO_RADIANS = Math.PI / 180

function abortIfNeeded(signal?: AbortSignal): void {
  if (signal?.aborted) v.invalid('BG_PIPELINE_ABORTED', 'colorAdjustments')
}

function validateRaster(source: Raster): number {
  if (!source || typeof source !== 'object') {
    v.invalid('BG_PIPELINE_RASTER_INVALID', 'colorAdjustments.source')
  }
  v.integer(source.width, 'colorAdjustments.source.width', 1)
  v.integer(source.height, 'colorAdjustments.source.height', 1)
  const pixels = source.width * source.height
  if (!Number.isSafeInteger(pixels) || pixels > MAX_PIXELS) {
    v.invalid('BG_PIXEL_BUDGET', 'colorAdjustments.source')
  }
  if (!(source.rgba instanceof Uint8ClampedArray) || source.rgba.length !== pixels * 4) {
    v.invalid('BG_PIPELINE_RASTER_INVALID', 'colorAdjustments.source')
  }
  if (typeof SharedArrayBuffer !== 'undefined' && source.rgba.buffer instanceof SharedArrayBuffer) {
    v.invalid('BG_SHARED_BYTES_REJECTED', 'colorAdjustments.source')
  }
  return pixels
}

function clampUnit(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value
}

export function colorAdjustmentsV2(
  source: Raster,
  stage: ColorAdjustments,
  signal?: AbortSignal,
): Raster {
  abortIfNeeded(signal)
  const pixelCount = validateRaster(source)
  validateStage(stage, { width: source.width, height: source.height })
  if (stage.id !== 'color-adjustments') v.invalid('BG_KERNEL_OPERATION_MISMATCH', 'colorAdjustments.stage.id')

  const rgba = new Uint8ClampedArray(source.rgba)
  const useBrightness = stage.enabled && stage.brightness !== 0
  const useContrast = stage.enabled && stage.contrast !== 0
  const useSaturation = stage.enabled && stage.saturation !== 0
  const useHue = stage.enabled && stage.hue !== 0 && stage.hue !== 360
  const useVibrance = stage.enabled && stage.vibrance !== 0

  if (!useBrightness && !useContrast && !useSaturation && !useHue && !useVibrance) {
    abortIfNeeded(signal)
    return { width: source.width, height: source.height, rgba }
  }

  const brightness = 1 + stage.brightness / 100
  const contrast = 1 + stage.contrast / 100
  const saturation = 1 + stage.saturation / 100

  let hue00 = 1
  let hue01 = 0
  let hue02 = 0
  let hue10 = 0
  let hue11 = 1
  let hue12 = 0
  let hue20 = 0
  let hue21 = 0
  let hue22 = 1
  if (useHue) {
    const radians = stage.hue * DEGREES_TO_RADIANS
    const cosine = Math.cos(radians)
    const sine = Math.sin(radians)
    hue00 = .213 + cosine * .787 - sine * .213
    hue01 = .715 - cosine * .715 - sine * .715
    hue02 = .072 - cosine * .072 + sine * .928
    hue10 = .213 - cosine * .213 + sine * .143
    hue11 = .715 + cosine * .285 + sine * .140
    hue12 = .072 - cosine * .072 - sine * .283
    hue20 = .213 - cosine * .213 - sine * .787
    hue21 = .715 - cosine * .715 + sine * .715
    hue22 = .072 + cosine * .928 + sine * .072
  }

  for (let pixel = 0; pixel < pixelCount; pixel += 1) {
    if ((pixel & ABORT_INTERVAL_MASK) === 0) abortIfNeeded(signal)
    const offset = pixel * 4
    // This stage deliberately preserves hidden RGB. Pipeline finalization owns
    // the separate policy of clearing RGB at alpha zero.
    if (source.rgba[offset + 3] === 0) continue

    let red = source.rgba[offset] / 255
    let green = source.rgba[offset + 1] / 255
    let blue = source.rgba[offset + 2] / 255

    if (useBrightness) {
      red = clampUnit(red * brightness)
      green = clampUnit(green * brightness)
      blue = clampUnit(blue * brightness)
    }

    if (useContrast) {
      red = clampUnit((red - .5) * contrast + .5)
      green = clampUnit((green - .5) * contrast + .5)
      blue = clampUnit((blue - .5) * contrast + .5)
    }

    if (useSaturation) {
      const nextRed = (.213 + .787 * saturation) * red
        + (.715 - .715 * saturation) * green
        + (.072 - .072 * saturation) * blue
      const nextGreen = (.213 - .213 * saturation) * red
        + (.715 + .285 * saturation) * green
        + (.072 - .072 * saturation) * blue
      const nextBlue = (.213 - .213 * saturation) * red
        + (.715 - .715 * saturation) * green
        + (.072 + .928 * saturation) * blue
      red = clampUnit(nextRed)
      green = clampUnit(nextGreen)
      blue = clampUnit(nextBlue)
    }

    if (useHue) {
      const nextRed = hue00 * red + hue01 * green + hue02 * blue
      const nextGreen = hue10 * red + hue11 * green + hue12 * blue
      const nextBlue = hue20 * red + hue21 * green + hue22 * blue
      red = clampUnit(nextRed)
      green = clampUnit(nextGreen)
      blue = clampUnit(nextBlue)
    }

    if (useVibrance) {
      const average = (red + green + blue) / 3
      const maximum = Math.max(red, green, blue)
      const amount = (maximum - average) * (-stage.vibrance * 3)
      red = clampUnit(red * (1 - amount) + maximum * amount)
      green = clampUnit(green * (1 - amount) + maximum * amount)
      blue = clampUnit(blue * (1 - amount) + maximum * amount)
    }

    rgba[offset] = Math.round(red * 255)
    rgba[offset + 1] = Math.round(green * 255)
    rgba[offset + 2] = Math.round(blue * 255)
  }
  abortIfNeeded(signal)
  return { width: source.width, height: source.height, rgba }
}

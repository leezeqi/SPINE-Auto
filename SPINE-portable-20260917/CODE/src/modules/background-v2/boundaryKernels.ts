import { applyCutoutStages } from '../cutout-processing/stages.ts';
import type { CutoutStage, Raster, RGB } from '../cutout-processing/types.ts';
import { squaredDistanceToAlphaZero } from './exactDistance.ts';
import * as v from './validationPrimitives.ts';

const MAXIMUM_PIXELS = 16_000_000;
const COLOR_DISTANCE_SCALE = 441.67;

export type BoundaryAntiAliasOptions = {
  backgroundRgb: RGB;
  tolerancePct: number;
  boundaryBand: number;
};

/**
 * Applies only the SoftMatte Euclidean color-distance boundary softening step.
 * The distance field comes from the current Alpha=0 pixels, so a separately
 * removed seed participates without rerunning segmentation or chroma cleanup.
 */
export function boundaryAntiAlias(
  source: Raster,
  options: BoundaryAntiAliasOptions,
  signal?: AbortSignal,
): Raster {
  validateRaster(source);
  const values = v.object(
    options,
    'boundary.antiAlias',
    ['backgroundRgb', 'tolerancePct', 'boundaryBand'],
  );
  const backgroundRgb = v.rgb(values.backgroundRgb, 'boundary.antiAlias.backgroundRgb');
  const tolerancePct = v.number(values.tolerancePct, 'boundary.antiAlias.tolerancePct', 0, 100, 1);
  const boundaryBand = v.number(values.boundaryBand, 'boundary.antiAlias.boundaryBand', 1, 8, 0.5);
  checkAbort(signal);

  const rgba = new Uint8ClampedArray(source.rgba);
  const tolerance = tolerancePct / 100 * COLOR_DISTANCE_SCALE;
  // A zero tolerance is an explicit bypass. It also avoids colorDistance / 0.
  if (tolerance === 0) {
    checkAbort(signal);
    return { width: source.width, height: source.height, rgba };
  }

  const outer = tolerance * 1.5;
  const squared = squaredDistanceToAlphaZero(source, { outsideTransparent: false, signal });
  for (let y = 0; y < source.height; y += 1) {
    checkAbort(signal);
    const row = y * source.width;
    for (let x = 0; x < source.width; x += 1) {
      const pixel = row + x;
      const offset = pixel * 4;
      const alpha = source.rgba[offset + 3]!;
      if (alpha === 0) continue;
      const distance = Math.sqrt(squared[pixel]!);
      if (distance > boundaryBand) continue;
      const red = source.rgba[offset]! - backgroundRgb[0];
      const green = source.rgba[offset + 1]! - backgroundRgb[1];
      const blue = source.rgba[offset + 2]! - backgroundRgb[2];
      const colorDistance = Math.sqrt(red * red + green * green + blue * blue);
      if (colorDistance >= outer) continue;
      const ratio = Math.max(distance / boundaryBand, colorDistance / outer);
      rgba[offset + 3] = Math.round(alpha * smooth(ratio));
    }
  }
  checkAbort(signal);
  return { width: source.width, height: source.height, rgba };
}

/** A separable Gaussian over Alpha, constrained so the stage never grows Alpha. */
export function gaussianAlphaV2(source: Raster, sigma: number, signal?: AbortSignal): Raster {
  const count = validateRaster(source);
  const validatedSigma = v.number(sigma, 'boundary.gaussianSigma', 0, 3, 0.1);
  checkAbort(signal);
  const rgba = new Uint8ClampedArray(source.rgba);
  if (validatedSigma === 0) {
    checkAbort(signal);
    return { width: source.width, height: source.height, rgba };
  }

  const radius = Math.ceil(validatedSigma * 2.5);
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let index = 0; index < kernel.length; index += 1) {
    const distance = index - radius;
    kernel[index] = Math.exp(-(distance * distance) / (2 * validatedSigma * validatedSigma));
    sum += kernel[index]!;
  }
  for (let index = 0; index < kernel.length; index += 1) {
    kernel[index] = kernel[index]! / sum;
  }

  const intermediate = new Float32Array(count);
  for (let y = 0; y < source.height; y += 1) {
    checkAbort(signal);
    for (let x = 0; x < source.width; x += 1) {
      let value = 0;
      for (let step = -radius; step <= radius; step += 1) {
        const sampleX = Math.min(source.width - 1, Math.max(0, x + step));
        value += source.rgba[(y * source.width + sampleX) * 4 + 3]! * kernel[step + radius]!;
      }
      intermediate[y * source.width + x] = value;
    }
  }
  for (let y = 0; y < source.height; y += 1) {
    checkAbort(signal);
    for (let x = 0; x < source.width; x += 1) {
      const pixel = y * source.width + x;
      const offset = pixel * 4 + 3;
      const inputAlpha = source.rgba[offset]!;
      if (inputAlpha === 0) {
        rgba[offset] = 0;
        continue;
      }
      let value = 0;
      for (let step = -radius; step <= radius; step += 1) {
        const sampleY = Math.min(source.height - 1, Math.max(0, y + step));
        value += intermediate[sampleY * source.width + x]! * kernel[step + radius]!;
      }
      rgba[offset] = Math.min(inputAlpha, Math.round(value));
    }
  }
  checkAbort(signal);
  return { width: source.width, height: source.height, rgba };
}

/**
 * Preserves the legacy cosine feather meaning. Because visible pixel centres are
 * at least one pixel from an Alpha=0 centre, radii at or below 1 can be a no-op.
 */
export function featherAlphaV2(source: Raster, radius: number, signal?: AbortSignal): Raster {
  const count = validateRaster(source);
  const validatedRadius = v.number(radius, 'boundary.featherRadius', 0, 20, 0.5);
  checkAbort(signal);
  const rgba = new Uint8ClampedArray(source.rgba);
  if (validatedRadius === 0) {
    checkAbort(signal);
    return { width: source.width, height: source.height, rgba };
  }

  const squared = squaredDistanceToAlphaZero(source, { outsideTransparent: false, signal });
  for (let pixel = 0; pixel < count; pixel += 1) {
    if ((pixel & 65_535) === 0) checkAbort(signal);
    const offset = pixel * 4 + 3;
    const inputAlpha = source.rgba[offset]!;
    if (inputAlpha === 0) continue;
    const distanceRatio = Math.min(Math.sqrt(squared[pixel]!) / validatedRadius, 1);
    rgba[offset] = Math.round(inputAlpha * (1 - Math.cos(Math.PI * distanceRatio)) / 2);
  }
  checkAbort(signal);
  return { width: source.width, height: source.height, rgba };
}

/** Runs the existing layered-edge-erosion stage without changing its semantics. */
export function layeredErosionV2(
  source: Raster,
  stage: Extract<CutoutStage, { id: 'layered-edge-erosion' }>,
  signal?: AbortSignal,
): Raster {
  validateRaster(source);
  const values = v.object(
    stage,
    'boundary.layeredErosion',
    ['id', 'enabled', 'iterations', 'boundaryThreshold', 'decrement', 'dimRgb'],
  );
  v.enumeration(values.id, 'boundary.layeredErosion.id', ['layered-edge-erosion'] as const);
  const enabled = v.bool(values.enabled, 'boundary.layeredErosion.enabled');
  const iterations = v.integer(values.iterations, 'boundary.layeredErosion.iterations', 0, 56);
  const boundaryThreshold = v.integer(
    values.boundaryThreshold,
    'boundary.layeredErosion.boundaryThreshold',
    0,
    255,
  );
  const decrement = v.integer(values.decrement, 'boundary.layeredErosion.decrement', 1, 255);
  const dimRgb = v.bool(values.dimRgb, 'boundary.layeredErosion.dimRgb');
  checkAbort(signal);

  if (!enabled || iterations === 0) {
    const rgba = new Uint8ClampedArray(source.rgba);
    checkAbort(signal);
    return { width: source.width, height: source.height, rgba };
  }
  const output = applyCutoutStages({
    source,
    stages: [{
      id: 'layered-edge-erosion',
      enabled,
      iterations,
      boundaryThreshold,
      decrement,
      dimRgb,
    }],
  });
  checkAbort(signal);
  return { width: output.width, height: output.height, rgba: output.rgba };
}

function validateRaster(source: Raster): number {
  if (!source || typeof source !== 'object') {
    v.invalid('BG_BOUNDARY_RASTER_INVALID', 'boundary.source');
  }
  const width = v.integer(source.width, 'boundary.source.width', 1, MAXIMUM_PIXELS);
  const height = v.integer(source.height, 'boundary.source.height', 1, MAXIMUM_PIXELS);
  const count = width * height;
  if (count > MAXIMUM_PIXELS) v.invalid('BG_PIXEL_BUDGET', 'boundary.source');
  if (!(source.rgba instanceof Uint8ClampedArray) || source.rgba.length !== count * 4) {
    v.invalid('BG_BOUNDARY_RASTER_INVALID', 'boundary.source.rgba');
  }
  if (typeof SharedArrayBuffer !== 'undefined' && source.rgba.buffer instanceof SharedArrayBuffer) {
    v.invalid('BG_SHARED_BYTES_REJECTED', 'boundary.source.rgba');
  }
  return count;
}

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) v.invalid('BG_PIPELINE_ABORTED', 'boundary');
}

function smooth(value: number): number {
  return value * value * (3 - 2 * value);
}

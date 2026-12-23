import type { PixelPoint, Raster, RGB } from '../cutout-processing/types.ts';
import * as v from './validationPrimitives.ts';

export const SEED_CLEAR_VERSION = 'seed-clear-v2' as const;

const MAXIMUM_PIXELS = 16_000_000;

type SeedInput = {
  point: PixelPoint;
  sampledRgb: RGB;
  tolerancePct: number;
  enabled: boolean;
};

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) v.invalid('BG_PIPELINE_ABORTED', 'seedClear');
}

function validateRaster(source: Raster): number {
  if (!source || typeof source !== 'object') {
    v.invalid('BG_SEED_RASTER_INVALID', 'seedClear.source');
  }
  const width = v.integer(source.width, 'seedClear.source.width', 1, MAXIMUM_PIXELS);
  const height = v.integer(source.height, 'seedClear.source.height', 1, MAXIMUM_PIXELS);
  const count = width * height;
  if (count > MAXIMUM_PIXELS) v.invalid('BG_PIXEL_BUDGET', 'seedClear.source');
  if (!(source.rgba instanceof Uint8ClampedArray) || source.rgba.length !== count * 4) {
    v.invalid('BG_SEED_RASTER_INVALID', 'seedClear.source.rgba');
  }
  if (typeof SharedArrayBuffer !== 'undefined' && source.rgba.buffer instanceof SharedArrayBuffer) {
    v.invalid('BG_SHARED_BYTES_REJECTED', 'seedClear.source.rgba');
  }
  return count;
}

function validateMask(value: unknown, count: number, path: string): asserts value is Uint8Array {
  if (!(value instanceof Uint8Array) || value.length !== count) {
    v.invalid('BG_MASK_DIMENSIONS', path);
  }
  if (typeof SharedArrayBuffer !== 'undefined' && value.buffer instanceof SharedArrayBuffer) {
    v.invalid('BG_SHARED_BYTES_REJECTED', path);
  }
}

function validateSeed(source: Raster, seed: SeedInput): {
  point: PixelPoint;
  sampledRgb: RGB;
  tolerancePct: number;
  enabled: boolean;
} {
  const value = v.object(seed, 'seedClear.seed', ['point', 'sampledRgb', 'tolerancePct', 'enabled']);
  const rawPoint = v.object(value.point, 'seedClear.seed.point', ['x', 'y']);
  const point = {
    x: v.integer(rawPoint.x, 'seedClear.seed.point.x', 0, source.width - 1),
    y: v.integer(rawPoint.y, 'seedClear.seed.point.y', 0, source.height - 1),
  };
  const sampledRgb = v.rgb(value.sampledRgb, 'seedClear.seed.sampledRgb');
  const tolerancePct = v.integer(value.tolerancePct, 'seedClear.seed.tolerancePct', 0, 100);
  const enabled = v.bool(value.enabled, 'seedClear.seed.enabled');
  const offset = (point.y * source.width + point.x) * 4;
  for (let channel = 0; channel < 3; channel++) {
    if (sampledRgb[channel] !== source.rgba[offset + channel]) {
      v.invalid('BG_SEED_RGB_MISMATCH', `seedClear.seed.sampledRgb[${channel}]`);
    }
  }
  return { point, sampledRgb, tolerancePct, enabled };
}

/**
 * Flood one immutable source snapshot using four-neighbour connectivity.
 * Scope coverage is membership-only (>0); protection coverage is a barrier
 * at every non-zero byte. The result is always a newly owned binary mask.
 */
export function computeSeedMask(
  source: Raster,
  seed: SeedInput,
  scope: Uint8Array,
  protection?: Uint8Array,
  signal?: AbortSignal,
): Uint8Array {
  const count = validateRaster(source);
  const checkedSeed = validateSeed(source, seed);
  validateMask(scope, count, 'seedClear.scope');
  if (protection !== undefined) validateMask(protection, count, 'seedClear.protection');
  checkAbort(signal);

  const selected = new Uint8Array(count);
  if (!checkedSeed.enabled) {
    checkAbort(signal);
    return selected;
  }

  const visited = new Uint8Array(count);
  const queue = new Int32Array(count);
  const seedIndex = checkedSeed.point.y * source.width + checkedSeed.point.x;
  let head = 0;
  let tail = 0;

  const visit = (pixel: number): void => {
    if (visited[pixel]) return;
    visited[pixel] = 1;
    const offset = pixel * 4;
    if (
      scope[pixel] === 0
      || (protection !== undefined && protection[pixel]! > 0)
      || source.rgba[offset + 3] === 0
    ) return;
    for (let channel = 0; channel < 3; channel++) {
      const difference = Math.abs(source.rgba[offset + channel]! - checkedSeed.sampledRgb[channel]!);
      if (difference * 100 > checkedSeed.tolerancePct * 255) return;
    }
    selected[pixel] = 255;
    queue[tail++] = pixel;
  };

  visit(seedIndex);
  while (head < tail) {
    if ((head & 4095) === 0) checkAbort(signal);
    const pixel = queue[head++]!;
    const x = pixel % source.width;
    if (x > 0) visit(pixel - 1);
    if (x + 1 < source.width) visit(pixel + 1);
    if (pixel >= source.width) visit(pixel - source.width);
    if (pixel + source.width < count) visit(pixel + source.width);
  }

  checkAbort(signal);
  return selected;
}

/** Clear every selected RGBA tuple while preserving all other bytes. */
export function applySeedMask(current: Raster, mask: Uint8Array, signal?: AbortSignal): Raster {
  const count = validateRaster(current);
  validateMask(mask, count, 'seedClear.mask');
  checkAbort(signal);
  for (let pixel = 0; pixel < count; pixel++) {
    if ((pixel & 65535) === 0) checkAbort(signal);
    const value = mask[pixel];
    if (value !== 0 && value !== 255) v.invalid('BG_MASK_BINARY_REQUIRED', `seedClear.mask[${pixel}]`);
  }
  const rgba = new Uint8ClampedArray(current.rgba);
  for (let pixel = 0; pixel < count; pixel++) {
    if ((pixel & 65535) === 0) checkAbort(signal);
    if (mask[pixel] === 255) rgba.fill(0, pixel * 4, pixel * 4 + 4);
  }
  checkAbort(signal);
  return { width: current.width, height: current.height, rgba };
}

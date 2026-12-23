import type { Raster, RGB } from '../cutout-processing/types.ts';
import * as v from './validationPrimitives.ts';

export const CANDIDATE_ISLANDS_VERSION = 'candidate-islands-v2' as const;

const MAXIMUM_PIXELS = 16_000_000;
const REASON_DELETED = 1;
const REASON_HIGH_ALPHA = 2;
const REASON_NON_BACKGROUND = 3;
const REASON_PROTECTED = 4;
const REASON_LOW_ALPHA = 5;
const REASON_BACKGROUND_UNCONFIRMED = 6;

export type CandidateIslandsOptions = {
  minimumArea: number | 'reference-by-image-size';
  alphaThreshold: number;
  backgroundRgb: RGB | null;
  tolerancePct: number;
  protection?: Uint8Array;
};

export type CandidateIslandsResult = {
  raster: Raster;
  candidateMask: Uint8Array;
  deletedMask: Uint8Array;
  retainedMask: Uint8Array;
  reasonMask: Uint8Array;
  stats: {
    components: number;
    candidateComponents: number;
    deletedPixels: number;
    retainedCandidatePixels: number;
    minimumArea: number;
  };
  reason: 'processed' | 'neutral-parameter' | 'background-unconfirmed' | 'no-candidates';
};

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) v.invalid('BG_PIPELINE_ABORTED', 'noiseCleanup');
}

function validateRaster(source: Raster): number {
  if (!source || typeof source !== 'object') {
    v.invalid('BG_NOISE_RASTER_INVALID', 'noiseCleanup.source');
  }
  const width = v.integer(source.width, 'noiseCleanup.source.width', 1, MAXIMUM_PIXELS);
  const height = v.integer(source.height, 'noiseCleanup.source.height', 1, MAXIMUM_PIXELS);
  const count = width * height;
  if (count > MAXIMUM_PIXELS) v.invalid('BG_PIXEL_BUDGET', 'noiseCleanup.source');
  if (!(source.rgba instanceof Uint8ClampedArray) || source.rgba.length !== count * 4) {
    v.invalid('BG_NOISE_RASTER_INVALID', 'noiseCleanup.source.rgba');
  }
  if (typeof SharedArrayBuffer !== 'undefined' && source.rgba.buffer instanceof SharedArrayBuffer) {
    v.invalid('BG_SHARED_BYTES_REJECTED', 'noiseCleanup.source.rgba');
  }
  return count;
}

function validateProtection(value: unknown, count: number): asserts value is Uint8Array {
  if (!(value instanceof Uint8Array) || value.length !== count) {
    v.invalid('BG_MASK_DIMENSIONS', 'noiseCleanup.protection');
  }
  if (typeof SharedArrayBuffer !== 'undefined' && value.buffer instanceof SharedArrayBuffer) {
    v.invalid('BG_SHARED_BYTES_REJECTED', 'noiseCleanup.protection');
  }
}

function referenceMinimumArea(count: number): number {
  if (count <= 800_000) return 12;
  if (count <= 2_000_000) return 16;
  return 20;
}

/**
 * Finds complete eight-connected Alpha>0 components and exposes the small ones
 * as candidates. A component is retained in full when any member is protected,
 * has Alpha>64, or cannot be attributed to a confirmed background colour.
 */
export function candidateIslandsV2(
  source: Raster,
  options: CandidateIslandsOptions,
  signal?: AbortSignal,
): CandidateIslandsResult {
  const count = validateRaster(source);
  const values = v.object(
    options,
    'noiseCleanup.options',
    ['minimumArea', 'alphaThreshold', 'backgroundRgb', 'tolerancePct'],
    ['protection'],
  );
  const minimumArea = values.minimumArea === 'reference-by-image-size'
    ? referenceMinimumArea(count)
    : v.integer(values.minimumArea, 'noiseCleanup.options.minimumArea', 0, count);
  const alphaThreshold = v.integer(
    values.alphaThreshold,
    'noiseCleanup.options.alphaThreshold',
    0,
    255,
  );
  const backgroundRgb = values.backgroundRgb === null
    ? null
    : v.rgb(values.backgroundRgb, 'noiseCleanup.options.backgroundRgb');
  const tolerancePct = v.number(
    values.tolerancePct,
    'noiseCleanup.options.tolerancePct',
    0,
    100,
  );
  const protection = values.protection;
  if (protection !== undefined) validateProtection(protection, count);
  checkAbort(signal);

  const rgba = new Uint8ClampedArray(source.rgba);
  const candidateMask = new Uint8Array(count);
  const deletedMask = new Uint8Array(count);
  const retainedMask = new Uint8Array(count);
  const reasonMask = new Uint8Array(count);
  const result = (
    reason: CandidateIslandsResult['reason'],
    components: number,
    candidateComponents: number,
    deletedPixels: number,
    retainedCandidatePixels: number,
  ): CandidateIslandsResult => ({
    raster: { width: source.width, height: source.height, rgba },
    candidateMask,
    deletedMask,
    retainedMask,
    reasonMask,
    stats: { components, candidateComponents, deletedPixels, retainedCandidatePixels, minimumArea },
    reason,
  });

  if (minimumArea === 0) {
    checkAbort(signal);
    return result('neutral-parameter', 0, 0, 0, 0);
  }

  const visited = new Uint8Array(count);
  const queue = new Int32Array(count);
  let components = 0;
  let candidateComponents = 0;
  let deletedPixels = 0;
  let retainedCandidatePixels = 0;

  const enqueue = (pixel: number, tail: number): number => {
    if (visited[pixel] !== 0 || source.rgba[pixel * 4 + 3] === 0) return tail;
    visited[pixel] = 1;
    queue[tail] = pixel;
    return tail + 1;
  };

  for (let start = 0; start < count; start++) {
    if ((start & 4095) === 0) checkAbort(signal);
    if (visited[start] !== 0 || source.rgba[start * 4 + 3] === 0) continue;
    components++;
    let head = 0;
    let tail = enqueue(start, 0);
    let hasProtection = false;
    let hasHighAlpha = false;
    let hasNonBackground = false;

    while (head < tail) {
      if ((head & 4095) === 0) checkAbort(signal);
      const pixel = queue[head++]!;
      const offset = pixel * 4;
      if (protection !== undefined && protection[pixel]! > 0) hasProtection = true;
      if (source.rgba[offset + 3]! > 64) hasHighAlpha = true;
      if (backgroundRgb !== null && !hasNonBackground) {
        for (let channel = 0; channel < 3; channel++) {
          const difference = Math.abs(source.rgba[offset + channel]! - backgroundRgb[channel]!);
          if (difference * 100 > tolerancePct * 255) {
            hasNonBackground = true;
            break;
          }
        }
      }

      const x = pixel % source.width;
      const y = Math.floor(pixel / source.width);
      for (let dy = -1; dy <= 1; dy++) {
        const nextY = y + dy;
        if (nextY < 0 || nextY >= source.height) continue;
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          const nextX = x + dx;
          if (nextX < 0 || nextX >= source.width) continue;
          tail = enqueue(nextY * source.width + nextX, tail);
        }
      }
    }

    if (tail >= minimumArea) continue;
    candidateComponents++;
    let componentReason = 0;
    if (hasProtection) componentReason = REASON_PROTECTED;
    else if (hasHighAlpha) componentReason = REASON_HIGH_ALPHA;
    else if (backgroundRgb === null) componentReason = REASON_BACKGROUND_UNCONFIRMED;
    else if (hasNonBackground) componentReason = REASON_NON_BACKGROUND;

    for (let index = 0; index < tail; index++) {
      const pixel = queue[index]!;
      const offset = pixel * 4;
      candidateMask[pixel] = 255;
      if (componentReason !== 0) {
        retainedMask[pixel] = 255;
        reasonMask[pixel] = componentReason;
        retainedCandidatePixels++;
      } else if (source.rgba[offset + 3]! < alphaThreshold) {
        retainedMask[pixel] = 255;
        reasonMask[pixel] = REASON_LOW_ALPHA;
        retainedCandidatePixels++;
      } else {
        deletedMask[pixel] = 255;
        reasonMask[pixel] = REASON_DELETED;
        rgba.fill(0, offset, offset + 4);
        deletedPixels++;
      }
    }
  }

  checkAbort(signal);
  const reason = candidateComponents === 0
    ? 'no-candidates'
    : backgroundRgb === null
      ? 'background-unconfirmed'
      : 'processed';
  return result(reason, components, candidateComponents, deletedPixels, retainedCandidatePixels);
}

/** Clears complete RGBA tuples for unprotected pixels whose Alpha is <= threshold. */
export function lineAlphaCutoffV2(
  source: Raster,
  threshold: number,
  protection?: Uint8Array,
  signal?: AbortSignal,
): Raster {
  const count = validateRaster(source);
  const checkedThreshold = v.integer(threshold, 'noiseCleanup.lineAlphaThreshold', 0, 255);
  if (protection !== undefined) validateProtection(protection, count);
  checkAbort(signal);
  const rgba = new Uint8ClampedArray(source.rgba);
  if (checkedThreshold === 0) {
    checkAbort(signal);
    return { width: source.width, height: source.height, rgba };
  }
  for (let pixel = 0; pixel < count; pixel++) {
    if ((pixel & 65_535) === 0) checkAbort(signal);
    if ((protection?.[pixel] ?? 0) > 0) continue;
    const offset = pixel * 4;
    if (source.rgba[offset + 3]! <= checkedThreshold) rgba.fill(0, offset, offset + 4);
  }
  checkAbort(signal);
  return { width: source.width, height: source.height, rgba };
}

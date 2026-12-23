import { fail, inRange, integerInRange, rawColorDistance, validateColor, validatePoint, validateRaster } from './core.ts';
import type { ColorSample, Raster, RGB } from './types.ts';

/** Adapted from image-master/app/lib/background-remover.ts; provenance in assets/project/cutout-soft-matte-sources. */
export type SoftMatteParameters = {
  backgroundColor: RGB;
  samples: ColorSample[];
  tolerance: number;
  antiAlias: boolean;
  chromaKey: boolean;
  feather: number;
  edgeShrink: number;
  gaussianSigma: number;
  boundaryBand: number;
  channel: 'red' | 'green' | 'blue' | 'luminance' | 'saturation';
  minThreshold: number;
  maxThreshold: number;
  invert: boolean;
};

export function processSoftMatte(
  source: Raster,
  mode: 'connected' | 'global' | 'channel',
  parameters: SoftMatteParameters,
): Raster {
  const count = validateRaster(source, 'source');
  validateParameters(source, mode, parameters);
  const { width, height } = source;
  const data = new Uint8ClampedArray(source.rgba);
  // One source-sized scratch allocation, reused for the flood queue, distances,
  // and separable Gaussian intermediate. No per-pixel tuples or object queues.
  const scratch = new Float32Array(count);
  if (mode === 'channel') {
    channelMatte(data, parameters);
  } else {
    const removed = new Uint8Array(count);
    const queue = new Int32Array(scratch.buffer);
    const tolerance = (parameters.tolerance / 100) * 441.67;
    const color = parameters.backgroundColor;
    if (mode === 'connected') {
      for (let x = 0; x < width; x++) {
        floodRemove(data, removed, queue, width, height, x, color, tolerance);
        floodRemove(data, removed, queue, width, height, (height - 1) * width + x, color, tolerance);
      }
      for (let y = 1; y + 1 < height; y++) {
        floodRemove(data, removed, queue, width, height, y * width, color, tolerance);
        floodRemove(data, removed, queue, width, height, y * width + width - 1, color, tolerance);
      }
    } else {
      const inner = parameters.antiAlias ? tolerance * .85 : tolerance;
      const outer = tolerance * 1.15;
      for (let pixel = 0; pixel < count; pixel++) {
        const distance = rawColorDistance(data, pixel, color);
        const offset = pixel * 4 + 3;
        if (distance <= inner) {
          data[offset] = 0;
          removed[pixel] = 1;
        } else if (parameters.antiAlias && distance < outer) {
          data[offset] = Math.round(data[offset]! * smooth((distance - inner) / (outer - inner)));
        }
      }
    }
    for (const point of parameters.samples) {
      const pixel = point.y * width + point.x;
      const offset = pixel * 4;
      // Stored UI colors cannot become stale after an input/revision change.
      const sampled: RGB = [source.rgba[offset]!, source.rgba[offset + 1]!, source.rgba[offset + 2]!];
      floodRemove(data, removed, queue, width, height, pixel, sampled, tolerance);
    }
    if (parameters.antiAlias) {
      distanceToRemoved(data, removed, width, height, scratch);
      softenBoundary(data, removed, scratch, color, tolerance, parameters.boundaryBand);
      gaussianAlpha(data, source.rgba, removed, width, height, parameters.gaussianSigma, scratch);
    }
    if (parameters.chromaKey) {
      refineChroma(data, removed, width, height, color, tolerance, parameters.boundaryBand, scratch);
    }
    // Confirmed background stays removed even when Gaussian has nearby foreground.
    for (let pixel = 0; pixel < count; pixel++) if (removed[pixel]) data[pixel * 4 + 3] = 0;
  }
  if (parameters.edgeShrink > 0) {
    distanceToRemoved(data, undefined, width, height, scratch);
    const radius = parameters.edgeShrink;
    const zone = Math.min(1, radius * .5);
    for (let pixel = 0; pixel < count; pixel++) {
      const distance = scratch[pixel]!;
      if (distance >= radius) continue;
      const offset = pixel * 4 + 3;
      data[offset] = distance <= radius - zone ? 0
        : Math.round(data[offset]! * smooth((distance - (radius - zone)) / zone));
    }
  }
  if (parameters.feather > 0) {
    distanceToRemoved(data, undefined, width, height, scratch);
    for (let pixel = 0; pixel < count; pixel++) {
      const offset = pixel * 4 + 3;
      if (data[offset]! > 0 && scratch[pixel]! < parameters.feather) {
        data[offset] = Math.round(data[offset]! * (1 - Math.cos(scratch[pixel]! / parameters.feather * Math.PI)) / 2);
      }
    }
  }
  // The pipeline starts from source alpha; do not multiply it a second time here.
  for (let pixel = 0; pixel < count; pixel++) {
    const offset = pixel * 4 + 3;
    data[offset] = Math.min(data[offset]!, source.rgba[offset]!);
  }
  return { width, height, rgba: data };
}

function floodRemove(
  data: Uint8ClampedArray, removed: Uint8Array, queue: Int32Array,
  width: number, height: number, start: number, color: RGB, tolerance: number,
): void {
  if (removed[start] || rawColorDistance(data, start, color) > tolerance) return;
  let head = 0;
  let tail = 1;
  queue[0] = start;
  removed[start] = 1;
  while (head < tail) {
    const pixel = queue[head++]!;
    data[pixel * 4 + 3] = 0;
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    if (x > 0) visit(pixel - 1);
    if (x + 1 < width) visit(pixel + 1);
    if (y > 0) visit(pixel - width);
    if (y + 1 < height) visit(pixel + width);
  }
  function visit(pixel: number): void {
    if (removed[pixel] || rawColorDistance(data, pixel, color) > tolerance) return;
    removed[pixel] = 1;
    queue[tail++] = pixel;
  }
}

/** Two-pass 1/1.414 chamfer transform, as used by the source boundary/shrink stages. */
function distanceToRemoved(
  data: Uint8ClampedArray, removed: Uint8Array | undefined,
  width: number, height: number, distance: Float32Array,
): void {
  for (let pixel = 0; pixel < distance.length; pixel++) {
    distance[pixel] = (removed ? removed[pixel] : data[pixel * 4 + 3] === 0) ? 0 : Infinity;
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const i = y * width + x;
    if (x > 0) distance[i] = Math.min(distance[i]!, distance[i - 1]! + 1);
    if (y > 0) distance[i] = Math.min(distance[i]!, distance[i - width]! + 1);
    if (x > 0 && y > 0) distance[i] = Math.min(distance[i]!, distance[i - width - 1]! + 1.414);
    if (x + 1 < width && y > 0) distance[i] = Math.min(distance[i]!, distance[i - width + 1]! + 1.414);
  }
  for (let y = height - 1; y >= 0; y--) for (let x = width - 1; x >= 0; x--) {
    const i = y * width + x;
    if (x + 1 < width) distance[i] = Math.min(distance[i]!, distance[i + 1]! + 1);
    if (y + 1 < height) distance[i] = Math.min(distance[i]!, distance[i + width]! + 1);
    if (x + 1 < width && y + 1 < height) distance[i] = Math.min(distance[i]!, distance[i + width + 1]! + 1.414);
    if (x > 0 && y + 1 < height) distance[i] = Math.min(distance[i]!, distance[i + width - 1]! + 1.414);
  }
}

function softenBoundary(
  data: Uint8ClampedArray, removed: Uint8Array, distance: Float32Array,
  color: RGB, tolerance: number, band: number,
): void {
  const outer = tolerance * 1.5;
  for (let pixel = 0; pixel < removed.length; pixel++) {
    if (removed[pixel] || distance[pixel]! > band) continue;
    const colorDistance = rawColorDistance(data, pixel, color);
    if (colorDistance >= outer) continue;
    const value = smooth(Math.max(distance[pixel]! / band, colorDistance / outer));
    const offset = pixel * 4 + 3;
    data[offset] = Math.round(data[offset]! * value);
  }
}

function gaussianAlpha(
  data: Uint8ClampedArray, source: Uint8ClampedArray, removed: Uint8Array,
  width: number, height: number, sigma: number, temp: Float32Array,
): void {
  if (sigma <= 0) return;
  const radius = Math.ceil(sigma * 2.5);
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let index = 0; index < kernel.length; index++) {
    const x = index - radius;
    kernel[index] = Math.exp(-(x * x) / (2 * sigma * sigma));
    sum += kernel[index]!;
  }
  for (let index = 0; index < kernel.length; index++) kernel[index] = kernel[index]! / sum;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let value = 0;
    for (let k = -radius; k <= radius; k++) {
      const sx = Math.min(Math.max(x + k, 0), width - 1);
      value += data[(y * width + sx) * 4 + 3]! * kernel[k + radius]!;
    }
    temp[y * width + x] = value;
  }
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const pixel = y * width + x;
    const offset = pixel * 4 + 3;
    // Preserve hard decisions, including rounded-to-zero soft threshold pixels.
    if (removed[pixel] || data[offset] === 0 || source[offset] === 0) {
      data[offset] = 0;
      continue;
    }
    let value = 0;
    for (let k = -radius; k <= radius; k++) {
      const sy = Math.min(Math.max(y + k, 0), height - 1);
      value += temp[sy * width + x]! * kernel[k + radius]!;
    }
    data[offset] = Math.min(source[offset]!, Math.round(Math.max(0, Math.min(255, value))));
  }
}

function refineChroma(
  data: Uint8ClampedArray, removed: Uint8Array, width: number, height: number,
  color: RGB, tolerance: number, band: number, distance: Float32Array,
): void {
  const channel = color[0] >= color[1] && color[0] >= color[2] ? 0 : color[1] >= color[2] ? 1 : 2;
  const firstOther = channel === 0 ? 1 : 0;
  const secondOther = channel === 2 ? 1 : 2;
  const backgroundDominance = color[channel] - Math.max(color[firstOther], color[secondOther]);
  if (color[channel] < 64 || backgroundDominance < 24) return;
  distanceToRemoved(data, removed, width, height, distance);
  const limit = Math.max(tolerance * 1.35, 48);
  for (let pixel = 0; pixel < removed.length; pixel++) {
    const offset = pixel * 4;
    const alpha = data[offset + 3]!;
    if (distance[pixel]! > band || removed[pixel] || alpha === 0) continue;
    const dominant = data[offset + channel]!;
    const other = Math.max(data[offset + firstOther]!, data[offset + secondOther]!);
    const signal = clamp01(1 - rawColorDistance(data, pixel, color) / limit)
      * clamp01(Math.max(0, dominant - other) / backgroundDominance);
    if (signal <= .12) continue;
    const next = Math.round(alpha * (1 - smooth(clamp01((signal - .12) / .76))));
    if (next >= alpha) continue;
    data[offset + channel] = Math.max(0, Math.round(dominant - Math.max(0, dominant - other) * (1 - next / alpha) * .6));
    data[offset + 3] = next;
  }
}

function channelMatte(data: Uint8ClampedArray, parameters: SoftMatteParameters): void {
  const { minThreshold, maxThreshold, invert, channel } = parameters;
  const softEdge = Math.max(Math.min((maxThreshold - minThreshold) * .08, 8), 1);
  const lut = new Uint8Array(256);
  for (let value = 0; value < 256; value++) {
    let alpha = 255;
    if (value < minThreshold - softEdge || value > maxThreshold + softEdge) alpha = 0;
    else if (value < minThreshold) alpha = smooth((value - (minThreshold - softEdge)) / softEdge) * 255;
    else if (value > maxThreshold) alpha = smooth((maxThreshold + softEdge - value) / softEdge) * 255;
    lut[value] = Math.round(invert ? 255 - alpha : alpha);
  }
  for (let offset = 0; offset < data.length; offset += 4) {
    const red = data[offset]!;
    const green = data[offset + 1]!;
    const blue = data[offset + 2]!;
    const maximum = Math.max(red, green, blue);
    const value = channel === 'red' ? red : channel === 'green' ? green : channel === 'blue' ? blue
      : channel === 'luminance' ? .299 * red + .587 * green + .114 * blue
        : maximum === 0 ? 0 : (maximum - Math.min(red, green, blue)) / maximum * 255;
    data[offset + 3] = Math.round(data[offset + 3]! / 255 * lut[Math.round(Math.max(0, Math.min(255, value)))]!);
  }
}

function clamp01(value: number): number { return Math.max(0, Math.min(1, value)); }
function smooth(value: number): number { return value * value * (3 - 2 * value); }

function validateParameters(source: Raster, mode: string, parameters: SoftMatteParameters): void {
  if (!parameters || !['connected', 'global', 'channel'].includes(mode)) fail('CUTOUT_SOFT_MATTE_MODE_INVALID');
  validateColor(parameters.backgroundColor, 'backgroundColor');
  if (!Array.isArray(parameters.samples) || parameters.samples.length > 5) fail('CUTOUT_SOFT_MATTE_SAMPLES_INVALID');
  for (const sample of parameters.samples) {
    validatePoint(sample, source.width, source.height, 'sample');
    validateColor(sample.color, 'sample.color');
  }
  inRange(parameters.tolerance, 0, 100, 'tolerance');
  inRange(parameters.feather, 0, 20, 'feather');
  inRange(parameters.edgeShrink, 0, 20, 'edgeShrink');
  inRange(parameters.gaussianSigma, 0, 3, 'gaussianSigma');
  inRange(parameters.boundaryBand, 1, 8, 'boundaryBand');
  integerInRange(parameters.minThreshold, 0, 255, 'minThreshold');
  integerInRange(parameters.maxThreshold, parameters.minThreshold, 255, 'maxThreshold');
  if (!['red', 'green', 'blue', 'luminance', 'saturation'].includes(parameters.channel)) fail('CUTOUT_SOFT_MATTE_CHANNEL_INVALID');
  if ([parameters.antiAlias, parameters.chromaKey, parameters.invert].some(value => typeof value !== 'boolean')) fail('CUTOUT_PARAMETER_INVALID');
}

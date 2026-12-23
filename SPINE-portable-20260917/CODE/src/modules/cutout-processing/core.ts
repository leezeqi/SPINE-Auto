import { CUTOUT_PROCESSING_POLICY, type Mask, type PixelPoint, type Raster, type RGB } from './types.ts';

export function fail(code: string, message = code): never {
  throw Object.assign(new Error(message), { code });
}

export function validateRaster(raster: Raster, label: string): number {
  if (!raster || !Number.isSafeInteger(raster.width) || !Number.isSafeInteger(raster.height)
    || raster.width < 1 || raster.height < 1
    || raster.width * raster.height > CUTOUT_PROCESSING_POLICY.maximumPixels
    || !(raster.rgba instanceof Uint8ClampedArray)
    || raster.rgba.length !== raster.width * raster.height * 4) {
    fail('CUTOUT_RASTER_INVALID', `${label} must be a straight RGBA raster of at most 16,000,000 pixels.`);
  }
  return raster.width * raster.height;
}

export function validateSameSize(source: Raster, secondary: Raster): void {
  validateRaster(secondary, 'secondary');
  if (source.width !== secondary.width || source.height !== secondary.height) {
    fail('CUTOUT_SECONDARY_DIMENSIONS_MISMATCH', 'The two background captures must have identical dimensions.');
  }
}

export function validateMask(mask: Mask | undefined, pixels: number, label: string): void {
  if (mask !== undefined && (!(mask instanceof Uint8Array) || mask.length !== pixels)) {
    fail('CUTOUT_MASK_INVALID', `${label} must contain one byte per source pixel.`);
  }
}

export function validatePoint(point: PixelPoint, width: number, height: number, label: string): void {
  if (!point || !Number.isSafeInteger(point.x) || !Number.isSafeInteger(point.y)
    || point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) {
    fail('CUTOUT_POINT_INVALID', `${label} must use source-image coordinates.`);
  }
}

export function validateColor(color: RGB | undefined, label: string): asserts color is RGB {
  if (!Array.isArray(color) || color.length !== 3
    || color.some((value) => !Number.isSafeInteger(value) || value < 0 || value > 255)) {
    fail('CUTOUT_COLOR_INVALID', `${label} must be an RGB byte triplet.`);
  }
}

export function inRange(value: number, minimum: number, maximum: number, label: string): number {
  if (!Number.isFinite(value) || value < minimum || value > maximum) {
    fail('CUTOUT_PARAMETER_INVALID', `${label} must be between ${minimum} and ${maximum}.`);
  }
  return value;
}

export function integerInRange(value: number, minimum: number, maximum: number, label: string): number {
  inRange(value, minimum, maximum, label);
  if (!Number.isSafeInteger(value)) fail('CUTOUT_PARAMETER_INVALID', `${label} must be an integer.`);
  return value;
}

export function rawColorDistance(rgba: Uint8ClampedArray, pixel: number, color: RGB): number {
  const offset = pixel * 4;
  const red = rgba[offset]! - color[0];
  const green = rgba[offset + 1]! - color[1];
  const blue = rgba[offset + 2]! - color[2];
  return Math.sqrt(red * red + green * green + blue * blue);
}

export function normalizedColorDistance(rgba: Uint8ClampedArray, pixel: number, color: RGB): number {
  return rawColorDistance(rgba, pixel, color) / Math.sqrt(3);
}

export function smoothstep(value: number): number {
  const clamped = Math.max(0, Math.min(1, value));
  return clamped * clamped * (3 - 2 * clamped);
}

export function dominantChannel(color: RGB): 0 | 1 | 2 {
  const maximum = Math.max(color[0], color[1], color[2]);
  if (color[0] === maximum) return 0;
  if (color[1] === maximum) return 1;
  return 2;
}

export function sampledAverage(
  source: Raster,
  point: PixelPoint,
  radius: number,
): RGB {
  validatePoint(point, source.width, source.height, 'sample');
  const sampleRadius = Math.max(0, Math.round(radius));
  let red = 0;
  let green = 0;
  let blue = 0;
  let count = 0;
  for (let y = Math.max(0, point.y - sampleRadius); y <= Math.min(source.height - 1, point.y + sampleRadius); y += 1) {
    for (let x = Math.max(0, point.x - sampleRadius); x <= Math.min(source.width - 1, point.x + sampleRadius); x += 1) {
      const offset = (y * source.width + x) * 4;
      if (source.rgba[offset + 3] === 0) continue;
      red += source.rgba[offset]!;
      green += source.rgba[offset + 1]!;
      blue += source.rgba[offset + 2]!;
      count += 1;
    }
  }
  if (count === 0) fail('CUTOUT_SAMPLE_EMPTY', 'The sampling area contains no visible pixels.');
  return [Math.round(red / count), Math.round(green / count), Math.round(blue / count)];
}

export function nearestColor(rgba: Uint8ClampedArray, pixel: number, colors: readonly RGB[]): RGB {
  let nearest = colors[0]!;
  let distance = Infinity;
  for (const color of colors) {
    const candidate = rawColorDistance(rgba, pixel, color);
    if (candidate < distance) {
      distance = candidate;
      nearest = color;
    }
  }
  return nearest;
}

export function applyComputedAlpha(
  output: Uint8ClampedArray,
  source: Uint8ClampedArray,
  pixel: number,
  alpha: number,
): void {
  const offset = pixel * 4;
  output[offset + 3] = Math.min(source[offset + 3]!, Math.max(0, Math.min(255, Math.round(alpha))));
}

export function regionEnabled(mask: Mask | undefined, pixel: number): boolean {
  return mask === undefined || mask[pixel]! > 0;
}

export function cloneRaster(source: Raster): Raster {
  return { width: source.width, height: source.height, rgba: new Uint8ClampedArray(source.rgba) };
}

export function restoreProtection(
  output: Uint8ClampedArray,
  source: Uint8ClampedArray,
  keepMask: Mask | undefined,
): number {
  if (!keepMask) return 0;
  let protectedPixels = 0;
  for (let pixel = 0; pixel < keepMask.length; pixel += 1) {
    if (keepMask[pixel] === 0) continue;
    const offset = pixel * 4;
    output[offset] = source[offset]!;
    output[offset + 1] = source[offset + 1]!;
    output[offset + 2] = source[offset + 2]!;
    output[offset + 3] = source[offset + 3]!;
    protectedPixels += 1;
  }
  return protectedPixels;
}

export function applyRemoveMask(
  output: Uint8ClampedArray,
  removeMask: Mask | undefined,
  keepMask: Mask | undefined,
): void {
  if (!removeMask) return;
  for (let pixel = 0; pixel < removeMask.length; pixel += 1) {
    if (removeMask[pixel] === 0 || keepMask?.[pixel]! > 0) continue;
    output[pixel * 4 + 3] = 0;
  }
}

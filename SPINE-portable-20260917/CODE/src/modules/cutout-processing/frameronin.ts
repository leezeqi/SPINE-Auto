import {
  applyComputedAlpha,
  dominantChannel,
  inRange,
  integerInRange,
  rawColorDistance,
  validateColor,
  validatePoint,
} from './core.ts';
import { erodeAlphaMinimum } from './morphology.ts';
import type { FrameRoninParameters, Raster, RGB } from './types.ts';

const FOUR = [[0, -1], [-1, 0], [1, 0], [0, 1]] as const;

export function processFrameRonin(
  source: Raster,
  secondary: Raster | undefined,
  mode: 'chroma' | 'white-erode' | 'double-background' | 'region-connected' | 'region-dual-threshold' | 'region-adaptive',
  parameters: FrameRoninParameters,
): Raster {
  validateParameters(source, parameters);
  if (mode === 'double-background') {
    if (!secondary) throw Object.assign(new Error('Double-background matte requires black- and white-background captures.'), { code: 'CUTOUT_SECONDARY_REQUIRED' });
    return doubleBackground(source, secondary, parameters);
  }
  if (mode === 'white-erode') return whiteBackground(source, parameters);
  if (mode === 'chroma') return chroma(source, parameters);
  return regionChroma(source, mode, parameters);
}

function chroma(source: Raster, parameters: FrameRoninParameters): Raster {
  const color = resolveColor(source, parameters);
  const output = new Uint8ClampedArray(source.rgba);
  const hard = parameters.tolerance;
  const transition = 50 + parameters.smoothing * 1.2;
  const spillStrength = parameters.despill ? parameters.despillStrength / 100 : 0;
  for (let pixel = 0; pixel < source.width * source.height; pixel += 1) {
    const distance = rawColorDistance(source.rgba, pixel, color);
    const opacity = distance <= hard ? 0 : distance < hard + transition ? (distance - hard) / transition : 1;
    applyComputedAlpha(output, source.rgba, pixel, opacity * 255);
    if (spillStrength <= 0 || opacity <= 0) continue;
    const offset = pixel * 4;
    const red = source.rgba[offset]!;
    const green = source.rgba[offset + 1]!;
    const blue = source.rgba[offset + 2]!;
    const base = Math.max(0, distance - hard);
    const spillValue = Math.pow(Math.min(1, base / Math.max(1, spillStrength * 120)), 1.5);
    const gray = red * 0.2126 + green * 0.7152 + blue * 0.0722;
    const rgb = [
      gray * (1 - spillValue) + red * spillValue,
      gray * (1 - spillValue) + green * spillValue,
      gray * (1 - spillValue) + blue * spillValue,
    ];
    const strength = Math.min(1, spillStrength * (1.2 - spillValue * 0.4));
    const dominant = dominantChannel(color);
    const otherAverage = dominant === 0 ? (rgb[1]! + rgb[2]!) / 2
      : dominant === 1 ? (rgb[0]! + rgb[2]!) / 2 : (rgb[0]! + rgb[1]!) / 2;
    const sourceDominant = dominant === 0 ? red : dominant === 1 ? green : blue;
    const sourceOtherMaximum = dominant === 0 ? Math.max(green, blue)
      : dominant === 1 ? Math.max(red, blue) : Math.max(red, green);
    if (sourceDominant > sourceOtherMaximum) rgb[dominant] = rgb[dominant]! - strength * (rgb[dominant]! - otherAverage);
    output[offset] = Math.round(rgb[0]!);
    output[offset + 1] = Math.round(rgb[1]!);
    output[offset + 2] = Math.round(rgb[2]!);
  }
  erodeAlphaMinimum(output, source.width, source.height, erosionPasses(parameters.erosion));
  return { width: source.width, height: source.height, rgba: output };
}

function whiteBackground(source: Raster, parameters: FrameRoninParameters): Raster {
  const output = new Uint8ClampedArray(source.rgba);
  const tolerance = 0.55 + parameters.tolerance / 100 * 0.4;
  const transition = 0.02 + parameters.smoothing / 100 * 0.12;
  for (let pixel = 0; pixel < source.width * source.height; pixel += 1) {
    const offset = pixel * 4;
    const whiteness = Math.min(source.rgba[offset]!, source.rgba[offset + 1]!, source.rgba[offset + 2]!) / 255;
    const progress = smoothstepBetween(tolerance - transition, tolerance + transition, whiteness);
    applyComputedAlpha(output, source.rgba, pixel, source.rgba[offset + 3]! * (1 - progress));
  }
  erodeAlphaMinimum(output, source.width, source.height, erosionPasses(parameters.erosion));
  return { width: source.width, height: source.height, rgba: output };
}

function doubleBackground(source: Raster, secondary: Raster, parameters: FrameRoninParameters): Raster {
  if (source.width !== secondary.width || source.height !== secondary.height) {
    throw Object.assign(new Error('Double-background inputs must have identical dimensions.'), { code: 'CUTOUT_SECONDARY_DIMENSIONS_MISMATCH' });
  }
  const output = new Uint8ClampedArray(source.rgba.length);
  const toleranceScale = 0.5 + parameters.tolerance / 100;
  const gamma = 0.5 + parameters.edgeContrast / 100;
  for (let offset = 0; offset < source.rgba.length; offset += 4) {
    const difference = (
      (secondary.rgba[offset]! - source.rgba[offset]!)
      + (secondary.rgba[offset + 1]! - source.rgba[offset + 1]!)
      + (secondary.rgba[offset + 2]! - source.rgba[offset + 2]!)
    ) / 3;
    let reconstructedAlpha = Math.max(0, Math.min(255, 255 - difference * toleranceScale));
    reconstructedAlpha = Math.round(255 * Math.pow(reconstructedAlpha / 255, gamma));
    const alpha = Math.min(reconstructedAlpha, source.rgba[offset + 3]!);
    output[offset] = reconstructedAlpha > 0 ? Math.min(255, Math.round(source.rgba[offset]! * 255 / reconstructedAlpha)) : 0;
    output[offset + 1] = reconstructedAlpha > 0 ? Math.min(255, Math.round(source.rgba[offset + 1]! * 255 / reconstructedAlpha)) : 0;
    output[offset + 2] = reconstructedAlpha > 0 ? Math.min(255, Math.round(source.rgba[offset + 2]! * 255 / reconstructedAlpha)) : 0;
    output[offset + 3] = alpha;
  }
  return { width: source.width, height: source.height, rgba: output };
}

function regionChroma(
  source: Raster,
  mode: 'region-connected' | 'region-dual-threshold' | 'region-adaptive',
  parameters: FrameRoninParameters,
): Raster {
  const color = resolveColor(source, parameters);
  const pixels = source.width * source.height;
  const connected = new Uint8Array(pixels);
  const startPoint = parameters.sample ?? { x: 0, y: 0 };
  const start = startPoint.y * source.width + startPoint.x;
  if (rawColorDistance(source.rgba, start, color) <= parameters.connectedTolerance) {
    const queue = new Int32Array(pixels);
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    connected[start] = 1;
    while (head < tail) {
      const pixel = queue[head++]!;
      const x = pixel % source.width;
      const y = Math.floor(pixel / source.width);
      for (const [dx, dy] of FOUR) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= source.width || ny >= source.height) continue;
        const next = ny * source.width + nx;
        if (connected[next] !== 0 || rawColorDistance(source.rgba, next, color) > parameters.connectedTolerance) continue;
        connected[next] = 1;
        queue[tail++] = next;
      }
    }
  }

  const adaptiveTolerance = mode === 'region-adaptive'
    ? buildAdaptiveTolerances(source, connected, color, parameters)
    : undefined;
  const output = new Uint8ClampedArray(source.rgba);
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    let tolerance = connected[pixel]! > 0 ? parameters.connectedTolerance : parameters.interiorTolerance;
    if (adaptiveTolerance) tolerance = adaptiveTolerance[pixel]!;
    if (mode === 'region-connected' && connected[pixel] === 0) continue;
    const distance = rawColorDistance(source.rgba, pixel, color);
    const opacity = distance <= tolerance ? 0
      : parameters.smoothing > 0 && distance < tolerance + parameters.smoothing
        ? (distance - tolerance) / parameters.smoothing : 1;
    applyComputedAlpha(output, source.rgba, pixel, opacity * 255);
  }
  return { width: source.width, height: source.height, rgba: output };
}

function buildAdaptiveTolerances(
  source: Raster,
  connected: Uint8Array,
  color: RGB,
  parameters: FrameRoninParameters,
): Uint16Array {
  const candidate = new Uint8Array(connected.length);
  const groupTolerance = Math.max(parameters.interiorTolerance + parameters.largeRegionBonus, parameters.connectedTolerance);
  for (let pixel = 0; pixel < candidate.length; pixel += 1) {
    if (connected[pixel] === 0 && rawColorDistance(source.rgba, pixel, color) <= groupTolerance) candidate[pixel] = 1;
  }
  const labels = new Int32Array(candidate.length);
  labels.fill(-1);
  const sizes: number[] = [];
  const queue = new Int32Array(candidate.length);
  for (let start = 0; start < candidate.length; start += 1) {
    if (candidate[start] === 0 || labels[start] !== -1) continue;
    const label = sizes.length;
    let head = 0;
    let tail = 0;
    labels[start] = label;
    queue[tail++] = start;
    while (head < tail) {
      const pixel = queue[head++]!;
      const x = pixel % source.width;
      const y = Math.floor(pixel / source.width);
      for (const [dx, dy] of FOUR) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= source.width || ny >= source.height) continue;
        const next = ny * source.width + nx;
        if (candidate[next] === 0 || labels[next] !== -1) continue;
        labels[next] = label;
        queue[tail++] = next;
      }
    }
    sizes.push(tail);
  }
  const output = new Uint16Array(candidate.length);
  for (let pixel = 0; pixel < output.length; pixel += 1) {
    if (connected[pixel]! > 0) output[pixel] = parameters.connectedTolerance;
    else {
      const label = labels[pixel]!;
      output[pixel] = label >= 0 && sizes[label]! > parameters.largeRegionArea
        ? parameters.interiorTolerance + parameters.largeRegionBonus
        : parameters.interiorTolerance;
    }
  }
  return output;
}

function resolveColor(source: Raster, parameters: FrameRoninParameters): RGB {
  if (parameters.backgroundColor) return parameters.backgroundColor;
  const point = parameters.sample ?? { x: 0, y: 0 };
  const offset = (point.y * source.width + point.x) * 4;
  return [source.rgba[offset]!, source.rgba[offset + 1]!, source.rgba[offset + 2]!];
}

function erosionPasses(value: number): number {
  return Math.min(5, Math.round(value / 10));
}

function smoothstepBetween(edge0: number, edge1: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - edge0) / Math.max(Number.EPSILON, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function validateParameters(source: Raster, parameters: FrameRoninParameters): void {
  if (!parameters) throw Object.assign(new Error('FrameRonin parameters are required.'), { code: 'CUTOUT_PARAMETERS_REQUIRED' });
  if (parameters.sample) validatePoint(parameters.sample, source.width, source.height, 'sample');
  if (parameters.backgroundColor) validateColor(parameters.backgroundColor, 'backgroundColor');
  inRange(parameters.tolerance, 0, 100, 'tolerance');
  inRange(parameters.smoothing, 0, 100, 'smoothing');
  inRange(parameters.despillStrength, 0, 100, 'despillStrength');
  inRange(parameters.erosion, 0, 100, 'erosion');
  inRange(parameters.edgeContrast, 0, 100, 'edgeContrast');
  inRange(parameters.connectedTolerance, 0, 255, 'connectedTolerance');
  inRange(parameters.interiorTolerance, 0, 255, 'interiorTolerance');
  integerInRange(parameters.largeRegionArea, 0, 16_000_000, 'largeRegionArea');
  inRange(parameters.largeRegionBonus, 0, 255, 'largeRegionBonus');
}

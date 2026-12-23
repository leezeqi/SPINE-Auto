import {
  applyComputedAlpha,
  dominantChannel,
  inRange,
  integerInRange,
  normalizedColorDistance,
  sampledAverage,
  smoothstep,
  validateColor,
  validatePoint,
} from './core.ts';
import type { Raster, RGB, TimesheetParameters } from './types.ts';

export function processTimesheet(
  source: Raster,
  mode: 'enhanced' | 'classic',
  parameters: TimesheetParameters,
): Raster {
  validatePoint(parameters.sample, source.width, source.height, 'sample');
  if (parameters.backgroundColor) validateColor(parameters.backgroundColor, 'backgroundColor');
  inRange(parameters.tolerance, 0, 120, 'tolerance');
  inRange(parameters.colorTransition, 0, 60, 'colorTransition');
  inRange(parameters.despillStrength, 0, 100, 'despillStrength');
  inRange(parameters.despillColorWindow, 0, 255, 'despillColorWindow');
  integerInRange(parameters.sampleRadius, 0, 16, 'sampleRadius');
  const sample = parameters.backgroundColor ?? sampledAverage(source, parameters.sample, parameters.sampleRadius);
  const output = new Uint8ClampedArray(source.rgba);
  for (let pixel = 0; pixel < source.width * source.height; pixel += 1) {
    const distance = mode === 'classic'
      ? classicDistance(source.rgba, pixel, sample)
      : normalizedColorDistance(source.rgba, pixel, sample);
    const opacity = opacityForDistance(distance, parameters.tolerance, parameters.colorTransition, mode, parameters.smoothing);
    applyComputedAlpha(output, source.rgba, pixel, opacity * 255);
    if (!parameters.despill || parameters.despillStrength <= 0) continue;
    const edgeWeight = parameters.despillColorWindow <= 0 ? 1
      : Math.max(0, Math.min(1, (parameters.tolerance + parameters.despillColorWindow - distance) / parameters.despillColorWindow));
    applyDespill(output, pixel, sample, opacity, parameters.despillStrength * edgeWeight);
  }
  return { width: source.width, height: source.height, rgba: output };
}

function classicDistance(rgba: Uint8ClampedArray, pixel: number, color: RGB): number {
  const offset = pixel * 4;
  return Math.max(
    Math.abs(rgba[offset]! - color[0]),
    Math.abs(rgba[offset + 1]! - color[1]),
    Math.abs(rgba[offset + 2]! - color[2]),
  );
}

function opacityForDistance(
  distance: number,
  tolerance: number,
  transition: number,
  mode: 'enhanced' | 'classic',
  smoothing: boolean,
): number {
  if (distance <= tolerance) return 0;
  if (!smoothing || transition <= 0) return 1;
  if (distance >= tolerance + transition) return 1;
  const progress = (distance - tolerance) / transition;
  return mode === 'classic' ? progress : smoothstep(progress);
}

function applyDespill(
  rgba: Uint8ClampedArray,
  pixel: number,
  sample: RGB,
  opacity: number,
  strength: number,
): void {
  const factor = (1 - opacity) * Math.max(0, Math.min(100, strength)) / 100;
  if (factor <= 0) return;
  const offset = pixel * 4;
  const dominant = dominantChannel(sample);
  const current = rgba[offset + dominant]!;
  const otherMaximum = dominant === 0 ? Math.max(rgba[offset + 1]!, rgba[offset + 2]!)
    : dominant === 1 ? Math.max(rgba[offset]!, rgba[offset + 2]!) : Math.max(rgba[offset]!, rgba[offset + 1]!);
  if (current > otherMaximum) rgba[offset + dominant] = Math.round(current - (current - otherMaximum) * factor);
}

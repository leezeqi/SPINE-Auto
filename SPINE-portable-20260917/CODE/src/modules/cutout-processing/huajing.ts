import {
  applyComputedAlpha,
  inRange,
  integerInRange,
  rawColorDistance,
  regionEnabled,
  validateColor,
} from './core.ts';
import { closeForGrouping, labelComponents8, offsetBinaryMask, spatiallySoftenMask } from './morphology.ts';
import type { HuajingParameters, Mask, Raster, RGB } from './types.ts';

const FOUR = [[0, -1], [-1, 0], [1, 0], [0, 1]] as const;

export function processHuajing(
  source: Raster,
  mode: 'external-background' | 'local-color-region' | 'strict-enclosed',
  parameters: HuajingParameters,
  keepMask?: Mask,
  removeMask?: Mask,
  roiMask?: Mask,
): Raster {
  validateParameters(parameters);
  if (mode === 'local-color-region' && !roiMask) {
    throw Object.assign(new Error('Local color removal requires a source-sized ROI mask.'), { code: 'CUTOUT_HUAJING_ROI_REQUIRED' });
  }
  const pixels = source.width * source.height;
  let foreground: Uint8Array = new Uint8Array(pixels);
  const outerProtected = buildColorMask(source, parameters.contourColor, parameters.contourTolerance);
  const backgroundCandidate = buildColorMask(source, parameters.backgroundColor, parameters.backgroundTolerance);
  const outerRegions = classifyColorRegions(backgroundCandidate, source.width, source.height);
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const visible = source.rgba[pixel * 4 + 3]! > 0;
    let remove = false;
    const region = outerRegions.labels[pixel]!;
    if (visible && region >= 0) {
      if (mode === 'external-background') remove = outerRegions.touchesBoundary[region]!;
      else if (mode === 'local-color-region') remove = regionEnabled(roiMask, pixel);
      else remove = !outerRegions.touchesBoundary[region]!;
    }
    const protectedPixel = keepMask?.[pixel]! > 0
      || (parameters.contourProtection && outerProtected[pixel]! > 0);
    if (removeMask?.[pixel]! > 0 && !protectedPixel) remove = true;
    foreground[pixel] = visible && (!remove || protectedPixel) ? 255 : 0;
  }

  foreground = offsetBinaryMask(foreground, source.width, source.height, parameters.outerOffset);
  restoreProtectedBinary(foreground, source, keepMask, parameters.contourProtection ? outerProtected : undefined);

  const grouping = closeForGrouping(foreground, source.width, source.height, parameters.groupingCloseIterations);
  if (parameters.minimumArea > 0) {
    const components = labelComponents8(grouping, source.width, source.height);
    for (let pixel = 0; pixel < pixels; pixel += 1) {
      const label = components.labels[pixel]!;
      if (foreground[pixel]! > 0 && (label < 0 || components.sizes[label]! < parameters.minimumArea)) foreground[pixel] = 0;
    }
  }

  if (parameters.interiorProcessing) {
    const interiorProtected = buildColorMask(source, parameters.interiorContourColor, parameters.interiorContourTolerance);
    const interiorCandidate = buildColorMask(source, parameters.interiorBackgroundColor, parameters.interiorTolerance);
    const interiorRegions = classifyColorRegions(interiorCandidate, source.width, source.height);
    const removedHoles = new Uint8Array(pixels);
    for (let pixel = 0; pixel < pixels; pixel += 1) {
      const label = interiorRegions.labels[pixel]!;
      if (foreground[pixel] === 0 || label < 0 || interiorRegions.touchesBoundary[label]!) continue;
      if (!regionEnabled(roiMask, pixel)) continue;
      if (parameters.interiorContourProtection && interiorProtected[pixel]! > 0) continue;
      if (keepMask?.[pixel]! > 0) continue;
      foreground[pixel] = 0;
      removedHoles[pixel] = 255;
    }

    if (parameters.interiorOffset !== 0) {
      if (parameters.interiorOffsetScope === 'whole-foreground') {
        foreground = offsetBinaryMask(foreground, source.width, source.height, parameters.interiorOffset);
      } else {
        const adjustedHoles = offsetBinaryMask(
          removedHoles,
          source.width,
          source.height,
          -parameters.interiorOffset,
        );
        for (let pixel = 0; pixel < pixels; pixel += 1) {
          if (!regionEnabled(roiMask, pixel)) continue;
          if (adjustedHoles[pixel]! > 0) foreground[pixel] = 0;
          else if (removedHoles[pixel]! > 0 && source.rgba[pixel * 4 + 3]! > 0) foreground[pixel] = 255;
        }
      }
    }
    restoreProtectedBinary(foreground, source, keepMask, parameters.interiorContourProtection ? interiorProtected : undefined);
  }

  foreground = spatiallySoftenMask(foreground, source.width, source.height, parameters.spatialSoftness);
  const output = new Uint8ClampedArray(source.rgba);
  for (let pixel = 0; pixel < pixels; pixel += 1) applyComputedAlpha(output, source.rgba, pixel, foreground[pixel]!);
  return { width: source.width, height: source.height, rgba: output };
}

function buildColorMask(source: Raster, color: RGB, tolerance: number): Uint8Array {
  const mask = new Uint8Array(source.width * source.height);
  for (let pixel = 0; pixel < mask.length; pixel += 1) {
    if (source.rgba[pixel * 4 + 3]! > 0 && rawColorDistance(source.rgba, pixel, color) <= tolerance) mask[pixel] = 255;
  }
  return mask;
}

function classifyColorRegions(candidate: Uint8Array, width: number, height: number): {
  labels: Int32Array;
  touchesBoundary: boolean[];
} {
  const labels = new Int32Array(candidate.length);
  labels.fill(-1);
  const touchesBoundary: boolean[] = [];
  const queue = new Int32Array(candidate.length);
  for (let start = 0; start < candidate.length; start += 1) {
    if (candidate[start] === 0 || labels[start] !== -1) continue;
    const label = touchesBoundary.length;
    let touches = false;
    let head = 0;
    let tail = 0;
    labels[start] = label;
    queue[tail++] = start;
    while (head < tail) {
      const pixel = queue[head++]!;
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      touches ||= x === 0 || y === 0 || x + 1 === width || y + 1 === height;
      for (const [dx, dy] of FOUR) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
        const next = ny * width + nx;
        if (candidate[next] === 0 || labels[next] !== -1) continue;
        labels[next] = label;
        queue[tail++] = next;
      }
    }
    touchesBoundary.push(touches);
  }
  return { labels, touchesBoundary };
}

function restoreProtectedBinary(
  foreground: Uint8Array,
  source: Raster,
  keepMask: Mask | undefined,
  automaticProtect: Uint8Array | undefined,
): void {
  for (let pixel = 0; pixel < foreground.length; pixel += 1) {
    if ((keepMask?.[pixel]! > 0 || automaticProtect?.[pixel]! > 0) && source.rgba[pixel * 4 + 3]! > 0) foreground[pixel] = 255;
  }
}

function validateParameters(parameters: HuajingParameters): void {
  validateColor(parameters.backgroundColor, 'backgroundColor');
  validateColor(parameters.contourColor, 'contourColor');
  validateColor(parameters.interiorBackgroundColor, 'interiorBackgroundColor');
  validateColor(parameters.interiorContourColor, 'interiorContourColor');
  inRange(parameters.backgroundTolerance, 0, 255, 'backgroundTolerance');
  inRange(parameters.contourTolerance, 0, 255, 'contourTolerance');
  integerInRange(parameters.outerOffset, -5, 10, 'outerOffset');
  integerInRange(parameters.groupingCloseIterations, 0, 5, 'groupingCloseIterations');
  integerInRange(parameters.minimumArea, 0, 16_000_000, 'minimumArea');
  inRange(parameters.interiorTolerance, 0, 255, 'interiorTolerance');
  inRange(parameters.interiorContourTolerance, 0, 255, 'interiorContourTolerance');
  integerInRange(parameters.interiorOffset, -5, 10, 'interiorOffset');
  integerInRange(parameters.spatialSoftness, 0, 8, 'spatialSoftness');
  if (!['hole-boundary', 'whole-foreground'].includes(parameters.interiorOffsetScope)) {
    throw Object.assign(new Error('interiorOffsetScope is invalid.'), { code: 'CUTOUT_HUAJING_SCOPE_INVALID' });
  }
}

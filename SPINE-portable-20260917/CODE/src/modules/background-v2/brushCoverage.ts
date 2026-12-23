import type { PixelPoint } from '../cutout-processing/types.ts';
import * as v from './validationPrimitives.ts';

const MAXIMUM_PIXELS = 16_000_000;
const ABORT_CHECK_INTERVAL = 16_384;
const STEP_EPSILON = 1e-7;

export const BRUSH_COVERAGE_VERSION = 'coverage-polyline-v2';

export type BrushCoverageStroke = {
  points: PixelPoint[];
  radius: number;
  hardness: number;
  opacity: number;
};

function checkAbort(signal?: AbortSignal): void {
  if (signal?.aborted) v.invalid('BG_PIPELINE_ABORTED', 'brushCoverage');
}

function onStep(value: number, step: number): boolean {
  const quotient = value / step;
  return Math.abs(quotient - Math.round(quotient)) <= STEP_EPSILON;
}

function validateOpacity(value: unknown): number {
  const opacity = v.number(value, 'brushCoverage.stroke.opacity', 0, 1);
  if (!onStep(opacity, .01) && !onStep(opacity, 1 / 255)) {
    v.invalid('BG_NUMBER_STEP', 'brushCoverage.stroke.opacity');
  }
  return opacity;
}

function validateScope(value: unknown, pixels: number): Uint8Array | undefined {
  if (value === undefined) return undefined;
  if (!(value instanceof Uint8Array) || value.length !== pixels) {
    v.invalid('BG_MASK_DIMENSIONS', 'brushCoverage.scope');
  }
  if (typeof SharedArrayBuffer !== 'undefined' && value.buffer instanceof SharedArrayBuffer) {
    v.invalid('BG_SHARED_BYTES_REJECTED', 'brushCoverage.scope');
  }
  return value;
}

/**
 * Builds the owned coverage for one restore stroke. Pixel values already include
 * stroke opacity; scope, when present, is only the final per-pixel upper bound.
 */
export function buildBrushCoverage(
  width: number,
  height: number,
  stroke: BrushCoverageStroke,
  scope?: Uint8Array,
  signal?: AbortSignal,
): Uint8Array {
  const checkedWidth = v.integer(width, 'brushCoverage.width', 1, MAXIMUM_PIXELS);
  const checkedHeight = v.integer(height, 'brushCoverage.height', 1, MAXIMUM_PIXELS);
  const pixels = checkedWidth * checkedHeight;
  if (!Number.isSafeInteger(pixels) || pixels > MAXIMUM_PIXELS) {
    v.invalid('BG_PIXEL_BUDGET', 'brushCoverage');
  }

  const value = v.object(stroke, 'brushCoverage.stroke', ['points', 'radius', 'hardness', 'opacity']);
  const points = v.array(value.points, 'brushCoverage.stroke.points', 1) as unknown as PixelPoint[];
  for (let index = 0; index < points.length; index++) {
    const point = v.object(points[index], `brushCoverage.stroke.points[${index}]`, ['x', 'y']);
    v.number(point.x, `brushCoverage.stroke.points[${index}].x`, 0, checkedWidth);
    v.number(point.y, `brushCoverage.stroke.points[${index}].y`, 0, checkedHeight);
  }
  const radius = v.number(value.radius, 'brushCoverage.stroke.radius', .5, 150, .5);
  const hardness = v.number(value.hardness, 'brushCoverage.stroke.hardness', 0, 1, .01);
  const opacity = validateOpacity(value.opacity);
  const checkedScope = validateScope(scope, pixels);

  checkAbort(signal);
  const coverage = new Uint8Array(pixels);
  if (opacity === 0) {
    checkAbort(signal);
    return coverage;
  }

  const inner = radius * hardness;
  const featherWidth = radius - inner;
  let scanned = 0;

  const scanCapsule = (ax: number, ay: number, bx: number, by: number): void => {
    const dx = bx - ax;
    const dy = by - ay;
    const segmentSquared = dx * dx + dy * dy;
    // Normalize only floating-point uncertainty at a mathematical boundary.
    // Even at the largest legal coordinate this is < 1.2e-7 source pixels.
    const tolerance = 32 * Number.EPSILON * Math.max(1, Math.abs(ax), Math.abs(ay), Math.abs(bx), Math.abs(by), radius);
    const outerSquared = (radius + tolerance) ** 2;
    const innerSquared = (inner + tolerance) ** 2;
    const startX = Math.max(0, Math.floor(Math.min(ax, bx) - radius));
    const endX = Math.min(checkedWidth - 1, Math.ceil(Math.max(ax, bx) + radius));
    const startY = Math.max(0, Math.floor(Math.min(ay, by) - radius));
    const endY = Math.min(checkedHeight - 1, Math.ceil(Math.max(ay, by) + radius));

    for (let y = startY; y <= endY; y++) {
      const py = y + .5;
      for (let x = startX; x <= endX; x++) {
        const px = x + .5;
        const fromX = px - ax, fromY = py - ay;
        let distanceSquared = fromX * fromX + fromY * fromY;
        if (segmentSquared > 0) {
          const projection = fromX * dx + fromY * dy;
          if (projection >= segmentSquared) {
            distanceSquared = (px - bx) ** 2 + (py - by) ** 2;
          } else if (projection > 0) {
            const cross = fromX * dy - fromY * dx;
            distanceSquared = cross * cross / segmentSquared;
          }
        }
        if (distanceSquared <= outerSquared) {
          let edge = 1;
          if (hardness < 1 && distanceSquared > innerSquared) {
            edge = Math.max(0, (radius - Math.sqrt(distanceSquared)) / featherWidth);
          }
          let brushByte = Math.round(255 * opacity * edge);
          const pixel = y * checkedWidth + x;
          if (checkedScope !== undefined && brushByte > checkedScope[pixel]) brushByte = checkedScope[pixel];
          if (brushByte > coverage[pixel]) coverage[pixel] = brushByte;
        }
        scanned++;
        if (scanned % ABORT_CHECK_INTERVAL === 0) checkAbort(signal);
      }
    }
  };

  if (points.length === 1) {
    scanCapsule(points[0].x, points[0].y, points[0].x, points[0].y);
  } else {
    for (let index = 1; index < points.length; index++) {
      scanCapsule(points[index - 1].x, points[index - 1].y, points[index].x, points[index].y);
      checkAbort(signal);
    }
  }
  checkAbort(signal);
  return coverage;
}

import {
  WORKFLOW_PIXELS_POLICY,
  workflowPixelsError,
  type ConnectedForeground,
} from './contracts.ts';

export type ColorRegionMaskOptions = Omit<Extract<ConnectedForeground, { kind: 'color-regions' }>, 'kind'>;

const MAXIMUM_MARKERS = 128;
const MAXIMUM_EDGE_SOFTNESS = 32;

/**
 * Builds a retention mask without applying source alpha. Visible retained pixels
 * are 255, removed target-color regions are 0, and the optional outer edge band
 * is between them. Fully transparent source pixels are always 0.
 *
 * Region decisions are deliberately geometric. Pixels with the same configured
 * color cannot be distinguished by object meaning; use keepPoints to protect a
 * specific four-connected region when color alone is ambiguous.
 */
export function colorRegionMask(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  options: ColorRegionMaskOptions,
): Uint8Array {
  const total = validateInputs(rgba, width, height, options);
  const output = new Uint8Array(total);
  for (let index = 0; index < total; index += 1) {
    output[index] = rgba[index * 4 + 3]! > 0 ? 255 : 0;
  }

  // 0 = unvisited/non-matching, 1 = retained matching region, 2 = removed region.
  const regionState = new Uint8Array(total);
  const queue = new Int32Array(total);
  const removeMarkers = markerIndexes(options.removePoints, width);
  const keepMarkers = markerIndexes(options.keepPoints, width);

  for (let start = 0; start < total; start += 1) {
    if (regionState[start] !== 0 || !matchesVisibleColor(rgba, start, options.color, options.tolerance)) continue;
    let head = 0;
    let tail = 0;
    let touchesBoundary = false;
    let removeMarked = false;
    let keepMarked = false;
    regionState[start] = 1;
    queue[tail++] = start;

    while (head < tail) {
      const index = queue[head++]!;
      const x = index % width;
      const y = Math.floor(index / width);
      touchesBoundary ||= x === 0 || y === 0 || x + 1 === width || y + 1 === height;
      removeMarked ||= removeMarkers.has(index);
      keepMarked ||= keepMarkers.has(index);

      if (y > 0) enqueueMatching(index - width);
      if (x > 0) enqueueMatching(index - 1);
      if (x + 1 < width) enqueueMatching(index + 1);
      if (y + 1 < height) enqueueMatching(index + width);
    }

    const remove = !keepMarked && (
      removeMarked
      || options.regionMode === 'all'
      || touchesBoundary
      || (options.regionMode === 'enclosed' && tail >= options.minimumEnclosedArea)
    );
    if (remove) {
      for (let position = 0; position < tail; position += 1) {
        const index = queue[position]!;
        regionState[index] = 2;
        output[index] = 0;
      }
    }

    function enqueueMatching(index: number): void {
      if (regionState[index] !== 0 || !matchesVisibleColor(rgba, index, options.color, options.tolerance)) return;
      regionState[index] = 1;
      queue[tail++] = index;
    }
  }

  if (options.edgeSoftness > 0) {
    applyOnePixelEdgeBand(rgba, width, height, options, regionState, output);
  }
  return output;
}

function applyOnePixelEdgeBand(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  options: ColorRegionMaskOptions,
  regionState: Uint8Array,
  output: Uint8Array,
): void {
  const soften = (index: number) => {
    if (regionState[index] !== 0 || output[index] === 0) return;
    const distance = normalizedColorDistance(rgba, index, options.color);
    if (distance <= options.tolerance || distance >= options.tolerance + options.edgeSoftness) return;
    const retention = Math.max(1, Math.round(255 * (distance - options.tolerance) / options.edgeSoftness));
    output[index] = Math.min(output[index]!, retention);
  };
  for (let index = 0; index < regionState.length; index += 1) {
    if (regionState[index] !== 2) continue;
    const x = index % width;
    const y = Math.floor(index / width);
    if (y > 0) soften(index - width);
    if (x > 0) soften(index - 1);
    if (x + 1 < width) soften(index + 1);
    if (y + 1 < height) soften(index + width);
  }
}

function markerIndexes(points: Array<{ x: number; y: number }>, width: number): Set<number> {
  return new Set(points.map((point) => point.y * width + point.x));
}

function matchesVisibleColor(
  rgba: Uint8Array | Uint8ClampedArray,
  index: number,
  color: [number, number, number],
  tolerance: number,
): boolean {
  return rgba[index * 4 + 3]! > 0 && normalizedColorDistanceSquared(rgba, index, color) <= tolerance * tolerance;
}

function normalizedColorDistance(
  rgba: Uint8Array | Uint8ClampedArray,
  index: number,
  color: [number, number, number],
): number {
  return Math.sqrt(normalizedColorDistanceSquared(rgba, index, color));
}

function normalizedColorDistanceSquared(
  rgba: Uint8Array | Uint8ClampedArray,
  index: number,
  color: [number, number, number],
): number {
  const offset = index * 4;
  const red = rgba[offset]! - color[0];
  const green = rgba[offset + 1]! - color[1];
  const blue = rgba[offset + 2]! - color[2];
  return (red * red + green * green + blue * blue) / 3;
}

function validateInputs(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  options: ColorRegionMaskOptions,
): number {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
    || width > WORKFLOW_PIXELS_POLICY.maximumPixels || height > WORKFLOW_PIXELS_POLICY.maximumPixels
    || width * height > WORKFLOW_PIXELS_POLICY.maximumPixels) {
    fail('WORKFLOW_PIXELS_COLOR_MASK_DIMENSIONS_INVALID');
  }
  const total = width * height;
  if (!(rgba instanceof Uint8Array) && !(rgba instanceof Uint8ClampedArray)
    || rgba.length !== total * 4) {
    fail('WORKFLOW_PIXELS_COLOR_MASK_SOURCE_INVALID');
  }
  if (!options || typeof options !== 'object'
    || !Array.isArray(options.color) || options.color.length !== 3
    || options.color.some((value) => !Number.isSafeInteger(value) || value < 0 || value > 255)
    || !Number.isFinite(options.tolerance) || options.tolerance < 0 || options.tolerance > 255
    || !['enclosed', 'all', 'boundary'].includes(options.regionMode)
    || !Number.isSafeInteger(options.minimumEnclosedArea) || options.minimumEnclosedArea < 0
    || options.minimumEnclosedArea > WORKFLOW_PIXELS_POLICY.maximumPixels
    || !Number.isFinite(options.edgeSoftness) || options.edgeSoftness < 0 || options.edgeSoftness > MAXIMUM_EDGE_SOFTNESS
    || !Array.isArray(options.removePoints) || !Array.isArray(options.keepPoints)) {
    fail('WORKFLOW_PIXELS_COLOR_REGIONS_OPTIONS_INVALID');
  }
  if (options.removePoints.length + options.keepPoints.length > MAXIMUM_MARKERS) {
    fail('WORKFLOW_PIXELS_COLOR_REGIONS_MARKERS_LIMIT');
  }
  for (const point of [...options.removePoints, ...options.keepPoints]) {
    if (!point || !Number.isSafeInteger(point.x) || !Number.isSafeInteger(point.y)
      || point.x < 0 || point.y < 0 || point.x >= width || point.y >= height) {
      fail('WORKFLOW_PIXELS_COLOR_REGIONS_POINTS_INVALID');
    }
  }
  return total;
}

function fail(code: string): never {
  throw workflowPixelsError(code);
}

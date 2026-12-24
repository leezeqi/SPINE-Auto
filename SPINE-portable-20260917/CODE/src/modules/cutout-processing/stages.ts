import {
  applyRemoveMask,
  integerInRange,
  regionEnabled,
  restoreProtection,
  validateColor,
  validateMask,
  validateRaster,
} from './core.ts';
import { colorToAlpha } from './colorToAlpha.ts';
import { applyEdgeEnhancement } from './edgeEnhancement.ts';
import { nearTransparentAlpha } from './morphology.ts';
import type { ApplyCutoutStagesInput, CutoutStage, Raster, RGB } from './types.ts';

const FOUR = [[0, -1], [-1, 0], [1, 0], [0, 1]] as const;
const EIGHT = [
  [-1, -1], [0, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [0, 1], [1, 1],
] as const;

export function applyCutoutStages(input: ApplyCutoutStagesInput): Raster & { stagesApplied: CutoutStage['id'][] } {
  const pixels = validateRaster(input.source, 'source');
  validateMask(input.keepMask, pixels, 'keepMask');
  validateMask(input.removeMask, pixels, 'removeMask');
  validateMask(input.roiMask, pixels, 'roiMask');
  for (const color of input.backgroundColors ?? []) validateColor(color, 'backgroundColor');
  const output: Raster = {
    width: input.source.width,
    height: input.source.height,
    rgba: new Uint8ClampedArray(input.source.rgba),
  };
  const stagesApplied: CutoutStage['id'][] = [];
  for (const stage of input.stages) {
    if (!stage.enabled) continue;
    applyStage(output, stage, input);
    stagesApplied.push(stage.id);
  }
  applyRemoveMask(output.rgba, input.removeMask, input.keepMask);
  restoreProtection(output.rgba, input.source.rgba, input.keepMask);
  return { ...output, stagesApplied };
}

function applyStage(output: Raster, stage: CutoutStage, input: ApplyCutoutStagesInput): void {
  switch (stage.id) {
    case 'chroma-edge-despill':
    case 'edge-sharpen':
      applyEdgeEnhancement(output, stage, input);
      return;
    case 'edge-color-to-alpha': {
      validateColor(stage.color, 'edge-color-to-alpha.color');
      integerInRange(stage.boundaryRadius, 1, 16, 'edge-color-to-alpha.boundaryRadius');
      integerInRange(stage.strength, 0, 100, 'edge-color-to-alpha.strength');
      const boundary = nearTransparentAlpha(output.rgba, output.width, output.height, stage.boundaryRadius);
      const selected = new Uint8Array(output.width * output.height);
      for (let p = 0; p < selected.length; p++) if (boundary[p] && output.rgba[p * 4 + 3] && regionEnabled(input.roiMask, p) && !input.keepMask?.[p]) selected[p] = Math.round(stage.strength * 255 / 100);
      output.rgba = colorToAlpha(output.rgba, stage.color, selected);
      return;
    }
    case 'alpha-overlay':
      integerInRange(stage.passes, 1, 8, 'alpha-overlay.passes');
      forEachSelected(output, input, (offset) => {
        const sourceAlpha = output.rgba[offset + 3]!;
        let combined = 0;
        // Match the reference's successive 8-bit Canvas source-over draws.
        // A single floating-point power differs across the following cutoff.
        for (let pass = 0; pass < stage.passes; pass++) combined = Math.min(255, sourceAlpha + Math.floor(combined * (256 - sourceAlpha) / 256));
        output.rgba[offset + 3] = combined;
      });
      return;
    case 'low-alpha-cleanup':
      integerInRange(stage.threshold, 0, 255, 'low-alpha-cleanup.threshold');
      forEachSelected(output, input, (offset) => {
        if (output.rgba[offset + 3]! < stage.threshold) clearPixel(output.rgba, offset);
      });
      return;
    case 'island-cleanup':
      integerInRange(stage.alphaThreshold, 0, 255, 'island-cleanup.alphaThreshold');
      removeSmallIslands(output, input, stage.alphaThreshold, stage.minimumArea);
      return;
    case 'layered-edge-erosion':
      integerInRange(stage.iterations, 0, 56, 'layered-edge-erosion.iterations');
      integerInRange(stage.boundaryThreshold, 0, 255, 'layered-edge-erosion.boundaryThreshold');
      integerInRange(stage.decrement, 1, 255, 'layered-edge-erosion.decrement');
      erodeFrontier(output, input, stage.iterations, stage.boundaryThreshold, stage.decrement, stage.dimRgb);
      return;
    case 'inner-stroke':
      integerInRange(stage.width, 0, 20, 'inner-stroke.width');
      integerInRange(stage.transparentThreshold, 0, 255, 'inner-stroke.transparentThreshold');
      validateColor(stage.color, 'inner-stroke.color');
      innerStroke(output, input, stage.width, stage.color, stage.transparentThreshold);
      return;
    case 'residual-to-black':
    case 'residual-desaturate':
      integerInRange(stage.colorDistance, 0, 255, `${stage.id}.colorDistance`);
      integerInRange(stage.dominantDistance, 0, 255, `${stage.id}.dominantDistance`);
      integerInRange(stage.boundaryRadius, 1, 16, `${stage.id}.boundaryRadius`);
      integerInRange(stage.alphaMin, 0, 255, `${stage.id}.alphaMin`);
      cleanBackgroundResidue(output, input, stage, stage.id === 'residual-to-black');
      return;
    case 'semi-transparent-to-black':
    case 'semi-transparent-solidify':
      validateAlphaRange(stage.alphaMin, stage.alphaMax, stage.id);
      forEachSelected(output, input, (offset) => {
        const alpha = output.rgba[offset + 3]!;
        if (alpha < stage.alphaMin || alpha > stage.alphaMax) return;
        if (stage.id === 'semi-transparent-to-black') {
          output.rgba[offset] = 0;
          output.rgba[offset + 1] = 0;
          output.rgba[offset + 2] = 0;
        } else if (alpha > 0) output.rgba[offset + 3] = 255;
      });
      return;
    case 'line-alpha-cutoff':
      integerInRange(stage.threshold, 0, 255, 'line-alpha-cutoff.threshold');
      forEachSelected(output, input, (offset) => {
        if (output.rgba[offset + 3]! <= stage.threshold) output.rgba[offset + 3] = 0;
      });
      return;
    case 'line-sharpen':
      integerInRange(stage.amount, 0, 300, 'line-sharpen.amount');
      sharpen(output, input, stage.amount);
      return;
    case 'color-quantize':
      integerInRange(stage.colors, 2, 256, 'color-quantize.colors');
      quantize(output, input, stage.colors);
  }
}

function forEachSelected(
  output: Raster,
  input: ApplyCutoutStagesInput,
  callback: (offset: number, pixel: number) => void,
): void {
  for (let pixel = 0; pixel < output.width * output.height; pixel += 1) {
    if (!regionEnabled(input.roiMask, pixel) || input.keepMask?.[pixel]! > 0) continue;
    callback(pixel * 4, pixel);
  }
}

function removeSmallIslands(
  output: Raster,
  input: ApplyCutoutStagesInput,
  alphaThreshold: number,
  minimumArea: number | 'reference-by-image-size',
): void {
  const thresholdArea = minimumArea === 'reference-by-image-size'
    ? output.width * output.height > 2_000_000 ? 20 : output.width * output.height > 800_000 ? 16 : 12
    : integerInRange(minimumArea, 0, output.width * output.height, 'island-cleanup.minimumArea');
  if (thresholdArea <= 0) return;
  const visited = new Uint8Array(output.width * output.height);
  const queue = new Int32Array(visited.length);
  for (let start = 0; start < visited.length; start += 1) {
    if (visited[start] !== 0 || !isSolid(start)) continue;
    let head = 0;
    let tail = 0;
    visited[start] = 1;
    queue[tail++] = start;
    while (head < tail) {
      const pixel = queue[head++]!;
      const x = pixel % output.width;
      const y = Math.floor(pixel / output.width);
      for (const [dx, dy] of EIGHT) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx < 0 || ny < 0 || nx >= output.width || ny >= output.height) continue;
        const next = ny * output.width + nx;
        if (visited[next] !== 0 || !isSolid(next)) continue;
        visited[next] = 1;
        queue[tail++] = next;
      }
    }
    if (tail >= thresholdArea) continue;
    for (let index = 0; index < tail; index += 1) {
      const pixel = queue[index]!;
      if (regionEnabled(input.roiMask, pixel) && (input.keepMask?.[pixel] ?? 0) === 0) clearPixel(output.rgba, pixel * 4);
    }
  }
  function isSolid(pixel: number): boolean {
    // Connectivity is evaluated over real visible pixels in the whole image.
    // A zero threshold must not connect isolated specks through transparent space;
    // an ROI/keep boundary must not cut a real component into artificial islands.
    const alpha = output.rgba[pixel * 4 + 3]!;
    return alpha > 0 && alpha >= alphaThreshold;
  }
}

function erodeFrontier(
  output: Raster,
  input: ApplyCutoutStagesInput,
  iterations: number,
  backgroundThreshold: number,
  decrement: number,
  dimRgb: boolean,
): void {
  const border = new Uint8Array(output.width * output.height);
  for (let pass = 0; pass < iterations; pass += 1) {
    border.fill(0);
    for (let pixel = 0; pixel < border.length; pixel += 1) {
      if (!regionEnabled(input.roiMask, pixel) || input.keepMask?.[pixel]! > 0
        || output.rgba[pixel * 4 + 3]! <= backgroundThreshold) continue;
      const x = pixel % output.width;
      const y = Math.floor(pixel / output.width);
      let frontier = x === 0 || y === 0 || x + 1 === output.width || y + 1 === output.height;
      for (const [dx, dy] of FOUR) {
        const nx = x + dx;
        const ny = y + dy;
        if (nx >= 0 && ny >= 0 && nx < output.width && ny < output.height
          && output.rgba[(ny * output.width + nx) * 4 + 3]! <= backgroundThreshold) frontier = true;
      }
      if (frontier) border[pixel] = 1;
    }
    for (let pixel = 0; pixel < border.length; pixel += 1) {
      if (border[pixel] === 0) continue;
      const offset = pixel * 4;
      const alpha = output.rgba[offset + 3]!;
      const next = Math.max(0, alpha - decrement);
      if (next === 0) clearPixel(output.rgba, offset);
      else {
        if (dimRgb) {
          const scale = next / alpha;
          output.rgba[offset] = Math.round(output.rgba[offset]! * scale);
          output.rgba[offset + 1] = Math.round(output.rgba[offset + 1]! * scale);
          output.rgba[offset + 2] = Math.round(output.rgba[offset + 2]! * scale);
        }
        output.rgba[offset + 3] = next;
      }
    }
  }
}

function innerStroke(
  output: Raster,
  input: ApplyCutoutStagesInput,
  width: number,
  color: RGB,
  transparentThreshold: number,
): void {
  if (width <= 0) return;
  const pixels = output.width * output.height;
  const distance = new Uint16Array(pixels);
  const stroked = new Uint8Array(pixels);
  distance.fill(0xffff);
  const queue = new Int32Array(pixels);
  let head = 0;
  let tail = 0;
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    if (output.rgba[pixel * 4 + 3]! <= transparentThreshold) {
      distance[pixel] = 0;
      queue[tail++] = pixel;
    }
  }
  while (head < tail) {
    const pixel = queue[head++]!;
    const current = distance[pixel]!;
    if (current >= width) continue;
    const x = pixel % output.width;
    const y = Math.floor(pixel / output.width);
    for (const [dx, dy] of EIGHT) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= output.width || ny >= output.height) continue;
      const next = ny * output.width + nx;
      if (distance[next] !== 0xffff) continue;
      distance[next] = current + 1;
      queue[tail++] = next;
    }
  }
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    if (distance[pixel]! < 1 || distance[pixel]! > width
      || !regionEnabled(input.roiMask, pixel) || input.keepMask?.[pixel]! > 0
      || output.rgba[pixel * 4 + 3] === 0) continue;
    const offset = pixel * 4;
    output.rgba[offset] = color[0];
    output.rgba[offset + 1] = color[1];
    output.rgba[offset + 2] = color[2];
    output.rgba[offset + 3] = 255;
    stroked[pixel] = 1;
  }
  for (let pixel = 0; pixel < pixels; pixel += 1) {
    const offset = pixel * 4;
    const alpha = output.rgba[offset + 3]!;
    if (alpha === 0 || alpha > transparentThreshold || input.keepMask?.[pixel]! > 0
      || !regionEnabled(input.roiMask, pixel)) continue;
    const x = pixel % output.width;
    const y = Math.floor(pixel / output.width);
    for (const [dx, dy] of EIGHT) {
      const nx = x + dx;
      const ny = y + dy;
      if (nx < 0 || ny < 0 || nx >= output.width || ny >= output.height) continue;
      if (stroked[ny * output.width + nx] === 0) continue;
      output.rgba[offset] = color[0];
      output.rgba[offset + 1] = color[1];
      output.rgba[offset + 2] = color[2];
      output.rgba[offset + 3] = 255;
      break;
    }
  }
}

function cleanBackgroundResidue(
  output: Raster,
  input: ApplyCutoutStagesInput,
  stage: Extract<CutoutStage, { id: 'residual-to-black' | 'residual-desaturate' }>,
  toBlack: boolean,
): void {
  const colors = input.backgroundColors ?? [];
  if (colors.length === 0) throw Object.assign(new Error('A background color is required for residual color cleanup.'), { code: 'CUTOUT_BACKGROUND_COLOR_REQUIRED' });
  const edge = nearTransparentAlpha(output.rgba, output.width, output.height, stage.boundaryRadius);
  forEachSelected(output, input, (offset, pixel) => {
    const alpha = output.rgba[offset + 3]!;
    if (edge[pixel] === 0 || alpha < stage.alphaMin || alpha >= 255) return;
    const rgb: RGB = [output.rgba[offset]!, output.rgba[offset + 1]!, output.rgba[offset + 2]!];
    if (!colors.some((color) => residueMatches(rgb, alpha, color, stage.colorDistance, stage.dominantDistance))) return;
    if (toBlack) {
      output.rgba[offset] = 0;
      output.rgba[offset + 1] = 0;
      output.rgba[offset + 2] = 0;
    } else {
      const gray = Math.round(0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2]);
      output.rgba[offset] = gray;
      output.rgba[offset + 1] = gray;
      output.rgba[offset + 2] = gray;
    }
  });
}

function residueMatches(rgb: RGB, alpha: number, key: RGB, threshold: number, dominance: number): boolean {
  const keyChroma = Math.max(...key) - Math.min(...key);
  const matches = (candidate: RGB) => {
    const chroma = Math.max(...candidate) - Math.min(...candidate);
    if (keyChroma >= dominance) {
      if (Math.max(...candidate) < threshold || chroma < dominance) return false;
      return circularHueDistance(rgbHue(candidate), rgbHue(key)) <= 0.125;
    }
    if (chroma > dominance) return false;
    const keyValue = Math.round((key[0] + key[1] + key[2]) / 3);
    const value = Math.round((candidate[0] + candidate[1] + candidate[2]) / 3);
    return Math.abs(value - keyValue) <= Math.max(12, threshold);
  };
  const alphaScale = 255 / Math.max(1, alpha);
  const scaled: RGB = [
    Math.min(255, Math.round(rgb[0] * alphaScale)),
    Math.min(255, Math.round(rgb[1] * alphaScale)),
    Math.min(255, Math.round(rgb[2] * alphaScale)),
  ];
  if (keyChroma < dominance) {
    return Math.max(...rgb) - Math.min(...rgb) <= dominance
      && Math.max(...scaled) - Math.min(...scaled) <= dominance
      && (matches(rgb) || matches(scaled));
  }
  return matches(rgb) || matches(scaled);
}

function sharpen(output: Raster, input: ApplyCutoutStagesInput, amount: number): void {
  if (amount <= 0) return;
  const original = new Uint8ClampedArray(output.rgba);
  const rows = [blurHorizontalRow(original, output.width, output.height, 0), blurHorizontalRow(original, output.width, output.height, 0), blurHorizontalRow(original, output.width, output.height, Math.min(1, output.height - 1))];
  const factor = amount / 100;
  for (let y = 0; y < output.height; y += 1) {
    if (y > 0) {
      rows[0] = rows[1]!;
      rows[1] = rows[2]!;
      rows[2] = blurHorizontalRow(original, output.width, output.height, Math.min(output.height - 1, y + 1));
    }
    for (let x = 0; x < output.width; x += 1) {
      const pixel = y * output.width + x;
      if (!regionEnabled(input.roiMask, pixel) || input.keepMask?.[pixel]! > 0) continue;
      const offset = pixel * 4;
      for (let channel = 0; channel < 4; channel += 1) {
        const blur = (rows[0]![x * 4 + channel]! + 2 * rows[1]![x * 4 + channel]! + rows[2]![x * 4 + channel]!) / 4;
        output.rgba[offset + channel] = Math.round(original[offset + channel]! + factor * (original[offset + channel]! - blur));
      }
    }
  }
}

function blurHorizontalRow(rgba: Uint8ClampedArray, width: number, height: number, y: number): Float32Array {
  const row = new Float32Array(width * 4);
  const safeY = Math.max(0, Math.min(height - 1, y));
  for (let x = 0; x < width; x += 1) {
    const left = Math.max(0, x - 1);
    const right = Math.min(width - 1, x + 1);
    for (let channel = 0; channel < 4; channel += 1) {
      row[x * 4 + channel] = (
        rgba[(safeY * width + left) * 4 + channel]!
        + 2 * rgba[(safeY * width + x) * 4 + channel]!
        + rgba[(safeY * width + right) * 4 + channel]!
      ) / 4;
    }
  }
  return row;
}

type HistogramColor = { key: number; red: number; green: number; blue: number; count: number };

function quantize(output: Raster, input: ApplyCutoutStagesInput, colors: number): void {
  if (colors >= 256) return;
  const histogram = new Map<number, HistogramColor>();
  forEachSelected(output, input, (offset) => {
    if (output.rgba[offset + 3] === 0) return;
    const red5 = output.rgba[offset]! >> 3;
    const green5 = output.rgba[offset + 1]! >> 3;
    const blue5 = output.rgba[offset + 2]! >> 3;
    const key = red5 << 10 | green5 << 5 | blue5;
    const entry = histogram.get(key);
    if (entry) entry.count += 1;
    else histogram.set(key, { key, red: red5 * 8 + 4, green: green5 * 8 + 4, blue: blue5 * 8 + 4, count: 1 });
  });
  if (histogram.size <= colors) return;
  const buckets: HistogramColor[][] = [[...histogram.values()]];
  while (buckets.length < colors) {
    let splitIndex = -1;
    let splitScore = -1;
    let splitChannel: 'red' | 'green' | 'blue' = 'red';
    for (let index = 0; index < buckets.length; index += 1) {
      const bucket = buckets[index]!;
      if (bucket.length < 2) continue;
      for (const channel of ['red', 'green', 'blue'] as const) {
        const values = bucket.map((entry) => entry[channel]);
        const score = Math.max(...values) - Math.min(...values);
        if (score > splitScore) {
          splitScore = score;
          splitIndex = index;
          splitChannel = channel;
        }
      }
    }
    if (splitIndex < 0) break;
    const bucket = buckets.splice(splitIndex, 1)[0]!;
    bucket.sort((a, b) => a[splitChannel] - b[splitChannel] || a.key - b.key);
    const total = bucket.reduce((sum, entry) => sum + entry.count, 0);
    let cumulative = 0;
    let splitAt = 1;
    for (; splitAt < bucket.length; splitAt += 1) {
      cumulative += bucket[splitAt - 1]!.count;
      if (cumulative >= total / 2) break;
    }
    buckets.push(bucket.slice(0, splitAt), bucket.slice(splitAt));
  }
  const mapped = new Uint32Array(32 * 32 * 32);
  for (const bucket of buckets) {
    const total = bucket.reduce((sum, entry) => sum + entry.count, 0);
    const red = Math.round(bucket.reduce((sum, entry) => sum + entry.red * entry.count, 0) / total);
    const green = Math.round(bucket.reduce((sum, entry) => sum + entry.green * entry.count, 0) / total);
    const blue = Math.round(bucket.reduce((sum, entry) => sum + entry.blue * entry.count, 0) / total);
    const packed = 0xff000000 | red << 16 | green << 8 | blue;
    for (const entry of bucket) mapped[entry.key] = packed;
  }
  forEachSelected(output, input, (offset) => {
    if (output.rgba[offset + 3] === 0) return;
    const key = (output.rgba[offset]! >> 3) << 10 | (output.rgba[offset + 1]! >> 3) << 5 | (output.rgba[offset + 2]! >> 3);
    const packed = mapped[key]!;
    output.rgba[offset] = packed >>> 16 & 255;
    output.rgba[offset + 1] = packed >>> 8 & 255;
    output.rgba[offset + 2] = packed & 255;
  });
}

function validateAlphaRange(alphaMin: number, alphaMax: number, label: string): void {
  integerInRange(alphaMin, 0, 255, `${label}.alphaMin`);
  integerInRange(alphaMax, alphaMin, 255, `${label}.alphaMax`);
}

function rgbHue(color: RGB): number {
  const red = color[0] / 255;
  const green = color[1] / 255;
  const blue = color[2] / 255;
  const maximum = Math.max(red, green, blue);
  const minimum = Math.min(red, green, blue);
  const delta = maximum - minimum;
  if (delta === 0) return 0;
  const raw = maximum === red ? (green - blue) / delta % 6
    : maximum === green ? (blue - red) / delta + 2 : (red - green) / delta + 4;
  return ((raw / 6) + 1) % 1;
}

function circularHueDistance(left: number, right: number): number {
  const distance = Math.abs(left - right);
  return Math.min(distance, 1 - distance);
}

function clearPixel(rgba: Uint8ClampedArray, offset: number): void {
  rgba[offset] = 0;
  rgba[offset + 1] = 0;
  rgba[offset + 2] = 0;
  rgba[offset + 3] = 0;
}

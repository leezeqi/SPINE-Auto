import {
  applyComputedAlpha,
  dominantChannel,
  inRange,
  integerInRange,
  nearestColor,
  rawColorDistance,
  validateColor,
  validatePoint,
} from './core.ts';
import { nearTransparentAlpha } from './morphology.ts';
import { CUTOUT_PROCESSING_POLICY, type Raster, type FrameKitParameters, type RGB } from './types.ts';

export function processFrameKit(
  source: Raster,
  mode: 'connected' | 'global',
  parameters: FrameKitParameters,
): Raster {
  validateFrameKit(source, mode, parameters);
  const output = new Uint8ClampedArray(source.rgba);
  const colors = parameters.samples.map((sample) => sample.color);
  const hard = parameters.tolerance;
  const soft = hard * (1 + parameters.colorTransition * 0.15);

  if (mode === 'connected') {
    const alphaMask = new Uint8Array(source.width * source.height);
    alphaMask.fill(255);
    const dominantMask = new Int8Array(alphaMask.length);
    dominantMask.fill(-1);
    const queue = new Int32Array(alphaMask.length);
    for (const sample of parameters.samples.slice(0, CUTOUT_PROCESSING_POLICY.maximumConnectedSamples)) {
      const start = sample.y * source.width + sample.x;
      if (rawColorDistance(source.rgba, start, sample.color) > soft) continue;
      const visited = new Uint8Array(alphaMask.length);
      let head = 0;
      let tail = 0;
      queue[tail++] = start;
      visited[start] = 1;
      while (head < tail) {
        const pixel = queue[head++]!;
        const distance = rawColorDistance(source.rgba, pixel, sample.color);
        if (distance > soft) continue;
        const alpha = chromaAlpha(distance, hard, soft, parameters.smoothstep);
        if (alpha < alphaMask[pixel]!) {
          alphaMask[pixel] = alpha;
          dominantMask[pixel] = dominantChannel(sample.color);
        }
        const x = pixel % source.width;
        const y = Math.floor(pixel / source.width);
        if (y > 0) enqueue(pixel - source.width);
        if (x > 0) enqueue(pixel - 1);
        if (x + 1 < source.width) enqueue(pixel + 1);
        if (y + 1 < source.height) enqueue(pixel + source.width);
      }
      function enqueue(pixel: number): void {
        if (visited[pixel] !== 0) return;
        visited[pixel] = 1;
        queue[tail++] = pixel;
      }
    }
    for (let pixel = 0; pixel < alphaMask.length; pixel += 1) {
      const alpha = alphaMask[pixel]!;
      if (alpha === 255) continue;
      applyComputedAlpha(output, source.rgba, pixel, alpha);
      if (parameters.despill && alpha > 0) suppressDominant(output, pixel, dominantMask[pixel] as 0 | 1 | 2);
    }
  } else {
    const color = colors[0]!;
    const dominant = dominantChannel(color);
    for (let pixel = 0; pixel < source.width * source.height; pixel += 1) {
      const distance = rawColorDistance(source.rgba, pixel, color);
      const alpha = chromaAlpha(distance, hard, soft, parameters.smoothstep);
      if (alpha === 255) continue;
      applyComputedAlpha(output, source.rgba, pixel, alpha);
      if (parameters.despill && alpha > 0) suppressDominant(output, pixel, dominant);
    }
  }

  if (parameters.edgeTrim > 0) trimEdges(output, source.width, source.height, colors, parameters);
  if (parameters.edgeClean !== 'off') cleanEdges(output, source.width, source.height, colors, parameters.edgeClean);
  return { width: source.width, height: source.height, rgba: output };
}

function validateFrameKit(source: Raster, mode: 'connected' | 'global', parameters: FrameKitParameters): void {
  if (!parameters || !Array.isArray(parameters.samples) || parameters.samples.length < 1
    || (mode === 'global' && parameters.samples.length !== 1)
    || parameters.samples.length > CUTOUT_PROCESSING_POLICY.maximumConnectedSamples) {
    throw Object.assign(new Error('A color sample is required; connected mode accepts at most five.'), { code: 'CUTOUT_FRAMEKIT_SAMPLES_INVALID' });
  }
  for (const sample of parameters.samples) {
    validatePoint(sample, source.width, source.height, 'sample');
    validateColor(sample.color, 'sample color');
  }
  inRange(parameters.tolerance, 0, 255, 'tolerance');
  inRange(parameters.colorTransition, 0, 30, 'colorTransition');
  integerInRange(parameters.edgeTrim, 0, 5, 'edgeTrim');
  if (!['off', 'light', 'strong', 'extra'].includes(parameters.edgeClean)) {
    throw Object.assign(new Error('edgeClean is invalid.'), { code: 'CUTOUT_FRAMEKIT_EDGE_CLEAN_INVALID' });
  }
}

function chromaAlpha(distance: number, hard: number, soft: number, useSmoothstep: boolean): number {
  if (distance <= hard) return 0;
  if (distance > soft || soft <= hard) return 255;
  const progress = (distance - hard) / (soft - hard);
  const opacity = useSmoothstep ? progress * progress * (3 - 2 * progress) : progress;
  return Math.round(opacity * 255);
}

function suppressDominant(rgba: Uint8ClampedArray, pixel: number, dominant: 0 | 1 | 2): void {
  const offset = pixel * 4;
  const otherMaximum = dominant === 0
    ? Math.max(rgba[offset + 1]!, rgba[offset + 2]!)
    : dominant === 1
      ? Math.max(rgba[offset]!, rgba[offset + 2]!)
      : Math.max(rgba[offset]!, rgba[offset + 1]!);
  rgba[offset + dominant] = Math.min(rgba[offset + dominant]!, otherMaximum);
}

function trimEdges(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  colors: readonly RGB[],
  parameters: FrameKitParameters,
): void {
  const nearTransparent = nearTransparentAlpha(rgba, width, height, parameters.edgeTrim);
  const threshold = parameters.tolerance * (1 + parameters.colorTransition * 0.15) + parameters.edgeTrim * 64;
  const toClear = new Uint8Array(width * height);
  for (let pixel = 0; pixel < toClear.length; pixel += 1) {
    if (rgba[pixel * 4 + 3] === 0 || nearTransparent[pixel] === 0) continue;
    const color = nearestColor(rgba, pixel, colors);
    if (rawColorDistance(rgba, pixel, color) <= threshold) toClear[pixel] = 1;
  }
  for (let pixel = 0; pixel < toClear.length; pixel += 1) if (toClear[pixel]! > 0) rgba[pixel * 4 + 3] = 0;
}

function cleanEdges(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  colors: readonly RGB[],
  strength: Exclude<FrameKitParameters['edgeClean'], 'off'>,
): void {
  const edge = nearTransparentAlpha(rgba, width, height, 1);
  const original = new Uint8ClampedArray(rgba);
  const average = colors.reduce<[number, number, number]>((sum, color) => [
    sum[0] + color[0], sum[1] + color[1], sum[2] + color[2],
  ], [0, 0, 0]).map((value) => value / colors.length) as [number, number, number];
  const neutralLight = Math.max(...average) > 210 && Math.max(...average) - Math.min(...average) < 28;
  const blend = strength === 'extra' ? 0.95 : strength === 'strong' ? 0.85 : 0.58;
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    const offset = pixel * 4;
    if (original[offset + 3] === 0 || edge[pixel] === 0) continue;
    const rgb: [number, number, number] = [original[offset]!, original[offset + 1]!, original[offset + 2]!];
    if (neutralLight && Math.max(...rgb) > 180 && Math.max(...rgb) - Math.min(...rgb) < 42) {
      const factor = strength === 'extra' ? 0.55 : strength === 'strong' ? 0.68 : 0.82;
      rgba[offset] = Math.round(rgb[0] * factor);
      rgba[offset + 1] = Math.round(rgb[1] * factor);
      rgba[offset + 2] = Math.round(rgb[2] * factor);
      continue;
    }
    const sample = nearestColor(original, pixel, colors);
    const dominant = dominantChannel(sample);
    const otherMaximum = dominant === 0 ? Math.max(rgb[1], rgb[2])
      : dominant === 1 ? Math.max(rgb[0], rgb[2]) : Math.max(rgb[0], rgb[1]);
    const target = otherMaximum + (strength === 'extra' ? 0 : strength === 'strong' ? 6 : 18);
    rgba[offset + dominant] = Math.min(rgb[dominant], Math.round(rgb[dominant] * (1 - blend) + target * blend));
  }
}

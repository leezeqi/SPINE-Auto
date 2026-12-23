// Separable tent-filter resize in premultiplied space: area-averaging when shrinking,
// bilinear when enlarging, no dark fringes around transparent edges.
import type { RgbaImage } from './contracts.ts';
import { cloneImage } from './image.ts';

type Tap = { start: number; weights: Float64Array };

function taps(sourceSize: number, targetSize: number): Tap[] {
  const scale = targetSize / sourceSize;
  const support = scale < 1 ? 1 / scale : 1;
  const out: Tap[] = [];
  for (let index = 0; index < targetSize; index += 1) {
    const center = (index + 0.5) / scale - 0.5;
    const start = Math.ceil(center - support);
    const end = Math.floor(center + support);
    const weights = new Float64Array(Math.max(1, end - start + 1));
    let total = 0;
    for (let offset = 0; offset < weights.length; offset += 1) {
      const weight = Math.max(0, 1 - Math.abs(start + offset - center) / support);
      weights[offset] = weight; total += weight;
    }
    if (total === 0) { weights.fill(0); weights[Math.min(weights.length - 1, Math.max(0, Math.round(center) - start))] = 1; total = 1; }
    for (let offset = 0; offset < weights.length; offset += 1) weights[offset] /= total;
    out.push({ start, weights });
  }
  return out;
}

const clamp = (value: number, max: number) => (value < 0 ? 0 : value > max ? max : value);

/** `premultiplied`: the picture's colours already carry its alpha (atlas pages), and the result's do too. */
export function resizeRgba(image: RgbaImage, width: number, height: number, premultiplied = false): RgbaImage {
  if (width === image.width && height === image.height) return cloneImage(image);
  const sw = image.width, sh = image.height, src = image.rgba;
  const pre = new Float64Array(sw * sh * 4);
  for (let index = 0; index < sw * sh; index += 1) {
    const alpha = src[index * 4 + 3];
    if (premultiplied) { for (let channel = 0; channel < 4; channel += 1) pre[index * 4 + channel] = src[index * 4 + channel]; continue; }
    pre[index * 4] = (src[index * 4] * alpha) / 255;
    pre[index * 4 + 1] = (src[index * 4 + 1] * alpha) / 255;
    pre[index * 4 + 2] = (src[index * 4 + 2] * alpha) / 255;
    pre[index * 4 + 3] = alpha;
  }
  const horizontal = new Float64Array(width * sh * 4);
  const xTaps = taps(sw, width);
  for (let y = 0; y < sh; y += 1) for (let x = 0; x < width; x += 1) {
    const { start, weights } = xTaps[x];
    for (let k = 0; k < weights.length; k += 1) {
      const from = (y * sw + clamp(start + k, sw - 1)) * 4, to = (y * width + x) * 4, weight = weights[k];
      for (let channel = 0; channel < 4; channel += 1) horizontal[to + channel] += pre[from + channel] * weight;
    }
  }
  const vertical = new Float64Array(width * height * 4);
  const yTaps = taps(sh, height);
  for (let y = 0; y < height; y += 1) {
    const { start, weights } = yTaps[y];
    for (let k = 0; k < weights.length; k += 1) {
      const row = clamp(start + k, sh - 1), weight = weights[k];
      for (let x = 0; x < width; x += 1) {
        const from = (row * width + x) * 4, to = (y * width + x) * 4;
        for (let channel = 0; channel < 4; channel += 1) vertical[to + channel] += horizontal[from + channel] * weight;
      }
    }
  }
  const out = new Uint8Array(width * height * 4);
  for (let index = 0; index < width * height; index += 1) {
    const alpha = vertical[index * 4 + 3];
    out[index * 4 + 3] = clamp(Math.round(alpha), 255);
    for (let channel = 0; channel < 3; channel += 1) {
      out[index * 4 + channel] = premultiplied ? clamp(Math.round(vertical[index * 4 + channel]), 255) : alpha <= 0 ? 0 : clamp(Math.round((vertical[index * 4 + channel] * 255) / alpha), 255);
    }
  }
  return { width, height, rgba: out };
}

import { fail, inRange, integerInRange, validateColor, validateRaster } from './core.ts';
import { erodeAlphaMinimum } from './morphology.ts';
import type { Raster, RGB } from './types.ts';

/** Original Python functions and callers: assets/project/cutout-reference-v2/sources.json. */
export type ReferenceAiGifParameters = { backgroundColor: RGB; tolerance: number; softness: number };
export type ReferenceSpriteChromaParameters = {
  backgroundColors: RGB[]; threshold: number; softness: number; haloPixels: number;
};
export type ReferenceSpriteLumaParameters = {
  backgroundColor: RGB; blackPoint: number; whitePoint: number;
  gamma: number; strength: number; polarity: 'bright' | 'dark' | 'auto'; haloPixels: number;
};

const clamp = (v: number) => Math.max(0, Math.min(1, v));
// Python round uses ties-to-even, unlike Math.round.
function pyRound(v: number): number {
  const low = Math.floor(v), fraction = v - low;
  return fraction === .5 ? (low % 2 === 0 ? low : low + 1) : Math.round(v);
}
const byte = (v: number) => Math.max(0, Math.min(255, pyRound(v)));
const linearLut = Float64Array.from({ length: 256 }, (_, value) => {
  const v = value / 255; return v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4;
});
function srgb(v: number): number {
  v = clamp(v); return byte((v <= .0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - .055) * 255);
}

/** Full ai-gif-skill colour route. The source's fixed softness=24 is exposed without changing its operator. */
export function referenceAiGif(source: Raster, p: ReferenceAiGifParameters): Raster {
  validateRaster(source, 'source'); validateColor(p.backgroundColor, 'backgroundColor');
  integerInRange(p.tolerance, 0, 255, 'tolerance');
  integerInRange(p.softness, 1, 255, 'softness');
  const rgba = new Uint8ClampedArray(source.rgba.length);
  for (let i = 0; i < rgba.length; i += 4) {
    const a = source.rgba[i + 3]!;
    if (!a) continue;
    const distance = Math.max(...p.backgroundColor.map((c, k) => Math.abs(source.rgba[i + k]! - c)));
    const scale = clamp((distance - p.tolerance) / p.softness);
    const alpha = byte(a * scale);
    if (!alpha) continue;
    rgba[i + 3] = alpha;
    for (let k = 0; k < 3; k++) rgba[i + k] = alpha === a ? source.rgba[i + k]! : byte((source.rgba[i + k]! - p.backgroundColor[k]! * (1 - scale)) / scale);
  }
  return { width: source.width, height: source.height, rgba };
}

/** Full sprite-video-lab manual chroma pipeline: nearest colour, matte erosion, linear unmix. */
export function referenceSpriteChroma(source: Raster, p: ReferenceSpriteChromaParameters): Raster {
  validateRaster(source, 'source');
  if (!Array.isArray(p.backgroundColors) || p.backgroundColors.length < 1 || p.backgroundColors.length > 5) fail('CUTOUT_PARAMETER_INVALID', 'backgroundColors requires 1–5 RGB samples.');
  p.backgroundColors.forEach(c => validateColor(c, 'backgroundColors'));
  integerInRange(p.threshold, 0, 442, 'threshold'); integerInRange(p.softness, 0, 442, 'softness');
  integerInRange(p.haloPixels, 0, 20, 'haloPixels');
  const rgba = new Uint8ClampedArray(source.rgba);
  for (let i = 0; i < rgba.length; i += 4) {
    let distance = Infinity;
    for (const c of p.backgroundColors) {
      const r = rgba[i]! - c[0], g = rgba[i + 1]! - c[1], b = rgba[i + 2]! - c[2];
      distance = Math.min(distance, Math.sqrt(r * r + g * g + b * b));
    }
    const alpha = distance <= p.threshold ? 0 : p.softness <= 0 || distance >= p.threshold + p.softness ? 255 : Math.trunc((distance - p.threshold) / p.softness * 255);
    rgba[i + 3] = byte(source.rgba[i + 3]! * alpha / 255);
  }
  if (p.haloPixels) erodeAlphaMinimum(rgba, source.width, source.height, p.haloPixels);
  return linearUnmix(source, rgba, p.backgroundColors[0]!);
}

/** Full sprite-video-lab luma route; one intentional correction composes original alpha once. */
export function referenceSpriteLuma(source: Raster, p: ReferenceSpriteLumaParameters): Raster {
  validateRaster(source, 'source'); validateColor(p.backgroundColor, 'backgroundColor');
  integerInRange(p.blackPoint, 0, 254, 'blackPoint'); integerInRange(p.whitePoint, p.blackPoint + 1, 255, 'whitePoint');
  inRange(p.gamma, .05, 10, 'gamma'); inRange(p.strength, 0, 2, 'strength');
  integerInRange(p.haloPixels, 0, 20, 'haloPixels');
  if (!['bright', 'dark', 'auto'].includes(p.polarity)) fail('CUTOUT_PARAMETER_INVALID', 'Invalid luma polarity.');
  const luma = (r: number, g: number, b: number) => Math.trunc(.2126 * r + .7152 * g + .0722 * b);
  const dark = p.polarity === 'dark' || p.polarity === 'auto' && luma(...p.backgroundColor) >= 128;
  const rgba = new Uint8ClampedArray(source.rgba);
  for (let i = 0; i < rgba.length; i += 4) {
    let normalized = clamp((luma(rgba[i]!, rgba[i + 1]!, rgba[i + 2]!) - p.blackPoint) / (p.whitePoint - p.blackPoint));
    if (dark) normalized = 1 - normalized;
    // Preserve the original Python `strength or 1.0` behaviour, including strength=0.
    let alpha = clamp(normalized ** p.gamma * (p.strength || 1));
    const r = rgba[i]! - p.backgroundColor[0], g = rgba[i + 1]! - p.backgroundColor[1], b = rgba[i + 2]! - p.backgroundColor[2];
    const closeness = 1 - Math.min(Math.sqrt(r * r + g * g + b * b) / 180, 1);
    alpha *= 1 - closeness ** 2 * .95;
    rgba[i + 3] = byte(alpha * 255);
  }
  if (p.haloPixels) erodeAlphaMinimum(rgba, source.width, source.height, p.haloPixels);
  for (let i = 3; i < rgba.length; i += 4) rgba[i] = byte(source.rgba[i]! * rgba[i]! / 255);
  return linearUnmix(source, rgba, p.backgroundColor);
}

function linearUnmix(source: Raster, rgba: Uint8ClampedArray, key: RGB): Raster {
  const sorted = [...key].sort((a, b) => b - a);
  const dominant = sorted[0]! - sorted[1]! >= 24;
  const spillChannel = key.indexOf(Math.max(...key));
  for (let i = 0; i < rgba.length; i += 4) {
    const a = rgba[i + 3]!;
    if (!a) { rgba.fill(0, i, i + 4); continue; }
    if (a >= 254) continue;
    const alpha = a / 255, safe = Math.max(alpha, .055);
    let confidence = clamp((alpha - .035) / .16);
    if (dominant) {
      let other = 0;
      for (let c = 0; c < 3; c++) if (c !== spillChannel) other = Math.max(other, source.rgba[i + c]!);
      confidence *= clamp((source.rgba[i + spillChannel]! - other + 8) / 24);
    }
    for (let c = 0; c < 3; c++) {
      const observed = linearLut[source.rgba[i + c]!]!;
      const recovered = clamp((observed - (1 - alpha) * linearLut[key[c]!]!) / safe);
      rgba[i + c] = srgb(observed * (1 - confidence) + recovered * confidence);
    }
    if (dominant) {
      let other = 0;
      for (let c = 0; c < 3; c++) if (c !== spillChannel) other = Math.max(other, rgba[i + c]!);
      const spill = Math.max(0, rgba[i + spillChannel]! - other);
      rgba[i + spillChannel] = Math.max(0, rgba[i + spillChannel]! - pyRound(spill * (1 - alpha) ** .60 * .78));
    }
  }
  return { width: source.width, height: source.height, rgba };
}

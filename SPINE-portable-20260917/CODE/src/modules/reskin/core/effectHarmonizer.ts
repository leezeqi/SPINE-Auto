// Perceptual OKLab / OKLCh color conversion, dominant character accent palette extraction,
// and local effect / occluded-backup / companion texture color harmonization.
// Shifts chromatic hue `h` and adapts chroma `C` toward the target character palette while
// keeping alpha byte-identical, preserving neutral white/gray/black outlines (`C < epsilon`),
// and protecting incandescent high-lightness glow cores (`L -> 1`) from artificial saturation.
// Pure CPU module: zero DOM/WebGL imports and zero bare npm specifiers.

import type { RgbaImage } from './contracts.ts';
import { channelDistance, cloneImage, createImage, parseHexColor, premultiplyChannel } from './image.ts';

export interface LinearRgbColor {
  r: number;
  g: number;
  b: number;
}

export interface OklabColor {
  L: number;
  a: number;
  b: number;
}

export interface OklchColor {
  /** Perceptual lightness in [0, 1] (0 = black, 1 = diffuse white). */
  L: number;
  /** Perceptual chroma >= 0 (~0..0.37 in sRGB). */
  C: number;
  /** Perceptual hue angle in degrees [0, 360). */
  h: number;
}

export interface OklchPalette {
  primary: OklchColor;
  accent: OklchColor;
  meanLightness: number;
  neutralRatio: number;
  chromaticPixelCount: number;
  totalOpaquePixelCount: number;
  /** 36 hue bins (each 10 degrees, 0..350) of chroma-weighted histogram energy. */
  hueHistogram: number[];
}

export type TargetOklchPaletteInput =
  | (Pick<OklchPalette, 'primary'> & { accent?: OklchColor })
  | OklchColor
  | string;

export interface ExtractOklchPaletteOptions {
  /** Minimum pixel alpha (0..255) counted as foreground (default 64). */
  minAlpha?: number;
  /** Minimum OKLCh chroma treated as chromatic rather than neutral white/gray/black (default 0.032). */
  neutralChromaEpsilon?: number;
  /** Automatically detect and skip uniform outer-rim studio backdrops (default true). */
  ignoreBorderStudioBackdrop?: boolean;
  /** Lightly down-weight pale low-chroma skin tones when richer costume/theme colors exist (default true). */
  dampenPaleSkinTones?: boolean;
}

export interface HarmonizeTextureOklabOptions {
  /** Input & output alpha representation: 'straight' (default RgbaImage) or 'premultiplied' (PMA atlas slice). */
  alphaMode?: 'straight' | 'premultiplied';
  /** Hue rotation blend strength toward target palette in [0, 1] (default 1.0). */
  hueStrength?: number;
  /** Chroma adaptation strength toward target palette chroma ratio in [0, 1] (default 0.65). */
  chromaAdaptation?: number;
  /** Share of local hue spread around source dominant hue retained for natural multi-tone fire/magic depth (default 0.30). */
  hueVariationRetention?: number;
  /** Pixels with OKLCh chroma C <= neutralChromaEpsilon stay 100% neutral untouched (default 0.028). */
  neutralChromaEpsilon?: number;
  /** Upper end of smooth Hermite chroma ramp above neutralChromaEpsilon (default 0.055). */
  neutralChromaRampEnd?: number;
  /** Lightness L above which bright incandescent glow cores resist chroma boosting (default 0.86). */
  glowCoreLightnessStart?: number;
  /** Lightness L at which incandescent white glow cores taper chroma down to near-zero (default 0.965). */
  glowCoreLightnessFull?: number;
  /** Optional explicit source dominant hue in degrees [0, 360); auto-estimated from `sourceImage` when omitted. */
  sourceDominantHue?: number;
}

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const HUE_BIN_COUNT = 36;
const HUE_BIN_DEG = 360 / HUE_BIN_COUNT;

const SRGB_BYTE_TO_LINEAR = new Float64Array(256);
for (let byte = 0; byte < 256; byte += 1) {
  const c = byte / 255;
  SRGB_BYTE_TO_LINEAR[byte] = c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export function wrapHueDeg(deg: number): number {
  const mod = deg % 360;
  return mod < 0 ? mod + 360 : mod;
}

/** Signed shortest angular delta `toDeg - fromDeg` in `[-180, 180]`. */
export function circularHueDeltaDeg(fromDeg: number, toDeg: number): number {
  const diff = ((toDeg - fromDeg) % 360 + 540) % 360 - 180;
  return diff === -180 ? 180 : diff;
}

/** Unsigned shortest angular distance between two hues in `[0, 180]`. */
export function circularHueDistanceDeg(aDeg: number, bDeg: number): number {
  return Math.abs(circularHueDeltaDeg(aDeg, bDeg));
}

export function srgb01ToLinear(c: number): number {
  if (c <= 0) return 0;
  if (c >= 1) return 1;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

export function srgbByteToLinear(byte: number): number {
  return SRGB_BYTE_TO_LINEAR[clamp(Math.round(byte), 0, 255)];
}

export function linearToSrgb01(lin: number): number {
  if (lin <= 0) return 0;
  if (lin >= 1) return 1;
  return lin <= 0.0031308 ? 12.92 * lin : 1.055 * lin ** (1 / 2.4) - 0.055;
}

export function linearToSrgbByte(lin: number): number {
  return clamp(Math.round(linearToSrgb01(lin) * 255), 0, 255);
}

export function srgbToLinearRgb(rByte: number, gByte: number, bByte: number): LinearRgbColor {
  return {
    r: srgbByteToLinear(rByte),
    g: srgbByteToLinear(gByte),
    b: srgbByteToLinear(bByte),
  };
}

export function linearRgbToSrgb(rgb: LinearRgbColor): [number, number, number] {
  return [
    linearToSrgbByte(rgb.r),
    linearToSrgbByte(rgb.g),
    linearToSrgbByte(rgb.b),
  ];
}

/** Exact Björn Ottosson forward transform from linear sRGB `(0..1)` to perceptual OKLab. */
export function linearRgbToOklab(r: number, g: number, b: number): OklabColor {
  const l = 0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b;
  const m = 0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b;
  const s = 0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b;

  const lCbrt = Math.cbrt(l);
  const mCbrt = Math.cbrt(m);
  const sCbrt = Math.cbrt(s);

  return {
    L: 0.2104542553 * lCbrt + 0.7936177850 * mCbrt - 0.0040720468 * sCbrt,
    a: 1.9779984951 * lCbrt - 2.4285922050 * mCbrt + 0.4505937099 * sCbrt,
    b: 0.0259040371 * lCbrt + 0.7827717662 * mCbrt - 0.8086757660 * sCbrt,
  };
}

/** Exact Björn Ottosson inverse transform from perceptual OKLab to linear sRGB. */
export function oklabToLinearRgb(L: number, a: number, b: number): LinearRgbColor {
  const lCbrt = L + 0.3963377774 * a + 0.2158037573 * b;
  const mCbrt = L - 0.1055613458 * a - 0.0638541728 * b;
  const sCbrt = L - 0.0894841775 * a - 1.2914855480 * b;

  const l = lCbrt * lCbrt * lCbrt;
  const m = mCbrt * mCbrt * mCbrt;
  const s = sCbrt * sCbrt * sCbrt;

  return {
    r: +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    g: -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    b: -0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s,
  };
}

export function oklabToOklch(lab: OklabColor): OklchColor {
  const C = Math.hypot(lab.a, lab.b);
  const h = C < 1e-7 ? 0 : wrapHueDeg(Math.atan2(lab.b, lab.a) * RAD_TO_DEG);
  return { L: lab.L, C, h };
}

export function oklchToOklab(lch: OklchColor): OklabColor {
  const rad = lch.h * DEG_TO_RAD;
  return {
    L: lch.L,
    a: lch.C * Math.cos(rad),
    b: lch.C * Math.sin(rad),
  };
}

export function srgbToOklab(rByte: number, gByte: number, bByte: number): OklabColor {
  return linearRgbToOklab(
    srgbByteToLinear(rByte),
    srgbByteToLinear(gByte),
    srgbByteToLinear(bByte),
  );
}

export function srgbToOklch(rByte: number, gByte: number, bByte: number): OklchColor {
  return oklabToOklch(srgbToOklab(rByte, gByte, bByte));
}

function isLinearRgbInGamut(rgb: LinearRgbColor, eps = 1e-5): boolean {
  return (
    rgb.r >= -eps && rgb.r <= 1 + eps
    && rgb.g >= -eps && rgb.g <= 1 + eps
    && rgb.b >= -eps && rgb.b <= 1 + eps
  );
}

/**
 * Projects an OKLCh color cleanly onto the sRGB gamut at fixed perceptual lightness `L` and hue `h`
 * by reducing only chroma `C` when out of gamut (eliminating per-channel RGB clipping hue skew).
 */
export function clampOklchToSrgbGamut(lch: OklchColor): OklchColor {
  const L = clamp(lch.L, 0, 1);
  const h = wrapHueDeg(lch.h);
  if (L <= 1e-6) return { L: 0, C: 0, h };
  if (L >= 1 - 1e-6) return { L: 1, C: 0, h };
  const C = Math.max(0, lch.C);
  if (C <= 1e-7) return { L, C: 0, h };

  const cosH = Math.cos(h * DEG_TO_RAD);
  const sinH = Math.sin(h * DEG_TO_RAD);
  const direct = oklabToLinearRgb(L, C * cosH, C * sinH);
  if (isLinearRgbInGamut(direct)) {
    return { L, C, h };
  }

  let low = 0;
  let high = C;
  for (let step = 0; step < 12; step += 1) {
    const mid = (low + high) * 0.5;
    const candidate = oklabToLinearRgb(L, mid * cosH, mid * sinH);
    if (isLinearRgbInGamut(candidate, 0)) low = mid;
    else high = mid;
  }
  return { L, C: low, h };
}

export function oklabToSrgb(lab: OklabColor): [number, number, number] {
  const lch = oklabToOklch(lab);
  return oklchToSrgb(lch);
}

export function oklchToSrgb(lch: OklchColor): [number, number, number] {
  const clamped = clampOklchToSrgbGamut(lch);
  const lab = oklchToOklab(clamped);
  return linearRgbToSrgb(oklabToLinearRgb(lab.L, lab.a, lab.b));
}

function detectUniformStudioBorder(image: RgbaImage): [number, number, number] | null {
  const { width, height, rgba } = image;
  if (width < 48 || height < 48) return null;
  const rs: number[] = [];
  const gs: number[] = [];
  const bs: number[] = [];
  let total = 0;
  const stepX = Math.max(1, Math.floor(width / 20));
  const stepY = Math.max(1, Math.floor(height / 20));
  const push = (x: number, y: number) => {
    total += 1;
    const idx = (y * width + x) * 4;
    if (rgba[idx + 3] < 200) return;
    rs.push(rgba[idx]);
    gs.push(rgba[idx + 1]);
    bs.push(rgba[idx + 2]);
  };
  for (let x = 0; x < width; x += stepX) {
    push(x, 0);
    push(x, height - 1);
  }
  for (let y = 1; y < height - 1; y += stepY) {
    push(0, y);
    push(width - 1, y);
  }
  if (!total || rs.length < total * 0.75) return null;
  const sR = rs.slice().sort((a, b) => a - b);
  const sG = gs.slice().sort((a, b) => a - b);
  const sB = bs.slice().sort((a, b) => a - b);
  const mid = sR.length >> 1;
  const median: [number, number, number] = [sR[mid], sG[mid], sB[mid]];
  let closeCount = 0;
  for (let i = 0; i < rs.length; i += 1) {
    const dist = Math.max(
      Math.abs(rs[i] - median[0]),
      Math.abs(gs[i] - median[1]),
      Math.abs(bs[i] - median[2]),
    );
    if (dist <= 24) closeCount += 1;
  }
  return closeCount >= total * 0.75 ? median : null;
}

function isPaleSkinLike(lch: OklchColor): boolean {
  return lch.L >= 0.74 && lch.L <= 0.94 && lch.C >= 0.032 && lch.C <= 0.082 && lch.h >= 38 && lch.h <= 74;
}

interface ChromaticSample {
  L: number;
  C: number;
  h: number;
  weight: number;
  skinLike: boolean;
}

/**
 * Extracts the dominant perceptual OKLCh primary and secondary/accent colors from one or more
 * character reference images (design sheet, pose master, or cropped part textures).
 */
export function extractDominantOklchPalette(
  referenceImage: RgbaImage | readonly RgbaImage[],
  options: ExtractOklchPaletteOptions = {},
): OklchPalette {
  const images = Array.isArray(referenceImage) ? referenceImage : [referenceImage as RgbaImage];
  const minAlpha = options.minAlpha ?? 64;
  const neutralEps = options.neutralChromaEpsilon ?? 0.032;
  const ignoreBackdrop = options.ignoreBorderStudioBackdrop !== false;
  const dampenSkin = options.dampenPaleSkinTones !== false;

  const samples: ChromaticSample[] = [];
  let totalOpaque = 0;
  let lightnessSum = 0;
  let nonSkinEnergy = 0;

  for (const img of images) {
    const backdrop = ignoreBackdrop ? detectUniformStudioBorder(img) : null;
    const totalPixels = img.width * img.height;
    const stride = Math.max(1, Math.floor(totalPixels / 24000));
    for (let p = 0; p < totalPixels; p += stride) {
      const idx = p * 4;
      const alpha = img.rgba[idx + 3];
      if (alpha < minAlpha) continue;
      if (backdrop && channelDistance(img.rgba, idx, backdrop) <= 32) continue;

      totalOpaque += 1;
      const lch = srgbToOklch(img.rgba[idx], img.rgba[idx + 1], img.rgba[idx + 2]);
      lightnessSum += lch.L;
      if (lch.C < neutralEps) continue;

      const skinLike = dampenSkin && isPaleSkinLike(lch);
      const baseWeight = (alpha / 255) * lch.C ** 1.6;
      if (!skinLike) nonSkinEnergy += baseWeight;
      samples.push({ L: lch.L, C: lch.C, h: lch.h, weight: baseWeight, skinLike });
    }
  }

  const meanLightness = totalOpaque > 0 ? lightnessSum / totalOpaque : 0.7;
  const neutralRatio = totalOpaque > 0 ? clamp((totalOpaque - samples.length) / totalOpaque, 0, 1) : 1;
  const rawBins = new Array<number>(HUE_BIN_COUNT).fill(0);

  if (!samples.length) {
    const fallback: OklchColor = { L: meanLightness, C: 0, h: 0 };
    return {
      primary: fallback,
      accent: fallback,
      meanLightness,
      neutralRatio: 1,
      chromaticPixelCount: 0,
      totalOpaquePixelCount: totalOpaque,
      hueHistogram: rawBins,
    };
  }

  const applySkinDamp = dampenSkin && nonSkinEnergy > 0;
  for (const sample of samples) {
    const effectiveWeight = applySkinDamp && sample.skinLike ? sample.weight * 0.28 : sample.weight;
    sample.weight = effectiveWeight;
    const bin = Math.floor(wrapHueDeg(sample.h) / HUE_BIN_DEG) % HUE_BIN_COUNT;
    rawBins[bin] += effectiveWeight;
  }

  const smoothed = new Array<number>(HUE_BIN_COUNT).fill(0);
  const kernel = [0.22, 0.55, 1.0, 0.55, 0.22];
  for (let i = 0; i < HUE_BIN_COUNT; i += 1) {
    let acc = 0;
    for (let k = -2; k <= 2; k += 1) {
      acc += rawBins[(i + k + HUE_BIN_COUNT) % HUE_BIN_COUNT] * kernel[k + 2];
    }
    smoothed[i] = acc;
  }

  let primaryBin = 0;
  for (let i = 1; i < HUE_BIN_COUNT; i += 1) {
    if (smoothed[i] > smoothed[primaryBin]) primaryBin = i;
  }

  let accentBin = -1;
  for (let i = 0; i < HUE_BIN_COUNT; i += 1) {
    const binGap = Math.min(Math.abs(i - primaryBin), HUE_BIN_COUNT - Math.abs(i - primaryBin));
    if (binGap < 4) continue;
    if (accentBin < 0 || smoothed[i] > smoothed[accentBin]) accentBin = i;
  }
  if (accentBin < 0 || smoothed[accentBin] < smoothed[primaryBin] * 0.12) {
    accentBin = primaryBin;
  }

  const summarizeCluster = (centerBin: number): OklchColor => {
    const centerHue = (centerBin + 0.5) * HUE_BIN_DEG;
    let wSum = 0;
    let cosSum = 0;
    let sinSum = 0;
    let lSum = 0;
    let cSum = 0;
    const cValues: number[] = [];
    for (const s of samples) {
      if (circularHueDistanceDeg(s.h, centerHue) > 28) continue;
      wSum += s.weight;
      const rad = s.h * DEG_TO_RAD;
      cosSum += s.weight * Math.cos(rad);
      sinSum += s.weight * Math.sin(rad);
      lSum += s.weight * s.L;
      cSum += s.weight * s.C;
      cValues.push(s.C);
    }
    if (wSum <= 1e-12) {
      return { L: meanLightness, C: 0.12, h: wrapHueDeg(centerHue) };
    }
    cValues.sort((a, b) => a - b);
    const p75C = cValues[Math.min(cValues.length - 1, Math.floor(cValues.length * 0.75))];
    const meanC = cSum / wSum;
    return {
      L: clamp(lSum / wSum, 0.15, 0.92),
      C: clamp(0.55 * meanC + 0.45 * p75C, 0, 0.35),
      h: wrapHueDeg(Math.atan2(sinSum, cosSum) * RAD_TO_DEG),
    };
  };

  const primary = summarizeCluster(primaryBin);
  const accent = accentBin === primaryBin ? { ...primary } : summarizeCluster(accentBin);

  return {
    primary,
    accent,
    meanLightness,
    neutralRatio,
    chromaticPixelCount: samples.length,
    totalOpaquePixelCount: totalOpaque,
    hueHistogram: rawBins,
  };
}

function normalizeTargetPalette(input: TargetOklchPaletteInput): { primary: OklchColor; accent: OklchColor } {
  if (typeof input === 'string') {
    const [r, g, b] = parseHexColor(input);
    const lch = srgbToOklch(r, g, b);
    return { primary: lch, accent: lch };
  }
  if ('primary' in input) {
    return {
      primary: input.primary,
      accent: input.accent ?? input.primary,
    };
  }
  return { primary: input, accent: input };
}

function estimateSourceStats(
  image: RgbaImage,
  alphaMode: 'straight' | 'premultiplied',
  neutralEps: number,
  glowStartL: number,
): { dominantHue: number; meanChroma: number; hasChromatic: boolean } {
  const { width, height, rgba } = image;
  const total = width * height;
  const stride = Math.max(1, Math.floor(total / 12000));
  let cosSum = 0;
  let sinSum = 0;
  let cWeightedSum = 0;
  let wSum = 0;

  for (let p = 0; p < total; p += stride) {
    const idx = p * 4;
    const alpha = rgba[idx + 3];
    if (alpha < 24) continue;
    let r = rgba[idx];
    let g = rgba[idx + 1];
    let b = rgba[idx + 2];
    if (alphaMode === 'premultiplied' && alpha < 255) {
      r = Math.min(255, Math.round((r * 255) / alpha));
      g = Math.min(255, Math.round((g * 255) / alpha));
      b = Math.min(255, Math.round((b * 255) / alpha));
    }
    const lch = srgbToOklch(r, g, b);
    if (lch.C <= neutralEps || lch.L >= glowStartL + 0.08) continue;
    const w = (alpha / 255) * lch.C ** 1.4;
    const rad = lch.h * DEG_TO_RAD;
    cosSum += w * Math.cos(rad);
    sinSum += w * Math.sin(rad);
    cWeightedSum += w * lch.C;
    wSum += w;
  }

  if (wSum <= 1e-10) {
    return { dominantHue: 0, meanChroma: 0.12, hasChromatic: false };
  }
  return {
    dominantHue: wrapHueDeg(Math.atan2(sinSum, cosSum) * RAD_TO_DEG),
    meanChroma: cWeightedSum / wSum,
    hasChromatic: true,
  };
}

/**
 * Harmonizes `sourceImage` (effect sequence frame, occluded backup slice, or `'harmonize'`-policy companion)
 * toward `targetPalette` in perceptual OKLab / OKLCh space:
 * - Preserves every pixel's alpha byte-for-byte (`out.rgba[i + 3] === sourceImage.rgba[i + 3]`).
 * - Leaves neutral white / gray / black pixels (`C <= neutralChromaEpsilon`) untouched.
 * - Preserves perceptual lightness `L` and keeps incandescent white glow cores (`L -> 1`) unsaturated.
 * - Supports both `'straight'` (`RgbaImage` default) and `'premultiplied'` (`alphaMode: 'premultiplied'`).
 */
export function harmonizeTextureOklab(
  sourceImage: RgbaImage,
  targetPalette: TargetOklchPaletteInput,
  options: HarmonizeTextureOklabOptions = {},
): RgbaImage {
  const alphaMode = options.alphaMode ?? 'straight';
  const hueStrength = clamp(options.hueStrength ?? 1.0, 0, 1);
  const chromaAdaptation = clamp(options.chromaAdaptation ?? 0.65, 0, 1);
  const hueVariationRetention = clamp(options.hueVariationRetention ?? 0.30, 0, 1);
  const neutralEps = Math.max(0, options.neutralChromaEpsilon ?? 0.028);
  const neutralRampEnd = Math.max(neutralEps + 1e-4, options.neutralChromaRampEnd ?? Math.max(0.055, neutralEps * 1.9));
  const glowStartL = clamp(options.glowCoreLightnessStart ?? 0.86, 0.5, 0.99);
  const glowFullL = clamp(options.glowCoreLightnessFull ?? 0.965, glowStartL + 0.01, 1.0);

  const palette = normalizeTargetPalette(targetPalette);
  const stats = estimateSourceStats(sourceImage, alphaMode, neutralEps, glowStartL);
  if (!stats.hasChromatic && options.sourceDominantHue === undefined) {
    return cloneImage(sourceImage);
  }
  const srcDomHue = options.sourceDominantHue !== undefined
    ? wrapHueDeg(options.sourceDominantHue)
    : stats.dominantHue;
  const hasDistinctAccent = circularHueDistanceDeg(palette.primary.h, palette.accent.h) >= 25;

  const baseChromaRatio = stats.meanChroma > 1e-4 && palette.primary.C > 1e-4
    ? clamp(palette.primary.C / stats.meanChroma, 0.50, 1.45)
    : palette.primary.C <= 1e-4
      ? 0.15
      : 1.0;
  const chromaScale = 1 + chromaAdaptation * (baseChromaRatio - 1);

  const out = createImage(sourceImage.width, sourceImage.height);
  const srcData = sourceImage.rgba;
  const dstData = out.rgba;

  for (let idx = 0; idx < srcData.length; idx += 4) {
    const alpha = srcData[idx + 3];
    dstData[idx + 3] = alpha;
    if (alpha === 0) {
      dstData[idx] = srcData[idx];
      dstData[idx + 1] = srcData[idx + 1];
      dstData[idx + 2] = srcData[idx + 2];
      continue;
    }

    let sr = srcData[idx];
    let sg = srcData[idx + 1];
    let sb = srcData[idx + 2];
    if (alphaMode === 'premultiplied' && alpha < 255) {
      sr = Math.min(255, Math.round((sr * 255) / alpha));
      sg = Math.min(255, Math.round((sg * 255) / alpha));
      sb = Math.min(255, Math.round((sb * 255) / alpha));
    }

    const srcLch = srgbToOklch(sr, sg, sb);
    if (srcLch.C <= neutralEps) {
      dstData[idx] = srcData[idx];
      dstData[idx + 1] = srcData[idx + 1];
      dstData[idx + 2] = srcData[idx + 2];
      continue;
    }

    const chromaticWeight = smoothstep(neutralEps, neutralRampEnd, srcLch.C);
    const localSpread = circularHueDeltaDeg(srcDomHue, srcLch.h);
    const useAccent = hasDistinctAccent && Math.abs(localSpread) > 75;
    const anchorTarget = useAccent ? palette.accent : palette.primary;

    const desiredHue = wrapHueDeg(anchorTarget.h + localSpread * hueVariationRetention);
    const shiftDelta = circularHueDeltaDeg(srcLch.h, desiredHue);
    const outHue = wrapHueDeg(srcLch.h + shiftDelta * hueStrength * chromaticWeight);

    let targetC = srcLch.C * (1 + chromaticWeight * (chromaScale - 1));
    if (srcLch.L > glowStartL) {
      const glowT = smoothstep(glowStartL, glowFullL, srcLch.L);
      // Never artificially saturate incandescent bright cores; smoothly taper residual tint toward hot white.
      targetC = Math.min(srcLch.C, targetC) * (1 - 0.82 * glowT);
    }

    const [nr, ng, nb] = oklchToSrgb({
      L: srcLch.L,
      C: Math.max(0, targetC),
      h: outHue,
    });

    if (alphaMode === 'premultiplied') {
      dstData[idx] = premultiplyChannel(nr, alpha);
      dstData[idx + 1] = premultiplyChannel(ng, alpha);
      dstData[idx + 2] = premultiplyChannel(nb, alpha);
    } else {
      dstData[idx] = nr;
      dstData[idx + 1] = ng;
      dstData[idx + 2] = nb;
    }
  }

  return out;
}

/** Convenience wrapper for premultiplied-alpha (`PMA`) atlas pages or packed regions. */
export function harmonizePmaTextureOklab(
  sourcePmaImage: RgbaImage,
  targetPalette: TargetOklchPaletteInput,
  options: Omit<HarmonizeTextureOklabOptions, 'alphaMode'> = {},
): RgbaImage {
  return harmonizeTextureOklab(sourcePmaImage, targetPalette, {
    ...options,
    alphaMode: 'premultiplied',
  });
}

/** Batch-harmonizes a named subset of straight-alpha or PMA textures, returning a new Map of updated images. */
export function harmonizeTextureMapOklab(
  textures: ReadonlyMap<string, RgbaImage>,
  regionNames: Iterable<string>,
  targetPalette: TargetOklchPaletteInput,
  options: HarmonizeTextureOklabOptions = {},
): Map<string, RgbaImage> {
  const out = new Map<string, RgbaImage>();
  for (const name of regionNames) {
    const src = textures.get(name);
    if (!src) continue;
    out.set(name, harmonizeTextureOklab(src, targetPalette, options));
  }
  return out;
}

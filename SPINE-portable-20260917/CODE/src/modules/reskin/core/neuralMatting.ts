// Neutral Studio-Gray background selection + Hybrid ONNX ISNet-1024 neural probability refinement
// + Linear sRGB known-background foreground color unmixing.
// Pure module: zero DOM dependencies and zero bare npm specifiers (runs in Browser, Worker, and Node 24).

import type { RgbaImage } from './contracts.ts';
import { channelDistance, createImage, parseHexColor } from './image.ts';
import { borderBackground, dropSpecks } from './keying.ts';

/** Default neutral mid-gray studio canvas: zero chromatic bounce-light spill, optimal contrast vs both black ink & white highlights. */
export const STUDIO_MID_GRAY_HEX = '#808080';
/** Neutral light-gray studio canvas automatically selected when character reference has dominant mid-gray steel/fur. */
export const STUDIO_LIGHT_GRAY_HEX = '#d4d6da';
export const ISNET_INPUT_SIZE = 1024;

export type RgbTuple = [number, number, number];

export type NeuralMatteOptions = {
  /** Expected canvas background hex (e.g. `#808080`) or RGB; refined with actual border median. */
  expectedBackgroundHex?: string;
  expectedBackgroundRgb?: RgbTuple;
  /** Drop disconnected stray blobs touching the cell rim (for multi-part sheet cell extraction). */
  dropRimBlobs?: boolean;
  /** Minimum blob share relative to main component (default 0.008; set 0 for multi-part full sheets). */
  minSpeckShare?: number;
  /** Rescue fine 1-2px wispy hair strands / brush tips within `hairRescueRadiusPx` of neural foreground (default 6). */
  hairRescueRadiusPx?: number;
};

export type NeuralMatteDiagnostics = {
  backgroundRgb: RgbTuple;
  borderNoise: number;
  isNeutralStudio: boolean;
  opaquePixels: number;
  translucentPixels: number;
  unmixedEdgePixels: number;
};

export type NeuralMatteResult = {
  image: RgbaImage;
  probability: Float32Array;
  diagnostics: NeuralMatteDiagnostics;
};

/** True when a hex color or RGB triple is a low-saturation neutral studio gray (`#808080`, `#d4d6da`, etc.). */
export function isNeutralStudioBackground(bg: string | RgbTuple): boolean {
  const [r, g, b] = typeof bg === 'string' ? parseHexColor(bg) : bg;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  return max - min <= 22 && luma >= 75 && luma <= 238;
}

/**
 * Selects an achromatic studio gray background (`#808080` default, or `#d4d6da` when the subject has
 * >28% mid-gray pixels around luma 96..164) so diffusion models never emit fluorescent green/magenta bounce spill.
 */
export function pickStudioGrayBackground(parts: readonly RgbaImage[]): string {
  let opaqueTotal = 0;
  let midGrayCount = 0;
  for (const part of parts) {
    const { rgba } = part;
    for (let i = 0; i < rgba.length; i += 4) {
      if (rgba[i + 3] < 128) continue;
      opaqueTotal += 1;
      const r = rgba[i], g = rgba[i + 1], b = rgba[i + 2];
      const max = Math.max(r, g, b), min = Math.min(r, g, b);
      const luma = (r * 54 + g * 183 + b * 19) >> 8;
      if (max - min <= 20 && luma >= 96 && luma <= 164) {
        midGrayCount += 1;
      }
    }
  }
  if (opaqueTotal > 0 && midGrayCount / opaqueTotal > 0.28) {
    return STUDIO_LIGHT_GRAY_HEX;
  }
  return STUDIO_MID_GRAY_HEX;
}

export function srgbToLinear(byte: number): number {
  const c = Math.max(0, Math.min(255, byte)) / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgb(linear: number): number {
  const c = Math.max(0, Math.min(1, linear));
  const encoded = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
  return Math.max(0, Math.min(255, Math.round(encoded * 255)));
}

// Precomputed 256-entry sRGB -> linear LUT for sub-millisecond 2K image unmixing.
const SRGB_TO_LINEAR_LUT = (() => {
  const lut = new Float32Array(256);
  for (let i = 0; i < 256; i += 1) lut[i] = srgbToLinear(i);
  return lut;
})();

/**
 * Prepares the exact `[1, 3, 1024, 1024]` float32 NCHW input tensor expected by `isnet-general-quant8.onnx`:
 * RGB bilinear resize (`(x + 0.5) * width / size - 0.5`), normalized `(byte - 128) / 256`, ignoring source alpha.
 */
export function prepareIsnetInputTensor(image: RgbaImage, size = ISNET_INPUT_SIZE): Float32Array {
  const { width, height, rgba } = image;
  const plane = size * size;
  const tensor = new Float32Array(3 * plane);

  const x0s = new Int32Array(size);
  const x1s = new Int32Array(size);
  const fxs = new Float32Array(size);
  for (let ox = 0; ox < size; ox += 1) {
    const sx = Math.max(0, Math.min(width - 1, ((ox + 0.5) * width) / size - 0.5));
    const x0 = Math.floor(sx);
    x0s[ox] = x0;
    x1s[ox] = Math.min(width - 1, x0 + 1);
    fxs[ox] = sx - x0;
  }

  for (let oy = 0; oy < size; oy += 1) {
    const sy = Math.max(0, Math.min(height - 1, ((oy + 0.5) * height) / size - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(height - 1, y0 + 1);
    const fy = sy - y0;
    const wy0 = 1 - fy;
    const row0 = y0 * width;
    const row1 = y1 * width;
    const outRow = oy * size;

    for (let ox = 0; ox < size; ox += 1) {
      const fx = fxs[ox];
      const wx0 = 1 - fx;
      const i00 = (row0 + x0s[ox]) * 4;
      const i10 = (row0 + x1s[ox]) * 4;
      const i01 = (row1 + x0s[ox]) * 4;
      const i11 = (row1 + x1s[ox]) * 4;

      const r = (rgba[i00] * wx0 + rgba[i10] * fx) * wy0 + (rgba[i01] * wx0 + rgba[i11] * fx) * fy;
      const g = (rgba[i00 + 1] * wx0 + rgba[i10 + 1] * fx) * wy0 + (rgba[i01 + 1] * wx0 + rgba[i11 + 1] * fx) * fy;
      const b = (rgba[i00 + 2] * wx0 + rgba[i10 + 2] * fx) * wy0 + (rgba[i01 + 2] * wx0 + rgba[i11 + 2] * fx) * fy;

      const dst = outRow + ox;
      tensor[dst] = (r - 128.0) / 256.0;
      tensor[plane + dst] = (g - 128.0) / 256.0;
      tensor[2 * plane + dst] = (b - 128.0) / 256.0;
    }
  }
  return tensor;
}

/** Bilinearly upsamples `[probH, probW]` retention probabilities to `[targetH, targetW]` and clamps to `[0, 1]`. */
export function upsampleProbabilityMap(
  prob: Float32Array,
  probW: number,
  probH: number,
  targetW: number,
  targetH: number,
): Float32Array {
  const out = new Float32Array(targetW * targetH);
  const x0s = new Int32Array(targetW);
  const x1s = new Int32Array(targetW);
  const fxs = new Float32Array(targetW);
  for (let ox = 0; ox < targetW; ox += 1) {
    const sx = Math.max(0, Math.min(probW - 1, ((ox + 0.5) * probW) / targetW - 0.5));
    const x0 = Math.floor(sx);
    x0s[ox] = x0;
    x1s[ox] = Math.min(probW - 1, x0 + 1);
    fxs[ox] = sx - x0;
  }

  for (let oy = 0; oy < targetH; oy += 1) {
    const sy = Math.max(0, Math.min(probH - 1, ((oy + 0.5) * probH) / targetH - 0.5));
    const y0 = Math.floor(sy);
    const y1 = Math.min(probH - 1, y0 + 1);
    const fy = sy - y0;
    const wy0 = 1 - fy;
    const row0 = y0 * probW;
    const row1 = y1 * probW;
    const outRow = oy * targetW;

    for (let ox = 0; ox < targetW; ox += 1) {
      const fx = fxs[ox];
      const wx0 = 1 - fx;
      const top = prob[row0 + x0s[ox]] * wx0 + prob[row0 + x1s[ox]] * fx;
      const bot = prob[row1 + x0s[ox]] * wx0 + prob[row1 + x1s[ox]] * fx;
      const v = top * wy0 + bot * fy;
      out[outRow + ox] = v <= 0 ? 0 : v >= 1 ? 1 : v;
    }
  }
  return out;
}

/** Estimates studio background RGB + 90th-percentile border noise floor. */
export function estimateStudioBackground(
  image: RgbaImage,
  hint?: RgbTuple,
): { backgroundRgb: RgbTuple; borderNoise: number } {
  const borderMedian = borderBackground(image);
  // Use border median unless hint is provided and border is heavily occluded (border deviates > 48 from hint).
  const bg: RgbTuple = hint && channelDistance(new Uint8Array([...borderMedian, 255]), 0, hint) > 48
    ? hint
    : borderMedian;

  const diffs: number[] = [];
  const { width, height, rgba } = image;
  const sample = (x: number, y: number) => {
    const at = (y * width + x) * 4;
    if (rgba[at + 3] < 128) return;
    const d = channelDistance(rgba, at, bg);
    if (d <= 36) diffs.push(d);
  };
  for (let x = 0; x < width; x += 2) {
    sample(x, 0);
    sample(x, height - 1);
  }
  for (let y = 0; y < height; y += 2) {
    sample(0, y);
    sample(width - 1, y);
  }
  diffs.sort((a, b) => a - b);
  const p90 = diffs.length ? diffs[Math.min(diffs.length - 1, Math.floor(diffs.length * 0.9))] : 4;
  return { backgroundRgb: bg, borderNoise: Math.max(3, Math.min(16, p90)) };
}

/**
 * Physical lower bound on alpha `α_min ∈ [0, 1]` given composite `C_lin` over known background `B_lin`:
 * Since true foreground `F_c ∈ [0, 1]`, `C_c = α·F_c + (1 - α)·B_c` implies `α >= (C_c - B_c)/(1 - B_c)` when `C_c > B_c`
 * and `α >= (B_c - C_c)/B_c` when `C_c < B_c`.
 */
function physicalColorLineAlphaLowerBound(
  cLinR: number,
  cLinG: number,
  cLinB: number,
  bLinR: number,
  bLinG: number,
  bLinB: number,
): number {
  const boundChannel = (c: number, b: number): number => {
    if (c > b) return (c - b) / Math.max(0.06, 1 - b);
    if (c < b) return (b - c) / Math.max(0.06, b);
    return 0;
  };
  return Math.min(
    1,
    Math.max(
      boundChannel(cLinR, bLinR),
      boundChannel(cLinG, bLinG),
      boundChannel(cLinB, bLinB),
    ),
  );
}

/**
 * Dilates binary seed mask by `radius` pixels (Chebyshev / separable box dilation) to define the narrow
 * boundary neighborhood where fine 1-2px wispy hair strands and translucent veils are rescued at full resolution.
 */
function dilateMask(seed: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (radius <= 0) return seed;
  const horiz = new Uint8Array(width * height);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    let last = -99999;
    for (let x = 0; x < width; x += 1) {
      if (seed[row + x]) last = x;
      if (x - last <= radius) horiz[row + x] = 1;
    }
    last = 99999;
    for (let x = width - 1; x >= 0; x -= 1) {
      if (seed[row + x]) last = x;
      if (last - x <= radius) horiz[row + x] = 1;
    }
  }
  const out = new Uint8Array(width * height);
  for (let x = 0; x < width; x += 1) {
    let last = -99999;
    for (let y = 0; y < height; y += 1) {
      if (horiz[y * width + x]) last = y;
      if (y - last <= radius) out[y * width + x] = 1;
    }
    last = 99999;
    for (let y = height - 1; y >= 0; y -= 1) {
      if (horiz[y * width + x]) last = y;
      if (last - y <= radius) out[y * width + x] = 1;
    }
  }
  return out;
}

/**
 * Erodes binary opaque core mask by `radius` pixels to identify interior pixels vs outer boundary band.
 */
function erodeMask(seed: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (radius <= 0) return seed;
  const inv = new Uint8Array(seed.length);
  for (let i = 0; i < seed.length; i += 1) inv[i] = seed[i] ? 0 : 1;
  const dilInv = dilateMask(inv, width, height, radius);
  const out = new Uint8Array(seed.length);
  for (let i = 0; i < seed.length; i += 1) out[i] = dilInv[i] ? 0 : 1;
  return out;
}

/**
 * Fuses full-resolution `[width, height]` neural retention probability `prob` with studio-background physics
 * and performs linear-sRGB foreground color unmixing `F = clamp((C - (1 - α)B) / α)`.
 */
export function reconstructNeuralMatteRgba(
  image: RgbaImage,
  prob: Float32Array,
  options: NeuralMatteOptions = {},
): NeuralMatteResult {
  const { width, height, rgba } = image;
  const total = width * height;
  if (prob.length !== total) {
    throw new Error(`NEURAL_MATTE_SIZE_MISMATCH: expected ${total}, got ${prob.length}`);
  }

  const hintRgb = options.expectedBackgroundRgb
    ?? (options.expectedBackgroundHex ? parseHexColor(options.expectedBackgroundHex) : undefined);
  const { backgroundRgb, borderNoise } = estimateStudioBackground(image, hintRgb);
  const isNeutralStudio = isNeutralStudioBackground(backgroundRgb);

  const bLinR = SRGB_TO_LINEAR_LUT[backgroundRgb[0]];
  const bLinG = SRGB_TO_LINEAR_LUT[backgroundRgb[1]];
  const bLinB = SRGB_TO_LINEAR_LUT[backgroundRgb[2]];

  const bgFlatTol = Math.max(10, borderNoise * 2 + 4);

  // 1. Identify flat background-colored pixels (`isFlatBg`) for exterior flood-fill & enclosed arm-waist gap opening.
  const isFlatBg = new Uint8Array(total);
  const colorAlphaMin = new Float32Array(total);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const idx = row + x;
      const at = idx * 4;
      if (rgba[at + 3] === 0) {
        isFlatBg[idx] = 1;
        continue;
      }
      const r = rgba[at], g = rgba[at + 1], b = rgba[at + 2];
      const dist = channelDistance(rgba, at, backgroundRgb);
      const rawMin = physicalColorLineAlphaLowerBound(
        SRGB_TO_LINEAR_LUT[r],
        SRGB_TO_LINEAR_LUT[g],
        SRGB_TO_LINEAR_LUT[b],
        bLinR,
        bLinG,
        bLinB,
      );
      const deadzone = (borderNoise + 2) / 255;
      colorAlphaMin[idx] = rawMin <= deadzone ? 0 : Math.min(1, (rawMin - deadzone) / (1 - deadzone));

      if (dist <= bgFlatTol) {
        // Require at least 2 of 4 neighbors to also sit near `backgroundRgb` so exterior flood-fill reaches
        // the exact 0-px object boundary while isolated gray texture specks inside foreground do not trigger flat-bg!
        let bgNeighbors = 0;
        if (x === 0 || channelDistance(rgba, at - 4, backgroundRgb) <= bgFlatTol + 6) bgNeighbors += 1;
        if (x + 1 === width || channelDistance(rgba, at + 4, backgroundRgb) <= bgFlatTol + 6) bgNeighbors += 1;
        if (y === 0 || channelDistance(rgba, at - width * 4, backgroundRgb) <= bgFlatTol + 6) bgNeighbors += 1;
        if (y + 1 === height || channelDistance(rgba, at + width * 4, backgroundRgb) <= bgFlatTol + 6) bgNeighbors += 1;
        if (bgNeighbors >= 2) isFlatBg[idx] = 1;
      }
    }
  }

  // 2. Flood-fill exterior studio background from border: stops at any color edge OR high-confidence neural core (`p >= 0.72`).
  const exteriorBg = new Uint8Array(total);
  const queue = new Int32Array(total);
  let qHead = 0;
  let qTail = 0;
  const trySeed = (idx: number) => {
    if (!exteriorBg[idx] && isFlatBg[idx] && prob[idx] < 0.72) {
      exteriorBg[idx] = 1;
      queue[qTail++] = idx;
    }
  };
  for (let x = 0; x < width; x += 1) {
    trySeed(x);
    trySeed((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    trySeed(y * width);
    trySeed(y * width + width - 1);
  }
  while (qHead < qTail) {
    const idx = queue[qHead++];
    const x = idx % width;
    const y = (idx - x) / width;
    if (x > 0) trySeed(idx - 1);
    if (x + 1 < width) trySeed(idx + 1);
    if (y > 0) trySeed(idx - width);
    if (y + 1 < height) trySeed(idx + width);
  }

  // 3. Open genuine enclosed studio-background gaps (e.g. gap between bent arm & waist: flat studio gray, area >= 24px, mean neural prob < 0.56).
  const visitedPocket = new Uint8Array(total);
  const pocketBuf: number[] = [];
  for (let start = 0; start < total; start += 1) {
    if (exteriorBg[start] || visitedPocket[start] || !isFlatBg[start] || prob[start] >= 0.62) continue;
    pocketBuf.length = 0;
    let pSum = 0;
    const stack = [start];
    visitedPocket[start] = 1;
    while (stack.length) {
      const cur = stack.pop()!;
      pocketBuf.push(cur);
      pSum += prob[cur];
      const cx = cur % width;
      const cy = (cur - cx) / width;
      const neighbors = [
        cx > 0 ? cur - 1 : -1,
        cx + 1 < width ? cur + 1 : -1,
        cy > 0 ? cur - width : -1,
        cy + 1 < height ? cur + width : -1,
      ];
      for (const nb of neighbors) {
        if (nb >= 0 && !exteriorBg[nb] && !visitedPocket[nb] && isFlatBg[nb] && prob[nb] < 0.62) {
          visitedPocket[nb] = 1;
          stack.push(nb);
        }
      }
    }
    if (pocketBuf.length >= 24 && pSum / pocketBuf.length < 0.52) {
      for (const idx of pocketBuf) exteriorBg[idx] = 1;
    }
  }

  // 4. Build neural foreground neighborhood (`hairRescueZone`), solid interior (`erodedSilhouette`), and outer translucent veil zones.
  const neuralSeed = new Uint8Array(total);
  const silhouetteMask = new Uint8Array(total);
  const solidCoreSeed = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    if (!exteriorBg[i] && prob[i] >= 0.18) neuralSeed[i] = 1;
    if (!exteriorBg[i] && prob[i] >= 0.52) silhouetteMask[i] = 1;
    if (!exteriorBg[i] && prob[i] >= 0.85 && colorAlphaMin[i] >= 0.72) solidCoreSeed[i] = 1;
  }
  const hairRadius = options.hairRescueRadiusPx ?? 6;
  const nearForeground = dilateMask(neuralSeed, width, height, hairRadius);
  // Propagate `nearForeground` along any continuous high-contrast fine filament (e.g. 20-40px wispy hair strands,
  // bowstrings, or brush bristles where `colorAlphaMin >= 0.18`) connected to the character silhouette!
  qHead = 0;
  qTail = 0;
  for (let i = 0; i < total; i += 1) {
    if (nearForeground[i] && !exteriorBg[i] && colorAlphaMin[i] >= 0.18) {
      queue[qTail++] = i;
    }
  }
  while (qHead < qTail) {
    const idx = queue[qHead++];
    const x = idx % width;
    const y = (idx - x) / width;
    for (let oy = -1; oy <= 1; oy += 1) {
      const ny = y + oy;
      if (ny < 0 || ny >= height) continue;
      for (let ox = -1; ox <= 1; ox += 1) {
        if (ox === 0 && oy === 0) continue;
        const nx = x + ox;
        if (nx < 0 || nx >= width) continue;
        const nb = ny * width + nx;
        if (!nearForeground[nb] && !exteriorBg[nb] && colorAlphaMin[nb] >= 0.18) {
          nearForeground[nb] = 1;
          queue[qTail++] = nb;
        }
      }
    }
  }
  const interiorSilhouette = erodeMask(silhouetteMask, width, height, 3);
  const deepOpaqueInterior = erodeMask(solidCoreSeed, width, height, 3);

  // Detect connected low-contrast translucent veil regions touching exterior background without a dark/bright opaque rim:
  // On a translucent silk veil (`true α ≈ 0.3..0.75` over `#808080`), pixels are distinctly non-background (`!isFlatBg`),
  // have moderate physical color-line alpha (`0.12 <= colorAlphaMin <= 0.72`), smooth low local gradient, and touch `exteriorBg` directly!
  const veilCandidate = new Uint8Array(total);
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const i = row + x;
      if (exteriorBg[i] || deepOpaqueInterior[i]) continue;
      const cMin = colorAlphaMin[i];
      if (cMin < 0.08 || cMin > 0.74) continue;
      const at = i * 4;
      // Low internal texture gradient distinguishes smooth translucent gauze from textured opaque skin/cloth.
      let maxNeighborDiff = 0;
      if (x > 0 && !exteriorBg[i - 1]) maxNeighborDiff = Math.max(maxNeighborDiff, channelDistance(rgba, at, [rgba[at - 4], rgba[at - 3], rgba[at - 2]]));
      if (x + 1 < width && !exteriorBg[i + 1]) maxNeighborDiff = Math.max(maxNeighborDiff, channelDistance(rgba, at, [rgba[at + 4], rgba[at + 5], rgba[at + 6]]));
      if (maxNeighborDiff <= 28) veilCandidate[i] = 1;
    }
  }
  // Flood-fill `veilZone` only from `veilCandidate` pixels adjacent to `exteriorBg` so interior mid-tone skin/armor is NEVER softened!
  const veilZone = new Uint8Array(total);
  qHead = 0;
  qTail = 0;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const i = row + x;
      if (!veilCandidate[i]) continue;
      const touchesExt = (x > 0 && exteriorBg[i - 1])
        || (x + 1 < width && exteriorBg[i + 1])
        || (y > 0 && exteriorBg[i - width])
        || (y + 1 < height && exteriorBg[i + width]);
      if (touchesExt) {
        veilZone[i] = 1;
        queue[qTail++] = i;
      }
    }
  }
  while (qHead < qTail) {
    const idx = queue[qHead++];
    const x = idx % width;
    const y = (idx - x) / width;
    const step = (nb: number) => {
      if (!veilZone[nb] && veilCandidate[nb]) {
        veilZone[nb] = 1;
        queue[qTail++] = nb;
      }
    };
    if (x > 0) step(idx - 1);
    if (x + 1 < width) step(idx + 1);
    if (y > 0) step(idx - width);
    if (y + 1 < height) step(idx + width);
  }
  // Require veil component to have meaningful area (>= 32 px) so thin anti-aliased opaque edges aren't misclassified as veil.
  const visitedVeil = new Uint8Array(total);
  for (let start = 0; start < total; start += 1) {
    if (!veilZone[start] || visitedVeil[start]) continue;
    pocketBuf.length = 0;
    const stack = [start];
    visitedVeil[start] = 1;
    while (stack.length) {
      const cur = stack.pop()!;
      pocketBuf.push(cur);
      const cx = cur % width;
      const cy = (cur - cx) / width;
      for (const nb of [cx > 0 ? cur - 1 : -1, cx + 1 < width ? cur + 1 : -1, cy > 0 ? cur - width : -1, cy + 1 < height ? cur + width : -1]) {
        if (nb >= 0 && veilZone[nb] && !visitedVeil[nb]) {
          visitedVeil[nb] = 1;
          stack.push(nb);
        }
      }
    }
    if (pocketBuf.length < 32) {
      for (const idx of pocketBuf) veilZone[idx] = 0;
    }
  }

  // 5. Final alpha reconstruction + Linear sRGB foreground color unmixing.
  const out = createImage(width, height);
  let opaquePixels = 0;
  let translucentPixels = 0;
  let unmixedEdgePixels = 0;

  for (let i = 0; i < total; i += 1) {
    const at = i * 4;
    const srcAlpha = rgba[at + 3] / 255;
    if (srcAlpha <= 0 || exteriorBg[i]) continue;

    const p = prob[i];
    const cMin = colorAlphaMin[i];
    let alpha = 0;

    if (veilZone[i]) {
      // Translucent gauze / silk veil draped over studio background:
      // Estimate physical translucency smoothly above `cMin` (since veil tint isn't pure 1.0 saturation) while capping below 0.88.
      const physicalVeilAlpha = Math.min(0.86, Math.max(cMin, cMin * 1.32 + 0.04));
      alpha = p < 0.88 ? Math.min(p, physicalVeilAlpha) : physicalVeilAlpha;
    } else if (p >= 0.88 || (interiorSilhouette[i] && p >= 0.72)) {
      // Solid interior (protects silver-gray armor `#808080`, green jade `#18B852`, white sclera `#FAFAFA`, dark cloak `#0E0E14` from ghosting!).
      alpha = 1;
    } else if (p >= 0.05) {
      // Neural transition edge: combine neural probability with full-res physical color-line lower bound!
      const sharpened = p >= 0.78 && cMin >= 0.65 ? Math.min(1, (p - 0.04) / 0.84) : p;
      alpha = Math.max(sharpened, nearForeground[i] ? Math.min(1, cMin * 1.12) : 0);
    } else if (nearForeground[i] && cMin >= 0.14) {
      // Rescue fine 1-2px wispy hair strands / brush tips attenuated by 1024x1024 resize!
      alpha = Math.min(1, cMin * 1.15);
    }

    alpha *= srcAlpha;
    const alphaByte = Math.max(0, Math.min(255, Math.round(alpha * 255)));
    if (alphaByte <= 4) continue;

    const effAlpha = alphaByte / 255;
    if (alphaByte >= 252) {
      out.rgba[at] = rgba[at];
      out.rgba[at + 1] = rgba[at + 1];
      out.rgba[at + 2] = rgba[at + 2];
      out.rgba[at + 3] = 255;
      opaquePixels += 1;
    } else {
      // Solve C_lin = α * F_lin + (1 - α) * B_lin in linear sRGB with confidence ramp at very low α (`0.04..0.14`).
      const cLinR = SRGB_TO_LINEAR_LUT[rgba[at]];
      const cLinG = SRGB_TO_LINEAR_LUT[rgba[at + 1]];
      const cLinB = SRGB_TO_LINEAR_LUT[rgba[at + 2]];
      const denom = Math.max(0.08, effAlpha);
      const uR = Math.max(0, Math.min(1, (cLinR - (1 - effAlpha) * bLinR) / denom));
      const uG = Math.max(0, Math.min(1, (cLinG - (1 - effAlpha) * bLinG) / denom));
      const uB = Math.max(0, Math.min(1, (cLinB - (1 - effAlpha) * bLinB) / denom));

      const confidence = effAlpha <= 0.04 ? 0 : effAlpha >= 0.16 ? 1 : (effAlpha - 0.04) / 0.12;
      const fLinR = cLinR + (uR - cLinR) * confidence;
      const fLinG = cLinG + (uG - cLinG) * confidence;
      const fLinB = cLinB + (uB - cLinB) * confidence;

      out.rgba[at] = linearToSrgb(fLinR);
      out.rgba[at + 1] = linearToSrgb(fLinG);
      out.rgba[at + 2] = linearToSrgb(fLinB);
      out.rgba[at + 3] = alphaByte;
      translucentPixels += 1;
      unmixedEdgePixels += 1;
    }
  }

  // 6. Optional speck & rim-neighbor cleanup.
  const minSpeckShare = options.minSpeckShare ?? 0.008;
  if (minSpeckShare > 0 || options.dropRimBlobs) {
    dropSpecks(out, Boolean(options.dropRimBlobs), Math.max(0.001, minSpeckShare));
    for (let i = 0; i < total; i += 1) {
      if (out.rgba[i * 4 + 3] === 0) {
        out.rgba[i * 4] = 0;
        out.rgba[i * 4 + 1] = 0;
        out.rgba[i * 4 + 2] = 0;
      }
    }
  }

  return {
    image: out,
    probability: prob,
    diagnostics: {
      backgroundRgb,
      borderNoise,
      isNeutralStudio,
      opaquePixels,
      translucentPixels,
      unmixedEdgePixels,
    },
  };
}

/**
 * Deterministic studio-background probability fallback used ONLY in offline synthetic `?reskinFake` environments
 * when neither `/api/local-inference` nor WASM `onnxruntime-web` is loaded.
 * Uses border flood-fill + interior closure so enclosed gray armor stays solid while background keys out cleanly.
 */
export function buildSyntheticStudioProbabilityMap(image: RgbaImage, expectedBackgroundHex?: string): Float32Array {
  const { width, height, rgba } = image;
  const total = width * height;
  const hint = expectedBackgroundHex ? parseHexColor(expectedBackgroundHex) : undefined;
  const { backgroundRgb, borderNoise } = estimateStudioBackground(image, hint);
  const tol = Math.max(14, borderNoise * 2 + 8);

  const ext = new Uint8Array(total);
  const q = new Int32Array(total);
  let h = 0;
  let t = 0;
  const push = (idx: number) => {
    if (ext[idx]) return;
    const at = idx * 4;
    if (rgba[at + 3] === 0 || channelDistance(rgba, at, backgroundRgb) <= tol) {
      ext[idx] = 1;
      q[t++] = idx;
    }
  };
  for (let x = 0; x < width; x += 1) { push(x); push((height - 1) * width + x); }
  for (let y = 0; y < height; y += 1) { push(y * width); push(y * width + width - 1); }
  while (h < t) {
    const cur = q[h++];
    const cx = cur % width;
    const cy = (cur - cx) / width;
    if (cx > 0) push(cur - 1);
    if (cx + 1 < width) push(cur + 1);
    if (cy > 0) push(cur - width);
    if (cy + 1 < height) push(cur + width);
  }

  const prob = new Float32Array(total);
  for (let i = 0; i < total; i += 1) {
    if (ext[i]) {
      prob[i] = 0;
      continue;
    }
    const at = i * 4;
    const dist = channelDistance(rgba, at, backgroundRgb);
    prob[i] = dist >= tol * 2 ? 0.98 : Math.max(0.55, Math.min(0.96, dist / (tol * 2)));
  }
  return prob;
}

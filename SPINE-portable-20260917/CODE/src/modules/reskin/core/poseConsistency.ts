// Post-generation pose-consistency guard for free-mode Spine reskin parts:
// 1. `buildPoseReferenceContext`: aligns the approved pose image to the template's idle PoseFrame
//    and precomputes silhouette distance fields and character slot maps.
// 2. `clampPartToPoseSilhouette`: trims hallucinated pixels extending past the approved pose silhouette
//    while preserving 100% of occluded interior joint-overlap geometry (works at 1× and 2× SHARP_SCALE).
// 3. `blendVisiblePosePixels`: opt-in high-fidelity pass blending crisp high-res pose RGB strictly
//    inside unobstructed front-facing slot interiors while keeping AI RGB at seams and occluded areas.
// 4. `auditIdleAgainstPose`: compares a rendered weaponless idle frame against the approved pose image,
//    reporting global IoU / overflow / missing shares and per-region worst-first deviation diagnostics.
// Pure module: no DOM, no bare package imports.
import type { StaticTemplate } from '../../template-index/staticTemplateContracts.ts';
import type { SkelDoc } from '../skel/codec.ts';
import { isHead, isJointAnchor } from './bodyParts.ts';
import { classifyParts } from './classify.ts';
import type { PartPlacement, RgbaImage } from './contracts.ts';
import { distanceFrom, type Mask } from './distance.ts';
import { alignPose, headMarks, MIN_MATCH, type Alignment } from './growth.ts';
import { polishCutoutEdges } from './headPicture.ts';
import { channelDistance, cloneImage, createImage } from './image.ts';
import { FLAT_DISTANCE, FLAT_SHARE } from './keying.ts';
import { poseMaps, shownRegions, slotsOnHead, type PoseFrame, type PoseMap } from './poseGeometry.ts';
import { cutHeadOff } from './poseHead.ts';
import { BACKGROUND_DISTANCE } from './recover.ts';
import { resizeRgba } from './resample.ts';

/** Pose aspect ratio mismatch tolerance (matches growth.ts). */
const MAX_ASPECT_ERROR = 0.02;
/** Alignment feet-height sanity threshold before trying body-only fallback (matches growth.ts). */
const FEET_OFF = 0.025;
/** Pose silhouette extending past the template by more than this multiple of character area is a bad/framed pose. */
const MAX_OUTSIDE_SHARE = 1.6;
/** A pose silhouette filling more than this share of the entire canvas indicates an un-keyed or framed image. */
const MAX_DRAWN_FILL_SHARE = 0.78;

/** Default silhouette clamp tolerance outside the pose silhouette (guide px). */
export const DEFAULT_CLAMP_TOLERANCE_PX = 3;
/** Default expanded silhouette clamp tolerance for soft-clamped cloth-chain regions (guide px). */
export const DEFAULT_SOFT_CLAMP_TOLERANCE_PX = 10;
/** Default smooth alpha feather width beyond `tolerancePx` (guide px). */
export const DEFAULT_CLAMP_FEATHER_PX = 2;
/** Safety guard: if clamping would wipe strictly more than this share of opaque pixels, leave part untouched. */
export const CLAMP_MAX_WIPE_SHARE = 0.75;
/** Tighter wipe guard for soft-clamped multi-bone cloth chains so reshaped flowing ribbons are never chopped into stumps. */
export const SOFT_CLAMP_MAX_WIPE_SHARE = 0.35;

/** Default erosion inward from slot/background boundary before pose RGB blending begins (guide px). */
export const DEFAULT_BLEND_SEAM_ERODE_PX = 3.5;
/** Default smooth ramp width for pose RGB blending inward from `seamErodePx` (guide px). */
export const DEFAULT_BLEND_FEATHER_PX = 3;
/** Default maximum pose RGB blend weight inside unobstructed visible interiors. */
export const DEFAULT_BLEND_STRENGTH = 0.85;

/** Audit tolerances & thresholds. */
const AUDIT_OVERFLOW_TOLERANCE_PX = 2;
const AUDIT_MIN_OVERFLOW_WARN_PX = 16;
const AUDIT_MIN_OVERFLOW_HIGH_PX = 32;
const AUDIT_OVERFLOW_WARN = 0.14;
const AUDIT_OVERFLOW_HIGH = 0.30;
const AUDIT_MIN_EXPECTED_PX = 40;
const AUDIT_COVERAGE_WARN = 0.65;
const AUDIT_COVERAGE_HIGH = 0.35;
const AUDIT_MIN_COLOR_PX = 24;
const AUDIT_COLOR_WARN = 45;
const AUDIT_COLOR_HIGH = 75;

export type PoseReferenceInput = {
  template: StaticTemplate;
  doc: SkelDoc;
  frame: PoseFrame;
  pose: RgbaImage;
  originals: Map<string, RgbaImage>;
  /** Optional projected bone positions `(mx, my)` on the `1024x1024` Rig Mannequin Guide canvas when the pose image was generated from `mannequinGuideOf`. */
  mannequinBoneTargets?: ReadonlyArray<[number, number] | null>;
};

export type PoseReferenceContext = {
  template: StaticTemplate;
  frame: PoseFrame;
  /** Original approved pose image at its native resolution (used for crisp 2× bilinear RGB sampling). */
  pose: RgbaImage;
  /** Approved pose image resized to `frame.guide` dimensions. */
  poseAtGuide: RgbaImage;
  /** Rim-cleaned RGB of `poseAtGuide` with anti-aliased background fringes removed. */
  cleanPose: RgbaImage;
  /** Pose character silhouette mask at `frame.guide` size (1 = character, 0 = background). */
  drawn: Mask;
  /** Pose character silhouette mapped into `frame.guide` pixel coordinates via `alignment.toPose`. */
  poseInGuideMask: Mask;
  /** Chamfer distance from every pose-space pixel to `drawn` (0 inside `drawn`, > 0 outside). */
  outsideDist: Float32Array;
  /** Chamfer distance inside `drawn` to the nearest background pixel (0 outside `drawn`, >= 1 inside). */
  insideDepth: Float32Array;
  /** Alignment mapping guide pixels `(gx, gy)` -> pose-at-guide pixels `(px, py)`. */
  alignment: Alignment;
  /** Active character-lane `PoseMap` entries in `frame`. */
  maps: PoseMap[];
  /** Active character-lane `PoseMap` entries grouped by `regionName`. */
  mapsByRegion: Map<string, PoseMap[]>;
  /** 1-based slot index (`slot + 1`) -> character `regionName`. */
  slotToRegion: Map<number, string>;
  /** Solid character mask on `frame.guide`. */
  characterMask: Mask;
  /** All solid non-transparent pixels on `frame.guide` (includes mounts/effects in addition to character). */
  solidMask: Mask;
  /** Non-`isHead`, non-facial character regions whose active idle slots are all children of the head bone (`slotsOnHead`). */
  headExtraRegions: ReadonlySet<string>;
};

export type PoseClampInput = {
  image: RgbaImage;
  placement: PartPlacement;
  regionName: string;
  ctx: PoseReferenceContext;
  tolerancePx?: number;
  featherPx?: number;
  /** Regions (typically multi-bone cloth chains) that use relaxed tolerance + root-bridge preservation so AI-completed waist roots are never chopped into jagged fragments. */
  softClampRegions?: ReadonlySet<string>;
  /** Relaxed silhouette clamp tolerance (guide px) when `regionName` is in `softClampRegions` (default `DEFAULT_SOFT_CLAMP_TOLERANCE_PX = 10`). */
  softTolerancePx?: number;
};

export type PoseClampResult = {
  image: RgbaImage;
  trimmedPixels: number;
  totalOpaque: number;
};

export type PoseBlendInput = {
  image: RgbaImage;
  placement: PartPlacement;
  regionName: string;
  ctx: PoseReferenceContext;
  seamErodePx?: number;
  featherPx?: number;
  strength?: number;
  /** Opt-in flag to also blend head slots (default false because heads are already pose-extracted). */
  includeHead?: boolean;
};

export type PoseBlendResult = {
  image: RgbaImage;
  blendedPixels: number;
};

export type PoseDeviationSeverity = 'ok' | 'warn' | 'high';

export type SlotPoseDeviation = {
  regionName: string;
  overflowRatio: number;
  meanColorDelta: number;
  coverageRatio: number;
  severity: PoseDeviationSeverity;
  reason: string;
  expectedPixels: number;
  overflowPixels: number;
};

export type PoseAuditInput = {
  renderedIdle: RgbaImage;
  ctx: PoseReferenceContext;
  hiddenRegions?: ReadonlySet<string>;
};

export type PoseAuditReport = {
  silhouetteIoU: number;
  overflowShare: number;
  missingShare: number;
  parts: SlotPoseDeviation[];
};

type SlotDepthBox = {
  originX: number;
  originY: number;
  width: number;
  height: number;
  outsideBits: Uint8Array;
  depth: Float32Array;
};

/** Per-context cache of tight bounding-box unobstructed depth fields (keyed by 1-based slot id). */
const slotDepthCache = new WeakMap<PoseReferenceContext, Map<number, SlotDepthBox | null>>();

const inverse = (mask: Mask): Mask => ({ ...mask, bits: mask.bits.map((bit) => (bit ? 0 : 1)) });

const maskOf = (width: number, height: number, test: (index: number) => boolean): Mask => {
  const bits = new Uint8Array(width * height);
  for (let index = 0; index < bits.length; index += 1) if (test(index)) bits[index] = 1;
  return { width, height, bits };
};

function boxOf({ width, bits }: Mask): { minX: number; minY: number; maxX: number; maxY: number } | null {
  let minX = Infinity, minY = Infinity, maxX = -1, maxY = -1;
  for (let at = 0; at < bits.length; at += 1) {
    if (!bits[at]) continue;
    const x = at % width, y = (at - x) / width;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  return maxX < 0 ? null : { minX, minY, maxX, maxY };
}

function hueSaturation(r: number, g: number, b: number): [hue: number, saturation: number] {
  const max = Math.max(r, g, b), delta = max - Math.min(r, g, b);
  if (!delta) return [0, 0];
  const h = max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return [60 * h, delta / max];
}

/**
 * Extracts the character silhouette of a pose image (matching growth.ts for solid chroma/plain
 * backgrounds, and preserving dark outlines cleanly when the pose image has a transparent rim).
 */
function silhouette(pose: RgbaImage): Mask {
  const { width, height, rgba } = pose;
  if (width <= 0 || height <= 0) return { width, height, bits: new Uint8Array(0) };
  const rim: number[] = [];
  const stepX = width > 4 ? 2 : 1;
  const stepY = height > 4 ? 2 : 1;
  const ys = height >= 2 ? [0, 1, height - 2, height - 1] : [0];
  const xs = width >= 2 ? [0, 1, width - 2, width - 1] : [0];
  for (let x = 0; x < width; x += stepX) for (const y of ys) rim.push((y * width + x) * 4);
  for (let y = 0; y < height; y += stepY) for (const x of xs) rim.push((y * width + x) * 4);

  let transparentRim = 0;
  for (const idx of rim) if (rgba[idx + 3] <= 128) transparentRim += 1;
  if (rim.length > 0 && transparentRim * 2 >= rim.length) {
    return maskOf(width, height, (index) => rgba[index * 4 + 3] > 128);
  }

  const background = [0, 1, 2].map((channel) => (
    rim.map((index) => rgba[index + channel]).sort((a, b) => a - b)[rim.length >> 1]
  )) as [number, number, number];
  const [hue, saturation] = hueSaturation(...background);
  const shaded = (at: number) => {
    if (saturation < 0.4 || Math.max(rgba[at], rgba[at + 1], rgba[at + 2]) < 40) return false;
    const [h, s] = hueSaturation(rgba[at], rgba[at + 1], rgba[at + 2]);
    const gap = Math.abs(h - hue);
    return s >= saturation * 0.6 && Math.min(gap, 360 - gap) <= 15;
  };
  const like = maskOf(width, height, (index) => (
    rgba[index * 4 + 3] <= 128
    || channelDistance(rgba, index * 4, background) <= BACKGROUND_DISTANCE
    || shaded(index * 4)
  ));
  const seen = new Uint8Array(width * height);
  const open = new Uint8Array(width * height);
  const piece = new Int32Array(width * height);
  for (let start = 0; start < seen.length; start += 1) {
    if (!like.bits[start] || seen[start]) continue;
    let head = 0, tail = 0, flat = 0, onRim = false;
    seen[start] = 1;
    piece[tail++] = start;
    while (head < tail) {
      const at = piece[head++], x = at % width, y = (at - x) / width;
      if (!x || !y || x + 1 === width || y + 1 === height) onRim = true;
      if (channelDistance(rgba, at * 4, background) <= FLAT_DISTANCE) flat += 1;
      if (x > 0 && like.bits[at - 1] && !seen[at - 1]) { seen[at - 1] = 1; piece[tail++] = at - 1; }
      if (x + 1 < width && like.bits[at + 1] && !seen[at + 1]) { seen[at + 1] = 1; piece[tail++] = at + 1; }
      if (y > 0 && like.bits[at - width] && !seen[at - width]) { seen[at - width] = 1; piece[tail++] = at - width; }
      if (y + 1 < height && like.bits[at + width] && !seen[at + width]) { seen[at + width] = 1; piece[tail++] = at + width; }
    }
    if (onRim || flat > tail * FLAT_SHARE) {
      for (let i = 0; i < tail; i += 1) open[piece[i]] = 1;
    }
  }
  return maskOf(width, height, (index) => !open[index]);
}

/**
 * Replaces anti-aliased silhouette rim pixels (depth < `rim`) and outside pixels with the RGB of
 * the nearest deeper interior pixel, preventing chroma background fringes from bleeding into samples.
 */
function cleanColours(pose: RgbaImage, character: Mask, insideDepth: Float32Array, rim: number): RgbaImage {
  const { width, height } = pose;
  const total = width * height;
  const out = createImage(width, height);
  const queue = new Int32Array(total);
  let head = 0, tail = 0;
  for (let index = 0; index < total; index += 1) {
    if (insideDepth[index] >= rim) {
      out.rgba.set(pose.rgba.subarray(index * 4, index * 4 + 3), index * 4);
      out.rgba[index * 4 + 3] = 255;
      queue[tail++] = index;
    }
  }
  // Fallback for very thin synthetic silhouettes whose interior depth never reaches `rim`.
  if (tail === 0) {
    for (let index = 0; index < total; index += 1) {
      if (character.bits[index]) {
        out.rgba.set(pose.rgba.subarray(index * 4, index * 4 + 3), index * 4);
        out.rgba[index * 4 + 3] = 255;
        queue[tail++] = index;
      }
    }
  }
  while (head < tail) {
    const at = queue[head++], x = at % width, y = (at - x) / width;
    const src = at * 4;
    if (x > 0 && !out.rgba[(at - 1) * 4 + 3]) { out.rgba.copyWithin((at - 1) * 4, src, src + 4); queue[tail++] = at - 1; }
    if (x + 1 < width && !out.rgba[(at + 1) * 4 + 3]) { out.rgba.copyWithin((at + 1) * 4, src, src + 4); queue[tail++] = at + 1; }
    if (y > 0 && !out.rgba[(at - width) * 4 + 3]) { out.rgba.copyWithin((at - width) * 4, src, src + 4); queue[tail++] = at - width; }
    if (y + 1 < height && !out.rgba[(at + width) * 4 + 3]) { out.rgba.copyWithin((at + width) * 4, src, src + 4); queue[tail++] = at + width; }
  }
  return out;
}

const smoothstep = (t: number): number => {
  const clamped = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return clamped * clamped * (3 - 2 * clamped);
};

/** Bilinear RGB sample at pixel-edge coordinates `(px, py)` (pixel centers lie at `ix + 0.5, iy + 0.5`). */
function sampleBilinearRgb(img: RgbaImage, px: number, py: number): [number, number, number] {
  const { width, height, rgba } = img;
  const fx = Math.max(0, Math.min(width - 1, px - 0.5));
  const fy = Math.max(0, Math.min(height - 1, py - 0.5));
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;
  const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
  const i00 = (y0 * width + x0) * 4, i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4, i11 = (y1 * width + x1) * 4;
  return [
    rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11,
    rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11,
    rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11,
  ];
}

/** High-res pose RGB at pose-at-guide coordinates `(px, py)`, falling back to `cleanPose` near the rim. */
function samplePoseRgb(ctx: PoseReferenceContext, px: number, py: number): [number, number, number] {
  const { width, height } = ctx.drawn;
  const ix = Math.max(0, Math.min(width - 1, Math.floor(px)));
  const iy = Math.max(0, Math.min(height - 1, Math.floor(py)));
  if (ctx.insideDepth[iy * width + ix] < 2.5) return sampleBilinearRgb(ctx.cleanPose, px, py);
  const sx = ctx.pose.width / width;
  const sy = ctx.pose.height / height;
  return sampleBilinearRgb(ctx.pose, px * sx, py * sy);
}

/**
 * Distance in guide pixels from pose-at-guide coordinate `(px, py)` to `ctx.drawn`.
 * Strictly 0 inside `ctx.drawn`, bilinearly interpolated outside so 2× feather transitions stay smooth.
 */
function sampleOutsideDistGuide(ctx: PoseReferenceContext, px: number, py: number): number {
  const { width, height, bits } = ctx.drawn;
  const ix = Math.floor(px), iy = Math.floor(py);
  if (ix >= 0 && iy >= 0 && ix < width && iy < height && bits[iy * width + ix] === 1) return 0;
  const cx = Math.max(0, Math.min(width - 1, px - 0.5));
  const cy = Math.max(0, Math.min(height - 1, py - 0.5));
  const x0 = Math.floor(cx), y0 = Math.floor(cy);
  const x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1);
  const tx = cx - x0, ty = cy - y0;
  const dist = ctx.outsideDist;
  const d00 = dist[y0 * width + x0], d10 = dist[y0 * width + x1];
  const d01 = dist[y1 * width + x0], d11 = dist[y1 * width + x1];
  const interp = (d00 * (1 - tx) + d10 * tx) * (1 - ty) + (d01 * (1 - tx) + d11 * tx) * ty;
  const outX = px < 0.5 ? 0.5 - px : px > width - 0.5 ? px - (width - 0.5) : 0;
  const outY = py < 0.5 ? 0.5 - py : py > height - 0.5 ? py - (height - 0.5) : 0;
  const distPose = interp + (outX || outY ? Math.hypot(outX, outY) : 0);
  return distPose / Math.max(1e-3, ctx.alignment.scale);
}

/**
 * Lazily computes & caches the distance from every pixel of `slotId` (where it is frontmost in
 * `frame.slotAt` AND covered by `ctx.poseInGuideMask`) to any non-`slotId` or background boundary.
 * Computed on a tight 1px-padded bounding box so it is bit-identical to full-canvas chamfer distance.
 */
function getSlotUnobstructedDepth(ctx: PoseReferenceContext, slotId: number): SlotDepthBox | null {
  let cache = slotDepthCache.get(ctx);
  if (!cache) {
    cache = new Map();
    slotDepthCache.set(ctx, cache);
  }
  if (cache.has(slotId)) return cache.get(slotId)!;

  const { width: gw, height: gh } = ctx.frame.guide;
  const { slotAt } = ctx.frame;
  const poseBits = ctx.poseInGuideMask.bits;
  let minX = gw, minY = gh, maxX = -1, maxY = -1;
  for (let y = 0; y < gh; y += 1) {
    const row = y * gw;
    for (let x = 0; x < gw; x += 1) {
      const at = row + x;
      if (slotAt[at] === slotId && poseBits[at] === 1) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0) {
    cache.set(slotId, null);
    return null;
  }
  const originX = minX - 1;
  const originY = minY - 1;
  const boxW = maxX - minX + 3;
  const boxH = maxY - minY + 3;
  const outsideBits = new Uint8Array(boxW * boxH).fill(1);
  for (let y = minY; y <= maxY; y += 1) {
    const srcRow = y * gw;
    const dstRow = (y - originY) * boxW;
    for (let x = minX; x <= maxX; x += 1) {
      const at = srcRow + x;
      if (slotAt[at] === slotId && poseBits[at] === 1) {
        outsideBits[dstRow + (x - originX)] = 0;
      }
    }
  }
  const depth = distanceFrom({ width: boxW, height: boxH, bits: outsideBits });
  const box: SlotDepthBox = { originX, originY, width: boxW, height: boxH, outsideBits, depth };
  cache.set(slotId, box);
  return box;
}

/** Bilinearly samples the unobstructed interior depth (in guide px) of a slot at `(gx, gy)`. */
function sampleSlotDepth(box: SlotDepthBox, gx: number, gy: number): number {
  const lx = Math.floor(gx) - box.originX;
  const ly = Math.floor(gy) - box.originY;
  if (lx < 0 || ly < 0 || lx >= box.width || ly >= box.height) return 0;
  if (box.outsideBits[ly * box.width + lx] === 1) return 0;
  const fx = Math.max(0, Math.min(box.width - 1, gx - box.originX - 0.5));
  const fy = Math.max(0, Math.min(box.height - 1, gy - box.originY - 0.5));
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const x1 = Math.min(box.width - 1, x0 + 1), y1 = Math.min(box.height - 1, y0 + 1);
  const tx = fx - x0, ty = fy - y0;
  const d = box.depth;
  const d00 = d[y0 * box.width + x0], d10 = d[y0 * box.width + x1];
  const d01 = d[y1 * box.width + x0], d11 = d[y1 * box.width + x1];
  return (d00 * (1 - tx) + d10 * tx) * (1 - ty) + (d01 * (1 - tx) + d11 * tx) * ty;
}

/**
 * Builds the shared pose-reference context for silhouette clamping, visible-pixel blending, and
 * idle-vs-pose auditing. Returns `null` if the pose image aspect or alignment does not match.
 */
export function buildPoseReferenceContext(input: PoseReferenceInput): PoseReferenceContext | null {
  const { template, doc, frame, pose: given, originals } = input;
  const { width, height } = frame.guide;
  if (width <= 0 || height <= 0 || given.width <= 0 || given.height <= 0) return null;
  const sameShape = Math.abs((given.width / given.height) * (height / width) - 1) <= MAX_ASPECT_ERROR;
  if (!sameShape) return null;

  const poseAtGuide = given.width === width && given.height === height ? given : resizeRgba(given, width, height);
  const lanes = new Map(classifyParts(template).map((part) => [part.regionName, part.lane]));
  const maps = poseMaps(doc, frame, originals).filter((map) => lanes.get(map.regionName) === 'character');
  if (!maps.length) return null;

  const slotToRegion = new Map<number, string>();
  const mapsByRegion = new Map<string, PoseMap[]>();
  for (const map of maps) {
    slotToRegion.set(map.slot + 1, map.regionName);
    const list = mapsByRegion.get(map.regionName);
    if (list) list.push(map);
    else mapsByRegion.set(map.regionName, [map]);
  }
  const solidMask = maskOf(width, height, (at) => frame.guide.rgba[at * 4 + 3] >= 128);
  const characterMask = maskOf(width, height, (at) => solidMask.bits[at] === 1 && slotToRegion.has(frame.slotAt[at]));
  if (!boxOf(characterMask)) return null;

  const drawn = silhouette(poseAtGuide);
  let drawnCount = 0;
  for (let i = 0; i < drawn.bits.length; i += 1) if (drawn.bits[i]) drawnCount += 1;
  if (drawnCount === 0 || drawnCount > MAX_DRAWN_FILL_SHARE * drawn.bits.length) return null;

  const whole = alignPose(characterMask, drawn);
  const footed = (alignment: Alignment) => {
    const a = boxOf(characterMask), b = boxOf(drawn);
    return a && b ? Math.abs(alignment.toPose(0, a.maxY)[1] - b.maxY) / (b.maxY - b.minY + 1) : 0;
  };
  const onHead = slotsOnHead(doc, shownRegions(doc, frame), (regionName) => isHead(template, regionName));
  const FACIAL_FEATURE_NAME = /(?:^|[_/])(?:yan(?:zhu|jing)?|eye|zui|mouth|mei(?:mao)?|brow|biao\d*)/iu;
  const headExtraRegions = new Set<string>();
  for (const [regionName, uses] of mapsByRegion) {
    if (isHead(template, regionName) || FACIAL_FEATURE_NAME.test(regionName)) continue;
    if (uses.length > 0 && uses.every((map) => onHead.has(map.slot))) headExtraRegions.add(regionName);
  }
  const body = maskOf(width, height, (at) => characterMask.bits[at] === 1 && !onHead.has(frame.slotAt[at] - 1));
  const matching = (alignment: Alignment): Alignment => {
    let inside = 0, all = 0;
    for (let at = 0; at < body.bits.length; at += 3) {
      if (!body.bits[at]) continue;
      const [px, py] = alignment.toPose((at % width) + 0.5, Math.floor(at / width) + 0.5);
      const ix = Math.floor(px), iy = Math.floor(py);
      all += 1;
      if (ix >= 0 && iy >= 0 && ix < width && iy < height && drawn.bits[iy * width + ix]) inside += 1;
    }
    return all ? { ...alignment, matched: inside / all } : alignment;
  };
  let alignment = matching(whole);
  if (footed(whole) > FEET_OFF || alignment.matched < MIN_MATCH) {
    const box = boxOf(drawn);
    const [mark] = headMarks(template, doc, frame, originals);
    const cut = box && mark && cutHeadOff(poseAtGuide, drawn, {
      left: box.minX,
      right: box.maxX + 1,
      top: box.minY,
      bottom: box.minY + 0.6 * (box.maxY - box.minY),
      skull: 0.6 * mark.skull,
    });
    const poseBodyMask = cut
      ? maskOf(width, height, (at) => drawn.bits[at] === 1 && !cut.bits[at])
      : box
        ? (() => {
          const poseH = box.maxY - box.minY + 1;
          const neckY = mark
            ? Math.min(box.maxY - 1, Math.max(box.minY + 0.25 * poseH, whole.toPose(0, mark.chin[1])[1]))
            : box.minY + 0.42 * poseH;
          return maskOf(width, height, (at) => drawn.bits[at] === 1 && Math.floor(at / width) >= neckY);
        })()
        : null;
    const bodies = poseBodyMask && alignPose(body, poseBodyMask);
    if (bodies && bodies.matched >= MIN_MATCH) {
      const next = matching(bodies);
      if (alignment.matched < MIN_MATCH || (footed(bodies) < footed(whole) / 2 && next.matched >= alignment.matched - 0.05)) {
        alignment = next;
      }
    }
  }
  if (input.mannequinBoneTargets?.length) {
    const [fa, fb, fc, fd, ftx, fty] = frame.worldToImage;
    const pairs: Array<{ gx: number; gy: number; mx: number; my: number }> = [];
    const count = Math.min(frame.bones.length, input.mannequinBoneTargets.length);
    for (let i = 1; i < count; i += 1) {
      const fb0 = frame.bones[i];
      const mt = input.mannequinBoneTargets[i];
      if (!fb0 || !mt || !Number.isFinite(mt[0]) || !Number.isFinite(mt[1])) continue;
      const gx = fa * fb0.worldX + fc * fb0.worldY + ftx;
      const gy = fb * fb0.worldX + fd * fb0.worldY + fty;
      if (Number.isFinite(gx) && Number.isFinite(gy)) pairs.push({ gx, gy, mx: mt[0], my: mt[1] });
    }
    if (pairs.length >= 2) {
      let gMeanX = 0, gMeanY = 0, mMeanX = 0, mMeanY = 0;
      for (const p of pairs) { gMeanX += p.gx; gMeanY += p.gy; mMeanX += p.mx; mMeanY += p.my; }
      gMeanX /= pairs.length; gMeanY /= pairs.length;
      mMeanX /= pairs.length; mMeanY /= pairs.length;
      let num = 0, den = 0;
      for (const p of pairs) {
        const dgx = p.gx - gMeanX, dgy = p.gy - gMeanY;
        const dmx = p.mx - mMeanX, dmy = p.my - mMeanY;
        num += dgx * dmx + dgy * dmy;
        den += dgx * dgx + dgy * dgy;
      }
      if (den > 16 && num > 0) {
        const s = num / den;
        const baseDx = mMeanX - s * gMeanX;
        const baseDy = mMeanY - s * gMeanY;
        // Refine by up to ±18px translation to absorb minor AI pose drift while locking exact skeleton scale!
        let bestCand: Alignment = matching({ scale: s, dx: baseDx, dy: baseDy, matched: 0, toPose: (x, y) => [s * x + baseDx, s * y + baseDy] });
        for (let oy = -18; oy <= 18; oy += 6) {
          for (let ox = -18; ox <= 18; ox += 6) {
            if (ox === 0 && oy === 0) continue;
            const cand = matching({ scale: s, dx: baseDx + ox, dy: baseDy + oy, matched: 0, toPose: (x, y) => [s * x + baseDx + ox, s * y + baseDy + oy] });
            if (cand.matched > bestCand.matched + 0.005) bestCand = cand;
          }
        }
        if (bestCand.matched >= MIN_MATCH && bestCand.matched >= alignment.matched - 0.03) {
          alignment = bestCand;
        }
      }
    }
  }
  if (alignment.matched < MIN_MATCH) return null;

  const poseInGuideBits = new Uint8Array(width * height);
  let solidCount = 0;
  let outsideCount = 0;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const at = row + x;
      const isSolid = solidMask.bits[at] === 1;
      if (isSolid) solidCount += 1;
      const [px, py] = alignment.toPose(x + 0.5, y + 0.5);
      const ix = Math.floor(px), iy = Math.floor(py);
      if (ix >= 0 && iy >= 0 && ix < width && iy < height && drawn.bits[iy * width + ix] === 1) {
        poseInGuideBits[at] = 1;
        if (!isSolid) outsideCount += 1;
      }
    }
  }
  if (solidCount > 0 && outsideCount > MAX_OUTSIDE_SHARE * solidCount) return null;

  const outsideDist = distanceFrom(drawn);
  const insideDepth = distanceFrom(inverse(drawn));
  const cleanPose = cleanColours(poseAtGuide, drawn, insideDepth, 2.5);

  return {
    template,
    frame,
    pose: given,
    poseAtGuide,
    cleanPose,
    drawn,
    poseInGuideMask: { width, height, bits: poseInGuideBits },
    outsideDist,
    insideDepth,
    alignment,
    maps,
    mapsByRegion,
    slotToRegion,
    characterMask,
    solidMask,
    headExtraRegions,
  };
}

/**
 * Tests whether pose-space point `(px, py)` lies on a concave bridge strictly between two valid pose regions:
 * checks the body-center axis plus 4 canonical axes (`0°, 45°, 90°, 135°`) within `maxReach` so curved sleeves,
 * ribbons, and waist roots spanning narrow pose gaps are preserved instead of punched through.
 */
function isRootBridgePixel(ctx: PoseReferenceContext, px: number, py: number, bodyCx: number, bodyCy: number, maxReach: number): boolean {
  const { width, height, bits } = ctx.drawn;
  const hitsDrawn = (ux: number, uy: number, dir: 1 | -1, limit: number): boolean => {
    for (let step = 2; step <= limit; step += 2) {
      const sx = Math.floor(px + dir * ux * step);
      const sy = Math.floor(py + dir * uy * step);
      if (sx < 0 || sy < 0 || sx >= width || sy >= height) return false;
      if (bits[sy * width + sx] === 1) return true;
    }
    return false;
  };
  const dx = bodyCx - px, dy = bodyCy - py;
  const distToBody = Math.hypot(dx, dy);
  if (distToBody >= 1) {
    const ux = dx / distToBody, uy = dy / distToBody;
    if (hitsDrawn(ux, uy, 1, Math.min(distToBody, maxReach)) && hitsDrawn(ux, uy, -1, maxReach)) return true;
  }
  const D = Math.SQRT1_2;
  for (const [ux, uy] of [[1, 0], [0, 1], [D, D], [D, -D]] as const) {
    if (hitsDrawn(ux, uy, 1, maxReach) && hitsDrawn(ux, uy, -1, maxReach)) return true;
  }
  return false;
}

/** Counts 4-connected opaque (`alpha >= 128`) components whose area is at least `minSize` pixels. */
function countSignificantOpaqueComponents(rgba: Uint8Array, width: number, height: number, minSize: number): number {
  const seen = new Uint8Array(width * height);
  const queue = new Int32Array(width * height);
  let sig = 0;
  for (let start = 0; start < seen.length; start += 1) {
    if (seen[start] || rgba[start * 4 + 3] < 128) continue;
    let head = 0, tail = 0;
    seen[start] = 1;
    queue[tail++] = start;
    while (head < tail) {
      const at = queue[head++], x = at % width, y = (at - x) / width;
      if (x > 0 && !seen[at - 1] && rgba[(at - 1) * 4 + 3] >= 128) { seen[at - 1] = 1; queue[tail++] = at - 1; }
      if (x + 1 < width && !seen[at + 1] && rgba[(at + 1) * 4 + 3] >= 128) { seen[at + 1] = 1; queue[tail++] = at + 1; }
      if (y > 0 && !seen[at - width] && rgba[(at - width) * 4 + 3] >= 128) { seen[at - width] = 1; queue[tail++] = at - width; }
      if (y + 1 < height && !seen[at + width] && rgba[(at + width) * 4 + 3] >= 128) { seen[at + width] = 1; queue[tail++] = at + width; }
    }
    if (tail >= minSize) sig += 1;
  }
  return sig;
}

/**
 * Restores any connected component of trimmed pixels that cuts ACROSS the interior of an intact part:
 * - Multi-arc cut: the trimmed component touches surviving opaque art along 2+ disconnected contact arcs
 *   (i.e. it sliced one unbroken piece into separate pieces).
 * - Deep concave bite/gouge: the trimmed component is wedged between opposing surviving walls (both left & right
 *   or both top & bottom) while bordered by surviving art over a high share of its perimeter.
 * Exterior bloat/over-inflation only touches the surviving part on one contiguous outer face and stays erased.
 */
function restoreMidPartCutsAndGouges(
  origRgba: Uint8Array,
  outRgba: Uint8Array,
  width: number,
  height: number,
  scaleX: number,
  scaleY: number,
  featherPx: number,
): number {
  const total = width * height;
  const scaleMax = Math.max(1, scaleX, scaleY);
  const scaleArea = Math.max(1, scaleX * scaleY);
  const minWallPx = Math.max(4, Math.round(4 * scaleMax));
  const minGougeArea = Math.round(36 * scaleArea);
  const featherRestoreRadius = Math.max(2, Math.ceil(featherPx * scaleMax) + 1);
  const corridorPad = Math.max(3, Math.round(4 * scaleMax));

  const trimmed = new Uint8Array(total);
  const surviving = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    const oa = origRgba[i * 4 + 3];
    const na = outRgba[i * 4 + 3];
    if (na >= 128) surviving[i] = 1;
    else if (oa >= 128) trimmed[i] = 1;
  }

  // Label every 4-connected surviving opaque component so split-bridge detection is 100% exact down to 1px necks.
  const survLabel = new Int32Array(total).fill(-1);
  const queue = new Int32Array(total);
  let nextSurvId = 0;
  for (let start = 0; start < total; start += 1) {
    if (!surviving[start] || survLabel[start] !== -1) continue;
    const id = nextSurvId++;
    let head = 0, tail = 0;
    survLabel[start] = id;
    queue[tail++] = start;
    while (head < tail) {
      const at = queue[head++], x = at % width, y = (at - x) / width;
      if (x > 0 && surviving[at - 1] && survLabel[at - 1] === -1) { survLabel[at - 1] = id; queue[tail++] = at - 1; }
      if (x + 1 < width && surviving[at + 1] && survLabel[at + 1] === -1) { survLabel[at + 1] = id; queue[tail++] = at + 1; }
      if (y > 0 && surviving[at - width] && survLabel[at - width] === -1) { survLabel[at - width] = id; queue[tail++] = at - width; }
      if (y + 1 < height && surviving[at + width] && survLabel[at + width] === -1) { survLabel[at + width] = id; queue[tail++] = at + width; }
    }
  }

  const seen = new Uint8Array(total);
  const restoreMask = new Uint8Array(total);
  let restoredOpaque = 0;

  for (let start = 0; start < total; start += 1) {
    if (!trimmed[start] || seen[start]) continue;
    let head = 0, tail = 0;
    seen[start] = 1;
    queue[tail++] = start;
    while (head < tail) {
      const at = queue[head++], x = at % width, y = (at - x) / width;
      if (x > 0 && trimmed[at - 1] && !seen[at - 1]) { seen[at - 1] = 1; queue[tail++] = at - 1; }
      if (x + 1 < width && trimmed[at + 1] && !seen[at + 1]) { seen[at + 1] = 1; queue[tail++] = at + 1; }
      if (y > 0 && trimmed[at - width] && !seen[at - width]) { seen[at - width] = 1; queue[tail++] = at - width; }
      if (y + 1 < height && trimmed[at + width] && !seen[at + width]) { seen[at + width] = 1; queue[tail++] = at + width; }
    }

    let boundaryCount = 0;
    let contactCount = 0;
    let touchLeft = 0, touchRight = 0, touchUp = 0, touchDown = 0;
    let cMinX = width, cMinY = height, cMaxX = -1, cMaxY = -1;
    const touchedLabels = new Set<number>();
    for (let i = 0; i < tail; i += 1) {
      const at = queue[i], x = at % width, y = (at - x) / width;
      const onRim = x === 0 || x + 1 === width || y === 0 || y + 1 === height
        || !trimmed[at - 1] || !trimmed[at + 1] || !trimmed[at - width] || !trimmed[at + width];
      if (!onRim) continue;
      boundaryCount += 1;
      let touchesSurv = false;
      if (x > 0 && surviving[at - 1]) { touchesSurv = true; touchLeft += 1; touchedLabels.add(survLabel[at - 1]); }
      if (x + 1 < width && surviving[at + 1]) { touchesSurv = true; touchRight += 1; touchedLabels.add(survLabel[at + 1]); }
      if (y > 0 && surviving[at - width]) { touchesSurv = true; touchUp += 1; touchedLabels.add(survLabel[at - width]); }
      if (y + 1 < height && surviving[at + width]) { touchesSurv = true; touchDown += 1; touchedLabels.add(survLabel[at + width]); }
      if (touchesSurv) {
        contactCount += 1;
        if (x < cMinX) cMinX = x;
        if (x > cMaxX) cMaxX = x;
        if (y < cMinY) cMinY = y;
        if (y > cMaxY) cMaxY = y;
      }
    }
    if (!contactCount) continue;

    // 1) Exact split-bridge test: trimmed component touches 2+ distinct surviving components -> reconnect them!
    const isSplitBridge = touchedLabels.size >= 2;
    // 2) Concave mid-part gouge test: opposing surviving walls + substantial perimeter enclosure.
    const hasOpposingWalls = Math.min(touchLeft, touchRight) >= minWallPx
      || Math.min(touchUp, touchDown) >= minWallPx;
    const enclosureRatio = boundaryCount ? contactCount / boundaryCount : 0;
    const isConcaveGouge = tail >= minGougeArea && hasOpposingWalls && enclosureRatio >= 0.35;

    if (isSplitBridge || isConcaveGouge) {
      for (let i = 0; i < tail; i += 1) {
        const at = queue[i], x = at % width, y = (at - x) / width;
        if (x < cMinX - corridorPad || x > cMaxX + corridorPad || y < cMinY - corridorPad || y > cMaxY + corridorPad) continue;
        restoreMask[at] = 1;
        restoredOpaque += 1;
      }
    }
  }

  if (!restoredOpaque) return 0;

  // Restore every marked trimmed pixel plus any directly adjacent reduced-alpha feather pixels so no seam scar remains.
  for (let i = 0; i < total; i += 1) {
    if (!restoreMask[i]) continue;
    const idx = i * 4;
    outRgba.set(origRgba.subarray(idx, idx + 4), idx);
  }
  const distToRestored = distanceFrom({ width, height, bits: restoreMask });
  for (let i = 0; i < total; i += 1) {
    if (restoreMask[i] || distToRestored[i] > featherRestoreRadius) continue;
    const idx = i * 4;
    if (outRgba[idx + 3] < origRgba[idx + 3]) {
      outRgba.set(origRgba.subarray(idx, idx + 4), idx);
    }
  }
  return restoredOpaque;
}

/**
 * Clamps a generated free-mode part's alpha to the approved pose silhouette (`ctx.drawn`), smoothly
 * feathering exterior bloat strictly outside `tolerancePx` over `featherPx` while keeping every pixel inside
 * `tolerancePx` (including all occluded interior joint overlaps) 100% untouched.
 * Universal safety invariants:
 * - Articulated joint anchors (hands, fingers, feet, shoes) are never sliced by static pose clamping.
 * - Mid-part slices (touching surviving art along 2+ contact arcs) and deep concave gouges (opposing surviving
 *   walls) are restored automatically so intact sleeves, hair, ribbons, and limbs never shatter into shards.
 * - Never increases significant connected component count or wipes > `CLAMP_MAX_WIPE_SHARE` of an opaque part.
 * Works identically at 1× and 2× `SHARP_SCALE` (or any resolution scaling `placement`).
 */
export function clampPartToPoseSilhouette(input: PoseClampInput): PoseClampResult {
  const { image, placement, regionName, ctx } = input;
  const baseTolerancePx = Math.max(0, input.tolerancePx ?? DEFAULT_CLAMP_TOLERANCE_PX);
  const baseFeatherPx = Math.max(0, input.featherPx ?? DEFAULT_CLAMP_FEATHER_PX);
  const isSoft = Boolean(input.softClampRegions?.has(regionName));
  const tolerancePx = isSoft
    ? Math.max(baseTolerancePx, Math.max(0, input.softTolerancePx ?? DEFAULT_SOFT_CLAMP_TOLERANCE_PX))
    : baseTolerancePx;
  const featherPx = isSoft ? Math.max(baseFeatherPx, 4) : baseFeatherPx;
  const { width, height, rgba } = image;

  let totalOpaque = 0;
  for (let index = 3; index < rgba.length; index += 4) if (rgba[index] >= 128) totalOpaque += 1;

  // Never amputate articulated joint anchors (hands, fingers, wrists, feet, shoes).
  if (isJointAnchor(ctx.template, regionName)) {
    return { image, trimmedPixels: 0, totalOpaque };
  }

  const uses = ctx.mapsByRegion.get(regionName);
  if (!uses?.length || width <= 0 || height <= 0 || placement.width <= 0 || placement.height <= 0 || totalOpaque === 0) {
    return { image, trimmedPixels: 0, totalOpaque };
  }

  // Body center in pose-at-guide space for universal narrow-gap bridge preservation (prevents cutting across
  // curved sleeves, ribbons, and waist roots spanning gaps between two valid pose regions).
  let bodyCx = ctx.drawn.width / 2, bodyCy = ctx.drawn.height / 2;
  const charBox = boxOf(ctx.characterMask);
  if (charBox) {
    [bodyCx, bodyCy] = ctx.alignment.toPose((charBox.minX + charBox.maxX + 1) / 2, charBox.minY + 0.62 * (charBox.maxY - charBox.minY + 1));
  }
  const bridgeMaxDistGuide = Math.max(18, tolerancePx * 3.5);
  const bridgeLimitPose = Math.max(24, tolerancePx * 3.5) * Math.max(0.5, ctx.alignment.scale);

  const scaleX = width / placement.width;
  const scaleY = height / placement.height;
  const out = cloneImage(image);
  let survivingOpaque = 0;
  let anyChanged = false;

  for (let y = 0; y < height; y += 1) {
    const v = (y + 0.5) / scaleY + placement.offsetY;
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const idx = (row + x) * 4;
      const origAlpha = rgba[idx + 3];
      if (origAlpha === 0) continue;

      const u = (x + 0.5) / scaleX + placement.offsetX;
      let minDist = Infinity;
      let bestPx = 0, bestPy = 0;
      for (let m = 0; m < uses.length; m += 1) {
        const [gx, gy] = uses[m].toGuide(u, v);
        if (!Number.isFinite(gx) || !Number.isFinite(gy)) continue;
        const [px, py] = ctx.alignment.toPose(gx, gy);
        const dist = sampleOutsideDistGuide(ctx, px, py);
        if (dist < minDist) {
          minDist = dist;
          bestPx = px;
          bestPy = py;
          if (minDist <= tolerancePx) break;
        }
      }

      if (minDist <= tolerancePx) {
        if (origAlpha >= 128) survivingOpaque += 1;
        continue;
      }

      if (minDist <= bridgeMaxDistGuide && isRootBridgePixel(ctx, bestPx, bestPy, bodyCx, bodyCy, bridgeLimitPose)) {
        if (origAlpha >= 128) survivingOpaque += 1;
        continue;
      }

      let nextAlpha = 0;
      if (featherPx > 0 && minDist < tolerancePx + featherPx) {
        const t = (minDist - tolerancePx) / featherPx;
        nextAlpha = Math.round(origAlpha * (1 - smoothstep(t)));
      }
      if (nextAlpha !== origAlpha) {
        anyChanged = true;
        out.rgba[idx + 3] = nextAlpha;
        if (nextAlpha === 0) {
          out.rgba[idx] = 0;
          out.rgba[idx + 1] = 0;
          out.rgba[idx + 2] = 0;
        }
      }
      if (nextAlpha >= 128) survivingOpaque += 1;
    }
  }

  if (!anyChanged) {
    return { image, trimmedPixels: 0, totalOpaque };
  }

  // Topology guard 1: restore any trimmed gap slicing across a connected piece or gouging deeply between opposing walls.
  const restored = restoreMidPartCutsAndGouges(rgba, out.rgba, width, height, scaleX, scaleY, featherPx);
  if (restored > 0) {
    survivingOpaque = 0;
    for (let index = 3; index < out.rgba.length; index += 4) if (out.rgba[index] >= 128) survivingOpaque += 1;
  }

  const trimmedPixels = Math.max(0, totalOpaque - survivingOpaque);
  // Topology guard 2: never wipe > maxWipeShare of an otherwise opaque part (likely reshaped/offset slot).
  const maxWipeShare = isSoft ? SOFT_CLAMP_MAX_WIPE_SHARE : CLAMP_MAX_WIPE_SHARE;
  if (trimmedPixels > totalOpaque * maxWipeShare) {
    return { image, trimmedPixels: 0, totalOpaque };
  }
  // Topology guard 3: never increase the number of significant connected components (zero >= 8 guide px floating shards).
  const minSig = Math.max(8, Math.round(8 * Math.max(1, scaleX * scaleY)));
  const beforeComps = countSignificantOpaqueComponents(rgba, width, height, minSig);
  const afterComps = countSignificantOpaqueComponents(out.rgba, width, height, minSig);
  if (afterComps > beforeComps) {
    return { image, trimmedPixels: 0, totalOpaque };
  }
  if (trimmedPixels === 0) {
    // Check whether any sub-threshold feather edits survived; if none, return original reference cleanly.
    let changed = false;
    for (let i = 3; i < out.rgba.length; i += 4) if (out.rgba[i] !== rgba[i]) { changed = true; break; }
    if (!changed) return { image, trimmedPixels: 0, totalOpaque };
  }
  polishCutoutEdges(out);
  return { image: out, trimmedPixels, totalOpaque };
}

/**
 * High-fidelity pose preservation pass: blends high-resolution approved pose RGB into strictly
 * unobstructed interior pixels of a visible character slot (at least `seamErodePx` inside the slot's
 * frontmost visible region, smoothly ramped over `featherPx`), keeping AI RGB along all seams, edges,
 * and occluded areas. Never alters alpha.
 */
export function blendVisiblePosePixels(input: PoseBlendInput): PoseBlendResult {
  const { image, placement, regionName, ctx } = input;
  const seamErodePx = Math.max(0, input.seamErodePx ?? DEFAULT_BLEND_SEAM_ERODE_PX);
  const featherPx = Math.max(0, input.featherPx ?? DEFAULT_BLEND_FEATHER_PX);
  const strength = Math.max(0, Math.min(1, input.strength ?? DEFAULT_BLEND_STRENGTH));
  const includeHead = input.includeHead === true;

  const { width, height, rgba } = image;
  if (strength <= 0 || width <= 0 || height <= 0 || placement.width <= 0 || placement.height <= 0) {
    return { image, blendedPixels: 0 };
  }
  if (!includeHead && isHead(ctx.template, regionName)) {
    return { image, blendedPixels: 0 };
  }
  const uses = ctx.mapsByRegion.get(regionName);
  if (!uses?.length) return { image, blendedPixels: 0 };

  const slotDepths = uses.map((map) => ({ map, box: getSlotUnobstructedDepth(ctx, map.slot + 1) }))
    .filter((entry): entry is { map: PoseMap; box: SlotDepthBox } => entry.box !== null);
  if (!slotDepths.length) return { image, blendedPixels: 0 };

  const scaleX = width / placement.width;
  const scaleY = height / placement.height;
  const out = cloneImage(image);
  let blendedPixels = 0;

  for (let y = 0; y < height; y += 1) {
    const v = (y + 0.5) / scaleY + placement.offsetY;
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const idx = (row + x) * 4;
      const alpha = rgba[idx + 3];
      if (alpha < 128) continue;

      const u = (x + 0.5) / scaleX + placement.offsetX;
      let bestDepth = 0;
      let bestGx = 0;
      let bestGy = 0;
      for (let i = 0; i < slotDepths.length; i += 1) {
        const [gx, gy] = slotDepths[i].map.toGuide(u, v);
        if (!Number.isFinite(gx) || !Number.isFinite(gy)) continue;
        const depth = sampleSlotDepth(slotDepths[i].box, gx, gy);
        if (depth > bestDepth) {
          bestDepth = depth;
          bestGx = gx;
          bestGy = gy;
        }
      }
      if (bestDepth <= seamErodePx) continue;

      const ramp = featherPx > 0 ? smoothstep((bestDepth - seamErodePx) / featherPx) : 1;
      const alphaWeight = alpha === 255 ? 1 : (alpha - 128) / 127;
      const weight = strength * ramp * alphaWeight;
      if (weight <= 0) continue;

      const [px, py] = ctx.alignment.toPose(bestGx, bestGy);
      const [pr, pg, pb] = samplePoseRgb(ctx, px, py);
      const inv = 1 - weight;
      out.rgba[idx] = Math.round(rgba[idx] * inv + pr * weight);
      out.rgba[idx + 1] = Math.round(rgba[idx + 1] * inv + pg * weight);
      out.rgba[idx + 2] = Math.round(rgba[idx + 2] * inv + pb * weight);
      blendedPixels += 1;
    }
  }

  return blendedPixels > 0 ? { image: out, blendedPixels } : { image, blendedPixels: 0 };
}

/**
 * Audits a rendered weaponless idle frame against the approved pose image (`ctx`), computing global
 * silhouette IoU / overflow / missing shares plus per-region diagnostics sorted worst-first.
 */
export function auditIdleAgainstPose(input: PoseAuditInput): PoseAuditReport {
  const { ctx, hiddenRegions } = input;
  const { width, height } = ctx.frame.guide;
  const rendered = input.renderedIdle.width === width && input.renderedIdle.height === height
    ? input.renderedIdle
    : resizeRgba(input.renderedIdle, width, height);

  const total = width * height;
  const poseBits = ctx.poseInGuideMask.bits;
  const renderedBits = new Uint8Array(total);
  const sigOverflow = new Uint8Array(total);

  let both = 0, either = 0, renderedCount = 0, poseCount = 0, renderedOutside = 0, poseUncovered = 0;

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const at = row + x;
      const rOn = rendered.rgba[at * 4 + 3] >= 128;
      const pOn = poseBits[at] === 1;
      if (rOn) { renderedBits[at] = 1; renderedCount += 1; }
      if (pOn) poseCount += 1;
      if (rOn && pOn) both += 1;
      if (rOn || pOn) either += 1;
      if (rOn && !pOn) {
        renderedOutside += 1;
        const [px, py] = ctx.alignment.toPose(x + 0.5, y + 0.5);
        if (sampleOutsideDistGuide(ctx, px, py) > AUDIT_OVERFLOW_TOLERANCE_PX) {
          sigOverflow[at] = 1;
        }
      } else if (pOn && !rOn) {
        poseUncovered += 1;
      }
    }
  }

  const silhouetteIoU = either > 0 ? both / either : 1;
  const overflowShare = renderedCount > 0 ? renderedOutside / renderedCount : 0;
  const missingShare = poseCount > 0 ? poseUncovered / poseCount : 0;

  // Attribute overflow pixels outside the template character silhouette to their nearest non-hidden character slot.
  // Non-character template pixels (e.g. mounts/effects) take sentinel 0xffff so their overflow is never blamed on rider limbs.
  const NON_CHARACTER_OWNER = 0xffff;
  const owner = new Uint16Array(total);
  const { slotAt } = ctx.frame;
  const { slotToRegion } = ctx;
  const auditedRegions = new Set<string>();
  for (let at = 0; at < total; at += 1) {
    if (!ctx.solidMask.bits[at]) continue;
    if (!ctx.characterMask.bits[at]) {
      owner[at] = NON_CHARACTER_OWNER;
      continue;
    }
    const slotId = slotAt[at];
    const region = slotToRegion.get(slotId);
    if (!region || hiddenRegions?.has(region)) continue;
    owner[at] = slotId;
    auditedRegions.add(region);
  }

  let unownedOverflow = 0;
  for (let at = 0; at < total; at += 1) {
    if (sigOverflow[at] === 1 && owner[at] === 0) unownedOverflow += 1;
  }

  if (unownedOverflow > 0) {
    let frontier = new Int32Array(total);
    let nextFrontier = new Int32Array(total);
    let fLen = 0;
    for (let y = 0; y < height; y += 1) {
      const row = y * width;
      for (let x = 0; x < width; x += 1) {
        const at = row + x;
        if (!owner[at]) continue;
        if (
          (x > 0 && !owner[at - 1])
          || (x + 1 < width && !owner[at + 1])
          || (y > 0 && !owner[at - width])
          || (y + 1 < height && !owner[at + width])
        ) {
          frontier[fLen++] = at;
        }
      }
    }
    const cardinal: ReadonlyArray<[number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const diagonal: ReadonlyArray<[number, number]> = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
    while (fLen > 0 && unownedOverflow > 0) {
      let nLen = 0;
      for (const offsets of [cardinal, diagonal]) {
        for (let i = 0; i < fLen; i += 1) {
          const at = frontier[i];
          const x = at % width, y = (at - x) / width;
          const slotId = owner[at];
          for (let k = 0; k < offsets.length; k += 1) {
            const nx = x + offsets[k][0], ny = y + offsets[k][1];
            if (nx < 0 || ny < 0 || nx >= width || ny >= height) continue;
            const next = ny * width + nx;
            if (owner[next]) continue;
            owner[next] = slotId;
            if (sigOverflow[next] === 1) unownedOverflow -= 1;
            nextFrontier[nLen++] = next;
          }
        }
      }
      const swap = frontier;
      frontier = nextFrontier;
      nextFrontier = swap;
      fLen = nLen;
    }
  }

  type RegionAcc = {
    expectedPixels: number;
    coveredPixels: number;
    renderedInSlot: number;
    externalOverflow: number;
    overflowPixels: number;
    strictColorSum: number;
    strictColorCount: number;
    allColorSum: number;
    allColorCount: number;
  };
  const stats = new Map<string, RegionAcc>();
  const accOf = (regionName: string): RegionAcc => {
    let entry = stats.get(regionName);
    if (!entry) {
      entry = {
        expectedPixels: 0,
        coveredPixels: 0,
        renderedInSlot: 0,
        externalOverflow: 0,
        overflowPixels: 0,
        strictColorSum: 0,
        strictColorCount: 0,
        allColorSum: 0,
        allColorCount: 0,
      };
      stats.set(regionName, entry);
    }
    return entry;
  };
  for (const regionName of auditedRegions) accOf(regionName);

  const poseW = ctx.drawn.width;
  const poseH = ctx.drawn.height;

  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const at = row + x;
      const inChar = ctx.characterMask.bits[at] === 1;
      const slotRegion = inChar ? slotToRegion.get(slotAt[at]) : undefined;
      const activeSlotRegion = slotRegion && !hiddenRegions?.has(slotRegion) ? slotRegion : undefined;
      const rOn = renderedBits[at] === 1;
      const pOn = poseBits[at] === 1;

      if (activeSlotRegion) {
        const acc = accOf(activeSlotRegion);
        if (pOn) {
          acc.expectedPixels += 1;
          if (rOn) acc.coveredPixels += 1;
        }
        if (rOn) {
          acc.renderedInSlot += 1;
          if (sigOverflow[at] === 1) acc.overflowPixels += 1;
          if (pOn) {
            const [px, py] = ctx.alignment.toPose(x + 0.5, y + 0.5);
            const [pr, pg, pb] = samplePoseRgb(ctx, px, py);
            const dr = rendered.rgba[at * 4] - pr;
            const dg = rendered.rgba[at * 4 + 1] - pg;
            const db = rendered.rgba[at * 4 + 2] - pb;
            const delta = Math.sqrt((dr * dr + dg * dg + db * db) / 3);
            acc.allColorSum += delta;
            acc.allColorCount += 1;
            const ix = Math.max(0, Math.min(poseW - 1, Math.floor(px)));
            const iy = Math.max(0, Math.min(poseH - 1, Math.floor(py)));
            if (rendered.rgba[at * 4 + 3] >= 220 && ctx.insideDepth[iy * poseW + ix] >= 2) {
              acc.strictColorSum += delta;
              acc.strictColorCount += 1;
            }
          }
        }
      } else if (sigOverflow[at] === 1 && owner[at] > 0) {
        const nearestRegion = slotToRegion.get(owner[at]);
        if (nearestRegion && !hiddenRegions?.has(nearestRegion)) {
          const acc = accOf(nearestRegion);
          acc.overflowPixels += 1;
          acc.externalOverflow += 1;
        }
      }
    }
  }

  const scored: Array<{ item: SlotPoseDeviation; rank: number; score: number }> = [];
  for (const [regionName, acc] of stats) {
    const totalRendered = acc.renderedInSlot + acc.externalOverflow;
    const overflowRatio = totalRendered > 0 ? acc.overflowPixels / totalRendered : 0;
    const coverageRatio = acc.expectedPixels > 0 ? acc.coveredPixels / acc.expectedPixels : 1;
    const colorCount = acc.strictColorCount > 0 ? acc.strictColorCount : acc.allColorCount;
    const meanColorDelta = colorCount > 0
      ? Math.min(255, (acc.strictColorCount > 0 ? acc.strictColorSum : acc.allColorSum) / colorCount)
      : 0;

    const overflowHigh = acc.overflowPixels >= AUDIT_MIN_OVERFLOW_HIGH_PX && overflowRatio >= AUDIT_OVERFLOW_HIGH;
    const overflowWarn = !overflowHigh && acc.overflowPixels >= AUDIT_MIN_OVERFLOW_WARN_PX && overflowRatio >= AUDIT_OVERFLOW_WARN;
    const missingHigh = acc.expectedPixels >= AUDIT_MIN_EXPECTED_PX && coverageRatio <= AUDIT_COVERAGE_HIGH;
    const missingWarn = !missingHigh && acc.expectedPixels >= AUDIT_MIN_EXPECTED_PX && coverageRatio <= AUDIT_COVERAGE_WARN;
    const colorHigh = colorCount >= AUDIT_MIN_COLOR_PX && meanColorDelta >= AUDIT_COLOR_HIGH;
    const colorWarn = !colorHigh && colorCount >= AUDIT_MIN_COLOR_PX && meanColorDelta >= AUDIT_COLOR_WARN;

    const overflowScore = acc.overflowPixels >= AUDIT_MIN_OVERFLOW_WARN_PX ? overflowRatio / AUDIT_OVERFLOW_HIGH : 0;
    const missingScore = acc.expectedPixels >= AUDIT_MIN_EXPECTED_PX ? (1 - coverageRatio) / (1 - AUDIT_COVERAGE_HIGH) : 0;
    const colorScore = colorCount >= AUDIT_MIN_COLOR_PX ? meanColorDelta / AUDIT_COLOR_HIGH : 0;

    let severity: PoseDeviationSeverity = 'ok';
    let reason = '';
    if (overflowHigh || missingHigh || colorHigh) {
      severity = 'high';
      const candidates: Array<{ score: number; reason: string }> = [];
      if (overflowHigh) candidates.push({ score: overflowScore, reason: '轮廓超出同姿势图' });
      if (missingHigh) candidates.push({ score: missingScore, reason: '该部位缺失' });
      if (colorHigh) candidates.push({ score: colorScore, reason: '色彩细节偏离同姿势图' });
      candidates.sort((a, b) => b.score - a.score);
      reason = candidates[0].reason;
    } else if (overflowWarn || missingWarn || colorWarn) {
      severity = 'warn';
      const candidates: Array<{ score: number; reason: string }> = [];
      if (overflowWarn) candidates.push({ score: overflowScore, reason: '轮廓超出同姿势图' });
      if (missingWarn) candidates.push({ score: missingScore, reason: '该部位缺失' });
      if (colorWarn) candidates.push({ score: colorScore, reason: '色彩细节偏离同姿势图' });
      candidates.sort((a, b) => b.score - a.score);
      reason = candidates[0].reason;
    }

    const rank = severity === 'high' ? 2 : severity === 'warn' ? 1 : 0;
    const score = Math.max(overflowScore, missingScore, colorScore) + 0.1 * (overflowScore + missingScore + colorScore);
    scored.push({
      item: {
        regionName,
        overflowRatio,
        meanColorDelta: Math.min(255, Math.max(0, meanColorDelta)),
        coverageRatio,
        severity,
        reason,
        expectedPixels: acc.expectedPixels,
        overflowPixels: acc.overflowPixels,
      },
      rank,
      score,
    });
  }

  scored.sort((a, b) => (
    b.rank - a.rank
    || b.score - a.score
    || a.item.regionName.localeCompare(b.item.regionName)
  ));

  return {
    silhouetteIoU,
    overflowShare,
    missingShare,
    parts: scored.map((entry) => entry.item),
  };
}

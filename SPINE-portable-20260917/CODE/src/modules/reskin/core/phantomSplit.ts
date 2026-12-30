// Stage 5: Phantom Avatar 2D Hybrid UV / Completion Splitter (`V_ref × G_match`),
// 90°-Rotated Sobel Contour Tangent & 2×2 Structure-Tensor Orientation Matcher,
// Adjacent-Strip Boundary Separation Verifier, and Conservative Non-Deletion Fallback.
// Pure CPU module: zero DOM/WebGL imports and zero bare npm specifiers.

import type { StaticTemplate, TemplateAtlasRegion } from '../../template-index/staticTemplateContracts.ts';
import { refString, type SkelAttachment, type SkelDoc, type SkelMesh, type SkelRegion } from '../skel/codec.ts';
import {
  createSkeletonEvaluator,
  evaluateSpineCurvePercent,
  resolveLinkedMeshParent,
  skelAnimationDuration,
  type BoneWorld,
} from '../skel/evaluator.ts';
import { meshWorldPoints, setupWorldTransforms } from '../skel/pose.ts';
import { writePartIntoPage } from './atlasPage.ts';
import { parseAtlasText, repackAtlas, writeAtlasText } from './atlasWrite.ts';
import { extractMeshBoneChain } from './clothChains.ts';
import type { PartPlacement, RgbaImage, SheetPlan } from './contracts.ts';
import {
  harmonizeTextureOklab,
  type HarmonizeTextureOklabOptions,
  type TargetOklchPaletteInput,
} from './effectHarmonizer.ts';
import { freePlacement, freeSheetMaxCount } from './freePart.ts';
import { channelDistance, cloneImage, createImage, parseHexColor, premultiply } from './image.ts';
import {
  FREE_MAX_SLOTS_PER_SHEET,
  FREE_MIN_SCALE,
  FREE_MIN_SHORT_SIDE,
  pickBackgroundColor,
  planSheets,
  type PlanSheetsOptions,
  type SheetPartSize,
} from './sheet.ts';
import { buildPhantomSubtreeSlotLabels, LABEL_BAND_PX, sanitizeSlotLabel } from './slotLabels.ts';

export interface PhantomSplitThresholds {
  visHigh: number;
  visMid: number;
  minActiveMaxVis: number;
  minForegroundCoverage: number;
  minTangentCosine: number;
  minBoundarySeparation: number;
  edgeDilatePx: number;
}

export const DEFAULT_PHANTOM_SPLIT_THRESHOLDS: PhantomSplitThresholds = {
  visHigh: 0.70,
  visMid: 0.45,
  minActiveMaxVis: 0.02,
  minForegroundCoverage: 0.82,
  minTangentCosine: 0.65,
  minBoundarySeparation: 0.18,
  edgeDilatePx: 10,
};

export function resolvePhantomSplitThresholds(
  overrides?: Partial<PhantomSplitThresholds> | null,
): PhantomSplitThresholds {
  return {
    ...DEFAULT_PHANTOM_SPLIT_THRESHOLDS,
    ...(overrides ?? {}),
  };
}

export type PhantomPartRoute =
  | 'uv_backproject'
  | 'uv_directional_complete'
  | 'completion_sheet'
  | 'preserve_or_harmonize';

export interface FootprintBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  cx: number;
  cy: number;
  count: number;
}

export interface PhantomAdjacentStripBorder {
  neighborRegionName: string;
  /** True when the neighbor strip's driving bones swing/move independently across animations. */
  movesIndependently: boolean;
  /** Neighbor strip's projected footprint mask (`poseImage.width * poseImage.height`, `1` = inside neighbor). */
  neighborFootprintMask?: Uint8Array;
  neighborBounds?: FootprintBox;
  /** Optional explicit shared border sample points & unit normals pointing from this strip toward neighbor. */
  sharedBorderPoints?: ReadonlyArray<{ x: number; y: number; nx: number; ny: number }>;
}

export interface EvaluatePhantomStripGeometryInput {
  regionName: string;
  poseImage: RgbaImage;
  /** Projected footprint mask (`poseImage.width * poseImage.height`, `1` = inside this region's projection). */
  footprintMask: Uint8Array;
  /** Unoccluded subset of `footprintMask` (`1` = visible in reference pose); defaults to `footprintMask`. */
  visibleFootprintMask?: Uint8Array;
  /** Optional precomputed tight pixel bounds of `footprintMask` to avoid full-canvas scans on 2K/4K images. */
  footprintBounds?: FootprintBox;
  visibleFootprintBounds?: FootprintBox;
  /**
   * Expected strip major flow axis in `poseImage` pixel coordinates (Y-down):
   * either a 2D direction vector `[dx, dy]` or an ordered root-to-tip polyline `[[x0,y0], [x1,y1], ...]`.
   */
  axisInImage?: [number, number] | ReadonlyArray<[number, number]>;
  /** Whether this part is an elongated/multi-bone directional strip (defaults to `true` when called directly). */
  isDirectionalStrip?: boolean;
  /** Neighboring strips for shared-border separation checking. */
  adjacentStrips?: readonly PhantomAdjacentStripBorder[];
  /** Optional binary foreground mask on `poseImage` (`1` = painted foreground, `0` = empty background). */
  poseForegroundMask?: Uint8Array;
  /** Optional explicit studio background hex if `poseImage` is unmatted opaque RGB. */
  backgroundHex?: string;
  thresholds?: Partial<PhantomSplitThresholds>;
}

export interface PhantomStripGeometryMatchResult {
  regionName: string;
  gMatch: 'high' | 'low';
  isDirectionalStrip: boolean;
  foregroundCoverage: number;
  /** Gradient-weighted undirected cosine `|cos(theta)|` of 90°-rotated Sobel contour tangent `(-gy, gx)` vs strip axis. */
  sobelTangentCosine: number;
  /** Undirected cosine `|cos(theta)|` of 2×2 Structure Tensor `[Jxx, Jxy; Jxy, Jyy]` minimum-eigenvector vs strip axis. */
  tensorTangentCosine: number;
  /** Effective tangent alignment score tested against `thresholds.minTangentCosine`. */
  effectiveTangentCosine: number;
  /** Anisotropy `(lambdaMax - lambdaMin) / (lambdaMax + lambdaMin + eps)` in `[0, 1]`. */
  tensorCoherence: number;
  /** Accumulated 2×2 structure tensor components & extracted minimum-eigenvalue tangent unit vector. */
  structureTensor: {
    jxx: number;
    jxy: number;
    jyy: number;
    tangentDir: [number, number];
  };
  /** Minimum boundary separation score across all independently-moving adjacent strips (`1` when none share a border). */
  boundarySeparation: number;
  neighborSeparations: Array<{
    neighborRegionName: string;
    separation: number;
    borderSamples: number;
  }>;
  failReasons: Array<'low_foreground_coverage' | 'tangent_misaligned' | 'fused_adjacent_strip'>;
}

export interface PhantomRegionVisibilityInput {
  vRef?: number;
  vMax?: number;
  referenceVisibility?: number;
  /** Direct compatibility with Stage 2 `RegionVisibilityProfile` from `trackViewport.ts`. */
  idleVisibility?: number;
  maxVisibility?: number;
  maxAnimation?: string;
  maxTimeSeconds?: number;
  peakFrame?: { animation: string; timeSeconds: number } | null;
}

export interface PhantomRegionVisibilityStats {
  vRef: number;
  vMax: number;
  confirmed: boolean;
  maxAnimation?: string;
  maxTimeSeconds?: number;
}

export interface PhantomSeamSelfCheckResult {
  passed: boolean;
  filledRatio: number;
  seamGradientJump: number;
  interiorGradientBaseline: number;
  maxAllowedJump: number;
}

export interface PhantomRegionDecision {
  regionName: string;
  route: PhantomPartRoute;
  vRef: number;
  vMax: number;
  gMatch: 'high' | 'low';
  geometry: PhantomStripGeometryMatchResult | null;
  seamSelfCheck: PhantomSeamSelfCheckResult | null;
  demotedFromDirectionalComplete: boolean;
  reason: string;
}

export interface PhantomTrackViewportLike {
  canvasWidth: number;
  canvasHeight: number;
  padding?: number;
  scale: number;
  tx: number;
  ty: number;
  worldToImage: [number, number, number, number, number, number];
}

export interface PlanAndExtractPhantomAvatarInput {
  doc: SkelDoc;
  template?: StaticTemplate | null;
  /** Original straight-alpha textures keyed by `regionName`. */
  originals: ReadonlyMap<string, RgbaImage>;
  /** 2K (or arbitrary resolution) unobstructed phantom reference pose image. */
  phantomPoseImage: RgbaImage;
  /** Optional explicit set/list of phantom region names; auto-detected from phantom bone subtree when omitted. */
  phantomRegions?: ReadonlySet<string> | readonly string[];
  /** Optional explicit set/list of phantom slot indices; auto-detected when omitted. */
  phantomSlots?: ReadonlySet<number> | readonly number[];
  /** Optional phantom root bone index or name (e.g. `38` / `'bone195'` on `502 魔神司马懿`). */
  phantomRootBone?: number | string;
  /** Reference pose animation name (defaults to `'idle'` or first animation). */
  referenceAnimation?: string;
  /** Reference pose timestamp in seconds (defaults to `0`). */
  referenceTimeSeconds?: number;
  /** Optional pre-frozen `CanonicalTrackViewport` matching `phantomPoseImage`. */
  viewport?: PhantomTrackViewportLike | null;
  /** Optional precomputed per-region visibility (`V_ref`, `V_max`); computed via reverse-DrawOrder transmittance when omitted. */
  visibilityByRegion?: ReadonlyMap<string, PhantomRegionVisibilityInput> | Record<string, PhantomRegionVisibilityInput>;
  /** Optional explicit directional-strip classification overrides by `regionName`. */
  stripRegionOverrides?: ReadonlyMap<string, boolean> | Record<string, boolean>;
  /** Optional background color for `completionSheets` (auto-picked when omitted) and unmatted pose keying. */
  sheetBackgroundHex?: string;
  poseBackgroundHex?: string;
  /** Optional semantic / user-overridden slot labels for `completionSheets`. */
  slotLabels?: ReadonlyMap<string, string> | Readonly<Record<string, string>> | null;
  /** Optional `planSheets()` options override for `completionSheets`. */
  planSheetsOptions?: PlanSheetsOptions;
  maxCompletionSheets?: number;
  /** Optional target OKLCh palette to locally harmonize `'preserve_or_harmonize'` fallback textures. */
  targetPalette?: TargetOklchPaletteInput | null;
  harmonizeOptions?: HarmonizeTextureOklabOptions;
  /** Configurable split thresholds (accepts partial overrides over `DEFAULT_PHANTOM_SPLIT_THRESHOLDS`). */
  thresholds?: Partial<PhantomSplitThresholds>;
  /** Maximum allowed seam gradient jump for Route 2 (`uv_directional_complete`) self-check (default `0.18`). */
  maxSeamGradientJump?: number;
}

export interface PhantomAvatarSplitPlanResult {
  thresholds: PhantomSplitThresholds;
  viewport: PhantomTrackViewportLike;
  referenceAnimation: string;
  referenceTimeSeconds: number;
  phantomSlots: number[];
  phantomRegions: string[];
  decisions: Map<string, PhantomRegionDecision>;
  /** High/mid-visibility textures extracted directly into original UV envelopes (0 mesh vertex/deform edits). */
  uvExtractedTextures: Map<string, RgbaImage>;
  /** Regions routed to independent AI completion sheet generation. */
  completionRegions: string[];
  /** Real `planSheets()` layout plans for `completionRegions`. */
  completionSheets: SheetPlan[];
  /** Free-shape padded placements (`PartPlacement`) used for `completionRegions`. */
  completionPlacements: Record<string, PartPlacement>;
  /** Regions with `V_max <= minActiveMaxVis` or unconfirmed visibility: NEVER deleted; retained or harmonized. */
  preservedOrHarmonizedRegions: string[];
  /** Safe textures for `preservedOrHarmonizedRegions` (harmonized when `targetPalette` is provided, else cloned originals). */
  preservedTextures: Map<string, RgbaImage>;
  /** Combined map of all ready non-completion textures (`uvExtractedTextures` + `preservedTextures`). */
  readyTextures: Map<string, RgbaImage>;
}

const SLOT_COLOR_TIMELINE = 1;
const SLOT_TWO_COLOR_TIMELINE = 2;
const PHANTOM_BONE_RE = /(?:^|[_/\d-])(?:kl|kulou|skull|moshe|phantom|faxing|faxiang|ghost)(?:$|[_/\d-])/iu;
const EXPLICIT_STRIP_NAME_RE = /(?:^|[_/\d-])(?:fa\d*|hair|piaodai|yidai|dai\d*|ribbon|sash|yixiu|xiu\d*|cape|pifeng|strand)(?:$|[_/\d-])/iu;
const CORE_BODY_HEAD_NAME_RE = /(?:^|_)(?:kl_3|kl_4|kl_tou|kl_shenti|tou|head|lian|face|shenti|torso|body|xiong)(?:$|_)/iu;

function isReadonlyMap<V>(
  mapOrRecord: ReadonlyMap<string, V> | Record<string, V>,
): mapOrRecord is ReadonlyMap<string, V> {
  return 'get' in mapOrRecord && typeof mapOrRecord.get === 'function';
}

function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

function normalizeVec(dx: number, dy: number): [number, number] | null {
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return null;
  return [dx / len, dy / len];
}

function detectPoseForegroundMask(poseImage: RgbaImage, backgroundHex?: string): Uint8Array {
  const { width, height, rgba } = poseImage;
  const total = width * height;
  const mask = new Uint8Array(total);

  let hasTransparent = false;
  for (let i = 3; i < rgba.length; i += 16) {
    if (rgba[i] < 240) {
      hasTransparent = true;
      break;
    }
  }
  if (hasTransparent && !backgroundHex) {
    for (let p = 0; p < total; p += 1) {
      if (rgba[p * 4 + 3] >= 64) mask[p] = 1;
    }
    return mask;
  }

  let bg: [number, number, number] | null = backgroundHex ? parseHexColor(backgroundHex) : null;
  if (!bg && width >= 16 && height >= 16) {
    const rs: number[] = [];
    const gs: number[] = [];
    const bs: number[] = [];
    const stepX = Math.max(1, Math.floor(width / 24));
    const stepY = Math.max(1, Math.floor(height / 24));
    const sample = (x: number, y: number) => {
      const idx = (y * width + x) * 4;
      if (rgba[idx + 3] < 200) return;
      rs.push(rgba[idx]);
      gs.push(rgba[idx + 1]);
      bs.push(rgba[idx + 2]);
    };
    for (let x = 0; x < width; x += stepX) {
      sample(x, 0);
      sample(x, height - 1);
    }
    for (let y = 1; y < height - 1; y += stepY) {
      sample(0, y);
      sample(width - 1, y);
    }
    if (rs.length >= 8) {
      rs.sort((a, b) => a - b);
      gs.sort((a, b) => a - b);
      bs.sort((a, b) => a - b);
      const mid = rs.length >> 1;
      const cand: [number, number, number] = [rs[mid], gs[mid], bs[mid]];
      let uniform = 0;
      for (let i = 0; i < rs.length; i += 1) {
        if (Math.max(Math.abs(rs[i] - cand[0]), Math.abs(gs[i] - cand[1]), Math.abs(bs[i] - cand[2])) <= 24) {
          uniform += 1;
        }
      }
      if (uniform >= rs.length * 0.72) bg = cand;
    }
  }

  for (let p = 0; p < total; p += 1) {
    const idx = p * 4;
    if (rgba[idx + 3] < 64) continue;
    if (bg && channelDistance(rgba, idx, bg) <= 28) continue;
    mask[p] = 1;
  }
  return mask;
}

function isPolylineAxis(
  axis: [number, number] | ReadonlyArray<[number, number]> | undefined,
): axis is ReadonlyArray<[number, number]> {
  return Array.isArray(axis) && axis.length > 0 && Array.isArray(axis[0]);
}

function pcaMajorAxisOfMask(mask: Uint8Array, width: number, height: number): [number, number] {
  let count = 0;
  let sumX = 0;
  let sumY = 0;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (!mask[row + x]) continue;
      count += 1;
      sumX += x + 0.5;
      sumY += y + 0.5;
    }
  }
  if (count < 2) return [0, 1];
  const cx = sumX / count;
  const cy = sumY / count;
  let cxx = 0;
  let cxy = 0;
  let cyy = 0;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (!mask[row + x]) continue;
      const dx = x + 0.5 - cx;
      const dy = y + 0.5 - cy;
      cxx += dx * dx;
      cxy += dx * dy;
      cyy += dy * dy;
    }
  }
  const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  return [Math.cos(angle), Math.sin(angle)];
}

function resolveAxisAtPixel(
  x: number,
  y: number,
  segments: ReadonlyArray<{ p0: [number, number]; p1: [number, number]; dir: [number, number] }> | null,
  fallbackDir: [number, number],
): [number, number] {
  if (!segments || !segments.length) return fallbackDir;
  if (segments.length === 1) return segments[0].dir;
  let bestDir = segments[0].dir;
  let bestDist2 = Infinity;
  for (const seg of segments) {
    const vx = seg.p1[0] - seg.p0[0];
    const vy = seg.p1[1] - seg.p0[1];
    const len2 = vx * vx + vy * vy || 1;
    const t = clamp(((x - seg.p0[0]) * vx + (y - seg.p0[1]) * vy) / len2, 0, 1);
    const px = seg.p0[0] + t * vx;
    const py = seg.p0[1] + t * vy;
    const d2 = (x - px) ** 2 + (y - py) ** 2;
    if (d2 < bestDist2) {
      bestDist2 = d2;
      bestDir = seg.dir;
    }
  }
  return bestDir;
}

/**
 * Multi-channel 3×3 Sobel gradient `(gx, gy)` at pixel `(x, y)` in `poseImage`.
 * Selects the strongest channel among premultiplied `{R, G, B, A}` so both luminance strokes,
 * isoluminant chromatic edges, and alpha silhouette contours produce accurate gradients.
 */
export function computeSobelGradientAt(image: RgbaImage, x: number, y: number): [number, number] {
  const { width, height, rgba } = image;
  const sampleChannel = (px: number, py: number, ch: number): number => {
    const cx = clamp(px, 0, width - 1);
    const cy = clamp(py, 0, height - 1);
    const idx = (cy * width + cx) * 4;
    const a = rgba[idx + 3] / 255;
    if (ch === 3) return a;
    return (rgba[idx + ch] / 255) * a;
  };

  let bestGx = 0;
  let bestGy = 0;
  let bestMag2 = -1;

  for (let ch = 0; ch < 4; ch += 1) {
    const tl = sampleChannel(x - 1, y - 1, ch);
    const tc = sampleChannel(x, y - 1, ch);
    const tr = sampleChannel(x + 1, y - 1, ch);
    const ml = sampleChannel(x - 1, y, ch);
    const mr = sampleChannel(x + 1, y, ch);
    const bl = sampleChannel(x - 1, y + 1, ch);
    const bc = sampleChannel(x, y + 1, ch);
    const br = sampleChannel(x + 1, y + 1, ch);

    const gx = (-tl + tr - 2 * ml + 2 * mr - bl + br) * 0.125;
    const gy = (-tl - 2 * tc - tr + bl + 2 * bc + br) * 0.125;
    const mag2 = gx * gx + gy * gy;
    if (mag2 > bestMag2) {
      bestMag2 = mag2;
      bestGx = gx;
      bestGy = gy;
    }
  }

  return [bestGx, bestGy];
}

/** Rotates a 2D Sobel gradient `(gx, gy)` by +90° into the local contour tangent `(-gy, gx)`. */
export function rotateSobelGradientToTangent(gx: number, gy: number): [number, number] {
  return [-gy, gx];
}

/**
 * Computes the principal stripe flow tangent direction (minimum-eigenvalue unit eigenvector)
 * and anisotropy coherence of a symmetric 2×2 Structure Tensor `[jxx, jxy; jxy, jyy]`.
 */
export function solveStructureTensorMinimumEigenvector(
  jxx: number,
  jxy: number,
  jyy: number,
): { tangentDir: [number, number]; coherence: number; lambdaMax: number; lambdaMin: number } {
  const trace = jxx + jyy;
  const diff = jxx - jyy;
  const delta = Math.hypot(diff, 2 * jxy);
  const lambdaMax = 0.5 * (trace + delta);
  const lambdaMin = Math.max(0, 0.5 * (trace - delta));
  const coherence = trace > 1e-10 ? clamp(delta / trace, 0, 1) : 0;
  // Principal gradient eigenvector angle is 0.5 * atan2(2 * jxy, jxx - jyy);
  // minimum-eigenvalue tangent eigenvector is rotated by +90°: (-sin(phi), cos(phi)).
  const phiGrad = 0.5 * Math.atan2(2 * jxy, diff);
  const tangentDir: [number, number] = [-Math.sin(phiGrad), Math.cos(phiGrad)];
  return { tangentDir, coherence, lambdaMax, lambdaMin };
}

function computeMaskBounds(mask: Uint8Array, width: number, height: number): FootprintBox {
  let minX = width;
  let minY = height;
  let maxX = -1;
  let maxY = -1;
  let sx = 0;
  let sy = 0;
  let count = 0;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      if (!mask[row + x]) continue;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      sx += x;
      sy += y;
      count += 1;
    }
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    cx: count > 0 ? sx / count : width * 0.5,
    cy: count > 0 ? sy / count : height * 0.5,
    count,
  };
}

function extractSharedBorderSamples(
  footprintA: Uint8Array,
  footprintB: Uint8Array,
  width: number,
  height: number,
  searchRadius = 3,
  boundsA?: FootprintBox,
  boundsB?: FootprintBox,
): Array<{ x: number; y: number; nx: number; ny: number }> {
  const bA = boundsA ?? computeMaskBounds(footprintA, width, height);
  const bB = boundsB ?? computeMaskBounds(footprintB, width, height);
  if (!bA.count || !bB.count) return [];
  if (
    bA.maxX + searchRadius < bB.minX
    || bB.maxX + searchRadius < bA.minX
    || bA.maxY + searchRadius < bB.minY
    || bB.maxY + searchRadius < bA.minY
  ) {
    return [];
  }

  const globalNormal = normalizeVec(bB.cx - bA.cx, bB.cy - bA.cy) ?? [1, 0];
  const samples: Array<{ x: number; y: number; nx: number; ny: number }> = [];

  const x0 = Math.max(0, bA.minX, bB.minX - searchRadius);
  const x1 = Math.min(width - 1, bA.maxX, bB.maxX + searchRadius);
  const y0 = Math.max(0, bA.minY, bB.minY - searchRadius);
  const y1 = Math.min(height - 1, bA.maxY, bB.maxY + searchRadius);
  if (x1 < x0 || y1 < y0) return [];

  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const at = y * width + x;
      if (footprintA[at] !== 1) continue;

      let onARim = false;
      for (let oy = -1; oy <= 1 && !onARim; oy += 1) {
        const ny = y + oy;
        for (let ox = -1; ox <= 1; ox += 1) {
          if (ox === 0 && oy === 0) continue;
          const nx = x + ox;
          if (nx < 0 || ny < 0 || nx >= width || ny >= height || !footprintA[ny * width + nx]) {
            onARim = true;
            break;
          }
        }
      }
      if (!onARim) continue;

      let nearBx = 0;
      let nearBy = 0;
      let nearBCount = 0;
      for (let oy = -searchRadius; oy <= searchRadius; oy += 1) {
        const ny = y + oy;
        if (ny < 0 || ny >= height) continue;
        for (let ox = -searchRadius; ox <= searchRadius; ox += 1) {
          const nx = x + ox;
          if (nx < 0 || nx >= width) continue;
          if (footprintB[ny * width + nx]) {
            nearBx += ox;
            nearBy += oy;
            nearBCount += 1;
          }
        }
      }
      if (!nearBCount) continue;
      const localN = normalizeVec(nearBx, nearBy) ?? globalNormal;
      samples.push({ x, y, nx: localN[0], ny: localN[1] });
    }
  }

  if (samples.length <= 240) return samples;
  const stride = Math.ceil(samples.length / 240);
  return samples.filter((_, idx) => idx % stride === 0);
}

function measureBorderSeparationScore(
  poseImage: RgbaImage,
  poseForegroundMask: Uint8Array,
  borderSamples: ReadonlyArray<{ x: number; y: number; nx: number; ny: number }>,
): number {
  if (!borderSamples.length) return 1;
  const { width, height, rgba } = poseImage;
  const sampleRgba = (fx: number, fy: number): [number, number, number, number, number] => {
    const px = clamp(Math.round(fx), 0, width - 1);
    const py = clamp(Math.round(fy), 0, height - 1);
    const p = py * width + px;
    const idx = p * 4;
    const fg = poseForegroundMask[p];
    const effAlpha = fg ? rgba[idx + 3] / 255 : 0;
    return [rgba[idx] / 255, rgba[idx + 1] / 255, rgba[idx + 2] / 255, effAlpha, px + py * width];
  };

  let scoreSum = 0;
  for (const s of borderSamples) {
    // 1. Alpha / background gap valley across the shared border normal
    let minAlpha = 1;
    let maxNormalGrad = 0;
    const [rNeg, gNeg, bNeg, aNeg] = sampleRgba(s.x - 3 * s.nx, s.y - 3 * s.ny);
    const [rPos, gPos, bPos, aPos] = sampleRgba(s.x + 3 * s.nx, s.y + 3 * s.ny);
    const midR = 0.5 * (rNeg + rPos);
    const midG = 0.5 * (gNeg + gPos);
    const midB = 0.5 * (bNeg + bPos);
    let maxLineContrast = 0;

    for (let step = -2; step <= 2; step += 1) {
      const sx = clamp(Math.round(s.x + step * s.nx), 0, width - 1);
      const sy = clamp(Math.round(s.y + step * s.ny), 0, height - 1);
      const [r0, g0, b0, a0] = sampleRgba(sx, sy);
      if (a0 < minAlpha) minAlpha = a0;

      const lineDiff = Math.max(Math.abs(r0 - midR), Math.abs(g0 - midG), Math.abs(b0 - midB));
      if (lineDiff > maxLineContrast) maxLineContrast = lineDiff;

      const [gx, gy] = computeSobelGradientAt(poseImage, sx, sy);
      const normalGrad = Math.abs(gx * s.nx + gy * s.ny);
      if (normalGrad > maxNormalGrad) maxNormalGrad = normalGrad;
    }

    const alphaGapScore = 1 - minAlpha;
    const crossStepScore = (aNeg > 0.2 && aPos > 0.2)
      ? Math.max(Math.abs(rNeg - rPos), Math.abs(gNeg - gPos), Math.abs(bNeg - bPos)) * 1.8
      : alphaGapScore;
    const outlineValleyScore = maxLineContrast * 2.2;
    const gradRidgeScore = maxNormalGrad * 2.6;

    scoreSum += clamp(Math.max(alphaGapScore, crossStepScore, outlineValleyScore, gradRidgeScore), 0, 1);
  }

  return scoreSum / borderSamples.length;
}

/**
 * Evaluates whether the generated phantom pose image matches a strip's geometry & directional structure:
 * 1. Foreground coverage inside the visible footprint (`>= minForegroundCoverage`).
 * 2. 90°-rotated Sobel contour tangent `(-gy, gx)` AND 2×2 Structure Tensor `[Jxx, Jxy; Jxy, Jyy]`
 *    minimum-eigenvector alignment (`|cos(theta)| >= minTangentCosine`) against the strip's bone-chain / UV major axis.
 * 3. Shared-border separation (`>= minBoundarySeparation`) against adjacent strips whose bones move independently,
 *    preventing multiple hair bones fused into 1 solid featureless cape block from tearing during animation.
 */
export function evaluatePhantomStripGeometryMatch(
  input: EvaluatePhantomStripGeometryInput,
): PhantomStripGeometryMatchResult {
  const thresholds = resolvePhantomSplitThresholds(input.thresholds);
  const { poseImage, footprintMask } = input;
  const visibleMask = input.visibleFootprintMask ?? footprintMask;
  const isDirectionalStrip = input.isDirectionalStrip ?? true;
  const fgMask = input.poseForegroundMask ?? detectPoseForegroundMask(poseImage, input.backgroundHex);

  const { width, height } = poseImage;
  const fpBounds = input.footprintBounds ?? computeMaskBounds(footprintMask, width, height);

  let segments: Array<{ p0: [number, number]; p1: [number, number]; dir: [number, number] }> | null = null;
  let globalAxis: [number, number];

  if (isPolylineAxis(input.axisInImage)) {
    const pts = input.axisInImage;
    segments = [];
    for (let i = 0; i + 1 < pts.length; i += 1) {
      const dir = normalizeVec(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]);
      if (dir) segments.push({ p0: pts[i], p1: pts[i + 1], dir });
    }
    const chord = pts.length >= 2
      ? normalizeVec(pts[pts.length - 1][0] - pts[0][0], pts[pts.length - 1][1] - pts[0][1])
      : null;
    globalAxis = chord ?? segments[0]?.dir ?? pcaMajorAxisOfMask(footprintMask, width, height);
  } else if (input.axisInImage) {
    globalAxis = normalizeVec(input.axisInImage[0], input.axisInImage[1]) ?? pcaMajorAxisOfMask(footprintMask, width, height);
  } else {
    globalAxis = pcaMajorAxisOfMask(footprintMask, width, height);
  }

  let visibleCount = 0;
  let fgHitCount = 0;
  let weightedCosSum = 0;
  let gradWeightSum = 0;

  // Image-space 2×2 structure tensor
  let jxx = 0;
  let jxy = 0;
  let jyy = 0;

  // Bone-frame unwrapped 2×2 structure tensor (handles curved multi-bone hair chains cleanly!)
  let localJnn = 0;
  let localJnt = 0;
  let localJtt = 0;

  const scanY0 = Math.max(0, fpBounds.minY);
  const scanY1 = Math.min(height - 1, fpBounds.maxY);
  const scanX0 = Math.max(0, fpBounds.minX);
  const scanX1 = Math.min(width - 1, fpBounds.maxX);

  for (let y = scanY0; y <= scanY1; y += 1) {
    const row = y * width;
    for (let x = scanX0; x <= scanX1; x += 1) {
      const p = row + x;
      if (!visibleMask[p]) continue;
      visibleCount += 1;
      if (fgMask[p]) fgHitCount += 1;

      const [gx, gy] = computeSobelGradientAt(poseImage, x, y);
      const mag = Math.hypot(gx, gy);
      if (mag < 1e-4) continue;

      const [tx, ty] = rotateSobelGradientToTangent(gx, gy);
      const localAxis = resolveAxisAtPixel(x + 0.5, y + 0.5, segments, globalAxis);
      const absCos = Math.abs(tx * localAxis[0] + ty * localAxis[1]) / mag;

      weightedCosSum += mag * absCos;
      gradWeightSum += mag;

      jxx += gx * gx;
      jxy += gx * gy;
      jyy += gy * gy;

      // Express gradient in local bone basis: normal n = (-uy, ux), tangent u = (ux, uy)
      const gn = -gx * localAxis[1] + gy * localAxis[0];
      const gt = gx * localAxis[0] + gy * localAxis[1];
      localJnn += gn * gn;
      localJnt += gn * gt;
      localJtt += gt * gt;
    }
  }

  const foregroundCoverage = visibleCount > 0 ? fgHitCount / visibleCount : 0;
  const meanGradMag = visibleCount > 0 ? gradWeightSum / visibleCount : 0;
  const hasMeaningfulGradient = gradWeightSum > 1e-3 && meanGradMag > 1.5e-3;

  const globalTensor = solveStructureTensorMinimumEigenvector(jxx, jxy, jyy);
  const localTensor = solveStructureTensorMinimumEigenvector(localJnn, localJnt, localJtt);

  const sobelTangentCosine = hasMeaningfulGradient ? clamp(weightedCosSum / gradWeightSum, 0, 1) : 0;
  const rawGlobalTensorCos = Math.abs(
    globalTensor.tangentDir[0] * globalAxis[0] + globalTensor.tangentDir[1] * globalAxis[1],
  );
  // In the local unwrapped bone frame (normal=x, tangent=y), ideal bone-aligned tangent is (0, 1).
  const localUnwrappedTensorCos = Math.abs(localTensor.tangentDir[1]);
  const tensorTangentCosine = hasMeaningfulGradient
    ? clamp(segments && segments.length > 1 ? Math.max(rawGlobalTensorCos, localUnwrappedTensorCos) : rawGlobalTensorCos, 0, 1)
    : 0;
  const tensorCoherence = segments && segments.length > 1
    ? Math.max(globalTensor.coherence, localTensor.coherence)
    : globalTensor.coherence;

  const effectiveTangentCosine = hasMeaningfulGradient
    ? clamp(0.45 * sobelTangentCosine + 0.55 * tensorTangentCosine, 0, 1)
    : 0;

  let boundarySeparation = 1;
  const neighborSeparations: Array<{ neighborRegionName: string; separation: number; borderSamples: number }> = [];

  for (const neighbor of input.adjacentStrips ?? []) {
    if (!neighbor.movesIndependently) continue;
    const borderPts = neighbor.sharedBorderPoints
      ?? (neighbor.neighborFootprintMask
        ? extractSharedBorderSamples(
            visibleMask,
            neighbor.neighborFootprintMask,
            width,
            height,
            3,
            input.visibleFootprintBounds ?? (input.visibleFootprintMask ? undefined : fpBounds),
            neighbor.neighborBounds,
          )
        : []);
    if (!borderPts.length) continue;
    const sep = measureBorderSeparationScore(poseImage, fgMask, borderPts);
    neighborSeparations.push({
      neighborRegionName: neighbor.neighborRegionName,
      separation: sep,
      borderSamples: borderPts.length,
    });
    if (sep < boundarySeparation) boundarySeparation = sep;
  }

  const failReasons: Array<'low_foreground_coverage' | 'tangent_misaligned' | 'fused_adjacent_strip'> = [];
  if (foregroundCoverage < thresholds.minForegroundCoverage) {
    failReasons.push('low_foreground_coverage');
  }
  if (isDirectionalStrip && effectiveTangentCosine < thresholds.minTangentCosine) {
    failReasons.push('tangent_misaligned');
  }
  if (isDirectionalStrip && boundarySeparation < thresholds.minBoundarySeparation) {
    failReasons.push('fused_adjacent_strip');
  }

  return {
    regionName: input.regionName,
    gMatch: failReasons.length === 0 ? 'high' : 'low',
    isDirectionalStrip,
    foregroundCoverage,
    sobelTangentCosine,
    tensorTangentCosine,
    effectiveTangentCosine,
    tensorCoherence,
    structureTensor: {
      jxx,
      jxy,
      jyy,
      tangentDir: globalTensor.tangentDir,
    },
    boundarySeparation,
    neighborSeparations,
    failReasons,
  };
}

// ---- Skeleton Pose, Slot Alpha, Reverse-DrawOrder Transmittance & UV Projection Helpers ----

interface EvaluatedPhantomAttachment {
  slotIndex: number;
  regionName: string;
  blendMode: number;
  slotAlpha: number;
  original: RgbaImage;
  attachmentType: 'region' | 'mesh' | 'linkedmesh';
  boneIndex: number;
  boneChain: number[];
  worldPts: Array<[number, number]>;
  uvPts: Array<[number, number]>;
  triangles: number[];
}

function sampleSlotAlphaFromDoc(doc: SkelDoc, animationName: string | null, time: number, slotIndex: number): number {
  const setupAlpha = ((doc.slots[slotIndex]?.color ?? 0xffffffff) >>> 0 & 0xff) / 255;
  if (!animationName) return setupAlpha;
  const anim = doc.animations.find((entry) => entry.name === animationName);
  const slotEntry = anim?.slots.find((entry) => entry.slot === slotIndex);
  if (!slotEntry) return setupAlpha;

  const colorTl = slotEntry.timelines.find((tl) => tl.type === SLOT_COLOR_TIMELINE || tl.type === SLOT_TWO_COLOR_TIMELINE);
  if (!colorTl || !colorTl.frames.length) return setupAlpha;

  const frames = colorTl.frames;
  const firstTime = frames[0].values[0] as number;
  if (time < firstTime) return setupAlpha;
  const lastIdx = frames.length - 1;
  if (time >= (frames[lastIdx].values[0] as number)) {
    return (((frames[lastIdx].values[1] as number) >>> 0) & 0xff) / 255;
  }

  let idx = 0;
  for (let i = 0; i < lastIdx; i += 1) {
    if (time >= (frames[i].values[0] as number) && time < (frames[i + 1].values[0] as number)) {
      idx = i;
      break;
    }
  }
  const f0 = frames[idx];
  const f1 = frames[idx + 1];
  const t0 = f0.values[0] as number;
  const t1 = f1.values[0] as number;
  const a0 = (((f0.values[1] as number) >>> 0) & 0xff) / 255;
  const a1 = (((f1.values[1] as number) >>> 0) & 0xff) / 255;
  const linear = t1 > t0 ? (time - t0) / (t1 - t0) : 0;
  const pct = evaluateSpineCurvePercent(f0.curve, linear);
  return clamp(a0 + (a1 - a0) * pct, 0, 1);
}

function attachmentRegionName(doc: SkelDoc, key: number, attachment: SkelAttachment): string | null {
  if (attachment.type !== 'region' && attachment.type !== 'mesh' && attachment.type !== 'linkedmesh') return null;
  return refString(doc, attachment.path) ?? refString(doc, attachment.name) ?? refString(doc, key);
}

/** Auto-detects the phantom avatar slot & region subtree on a `SkelDoc` when explicit sets are omitted. */
export function detectPhantomSubtree(
  doc: SkelDoc,
  originals?: ReadonlyMap<string, RgbaImage>,
  explicitRootBone?: number | string,
): { rootBones: number[]; slotIndices: number[]; regionNames: string[] } {
  const children: number[][] = Array.from({ length: doc.bones.length }, () => []);
  doc.bones.forEach((b, idx) => {
    if (b.parent >= 0 && b.parent < doc.bones.length) children[b.parent].push(idx);
  });

  const collectSubtree = (root: number): Set<number> => {
    const out = new Set<number>();
    const stack = [root];
    while (stack.length) {
      const cur = stack.pop()!;
      if (out.has(cur)) continue;
      out.add(cur);
      for (const kid of children[cur]) stack.push(kid);
    }
    return out;
  };

  let phantomBoneSet = new Set<number>();
  if (explicitRootBone !== undefined) {
    const rootIdx = typeof explicitRootBone === 'number'
      ? explicitRootBone
      : doc.bones.findIndex((b) => b.name === explicitRootBone);
    if (rootIdx >= 0 && rootIdx < doc.bones.length) {
      phantomBoneSet = collectSubtree(rootIdx);
    }
  }

  if (!phantomBoneSet.size) {
    // Identify top-level branches directly below bone 0 (`root`) whose subtree carries `kl_*` / phantom bones or regions.
    const topBranches = children[0]?.length ? children[0] : doc.bones.map((_, i) => i).filter((i) => doc.bones[i].parent < 0);
    for (const branch of topBranches) {
      const sub = collectSubtree(branch);
      let phantomSignals = 0;
      let totalSlotAttachments = 0;
      for (const bIdx of sub) {
        if (PHANTOM_BONE_RE.test(doc.bones[bIdx]?.name ?? '')) phantomSignals += 1;
      }
      for (const skin of doc.skins) {
        for (const group of skin.slots) {
          const sb = doc.slots[group.slot]?.bone ?? -1;
          if (!sub.has(sb)) continue;
          for (const entry of group.entries) {
            const rName = attachmentRegionName(doc, entry.key, entry.attachment);
            if (!rName) continue;
            totalSlotAttachments += 1;
            if (PHANTOM_BONE_RE.test(rName)) phantomSignals += 2;
          }
        }
      }
      if (phantomSignals >= 3 && totalSlotAttachments > 0) {
        for (const bIdx of sub) phantomBoneSet.add(bIdx);
      }
    }
  }

  // Fallback if rig has single flat root: include all slots/bones matching `kl_*` / phantom tokens, else all slots.
  const slotIndices: number[] = [];
  const regionSet = new Set<string>();

  doc.slots.forEach((slot, sIdx) => {
    const inSubtree = phantomBoneSet.size > 0
      ? phantomBoneSet.has(slot.bone)
      : PHANTOM_BONE_RE.test(slot.name ?? '') || PHANTOM_BONE_RE.test(doc.bones[slot.bone]?.name ?? '');
    if (!inSubtree && phantomBoneSet.size > 0) return;
    if (!inSubtree && phantomBoneSet.size === 0) return;
    slotIndices.push(sIdx);
  });

  if (!slotIndices.length) {
    // Generic synthetic fixture fallback: treat all mounted slots present in `originals` as target phantom slots.
    doc.slots.forEach((_, sIdx) => slotIndices.push(sIdx));
  }

  const slotSet = new Set(slotIndices);
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      if (!slotSet.has(group.slot)) continue;
      for (const entry of group.entries) {
        const rName = attachmentRegionName(doc, entry.key, entry.attachment);
        if (!rName) continue;
        if (originals && !originals.has(rName)) continue;
        regionSet.add(rName);
      }
    }
  }

  const rootBones = [...phantomBoneSet].filter((b) => !phantomBoneSet.has(doc.bones[b]?.parent ?? -1));
  return {
    rootBones,
    slotIndices,
    regionNames: [...regionSet].sort(),
  };
}

function evaluatePhantomDrawItems(
  doc: SkelDoc,
  originals: ReadonlyMap<string, RgbaImage>,
  allowedSlots: ReadonlySet<number>,
  animationName: string | null,
  timeSeconds: number,
  setupWorld?: readonly BoneWorld[],
): { items: EvaluatedPhantomAttachment[]; bones: BoneWorld[] } {
  const evaluator = createSkeletonEvaluator(doc);
  evaluator.setToSetupPose();
  if (animationName && doc.animations.some((a) => a.name === animationName)) {
    evaluator.applyAnimation(animationName, timeSeconds, false);
  }
  const snap = evaluator.snapshot();
  const snapAlphas = (snap as { slotAlphas?: readonly number[] }).slotAlphas;
  const activeBySlot = new Map<number, string>();
  for (const active of snap.activeSlots) activeBySlot.set(active.slot, active.attachment);

  const worldForChains = setupWorld ?? snap.bones;
  const items: EvaluatedPhantomAttachment[] = [];

  for (const slotIndex of snap.drawOrder) {
    if (!allowedSlots.has(slotIndex)) continue;
    const activeName = activeBySlot.get(slotIndex);
    if (!activeName) continue;
    const attInfo = evaluator.getAttachment(slotIndex, activeName);
    if (!attInfo) continue;
    const att = attInfo.attachment;
    if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;

    const regionName = attachmentRegionName(doc, attInfo.key, att);
    if (!regionName) continue;
    const original = originals.get(regionName);
    if (!original) continue;

    const slotAlpha = snapAlphas?.[slotIndex] ?? sampleSlotAlphaFromDoc(doc, animationName, timeSeconds, slotIndex);
    const boneIndex = doc.slots[slotIndex]?.bone ?? 0;

    if (att.type === 'mesh' || att.type === 'linkedmesh') {
      const parentInfo = att.type === 'linkedmesh'
        ? resolveLinkedMeshParent(doc, slotIndex, attInfo.skinIndex, att)
        : null;
      const mesh: SkelMesh | null = att.type === 'mesh' ? att : parentInfo?.mesh ?? null;
      if (!mesh) continue;
      const deform = evaluator.getDeform(slotIndex, activeName);
      const worldPts = meshWorldPoints(mesh, boneIndex, snap.bones, deform);
      const uvPts = worldPts.map((_, i): [number, number] => [
        mesh.uvs[i * 2] * original.width,
        mesh.uvs[i * 2 + 1] * original.height,
      ]);
      const chainInfo = extractMeshBoneChain(doc, mesh, worldForChains);
      items.push({
        slotIndex,
        regionName,
        blendMode: doc.slots[slotIndex]?.blendMode ?? 0,
        slotAlpha,
        original,
        attachmentType: att.type,
        boneIndex,
        boneChain: chainInfo ? chainInfo.bones : [boneIndex],
        worldPts,
        uvPts,
        triangles: mesh.triangles,
      });
    } else {
      const region: SkelRegion = att;
      const b = snap.bones[boneIndex];
      if (!b) continue;
      const hw = (region.width * region.scaleX) * 0.5;
      const hh = (region.height * region.scaleY) * 0.5;
      const rad = (region.rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const localCorners: Array<[number, number]> = [[-hw, hh], [hw, hh], [hw, -hh], [-hw, -hh]];
      const worldPts = localCorners.map(([lx0, ly0]): [number, number] => {
        const lx = region.x + lx0 * cos - ly0 * sin;
        const ly = region.y + lx0 * sin + ly0 * cos;
        return [b.a * lx + b.b * ly + b.worldX, b.c * lx + b.d * ly + b.worldY];
      });
      const uvPts: Array<[number, number]> = [
        [0, 0],
        [original.width, 0],
        [original.width, original.height],
        [0, original.height],
      ];
      items.push({
        slotIndex,
        regionName,
        blendMode: doc.slots[slotIndex]?.blendMode ?? 0,
        slotAlpha,
        original,
        attachmentType: 'region',
        boneIndex,
        boneChain: [boneIndex],
        worldPts,
        uvPts,
        triangles: [0, 1, 2, 0, 2, 3],
      });
    }
  }

  return { items, bones: snap.bones };
}

/** Computes a `CanonicalTrackViewport` (`worldToImage = [scale, 0, 0, -scale, tx, ty]`) framing the visible phantom items. */
export function computePhantomTrackViewport(
  items: readonly Pick<EvaluatedPhantomAttachment, 'worldPts' | 'slotAlpha'>[],
  canvasWidth: number,
  canvasHeight: number,
  padding = Math.round(Math.min(canvasWidth, canvasHeight) * 0.06),
): PhantomTrackViewportLike {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const item of items) {
    if (item.slotAlpha <= 0.005) continue;
    for (const [wx, wy] of item.worldPts) {
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
    }
  }
  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) {
    minX = -100;
    maxX = 100;
    minY = -100;
    maxY = 100;
  }
  const usableW = Math.max(16, canvasWidth - 2 * padding);
  const usableH = Math.max(16, canvasHeight - 2 * padding);
  const scale = Math.min(usableW / Math.max(1e-3, maxX - minX), usableH / Math.max(1e-3, maxY - minY));
  const tx = canvasWidth * 0.5 - ((minX + maxX) * 0.5) * scale;
  const ty = canvasHeight * 0.5 + ((minY + maxY) * 0.5) * scale;
  return {
    canvasWidth,
    canvasHeight,
    padding,
    scale,
    tx,
    ty,
    worldToImage: [scale, 0, 0, -scale, tx, ty],
  };
}

function mapWorldToImage(
  worldToImage: readonly [number, number, number, number, number, number],
  wx: number,
  wy: number,
): [number, number] {
  const [a, b, c, d, tx, ty] = worldToImage;
  return [a * wx + c * wy + tx, b * wx + d * wy + ty];
}

function sampleImageBilinearStraight(image: RgbaImage, fx: number, fy: number): [number, number, number, number] {
  const { width, height, rgba } = image;
  const x = clamp(fx - 0.5, 0, width - 1);
  const y = clamp(fy - 0.5, 0, height - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(width - 1, x0 + 1);
  const y1 = Math.min(height - 1, y0 + 1);
  const tx = x - x0;
  const ty = y - y0;

  const w00 = (1 - tx) * (1 - ty);
  const w10 = tx * (1 - ty);
  const w01 = (1 - tx) * ty;
  const w11 = tx * ty;

  const i00 = (y0 * width + x0) * 4;
  const i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4;
  const i11 = (y1 * width + x1) * 4;

  const a00 = rgba[i00 + 3] * w00;
  const a10 = rgba[i10 + 3] * w10;
  const a01 = rgba[i01 + 3] * w01;
  const a11 = rgba[i11 + 3] * w11;
  const aSum = a00 + a10 + a01 + a11;

  if (aSum <= 1e-5) return [0, 0, 0, 0];
  const r = (rgba[i00] * a00 + rgba[i10] * a10 + rgba[i01] * a01 + rgba[i11] * a11) / aSum;
  const g = (rgba[i00 + 1] * a00 + rgba[i10 + 1] * a10 + rgba[i01 + 1] * a01 + rgba[i11 + 1] * a11) / aSum;
  const b = (rgba[i00 + 2] * a00 + rgba[i10 + 2] * a10 + rgba[i01 + 2] * a01 + rgba[i11 + 2] * a11) / aSum;
  return [
    clamp(Math.round(r), 0, 255),
    clamp(Math.round(g), 0, 255),
    clamp(Math.round(b), 0, 255),
    clamp(Math.round(aSum), 0, 255),
  ];
}

/**
 * Pure CPU forward renderer for the isolated phantom reference pose (normal back-to-front `DrawOrder`).
 * Useful for generating unobstructed reference guides, offline verification, and smoke testing.
 */
export function renderPhantomReferencePose(
  doc: SkelDoc,
  originals: ReadonlyMap<string, RgbaImage>,
  options: {
    phantomSlots?: ReadonlySet<number> | readonly number[];
    phantomRootBone?: number | string;
    animation?: string;
    timeSeconds?: number;
    canvasWidth?: number;
    canvasHeight?: number;
    viewport?: PhantomTrackViewportLike | null;
    backgroundRgba?: [number, number, number, number];
  } = {},
): { image: RgbaImage; viewport: PhantomTrackViewportLike } {
  const slotSet = options.phantomSlots
    ? new Set(options.phantomSlots)
    : new Set(detectPhantomSubtree(doc, originals, options.phantomRootBone).slotIndices);
  const anim = options.animation ?? (doc.animations.some((a) => a.name === 'idle') ? 'idle' : doc.animations[0]?.name ?? null);
  const time = options.timeSeconds ?? 0;
  const { items } = evaluatePhantomDrawItems(doc, originals, slotSet, anim, time);
  const width = options.canvasWidth ?? options.viewport?.canvasWidth ?? 1024;
  const height = options.canvasHeight ?? options.viewport?.canvasHeight ?? 1024;
  const viewport = options.viewport ?? computePhantomTrackViewport(items, width, height);
  const out = createImage(width, height, options.backgroundRgba ?? [0, 0, 0, 0]);
  const dst = out.rgba;

  // Normal DrawOrder: background -> foreground
  for (const item of items) {
    if (item.slotAlpha <= 0.004) continue;
    const screenPts = item.worldPts.map(([wx, wy]) => mapWorldToImage(viewport.worldToImage, wx, wy));
    for (let t = 0; t + 2 < item.triangles.length; t += 3) {
      const i0 = item.triangles[t];
      const i1 = item.triangles[t + 1];
      const i2 = item.triangles[t + 2];
      const [x0, y0] = screenPts[i0];
      const [x1, y1] = screenPts[i1];
      const [x2, y2] = screenPts[i2];
      const [u0, v0] = item.uvPts[i0];
      const [u1, v1] = item.uvPts[i1];
      const [u2, v2] = item.uvPts[i2];
      const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
      if (Math.abs(denom) < 1e-6) continue;

      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
      const maxX = Math.min(width - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
      const maxY = Math.min(height - 1, Math.ceil(Math.max(y0, y1, y2)));

      for (let py = minY; py <= maxY; py += 1) {
        for (let px = minX; px <= maxX; px += 1) {
          const cx = px + 0.5;
          const cy = py + 0.5;
          const w0 = ((y1 - y2) * (cx - x2) + (x2 - x1) * (cy - y2)) / denom;
          const w1 = ((y2 - y0) * (cx - x2) + (x0 - x2) * (cy - y2)) / denom;
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;

          const u = w0 * u0 + w1 * u1 + w2 * u2;
          const v = w0 * v0 + w1 * v1 + w2 * v2;
          const [sr, sg, sb, saByte] = sampleImageBilinearStraight(item.original, u, v);
          const sa = (saByte / 255) * item.slotAlpha;
          if (sa <= 0.002) continue;

          const idx = (py * width + px) * 4;
          const da = dst[idx + 3] / 255;
          if (item.blendMode === 1) {
            // Additive blend
            dst[idx] = clamp(Math.round(dst[idx] + sr * sa), 0, 255);
            dst[idx + 1] = clamp(Math.round(dst[idx + 1] + sg * sa), 0, 255);
            dst[idx + 2] = clamp(Math.round(dst[idx + 2] + sb * sa), 0, 255);
            dst[idx + 3] = clamp(Math.round((da + sa * (1 - da)) * 255), 0, 255);
          } else {
            // Normal Porter-Duff source-over in straight alpha
            const outA = sa + da * (1 - sa);
            if (outA > 1e-6) {
              dst[idx] = clamp(Math.round((sr * sa + dst[idx] * da * (1 - sa)) / outA), 0, 255);
              dst[idx + 1] = clamp(Math.round((sg * sa + dst[idx + 1] * da * (1 - sa)) / outA), 0, 255);
              dst[idx + 2] = clamp(Math.round((sb * sa + dst[idx + 2] * da * (1 - sa)) / outA), 0, 255);
              dst[idx + 3] = clamp(Math.round(outA * 255), 0, 255);
            }
          }
        }
      }
    }
  }

  return { image: out, viewport };
}

interface CompactSlotTransmittanceBox {
  minX: number;
  minY: number;
  boxW: number;
  boxH: number;
  /** Quantized `0..255` front transmittance inside `[minX..minX+boxW-1, minY..minY+boxH-1]`. */
  tFrontU8: Uint8Array;
}

function readSlotTransmittanceAt(box: CompactSlotTransmittanceBox | null, x: number, y: number): number {
  if (!box) return 1.0;
  const lx = x - box.minX;
  const ly = y - box.minY;
  if (lx < 0 || ly < 0 || lx >= box.boxW || ly >= box.boxH) return 1.0;
  return box.tFrontU8[ly * box.boxW + lx] / 255;
}

interface ReverseFrameTransmittanceResult {
  visibilityByRegion: Map<string, number>;
  /** Per-slot footprints, tight bounds, and unobstructed (`T_front >= 0.45`) masks at the raster resolution. */
  slotFootprints: Map<number, {
    footprint: Uint8Array;
    visibleFootprint: Uint8Array;
    bounds: FootprintBox;
    visibleBounds: FootprintBox;
    tFrontBox: CompactSlotTransmittanceBox;
  }>;
}

/**
 * Reverse-DrawOrder (foreground -> background) transmittance evaluator:
 * Accumulates `T_front` (init `1.0`), adding `deltaC = T_front * alpha_i` to each slot's visible contribution,
 * and updating `T_front *= (1 - alpha_i)` for normal blend (`blendMode === 0`) while non-normal additive/screen/multiply
 * blends do NOT zero out `T_front` of solid parts behind them.
 */
function evaluateReverseFrameVisibility(
  items: readonly EvaluatedPhantomAttachment[],
  viewport: PhantomTrackViewportLike,
  recordFootprints: boolean,
): ReverseFrameTransmittanceResult {
  const W = viewport.canvasWidth;
  const H = viewport.canvasHeight;
  const total = W * H;
  const tFront = new Float32Array(total).fill(1.0);
  const rawByRegion = new Map<string, number>();
  const visByRegion = new Map<string, number>();
  const slotFootprints = new Map<number, {
    footprint: Uint8Array;
    visibleFootprint: Uint8Array;
    bounds: FootprintBox;
    visibleBounds: FootprintBox;
    tFrontBox: CompactSlotTransmittanceBox;
  }>();
  const slotAlphaBuf = new Float32Array(total);
  const touchedPixels: number[] = [];

  for (let idx = items.length - 1; idx >= 0; idx -= 1) {
    const item = items[idx];
    if (item.slotAlpha <= 0.004) continue;
    touchedPixels.length = 0;
    const screenPts = item.worldPts.map(([wx, wy]) => mapWorldToImage(viewport.worldToImage, wx, wy));
    let itemMinX = W;
    let itemMinY = H;
    let itemMaxX = -1;
    let itemMaxY = -1;
    for (const [sx, sy] of screenPts) {
      const fx0 = Math.floor(sx);
      const fy0 = Math.floor(sy);
      const fx1 = Math.ceil(sx);
      const fy1 = Math.ceil(sy);
      if (fx0 < itemMinX) itemMinX = fx0;
      if (fx1 > itemMaxX) itemMaxX = fx1;
      if (fy0 < itemMinY) itemMinY = fy0;
      if (fy1 > itemMaxY) itemMaxY = fy1;
    }
    itemMinX = clamp(itemMinX, 0, W - 1);
    itemMaxX = clamp(itemMaxX, 0, W - 1);
    itemMinY = clamp(itemMinY, 0, H - 1);
    itemMaxY = clamp(itemMaxY, 0, H - 1);

    for (let t = 0; t + 2 < item.triangles.length; t += 3) {
      const i0 = item.triangles[t];
      const i1 = item.triangles[t + 1];
      const i2 = item.triangles[t + 2];
      const [x0, y0] = screenPts[i0];
      const [x1, y1] = screenPts[i1];
      const [x2, y2] = screenPts[i2];
      const [u0, v0] = item.uvPts[i0];
      const [u1, v1] = item.uvPts[i1];
      const [u2, v2] = item.uvPts[i2];
      const denom = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
      if (Math.abs(denom) < 1e-6) continue;

      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
      const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
      const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));

      for (let py = minY; py <= maxY; py += 1) {
        const row = py * W;
        for (let px = minX; px <= maxX; px += 1) {
          const cx = px + 0.5;
          const cy = py + 0.5;
          const w0 = ((y1 - y2) * (cx - x2) + (x2 - x1) * (cy - y2)) / denom;
          const w1 = ((y2 - y0) * (cx - x2) + (x0 - x2) * (cy - y2)) / denom;
          const w2 = 1 - w0 - w1;
          if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;

          const txUv = clamp(Math.floor(w0 * u0 + w1 * u1 + w2 * u2), 0, item.original.width - 1);
          const tyUv = clamp(Math.floor(w0 * v0 + w1 * v1 + w2 * v2), 0, item.original.height - 1);
          const alpha = (item.original.rgba[(tyUv * item.original.width + txUv) * 4 + 3] / 255) * item.slotAlpha;
          if (alpha <= 0.01) continue;

          const p = row + px;
          if (slotAlphaBuf[p] === 0) touchedPixels.push(p);
          if (alpha > slotAlphaBuf[p]) slotAlphaBuf[p] = alpha;
        }
      }
    }

    let footprint: Uint8Array | null = null;
    let visibleFootprint: Uint8Array | null = null;
    let tFrontBox: CompactSlotTransmittanceBox | null = null;
    if (recordFootprints) {
      footprint = new Uint8Array(total);
      visibleFootprint = new Uint8Array(total);
      const boxW = Math.max(1, itemMaxX - itemMinX + 1);
      const boxH = Math.max(1, itemMaxY - itemMinY + 1);
      const tFrontU8 = new Uint8Array(boxW * boxH);
      for (let by = 0; by < boxH; by += 1) {
        const srcRow = (itemMinY + by) * W + itemMinX;
        const dstRow = by * boxW;
        for (let bx = 0; bx < boxW; bx += 1) {
          tFrontU8[dstRow + bx] = clamp(Math.round(tFront[srcRow + bx] * 255), 0, 255);
        }
      }
      tFrontBox = { minX: itemMinX, minY: itemMinY, boxW, boxH, tFrontU8 };
    }

    let rawAcc = 0;
    let visAcc = 0;
    let fpMinX = W;
    let fpMinY = H;
    let fpMaxX = -1;
    let fpMaxY = -1;
    let fpSumX = 0;
    let fpSumY = 0;
    let fpCount = 0;
    let vMinX = W;
    let vMinY = H;
    let vMaxX = -1;
    let vMaxY = -1;
    let vSumX = 0;
    let vSumY = 0;
    let vCount = 0;

    for (let k = 0; k < touchedPixels.length; k += 1) {
      const p = touchedPixels[k];
      const a = slotAlphaBuf[p];
      slotAlphaBuf[p] = 0;

      const tf = tFront[p];
      rawAcc += a;
      visAcc += tf * a;
      if (recordFootprints && a >= 0.2) {
        footprint![p] = 1;
        const px = p % W;
        const py = (p - px) / W;
        if (px < fpMinX) fpMinX = px;
        if (px > fpMaxX) fpMaxX = px;
        if (py < fpMinY) fpMinY = py;
        if (py > fpMaxY) fpMaxY = py;
        fpSumX += px;
        fpSumY += py;
        fpCount += 1;
        if (tf >= 0.45) {
          visibleFootprint![p] = 1;
          if (px < vMinX) vMinX = px;
          if (px > vMaxX) vMaxX = px;
          if (py < vMinY) vMinY = py;
          if (py > vMaxY) vMaxY = py;
          vSumX += px;
          vSumY += py;
          vCount += 1;
        }
      }
      if (item.blendMode === 0) {
        tFront[p] = tf * (1 - a);
      }
    }

    if (recordFootprints && footprint && visibleFootprint && tFrontBox) {
      slotFootprints.set(item.slotIndex, {
        footprint,
        visibleFootprint,
        bounds: {
          minX: fpMinX,
          minY: fpMinY,
          maxX: fpMaxX,
          maxY: fpMaxY,
          cx: fpCount > 0 ? fpSumX / fpCount : W * 0.5,
          cy: fpCount > 0 ? fpSumY / fpCount : H * 0.5,
          count: fpCount,
        },
        visibleBounds: {
          minX: vMinX,
          minY: vMinY,
          maxX: vMaxX,
          maxY: vMaxY,
          cx: vCount > 0 ? vSumX / vCount : W * 0.5,
          cy: vCount > 0 ? vSumY / vCount : H * 0.5,
          count: vCount,
        },
        tFrontBox,
      });
    }
    rawByRegion.set(item.regionName, (rawByRegion.get(item.regionName) ?? 0) + rawAcc);
    visByRegion.set(item.regionName, (visByRegion.get(item.regionName) ?? 0) + visAcc);
  }

  const visibilityByRegion = new Map<string, number>();
  for (const [rName, raw] of rawByRegion) {
    visibilityByRegion.set(rName, raw > 1e-6 ? clamp((visByRegion.get(rName) ?? 0) / raw, 0, 1) : 0);
  }

  return { visibilityByRegion, slotFootprints };
}

/**
 * Computes `V_ref` (at `referenceAnimation @ referenceTimeSeconds`) and `V_max` (across all animations,
 * including key switch frames and `hit@0.496s` / `skill*` peaks) for every region in `targetRegions`.
 */
export function computePhantomVisibilityStats(
  doc: SkelDoc,
  originals: ReadonlyMap<string, RgbaImage>,
  phantomSlots: ReadonlySet<number>,
  targetRegions: readonly string[],
  referenceAnimation: string | null,
  referenceTimeSeconds: number,
  setupWorld?: readonly BoneWorld[],
): Map<string, PhantomRegionVisibilityStats> {
  const { items: refItems } = evaluatePhantomDrawItems(
    doc,
    originals,
    phantomSlots,
    referenceAnimation,
    referenceTimeSeconds,
    setupWorld,
  );
  const fastViewport = computePhantomTrackViewport(refItems, 384, 384, 16);
  const refVis = evaluateReverseFrameVisibility(refItems, fastViewport, false).visibilityByRegion;

  const stats = new Map<string, PhantomRegionVisibilityStats>();
  for (const regionName of targetRegions) {
    const vRef = refVis.get(regionName) ?? 0;
    stats.set(regionName, {
      vRef,
      vMax: vRef,
      confirmed: true,
      maxAnimation: referenceAnimation ?? 'setup_pose',
      maxTimeSeconds: referenceTimeSeconds,
    });
  }

  const phantomBones = new Set<number>();
  for (const sIdx of phantomSlots) {
    const b = doc.slots[sIdx]?.bone;
    if (b !== undefined && b >= 0) {
      for (let at = b; at >= 0; at = doc.bones[at]?.parent ?? -1) phantomBones.add(at);
    }
  }

  for (const anim of doc.animations) {
    if (!anim.name) continue;
    const duration = skelAnimationDuration(anim);
    const rawTimes: number[] = [0, duration];
    const steps = Math.max(2, Math.min(16, Math.ceil(duration * 7)));
    for (let s = 1; s < steps; s += 1) {
      rawTimes.push((duration * s) / steps);
    }
    const switchTimes = new Set<number>();
    for (const slotTl of anim.slots) {
      if (!phantomSlots.has(slotTl.slot)) continue;
      for (const tl of slotTl.timelines) {
        for (const frame of tl.frames) {
          const t = frame.values[0];
          if (typeof t === 'number' && Number.isFinite(t) && t >= 0 && t <= duration) {
            switchTimes.add(t);
            rawTimes.push(t);
          }
        }
      }
    }
    for (const boneTl of anim.bones) {
      if (!phantomBones.has(boneTl.bone)) continue;
      for (const tl of boneTl.timelines) {
        for (const frame of tl.frames) {
          const t = frame.values[0];
          if (typeof t === 'number' && Number.isFinite(t) && t >= 0 && t <= duration) {
            rawTimes.push(t);
          }
        }
      }
    }
    for (const deformSkin of anim.deform) {
      for (const slotDef of deformSkin.slots) {
        if (!phantomSlots.has(slotDef.slot)) continue;
        for (const attDef of slotDef.attachments) {
          for (const frame of attDef.frames) {
            if (Number.isFinite(frame.time) && frame.time >= 0 && frame.time <= duration) rawTimes.push(frame.time);
          }
        }
      }
    }
    rawTimes.sort((a, b) => a - b);
    const dedupedTimes: number[] = [];
    for (const t of rawTimes) {
      if (
        !dedupedTimes.length
        || switchTimes.has(t)
        || t - dedupedTimes[dedupedTimes.length - 1] >= 0.035
      ) {
        if (!dedupedTimes.length || Math.abs(t - dedupedTimes[dedupedTimes.length - 1]) > 1e-6) {
          dedupedTimes.push(t);
        }
      }
    }

    for (const t of dedupedTimes) {
      const { items } = evaluatePhantomDrawItems(doc, originals, phantomSlots, anim.name, t, setupWorld);
      if (!items.length) continue;
      const vp = computePhantomTrackViewport(items, 224, 224, 10);
      const vis = evaluateReverseFrameVisibility(items, vp, false).visibilityByRegion;
      for (const [rName, v] of vis) {
        const cur = stats.get(rName);
        if (cur && v > cur.vMax) {
          cur.vMax = v;
          cur.maxAnimation = anim.name;
          cur.maxTimeSeconds = t;
        }
      }
    }
  }

  return stats;
}

function buildBoneChildCounts(doc: SkelDoc): Int32Array {
  const counts = new Int32Array(doc.bones.length);
  for (const b of doc.bones) {
    if (b.parent >= 0 && b.parent < doc.bones.length) counts[b.parent] += 1;
  }
  return counts;
}

function classifyIsDirectionalStrip(
  item: EvaluatedPhantomAttachment,
  boneChildCounts: Int32Array,
  overrides?: ReadonlyMap<string, boolean> | Record<string, boolean>,
): boolean {
  if (overrides) {
    const ov = isReadonlyMap(overrides) ? overrides.get(item.regionName) : overrides[item.regionName];
    if (typeof ov === 'boolean') return ov;
  }
  if (CORE_BODY_HEAD_NAME_RE.test(item.regionName)) return false;
  if (EXPLICIT_STRIP_NAME_RE.test(item.regionName)) return true;

  // A central torso hub whose primary bone fans out into >= 3 child subtrees is a core body hub, not a 1D strip.
  if (boneChildCounts[item.boneIndex] >= 3) return false;
  if (item.boneChain.length >= 3) return true;

  const aspect = Math.max(item.original.width, item.original.height) / Math.max(1, Math.min(item.original.width, item.original.height));
  return item.boneChain.length >= 2 && aspect >= 2.1;
}

function precomputeSampledBonePoses(doc: SkelDoc): BoneWorld[][] {
  const poses: BoneWorld[][] = [];
  if (!doc.animations.length) return poses;
  const evaluator = createSkeletonEvaluator(doc);
  for (const anim of doc.animations) {
    if (!anim.name) continue;
    const dur = skelAnimationDuration(anim);
    for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
      evaluator.setToSetupPose();
      evaluator.applyAnimation(anim.name, dur * frac, false);
      poses.push(evaluator.updateWorldTransform());
    }
  }
  return poses;
}

function detectIndependentBoneMotion(
  itemA: EvaluatedPhantomAttachment,
  itemB: EvaluatedPhantomAttachment,
  refBones: readonly BoneWorld[],
  sampledPoses: readonly BoneWorld[][],
): boolean {
  const setA = new Set(itemA.boneChain);
  const setB = new Set(itemB.boneChain);
  if (setA.size === setB.size && [...setA].every((b) => setB.has(b))) return false;

  const axisAngle = (bones: readonly BoneWorld[], chain: readonly number[], mainBone: number): [number, number, number] => {
    if (chain.length >= 2) {
      const b0 = bones[chain[0]];
      const b1 = bones[chain[chain.length - 1]];
      if (b0 && b1) {
        const dx = b1.worldX - b0.worldX;
        const dy = b1.worldY - b0.worldY;
        if (Math.hypot(dx, dy) > 1e-3) {
          return [Math.atan2(dy, dx), 0.5 * (b0.worldX + b1.worldX), 0.5 * (b0.worldY + b1.worldY)];
        }
      }
    }
    const b = bones[mainBone];
    if (!b) return [0, 0, 0];
    return [Math.atan2(b.c, b.a), b.worldX, b.worldY];
  };

  const [angA0, cxA0, cyA0] = axisAngle(refBones, itemA.boneChain, itemA.boneIndex);
  const [angB0, cxB0, cyB0] = axisAngle(refBones, itemB.boneChain, itemB.boneIndex);
  const refAngleDiff = angA0 - angB0;
  const refDist = Math.hypot(cxA0 - cxB0, cyA0 - cyB0);
  const scaleNorm = Math.max(24, refDist, Math.max(itemA.original.width, itemA.original.height) * 0.5);

  const wrapRad = (r: number) => Math.atan2(Math.sin(r), Math.cos(r));
  for (const bones of sampledPoses) {
    const [angA, cxA, cyA] = axisAngle(bones, itemA.boneChain, itemA.boneIndex);
    const [angB, cxB, cyB] = axisAngle(bones, itemB.boneChain, itemB.boneIndex);
    const dAng = Math.abs(wrapRad((angA - angB) - refAngleDiff));
    const dDist = Math.abs(Math.hypot(cxA - cxB, cyA - cyB) - refDist) / scaleNorm;
    if (dAng >= (3.5 * Math.PI) / 180 || dDist >= 0.045) {
      return true;
    }
  }

  if (!sampledPoses.length) {
    const tipA = itemA.boneChain[itemA.boneChain.length - 1];
    const tipB = itemB.boneChain[itemB.boneChain.length - 1];
    return tipA !== tipB;
  }
  return false;
}

function computeItemAxisInImage(
  doc: SkelDoc,
  item: EvaluatedPhantomAttachment,
  bones: readonly BoneWorld[],
  worldToImage: readonly [number, number, number, number, number, number],
): [number, number] | Array<[number, number]> {
  if (item.boneChain.length >= 2) {
    const pts: Array<[number, number]> = [];
    for (const bIdx of item.boneChain) {
      const bw = bones[bIdx];
      if (!bw) continue;
      pts.push(mapWorldToImage(worldToImage, bw.worldX, bw.worldY));
    }
    const lastIdx = item.boneChain[item.boneChain.length - 1];
    const lastBw = bones[lastIdx];
    const lastLen = doc.bones[lastIdx]?.length ?? 0;
    if (lastBw && lastLen > 1) {
      pts.push(mapWorldToImage(worldToImage, lastBw.worldX + lastBw.a * lastLen, lastBw.worldY + lastBw.c * lastLen));
    }
    if (pts.length >= 2) return pts;
  }

  const bw = bones[item.boneIndex];
  if (bw) {
    const p0 = mapWorldToImage(worldToImage, bw.worldX, bw.worldY);
    const len = Math.max(20, doc.bones[item.boneIndex]?.length || 20);
    const p1 = mapWorldToImage(worldToImage, bw.worldX + bw.a * len, bw.worldY + bw.c * len);
    const dir = normalizeVec(p1[0] - p0[0], p1[1] - p0[1]);
    if (dir) return dir;
  }
  return [0, 1];
}

function computeItemAxisInUv(item: EvaluatedPhantomAttachment, bones: readonly BoneWorld[], doc: SkelDoc): [number, number] {
  // Find UV direction matching root-to-tip bone chain direction in world space via weighted least squares across vertices.
  let worldAxis: [number, number] | null = null;
  if (item.boneChain.length >= 2) {
    const b0 = bones[item.boneChain[0]];
    const b1 = bones[item.boneChain[item.boneChain.length - 1]];
    if (b0 && b1) worldAxis = normalizeVec(b1.worldX - b0.worldX, b1.worldY - b0.worldY);
  }
  if (!worldAxis) {
    const bw = bones[item.boneIndex];
    const len = Math.max(10, doc.bones[item.boneIndex]?.length || 10);
    if (bw) worldAxis = normalizeVec(bw.a * len, bw.c * len);
  }

  if (worldAxis && item.worldPts.length >= 3) {
    let meanS = 0;
    let meanU = 0;
    let meanV = 0;
    const n = item.worldPts.length;
    const sVals = new Float64Array(n);
    for (let i = 0; i < n; i += 1) {
      const s = item.worldPts[i][0] * worldAxis[0] + item.worldPts[i][1] * worldAxis[1];
      sVals[i] = s;
      meanS += s;
      meanU += item.uvPts[i][0];
      meanV += item.uvPts[i][1];
    }
    meanS /= n;
    meanU /= n;
    meanV /= n;
    let covSU = 0;
    let covSV = 0;
    for (let i = 0; i < n; i += 1) {
      const ds = sVals[i] - meanS;
      covSU += ds * (item.uvPts[i][0] - meanU);
      covSV += ds * (item.uvPts[i][1] - meanV);
    }
    const dir = normalizeVec(covSU, covSV);
    if (dir) return dir;
  }

  return item.original.height >= item.original.width ? [0, 1] : [1, 0];
}

/**
 * Outward edge color dilation (`edgeDilatePx` pixels, 8-connected BFS):
 * - Outside a `SkelMesh` UV polygon hull (`uvHullMask[p] === 0`), dilates both RGB and opaque alpha so PMA
 *   atlas pages carry a clean `edgeDilatePx` bleed margin outside UV triangle seams with zero change to
 *   the rendered interior silhouette.
 * - Inside the UV hull (`uvHullMask[p] === 1`) where `alpha === 0`, populates straight-alpha RGB from the
 *   nearest painted neighbor while keeping `alpha = 0` so transparent cutouts stay transparent.
 */
export function dilateUvTextureEdges(
  texture: RgbaImage,
  uvHullMask: Uint8Array | null,
  edgeDilatePx: number,
  dilateAlphaOutsideHull = true,
): RgbaImage {
  const rounds = Math.max(0, Math.round(edgeDilatePx));
  if (rounds === 0) return cloneImage(texture);

  const out = cloneImage(texture);
  const { width, height, rgba } = out;
  const total = width * height;
  const dist = new Int16Array(total).fill(-1);
  const srcPixel = new Int32Array(total).fill(-1);
  const queue: number[] = [];

  for (let p = 0; p < total; p += 1) {
    if (rgba[p * 4 + 3] >= 32) {
      dist[p] = 0;
      srcPixel[p] = p;
      queue.push(p);
    }
  }
  if (!queue.length) return out;

  for (let head = 0; head < queue.length; head += 1) {
    const cur = queue[head];
    const d = dist[cur];
    if (d >= rounds) continue;
    const cx = cur % width;
    const cy = (cur - cx) / width;
    const origin = srcPixel[cur];

    for (let oy = -1; oy <= 1; oy += 1) {
      const ny = cy + oy;
      if (ny < 0 || ny >= height) continue;
      for (let ox = -1; ox <= 1; ox += 1) {
        if (ox === 0 && oy === 0) continue;
        const nx = cx + ox;
        if (nx < 0 || nx >= width) continue;
        const next = ny * width + nx;
        if (dist[next] >= 0) continue;

        dist[next] = d + 1;
        srcPixel[next] = origin;
        const dstIdx = next * 4;
        const srcIdx = origin * 4;
        rgba[dstIdx] = rgba[srcIdx];
        rgba[dstIdx + 1] = rgba[srcIdx + 1];
        rgba[dstIdx + 2] = rgba[srcIdx + 2];
        if (dilateAlphaOutsideHull && uvHullMask && !uvHullMask[next]) {
          rgba[dstIdx + 3] = rgba[srcIdx + 3];
        }
        queue.push(next);
      }
    }
  }

  return out;
}

interface UvBackprojectResult {
  texture: RgbaImage;
  uvHullMask: Uint8Array;
  visibleUvMask: Uint8Array;
  occludedUvMask: Uint8Array;
}

function backprojectPoseToUvSpace(
  item: EvaluatedPhantomAttachment,
  poseImage: RgbaImage,
  poseFgMask: Uint8Array,
  viewport: PhantomTrackViewportLike,
  tFrontBox: CompactSlotTransmittanceBox | null,
): UvBackprojectResult {
  const W = item.original.width;
  const H = item.original.height;
  const out = createImage(W, H);
  const uvHullMask = new Uint8Array(W * H);
  const visibleUvMask = new Uint8Array(W * H);
  const occludedUvMask = new Uint8Array(W * H);

  const screenPts = item.worldPts.map(([wx, wy]) => mapWorldToImage(viewport.worldToImage, wx, wy));
  const poseW = poseImage.width;
  const poseH = poseImage.height;

  for (let t = 0; t + 2 < item.triangles.length; t += 3) {
    const i0 = item.triangles[t];
    const i1 = item.triangles[t + 1];
    const i2 = item.triangles[t + 2];

    const [u0, v0] = item.uvPts[i0];
    const [u1, v1] = item.uvPts[i1];
    const [u2, v2] = item.uvPts[i2];
    const [sx0, sy0] = screenPts[i0];
    const [sx1, sy1] = screenPts[i1];
    const [sx2, sy2] = screenPts[i2];

    const denom = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2);
    if (Math.abs(denom) < 1e-6) continue;

    const minU = Math.max(0, Math.floor(Math.min(u0, u1, u2)));
    const maxU = Math.min(W - 1, Math.ceil(Math.max(u0, u1, u2)));
    const minV = Math.max(0, Math.floor(Math.min(v0, v1, v2)));
    const maxV = Math.min(H - 1, Math.ceil(Math.max(v0, v1, v2)));

    for (let py = minV; py <= maxV; py += 1) {
      for (let px = minU; px <= maxU; px += 1) {
        const cu = px + 0.5;
        const cv = py + 0.5;
        const w0 = ((v1 - v2) * (cu - u2) + (u2 - u1) * (cv - v2)) / denom;
        const w1 = ((v2 - v0) * (cu - u2) + (u0 - u2) * (cv - v2)) / denom;
        const w2 = 1 - w0 - w1;
        if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;

        const uvIdx = py * W + px;
        uvHullMask[uvIdx] = 1;

        const ix = w0 * sx0 + w1 * sx1 + w2 * sx2;
        const iy = w0 * sy0 + w1 * sy1 + w2 * sy2;
        const ipx = clamp(Math.floor(ix), 0, poseW - 1);
        const ipy = clamp(Math.floor(iy), 0, poseH - 1);
        const posePixel = ipy * poseW + ipx;

        const tFront = readSlotTransmittanceAt(tFrontBox, ipx, ipy);
        const origAlpha = item.original.rgba[uvIdx * 4 + 3];

        if (tFront < 0.45) {
          if (origAlpha >= 24) occludedUvMask[uvIdx] = 1;
          continue;
        }

        visibleUvMask[uvIdx] = 1;
        if (!poseFgMask[posePixel]) {
          continue;
        }

        const [sr, sg, sb, sa] = sampleImageBilinearStraight(poseImage, ix, iy);
        const dstIdx = uvIdx * 4;
        out.rgba[dstIdx] = sr;
        out.rgba[dstIdx + 1] = sg;
        out.rgba[dstIdx + 2] = sb;
        // Respect template soft anti-aliased alpha silhouette inside original Region quads while keeping crisp mesh fill
        out.rgba[dstIdx + 3] = item.attachmentType === 'region' && origAlpha < 255
          ? Math.min(sa, origAlpha)
          : sa;
      }
    }
  }

  return { texture: out, uvHullMask, visibleUvMask, occludedUvMask };
}

function completeUvDirectionalAlongAxis(
  base: UvBackprojectResult,
  original: RgbaImage,
  uvAxis: [number, number],
  maxAllowedSeamJump: number,
  explicitMaxJump = false,
): { completed: RgbaImage; selfCheck: PhantomSeamSelfCheckResult } {
  const W = original.width;
  const H = original.height;
  const out = cloneImage(base.texture);
  const { visibleUvMask, occludedUvMask } = base;
  const filledMask = new Uint8Array(visibleUvMask.length);
  for (let i = 0; i < visibleUvMask.length; i += 1) {
    if (visibleUvMask[i] && out.rgba[i * 4 + 3] >= 24) filledMask[i] = 1;
  }

  const [ux, uy] = uvAxis;
  const nx = -uy;
  const ny = ux;
  const maxSpan = Math.ceil(Math.hypot(W, H));

  const sampleVisibleRay = (px: number, py: number, dirSign: 1 | -1): { dist: number; r: number; g: number; b: number } | null => {
    for (let step = 1; step <= maxSpan; step += 1) {
      const fx = px + dirSign * step * ux;
      const fy = py + dirSign * step * uy;
      const ix = Math.round(fx);
      const iy = Math.round(fy);
      if (ix < 0 || iy < 0 || ix >= W || iy >= H) break;

      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let wSum = 0;
      for (let lat = -1; lat <= 1; lat += 1) {
        const lx = Math.round(fx + lat * nx);
        const ly = Math.round(fy + lat * ny);
        if (lx < 0 || ly < 0 || lx >= W || ly >= H) continue;
        const p = ly * W + lx;
        if (!filledMask[p]) continue;
        const w = lat === 0 ? 1.0 : 0.5;
        const idx = p * 4;
        rSum += out.rgba[idx] * w;
        gSum += out.rgba[idx + 1] * w;
        bSum += out.rgba[idx + 2] * w;
        wSum += w;
      }
      if (wSum > 0) {
        return { dist: step, r: rSum / wSum, g: gSum / wSum, b: bSum / wSum };
      }
    }
    return null;
  };

  let occludedTargetCount = 0;
  let occludedFilledCount = 0;
  const newlyCompleted = new Uint8Array(W * H);

  for (let py = 0; py < H; py += 1) {
    for (let px = 0; px < W; px += 1) {
      const p = py * W + px;
      if (!occludedUvMask[p]) continue;
      const origA = original.rgba[p * 4 + 3];
      if (origA < 24) continue;
      occludedTargetCount += 1;

      const fwd = sampleVisibleRay(px, py, 1);
      const bwd = sampleVisibleRay(px, py, -1);
      if (!fwd && !bwd) continue;

      let r: number;
      let g: number;
      let b: number;
      if (fwd && bwd) {
        const wf = 1 / Math.max(1, fwd.dist);
        const wb = 1 / Math.max(1, bwd.dist);
        const wt = wf + wb;
        r = (fwd.r * wf + bwd.r * wb) / wt;
        g = (fwd.g * wf + bwd.g * wb) / wt;
        b = (fwd.b * wf + bwd.b * wb) / wt;
      } else {
        const hit = (fwd ?? bwd)!;
        r = hit.r;
        g = hit.g;
        b = hit.b;
      }

      const idx = p * 4;
      out.rgba[idx] = clamp(Math.round(r), 0, 255);
      out.rgba[idx + 1] = clamp(Math.round(g), 0, 255);
      out.rgba[idx + 2] = clamp(Math.round(b), 0, 255);
      out.rgba[idx + 3] = origA;
      newlyCompleted[p] = 1;
      occludedFilledCount += 1;
    }
  }

  // Fallback nearest-neighbor fill inside `occludedUvMask` for curved strips whose axis bends laterally
  if (occludedFilledCount < occludedTargetCount) {
    const queue: number[] = [];
    const seen = new Uint8Array(W * H);
    for (let p = 0; p < W * H; p += 1) {
      if (filledMask[p] || newlyCompleted[p]) {
        seen[p] = 1;
        queue.push(p);
      }
    }
    for (let head = 0; head < queue.length; head += 1) {
      const cur = queue[head];
      const cx = cur % W;
      const cy = (cur - cx) / W;
      for (let oy = -1; oy <= 1; oy += 1) {
        const ny2 = cy + oy;
        if (ny2 < 0 || ny2 >= H) continue;
        for (let ox = -1; ox <= 1; ox += 1) {
          if (ox === 0 && oy === 0) continue;
          const nx2 = cx + ox;
          if (nx2 < 0 || nx2 >= W) continue;
          const next = ny2 * W + nx2;
          if (seen[next] || !occludedUvMask[next]) continue;
          const origA = original.rgba[next * 4 + 3];
          if (origA < 24) continue;
          seen[next] = 1;
          out.rgba[next * 4] = out.rgba[cur * 4];
          out.rgba[next * 4 + 1] = out.rgba[cur * 4 + 1];
          out.rgba[next * 4 + 2] = out.rgba[cur * 4 + 2];
          out.rgba[next * 4 + 3] = origA;
          newlyCompleted[next] = 1;
          occludedFilledCount += 1;
          queue.push(next);
        }
      }
    }
  }

  const filledRatio = occludedTargetCount > 0 ? occludedFilledCount / occludedTargetCount : 1;

  // Seam gradient self-check: compare RGB jumps across `(filledMask <-> newlyCompleted)` seam pairs
  // against natural neighbor RGB gradients inside `filledMask`.
  const normColorDiff = (pA: number, pB: number): number => {
    const iA = pA * 4;
    const iB = pB * 4;
    return Math.hypot(
      out.rgba[iA] - out.rgba[iB],
      out.rgba[iA + 1] - out.rgba[iB + 1],
      out.rgba[iA + 2] - out.rgba[iB + 2],
    ) / (255 * Math.SQRT2 * 1.22474487139);
  };

  const seamDiffs: number[] = [];
  const interiorDiffs: number[] = [];

  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const p = y * W + x;
      const isVis = filledMask[p] === 1;
      const isComp = newlyCompleted[p] === 1;
      if (!isVis && !isComp) continue;

      for (const [ox, oy] of [[1, 0], [0, 1]] as const) {
        const nx2 = x + ox;
        const ny2 = y + oy;
        if (nx2 >= W || ny2 >= H) continue;
        const q = ny2 * W + nx2;
        const qVis = filledMask[q] === 1;
        const qComp = newlyCompleted[q] === 1;
        if ((isVis && qComp) || (isComp && qVis)) {
          seamDiffs.push(normColorDiff(p, q));
        } else if (isVis && qVis) {
          interiorDiffs.push(normColorDiff(p, q));
        }
      }
    }
  }

  // Also measure conflict jump when an occluded mid-band sits between two sharply mismatched visible ends
  // (e.g. bright upper anchor vs dark lower anchor meeting abruptly across an occluded band).
  let opposingRayJumpMax = 0;
  if (occludedTargetCount > 0) {
    const sampleStep = Math.max(1, Math.floor(Math.sqrt(occludedTargetCount / 120)));
    for (let py = 0; py < H; py += sampleStep) {
      for (let px = 0; px < W; px += sampleStep) {
        if (!occludedUvMask[py * W + px]) continue;
        const fwd = sampleVisibleRay(px, py, 1);
        const bwd = sampleVisibleRay(px, py, -1);
        if (!fwd || !bwd) continue;
        const jump = Math.hypot(fwd.r - bwd.r, fwd.g - bwd.g, fwd.b - bwd.b) / (255 * Math.SQRT2 * 1.22474487139);
        if (jump > opposingRayJumpMax) opposingRayJumpMax = jump;
      }
    }
  }

  seamDiffs.sort((a, b) => a - b);
  interiorDiffs.sort((a, b) => a - b);
  const rawSeamJump = seamDiffs.length
    ? seamDiffs[Math.min(seamDiffs.length - 1, Math.floor(seamDiffs.length * 0.9))]
    : 0;
  const seamGradientJump = Math.max(rawSeamJump, opposingRayJumpMax * 0.55);
  const interiorGradientBaseline = interiorDiffs.length
    ? interiorDiffs[Math.min(interiorDiffs.length - 1, Math.floor(interiorDiffs.length * 0.9))]
    : 0.04;
  const adaptiveMaxJump = explicitMaxJump
    ? maxAllowedSeamJump
    : Math.max(maxAllowedSeamJump, 2.2 * interiorGradientBaseline + 0.05);
  const passed = filledRatio >= 0.88 && (occludedTargetCount === 0 || seamDiffs.length > 0) && seamGradientJump <= adaptiveMaxJump;

  return {
    completed: out,
    selfCheck: {
      passed,
      filledRatio,
      seamGradientJump,
      interiorGradientBaseline,
      maxAllowedJump: adaptiveMaxJump,
    },
  };
}

function resolveRegionVisibilityInput(
  regionName: string,
  externalVis: PlanAndExtractPhantomAvatarInput['visibilityByRegion'],
  computedVis: ReadonlyMap<string, PhantomRegionVisibilityStats> | null,
): PhantomRegionVisibilityStats {
  if (externalVis) {
    const entry = isReadonlyMap(externalVis) ? externalVis.get(regionName) : externalVis[regionName];
    if (entry) {
      const vRef = entry.vRef ?? entry.referenceVisibility ?? entry.idleVisibility;
      const vMax = entry.vMax ?? entry.maxVisibility;
      if (typeof vRef === 'number' && Number.isFinite(vRef) && typeof vMax === 'number' && Number.isFinite(vMax)) {
        return {
          vRef: clamp(vRef, 0, 1),
          vMax: clamp(Math.max(vRef, vMax), 0, 1),
          confirmed: true,
          maxAnimation: entry.maxAnimation ?? entry.peakFrame?.animation,
          maxTimeSeconds: entry.maxTimeSeconds ?? entry.peakFrame?.timeSeconds,
        };
      }
      return { vRef: 0, vMax: 0, confirmed: false };
    }
    // Explicitly missing from provided visibility map -> unconfirmed, preserve safely
    if (!computedVis) return { vRef: 0, vMax: 0, confirmed: false };
  }
  return computedVis?.get(regionName) ?? { vRef: 0, vMax: 0, confirmed: false };
}

/**
 * Stage 5 main pipeline: 2D (`V_ref × G_match`) routing, UV inverse back-projection,
 * constrained bone-axis directional completion (with seam gradient self-check),
 * real `planSheets()` layout for `completionRegions`, and non-destructive `'preserve_or_harmonize'` fallback.
 *
 * Guarantees **0 modifications** to `doc` (`SkelMesh` vertices, weights, UVs, and `deform` timelines stay 100% intact).
 */
export function planAndExtractPhantomAvatar(
  input: PlanAndExtractPhantomAvatarInput,
): PhantomAvatarSplitPlanResult {
  const thresholds = resolvePhantomSplitThresholds(input.thresholds);
  const maxSeamJump = input.maxSeamGradientJump ?? 0.18;
  const { doc, originals, phantomPoseImage } = input;

  const detected = detectPhantomSubtree(doc, originals, input.phantomRootBone);
  const phantomSlotList = input.phantomSlots ? [...input.phantomSlots] : detected.slotIndices;
  const phantomSlotSet = new Set(phantomSlotList);

  const phantomRegionList = input.phantomRegions
    ? [...input.phantomRegions].filter((name) => originals.has(name))
    : detected.regionNames.filter((name) => originals.has(name));
  const phantomRegionSet = new Set(phantomRegionList);

  const refAnim = input.referenceAnimation
    ?? (doc.animations.some((a) => a.name === 'idle') ? 'idle' : doc.animations[0]?.name ?? '');
  const refTime = input.referenceTimeSeconds ?? 0;

  const setupWorld = setupWorldTransforms(doc);
  const { items: refItems, bones: refBones } = evaluatePhantomDrawItems(
    doc,
    originals,
    phantomSlotSet,
    refAnim || null,
    refTime,
    setupWorld,
  );

  const viewport: PhantomTrackViewportLike = input.viewport ?? computePhantomTrackViewport(
    refItems,
    phantomPoseImage.width,
    phantomPoseImage.height,
  );

  const computedVis = input.visibilityByRegion
    ? null
    : computePhantomVisibilityStats(
        doc,
        originals,
        phantomSlotSet,
        phantomRegionList,
        refAnim || null,
        refTime,
        setupWorld,
      );

  const reverseFrame = evaluateReverseFrameVisibility(refItems, viewport, true);
  const poseFgMask = detectPoseForegroundMask(phantomPoseImage, input.poseBackgroundHex);
  const boneChildCounts = buildBoneChildCounts(doc);

  // Pick primary visible attachment item per region at the reference frame (when mounted)
  const itemByRegion = new Map<string, EvaluatedPhantomAttachment>();
  for (const item of refItems) {
    if (!phantomRegionSet.has(item.regionName)) continue;
    const prev = itemByRegion.get(item.regionName);
    if (!prev || item.slotAlpha > prev.slotAlpha) {
      itemByRegion.set(item.regionName, item);
    }
  }

  // Precompute strip classifications & pairwise independent bone motion among active reference strips
  const isStripByRegion = new Map<string, boolean>();
  for (const [rName, item] of itemByRegion) {
    isStripByRegion.set(rName, classifyIsDirectionalStrip(item, boneChildCounts, input.stripRegionOverrides));
  }

  const activeStripItems = [...itemByRegion.values()].filter((it) => isStripByRegion.get(it.regionName));
  const sampledBonePoses = activeStripItems.length > 1 ? precomputeSampledBonePoses(doc) : [];
  const indepMotionCache = new Map<string, boolean>();
  const movesIndependentlyCached = (a: EvaluatedPhantomAttachment, b: EvaluatedPhantomAttachment): boolean => {
    const key = a.regionName < b.regionName ? `${a.regionName}|${b.regionName}` : `${b.regionName}|${a.regionName}`;
    const hit = indepMotionCache.get(key);
    if (hit !== undefined) return hit;
    const val = detectIndependentBoneMotion(a, b, refBones, sampledBonePoses);
    indepMotionCache.set(key, val);
    return val;
  };

  const decisions = new Map<string, PhantomRegionDecision>();
  const uvExtractedTextures = new Map<string, RgbaImage>();
  const completionRegions: string[] = [];
  const preservedOrHarmonizedRegions: string[] = [];
  const preservedTextures = new Map<string, RgbaImage>();

  for (const regionName of phantomRegionList) {
    const original = originals.get(regionName)!;
    const vis = resolveRegionVisibilityInput(regionName, input.visibilityByRegion, computedVis);

    // Rule 4: `V_max <= minActiveMaxVis` or unconfirmed visibility -> NEVER delete; preserve or locally harmonize!
    if (!vis.confirmed || vis.vMax <= thresholds.minActiveMaxVis) {
      preservedOrHarmonizedRegions.push(regionName);
      const safeTex = input.targetPalette
        ? harmonizeTextureOklab(original, input.targetPalette, input.harmonizeOptions)
        : cloneImage(original);
      preservedTextures.set(regionName, safeTex);
      decisions.set(regionName, {
        regionName,
        route: 'preserve_or_harmonize',
        vRef: vis.vRef,
        vMax: vis.vMax,
        gMatch: 'low',
        geometry: null,
        seamSelfCheck: null,
        demotedFromDirectionalComplete: false,
        reason: !vis.confirmed
          ? 'unconfirmed_visibility_preserved'
          : `vMax (${vis.vMax.toFixed(3)}) <= minActiveMaxVis (${thresholds.minActiveMaxVis.toFixed(3)})`,
      });
      continue;
    }

    // Rule 3a: Low reference visibility (`V_ref < visMid`) with `V_max > minActiveMaxVis` (e.g. `502` `kl_fa6`!)
    // promotes straight to `completionRegions` without wasting or corrupting UV back-projection on occluded/unmounted pixels!
    const refItem = itemByRegion.get(regionName);
    const slotFp = refItem ? reverseFrame.slotFootprints.get(refItem.slotIndex) : undefined;
    if (vis.vRef < thresholds.visMid || !refItem || !slotFp) {
      completionRegions.push(regionName);
      decisions.set(regionName, {
        regionName,
        route: 'completion_sheet',
        vRef: vis.vRef,
        vMax: vis.vMax,
        gMatch: 'low',
        geometry: null,
        seamSelfCheck: null,
        demotedFromDirectionalComplete: false,
        reason: `low_ref_visibility_promoted (vRef=${vis.vRef.toFixed(3)} < visMid=${thresholds.visMid.toFixed(3)}, vMax=${vis.vMax.toFixed(3)})`,
      });
      continue;
    }

    // Evaluate geometry, 90°-rotated Sobel / Structure-Tensor tangent orientation & adjacent-strip boundary separation
    const isStrip = isStripByRegion.get(regionName) ?? false;
    const adjacentStrips: PhantomAdjacentStripBorder[] = [];
    if (isStrip) {
      for (const other of activeStripItems) {
        if (other.regionName === regionName) continue;
        const otherFp = reverseFrame.slotFootprints.get(other.slotIndex);
        if (!otherFp) continue;
        if (
          slotFp.visibleBounds.count === 0
          || otherFp.visibleBounds.count === 0
          || slotFp.visibleBounds.maxX + 4 < otherFp.visibleBounds.minX
          || otherFp.visibleBounds.maxX + 4 < slotFp.visibleBounds.minX
          || slotFp.visibleBounds.maxY + 4 < otherFp.visibleBounds.minY
          || otherFp.visibleBounds.maxY + 4 < slotFp.visibleBounds.minY
        ) {
          continue;
        }
        const movesIndep = movesIndependentlyCached(refItem, other);
        if (!movesIndep) continue;
        adjacentStrips.push({
          neighborRegionName: other.regionName,
          movesIndependently: true,
          neighborFootprintMask: otherFp.visibleFootprint,
          neighborBounds: otherFp.visibleBounds,
        });
      }
    }

    const axisInImage = computeItemAxisInImage(doc, refItem, refBones, viewport.worldToImage);
    const geometry = evaluatePhantomStripGeometryMatch({
      regionName,
      poseImage: phantomPoseImage,
      footprintMask: slotFp.footprint,
      visibleFootprintMask: slotFp.visibleFootprint,
      footprintBounds: slotFp.bounds,
      visibleFootprintBounds: slotFp.visibleBounds,
      axisInImage,
      isDirectionalStrip: isStrip,
      adjacentStrips,
      poseForegroundMask: poseFgMask,
      thresholds,
    });

    // Rule 3b: `G_match === 'low'` -> route to `completion_sheet` instead of tearing a fused cape or empty background!
    if (geometry.gMatch === 'low') {
      completionRegions.push(regionName);
      decisions.set(regionName, {
        regionName,
        route: 'completion_sheet',
        vRef: vis.vRef,
        vMax: vis.vMax,
        gMatch: 'low',
        geometry,
        seamSelfCheck: null,
        demotedFromDirectionalComplete: false,
        reason: `geometry_mismatch_promoted (${geometry.failReasons.join(',')})`,
      });
      continue;
    }

    // Back-project unobstructed reference pose pixels into original UV coordinate space
    const backprojected = backprojectPoseToUvSpace(
      refItem,
      phantomPoseImage,
      poseFgMask,
      viewport,
      slotFp.tFrontBox,
    );
    const isMesh = refItem.attachmentType !== 'region';

    // Rule 1: `V_ref >= visHigh && G_match === 'high'` -> direct UV inverse back-projection + outward edge dilation
    if (vis.vRef >= thresholds.visHigh) {
      const dilated = dilateUvTextureEdges(
        backprojected.texture,
        backprojected.uvHullMask,
        thresholds.edgeDilatePx,
        isMesh,
      );
      uvExtractedTextures.set(regionName, dilated);
      decisions.set(regionName, {
        regionName,
        route: 'uv_backproject',
        vRef: vis.vRef,
        vMax: vis.vMax,
        gMatch: 'high',
        geometry,
        seamSelfCheck: null,
        demotedFromDirectionalComplete: false,
        reason: `high_vis_uv_backproject (vRef=${vis.vRef.toFixed(3)} >= ${thresholds.visHigh.toFixed(3)})`,
      });
      continue;
    }

    // Rule 2: `visMid <= V_ref < visHigh && G_match === 'high'` -> visible UV back-projection + bone-axis completion + seam self-check
    const uvAxis = computeItemAxisInUv(refItem, refBones, doc);
    const { completed, selfCheck } = completeUvDirectionalAlongAxis(
      backprojected,
      original,
      uvAxis,
      maxSeamJump,
      input.maxSeamGradientJump !== undefined,
    );

    if (!selfCheck.passed) {
      completionRegions.push(regionName);
      decisions.set(regionName, {
        regionName,
        route: 'completion_sheet',
        vRef: vis.vRef,
        vMax: vis.vMax,
        gMatch: 'high',
        geometry,
        seamSelfCheck: selfCheck,
        demotedFromDirectionalComplete: true,
        reason: `seam_self_check_demoted (jump=${selfCheck.seamGradientJump.toFixed(3)} > ${selfCheck.maxAllowedJump.toFixed(3)}, filled=${selfCheck.filledRatio.toFixed(3)})`,
      });
      continue;
    }

    const dilatedCompleted = dilateUvTextureEdges(
      completed,
      backprojected.uvHullMask,
      thresholds.edgeDilatePx,
      isMesh,
    );
    uvExtractedTextures.set(regionName, dilatedCompleted);
    decisions.set(regionName, {
      regionName,
      route: 'uv_directional_complete',
      vRef: vis.vRef,
      vMax: vis.vMax,
      gMatch: 'high',
      geometry,
      seamSelfCheck: selfCheck,
      demotedFromDirectionalComplete: false,
      reason: `mid_vis_directional_complete (vRef=${vis.vRef.toFixed(3)}, seamJump=${selfCheck.seamGradientJump.toFixed(3)})`,
    });
  }

  // Lay out `completionRegions` via real `planSheets()` with padded free-shape placement boxes
  const completionPlacements: Record<string, PartPlacement> = {};
  const completionPartSizes: SheetPartSize[] = [];
  const completionLabels = new Map<string, string>();
  const completionOriginalsForBg: RgbaImage[] = [];

  const inferredPhantomLabels = completionRegions.length > 0
    ? buildPhantomSubtreeSlotLabels({
        doc,
        template: input.template,
        phantomRegions: phantomRegionList,
        phantomRootBone: input.phantomRootBone,
        referenceAnimation: refAnim || null,
        referenceTimeSeconds: refTime,
        labelOverrides: input.slotLabels,
      })
    : new Map<string, string>();

  for (const regionName of completionRegions) {
    const orig = originals.get(regionName);
    if (!orig) continue;
    completionOriginalsForBg.push(orig);
    const placement = freePlacement({ width: orig.width, height: orig.height });
    completionPlacements[regionName] = placement;
    completionPartSizes.push({
      regionName,
      width: placement.width,
      height: placement.height,
    });
    const cleanLabel = sanitizeSlotLabel(
      inferredPhantomLabels.get(regionName)
        || input.template?.custom?.labels?.[regionName]
        || regionName.replace(/^kl_/iu, 'PH '),
    );
    if (cleanLabel) completionLabels.set(regionName, cleanLabel);
  }

  const bgHex = input.sheetBackgroundHex
    ?? (completionOriginalsForBg.length ? pickBackgroundColor(completionOriginalsForBg) : '#24d924');
  const defaultPlanOpts: PlanSheetsOptions = {
    labels: completionLabels,
    labelBand: LABEL_BAND_PX,
    minShortSide: FREE_MIN_SHORT_SIDE,
    minScale: FREE_MIN_SCALE,
    maxSlotsPerSheet: FREE_MAX_SLOTS_PER_SHEET,
    ...(input.planSheetsOptions ?? {}),
  };
  const completionSheets = completionPartSizes.length
    ? planSheets(
        completionPartSizes,
        bgHex,
        input.maxCompletionSheets ?? freeSheetMaxCount(completionPartSizes.length, defaultPlanOpts.maxSlotsPerSheet ?? FREE_MAX_SLOTS_PER_SHEET),
        defaultPlanOpts,
      )
    : [];

  const readyTextures = new Map<string, RgbaImage>();
  for (const [k, img] of preservedTextures) readyTextures.set(k, img);
  for (const [k, img] of uvExtractedTextures) readyTextures.set(k, img);

  return {
    thresholds,
    viewport,
    referenceAnimation: refAnim,
    referenceTimeSeconds: refTime,
    phantomSlots: phantomSlotList,
    phantomRegions: phantomRegionList,
    decisions,
    uvExtractedTextures,
    completionRegions,
    completionSheets,
    completionPlacements,
    preservedOrHarmonizedRegions,
    preservedTextures,
    readyTextures,
  };
}

/**
 * Applies UV-extracted / completed / harmonized straight-alpha phantom textures into an atlas without touching
 * a single `SkelDoc` vertex, bone weight, or `deform` keyframe (`0` skeleton modification!).
 * Uses in-place `writePartIntoPage` when every texture matches its original atlas dimensions, or `repackAtlas` otherwise.
 */
export function compilePhantomTexturesIntoAtlas(input: {
  atlasText: string;
  pagesPma: readonly RgbaImage[];
  textures: ReadonlyMap<string, RgbaImage>;
  regionsByName?: ReadonlyMap<string, TemplateAtlasRegion>;
}): { atlasText: string; pagesPma: RgbaImage[] } {
  const pages = input.pagesPma.map((p) => cloneImage(p));
  const repackEntries: Array<{ name: string; image: RgbaImage }> = [];
  const atlasDoc = parseAtlasText(input.atlasText);
  const pageIndexByName = new Map(atlasDoc.pages.map((p, idx) => [p.name, idx]));

  for (const [regionName, straightImg] of input.textures) {
    const meta = input.regionsByName?.get(regionName);
    const pIdx = meta ? (pageIndexByName.get(meta.pageName) ?? 0) : -1;
    if (
      meta
      && pIdx >= 0
      && pIdx < pages.length
      && straightImg.width === meta.originalWidth
      && straightImg.height === meta.originalHeight
    ) {
      writePartIntoPage(pages[pIdx], meta, straightImg);
    } else {
      repackEntries.push({ name: regionName, image: premultiply(straightImg) });
    }
  }

  if (!repackEntries.length) {
    return { atlasText: input.atlasText, pagesPma: pages };
  }
  const repacked = repackAtlas({
    doc: atlasDoc,
    pagesPma: pages,
    replace: repackEntries,
  });
  return {
    atlasText: writeAtlasText(repacked.doc),
    pagesPma: repacked.pagesPma,
  };
}

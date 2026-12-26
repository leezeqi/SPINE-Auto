// Stage 2: Canonical Track Viewport (`SpineWorldSpace` Y-up <-> `ImagePixelSpace` Y-down),
// 3 Explicit Framing Modes (`full-skeleton` | `visible-slots` | `fixed-viewport`),
// and 5-Tier Resource Lifecycle + Reverse-DrawOrder Front-to-Back Transmittance Visibility Analyzer.
// Pure module: zero DOM/WebGL imports and zero bare npm package imports.

import type { StaticTemplate } from '../../template-index/staticTemplateContracts.ts';
import { refString, type SkelAnimation, type SkelDoc } from '../skel/codec.ts';
import {
  createSkeletonEvaluator,
  decodeRgba8888,
  getPoseAttachmentDeform,
  resolveLinkedMeshParent,
  resolvePoseSkinAttachment,
  skelAnimationDuration,
  type EvaluatedPoseSnapshot,
} from '../skel/evaluator.ts';
import { meshWorldPoints } from '../skel/pose.ts';
import {
  collectAnimationSwitchTimes,
  evaluateSampledPose,
  resolveAnimationSampleTime,
  type AnimationSamplingMode,
} from '../skel/sampleTime.ts';
import { idleAnimationOf, idleReferenceTimeOf } from './classify.ts';
import type { RgbaImage } from './contracts.ts';
import { createImage } from './image.ts';
import { attachmentPath } from './weaponSkeleton.ts';

export type FramingMode = 'full-skeleton' | 'visible-slots' | 'fixed-viewport';

export interface WorldBoundsBox {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
}

export interface PixiLocalBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}

/**
 * Frozen track viewport mapping Spine native Y-up world space `(wx, wy)` to image Y-down pixel space `(ix, iy)`:
 *   `ix = scale * wx + tx`
 *   `iy = -scale * wy + ty`
 *   `worldToImage = [scale, 0, 0, -scale, tx, ty]`
 */
export interface CanonicalTrackViewport {
  canvasWidth: number;
  canvasHeight: number;
  padding: number;
  scale: number;
  tx: number;
  ty: number;
  worldToImage: [number, number, number, number, number, number];
  worldBounds?: WorldBoundsBox;
  pixiLocalBounds?: PixiLocalBounds;
}

export type CanvasSpecInput =
  | number
  | {
      width: number;
      height: number;
      padding?: number;
    };

const clamp01 = (v: number): number => (v <= 0 ? 0 : v >= 1 ? 1 : v);

function resolveCanvasInput(canvas: CanvasSpecInput, paddingOverride?: number): {
  canvasWidth: number;
  canvasHeight: number;
  padding: number;
} {
  if (typeof canvas === 'number') {
    const size = Math.max(16, Math.round(canvas));
    const pad = Math.max(0, Math.min(Math.floor(size / 2) - 1, Math.round(paddingOverride ?? 48)));
    return { canvasWidth: size, canvasHeight: size, padding: pad };
  }
  const canvasWidth = Math.max(16, Math.round(canvas.width));
  const canvasHeight = Math.max(16, Math.round(canvas.height));
  const rawPad = paddingOverride ?? canvas.padding ?? 48;
  const maxPad = Math.max(0, Math.floor(Math.min(canvasWidth, canvasHeight) / 2) - 1);
  return {
    canvasWidth,
    canvasHeight,
    padding: Math.max(0, Math.min(maxPad, Math.round(rawPad))),
  };
}

/** Projects a Spine Y-up world point `(wx, wy)` into image Y-down pixel coordinates `[ix, iy]`. */
export function worldToImagePoint(
  viewport: Pick<CanonicalTrackViewport, 'scale' | 'tx' | 'ty'>,
  wx: number,
  wy: number,
): [number, number] {
  return [viewport.scale * wx + viewport.tx, -viewport.scale * wy + viewport.ty];
}

/** Unprojects an image Y-down pixel point `(ix, iy)` back into Spine Y-up world coordinates `[wx, wy]`. */
export function imageToWorldPoint(
  viewport: Pick<CanonicalTrackViewport, 'scale' | 'tx' | 'ty'>,
  ix: number,
  iy: number,
): [number, number] {
  return [(ix - viewport.tx) / viewport.scale, (viewport.ty - iy) / viewport.scale];
}

/** Builds a frozen `CanonicalTrackViewport` from Spine Y-up world bounds `[minX, maxX] × [minY, maxY]`. */
export function viewportFromWorldBounds(
  bounds: { minX: number; minY: number; maxX: number; maxY: number },
  canvas: CanvasSpecInput,
  paddingOverride?: number,
): CanonicalTrackViewport {
  const { canvasWidth, canvasHeight, padding } = resolveCanvasInput(canvas, paddingOverride);
  const minX = Number.isFinite(bounds.minX) ? bounds.minX : -120;
  const maxX = Number.isFinite(bounds.maxX) && bounds.maxX > minX ? bounds.maxX : minX + 240;
  const minY = Number.isFinite(bounds.minY) ? bounds.minY : 0;
  const maxY = Number.isFinite(bounds.maxY) && bounds.maxY > minY ? bounds.maxY : minY + 240;
  const width = Math.max(1e-3, maxX - minX);
  const height = Math.max(1e-3, maxY - minY);
  const safeWidth = Math.max(1, canvasWidth - padding * 2);
  const safeHeight = Math.max(1, canvasHeight - padding * 2);
  const scale = Math.min(safeWidth / width, safeHeight / height);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const tx = canvasWidth / 2 - cx * scale;
  const ty = canvasHeight / 2 + cy * scale;
  const worldBounds: WorldBoundsBox = { minX, minY, maxX, maxY, width, height };
  const pixiLocalBounds: PixiLocalBounds = {
    x: minX,
    y: -maxY,
    width,
    height,
    scale,
  };
  return {
    canvasWidth,
    canvasHeight,
    padding,
    scale,
    tx,
    ty,
    worldToImage: [scale, 0, 0, -scale, tx, ty],
    worldBounds,
    pixiLocalBounds,
  };
}

/**
 * Converts Pixi `FrameCaptureResult.localBounds` (`yDown = true`, `{ x, y, width, height, scale }`)
 * into a Spine Y-up `CanonicalTrackViewport` with exact 1:1 pixel correspondence.
 */
export function viewportFromPixiCapture(
  localBounds: { x: number; y: number; width: number; height: number; scale?: number },
  canvas: CanvasSpecInput,
  paddingOverride?: number,
): CanonicalTrackViewport {
  const { canvasWidth, canvasHeight, padding } = resolveCanvasInput(canvas, paddingOverride);
  const width = Math.max(1e-3, localBounds.width);
  const height = Math.max(1e-3, localBounds.height);
  const safeWidth = Math.max(1, canvasWidth - padding * 2);
  const safeHeight = Math.max(1, canvasHeight - padding * 2);
  const scale = localBounds.scale && localBounds.scale > 0
    ? localBounds.scale
    : Math.min(safeWidth / width, safeHeight / height);
  const tx = canvasWidth / 2 - (localBounds.x + width / 2) * scale;
  const ty = canvasHeight / 2 - (localBounds.y + height / 2) * scale;
  const minX = localBounds.x;
  const maxX = localBounds.x + width;
  const minY = -(localBounds.y + height);
  const maxY = -localBounds.y;
  return {
    canvasWidth,
    canvasHeight,
    padding,
    scale,
    tx,
    ty,
    worldToImage: [scale, 0, 0, -scale, tx, ty],
    worldBounds: { minX, minY, maxX, maxY, width, height },
    pixiLocalBounds: { x: localBounds.x, y: localBounds.y, width, height, scale },
  };
}

/** Converts a `CanonicalTrackViewport` into Pixi Y-down `fixedLocalBounds` for `framing: 'fixed-viewport'` frame captures. */
export function viewportToPixiLocalBounds(viewport: CanonicalTrackViewport): PixiLocalBounds {
  if (viewport.pixiLocalBounds) return { ...viewport.pixiLocalBounds };
  const safeWidth = Math.max(1, viewport.canvasWidth - viewport.padding * 2);
  const safeHeight = Math.max(1, viewport.canvasHeight - viewport.padding * 2);
  const width = safeWidth / viewport.scale;
  const height = safeHeight / viewport.scale;
  const cx = (viewport.canvasWidth / 2 - viewport.tx) / viewport.scale;
  const cyPixi = (viewport.canvasHeight / 2 - viewport.ty) / viewport.scale;
  return {
    x: cx - width / 2,
    y: cyPixi - height / 2,
    width,
    height,
    scale: viewport.scale,
  };
}

export interface TrackCaptureSpecOptions {
  hiddenSlotIndices?: readonly number[];
  framing?: FramingMode;
  trackViewport?: CanonicalTrackViewport;
  fixedLocalBounds?: PixiLocalBounds;
  animationName?: string;
  timeSeconds?: number;
  samplingMode?: AnimationSamplingMode;
  canvasSize?: number;
  padding?: number;
}

/**
 * Pure builder for `FrameCaptureSpec`-compatible capture configurations across all 3 framing modes:
 * `'full-skeleton'` (default, omitting `fixedLocalBounds` for 100% legacy hash compatibility),
 * `'visible-slots'`, and `'fixed-viewport'` (populated from `fixedLocalBounds` or `trackViewport`).
 */
export function buildTrackCaptureSpec(
  template: StaticTemplate,
  options: TrackCaptureSpecOptions = {},
  defaultCanvasSize = 1024,
) {
  const animName = options.animationName ?? idleAnimationOf(template);
  const animDurMicros = template.runtimeSets[0]?.animations.find((a) => a.name === animName)?.durationMicros ?? 0;
  const wantedSeconds = Math.max(0, options.timeSeconds ?? idleReferenceTimeOf(template));
  const samplingMode: AnimationSamplingMode = options.samplingMode ?? (
    animDurMicros > 0 && Math.round(wantedSeconds * 1e6) >= animDurMicros
      ? 'animation_end'
      : 'at_key'
  );
  const canvasSize = options.trackViewport?.canvasWidth ?? options.canvasSize ?? defaultCanvasSize;
  const padding = options.trackViewport?.padding ?? options.padding ?? 48;
  const resolvedFixedBounds = options.fixedLocalBounds
    ?? (options.trackViewport ? viewportToPixiLocalBounds(options.trackViewport) : undefined);
  const framing: FramingMode = options.framing
    ?? (resolvedFixedBounds ? 'fixed-viewport' : 'full-skeleton');
  return {
    schemaVersion: 'frame-capture-spec-1' as const,
    templateId: template.templateId,
    animationName: animName,
    time: { kind: 'seconds' as const, value: wantedSeconds, samplingMode, clampToDuration: true },
    loop: false,
    skinName: null,
    canvas: { width: canvasSize, height: canvasSize, padding },
    includeSlotIdMap: false,
    framing,
    ...(framing === 'fixed-viewport' && resolvedFixedBounds ? { fixedLocalBounds: resolvedFixedBounds } : {}),
  };
}

type TextureAlphaEnvelope = {
  hasOpaque: boolean;
  maxAlpha: number;
  uMin: number;
  uMax: number;
  vMin: number;
  vMax: number;
};

const textureEnvelopeCache = new WeakMap<RgbaImage, TextureAlphaEnvelope>();

function getTextureAlphaEnvelope(tex: RgbaImage): TextureAlphaEnvelope {
  const cached = textureEnvelopeCache.get(tex);
  if (cached) return cached;
  let minX = tex.width;
  let minY = tex.height;
  let maxX = -1;
  let maxY = -1;
  let maxA = 0;
  const { width, height, rgba } = tex;
  for (let y = 0; y < height; y += 1) {
    const row = y * width;
    for (let x = 0; x < width; x += 1) {
      const a = rgba[(row + x) * 4 + 3];
      if (a > maxA) maxA = a;
      if (a > 4) {
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  const env: TextureAlphaEnvelope = maxX >= minX && width > 0 && height > 0
    ? {
        hasOpaque: true,
        maxAlpha: maxA / 255,
        uMin: minX / width,
        uMax: (maxX + 1) / width,
        vMin: minY / height,
        vMax: (maxY + 1) / height,
      }
    : {
        hasOpaque: false,
        maxAlpha: maxA / 255,
        uMin: 0,
        uMax: 1,
        vMin: 0,
        vMax: 1,
      };
  textureEnvelopeCache.set(tex, env);
  return env;
}

function toSlotSet(slots: ReadonlySet<number> | readonly number[]): Set<number> {
  return slots instanceof Set ? new Set(slots) : new Set(slots);
}

/**
 * Computes Spine Y-up world-space bounding box across active attachments belonging to `visibleSlots` at `pose`.
 * When `originals` is provided, trims empty transparent margins on `SkelRegion` quads and skips fully transparent textures.
 */
export function computePoseSlotsWorldBounds(
  doc: SkelDoc,
  pose: EvaluatedPoseSnapshot,
  visibleSlots: ReadonlySet<number> | readonly number[],
  originals?: ReadonlyMap<string, RgbaImage | null>,
  options: { skinName?: string | null; trimTransparentMargins?: boolean } = {},
): WorldBoundsBox {
  const allowed = toSlotSet(visibleSlots);
  const trimMargins = options.trimTransparentMargins !== false && Boolean(originals && originals.size > 0);

  const measure = (requirePositiveAlpha: boolean): WorldBoundsBox | null => {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    const include = (wx: number, wy: number) => {
      if (!Number.isFinite(wx) || !Number.isFinite(wy)) return;
      if (wx < minX) minX = wx;
      if (wy < minY) minY = wy;
      if (wx > maxX) maxX = wx;
      if (wy > maxY) maxY = wy;
    };

    for (const active of pose.activeSlots) {
      if (!allowed.has(active.slot)) continue;
      const slot = doc.slots[active.slot];
      const bw = slot ? pose.bones[slot.bone] : undefined;
      if (!slot || !bw) continue;
      const slotAlpha = pose.slotAlphas?.[active.slot] ?? decodeRgba8888(slot.color)[3];
      if (requirePositiveAlpha && slotAlpha <= 1e-3) continue;

      const resolved = resolvePoseSkinAttachment(doc, active.slot, active.attachment, options.skinName);
      if (!resolved) continue;
      const att = resolved.attachment;
      if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
      const attAlpha = decodeRgba8888(att.color)[3];
      if (requirePositiveAlpha && slotAlpha * attAlpha <= 1e-3) continue;

      const regionName = attachmentPath(doc, resolved.key, att);
      const tex = regionName && originals ? originals.get(regionName) ?? null : null;
      const env = tex ? getTextureAlphaEnvelope(tex) : null;
      if (requirePositiveAlpha && env && !env.hasOpaque) continue;

      if (att.type === 'region') {
        const u0 = trimMargins && env ? env.uMin : 0;
        const u1 = trimMargins && env ? env.uMax : 1;
        const v0 = trimMargins && env ? env.vMin : 0;
        const v1 = trimMargins && env ? env.vMax : 1;
        const w = att.width * att.scaleX;
        const h = att.height * att.scaleY;
        const lx0 = (u0 - 0.5) * w;
        const lx1 = (u1 - 0.5) * w;
        const ly0 = (0.5 - v1) * h;
        const ly1 = (0.5 - v0) * h;
        const rad = (att.rotation * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        for (const [cx, cy] of [[lx0, ly0], [lx1, ly0], [lx1, ly1], [lx0, ly1]] as const) {
          const lx = att.x + cx * cos - cy * sin;
          const ly = att.y + cx * sin + cy * cos;
          include(bw.a * lx + bw.b * ly + bw.worldX, bw.c * lx + bw.d * ly + bw.worldY);
        }
      } else {
        const parentInfo = att.type === 'linkedmesh'
          ? resolveLinkedMeshParent(doc, active.slot, resolved.skinIndex, att)
          : null;
        const mesh = att.type === 'mesh' ? att : parentInfo?.mesh ?? null;
        if (!mesh) continue;
        const deform = getPoseAttachmentDeform(doc, pose, active.slot, active.attachment, options.skinName);
        const pts = meshWorldPoints(mesh, slot.bone, pose.bones, deform);
        if (trimMargins && env && mesh.triangles.length >= 3) {
          let includedAny = false;
          for (let t = 0; t + 2 < mesh.triangles.length; t += 3) {
            const i0 = mesh.triangles[t];
            const i1 = mesh.triangles[t + 1];
            const i2 = mesh.triangles[t + 2];
            const tUMin = Math.min(mesh.uvs[i0 * 2], mesh.uvs[i1 * 2], mesh.uvs[i2 * 2]);
            const tUMax = Math.max(mesh.uvs[i0 * 2], mesh.uvs[i1 * 2], mesh.uvs[i2 * 2]);
            const tVMin = Math.min(mesh.uvs[i0 * 2 + 1], mesh.uvs[i1 * 2 + 1], mesh.uvs[i2 * 2 + 1]);
            const tVMax = Math.max(mesh.uvs[i0 * 2 + 1], mesh.uvs[i1 * 2 + 1], mesh.uvs[i2 * 2 + 1]);
            if (tUMax < env.uMin || tUMin > env.uMax || tVMax < env.vMin || tVMin > env.vMax) continue;
            if (pts[i0]) include(pts[i0][0], pts[i0][1]);
            if (pts[i1]) include(pts[i1][0], pts[i1][1]);
            if (pts[i2]) include(pts[i2][0], pts[i2][1]);
            includedAny = true;
          }
          if (!includedAny) {
            for (const [wx, wy] of pts) include(wx, wy);
          }
        } else {
          for (const [wx, wy] of pts) include(wx, wy);
        }
      }
    }

    if (!Number.isFinite(minX) || !Number.isFinite(minY) || maxX <= minX || maxY <= minY) return null;
    return {
      minX,
      minY,
      maxX,
      maxY,
      width: Math.max(1e-3, maxX - minX),
      height: Math.max(1e-3, maxY - minY),
    };
  };

  const hit = measure(true) ?? measure(false);
  if (hit) return hit;

  // Fallback to bones owning visibleSlots if no drawable attachments are active on this frame.
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const slotIdx of allowed) {
    const bw = pose.bones[doc.slots[slotIdx]?.bone ?? -1];
    if (!bw) continue;
    minX = Math.min(minX, bw.worldX - 20);
    maxX = Math.max(maxX, bw.worldX + 20);
    minY = Math.min(minY, bw.worldY - 20);
    maxY = Math.max(maxY, bw.worldY + 20);
  }
  if (!Number.isFinite(minX)) {
    return { minX: -120, minY: 0, maxX: 120, maxY: 240, width: 240, height: 240 };
  }
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(1, maxX - minX),
    height: Math.max(1, maxY - minY),
  };
}

/**
 * Computes a frozen `CanonicalTrackViewport` for `framing === 'visible-slots'` by hiding all slots
 * outside `visibleSlots` first, measuring active visible attachment bounds, and fitting with `padding`.
 */
export function computeVisibleSlotsViewport(
  doc: SkelDoc,
  pose: EvaluatedPoseSnapshot,
  visibleSlots: ReadonlySet<number> | readonly number[],
  canvasSize: CanvasSpecInput = 1024,
  padding = 48,
  originals?: ReadonlyMap<string, RgbaImage | null>,
): CanonicalTrackViewport {
  const bounds = computePoseSlotsWorldBounds(doc, pose, visibleSlots, originals);
  return viewportFromWorldBounds(bounds, canvasSize, padding);
}

// ============================================================================
// 5-Tier Resource Lifecycle & Reverse-DrawOrder Transmittance Visibility Engine
// ============================================================================

export const MIN_VISIBLE_ALPHA_THRESHOLD = 0.02;

export type ResourceVisibilityTier =
  | 'static_unreferenced'
  | 'static_unmounted'
  | 'sampled_transparent'
  | 'sampled_occluded'
  | 'visible_intermittent'
  | 'visible_resident';

export type ResourceConservativeAction =
  | 'skip_generation'
  | 'preserve_original'
  | 'preserve_or_harmonize'
  | 'generate_or_complete';

export interface TransmittanceRasterLayer {
  slotIndex: number;
  slotName?: string | null;
  regionName: string;
  attachmentName?: string | null;
  /** Spine blendMode: `0 = normal`, `1 = additive`, `2 = multiply`, `3 = screen`. */
  blendMode: number;
  slotAlpha?: number;
  effectiveTintAlpha?: number;
  /** Compact pixel indices (`y * width + x`) covered by this slot layer. */
  pixels: Int32Array | readonly number[];
  /** Straight-alpha opacity `alpha_i` in `[0, 1]` at each corresponding pixel in `pixels`. */
  alphas: Float32Array | readonly number[];
  /** Optional RGB triples (`length = pixels.length * 3`, 0..255) for back-to-front color compositing. */
  rgbs?: Uint8Array;
}

export interface SlotTransmittanceStats {
  drawIndex: number;
  slotIndex: number;
  slotName: string;
  regionName: string;
  attachmentName: string;
  blendMode: number;
  slotAlpha: number;
  effectiveTintAlpha: number;
  coveredPixels: number;
  sourceAlphaSum: number;
  /** Reverse-DrawOrder normal-blend foreground-transmitted contribution `sum(T_front * alpha_i)`. */
  transmittedContributionSum: number;
  /** Ratio `transmittedContributionSum / sourceAlphaSum` for normal blend (or `effectCoverageRatio` for effect blend). */
  visibleRatio: number;
  /** Separate foreground-transmitted coverage for non-normal (`additive / multiply / screen`) layers. */
  effectTransmittedSum: number;
  effectCoverageRatio: number;
}

export interface RegionFrameVisibilityStats {
  regionName: string;
  mountedSlotIndices: number[];
  hasNormalBlend: boolean;
  hasEffectBlend: boolean;
  maxEffectiveAlpha: number;
  coveredPixels: number;
  sourceAlphaSum: number;
  transmittedContributionSum: number;
  visibleRatio: number;
  maxSlotVisibleRatio: number;
  effectSourceAlphaSum: number;
  effectTransmittedSum: number;
  effectCoverageRatio: number;
}

export interface LayerStackTransmittanceResult {
  width: number;
  height: number;
  slots: SlotTransmittanceStats[];
  regions: Map<string, RegionFrameVisibilityStats>;
  /** Final foreground-to-background transmittance map (`1.0` = open background, `0.0` = fully opaque normal layer). */
  finalTransmittance: Float32Array;
  /** Optional back-to-front (`drawOrder`) color-composited RGBA image when `compositeColor === true`. */
  compositeImage?: RgbaImage;
}

export interface PoseFrameVisibilityResult extends LayerStackTransmittanceResult {
  viewport: CanonicalTrackViewport;
}

export interface TemporalVisibilityFrameHit {
  animation: string;
  timeSeconds: number;
  visibleRatio: number;
}

export interface RegionVisibilityProfile {
  regionName: string;
  tier: ResourceVisibilityTier;
  action: ResourceConservativeAction;
  skinReferenceCount: number;
  staticMountCount: number;
  sampledMountFrameCount: number;
  maxEffectiveAlpha: number;
  idleMounted: boolean;
  idleVisibility: number;
  maxVisibility: number;
  meanActiveVisibility: number;
  maxEffectCoverage: number;
  activeAnimations: string[];
  peakFrame: TemporalVisibilityFrameHit | null;
  supplementaryRevealFrames: TemporalVisibilityFrameHit[];
}

export interface TemplateVisibilityReport {
  templateId: string;
  idleAnimation: string;
  idleReferenceTime: number;
  sampledFrameCount: number;
  regions: Record<string, RegionVisibilityProfile>;
  tierCounts: Record<ResourceVisibilityTier, number>;
  byTier: Record<ResourceVisibilityTier, string[]>;
}

export interface AnalyzeTemplateVisibilityOptions {
  idleAnimation?: string;
  idleReferenceTime?: number;
  rasterSize?: number;
  padding?: number;
  sampleHz?: number;
  animations?: readonly string[];
  visibleSlots?: ReadonlySet<number> | readonly number[];
  hiddenSlotIndices?: ReadonlySet<number> | readonly number[];
  transparentThreshold?: number;
  skinName?: string | null;
}

/**
 * Evaluates a bottom-to-top (`drawOrder`) layer stack using the two directional rules of Stage 2:
 *  1. Color compositing (when `compositeColor === true`) runs **back-to-front** (`0 -> layers.length - 1`);
 *  2. Independent part visibility contribution runs **REVERSE `drawOrder` (front-to-back)** (`layers.length - 1 -> 0`)
 *     accumulating `T_front` (initialized to `1.0` per pixel):
 *     - Normal blend (`blendMode === 0`): `deltaC = T_front * alpha_i`, `T_front *= (1 - alpha_i)`.
 *     - Non-normal blends (`additive=1`, `multiply=2`, `screen=3`): records separate `effectTransmittedSum = T_front * alpha_i`
 *       WITHOUT decrementing `T_front`, so solid bodies behind effect glows are never falsely zeroed!
 *     - Shared textures across multiple slots accumulate per-slot first, then aggregate by `regionName`.
 */
export function evaluateLayerStackTransmittance(
  layers: ReadonlyArray<TransmittanceRasterLayer>,
  width: number,
  height: number,
  options: { compositeColor?: boolean } = {},
): LayerStackTransmittanceResult {
  const totalPixels = Math.max(1, width * height);
  let compositeImage: RgbaImage | undefined;

  // 1. Optional Color Compositing: Normal DrawOrder (Back-to-Front: 0 -> N - 1)
  if (options.compositeColor) {
    compositeImage = createImage(width, height);
    const out = compositeImage.rgba;
    for (let i = 0; i < layers.length; i += 1) {
      const layer = layers[i];
      const { pixels, alphas, rgbs, blendMode } = layer;
      for (let k = 0; k < pixels.length; k += 1) {
        const p = pixels[k];
        if (p < 0 || p >= totalPixels) continue;
        const srcA = clamp01(alphas[k]);
        if (srcA <= 0) continue;
        const sr = rgbs ? rgbs[k * 3] : 255;
        const sg = rgbs ? rgbs[k * 3 + 1] : 255;
        const sb = rgbs ? rgbs[k * 3 + 2] : 255;
        const at = p * 4;
        const dstA = out[at + 3] / 255;

        if (blendMode === 1) {
          // Additive
          out[at] = Math.min(255, Math.round(out[at] + sr * srcA));
          out[at + 1] = Math.min(255, Math.round(out[at + 1] + sg * srcA));
          out[at + 2] = Math.min(255, Math.round(out[at + 2] + sb * srcA));
          out[at + 3] = Math.min(255, Math.round((dstA + srcA * (1 - dstA)) * 255));
        } else if (blendMode === 2) {
          // Multiply
          const mr = (out[at] * sr) / 255;
          const mg = (out[at + 1] * sg) / 255;
          const mb = (out[at + 2] * sb) / 255;
          const outA = srcA + dstA * (1 - srcA);
          if (outA > 1e-6) {
            out[at] = Math.min(255, Math.round((mr * dstA * srcA + sr * srcA * (1 - dstA) + out[at] * dstA * (1 - srcA)) / outA));
            out[at + 1] = Math.min(255, Math.round((mg * dstA * srcA + sg * srcA * (1 - dstA) + out[at + 1] * dstA * (1 - srcA)) / outA));
            out[at + 2] = Math.min(255, Math.round((mb * dstA * srcA + sb * srcA * (1 - dstA) + out[at + 2] * dstA * (1 - srcA)) / outA));
            out[at + 3] = Math.min(255, Math.round(outA * 255));
          }
        } else if (blendMode === 3) {
          // Screen
          const scrR = 255 - ((255 - out[at]) * (255 - Math.round(sr * srcA))) / 255;
          const scrG = 255 - ((255 - out[at + 1]) * (255 - Math.round(sg * srcA))) / 255;
          const scrB = 255 - ((255 - out[at + 2]) * (255 - Math.round(sb * srcA))) / 255;
          out[at] = Math.min(255, Math.round(scrR));
          out[at + 1] = Math.min(255, Math.round(scrG));
          out[at + 2] = Math.min(255, Math.round(scrB));
          out[at + 3] = Math.min(255, Math.round((dstA + srcA * (1 - dstA)) * 255));
        } else {
          // Normal source-over
          const outA = srcA + dstA * (1 - srcA);
          if (outA > 1e-6) {
            const dstW = dstA * (1 - srcA);
            out[at] = Math.min(255, Math.round((sr * srcA + out[at] * dstW) / outA));
            out[at + 1] = Math.min(255, Math.round((sg * srcA + out[at + 1] * dstW) / outA));
            out[at + 2] = Math.min(255, Math.round((sb * srcA + out[at + 2] * dstW) / outA));
            out[at + 3] = Math.min(255, Math.round(outA * 255));
          }
        }
      }
    }
  }

  // 2. Independent Part Visibility Contribution: REVERSE DrawOrder (Front-to-Back: N - 1 -> 0)
  const T_front = new Float32Array(totalPixels).fill(1.0);
  const slotStats: SlotTransmittanceStats[] = new Array(layers.length);

  for (let drawIndex = layers.length - 1; drawIndex >= 0; drawIndex -= 1) {
    const layer = layers[drawIndex];
    const { pixels, alphas, blendMode } = layer;
    const isNormal = blendMode === 0;
    let coveredPixels = 0;
    let maxPixelAlpha = 0;
    let sourceAlphaSum = 0;
    let transmittedContributionSum = 0;
    let effectTransmittedSum = 0;

    for (let k = 0; k < pixels.length; k += 1) {
      const p = pixels[k];
      if (p < 0 || p >= totalPixels) continue;
      const alpha_i = clamp01(alphas[k]);
      if (alpha_i <= 0) continue;
      coveredPixels += 1;
      if (alpha_i > maxPixelAlpha) maxPixelAlpha = alpha_i;
      sourceAlphaSum += alpha_i;
      const tFront = T_front[p];

      if (isNormal) {
        const deltaC = tFront * alpha_i;
        transmittedContributionSum += deltaC;
        T_front[p] = tFront * (1 - alpha_i);
      } else {
        // Non-normal blends (additive / multiply / screen): record effect coverage WITHOUT zeroing T_front!
        effectTransmittedSum += tFront * alpha_i;
      }
    }

    const normalRatio = sourceAlphaSum > 0 ? transmittedContributionSum / sourceAlphaSum : 0;
    const effectRatio = sourceAlphaSum > 0 ? effectTransmittedSum / sourceAlphaSum : 0;
    slotStats[drawIndex] = {
      drawIndex,
      slotIndex: layer.slotIndex,
      slotName: layer.slotName ?? `slot_${layer.slotIndex}`,
      regionName: layer.regionName,
      attachmentName: layer.attachmentName ?? layer.regionName,
      blendMode,
      slotAlpha: layer.slotAlpha ?? 1,
      effectiveTintAlpha: layer.effectiveTintAlpha ?? (maxPixelAlpha || (layer.slotAlpha ?? 1)),
      coveredPixels,
      sourceAlphaSum,
      transmittedContributionSum,
      visibleRatio: isNormal ? normalRatio : effectRatio,
      effectTransmittedSum,
      effectCoverageRatio: effectRatio,
    };
  }

  // 3. Aggregate per-slot visibility by `regionName` (handling shared textures across multiple slots)
  const regions = new Map<string, RegionFrameVisibilityStats>();
  for (const st of slotStats) {
    let agg = regions.get(st.regionName);
    if (!agg) {
      agg = {
        regionName: st.regionName,
        mountedSlotIndices: [],
        hasNormalBlend: false,
        hasEffectBlend: false,
        maxEffectiveAlpha: 0,
        coveredPixels: 0,
        sourceAlphaSum: 0,
        transmittedContributionSum: 0,
        visibleRatio: 0,
        maxSlotVisibleRatio: 0,
        effectSourceAlphaSum: 0,
        effectTransmittedSum: 0,
        effectCoverageRatio: 0,
      };
      regions.set(st.regionName, agg);
    }
    if (!agg.mountedSlotIndices.includes(st.slotIndex)) {
      agg.mountedSlotIndices.push(st.slotIndex);
    }
    agg.coveredPixels += st.coveredPixels;
    if (st.effectiveTintAlpha > agg.maxEffectiveAlpha) {
      agg.maxEffectiveAlpha = st.effectiveTintAlpha;
    }
    if (st.visibleRatio > agg.maxSlotVisibleRatio) {
      agg.maxSlotVisibleRatio = st.visibleRatio;
    }
    if (st.blendMode === 0) {
      agg.hasNormalBlend = true;
      agg.sourceAlphaSum += st.sourceAlphaSum;
      agg.transmittedContributionSum += st.transmittedContributionSum;
    } else {
      agg.hasEffectBlend = true;
      agg.effectSourceAlphaSum += st.sourceAlphaSum;
      agg.effectTransmittedSum += st.effectTransmittedSum;
    }
  }

  for (const agg of regions.values()) {
    agg.effectCoverageRatio = agg.effectSourceAlphaSum > 0
      ? agg.effectTransmittedSum / agg.effectSourceAlphaSum
      : 0;
    if (agg.hasNormalBlend) {
      agg.visibleRatio = agg.sourceAlphaSum > 0
        ? agg.transmittedContributionSum / agg.sourceAlphaSum
        : 0;
    } else {
      agg.visibleRatio = agg.effectCoverageRatio;
    }
  }

  return {
    width,
    height,
    slots: slotStats,
    regions,
    finalTransmittance: T_front,
    ...(compositeImage ? { compositeImage } : {}),
  };
}

type ScratchRasterBuffers = {
  size: number;
  stampGen: Int32Array;
  stampAlpha: Float32Array;
  stampRgb: Uint8Array;
  genCounter: number;
};

function makeScratchBuffers(totalPixels: number): ScratchRasterBuffers {
  return {
    size: totalPixels,
    stampGen: new Int32Array(totalPixels),
    stampAlpha: new Float32Array(totalPixels),
    stampRgb: new Uint8Array(totalPixels * 3),
    genCounter: 0,
  };
}

/**
 * Rasterizes an `EvaluatedPoseSnapshot` of `doc` onto a CPU viewport and computes exact reverse-DrawOrder
 * foreground-transmitted visibility for every active slot & atlas region.
 */
export function evaluatePoseFrameVisibility(
  doc: SkelDoc,
  pose: EvaluatedPoseSnapshot,
  originals?: ReadonlyMap<string, RgbaImage | null>,
  options: {
    viewport?: CanonicalTrackViewport;
    rasterSize?: number;
    padding?: number;
    visibleSlots?: ReadonlySet<number> | readonly number[];
    hiddenSlotIndices?: ReadonlySet<number> | readonly number[];
    compositeColor?: boolean;
    skinName?: string | null;
    _scratch?: ScratchRasterBuffers;
  } = {},
): PoseFrameVisibilityResult {
  const hidden = options.hiddenSlotIndices ? toSlotSet(options.hiddenSlotIndices) : new Set<number>();
  const allowed = options.visibleSlots
    ? toSlotSet(options.visibleSlots)
    : new Set<number>(doc.slots.map((_, idx) => idx).filter((idx) => !hidden.has(idx)));
  for (const h of hidden) allowed.delete(h);

  const rasterSize = Math.max(32, Math.round(options.rasterSize ?? 256));
  const padding = Math.max(4, Math.round(options.padding ?? Math.round(rasterSize * 0.05)));
  const viewport = options.viewport ?? computeVisibleSlotsViewport(doc, pose, allowed, rasterSize, padding, originals);
  const width = viewport.canvasWidth;
  const height = viewport.canvasHeight;
  const totalPixels = width * height;
  const scratch = options._scratch && options._scratch.size === totalPixels
    ? options._scratch
    : makeScratchBuffers(totalPixels);
  const wantColor = Boolean(options.compositeColor);

  const activeBySlot = new Map<number, string>();
  for (const item of pose.activeSlots) activeBySlot.set(item.slot, item.attachment);

  const layers: TransmittanceRasterLayer[] = [];

  for (const slotIdx of pose.drawOrder) {
    if (!allowed.has(slotIdx)) continue;
    const attName = activeBySlot.get(slotIdx);
    if (!attName) continue;
    const slot = doc.slots[slotIdx];
    const bw = slot ? pose.bones[slot.bone] : undefined;
    if (!slot || !bw) continue;

    const resolved = resolvePoseSkinAttachment(doc, slotIdx, attName, options.skinName);
    if (!resolved) continue;
    const att = resolved.attachment;
    if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;

    const regionName = attachmentPath(doc, resolved.key, att);
    if (!regionName) continue;

    const slotRgba = pose.slotColors?.[slotIdx] ?? decodeRgba8888(slot.color);
    const slotAlpha = clamp01(pose.slotAlphas?.[slotIdx] ?? slotRgba[3]);
    const attRgba = decodeRgba8888(att.color);
    const tintAlpha = clamp01(slotAlpha * attRgba[3]);
    const tintR = clamp01(slotRgba[0] * attRgba[0]);
    const tintG = clamp01(slotRgba[1] * attRgba[1]);
    const tintB = clamp01(slotRgba[2] * attRgba[2]);

    const tex = originals ? originals.get(regionName) ?? null : null;
    const texMaxAlpha = tex ? getTextureAlphaEnvelope(tex).maxAlpha : 1;
    const effectiveMaxAlpha = tintAlpha * texMaxAlpha;

    let screenPts: Array<[number, number]> = [];
    let uvs: Array<[number, number]> = [];
    let tris: readonly number[] = [];

    if (att.type === 'region') {
      const hw = (att.width * att.scaleX) / 2;
      const hh = (att.height * att.scaleY) / 2;
      const rad = (att.rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const corner = (lx0: number, ly0: number): [number, number] => {
        const lx = att.x + lx0 * cos - ly0 * sin;
        const ly = att.y + lx0 * sin + ly0 * cos;
        return worldToImagePoint(viewport, bw.a * lx + bw.b * ly + bw.worldX, bw.c * lx + bw.d * ly + bw.worldY);
      };
      screenPts = [corner(-hw, hh), corner(hw, hh), corner(hw, -hh), corner(-hw, -hh)];
      uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
      tris = [0, 1, 2, 0, 2, 3];
    } else {
      const parentInfo = att.type === 'linkedmesh'
        ? resolveLinkedMeshParent(doc, slotIdx, resolved.skinIndex, att)
        : null;
      const mesh = att.type === 'mesh' ? att : parentInfo?.mesh ?? null;
      if (!mesh) continue;
      const deform = getPoseAttachmentDeform(doc, pose, slotIdx, attName, options.skinName);
      const worldPts = meshWorldPoints(mesh, slot.bone, pose.bones, deform);
      screenPts = worldPts.map(([wx, wy]) => worldToImagePoint(viewport, wx, wy));
      uvs = screenPts.map((_, idx) => [mesh.uvs[idx * 2], mesh.uvs[idx * 2 + 1]]);
      tris = mesh.triangles;
    }

    scratch.genCounter += 1;
    if (scratch.genCounter >= 0x7ffffff0) {
      scratch.stampGen.fill(0);
      scratch.genCounter = 1;
    }
    const gen = scratch.genCounter;
    const touched: number[] = [];

    if (tintAlpha > 0) {
      for (let t = 0; t + 2 < tris.length; t += 3) {
        const i0 = tris[t];
        const i1 = tris[t + 1];
        const i2 = tris[t + 2];
        const p0 = screenPts[i0];
        const p1 = screenPts[i1];
        const p2 = screenPts[i2];
        if (!p0 || !p1 || !p2) continue;
        const u0 = uvs[i0];
        const u1 = uvs[i1];
        const u2 = uvs[i2];
        const denom = (p1[1] - p2[1]) * (p0[0] - p2[0]) + (p2[0] - p1[0]) * (p0[1] - p2[1]);
        if (Math.abs(denom) < 1e-5) continue;
        const invDenom = 1 / denom;

        const minX = Math.max(0, Math.floor(Math.min(p0[0], p1[0], p2[0])));
        const maxX = Math.min(width - 1, Math.ceil(Math.max(p0[0], p1[0], p2[0])));
        const minY = Math.max(0, Math.floor(Math.min(p0[1], p1[1], p2[1])));
        const maxY = Math.min(height - 1, Math.ceil(Math.max(p0[1], p1[1], p2[1])));

        for (let y = minY; y <= maxY; y += 1) {
          const py = y + 0.5;
          const row = y * width;
          for (let x = minX; x <= maxX; x += 1) {
            const px = x + 0.5;
            const w0 = ((p1[1] - p2[1]) * (px - p2[0]) + (p2[0] - p1[0]) * (py - p2[1])) * invDenom;
            if (w0 < -1e-5) continue;
            const w1 = ((p2[1] - p0[1]) * (px - p2[0]) + (p0[0] - p2[0]) * (py - p2[1])) * invDenom;
            if (w1 < -1e-5) continue;
            const w2 = 1 - w0 - w1;
            if (w2 < -1e-5) continue;

            let texA = 1;
            let tr = 255;
            let tg = 255;
            let tb = 255;
            if (tex && tex.width > 0 && tex.height > 0) {
              const u = w0 * u0[0] + w1 * u1[0] + w2 * u2[0];
              const v = w0 * u0[1] + w1 * u1[1] + w2 * u2[1];
              const txPx = Math.max(0, Math.min(tex.width - 1, Math.floor(u * tex.width)));
              const tyPx = Math.max(0, Math.min(tex.height - 1, Math.floor(v * tex.height)));
              const sAt = (tyPx * tex.width + txPx) * 4;
              texA = tex.rgba[sAt + 3] / 255;
              if (texA <= 0) continue;
              if (wantColor) {
                tr = tex.rgba[sAt];
                tg = tex.rgba[sAt + 1];
                tb = tex.rgba[sAt + 2];
              }
            }

            const alpha = clamp01(texA * tintAlpha);
            if (alpha <= 0) continue;
            const pIdx = row + x;
            if (scratch.stampGen[pIdx] !== gen) {
              scratch.stampGen[pIdx] = gen;
              scratch.stampAlpha[pIdx] = alpha;
              if (wantColor) {
                const cAt = pIdx * 3;
                scratch.stampRgb[cAt] = Math.round(tr * tintR);
                scratch.stampRgb[cAt + 1] = Math.round(tg * tintG);
                scratch.stampRgb[cAt + 2] = Math.round(tb * tintB);
              }
              touched.push(pIdx);
            } else if (alpha > scratch.stampAlpha[pIdx]) {
              scratch.stampAlpha[pIdx] = alpha;
              if (wantColor) {
                const cAt = pIdx * 3;
                scratch.stampRgb[cAt] = Math.round(tr * tintR);
                scratch.stampRgb[cAt + 1] = Math.round(tg * tintG);
                scratch.stampRgb[cAt + 2] = Math.round(tb * tintB);
              }
            }
          }
        }
      }
    }

    const pixelsArr = new Int32Array(touched.length);
    const alphasArr = new Float32Array(touched.length);
    const rgbsArr = wantColor ? new Uint8Array(touched.length * 3) : undefined;
    for (let k = 0; k < touched.length; k += 1) {
      const pIdx = touched[k];
      pixelsArr[k] = pIdx;
      alphasArr[k] = scratch.stampAlpha[pIdx];
      if (rgbsArr) {
        const cAt = pIdx * 3;
        rgbsArr[k * 3] = scratch.stampRgb[cAt];
        rgbsArr[k * 3 + 1] = scratch.stampRgb[cAt + 1];
        rgbsArr[k * 3 + 2] = scratch.stampRgb[cAt + 2];
      }
    }

    layers.push({
      slotIndex: slotIdx,
      slotName: slot.name ?? `slot_${slotIdx}`,
      regionName,
      attachmentName: attName,
      blendMode: slot.blendMode,
      slotAlpha,
      effectiveTintAlpha: effectiveMaxAlpha,
      pixels: pixelsArr,
      alphas: alphasArr,
      ...(rgbsArr ? { rgbs: rgbsArr } : {}),
    });
  }

  const stackResult = evaluateLayerStackTransmittance(layers, width, height, {
    compositeColor: wantColor,
  });

  return {
    ...stackResult,
    viewport,
  };
}

function collectVisibilitySampleTimes(anim: SkelAnimation, sampleHz: number): number[] {
  const dur = skelAnimationDuration(anim);
  if (dur <= 0) return [0];
  const switchTimes = collectAnimationSwitchTimes(anim);
  const rawSet = new Set<number>([0, dur, ...switchTimes]);

  const tickCount = Math.max(1, Math.min(40, Math.ceil(dur * sampleHz)));
  for (let i = 0; i <= tickCount; i += 1) {
    rawSet.add((dur * i) / tickCount);
  }
  for (const s of anim.slots) {
    for (const tl of s.timelines) {
      if (tl.type === 1 || tl.type === 2) {
        for (const f of tl.frames) {
          const t = f.values[0];
          if (typeof t === 'number' && Number.isFinite(t) && t >= 0 && t <= dur) rawSet.add(t);
        }
      }
    }
  }

  const sorted = [...rawSet].sort((a, b) => a - b);
  if (sorted.length <= 48) return sorted;

  // Keep all discrete switch keys + endpoints + uniformly subsampled intermediate timestamps.
  const mustKeep = new Set<number>([0, dur, ...switchTimes]);
  const kept = new Set<number>(mustKeep);
  const stride = Math.max(1, Math.floor(sorted.length / Math.max(8, 48 - mustKeep.size)));
  for (let i = 0; i < sorted.length; i += stride) kept.add(sorted[i]);
  return [...kept].sort((a, b) => a - b);
}

/**
 * 5-Tier Resource Lifecycle & Reverse-DrawOrder Transmittance Visibility Analyzer across a template's
 * static skin/slot/keyframe references and multi-animation sampled timelines:
 *  1. `static_unreferenced`: present in atlas parts, 0 attachment entries in `doc.skins` -> `skip_generation`
 *  2. `static_unmounted`: defined in `doc.skins`, 0 mounts across setup slots & all `SLOT_ATTACHMENT` keyframes -> `skip_generation`
 *  3. `sampled_transparent`: mounted, but effective opacity `<= transparentThreshold` (`0.02`) across all sampled frames -> `preserve_original` (never deleted!)
 *  4. `sampled_occluded`: mounted with opacity `> 0.02`, but reverse-DrawOrder foreground transmittance `=== 0` -> `preserve_or_harmonize`
 *  5. `visible_intermittent` / `visible_resident`: foreground-transmitted visibility `> 0` -> `generate_or_complete`
 */
export function analyzeTemplateVisibility(
  template: StaticTemplate,
  doc: SkelDoc,
  originals?: ReadonlyMap<string, RgbaImage | null>,
  options: AnalyzeTemplateVisibilityOptions = {},
): TemplateVisibilityReport {
  const transparentThreshold = options.transparentThreshold ?? MIN_VISIBLE_ALPHA_THRESHOLD;
  const rasterSize = Math.max(64, Math.round(options.rasterSize ?? 256));
  const padding = Math.max(4, Math.round(options.padding ?? Math.round(rasterSize * 0.05)));
  const sampleHz = Math.max(2, options.sampleHz ?? 12);
  const idleAnimation = options.idleAnimation ?? idleAnimationOf(template);
  const idleReferenceTime = options.idleReferenceTime ?? idleReferenceTimeOf(template);

  const hidden = options.hiddenSlotIndices ? toSlotSet(options.hiddenSlotIndices) : new Set<number>();
  const allowed = options.visibleSlots
    ? toSlotSet(options.visibleSlots)
    : new Set<number>(doc.slots.map((_, idx) => idx).filter((idx) => !hidden.has(idx)));
  for (const h of hidden) allowed.delete(h);

  // Step 1: Collect static slot attachment mounts (setup pose + every animation SLOT_ATTACHMENT keyframe).
  const staticMountsBySlot = new Map<number, Map<string, number>>();
  doc.slots.forEach((slot, slotIdx) => {
    const counts = new Map<string, number>();
    const setupAtt = refString(doc, slot.attachment);
    if (setupAtt) counts.set(setupAtt, (counts.get(setupAtt) ?? 0) + 1);
    staticMountsBySlot.set(slotIdx, counts);
  });
  for (const anim of doc.animations) {
    for (const sEntry of anim.slots) {
      const counts = staticMountsBySlot.get(sEntry.slot);
      if (!counts) continue;
      for (const tl of sEntry.timelines) {
        if (tl.type !== 0) continue;
        for (const frame of tl.frames) {
          const attName = refString(doc, frame.values[1] as number);
          if (attName) counts.set(attName, (counts.get(attName) ?? 0) + 1);
        }
      }
    }
  }

  // Step 2: Count skin references & static mount counts per regionName.
  const allRegionNames = new Set<string>(
    (template.runtimeSets[0]?.parts ?? []).map((p) => p.regionName),
  );
  const skinRefCount = new Map<string, number>();
  const staticMountCount = new Map<string, number>();

  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      const slotMounts = staticMountsBySlot.get(group.slot);
      for (const entry of group.entries) {
        const att = entry.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
        const regionName = attachmentPath(doc, entry.key, att);
        if (!regionName) continue;
        allRegionNames.add(regionName);
        skinRefCount.set(regionName, (skinRefCount.get(regionName) ?? 0) + 1);

        if (allowed.has(group.slot) && slotMounts) {
          const keyName = refString(doc, entry.key);
          const attOwnName = refString(doc, att.name);
          let mounts = 0;
          if (keyName) mounts += slotMounts.get(keyName) ?? 0;
          if (attOwnName && attOwnName !== keyName) mounts += slotMounts.get(attOwnName) ?? 0;
          if (mounts > 0) {
            staticMountCount.set(regionName, (staticMountCount.get(regionName) ?? 0) + mounts);
          }
        }
      }
    }
  }

  type RegionAccumulator = {
    sampledMountFrameCount: number;
    maxEffectiveAlpha: number;
    idleMounted: boolean;
    idleVisibility: number;
    idleFramesMounted: number;
    idleFramesTotal: number;
    maxVisibility: number;
    sumActiveVisibility: number;
    maxEffectCoverage: number;
    activeAnimations: Set<string>;
    peakFrame: TemporalVisibilityFrameHit | null;
    bestByAnim: Map<string, TemporalVisibilityFrameHit>;
  };

  const accByRegion = new Map<string, RegionAccumulator>();
  for (const rName of allRegionNames) {
    accByRegion.set(rName, {
      sampledMountFrameCount: 0,
      maxEffectiveAlpha: 0,
      idleMounted: false,
      idleVisibility: 0,
      idleFramesMounted: 0,
      idleFramesTotal: 0,
      maxVisibility: 0,
      sumActiveVisibility: 0,
      maxEffectCoverage: 0,
      activeAnimations: new Set<string>(),
      peakFrame: null,
      bestByAnim: new Map<string, TemporalVisibilityFrameHit>(),
    });
  }

  const scratch = makeScratchBuffers(rasterSize * rasterSize);
  let sampledFrameCount = 0;

  // Step 3: Measure canonical idle reference frame `(idleAnimation, idleReferenceTime)`
  const hasIdleAnim = doc.animations.some((a) => a.name === idleAnimation);
  const idleSamplePose = hasIdleAnim
    ? evaluateSampledPose(
        doc,
        { animation: idleAnimation, sourceTimeSeconds: idleReferenceTime, samplingMode: 'at_key' },
        { skinName: options.skinName },
      ).pose
    : (() => {
        const ev = createSkeletonEvaluator(doc, options.skinName);
        ev.setToSetupPose();
        return ev.snapshot();
      })();

  const idleFrameVis = evaluatePoseFrameVisibility(doc, idleSamplePose, originals, {
    rasterSize,
    padding,
    visibleSlots: allowed,
    skinName: options.skinName,
    _scratch: scratch,
  });
  sampledFrameCount += 1;

  for (const [rName, fStat] of idleFrameVis.regions) {
    const acc = accByRegion.get(rName);
    if (!acc) continue;
    acc.idleMounted = true;
    acc.idleVisibility = fStat.visibleRatio;
    acc.sampledMountFrameCount += 1;
    acc.sumActiveVisibility += fStat.visibleRatio;
    if (fStat.maxEffectiveAlpha > acc.maxEffectiveAlpha) acc.maxEffectiveAlpha = fStat.maxEffectiveAlpha;
    if (fStat.effectCoverageRatio > acc.maxEffectCoverage) acc.maxEffectCoverage = fStat.effectCoverageRatio;
    if (fStat.visibleRatio > acc.maxVisibility) {
      acc.maxVisibility = fStat.visibleRatio;
      acc.peakFrame = {
        animation: hasIdleAnim ? idleAnimation : 'setup_pose',
        timeSeconds: idleReferenceTime,
        visibleRatio: fStat.visibleRatio,
      };
    }
    if (fStat.visibleRatio > transparentThreshold && hasIdleAnim) {
      acc.activeAnimations.add(idleAnimation);
    }
  }

  // Step 4: Sweep all animations (or requested subset)
  const evaluator = createSkeletonEvaluator(doc, options.skinName);
  const animFilter = options.animations ? new Set(options.animations) : null;
  const targetAnims = doc.animations.filter((a) => a.name && (!animFilter || animFilter.has(a.name)));

  for (const anim of targetAnims) {
    const animName = anim.name!;
    const durationSeconds = skelAnimationDuration(anim);
    const switchTimes = collectAnimationSwitchTimes(anim);
    const sampleTimes = collectVisibilitySampleTimes(anim, sampleHz);
    const isIdle = animName === idleAnimation;

    for (const rawT of sampleTimes) {
      const resolved = resolveAnimationSampleTime(
        { animation: animName, sourceTimeSeconds: rawT, samplingMode: 'at_key' },
        { durationSeconds, switchTimes },
      );
      evaluator.setToSetupPose();
      if (resolved.applyAnimation) {
        evaluator.applyAnimation(animName, resolved.effectiveTimeSeconds, false);
      }
      const pose = evaluator.snapshot();
      const frameVis = evaluatePoseFrameVisibility(doc, pose, originals, {
        rasterSize,
        padding,
        visibleSlots: allowed,
        skinName: options.skinName,
        _scratch: scratch,
      });
      sampledFrameCount += 1;

      if (isIdle) {
        for (const acc of accByRegion.values()) acc.idleFramesTotal += 1;
      }

      for (const [rName, fStat] of frameVis.regions) {
        const acc = accByRegion.get(rName);
        if (!acc) continue;
        acc.sampledMountFrameCount += 1;
        acc.sumActiveVisibility += fStat.visibleRatio;
        if (isIdle) acc.idleFramesMounted += 1;
        if (fStat.maxEffectiveAlpha > acc.maxEffectiveAlpha) acc.maxEffectiveAlpha = fStat.maxEffectiveAlpha;
        if (fStat.effectCoverageRatio > acc.maxEffectCoverage) acc.maxEffectCoverage = fStat.effectCoverageRatio;

        if (fStat.visibleRatio > transparentThreshold) {
          acc.activeAnimations.add(animName);
        }
        if (fStat.visibleRatio > acc.maxVisibility) {
          acc.maxVisibility = fStat.visibleRatio;
          acc.peakFrame = {
            animation: animName,
            timeSeconds: resolved.effectiveTimeSeconds,
            visibleRatio: fStat.visibleRatio,
          };
        }
        const prevBest = acc.bestByAnim.get(animName);
        if (!prevBest || fStat.visibleRatio > prevBest.visibleRatio) {
          acc.bestByAnim.set(animName, {
            animation: animName,
            timeSeconds: resolved.effectiveTimeSeconds,
            visibleRatio: fStat.visibleRatio,
          });
        }
      }
    }
  }

  // Step 5: Assign 5-tier lifecycle & conservative action for every region
  const tierCounts: Record<ResourceVisibilityTier, number> = {
    static_unreferenced: 0,
    static_unmounted: 0,
    sampled_transparent: 0,
    sampled_occluded: 0,
    visible_intermittent: 0,
    visible_resident: 0,
  };
  const byTier: Record<ResourceVisibilityTier, string[]> = {
    static_unreferenced: [],
    static_unmounted: [],
    sampled_transparent: [],
    sampled_occluded: [],
    visible_intermittent: [],
    visible_resident: [],
  };
  const regions: Record<string, RegionVisibilityProfile> = {};

  for (const rName of [...allRegionNames].sort()) {
    const refs = skinRefCount.get(rName) ?? 0;
    const mounts = staticMountCount.get(rName) ?? 0;
    const acc = accByRegion.get(rName)!;

    let tier: ResourceVisibilityTier;
    let action: ResourceConservativeAction;

    if (refs === 0) {
      tier = 'static_unreferenced';
      action = 'skip_generation';
    } else if (mounts === 0) {
      tier = 'static_unmounted';
      action = 'skip_generation';
    } else if (acc.sampledMountFrameCount === 0 || acc.maxEffectiveAlpha <= transparentThreshold) {
      tier = 'sampled_transparent';
      action = 'preserve_original';
    } else if (acc.maxVisibility <= 1e-6) {
      tier = 'sampled_occluded';
      action = 'preserve_or_harmonize';
    } else {
      const residentInIdle = acc.idleVisibility > transparentThreshold
        && (acc.idleFramesTotal === 0 || acc.idleFramesMounted >= acc.idleFramesTotal);
      tier = residentInIdle ? 'visible_resident' : 'visible_intermittent';
      action = 'generate_or_complete';
    }

    const supplementaryRevealFrames: TemporalVisibilityFrameHit[] = [];
    if (acc.idleVisibility <= transparentThreshold) {
      for (const hit of acc.bestByAnim.values()) {
        if (hit.visibleRatio > transparentThreshold) {
          supplementaryRevealFrames.push(hit);
        }
      }
      supplementaryRevealFrames.sort((a, b) => b.visibleRatio - a.visibleRatio);
    }

    tierCounts[tier] += 1;
    byTier[tier].push(rName);
    regions[rName] = {
      regionName: rName,
      tier,
      action,
      skinReferenceCount: refs,
      staticMountCount: mounts,
      sampledMountFrameCount: acc.sampledMountFrameCount,
      maxEffectiveAlpha: acc.maxEffectiveAlpha,
      idleMounted: acc.idleMounted,
      idleVisibility: acc.idleVisibility,
      maxVisibility: acc.maxVisibility,
      meanActiveVisibility: acc.sampledMountFrameCount > 0
        ? acc.sumActiveVisibility / acc.sampledMountFrameCount
        : 0,
      maxEffectCoverage: acc.maxEffectCoverage,
      activeAnimations: [...acc.activeAnimations].sort(),
      peakFrame: acc.peakFrame,
      supplementaryRevealFrames,
    };
  }

  return {
    templateId: template.templateId,
    idleAnimation,
    idleReferenceTime,
    sampledFrameCount,
    regions,
    tierCounts,
    byTier,
  };
}

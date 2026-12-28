// Stage 6: Interval-Aware ContactConstraint & 3-Tier Precision Differential Reskin QA
// Evaluates a compiled reskin skeleton + textures against the original template baseline:
//   1. Segments each animation timeline into `ContactConstraint` intervals (`attached` | `detached` | `transition`)
//      from the ORIGINAL template's bone parent-child hierarchy and baseline contact distances, so intentional
//      death drops (`234 孟获 die`, `6002 赵忠 die`, `6017 典韦 die`) and unmounted states (`主角召唤 idle`)
//      NEVER trigger false detachment alarms;
//   2. During `expectedState === 'attached'` intervals, verifies differential contact distance, joint coverage,
//      and opaque-region continuity across all 5 anchor classes (`grip`, `saddle`, `chain`, `pivot`, `ankle`),
//      flagging ONLY newly introduced regressions relative to `baseDoc`;
//   3. Enforces 3-tier numerical precision checks on `mesh_preserving_repaint` parts:
//        - Tier 1: `0` vertex / skin-weight / `SkelDeform` keyframe diff in `SkelDoc`;
//        - Tier 2: `0` single-evaluator (`createSkeletonEvaluator`) world-vertex diff;
//        - Tier 3: `<= 0.01` world-unit tolerance when cross-checked against Pixi Spine 3.8 runtime.
// Pure module: zero DOM dependencies, zero `node:*` imports, and zero bare npm specifiers.

import type { StaticTemplate, TemplateRigProfile } from '../../template-index/staticTemplateContracts.ts';
import { readSkel, refString, writeSkel, type SkelAnimation, type SkelAttachment, type SkelCurve, type SkelDoc, type SkelMesh, type SkelRegion } from '../skel/codec.ts';
import {
  createSkeletonEvaluator,
  resolveLinkedMeshParent,
  skelAnimationDuration,
  type BoneWorld,
} from '../skel/pose.ts';
import {
  collectAnimationSwitchTimes,
  resolveAnimationSampleTime,
  type AnimationSampleTime,
} from '../skel/sampleTime.ts';
import { parseAtlasText } from './atlasWrite.ts';
import { classifyParts, idleAnimationOf, idleReferenceTimeOf } from './classify.ts';
import type { RgbaImage } from './contracts.ts';
import { buildLiveAttachmentIndex } from './handTopology.ts';
import { resolveWeaponGroups } from './multiWeaponAssembly.ts';
import { attachmentName, meshWorldPoints } from './poseGeometry.ts';
import { buildTemplateRigProfile } from './rigProfiler.ts';
import { attachmentPath, auditWeaponRigidity, isAnatomicalLimbFalseWeaponRegion } from './weaponSkeleton.ts';
import { meshGeometryDiagnostics } from './widenSkeleton.ts';

export type ContactAnchorType = 'grip' | 'saddle' | 'chain' | 'pivot' | 'ankle';
export type ContactExpectedState = 'attached' | 'detached' | 'transition';

export interface ContactConstraint {
  type: ContactAnchorType;
  animation: string;
  startTime: number;
  endTime: number;
  /** Baseline state automatically extracted from the original template's bone hierarchy and contact distance. */
  expectedState: ContactExpectedState;
  /** Stable identifier for this contact channel (e.g. `grip:left`, `saddle:mount`, `chain:tieqiu`, `pivot:ko`, `ankle:left`). */
  anchorId: string;
  /** Human-readable Chinese label for reports and UI diagnostics. */
  label: string;
  /** Primary bone index in `baseDoc` (e.g., hand, pelvis, terminal chain link, pivot rivet, shin). */
  primaryBone: number;
  /** Secondary bone index in `baseDoc` (-1 when unmounted). */
  secondaryBone: number;
  /** Monitored primary-side atlas region names. */
  primaryRegions: string[];
  /** Monitored secondary-side atlas region names. */
  secondaryRegions: string[];
  /** Monitored secondary-side slot indices in `baseDoc` (held + drop slots). */
  slots: number[];
  /** Maximum baseline opaque/polygon gap observed inside this interval on `baseDoc` (Spine world units). */
  baselineMaxOpaqueGap: number;
  /** Maximum baseline bone/joint anchor distance observed inside this interval on `baseDoc` (Spine world units). */
  baselineMaxAnchorGap: number;
}

export const MAX_PIXI_CROSS_ENGINE_WORLD_TOLERANCE = 0.01;
export const DEFAULT_CONTACT_DRIFT_TOLERANCE_WORLD = 18.0;

const SAMPLE_HZ = 20;
const MIN_VISIBLE_ALPHA = 0.02;
const OPAQUE_PIXEL_ALPHA_THRESHOLD = 16;

export type ImageLookup =
  | ReadonlyMap<string, RgbaImage | null | undefined>
  | Record<string, RgbaImage | null | undefined>
  | null
  | undefined;

/** Minimal Pixi Spine 3.8 runtime contract so Tier-3 cross-engine verification runs without static bare imports. */
export interface PixiSpine38MinimalRuntime {
  SkeletonBinary: new (attachmentLoader: unknown) => {
    readSkeletonData(bytes: Uint8Array): {
      findAnimation(name: string): {
        duration: number;
        apply(
          skeleton: unknown,
          lastTime: number,
          time: number,
          loop: boolean,
          events: unknown[],
          alpha: number,
          blend: number,
          direction: number,
        ): void;
      } | null;
    };
  };
  Skeleton: new (data: unknown) => {
    slots: Array<{
      data: { index: number };
      bone: { active?: boolean; matrix: { a: number; b: number; c: number; d: number; tx: number; ty: number } };
      color: { a: number };
      getAttachment(): {
        name: string;
        color?: { a: number };
        worldVerticesLength?: number;
        computeWorldVertices?: (
          slot: unknown,
          start: number,
          count: number,
          worldVertices: Float32Array,
          offset: number,
          stride: number,
        ) => void;
      } | null;
    }>;
    setToSetupPose(): void;
    updateWorldTransform(): void;
  };
  RegionAttachment: new (name: string) => object;
  MeshAttachment: new (name: string) => object;
  BoundingBoxAttachment: new (name: string) => object;
  PathAttachment: new (name: string) => object;
  PointAttachment: new (name: string) => object;
  ClippingAttachment: new (name: string) => object;
}

export interface ContactRegressionViolation {
  type: ContactAnchorType;
  anchorId: string;
  label: string;
  animation: string;
  time: number;
  expectedState: ContactExpectedState;
  reason: 'contact-gap-regression' | 'joint-shift-regression' | 'bone-coupling-drift' | 'opaque-region-vanished' | 'detached-runaway';
  driftWorld: number;
  baseOpaqueGap: number;
  outputOpaqueGap: number;
  detail: string;
}

export interface MeshPreservingPrecisionSummary {
  checkedRegions: string[];
  checkedAttachments: number;
  maxDocStructuralDiff: number;
  docMismatchDetails: string[];
  maxEvaluatorWorldDiff: number;
  pixiCrossChecked: boolean;
  maxPixiWorldDiff: number | null;
  pixiTolerance: number;
  ok: boolean;
}

export interface DifferentialReskinQaSummary {
  ok: boolean;
  critical: boolean;
  checkedAnimations: number;
  checkedFrames: number;
  totalConstraints: number;
  detachedIntervals: number;
  contactViolationCount: number;
  meshPreservingCount: number;
  maxDocStructuralDiff: number;
  maxEvaluatorWorldDiff: number;
  pixiCrossChecked: boolean;
  maxPixiWorldDiff: number | null;
  warnings: string[];
}

export interface DifferentialReskinQaReport {
  ok: boolean;
  critical: boolean;
  criticalReasons: string[];
  hasWarnings: boolean;
  warnings: string[];
  checkedAnimations: number;
  checkedFrames: number;
  constraints: ContactConstraint[];
  contactCountsByType: Record<ContactAnchorType, {
    attachedIntervals: number;
    detachedIntervals: number;
    transitionIntervals: number;
    violations: number;
  }>;
  contactViolations: ContactRegressionViolation[];
  meshPrecision: MeshPreservingPrecisionSummary;
  summary: DifferentialReskinQaSummary;
}

export interface RunDifferentialReskinQaInput {
  template: StaticTemplate;
  baseSkelBytes: Uint8Array;
  outputSkelBytes: Uint8Array;
  baseImages?: ImageLookup;
  outputImages?: ImageLookup;
  baseAtlasText?: string;
  outputAtlasText?: string;
  hiddenRegions?: ReadonlySet<string> | readonly string[];
  hiddenWeaponSlots?: readonly number[];
  meshPreservingRegions?: ReadonlySet<string> | readonly string[];
  baselineConstraints?: readonly ContactConstraint[];
  contactDriftToleranceWorld?: number;
  pixiSpineRuntime?: PixiSpine38MinimalRuntime | null;
}

function lookupImage(source: ImageLookup, regionName: string): RgbaImage | null {
  if (!source) return null;
  if (source instanceof Map || typeof (source as ReadonlyMap<string, RgbaImage>).get === 'function') {
    return (source as ReadonlyMap<string, RgbaImage | null | undefined>).get(regionName) ?? null;
  }
  return (source as Record<string, RgbaImage | null | undefined>)[regionName] ?? null;
}

function toStringSet(input?: ReadonlySet<string> | readonly string[] | null): Set<string> {
  if (!input) return new Set<string>();
  return input instanceof Set ? new Set(input) : new Set(input);
}

function isBoneDescendantOf(doc: SkelDoc, boneIdx: number, ancestorIdx: number | undefined): boolean {
  if (ancestorIdx === undefined || ancestorIdx < 0 || boneIdx < 0) return false;
  for (let at = boneIdx, guard = 0; at >= 0 && at < doc.bones.length && guard <= doc.bones.length; at = doc.bones[at].parent, guard += 1) {
    if (at === ancestorIdx) return true;
  }
  return false;
}

function boneAncestors(doc: SkelDoc, startBone: number): number[] {
  const out: number[] = [];
  for (let at = startBone, guard = 0; at >= 0 && at < doc.bones.length && guard <= doc.bones.length; at = doc.bones[at].parent, guard += 1) {
    out.push(at);
  }
  return out;
}

const ARM_OR_HAND_BONE_RE = /(?:^|[_/\d-])(?:zuo|zou|you|left|right|z|y)?(?:shou|sho|shuo|shouzhang|shouwan|zhi|huwan|xiaobi|qianbi|xiabi|dabi|shangbi|gebo|xiu|xiuzi|hand|wrist|fist|palm|forearm|upper[_-]?arm|arm)(?:$|[_/\d-])/iu;
const LEG_OR_FOOT_BONE_RE = /(?:^|[_/\d-])(?:zuo|zou|you|left|right|z|y)?(?:datui|xiaotui|tui|ku|jiao|xie|thigh|shin|calf|leg|foot|feet|boot|shoe|ankle)(?:$|[_/\d-])/iu;
const CHAIN_TOKEN_RE = /(?:^|[_/\d-])(?:liantiao|tielian|tiehuan|suolian|chain)(?:$|[_/\d-])/iu;
const EXACT_SADDLE_SEAT_RE = /(?:^|[_/\d-])(?:an|maan|saddle)(?:\d*)$/iu;
const SADDLE_CLOTH_RE = /(?:^|[_/\d-])(?:anbu|anwei)(?:\d*)$/iu;
const LEFT_TOKEN_RE = /(?:^|[_/\d-])(?:zuo|zou|left)(?=[_/\d-]|$)|(?:^|[_/])z(?:shou|sho|zhi|wan|xiaobi|dabi|bi|datui|xiaotui|tui|jiao|xie)|(?:shou|xb|db|dt|xt|jiao)z\d*$/iu;
const RIGHT_TOKEN_RE = /(?:^|[_/\d-])(?:you|yuoyi|right)(?=[_/\d-]|$)|(?:^|[_/])y(?:shou|sho|zhi|wan|xiaobi|dabi|bi|datui|xiaotui|tui|jiao|xie)|(?:shou|xb|db|dt|xt|jiao)y\d*$/iu;

function inferSideOfBoneOrSlot(doc: SkelDoc, slotIdx: number, regionName?: string): 'left' | 'right' | null {
  const slot = doc.slots[slotIdx];
  const candidates: string[] = [];
  if (regionName) candidates.push(regionName);
  if (slot?.name) candidates.push(slot.name);
  for (const bi of boneAncestors(doc, slot?.bone ?? -1)) {
    if (doc.bones[bi]?.name) candidates.push(doc.bones[bi].name!);
  }
  for (const raw of candidates) {
    const base = raw.split('/').at(-1) ?? raw;
    const isL = LEFT_TOKEN_RE.test(base);
    const isR = RIGHT_TOKEN_RE.test(base);
    if (isL && !isR) return 'left';
    if (isR && !isL) return 'right';
  }
  return null;
}

/** Extracts up to `maxSamples` deterministic opaque UV coordinates `(u, v)` (`alpha > 16`) focusing on boundary + centroid coverage. */
function extractOpaqueUvSamples(image: RgbaImage | null, maxSamples = 72): Array<[number, number]> | null {
  if (!image || image.width <= 0 || image.height <= 0) return null;
  const { width, height, rgba } = image;
  const stepX = Math.max(1, Math.floor(width / 28));
  const stepY = Math.max(1, Math.floor(height / 28));
  const boundary: Array<[number, number]> = [];
  const interior: Array<[number, number]> = [];
  let sumX = 0;
  let sumY = 0;
  let opaqueCount = 0;

  const isOpaque = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    return rgba[(y * width + x) * 4 + 3] > OPAQUE_PIXEL_ALPHA_THRESHOLD;
  };

  for (let y = 0; y < height; y += stepY) {
    for (let x = 0; x < width; x += stepX) {
      if (!isOpaque(x, y)) continue;
      opaqueCount += 1;
      sumX += x + 0.5;
      sumY += y + 0.5;
      const u = (x + 0.5) / width;
      const v = (y + 0.5) / height;
      const onEdge = !isOpaque(x - stepX, y)
        || !isOpaque(x + stepX, y)
        || !isOpaque(x, y - stepY)
        || !isOpaque(x, y + stepY);
      if (onEdge) boundary.push([u, v]);
      else interior.push([u, v]);
    }
  }

  // Fallback fine scan if coarse stride missed a very thin 1-2px opaque stroke
  if (opaqueCount === 0 && (stepX > 1 || stepY > 1)) {
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (!isOpaque(x, y)) continue;
        opaqueCount += 1;
        sumX += x + 0.5;
        sumY += y + 0.5;
        if (boundary.length < maxSamples) boundary.push([(x + 0.5) / width, (y + 0.5) / height]);
      }
    }
  }

  if (opaqueCount === 0) return [];

  const picked: Array<[number, number]> = [[sumX / opaqueCount / width, sumY / opaqueCount / height]];
  const pushStrided = (list: ReadonlyArray<[number, number]>, budget: number) => {
    if (!list.length || budget <= 0) return;
    const stride = Math.max(1, Math.floor(list.length / budget));
    for (let i = 0; i < list.length && picked.length < maxSamples; i += stride) {
      picked.push(list[i]);
    }
  };
  pushStrided(boundary, Math.floor(maxSamples * 0.75));
  pushStrided(interior, maxSamples - picked.length);
  return picked;
}

type BarycentricUvSample = {
  i0: number;
  i1: number;
  i2: number;
  w0: number;
  w1: number;
  w2: number;
};

function compileMeshUvBarycentrics(mesh: SkelMesh, uvs: ReadonlyArray<[number, number]>): BarycentricUvSample[] {
  const triCount = Math.floor(mesh.triangles.length / 3);
  if (triCount === 0) return [];
  const out: BarycentricUvSample[] = [];

  for (const [u, v] of uvs) {
    let best: BarycentricUvSample | null = null;
    let bestOutDist = Infinity;

    for (let t = 0; t < triCount; t += 1) {
      const i0 = mesh.triangles[t * 3];
      const i1 = mesh.triangles[t * 3 + 1];
      const i2 = mesh.triangles[t * 3 + 2];
      const u0 = mesh.uvs[i0 * 2], v0 = mesh.uvs[i0 * 2 + 1];
      const u1 = mesh.uvs[i1 * 2], v1 = mesh.uvs[i1 * 2 + 1];
      const u2 = mesh.uvs[i2 * 2], v2 = mesh.uvs[i2 * 2 + 1];
      const det = (v1 - v2) * (u0 - u2) + (u2 - u1) * (v0 - v2);
      if (Math.abs(det) < 1e-10) continue;
      const w0 = ((v1 - v2) * (u - u2) + (u2 - u1) * (v - v2)) / det;
      const w1 = ((v2 - v0) * (u - u2) + (u0 - u2) * (v - v2)) / det;
      const w2 = 1 - w0 - w1;
      if (w0 >= -1e-4 && w1 >= -1e-4 && w2 >= -1e-4) {
        best = { i0, i1, i2, w0, w1, w2 };
        bestOutDist = 0;
        break;
      }
      const pen = Math.max(0, -w0) + Math.max(0, -w1) + Math.max(0, -w2);
      if (pen < bestOutDist) {
        bestOutDist = pen;
        best = { i0, i1, i2, w0, w1, w2 };
      }
    }
    if (best && bestOutDist <= 0.12) out.push(best);
  }
  return out;
}

class AttachmentWorldSampler {
  readonly doc: SkelDoc;
  private readonly images?: ImageLookup;
  private readonly uvCache = new Map<string, Array<[number, number]> | null>();
  private readonly meshBaryCache = new Map<string, BarycentricUvSample[]>();
  private readonly skinEntryMap = new Map<string, { skinIndex: number; key: number; attachment: SkelAttachment; regionName: string }>();

  constructor(
    doc: SkelDoc,
    images?: ImageLookup,
  ) {
    this.doc = doc;
    this.images = images;
    for (let skinIndex = 0; skinIndex < doc.skins.length; skinIndex += 1) {
      const skin = doc.skins[skinIndex];
      for (const group of skin.slots) {
        for (const entry of group.entries) {
          const attName = attachmentName(doc, entry.key, entry.attachment);
          const regName = attachmentPath(doc, entry.key, entry.attachment) ?? attName ?? '';
          if (attName && !this.skinEntryMap.has(`${group.slot}\0${attName}`)) {
            this.skinEntryMap.set(`${group.slot}\0${attName}`, {
              skinIndex,
              key: entry.key,
              attachment: entry.attachment,
              regionName: regName,
            });
          }
        }
      }
    }
  }

  getEntry(slotIndex: number, attName: string) {
    return this.skinEntryMap.get(`${slotIndex}\0${attName}`) ?? null;
  }

  private getUvSamples(regionName: string): Array<[number, number]> | null {
    if (this.uvCache.has(regionName)) return this.uvCache.get(regionName)!;
    const img = lookupImage(this.images, regionName);
    const uvs = extractOpaqueUvSamples(img);
    this.uvCache.set(regionName, uvs);
    return uvs;
  }

  /**
   * Maps an active slot attachment's opaque UV sample points (or geometric boundary vertices when no image is supplied)
   * into Spine World Space at the given evaluated pose. Returns `[]` if the image exists and is 100% transparent.
   */
  sampleWorldPoints(
    slotIndex: number,
    attName: string,
    bones: readonly BoneWorld[],
    deform: readonly number[] | null,
  ): { points: Array<[number, number]>; center: [number, number]; spanW: number; spanH: number; hasExplicitEmptyImage: boolean; regionName: string } | null {
    const entry = this.getEntry(slotIndex, attName);
    if (!entry) return null;
    const slotBone = this.doc.slots[slotIndex]?.bone ?? -1;
    const bw = bones[slotBone];
    if (!bw) return null;
    const { attachment, regionName, skinIndex } = entry;
    const uvs = this.getUvSamples(regionName);
    if (uvs !== null && uvs.length === 0) {
      return { points: [], center: [bw.worldX, bw.worldY], spanW: 0, spanH: 0, hasExplicitEmptyImage: true, regionName };
    }

    if (attachment.type === 'region') {
      const r: SkelRegion = attachment;
      const rad = (r.rotation * Math.PI) / 180;
      const cos = Math.cos(rad);
      const sin = Math.sin(rad);
      const mapUv = (u: number, v: number): [number, number] => {
        const lx0 = (u - 0.5) * r.width * r.scaleX;
        const ly0 = (0.5 - v) * r.height * r.scaleY;
        const lx = r.x + lx0 * cos - ly0 * sin;
        const ly = r.y + lx0 * sin + ly0 * cos;
        return [bw.a * lx + bw.b * ly + bw.worldX, bw.c * lx + bw.d * ly + bw.worldY];
      };
      const defaultUvs: ReadonlyArray<[number, number]> = [
        [0.5, 0.5], [0, 0], [1, 0], [1, 1], [0, 1],
        [0.5, 0], [1, 0.5], [0.5, 1], [0, 0.5],
        [0.25, 0.5], [0.75, 0.5], [0.5, 0.25], [0.5, 0.75],
      ];
      const pts = (uvs ?? defaultUvs).map(([u, v]) => mapUv(u, v));
      const c = mapUv(0.5, 0.5);
      const worldScaleX = Math.hypot(bw.a * cos + bw.b * sin, bw.c * cos + bw.d * sin);
      const worldScaleY = Math.hypot(-bw.a * sin + bw.b * cos, -bw.c * sin + bw.d * cos);
      return {
        points: pts,
        center: c,
        spanW: Math.abs(r.width * r.scaleX) * worldScaleX,
        spanH: Math.abs(r.height * r.scaleY) * worldScaleY,
        hasExplicitEmptyImage: false,
        regionName,
      };
    }

    if (attachment.type === 'mesh' || attachment.type === 'linkedmesh') {
      const mesh = attachment.type === 'mesh'
        ? attachment
        : resolveLinkedMeshParent(this.doc, slotIndex, skinIndex, attachment)?.mesh ?? null;
      if (!mesh) return null;
      const verts = meshWorldPoints(mesh, slotBone, bones, deform);
      if (!verts.length) return null;

      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (const [vx, vy] of verts) {
        if (vx < minX) minX = vx;
        if (vx > maxX) maxX = vx;
        if (vy < minY) minY = vy;
        if (vy > maxY) maxY = vy;
      }
      const center: [number, number] = [(minX + maxX) / 2, (minY + maxY) / 2];

      if (!uvs) {
        return {
          points: verts,
          center,
          spanW: Math.max(0, maxX - minX),
          spanH: Math.max(0, maxY - minY),
          hasExplicitEmptyImage: false,
          regionName,
        };
      }

      const cacheKey = `${slotIndex}\0${attName}\0${regionName}`;
      let barys = this.meshBaryCache.get(cacheKey);
      if (!barys) {
        barys = compileMeshUvBarycentrics(mesh, uvs);
        this.meshBaryCache.set(cacheKey, barys);
      }
      const pts: Array<[number, number]> = barys.length
        ? barys.map(({ i0, i1, i2, w0, w1, w2 }) => [
          verts[i0][0] * w0 + verts[i1][0] * w1 + verts[i2][0] * w2,
          verts[i0][1] * w0 + verts[i1][1] * w1 + verts[i2][1] * w2,
        ])
        : verts;
      return {
        points: pts,
        center,
        spanW: Math.max(0, maxX - minX),
        spanH: Math.max(0, maxY - minY),
        hasExplicitEmptyImage: false,
        regionName,
      };
    }

    return null;
  }
}

function minPointSetDistance(a: ReadonlyArray<[number, number]>, b: ReadonlyArray<[number, number]>): number {
  if (!a.length || !b.length) return Infinity;
  let bestSq = Infinity;
  for (let i = 0; i < a.length; i += 1) {
    const ax = a[i][0], ay = a[i][1];
    for (let j = 0; j < b.length; j += 1) {
      const dx = ax - b[j][0], dy = ay - b[j][1];
      const dSq = dx * dx + dy * dy;
      if (dSq < bestSq) {
        bestSq = dSq;
        if (bestSq <= 1e-6) return 0;
      }
    }
  }
  return Math.sqrt(bestSq);
}

function pointToSetDistance(pt: [number, number], set: ReadonlyArray<[number, number]>): number {
  if (!set.length) return Infinity;
  let bestSq = Infinity;
  for (let i = 0; i < set.length; i += 1) {
    const dx = pt[0] - set[i][0], dy = pt[1] - set[i][1];
    const dSq = dx * dx + dy * dy;
    if (dSq < bestSq) bestSq = dSq;
  }
  return Math.sqrt(bestSq);
}

type ContactChannelDescriptor = {
  type: ContactAnchorType;
  anchorId: string;
  label: string;
  primarySlots: number[];
  primaryBones: number[];
  primaryRegions: string[];
  /** For `grip`, maps held weapon slot index -> associated hand/forearm primary slots & hand bone. */
  heldSecondarySlots: number[];
  dropSecondarySlots: number[];
  secondaryRegions: string[];
  slotHandBinding?: Map<number, { handBone: number; handSlots: number[] }>;
  /** For `pivot`, each blade slot must individually maintain contact with the pivot rivet! */
  requireAllActiveSecondarySlots?: boolean;
};

function buildContactChannelDescriptors(
  template: StaticTemplate,
  doc: SkelDoc,
  rigProfile: TemplateRigProfile,
): ContactChannelDescriptor[] {
  const channels: ContactChannelDescriptor[] = [];
  const classified = classifyParts(template);
  const idleName = idleAnimationOf(template);
  const idleRefTime = idleReferenceTimeOf(template);
  const weaponRegionSet = new Set(
    classified
      .filter((p) => p.lane === 'weapon' && !isAnatomicalLimbFalseWeaponRegion(doc, p.regionName))
      .map((p) => p.regionName),
  );
  const mountRegionSet = new Set(classified.filter((p) => p.lane === 'mount').map((p) => p.regionName));
  const liveIndex = buildLiveAttachmentIndex(doc, idleName, idleRefTime, weaponRegionSet);
  const core = rigProfile.coreBones;

  // Map every live slot -> regions it can display
  const slotRegions = new Map<number, Set<string>>();
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      let set = slotRegions.get(group.slot);
      if (!set) {
        set = new Set<string>();
        slotRegions.set(group.slot, set);
      }
      for (const entry of group.entries) {
        const reg = attachmentPath(doc, entry.key, entry.attachment);
        if (reg) set.add(reg);
      }
    }
  }

  // Identify left & right arm/hand bones (including IK / Transform targets driving arm bones, like `233 华佗 target2`)
  const leftArmRoots = [core.lUpperArm, core.lForearm, core.lHand].filter((b): b is number => b !== undefined && b >= 0);
  const rightArmRoots = [core.rUpperArm, core.rForearm, core.rHand].filter((b): b is number => b !== undefined && b >= 0);
  const leftHandCoupledBones = new Set<number>();
  const rightHandCoupledBones = new Set<number>();

  for (let b = 0; b < doc.bones.length; b += 1) {
    if (leftArmRoots.some((r) => isBoneDescendantOf(doc, b, r))) leftHandCoupledBones.add(b);
    if (rightArmRoots.some((r) => isBoneDescendantOf(doc, b, r))) rightHandCoupledBones.add(b);
    const bName = doc.bones[b]?.name ?? '';
    if (!leftHandCoupledBones.has(b) && !rightHandCoupledBones.has(b) && ARM_OR_HAND_BONE_RE.test(bName) && !LEG_OR_FOOT_BONE_RE.test(bName)) {
      const side = inferSideOfBoneOrSlot(doc, -1, bName);
      if (side === 'left') leftHandCoupledBones.add(b);
      else if (side === 'right') rightHandCoupledBones.add(b);
    }
  }
  // Propagate arm coupling downward to children and IK/Transform targets driving arm bones
  for (const ik of doc.ik) {
    if (ik.bones.some((b) => leftHandCoupledBones.has(b))) leftHandCoupledBones.add(ik.target);
    if (ik.bones.some((b) => rightHandCoupledBones.has(b))) rightHandCoupledBones.add(ik.target);
  }
  for (const tr of doc.transform) {
    if (tr.bones.some((b) => leftHandCoupledBones.has(b))) leftHandCoupledBones.add(tr.target);
    if (tr.bones.some((b) => rightHandCoupledBones.has(b))) rightHandCoupledBones.add(tr.target);
  }
  for (let b = 0; b < doc.bones.length; b += 1) {
    for (const anc of boneAncestors(doc, b)) {
      if (leftHandCoupledBones.has(anc)) leftHandCoupledBones.add(b);
      if (rightHandCoupledBones.has(anc)) rightHandCoupledBones.add(b);
    }
  }

  // Collect hand/forearm character slots by side
  const leftHandSlots: number[] = [];
  const rightHandSlots: number[] = [];
  const leftHandRegions = new Set<string>();
  const rightHandRegions = new Set<string>();

  for (const [sIdx, regs] of slotRegions) {
    const boneIdx = doc.slots[sIdx]?.bone ?? -1;
    const charRegs = [...regs].filter((r) => {
      const role = rigProfile.partRoles[r]?.anatomyRole;
      if (role && ['l_hand', 'l_forearm', 'l_sleeve', 'r_hand', 'r_forearm', 'r_sleeve', 'bracer'].includes(role)) return true;
      if (weaponRegionSet.has(r) || mountRegionSet.has(r)) return false;
      return ARM_OR_HAND_BONE_RE.test(r) || ARM_OR_HAND_BONE_RE.test(doc.slots[sIdx]?.name ?? '');
    });
    if (!charRegs.length) continue;
    const isL = leftHandCoupledBones.has(boneIdx) || charRegs.some((r) => rigProfile.partRoles[r]?.anatomyRole?.startsWith('l_')) || inferSideOfBoneOrSlot(doc, sIdx) === 'left';
    const isR = rightHandCoupledBones.has(boneIdx) || charRegs.some((r) => rigProfile.partRoles[r]?.anatomyRole?.startsWith('r_')) || inferSideOfBoneOrSlot(doc, sIdx) === 'right';
    if (isL && !isR) {
      leftHandSlots.push(sIdx);
      charRegs.forEach((r) => leftHandRegions.add(r));
    } else if (isR && !isL) {
      rightHandSlots.push(sIdx);
      charRegs.forEach((r) => rightHandRegions.add(r));
    } else {
      leftHandSlots.push(sIdx);
      rightHandSlots.push(sIdx);
      charRegs.forEach((r) => { leftHandRegions.add(r); rightHandRegions.add(r); });
    }
  }

  // Live weapon slots
  const allWeaponSlots = [...liveIndex.liveWeaponSlots].sort((a, b) => a - b);

  // 1. CHAIN CHANNEL (`type: 'chain'`, e.g., `206 樊稠` `liantiao*`/`tielian*` <-> `tieqiu`, `218 夏侯惇` `liantiao1..7` <-> `z_wuqi1`)
  const chainClaimedSlots = new Set<number>();
  if (allWeaponSlots.length >= 4) {
    const slotsByWeaponReg = new Map<string, number[]>();
    for (const sIdx of allWeaponSlots) {
      for (const r of slotRegions.get(sIdx) ?? []) {
        if (!weaponRegionSet.has(r)) continue;
        const arr = slotsByWeaponReg.get(r) ?? [];
        arr.push(sIdx);
        slotsByWeaponReg.set(r, arr);
      }
    }
    const repeatingLinkRegions = new Set<string>();
    const chainLinkCandidateSlots = new Set<number>();
    for (const [reg, slots] of slotsByWeaponReg) {
      if (slots.length >= 6 || (slots.length >= 2 && CHAIN_TOKEN_RE.test(reg))) {
        repeatingLinkRegions.add(reg);
        slots.forEach((s) => chainLinkCandidateSlots.add(s));
      }
    }
    for (const sIdx of allWeaponSlots) {
      const sName = doc.slots[sIdx]?.name ?? '';
      const bName = doc.bones[doc.slots[sIdx]?.bone ?? -1]?.name ?? '';
      if (CHAIN_TOKEN_RE.test(sName) || CHAIN_TOKEN_RE.test(bName)) {
        chainLinkCandidateSlots.add(sIdx);
      }
    }

    if (chainLinkCandidateSlots.size >= 3) {
      const headCandidateSlots = allWeaponSlots.filter((s) => !chainLinkCandidateSlots.has(s));
      // Pick the strike head slot: either independent root-mounted strike head (`206 樊稠 tieqiu`) or deepest chain descendant (`218 夏侯惇 z_wuqi1`)
      let strikeHeadSlots: number[] = [];
      const rootIndependentHeads = headCandidateSlots.filter((s) => {
        const b = doc.slots[s]?.bone ?? -1;
        return !leftHandCoupledBones.has(b) && !rightHandCoupledBones.has(b);
      });
      if (rootIndependentHeads.length > 0) {
        strikeHeadSlots = rootIndependentHeads;
      } else if (headCandidateSlots.length > 0) {
        const chainBones = new Set([...chainLinkCandidateSlots].map((s) => doc.slots[s]?.bone ?? -1));
        const distalHeads = headCandidateSlots.filter((s) => {
          const b = doc.slots[s]?.bone ?? -1;
          return boneAncestors(doc, b).some((anc) => anc !== b && chainBones.has(anc));
        });
        strikeHeadSlots = distalHeads;
      }

      if (strikeHeadSlots.length > 0) {
        const headRootBones = new Set(strikeHeadSlots.map((s) => doc.slots[s]?.bone ?? -1));
        // Any collar link childed directly to the strike head bone (like `206 樊稠 Slot 27 tielian1 <- 1:tieqiu`) moves rigidly with the strike head!
        const finalLinkSlots: number[] = [];
        const finalHeadSlots = [...strikeHeadSlots];
        for (const s of chainLinkCandidateSlots) {
          const b = doc.slots[s]?.bone ?? -1;
          if ([...headRootBones].some((hb) => isBoneDescendantOf(doc, b, hb))) {
            finalHeadSlots.push(s);
          } else {
            finalLinkSlots.push(s);
          }
        }

        if (finalLinkSlots.length > 0) {
          const primaryRegs = [...new Set(finalLinkSlots.flatMap((s) => [...(slotRegions.get(s) ?? [])]).filter((r) => weaponRegionSet.has(r)))];
          const secondaryRegs = [...new Set(finalHeadSlots.flatMap((s) => [...(slotRegions.get(s) ?? [])]).filter((r) => weaponRegionSet.has(r)))];
          finalLinkSlots.forEach((s) => chainClaimedSlots.add(s));
          finalHeadSlots.forEach((s) => chainClaimedSlots.add(s));

          channels.push({
            type: 'chain',
            anchorId: `chain:${secondaryRegs[0] ?? 'head'}`,
            label: `锁链末端 ⟷ 打击头（${secondaryRegs.join('/')}）`,
            primarySlots: finalLinkSlots,
            primaryBones: finalLinkSlots.map((s) => doc.slots[s]?.bone ?? 0),
            primaryRegions: primaryRegs,
            heldSecondarySlots: finalHeadSlots,
            dropSecondarySlots: [],
            secondaryRegions: secondaryRegs,
          });
        }
      }
    }
  }

  // 2. PIVOT CHANNEL (`type: 'pivot'`, e.g., `6002 赵忠` scissor blades `jiandao1/jiandao2` articulating around rivet `ko`)
  const remainingWeaponSlots = allWeaponSlots.filter((s) => !chainClaimedSlots.has(s));
  const heldWeaponSlots = remainingWeaponSlots.filter((s) => {
    const b = doc.slots[s]?.bone ?? -1;
    return leftHandCoupledBones.has(b) || rightHandCoupledBones.has(b);
  });
  const dropWeaponSlots = remainingWeaponSlots.filter((s) => !heldWeaponSlots.includes(s));

  // Detect common weapon parent bone that has >= 2 distinct child weapon blade bones rotating relative to each other
  const childWeaponSlotsByParentBone = new Map<number, Map<number, number[]>>();
  for (const sIdx of heldWeaponSlots) {
    const b = doc.slots[sIdx]?.bone ?? -1;
    const p = doc.bones[b]?.parent ?? -1;
    if (p <= 0) continue;
    let byChildBone = childWeaponSlotsByParentBone.get(p);
    if (!byChildBone) {
      byChildBone = new Map<number, number[]>();
      childWeaponSlotsByParentBone.set(p, byChildBone);
    }
    const list = byChildBone.get(b) ?? [];
    list.push(sIdx);
    byChildBone.set(b, list);
  }

  for (const [pivotBone, childMap] of childWeaponSlotsByParentBone) {
    if (childMap.size < 2) continue;
    // Exclude torso/chest/root bones; a weapon pivot bone must itself be hand-coupled and NOT an upper-body trunk bone
    if (pivotBone === core.torso || pivotBone === core.chest || pivotBone === core.pelvis) continue;
    const pivotSlots = heldWeaponSlots.filter((s) => doc.slots[s]?.bone === pivotBone);
    const childBones = [...childMap.keys()];
    // Verify genuine relative rotation across at least one animation (or explicit rivet slot on `pivotBone`)
    let maxRelRotDelta = 0;
    const ev = createSkeletonEvaluator(doc);
    ev.setToSetupPose();
    const setupSnap = ev.snapshot();
    const angleOf = (bw: BoneWorld) => Math.atan2(bw.c, bw.a) * (180 / Math.PI);
    const baseDiff = angleOf(setupSnap.bones[childBones[0]]) - angleOf(setupSnap.bones[childBones[1]]);
    for (const anim of doc.animations) {
      if (!anim.name) continue;
      const dur = skelAnimationDuration(anim);
      for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
        ev.setToSetupPose();
        ev.applyAnimation(anim.name, dur * frac, false);
        const snap = ev.snapshot();
        const curDiff = angleOf(snap.bones[childBones[0]]) - angleOf(snap.bones[childBones[1]]);
        let delta = Math.abs(curDiff - baseDiff) % 360;
        if (delta > 180) delta = 360 - delta;
        if (delta > maxRelRotDelta) maxRelRotDelta = delta;
      }
    }
    if (pivotSlots.length === 0 && maxRelRotDelta < 5) continue;

    const bladeSlots = [...childMap.values()].flat();
    const pivotRegs = pivotSlots.length
      ? [...new Set(pivotSlots.flatMap((s) => [...(slotRegions.get(s) ?? [])]).filter((r) => weaponRegionSet.has(r)))]
      : [];
    const bladeRegs = [...new Set(bladeSlots.flatMap((s) => [...(slotRegions.get(s) ?? [])]).filter((r) => weaponRegionSet.has(r)))];
    // Find matching drop slots that carry the same blade regions (e.g. `6002 赵忠` `Slots 4, 6` on `36:ko2 <- 0:root`)
    const bladeDropSlots = dropWeaponSlots.filter((ds) => {
      const regs = slotRegions.get(ds);
      return regs ? [...regs].some((r) => bladeRegs.includes(r)) : false;
    });

    channels.push({
      type: 'pivot',
      anchorId: `pivot:${doc.bones[pivotBone]?.name ?? pivotBone}`,
      label: `机械枢轴咬合（${doc.bones[pivotBone]?.name ?? 'pivot'} ⟷ ${bladeRegs.join('/')}）`,
      primarySlots: pivotSlots,
      primaryBones: [pivotBone],
      primaryRegions: pivotRegs,
      heldSecondarySlots: bladeSlots,
      dropSecondarySlots: bladeDropSlots,
      secondaryRegions: bladeRegs,
      requireAllActiveSecondarySlots: true,
    });
  }

  // 3. GRIP CHANNELS (`type: 'grip'`, e.g., `234 孟获`, `6002 赵忠`, `6017 典韦`, `228 庞德`, `主角召唤`, `222 短刀兵`, etc.)
  if (heldWeaponSlots.length > 0) {
    const leftHeld = heldWeaponSlots.filter((s) => leftHandCoupledBones.has(doc.slots[s]?.bone ?? -1) && !rightHandCoupledBones.has(doc.slots[s]?.bone ?? -1));
    const rightHeld = heldWeaponSlots.filter((s) => rightHandCoupledBones.has(doc.slots[s]?.bone ?? -1) && !leftHandCoupledBones.has(doc.slots[s]?.bone ?? -1));
    const idleLeftActive = leftHeld.some((s) => liveIndex.idleActiveWeaponSlots.has(s));
    const idleRightActive = rightHeld.some((s) => liveIndex.idleActiveWeaponSlots.has(s));
    const isDualWield = idleLeftActive && idleRightActive;

    const lHandBone = core.lHand ?? core.lForearm ?? core.lUpperArm ?? (doc.slots[leftHeld[0] ?? 0]?.bone ?? 0);
    const rHandBone = core.rHand ?? core.rForearm ?? core.rUpperArm ?? (doc.slots[rightHeld[0] ?? 0]?.bone ?? 0);

    const makeSlotHandBinding = (slots: readonly number[]) => {
      const map = new Map<number, { handBone: number; handSlots: number[] }>();
      for (const s of slots) {
        const b = doc.slots[s]?.bone ?? -1;
        const isL = leftHandCoupledBones.has(b) && !rightHandCoupledBones.has(b);
        map.set(s, {
          handBone: isL ? lHandBone : rHandBone,
          handSlots: isL
            ? (leftHandSlots.length ? leftHandSlots : rightHandSlots)
            : (rightHandSlots.length ? rightHandSlots : leftHandSlots),
        });
      }
      return map;
    };

    if (isDualWield) {
      // Split into independent `grip:left` and `grip:right` channels so e.g. `6017 典韦 die` dropping left axe marks `grip:left` detached cleanly!
      // Assign each drop slot to the side whose held weapon goes inactive when that drop slot activates in animations!
      const leftDrop: number[] = [];
      const rightDrop: number[] = [];
      for (const ds of dropWeaponSlots) {
        let matchedSide: 'left' | 'right' | null = inferSideOfBoneOrSlot(doc, ds);
        if (!matchedSide) {
          for (const anim of doc.animations) {
            const dsTl = anim.slots.find((st) => st.slot === ds)?.timelines.find((tl) => tl.type === 0);
            if (!dsTl) continue;
            const activateTimes = dsTl.frames
              .filter((f) => refString(doc, Number(f.values[1] ?? 0)) !== null)
              .map((f) => Number(f.values[0] ?? 0));
            if (!activateTimes.length) continue;
            const leftCleared = leftHeld.some((ls) => anim.slots.find((st) => st.slot === ls)?.timelines.some((tl) => tl.type === 0 && tl.frames.some((f) => refString(doc, Number(f.values[1] ?? 0)) === null)));
            const rightCleared = rightHeld.some((rs) => anim.slots.find((st) => st.slot === rs)?.timelines.some((tl) => tl.type === 0 && tl.frames.some((f) => refString(doc, Number(f.values[1] ?? 0)) === null)));
            if (leftCleared && !rightCleared) { matchedSide = 'left'; break; }
            if (rightCleared && !leftCleared) { matchedSide = 'right'; break; }
          }
        }
        if (matchedSide === 'right') rightDrop.push(ds);
        else leftDrop.push(ds);
      }

      if (leftHeld.length > 0) {
        const wRegs = [...new Set([...leftHeld, ...leftDrop].flatMap((s) => [...(slotRegions.get(s) ?? [])]).filter((r) => weaponRegionSet.has(r)))];
        channels.push({
          type: 'grip',
          anchorId: 'grip:left',
          label: `左手握持点（${wRegs.join('/')}）`,
          primarySlots: leftHandSlots,
          primaryBones: [lHandBone],
          primaryRegions: [...leftHandRegions],
          heldSecondarySlots: leftHeld,
          dropSecondarySlots: leftDrop,
          secondaryRegions: wRegs,
          slotHandBinding: makeSlotHandBinding(leftHeld),
        });
      }
      if (rightHeld.length > 0) {
        const wRegs = [...new Set([...rightHeld, ...rightDrop].flatMap((s) => [...(slotRegions.get(s) ?? [])]).filter((r) => weaponRegionSet.has(r)))];
        channels.push({
          type: 'grip',
          anchorId: 'grip:right',
          label: `右手握持点（${wRegs.join('/')}）`,
          primarySlots: rightHandSlots,
          primaryBones: [rHandBone],
          primaryRegions: [...rightHandRegions],
          heldSecondarySlots: rightHeld,
          dropSecondarySlots: rightDrop,
          secondaryRegions: wRegs,
          slotHandBinding: makeSlotHandBinding(rightHeld),
        });
      }
    } else {
      // Single weapon group (including hand-to-hand transfers like `主角召唤` and state swaps / death drops like `234 孟获` & `6002 赵忠`)
      const wRegs = [...new Set([...heldWeaponSlots, ...dropWeaponSlots].flatMap((s) => [...(slotRegions.get(s) ?? [])]).filter((r) => weaponRegionSet.has(r)))];
      const primaryHandBone = leftHeld.length >= rightHeld.length ? lHandBone : rHandBone;
      const combinedHandSlots = [...new Set([...leftHandSlots, ...rightHandSlots])];
      const combinedHandRegs = [...new Set([...leftHandRegions, ...rightHandRegions])];
      channels.push({
        type: 'grip',
        anchorId: 'grip:primary',
        label: `武器握持点（${wRegs.join('/')}）`,
        primarySlots: combinedHandSlots,
        primaryBones: [primaryHandBone],
        primaryRegions: combinedHandRegs,
        heldSecondarySlots: heldWeaponSlots,
        dropSecondarySlots: dropWeaponSlots,
        secondaryRegions: wRegs,
        slotHandBinding: makeSlotHandBinding(heldWeaponSlots),
      });
    }
  }

  // 4. SADDLE CHANNEL (`type: 'saddle'`, e.g., `主角召唤` pelvis <-> summoned horse saddle `ctm_an`)
  if (mountRegionSet.size > 0 && rigProfile.archetype !== 'quadruped_creature') {
    const pelvisBone = core.pelvis ?? core.torso ?? 0;
    const riderSlots: number[] = [];
    const riderRegs = new Set<string>();
    const allMountSlots: number[] = [];
    const exactSaddleSlots: number[] = [];
    const exactSaddleRegs = new Set<string>();
    const clothSaddleSlots: number[] = [];
    const clothSaddleRegs = new Set<string>();

    for (const [sIdx, regs] of slotRegions) {
      const mRegs = [...regs].filter((r) => mountRegionSet.has(r));
      if (mRegs.length > 0) {
        allMountSlots.push(sIdx);
        const sName = doc.slots[sIdx]?.name ?? '';
        if (mRegs.some((r) => EXACT_SADDLE_SEAT_RE.test(r.split('/').at(-1) ?? r)) || EXACT_SADDLE_SEAT_RE.test(sName)) {
          exactSaddleSlots.push(sIdx);
          mRegs.forEach((r) => exactSaddleRegs.add(r));
        } else if (mRegs.some((r) => SADDLE_CLOTH_RE.test(r.split('/').at(-1) ?? r)) || SADDLE_CLOTH_RE.test(sName)) {
          clothSaddleSlots.push(sIdx);
          mRegs.forEach((r) => clothSaddleRegs.add(r));
        }
        continue;
      }
      for (const r of regs) {
        const role = rigProfile.partRoles[r]?.anatomyRole;
        if (role && ['torso', 'skirt', 'l_thigh', 'r_thigh', 'leg_armor'].includes(role)) {
          if (!riderSlots.includes(sIdx)) riderSlots.push(sIdx);
          riderRegs.add(r);
        }
      }
    }

    const saddleSlots = exactSaddleSlots.length > 0 ? exactSaddleSlots : clothSaddleSlots;
    const saddleRegs = exactSaddleSlots.length > 0 ? exactSaddleRegs : clothSaddleRegs;
    const effectiveSaddleSlots = saddleSlots.length > 0 ? saddleSlots : allMountSlots;
    if (saddleRegs.size === 0) {
      for (const s of effectiveSaddleSlots) {
        for (const r of slotRegions.get(s) ?? []) if (mountRegionSet.has(r)) saddleRegs.add(r);
      }
    }
    if (effectiveSaddleSlots.length > 0) {
      channels.push({
        type: 'saddle',
        anchorId: 'saddle:mount',
        label: `骑乘鞍座接触点（骨盆 ⟷ ${[...saddleRegs].slice(0, 2).join('/')}）`,
        primarySlots: riderSlots,
        primaryBones: [pelvisBone],
        primaryRegions: [...riderRegs],
        heldSecondarySlots: effectiveSaddleSlots,
        dropSecondarySlots: [],
        secondaryRegions: [...saddleRegs],
      });
    }
  }

  // 5. ANKLE CHANNELS (`type: 'ankle'`, leg/shin <-> L/R foot/shoe cuff, or quadruped leg/body <-> hoof/claw)
  if (rigProfile.archetype !== 'quadruped_creature') {
    for (const side of ['left', 'right'] as const) {
      const footRole = side === 'left' ? 'l_foot' : 'r_foot';
      const shinRoles = side === 'left' ? ['l_shin', 'l_thigh'] : ['r_shin', 'r_thigh'];
      const footBone = side === 'left' ? core.lFoot : core.rFoot;
      const shinBone = side === 'left' ? (core.lShin ?? core.lThigh) : (core.rShin ?? core.rThigh);
      if (footBone === undefined || shinBone === undefined) continue;

      const footSlots: number[] = [];
      const footRegs = new Set<string>();
      const shinSlots: number[] = [];
      const shinRegs = new Set<string>();

      for (const [sIdx, regs] of slotRegions) {
        const b = doc.slots[sIdx]?.bone ?? -1;
        const slotSide = inferSideOfBoneOrSlot(doc, sIdx);
        for (const r of regs) {
          if (weaponRegionSet.has(r) || mountRegionSet.has(r)) continue;
          const role = rigProfile.partRoles[r]?.anatomyRole;
          const matchesFoot = role === footRole || (b === footBone && (slotSide === null || slotSide === side));
          const matchesShin = (role !== undefined && shinRoles.includes(role)) || (b === shinBone && !matchesFoot && (slotSide === null || slotSide === side));
          if (matchesFoot) {
            if (!footSlots.includes(sIdx)) footSlots.push(sIdx);
            footRegs.add(r);
          } else if (matchesShin) {
            if (!shinSlots.includes(sIdx)) shinSlots.push(sIdx);
            shinRegs.add(r);
          }
        }
      }

      if (footSlots.length > 0 && shinSlots.length > 0) {
        channels.push({
          type: 'ankle',
          anchorId: `ankle:${side}`,
          label: `${side === 'left' ? '左' : '右'}脚踝靴口接缝（${[...footRegs].slice(0, 2).join('/')}）`,
          primarySlots: shinSlots,
          primaryBones: [shinBone],
          primaryRegions: [...shinRegs],
          heldSecondarySlots: footSlots,
          dropSecondarySlots: [],
          secondaryRegions: [...footRegs],
        });
      }
    }
  } else {
    // Pure quadruped / creature rigs (`一级马`, `212 肥鸡`): monitor hoof / claw (`ti*` / `zhua*` / `jiao*`) <-> parent leg/body joints!
    const CREATURE_HOOF_OR_CLAW_RE = /(?:ti\d*$|zhua|jiao|claw|hoof)/iu;
    for (const [sIdx, regs] of slotRegions) {
      const sName = doc.slots[sIdx]?.name ?? '';
      const footBone = doc.slots[sIdx]?.bone ?? -1;
      if (footBone <= 0) continue;
      const footRegList = [...regs].filter((r) => CREATURE_HOOF_OR_CLAW_RE.test(r) || CREATURE_HOOF_OR_CLAW_RE.test(sName));
      if (!footRegList.length) continue;

      let parentSlot = -1;
      let parentBone = -1;
      for (let anc = doc.bones[footBone]?.parent ?? -1; anc > 0; anc = doc.bones[anc]?.parent ?? -1) {
        const hit = [...slotRegions.keys()].find((cand) => cand !== sIdx && doc.slots[cand]?.bone === anc);
        if (hit !== undefined) {
          parentSlot = hit;
          parentBone = anc;
          break;
        }
      }
      if (parentSlot < 0 || parentBone < 0) continue;
      const parentRegs = [...(slotRegions.get(parentSlot) ?? [])];
      channels.push({
        type: 'ankle',
        anchorId: `ankle:creature:${sName || sIdx}`,
        label: `足爪/蹄腕接缝（${footRegList.slice(0, 2).join('/')}）`,
        primarySlots: [parentSlot],
        primaryBones: [parentBone],
        primaryRegions: parentRegs,
        heldSecondarySlots: [sIdx],
        dropSecondarySlots: [],
        secondaryRegions: footRegList,
      });
    }
  }

  return channels;
}

type AnimationEvalSample = {
  time: number;
  effectiveTime: number;
  applyAnimation: boolean;
};

function buildAnimationTimelineSamples(anim: SkelAnimation): AnimationEvalSample[] {
  const animName = anim.name ?? '';
  const duration = skelAnimationDuration(anim);
  const switchTimes = collectAnimationSwitchTimes(anim);
  const rawTimes = new Set<number>([0, duration]);
  const ticks = Math.max(1, Math.ceil(duration * SAMPLE_HZ));
  for (let i = 0; i <= ticks; i += 1) {
    rawTimes.add(Math.min(duration, i / SAMPLE_HZ));
  }
  for (const st of switchTimes) {
    if (st >= 0 && st <= duration) rawTimes.add(st);
  }
  const sorted = [...rawTimes].sort((a, b) => a - b);
  const samples: AnimationEvalSample[] = [];

  for (const t of sorted) {
    if (t > 0 && switchTimes.includes(t)) {
      const before = resolveAnimationSampleTime(
        { animation: animName, sourceTimeSeconds: t, samplingMode: 'before_key' } satisfies AnimationSampleTime,
        { durationSeconds: duration, switchTimes },
      );
      if (before.applyAnimation && (samples.length === 0 || before.effectiveTimeSeconds > samples[samples.length - 1].effectiveTime + 1e-7)) {
        samples.push({ time: before.effectiveTimeSeconds, effectiveTime: before.effectiveTimeSeconds, applyAnimation: true });
      }
    }
    const mode = switchTimes.includes(t)
      ? (t >= duration && duration > 0 ? 'animation_end' : 'at_key')
      : (t >= duration && duration > 0 ? 'animation_end' : 'continuous');
    const resolved = resolveAnimationSampleTime(
      { animation: animName, sourceTimeSeconds: t, samplingMode: mode },
      { durationSeconds: duration, switchTimes },
    );
    if (samples.length === 0 || resolved.effectiveTimeSeconds > samples[samples.length - 1].effectiveTime + 1e-7) {
      samples.push({
        time: t,
        effectiveTime: resolved.effectiveTimeSeconds,
        applyAnimation: resolved.applyAnimation,
      });
    }
  }
  return samples;
}

type FrameChannelMeasurement = {
  state: ContactExpectedState;
  primaryBone: number;
  secondaryBone: number;
  opaqueGap: number;
  anchorGap: number;
  jointCoverageGap: number;
  secondaryCenters: Array<{ slotName: string; center: [number, number]; spanW: number; spanH: number; hasExplicitEmptyImage: boolean }>;
};

function createSlotLookupForOutputDoc(baseDoc: SkelDoc, outDoc: SkelDoc): {
  mapSlot: (baseSlotIdx: number) => number[];
  mapBone: (baseBoneIdx: number) => number;
} {
  const outSlotsByName = new Map<string, number>();
  outDoc.slots.forEach((s, idx) => {
    if (s.name && !outSlotsByName.has(s.name)) outSlotsByName.set(s.name, idx);
  });
  const outBonesByName = new Map<string, number>();
  outDoc.bones.forEach((b, idx) => {
    if (b.name && !outBonesByName.has(b.name)) outBonesByName.set(b.name, idx);
  });

  const mapBone = (baseBoneIdx: number): number => {
    if (baseBoneIdx < 0) return -1;
    const bName = baseDoc.bones[baseBoneIdx]?.name;
    if (bName && outBonesByName.has(bName)) return outBonesByName.get(bName)!;
    return baseBoneIdx < outDoc.bones.length ? baseBoneIdx : 0;
  };

  // Also include virtual L/R split slots bound to the exact same mapped bone (e.g. `zuojiao_L` / `zuojiao_R`)!
  const mapSlot = (baseSlotIdx: number): number[] => {
    const baseSlot = baseDoc.slots[baseSlotIdx];
    if (!baseSlot) return [];
    const exactIdx = baseSlot.name ? outSlotsByName.get(baseSlot.name) : (baseSlotIdx < outDoc.slots.length ? baseSlotIdx : undefined);
    const targetBone = mapBone(baseSlot.bone);
    const baseName = baseSlot.name ?? '';
    const matches: number[] = [];
    if (exactIdx !== undefined) matches.push(exactIdx);
    if (baseName) {
      for (let i = 0; i < outDoc.slots.length; i += 1) {
        if (i === exactIdx || outDoc.slots[i].bone !== targetBone) continue;
        const sName = outDoc.slots[i].name ?? '';
        if (
          sName.startsWith(`${baseName}_`)
          || sName.startsWith(`${baseName}-`)
          || (sName.toLowerCase().startsWith(baseName.toLowerCase()) && /(?:_[lr]|_left|_right)$/iu.test(sName))
        ) {
          matches.push(i);
        }
      }
    }
    return matches;
  };

  return { mapSlot, mapBone };
}

function measureChannelAtPose(
  ch: ContactChannelDescriptor,
  doc: SkelDoc,
  sampler: AttachmentWorldSampler,
  evaluator: ReturnType<typeof createSkeletonEvaluator>,
  pose: ReturnType<ReturnType<typeof createSkeletonEvaluator>['snapshot']>,
  mapper?: { mapSlot: (s: number) => number[]; mapBone: (b: number) => number },
): FrameChannelMeasurement {
  const activeMap = new Map<number, string>();
  for (const s of pose.activeSlots) {
    const slotAlpha = pose.slotAlphas?.[s.slot] ?? 1;
    if (slotAlpha > MIN_VISIBLE_ALPHA) activeMap.set(s.slot, s.attachment);
  }

  const resolveSlots = (baseSlots: readonly number[]) => (
    mapper ? [...new Set(baseSlots.flatMap((s) => mapper.mapSlot(s)))] : [...baseSlots]
  );
  const resolveBone = (baseBone: number) => (mapper ? mapper.mapBone(baseBone) : baseBone);

  const activeHeldSecondary: Array<{ baseSlot: number; docSlot: number; att: string }> = [];
  for (const bs of ch.heldSecondarySlots) {
    for (const ds of (mapper ? mapper.mapSlot(bs) : [bs])) {
      const att = activeMap.get(ds);
      if (att) activeHeldSecondary.push({ baseSlot: bs, docSlot: ds, att });
    }
  }
  const activeDropSecondary: Array<{ baseSlot: number; docSlot: number; att: string }> = [];
  for (const bs of ch.dropSecondarySlots) {
    for (const ds of (mapper ? mapper.mapSlot(bs) : [bs])) {
      const att = activeMap.get(ds);
      if (att) activeDropSecondary.push({ baseSlot: bs, docSlot: ds, att });
    }
  }

  // Determine active primary bone & primary slots for this frame
  let primaryBone = resolveBone(ch.primaryBones[0] ?? 0);
  let effectivePrimarySlots = resolveSlots(ch.primarySlots);
  if (ch.type === 'grip' && activeHeldSecondary.length > 0 && ch.slotHandBinding) {
    const binding = ch.slotHandBinding.get(activeHeldSecondary[0].baseSlot);
    if (binding) {
      primaryBone = resolveBone(binding.handBone);
      effectivePrimarySlots = resolveSlots(binding.handSlots);
    }
  }

  // Sample secondary points
  const secondarySamples = activeHeldSecondary
    .map(({ docSlot, att }) => {
      const deform = evaluator.getDeform(docSlot, att);
      const sampled = sampler.sampleWorldPoints(docSlot, att, pose.bones, deform);
      return sampled ? { docSlot, slotName: doc.slots[docSlot]?.name ?? String(docSlot), ...sampled } : null;
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  if (activeHeldSecondary.length === 0) {
    const dropBone = activeDropSecondary.length > 0
      ? (doc.slots[activeDropSecondary[0].docSlot]?.bone ?? -1)
      : -1;
    const dropCenters = activeDropSecondary
      .map(({ docSlot, att }) => {
        const sampled = sampler.sampleWorldPoints(docSlot, att, pose.bones, evaluator.getDeform(docSlot, att));
        return sampled
          ? { slotName: doc.slots[docSlot]?.name ?? String(docSlot), center: sampled.center, spanW: sampled.spanW, spanH: sampled.spanH, hasExplicitEmptyImage: sampled.hasExplicitEmptyImage }
          : null;
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
    return {
      state: 'detached',
      primaryBone,
      secondaryBone: dropBone,
      opaqueGap: 0,
      anchorGap: 0,
      jointCoverageGap: 0,
      secondaryCenters: dropCenters,
    };
  }

  const secondaryBone = doc.slots[activeHeldSecondary[0].docSlot]?.bone ?? -1;

  // Sample primary points
  const primarySamples = effectivePrimarySlots
    .map((docSlot) => {
      const att = activeMap.get(docSlot);
      if (!att) return null;
      return sampler.sampleWorldPoints(docSlot, att, pose.bones, evaluator.getDeform(docSlot, att));
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  // For `chain`: find the terminal chain link closest to the strike head!
  let primaryPoints = primarySamples.flatMap((s) => s.points);
  if (ch.type === 'chain') {
    if (primarySamples.length === 0) {
      return {
        state: 'detached',
        primaryBone,
        secondaryBone,
        opaqueGap: 0,
        anchorGap: 0,
        jointCoverageGap: 0,
        secondaryCenters: [],
      };
    }
    const secPointsAll = secondarySamples.flatMap((s) => s.points);
    let bestLinkDist = Infinity;
    let bestLinkIdx = 0;
    const pSlotsActive = effectivePrimarySlots.filter((s) => activeMap.has(s));
    primarySamples.forEach((ps, idx) => {
      const d = minPointSetDistance(ps.points, secPointsAll);
      if (d < bestLinkDist) {
        bestLinkDist = d;
        bestLinkIdx = idx;
      }
    });
    if (pSlotsActive[bestLinkIdx] !== undefined) {
      primaryBone = doc.slots[pSlotsActive[bestLinkIdx]]?.bone ?? primaryBone;
    }
    primaryPoints = primarySamples[bestLinkIdx]?.points ?? primaryPoints;
  }

  // For `ankle`: both shin/leg AND foot must be active for `attached`!
  if (ch.type === 'ankle' && primarySamples.length === 0) {
    return {
      state: 'detached',
      primaryBone,
      secondaryBone,
      opaqueGap: 0,
      anchorGap: 0,
      jointCoverageGap: 0,
      secondaryCenters: [],
    };
  }

  const pBw = pose.bones[primaryBone];
  const sBw = pose.bones[secondaryBone];
  const pAnchor: [number, number] = pBw ? [pBw.worldX, pBw.worldY] : [0, 0];
  const sAnchor: [number, number] = sBw ? [sBw.worldX, sBw.worldY] : pAnchor;
  if (!primaryPoints.length) primaryPoints = [pAnchor];

  const anchorGap = Math.hypot(pAnchor[0] - sAnchor[0], pAnchor[1] - sAnchor[1]);

  let opaqueGap = 0;
  let jointCoverageGap = 0;
  const jointRef: [number, number] = ch.type === 'grip'
    ? sAnchor
    : ch.type === 'pivot'
      ? pAnchor
      : ch.type === 'ankle'
        ? sAnchor
        : ch.type === 'saddle'
          ? pAnchor
          : pAnchor;

  if (ch.requireAllActiveSecondarySlots) {
    // Every active blade must individually meet the pivot rivet!
    for (const sec of secondarySamples) {
      opaqueGap = Math.max(opaqueGap, minPointSetDistance(primaryPoints, sec.points));
      jointCoverageGap = Math.max(jointCoverageGap, pointToSetDistance(jointRef, sec.points));
    }
  } else {
    const secPoints = secondarySamples.flatMap((s) => s.points);
    opaqueGap = minPointSetDistance(primaryPoints, secPoints);
    jointCoverageGap = pointToSetDistance(jointRef, secPoints);
  }

  // Baseline distance classification for `saddle` / thrown `grip`
  let state: ContactExpectedState = 'attached';
  if (ch.type === 'saddle') {
    if (anchorGap > 150 && opaqueGap > 45) state = 'detached';
    else if (anchorGap > 95 && opaqueGap > 25) state = 'transition';
  } else if (ch.type === 'grip') {
    if (anchorGap > 140 && opaqueGap > 50) state = 'detached';
    else if (anchorGap > 95 && opaqueGap > 30) state = 'transition';
  }

  return {
    state,
    primaryBone,
    secondaryBone,
    opaqueGap: Number.isFinite(opaqueGap) ? opaqueGap : 9999,
    anchorGap: Number.isFinite(anchorGap) ? anchorGap : 9999,
    jointCoverageGap: Number.isFinite(jointCoverageGap) ? jointCoverageGap : 9999,
    secondaryCenters: secondarySamples.map((s) => ({
      slotName: s.slotName,
      center: s.center,
      spanW: s.spanW,
      spanH: s.spanH,
      hasExplicitEmptyImage: s.hasExplicitEmptyImage,
    })),
  };
}

/**
 * Automatically segments every animation's timeline in `baseDoc` into `ContactConstraint` intervals
 * (`attached` | `detached` | `transition`) across `grip`, `saddle`, `chain`, `pivot`, and `ankle` anchors.
 */
export function extractBaselineContactConstraints(
  template: StaticTemplate,
  baseDoc: SkelDoc,
  baseOriginals?: ImageLookup,
): ContactConstraint[] {
  const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc: baseDoc });
  const channels = buildContactChannelDescriptors(template, baseDoc, rigProfile);
  if (!channels.length) return [];

  const sampler = new AttachmentWorldSampler(baseDoc, baseOriginals);
  const evaluator = createSkeletonEvaluator(baseDoc);
  const constraints: ContactConstraint[] = [];

  for (const anim of baseDoc.animations) {
    const animName = anim.name ?? '';
    if (!animName) continue;
    const duration = skelAnimationDuration(anim);
    const samples = buildAnimationTimelineSamples(anim);
    if (!samples.length) continue;

    // Evaluate all frames once per animation, measuring every channel
    const perChannelMeasurements: FrameChannelMeasurement[][] = channels.map(() => []);
    for (const sample of samples) {
      evaluator.setToSetupPose();
      if (sample.applyAnimation) evaluator.applyAnimation(animName, sample.effectiveTime, false);
      const pose = evaluator.snapshot();
      for (let cIdx = 0; cIdx < channels.length; cIdx += 1) {
        perChannelMeasurements[cIdx].push(measureChannelAtPose(channels[cIdx], baseDoc, sampler, evaluator, pose));
      }
    }

    // Merge contiguous intervals per channel
    for (let cIdx = 0; cIdx < channels.length; cIdx += 1) {
      const ch = channels[cIdx];
      const list = perChannelMeasurements[cIdx];
      const allMonitoredSlots = [...ch.heldSecondarySlots, ...ch.dropSecondarySlots];
      let segStartIdx = 0;

      const flushSegment = (startIdx: number, endIdx: number, nextStartTime: number) => {
        const st = list[startIdx].state;
        let maxOpaque = 0;
        let maxAnchor = 0;
        let pBone = list[startIdx].primaryBone;
        let sBone = list[startIdx].secondaryBone;
        for (let k = startIdx; k <= endIdx; k += 1) {
          if (list[k].opaqueGap < 9000) maxOpaque = Math.max(maxOpaque, list[k].opaqueGap);
          if (list[k].anchorGap < 9000) maxAnchor = Math.max(maxAnchor, list[k].anchorGap);
          if (sBone < 0 && list[k].secondaryBone >= 0) sBone = list[k].secondaryBone;
          if (pBone < 0 && list[k].primaryBone >= 0) pBone = list[k].primaryBone;
        }
        const startTime = startIdx === 0 ? 0 : samples[startIdx].time;
        const endTime = Math.max(startTime, nextStartTime);
        // Merge zero-length microsecond before_key point into next interval when identical or negligible
        if (endTime - startTime < 1e-5 && samples.length > 1 && !(startTime === 0 && duration === 0)) return;
        constraints.push({
          type: ch.type,
          animation: animName,
          startTime: Math.round(startTime * 1e6) / 1e6,
          endTime: Math.round(endTime * 1e6) / 1e6,
          expectedState: st,
          anchorId: ch.anchorId,
          label: ch.label,
          primaryBone: pBone,
          secondaryBone: sBone,
          primaryRegions: ch.primaryRegions,
          secondaryRegions: ch.secondaryRegions,
          slots: allMonitoredSlots,
          baselineMaxOpaqueGap: Math.round(maxOpaque * 1000) / 1000,
          baselineMaxAnchorGap: Math.round(maxAnchor * 1000) / 1000,
        });
      };

      for (let i = 1; i < list.length; i += 1) {
        if (list[i].state !== list[segStartIdx].state) {
          flushSegment(segStartIdx, i - 1, samples[i].time);
          segStartIdx = i;
        }
      }
      flushSegment(segStartIdx, list.length - 1, duration);
    }
  }

  return constraints;
}

const PHANTOM_COMPANION_TOKEN_RE = /(?:^|[_/\d-])(?:kl|kulou|skull|faxiang|demon|ghost|phantom)(?:$|[_/\d-])/iu;

function defaultMeshPreservingRegions(
  template: StaticTemplate,
  baseDoc: SkelDoc,
  baseSkelBytes: Uint8Array,
  outputDoc?: SkelDoc,
  slotMapper?: { mapSlot: (s: number) => number[] },
): Set<string> {
  const out = new Set<string>();
  const baseMeshRegions = new Set<string>();
  const baseMeshVertLenBySlotKey = new Map<string, number>();

  for (const skin of baseDoc.skins) {
    for (const group of skin.slots) {
      for (const entry of group.entries) {
        if (entry.attachment.type !== 'mesh') continue;
        const reg = attachmentPath(baseDoc, entry.key, entry.attachment);
        if (reg) {
          baseMeshRegions.add(reg);
          const keyName = refString(baseDoc, entry.key) ?? attachmentName(baseDoc, entry.key, entry.attachment) ?? reg;
          baseMeshVertLenBySlotKey.set(`${group.slot}\0${keyName}`, entry.attachment.uvs.length);
        }
      }
    }
  }
  if (!baseMeshRegions.size) return out;

  // 1. Non-rigid / mesh-preserving weapon units (handles both single-weapon and multi-weapon hybrid groups).
  const weaponRegions = new Set(
    classifyParts(template)
      .filter((p) => p.lane === 'weapon' && !isAnatomicalLimbFalseWeaponRegion(baseDoc, p.regionName))
      .map((p) => p.regionName),
  );
  if (weaponRegions.size > 0) {
    const prebuiltWeaponGroups = (template.custom as {
      templateDna?: { weaponGroups?: Parameters<typeof resolveWeaponGroups>[2] };
    } | undefined)?.templateDna?.weaponGroups;
    const resolvedGroups = resolveWeaponGroups(template, baseDoc, prebuiltWeaponGroups);
    if (resolvedGroups.length > 0) {
      for (const group of resolvedGroups) {
        for (const unit of group.units) {
          if (unit.strategy !== 'rigid_free_reshape' && baseMeshRegions.has(unit.regionName)) {
            out.add(unit.regionName);
          }
        }
      }
    } else {
      const rigidity = auditWeaponRigidity(template, baseSkelBytes);
      if (!rigidity.result.ok) {
        for (const reg of weaponRegions) {
          if (baseMeshRegions.has(reg)) out.add(reg);
        }
      }
    }
  }

  // 2. `phantom_avatar` UV-projected / completion-sheet companion meshes (unconditionally mesh-preserving: 0 vertex/deform edits)
  //    AND other companion meshes (`mount`, `pet_bird`, `floating_construct`) whenever mesh-preserved (unwidened in `outputDoc`).
  const isUnwidenedInOutput = (regionName: string): boolean => {
    if (!outputDoc || !slotMapper) return true;
    const baseDefault = baseDoc.skins[0];
    const outDefault = outputDoc.skins[0];
    if (!baseDefault || !outDefault) return true;
    for (const bg of baseDefault.slots) {
      const outSlot = slotMapper.mapSlot(bg.slot)[0];
      if (outSlot === undefined) continue;
      const og = outDefault.slots.find((g) => g.slot === outSlot);
      for (const be of bg.entries) {
        if (be.attachment.type !== 'mesh') continue;
        if (attachmentPath(baseDoc, be.key, be.attachment) !== regionName) continue;
        const keyName = refString(baseDoc, be.key) ?? attachmentName(baseDoc, be.key, be.attachment) ?? regionName;
        const oe = og?.entries.find((e) => (refString(outputDoc, e.key) ?? attachmentName(outputDoc, e.key, e.attachment)) === keyName);
        if (!oe || oe.attachment.type !== 'mesh') return false;
        if (oe.attachment.uvs.length !== be.attachment.uvs.length || oe.attachment.triangles.length !== be.attachment.triangles.length) {
          return false;
        }
      }
    }
    return true;
  };

  const prebuiltCompanions = (template.custom as {
    templateDna?: {
      companions?: ReadonlyArray<{
        kind?: string;
        regions?: readonly string[];
        activeRegions?: readonly string[];
        slotIndices?: readonly number[];
      }>;
    };
  } | undefined)?.templateDna?.companions;

  if (prebuiltCompanions && prebuiltCompanions.length > 0) {
    for (const comp of prebuiltCompanions) {
      const regs = comp.activeRegions ?? comp.regions ?? [];
      if (comp.kind === 'phantom_avatar') {
        for (const r of regs) {
          if (baseMeshRegions.has(r)) out.add(r);
        }
      } else {
        for (const r of regs) {
          if (baseMeshRegions.has(r) && isUnwidenedInOutput(r)) out.add(r);
        }
      }
    }
  } else {
    // Fallback direct topology discovery for `phantom_avatar` subtrees when `custom.templateDna` is not populated on `template`.
    const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc: baseDoc });
    if (rigProfile.archetype !== 'quadruped_creature') {
      const cb = rigProfile.coreBones ?? {};
      const coreSet = new Set<number>(
        [
          cb.pelvis, cb.torso, cb.chest, cb.neck, cb.head,
          cb.lUpperArm, cb.lForearm, cb.lHand, cb.rUpperArm, cb.rForearm, cb.rHand,
          cb.lThigh, cb.lShin, cb.lFoot, cb.rThigh, cb.rShin, cb.rFoot,
        ].filter((b): b is number => b !== undefined && b > 0),
      );
      if (coreSet.size > 0) {
        for (let b = 1; b < baseDoc.bones.length; b += 1) {
          if (baseDoc.bones[b].parent !== 0) continue;
          const hasCore = [...coreSet].some((c) => isBoneDescendantOf(baseDoc, c, b));
          if (hasCore) continue;
          const branchRegs: string[] = [];
          for (const skin of baseDoc.skins) {
            for (const gr of skin.slots) {
              const sb = baseDoc.slots[gr.slot]?.bone ?? -1;
              if (!isBoneDescendantOf(baseDoc, sb, b)) continue;
              for (const en of gr.entries) {
                if (en.attachment.type !== 'mesh') continue;
                const r = attachmentPath(baseDoc, en.key, en.attachment);
                if (r && !weaponRegions.has(r) && !branchRegs.includes(r)) branchRegs.push(r);
              }
            }
          }
          const phantomHits = branchRegs.filter((r) => PHANTOM_COMPANION_TOKEN_RE.test(r)).length;
          if (phantomHits >= 4 || PHANTOM_COMPANION_TOKEN_RE.test(baseDoc.bones[b]?.name ?? '')) {
            for (const r of branchRegs) {
              if (baseMeshRegions.has(r)) out.add(r);
            }
          }
        }
      }
    }
  }

  void baseMeshVertLenBySlotKey;
  return out;
}

function curveMaxDiff(a: SkelCurve | null, b: SkelCurve | null): number {
  if (!a && !b) return 0;
  if (!a || !b || a.type !== b.type) return 1;
  if (a.type !== 2) return 0;
  if (!a.bezier || !b.bezier) return a.bezier === b.bezier ? 0 : 1;
  let max = 0;
  for (let i = 0; i < 4; i += 1) max = Math.max(max, Math.abs(a.bezier[i] - b.bezier[i]));
  return max;
}

function verifyThreeTierMeshPreservingPrecision(input: {
  baseDoc: SkelDoc;
  outputDoc: SkelDoc;
  outputSkelBytes: Uint8Array;
  protectedRegions: ReadonlySet<string>;
  hiddenRegions: ReadonlySet<string>;
  hiddenSlots: ReadonlySet<number>;
  slotMapper: { mapSlot: (s: number) => number[]; mapBone: (b: number) => number };
  pixiRuntime: PixiSpine38MinimalRuntime | null;
}): MeshPreservingPrecisionSummary {
  const { baseDoc, outputDoc, outputSkelBytes, protectedRegions, hiddenRegions, hiddenSlots, slotMapper, pixiRuntime } = input;
  const checkedRegions = [...protectedRegions].filter((r) => !hiddenRegions.has(r)).sort();
  if (!checkedRegions.length) {
    return {
      checkedRegions: [],
      checkedAttachments: 0,
      maxDocStructuralDiff: 0,
      docMismatchDetails: [],
      maxEvaluatorWorldDiff: 0,
      pixiCrossChecked: Boolean(pixiRuntime),
      maxPixiWorldDiff: pixiRuntime ? 0 : null,
      pixiTolerance: MAX_PIXI_CROSS_ENGINE_WORLD_TOLERANCE,
      ok: true,
    };
  }

  const targetRegionSet = new Set(checkedRegions);
  let maxDocStructuralDiff = 0;
  const docMismatchDetails: string[] = [];
  type TrackedProtectedMesh = {
    regionName: string;
    baseSlot: number;
    outSlot: number;
    attKeyName: string;
    baseMesh: SkelMesh;
    outMesh: SkelMesh;
  };
  const tracked: TrackedProtectedMesh[] = [];

  // Tier 1: SkelDoc binary/structural 0-diff check (vertices, weights, uvs, triangles, hullLength, and SkelDeform keyframes)
  const baseDefaultSkin = baseDoc.skins[0];
  const outDefaultSkin = outputDoc.skins[0];
  if (baseDefaultSkin && outDefaultSkin) {
    for (const baseGroup of baseDefaultSkin.slots) {
      if (hiddenSlots.has(baseGroup.slot)) continue;
      const mappedSlots = slotMapper.mapSlot(baseGroup.slot);
      const outSlotIdx = mappedSlots[0];
      const outGroup = outSlotIdx !== undefined ? outDefaultSkin.slots.find((g) => g.slot === outSlotIdx) : undefined;

      for (const baseEntry of baseGroup.entries) {
        if (baseEntry.attachment.type !== 'mesh') continue;
        const reg = attachmentPath(baseDoc, baseEntry.key, baseEntry.attachment);
        if (!reg || !targetRegionSet.has(reg)) continue;
        const keyName = refString(baseDoc, baseEntry.key) ?? attachmentName(baseDoc, baseEntry.key, baseEntry.attachment) ?? reg;
        const outEntry = outGroup?.entries.find((e) => (refString(outputDoc, e.key) ?? attachmentName(outputDoc, e.key, e.attachment)) === keyName);
        if (!outEntry || outEntry.attachment.type !== 'mesh') {
          maxDocStructuralDiff = Math.max(maxDocStructuralDiff, 1);
          docMismatchDetails.push(`${reg}（slot ${baseDoc.slots[baseGroup.slot]?.name ?? baseGroup.slot}/${keyName} 丢失或被非法转为 ${outEntry?.attachment.type ?? 'null'}）`);
          continue;
        }
        const bm = baseEntry.attachment;
        const om = outEntry.attachment;
        if (
          bm.uvs.length !== om.uvs.length
          || bm.triangles.length !== om.triangles.length
          || bm.hullLength !== om.hullLength
          || bm.vertices.weighted !== om.vertices.weighted
        ) {
          maxDocStructuralDiff = Math.max(maxDocStructuralDiff, 1);
          docMismatchDetails.push(`${reg}（网格拓扑结构/UV数量/蒙皮模式改变）`);
          continue;
        }
        for (let i = 0; i < bm.uvs.length; i += 1) {
          maxDocStructuralDiff = Math.max(maxDocStructuralDiff, Math.abs(bm.uvs[i] - om.uvs[i]));
        }
        for (let i = 0; i < bm.triangles.length; i += 1) {
          maxDocStructuralDiff = Math.max(maxDocStructuralDiff, Math.abs(bm.triangles[i] - om.triangles[i]));
        }
        if (!bm.vertices.weighted && !om.vertices.weighted) {
          if (bm.vertices.xy.length !== om.vertices.xy.length) {
            maxDocStructuralDiff = Math.max(maxDocStructuralDiff, 1);
          } else {
            for (let i = 0; i < bm.vertices.xy.length; i += 1) {
              maxDocStructuralDiff = Math.max(maxDocStructuralDiff, Math.abs(bm.vertices.xy[i] - om.vertices.xy[i]));
            }
          }
        } else if (bm.vertices.weighted && om.vertices.weighted) {
          if (bm.vertices.perVertex.length !== om.vertices.perVertex.length) {
            maxDocStructuralDiff = Math.max(maxDocStructuralDiff, 1);
          } else {
            for (let v = 0; v < bm.vertices.perVertex.length; v += 1) {
              const bl = bm.vertices.perVertex[v];
              const ol = om.vertices.perVertex[v];
              if (bl.length !== ol.length) {
                maxDocStructuralDiff = Math.max(maxDocStructuralDiff, 1);
                continue;
              }
              for (let k = 0; k < bl.length; k += 1) {
                const mappedBone = slotMapper.mapBone(bl[k][0]);
                if (mappedBone !== ol[k][0]) maxDocStructuralDiff = Math.max(maxDocStructuralDiff, 1);
                maxDocStructuralDiff = Math.max(
                  maxDocStructuralDiff,
                  Math.abs(bl[k][1] - ol[k][1]),
                  Math.abs(bl[k][2] - ol[k][2]),
                  Math.abs(bl[k][3] - ol[k][3]),
                );
              }
            }
          }
        }

        // Compare `SkelDeform` timelines across every animation for `(0, baseGroup.slot, keyName)`
        for (const baseAnim of baseDoc.animations) {
          const outAnim = outputDoc.animations.find((a) => a.name === baseAnim.name);
          const baseDeformAtt = baseAnim.deform
            .find((d) => d.skin === 0)?.slots
            .find((s) => s.slot === baseGroup.slot)?.attachments
            .find((a) => refString(baseDoc, a.key) === keyName);
          const outDeformAtt = outAnim?.deform
            .find((d) => d.skin === 0)?.slots
            .find((s) => s.slot === outSlotIdx)?.attachments
            .find((a) => refString(outputDoc, a.key) === keyName);
          const bFrames = baseDeformAtt?.frames ?? [];
          const oFrames = outDeformAtt?.frames ?? [];
          if (bFrames.length !== oFrames.length) {
            maxDocStructuralDiff = Math.max(maxDocStructuralDiff, 1);
            docMismatchDetails.push(`${reg}（动作 ${baseAnim.name} deform 关键帧数 ${bFrames.length} != ${oFrames.length}）`);
            continue;
          }
          for (let f = 0; f < bFrames.length; f += 1) {
            const bf = bFrames[f];
            const of = oFrames[f];
            maxDocStructuralDiff = Math.max(
              maxDocStructuralDiff,
              Math.abs(bf.time - of.time),
              Math.abs(bf.start - of.start),
              curveMaxDiff(bf.curve, of.curve),
            );
            if (bf.values.length !== of.values.length) {
              maxDocStructuralDiff = Math.max(maxDocStructuralDiff, 1);
              continue;
            }
            for (let vi = 0; vi < bf.values.length; vi += 1) {
              maxDocStructuralDiff = Math.max(maxDocStructuralDiff, Math.abs(bf.values[vi] - of.values[vi]));
            }
          }
        }

        tracked.push({
          regionName: reg,
          baseSlot: baseGroup.slot,
          outSlot: outSlotIdx!,
          attKeyName: keyName,
          baseMesh: bm,
          outMesh: om,
        });
      }
    }
  }

  if (maxDocStructuralDiff > 0 && docMismatchDetails.length === 0) {
    docMismatchDetails.push(`保网格部件顶点/权重/形变时间轴存在非零偏差 (${maxDocStructuralDiff})`);
  }

  // Tier 2: Single-evaluator (`createSkeletonEvaluator`) world-vertex 0-diff check
  // Tier 3: Optional Pixi Spine 3.8 cross-engine world-vertex check (`<= 0.01` world units)
  const baseEv = createSkeletonEvaluator(baseDoc);
  const outEv = createSkeletonEvaluator(outputDoc);
  let maxEvaluatorWorldDiff = 0;
  let maxPixiWorldDiff: number | null = pixiRuntime ? 0 : null;

  let pixiData: ReturnType<PixiSpine38MinimalRuntime['SkeletonBinary']['prototype']['readSkeletonData']> | null = null;
  let pixiSkeleton: InstanceType<PixiSpine38MinimalRuntime['Skeleton']> | null = null;
  if (pixiRuntime && tracked.length > 0) {
    const loader = {
      newRegionAttachment: (_s: unknown, name: string, p: string) => Object.assign(new pixiRuntime.RegionAttachment(name), { path: p }),
      newMeshAttachment: (_s: unknown, name: string, p: string) => Object.assign(new pixiRuntime.MeshAttachment(name), { path: p }),
      newBoundingBoxAttachment: (_s: unknown, name: string) => new pixiRuntime.BoundingBoxAttachment(name),
      newPathAttachment: (_s: unknown, name: string) => new pixiRuntime.PathAttachment(name),
      newPointAttachment: (_s: unknown, name: string) => new pixiRuntime.PointAttachment(name),
      newClippingAttachment: (_s: unknown, name: string) => new pixiRuntime.ClippingAttachment(name),
    };
    pixiData = new pixiRuntime.SkeletonBinary(loader).readSkeletonData(outputSkelBytes);
    pixiSkeleton = new pixiRuntime.Skeleton(pixiData);
  }

  if (tracked.length > 0) {
    for (const anim of baseDoc.animations) {
      const animName = anim.name ?? '';
      if (!animName || !outputDoc.animations.some((a) => a.name === animName)) continue;
      const samples = buildAnimationTimelineSamples(anim);
      const pixiAnim = pixiData?.findAnimation(animName) ?? null;

      for (const sample of samples) {
        baseEv.setToSetupPose();
        outEv.setToSetupPose();
        if (sample.applyAnimation) {
          baseEv.applyAnimation(animName, sample.effectiveTime, false);
          outEv.applyAnimation(animName, sample.effectiveTime, false);
        }
        const bPose = baseEv.snapshot();
        const oPose = outEv.snapshot();

        if (pixiSkeleton) {
          pixiSkeleton.setToSetupPose();
          if (sample.applyAnimation && pixiAnim) {
            pixiAnim.apply(pixiSkeleton, 0, sample.effectiveTime, false, [], 1, 0, 0);
          }
          pixiSkeleton.updateWorldTransform();
        }

        for (const item of tracked) {
          const bActive = bPose.activeSlots.some((s) => s.slot === item.baseSlot && s.attachment === item.attKeyName);
          const oActive = oPose.activeSlots.some((s) => s.slot === item.outSlot && s.attachment === item.attKeyName);
          if (!bActive && !oActive) continue;
          if (bActive !== oActive) {
            maxEvaluatorWorldDiff = Math.max(maxEvaluatorWorldDiff, 9999);
            continue;
          }
          const bPts = meshWorldPoints(
            item.baseMesh,
            baseDoc.slots[item.baseSlot]?.bone ?? 0,
            bPose.bones,
            baseEv.getDeform(item.baseSlot, item.attKeyName),
          );
          const oPts = meshWorldPoints(
            item.outMesh,
            outputDoc.slots[item.outSlot]?.bone ?? 0,
            oPose.bones,
            outEv.getDeform(item.outSlot, item.attKeyName),
          );
          if (bPts.length !== oPts.length) {
            maxEvaluatorWorldDiff = Math.max(maxEvaluatorWorldDiff, 9999);
            continue;
          }
          for (let i = 0; i < bPts.length; i += 1) {
            const err = Math.hypot(bPts[i][0] - oPts[i][0], bPts[i][1] - oPts[i][1]);
            if (err > maxEvaluatorWorldDiff) maxEvaluatorWorldDiff = err;
          }

          if (pixiSkeleton && maxPixiWorldDiff !== null) {
            const pSlot = pixiSkeleton.slots[item.outSlot];
            const pAtt = pSlot?.getAttachment();
            if (pAtt && pAtt.name === item.attKeyName && typeof pAtt.computeWorldVertices === 'function' && pAtt.worldVerticesLength === oPts.length * 2) {
              const worldBuf = new Float32Array(pAtt.worldVerticesLength);
              pAtt.computeWorldVertices(pSlot, 0, worldBuf.length, worldBuf, 0, 2);
              for (let i = 0; i < oPts.length; i += 1) {
                const pErr = Math.hypot(oPts[i][0] - worldBuf[i * 2], oPts[i][1] - worldBuf[i * 2 + 1]);
                if (pErr > maxPixiWorldDiff) maxPixiWorldDiff = pErr;
              }
            }
          }
        }
      }
    }
  }

  const pixiOk = maxPixiWorldDiff === null || maxPixiWorldDiff <= MAX_PIXI_CROSS_ENGINE_WORLD_TOLERANCE;
  const ok = maxDocStructuralDiff === 0 && maxEvaluatorWorldDiff === 0 && pixiOk;

  return {
    checkedRegions,
    checkedAttachments: tracked.length,
    maxDocStructuralDiff,
    docMismatchDetails,
    maxEvaluatorWorldDiff,
    pixiCrossChecked: maxPixiWorldDiff !== null,
    maxPixiWorldDiff,
    pixiTolerance: MAX_PIXI_CROSS_ENGINE_WORLD_TOLERANCE,
    ok,
  };
}

function validateCriticalOutputIntegrity(
  outputSkelBytes: Uint8Array,
  outputAtlasText?: string,
  hiddenRegions?: ReadonlySet<string>,
): { doc: SkelDoc | null; criticalReasons: string[] } {
  const criticalReasons: string[] = [];
  let doc: SkelDoc;
  try {
    doc = readSkel(outputSkelBytes);
    const rewritten = writeSkel(doc);
    const reparsed = readSkel(rewritten);
    if (
      doc.bones.length === 0
      || doc.slots.length === 0
      || doc.skins.length === 0
      || reparsed.bones.length !== doc.bones.length
      || reparsed.slots.length !== doc.slots.length
      || reparsed.animations.length !== doc.animations.length
    ) {
      criticalReasons.push('导出骨骼二进制结构为空或序列化往返不一致');
    }
  } catch (err) {
    criticalReasons.push(`导出骨骼二进制损坏：${err instanceof Error ? err.message : String(err)}`);
    return { doc: null, criticalReasons };
  }

  doc.bones.forEach((b, idx) => {
    if (idx > 0 && (b.parent < 0 || b.parent >= idx)) {
      criticalReasons.push(`骨骼 ${b.name ?? idx} 父索引越界 (${b.parent})`);
    }
    if (![b.x, b.y, b.rotation, b.scaleX, b.scaleY, b.shearX, b.shearY, b.length].every(Number.isFinite)) {
      criticalReasons.push(`骨骼 ${b.name ?? idx} 含非有限变换`);
    }
  });
  doc.slots.forEach((s, idx) => {
    if (s.bone < 0 || s.bone >= doc.bones.length) {
      criticalReasons.push(`槽位 ${s.name ?? idx} 绑定骨骼越界 (${s.bone})`);
    }
  });

  // Verify every active setup / animation `SLOT_ATTACHMENT` reference resolves to an existing skin entry (and atlas region when `outputAtlasText` is given)
  const skinEntriesBySlot = new Map<number, Map<string, SkelAttachment>>();
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      if (group.slot < 0 || group.slot >= doc.slots.length) {
        criticalReasons.push(`皮肤槽位索引越界 (${group.slot})`);
        continue;
      }
      let entryMap = skinEntriesBySlot.get(group.slot);
      if (!entryMap) {
        entryMap = new Map<string, SkelAttachment>();
        skinEntriesBySlot.set(group.slot, entryMap);
      }
      for (const entry of group.entries) {
        const keyName = refString(doc, entry.key) ?? attachmentName(doc, entry.key, entry.attachment);
        if (keyName) entryMap.set(keyName, entry.attachment);
        if (entry.attachment.type === 'mesh') {
          const vCount = Math.floor(entry.attachment.uvs.length / 2);
          if (vCount < 3 || entry.attachment.triangles.some((t) => t < 0 || t >= vCount)) {
            criticalReasons.push(`网格三角索引越界 (slot ${doc.slots[group.slot]?.name ?? group.slot})`);
          }
        }
      }
    }
  }

  let atlasRegionNames: Set<string> | null = null;
  if (outputAtlasText !== undefined) {
    try {
      const atlasDoc = parseAtlasText(outputAtlasText);
      if (atlasDoc.pages.length === 0) criticalReasons.push('导出图集没有任何页面声明');
      atlasRegionNames = new Set(atlasDoc.pages.flatMap((p) => p.regions.map((r) => r.name)));
    } catch (err) {
      criticalReasons.push(`导出图集解析失败：${err instanceof Error ? err.message : String(err)}`);
    }
  }

  const checkSlotAttachmentRef = (slotIdx: number, attName: string | null, where: string) => {
    if (!attName) return;
    if (slotIdx < 0 || slotIdx >= doc.slots.length) {
      criticalReasons.push(`动画槽位引用越界 (${slotIdx} @ ${where})`);
      return;
    }
    const att = skinEntriesBySlot.get(slotIdx)?.get(attName);
    if (!att) {
      criticalReasons.push(`槽位 ${doc.slots[slotIdx]?.name ?? slotIdx} 引用了皮肤中不存在的附件 "${attName}" (${where})`);
      return;
    }
    if (atlasRegionNames && (att.type === 'region' || att.type === 'mesh' || att.type === 'linkedmesh')) {
      const reg = refString(doc, att.path) ?? refString(doc, att.name) ?? attName;
      if (reg && !hiddenRegions?.has(reg) && !atlasRegionNames.has(reg)) {
        criticalReasons.push(`附件 "${attName}" 引用的图集切片 "${reg}" 在导出图集中缺失`);
      }
    }
  };

  doc.slots.forEach((slot, sIdx) => {
    checkSlotAttachmentRef(sIdx, refString(doc, slot.attachment), 'setup');
  });
  for (const anim of doc.animations) {
    for (const st of anim.slots) {
      for (const tl of st.timelines) {
        if (tl.type !== 0) continue;
        for (const f of tl.frames) {
          const ref = f.values[1];
          const name = typeof ref === 'number' ? refString(doc, ref) : null;
          checkSlotAttachmentRef(st.slot, name, `anim:${anim.name ?? '?'}`);
        }
      }
    }
  }

  return { doc, criticalReasons: [...new Set(criticalReasons)] };
}

/**
 * Executes full Differential Reskin QA comparing `(baseSkelBytes, baseImages)` vs `(outputSkelBytes, outputImages)`.
 */
export function runDifferentialReskinQa(input: RunDifferentialReskinQaInput): DifferentialReskinQaReport {
  const emptyCounts = (): DifferentialReskinQaReport['contactCountsByType'] => ({
    grip: { attachedIntervals: 0, detachedIntervals: 0, transitionIntervals: 0, violations: 0 },
    saddle: { attachedIntervals: 0, detachedIntervals: 0, transitionIntervals: 0, violations: 0 },
    chain: { attachedIntervals: 0, detachedIntervals: 0, transitionIntervals: 0, violations: 0 },
    pivot: { attachedIntervals: 0, detachedIntervals: 0, transitionIntervals: 0, violations: 0 },
    ankle: { attachedIntervals: 0, detachedIntervals: 0, transitionIntervals: 0, violations: 0 },
  });

  const hiddenRegions = toStringSet(input.hiddenRegions);
  const hiddenSlots = new Set<number>(input.hiddenWeaponSlots ?? []);
  const tolerance = input.contactDriftToleranceWorld ?? DEFAULT_CONTACT_DRIFT_TOLERANCE_WORLD;
  const pixiRuntime = input.pixiSpineRuntime
    ?? (globalThis as { __RESKIN_PIXI_SPINE_38__?: PixiSpine38MinimalRuntime | null }).__RESKIN_PIXI_SPINE_38__
    ?? null;

  let baseDoc: SkelDoc;
  try {
    baseDoc = readSkel(input.baseSkelBytes);
  } catch (err) {
    const msg = `基准模板骨骼解析失败：${err instanceof Error ? err.message : String(err)}`;
    const counts = emptyCounts();
    return {
      ok: false,
      critical: true,
      criticalReasons: [msg],
      hasWarnings: false,
      warnings: [],
      checkedAnimations: 0,
      checkedFrames: 0,
      constraints: [],
      contactCountsByType: counts,
      contactViolations: [],
      meshPrecision: {
        checkedRegions: [],
        checkedAttachments: 0,
        maxDocStructuralDiff: 1,
        docMismatchDetails: [msg],
        maxEvaluatorWorldDiff: 0,
        pixiCrossChecked: false,
        maxPixiWorldDiff: null,
        pixiTolerance: MAX_PIXI_CROSS_ENGINE_WORLD_TOLERANCE,
        ok: false,
      },
      summary: {
        ok: false,
        critical: true,
        checkedAnimations: 0,
        checkedFrames: 0,
        totalConstraints: 0,
        detachedIntervals: 0,
        contactViolationCount: 0,
        meshPreservingCount: 0,
        maxDocStructuralDiff: 1,
        maxEvaluatorWorldDiff: 0,
        pixiCrossChecked: false,
        maxPixiWorldDiff: null,
        warnings: [],
      },
    };
  }

  const { doc: outputDoc, criticalReasons } = validateCriticalOutputIntegrity(
    input.outputSkelBytes,
    input.outputAtlasText,
    hiddenRegions,
  );
  if (!outputDoc || criticalReasons.length > 0) {
    const counts = emptyCounts();
    return {
      ok: false,
      critical: true,
      criticalReasons,
      hasWarnings: false,
      warnings: [],
      checkedAnimations: 0,
      checkedFrames: 0,
      constraints: [],
      contactCountsByType: counts,
      contactViolations: [],
      meshPrecision: {
        checkedRegions: [],
        checkedAttachments: 0,
        maxDocStructuralDiff: 1,
        docMismatchDetails: criticalReasons,
        maxEvaluatorWorldDiff: 0,
        pixiCrossChecked: false,
        maxPixiWorldDiff: null,
        pixiTolerance: MAX_PIXI_CROSS_ENGINE_WORLD_TOLERANCE,
        ok: false,
      },
      summary: {
        ok: false,
        critical: true,
        checkedAnimations: 0,
        checkedFrames: 0,
        totalConstraints: 0,
        detachedIntervals: 0,
        contactViolationCount: 0,
        meshPreservingCount: 0,
        maxDocStructuralDiff: 1,
        maxEvaluatorWorldDiff: 0,
        pixiCrossChecked: false,
        maxPixiWorldDiff: null,
        warnings: [],
      },
    };
  }

  const rigProfile = input.template.custom?.rigProfile ?? buildTemplateRigProfile({ template: input.template, doc: baseDoc });
  const channels = buildContactChannelDescriptors(input.template, baseDoc, rigProfile);
  const constraints = input.baselineConstraints
    ? [...input.baselineConstraints]
    : extractBaselineContactConstraints(input.template, baseDoc, input.baseImages);

  const contactCountsByType = emptyCounts();
  for (const c of constraints) {
    const bucket = contactCountsByType[c.type];
    if (c.expectedState === 'attached') bucket.attachedIntervals += 1;
    else if (c.expectedState === 'detached') bucket.detachedIntervals += 1;
    else bucket.transitionIntervals += 1;
  }

  const slotMapper = createSlotLookupForOutputDoc(baseDoc, outputDoc);

  // Detect slots intentionally cleared/hidden in `outputDoc` (e.g. via `hideSkeletonSlots` or `hiddenRegions`)
  const intentionallyHiddenBaseSlots = new Set<number>(hiddenSlots);
  baseDoc.slots.forEach((_, bSlotIdx) => {
    const outSlots = slotMapper.mapSlot(bSlotIdx);
    if (!outSlots.length) return;
    const baseHasSetup = baseDoc.slots[bSlotIdx].attachment !== 0;
    const baseHasTimeline = baseDoc.animations.some((a) => a.slots.some((s) => s.slot === bSlotIdx && s.timelines.some((t) => t.type === 0)));
    if (!baseHasSetup && !baseHasTimeline) return;
    const allClearedInOut = outSlots.every((os) => (
      outputDoc.slots[os].attachment === 0
      && !outputDoc.animations.some((a) => a.slots.some((s) => s.slot === os && s.timelines.some((t) => t.type === 0)))
    ));
    if (allClearedInOut) intentionallyHiddenBaseSlots.add(bSlotIdx);
  });

  // 3-Tier `mesh_preserving_repaint` numerical precision check (weapons + `phantom_avatar` UV/completion + mesh-preserved companions)
  const protectedRegions = input.meshPreservingRegions
    ? toStringSet(input.meshPreservingRegions)
    : defaultMeshPreservingRegions(input.template, baseDoc, input.baseSkelBytes, outputDoc, slotMapper);
  const meshPrecision = verifyThreeTierMeshPreservingPrecision({
    baseDoc,
    outputDoc,
    outputSkelBytes: input.outputSkelBytes,
    protectedRegions,
    hiddenRegions,
    hiddenSlots: intentionallyHiddenBaseSlots,
    slotMapper,
    pixiRuntime,
  });

  // Differential Contact Sweep across all animations & channels
  const baseSampler = new AttachmentWorldSampler(baseDoc, input.baseImages);
  const outSampler = new AttachmentWorldSampler(outputDoc, input.outputImages);
  const baseEv = createSkeletonEvaluator(baseDoc);
  const outEv = createSkeletonEvaluator(outputDoc);

  // Record worst violation per `(anchorId, animation)` so reports remain concise and actionable
  const worstViolationByKey = new Map<string, ContactRegressionViolation>();
  let checkedAnimations = 0;
  let checkedFrames = 0;

  // Filter out channels whose secondary slots/regions were intentionally hidden by user config
  const activeChannels = channels.filter((ch) => {
    if (ch.secondaryRegions.length > 0 && ch.secondaryRegions.every((r) => hiddenRegions.has(r))) return false;
    if (ch.heldSecondarySlots.length > 0 && ch.heldSecondarySlots.every((s) => intentionallyHiddenBaseSlots.has(s))) return false;
    return true;
  });

  // Index constraints by `anchorId\0animation`
  const constraintsByKey = new Map<string, ContactConstraint[]>();
  for (const c of constraints) {
    const k = `${c.anchorId}\0${c.animation}`;
    const arr = constraintsByKey.get(k) ?? [];
    arr.push(c);
    constraintsByKey.set(k, arr);
  }

  for (const baseAnim of baseDoc.animations) {
    const animName = baseAnim.name ?? '';
    if (!animName || !outputDoc.animations.some((a) => a.name === animName)) continue;
    checkedAnimations += 1;
    const samples = buildAnimationTimelineSamples(baseAnim);

    for (const sample of samples) {
      checkedFrames += 1;
      baseEv.setToSetupPose();
      outEv.setToSetupPose();
      if (sample.applyAnimation) {
        baseEv.applyAnimation(animName, sample.effectiveTime, false);
        outEv.applyAnimation(animName, sample.effectiveTime, false);
      }
      const bPose = baseEv.snapshot();
      const oPose = outEv.snapshot();

      for (const ch of activeChannels) {
        const bMeas = measureChannelAtPose(ch, baseDoc, baseSampler, baseEv, bPose);
        let expectedState: ContactExpectedState = bMeas.state;
        if (input.baselineConstraints) {
          const intervals = constraintsByKey.get(`${ch.anchorId}\0${animName}`) ?? [];
          const matchedInterval = intervals.find((iv, idx) => (
            idx < intervals.length - 1
              ? sample.time >= iv.startTime - 1e-6 && sample.time < iv.endTime - 1e-6
              : sample.time >= iv.startTime - 1e-6 && sample.time <= iv.endTime + 1e-6
          ));
          if (matchedInterval) expectedState = matchedInterval.expectedState;
        }
        const oMeas = measureChannelAtPose(ch, outputDoc, outSampler, outEv, oPose, slotMapper);

        if (expectedState === 'detached') {
          // In `detached` intervals (such as `234 孟获 die`, `6002 赵忠 die`, `6017 典韦 die`, `主角召唤 idle`),
          // do NOT assert hand/saddle grip contact; only verify dropped attachments do not fly off infinitely / NaN relative to their drop bone!
          if (bMeas.secondaryBone >= 0 && oMeas.secondaryBone >= 0) {
            const bDropBw = bPose.bones[bMeas.secondaryBone];
            const oDropBw = oPose.bones[oMeas.secondaryBone];
            if (bDropBw && oDropBw) {
              const dropBoneDrift = Math.hypot(oDropBw.worldX - bDropBw.worldX, oDropBw.worldY - bDropBw.worldY);
              if (!Number.isFinite(dropBoneDrift) || dropBoneDrift > 500) {
                const key = `${ch.anchorId}\0${animName}\0detached`;
                const prev = worstViolationByKey.get(key);
                if (!prev || dropBoneDrift > prev.driftWorld) {
                  worstViolationByKey.set(key, {
                    type: ch.type,
                    anchorId: ch.anchorId,
                    label: ch.label,
                    animation: animName,
                    time: Math.round(sample.time * 1000) / 1000,
                    expectedState: 'detached',
                    reason: 'detached-runaway',
                    driftWorld: Math.round(dropBoneDrift * 100) / 100,
                    baseOpaqueGap: 0,
                    outputOpaqueGap: 0,
                    detail: `${ch.label} 在 ${animName}@${sample.time.toFixed(3)}s 脱手掉落骨骼发生异常飞出 (${dropBoneDrift.toFixed(1)} 世界单位)`,
                  });
                }
              }
            }
          }
          continue;
        }

        if (expectedState === 'transition') continue;

        // `expectedState === 'attached'`: check newly introduced regressions relative to `baseDoc`!
        // 1. Did an active opaque region vanish completely?
        const vanished = oMeas.secondaryCenters.some((sc, idx) => sc.hasExplicitEmptyImage && !bMeas.secondaryCenters[idx]?.hasExplicitEmptyImage);
        if (vanished || (bMeas.secondaryBone >= 0 && oMeas.secondaryBone < 0)) {
          const key = `${ch.anchorId}\0${animName}`;
          worstViolationByKey.set(key, {
            type: ch.type,
            anchorId: ch.anchorId,
            label: ch.label,
            animation: animName,
            time: Math.round(sample.time * 1000) / 1000,
            expectedState: 'attached',
            reason: 'opaque-region-vanished',
            driftWorld: 999,
            baseOpaqueGap: Math.round(bMeas.opaqueGap * 100) / 100,
            outputOpaqueGap: 999,
            detail: `${ch.label} 在 ${animName}@${sample.time.toFixed(3)}s 有效连接区间内丢失了不透明像素或附件挂载`,
          });
          continue;
        }

        // 2. Bone coupling vector drift `||(pB_out - pA_out) - (pB_base - pA_base)||`
        let boneCouplingDrift = 0;
        if (bMeas.primaryBone >= 0 && bMeas.secondaryBone >= 0 && oMeas.primaryBone >= 0 && oMeas.secondaryBone >= 0) {
          const bpA = bPose.bones[bMeas.primaryBone], bpB = bPose.bones[bMeas.secondaryBone];
          const opA = oPose.bones[oMeas.primaryBone], opB = oPose.bones[oMeas.secondaryBone];
          if (bpA && bpB && opA && opB) {
            const bvx = bpB.worldX - bpA.worldX, bvy = bpB.worldY - bpA.worldY;
            const ovx = opB.worldX - opA.worldX, ovy = opB.worldY - opA.worldY;
            boneCouplingDrift = Math.hypot(ovx - bvx, ovy - bvy);
          }
        }

        // 3. Opaque-region contact gap regression & joint coverage regression
        const opaqueGapDrift = Math.max(0, oMeas.opaqueGap - bMeas.opaqueGap);
        const jointCoverageDrift = Math.max(0, oMeas.jointCoverageGap - bMeas.jointCoverageGap);

        // 4. Excess attachment translation beyond anchored size expansion (catches +45 shift even along a long weapon shaft or wide saddle!)
        let excessAttachmentShift = 0;
        const bpPrimary = bMeas.primaryBone >= 0 ? bPose.bones[bMeas.primaryBone] : null;
        const opPrimary = oMeas.primaryBone >= 0 ? oPose.bones[oMeas.primaryBone] : null;
        if (bpPrimary && opPrimary && bMeas.secondaryCenters.length > 0 && bMeas.secondaryCenters.length === oMeas.secondaryCenters.length) {
          for (let si = 0; si < bMeas.secondaryCenters.length; si += 1) {
            const bc = bMeas.secondaryCenters[si];
            const oc = oMeas.secondaryCenters[si];
            const relShift = Math.hypot(
              (oc.center[0] - opPrimary.worldX) - (bc.center[0] - bpPrimary.worldX),
              (oc.center[1] - opPrimary.worldY) - (bc.center[1] - bpPrimary.worldY),
            );
            const allowedGrowthShift = 0.55 * (Math.abs(oc.spanW - bc.spanW) + Math.abs(oc.spanH - bc.spanH));
            excessAttachmentShift = Math.max(excessAttachmentShift, Math.max(0, relShift - allowedGrowthShift));
          }
        }

        const peakDrift = Math.max(boneCouplingDrift, opaqueGapDrift, jointCoverageDrift, excessAttachmentShift);
        if (peakDrift > tolerance) {
          const reason: ContactRegressionViolation['reason'] = boneCouplingDrift >= peakDrift
            ? 'bone-coupling-drift'
            : opaqueGapDrift >= peakDrift
              ? 'contact-gap-regression'
              : 'joint-shift-regression';
          const key = `${ch.anchorId}\0${animName}`;
          const prev = worstViolationByKey.get(key);
          if (!prev || peakDrift > prev.driftWorld) {
            worstViolationByKey.set(key, {
              type: ch.type,
              anchorId: ch.anchorId,
              label: ch.label,
              animation: animName,
              time: Math.round(sample.time * 1000) / 1000,
              expectedState: 'attached',
              reason,
              driftWorld: Math.round(peakDrift * 100) / 100,
              baseOpaqueGap: Math.round(bMeas.opaqueGap * 100) / 100,
              outputOpaqueGap: Math.round(oMeas.opaqueGap * 100) / 100,
              detail: `${ch.label} 在 ${animName}@${sample.time.toFixed(3)}s 出现接触偏移回归 (+${peakDrift.toFixed(1)} 世界单位，基准间隙 ${bMeas.opaqueGap.toFixed(1)} -> 成品 ${oMeas.opaqueGap.toFixed(1)})`,
            });
          }
        }
      }
    }
  }

  const contactViolations = [...worstViolationByKey.values()];
  for (const v of contactViolations) {
    contactCountsByType[v.type].violations += 1;
  }

  const warnings: string[] = [];
  if (!meshPrecision.ok) {
    for (const d of meshPrecision.docMismatchDetails) warnings.push(`mesh-preserving:${d}`);
    if (meshPrecision.maxEvaluatorWorldDiff > 0) {
      warnings.push(`mesh-preserving:单求值器世界顶点偏差 ${meshPrecision.maxEvaluatorWorldDiff.toFixed(4)} > 0`);
    }
    if (meshPrecision.maxPixiWorldDiff !== null && meshPrecision.maxPixiWorldDiff > MAX_PIXI_CROSS_ENGINE_WORLD_TOLERANCE) {
      warnings.push(`mesh-preserving:Pixi跨引擎世界顶点偏差 ${meshPrecision.maxPixiWorldDiff.toFixed(5)} > ${MAX_PIXI_CROSS_ENGINE_WORLD_TOLERANCE}`);
    }
  }
  for (const v of contactViolations) {
    warnings.push(`contact-${v.type}:${v.detail}`);
  }

  // Widened / modified mesh topology guard: flag any newly introduced hull self-intersections or flipped triangles.
  const outDefaultSkin = outputDoc.skins[0];
  const baseDefaultSkin = baseDoc.skins[0];
  const baseMeshesBySlotKey = new Map<string, SkelMesh>();
  if (baseDefaultSkin) {
    for (const bg of baseDefaultSkin.slots) {
      if (intentionallyHiddenBaseSlots.has(bg.slot)) continue;
      for (const be of bg.entries) {
        if (be.attachment.type !== 'mesh') continue;
        const k = refString(baseDoc, be.key) ?? attachmentName(baseDoc, be.key, be.attachment);
        const sName = baseDoc.slots[bg.slot]?.name ?? String(bg.slot);
        if (k) baseMeshesBySlotKey.set(`${sName}\0${k}`, be.attachment);
      }
    }
  }
  let topologyIssues = 0;
  if (outDefaultSkin) {
    for (const og of outDefaultSkin.slots) {
      const sName = outputDoc.slots[og.slot]?.name ?? String(og.slot);
      for (const oe of og.entries) {
        if (oe.attachment.type !== 'mesh') continue;
        const reg = attachmentPath(outputDoc, oe.key, oe.attachment);
        if (reg && hiddenRegions.has(reg)) continue;
        const k = refString(outputDoc, oe.key) ?? attachmentName(outputDoc, oe.key, oe.attachment);
        const baseMesh = k ? baseMeshesBySlotKey.get(`${sName}\0${k}`) : undefined;
        const om = oe.attachment;
        if (
          baseMesh
          && baseMesh.uvs.length === om.uvs.length
          && baseMesh.hullLength === om.hullLength
          && baseMesh.triangles.length === om.triangles.length
        ) {
          continue;
        }
        const outDiag = meshGeometryDiagnostics(om);
        const baseDiag = baseMesh ? meshGeometryDiagnostics(baseMesh) : { hullSelfIntersections: 0, flippedTriangles: 0 };
        if (outDiag.hullSelfIntersections > baseDiag.hullSelfIntersections || outDiag.flippedTriangles > baseDiag.flippedTriangles) {
          topologyIssues += 1;
          warnings.push(`mesh-topology:${reg ?? k ?? sName}（网格外轮廓自相交 ${outDiag.hullSelfIntersections} 处，翻转三角形 ${outDiag.flippedTriangles} 个）`);
        }
      }
    }
  }

  const ok = criticalReasons.length === 0 && meshPrecision.ok && contactViolations.length === 0 && topologyIssues === 0;
  const detachedIntervals = constraints.filter((c) => c.expectedState === 'detached').length;

  return {
    ok,
    critical: false,
    criticalReasons: [],
    hasWarnings: warnings.length > 0,
    warnings,
    checkedAnimations,
    checkedFrames,
    constraints,
    contactCountsByType,
    contactViolations,
    meshPrecision,
    summary: {
      ok,
      critical: false,
      checkedAnimations,
      checkedFrames,
      totalConstraints: constraints.length,
      detachedIntervals,
      contactViolationCount: contactViolations.length,
      meshPreservingCount: meshPrecision.checkedRegions.length,
      maxDocStructuralDiff: meshPrecision.maxDocStructuralDiff,
      maxEvaluatorWorldDiff: meshPrecision.maxEvaluatorWorldDiff,
      pixiCrossChecked: meshPrecision.pixiCrossChecked,
      maxPixiWorldDiff: meshPrecision.maxPixiWorldDiff,
      warnings,
    },
  };
}

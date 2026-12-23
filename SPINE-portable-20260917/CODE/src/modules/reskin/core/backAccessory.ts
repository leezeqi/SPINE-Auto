// Template-external procedural multi-bone ribbon rigging & offline spring-damper physics baking:
// extracts per-side flowing ribbons/banners/capes extending far outside the template's silhouette in
// the approved pose image, reconstructs clean rounded roots behind the waist/hip so limb swings never
// expose jagged holes, appends a 3-bone cloth chain + weighted quad-strip mesh per strand onto the
// pelvis/waist root bone at draw-order index 0..N-1, and bakes ground-clamped damped angular physics
// across every animation in the Spine 3.8 skeleton.
// Pure module: no DOM, no bare package imports.
import type { StaticTemplate } from '../../template-index/staticTemplateContracts.ts';
import {
  internString,
  type SkelAnimation,
  type SkelBone,
  type SkelCurve,
  type SkelDoc,
  type SkelFrame,
  type SkelMesh,
  type SkelSlot,
  type SkelTimeline,
} from '../skel/codec.ts';
import { createSkeletonEvaluator, setupWorldTransforms, toBoneLocal, type BoneWorld } from '../skel/pose.ts';
import { ATLAS_MAX_SIDE } from './atlasWrite.ts';
import { isHead } from './bodyParts.ts';
import { classifyParts } from './classify.ts';
import type { RgbaImage } from './contracts.ts';
import { distanceFrom, type Mask } from './distance.ts';
import { alignPose, headMarks, MIN_MATCH, type Alignment } from './growth.ts';
import { channelDistance, createImage } from './image.ts';
import { FLAT_DISTANCE, FLAT_SHARE, KEY_NEAR } from './keying.ts';
import { poseMaps, shownRegions, slotsOnHead, type PoseFrame } from './poseGeometry.ts';
import { cutHeadOff } from './poseHead.ts';
import { BACKGROUND_DISTANCE, bleedEdges, decontaminateSoftEdges, despillOutline, removeOutlineSpill } from './recover.ts';
import { resizeRgba } from './resample.ts';
import { attachmentPath } from './weaponSkeleton.ts';

export const BACK_ACCESSORY_REGION = '__reskin_back_accessory';

/** Inclusive pixel bounds in guide image coordinates. */
export type GuideBounds = { minX: number; minY: number; maxX: number; maxY: number };

/** One independent side-split ribbon/banner strand ready for procedural 3-bone rigging. */
export type RibbonStrand = {
  id: 'left' | 'right' | 'center' | string;
  regionName: string;
  image: RgbaImage;
  guideBounds: GuideBounds;
  anchorGuide: [number, number];
  tipGuide: [number, number];
  pixelCount: number;
  side: 'left' | 'right' | 'center';
};

export type BackAccessoryExtraction = {
  /** Composite preview image (or the sole strand's image when only one side was extracted). */
  image: RgbaImage;
  regionName: string;
  guideBounds: GuideBounds;
  pixelCount: number;
  shareOfCharacter: number;
  /** Pelvis/waist/hip root bone selected for this template. */
  boneIndex: number;
  /** Guide-space mask of outside-of-template pixels claimed by kept strands (excludes inward root reconstruction). */
  outsideMask: Mask;
  /** Independent per-side ribbon strands (never welding left and right into one rigid plank). */
  strands: RibbonStrand[];
  /** Character lowest foot/ground Y in guide coordinates, used for animation ground clamping. */
  groundY: number;
};

/** Input needed to attach extracted animated back-accessory strands onto a Spine skeleton document. */
export type BackAccessoryAttachment = {
  image: RgbaImage;
  regionName: string;
  guideBounds: GuideBounds;
  frame: Pick<PoseFrame, 'bones' | 'worldToImage'> & { animation?: string };
  scale?: number;
  /** Optional explicit pelvis/waist bone index (e.g. from `BackAccessoryExtraction.boneIndex`). */
  boneIndex?: number;
  /** Optional template metadata so `pickBackAccessoryBone` filters strictly to `character`-lane slots. */
  template?: StaticTemplate;
  /** Independent per-side strands to rig with separate 3-bone chains and weighted meshes. */
  strands?: readonly RibbonStrand[];
  /** Character lowest foot/ground Y in guide coordinates for ground-clamped physics baking. */
  groundY?: number;
};

/** Specification of one appended 3-bone ribbon chain passed to `bakeRibbonPhysics`. */
export type BakedRibbonChainSpec = {
  pelvisBone: number;
  bones: [number, number, number];
  lengths: [number, number, number];
  side: 'left' | 'right' | 'center';
  /** Weighted strip mesh vertices for exact vertex-level ground clamping. */
  meshVertices: Array<Array<[number, number, number, number]>>;
  /** Lowest Spine Y-up coordinate of this strand's opaque geometry in the idle reference frame. */
  idleLowestSpineY: number;
  /** Optional weighted opaque bottom-contour samples (excluding empty bbox corners) used for accurate ground clamping. */
  groundSamplePoints?: Array<Array<[number, number, number, number]>>;
};

export type BakeRibbonPhysicsOptions = {
  /** Ground elevation in Spine Y-up world coordinates (`worldY >= groundSpineY`). */
  groundSpineY: number;
  /** Name of the idle pose animation whose frame 0 should match the reference silhouette exactly. */
  idleAnimation?: string;
  /** Uniform sampling timestep in seconds (defaults to `1 / 30`). */
  dt?: number;
};

const MAX_ASPECT_ERROR = 0.02;
const FEET_OFF = 0.025;
const MAX_OUTSIDE_SHARE = 1.2;
const MIN_ACCESSORY_SHARE = 0.012;
const DEFAULT_MIN_DISTANCE_SHARE = 0.07;
const KEY_FAR = 96;
const MIN_STRAND_COMPONENT_PX = 120;
const MIN_STRAND_COMPONENT_SHARE = 0.12;
const MIN_ROOT_EXTEND_PX = 18;
const MAX_ROOT_EXTEND_PX = 28;

const DEG = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;
const NORMAL = 0, ONLY_TRANSLATION = 1, NO_ROTATION_OR_REFLECTION = 2, NO_SCALE = 3;

const MOUNT_NAME = /(?:_m\d*$|^(?:ma|mount|horse|lu)\d*$|^(?:ctm_|niao\/|pet_|tx\/|fx\/|effect\/))/iu;
const TORSO_NAME = /(?:^|[_/\d])(?:shenti|shangshen|xiashen|torso|body|chest|xiong|shen|yifu)(?:$|[_/\d])/iu;
const WAIST_NAME = /(?:^|[_/\d])(?:yaodai|yaojia|yaoshi|yaofeng|yao|waist|hip|pelvis|tunbu)(?:$|[_/\d])/iu;
const LEG_NAME = /(?:^|[_/\d])(?:zdatui|ydatui|zuodatui|youdatui|datui|zxiaotui|yxiaotui|zuoxiaotui|youxiaotui|xiaotui|zuotui|youtui|tui|zuojiao|youjiao|zjiao|yjiao|jiao(?!di)|xie|tunbu|thigh|leg|shin|foot|boot)(?:$|[_/\d])/iu;
const HEAD_NAME = /(?:^|[_/\d])(?:tou|lian|head|cemian)(?:$|[_/\d])/iu;
const NON_TORSO_NAME = /(?:^|[_/\d])(?:tou|lian|head|cemian|hair|toufa|shou|sho|bi|dabi|xiaobi|arm|hand|tui|jiao|xie|leg|foot|boot|wuqi|dao|jian|qiang|gong|weapon|texiao|effect|fx|di\d*|jiaodi|pifeng|xiabai|qunbai|piaodai)(?:$|[_/\d])/iu;
const LOOPING_ANIM_NAME = /^(?:idle|run|walk|stun|stand|dizzy|rest)\d*$/iu;

const clamp = (value: number, min: number, max: number): number => (value < min ? min : value > max ? max : value);

function wrapDeg(deg: number): number {
  let r = deg % 360;
  if (r > 180) r -= 360;
  else if (r <= -180) r += 360;
  return r;
}

function wrapRad(rad: number): number {
  let r = rad % (Math.PI * 2);
  if (r > Math.PI) r -= Math.PI * 2;
  else if (r <= -Math.PI) r += Math.PI * 2;
  return r;
}

const maskOf = (width: number, height: number, test: (index: number) => boolean): Mask => {
  const bits = new Uint8Array(width * height);
  for (let index = 0; index < bits.length; index += 1) if (test(index)) bits[index] = 1;
  return { width, height, bits };
};

function boxOf({ width, bits }: Mask): GuideBounds | null {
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
  return [60 * (max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4), delta / max];
}

/** Pose foreground mask and border background (supports both solid chroma-key and transparent-background PNGs). */
function poseSilhouette(pose: RgbaImage): Mask & { background: [number, number, number]; transparentBg: boolean } {
  const { width, height, rgba } = pose;
  const rim: number[] = [];
  for (let x = 0; x < width; x += 2) for (const y of [0, 1, height - 2, height - 1]) if (y >= 0 && y < height) rim.push((y * width + x) * 4);
  for (let y = 0; y < height; y += 2) for (const x of [0, 1, width - 2, width - 1]) if (x >= 0 && x < width) rim.push((y * width + x) * 4);
  let transparentRim = 0;
  for (const at of rim) if (rgba[at + 3] <= 128) transparentRim += 1;
  if (rim.length > 0 && transparentRim * 2 >= rim.length) {
    return {
      ...maskOf(width, height, (index) => rgba[index * 4 + 3] > 128),
      background: [0, 0, 0],
      transparentBg: true,
    };
  }
  const background = [0, 1, 2].map((c) => rim.map((at) => rgba[at + c]).sort((a, b) => a - b)[rim.length >> 1] ?? 0) as [number, number, number];
  const [hue, saturation] = hueSaturation(...background);
  const shaded = (at: number) => {
    if (saturation < 0.4 || Math.max(rgba[at], rgba[at + 1], rgba[at + 2]) < 40) return false;
    const [h, s] = hueSaturation(rgba[at], rgba[at + 1], rgba[at + 2]);
    const gap = Math.abs(h - hue);
    return s >= saturation * 0.6 && Math.min(gap, 360 - gap) <= 15;
  };
  const like = maskOf(width, height, (index) => rgba[index * 4 + 3] <= 128 || channelDistance(rgba, index * 4, background) <= BACKGROUND_DISTANCE || shaded(index * 4));
  const seen = new Uint8Array(width * height), open = new Uint8Array(width * height);
  for (let start = 0; start < seen.length; start += 1) {
    if (!like.bits[start] || seen[start]) continue;
    const piece = [start];
    seen[start] = 1;
    let onRim = false, flat = 0;
    for (let head = 0; head < piece.length; head += 1) {
      const at = piece[head], x = at % width, y = (at - x) / width;
      if (!x || !y || x + 1 === width || y + 1 === height) onRim = true;
      if (channelDistance(rgba, at * 4, background) <= FLAT_DISTANCE) flat += 1;
      for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, y ? at - width : -1, y + 1 < height ? at + width : -1]) {
        if (next >= 0 && like.bits[next] && !seen[next]) { seen[next] = 1; piece.push(next); }
      }
    }
    if (onRim || flat > piece.length * FLAT_SHARE) for (const at of piece) open[at] = 1;
  }
  return { ...maskOf(width, height, (index) => !open[index]), background, transparentBg: false };
}

function uniqueRegionName(template: StaticTemplate, doc: SkelDoc, base = BACK_ACCESSORY_REGION, extraUsed?: ReadonlySet<string>): string {
  const existing = new Set<string>(doc.strings);
  for (const part of template.runtimeSets[0].parts) existing.add(part.regionName);
  for (const slot of doc.slots) if (slot.name) existing.add(slot.name);
  if (extraUsed) for (const used of extraUsed) existing.add(used);
  if (!existing.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base}_${n}`;
    if (!existing.has(candidate)) return candidate;
  }
}

/** Bilinear sample of an RGBA image at floating-point pixel coordinates `(fx, fy)` (0..width, 0..height). */
function sampleBilinear(image: RgbaImage, fx: number, fy: number): [number, number, number, number] {
  const { width, height, rgba } = image;
  const cx = Math.max(0, Math.min(width - 1, fx - 0.5));
  const cy = Math.max(0, Math.min(height - 1, fy - 0.5));
  const x0 = Math.floor(cx), y0 = Math.floor(cy);
  const x1 = Math.min(width - 1, x0 + 1), y1 = Math.min(height - 1, y0 + 1);
  const tx = cx - x0, ty = cy - y0;
  const i00 = (y0 * width + x0) * 4, i10 = (y0 * width + x1) * 4;
  const i01 = (y1 * width + x0) * 4, i11 = (y1 * width + x1) * 4;
  const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
  return [
    Math.round(rgba[i00] * w00 + rgba[i10] * w10 + rgba[i01] * w01 + rgba[i11] * w11),
    Math.round(rgba[i00 + 1] * w00 + rgba[i10 + 1] * w10 + rgba[i01 + 1] * w01 + rgba[i11 + 1] * w11),
    Math.round(rgba[i00 + 2] * w00 + rgba[i10 + 2] * w10 + rgba[i01 + 2] * w01 + rgba[i11 + 2] * w11),
    Math.round(rgba[i00 + 3] * w00 + rgba[i10 + 3] * w10 + rgba[i01 + 3] * w01 + rgba[i11 + 3] * w11),
  ];
}

function worldToGuide(worldToImage: PoseFrame['worldToImage'], wx: number, wy: number): [number, number] {
  const [a, b, c, d, tx, ty] = worldToImage;
  return [a * wx + c * wy + tx, b * wx + d * wy + ty];
}

/** Inverse of `PoseFrame.worldToImage`: guide pixels `(gx, gy)` → Spine world `(wx, wy)`. */
function guideToWorld(worldToImage: PoseFrame['worldToImage'], gx: number, gy: number): [number, number] {
  const [a, b, c, d, tx, ty] = worldToImage;
  const det = a * d - b * c;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-9) throw new Error('RESKIN_BACK_ACCESSORY_DEGENERATE_VIEW');
  const dx = gx - tx, dy = gy - ty;
  return [(d * dx - c * dy) / det, (-b * dx + a * dy) / det];
}

// =============================================================================
// 1. PELVIS / WAIST ROOT ANCHOR SELECTION
// =============================================================================

function boneDepth(doc: SkelDoc, boneIndex: number): number {
  let depth = 0;
  for (let at = boneIndex; at >= 0 && depth <= doc.bones.length; at = doc.bones[at].parent) depth += 1;
  return depth - 1;
}

function hasMountAncestor(doc: SkelDoc, boneIndex: number): boolean {
  for (let at = boneIndex, guard = 0; at >= 0 && guard <= doc.bones.length; at = doc.bones[at].parent, guard += 1) {
    const name = doc.bones[at].name ?? '';
    if (name && MOUNT_NAME.test(name)) return true;
  }
  return false;
}

function isUsableBone(doc: SkelDoc, boneIndex: number, frame?: Pick<PoseFrame, 'bones'>): boolean {
  if (boneIndex < 0 || boneIndex >= doc.bones.length) return false;
  if (!frame) return true;
  const world = frame.bones[boneIndex];
  if (!world) return false;
  const det = world.a * world.d - world.b * world.c;
  return Number.isFinite(det) && Math.abs(det) > 1e-4;
}

/**
 * Picks the character's pelvis/hip/waist root bone in `doc` (the lowest shared body hub above legs
 * and below chest, e.g. `1:yaodai` on `217双刀兵`, never upper-chest, limb, hand, head, weapon, mount,
 * or pet; falls back to waist -> torso -> shallow body -> root bone 0).
 * When `template` is provided, restricts slot scoring strictly to `character`-lane parts (`classifyParts`).
 */
export function pickBackAccessoryBone(doc: SkelDoc, frame?: Pick<PoseFrame, 'bones'>, template?: StaticTemplate): number {
  const boneCount = doc.bones.length;
  if (boneCount <= 1) return 0;

  const lanes = template ? new Map(classifyParts(template).map((part) => [part.regionName, part.lane])) : null;
  const slotLanes = new Map<number, Set<string>>();
  if (lanes) {
    for (const skin of doc.skins) for (const group of skin.slots) for (const entry of group.entries) {
      const attachment = entry.attachment;
      if (attachment.type !== 'region' && attachment.type !== 'mesh' && attachment.type !== 'linkedmesh') continue;
      const region = attachmentPath(doc, entry.key, attachment);
      const lane = region ? lanes.get(region) : undefined;
      if (!lane) continue;
      const set = slotLanes.get(group.slot) ?? new Set<string>();
      set.add(lane);
      slotLanes.set(group.slot, set);
    }
  }

  // Map each bone to the names of character-lane (non-mount/non-effect/non-weapon) slots directly attached to it.
  const slotsByBone = new Map<number, string[]>();
  const nonCharOnlyBones = new Set<number>();
  const hasCharSlotBones = new Set<number>();
  for (let slotIndex = 0; slotIndex < doc.slots.length; slotIndex += 1) {
    const slot = doc.slots[slotIndex];
    const name = slot.name ?? '';
    const knownLanes = slotLanes.get(slotIndex);
    if (lanes && knownLanes) {
      if (!knownLanes.has('character')) { nonCharOnlyBones.add(slot.bone); continue; }
      hasCharSlotBones.add(slot.bone);
    } else if (MOUNT_NAME.test(name) || hasMountAncestor(doc, slot.bone)) {
      nonCharOnlyBones.add(slot.bone);
      continue;
    }
    const list = slotsByBone.get(slot.bone) ?? [];
    list.push(name);
    slotsByBone.set(slot.bone, list);
  }
  for (const bone of hasCharSlotBones) nonCharOnlyBones.delete(bone);

  // Build children adjacency list and per-bone anatomical tags (strictly excluding mount/non-character subtrees).
  const children: number[][] = Array.from({ length: boneCount }, () => []);
  for (let i = 1; i < boneCount; i += 1) {
    const p = doc.bones[i].parent;
    if (p >= 0 && p < boneCount) children[p].push(i);
  }

  const isMountBone = new Uint8Array(boneCount);
  const directUpper = new Uint8Array(boneCount);
  const directLeg = new Uint8Array(boneCount);
  const directChar = new Uint8Array(boneCount);

  for (let i = 0; i < boneCount; i += 1) {
    if (hasMountAncestor(doc, i) || nonCharOnlyBones.has(i)) {
      isMountBone[i] = 1;
      continue;
    }
    const boneName = doc.bones[i].name ?? '';
    const slotNames = slotsByBone.get(i) ?? [];
    if (slotNames.length > 0) directChar[i] = 1;

    const hasTorsoSlot = slotNames.some((n) => TORSO_NAME.test(n) && !MOUNT_NAME.test(n));
    const hasHeadSlot = slotNames.some((n) => HEAD_NAME.test(n) && !MOUNT_NAME.test(n));
    const hasLegSlot = slotNames.some((n) => LEG_NAME.test(n) && !MOUNT_NAME.test(n));
    const isTorsoBone = TORSO_NAME.test(boneName) && !MOUNT_NAME.test(boneName);
    const isHeadBone = HEAD_NAME.test(boneName) && !MOUNT_NAME.test(boneName);
    const isLegBone = LEG_NAME.test(boneName) && !MOUNT_NAME.test(boneName) && !WAIST_NAME.test(boneName);

    if (hasTorsoSlot || hasHeadSlot || isTorsoBone || isHeadBone) directUpper[i] = 1;
    if (hasLegSlot || isLegBone) directLeg[i] = 1;
  }

  // Bottom-up subtree flags (Spine stores parents before children; topological order handles any bone order safely).
  const depths = Array.from({ length: boneCount }, (_, i) => boneDepth(doc, i));
  const orderBottomUp = Array.from({ length: boneCount }, (_, i) => i).sort((a, b) => depths[b] - depths[a]);
  const subUpper = new Uint8Array(directUpper);
  const subLeg = new Uint8Array(directLeg);
  const subChar = new Uint8Array(directChar);
  for (const i of orderBottomUp) {
    if (isMountBone[i]) { subUpper[i] = 0; subLeg[i] = 0; subChar[i] = 0; continue; }
    for (const c of children[i]) {
      if (isMountBone[c]) continue;
      if (subUpper[c]) subUpper[i] = 1;
      if (subLeg[c]) subLeg[i] = 1;
      if (subChar[c]) subChar[i] = 1;
    }
  }

  let bestBone = -1;
  let bestScore = -Infinity;

  for (let boneIndex = 1; boneIndex < boneCount; boneIndex += 1) {
    if (!isUsableBone(doc, boneIndex, frame) || isMountBone[boneIndex]) continue;
    const boneName = doc.bones[boneIndex].name ?? '';
    const slotNames = slotsByBone.get(boneIndex) ?? [];
    const depth = depths[boneIndex];

    const isTorsoBone = TORSO_NAME.test(boneName);
    const isWaistBone = WAIST_NAME.test(boneName);
    // Reject limb, head, weapon, cloth-leaf, or effect bones (unless explicitly named waist/torso).
    if (NON_TORSO_NAME.test(boneName) && !isTorsoBone && !isWaistBone) continue;

    // Count distinct character child branches leading to upper-body vs legs.
    let upperBranches = 0;
    let legBranches = 0;
    let charBranches = 0;
    let hasDisjointUpperAndLeg = false;
    let hasMountDirectChild = false;
    const legChildIndices: number[] = [];
    const upperChildIndices: number[] = [];

    for (const c of children[boneIndex]) {
      if (isMountBone[c]) { hasMountDirectChild = true; continue; }
      if (subChar[c] || subUpper[c] || subLeg[c]) charBranches += 1;
      if (subUpper[c]) { upperBranches += 1; upperChildIndices.push(c); }
      if (subLeg[c]) { legBranches += 1; legChildIndices.push(c); }
    }
    for (const u of upperChildIndices) {
      for (const l of legChildIndices) {
        if (u !== l) { hasDisjointUpperAndLeg = true; break; }
      }
      if (hasDisjointUpperAndLeg) break;
    }
    // Also allow the pelvis bone itself to carry a torso slot while splitting leg child branches (e.g. 6018董卓).
    const isPelvisSplitHub = (hasDisjointUpperAndLeg || (directUpper[boneIndex] === 1 && legBranches > 0)) && !HEAD_NAME.test(boneName);

    const hasTorsoSlot = slotNames.some((n) => TORSO_NAME.test(n) && !NON_TORSO_NAME.test(n));
    const hasWaistSlot = slotNames.some((n) => WAIST_NAME.test(n) && !NON_TORSO_NAME.test(n));
    const hasBodySlot = slotNames.some((n) => n.length > 0 && !NON_TORSO_NAME.test(n));

    let score = -Infinity;
    if (isPelvisSplitHub) {
      // Tier 5: True pelvis/hip hub — deepest split between upper torso and lower leg branches!
      // Favor deeper hub (4:bone2 over 1:bone, 6:bone over 1:all), waist naming/slots, and multiple character branches.
      score = 5000
        + depth * 120
        + (isWaistBone || hasWaistSlot ? 60 : 0)
        + (hasMountDirectChild ? -150 : 0)
        + Math.min(charBranches, 12) * 8
        + (upperBranches > 0 && legBranches >= 2 ? 25 : 0)
        - boneIndex * 0.01;
    } else if (isWaistBone || hasWaistSlot) {
      // Tier 4: Explicit waist/hip/pelvis bone (prefer shallower hub with children over leaf straps like yaodai3).
      score = 4000
        + Math.min(charBranches, 10) * 35
        + (slotNames.length > 0 ? 25 : 0)
        - depth * 40
        - boneIndex * 0.01;
    } else if (hasTorsoSlot || isTorsoBone) {
      // Tier 3: Lower torso/body bone (prefer shallower lower torso over upper chest).
      score = 3000
        + (slotNames.length > 0 ? 50 : 0)
        - depth * 25
        - boneIndex * 0.01;
    } else if (hasBodySlot && depth <= 4) {
      // Tier 2: Shallow character body bone.
      score = 2000 + 50 - depth * 15 - boneIndex * 0.01;
    } else if (doc.bones[boneIndex].parent === 0 && !NON_TORSO_NAME.test(boneName) && !hasMountDirectChild && (subChar[boneIndex] || boneCount <= 4)) {
      // Tier 1: Direct child of root with character descendants (or tiny synthetic skeleton).
      score = 1000 - depth * 10 - boneIndex * 0.01;
    }

    if (score > bestScore) {
      bestScore = score;
      bestBone = boneIndex;
    }
  }

  return bestBone >= 0 ? bestBone : 0;
}

// =============================================================================
// 2. PER-SIDE STRAND SPLITTING & INTACT ROUNDED ROOT RECONSTRUCTION
// =============================================================================

type OutsideComponent = {
  id: number;
  pixels: number[];
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  centroidX: number;
  centroidY: number;
  side: 'left' | 'right' | 'center';
};

function computeStrandAnchorAndTip(
  strandPixels: readonly number[],
  width: number,
  height: number,
  bodySolidMask: Mask,
  distToBody: Float32Array | null,
  bodyBox: GuideBounds,
  pelvisGuide: [number, number],
  charHeight: number,
): { anchorGuide: [number, number]; tipGuide: [number, number] } {
  const bodyH = bodyBox.maxY - bodyBox.minY + 1;
  // Find strand base pixels (closest to non-head character body).
  let minD = Infinity;
  if (distToBody) {
    for (const at of strandPixels) {
      const d = distToBody[at];
      if (d < minD) minD = d;
    }
  } else {
    minD = 0;
  }
  const baseCut = minD + Math.max(10, Math.round(charHeight * 0.02));
  let baseSx = 0, baseSy = 0, baseCount = 0;
  for (const at of strandPixels) {
    if (!distToBody || distToBody[at] <= baseCut) {
      baseSx += at % width;
      baseSy += (at - (at % width)) / width;
      baseCount += 1;
    }
  }
  if (baseCount === 0) {
    for (const at of strandPixels) {
      baseSx += at % width;
      baseSy += (at - (at % width)) / width;
      baseCount += 1;
    }
  }
  const baseCx = baseSx / baseCount;
  const baseCy = clamp(baseSy / baseCount, bodyBox.minY + bodyH * 0.08, bodyBox.maxY - bodyH * 0.1);

  // Restrict anchor search to the character's core waist/torso/hip zone around pelvisGuide
  // (preventing outstretched idle forearms/hands/legs from pulling the ribbon hinge far off the waist!).
  const coreHalfW = Math.max(24, Math.round(charHeight * 0.22));
  const coreXLo = Math.max(bodyBox.minX, Math.floor(pelvisGuide[0] - coreHalfW));
  const coreXHi = Math.min(bodyBox.maxX, Math.ceil(pelvisGuide[0] + coreHalfW));
  const yLo = Math.max(bodyBox.minY, Math.floor(pelvisGuide[1] - charHeight * 0.16));
  const yHi = Math.min(bodyBox.maxY, Math.ceil(pelvisGuide[1] + charHeight * 0.18));
  let bestBx = pelvisGuide[0], bestBy = clamp(baseCy, bodyBox.minY, bodyBox.maxY), bestDistSq = Infinity;
  const scanBody = (startX: number, endX: number, startY: number, endY: number) => {
    for (let y = startY; y <= endY; y += 1) {
      const row = y * width;
      for (let x = startX; x <= endX; x += 1) {
        if (!bodySolidMask.bits[row + x]) continue;
        const dx = x - baseCx, dy = y - baseCy;
        const d2 = dx * dx + dy * dy;
        if (d2 < bestDistSq) { bestDistSq = d2; bestBx = x; bestBy = y; }
      }
    }
  };
  scanBody(coreXLo, coreXHi, yLo, yHi);
  if (!Number.isFinite(bestDistSq)) scanBody(bodyBox.minX, bodyBox.maxX, yLo, yHi);
  if (!Number.isFinite(bestDistSq)) scanBody(bodyBox.minX, bodyBox.maxX, bodyBox.minY, bodyBox.maxY);

  // Pull anchor slightly inward toward the pelvis so the root bone sits cleanly behind the hip/waist.
  const toPelvisX = pelvisGuide[0] - bestBx;
  const toPelvisY = clamp(pelvisGuide[1], bodyBox.minY, bodyBox.maxY) - bestBy;
  const toPelvisLen = Math.hypot(toPelvisX, toPelvisY);
  const pull = toPelvisLen > 1 ? Math.min(20, Math.max(8, toPelvisLen * 0.25)) : 0;
  const ax = clamp(bestBx + (toPelvisLen > 1 ? (toPelvisX / toPelvisLen) * pull : 0), 0, width - 1);
  const ay = clamp(bestBy + (toPelvisLen > 1 ? (toPelvisY / toPelvisLen) * pull : 0), 0, height - 1);

  // Compute tipGuide along the strand's true centerline (anchor -> outer-half centroid, extended to max projection length).
  // Using the outer 50% pixels avoids skewing the bone chain onto a single sharp upper/lower corner on tall multi-ribbon clusters.
  const dists = new Float32Array(strandPixels.length);
  let maxDist = 0;
  for (let i = 0; i < strandPixels.length; i += 1) {
    const at = strandPixels[i], x = at % width, y = (at - x) / width;
    const d = Math.hypot(x - ax, y - ay);
    dists[i] = d;
    if (d > maxDist) maxDist = d;
  }
  const outerCut = maxDist * 0.45;
  let farSx = 0, farSy = 0, farW = 0;
  for (let i = 0; i < strandPixels.length; i += 1) {
    const d = dists[i];
    if (d < outerCut) continue;
    const at = strandPixels[i], x = at % width, y = (at - x) / width;
    const w = (d - outerCut) + 1;
    farSx += x * w;
    farSy += y * w;
    farW += w;
  }
  let dirX = farW > 0 ? farSx / farW - ax : baseCx - ax;
  let dirY = farW > 0 ? farSy / farW - ay : baseCy - ay;
  const dirLen = Math.hypot(dirX, dirY);
  if (dirLen < 1e-3) {
    dirX = baseCx < pelvisGuide[0] ? -1 : 1;
    dirY = 0.1;
  } else {
    dirX /= dirLen;
    dirY /= dirLen;
  }
  // Project all strand pixels onto the centerline axis to get exact full reach.
  let maxProj = 0;
  for (const at of strandPixels) {
    const x = at % width, y = (at - x) / width;
    const proj = (x - ax) * dirX + (y - ay) * dirY;
    if (proj > maxProj) maxProj = proj;
  }
  const reach = Math.max(24, maxProj);
  const tx = clamp(ax + dirX * reach, 0, width - 1);
  const ty = clamp(ay + dirY * reach, 0, height - 1);

  return { anchorGuide: [ax, ay], tipGuide: [tx, ty] };
}

/**
 * Builds one strand's RGBA crop with clean anti-aliased outer edges and a smooth rounded/tapered
 * inward root reconstruction extending `extPx` (18–28px) behind the non-head character body toward
 * `anchorGuide`, leaving ZERO jagged idle-limb bites and ZERO overlap with mounts or head.
 */
function buildStrandImage(input: {
  components: readonly OutsideComponent[];
  width: number;
  height: number;
  rawPose: RgbaImage;
  alignment: Alignment;
  drawn: Mask & { background: [number, number, number]; transparentBg: boolean };
  solid: Mask;
  bodySolidMask: Mask;
  mountMask: Mask;
  excluded: Uint8Array;
  anchorGuide: [number, number];
  extPx: number;
}): { image: RgbaImage; guideBounds: GuideBounds } {
  const { components, width, height, rawPose, alignment, drawn, solid, bodySolidMask, mountMask, excluded, anchorGuide, extPx } = input;
  const total = width * height;
  const strandOutside = new Uint8Array(total);
  for (const comp of components) for (const at of comp.pixels) strandOutside[at] = 1;

  // Determine inward root extension pixels (`rootStep > 0`, strictly forbidden from mount/head/excluded!).
  // Combines:
  // (a) Directed tapered rounded corridor marching 18..28px from each component's body-facing boundary toward anchorGuide;
  // (b) Geodesic body tuck inside bodySolidMask so curved limb/hip seams have zero 1px gaps.
  const rootStep = new Int16Array(total).fill(-1);
  const rootSource = new Int32Array(total).fill(-1);
  const rootQueue: number[] = [];
  const allowedRoot = (at: number) => !strandOutside[at] && !mountMask.bits[at] && !excluded[at];

  // (a) Per-component directed rounded corridor toward anchorGuide (bridges concave forearm/leg bites cleanly).
  for (const comp of components) {
    // Identify boundary pixels of this component facing the body or anchorGuide.
    const seeds: number[] = [];
    const compSet = new Set(comp.pixels);
    let bSx = 0, bSy = 0;
    for (const at of comp.pixels) {
      const x = at % width, y = (at - x) / width;
      let touchesBody = false;
      for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, y ? at - width : -1, y + 1 < height ? at + width : -1]) {
        if (next >= 0 && bodySolidMask.bits[next] && !excluded[next]) { touchesBody = true; break; }
      }
      if (touchesBody) {
        seeds.push(at);
        bSx += x;
        bSy += y;
      }
    }
    // If a component sits just off the silhouette (e.g. separated by an arm/hand), seed from its anchor-facing inner rim!
    if (seeds.length < 6) {
      let minAnchorD = Infinity;
      for (const at of comp.pixels) {
        const d = Math.hypot((at % width) - anchorGuide[0], ((at - (at % width)) / width) - anchorGuide[1]);
        if (d < minAnchorD) minAnchorD = d;
      }
      const rimBand = minAnchorD + 14;
      for (const at of comp.pixels) {
        const x = at % width, y = (at - x) / width;
        const d = Math.hypot(x - anchorGuide[0], y - anchorGuide[1]);
        if (d > rimBand) continue;
        // Must be on the component's boundary
        let isEdge = false;
        for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, y ? at - width : -1, y + 1 < height ? at + width : -1]) {
          if (next < 0 || !compSet.has(next)) { isEdge = true; break; }
        }
        if (isEdge) { seeds.push(at); bSx += x; bSy += y; }
      }
    }
    if (!seeds.length) continue;

    const bCx = bSx / seeds.length, bCy = bSy / seeds.length;
    const rawDx = anchorGuide[0] - bCx, rawDy = anchorGuide[1] - bCy;
    const rawLen = Math.hypot(rawDx, rawDy);
    if (rawLen < 1) continue;
    const dirX = rawDx / rawLen, dirY = rawDy / rawLen;
    const perpX = -dirY, perpY = dirX;

    // Measure perpendicular span and build a smooth rounded elliptical root tab along `dir` inside `bodySolidMask`.
    // Using a 1D perp-binned smooth front profile eliminates jagged concave bites left by idle forearms/legs!
    let minPerp = Infinity, maxPerp = -Infinity;
    for (const at of seeds) {
      const px = (at % width) - bCx, py = ((at - (at % width)) / width) - bCy;
      const proj = px * perpX + py * perpY;
      if (proj < minPerp) minPerp = proj;
      if (proj > maxPerp) maxPerp = proj;
    }
    const midPerp = (minPerp + maxPerp) * 0.5;
    const halfSpan = Math.max(4, (maxPerp - minPerp) * 0.5);
    const binCount = Math.max(1, Math.ceil(maxPerp - minPerp) + 1);
    const binStartAlong = new Float32Array(binCount).fill(Infinity);
    const binSeed = new Int32Array(binCount).fill(-1);

    for (const seed of seeds) {
      const sx = seed % width, sy = (seed - sx) / width;
      const dx = sx - bCx, dy = sy - bCy;
      const along = dx * dirX + dy * dirY;
      const perp = dx * perpX + dy * perpY;
      const bin = clamp(Math.round(perp - minPerp), 0, binCount - 1);
      if (along < binStartAlong[bin]) {
        binStartAlong[bin] = along;
        binSeed[bin] = seed;
      }
    }
    // Fill any tiny empty perp bins by nearest neighbor so the root tab has zero pinholes.
    for (let b = 0; b < binCount; b += 1) {
      if (binSeed[b] >= 0) continue;
      for (let d = 1; d < binCount; d += 1) {
        if (b - d >= 0 && binSeed[b - d] >= 0) { binStartAlong[b] = binStartAlong[b - d]; binSeed[b] = binSeed[b - d]; break; }
        if (b + d < binCount && binSeed[b + d] >= 0) { binStartAlong[b] = binStartAlong[b + d]; binSeed[b] = binSeed[b + d]; break; }
      }
    }
    // Smooth the start-along profile across a small perpendicular window so jagged forearm bites become a smooth arc!
    const smoothStart = new Float32Array(binCount);
    const smoothEnd = new Float32Array(binCount);
    let maxStartAlong = -Infinity;
    for (let b = 0; b < binCount; b += 1) {
      if (Number.isFinite(binStartAlong[b]) && binStartAlong[b] > maxStartAlong) maxStartAlong = binStartAlong[b];
    }
    for (let b = 0; b < binCount; b += 1) {
      let sum = 0, cnt = 0;
      for (let k = Math.max(0, b - 4); k <= Math.min(binCount - 1, b + 4); k += 1) {
        if (Number.isFinite(binStartAlong[k])) { sum += binStartAlong[k]; cnt += 1; }
      }
      const startA = cnt > 0 ? sum / cnt : 0;
      const perpVal = minPerp + b;
      const normPerp = Math.min(1, Math.abs(perpVal - midPerp) / halfSpan);
      // Rounded elliptical end-cap extending extPx past the smoothed inner edge (and flattening concavities).
      const capFactor = Math.sqrt(Math.max(0.14, 1 - normPerp * normPerp * 0.78));
      smoothStart[b] = startA;
      smoothEnd[b] = Math.max(startA, (startA * 0.65 + maxStartAlong * 0.35)) + extPx * capFactor;
    }

    // Bounding box of the smooth root capsule in guide pixel space.
    const capMinX = Math.max(0, Math.floor(comp.minX - extPx - 4));
    const capMaxX = Math.min(width - 1, Math.ceil(comp.maxX + extPx + 4));
    const capMinY = Math.max(0, Math.floor(comp.minY - extPx - 4));
    const capMaxY = Math.min(height - 1, Math.ceil(comp.maxY + extPx + 4));
    for (let y = capMinY; y <= capMaxY; y += 1) {
      const row = y * width;
      for (let x = capMinX; x <= capMaxX; x += 1) {
        const nat = row + x;
        if (!bodySolidMask.bits[nat] || !allowedRoot(nat)) continue;
        const dx = x - bCx, dy = y - bCy;
        const along = dx * dirX + dy * dirY;
        const perp = dx * perpX + dy * perpY;
        // Apply gentle taper pulling outer perpendicular sides slightly inward as depth increases.
        const rawBin = Math.round(perp - minPerp);
        if (rawBin < 0 || rawBin >= binCount) continue;
        const startA = smoothStart[rawBin];
        const endA = smoothEnd[rawBin];
        if (along < startA - 2 || along > endA) continue;
        const spanA = Math.max(1, endA - startA);
        const frac = clamp((along - startA) / spanA, 0, 1);
        // Taper the outer 22% of perpendicular span smoothly at deep end for a rounded tab silhouette.
        const normPerp = Math.abs(perp - midPerp) / halfSpan;
        const allowedNormPerp = 1 - 0.22 * frac * frac;
        if (normPerp > allowedNormPerp) continue;
        const effectiveStep = Math.min(extPx, Math.max(1, Math.round(frac * extPx)));
        if (rootStep[nat] < 0 || effectiveStep < rootStep[nat]) {
          rootStep[nat] = effectiveStep;
          // Shift color sample source 4px deeper into the component interior (along -dir) to avoid black border lineart!
          const seed = binSeed[rawBin];
          const sx = seed % width, sy = (seed - sx) / width;
          let chosenSrc = seed;
          for (let back = 5; back >= 2; back -= 1) {
            const ix = Math.round(sx - dirX * back), iy = Math.round(sy - dirY * back);
            if (ix >= 0 && ix < width && iy >= 0 && iy < height && compSet.has(iy * width + ix)) {
              chosenSrc = iy * width + ix;
              break;
            }
          }
          rootSource[nat] = chosenSrc;
        }
      }
    }
  }

  // (b) Tight geodesic seam-seal BFS (4px inside bodySolidMask) so curved seams never leave a 1px gap.
  const bfsReach = 4;
  const bfsStep = new Int16Array(total).fill(-1);
  const bfsSource = new Int32Array(total).fill(-1);
  for (const comp of components) {
    const compSet = new Set(comp.pixels);
    const dx = anchorGuide[0] - comp.centroidX, dy = anchorGuide[1] - comp.centroidY;
    const len = Math.max(1, Math.hypot(dx, dy));
    const dirX = dx / len, dirY = dy / len;
    for (const at of comp.pixels) {
      const x = at % width, y = (at - x) / width;
      let touchesBody = false;
      for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, y ? at - width : -1, y + 1 < height ? at + width : -1]) {
        if (next >= 0 && bodySolidMask.bits[next] && !excluded[next]) { touchesBody = true; break; }
      }
      if (touchesBody) {
        let interiorSrc = at;
        for (let back = 4; back >= 2; back -= 1) {
          const ix = Math.round(x - dirX * back), iy = Math.round(y - dirY * back);
          if (ix >= 0 && ix < width && iy >= 0 && iy < height && compSet.has(iy * width + ix)) {
            interiorSrc = iy * width + ix;
            break;
          }
        }
        bfsStep[at] = 0;
        bfsSource[at] = interiorSrc;
        rootQueue.push(at);
      }
    }
  }
  for (let head = 0; head < rootQueue.length; head += 1) {
    const at = rootQueue[head], step = bfsStep[at];
    if (step >= bfsReach) continue;
    const x = at % width, y = (at - x) / width;
    for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, y ? at - width : -1, y + 1 < height ? at + width : -1]) {
      if (next < 0 || !bodySolidMask.bits[next] || !allowedRoot(next) || bfsStep[next] >= 0) continue;
      bfsStep[next] = step + 1;
      bfsSource[next] = bfsSource[at];
      rootQueue.push(next);
      if (rootStep[next] < 0) {
        rootStep[next] = step + 1;
        rootSource[next] = bfsSource[next];
      }
    }
  }

  // Build final mask and tight bounding box (+1px outer AA fringe).
  const finalMask = new Uint8Array(total);
  let minX = width, minY = height, maxX = -1, maxY = -1;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const at = y * width + x;
    if (!strandOutside[at] && rootStep[at] <= 0) continue;
    finalMask[at] = strandOutside[at] ? 1 : 2;
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  minX = Math.max(0, minX - 1);
  minY = Math.max(0, minY - 1);
  maxX = Math.min(width - 1, maxX + 1);
  maxY = Math.min(height - 1, maxY + 1);

  const cropW = maxX - minX + 1, cropH = maxY - minY + 1;
  const crop = createImage(cropW, cropH);
  const scaleRawX = rawPose.width / width, scaleRawY = rawPose.height / height;
  const bg = drawn.background;

  // Stage 1: Paint real outside strand pixels + 1px outer AA fringe from high-res pose image.
  for (let cy = 0; cy < cropH; cy += 1) for (let cx = 0; cx < cropW; cx += 1) {
    const gx = minX + cx, gy = minY + cy, at = gy * width + gx;
    const to = (cy * cropW + cx) * 4;
    if (finalMask[at] === 1) {
      const [px, py] = alignment.toPose(gx + 0.5, gy + 0.5);
      const [r, g, b, a] = sampleBilinear(rawPose, px * scaleRawX, py * scaleRawY);
      crop.rgba[to] = r;
      crop.rgba[to + 1] = g;
      crop.rgba[to + 2] = b;
      if (drawn.transparentBg) {
        crop.rgba[to + 3] = a;
      } else {
        let touchesBg = false;
        for (const next of [gx ? at - 1 : -1, gx + 1 < width ? at + 1 : -1, gy ? at - width : -1, gy + 1 < height ? at + width : -1]) {
          if (next < 0 || (!strandOutside[next] && !solid.bits[next])) { touchesBg = true; break; }
        }
        if (!touchesBg) {
          crop.rgba[to + 3] = Math.min(a, 255);
        } else {
          const d = channelDistance(crop.rgba, to, bg);
          const soft = d <= KEY_NEAR ? 0 : d >= KEY_FAR ? 255 : Math.round(((d - KEY_NEAR) / (KEY_FAR - KEY_NEAR)) * 255);
          crop.rgba[to + 3] = Math.min(a, soft);
        }
      }
    } else if (finalMask[at] === 0 && !solid.bits[at] && !excluded[at]) {
      let adj = false;
      for (const next of [gx ? at - 1 : -1, gx + 1 < width ? at + 1 : -1, gy ? at - width : -1, gy + 1 < height ? at + width : -1]) {
        if (next >= 0 && strandOutside[next]) { adj = true; break; }
      }
      if (!adj) continue;
      const [px, py] = alignment.toPose(gx + 0.5, gy + 0.5);
      const [r, g, b, a] = sampleBilinear(rawPose, px * scaleRawX, py * scaleRawY);
      if (drawn.transparentBg) {
        if (a > 0) {
          crop.rgba[to] = r; crop.rgba[to + 1] = g; crop.rgba[to + 2] = b; crop.rgba[to + 3] = a;
        }
      } else {
        const temp = new Uint8Array([r, g, b, a]);
        const d = channelDistance(temp, 0, bg);
        if (a > 0 && d > KEY_NEAR) {
          const alpha = d >= KEY_FAR ? 180 : Math.round(((d - KEY_NEAR) / (KEY_FAR - KEY_NEAR)) * 180);
          if (alpha > 0) {
            crop.rgba[to] = r; crop.rgba[to + 1] = g; crop.rgba[to + 2] = b; crop.rgba[to + 3] = Math.min(a, alpha);
          }
        }
      }
    }
  }

  // Clean background color spill BEFORE extrapolating colors into the reconstructed root.
  if (!drawn.transparentBg) {
    decontaminateSoftEdges(crop, bg);
    removeOutlineSpill(crop, bg);
    despillOutline(crop, bg);
    bleedEdges(crop, bg);
  }

  // Stage 2: Sample cleaned interior cloth color for each root pixel (preferring opaque interior cloth pixels 1..3px inside the strand).
  const rootFilled = new Uint8Array(cropW * cropH);
  for (let cy = 0; cy < cropH; cy += 1) for (let cx = 0; cx < cropW; cx += 1) {
    const gx = minX + cx, gy = minY + cy, at = gy * width + gx;
    if (finalMask[at] !== 2) continue;
    const src = rootSource[at];
    if (src < 0) continue;
    const sx = (src % width) - minX, sy = Math.floor(src / width) - minY;
    if (sx < 0 || sy < 0 || sx >= cropW || sy >= cropH) continue;
    // Average nearby opaque outside pixels (radius 2) around the interior source, preferring cloth fill over near-black ink outlines.
    let rSum = 0, gSum = 0, bSum = 0, wSum = 0;
    let rCloth = 0, gCloth = 0, bCloth = 0, wCloth = 0;
    for (let oy = -2; oy <= 2; oy += 1) {
      const ny = sy + oy;
      if (ny < 0 || ny >= cropH) continue;
      for (let ox = -2; ox <= 2; ox += 1) {
        const nx = sx + ox;
        if (nx < 0 || nx >= cropW) continue;
        const nat = (minY + ny) * width + (minX + nx);
        if (finalMask[nat] !== 1) continue;
        const from = (ny * cropW + nx) * 4;
        if (crop.rgba[from + 3] < 160) continue;
        const r = crop.rgba[from], g = crop.rgba[from + 1], b = crop.rgba[from + 2];
        const w = ox === 0 && oy === 0 ? 2 : 1;
        rSum += r * w; gSum += g * w; bSum += b * w; wSum += w;
        if (r + g + b >= 110) {
          rCloth += r * w; gCloth += g * w; bCloth += b * w; wCloth += w;
        }
      }
    }
    if (wSum === 0) continue;
    const to = (cy * cropW + cx) * 4;
    if (wCloth > 0) {
      crop.rgba[to] = Math.round(rCloth / wCloth);
      crop.rgba[to + 1] = Math.round(gCloth / wCloth);
      crop.rgba[to + 2] = Math.round(bCloth / wCloth);
    } else {
      crop.rgba[to] = Math.round(rSum / wSum);
      crop.rgba[to + 1] = Math.round(gSum / wSum);
      crop.rgba[to + 2] = Math.round(bSum / wSum);
    }
    crop.rgba[to + 3] = 255;
    rootFilled[cy * cropW + cx] = 1;
  }

  // Stage 3: Smooth reconstructed root RGB (2 passes of masked 3x3 average) + subtle depth darkening + deep-tip alpha feather.
  for (let pass = 0; pass < 2; pass += 1) {
    const prev = crop.rgba.slice();
    for (let cy = 0; cy < cropH; cy += 1) for (let cx = 0; cx < cropW; cx += 1) {
      if (!rootFilled[cy * cropW + cx]) continue;
      let rSum = 0, gSum = 0, bSum = 0, count = 0;
      for (let oy = -1; oy <= 1; oy += 1) {
        const ny = cy + oy;
        if (ny < 0 || ny >= cropH) continue;
        for (let ox = -1; ox <= 1; ox += 1) {
          const nx = cx + ox;
          if (nx < 0 || nx >= cropW) continue;
          const nIdx = (ny * cropW + nx) * 4;
          if (prev[nIdx + 3] < 160) continue;
          rSum += prev[nIdx];
          gSum += prev[nIdx + 1];
          bSum += prev[nIdx + 2];
          count += 1;
        }
      }
      if (count > 0) {
        const to = (cy * cropW + cx) * 4;
        crop.rgba[to] = Math.round(rSum / count);
        crop.rgba[to + 1] = Math.round(gSum / count);
        crop.rgba[to + 2] = Math.round(bSum / count);
      }
    }
  }

  const fadeStart = extPx * 0.72;
  for (let cy = 0; cy < cropH; cy += 1) for (let cx = 0; cx < cropW; cx += 1) {
    if (!rootFilled[cy * cropW + cx]) continue;
    const gx = minX + cx, gy = minY + cy, at = gy * width + gx;
    const step = rootStep[at];
    const frac = clamp(step / Math.max(1, extPx), 0, 1);
    const shade = 1 - 0.16 * frac;
    const to = (cy * cropW + cx) * 4;
    crop.rgba[to] = Math.round(crop.rgba[to] * shade);
    crop.rgba[to + 1] = Math.round(crop.rgba[to + 1] * shade);
    crop.rgba[to + 2] = Math.round(crop.rgba[to + 2] * shade);
    if (step <= fadeStart) {
      crop.rgba[to + 3] = 255;
    } else {
      const t = clamp((step - fadeStart) / Math.max(1, extPx - fadeStart), 0, 1);
      // Smooth cosine feather only at the deepest hidden tip (reaches ~96..255).
      crop.rgba[to + 3] = Math.round(255 * (0.35 + 0.65 * Math.cos(t * Math.PI * 0.5)));
    }
  }

  let image = crop;
  if (image.width > ATLAS_MAX_SIDE || image.height > ATLAS_MAX_SIDE) {
    const k = Math.min(ATLAS_MAX_SIDE / image.width, ATLAS_MAX_SIDE / image.height);
    image = resizeRgba(image, Math.max(1, Math.round(image.width * k)), Math.max(1, Math.round(image.height * k)));
  }

  return { image, guideBounds: { minX, minY, maxX, maxY } };
}

/**
 * Extracts template-external back accessories (long ribbons, banners, talismans, capes) that extend far outside
 * the template's idle silhouette in the approved pose image, splits them into independent per-side strands
 * (`left` / `right` / optional `center`), drops tiny confetti scraps, and reconstructs smooth rounded roots
 * behind the waist/hip. Returns null when nothing significant extends far out.
 */
export function extractBackAccessory(input: {
  template: StaticTemplate;
  doc: SkelDoc;
  frame: PoseFrame;
  pose: RgbaImage;
  originals: Map<string, RgbaImage>;
  excludeMask?: Mask;
  minDistancePx?: number;
}): BackAccessoryExtraction | null {
  const { template, doc, frame, pose: rawPose, originals, excludeMask } = input;
  const { width, height } = frame.guide;
  if (Math.abs((rawPose.width / rawPose.height) * (height / width) - 1) > MAX_ASPECT_ERROR) return null;
  const pose = rawPose.width === width && rawPose.height === height ? rawPose : resizeRgba(rawPose, width, height);

  const lanes = new Map(classifyParts(template).map((part) => [part.regionName, part.lane]));
  const allMaps = poseMaps(doc, frame, originals);
  const characterSlots = new Set(allMaps.filter((map) => lanes.get(map.regionName) === 'character').map((map) => map.slot + 1));
  const groundSlots = new Set(allMaps.filter((map) => {
    const lane = lanes.get(map.regionName);
    return lane === 'character' || lane === 'mount';
  }).map((map) => map.slot + 1));
  const solid = maskOf(width, height, (at) => frame.guide.rgba[at * 4 + 3] >= 128);
  const character = maskOf(width, height, (at) => solid.bits[at] === 1 && characterSlots.has(frame.slotAt[at]));
  const charAndMount = maskOf(width, height, (at) => solid.bits[at] === 1 && groundSlots.has(frame.slotAt[at]));
  const charBox = boxOf(character);
  const solidBox = boxOf(solid);
  if (!charBox || !solidBox) return null;
  const groundBox = boxOf(charAndMount) ?? solidBox;
  const groundY = groundBox.maxY;

  const drawn = poseSilhouette(pose);
  const whole = alignPose(character, drawn);
  const onHead = slotsOnHead(doc, shownRegions(doc, frame), (regionName) => isHead(template, regionName));
  const body = maskOf(width, height, (at) => character.bits[at] === 1 && !onHead.has(frame.slotAt[at] - 1));
  const footed = (alignment: Alignment) => {
    const b = boxOf(drawn);
    return b ? Math.abs(alignment.toPose(0, solidBox.maxY)[1] - b.maxY) / (b.maxY - b.minY + 1) : 0;
  };
  const matching = (alignment: Alignment): Alignment => {
    let inside = 0, all = 0;
    for (let at = 0; at < body.bits.length; at += 3) {
      if (!body.bits[at]) continue;
      const [x, y] = alignment.toPose((at % width) + 0.5, Math.floor(at / width) + 0.5).map(Math.floor);
      all += 1;
      if (x >= 0 && y >= 0 && x < width && y < height && drawn.bits[y * width + x]) inside += 1;
    }
    return all ? { ...alignment, matched: inside / all } : alignment;
  };
  let alignment = matching(whole);
  if (footed(whole) > FEET_OFF || alignment.matched < MIN_MATCH) {
    const drawnBox = boxOf(drawn), [mark] = headMarks(template, doc, frame, originals);
    const cut = drawnBox && mark && cutHeadOff(pose, drawn, {
      left: drawnBox.minX,
      right: drawnBox.maxX + 1,
      top: drawnBox.minY,
      bottom: drawnBox.minY + 0.6 * (drawnBox.maxY - drawnBox.minY),
      skull: 0.6 * mark.skull,
    });
    const bodies = cut && alignPose(body, maskOf(width, height, (at) => drawn.bits[at] === 1 && !cut.bits[at]));
    if (bodies && bodies.matched >= MIN_MATCH && (footed(bodies) < footed(whole) / 2 || alignment.matched < MIN_MATCH)) {
      alignment = matching(bodies);
    }
  }
  if (alignment.matched < MIN_MATCH) return null;

  let charArea = 0, solidArea = 0;
  for (let at = 0; at < character.bits.length; at += 1) {
    charArea += character.bits[at];
    solidArea += solid.bits[at];
  }
  if (charArea <= 0) return null;
  const charHeight = charBox.maxY - charBox.minY + 1;

  // Build head/caller exclusion mask in guide pixel space.
  const excluded = new Uint8Array(width * height);
  if (excludeMask && excludeMask.width === width && excludeMask.height === height) {
    for (let at = 0; at < excluded.length; at += 1) if (excludeMask.bits[at]) excluded[at] = 1;
  }
  const [mark] = headMarks(template, doc, frame, originals);
  if (mark) {
    const chin = alignment.toPose(...mark.chin);
    const skull = mark.skull * alignment.scale;
    const headCut = cutHeadOff(pose, drawn, {
      left: chin[0] - 3.5 * skull,
      right: chin[0] + 3.5 * skull,
      top: chin[1] - 5 * skull,
      bottom: chin[1] + 0.8 * skull,
      skull,
    });
    if (headCut) {
      const headInGuide = new Uint8Array(width * height);
      for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
        const [px, py] = alignment.toPose(x + 0.5, y + 0.5).map(Math.floor);
        if (px >= 0 && py >= 0 && px < width && py < height && headCut.bits[py * width + px]) headInGuide[y * width + x] = 1;
      }
      for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
        const at = y * width + x;
        if (headInGuide[at]) { excluded[at] = 1; continue; }
        let near = false;
        for (let oy = -2; oy <= 2 && !near; oy += 1) {
          const ny = y + oy;
          if (ny < 0 || ny >= height) continue;
          for (let ox = -2; ox <= 2; ox += 1) {
            const nx = x + ox;
            if (nx >= 0 && nx < width && headInGuide[ny * width + nx]) { near = true; break; }
          }
        }
        if (near) excluded[at] = 1;
      }
    }
  }

  // Raw outside pixels (for scene-clutter rejection) and non-excluded outside pixels.
  const outside = new Uint8Array(width * height);
  let totalOutside = 0;
  for (let y = 0; y < height; y += 1) for (let x = 0; x < width; x += 1) {
    const at = y * width + x;
    if (solid.bits[at]) continue;
    const [px, py] = alignment.toPose(x + 0.5, y + 0.5).map(Math.floor);
    if (px < 0 || py < 0 || px >= width || py >= height || !drawn.bits[py * width + px]) continue;
    totalOutside += 1;
    if (!excluded[at]) outside[at] = 1;
  }
  if (totalOutside > MAX_OUTSIDE_SHARE * Math.max(charArea, solidArea)) return null;

  const distFromSolid = distanceFrom(solid);
  const headMask = maskOf(width, height, (at) => character.bits[at] === 1 && onHead.has(frame.slotAt[at] - 1));
  const bodySolidMask = maskOf(width, height, (at) => character.bits[at] === 1 && !onHead.has(frame.slotAt[at] - 1));
  const mountMask = maskOf(width, height, (at) => solid.bits[at] === 1 && character.bits[at] === 0);
  const headBox = boxOf(headMask);
  const bodyBox = boxOf(bodySolidMask) ?? charBox;
  const hasHeadAndBody = Boolean(headBox && bodySolidMask.bits.includes(1));
  const distToHead = hasHeadAndBody ? distanceFrom(headMask) : null;
  const distToBody = bodySolidMask.bits.includes(1) ? distanceFrom(bodySolidMask) : null;
  const distToMount = mountMask.bits.includes(1) ? distanceFrom(mountMask) : null;

  const minDistancePx = input.minDistancePx ?? Math.max(12, Math.round(DEFAULT_MIN_DISTANCE_SHARE * charHeight));
  const rimCut = Math.min(Math.max(3, Math.round(0.006 * charHeight)), Math.max(2, Math.floor(minDistancePx * 0.4)));
  const minFarPixels = Math.max(16, Math.round(0.0004 * charArea));
  const minCompPixels = Math.max(48, Math.round(0.0012 * charArea));

  // Split components slightly off the silhouette rim (`dist > rimCut`) so a 2-3px alignment sliver cannot weld ribbons to head/shoulders.
  const core = new Uint8Array(width * height);
  for (let at = 0; at < outside.length; at += 1) if (outside[at] && distFromSolid[at] > rimCut) core[at] = 1;

  const seen = new Uint8Array(width * height);
  const compOwner = new Int32Array(width * height).fill(-1);
  const bridgeQueue: number[] = [];
  const bridgeStep = new Int16Array(width * height).fill(-1);
  let nextCompId = 0;

  for (let start = 0; start < core.length; start += 1) {
    if (!core[start] || seen[start]) continue;
    const comp = [start];
    seen[start] = 1;
    let farCount = 0, maxD = 0, maxY = -1;
    let headCloserBase = 0, bodyCloserBase = 0;
    let headCloserAll = 0, bodyCloserAll = 0;
    let mountCloserBase = 0, bodyNearMountBase = 0;
    const baseBand = rimCut + 8;

    for (let head = 0; head < comp.length; head += 1) {
      const at = comp[head], x = at % width, y = (at - x) / width;
      const d = distFromSolid[at];
      if (d > maxD) maxD = d;
      if (d > minDistancePx) farCount += 1;
      if (y > maxY) maxY = y;
      if (distToHead && distToBody) {
        const nearHead = distToHead[at] <= distToBody[at];
        if (nearHead) headCloserAll += 1; else bodyCloserAll += 1;
        if (d <= baseBand) {
          if (nearHead) headCloserBase += 1; else bodyCloserBase += 1;
        }
      }
      if (distToMount && distToBody && d <= baseBand) {
        if (distToMount[at] < distToBody[at]) mountCloserBase += 1; else bodyNearMountBase += 1;
      }
      for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, y ? at - width : -1, y + 1 < height ? at + width : -1]) {
        if (next >= 0 && core[next] && !seen[next]) { seen[next] = 1; comp.push(next); }
      }
    }

    if (maxD <= minDistancePx || farCount < minFarPixels || comp.length < minCompPixels) continue;
    if (headBox && distToHead && distToBody) {
      const baseTotal = headCloserBase + bodyCloserBase;
      const attachedToHead = baseTotal > 0 ? headCloserBase >= bodyCloserBase : headCloserAll > bodyCloserAll;
      if (attachedToHead && (maxY <= headBox.maxY + 0.08 * charHeight || bodyCloserBase === 0)) continue;
    }
    if (distToMount && distToBody && mountCloserBase > 0 && bodyNearMountBase === 0) continue;

    const id = nextCompId++;
    for (const at of comp) {
      compOwner[at] = id;
      bridgeStep[at] = 0;
      bridgeQueue.push(at);
    }
  }

  if (nextCompId === 0) return null;

  // Multi-source BFS bridging each kept component back across `rimCut` inside `outside` while keeping component IDs separate.
  const maxBridgeSteps = Math.ceil(rimCut) + 2;
  for (let head = 0; head < bridgeQueue.length; head += 1) {
    const at = bridgeQueue[head], step = bridgeStep[at];
    if (step >= maxBridgeSteps) continue;
    const x = at % width, y = (at - x) / width;
    for (const next of [x ? at - 1 : -1, x + 1 < width ? at + 1 : -1, y ? at - width : -1, y + 1 < height ? at + width : -1]) {
      if (next >= 0 && outside[next] && bridgeStep[next] < 0) {
        bridgeStep[next] = step + 1;
        compOwner[next] = compOwner[at];
        bridgeQueue.push(next);
      }
    }
  }

  // Pick pelvis/waist anchor bone and character horizontal midline in guide space.
  const boneIndex = pickBackAccessoryBone(doc, frame, template);
  const pelvisWorld = frame.bones[boneIndex] ?? frame.bones[0];
  const bodyMidX = (bodyBox.minX + bodyBox.maxX) * 0.5;
  const bodyW = Math.max(1, bodyBox.maxX - bodyBox.minX + 1);
  let pelvisGuide: [number, number] = [bodyMidX, bodyBox.minY + (bodyBox.maxY - bodyBox.minY) * 0.5];
  if (pelvisWorld) {
    const [pgx, pgy] = worldToGuide(frame.worldToImage, pelvisWorld.worldX, pelvisWorld.worldY);
    if (Number.isFinite(pgx) && Number.isFinite(pgy)) {
      pelvisGuide = [
        clamp(pgx, bodyBox.minX, bodyBox.maxX),
        clamp(pgy, bodyBox.minY, bodyBox.maxY),
      ];
    }
  }
  const charMidX = pelvisGuide[0] >= bodyBox.minX + bodyW * 0.2 && pelvisGuide[0] <= bodyBox.maxX - bodyW * 0.2
    ? pelvisGuide[0]
    : bodyMidX;

  // Gather bridged pixels per component and assign side ('left' | 'right' | 'center').
  const compPixels: number[][] = Array.from({ length: nextCompId }, () => []);
  for (let at = 0; at < compOwner.length; at += 1) {
    const owner = compOwner[at];
    if (owner >= 0) compPixels[owner].push(at);
  }

  const allComponents: OutsideComponent[] = [];
  for (let id = 0; id < nextCompId; id += 1) {
    const pixels = compPixels[id];
    if (!pixels.length) continue;
    let minX = width, minY = height, maxX = -1, maxY = -1;
    let sx = 0, sy = 0, leftCount = 0, rightCount = 0;
    for (const at of pixels) {
      const x = at % width, y = (at - x) / width;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      sx += x;
      sy += y;
      if (x < charMidX) leftCount += 1; else rightCount += 1;
    }
    const centroidX = sx / pixels.length;
    const centroidY = sy / pixels.length;
    const leftShare = leftCount / pixels.length;
    const rightShare = rightCount / pixels.length;
    let side: 'left' | 'right' | 'center';
    if (rightShare <= 0.15 || maxX <= charMidX + bodyW * 0.06) side = 'left';
    else if (leftShare <= 0.15 || minX >= charMidX - bodyW * 0.06) side = 'right';
    else if (centroidX < charMidX - bodyW * 0.12 && leftShare >= 0.7) side = 'left';
    else if (centroidX > charMidX + bodyW * 0.12 && rightShare >= 0.7) side = 'right';
    else side = 'center';
    allComponents.push({ id, pixels, minX, minY, maxX, maxY, centroidX, centroidY, side });
  }

  // Group by side and drop tiny disconnected confetti scraps (< 12% of largest cluster on that side or < 120 px).
  const bySide = new Map<'left' | 'right' | 'center', OutsideComponent[]>();
  for (const side of ['left', 'right', 'center'] as const) {
    const group = allComponents.filter((c) => c.side === side);
    if (!group.length) continue;
    let maxLen = 0;
    for (const c of group) if (c.pixels.length > maxLen) maxLen = c.pixels.length;
    const minKeep = Math.max(MIN_STRAND_COMPONENT_PX, Math.round(maxLen * MIN_STRAND_COMPONENT_SHARE));
    const filtered = group.filter((c) => c.pixels.length >= minKeep);
    if (filtered.length) bySide.set(side, filtered);
  }
  if (bySide.size === 0) return null;

  // Build surviving outsideMask and validate total accessory area share.
  const outsideKept = new Uint8Array(width * height);
  let pixelCount = 0;
  for (const comps of bySide.values()) {
    for (const c of comps) {
      for (const at of c.pixels) {
        if (!outsideKept[at]) {
          outsideKept[at] = 1;
          pixelCount += 1;
        }
      }
    }
  }
  const shareOfCharacter = pixelCount / charArea;
  if (pixelCount === 0 || shareOfCharacter < MIN_ACCESSORY_SHARE) return null;

  // Reconstruct each independent strand with clean rounded waist/hip roots.
  const extPx = clamp(Math.round(0.032 * charHeight), MIN_ROOT_EXTEND_PX, MAX_ROOT_EXTEND_PX);
  const baseRegionName = uniqueRegionName(template, doc, BACK_ACCESSORY_REGION);
  const multiStrand = bySide.size >= 2;
  const usedNames = new Set<string>();
  const strands: RibbonStrand[] = [];

  for (const side of ['left', 'right', 'center'] as const) {
    const comps = bySide.get(side);
    if (!comps?.length) continue;
    const strandPixels = comps.flatMap((c) => c.pixels);
    const { anchorGuide, tipGuide } = computeStrandAnchorAndTip(
      strandPixels,
      width,
      height,
      bodySolidMask,
      distToBody,
      bodyBox,
      pelvisGuide,
      charHeight,
    );
    const { image, guideBounds } = buildStrandImage({
      components: comps,
      width,
      height,
      rawPose,
      alignment,
      drawn,
      solid,
      bodySolidMask,
      mountMask,
      excluded,
      anchorGuide,
      extPx,
    });
    const suffix = side === 'left' ? '_L' : side === 'right' ? '_R' : '_C';
    const regionName = multiStrand
      ? uniqueRegionName(template, doc, `${baseRegionName}${suffix}`, usedNames)
      : baseRegionName;
    usedNames.add(regionName);
    strands.push({
      id: side,
      regionName,
      image,
      guideBounds,
      anchorGuide,
      tipGuide,
      pixelCount: strandPixels.length,
      side,
    });
  }

  if (!strands.length) return null;

  // Build legacy composite preview image & union guideBounds across all strands (100% backward compatible).
  let unionBounds: GuideBounds;
  let compositeImage: RgbaImage;
  if (strands.length === 1) {
    unionBounds = strands[0].guideBounds;
    compositeImage = strands[0].image;
  } else {
    let minX = width, minY = height, maxX = -1, maxY = -1;
    for (const s of strands) {
      if (s.guideBounds.minX < minX) minX = s.guideBounds.minX;
      if (s.guideBounds.minY < minY) minY = s.guideBounds.minY;
      if (s.guideBounds.maxX > maxX) maxX = s.guideBounds.maxX;
      if (s.guideBounds.maxY > maxY) maxY = s.guideBounds.maxY;
    }
    unionBounds = { minX, minY, maxX, maxY };
    const compW = maxX - minX + 1, compH = maxY - minY + 1;
    const canvas = createImage(compW, compH);
    for (const s of strands) {
      const sw = s.guideBounds.maxX - s.guideBounds.minX + 1;
      const sh = s.guideBounds.maxY - s.guideBounds.minY + 1;
      const srcImg = s.image.width === sw && s.image.height === sh ? s.image : resizeRgba(s.image, sw, sh);
      const ox = s.guideBounds.minX - minX, oy = s.guideBounds.minY - minY;
      for (let y = 0; y < sh; y += 1) {
        for (let x = 0; x < sw; x += 1) {
          const from = (y * sw + x) * 4;
          const sa = srcImg.rgba[from + 3];
          if (!sa) continue;
          const to = ((oy + y) * compW + (ox + x)) * 4;
          const da = canvas.rgba[to + 3];
          if (da === 0 || sa >= da) {
            canvas.rgba[to] = srcImg.rgba[from];
            canvas.rgba[to + 1] = srcImg.rgba[from + 1];
            canvas.rgba[to + 2] = srcImg.rgba[from + 2];
            canvas.rgba[to + 3] = sa;
          }
        }
      }
    }
    compositeImage = canvas;
    if (compositeImage.width > ATLAS_MAX_SIDE || compositeImage.height > ATLAS_MAX_SIDE) {
      const k = Math.min(ATLAS_MAX_SIDE / compositeImage.width, ATLAS_MAX_SIDE / compositeImage.height);
      compositeImage = resizeRgba(compositeImage, Math.max(1, Math.round(compositeImage.width * k)), Math.max(1, Math.round(compositeImage.height * k)));
    }
  }

  return {
    image: compositeImage,
    regionName: baseRegionName,
    guideBounds: unionBounds,
    pixelCount,
    shareOfCharacter,
    boneIndex,
    outsideMask: { width, height, bits: outsideKept },
    strands,
    groundY,
  };
}

// =============================================================================
// 3. PURE-TS SPINE 3.8 ANIMATION EVALUATOR & SPRING-DAMPER PHYSICS BAKER
// =============================================================================

/** Evaluates a Spine 3.8 curve (0 linear, 1 stepped, 2 cubic bezier) matching CurveTimeline.getCurvePercent. */
function evalCurvePercent(curve: SkelCurve | null, percent: number): number {
  const p = clamp(percent, 0, 1);
  if (!curve || curve.type === 0) return p;
  if (curve.type === 1) return 0;
  if (curve.type !== 2 || !curve.bezier) return p;
  const [cx1, cy1, cx2, cy2] = curve.bezier;
  // Exact 10-step Spine forward-difference Bezier table.
  const tmpx = (-cx1 * 2 + cx2) * 0.03;
  const tmpy = (-cy1 * 2 + cy2) * 0.03;
  const dddfx = ((cx1 - cx2) * 3 + 1) * 6e-3;
  const dddfy = ((cy1 - cy2) * 3 + 1) * 6e-3;
  let ddfx = tmpx * 2 + dddfx;
  let ddfy = tmpy * 2 + dddfy;
  let dfx = cx1 * 0.3 + tmpx + dddfx * 0.16666667;
  let dfy = cy1 * 0.3 + tmpy + dddfy * 0.16666667;
  let x = dfx, y = dfy;
  let prevX = 0, prevY = 0;
  for (let step = 0; step < 9; step += 1) {
    if (x >= p) {
      return x > prevX ? prevY + ((y - prevY) * (p - prevX)) / (x - prevX) : y;
    }
    prevX = x;
    prevY = y;
    dfx += ddfx;
    dfy += ddfy;
    ddfx += dddfx;
    ddfy += dddfy;
    x += dfx;
    y += dfy;
  }
  return 1 > prevX ? prevY + ((1 - prevY) * (p - prevX)) / (1 - prevX) : 1;
}

type LocalBonePose = {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  shearX: number;
  shearY: number;
};

/** Evaluates a single Spine 3.8 bone timeline (ROTATE=0, TRANSLATE=1, SCALE=2, SHEAR=3) onto `pose`. */
function applyBoneTimeline(setup: SkelBone, timeline: SkelTimeline, time: number, pose: LocalBonePose): void {
  const frames = timeline.frames;
  if (!frames.length) return;
  const t0 = frames[0].values[0] as number;
  if (time < t0) return;

  const lastIdx = frames.length - 1;
  const tLast = frames[lastIdx].values[0] as number;

  if (timeline.type === 0) {
    // ROTATE (additive degrees, shortest-arc interpolation mod 360).
    let deg: number;
    if (time >= tLast || frames.length === 1) {
      deg = frames[lastIdx].values[1] as number;
    } else {
      let idx = 0;
      while (idx + 1 < lastIdx && (frames[idx + 1].values[0] as number) <= time) idx += 1;
      const ft0 = frames[idx].values[0] as number;
      const ft1 = frames[idx + 1].values[0] as number;
      const pct = ft1 > ft0 ? evalCurvePercent(frames[idx].curve, (time - ft0) / (ft1 - ft0)) : 0;
      const r0 = frames[idx].values[1] as number;
      const r1 = frames[idx + 1].values[1] as number;
      deg = r0 + wrapDeg(r1 - r0) * pct;
    }
    pose.rotation = setup.rotation + wrapDeg(deg);
    return;
  }

  let v1: number, v2: number;
  if (time >= tLast || frames.length === 1) {
    v1 = frames[lastIdx].values[1] as number;
    v2 = frames[lastIdx].values[2] as number;
  } else {
    let idx = 0;
    while (idx + 1 < lastIdx && (frames[idx + 1].values[0] as number) <= time) idx += 1;
    const ft0 = frames[idx].values[0] as number;
    const ft1 = frames[idx + 1].values[0] as number;
    const pct = ft1 > ft0 ? evalCurvePercent(frames[idx].curve, (time - ft0) / (ft1 - ft0)) : 0;
    const a1 = frames[idx].values[1] as number, a2 = frames[idx].values[2] as number;
    const b1 = frames[idx + 1].values[1] as number, b2 = frames[idx + 1].values[2] as number;
    v1 = a1 + (b1 - a1) * pct;
    v2 = a2 + (b2 - a2) * pct;
  }

  if (timeline.type === 1) {
    // TRANSLATE (additive).
    pose.x = setup.x + v1;
    pose.y = setup.y + v2;
  } else if (timeline.type === 2) {
    // SCALE (multiplicative with setup scale).
    pose.scaleX = setup.scaleX * v1;
    pose.scaleY = setup.scaleY * v2;
  } else if (timeline.type === 3) {
    // SHEAR (additive).
    pose.shearX = setup.shearX + v1;
    pose.shearY = setup.shearY + v2;
  }
}

/** Spine Y-up child bone world transform (exact match to `skel/pose.ts` for all 5 transform modes). */
function updateBoneWorld(parent: BoneWorld | null, transformMode: number, pose: LocalBonePose): BoneWorld {
  const { x, y, rotation, scaleX, scaleY, shearX, shearY } = pose;
  const cosDeg = (d: number) => Math.cos(d * DEG);
  const sinDeg = (d: number) => Math.sin(d * DEG);
  if (!parent) {
    const rotationY = rotation + 90 + shearY;
    return {
      a: cosDeg(rotation + shearX) * scaleX,
      b: cosDeg(rotationY) * scaleY,
      c: sinDeg(rotation + shearX) * scaleX,
      d: sinDeg(rotationY) * scaleY,
      worldX: x,
      worldY: y,
    };
  }
  let pa = parent.a, pb = parent.b, pc = parent.c, pd = parent.d;
  const worldX = pa * x + pb * y + parent.worldX;
  const worldY = pc * x + pd * y + parent.worldY;
  let a: number, b: number, c: number, d: number;
  if (transformMode === NORMAL) {
    const rotationY = rotation + 90 + shearY;
    const la = cosDeg(rotation + shearX) * scaleX, lb = cosDeg(rotationY) * scaleY;
    const lc = sinDeg(rotation + shearX) * scaleX, ld = sinDeg(rotationY) * scaleY;
    a = pa * la + pb * lc; b = pa * lb + pb * ld; c = pc * la + pd * lc; d = pc * lb + pd * ld;
  } else if (transformMode === ONLY_TRANSLATION) {
    const rotationY = rotation + 90 + shearY;
    a = cosDeg(rotation + shearX) * scaleX; b = cosDeg(rotationY) * scaleY;
    c = sinDeg(rotation + shearX) * scaleX; d = sinDeg(rotationY) * scaleY;
  } else if (transformMode === NO_ROTATION_OR_REFLECTION) {
    let s = pa * pa + pc * pc, prx: number;
    if (s > 1e-4) { s = Math.abs(pa * pd - pb * pc) / s; pb = pc * s; pd = pa * s; prx = Math.atan2(pc, pa) * RAD_TO_DEG; }
    else { pa = 0; pc = 0; prx = 90 - Math.atan2(pd, pb) * RAD_TO_DEG; }
    const rx = rotation + shearX - prx, ry = rotation + shearY - prx + 90;
    const la = cosDeg(rx) * scaleX, lb = cosDeg(ry) * scaleY, lc = sinDeg(rx) * scaleX, ld = sinDeg(ry) * scaleY;
    a = pa * la - pb * lc; b = pa * lb - pb * ld; c = pc * la + pd * lc; d = pc * lb + pd * ld;
  } else {
    const cos = cosDeg(rotation), sin = sinDeg(rotation);
    let za = pa * cos + pb * sin, zc = pc * cos + pd * sin;
    let s = Math.sqrt(za * za + zc * zc);
    if (s > 1e-5) s = 1 / s;
    za *= s; zc *= s;
    s = Math.sqrt(za * za + zc * zc);
    if (transformMode === NO_SCALE && pa * pd - pb * pc < 0) s = -s;
    const r = Math.PI / 2 + Math.atan2(zc, za);
    const zb = Math.cos(r) * s, zd = Math.sin(r) * s;
    const la = cosDeg(shearX) * scaleX, lb = cosDeg(90 + shearY) * scaleY;
    const lc = sinDeg(shearX) * scaleX, ld = sinDeg(90 + shearY) * scaleY;
    a = za * la + zb * lc; b = za * lb + zb * ld; c = zc * la + zd * lc; d = zc * lb + zd * ld;
  }
  return { a, b, c, d, worldX, worldY };
}

/** Exact animation duration in seconds (max last-frame time across all timeline kinds). */
function animationDuration(animation: SkelAnimation): number {
  let dur = 0;
  for (const s of animation.slots) for (const tl of s.timelines) if (tl.frames.length) dur = Math.max(dur, tl.frames[tl.frames.length - 1].values[0] as number);
  for (const b of animation.bones) for (const tl of b.timelines) if (tl.frames.length) dur = Math.max(dur, tl.frames[tl.frames.length - 1].values[0] as number);
  for (const ik of animation.ik) if (ik.frames.length) dur = Math.max(dur, ik.frames[ik.frames.length - 1].values[0] as number);
  for (const tr of animation.transform) if (tr.frames.length) dur = Math.max(dur, tr.frames[tr.frames.length - 1].values[0] as number);
  for (const p of animation.paths) for (const tl of p.timelines) if (tl.frames.length) dur = Math.max(dur, tl.frames[tl.frames.length - 1].values[0] as number);
  for (const d of animation.deform) for (const s of d.slots) for (const a of s.attachments) if (a.frames.length) dur = Math.max(dur, a.frames[a.frames.length - 1].time);
  for (const o of animation.drawOrder) dur = Math.max(dur, o.time);
  for (const e of animation.events) dur = Math.max(dur, e.time);
  return Number.isFinite(dur) && dur > 0 ? dur : 0;
}

function ancestorChainOf(doc: SkelDoc, boneIndex: number): number[] {
  const chain: number[] = [];
  for (let at = boneIndex, guard = 0; at >= 0 && guard <= doc.bones.length; at = doc.bones[at].parent, guard += 1) {
    chain.push(at);
  }
  chain.reverse();
  return chain;
}

function evaluateBoneWorldAt(
  doc: SkelDoc,
  timelinesByBone: ReadonlyMap<number, readonly SkelTimeline[]>,
  chain: readonly number[],
  time: number,
): BoneWorld {
  let parent: BoneWorld | null = null;
  for (const idx of chain) {
    const setup = doc.bones[idx];
    const pose: LocalBonePose = {
      x: setup.x,
      y: setup.y,
      rotation: setup.rotation,
      scaleX: setup.scaleX,
      scaleY: setup.scaleY,
      shearX: setup.shearX,
      shearY: setup.shearY,
    };
    const timelines = timelinesByBone.get(idx);
    if (timelines) for (const tl of timelines) applyBoneTimeline(setup, tl, time, pose);
    parent = updateBoneWorld(parent, setup.transformMode, pose);
  }
  return parent!;
}

/** Computes world transforms of the 3 ribbon bones given `pelvisWorld` and delta rotations `q = [q0, q1, q2]` (degrees). */
function evalRibbonChainWorld(
  doc: SkelDoc,
  pelvisWorld: BoneWorld,
  bones: readonly [number, number, number],
  q: readonly [number, number, number],
): [BoneWorld, BoneWorld, BoneWorld] {
  const b0 = doc.bones[bones[0]], b1 = doc.bones[bones[1]], b2 = doc.bones[bones[2]];
  const w0 = updateBoneWorld(pelvisWorld, b0.transformMode, {
    x: b0.x, y: b0.y, rotation: b0.rotation + q[0],
    scaleX: b0.scaleX, scaleY: b0.scaleY, shearX: b0.shearX, shearY: b0.shearY,
  });
  const w1 = updateBoneWorld(w0, b1.transformMode, {
    x: b1.x, y: b1.y, rotation: b1.rotation + q[1],
    scaleX: b1.scaleX, scaleY: b1.scaleY, shearX: b1.shearX, shearY: b1.shearY,
  });
  const w2 = updateBoneWorld(w1, b2.transformMode, {
    x: b2.x, y: b2.y, rotation: b2.rotation + q[2],
    scaleX: b2.scaleX, scaleY: b2.scaleY, shearX: b2.shearX, shearY: b2.shearY,
  });
  return [w0, w1, w2];
}

/** Evaluates the lowest Spine Y-up coordinate across the 3 bone tips and actual opaque bottom-contour points. */
function minChainWorldY(
  doc: SkelDoc,
  pelvisWorld: BoneWorld,
  chain: BakedRibbonChainSpec,
  q: readonly [number, number, number],
): number {
  const ws = evalRibbonChainWorld(doc, pelvisWorld, chain.bones, q);
  let minY = Infinity;
  for (let k = 0; k < 3; k += 1) {
    const tipY = ws[k].c * chain.lengths[k] + ws[k].worldY;
    if (tipY < minY) minY = tipY;
  }
  const b0 = chain.bones[0], b1 = chain.bones[1], b2 = chain.bones[2], pb = chain.pelvisBone;
  // Prefer actual opaque bottom-contour samples (never empty transparent bbox corners under the root pivot).
  const samples = chain.groundSamplePoints && chain.groundSamplePoints.length > 0
    ? chain.groundSamplePoints
    : chain.meshVertices.filter((v) => !v.every(([b]) => b === b0 || b === pb));
  for (const vWeights of samples) {
    let wy = 0;
    for (const [bIdx, lx, ly, w] of vWeights) {
      const bw = bIdx === b0 ? ws[0] : bIdx === b1 ? ws[1] : bIdx === b2 ? ws[2] : bIdx === pb ? pelvisWorld : null;
      if (bw) wy += (bw.c * lx + bw.d * ly + bw.worldY) * w;
    }
    if (wy < minY) minY = wy;
  }
  return minY;
}

/**
 * Enforces ground clamping (`worldY >= floorY` in Spine Y-up) by bending all 3 cloth joints together
 * into a smooth coupled arch (preventing single-joint elbow kinks and ±180° backward folds), within
 * sensible cloth limits (`bone0: ±48°` normal / `±80°` steep fall, `bone1/2: ±38°..±52°`), biased
 * toward `prevQ` for temporal continuity without single-frame snaps.
 */
function applyGroundClamp(
  doc: SkelDoc,
  pelvisWorld: BoneWorld,
  chain: BakedRibbonChainSpec,
  q: [number, number, number],
  floorY: number,
  drapeBoost: number,
  prevQ: readonly [number, number, number] | null,
): void {
  const tol = 0.05;
  const startY = minChainWorldY(doc, pelvisWorld, chain, q);
  if (startY >= floorY - tol) return;

  const lim: readonly [number, number, number] = [
    48 + 32 * drapeBoost,
    38 + 14 * drapeBoost,
    34 + 14 * drapeBoost,
  ];
  // Coupled arch weights: distal segments flex slightly more smoothly while root lifts gently with them.
  const archDelta: readonly [number, number, number] = [
    36 + 34 * drapeBoost,
    34 + 18 * drapeBoost,
    30 + 18 * drapeBoost,
  ];

  // Prefer the same bend polarity as previous clamped frame to guarantee temporal continuity.
  const prevBias = prevQ ? (prevQ[0] - q[0]) + (prevQ[1] - q[1]) : 0;
  const dirs: readonly [1 | -1, 1 | -1] = prevBias < -1 ? [-1, 1] : [1, -1];
  const trial: [number, number, number] = [q[0], q[1], q[2]];

  const evalArch = (dir: 1 | -1, s: number): [number, number, number] => [
    clamp(q[0] + dir * s * archDelta[0], -lim[0], lim[0]),
    clamp(q[1] + dir * s * archDelta[1], -lim[1], lim[1]),
    clamp(q[2] + dir * s * archDelta[2], -lim[2], lim[2]),
  ];

  // Pass 1: Coupled 3-joint smooth arch search (s in 0..1.4 in 0.05 increments, refined via bisection).
  let solved: [number, number, number] | null = null;
  let bestY = startY;
  let bestQ: [number, number, number] = [q[0], q[1], q[2]];

  for (let step = 1; step <= 44; step += 1) {
    const s = step * 0.05;
    for (const dir of dirs) {
      const cand = evalArch(dir, s);
      const y = minChainWorldY(doc, pelvisWorld, chain, cand);
      if (y > bestY + 1e-4) { bestY = y; bestQ = cand; }
      if (y >= floorY - tol) {
        let lo = (step - 1) * 0.05;
        let hi = s;
        for (let bi = 0; bi < 6; bi += 1) {
          const mid = (lo + hi) * 0.5;
          if (minChainWorldY(doc, pelvisWorld, chain, evalArch(dir, mid)) >= floorY - tol) hi = mid;
          else lo = mid;
        }
        solved = evalArch(dir, hi);
        break;
      }
    }
    if (solved) break;
  }

  if (solved) {
    q[0] = solved[0]; q[1] = solved[1]; q[2] = solved[2];
    return;
  }

  // Only adopt partial lift when it achieves meaningful clearance (never slam joints 40° for a 0.2u gain!).
  if (bestY > startY + 1.5) {
    q[0] = bestQ[0]; q[1] = bestQ[1]; q[2] = bestQ[2];
  }

  // Pass 2: Gentle distal tip polish on bone2 alone if the tip itself still grazes the floor.
  const tipY = minChainWorldY(doc, pelvisWorld, chain, q);
  if (tipY < floorY - tol) {
    const base2 = q[2];
    let best2 = base2, best2Y = tipY;
    for (let step = 3; step <= 45; step += 3) {
      for (const dir of dirs) {
        trial[0] = q[0]; trial[1] = q[1];
        trial[2] = clamp(base2 + dir * step, -lim[2], lim[2]);
        const y = minChainWorldY(doc, pelvisWorld, chain, trial);
        if (y > best2Y + 1e-4) { best2Y = y; best2 = trial[2]; }
        if (y >= floorY - tol) { q[2] = trial[2]; return; }
      }
    }
    if (best2Y > tipY + 1.0) q[2] = best2;
  }
}

/** Applies per-frame angular slew-rate limit and zero-phase temporal smoothing to eliminate single-frame snaps. */
function smoothBakedTrack(
  arr: Float64Array,
  maxStepDeg: number,
  isLooping: boolean,
  flipped: Uint8Array,
): void {
  const n = arr.length;
  if (n <= 2) return;

  // Symmetric forward + backward slew-rate cap so transitions ramp smoothly without abrupt single-frame jumps.
  for (let i = 1; i < n; i += 1) {
    const diff = arr[i] - arr[i - 1];
    if (diff > maxStepDeg) arr[i] = arr[i - 1] + maxStepDeg;
    else if (diff < -maxStepDeg) arr[i] = arr[i - 1] - maxStepDeg;
  }
  for (let i = n - 2; i >= 0; i -= 1) {
    if (flipped[i + 1]) continue;
    const diff = arr[i] - arr[i + 1];
    if (diff > maxStepDeg) arr[i] = arr[i + 1] + maxStepDeg;
    else if (diff < -maxStepDeg) arr[i] = arr[i + 1] - maxStepDeg;
  }

  // Two light zero-phase 3-tap smoothing passes (0.22 / 0.56 / 0.22) preserving endpoints and flip boundaries.
  for (let pass = 0; pass < 2; pass += 1) {
    const copy = arr.slice();
    if (isLooping) {
      for (let i = 0; i < n - 1; i += 1) {
        const prevIdx = i === 0 ? n - 2 : i - 1;
        const nextIdx = i === n - 2 ? 0 : i + 1;
        if (flipped[i] || flipped[nextIdx]) continue;
        arr[i] = 0.22 * copy[prevIdx] + 0.56 * copy[i] + 0.22 * copy[nextIdx];
      }
      arr[n - 1] = arr[0];
    } else {
      for (let i = 1; i < n - 1; i += 1) {
        if (flipped[i] || flipped[i + 1]) continue;
        arr[i] = 0.22 * copy[i - 1] + 0.56 * copy[i] + 0.22 * copy[i + 1];
      }
    }
  }
}

/** Ramer-Douglas-Peucker simplification of `(time, degrees)` keyframes within `toleranceDeg`. */
function simplifyRotateFrames(times: readonly number[], values: ArrayLike<number>, toleranceDeg: number): SkelFrame[] {
  const n = times.length;
  if (n === 0) return [];
  if (n === 1) return [{ values: [times[0], values[0]], curve: null }];

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;

  const stack: Array<[number, number]> = [[0, n - 1]];
  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;
    const t0 = times[start], t1 = times[end];
    const v0 = values[start], v1 = values[end];
    const span = t1 - t0;
    let maxErr = -1, split = -1;
    for (let i = start + 1; i < end; i += 1) {
      const frac = span > 1e-6 ? (times[i] - t0) / span : 0;
      const interp = v0 + wrapDeg(v1 - v0) * frac;
      const err = Math.abs(wrapDeg(values[i] - interp));
      if (err > maxErr) { maxErr = err; split = i; }
    }
    if (maxErr > toleranceDeg && split > start) {
      keep[split] = 1;
      stack.push([start, split], [split, end]);
    }
  }

  const out: Array<{ time: number; deg: number }> = [];
  for (let i = 0; i < n; i += 1) {
    if (!keep[i]) continue;
    const deg = Number.isFinite(values[i]) ? (Math.abs(values[i]) < 1e-4 ? 0 : values[i]) : 0;
    out.push({ time: times[i], deg });
  }
  return out.map((entry, idx) => ({
    values: [entry.time, entry.deg],
    curve: idx < out.length - 1 ? { type: 0, bezier: null } : null,
  }));
}

/**
 * Simulates a 3-link damped angular spring + linear velocity drag + relative gravity + ground clamp
 * for every procedural ribbon chain across EVERY animation in `doc.animations`, baking clean Spine 3.8
 * `ROTATE` (`type = 0`) timelines directly onto the appended ribbon bones.
 */
export function bakeRibbonPhysics(
  doc: SkelDoc,
  chains: readonly BakedRibbonChainSpec[],
  options: BakeRibbonPhysicsOptions,
): void {
  if (!chains.length || !doc.animations.length) return;
  const dt = options.dt ?? 1 / 30;
  const substeps = 2;
  const idleName = options.idleAnimation ?? 'idle';

  // Cascaded per-segment spring-damper constants (root stiffer, tip looser & whippy).
  const stiffness = [52, 36, 24] as const;
  const damping = [8.4, 6.4, 5.0] as const;
  const dragGain = [34, 48, 64] as const;
  const inertiaGain = [2.2, 3.2, 4.2] as const;
  const rotLagGain = [20, 32, 44] as const;
  const cascadeGain = [0, 0.44, 0.54] as const;
  const maxDynamicDeg = [35, 30, 30] as const;
  const idleWaveAmp = [1.8, 3.0, 4.2] as const;
  const moveWaveAmp = [6.0, 10.0, 13.5] as const;
  const wavePhase = [0, 1.05, 2.1] as const;
  const LOCOMOTION_ANIM_NAME = /^(?:run|walk|charge|dash)\d*$/iu;

  // Precompute reference idle world directions of each chain (with full IK/Transform/Path constraints) so upright idle has zero artificial droop.
  const idleAnim = doc.animations.find((a) => a.name === idleName) ?? doc.animations.find((a) => /^idle/iu.test(a.name ?? ''));
  const evaluator = createSkeletonEvaluator(doc);
  evaluator.setToSetupPose();
  if (idleAnim?.name) evaluator.applyAnimation(idleAnim.name, 0, false);
  const idleBonesWorld = evaluator.updateWorldTransform();

  const chainMeta = chains.map((chain) => {
    const refPelvis = idleBonesWorld[chain.pelvisBone] ?? evaluateBoneWorldAt(doc, new Map(), ancestorChainOf(doc, chain.pelvisBone), 0);
    const refWs = evalRibbonChainWorld(doc, refPelvis, chain.bones, [0, 0, 0]);
    const restDirX: [number, number, number] = [0, 0, 0];
    for (let k = 0; k < 3; k += 1) {
      const len = Math.max(1e-4, Math.hypot(refWs[k].a, refWs[k].c));
      restDirX[k] = refWs[k].a / len;
    }
    const refScale = Math.sqrt(Math.max(1e-6, Math.abs(refPelvis.a * refPelvis.d - refPelvis.b * refPelvis.c)));
    const totalLocalLen = chain.lengths[0] + chain.lengths[1] + chain.lengths[2];
    const worldChainLen = Math.max(10, totalLocalLen * refScale);
    // Use effectiveFloorY directly (no artificial +1.5 boost that triggers false snaps during normal hip bob).
    const effectiveFloorY = Math.min(options.groundSpineY, chain.idleLowestSpineY);
    return { chain, restDirX, worldChainLen, effectiveFloorY };
  });

  for (const animation of doc.animations) {
    const dur = animationDuration(animation);
    const isIdleAnim = animation.name === idleName || /^idle\d*$/iu.test(animation.name ?? '');

    // Uniform sample timestamps from 0..dur at dt = 1/30s.
    const times: number[] = [];
    if (dur <= 1e-4) {
      times.push(0);
    } else {
      const steps = Math.max(2, Math.ceil(dur / dt));
      for (let i = 0; i <= steps; i += 1) times.push(i === steps ? dur : (dur * i) / steps);
    }
    const frameCount = times.length;
    const stepDt = frameCount > 1 ? dur / (frameCount - 1) : dt;

    // Sample full constrained skeleton once per frame so IK/Transform/Path constraints (e.g. mounted riders) propagate accurately.
    const constrainedFrames: BoneWorld[][] = times.map((t) => {
      evaluator.setToSetupPose();
      if (animation.name) evaluator.applyAnimation(animation.name, t, false);
      return evaluator.updateWorldTransform();
    });

    for (const meta of chainMeta) {
      const { chain, restDirX, worldChainLen, effectiveFloorY } = meta;
      const b0Setup = doc.bones[chain.bones[0]];

      // Sample pelvis world transform & anchor kinematics across the animation.
      const pelvisSamples: BoneWorld[] = new Array(frameCount);
      const anchorX = new Float64Array(frameCount);
      const anchorY = new Float64Array(frameCount);
      const pelvisRot = new Float64Array(frameCount);
      const detSigns = new Int8Array(frameCount);

      for (let i = 0; i < frameCount; i += 1) {
        const pw = constrainedFrames[i][chain.pelvisBone];
        pelvisSamples[i] = pw;
        anchorX[i] = pw.a * b0Setup.x + pw.b * b0Setup.y + pw.worldX;
        anchorY[i] = pw.c * b0Setup.x + pw.d * b0Setup.y + pw.worldY;
        pelvisRot[i] = Math.atan2(pw.c, pw.a);
        const det = pw.a * pw.d - pw.b * pw.c;
        detSigns[i] = det < 0 ? -1 : 1;
      }

      // Zero-duration static animation: still apply ground clamp cleanly.
      if (frameCount === 1) {
        const qStatic: [number, number, number] = [0, 0, 0];
        applyGroundClamp(doc, pelvisSamples[0], chain, qStatic, effectiveFloorY, 0, null);
        for (let k = 0; k < 3; k += 1) {
          upsertBoneRotateTimeline(animation, chain.bones[k], [{ values: [0, qStatic[k]], curve: null }]);
        }
        continue;
      }

      // Detect looping animation (by name or matching start/end pelvis pose).
      const startEndPosGap = Math.hypot(anchorX[frameCount - 1] - anchorX[0], anchorY[frameCount - 1] - anchorY[0]);
      const startEndRotGap = Math.abs(wrapRad(pelvisRot[frameCount - 1] - pelvisRot[0])) * RAD_TO_DEG;
      const isLooping = dur > 0.05 && (
        LOOPING_ANIM_NAME.test(animation.name ?? '')
        || (startEndPosGap < worldChainLen * 0.08 && startEndRotGap < 6 && detSigns[0] === detSigns[frameCount - 1])
      );

      // Compute normalized anchor velocities, accelerations, parent angular velocity, and flip flags.
      const vx = new Float64Array(frameCount);
      const vy = new Float64Array(frameCount);
      const ax = new Float64Array(frameCount);
      const ay = new Float64Array(frameCount);
      const omegaP = new Float64Array(frameCount);
      const flipped = new Uint8Array(frameCount);

      for (let i = 0; i < frameCount; i += 1) {
        const prev = i > 0 ? i - 1 : (isLooping ? frameCount - 2 : 0);
        if (i === 0 && !isLooping) continue;
        const dRot = wrapRad(pelvisRot[i] - pelvisRot[prev]);
        const isFlip = detSigns[i] !== detSigns[prev] || Math.abs(dRot) > 1.0;
        flipped[i] = isFlip ? 1 : 0;
        const rawVx = (anchorX[i] - anchorX[prev]) / (stepDt * worldChainLen);
        const rawVy = (anchorY[i] - anchorY[prev]) / (stepDt * worldChainLen);
        const rawSpeed = Math.hypot(rawVx, rawVy);
        if (isFlip || rawSpeed > 14) {
          // Attenuate stepped turn-around teleport so the ribbon whips naturally without exploding.
          const cap = rawSpeed > 1e-5 ? Math.min(rawSpeed, 2.2) / rawSpeed : 0;
          vx[i] = rawVx * cap;
          vy[i] = rawVy * cap;
          omegaP[i] = 0;
        } else {
          const cap = rawSpeed > 6 ? 6 / rawSpeed : 1;
          vx[i] = rawVx * cap;
          vy[i] = rawVy * cap;
          omegaP[i] = clamp(dRot / stepDt, -12, 12);
        }
      }
      for (let i = 0; i < frameCount; i += 1) {
        const prev = i > 0 ? i - 1 : (isLooping ? frameCount - 2 : 0);
        if ((i === 0 && !isLooping) || flipped[i]) continue;
        ax[i] = clamp((vx[i] - vx[prev]) / stepDt, -24, 24);
        ay[i] = clamp((vy[i] - vy[prev]) / stepDt, -24, 24);
      }

      // Measure animation energy to scale gentle ambient wave smoothly (plus in-place run/walk airflow).
      let peakMotion = 0;
      for (let i = 0; i < frameCount; i += 1) {
        peakMotion = Math.max(peakMotion, Math.hypot(vx[i], vy[i]) + Math.abs(omegaP[i]) * 0.4);
      }
      const isLocomotion = LOCOMOTION_ANIM_NAME.test(animation.name ?? '');
      const moveWeight = isLocomotion ? Math.max(0.85, clamp(peakMotion / 1.8, 0, 1)) : clamp(peakMotion / 1.8, 0, 1);
      const waveCycles = Math.max(1, Math.round(dur / 0.7));
      const sideSign = chain.side === 'left' ? -1 : 1;

      const q: [number, number, number] = [0, 0, 0];
      const w: [number, number, number] = [0, 0, 0];
      const rec0 = new Float64Array(frameCount);
      const rec1 = new Float64Array(frameCount);
      const rec2 = new Float64Array(frameCount);

      const stepPhysics = (i: number) => {
        const pw = pelvisSamples[i];
        const detSign = detSigns[i] as 1 | -1;
        if (flipped[i]) {
          // Damp angular velocities smoothly across a Spine mirror/flip cut.
          w[0] *= 0.35; w[1] *= 0.35; w[2] *= 0.35;
        }

        const phaseT = dur > 1e-4 ? (2 * Math.PI * waveCycles * times[i]) / dur : 0;
        const subH = stepDt / substeps;
        const deltaPelvisRad = wrapRad(pelvisRot[i] - pelvisRot[0]);
        const deltaPelvisDeg = deltaPelvisRad * RAD_TO_DEG;
        const tiltAmt = Math.min(1, Math.abs(deltaPelvisRad) / (Math.PI * 0.45));
        // On steep body falls (e.g. `die` rotating >80°), counter-rotate the cloth rest target toward
        // gravity so ribbons drape naturally along/over the fallen character instead of sticking upright!
        const drapeBoost = tiltAmt > 0.45 ? (tiltAmt - 0.45) / 0.55 : 0;
        const counterDrapeBase = -clamp(deltaPelvisDeg, -110, 110) * detSign * drapeBoost;
        const counterDrape = [counterDrapeBase * 0.55, counterDrapeBase * 0.22, counterDrapeBase * 0.16] as const;

        for (let sub = 0; sub < substeps; sub += 1) {
          const ws = evalRibbonChainWorld(doc, pw, chain.bones, q);
          let prevAlpha = 0;

          for (let k = 0; k < 3; k += 1) {
            const wk = ws[k];
            const len = Math.max(1e-4, Math.hypot(wk.a, wk.c));
            const ux = wk.a / len, uy = wk.c / len;

            // External air drag + inertial force in Spine Y-up: opposes anchor velocity & acceleration.
            // During in-place `run`/`walk`, add horizontal running airstream blowing backward (-X).
            const runAirVx = isLocomotion ? 1.15 : 0;
            const fx = -(dragGain[k] * (vx[i] + runAirVx) + inertiaGain[k] * ax[i]);
            const fy = -(dragGain[k] * vy[i] + inertiaGain[k] * ay[i]);
            // 2D torque = u × F = ux * fy - uy * fx (in world CCW; multiplied by detSign for local bone rotation).
            const dragTorque = (ux * fy - uy * fx) * detSign;

            // Relative gravity torque: zero in idle rest orientation, naturally drapes downward when pelvis tilts (e.g. die/lunge).
            const gravDiff = ((-ux) - (-restDirX[k])) * 20;
            const gravAbs = (-ux) * (42 + 60 * drapeBoost) * tiltAmt;
            const gravTorque = (gravDiff + gravAbs) * detSign;

            // Angular inertia lag from parent rotation + cascading whip from parent segment angular acceleration.
            const rotLagTorque = -omegaP[i] * rotLagGain[k] * detSign;
            const cascadeTorque = -prevAlpha * cascadeGain[k];

            // Traveling cloth wave (subtle in idle, energetic trailing ripple during run/attack).
            const amp = idleWaveAmp[k] * (1 - moveWeight) + moveWaveAmp[k] * moveWeight;
            const waveTarget = counterDrape[k] + sideSign * amp * Math.sin(phaseT - wavePhase[k]);
            const effStiffness = stiffness[k] * (1 - 0.3 * drapeBoost);
            const springTorque = effStiffness * (waveTarget - q[k]) - damping[k] * w[k];

            const alpha = springTorque + dragTorque + gravTorque + rotLagTorque + cascadeTorque;
            w[k] = clamp(w[k] + alpha * subH, -600, 600);
            q[k] += w[k] * subH;

            const segLimit = maxDynamicDeg[k] + drapeBoost * (k === 0 ? 55 : 28);
            if (q[k] > segLimit) {
              q[k] = segLimit;
              if (w[k] > 0) w[k] *= -0.15;
            } else if (q[k] < -segLimit) {
              q[k] = -segLimit;
              if (w[k] < 0) w[k] *= -0.15;
            }
            prevAlpha = alpha;
          }
        }
      };

      const drapeBoostOf = (i: number): number => {
        const deltaPelvisRad = wrapRad(pelvisRot[i] - pelvisRot[0]);
        const tiltAmt = Math.min(1, Math.abs(deltaPelvisRad) / (Math.PI * 0.45));
        return tiltAmt > 0.45 ? (tiltAmt - 0.45) / 0.55 : 0;
      };

      // Pre-warm looping animations by 1 full cycle so frame 0 carries steady-state momentum and wraps seamlessly.
      if (isLooping) {
        for (let i = 1; i < frameCount; i += 1) stepPhysics(i);
      }

      // Record cycle frames (with temporally-continuous tip-first ground clamp).
      const clampedFrame: [number, number, number] = [0, 0, 0];
      let prevClamped: [number, number, number] | null = null;
      for (let i = 0; i < frameCount; i += 1) {
        if (i > 0) stepPhysics(i);
        clampedFrame[0] = q[0];
        clampedFrame[1] = q[1];
        clampedFrame[2] = q[2];
        applyGroundClamp(doc, pelvisSamples[i], chain, clampedFrame, effectiveFloorY, drapeBoostOf(i), prevClamped);
        rec0[i] = clampedFrame[0];
        rec1[i] = clampedFrame[1];
        rec2[i] = clampedFrame[2];
        prevClamped = [clampedFrame[0], clampedFrame[1], clampedFrame[2]];
      }

      // For looping animations, smoothly close any tiny residual loop seam so frame[0] === frame[N-1].
      if (isLooping) {
        for (const arr of [rec0, rec1, rec2]) {
          const gap = arr[frameCount - 1] - arr[0];
          if (Math.abs(gap) > 1e-4) {
            for (let i = 1; i < frameCount; i += 1) {
              const frac = i / (frameCount - 1);
              arr[i] -= gap * frac;
            }
            arr[frameCount - 1] = arr[0];
          }
        }
      }

      // Enforce per-frame angular rate limit + zero-phase temporal smoothing so transitions stay silky smooth!
      const maxStepRate = [9, 10, 11] as const;
      smoothBakedTrack(rec0, maxStepRate[0], isLooping, flipped);
      smoothBakedTrack(rec1, maxStepRate[1], isLooping, flipped);
      smoothBakedTrack(rec2, maxStepRate[2], isLooping, flipped);

      // For the reference idle animation, anchor frame 0 (and loop end) at exact 0° so idle frame 0
      // matches the approved pose image pixel-for-pixel while still breathing smoothly across the loop!
      if (isIdleAnim) {
        const off0 = rec0[0], off1 = rec1[0], off2 = rec2[0];
        prevClamped = [0, 0, 0];
        for (let i = 0; i < frameCount; i += 1) {
          rec0[i] -= off0;
          rec1[i] -= off1;
          rec2[i] -= off2;
          clampedFrame[0] = rec0[i];
          clampedFrame[1] = rec1[i];
          clampedFrame[2] = rec2[i];
          applyGroundClamp(doc, pelvisSamples[i], chain, clampedFrame, effectiveFloorY, drapeBoostOf(i), prevClamped);
          rec0[i] = clampedFrame[0];
          rec1[i] = clampedFrame[1];
          rec2[i] = clampedFrame[2];
          prevClamped = [clampedFrame[0], clampedFrame[1], clampedFrame[2]];
        }
        rec0[0] = 0; rec1[0] = 0; rec2[0] = 0;
        if (isLooping) { rec0[frameCount - 1] = 0; rec1[frameCount - 1] = 0; rec2[frameCount - 1] = 0; }
      }

      // Write simplified Spine 3.8 ROTATE timelines for [bone0, bone1, bone2].
      const recorded = [rec0, rec1, rec2] as const;
      for (let k = 0; k < 3; k += 1) {
        const frames = simplifyRotateFrames(times, recorded[k], 0.25);
        upsertBoneRotateTimeline(animation, chain.bones[k], frames);
      }
    }
  }
}

function upsertBoneRotateTimeline(animation: SkelAnimation, boneIndex: number, frames: SkelFrame[]): void {
  const existing = animation.bones.find((entry) => entry.bone === boneIndex);
  const rotateTimeline: SkelTimeline = { type: 0, frames };
  if (existing) {
    existing.timelines = existing.timelines.filter((tl) => tl.type !== 0);
    existing.timelines.unshift(rotateTimeline);
  } else {
    animation.bones.push({ bone: boneIndex, timelines: [rotateTimeline] });
  }
}

// =============================================================================
// 4. PROCEDURAL 3-BONE CLOTH CHAIN + WEIGHTED STRIP MESH ATTACHMENT
// =============================================================================

/** Shifts every slot index reference in `doc` by `+delta` before inserting `delta` new slots at indices `0..delta-1`. */
function shiftAllSlotIndicesUp(doc: SkelDoc, delta: number): void {
  if (delta <= 0) return;
  const oldSlotCount = doc.slots.length;
  for (const pathConstraint of doc.paths) {
    if (pathConstraint.target >= 0 && pathConstraint.target < oldSlotCount) pathConstraint.target += delta;
  }
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      group.slot += delta;
      for (const entry of group.entries) {
        if (entry.attachment.type === 'clipping' && entry.attachment.endSlot >= 0 && entry.attachment.endSlot < oldSlotCount) {
          entry.attachment.endSlot += delta;
        }
      }
    }
  }
  for (const animation of doc.animations) {
    for (const slotTimeline of animation.slots) slotTimeline.slot += delta;
    for (const deform of animation.deform) {
      for (const slot of deform.slots) slot.slot += delta;
    }
    for (const drawOrderFrame of animation.drawOrder) {
      for (const offset of drawOrderFrame.offsets) offset[0] += delta;
    }
  }
}

function uniqueBoneName(existing: Set<string>, base: string): string {
  if (!existing.has(base)) { existing.add(base); return base; }
  for (let n = 2; ; n += 1) {
    const candidate = `${base}_${n}`;
    if (!existing.has(candidate)) { existing.add(candidate); return candidate; }
  }
}

/** Synthesizes a single RibbonStrand when a legacy caller omits `strands` on `BackAccessoryAttachment`. */
function legacyStrandFromAttachment(input: BackAccessoryAttachment, pelvisWorld: BoneWorld): RibbonStrand {
  const { image, regionName, guideBounds, frame } = input;
  const left = guideBounds.minX, right = guideBounds.maxX + 1;
  const top = guideBounds.minY, bottom = guideBounds.maxY + 1;
  const cx = (left + right) * 0.5, cy = (top + bottom) * 0.5;
  const [pgx, pgy] = worldToGuide(frame.worldToImage, pelvisWorld.worldX, pelvisWorld.worldY);
  const side: 'left' | 'right' | 'center' = cx < pgx - 10 ? 'left' : cx > pgx + 10 ? 'right' : 'center';

  let anchorGuide: [number, number];
  let tipGuide: [number, number];
  if (side === 'left') {
    anchorGuide = [right, clamp(pgy, top, bottom)];
    tipGuide = [left, cy];
  } else if (side === 'right') {
    anchorGuide = [left, clamp(pgy, top, bottom)];
    tipGuide = [right, cy];
  } else {
    anchorGuide = [cx, top];
    tipGuide = [cx, bottom];
  }
  if (Math.hypot(tipGuide[0] - anchorGuide[0], tipGuide[1] - anchorGuide[1]) < 4) {
    tipGuide = [anchorGuide[0] + (side === 'left' ? -24 : 24), anchorGuide[1]];
  }
  return {
    id: side,
    regionName,
    image,
    guideBounds,
    anchorGuide,
    tipGuide,
    pixelCount: image.width * image.height,
    side,
  };
}

/** Smooth 1–2 bone skin weights along axial coordinate `t ∈ [0, 1]` across `[bone0, bone1, bone2]`. */
function ribbonBoneWeights(
  t: number,
  _pelvisBone: number,
  bones: readonly [number, number, number],
): Array<[number, number]> {
  const u = clamp(t, 0, 1);
  const raw: Array<[number, number]> = [];
  if (u <= 0.18) {
    raw.push([bones[0], 1]);
  } else if (u <= 0.54) {
    const w1 = (u - 0.18) / 0.36;
    raw.push([bones[0], 1 - w1], [bones[1], w1]);
  } else if (u <= 0.90) {
    const w2 = (u - 0.54) / 0.36;
    raw.push([bones[1], 1 - w2], [bones[2], w2]);
  } else {
    raw.push([bones[2], 1]);
  }
  const filtered = raw.filter(([, w]) => w > 1e-4);
  const sum = filtered.reduce((acc, [, w]) => acc + w, 0) || 1;
  return filtered.map(([b, w]) => [b, w / sum]);
}

/**
 * Builds a 5-ring × 2-side (= 10 vertices, 8 triangles, `hullLength = 10`) weighted quad-strip `SkelMesh`
 * covering 100% of `strand.guideBounds` with UVs strictly inside `[0, 1] × [0, 1]`, weighted smoothly
 * across `[pelvisBone, b0, b1, b2]` in their exact idle-pose local coordinate frames.
 */
function buildRibbonStripMesh(input: {
  strand: RibbonStrand;
  frame: Pick<PoseFrame, 'bones' | 'worldToImage'>;
  pelvisBone: number;
  pelvisWorld: BoneWorld;
  bones: readonly [number, number, number];
  boneWorlds: readonly [BoneWorld, BoneWorld, BoneWorld];
  nonessential: boolean;
  scale: number;
}): SkelMesh {
  const { strand, frame, pelvisBone, pelvisWorld, bones, boneWorlds, nonessential, scale } = input;
  const left = strand.guideBounds.minX;
  const right = strand.guideBounds.maxX + 1;
  const top = strand.guideBounds.minY;
  const bottom = strand.guideBounds.maxY + 1;
  const rectW = Math.max(1, right - left);
  const rectH = Math.max(1, bottom - top);

  const [ax, ay] = strand.anchorGuide;
  const [tx, ty] = strand.tipGuide;
  const vx = tx - ax, vy = ty - ay;
  const vLenSq = Math.max(1, vx * vx + vy * vy);
  const horizontal = Math.abs(vx) >= Math.abs(vy) * 0.7;

  // Build 5 rings along the primary axis, ordered around the closed perimeter hull:
  // indices 0..4 = Side A (root -> tip), indices 5..9 = Side B (tip -> root).
  const ringFracs = [0, 0.25, 0.5, 0.75, 1];
  const sideA: Array<[number, number]> = [];
  const sideB: Array<[number, number]> = [];

  if (horizontal) {
    const leftToRight = vx >= 0;
    for (const f of ringFracs) {
      const u = leftToRight ? f : 1 - f;
      sideA.push([u, 0]); // top edge
      sideB.push([u, 1]); // bottom edge
    }
  } else {
    const topToBottom = vy >= 0;
    for (const f of ringFracs) {
      const v = topToBottom ? f : 1 - f;
      sideA.push([0, v]); // left edge
      sideB.push([1, v]); // right edge
    }
  }

  const hullUvs: Array<[number, number]> = [...sideA, ...sideB.slice().reverse()];
  const uvs: number[] = [];
  const perVertex: Array<Array<[number, number, number, number]>> = [];

  const worldByBone = new Map<number, BoneWorld>([
    [pelvisBone, pelvisWorld],
    [bones[0], boneWorlds[0]],
    [bones[1], boneWorlds[1]],
    [bones[2], boneWorlds[2]],
  ]);

  for (const [u, v] of hullUvs) {
    uvs.push(u, v);
    const gx = left + u * rectW;
    const gy = top + v * rectH;
    const [wx, wy] = guideToWorld(frame.worldToImage, gx, gy);
    // Project vertex onto [anchorGuide -> tipGuide] for smooth chain-aligned bending even on diagonal strands!
    const t = clamp(((gx - ax) * vx + (gy - ay) * vy) / vLenSq, 0, 1);
    const weights = ribbonBoneWeights(t, pelvisBone, bones);
    const list: Array<[number, number, number, number]> = weights.map(([bIdx, weight]) => {
      const [lx, ly] = toBoneLocal(worldByBone.get(bIdx)!, wx, wy);
      return [bIdx, lx, ly, weight];
    });
    perVertex.push(list);
  }

  // 8 triangles across the 4 quad segments: (ai, an, bn) and (ai, bn, bi).
  const triangles: number[] = [];
  for (let k = 0; k < 4; k += 1) {
    const ai = k, an = k + 1;
    const bi = 9 - k, bn = 8 - k;
    triangles.push(ai, an, bn, ai, bn, bi);
  }

  // Hull perimeter edges in Spine 3.8 format (vertexIndex * 2).
  const edges: number[] = [];
  for (let i = 0; i < 10; i += 1) edges.push(i * 2, ((i + 1) % 10) * 2);

  return {
    type: 'mesh',
    name: 0,
    path: 0,
    color: -1,
    uvs,
    triangles,
    vertices: { weighted: true, perVertex },
    hullLength: 10,
    nonessential: nonessential
      ? { edges, width: strand.image.width * scale, height: strand.image.height * scale }
      : null,
  };
}

/**
 * Returns the atlas region entries (`{ name, image }`) needed for `repackAtlas` for a back-accessory
 * attachment (supports both multi-strand `strands` and legacy single-region attachments).
 */
export function backAccessoryRegions(
  attachment: Pick<BackAccessoryAttachment, 'image' | 'regionName' | 'strands'>,
): Array<{ name: string; image: RgbaImage }> {
  if (attachment.strands && attachment.strands.length > 0) {
    return attachment.strands.map((strand) => ({ name: strand.regionName, image: strand.image }));
  }
  return [{ name: attachment.regionName, image: attachment.image }];
}

/** Number of slots prepended at draw-order index `0..N-1` by `attachBackAccessory`. */
export function backAccessorySlotCount(
  attachment: Pick<BackAccessoryAttachment, 'strands'> | null | undefined,
): number {
  if (!attachment) return 0;
  return attachment.strands && attachment.strands.length > 0 ? attachment.strands.length : 1;
}

/**
 * Attaches procedural 3-bone cloth chains + weighted 5×2 quad-strip meshes at draw-order indices
 * `0..strands.length-1` (behind the character), appends all new bones at the END of `doc.bones`
 * (zero existing bone index shifts), shifts every existing slot reference up by `+strands.length`,
 * and bakes ground-clamped spring-damper physics across every animation in `doc.animations`.
 */
export function attachAnimatedRibbons(doc: SkelDoc, input: BackAccessoryAttachment): SkelDoc {
  const next = structuredClone(doc);
  const { frame, scale = 1 } = input;
  const pelvisIndex = input.boneIndex !== undefined && isUsableBone(next, input.boneIndex, frame)
    ? input.boneIndex
    : pickBackAccessoryBone(next, frame, input.template);
  const pelvisWorld = frame.bones[pelvisIndex] ?? frame.bones[0];
  if (!pelvisWorld) throw new Error('RESKIN_BACK_ACCESSORY_MISSING_BONE');

  const strands: RibbonStrand[] = input.strands && input.strands.length > 0
    ? [...input.strands]
    : (() => {
      if (input.image.width <= 0 || input.image.height <= 0) throw new Error('RESKIN_BACK_ACCESSORY_EMPTY_IMAGE');
      if (input.guideBounds.maxX < input.guideBounds.minX || input.guideBounds.maxY < input.guideBounds.minY) {
        throw new Error('RESKIN_BACK_ACCESSORY_INVALID_BOUNDS');
      }
      return [legacyStrandFromAttachment(input, pelvisWorld)];
    })();

  for (const strand of strands) {
    if (strand.image.width <= 0 || strand.image.height <= 0) throw new Error('RESKIN_BACK_ACCESSORY_EMPTY_IMAGE');
    if (strand.guideBounds.maxX < strand.guideBounds.minX || strand.guideBounds.maxY < strand.guideBounds.minY) {
      throw new Error('RESKIN_BACK_ACCESSORY_INVALID_BOUNDS');
    }
  }

  // Detect Y-axis sign between `frame.bones` (e.g. Pixi Y-down) and Spine native Y-up via matrix determinants
  // (invariant under arbitrary root bone rotations!).
  const setupWorld = setupWorldTransforms(next);
  const rootFrame = frame.bones[0];
  const rootSetup = setupWorld[0];
  const detFrame = rootFrame ? rootFrame.a * rootFrame.d - rootFrame.b * rootFrame.c : 0;
  const detSetup = rootSetup ? rootSetup.a * rootSetup.d - rootSetup.b * rootSetup.c : 0;
  const ySign = detFrame * detSetup < 0 ? -1 : 1;

  const existingBoneNames = new Set(next.bones.map((b) => b.name ?? ''));
  const existingSlotNames = new Set(next.slots.map((s) => s.name ?? ''));
  const boneColor = next.nonessential !== null ? -1 : null;

  const newSlots: SkelSlot[] = [];
  const newSkinGroups: Array<{ slot: number; entries: Array<{ key: number; attachment: SkelMesh }> }> = [];
  const bakedSpecs: BakedRibbonChainSpec[] = [];

  for (let sIdx = 0; sIdx < strands.length; sIdx += 1) {
    const strand = strands[sIdx];
    const [ax, ay] = strand.anchorGuide;
    const [tx, ty] = strand.tipGuide;
    const anchorWorld = guideToWorld(frame.worldToImage, ax, ay);
    const tipWorld = guideToWorld(frame.worldToImage, tx, ty);
    const anchorLocal = toBoneLocal(pelvisWorld, anchorWorld[0], anchorWorld[1]);
    const tipLocal = toBoneLocal(pelvisWorld, tipWorld[0], tipWorld[1]);

    const dx = tipLocal[0] - anchorLocal[0];
    const dy = tipLocal[1] - anchorLocal[1];
    const chainLen = Math.max(1e-2, Math.hypot(dx, dy));
    const baseRotDeg = Math.atan2(dy, dx) * RAD_TO_DEG;
    const seg0 = chainLen * 0.36;
    const seg1 = chainLen * 0.36;
    const seg2 = chainLen * 0.28;

    // Append 3 sequential child bones at the END of `next.bones` (ZERO shift of existing bone indices!).
    const tag = strand.side === 'left' ? 'L' : strand.side === 'right' ? 'R' : strand.side === 'center' ? 'C' : String(sIdx);
    const b0Index = next.bones.length;
    const b1Index = b0Index + 1;
    const b2Index = b0Index + 2;

    const b0: SkelBone = {
      name: uniqueBoneName(existingBoneNames, `__reskin_ribbon_${tag}_0`),
      parent: pelvisIndex,
      rotation: baseRotDeg,
      x: anchorLocal[0],
      y: anchorLocal[1],
      scaleX: 1,
      scaleY: 1,
      shearX: 0,
      shearY: 0,
      length: seg0,
      transformMode: NORMAL,
      skinRequired: false,
      color: boneColor,
    };
    const b1: SkelBone = {
      name: uniqueBoneName(existingBoneNames, `__reskin_ribbon_${tag}_1`),
      parent: b0Index,
      rotation: 0,
      x: seg0,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      shearX: 0,
      shearY: 0,
      length: seg1,
      transformMode: NORMAL,
      skinRequired: false,
      color: boneColor,
    };
    const b2: SkelBone = {
      name: uniqueBoneName(existingBoneNames, `__reskin_ribbon_${tag}_2`),
      parent: b1Index,
      rotation: 0,
      x: seg1,
      y: 0,
      scaleX: 1,
      scaleY: 1,
      shearX: 0,
      shearY: 0,
      length: seg2,
      transformMode: NORMAL,
      skinRequired: false,
      color: boneColor,
    };
    next.bones.push(b0, b1, b2);

    // Compute idle-pose world transforms of [b0, b1, b2] from `pelvisWorld` so mesh reproduces the strand pixel-for-pixel in idle!
    const boneWorlds = evalRibbonChainWorld(next, pelvisWorld, [b0Index, b1Index, b2Index], [0, 0, 0]);
    const meshAttachment = buildRibbonStripMesh({
      strand,
      frame,
      pelvisBone: pelvisIndex,
      pelvisWorld,
      bones: [b0Index, b1Index, b2Index],
      boneWorlds,
      nonessential: next.nonessential !== null,
      scale,
    });

    const regionRef = internString(next, strand.regionName);
    let slotName = strand.regionName;
    for (let n = 2; existingSlotNames.has(slotName); n += 1) slotName = `${strand.regionName}_${n}`;
    existingSlotNames.add(slotName);

    newSlots.push({
      name: slotName,
      bone: b0Index,
      color: -1,
      darkColor: -1,
      attachment: regionRef,
      blendMode: 0,
    });
    newSkinGroups.push({
      slot: sIdx,
      entries: [{ key: regionRef, attachment: meshAttachment }],
    });

    // Sample real opaque bottom-contour points along t ∈ [0.18..1.0] (skipping empty transparent bbox corners!)
    // so ground clamping tracks actual cloth pixels rather than empty air under the waist pivot.
    const left = strand.guideBounds.minX, right = strand.guideBounds.maxX + 1;
    const top = strand.guideBounds.minY, bottom = strand.guideBounds.maxY + 1;
    const rectW = Math.max(1, right - left), rectH = Math.max(1, bottom - top);
    const gvX = tx - ax, gvY = ty - ay;
    const gvLenSq = Math.max(1, gvX * gvX + gvY * gvY);
    const binCount = 5;
    const bestBinY = new Float64Array(binCount).fill(-Infinity);
    const bestBinGx = new Float64Array(binCount);
    const bestBinT = new Float64Array(binCount);
    const imgW = strand.image.width, imgH = strand.image.height, imgRgba = strand.image.rgba;
    const strideX = Math.max(1, Math.floor(imgW / 64));
    const strideY = Math.max(1, Math.floor(imgH / 64));
    let opaqueLowestSpineY = Infinity;

    for (let iy = 0; iy < imgH; iy += strideY) {
      const gy = top + ((iy + 0.5) / imgH) * rectH;
      for (let ix = 0; ix < imgW; ix += strideX) {
        if (imgRgba[(iy * imgW + ix) * 4 + 3] < 128) continue;
        const gx = left + ((ix + 0.5) / imgW) * rectW;
        const t = clamp(((gx - ax) * gvX + (gy - ay) * gvY) / gvLenSq, 0, 1);
        if (t < 0.18) continue;
        const bin = Math.min(binCount - 1, Math.floor(((t - 0.18) / 0.82) * binCount));
        if (gy > bestBinY[bin]) {
          bestBinY[bin] = gy;
          bestBinGx[bin] = gx;
          bestBinT[bin] = t;
        }
      }
    }

    const worldByBone = new Map<number, BoneWorld>([
      [pelvisIndex, pelvisWorld],
      [b0Index, boneWorlds[0]],
      [b1Index, boneWorlds[1]],
      [b2Index, boneWorlds[2]],
    ]);
    const groundSamplePoints: Array<Array<[number, number, number, number]>> = [];
    for (let bin = 0; bin < binCount; bin += 1) {
      if (!Number.isFinite(bestBinY[bin])) continue;
      const [wx, wy] = guideToWorld(frame.worldToImage, bestBinGx[bin], bestBinY[bin]);
      const sy = wy * ySign;
      if (sy < opaqueLowestSpineY) opaqueLowestSpineY = sy;
      const weights = ribbonBoneWeights(bestBinT[bin], pelvisIndex, [b0Index, b1Index, b2Index]);
      groundSamplePoints.push(
        weights.map(([bIdx, weight]) => {
          const [lx, ly] = toBoneLocal(worldByBone.get(bIdx)!, wx, wy);
          return [bIdx, lx, ly, weight] as [number, number, number, number];
        }),
      );
    }
    // Also include the 3 idle bone tip Spine Y-up values in idleLowestSpineY.
    for (let k = 0; k < 3; k += 1) {
      const tipWy = (boneWorlds[k].c * [seg0, seg1, seg2][k] + boneWorlds[k].worldY) * ySign;
      if (tipWy < opaqueLowestSpineY) opaqueLowestSpineY = tipWy;
    }
    const idleLowestSpineY = Number.isFinite(opaqueLowestSpineY)
      ? opaqueLowestSpineY
      : guideToWorld(frame.worldToImage, (left + right) * 0.5, bottom)[1] * ySign;

    bakedSpecs.push({
      pelvisBone: pelvisIndex,
      bones: [b0Index, b1Index, b2Index],
      lengths: [seg0, seg1, seg2],
      side: strand.side,
      meshVertices: meshAttachment.vertices.weighted ? meshAttachment.vertices.perVertex : [],
      idleLowestSpineY,
      groundSamplePoints,
    });
  }

  // Shift all existing slot references up by `+strands.length` and insert new slots at `0..strands.length-1`.
  shiftAllSlotIndicesUp(next, strands.length);
  next.slots.unshift(...newSlots);

  if (next.skins[0]?.isDefault) {
    next.skins[0].slots.unshift(...newSkinGroups);
  } else {
    next.skins.unshift({
      isDefault: true,
      name: 0,
      bones: [],
      ik: [],
      transform: [],
      path: [],
      slots: newSkinGroups,
    });
    for (const animation of next.animations) {
      for (const deform of animation.deform) deform.skin += 1;
    }
  }

  // Map ground elevation into Spine Y-up world coordinates and bake physics across all animations!
  const refCenterX = (input.guideBounds.minX + input.guideBounds.maxX + 1) * 0.5;
  let groundSpineY: number;
  if (input.groundY !== undefined && Number.isFinite(input.groundY)) {
    const [, gwy] = guideToWorld(frame.worldToImage, refCenterX, input.groundY);
    groundSpineY = gwy * ySign;
  } else {
    const [, bwy] = guideToWorld(frame.worldToImage, refCenterX, input.guideBounds.maxY + 1);
    groundSpineY = Math.min(0, bwy * ySign);
  }

  bakeRibbonPhysics(next, bakedSpecs, {
    groundSpineY,
    idleAnimation: frame.animation,
  });

  return next;
}

/** Alias for `attachAnimatedRibbons` preserving the existing public API name. */
export function attachBackAccessory(doc: SkelDoc, input: BackAccessoryAttachment): SkelDoc {
  return attachAnimatedRibbons(doc, input);
}

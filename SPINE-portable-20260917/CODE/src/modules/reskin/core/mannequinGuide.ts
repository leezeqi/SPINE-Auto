// Step 2 of the Cross-Structure Closed-Loop Pipeline:
//   1. Exact pure-TS constrained skeleton viewport (`computeRigViewport`) matching WebGL frame capture 1:1;
//   2. Costume-free Anatomical Rig Mannequin Guide (`renderRigMannequinGuide`) on Neutral Studio Gray (`#808080`),
//      eliminating old template beard/robe/ribbon/summon silhouette pollution;
//   3. Cross-Structure Inventory Analyzer (`analyzeCrossStructureInventory`) fusing neural-matted 2K Pose Master
//      silhouette geometry with optional VLM structured audit.
// Pure module: zero DOM dependencies and zero bare npm specifiers.

import type {
  StaticTemplate,
  TemplateCoreBones,
  TemplateRigProfile,
} from '../../template-index/staticTemplateContracts.ts';
import { refString, type SkelDoc } from '../skel/codec.ts';
import {
  evaluateAnimationPose,
  evaluateSetupWorldTransforms,
  resolveLinkedMeshParent,
  type BoneWorld,
} from '../skel/pose.ts';
import {
  createSkeletonEvaluator,
  getPoseAttachmentDeform,
  type EvaluatedPoseSnapshot,
} from '../skel/evaluator.ts';
import { evaluateSampledPose, type AnimationSamplingMode } from '../skel/sampleTime.ts';
import { isHead, isOrnament } from './bodyParts.ts';
import { classifyParts } from './classify.ts';
import type { RgbaImage } from './contracts.ts';
import { largestCircle } from './distance.ts';
import { headGauge } from './headFit.ts';
import { cloneImage, createImage, parseHexColor } from './image.ts';
import { STUDIO_MID_GRAY_HEX } from './neuralMatting.ts';
import { attachmentName, firstDeform, meshWorldPoints, poseMaps, type PoseFrame } from './poseGeometry.ts';
import { buildTemplateRigProfile } from './rigProfiler.ts';
import {
  computeVisibleSlotsViewport,
  viewportFromWorldBounds,
  type CanonicalTrackViewport,
  type FramingMode,
} from './trackViewport.ts';
import { attachmentPath, weaponSlots } from './weaponSkeleton.ts';

export const POSE_MASTER_DEFAULT_SIZE = 1024;
export const POSE_GUIDE_PAPER_HEX = '#eef0f3';

export type LowerGarmentKind = 'one_piece_skirt' | 'robe_hem' | 'split_pants';

export type ScreenBox = {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  width: number;
  height: number;
};

export type RigJointScreenMap = {
  head: [number, number];
  headTop: [number, number];
  neck: [number, number];
  chest: [number, number];
  torso: [number, number];
  pelvis: [number, number];
  lShoulder: [number, number];
  lElbow: [number, number];
  lWrist: [number, number];
  lHandTip: [number, number];
  rShoulder: [number, number];
  rElbow: [number, number];
  rWrist: [number, number];
  rHandTip: [number, number];
  lHip: [number, number];
  lKnee: [number, number];
  lAnkle: [number, number];
  lToe: [number, number];
  rHip: [number, number];
  rKnee: [number, number];
  rAnkle: [number, number];
  rToe: [number, number];
  groundY: number;
  torsoRadiusPx: number;
  limbRadiusPx: number;
  headRadiusPx: number;
};

export type RigViewport = {
  canvasSize: number;
  padding: number;
  scale: number;
  /** Spine native Y-up world -> image Y-down pixels: `ix = a*wx + c*wy + tx`, `iy = b*wx + d*wy + ty` (`a = scale, d = -scale`). */
  worldToImage: [number, number, number, number, number, number];
  bones: readonly BoneWorld[];
  worldBounds: ScreenBox;
  joints: RigJointScreenMap;
  facing: TemplateRigProfile['facing'];
  /** True when the character posture is airborne/levitating (suppresses artificial ground line & horizontal foot-sole clamping). */
  isFloating: boolean;
  /** Frozen canonical track viewport (`SpineWorldSpace` Y-up <-> `ImagePixelSpace` Y-down). */
  trackViewport: CanonicalTrackViewport;
  toImage: (wx: number, wy: number) => [number, number];
  toWorld: (ix: number, iy: number) => [number, number];
};

export interface ComputeRigViewportOptions {
  framing?: FramingMode;
  hiddenSlotIndices?: ReadonlySet<number> | readonly number[];
  visibleSlotIndices?: ReadonlySet<number> | readonly number[];
  trackViewport?: CanonicalTrackViewport;
  originals?: ReadonlyMap<string, RgbaImage | null>;
  animationName?: string;
  referenceTime?: number;
  samplingMode?: AnimationSamplingMode;
  floatingPosture?: boolean;
}

export type CrossStructureRibbonSpec = {
  id: string;
  side: 'left' | 'right';
  poseBounds: ScreenBox;
  anchorPose: [number, number];
  tipPose: [number, number];
  anchorWorld: [number, number];
  tipWorld: [number, number];
};

export type CrossStructureInventory = {
  hasBackHair: boolean;
  backHairPoseBounds?: ScreenBox;
  hasCape: boolean;
  capePoseBounds?: ScreenBox;
  ribbonCount: number;
  ribbons: CrossStructureRibbonSpec[];
  lowerGarmentKind: LowerGarmentKind;
  skirtPoseBounds?: ScreenBox;
  wideSleeves: boolean;
  needsNewWeapon: boolean;
};

export type VlmCrossStructureHint = {
  hasBackHair?: boolean;
  hasCape?: boolean;
  ribbonCount?: number;
  lowerGarment?: LowerGarmentKind;
  wideSleeves?: boolean;
  notes?: string;
};

function boneTipWorld(doc: SkelDoc, bones: readonly BoneWorld[], boneIdx: number | undefined, fallbackLenWorld: number): [number, number] | null {
  if (boneIdx === undefined || !bones[boneIdx]) return null;
  const bw = bones[boneIdx];
  const len = Math.max(fallbackLenWorld, doc.bones[boneIdx]?.length ?? 0);
  return [bw.worldX + bw.a * len, bw.worldY + bw.c * len];
}

function bonePosWorld(bones: readonly BoneWorld[], boneIdx: number | undefined, fallback: [number, number]): [number, number] {
  if (boneIdx !== undefined && bones[boneIdx]) {
    return [bones[boneIdx].worldX, bones[boneIdx].worldY];
  }
  return fallback;
}

const NON_PROTAGONIST_SUBTREE_TOKEN_RE =
  /(?:^|[_/\d-])(?:kl|kulou|skull|moshe|niao\d*|yniao|ma|zuoqi|horse|mount|ctm|pet|summon|texiao|eff|fx)(?:$|[_/\d-])/iu;
const ANATOMICAL_LIMB_FALSE_WEAPON_RE =
  /(?:^|[_/\d-])(?:[zy]|zuo|zou|you|left|right)?(?:xiaobi|xiaoshoubi|shoubi|dabi|shangbi|xiaotui|datui|bihou)\d*$/iu;

function nonLimbWeaponSlots(template: StaticTemplate, doc: SkelDoc): number[] {
  const regions = new Set(
    classifyParts(template)
      .filter((part) => part.lane === 'weapon' && !ANATOMICAL_LIMB_FALSE_WEAPON_RE.test(part.regionName))
      .map((part) => part.regionName),
  );
  const slots = new Set<number>();
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      const slotName = doc.slots[group.slot]?.name ?? '';
      if (ANATOMICAL_LIMB_FALSE_WEAPON_RE.test(slotName)) continue;
      for (const entry of group.entries) {
        const attachment = entry.attachment;
        if (attachment.type !== 'region' && attachment.type !== 'mesh' && attachment.type !== 'linkedmesh') continue;
        const path = attachmentPath(doc, entry.key, attachment);
        if (path && regions.has(path)) slots.add(group.slot);
      }
    }
  }
  return [...slots].sort((a, b) => a - b);
}

/**
 * Detects whether a humanoid rig's reference posture is airborne/floating (e.g. `502 魔神司马懿`, `506 魔神张角`,
 * `501 魔神诸葛亮`), where both foot tips hover significantly above `root` (`>= 15%` of root-to-head vertical span).
 */
export function isFloatingRigPosture(
  doc: SkelDoc,
  profile: TemplateRigProfile,
  bones: readonly BoneWorld[],
): boolean {
  if (profile.archetype !== 'humanoid') return false;
  const cb = profile.coreBones;
  const rootY = bones[0]?.worldY ?? 0;
  const headIdx = cb.head ?? cb.neck ?? cb.chest;
  if (headIdx === undefined || !bones[headIdx]) return false;
  const headY = bones[headIdx].worldY;
  const spanY = headY - rootY;
  if (spanY < 20) return false;

  const tipYs: number[] = [];
  for (const footIdx of [cb.lFoot, cb.rFoot]) {
    if (footIdx === undefined || !bones[footIdx]) continue;
    const tip = boneTipWorld(doc, bones, footIdx, Math.max(10, spanY * 0.06));
    if (tip && Number.isFinite(tip[1])) tipYs.push(tip[1]);
  }
  if (!tipYs.length) {
    for (const shinIdx of [cb.lShin, cb.rShin]) {
      if (shinIdx === undefined || !bones[shinIdx]) continue;
      const tip = boneTipWorld(doc, bones, shinIdx, Math.max(14, spanY * 0.12));
      if (tip && Number.isFinite(tip[1])) tipYs.push(tip[1]);
    }
  }
  if (!tipYs.length) return false;
  const minTipY = Math.min(...tipYs);
  return (minTipY - rootY) / spanY >= 0.15;
}

/**
 * Returns sorted slot indices that belong to weapons, effects, mounts, shadows, or separate non-protagonist
 * companion/phantom bone subtrees (e.g. `502 魔神司马懿`'s 40-slot phantom subtree `bone195 -> bone196`,
 * `211 祝融`'s mount/falcon subtrees, `主角召唤`'s summoned horse subtree) so `visible-slots` framing isolates
 * the protagonist cleanly.
 */
export function protagonistHiddenSlots(
  template: StaticTemplate,
  doc: SkelDoc,
  rigProfile?: TemplateRigProfile,
): number[] {
  const profile = rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const hidden = new Set<number>(nonLimbWeaponSlots(template, doc));

  // Map each slot to the regionNames referenced on it across skins.
  const regionsBySlot = new Map<number, string[]>();
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      const list = regionsBySlot.get(group.slot) ?? [];
      for (const entry of group.entries) {
        const att = entry.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
        const rName = attachmentPath(doc, entry.key, att);
        if (rName && !list.includes(rName)) list.push(rName);
      }
      regionsBySlot.set(group.slot, list);
    }
  }

  for (let slotIdx = 0; slotIdx < doc.slots.length; slotIdx += 1) {
    const slot = doc.slots[slotIdx];
    if (slot.blendMode !== 0) {
      hidden.add(slotIdx);
      continue;
    }
    const rNames = regionsBySlot.get(slotIdx) ?? [];
    if (!rNames.length) continue;
    const allNonChar = rNames.every((r) => {
      const role = profile.partRoles[r];
      return Boolean(
        role?.isUnused
        || role?.multiplyShadow
        || role?.kind === 'weapon'
        || role?.kind === 'effect'
        || (profile.archetype !== 'quadruped_creature' && role?.kind === 'mount'),
      );
    });
    if (allNonChar) hidden.add(slotIdx);
  }

  if (profile.archetype === 'quadruped_creature') {
    return [...hidden].sort((a, b) => a - b);
  }

  // Identify top-level bone branches (direct children of bone 0, or children of a shared wrapper bone)
  // that contain any core protagonist anatomy bone, and hide separate companion/phantom sibling subtrees.
  const cb = profile.coreBones;
  const coreList = [
    cb.pelvis, cb.torso, cb.chest, cb.neck, cb.head,
    cb.lUpperArm, cb.lForearm, cb.lHand,
    cb.rUpperArm, cb.rForearm, cb.rHand,
    cb.lThigh, cb.lShin, cb.lFoot,
    cb.rThigh, cb.rShin, cb.rFoot,
  ].filter((b): b is number => b !== undefined && b > 0);

  if (coreList.length > 0) {
    const topBranchOf = (boneIdx: number): number => {
      let cur = boneIdx;
      let guard = 0;
      while (cur > 0 && guard <= doc.bones.length) {
        const p = doc.bones[cur]?.parent ?? -1;
        if (p <= 0) return cur;
        if (cb.mountRoot !== undefined && p === cb.mountRoot) return cur;
        cur = p;
        guard += 1;
      }
      return boneIdx;
    };

    const protagonistBranches = new Set<number>(coreList.map(topBranchOf));
    const slotsByBranch = new Map<number, number[]>();
    const bonesByBranch = new Map<number, number[]>();
    doc.bones.forEach((_, bIdx) => {
      if (bIdx <= 0) return;
      const tb = topBranchOf(bIdx);
      const list = bonesByBranch.get(tb) ?? [];
      list.push(bIdx);
      bonesByBranch.set(tb, list);
    });
    doc.slots.forEach((slot, sIdx) => {
      if (slot.bone <= 0) return;
      const tb = topBranchOf(slot.bone);
      const list = slotsByBranch.get(tb) ?? [];
      list.push(sIdx);
      slotsByBranch.set(tb, list);
    });

    for (const [branchRoot, branchSlots] of slotsByBranch) {
      if (protagonistBranches.has(branchRoot)) continue;
      const branchBones = bonesByBranch.get(branchRoot) ?? [branchRoot];
      const hasCompanionToken = branchRoot === cb.mountRoot
        || branchBones.some((bIdx) => NON_PROTAGONIST_SUBTREE_TOKEN_RE.test(doc.bones[bIdx]?.name ?? ''));
      let totalRegions = 0;
      let nonBodyRegions = 0;
      for (const sIdx of branchSlots) {
        for (const rName of regionsBySlot.get(sIdx) ?? []) {
          totalRegions += 1;
          const role = profile.partRoles[rName];
          if (
            role?.kind === 'effect'
            || role?.kind === 'mount'
            || NON_PROTAGONIST_SUBTREE_TOKEN_RE.test(rName)
          ) {
            nonBodyRegions += 1;
          }
        }
      }
      if (hasCompanionToken || (totalRegions > 0 && nonBodyRegions / totalRegions >= 0.3)) {
        for (const sIdx of branchSlots) hidden.add(sIdx);
      }
    }
  }

  // Safety guard: never hide all slots.
  if (hidden.size >= doc.slots.length) return weaponSlots(template, doc);
  return [...hidden].sort((a, b) => a - b);
}

/** Inverse of `protagonistHiddenSlots`: sorted slot indices belonging to the isolated protagonist track. */
export function protagonistVisibleSlots(
  template: StaticTemplate,
  doc: SkelDoc,
  rigProfile?: TemplateRigProfile,
): number[] {
  const hidden = new Set(protagonistHiddenSlots(template, doc, rigProfile));
  return doc.slots.map((_, idx) => idx).filter((idx) => !hidden.has(idx));
}

/** Computes constrained skeleton world bounds across active non-unused attachments at `t_ref` (including mesh deform offsets). */
function computeActiveSkeletonWorldBounds(
  template: StaticTemplate,
  doc: SkelDoc,
  profile: TemplateRigProfile,
  bones: readonly BoneWorld[],
  activeBySlot?: ReadonlyMap<number, string>,
  pose?: Pick<EvaluatedPoseSnapshot, 'deforms'> | null,
): ScreenBox {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const includePt = (wx: number, wy: number) => {
    if (!Number.isFinite(wx) || !Number.isFinite(wy)) return;
    if (wx < minX) minX = wx;
    if (wy < minY) minY = wy;
    if (wx > maxX) maxX = wx;
    if (wy > maxY) maxY = wy;
  };

  // Sample attachment corners/vertices on active character & mount slots (excluding dead slices, summoned effects, AND weapons since Pose Master is weaponless!).
  // Filter strictly to attachments active at `(idleAnimation, idleReferenceTime)` first so inactive full-screen slash/attack frames never shrink the mannequin.
  const skin = doc.skins[0];
  const accumulateFromSkin = (onlyIdleActive: boolean) => {
    if (!skin) return;
    const restrictActive = onlyIdleActive && Boolean(activeBySlot && activeBySlot.size > 0);
    for (const part of template.runtimeSets[0]?.parts ?? []) {
      const role = profile.partRoles[part.regionName];
      if (role?.isUnused || role?.kind === 'effect' || role?.kind === 'weapon') continue;
      for (const use of part.attachmentUses) {
        if (restrictActive && !activeBySlot!.has(use.slotIndex)) continue;
        const wanted = restrictActive ? activeBySlot!.get(use.slotIndex) : undefined;
        const slot = doc.slots[use.slotIndex];
        const bw = slot ? bones[slot.bone] : undefined;
        if (!slot || !bw) continue;
        const group = skin.slots.find((g) => g.slot === use.slotIndex);
        if (!group) continue;
        for (const entry of group.entries) {
          if (wanted !== undefined) {
            const keyStr = attachmentName(doc, entry.key, entry.attachment);
            const pathStr = (entry.attachment.type === 'region' || entry.attachment.type === 'mesh' || entry.attachment.type === 'linkedmesh')
              ? attachmentPath(doc, entry.key, entry.attachment)
              : null;
            if (keyStr !== wanted && pathStr !== wanted) continue;
          }
          const att = entry.attachment;
          if (att.type === 'region') {
            const hw = (att.width * att.scaleX) / 2;
            const hh = (att.height * att.scaleY) / 2;
            const rad = (att.rotation * Math.PI) / 180;
            const cos = Math.cos(rad);
            const sin = Math.sin(rad);
            for (const [cx, cy] of [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]]) {
              const lx = att.x + cx * cos - cy * sin;
              const ly = att.y + cx * sin + cy * cos;
              includePt(bw.a * lx + bw.b * ly + bw.worldX, bw.c * lx + bw.d * ly + bw.worldY);
            }
          } else if (att.type === 'mesh' || att.type === 'linkedmesh') {
            const mesh = att.type === 'mesh'
              ? att
              : resolveLinkedMeshParent(doc, use.slotIndex, 0, att)?.mesh ?? null;
            if (!mesh) continue;
            const entryAttName = attachmentName(doc, entry.key, att) ?? refString(doc, entry.key) ?? '';
            const deform = pose && entryAttName ? getPoseAttachmentDeform(doc, pose, use.slotIndex, entryAttName) : null;
            for (const [wx, wy] of meshWorldPoints(mesh, slot.bone, bones, deform)) {
              includePt(wx, wy);
            }
          }
        }
      }
    }
  };
  accumulateFromSkin(true);
  if (!Number.isFinite(minX) || maxX - minX < 10 || maxY - minY < 10) {
    minX = Infinity; minY = Infinity; maxX = -Infinity; maxY = -Infinity;
    accumulateFromSkin(false);
  }

  if (!Number.isFinite(minX)) {
    for (let i = 1; i < bones.length; i += 1) {
      includePt(bones[i].worldX, bones[i].worldY);
    }
  }
  if (!Number.isFinite(minX) || maxX - minX < 10 || maxY - minY < 10) {
    minX = -120;
    maxX = 120;
    minY = 0;
    maxY = 260;
  }

  // Reserve generous breathing margin above head & around hands for cross-structure tall crowns / twin buns / wide sleeves / long hair.
  const w = maxX - minX;
  const h = maxY - minY;
  const padX = w * 0.20;
  const padTop = h * 0.16;
  const padBot = h * 0.05;
  return {
    minX: minX - padX,
    minY: minY - padBot,
    maxX: maxX + padX,
    maxY: maxY + padTop,
    width: w + padX * 2,
    height: h + padTop + padBot,
  };
}

/**
 * Evaluates the template's constrained skeleton at `(idleAnimation, idleReferenceTime)` and builds
 * the exact 1:1 `RigViewport` + projected anatomical joint screen coordinates.
 */
export function computeRigViewport(
  template: StaticTemplate,
  doc: SkelDoc,
  rigProfile?: TemplateRigProfile,
  canvasSize = POSE_MASTER_DEFAULT_SIZE,
  padding = 48,
  overridePixiWorldToImage?: [number, number, number, number, number, number],
  options: ComputeRigViewportOptions = {},
): RigViewport {
  const profile = rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const targetAnim = options.animationName ?? profile.idleAnimation;
  const targetTime = options.referenceTime ?? profile.idleReferenceTime;
  const targetMode: AnimationSamplingMode = options.samplingMode
    ?? (doc.animations.some((a) => a.name === targetAnim) ? 'continuous' : 'setup_pose');
  const pose = targetMode !== 'setup_pose' && doc.animations.some((a) => a.name === targetAnim)
    ? (options.samplingMode
      ? evaluateSampledPose(doc, { animation: targetAnim, sourceTimeSeconds: targetTime, samplingMode: targetMode }).pose
      : evaluateAnimationPose(doc, targetAnim, targetTime))
    : (() => {
        const ev = createSkeletonEvaluator(doc);
        ev.setToSetupPose();
        return ev.snapshot();
      })();
  const bones = pose?.bones ?? evaluateSetupWorldTransforms(doc);
  const activeBySlot = new Map<number, string>();
  for (const active of pose.activeSlots) activeBySlot.set(active.slot, active.attachment);

  const isFloating = options.floatingPosture ?? isFloatingRigPosture(doc, profile, bones);

  let effectiveCanvasSize = canvasSize;
  let effectivePadding = padding;
  let worldBounds: ScreenBox;
  let scale: number;
  let tx: number;
  let ty: number;
  let trackViewport: CanonicalTrackViewport;

  const wantsIsolatedVisibleSlots = options.framing === 'visible-slots'
    || options.visibleSlotIndices !== undefined;

  if (options.trackViewport) {
    trackViewport = options.trackViewport;
    effectiveCanvasSize = trackViewport.canvasWidth;
    effectivePadding = trackViewport.padding;
    scale = trackViewport.scale;
    tx = trackViewport.tx;
    ty = trackViewport.ty;
    const wb = trackViewport.worldBounds ?? computeActiveSkeletonWorldBounds(template, doc, profile, bones, activeBySlot, pose);
    worldBounds = {
      minX: wb.minX,
      minY: wb.minY,
      maxX: wb.maxX,
      maxY: wb.maxY,
      width: wb.width,
      height: wb.height,
    };
  } else if (overridePixiWorldToImage) {
    worldBounds = computeActiveSkeletonWorldBounds(template, doc, profile, bones, activeBySlot, pose);
    // Pixi's worldToImage `[s, 0, 0, s, tx, ty]` acts on `wy_pixi = -wy_spine`, so for Spine Y-up `d = -s` with identical `tx, ty`!
    scale = overridePixiWorldToImage[0];
    tx = overridePixiWorldToImage[4];
    ty = overridePixiWorldToImage[5];
    trackViewport = {
      canvasWidth: effectiveCanvasSize,
      canvasHeight: effectiveCanvasSize,
      padding: effectivePadding,
      scale,
      tx,
      ty,
      worldToImage: [scale, 0, 0, -scale, tx, ty],
      worldBounds,
    };
  } else if (wantsIsolatedVisibleSlots && options.framing !== 'full-skeleton') {
    const explicitHidden = options.hiddenSlotIndices ? new Set(options.hiddenSlotIndices) : null;
    let visSet: Set<number>;
    if (options.visibleSlotIndices) {
      visSet = new Set(options.visibleSlotIndices);
      if (explicitHidden) for (const h of explicitHidden) visSet.delete(h);
    } else if (explicitHidden) {
      const wSlots = new Set(nonLimbWeaponSlots(template, doc));
      visSet = new Set<number>();
      for (let i = 0; i < doc.slots.length; i += 1) {
        if (!explicitHidden.has(i) && !wSlots.has(i)) visSet.add(i);
      }
      if (visSet.size === 0) {
        for (let i = 0; i < doc.slots.length; i += 1) {
          if (!explicitHidden.has(i)) visSet.add(i);
        }
      }
    } else {
      visSet = new Set(protagonistVisibleSlots(template, doc, profile));
    }
    trackViewport = computeVisibleSlotsViewport(doc, pose, visSet, effectiveCanvasSize, effectivePadding, options.originals);
    scale = trackViewport.scale;
    tx = trackViewport.tx;
    ty = trackViewport.ty;
    const wb = trackViewport.worldBounds!;
    worldBounds = {
      minX: wb.minX,
      minY: wb.minY,
      maxX: wb.maxX,
      maxY: wb.maxY,
      width: wb.width,
      height: wb.height,
    };
  } else {
    worldBounds = computeActiveSkeletonWorldBounds(template, doc, profile, bones, activeBySlot, pose);
    trackViewport = viewportFromWorldBounds(worldBounds, effectiveCanvasSize, effectivePadding);
    scale = trackViewport.scale;
    tx = trackViewport.tx;
    ty = trackViewport.ty;
  }

  const worldToImage: [number, number, number, number, number, number] = [scale, 0, 0, -scale, tx, ty];
  const toImage = (wx: number, wy: number): [number, number] => [wx * scale + tx, -wy * scale + ty];
  const toWorld = (ix: number, iy: number): [number, number] => [(ix - tx) / scale, (ty - iy) / scale];

  const cb: TemplateCoreBones = profile.coreBones;
  const groundWorldY = profile.anchors.groundWorldY ?? worldBounds.minY;
  const headRefY = cb.head !== undefined && bones[cb.head] ? bones[cb.head].worldY : worldBounds.maxY * 0.85;
  const footCandidates = [cb.lFoot, cb.rFoot, cb.lShin, cb.rShin]
    .filter((b): b is number => b !== undefined && Boolean(bones[b]))
    .map((b) => bones[b].worldY);
  const effectiveLowerRefY = isFloating && footCandidates.length > 0
    ? Math.min(...footCandidates)
    : groundWorldY;
  const charHeightWorld = wantsIsolatedVisibleSlots && isFloating
    ? Math.max(60, (headRefY - effectiveLowerRefY) * 1.22)
    : Math.max(60, (worldBounds.maxY - effectiveLowerRefY) * 0.88);

  const pelvisW = bonePosWorld(bones, cb.pelvis ?? cb.torso, [(worldBounds.minX + worldBounds.maxX) / 2, effectiveLowerRefY + charHeightWorld * 0.48]);
  const torsoW = bonePosWorld(bones, cb.torso ?? cb.pelvis, [pelvisW[0], pelvisW[1] + charHeightWorld * 0.12]);
  const chestW = bonePosWorld(bones, cb.chest ?? cb.torso, [torsoW[0], torsoW[1] + charHeightWorld * 0.12]);
  const headW = bonePosWorld(bones, cb.head, [chestW[0], effectiveLowerRefY + charHeightWorld * 0.80]);
  const isDefaultIdlePose = targetAnim === profile.idleAnimation && Math.abs(targetTime - profile.idleReferenceTime) < 1e-3;
  const neckW = (isDefaultIdlePose ? profile.anchors.neckChinWorld : undefined)
    ?? bonePosWorld(bones, cb.neck, [(chestW[0] + headW[0]) / 2, (chestW[1] + headW[1]) / 2]);

  const headTopW: [number, number] = boneTipWorld(doc, bones, cb.head, charHeightWorld * 0.18)
    ?? [headW[0], headW[1] + charHeightWorld * 0.18];

  const shoulderSpanW = charHeightWorld * 0.15;
  const hipSpanW = charHeightWorld * 0.09;
  const dirSign = profile.facing === 'left' ? -1 : 1;

  const lShoulderW = bonePosWorld(bones, cb.lUpperArm, [chestW[0] + dirSign * shoulderSpanW * 0.75, chestW[1] + charHeightWorld * 0.03]);
  const rShoulderW = bonePosWorld(bones, cb.rUpperArm, [chestW[0] - dirSign * shoulderSpanW * 0.85, chestW[1] + charHeightWorld * 0.03]);
  const lElbowW = bonePosWorld(bones, cb.lForearm, boneTipWorld(doc, bones, cb.lUpperArm, charHeightWorld * 0.14) ?? [lShoulderW[0] + dirSign * shoulderSpanW * 0.4, lShoulderW[1] - charHeightWorld * 0.14]);
  const rElbowW = bonePosWorld(bones, cb.rForearm, boneTipWorld(doc, bones, cb.rUpperArm, charHeightWorld * 0.14) ?? [rShoulderW[0] - dirSign * shoulderSpanW * 0.4, rShoulderW[1] - charHeightWorld * 0.14]);
  const lWristW = bonePosWorld(bones, cb.lHand, boneTipWorld(doc, bones, cb.lForearm, charHeightWorld * 0.13) ?? [lElbowW[0] + dirSign * shoulderSpanW * 0.3, lElbowW[1] - charHeightWorld * 0.12]);
  const rWristW = bonePosWorld(bones, cb.rHand, boneTipWorld(doc, bones, cb.rForearm, charHeightWorld * 0.13) ?? [rElbowW[0] - dirSign * shoulderSpanW * 0.2, rElbowW[1] - charHeightWorld * 0.12]);
  const lHandTipW = boneTipWorld(doc, bones, cb.lHand, charHeightWorld * 0.07) ?? [lWristW[0] + dirSign * charHeightWorld * 0.04, lWristW[1] - charHeightWorld * 0.06];
  const rHandTipW = boneTipWorld(doc, bones, cb.rHand, charHeightWorld * 0.07) ?? [rWristW[0] + dirSign * charHeightWorld * 0.03, rWristW[1] - charHeightWorld * 0.06];

  const lHipW = bonePosWorld(bones, cb.lThigh, [pelvisW[0] + dirSign * hipSpanW, pelvisW[1] - charHeightWorld * 0.03]);
  const rHipW = bonePosWorld(bones, cb.rThigh, [pelvisW[0] - dirSign * hipSpanW, pelvisW[1] - charHeightWorld * 0.03]);
  const lKneeW = bonePosWorld(bones, cb.lShin, boneTipWorld(doc, bones, cb.lThigh, charHeightWorld * 0.20) ?? [lHipW[0] + dirSign * hipSpanW * 0.25, (lHipW[1] + effectiveLowerRefY) / 2]);
  const rKneeW = bonePosWorld(bones, cb.rShin, boneTipWorld(doc, bones, cb.rThigh, charHeightWorld * 0.20) ?? [rHipW[0] - dirSign * hipSpanW * 0.25, (rHipW[1] + effectiveLowerRefY) / 2]);
  const lAnkleW = bonePosWorld(bones, cb.lFoot, boneTipWorld(doc, bones, cb.lShin, charHeightWorld * 0.20) ?? [lKneeW[0], effectiveLowerRefY + charHeightWorld * 0.05]);
  const rAnkleW = bonePosWorld(bones, cb.rFoot, boneTipWorld(doc, bones, cb.rShin, charHeightWorld * 0.20) ?? [rKneeW[0], effectiveLowerRefY + charHeightWorld * 0.05]);
  const lToeW = boneTipWorld(doc, bones, cb.lFoot, charHeightWorld * 0.08)
    ?? [lAnkleW[0] + dirSign * charHeightWorld * 0.07, isFloating ? lAnkleW[1] - charHeightWorld * 0.06 : groundWorldY + charHeightWorld * 0.015];
  const rToeW = boneTipWorld(doc, bones, cb.rFoot, charHeightWorld * 0.08)
    ?? [rAnkleW[0] + dirSign * charHeightWorld * 0.07, isFloating ? rAnkleW[1] - charHeightWorld * 0.06 : groundWorldY + charHeightWorld * 0.015];

  const lowerToeWorldY = isFloating
    ? Math.min(lToeW[1], rToeW[1], lAnkleW[1], rAnkleW[1])
    : groundWorldY;
  const bodyPx = Math.max(120, Math.abs(toImage(0, headTopW[1])[1] - toImage(0, lowerToeWorldY)[1]));
  const headRadiusPx = Math.max(22, Math.min(92, Math.hypot(
    toImage(headTopW[0], headTopW[1])[0] - toImage(neckW[0], neckW[1])[0],
    toImage(headTopW[0], headTopW[1])[1] - toImage(neckW[0], neckW[1])[1],
  ) * 0.56 || bodyPx * 0.11));

  const joints: RigJointScreenMap = {
    head: toImage(headW[0], headW[1]),
    headTop: toImage(headTopW[0], headTopW[1]),
    neck: toImage(neckW[0], neckW[1]),
    chest: toImage(chestW[0], chestW[1]),
    torso: toImage(torsoW[0], torsoW[1]),
    pelvis: toImage(pelvisW[0], pelvisW[1]),
    lShoulder: toImage(lShoulderW[0], lShoulderW[1]),
    lElbow: toImage(lElbowW[0], lElbowW[1]),
    lWrist: toImage(lWristW[0], lWristW[1]),
    lHandTip: toImage(lHandTipW[0], lHandTipW[1]),
    rShoulder: toImage(rShoulderW[0], rShoulderW[1]),
    rElbow: toImage(rElbowW[0], rElbowW[1]),
    rWrist: toImage(rWristW[0], rWristW[1]),
    rHandTip: toImage(rHandTipW[0], rHandTipW[1]),
    lHip: toImage(lHipW[0], lHipW[1]),
    lKnee: toImage(lKneeW[0], lKneeW[1]),
    lAnkle: toImage(lAnkleW[0], lAnkleW[1]),
    lToe: toImage(lToeW[0], lToeW[1]),
    rHip: toImage(rHipW[0], rHipW[1]),
    rKnee: toImage(rKneeW[0], rKneeW[1]),
    rAnkle: toImage(rAnkleW[0], rAnkleW[1]),
    rToe: toImage(rToeW[0], rToeW[1]),
    groundY: toImage(0, groundWorldY)[1],
    torsoRadiusPx: Math.max(20, Math.round(bodyPx * 0.095)),
    limbRadiusPx: Math.max(10, Math.round(bodyPx * 0.038)),
    headRadiusPx: Math.round(headRadiusPx),
  };

  return {
    canvasSize: effectiveCanvasSize,
    padding: effectivePadding,
    scale,
    worldToImage,
    bones,
    worldBounds,
    joints,
    facing: profile.facing,
    isFloating,
    trackViewport,
    toImage,
    toWorld,
  };
}

function blendPx(img: RgbaImage, x: number, y: number, rgb: [number, number, number], alpha: number): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height || alpha <= 0) return;
  const at = (y * img.width + x) * 4;
  const inv = 1 - alpha;
  img.rgba[at] = Math.round(rgb[0] * alpha + img.rgba[at] * inv);
  img.rgba[at + 1] = Math.round(rgb[1] * alpha + img.rgba[at + 1] * inv);
  img.rgba[at + 2] = Math.round(rgb[2] * alpha + img.rgba[at + 2] * inv);
  img.rgba[at + 3] = 255;
}

/** Anti-aliased tapered capsule primitive with rim shading so limb volume & joint order read clearly to vision/image models. */
function drawShadedCapsule(
  img: RgbaImage,
  p0: [number, number],
  p1: [number, number],
  r0: number,
  r1: number,
  fillRgb: [number, number, number],
  rimRgb: [number, number, number],
  alpha = 1,
): void {
  const minX = Math.max(0, Math.floor(Math.min(p0[0] - r0, p1[0] - r1) - 2));
  const maxX = Math.min(img.width - 1, Math.ceil(Math.max(p0[0] + r0, p1[0] + r1) + 2));
  const minY = Math.max(0, Math.floor(Math.min(p0[1] - r0, p1[1] - r1) - 2));
  const maxY = Math.min(img.height - 1, Math.ceil(Math.max(p0[1] + r0, p1[1] + r1) + 2));

  const vx = p1[0] - p0[0];
  const vy = p1[1] - p0[1];
  const lenSq = vx * vx + vy * vy;

  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((x - p0[0]) * vx + (y - p0[1]) * vy) / lenSq)) : 0;
      const cx = p0[0] + vx * t;
      const cy = p0[1] + vy * t;
      const r = r0 + (r1 - r0) * t;
      const d = Math.hypot(x - cx, y - cy);
      if (d > r + 1.2) continue;
      const cov = d <= r - 0.8 ? 1 : Math.max(0, (r + 1.2 - d) / 2);
      const isRim = d >= r - 2.0;
      const shade = isRim ? 0 : Math.max(0, 1 - (d / Math.max(1, r)) * 0.22);
      const rgb: [number, number, number] = isRim
        ? rimRgb
        : [
          Math.min(255, Math.round(fillRgb[0] * (0.86 + 0.18 * shade))),
          Math.min(255, Math.round(fillRgb[1] * (0.86 + 0.18 * shade))),
          Math.min(255, Math.round(fillRgb[2] * (0.86 + 0.18 * shade))),
        ];
      blendPx(img, x, y, rgb, cov * alpha);
    }
  }
}

/**
 * Renders the clean, costume-free Anatomical Rig Mannequin Pose Guide at `t_ref` on Neutral Studio Gray (`#808080`)
 * or a transparent RGBA canvas (`transparentBackground: true` for 1:1 `pixiWorldToImage` free-mode pose guides).
 * Zero old costume pixels (beards, wide sleeves, tattered ribbons, demon skulls, monster claws) appear on the canvas!
 */
export function renderRigMannequinGuide(
  template: StaticTemplate,
  doc: SkelDoc,
  options: {
    rigProfile?: TemplateRigProfile;
    viewport?: RigViewport;
    trackViewport?: CanonicalTrackViewport;
    framing?: FramingMode;
    hiddenSlotIndices?: ReadonlySet<number> | readonly number[];
    visibleSlotIndices?: ReadonlySet<number> | readonly number[];
    floatingPosture?: boolean;
    canvasSize?: number;
    padding?: number;
    backgroundHex?: string;
    transparentBackground?: boolean;
    originals?: ReadonlyMap<string, RgbaImage>;
  } = {},
): { guide: RgbaImage; viewport: RigViewport; groundLineDrawn: boolean } {
  const profile = options.rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const rawCanvasSize = options.trackViewport?.canvasWidth ?? options.canvasSize ?? POSE_MASTER_DEFAULT_SIZE;
  const padding = options.trackViewport?.padding ?? options.padding ?? 48;
  const viewport = options.viewport ?? computeRigViewport(
    template,
    doc,
    profile,
    rawCanvasSize,
    padding,
    undefined,
    {
      framing: options.framing,
      hiddenSlotIndices: options.hiddenSlotIndices,
      visibleSlotIndices: options.visibleSlotIndices,
      trackViewport: options.trackViewport,
      originals: options.originals,
      floatingPosture: options.floatingPosture,
    },
  );
  const canvasSize = viewport.canvasSize;
  const isFloating = options.floatingPosture ?? viewport.isFloating;
  const transparent = Boolean(options.transparentBackground);
  const bg = parseHexColor(options.backgroundHex ?? STUDIO_MID_GRAY_HEX);
  const guide = transparent
    ? createImage(canvasSize, canvasSize)
    : createImage(canvasSize, canvasSize, [...bg, 255]);

  const drawCap = (
    p0: [number, number],
    p1: [number, number],
    r0: number,
    r1: number,
    fillRgb: [number, number, number],
    rimRgb: [number, number, number],
    alpha = 1,
  ) => {
    if (transparent) {
      drawStraightCapsule(guide, p0, p1, r0, r1, fillRgb, rimRgb, alpha, 'over');
    } else {
      drawShadedCapsule(guide, p0, p1, r0, r1, fillRgb, rimRgb, alpha);
    }
  };
  const drawSphere = (center: [number, number], radius: number, fill: [number, number, number], rim: [number, number, number]) => {
    drawCap(center, center, radius, radius, fill, rim, 1);
  };

  const j = viewport.joints;
  const lr = j.limbRadiusPx;
  const tr = j.torsoRadiusPx;
  const faceDir: -1 | 0 | 1 = profile.facing === 'right' ? 1 : profile.facing === 'left' ? -1 : 0;
  const calibratedHead = resolveCalibratedChibiHeadFrame({
    template,
    doc,
    profile,
    viewport,
    canvasSize,
    originals: options.originals,
  });

  // Subtle ground baseline tick so grounded feet plant accurately; suppressed on floating/airborne rigs!
  let groundLineDrawn = false;
  if (!isFloating) {
    const gy = Math.round(j.groundY);
    const footSpanOffset = faceDir !== 0 ? Math.max(lr * 1.85, tr * 0.8) : 0;
    if (gy >= 4 && gy < canvasSize - 4) {
      const gx0 = Math.max(16, Math.round(Math.min(j.lAnkle[0], j.rAnkle[0], j.pelvis[0]) - tr * 1.8 - (faceDir < 0 ? footSpanOffset : 0)));
      const gx1 = Math.min(canvasSize - 16, Math.round(Math.max(j.lToe[0], j.rToe[0], j.pelvis[0]) + tr * 1.8 + (faceDir > 0 ? footSpanOffset : 0)));
      for (let x = gx0; x <= gx1; x += 1) {
        if (transparent) blendStraightOverPx(guide, x, gy, [96, 98, 104], 0.55);
        else blendPx(guide, x, gy, [96, 98, 104], 0.55);
      }
      groundLineDrawn = true;
    }
  }

  // Optional simplified mount body cushion on `mounted_composite` so rider straddle height is clear.
  if (profile.archetype === 'mounted_composite' && profile.coreBones.mountRoot !== undefined) {
    const mw = viewport.bones[profile.coreBones.mountRoot];
    if (mw) {
      const mp = viewport.toImage(mw.worldX, mw.worldY);
      const dir = profile.facing === 'left' ? -1 : 1;
      drawCap(
        [mp[0] - dir * tr * 1.3, Math.max(mp[1], j.pelvis[1] + tr * 0.8)],
        [mp[0] + dir * tr * 1.4, Math.max(mp[1], j.pelvis[1] + tr * 0.65)],
        tr * 1.15,
        tr * 1.05,
        [152, 146, 138],
        [92, 88, 84],
        0.78,
      );
    }
  }

  // Determine far-side vs near-side limbs from character facing (`right` in SA 3/4 view => left arm `zuoshou` is far/forward-side, right arm `youshou` is near/viewer-side).
  const farIsLeft = profile.facing !== 'left';
  const farSide: 'left' | 'right' = farIsLeft ? 'left' : 'right';
  const nearSide: 'left' | 'right' = farIsLeft ? 'right' : 'left';
  const farTone: [number, number, number] = [156, 168, 186];
  const farRim: [number, number, number] = [74, 82, 96];
  const torsoTone: [number, number, number] = [212, 206, 198];
  const torsoRim: [number, number, number] = [78, 74, 72];
  const nearTone: [number, number, number] = [224, 198, 178];
  const nearRim: [number, number, number] = [84, 68, 58];
  const jointTone: [number, number, number] = [238, 224, 196];
  const centerInk: [number, number, number] = [72, 64, 60];

  const sternumTop: [number, number] = [
    j.chest[0] * 0.72 + calibratedHead.chinPt[0] * 0.28,
    j.chest[1] * 0.72 + calibratedHead.chinPt[1] * 0.28,
  ];
  const shoulderOf = (side: 'left' | 'right'): [number, number] => (side === 'left' ? j.lShoulder : j.rShoulder);
  const drawClavicle = (side: 'left' | 'right', fill: [number, number, number], rim: [number, number, number]) => {
    const sh = shoulderOf(side);
    if (Math.hypot(sh[0] - sternumTop[0], sh[1] - sternumTop[1]) < 4) return;
    drawCap(sternumTop, sh, lr * 1.15, lr * 0.96, fill, rim);
  };

  const drawUpperArm = (side: 'left' | 'right', fill: [number, number, number], rim: [number, number, number]) => {
    const sh = side === 'left' ? j.lShoulder : j.rShoulder;
    const el = side === 'left' ? j.lElbow : j.rElbow;
    drawCap(sh, el, lr * 1.05, lr * 0.88, fill, rim);
    drawSphere(sh, lr * 1.08, jointTone, rim);
    drawSphere(el, lr * 0.90, jointTone, rim);
  };
  const drawForearm = (side: 'left' | 'right', fill: [number, number, number], rim: [number, number, number]) => {
    const el = side === 'left' ? j.lElbow : j.rElbow;
    const wr = side === 'left' ? j.lWrist : j.rWrist;
    drawCap(el, wr, lr * 0.88, lr * 0.72, fill, rim);
    drawSphere(el, lr * 0.90, jointTone, rim);
    drawSphere(wr, lr * 0.72, jointTone, rim);
  };
  const drawHand = (side: 'left' | 'right', fill: [number, number, number], rim: [number, number, number]) => {
    const wr = side === 'left' ? j.lWrist : j.rWrist;
    const tip = side === 'left' ? j.lHandTip : j.rHandTip;
    drawCap(wr, tip, lr * 0.72, lr * 0.56, fill, rim);
    drawSphere(wr, lr * 0.72, jointTone, rim);
  };

  const drawLeg = (side: 'left' | 'right', fill: [number, number, number], rim: [number, number, number]) => {
    const hip = side === 'left' ? j.lHip : j.rHip;
    const kn = side === 'left' ? j.lKnee : j.rKnee;
    const an = side === 'left' ? j.lAnkle : j.rAnkle;
    const toe = side === 'left' ? j.lToe : j.rToe;
    drawCap(hip, kn, lr * 1.28, lr * 1.02, fill, rim);
    drawSphere(hip, lr * 1.24, jointTone, rim);
    drawCap(kn, an, lr * 1.02, lr * 0.80, fill, rim);
    drawSphere(kn, lr * 1.02, jointTone, rim);
    if (isFloating) {
      // Airborne / floating posture: preserve natural angled foot bone orientation without horizontal sole clamping!
      const dx = toe[0] - an[0];
      const dy = toe[1] - an[1];
      const len = Math.hypot(dx, dy);
      const minFootLen = lr * 1.45;
      const endToe: [number, number] = len >= minFootLen
        ? toe
        : len > 1e-3
          ? [an[0] + (dx / len) * minFootLen, an[1] + (dy / len) * minFootLen]
          : [an[0] + faceDir * lr * 0.65, an[1] + lr * 1.25];
      drawCap(an, endToe, lr * 0.82, lr * 0.50, fill, rim);
    } else {
      const footY = Math.min(canvasSize - 8, Math.max(an[1] + lr * 0.9, toe[1]));
      if (faceDir !== 0) {
        const minToeX = an[0] + faceDir * Math.max(lr * 1.75, tr * 0.72);
        const toeX = faceDir > 0 ? Math.max(toe[0], minToeX) : Math.min(toe[0], minToeX);
        const heelX = an[0] - faceDir * lr * 0.42;
        drawCap(an, [heelX, footY], lr * 0.80, lr * 0.68, fill, rim);
        drawCap([heelX, footY], [toeX, footY], lr * 0.68, lr * 0.44, fill, rim);
      } else {
        drawCap(an, toe, lr * 0.84, lr * 0.66, fill, rim);
      }
    }
    drawSphere(an, lr * 0.78, jointTone, rim);
  };

  const directSlotOfBone = (bIdx: number | undefined): number | null => {
    if (bIdx === undefined) return null;
    const indices: number[] = [];
    doc.slots.forEach((slot, sIdx) => {
      if (slot.attachment !== 0 && slot.bone === bIdx) indices.push(sIdx);
    });
    if (!indices.length) {
      doc.slots.forEach((slot, sIdx) => {
        if (slot.attachment === 0) return;
        let cur = doc.bones[slot.bone]?.parent ?? -1;
        let depth = 0;
        while (cur >= 0 && depth < 12) {
          if (cur === bIdx) { indices.push(sIdx); break; }
          const parent = doc.bones[cur]?.parent ?? -1;
          if (parent === cur) break;
          cur = parent;
          depth += 1;
        }
      });
    }
    return indices.length ? indices.reduce((a, b) => a + b, 0) / indices.length : null;
  };
  const torsoSlot = directSlotOfBone(profile.coreBones.torso ?? profile.coreBones.chest ?? profile.coreBones.pelvis);
  const farForearmSlot = directSlotOfBone(farSide === 'left' ? profile.coreBones.lForearm : profile.coreBones.rForearm);
  const farHandSlot = directSlotOfBone(farSide === 'left' ? profile.coreBones.lHand : profile.coreBones.rHand);
  const farForearmInFront = farForearmSlot !== null && torsoSlot !== null && farForearmSlot > torsoSlot;
  const farHandInFront = farForearmInFront || (farHandSlot !== null && torsoSlot !== null && farHandSlot > torsoSlot);

  // 1. Far-side limbs & clavicle bridge behind torso (unless its forearm/hand slots explicitly render in front of torso)
  drawClavicle(farSide, farTone, farRim);
  drawLeg(farSide, farTone, farRim);
  drawUpperArm(farSide, farTone, farRim);
  if (!farForearmInFront) drawForearm(farSide, farTone, farRim);
  if (!farHandInFront) drawHand(farSide, farTone, farRim);

  // 2. Pelvis, Torso/Ribcage, Near Clavicle, Neck, 3/4 Sternum Centerline & Q-Chibi Head
  drawCap(j.pelvis, j.torso, tr * 0.95, tr * 0.88, torsoTone, torsoRim);
  drawCap(j.torso, j.chest, tr * 0.92, tr * 1.08, torsoTone, torsoRim);
  drawCap(j.chest, calibratedHead.chinPt, tr * 0.58, lr * 0.82, torsoTone, torsoRim);
  drawClavicle(nearSide, torsoTone, torsoRim);
  if (faceDir !== 0) {
    const sternumShift = faceDir * tr * 0.34;
    const lineRad = Math.max(1.8, lr * 0.065);
    drawCap(
      [j.chest[0] + sternumShift, j.chest[1]],
      [j.pelvis[0] + sternumShift * 0.85, j.pelvis[1]],
      lineRad,
      lineRad,
      centerInk,
      centerInk,
      0.88,
    );
    const waistX = j.torso[0] * 0.55 + j.pelvis[0] * 0.45;
    const waistY = j.torso[1] * 0.55 + j.pelvis[1] * 0.45;
    drawCap(
      [waistX - tr * 0.65, waistY],
      [waistX + faceDir * tr * 0.72, waistY],
      Math.max(1.6, lr * 0.055),
      Math.max(1.6, lr * 0.055),
      centerInk,
      centerInk,
      0.82,
    );
  }

  drawChibiFacelessDummyHeadGeometry(guide, calibratedHead, {
    fill: [226, 214, 202],
    ear: [198, 184, 170],
    wedge: [240, 228, 214],
    rim: torsoRim,
    crossInk: centerInk,
    drawCap: (p0, p1, r0, r1, fillRgb, rimRgb, alpha = 1) => drawCap(p0, p1, r0, r1, fillRgb, rimRgb, alpha),
  });

  // 3. Foreground far forearm/hand (when drawn in front of abdomen) + Near-side limbs
  if (farForearmInFront) drawForearm(farSide, farTone, farRim);
  if (farHandInFront) drawHand(farSide, farTone, farRim);
  drawLeg(nearSide, nearTone, nearRim);
  drawUpperArm(nearSide, nearTone, nearRim);
  drawForearm(nearSide, nearTone, nearRim);
  drawHand(nearSide, nearTone, nearRim);

  return { guide, viewport, groundLineDrawn };
}

function makeBox(minX: number, minY: number, maxX: number, maxY: number): ScreenBox {
  return {
    minX,
    minY,
    maxX,
    maxY,
    width: Math.max(0, maxX - minX + 1),
    height: Math.max(0, maxY - minY + 1),
  };
}

function pointToSegDist2D(px: number, py: number, a: [number, number], b: [number, number]): number {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const lenSq = vx * vx + vy * vy;
  const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((px - a[0]) * vx + (py - a[1]) * vy) / lenSq)) : 0;
  return Math.hypot(px - (a[0] + vx * t), py - (a[1] + vy * t));
}

/**
 * Analyzes the neural-matted 2K Pose Master against the Rig Mannequin's anatomical skeleton zones
 * (plus optional VLM `vlmHint` & user prompt cues) to produce a deterministic `CrossStructureInventory`.
 */
export function analyzeCrossStructureInventory(
  poseMasterMatted: RgbaImage,
  viewport: RigViewport,
  rigProfile: TemplateRigProfile,
  options: {
    hasWeaponReference?: boolean;
    userPrompt?: string;
    vlmHint?: VlmCrossStructureHint | null;
  } = {},
): CrossStructureInventory {
  const { width, height, rgba } = poseMasterMatted;
  const j = viewport.joints;
  const scaleX = width / viewport.canvasSize;
  const scaleY = height / viewport.canvasSize;
  const sx = (x: number) => Math.round(x * scaleX);
  const sy = (y: number) => Math.round(y * scaleY);
  const sr = (r: number) => r * ((scaleX + scaleY) / 2);

  const solidAt = (x: number, y: number): boolean => {
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    return rgba[(y * width + x) * 4 + 3] >= 128;
  };

  // Back side direction in screen X (`facing === 'right'` => back is toward `-X`, front is `+X`).
  const backDirX = rigProfile.facing === 'left' ? 1 : -1;
  const headCx = sx((j.head[0] + j.headTop[0]) / 2);
  const headCy = sy(j.head[1]);
  const headTopY = sy(j.headTop[1]);
  const neckY = sy(j.neck[1]);
  const chestY = sy(j.chest[1]);
  const pelvisY = sy(j.pelvis[1]);
  const kneeY = sy((j.lKnee[1] + j.rKnee[1]) / 2);
  const ankleY = sy((j.lAnkle[1] + j.rAnkle[1]) / 2);
  const headR = sr(j.headRadiusPx);
  const torsoR = sr(j.torsoRadiusPx);
  const limbR = sr(j.limbRadiusPx);
  const spineMidX = (sx(j.neck[0]) + sx(j.chest[0]) + sx(j.pelvis[0])) / 3;

  // Full arm capsule + hanging wide-sleeve exclusion so raised arms & flowing wide sleeves are NEVER misread as long back hair or waist ribbons!
  const armSegsPx: Array<[[number, number], [number, number]]> = [
    [[sx(j.lShoulder[0]), sy(j.lShoulder[1])], [sx(j.lElbow[0]), sy(j.lElbow[1])]],
    [[sx(j.lElbow[0]), sy(j.lElbow[1])], [sx(j.lWrist[0]), sy(j.lWrist[1])]],
    [[sx(j.lWrist[0]), sy(j.lWrist[1])], [sx(j.lHandTip[0]), sy(j.lHandTip[1])]],
    [[sx(j.rShoulder[0]), sy(j.rShoulder[1])], [sx(j.rElbow[0]), sy(j.rElbow[1])]],
    [[sx(j.rElbow[0]), sy(j.rElbow[1])], [sx(j.rWrist[0]), sy(j.rWrist[1])]],
    [[sx(j.rWrist[0]), sy(j.rWrist[1])], [sx(j.rHandTip[0]), sy(j.rHandTip[1])]],
  ];
  const isOnArmCapsule = (x: number, y: number, padScale = 1.95): boolean => (
    armSegsPx.some(([a, b]) => pointToSegDist2D(x, y, a, b) <= limbR * padScale)
  );
  const isInHangingSleeveZone = (x: number, y: number): boolean => {
    if (Math.abs(x - spineMidX) <= torsoR * 2.35) return false;
    for (const [a, b] of [armSegsPx[1], armSegsPx[4]]) {
      const xMin = Math.min(a[0], b[0]) - limbR * 1.75;
      const xMax = Math.max(a[0], b[0]) + limbR * 1.75;
      if (x < xMin || x > xMax) continue;
      const dx = b[0] - a[0];
      const t = Math.abs(dx) > 2 ? Math.max(0, Math.min(1, (x - a[0]) / dx)) : 0.5;
      const armY = a[1] + (b[1] - a[1]) * t;
      if (y >= armY + limbR * 0.8 && y <= armY + torsoR * 4.0) return true;
    }
    return false;
  };

  // Sample crown hair palette from the top of the head so white sleeves / contrasting cloaks are distinguished from true long hair!
  const crownSamples: Array<[number, number, number]> = [];
  const cY0 = Math.max(0, Math.round(headTopY - headR * 0.55));
  const cY1 = Math.min(height - 1, Math.round(headCy - headR * 0.12));
  const cX0 = Math.max(0, Math.round(headCx - headR * 0.95));
  const cX1 = Math.min(width - 1, Math.round(headCx + headR * 0.95));
  const cStep = Math.max(2, Math.round(headR / 10));
  for (let y = cY0; y <= cY1; y += cStep) {
    for (let x = cX0; x <= cX1; x += cStep) {
      if (!solidAt(x, y)) continue;
      const at = (y * width + x) * 4;
      crownSamples.push([rgba[at], rgba[at + 1], rgba[at + 2]]);
    }
  }
  const matchesCrownHairColor = (x: number, y: number): boolean => {
    if (crownSamples.length < 6) return true;
    const at = (y * width + x) * 4;
    const r = rgba[at], g = rgba[at + 1], b = rgba[at + 2];
    let bestSq = Infinity;
    for (let i = 0; i < crownSamples.length; i += 1) {
      const dr = r - crownSamples[i][0];
      const dg = g - crownSamples[i][1];
      const db = b - crownSamples[i][2];
      const sq = dr * dr + dg * dg + db * db;
      if (sq < bestSq) bestSq = sq;
    }
    return bestSq <= 68 * 68;
  };

  // 1. Trace dorsal long back hair / cape strictly BEHIND the torso/waist envelope with vertical continuity & arm/sleeve exclusion!
  //    Short hair, bob hair, and twin-bun updos stop above/at the shoulder line and belong 100% inside `HEAD` (never `BACK HAIR`).
  const shoulderLineY = Math.max(neckY, Math.min(sy(j.lShoulder[1]), sy(j.rShoulder[1])));
  const dorsalXNear = Math.round(spineMidX + backDirX * Math.max(torsoR * 1.38, headR * 0.72));
  const dorsalXFar = Math.round(spineMidX + backDirX * (headR * 1.6 + torsoR * 1.9));
  const dXStart = Math.max(0, Math.min(dorsalXNear, dorsalXFar));
  const dXEnd = Math.min(width - 1, Math.max(dorsalXNear, dorsalXFar));
  const yHair0 = Math.max(0, Math.round(neckY - headR * 0.2));
  const yHair1 = Math.min(height - 1, Math.round(Math.max(pelvisY + torsoR * 1.35, kneeY)));
  const maxGapRows = Math.max(8, Math.round(limbR * 0.55));

  let dorsalAnyPixels = 0;
  let dorsalHairPixels = 0;
  let belowShoulderHairPixels = 0;
  let bhMinX = width, bhMinY = height, bhMaxX = -1, bhMaxY = -1;
  let cpMinX = width, cpMinY = height, cpMaxX = -1, cpMaxY = -1;
  let emptyHairRowsBelowShoulder = 0;
  let hairTraceStopped = false;

  for (let y = yHair0; y <= yHair1; y += 1) {
    let rowHair = 0;
    for (let x = dXStart; x <= dXEnd; x += 1) {
      if (!solidAt(x, y)) continue;
      if (isOnArmCapsule(x, y) || isInHangingSleeveZone(x, y)) continue;

      dorsalAnyPixels += 1;
      if (x < cpMinX) cpMinX = x;
      if (y < cpMinY) cpMinY = y;
      if (x > cpMaxX) cpMaxX = x;
      if (y > cpMaxY) cpMaxY = y;

      if (!hairTraceStopped && matchesCrownHairColor(x, y)) {
        rowHair += 1;
        dorsalHairPixels += 1;
        if (y > shoulderLineY + limbR * 0.45) {
          belowShoulderHairPixels += 1;
        }
        if (x < bhMinX) bhMinX = x;
        if (y < bhMinY) bhMinY = y;
        if (x > bhMaxX) bhMaxX = x;
        if (y > bhMaxY) bhMaxY = y;
      }
    }
    if (!hairTraceStopped && y > shoulderLineY) {
      if (rowHair >= 3) {
        emptyHairRowsBelowShoulder = 0;
      } else {
        emptyHairRowsBelowShoulder += 1;
        if (emptyHairRowsBelowShoulder >= maxGapRows) {
          hairTraceStopped = true;
        }
      }
    }
  }

  const minAppendageArea = Math.round(torsoR * torsoR * 0.45);
  const promptText = options.userPrompt ?? '';
  const promptAsksCape = /披风|斗篷|翅膀|羽翼|cape|cloak|wing/iu.test(promptText);
  const promptAsksHair = /长发|披肩发|及腰|长马尾|双马尾|long\s*hair|ponytail/iu.test(promptText);
  const promptAsksShortHair = /短发|齐耳|丸子头|盘发|short\s*hair|bob\s*hair|updo/iu.test(promptText);

  const hasVerifiedLongBackHair = bhMaxY >= chestY + torsoR * 1.15 && belowShoulderHairPixels >= minAppendageArea;

  let hasCape: boolean;
  if (typeof options.vlmHint?.hasCape === 'boolean') {
    hasCape = options.vlmHint.hasCape || promptAsksCape;
  } else {
    hasCape = promptAsksCape && dorsalAnyPixels >= minAppendageArea * 0.5;
  }

  let hasBackHair: boolean;
  if (typeof options.vlmHint?.hasBackHair === 'boolean') {
    hasBackHair = options.vlmHint.hasBackHair || (promptAsksHair && !promptAsksShortHair);
  } else if (promptAsksShortHair && !promptAsksHair) {
    hasBackHair = false;
  } else {
    hasBackHair = (!hasCape && hasVerifiedLongBackHair)
      || (promptAsksHair && (dorsalHairPixels >= minAppendageArea * 0.35 || dorsalAnyPixels >= minAppendageArea * 0.35));
  }

  const backHairBounds = bhMaxX >= bhMinX
    ? makeBox(
      Math.max(0, Math.round(bhMinX / scaleX - j.headRadiusPx * 0.35)),
      Math.max(0, Math.round(bhMinY / scaleY - j.headRadiusPx * 0.45)),
      Math.min(viewport.canvasSize - 1, Math.round(bhMaxX / scaleX + j.torsoRadiusPx * 0.5)),
      Math.min(viewport.canvasSize - 1, Math.round(bhMaxY / scaleY + 8)),
    )
    : undefined;
  const capeBounds = cpMaxX >= cpMinX
    ? makeBox(
      Math.max(0, Math.round(cpMinX / scaleX - j.torsoRadiusPx * 0.4)),
      Math.max(0, Math.round(cpMinY / scaleY - j.torsoRadiusPx * 0.3)),
      Math.min(viewport.canvasSize - 1, Math.round(cpMaxX / scaleX + j.torsoRadiusPx * 0.6)),
      Math.min(viewport.canvasSize - 1, Math.round(cpMaxY / scaleY + 12)),
    )
    : undefined;

  // 2. Check Lower Garment Kind (`one_piece_skirt` vs `robe_hem` vs `split_pants`) by measuring inter-leg midline opacity!
  const legMidX0 = Math.round(Math.min(sx(j.lKnee[0]), sx(j.rKnee[0]), sx(j.pelvis[0]) - limbR * 0.5));
  const legMidX1 = Math.round(Math.max(sx(j.lKnee[0]), sx(j.rKnee[0]), sx(j.pelvis[0]) + limbR * 0.5));
  const yValley0 = Math.max(0, Math.round(pelvisY + (kneeY - pelvisY) * 0.35));
  const yValley1 = Math.min(height - 1, Math.round(kneeY + (ankleY - kneeY) * 0.55));
  let valleySamples = 0;
  let valleyOpaque = 0;
  const centerX = Math.round((legMidX0 + legMidX1) / 2);
  const halfProbe = Math.max(3, Math.round((legMidX1 - legMidX0) * 0.22));
  for (let y = yValley0; y <= yValley1; y += 2) {
    for (let x = centerX - halfProbe; x <= centerX + halfProbe; x += 2) {
      valleySamples += 1;
      if (solidAt(x, y)) valleyOpaque += 1;
    }
  }
  const valleyFillShare = valleySamples > 0 ? valleyOpaque / valleySamples : 0;
  let lowerGarmentKind: LowerGarmentKind = options.vlmHint?.lowerGarment
    ?? (/长裙|连衣裙|百褶裙|裙|gown|dress|skirt/iu.test(promptText)
      ? 'one_piece_skirt'
      : valleyFillShare >= 0.68
        ? 'one_piece_skirt'
        : valleyFillShare >= 0.42
          ? 'robe_hem'
          : 'split_pants');

  // Measure full skirt bounding box (`pelvisY - torsoR*0.3 .. ankleY + limbR`) within an A-line trapezoid so outer wide sleeves stay cleanly excluded!
  let skirtPoseBounds: ScreenBox | undefined;
  if (lowerGarmentKind !== 'split_pants') {
    let skMinX = width, skMaxX = -1, skMaxY = pelvisY;
    const skY0 = Math.max(0, Math.round(pelvisY - torsoR * 0.35));
    const skY1 = Math.min(height - 1, Math.round(ankleY + limbR * 0.9));
    const skirtSpanY = Math.max(24, sy(j.groundY) - pelvisY);
    const pelvisCx = sx(j.pelvis[0]);
    for (let y = skY0; y <= skY1; y += 2) {
      const tDown = Math.max(0, Math.min(1, (y - pelvisY) / skirtSpanY));
      const maxSkirtHalfW = torsoR * (1.45 + 3.6 * tDown);
      const xStart = Math.max(0, Math.floor(pelvisCx - maxSkirtHalfW));
      const xEnd = Math.min(width - 1, Math.ceil(pelvisCx + maxSkirtHalfW));
      for (let x = xStart; x <= xEnd; x += 2) {
        if (!solidAt(x, y)) continue;
        if (isOnArmCapsule(x, y, 1.5)) continue;
        if (x < skMinX) skMinX = x;
        if (x > skMaxX) skMaxX = x;
        if (y > skMaxY) skMaxY = y;
      }
    }
    if (skMaxX > skMinX) {
      skirtPoseBounds = makeBox(
        Math.max(0, Math.round(skMinX / scaleX)),
        Math.max(0, Math.round(skY0 / scaleY)),
        Math.min(viewport.canvasSize - 1, Math.round(skMaxX / scaleX)),
        Math.min(viewport.canvasSize - 1, Math.round(skMaxY / scaleY)),
      );
    }
  }

  // 3. Check lateral flowing Ribbons / Sashes extending OUTSIDE thigh/skirt envelope (`pelvisY - torsoR*0.4 .. ankleY`)
  const skirtMarginMul = lowerGarmentKind === 'split_pants' ? 1.35 : 1.75;
  const bodyCoreLeft = Math.min(sx(j.pelvis[0]) - torsoR * skirtMarginMul, sx(j.lKnee[0]) - limbR * 2.0, sx(j.rKnee[0]) - limbR * 2.0);
  const bodyCoreRight = Math.max(sx(j.pelvis[0]) + torsoR * skirtMarginMul, sx(j.lKnee[0]) + limbR * 2.0, sx(j.rKnee[0]) + limbR * 2.0);
  const promptAsksRibbon = /飘带|绶带|缎带|丝带|ribbon|sash/iu.test(promptText);
  const ribbons: CrossStructureRibbonSpec[] = [];

  const scanLateralRibbon = (side: 'left' | 'right') => {
    let count = 0;
    let upperCount = 0;
    let gapRowsAtMid = 0;
    let rMinX = width, rMinY = height, rMaxX = -1, rMaxY = -1;
    const ry0 = Math.max(0, Math.round(pelvisY - torsoR * 0.4));
    const ry1 = Math.min(height - 1, Math.round(ankleY + limbR * 1.2));
    const midThighY = Math.round((pelvisY + kneeY) / 2);
    for (let y = ry0; y <= ry1; y += 1) {
      const x0 = side === 'left' ? 0 : Math.min(width - 1, Math.round(bodyCoreRight));
      const x1 = side === 'left' ? Math.max(0, Math.round(bodyCoreLeft)) : width - 1;
      // Check if there is an open background air gap right at the skirt boundary (true floating ribbon vs solid flared skirt!)
      if (lowerGarmentKind !== 'split_pants' && Math.abs(y - midThighY) <= Math.round(torsoR * 0.5)) {
        const probeX = side === 'left' ? Math.round(bodyCoreLeft + torsoR * 0.15) : Math.round(bodyCoreRight - torsoR * 0.15);
        if (!solidAt(probeX, y)) gapRowsAtMid += 1;
      }
      for (let x = x0; x <= x1; x += 1) {
        // Skip pixels on outstretched arms & hanging wide sleeves so sleeves aren't misread as waist ribbons.
        if (isOnArmCapsule(x, y, 2.0) || isInHangingSleeveZone(x, y)) continue;
        if (solidAt(x, y)) {
          count += 1;
          if (y <= kneeY) upperCount += 1;
          if (x < rMinX) rMinX = x;
          if (y < rMinY) rMinY = y;
          if (x > rMaxX) rMaxX = x;
          if (y > rMaxY) rMaxY = y;
        }
      }
    }
    // On skirted characters, require either explicit VLM/prompt confirmation OR an actual waist-level detached ribbon strand (not just bottom skirt flare)!
    const hasDetachedOrExplicitRibbon = lowerGarmentKind === 'split_pants'
      || Boolean(options.vlmHint?.ribbonCount && options.vlmHint.ribbonCount > 0)
      || promptAsksRibbon
      || (upperCount >= Math.round(limbR * limbR * 0.9) && gapRowsAtMid >= 4);
    if (hasDetachedOrExplicitRibbon && count >= Math.round(limbR * limbR * 1.4) && rMaxY - rMinY >= limbR * 2.2) {
      const poseBounds = makeBox(
        Math.max(0, Math.round(rMinX / scaleX)),
        Math.max(0, Math.round(rMinY / scaleY)),
        Math.min(viewport.canvasSize - 1, Math.round(rMaxX / scaleX)),
        Math.min(viewport.canvasSize - 1, Math.round(rMaxY / scaleY)),
      );
      // Always anchor waist ribbons directly to the left/right hip socket on `pelvis` (never floating far out on a cape hem lever arm!).
      const anchorPose: [number, number] = [
        j.pelvis[0] + (side === 'left' ? -1 : 1) * j.torsoRadiusPx * 0.52,
        j.pelvis[1],
      ];
      const rawTipX = side === 'left' ? poseBounds.minX + 6 : poseBounds.maxX - 6;
      const maxLateralReach = j.torsoRadiusPx * 3.4;
      const clampedTipX = side === 'left'
        ? Math.max(anchorPose[0] - maxLateralReach, rawTipX)
        : Math.min(anchorPose[0] + maxLateralReach, rawTipX);
      const clampedTipY = Math.min(j.groundY - 4, poseBounds.maxY - 4);
      const tipPose: [number, number] = [
        clampedTipX,
        Math.max(anchorPose[1] + j.limbRadiusPx * 2, clampedTipY),
      ];
      ribbons.push({
        id: side === 'left' ? 'ext_ribbon_L' : 'ext_ribbon_R',
        side,
        poseBounds,
        anchorPose,
        tipPose,
        anchorWorld: viewport.toWorld(anchorPose[0], anchorPose[1]),
        tipWorld: viewport.toWorld(tipPose[0], tipPose[1]),
      });
    }
  };
  scanLateralRibbon('left');
  scanLateralRibbon('right');

  // If VLM or prompt explicitly notes flowing ribbons while pose arms tucked them slightly closer, ensure at least 1 ribbon spec.
  if (ribbons.length === 0 && ((options.vlmHint?.ribbonCount ?? 0) > 0 || /飘带|绶带|缎带|丝带|ribbon|sash/iu.test(promptText))) {
    const side: 'left' | 'right' = backDirX < 0 ? 'left' : 'right';
    const ax = j.pelvis[0] + backDirX * j.torsoRadiusPx * 0.6;
    const ay = j.pelvis[1];
    const tx = ax + backDirX * j.torsoRadiusPx * 1.8;
    const ty = Math.min(viewport.canvasSize - 24, j.lAnkle[1]);
    ribbons.push({
      id: side === 'left' ? 'ext_ribbon_L' : 'ext_ribbon_R',
      side,
      poseBounds: makeBox(Math.round(Math.min(ax, tx) - 18), Math.round(ay - 10), Math.round(Math.max(ax, tx) + 18), Math.round(ty)),
      anchorPose: [ax, ay],
      tipPose: [tx, ty],
      anchorWorld: viewport.toWorld(ax, ay),
      tipWorld: viewport.toWorld(tx, ty),
    });
  }

  // 4. Check wide sleeves around forearm midpoints.
  const checkForearmThickness = (el: [number, number], wr: [number, number]): number => {
    const mx = sx((el[0] + wr[0]) / 2);
    const my = sy((el[1] + wr[1]) / 2);
    let span = 0;
    for (let dy = -Math.round(limbR * 3); dy <= Math.round(limbR * 3); dy += 1) {
      if (solidAt(mx, my + dy)) span += 1;
    }
    return span;
  };
  const maxSleeveSpan = Math.max(checkForearmThickness(j.lElbow, j.lWrist), checkForearmThickness(j.rElbow, j.rWrist));
  const wideSleeves = Boolean(options.vlmHint?.wideSleeves)
    || /宽袖|广袖|大袖|水袖|wide\s*sleeve/iu.test(promptText)
    || maxSleeveSpan > limbR * 3.8;

  const hasTemplateWeapon = (rigProfile.anchors.weaponGroups?.length ?? 0) > 0;
  const needsNewWeapon = Boolean(options.hasWeaponReference) && hasTemplateWeapon;

  return {
    hasBackHair,
    ...(hasBackHair && backHairBounds ? { backHairPoseBounds: backHairBounds } : {}),
    hasCape,
    ...(hasCape && capeBounds ? { capePoseBounds: capeBounds } : {}),
    ribbonCount: ribbons.length,
    ribbons,
    lowerGarmentKind,
    ...(skirtPoseBounds ? { skirtPoseBounds } : {}),
    wideSleeves,
    needsNewWeapon,
  };
}

/**
 * Deterministic offline stand-in for Step 2 (`reskin-pose-master`) on Neutral Studio Gray (`#808080`),
 * supporting optional cross-structure features (waist-length back hair, one-piece skirt, left/right ribbons, wide sleeves)
 * for full offline end-to-end tests.
 */
export function fakePoseMasterFromMannequin(
  viewport: RigViewport,
  characterRef: RgbaImage,
  backgroundHex = STUDIO_MID_GRAY_HEX,
  features: {
    longBackHair?: boolean;
    onePieceSkirt?: boolean;
    ribbons?: boolean;
    wideSleeves?: boolean;
    cape?: boolean;
  } = {},
): RgbaImage {
  const bg = parseHexColor(backgroundHex);
  const out = createImage(viewport.canvasSize, viewport.canvasSize, [...bg, 255]);

  // Sample primary & accent palette from `characterRef`
  let rSum = 0, gSum = 0, bSum = 0, n = 0;
  for (let i = 0; i < characterRef.rgba.length; i += 16) {
    if (characterRef.rgba[i + 3] >= 128) {
      rSum += characterRef.rgba[i];
      gSum += characterRef.rgba[i + 1];
      bSum += characterRef.rgba[i + 2];
      n += 1;
    }
  }
  const primary: [number, number, number] = n
    ? [Math.max(36, Math.round(rSum / n)), Math.max(36, Math.round(gSum / n)), Math.max(48, Math.round(bSum / n))]
    : [168, 56, 78];
  const accent: [number, number, number] = [
    Math.min(245, primary[0] + 45),
    Math.min(245, Math.max(40, primary[1] + 25)),
    Math.min(245, primary[2] + 55),
  ];
  const hairRgb: [number, number, number] = [32, 28, 44];
  const skinRgb: [number, number, number] = [242, 204, 182];
  const darkRim: [number, number, number] = [22, 18, 28];

  const j = viewport.joints;
  const tr = j.torsoRadiusPx;
  const lr = j.limbRadiusPx;
  const hr = j.headRadiusPx;
  const backDir = viewport.facing === 'left' ? 1 : viewport.facing === 'right' ? -1 : (j.head[0] >= j.neck[0] ? -1 : 1);

  // Optional flowing cape or waist-length back hair behind torso
  if (features.cape) {
    drawShadedCapsule(
      out,
      [j.chest[0] + backDir * tr * 0.4, j.chest[1]],
      [j.pelvis[0] + backDir * tr * 2.2, Math.min(viewport.canvasSize - 24, j.lAnkle[1] - lr * 0.4)],
      tr * 0.9,
      tr * 1.45,
      [Math.max(24, primary[0] - 35), Math.max(24, primary[1] - 35), Math.max(30, primary[2] - 20)],
      darkRim,
    );
  }
  if (features.longBackHair) {
    drawShadedCapsule(
      out,
      [j.head[0] + backDir * hr * 0.4, j.head[1]],
      [j.pelvis[0] + backDir * tr * 1.75, j.pelvis[1] + tr * 0.7],
      hr * 0.78,
      hr * 0.52,
      hairRgb,
      darkRim,
    );
  }

  // Optional lateral flowing waist ribbons
  if (features.ribbons) {
    drawShadedCapsule(
      out,
      [j.pelvis[0] - tr * 0.8, j.pelvis[1]],
      [j.pelvis[0] - tr * 2.4, Math.min(viewport.canvasSize - 20, j.lAnkle[1])],
      lr * 0.62,
      lr * 0.48,
      accent,
      darkRim,
    );
    drawShadedCapsule(
      out,
      [j.pelvis[0] + tr * 0.8, j.pelvis[1]],
      [j.pelvis[0] + tr * 2.4, Math.min(viewport.canvasSize - 20, j.rAnkle[1])],
      lr * 0.62,
      lr * 0.48,
      accent,
      darkRim,
    );
  }

  // Legs & boots
  for (const [hip, kn, an, toe] of [[j.lHip, j.lKnee, j.lAnkle, j.lToe], [j.rHip, j.rKnee, j.rAnkle, j.rToe]] as const) {
    drawShadedCapsule(out, hip, kn, lr * 1.25, lr * 1.0, primary, darkRim);
    drawShadedCapsule(out, kn, an, lr * 0.98, lr * 0.82, [54, 48, 64], darkRim);
    drawShadedCapsule(out, an, toe, lr * 0.85, lr * 0.70, [42, 36, 48], darkRim);
  }

  // Optional unbroken one-piece skirt spanning waist -> mid-shin across both legs!
  if (features.onePieceSkirt) {
    const skirtBottomY = (j.lKnee[1] + j.rKnee[1]) * 0.3 + (j.lAnkle[1] + j.rAnkle[1]) * 0.35;
    const midFootX = (j.lAnkle[0] + j.rAnkle[0]) / 2;
    drawShadedCapsule(out, j.pelvis, [midFootX, skirtBottomY], tr * 1.08, tr * 1.65, primary, darkRim);
  }

  // Torso & arms
  drawShadedCapsule(out, j.pelvis, j.chest, tr * 0.98, tr * 1.12, primary, darkRim);
  const sleeveMul = features.wideSleeves ? 1.85 : 1.05;
  for (const [sh, el, wr, tip] of [[j.lShoulder, j.lElbow, j.lWrist, j.lHandTip], [j.rShoulder, j.rElbow, j.rWrist, j.rHandTip]] as const) {
    drawShadedCapsule(out, sh, el, lr * 1.1, lr * sleeveMul, accent, darkRim);
    drawShadedCapsule(out, el, wr, lr * sleeveMul, lr * (features.wideSleeves ? 1.65 : 0.82), accent, darkRim);
    drawShadedCapsule(out, wr, tip, lr * 0.75, lr * 0.62, skinRgb, darkRim);
  }

  // Neck, face & front hair
  drawShadedCapsule(out, j.chest, j.neck, lr * 0.82, lr * 0.76, skinRgb, darkRim);
  const headMid: [number, number] = [(j.head[0] + j.headTop[0]) / 2, (j.head[1] + j.headTop[1]) / 2];
  drawShadedCapsule(out, [headMid[0] + backDir * hr * 0.16, headMid[1] - hr * 0.25], [headMid[0] + backDir * hr * 0.12, headMid[1] + hr * 0.15], hr * 0.96, hr * 0.88, hairRgb, darkRim);
  drawShadedCapsule(out, [headMid[0] - backDir * hr * 0.24, headMid[1] + hr * 0.06], [headMid[0] - backDir * hr * 0.26, headMid[1] + hr * 0.24], hr * 0.72, hr * 0.68, skinRgb, darkRim);

  return out;
}

function rasterizeTexturedTriangle(
  guide: RgbaImage,
  slotAt: Uint16Array,
  slotId1Based: number,
  p0: [number, number],
  p1: [number, number],
  p2: [number, number],
  uv0: [number, number],
  uv1: [number, number],
  uv2: [number, number],
  tex: RgbaImage,
): void {
  const denom = (p1[1] - p2[1]) * (p0[0] - p2[0]) + (p2[0] - p1[0]) * (p0[1] - p2[1]);
  if (Math.abs(denom) < 1e-4) return;
  const invDenom = 1 / denom;
  const minX = Math.max(0, Math.floor(Math.min(p0[0], p1[0], p2[0])));
  const maxX = Math.min(guide.width - 1, Math.ceil(Math.max(p0[0], p1[0], p2[0])));
  const minY = Math.max(0, Math.floor(Math.min(p0[1], p1[1], p2[1])));
  const maxY = Math.min(guide.height - 1, Math.ceil(Math.max(p0[1], p1[1], p2[1])));

  for (let y = minY; y <= maxY; y += 1) {
    const py = y + 0.5;
    const row = y * guide.width;
    for (let x = minX; x <= maxX; x += 1) {
      const px = x + 0.5;
      const w0 = ((p1[1] - p2[1]) * (px - p2[0]) + (p2[0] - p1[0]) * (py - p2[1])) * invDenom;
      if (w0 < -1e-4) continue;
      const w1 = ((p2[1] - p0[1]) * (px - p2[0]) + (p0[0] - p2[0]) * (py - p2[1])) * invDenom;
      if (w1 < -1e-4) continue;
      const w2 = 1 - w0 - w1;
      if (w2 < -1e-4) continue;
      const tx = Math.max(0, Math.min(tex.width - 1, Math.floor(w0 * uv0[0] + w1 * uv1[0] + w2 * uv2[0])));
      const ty = Math.max(0, Math.min(tex.height - 1, Math.floor(w0 * uv0[1] + w1 * uv1[1] + w2 * uv2[1])));
      const sIdx = (ty * tex.width + tx) * 4;
      if (tex.rgba[sIdx + 3] < 128) continue;
      const dIdx = (row + x) * 4;
      guide.rgba[dIdx] = tex.rgba[sIdx];
      guide.rgba[dIdx + 1] = tex.rgba[sIdx + 1];
      guide.rgba[dIdx + 2] = tex.rgba[sIdx + 2];
      guide.rgba[dIdx + 3] = 255;
      slotAt[row + x] = slotId1Based;
    }
  }
}

/**
 * Pure-CPU `PoseFrame` builder aligned 1:1 with `computeRigViewport` (zero WebGL dependency).
 * Rasterizes the template's active idle non-weapon attachments in draw order onto `(guide, slotAt)`
 * and reports the set of active idle `isHead` regions.
 */
export function buildRigPoseFrame(
  template: StaticTemplate,
  doc: SkelDoc,
  originals: ReadonlyMap<string, RgbaImage>,
  options: {
    rigProfile?: TemplateRigProfile;
    viewport?: RigViewport;
    trackViewport?: CanonicalTrackViewport;
    framing?: FramingMode;
    canvasSize?: number;
    padding?: number;
    hiddenSlotIndices?: ReadonlySet<number> | readonly number[];
    visibleSlotIndices?: ReadonlySet<number> | readonly number[];
    animationName?: string;
    referenceTime?: number;
    samplingMode?: AnimationSamplingMode;
  } = {},
): { frame: PoseFrame; viewport: RigViewport; activeHeadRegions: Set<string> } {
  const profile = options.rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const rawCanvasSize = options.trackViewport?.canvasWidth ?? options.canvasSize ?? POSE_MASTER_DEFAULT_SIZE;
  const padding = options.trackViewport?.padding ?? options.padding ?? 48;
  const hidden = options.hiddenSlotIndices
    ? new Set<number>(options.hiddenSlotIndices)
    : options.framing === 'visible-slots'
      ? new Set<number>(protagonistHiddenSlots(template, doc, profile))
      : new Set<number>(weaponSlots(template, doc));
  const viewport = options.viewport ?? computeRigViewport(
    template,
    doc,
    profile,
    rawCanvasSize,
    padding,
    undefined,
    {
      framing: options.framing,
      hiddenSlotIndices: options.hiddenSlotIndices,
      visibleSlotIndices: options.visibleSlotIndices,
      trackViewport: options.trackViewport,
      originals,
      animationName: options.animationName,
      referenceTime: options.referenceTime,
      samplingMode: options.samplingMode,
    },
  );
  const canvasSize = viewport.canvasSize;
  const idleName = options.animationName ?? profile.idleAnimation;
  const refTime = options.referenceTime ?? profile.idleReferenceTime;
  const samplingMode: AnimationSamplingMode = options.samplingMode
    ?? (doc.animations.some((a) => a.name === idleName) ? 'continuous' : 'setup_pose');
  const pose = samplingMode !== 'setup_pose' && doc.animations.some((a) => a.name === idleName)
    ? (options.samplingMode
      ? evaluateSampledPose(doc, { animation: idleName, sourceTimeSeconds: refTime, samplingMode }).pose
      : evaluateAnimationPose(doc, idleName, refTime))
    : null;
  const bones = pose ? [...pose.bones] : evaluateSetupWorldTransforms(doc);

  const rawActive: Array<{ slot: number; attachment: string }> = pose
    ? pose.activeSlots
    : doc.slots.flatMap((slot, idx) => {
      const name = refString(doc, slot.attachment);
      return name ? [{ slot: idx, attachment: name }] : [];
    });
  const allowedVisible = options.visibleSlotIndices ? new Set<number>(options.visibleSlotIndices) : null;
  const active = rawActive.filter((entry) => !hidden.has(entry.slot) && (!allowedVisible || allowedVisible.has(entry.slot)));
  const activeBySlot = new Map(active.map((entry) => [entry.slot, entry.attachment]));

  const guide = createImage(canvasSize, canvasSize);
  const slotAt = new Uint16Array(canvasSize * canvasSize);
  const activeHeadRegions = new Set<string>();
  const skin = doc.skins[0];

  if (skin) {
    const orderedSlots = pose ? pose.drawOrder : doc.slots.map((_, idx) => idx);
    for (const slotIdx of orderedSlots) {
      const wanted = activeBySlot.get(slotIdx);
      if (!wanted) continue;
      const slotAlpha = pose?.slotAlphas?.[slotIdx] ?? 1;
      if (slotAlpha <= 1e-3) continue;
      const group = skin.slots.find((g) => g.slot === slotIdx);
      if (!group) continue;
      const entry = group.entries.find(({ key, attachment }) => {
        const keyStr = attachmentName(doc, key, attachment);
        const pathStr = (attachment.type === 'region' || attachment.type === 'mesh' || attachment.type === 'linkedmesh')
          ? attachmentPath(doc, key, attachment)
          : null;
        return keyStr === wanted || pathStr === wanted;
      });
      if (!entry) continue;
      const att = entry.attachment;
      if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
      const regionName = attachmentPath(doc, entry.key, att);
      if (!regionName) continue;
      if (isHead(template, regionName)) activeHeadRegions.add(regionName);
      const tex = originals.get(regionName);
      if (!tex) continue;
      const slotBone = doc.slots[slotIdx]?.bone ?? 0;
      const bw = bones[slotBone];
      if (!bw) continue;

      if (att.type === 'region') {
        const hw = (att.width * att.scaleX) / 2;
        const hh = (att.height * att.scaleY) / 2;
        const rad = (att.rotation * Math.PI) / 180;
        const cos = Math.cos(rad);
        const sin = Math.sin(rad);
        const cornerScreen = ([lx0, ly0]: [number, number]): [number, number] => {
          const lx = att.x + lx0 * cos - ly0 * sin;
          const ly = att.y + lx0 * sin + ly0 * cos;
          return viewport.toImage(bw.a * lx + bw.b * ly + bw.worldX, bw.c * lx + bw.d * ly + bw.worldY);
        };
        const pTL = cornerScreen([-hw, hh]);
        const pTR = cornerScreen([hw, hh]);
        const pBR = cornerScreen([hw, -hh]);
        const pBL = cornerScreen([-hw, -hh]);
        const uvTL: [number, number] = [0, 0];
        const uvTR: [number, number] = [tex.width, 0];
        const uvBR: [number, number] = [tex.width, tex.height];
        const uvBL: [number, number] = [0, tex.height];
        rasterizeTexturedTriangle(guide, slotAt, slotIdx + 1, pTL, pTR, pBR, uvTL, uvTR, uvBR, tex);
        rasterizeTexturedTriangle(guide, slotAt, slotIdx + 1, pTL, pBR, pBL, uvTL, uvBR, uvBL, tex);
      } else {
        const parentInfo = att.type === 'linkedmesh' ? resolveLinkedMeshParent(doc, slotIdx, 0, att) : null;
        const mesh = att.type === 'mesh' ? att : parentInfo?.mesh ?? null;
        if (!mesh) continue;
        const deformOffsets = (pose ? getPoseAttachmentDeform(doc, pose, slotIdx, wanted) : null)
          ?? firstDeform(doc, idleName, 0, slotIdx, entry.key)
          ?? (att.type === 'linkedmesh' && att.inheritDeform && parentInfo
            ? firstDeform(doc, idleName, parentInfo.skinIndex, slotIdx, parentInfo.key)
            : null);
        const screenPts = meshWorldPoints(mesh, slotBone, bones, deformOffsets)
          .map(([wx, wy]) => viewport.toImage(wx, wy));
        const uvs = screenPts.map((_, idx): [number, number] => [
          mesh.uvs[idx * 2] * tex.width,
          mesh.uvs[idx * 2 + 1] * tex.height,
        ]);
        const tris = mesh.triangles;
        for (let t = 0; t + 2 < tris.length; t += 3) {
          const i0 = tris[t], i1 = tris[t + 1], i2 = tris[t + 2];
          if (!screenPts[i0] || !screenPts[i1] || !screenPts[i2]) continue;
          rasterizeTexturedTriangle(
            guide, slotAt, slotIdx + 1,
            screenPts[i0], screenPts[i1], screenPts[i2],
            uvs[i0], uvs[i1], uvs[i2],
            tex,
          );
        }
      }
    }
  }

  return {
    frame: {
      guide,
      slotAt,
      active,
      bones,
      worldToImage: viewport.worldToImage,
      animation: idleName,
      timeSeconds: refTime,
      ...(options.samplingMode ? { samplingMode: options.samplingMode } : {}),
      ...(pose ? { deforms: pose.deforms } : {}),
    },
    viewport,
    activeHeadRegions,
  };
}

const HEAD_FACIAL_OR_HAIR_REGION_RE =
  /(?:^|[_/])(?:yan(?:zhu|jing)?|eye|zui|mouth|mei(?:mao)?|brow|biao\d*|lian|face|fa\d*|hair|toufa|bianzi|mawei|liuhai|huzi|beard|mao\d*|hat|guan|crown|jiao|horn|mianju|mask|erhuan|ershi|fashi|toushi|earring|zhui\d*)/iu;

/**
 * Returns sorted Spine slot indices carrying the template's head, facial switch features, hair, beard, horns,
 * crown, or mask so AI pose/sheet guides can hide 100% of the template character's facial features while
 * keeping every body, limb, hand, foot, and costume-pose slot intact.
 */
export function poseGuideHeadHiddenSlots(
  template: StaticTemplate,
  doc: SkelDoc,
  rigProfile?: TemplateRigProfile,
): number[] {
  const profile = rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const lanes = new Map(classifyParts(template).map((part) => [part.regionName, part.lane]));
  const cb = profile.coreBones;
  const bodyStopBones = new Set<number>(
    [
      0,
      cb.root,
      cb.pelvis,
      cb.torso,
      cb.chest,
      cb.neck,
      cb.mountRoot,
      cb.lUpperArm,
      cb.lForearm,
      cb.lHand,
      cb.rUpperArm,
      cb.rForearm,
      cb.rHand,
      cb.lThigh,
      cb.lShin,
      cb.lFoot,
      cb.rThigh,
      cb.rShin,
      cb.rFoot,
    ].filter((b): b is number => b !== undefined),
  );

  const headRootBones = new Set<number>();
  if (cb.head !== undefined && !bodyStopBones.has(cb.head)) {
    headRootBones.add(cb.head);
  }
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      const slotBone = doc.slots[group.slot]?.bone ?? 0;
      if (bodyStopBones.has(slotBone)) continue;
      for (const entry of group.entries) {
        const att = entry.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
        const regionName = attachmentPath(doc, entry.key, att);
        if (regionName && lanes.get(regionName) === 'character' && isHead(template, regionName)) {
          headRootBones.add(slotBone);
        }
      }
    }
  }

  const isOnHeadSubtree = (boneIdx: number): boolean => {
    for (let b = boneIdx; b > 0; b = doc.bones[b]?.parent ?? -1) {
      if (headRootBones.has(b)) return true;
      if (bodyStopBones.has(b)) return false;
    }
    return false;
  };

  const charSlotIndices: number[] = [];
  const candidateHidden = new Set<number>();

  for (let slotIdx = 0; slotIdx < doc.slots.length; slotIdx += 1) {
    const charRegions = new Set<string>();
    for (const skin of doc.skins) {
      const group = skin.slots.find((g) => g.slot === slotIdx);
      if (!group) continue;
      for (const entry of group.entries) {
        const att = entry.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
        const regionName = attachmentPath(doc, entry.key, att);
        if (regionName && lanes.get(regionName) === 'character') {
          charRegions.add(regionName);
        }
      }
    }
    if (!charRegions.size) continue;
    charSlotIndices.push(slotIdx);

    const slotBone = doc.slots[slotIdx]?.bone ?? -1;
    if (isOnHeadSubtree(slotBone)) {
      candidateHidden.add(slotIdx);
      continue;
    }

    const allHeadRelated = [...charRegions].every((rName) => {
      if (isHead(template, rName)) return true;
      const anatomy = profile.partRoles[rName]?.anatomyRole;
      if (anatomy === 'head' || anatomy === 'face_swap' || anatomy === 'front_hair' || anatomy === 'back_hair') {
        return true;
      }
      if (/(?:^|[_/])(?:yan(?:zhu|jing)?|eye|zui|mouth|mei(?:mao)?|brow|biao\d*)/iu.test(rName)) {
        return true;
      }
      return isOrnament(template, rName) && HEAD_FACIAL_OR_HAIR_REGION_RE.test(rName);
    });
    if (allHeadRelated) {
      candidateHidden.add(slotIdx);
    }
  }

  // Safety guard: never hide all character slots on a single-sprite custom template.
  const remainingBodySlots = charSlotIndices.filter((s) => !candidateHidden.has(s)).length;
  if (remainingBodySlots === 0) return [];
  return [...candidateHidden].sort((a, b) => a - b);
}

function blendStraightOverPx(
  img: RgbaImage,
  x: number,
  y: number,
  rgb: [number, number, number],
  alpha: number,
): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height || alpha <= 0) return;
  const srcA = Math.min(1, alpha);
  const at = (y * img.width + x) * 4;
  const dstA = img.rgba[at + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 1e-5) return;
  const dstWeight = dstA * (1 - srcA);
  img.rgba[at] = Math.round((rgb[0] * srcA + img.rgba[at] * dstWeight) / outA);
  img.rgba[at + 1] = Math.round((rgb[1] * srcA + img.rgba[at + 1] * dstWeight) / outA);
  img.rgba[at + 2] = Math.round((rgb[2] * srcA + img.rgba[at + 2] * dstWeight) / outA);
  img.rgba[at + 3] = Math.min(255, Math.round(outA * 255));
}

function blendStraightUnderPx(
  img: RgbaImage,
  x: number,
  y: number,
  rgb: [number, number, number],
  alpha: number,
): void {
  if (x < 0 || y < 0 || x >= img.width || y >= img.height || alpha <= 0) return;
  const srcA = Math.min(1, alpha);
  const at = (y * img.width + x) * 4;
  const dstA = img.rgba[at + 3] / 255;
  if (dstA >= 0.999) return;
  const outA = dstA + srcA * (1 - dstA);
  if (outA <= 1e-5) return;
  const srcWeight = srcA * (1 - dstA);
  img.rgba[at] = Math.round((img.rgba[at] * dstA + rgb[0] * srcWeight) / outA);
  img.rgba[at + 1] = Math.round((img.rgba[at + 1] * dstA + rgb[1] * srcWeight) / outA);
  img.rgba[at + 2] = Math.round((img.rgba[at + 2] * dstA + rgb[2] * srcWeight) / outA);
  img.rgba[at + 3] = Math.min(255, Math.round(outA * 255));
}

function drawStraightCapsule(
  img: RgbaImage,
  p0: [number, number],
  p1: [number, number],
  r0: number,
  r1: number,
  fillRgb: [number, number, number],
  rimRgb: [number, number, number],
  alpha = 1,
  mode: 'over' | 'under' = 'over',
): void {
  const minX = Math.max(0, Math.floor(Math.min(p0[0] - r0, p1[0] - r1) - 2));
  const maxX = Math.min(img.width - 1, Math.ceil(Math.max(p0[0] + r0, p1[0] + r1) + 2));
  const minY = Math.max(0, Math.floor(Math.min(p0[1] - r0, p1[1] - r1) - 2));
  const maxY = Math.min(img.height - 1, Math.ceil(Math.max(p0[1] + r0, p1[1] + r1) + 2));
  const vx = p1[0] - p0[0];
  const vy = p1[1] - p0[1];
  const lenSq = vx * vx + vy * vy;
  const blend = mode === 'under' ? blendStraightUnderPx : blendStraightOverPx;

  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const t = lenSq > 1e-4 ? Math.max(0, Math.min(1, ((x - p0[0]) * vx + (y - p0[1]) * vy) / lenSq)) : 0;
      const cx = p0[0] + vx * t;
      const cy = p0[1] + vy * t;
      const r = r0 + (r1 - r0) * t;
      const d = Math.hypot(x - cx, y - cy);
      if (d > r + 1.1) continue;
      const cov = d <= r - 0.8 ? 1 : Math.max(0, (r + 1.1 - d) / 1.9);
      const isRim = d >= r - 2.0;
      const shade = isRim ? 0 : Math.max(0, 1 - (d / Math.max(1, r)) * 0.22);
      const rgb: [number, number, number] = isRim
        ? rimRgb
        : [
          Math.min(255, Math.round(fillRgb[0] * (0.86 + 0.18 * shade))),
          Math.min(255, Math.round(fillRgb[1] * (0.86 + 0.18 * shade))),
          Math.min(255, Math.round(fillRgb[2] * (0.86 + 0.18 * shade))),
        ];
      blend(img, x, y, rgb, cov * alpha);
    }
  }
}

type CalibratedChibiHeadFrame = {
  chinPt: [number, number];
  upVec: [number, number];
  rightVec: [number, number];
  hr: number;
  faceDir: -1 | 0 | 1;
  profileMode?: 'three_quarter' | 'side_profile';
};

function resolveCalibratedChibiHeadFrame(input: {
  template: StaticTemplate;
  doc: SkelDoc;
  profile: TemplateRigProfile;
  viewport: RigViewport;
  canvasSize: number;
  originals?: ReadonlyMap<string, RgbaImage>;
  animationName?: string;
  referenceTime?: number;
  samplingMode?: AnimationSamplingMode;
  visibleSlotIndices?: ReadonlySet<number> | readonly number[];
}): CalibratedChibiHeadFrame {
  const { template, doc, profile, viewport, canvasSize } = input;
  const j = viewport.joints;
  const faceDir: -1 | 0 | 1 = profile.facing === 'right' ? 1 : profile.facing === 'left' ? -1 : 0;

  let chinPt: [number, number] | null = null;
  let upVec: [number, number] = [0, -1];
  let hr = j.headRadiusPx;

  if (input.originals && input.originals.size > 0) {
    const targetAnim = input.animationName ?? profile.idleAnimation;
    const targetTime = input.referenceTime ?? profile.idleReferenceTime;
    const targetMode = input.samplingMode ?? 'continuous';
    const evalPose = doc.animations.some((a) => a.name === targetAnim)
      ? (input.samplingMode
        ? evaluateSampledPose(doc, { animation: targetAnim, sourceTimeSeconds: targetTime, samplingMode: targetMode }).pose
        : evaluateAnimationPose(doc, targetAnim, targetTime))
      : null;
    const visSet = input.visibleSlotIndices ? new Set<number>(input.visibleSlotIndices) : null;
    const rawActive = evalPose
      ? evalPose.activeSlots
      : doc.slots.flatMap((slot, idx) => {
        const name = refString(doc, slot.attachment);
        return name ? [{ slot: idx, attachment: name }] : [];
      });
    const active = visSet ? rawActive.filter((s) => visSet.has(s.slot)) : rawActive;
    const dummyFrame: PoseFrame = {
      guide: createImage(1, 1),
      slotAt: new Uint16Array(0),
      active,
      bones: [...viewport.bones],
      worldToImage: viewport.worldToImage,
      animation: targetAnim,
      timeSeconds: targetTime,
      ...(evalPose ? { deforms: evalPose.deforms } : {}),
    };
    for (const [regionName, headOrig] of input.originals) {
      if (!isHead(template, regionName)) continue;
      const gauge = headGauge(template, doc, regionName, headOrig);
      if (!gauge) continue;
      const [headMap] = poseMaps(doc, dummyFrame, new Map([[regionName, headOrig]]));
      if (!headMap) continue;
      const cPt = headMap.toGuide(gauge.chin[0], gauge.chin[1]);
      const uPt = headMap.toGuide(gauge.chin[0], gauge.chin[1] - gauge.skull);
      const skullPx = Math.hypot(uPt[0] - cPt[0], uPt[1] - cPt[1]);
      const circle = largestCircle(headOrig);
      const circleRadiusPx = circle && circle.radius > 0
        ? (() => {
            const circleCenterPt = headMap.toGuide(circle.x, circle.y);
            const circleTopPt = headMap.toGuide(circle.x, circle.y - circle.radius);
            return Math.hypot(circleTopPt[0] - circleCenterPt[0], circleTopPt[1] - circleCenterPt[1]);
          })()
        : 0;
      if (
        Number.isFinite(skullPx)
        && skullPx >= 12
        && skullPx <= canvasSize * 0.42
        && cPt[0] >= 12
        && cPt[0] <= canvasSize - 12
        && cPt[1] >= 20
        && cPt[1] <= canvasSize - 16
      ) {
        chinPt = cPt;
        upVec = [(uPt[0] - cPt[0]) / skullPx, (uPt[1] - cPt[1]) / skullPx];
        // On non-peach-skin heads (e.g. pale/violet demon faces like `502 魔神司马懿`), `gauge.skull` can underestimate
        // the cranium when a small warm highlight triggers `isSkin`; anchor `hr` to at least the inscribed cranium circle.
        const craniumFloorPx = Number.isFinite(circleRadiusPx) && circleRadiusPx > skullPx * 1.45
          ? Math.max(j.headRadiusPx, circleRadiusPx * 1.12)
          : 0;
        hr = Math.max(22, Math.min(canvasSize * 0.20, Math.max(skullPx * 1.04, craniumFloorPx)));
        break;
      }
    }
  }

  if (!chinPt) {
    chinPt = [j.neck[0], j.neck[1]];
    const dx = j.headTop[0] - j.neck[0];
    const dy = j.headTop[1] - j.neck[1];
    const len = Math.hypot(dx, dy);
    if (len > 4 && dy < 0) {
      upVec = [dx / len, dy / len];
    }
    hr = Math.max(22, Math.min(canvasSize * 0.20, j.headRadiusPx));
  }

  if (upVec[1] > 0) upVec = [-upVec[0], -upVec[1]];
  let rightVec: [number, number] = [-upVec[1], upVec[0]];
  if (rightVec[0] < 0) rightVec = [-rightVec[0], -rightVec[1]];

  return { chinPt, upVec, rightVec, hr, faceDir };
}

function drawChibiFacelessDummyHeadGeometry(
  _img: RgbaImage,
  frame: CalibratedChibiHeadFrame,
  palette: {
    fill: [number, number, number];
    ear: [number, number, number];
    wedge: [number, number, number];
    rim: [number, number, number];
    crossInk: [number, number, number];
    drawCap: (
      p0: [number, number],
      p1: [number, number],
      r0: number,
      r1: number,
      fillRgb: [number, number, number],
      rimRgb: [number, number, number],
      alpha?: number,
    ) => void;
  },
): void {
  const { chinPt, upVec, rightVec, hr, faceDir, profileMode = 'three_quarter' } = frame;
  const pt = (alongRight: number, alongUp: number, origin: [number, number] = chinPt): [number, number] => [
    origin[0] + rightVec[0] * alongRight + upVec[0] * alongUp,
    origin[1] + rightVec[1] * alongRight + upVec[1] * alongUp,
  ];

  // Unmistakable 90° side-profile chibi mannequin head for `side_right` / `side_left` panels so Gemini never confuses
  // a side-facing pose guide with a front 3/4 circle or copies an opposite-facing side view from the 3-view design sheet!
  if (profileMode === 'side_profile' && faceDir !== 0) {
    const headCenter = pt(-faceDir * hr * 0.14, hr * 0.96);
    const lineRadius = Math.max(2.0, hr * 0.042);
    const eyeAxisUp = -hr * 0.16;
    // Rounded back cranium
    palette.drawCap(
      pt(-faceDir * hr * 0.08, hr * 0.06, headCenter),
      pt(faceDir * hr * 0.06, -hr * 0.04, headCenter),
      hr * 0.92,
      hr * 0.88,
      palette.fill,
      palette.rim,
    );
    // Flat vertical front facial plane + protruding forward chin tip on the `+faceDir` silhouette edge
    palette.drawCap(
      pt(faceDir * hr * 0.44, hr * 0.24, headCenter),
      pt(faceDir * hr * 0.50, -hr * 0.44, headCenter),
      hr * 0.46,
      hr * 0.42,
      palette.fill,
      palette.rim,
    );
    // Rounded chin/jaw underside sloping clearly forward toward `+faceDir`
    palette.drawCap(
      pt(-faceDir * hr * 0.06, -hr * 0.42, headCenter),
      pt(faceDir * hr * 0.56, -hr * 0.62, headCenter),
      hr * 0.36,
      hr * 0.28,
      palette.fill,
      palette.rim,
    );
    // Prominent 90° side-profile nose jutting cleanly outside the front silhouette edge toward `+faceDir`
    palette.drawCap(
      pt(faceDir * hr * 0.72, eyeAxisUp + hr * 0.02, headCenter),
      pt(faceDir * hr * 1.14, eyeAxisUp - hr * 0.10, headCenter),
      Math.max(3.0, hr * 0.16),
      Math.max(2.0, hr * 0.08),
      palette.wedge,
      palette.rim,
    );
    // Side-profile vertical brow-to-chin edge line + horizontal eye level line pointing clearly to `+faceDir`
    palette.drawCap(
      pt(faceDir * hr * 0.78, hr * 0.56, headCenter),
      pt(faceDir * hr * 0.78, -hr * 0.68, headCenter),
      lineRadius,
      lineRadius,
      palette.crossInk,
      palette.crossInk,
      0.92,
    );
    palette.drawCap(
      pt(-faceDir * hr * 0.18, eyeAxisUp, headCenter),
      pt(faceDir * hr * 0.94, eyeAxisUp, headCenter),
      lineRadius,
      lineRadius,
      palette.crossInk,
      palette.crossInk,
      0.92,
    );
    // Centered side-plane ear & vertical temple axis (classic 90° side profile marker)
    palette.drawCap(
      pt(-faceDir * hr * 0.14, hr * 0.54, headCenter),
      pt(-faceDir * hr * 0.14, -hr * 0.54, headCenter),
      lineRadius * 0.85,
      lineRadius * 0.85,
      palette.crossInk,
      palette.crossInk,
      0.78,
    );
    palette.drawCap(
      pt(-faceDir * hr * 0.16, -hr * 0.06, headCenter),
      pt(-faceDir * hr * 0.14, -hr * 0.26, headCenter),
      Math.max(2.8, hr * 0.19),
      Math.max(2.4, hr * 0.16),
      palette.ear,
      palette.rim,
    );
    return;
  }

  // Q-Chibi ~1:1 rounded cranium + short full cheek/chin arc (eliminates adult Loomis cone-jaw stretching!).
  const headCenter = pt(-faceDir * hr * 0.06, hr * 0.96);

  if (faceDir !== 0) {
    palette.drawCap(
      pt(-faceDir * hr * 0.64, -hr * 0.04, headCenter),
      pt(-faceDir * hr * 0.60, -hr * 0.24, headCenter),
      Math.max(2.6, hr * 0.18),
      Math.max(2.4, hr * 0.15),
      palette.ear,
      palette.rim,
    );
  }

  palette.drawCap(
    pt(0, -hr * 0.05, headCenter),
    pt(0, hr * 0.06, headCenter),
    hr * 0.94,
    hr * 0.95,
    palette.fill,
    palette.rim,
  );
  // Broad rounded chibi lower cheek & chin tangent precisely to `chinPt` (no narrow downward cone!).
  const jawTipRadius = hr * 0.58;
  palette.drawCap(
    pt(faceDir * hr * 0.05, -hr * 0.06, headCenter),
    pt(faceDir * hr * 0.08, jawTipRadius - hr * 0.96, headCenter),
    hr * 0.80,
    jawTipRadius,
    palette.fill,
    palette.rim,
  );

  // Chibi 3/4 vertical meridian + lower-half chibi brow/eye axis + compact directional nose wedge.
  const meridianShift = faceDir * hr * 0.34;
  const lineRadius = Math.max(2.0, hr * 0.042);
  const eyeAxisUp = -hr * 0.18;
  palette.drawCap(
    pt(meridianShift, hr * 0.68, headCenter),
    pt(faceDir * hr * 0.18, -hr * 0.78, headCenter),
    lineRadius,
    lineRadius,
    palette.crossInk,
    palette.crossInk,
    0.92,
  );
  palette.drawCap(
    pt(faceDir !== 0 ? meridianShift - faceDir * hr * 0.54 : -hr * 0.62, eyeAxisUp, headCenter),
    pt(faceDir !== 0 ? meridianShift + faceDir * hr * 0.44 : hr * 0.62, eyeAxisUp, headCenter),
    lineRadius,
    lineRadius,
    palette.crossInk,
    palette.crossInk,
    0.92,
  );
  if (faceDir !== 0) {
    palette.drawCap(
      pt(faceDir * hr * 0.36, eyeAxisUp - hr * 0.02, headCenter),
      pt(faceDir * hr * 0.80, eyeAxisUp - hr * 0.14, headCenter),
      Math.max(2.6, hr * 0.14),
      Math.max(1.8, hr * 0.08),
      palette.wedge,
      palette.rim,
    );
    palette.drawCap(
      pt(faceDir * hr * 0.44, eyeAxisUp - hr * 0.22, headCenter),
      pt(faceDir * hr * 0.64, eyeAxisUp - hr * 0.26, headCenter),
      Math.max(1.8, hr * 0.036),
      Math.max(1.4, hr * 0.032),
      palette.crossInk,
      palette.crossInk,
      0.92,
    );
  }
}

/**
 * Strips small floating orphan scraps (e.g. head/hair tassels parented to neck/clavicle physics bones)
 * that become detached from the main body silhouette once the template head & hair slots are hidden.
 */
function stripHeadlessOrphanIslands(img: RgbaImage, chinPt: [number, number], hr: number): void {
  const { width, height, rgba } = img;
  const total = width * height;
  const labels = new Int32Array(total);
  const compSizes = [0];
  const compMaxY = [0];
  const compSumX = [0];
  const queue = new Int32Array(total);

  for (let start = 0; start < total; start += 1) {
    if (labels[start] !== 0 || rgba[start * 4 + 3] < 24) continue;
    const id = compSizes.length;
    labels[start] = id;
    let qHead = 0;
    let qTail = 0;
    queue[qTail++] = start;
    let maxY = 0;
    let sumX = 0;
    while (qHead < qTail) {
      const cur = queue[qHead++];
      const x = cur % width;
      const y = (cur - x) / width;
      sumX += x;
      if (y > maxY) maxY = y;
      for (let dy = -1; dy <= 1; dy += 1) {
        const ny = y + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -1; dx <= 1; dx += 1) {
          if (dx === 0 && dy === 0) continue;
          const nx = x + dx;
          if (nx < 0 || nx >= width) continue;
          const ni = ny * width + nx;
          if (labels[ni] === 0 && rgba[ni * 4 + 3] >= 24) {
            labels[ni] = id;
            queue[qTail++] = ni;
          }
        }
      }
    }
    compSizes.push(qTail);
    compMaxY.push(maxY);
    compSumX.push(sumX);
  }

  if (compSizes.length <= 2) return;
  let largest = 0;
  for (let id = 1; id < compSizes.length; id += 1) {
    if (compSizes[id] > largest) largest = compSizes[id];
  }
  if (largest < 120) return;

  const upperCutoffY = chinPt[1] + hr * 1.5;
  const maxHeadScrapSpanX = hr * 2.35;
  const removeComp = new Uint8Array(compSizes.length);
  for (let id = 1; id < compSizes.length; id += 1) {
    const count = compSizes[id];
    if (count === largest) continue;
    const cx = compSumX[id] / Math.max(1, count);
    const isTinyCrumb = count < Math.max(20, Math.round(largest * 0.008));
    const isUpperHeadScrap = count < Math.max(48, Math.round(largest * 0.06))
      && compMaxY[id] <= upperCutoffY
      && Math.abs(cx - chinPt[0]) <= maxHeadScrapSpanX;
    if (isTinyCrumb || isUpperHeadScrap) {
      removeComp[id] = 1;
    }
  }

  for (let i = 0; i < total; i += 1) {
    const id = labels[i];
    if (id > 0 && removeComp[id]) {
      const at = i * 4;
      rgba[at] = 0;
      rgba[at + 1] = 0;
      rgba[at + 2] = 0;
      rgba[at + 3] = 0;
    }
  }
}

/**
 * Converts 100% of template body RGB pixels into a neutral cool-gray monochrome sketch (`|R - B| <= 6`, zero hue
 * bleed) while preserving crisp internal dark ink contours (hands, fingers, wrists, sleeves, shoulders, torso seams,
 * and boots) and gently lifting dark shadows so every pose cue remains unmistakable against light studio paper.
 */
function desaturateTemplateBodyToNeutralSketch(img: RgbaImage): void {
  const { width, height, rgba } = img;
  const total = width * height;
  for (let i = 0; i < total; i += 1) {
    const at = i * 4;
    if (rgba[at + 3] === 0) continue;
    const y = 0.299 * rgba[at] + 0.587 * rgba[at + 1] + 0.114 * rgba[at + 2];
    const v = y <= 52
      ? Math.round(44 + (y / 52) * 34)
      : Math.round(78 + Math.pow((y - 52) / 203, 0.56) * 136);
    rgba[at] = Math.max(0, Math.min(255, v - 2));
    rgba[at + 1] = Math.max(0, Math.min(255, v));
    rgba[at + 2] = Math.max(0, Math.min(255, v + 4));
  }
}

/**
 * Composites a cool-stone Faceless Q-Chibi Mannequin Head (rounded chibi cranium + short full cheek/chin + back ear +
 * bold 3/4 vertical meridian + lower-half chibi brow/eye axis + compact directional nose wedge, with ZERO eyes,
 * irises, eyebrows, mouth, or hair) onto a headless+weaponless desaturated monochrome template pose capture.
 */
export function overlayFacelessPoseDummyHead(
  headlessGuide: RgbaImage,
  input: {
    template: StaticTemplate;
    doc: SkelDoc;
    originals?: ReadonlyMap<string, RgbaImage>;
    rigProfile?: TemplateRigProfile;
    pixiWorldToImage?: [number, number, number, number, number, number];
    framing?: FramingMode;
    hiddenSlotIndices?: ReadonlySet<number> | readonly number[];
    visibleSlotIndices?: ReadonlySet<number> | readonly number[];
    trackViewport?: CanonicalTrackViewport;
    animationName?: string;
    referenceTime?: number;
    samplingMode?: AnimationSamplingMode;
    profileMode?: 'three_quarter' | 'side_profile';
    padding?: number;
    neutralizeBody?: boolean;
    backgroundHex?: string;
  },
): RgbaImage {
  const { template, doc } = input;
  const profile = input.rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const canvasSize = headlessGuide.width;
  const effectivePadding = input.trackViewport?.padding ?? input.padding ?? Math.round((48 * canvasSize) / POSE_MASTER_DEFAULT_SIZE);
  const viewport = computeRigViewport(
    template,
    doc,
    profile,
    canvasSize,
    effectivePadding,
    input.pixiWorldToImage,
    {
      framing: input.framing,
      hiddenSlotIndices: input.hiddenSlotIndices,
      visibleSlotIndices: input.visibleSlotIndices,
      trackViewport: input.trackViewport,
      originals: input.originals,
      animationName: input.animationName,
      referenceTime: input.referenceTime,
      samplingMode: input.samplingMode,
    },
  );
  const out = cloneImage(headlessGuide);
  const j = viewport.joints;
  const rawHeadFrame = resolveCalibratedChibiHeadFrame({
    template,
    doc,
    profile,
    viewport,
    canvasSize,
    originals: input.originals,
    animationName: input.animationName,
    referenceTime: input.referenceTime,
    samplingMode: input.samplingMode,
    visibleSlotIndices: input.visibleSlotIndices,
  });
  let headFrame: CalibratedChibiHeadFrame = input.profileMode
    ? { ...rawHeadFrame, profileMode: input.profileMode }
    : rawHeadFrame;
  // Guard against detached floating dummy heads when a rig mis-assigned a companion/dragon bone as `coreBones.head`
  // (e.g. `800 神将赵云` `F_long_tou`): if `chinPt` hovers in empty air far above the rendered torso silhouette,
  // snap the chin gently onto the rendered body's top shoulder/neck band so the dummy head always sits on the body!
  if (profile.archetype !== 'quadruped_creature') {
    let bodyTopY = out.height;
    let bodyBottomY = -1;
    for (let y = 0; y < out.height; y += 1) {
      const row = y * out.width;
      for (let x = 0; x < out.width; x += 1) {
        if (out.rgba[(row + x) * 4 + 3] >= 48) {
          if (y < bodyTopY) bodyTopY = y;
          if (y > bodyBottomY) bodyBottomY = y;
        }
      }
    }
    if (bodyTopY < out.height && bodyBottomY > bodyTopY + 32 && bodyTopY - headFrame.chinPt[1] > headFrame.hr * 0.65) {
      const bandEnd = Math.min(out.height - 1, bodyTopY + Math.max(18, Math.round((bodyBottomY - bodyTopY) * 0.14)));
      let sumX = 0;
      let count = 0;
      for (let y = bodyTopY; y <= bandEnd; y += 1) {
        const row = y * out.width;
        for (let x = 0; x < out.width; x += 1) {
          if (out.rgba[(row + x) * 4 + 3] >= 48) {
            sumX += x;
            count += 1;
          }
        }
      }
      if (count > 0) {
        const snappedX = sumX / count;
        const snappedY = bodyTopY + Math.min(48, (bodyBottomY - bodyTopY) * 0.14);
        headFrame = { ...headFrame, chinPt: [snappedX, snappedY] };
      }
    }
  }
  const { chinPt, upVec, rightVec, hr } = headFrame;

  const compositeBackground = (target: RgbaImage): RgbaImage => {
    if (!input.backgroundHex) return target;
    const [bgR, bgG, bgB] = parseHexColor(input.backgroundHex);
    const { rgba } = target;
    for (let i = 0; i < rgba.length; i += 4) {
      const a = rgba[i + 3];
      if (a === 255) continue;
      if (a === 0) {
        rgba[i] = bgR;
        rgba[i + 1] = bgG;
        rgba[i + 2] = bgB;
        rgba[i + 3] = 255;
      } else {
        const alpha = a / 255;
        rgba[i] = Math.round(rgba[i] * alpha + bgR * (1 - alpha));
        rgba[i + 1] = Math.round(rgba[i + 1] * alpha + bgG * (1 - alpha));
        rgba[i + 2] = Math.round(rgba[i + 2] * alpha + bgB * (1 - alpha));
        rgba[i + 3] = 255;
      }
    }
    return target;
  };

  // 1. Strip floating orphan hair/earring fragments on humanoids & desaturate body pixels into neutral cool-gray sketch.
  if (profile.archetype !== 'quadruped_creature') {
    stripHeadlessOrphanIslands(out, chinPt, hr);
  }
  if (input.neutralizeBody !== false) {
    desaturateTemplateBodyToNeutralSketch(out);
  }
  if (profile.archetype === 'quadruped_creature') {
    return compositeBackground(out);
  }

  const pt = (alongRight: number, alongUp: number, origin: [number, number] = chinPt): [number, number] => [
    origin[0] + rightVec[0] * alongRight + upVec[0] * alongUp,
    origin[1] + rightVec[1] * alongRight + upVec[1] * alongUp,
  ];

  // Cool neutral sculpting-stone mannequin palette so no skin tone or facial detail ever bleeds into the target character.
  const stoneFill: [number, number, number] = [196, 202, 210];
  const stoneEar: [number, number, number] = [174, 180, 190];
  const stoneWedge: [number, number, number] = [218, 224, 232];
  const stoneRim: [number, number, number] = [68, 74, 84];
  const crossInk: [number, number, number] = [56, 64, 76];

  // 2. Short neutral neck cylinder tucked UNDER existing collar/torso pixels so front collars remain crisp.
  drawStraightCapsule(
    out,
    [j.chest[0] * 0.25 + chinPt[0] * 0.75, j.chest[1] * 0.25 + chinPt[1] * 0.75],
    pt(0, hr * 0.42),
    Math.max(8, hr * 0.34),
    Math.max(8, hr * 0.32),
    stoneEar,
    stoneRim,
    1,
    'under',
  );

  // 3. Rounded Q-Chibi faceless cranium + short cheek/chin + 3/4 orientation lines.
  drawChibiFacelessDummyHeadGeometry(out, headFrame, {
    fill: stoneFill,
    ear: stoneEar,
    wedge: stoneWedge,
    rim: stoneRim,
    crossInk,
    drawCap: (p0, p1, r0, r1, fillRgb, rimRgb, alpha = 1) => (
      drawStraightCapsule(out, p0, p1, r0, r1, fillRgb, rimRgb, alpha, 'over')
    ),
  });

  return compositeBackground(out);
}

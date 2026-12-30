// Articulated & Multi-Instance Companion Track Pipeline:
// - Handles summoned mounts (`主角召唤` `skill_charge2` 26 active horse parts + 1 unmounted dead slice),
//   multi-companion & multi-instance creatures (`211 祝融` mount bird `8:ji` + dual falcon instances
//   `67:niao2zx` and `142:niao2zx2`), flying beasts (`6003 吕玲绮`), and pure creatures (`212 肥鸡`, `一级马`).
// - Selects the single primary representative `CompanionInstance` and computes the exact `hiddenSlotIndices`
//   mask hiding the protagonist, weapons, effects, other companions, AND all secondary clone instances
//   (e.g. hiding `142:niao2zx2` while capturing `67:niao2zx`) so reference capture & `PoseFrame`
//   decomposition see strictly ONE clean unobstructed creature at its optimal `TemporalReferenceFrame`.
// - Plans companion parts sheet(s) skipping `static_unreferenced` and `static_unmounted` dead slices while
//   including animation switch-frame parts (e.g. `211 祝融` `attack` spread-wing attachments `Yniao_chiY1-2`,
//   `Yniao_chiZ1-2`), and remounts replaced textures into the atlas so ALL `CompanionInstance`s share the
//   new textures while preserving 100% of their independent animations, draw orders, and attachment swaps.
// - Supports `'redesign'`, `'harmonize'` (pluggable OKLab hook), and `'hide'` (`hideSkeletonSlots`).
// Pure module: no DOM, no bare npm package imports.

import type { StaticTemplate } from '../../template-index/staticTemplateContracts.ts';
import { refString, writeSkel, type SkelDoc } from '../skel/codec.ts';
import { createSkeletonEvaluator, skelAnimationDuration, type EvaluatedPoseSnapshot } from '../skel/evaluator.ts';
import {
  collectAnimationSwitchTimes,
  evaluateSampledPose,
  resolveAnimationSampleTime,
  type AnimationSamplingMode,
  type ResolvedAnimationSampleTime,
} from '../skel/sampleTime.ts';
import { parseAtlasText, repackAtlas, writeAtlasText, type AtlasDoc } from './atlasWrite.ts';
import { classifyParts, idleAnimationOf, idleReferenceTimeOf } from './classify.ts';
import type { PartPlacement, RgbaImage, SheetPlan } from './contracts.ts';
import { freePlacement, freeSheetMaxCount } from './freePart.ts';
import { createImage, premultiply, writeRect } from './image.ts';
import { resizeRgba } from './resample.ts';
import { extractRegionFromAtlasDoc } from './sharedLrSplit.ts';
import {
  FREE_MAX_SLOTS_PER_SHEET,
  FREE_MIN_SCALE,
  FREE_MIN_SHORT_SIDE,
  planSheets,
  SHEET_MAX_COUNT,
  type SheetPartSize,
} from './sheet.ts';
import { buildPhantomSubtreeSlotLabels, LABEL_BAND_PX, sanitizeSlotLabel } from './slotLabels.ts';
import { attachmentPath, hideSkeletonSlots } from './weaponSkeleton.ts';
import { widenInPlace } from './widenSkeleton.ts';

export type CompanionKind =
  | 'phantom_avatar'
  | 'mount'
  | 'pet_bird'
  | 'floating_construct'
  | 'pure_creature';

export type CompanionPolicy = 'redesign' | 'harmonize' | 'hide';

export type CompanionPresenceMode = 'resident' | 'intermittent' | 'skill_summoned' | 'unused';

export interface CompanionReferenceFrame {
  sampleTime: ResolvedAnimationSampleTime;
  foregroundVisibility: number;
  mountedRegionCount: number;
}

/** Structural duck-typed instance input compatible with `@dna-plan` `CompanionInstance`. */
export interface CompanionInstanceInput {
  instanceId: string;
  rootBone: number;
  rootBoneName?: string;
  slots?: readonly number[];
  slotIndices?: readonly number[];
  isPrimary?: boolean;
  isPrimaryRepresentative?: boolean;
}

/** Structural duck-typed asset input compatible with `@dna-plan` `CompanionAsset`. */
export interface CompanionAssetInput {
  assetId: string;
  label?: string;
  kind: CompanionKind;
  regions?: readonly string[];
  activeRegions?: readonly string[];
  regionNames?: readonly string[];
  unmountedRegions?: readonly string[];
  instances: readonly CompanionInstanceInput[];
  activation?: {
    presenceMode?: CompanionPresenceMode;
    activeAnimations?: readonly string[];
    referenceFrame?: {
      sampleTime:
        | ResolvedAnimationSampleTime
        | { animation: string; sourceTimeSeconds: number; samplingMode?: AnimationSamplingMode };
      foregroundVisibility?: number;
      mountedRegionCount?: number;
    };
  };
}

export interface ResolvedCompanionInstance {
  instanceId: string;
  rootBone: number;
  rootBoneName: string;
  slots: number[];
  slotIndices: number[];
  isPrimary: boolean;
  isPrimaryRepresentative: boolean;
}

export interface ResolvedCompanionAsset {
  assetId: string;
  label: string;
  kind: CompanionKind;
  /** All mounted active regions belonging to this companion (setup + all animation switch keyframes). */
  mountedRegions: string[];
  activeRegions: string[];
  /** Dead slices in the template/atlas belonging to this companion that are never mounted in setup or any animation. */
  unmountedRegions: string[];
  /** Switch-only regions not active in the chosen reference frame (e.g. `211 祝融` `attack` spread wings `Yniao_chiY1-2`, `Yniao_chiZ1-2`). */
  switchFrameRegions: string[];
  instances: ResolvedCompanionInstance[];
  primaryInstance: ResolvedCompanionInstance;
  presenceMode: CompanionPresenceMode;
  activeAnimations: string[];
  referenceFrame: CompanionReferenceFrame;
}

const PURE_CREATURE_NAME_RE =
  /^(?:\d+)?(?:[一二三四五六七八九十\d]+级马|战马|坐骑|白马|赤兔|乌骓|绝影|的卢|肥鸡|公鸡|野猪|巨狼|猛虎|白虎|灵兽|神兽|青龙|朱雀|玄武)$/u;
const PHANTOM_PREFIX_RE = /^(?:kl_|kulou|skull|gujia)/iu;
const MOUNT_PREFIX_RE = /^(?:ctm_|j_z_|ma_|zuoqi)/iu;
const BIRD_TOKEN_RE = /(?:^|[_/\d-])(?:yniao|niao\d*|ying|falcon|bird|chibang(?:zuo|you))/iu;
const TRUE_FX_OR_SHADOW_RE =
  /^(?:eff|fx|effect|particle)[/_]|(?:^|[_/-])(?:texiao|tx\d*|guang\d*|fire\d*|huoyan\d*|smoke\d*|yanwu\d*|yingzi\d*|yinying\d*|shadow\d*|diying\d*)$/iu;

function isBoneInSubtree(doc: SkelDoc, bone: number, rootBone: number): boolean {
  for (let at = bone, guard = 0; at >= 0 && at < doc.bones.length && guard <= doc.bones.length; at = doc.bones[at].parent, guard += 1) {
    if (at === rootBone) return true;
  }
  return false;
}

/** Collects every region statically referenced by `doc.skins` and every region actually mounted in setup or any animation. */
export function analyzeCompanionRegionLifecycle(doc: SkelDoc): {
  skinReferencedRegions: Set<string>;
  mountedRegions: Set<string>;
  slotAllRegions: Map<number, Set<string>>;
} {
  const skinReferencedRegions = new Set<string>();
  const slotEntryRegion = new Map<string, string>();
  const slotAllRegions = new Map<number, Set<string>>();

  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      let slotSet = slotAllRegions.get(group.slot);
      if (!slotSet) {
        slotSet = new Set<string>();
        slotAllRegions.set(group.slot, slotSet);
      }
      for (const entry of group.entries) {
        const att = entry.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
        const reg = attachmentPath(doc, entry.key, att);
        if (!reg) continue;
        skinReferencedRegions.add(reg);
        slotSet.add(reg);
        const keyStr = refString(doc, entry.key);
        if (keyStr) slotEntryRegion.set(`${group.slot}\0${keyStr}`, reg);
        const nameStr = refString(doc, att.name);
        if (nameStr) slotEntryRegion.set(`${group.slot}\0${nameStr}`, reg);
      }
    }
  }

  const mountedRegions = new Set<string>();
  doc.slots.forEach((slot, sIdx) => {
    const setupName = refString(doc, slot.attachment);
    if (!setupName) return;
    const reg = slotEntryRegion.get(`${sIdx}\0${setupName}`);
    if (reg) mountedRegions.add(reg);
  });

  for (const anim of doc.animations) {
    for (const sl of anim.slots) {
      for (const tl of sl.timelines) {
        if (tl.type !== 0) continue;
        for (const frame of tl.frames) {
          const attName = refString(doc, Number(frame.values[1] ?? 0));
          if (!attName) continue;
          const reg = slotEntryRegion.get(`${sl.slot}\0${attName}`);
          if (reg) mountedRegions.add(reg);
        }
      }
    }
  }

  return { skinReferencedRegions, mountedRegions, slotAllRegions };
}

function activeRegionsForSlotsAtPose(
  doc: SkelDoc,
  pose: EvaluatedPoseSnapshot,
  targetSlots: ReadonlySet<number>,
): Set<string> {
  const out = new Set<string>();
  const slotAlphas = pose.slotAlphas;
  for (const active of pose.activeSlots) {
    if (!targetSlots.has(active.slot)) continue;
    if (slotAlphas && (slotAlphas[active.slot] ?? 1) <= 0.02) continue;
    for (const skin of doc.skins) {
      const group = skin.slots.find((g) => g.slot === active.slot);
      if (!group) continue;
      const entry = group.entries.find(
        (e) => (refString(doc, e.attachment.name) ?? refString(doc, e.key)) === active.attachment
          || refString(doc, e.key) === active.attachment,
      );
      if (!entry) continue;
      const att = entry.attachment;
      if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
      const reg = attachmentPath(doc, entry.key, att);
      if (reg) out.add(reg);
      break;
    }
  }
  return out;
}

/**
 * Selects the optimal `CompanionReferenceFrame` (and active animation list + presenceMode) for a companion's
 * representative instance slots:
 * - Prefers `idle` when the companion is resident in `idle`;
 * - For `skill_summoned` companions (`0` active regions in `idle`, e.g. `主角召唤` horses), scans all animations
 *   (preferring `skill_charge2`, `skill_charge`, `openshow2`, `attack`, `skill*`) and picks the timestamp with maximum
 *   mounted region count and slot visibility!
 */
export function selectOptimalCompanionReferenceFrame(
  template: StaticTemplate,
  doc: SkelDoc,
  representativeSlots: readonly number[],
): {
  presenceMode: CompanionPresenceMode;
  activeAnimations: string[];
  referenceFrame: CompanionReferenceFrame;
  referenceActiveRegions: Set<string>;
} {
  const repSet = new Set(representativeSlots);
  const idleName = idleAnimationOf(template);
  const idleRefTime = idleReferenceTimeOf(template);
  const evaluator = createSkeletonEvaluator(doc);

  const activeAnimations: string[] = [];
  let bestIdle: { time: number; regs: Set<string>; visibility: number } | null = null;
  let bestOther: { animName: string; time: number; regs: Set<string>; visibility: number; priority: number } | null = null;

  const animPriority = (name: string): number => {
    if (name === 'skill_charge2') return 100;
    if (name === 'skill_charge') return 90;
    if (/^openshow/iu.test(name)) return 80;
    if (/^skill/iu.test(name)) return 70;
    if (name === 'attack') return 60;
    if (name === 'run') return 50;
    return 10;
  };

  for (const anim of doc.animations) {
    if (!anim.name) continue;
    const dur = skelAnimationDuration(anim);
    const switchTimes = collectAnimationSwitchTimes(anim);
    const candidateTimes = new Set<number>([0, dur * 0.25, dur * 0.5, dur * 0.75, dur]);
    if (anim.name === idleName) candidateTimes.add(idleRefTime);
    for (const st of switchTimes) {
      if (st >= 0 && st <= dur) candidateTimes.add(st);
    }

    let animHasMount = false;
    for (const rawT of [...candidateTimes].sort((a, b) => a - b)) {
      const resolved = resolveAnimationSampleTime(
        { animation: anim.name, sourceTimeSeconds: rawT, samplingMode: rawT === idleRefTime && anim.name === idleName ? 'continuous' : 'at_key' },
        { durationSeconds: dur, switchTimes },
      );
      evaluator.setToSetupPose();
      if (resolved.applyAnimation) {
        evaluator.applyAnimation(anim.name, resolved.effectiveTimeSeconds, false);
      }
      const pose = evaluator.snapshot();
      const regs = activeRegionsForSlotsAtPose(doc, pose, repSet);
      if (regs.size === 0) continue;
      animHasMount = true;

      let alphaSum = 0;
      let activeCount = 0;
      for (const s of pose.activeSlots) {
        if (!repSet.has(s.slot)) continue;
        activeCount += 1;
        alphaSum += pose.slotAlphas?.[s.slot] ?? 1;
      }
      const vis = activeCount > 0 ? alphaSum / Math.max(activeCount, representativeSlots.length) : 0;

      if (anim.name === idleName) {
        const preferIdleRef = Math.abs(rawT - idleRefTime) < 1e-4 ? 0.001 : 0;
        if (!bestIdle || regs.size > bestIdle.regs.size || (regs.size === bestIdle.regs.size && vis + preferIdleRef > bestIdle.visibility)) {
          bestIdle = { time: resolved.effectiveTimeSeconds, regs, visibility: vis };
        }
      } else {
        const prio = animPriority(anim.name);
        if (
          !bestOther
          || regs.size > bestOther.regs.size
          || (regs.size === bestOther.regs.size && (prio > bestOther.priority || (prio === bestOther.priority && vis > bestOther.visibility)))
        ) {
          bestOther = { animName: anim.name, time: resolved.effectiveTimeSeconds, regs, visibility: vis, priority: prio };
        }
      }
    }
    if (animHasMount) activeAnimations.push(anim.name);
  }

  if (bestIdle && bestIdle.regs.size > 0) {
    const idleAnim = doc.animations.find((a) => a.name === idleName);
    const sampleTime = resolveAnimationSampleTime(
      { animation: idleName, sourceTimeSeconds: bestIdle.time, samplingMode: 'continuous' },
      { durationSeconds: idleAnim ? skelAnimationDuration(idleAnim) : 0, switchTimes: idleAnim ? collectAnimationSwitchTimes(idleAnim) : undefined },
    );
    return {
      presenceMode: 'resident',
      activeAnimations,
      referenceFrame: {
        sampleTime,
        foregroundVisibility: Math.min(1, Math.max(0, bestIdle.visibility)),
        mountedRegionCount: bestIdle.regs.size,
      },
      referenceActiveRegions: bestIdle.regs,
    };
  }

  if (bestOther && bestOther.regs.size > 0) {
    const chosenAnim = doc.animations.find((a) => a.name === bestOther!.animName);
    const sampleTime = resolveAnimationSampleTime(
      { animation: bestOther.animName, sourceTimeSeconds: bestOther.time, samplingMode: 'at_key' },
      { durationSeconds: chosenAnim ? skelAnimationDuration(chosenAnim) : 0, switchTimes: chosenAnim ? collectAnimationSwitchTimes(chosenAnim) : undefined },
    );
    return {
      presenceMode: 'skill_summoned',
      activeAnimations,
      referenceFrame: {
        sampleTime,
        foregroundVisibility: Math.min(1, Math.max(0, bestOther.visibility)),
        mountedRegionCount: bestOther.regs.size,
      },
      referenceActiveRegions: bestOther.regs,
    };
  }

  const fallbackSample = resolveAnimationSampleTime(
    { animation: idleName, sourceTimeSeconds: 0, samplingMode: 'setup_pose' },
    { durationSeconds: 0 },
  );
  return {
    presenceMode: 'unused',
    activeAnimations: [],
    referenceFrame: { sampleTime: fallbackSample, foregroundVisibility: 0, mountedRegionCount: 0 },
    referenceActiveRegions: new Set(),
  };
}

/**
 * Discovers articulated & multi-instance `ResolvedCompanionAsset[]` directly from `(template, doc)`
 * (handling `主角召唤` horses, `211 祝融` mount bird `8:ji` + dual falcons `67:niao2zx` & `142:niao2zx2`,
 * `6003 吕玲绮` flying beast, `502 魔神司马懿` phantom, and `212 肥鸡 / 一级马` pure creatures).
 */
export function discoverCompanionAssets(template: StaticTemplate, doc: SkelDoc): ResolvedCompanionAsset[] {
  const parts = classifyParts(template);
  const nonEffectParts = parts.filter((p) => p.lane !== 'effect' && p.lane !== 'weapon');
  const lifecycle = analyzeCompanionRegionLifecycle(doc);
  const displayTitle = `${template.custom?.code ?? ''}${template.custom?.name ?? template.templateId}`.trim();

  // Case 1: Pure creature template (e.g. `212 肥鸡`, `一级马`).
  if (PURE_CREATURE_NAME_RE.test(displayTitle) || template.custom?.rigProfile?.archetype === 'quadruped_creature') {
    const slots: number[] = [];
    for (let sIdx = 0; sIdx < doc.slots.length; sIdx += 1) {
      const sRegs = lifecycle.slotAllRegions.get(sIdx);
      if (sRegs && [...sRegs].some((r) => nonEffectParts.some((p) => p.regionName === r))) slots.push(sIdx);
    }
    const rootBone = doc.bones.length > 1 ? 1 : 0;
    const mounted = nonEffectParts.map((p) => p.regionName).filter((r) => lifecycle.mountedRegions.has(r));
    const unmounted = nonEffectParts.map((p) => p.regionName).filter((r) => !lifecycle.mountedRegions.has(r));
    const temporal = selectOptimalCompanionReferenceFrame(template, doc, slots);
    const primaryInstance: ResolvedCompanionInstance = {
      instanceId: 'creature-0',
      rootBone,
      rootBoneName: doc.bones[rootBone]?.name ?? 'root',
      slots,
      slotIndices: slots,
      isPrimary: true,
      isPrimaryRepresentative: true,
    };
    return [{
      assetId: 'pure-creature',
      label: displayTitle || '独立生物',
      kind: 'pure_creature',
      mountedRegions: mounted,
      activeRegions: mounted,
      unmountedRegions: unmounted,
      switchFrameRegions: mounted.filter((r) => !temporal.referenceActiveRegions.has(r)),
      instances: [primaryInstance],
      primaryInstance,
      presenceMode: temporal.presenceMode,
      activeAnimations: temporal.activeAnimations,
      referenceFrame: temporal.referenceFrame,
    }];
  }

  // Case 2: Multi-subtree & multi-instance companions alongside a humanoid protagonist.
  const laneByRegion = new Map(parts.map((p) => [p.regionName, p.lane]));
  const candidateSlotFilter = (sIdx: number): string[] => {
    const slot = doc.slots[sIdx];
    if (!slot) return [];
    const isNormalBlend = (slot.blendMode ?? 0) === 0;
    const regs = [...(lifecycle.slotAllRegions.get(sIdx) ?? [])];
    return regs.filter((r) => {
      const lane = laneByRegion.get(r);
      if (lane === 'weapon') return false;
      if (lane === 'mount' || lane === 'character' || PHANTOM_PREFIX_RE.test(r) || BIRD_TOKEN_RE.test(slot.name ?? '')) {
        return true;
      }
      // Solid normal-blend parts inside a companion subtree (e.g. `chi1 / chi2` tail feathers on `211 祝融` falcons)
      // that were historically mislabeled `effect` in custom kinds must stay with their companion creature!
      return isNormalBlend && !TRUE_FX_OR_SHADOW_RE.test(r);
    });
  };

  // Identify protagonist root bone (prefer bone named `ren`, else top-level bone carrying head/torso character parts).
  let protagonistRoot = doc.bones.findIndex((b, idx) => idx > 0 && /^(?:ren|role|hero|char)$/iu.test(b.name ?? ''));
  if (protagonistRoot < 0) {
    // Score top-level children of `0:root` (or `1:bone` when `1:bone` has multiple creature children like `2:ren`, `8:ji`, `66:niao2`).
    const containerBone = doc.bones[1]?.parent === 0 && doc.bones.filter((b) => b.parent === 1).length >= 3 ? 1 : 0;
    let bestBone = -1;
    let bestScore = -1;
    for (let bIdx = 1; bIdx < doc.bones.length; bIdx += 1) {
      if (doc.bones[bIdx].parent !== containerBone) continue;
      const bName = doc.bones[bIdx].name ?? '';
      if (/^(?:RolePosiAnim|BoxCenterAnim)$/iu.test(bName) || PHANTOM_PREFIX_RE.test(bName) || BIRD_TOKEN_RE.test(bName)) continue;
      let charSlots = 0;
      let mountSlots = 0;
      for (let sIdx = 0; sIdx < doc.slots.length; sIdx += 1) {
        if (!isBoneInSubtree(doc, doc.slots[sIdx].bone, bIdx)) continue;
        const regs = [...(lifecycle.slotAllRegions.get(sIdx) ?? [])];
        if (regs.some((r) => laneByRegion.get(r) === 'mount' || MOUNT_PREFIX_RE.test(r) || PHANTOM_PREFIX_RE.test(r))) mountSlots += 1;
        else if (regs.some((r) => laneByRegion.get(r) === 'character')) charSlots += 1;
      }
      if (charSlots > mountSlots && charSlots > bestScore) {
        bestScore = charSlots;
        bestBone = bIdx;
      }
    }
    protagonistRoot = bestBone;
  }

  const protagonistContainer = protagonistRoot > 0 ? doc.bones[protagonistRoot].parent : 0;
  const assets: ResolvedCompanionAsset[] = [];

  // Examine sibling top-level subtrees outside `protagonistRoot` (both under `0:root` and `protagonistContainer`).
  const topCandidateRoots: number[] = [];
  for (let bIdx = 1; bIdx < doc.bones.length; bIdx += 1) {
    if (bIdx === protagonistRoot || bIdx === protagonistContainer) continue;
    const parent = doc.bones[bIdx].parent;
    if (parent !== 0 && parent !== protagonistContainer) continue;
    if (protagonistRoot > 0 && isBoneInSubtree(doc, bIdx, protagonistRoot)) continue;
    const bName = doc.bones[bIdx].name ?? '';
    if (/^(?:RolePosiAnim|BoxCenterAnim)$/iu.test(bName)) continue;

    const subtreeSlots: number[] = [];
    for (let sIdx = 0; sIdx < doc.slots.length; sIdx += 1) {
      if (!isBoneInSubtree(doc, doc.slots[sIdx].bone, bIdx)) continue;
      const regs = candidateSlotFilter(sIdx);
      if (!regs.length) continue;
      // Skip pure detached weapon-drop bones (1-2 weapon slots only).
      if (regs.every((r) => laneByRegion.get(r) === 'weapon')) continue;
      subtreeSlots.push(sIdx);
    }
    if (subtreeSlots.length >= 4) topCandidateRoots.push(bIdx);
  }

  for (const subRoot of topCandidateRoots) {
    const subRootName = doc.bones[subRoot]?.name ?? `bone_${subRoot}`;
    // Check if `subRoot` is a multi-instance container whose direct children (`67:niao2zx`, `142:niao2zx2`)
    // each mount an identical/overlapping texture set (>= 50% shared regions across >= 2 child subtrees)!
    const directChildren = doc.bones
      .map((b, idx) => ({ b, idx }))
      .filter(({ b, idx }) => idx > 0 && b.parent === subRoot);

    const childSlotGroups = directChildren
      .map(({ idx }) => {
        const slots: number[] = [];
        const regs = new Set<string>();
        for (let sIdx = 0; sIdx < doc.slots.length; sIdx += 1) {
          if (!isBoneInSubtree(doc, doc.slots[sIdx].bone, idx)) continue;
          const valid = candidateSlotFilter(sIdx);
          if (!valid.length) continue;
          slots.push(sIdx);
          for (const r of valid) regs.add(r);
        }
        return { rootBone: idx, rootBoneName: doc.bones[idx]?.name ?? `bone_${idx}`, slots, regs };
      })
      .filter((g) => g.slots.length >= 3);

    let instanceGroups: Array<{ rootBone: number; rootBoneName: string; slots: number[]; regs: Set<string> }> = [];
    if (childSlotGroups.length >= 2) {
      const firstRegs = childSlotGroups[0].regs;
      const clones = childSlotGroups.filter((g) => {
        let shared = 0;
        for (const r of g.regs) if (firstRegs.has(r)) shared += 1;
        return shared >= Math.max(2, Math.ceil(Math.min(firstRegs.size, g.regs.size) * 0.6));
      });
      if (clones.length >= 2) {
        instanceGroups = clones;
      }
    }

    if (!instanceGroups.length) {
      const slots: number[] = [];
      const regs = new Set<string>();
      for (let sIdx = 0; sIdx < doc.slots.length; sIdx += 1) {
        if (!isBoneInSubtree(doc, doc.slots[sIdx].bone, subRoot)) continue;
        const valid = candidateSlotFilter(sIdx);
        if (!valid.length) continue;
        slots.push(sIdx);
        for (const r of valid) regs.add(r);
      }
      instanceGroups = [{ rootBone: subRoot, rootBoneName: subRootName, slots, regs }];
    }

    const unionRegs = new Set<string>();
    for (const g of instanceGroups) for (const r of g.regs) unionRegs.add(r);

    // Also associate dead `static_unmounted` slices sharing this companion's explicit prefix (e.g. `ctm_qxxiaotui` for `ctm_*` horse).
    const allMountPrefixCtm = [...unionRegs].every((r) => r.startsWith('ctm_'));
    const unmounted: string[] = [];
    if (allMountPrefixCtm) {
      for (const p of parts) {
        if (p.regionName.startsWith('ctm_') && !lifecycle.mountedRegions.has(p.regionName)) {
          unmounted.push(p.regionName);
        }
      }
    }
    for (const r of unionRegs) {
      if (!lifecycle.mountedRegions.has(r) && !unmounted.includes(r)) unmounted.push(r);
    }

    const mounted = [...unionRegs].filter((r) => lifecycle.mountedRegions.has(r)).sort();
    if (!mounted.length) continue;

    let kind: CompanionKind = 'mount';
    if (mounted.some((r) => PHANTOM_PREFIX_RE.test(r)) || PHANTOM_PREFIX_RE.test(subRootName)) {
      kind = 'phantom_avatar';
    } else if (
      BIRD_TOKEN_RE.test(subRootName)
      || instanceGroups.length >= 2
      || mounted.some((r) => BIRD_TOKEN_RE.test(r))
    ) {
      kind = 'pet_bird';
    }

    // Choose primary representative instance (most mounted regions, tie-breaking by lowest rootBone index e.g. `67:niao2zx` before `142:niao2zx2`).
    const sortedInstances = instanceGroups
      .slice()
      .sort((a, b) => b.regs.size - a.regs.size || a.rootBone - b.rootBone);
    const primaryBone = sortedInstances[0].rootBone;

    const instances: ResolvedCompanionInstance[] = instanceGroups.map((g, idx) => {
      const sortedSlots = g.slots.slice().sort((a, b) => a - b);
      const isPrim = g.rootBone === primaryBone;
      return {
        instanceId: `${subRootName}-inst-${idx}`,
        rootBone: g.rootBone,
        rootBoneName: g.rootBoneName,
        slots: sortedSlots,
        slotIndices: sortedSlots,
        isPrimary: isPrim,
        isPrimaryRepresentative: isPrim,
      };
    });
    const primaryInstance = instances.find((i) => i.isPrimary) ?? instances[0];
    const temporal = selectOptimalCompanionReferenceFrame(template, doc, primaryInstance.slots);

    assets.push({
      assetId: `companion-${subRootName}`,
      label: `${kind}:${subRootName}`,
      kind,
      mountedRegions: mounted,
      activeRegions: mounted,
      unmountedRegions: unmounted.sort(),
      switchFrameRegions: mounted.filter((r) => !temporal.referenceActiveRegions.has(r)),
      instances,
      primaryInstance,
      presenceMode: temporal.presenceMode,
      activeAnimations: temporal.activeAnimations,
      referenceFrame: temporal.referenceFrame,
    });
  }

  return assets;
}

/** Normalizes duck-typed `CompanionAssetInput` (from `@dna-plan`) or discovers assets directly from `(template, doc)`. */
export function resolveCompanionAsset(
  template: StaticTemplate,
  doc: SkelDoc,
  asset: CompanionAssetInput,
): ResolvedCompanionAsset {
  const lifecycle = analyzeCompanionRegionLifecycle(doc);
  const resolvedInstances: ResolvedCompanionInstance[] = asset.instances.map((inst, idx) => {
    const rawSlots = inst.slots ?? inst.slotIndices;
    let slots: number[];
    if (rawSlots && rawSlots.length > 0) {
      slots = [...rawSlots].sort((a, b) => a - b);
    } else {
      slots = [];
      for (let sIdx = 0; sIdx < doc.slots.length; sIdx += 1) {
        if (isBoneInSubtree(doc, doc.slots[sIdx].bone, inst.rootBone)) slots.push(sIdx);
      }
    }
    const isPrim = Boolean(inst.isPrimary ?? inst.isPrimaryRepresentative);
    return {
      instanceId: inst.instanceId || `instance-${idx}`,
      rootBone: inst.rootBone,
      rootBoneName: inst.rootBoneName ?? doc.bones[inst.rootBone]?.name ?? `bone_${inst.rootBone}`,
      slots,
      slotIndices: slots,
      isPrimary: isPrim,
      isPrimaryRepresentative: isPrim,
    };
  });

  if (!resolvedInstances.some((i) => i.isPrimary) && resolvedInstances.length > 0) {
    // Score instances by slot region coverage then lowest rootBone index (`67:niao2zx` before `142:niao2zx2`).
    let bestIdx = 0;
    let bestRegCount = -1;
    resolvedInstances.forEach((inst, idx) => {
      const regs = new Set<string>();
      for (const s of inst.slots) for (const r of lifecycle.slotAllRegions.get(s) ?? []) regs.add(r);
      if (regs.size > bestRegCount || (regs.size === bestRegCount && inst.rootBone < resolvedInstances[bestIdx].rootBone)) {
        bestRegCount = regs.size;
        bestIdx = idx;
      }
    });
    resolvedInstances[bestIdx].isPrimary = true;
    resolvedInstances[bestIdx].isPrimaryRepresentative = true;
  }

  const primaryInstance = resolvedInstances.find((i) => i.isPrimary) ?? resolvedInstances[0];
  const candidateRegs = new Set<string>(asset.activeRegions ?? asset.regions ?? asset.regionNames ?? []);
  if (!candidateRegs.size) {
    for (const inst of resolvedInstances) {
      for (const s of inst.slots) {
        for (const r of lifecycle.slotAllRegions.get(s) ?? []) candidateRegs.add(r);
      }
    }
  }

  const mountedRegions = [...candidateRegs].filter((r) => lifecycle.mountedRegions.has(r)).sort();
  const unmountedSet = new Set<string>(asset.unmountedRegions ?? []);
  for (const r of candidateRegs) {
    if (!lifecycle.mountedRegions.has(r)) unmountedSet.add(r);
  }

  const computedTemporal = selectOptimalCompanionReferenceFrame(template, doc, primaryInstance?.slots ?? []);
  let referenceFrame = computedTemporal.referenceFrame;
  let referenceActiveRegions = computedTemporal.referenceActiveRegions;

  if (asset.activation?.referenceFrame?.sampleTime) {
    const rawSt = asset.activation.referenceFrame.sampleTime;
    const anim = doc.animations.find((a) => a.name === rawSt.animation);
    const resolvedSample: ResolvedAnimationSampleTime = 'effectiveTimeSeconds' in rawSt && 'applyAnimation' in rawSt
      ? rawSt
      : resolveAnimationSampleTime(
          {
            animation: rawSt.animation,
            sourceTimeSeconds: rawSt.sourceTimeSeconds,
            samplingMode: rawSt.samplingMode ?? 'at_key',
          },
          {
            durationSeconds: anim ? skelAnimationDuration(anim) : 0,
            switchTimes: anim ? collectAnimationSwitchTimes(anim) : undefined,
          },
        );
    const { pose } = evaluateSampledPose(doc, {
      animation: resolvedSample.animation,
      sourceTimeSeconds: resolvedSample.sourceTimeSeconds,
      samplingMode: resolvedSample.samplingMode,
    });
    referenceActiveRegions = activeRegionsForSlotsAtPose(doc, pose, new Set(primaryInstance?.slots ?? []));
    referenceFrame = {
      sampleTime: resolvedSample,
      foregroundVisibility: asset.activation.referenceFrame.foregroundVisibility ?? computedTemporal.referenceFrame.foregroundVisibility,
      mountedRegionCount: asset.activation.referenceFrame.mountedRegionCount ?? referenceActiveRegions.size,
    };
  }

  return {
    assetId: asset.assetId,
    label: asset.label ?? asset.assetId,
    kind: asset.kind,
    mountedRegions,
    activeRegions: mountedRegions,
    unmountedRegions: [...unmountedSet].sort(),
    switchFrameRegions: mountedRegions.filter((r) => !referenceActiveRegions.has(r)),
    instances: resolvedInstances,
    primaryInstance,
    presenceMode: asset.activation?.presenceMode ?? computedTemporal.presenceMode,
    activeAnimations: asset.activation?.activeAnimations ? [...asset.activation.activeAnimations] : computedTemporal.activeAnimations,
    referenceFrame,
  };
}

// ============================================================================
// Single-Instance Capture Isolation & Pose Evaluation
// ============================================================================

export interface CompanionCaptureIsolation {
  assetId: string;
  primaryInstance: ResolvedCompanionInstance;
  secondaryCloneInstances: ResolvedCompanionInstance[];
  visibleSlotIndices: number[];
  /** Hides protagonist, weapons, effects, all other companions, AND all secondary clone instances! */
  hiddenSlotIndices: number[];
  secondaryCloneSlotIndices: number[];
  referenceFrame: CompanionReferenceFrame;
  framing: 'visible-slots';
}

/**
 * Selects the single primary representative `CompanionInstance` and computes the exact `hiddenSlotIndices`
 * mask that hides the protagonist, weapons, effects, other companions, AND all secondary clone instances
 * (e.g. hiding `142:niao2zx2` slots `50..58` while capturing `67:niao2zx` slots `0..8`).
 */
export function planCompanionCaptureIsolation(input: {
  template: StaticTemplate;
  doc: SkelDoc;
  targetAsset: CompanionAssetInput | ResolvedCompanionAsset;
}): CompanionCaptureIsolation {
  const resolved: ResolvedCompanionAsset = 'mountedRegions' in input.targetAsset && 'primaryInstance' in input.targetAsset
    ? input.targetAsset
    : resolveCompanionAsset(input.template, input.doc, input.targetAsset);

  const primary = resolved.primaryInstance;
  const secondaryCloneInstances = resolved.instances.filter((inst) => inst.instanceId !== primary.instanceId);
  const mountedAssetSet = new Set(resolved.mountedRegions);
  const weaponRegions = new Set(
    classifyParts(input.template)
      .filter((p) => p.lane === 'weapon')
      .map((p) => p.regionName),
  );
  const lifecycle = analyzeCompanionRegionLifecycle(input.doc);

  const visibleSet = new Set<number>();
  for (const sIdx of primary.slots) {
    const slot = input.doc.slots[sIdx];
    const slotRegs = [...(lifecycle.slotAllRegions.get(sIdx) ?? [])];
    if (slotRegs.some((r) => mountedAssetSet.has(r))) {
      visibleSet.add(sIdx);
      continue;
    }
    if ((slot?.blendMode ?? 0) !== 0) continue;
    if (slotRegs.length > 0 && slotRegs.every((r) => weaponRegions.has(r) || TRUE_FX_OR_SHADOW_RE.test(r))) continue;
    visibleSet.add(sIdx);
  }

  const hiddenSlotIndices: number[] = [];
  for (let sIdx = 0; sIdx < input.doc.slots.length; sIdx += 1) {
    if (!visibleSet.has(sIdx)) hiddenSlotIndices.push(sIdx);
  }

  const secondaryCloneSlotIndices = [...new Set(secondaryCloneInstances.flatMap((i) => i.slots))].sort((a, b) => a - b);

  return {
    assetId: resolved.assetId,
    primaryInstance: primary,
    secondaryCloneInstances,
    visibleSlotIndices: [...visibleSet].sort((a, b) => a - b),
    hiddenSlotIndices,
    secondaryCloneSlotIndices,
    referenceFrame: resolved.referenceFrame,
    framing: 'visible-slots',
  };
}

/** Builds an isolated `SkelDoc` containing strictly the single representative `CompanionInstance` (all other entities & clones stripped). */
export function buildIsolatedCompanionSkeleton(doc: SkelDoc, isolation: CompanionCaptureIsolation): SkelDoc {
  return hideSkeletonSlots(doc, isolation.hiddenSlotIndices);
}

/** Evaluates the isolated companion skeleton at its optimal `TemporalReferenceFrame` using Stage 0 boundary-safe time semantics. */
export function evaluateIsolatedCompanionPose(
  doc: SkelDoc,
  isolation: CompanionCaptureIsolation,
): { isolatedDoc: SkelDoc; pose: EvaluatedPoseSnapshot; activeRegions: string[] } {
  const isolatedDoc = buildIsolatedCompanionSkeleton(doc, isolation);
  const st = isolation.referenceFrame.sampleTime;
  const { pose } = evaluateSampledPose(isolatedDoc, {
    animation: st.animation,
    sourceTimeSeconds: st.sourceTimeSeconds,
    samplingMode: st.samplingMode,
  });
  const activeRegions = [...activeRegionsForSlotsAtPose(isolatedDoc, pose, new Set(isolation.visibleSlotIndices))].sort();
  return { isolatedDoc, pose, activeRegions };
}

// ============================================================================
// Companion Parts Sheet Planning & Multi-Instance Atlas Remount Compilation
// ============================================================================

function guessCompanionPartLabel(doc: SkelDoc, regionName: string, isSwitchFrame: boolean): string {
  const lower = regionName.toLowerCase();
  let slotHint = '';
  for (const skin of doc.skins) {
    for (const gr of skin.slots) {
      for (const en of gr.entries) {
        const att = en.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
        if (attachmentPath(doc, en.key, att) === regionName) {
          slotHint = (doc.slots[gr.slot]?.name ?? '').toLowerCase();
          break;
        }
      }
      if (slotHint) break;
    }
    if (slotHint) break;
  }
  const combined = `${lower}_${slotHint}`;
  const prefix = isSwitchFrame ? 'ALT ' : '';
  if (/tou|head|jizui|erduo|toushi/u.test(combined)) return sanitizeSlotLabel(`${prefix}HEAD`);
  if (/chibang|chi[yz1-9_-]|wing/u.test(combined)) return sanitizeSlotLabel(`${prefix}WING`);
  if (/weilin|weiba|anwei|wei|tail/u.test(combined)) return sanitizeSlotLabel(`${prefix}TAIL`);
  if (/anbu|maan|_an\d*$/u.test(combined)) return sanitizeSlotLabel(`${prefix}SADDLE`);
  if (/jiangsheng/u.test(combined)) return sanitizeSlotLabel(`${prefix}REINS`);
  if (/mao/u.test(combined)) return sanitizeSlotLabel(`${prefix}MANE`);
  if (/ti\d*$|zhua/u.test(combined) && !/shenti/u.test(combined)) return sanitizeSlotLabel(`${prefix}HOOF`);
  if (/datui|xiaotui|dt[yz]|xt[yz]|tui/u.test(combined)) return sanitizeSlotLabel(`${prefix}LEG`);
  if (/shenti|xiong|bozi|_st\d*/u.test(combined)) return sanitizeSlotLabel(`${prefix}BODY`);
  return sanitizeSlotLabel(`${prefix}PART`);
}

export interface PlannedCompanionSheets {
  assetId: string;
  includedRegions: string[];
  skippedUnmountedRegions: string[];
  includedSwitchRegions: string[];
  placements: Map<string, PartPlacement>;
  labels: Map<string, string>;
  sheets: SheetPlan[];
}

/**
 * Plans companion parts sheet(s):
 * - Strictly skips `static_unreferenced` and `static_unmounted` dead slices (e.g. `ctm_qxxiaotui` on `主角召唤`);
 * - Includes both reference-frame parts and animation switch-frame parts (e.g. `211 祝融` `attack` spread wings `Yniao_chiY1-2`, `Yniao_chiZ1-2`).
 */
export function planCompanionPartsSheets(input: {
  template: StaticTemplate;
  doc: SkelDoc;
  asset: CompanionAssetInput | ResolvedCompanionAsset;
  backgroundColor: string;
  partMode?: 'template' | 'free';
  maxSheets?: number;
  customLabels?: Readonly<Record<string, string>> | null;
}): PlannedCompanionSheets {
  const resolved: ResolvedCompanionAsset = 'mountedRegions' in input.asset && 'primaryInstance' in input.asset
    ? input.asset
    : resolveCompanionAsset(input.template, input.doc, input.asset);

  const partByName = new Map(input.template.runtimeSets[0].parts.map((p) => [p.regionName, p]));
  const lifecycle = analyzeCompanionRegionLifecycle(input.doc);
  const partMode = input.partMode ?? 'template';
  const switchSet = new Set(resolved.switchFrameRegions);
  const phantomTopoLabels = resolved.kind === 'phantom_avatar'
    ? buildPhantomSubtreeSlotLabels({
        doc: input.doc,
        template: input.template,
        phantomRegions: resolved.mountedRegions,
        phantomRootBone: resolved.primaryInstance?.rootBone,
        referenceAnimation: resolved.referenceFrame.sampleTime.animation,
        referenceTimeSeconds: resolved.referenceFrame.sampleTime.effectiveTimeSeconds,
        labelOverrides: input.customLabels,
      })
    : null;

  const includedRegions: string[] = [];
  const skippedUnmountedRegions = new Set<string>(resolved.unmountedRegions);
  const placements = new Map<string, PartPlacement>();
  const labels = new Map<string, string>();
  const usedLabels = new Set<string>();
  const boxes: SheetPartSize[] = [];

  for (const regionName of resolved.mountedRegions) {
    const part = partByName.get(regionName);
    if (!part || !lifecycle.skinReferencedRegions.has(regionName) || !lifecycle.mountedRegions.has(regionName)) {
      skippedUnmountedRegions.add(regionName);
      continue;
    }
    const orig = { width: part.region.originalWidth, height: part.region.originalHeight };
    const box = partMode === 'free'
      ? freePlacement(orig)
      : { width: orig.width, height: orig.height, offsetX: 0, offsetY: 0 };
    includedRegions.push(regionName);
    placements.set(regionName, box);
    boxes.push({ regionName, width: box.width, height: box.height });

    const explicitOverride = input.customLabels?.[regionName] ?? input.template.custom?.labels?.[regionName];
    const baseLabel = explicitOverride
      ? (sanitizeSlotLabel(explicitOverride) || 'PART')
      : phantomTopoLabels?.get(regionName)
        ?? guessCompanionPartLabel(input.doc, regionName, switchSet.has(regionName));
    let unique = baseLabel;
    let suffix = 2;
    while (usedLabels.has(unique)) {
      const stem = baseLabel.slice(0, Math.max(1, 11 - String(suffix).length)).trimEnd();
      unique = sanitizeSlotLabel(`${stem} ${suffix}`);
      suffix += 1;
    }
    usedLabels.add(unique);
    labels.set(regionName, unique);
  }

  const sheets = boxes.length > 0
    ? planSheets(
        boxes,
        input.backgroundColor,
        input.maxSheets ?? (partMode === 'free' ? freeSheetMaxCount(boxes.length, FREE_MAX_SLOTS_PER_SHEET) : SHEET_MAX_COUNT),
        partMode === 'free'
          ? {
              labels,
              labelBand: LABEL_BAND_PX,
              minShortSide: FREE_MIN_SHORT_SIDE,
              minScale: FREE_MIN_SCALE,
              maxSlotsPerSheet: FREE_MAX_SLOTS_PER_SHEET,
            }
          : { labels, labelBand: LABEL_BAND_PX },
      )
    : [];

  return {
    assetId: resolved.assetId,
    includedRegions,
    skippedUnmountedRegions: [...skippedUnmountedRegions].sort(),
    includedSwitchRegions: includedRegions.filter((r) => switchSet.has(r)),
    placements,
    labels,
    sheets,
  };
}

export type CompanionHarmonizeHook = (
  regionName: string,
  originalImage: RgbaImage,
  asset: ResolvedCompanionAsset,
) => RgbaImage;

function defaultHarmonizeFallback(image: RgbaImage): RgbaImage {
  // Subtle warm-cool luminance-preserving tint shift when no external OKLab harmonizer is injected.
  const out = createImage(image.width, image.height);
  for (let i = 0; i < image.rgba.length; i += 4) {
    const a = image.rgba[i + 3];
    if (a === 0) continue;
    const r = image.rgba[i];
    const g = image.rgba[i + 1];
    const b = image.rgba[i + 2];
    const luma = 0.299 * r + 0.587 * g + 0.114 * b;
    out.rgba[i] = Math.max(0, Math.min(255, Math.round(luma * 0.4 + b * 0.6)));
    out.rgba[i + 1] = Math.max(0, Math.min(255, Math.round(luma * 0.35 + g * 0.65)));
    out.rgba[i + 2] = Math.max(0, Math.min(255, Math.round(luma * 0.3 + r * 0.7)));
    out.rgba[i + 3] = a;
  }
  return out;
}

export interface CompileCompanionOutputsInput {
  template: StaticTemplate;
  doc: SkelDoc;
  atlasDoc: AtlasDoc | string;
  pagesPma: readonly RgbaImage[];
  companions?: readonly (CompanionAssetInput | ResolvedCompanionAsset)[] | null;
  /** Per-asset policy (`'redesign'` default, `'harmonize'`, or `'hide'`). */
  companionPolicies?: Readonly<Record<string, CompanionPolicy>>;
  /** Newly generated straight-alpha textures keyed by `regionName` (shared across all instances of the companion!). */
  redesignedTextures?: ReadonlyMap<string, RgbaImage> | Readonly<Record<string, RgbaImage>>;
  /** Optional free-mode widened placements keyed by `regionName`. */
  widenedPlacements?: ReadonlyMap<string, PartPlacement>;
  /** Optional template straight-alpha originals keyed by `regionName` (fallback extracted from `atlasDoc + pagesPma`). */
  originals?: ReadonlyMap<string, RgbaImage>;
  /** Pluggable OKLab hue/lightness harmonization hook for `'harmonize'` policy. */
  harmonizeHook?: CompanionHarmonizeHook;
  maxSide?: number;
}

export interface CompiledCompanionAssetSummary {
  assetId: string;
  policy: CompanionPolicy;
  instanceCount: number;
  updatedRegions: string[];
  hiddenSlots: number[];
}

export interface CompileCompanionOutputsResult {
  doc: SkelDoc;
  skeletonBytes: Uint8Array;
  atlasDoc: AtlasDoc;
  atlasText: string;
  pagesPma: RgbaImage[];
  resolvedCompanions: ResolvedCompanionAsset[];
  summaries: CompiledCompanionAssetSummary[];
}

function lookupCompanionTexture(
  store: ReadonlyMap<string, RgbaImage> | Readonly<Record<string, RgbaImage>> | undefined,
  regionName: string,
): RgbaImage | undefined {
  if (!store) return undefined;
  return store instanceof Map ? store.get(regionName) : (store as Readonly<Record<string, RgbaImage>>)[regionName];
}

/**
 * Compiles companion track outputs (`'redesign' | 'harmonize' | 'hide'`) into a cloned `SkelDoc` and repacked `AtlasDoc`:
 * - Under `'redesign'`, replaced textures in the atlas are automatically shared by ALL `CompanionInstance`s
 *   (e.g. both `67:niao2zx` and `142:niao2zx2` on `211 祝融`), keeping 100% of independent animations, draw orders,
 *   mesh weights, deform keyframes, and `attack` spread-wing swaps intact!
 * - Under `'hide'`, strips setup attachments and `SLOT_ATTACHMENT` timelines across all instances via `hideSkeletonSlots`.
 * - Under `'harmonize'`, runs `harmonizeHook` across all mounted regions of the companion and repacks into the atlas.
 */
export function compileCompanionOutputs(input: CompileCompanionOutputsInput): CompileCompanionOutputsResult {
  const parsedAtlas = typeof input.atlasDoc === 'string'
    ? parseAtlasText(input.atlasDoc)
    : structuredClone(input.atlasDoc);
  const workingPages = input.pagesPma.map((p) => ({ width: p.width, height: p.height, rgba: p.rgba.slice() }));

  const resolvedCompanions: ResolvedCompanionAsset[] = input.companions
    ? input.companions.map((c) => ('mountedRegions' in c && 'primaryInstance' in c ? c : resolveCompanionAsset(input.template, input.doc, c)))
    : discoverCompanionAssets(input.template, input.doc);

  const partSizeByName = new Map(
    input.template.runtimeSets[0].parts.map((p) => [p.regionName, { width: p.region.originalWidth, height: p.region.originalHeight }]),
  );

  let workingDoc = structuredClone(input.doc);
  const slotsToHide = new Set<number>();
  const atlasReplacements: Array<{ name: string; image: RgbaImage }> = [];
  const summaries: CompiledCompanionAssetSummary[] = [];

  for (const asset of resolvedCompanions) {
    const policy: CompanionPolicy = input.companionPolicies?.[asset.assetId] ?? 'redesign';

    if (policy === 'hide') {
      const assetSlots = [...new Set(asset.instances.flatMap((i) => i.slots))].sort((a, b) => a - b);
      for (const s of assetSlots) slotsToHide.add(s);
      summaries.push({
        assetId: asset.assetId,
        policy: 'hide',
        instanceCount: asset.instances.length,
        updatedRegions: [],
        hiddenSlots: assetSlots,
      });
      continue;
    }

    if (policy === 'harmonize') {
      const updatedRegions: string[] = [];
      for (const regionName of asset.mountedRegions) {
        const orig = input.originals?.get(regionName) ?? extractRegionFromAtlasDoc(parsedAtlas, workingPages, regionName);
        if (!orig) continue;
        const harmonized = input.harmonizeHook
          ? input.harmonizeHook(regionName, orig, asset)
          : defaultHarmonizeFallback(orig);
        const targetSize = partSizeByName.get(regionName) ?? { width: orig.width, height: orig.height };
        const fitted = (harmonized.width === targetSize.width && harmonized.height === targetSize.height)
          ? harmonized
          : resizeRgba(harmonized, targetSize.width, targetSize.height);
        atlasReplacements.push({ name: regionName, image: premultiply(fitted) });
        updatedRegions.push(regionName);
      }
      summaries.push({
        assetId: asset.assetId,
        policy: 'harmonize',
        instanceCount: asset.instances.length,
        updatedRegions,
        hiddenSlots: [],
      });
      continue;
    }

    // `'redesign'`
    const updatedRegions: string[] = [];
    for (const regionName of asset.mountedRegions) {
      const tex = lookupCompanionTexture(input.redesignedTextures, regionName);
      if (!tex) continue;
      const targetSize = partSizeByName.get(regionName) ?? { width: tex.width, height: tex.height };
      const widePlacement = input.widenedPlacements?.get(regionName);

      if (
        widePlacement
        && (widePlacement.width !== targetSize.width || widePlacement.height !== targetSize.height || widePlacement.offsetX !== 0 || widePlacement.offsetY !== 0)
      ) {
        const origImg = input.originals?.get(regionName)
          ?? extractRegionFromAtlasDoc(parsedAtlas, workingPages, regionName)
          ?? createImage(targetSize.width, targetSize.height);
        const sizedTex = (tex.width === widePlacement.width && tex.height === widePlacement.height)
          ? tex
          : resizeRgba(tex, widePlacement.width, widePlacement.height);
        const canvas = widenInPlace(workingDoc, regionName, origImg, { image: sizedTex, placement: widePlacement }, null);
        const picture = createImage(canvas.width, canvas.height);
        writeRect(picture, sizedTex, widePlacement.offsetX - canvas.offsetX, widePlacement.offsetY - canvas.offsetY);
        atlasReplacements.push({ name: regionName, image: premultiply(picture) });
      } else {
        const fitted = (tex.width === targetSize.width && tex.height === targetSize.height)
          ? tex
          : resizeRgba(tex, targetSize.width, targetSize.height);
        atlasReplacements.push({ name: regionName, image: premultiply(fitted) });
      }
      updatedRegions.push(regionName);
    }

    summaries.push({
      assetId: asset.assetId,
      policy: 'redesign',
      instanceCount: asset.instances.length,
      updatedRegions,
      hiddenSlots: [],
    });
  }

  if (slotsToHide.size > 0) {
    workingDoc = hideSkeletonSlots(workingDoc, [...slotsToHide]);
  }

  if (!atlasReplacements.length) {
    return {
      doc: workingDoc,
      skeletonBytes: writeSkel(workingDoc),
      atlasDoc: parsedAtlas,
      atlasText: writeAtlasText(parsedAtlas),
      pagesPma: workingPages,
      resolvedCompanions,
      summaries,
    };
  }

  const repacked = repackAtlas({
    doc: parsedAtlas,
    pagesPma: workingPages,
    replace: atlasReplacements,
    ...(input.maxSide !== undefined ? { maxSide: input.maxSide } : {}),
  });

  return {
    doc: workingDoc,
    skeletonBytes: writeSkel(workingDoc),
    atlasDoc: repacked.doc,
    atlasText: writeAtlasText(repacked.doc),
    pagesPma: repacked.pagesPma,
    resolvedCompanions,
    summaries,
  };
}

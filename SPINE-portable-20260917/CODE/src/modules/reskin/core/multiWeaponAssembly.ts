// Multi-Weapon Group Canvas Planning, Cutout & Kinematic Skeleton Assembly:
// Driven by `WeaponGroup` definitions (structurally duck-typed for zero-friction interop with `@dna-plan`):
// - `independent`: dual/multi rigid weapons (e.g. `228 庞德` blade `00z_7` + shield `dun`) via per-unit
//   grip-guided canvases or a dual-chamber weapon canvas, rewriting each unit around its own grip bone.
// - `mirrored`: single texture shared across dual/transfer slots (e.g. `6017 典韦` left/right + `die` drop).
// - `chain`: hybrid strategy (e.g. `206 樊稠` freely reshaped rigid head `tieqiu` pinned at its rear
//   chain-connection anchor + 1:1 dimension-locked repeating chain links `liantiao2 / tielian1`).
// - `composite`: multi-texture rigid weapon sharing a grip bone (e.g. `201 张宝` `shanzi + shanzi1`)
//   preserving mutual bone-space seam geometry across draw-order layers.
// - `state_swap / articulated`: (`234 孟获` `wq/wq2`, `6002 赵忠` `jiandao1/jiandao2/ko`) enforcing
//   `mesh_preserving_repaint` across all coupled units so 0 `SkelMesh` vertices or `deform` timelines are lost.
// Pure module: no DOM, no bare npm package imports.

import type { StaticTemplate } from '../../template-index/staticTemplateContracts.ts';
import {
  refString,
  writeSkel,
  type SkelAnimation,
  type SkelDoc,
  type SkelMesh,
} from '../skel/codec.ts';
import {
  createSkeletonEvaluator,
  dominantBoneShare,
  fullControlBoneShare,
  meshSetupPointsInBone,
  meshWorldPoints,
  MIN_FULL_CONTROL_WEIGHT,
  skelAnimationDuration,
  type BoneWorld,
} from '../skel/pose.ts';
import { parseAtlasText, repackAtlas, writeAtlasText, type AtlasDoc } from './atlasWrite.ts';
import { classifyParts, idleAnimationOf } from './classify.ts';
import type {
  PartPlacement,
  RgbaImage,
  SheetPlan,
  WeaponPlacement,
  WeaponTarget,
  WeaponTurn,
  WeaponUse,
} from './contracts.ts';
import { createImage, parseHexColor, premultiply, readRect } from './image.ts';
import { borderBackground, keyOut } from './keying.ts';
import { bleedEdges, decontaminateSoftEdges, despillOutline, removeOutlineSpill } from './recover.ts';
import { resizeRgba } from './resample.ts';
import { matchResult, planSheets, SHEET_MAX_SCALE } from './sheet.ts';
import { drawSlotLabel, LABEL_BAND_PX } from './slotLabels.ts';
import {
  autoLengthFactor,
  extractWeapon,
  planWeaponCanvas,
  renderWeaponCanvas,
  scalePlacementAboutGrip,
  snapPlacementToGrip,
  WEAPON_EXPANSION,
  weaponLengthAlong,
  weaponSpan,
} from './weaponImage.ts';
import {
  attachmentPath,
  collectRigidAuditTimes,
  hideSkeletonSlots,
  isAnatomicalLimbFalseWeaponRegion,
  MAX_FIT_ERROR_PX,
  MAX_MULTI_ANIM_RIGID_RESIDUAL,
  MAX_RIGID_DEFORM_OFFSET,
  MIN_RIGID_FULL_CONTROL_SHARE,
  regionUvWorldPoint,
  replaceWeapon,
  weaponGrip,
  weaponImageAffine,
  weaponRegions,
  weaponSlots,
} from './weaponSkeleton.ts';

export type WeaponGroupRelation =
  | 'single'
  | 'independent'
  | 'composite'
  | 'state_swap'
  | 'mirrored'
  | 'articulated'
  | 'chain';

export type WeaponUnitStrategy =
  | 'rigid_free_reshape'
  | 'mesh_preserving_repaint'
  | 'repeating_chain_tile'
  | 'keep_original';

export type WeaponPolicy = 'custom_ref' | 'auto_theme' | 'keep_original' | 'hide';

export interface WeaponGroupConstraints {
  hasStateSwap: boolean;
  hasSharedTexture: boolean;
  hasPivotCoupling: boolean;
  hasSlotTransfer: boolean;
  hasRigidAssembly: boolean;
}

/** Structural duck-typed unit input compatible with `@dna-plan` `TemplateWeaponUnit`. */
export interface WeaponUnitInput {
  regionName: string;
  strategy?: WeaponUnitStrategy;
  uses?: readonly WeaponUse[];
  slots?: readonly number[];
  slotIndices?: readonly number[];
  originalSize?: { width: number; height: number };
  gripBone?: number | null;
  primaryBone?: number | null;
}

/** Structural duck-typed group input compatible with `@dna-plan` `WeaponGroup`. */
export interface WeaponGroupInput {
  groupId: string;
  label?: string;
  relation: WeaponGroupRelation;
  enforceSharedGeometry: boolean;
  constraints?: Partial<WeaponGroupConstraints>;
  units: readonly WeaponUnitInput[];
}

export interface WeaponUnitRigidityReport {
  regionName: string;
  isRigid: boolean;
  isMounted: boolean;
  reason: 'ok' | 'unmounted' | 'linked-mesh' | 'not-rigid-grip' | 'deforming-mesh';
  uses: WeaponUse[];
  minDominantBoneShare: number;
  minFullControlBoneShare: number;
  maxSetupFitErrorPx: number;
  maxDeformOffset: number;
  maxWorldResidual: number;
}

export interface ResolvedWeaponUnit {
  regionName: string;
  strategy: WeaponUnitStrategy;
  originalSize: { width: number; height: number };
  /** Ordered with active setup/idle grip uses FIRST so `uses[0]` is always the primary held attachment. */
  uses: WeaponUse[];
  slots: number[];
  primaryGripBone: number;
  grip: { x: number; y: number; dirX: number; dirY: number } | null;
  /** Unclamped bone `(0, 0)` projection in original image pixels (critical for rear-collar chain anchors). */
  unclampedBoneOriginPx: { x: number; y: number } | null;
  rigidity: WeaponUnitRigidityReport;
}

export interface ResolvedWeaponGroup {
  groupId: string;
  label: string;
  relation: WeaponGroupRelation;
  enforceSharedGeometry: boolean;
  constraints: WeaponGroupConstraints;
  units: ResolvedWeaponUnit[];
}

const RIGID_AUDIT_HZ = 15;
const CHAIN_TILE_TOKEN_RE = /(?:^|[_/\d-])(?:liantiao|tielian|tiehuan|suolian|chain|link)\d*$/iu;

function fitAffineLocal(pixels: Array<[number, number]>, points: Array<[number, number]>): { affine: number[]; maxError: number } {
  const m = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const rx = [0, 0, 0];
  const ry = [0, 0, 0];
  pixels.forEach(([px, py], index) => {
    const row = [px, py, 1];
    for (let i = 0; i < 3; i += 1) {
      for (let j = 0; j < 3; j += 1) m[i][j] += row[i] * row[j];
      rx[i] += row[i] * points[index][0];
      ry[i] += row[i] * points[index][1];
    }
  });
  const det3 = (a: number[][]) =>
    a[0][0] * (a[1][1] * a[2][2] - a[1][2] * a[2][1])
    - a[0][1] * (a[1][0] * a[2][2] - a[1][2] * a[2][0])
    + a[0][2] * (a[1][0] * a[2][1] - a[1][1] * a[2][0]);
  const d = det3(m);
  if (Math.abs(d) < 1e-12) return { affine: [1, 0, 0, 0, -1, 0], maxError: Infinity };
  const solve = (rhs: number[]) =>
    [0, 1, 2].map((col) => det3(m.map((row, i) => row.map((v, j) => (j === col ? rhs[i] : v)))) / d);
  const [a, b, c] = solve(rx);
  const [dd, e, f] = solve(ry);
  const unitsPerPixel = Math.sqrt(Math.abs(a * e - b * dd)) || 1;
  let maxError = 0;
  pixels.forEach(([px, py], index) => {
    const err = Math.hypot(a * px + b * py + c - points[index][0], dd * px + e * py + f - points[index][1]) / unitsPerPixel;
    if (err > maxError) maxError = err;
  });
  return { affine: [a, b, c, dd, e, f], maxError };
}

function collectAuditTimestamps(anim: SkelAnimation): number[] {
  const end = skelAnimationDuration(anim);
  const ticks = Array.from({ length: Math.floor(end * RIGID_AUDIT_HZ) + 1 }, (_, i) => i / RIGID_AUDIT_HZ);
  const groupTimes = (groups: ReadonlyArray<{ timelines: ReadonlyArray<{ frames: ReadonlyArray<{ values: readonly unknown[] }> }> }>) =>
    groups.flatMap((g) => g.timelines.flatMap((tl) => tl.frames.map((f) => f.values[0] as number)));
  const times = new Set<number>([
    0,
    end,
    ...ticks,
    ...groupTimes(anim.bones),
    ...groupTimes(anim.slots),
    ...groupTimes(anim.paths),
    ...anim.ik.flatMap((tl) => tl.frames.map((f) => f.values[0] as number)),
    ...anim.transform.flatMap((tl) => tl.frames.map((f) => f.values[0] as number)),
    ...anim.deform.flatMap((d) => d.slots.flatMap((s) => s.attachments.flatMap((a) => a.frames.map((f) => f.time)))),
  ]);
  return [...times].filter((t) => Number.isFinite(t) && t >= 0).sort((a, b) => a - b);
}

/** Collects all attachment uses of `regionName` in `doc`, ordering active setup/idle grip uses FIRST. */
export function collectOrderedWeaponUses(
  template: StaticTemplate,
  doc: SkelDoc,
  regionName: string,
): { uses: WeaponUse[]; hasLinkedMesh: boolean; isMounted: boolean } {
  const rawUses: Array<WeaponUse & { activePriority: number }> = [];
  let hasLinkedMesh = false;
  const idleName = idleAnimationOf(template);
  const idleAnim = doc.animations.find((a) => a.name === idleName);

  const mountedPairs = new Set<string>();
  doc.slots.forEach((slot, slotIdx) => {
    const setupAtt = refString(doc, slot.attachment);
    if (setupAtt) mountedPairs.add(`${slotIdx}\0${setupAtt}`);
  });
  for (const anim of doc.animations) {
    for (const sl of anim.slots) {
      for (const tl of sl.timelines) {
        if (tl.type !== 0) continue;
        for (const frame of tl.frames) {
          const attName = refString(doc, Number(frame.values[1] ?? 0));
          if (attName) mountedPairs.add(`${sl.slot}\0${attName}`);
        }
      }
    }
  }

  let isMounted = false;
  doc.skins.forEach((skin, skinIndex) => {
    for (const group of skin.slots) {
      const slot = doc.slots[group.slot];
      const setupName = slot ? refString(doc, slot.attachment) : null;
      const idleTl = idleAnim?.slots.find((s) => s.slot === group.slot)?.timelines.find((t) => t.type === 0);
      const idleNames = new Set<string>();
      if (idleTl) {
        for (const f of idleTl.frames) {
          const n = refString(doc, Number(f.values[1] ?? 0));
          if (n) idleNames.add(n);
        }
      }
      for (const entry of group.entries) {
        const att = entry.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
        if (attachmentPath(doc, entry.key, att) !== regionName) continue;
        const keyName = refString(doc, entry.key) ?? '';
        if (mountedPairs.has(`${group.slot}\0${keyName}`)) isMounted = true;
        if (att.type === 'linkedmesh') {
          hasLinkedMesh = true;
          continue;
        }
        const activeInSetup = setupName === keyName;
        const activeInIdle = idleTl ? idleNames.has(keyName) : activeInSetup;
        const activePriority = activeInSetup && activeInIdle ? 0 : activeInIdle || activeInSetup ? 1 : 2;
        rawUses.push({
          skin: skinIndex,
          slot: group.slot,
          attachment: keyName,
          kind: att.type,
          activePriority,
        });
      }
    }
  });

  const meshKeys = new Set(rawUses.filter((u) => u.kind === 'mesh').map((u) => `${u.slot}/${u.attachment}`));
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      for (const entry of group.entries) {
        if (entry.attachment.type === 'linkedmesh' && meshKeys.has(`${group.slot}/${refString(doc, entry.attachment.parent)}`)) {
          hasLinkedMesh = true;
        }
      }
    }
  }

  rawUses.sort((a, b) => a.activePriority - b.activePriority || a.slot - b.slot);
  return {
    uses: rawUses.map(({ skin, slot, attachment, kind }) => ({ skin, slot, attachment, kind })),
    hasLinkedMesh,
    isMounted,
  };
}

/** Per-unit 4-Gate Kinematic Rigidity Audit (works cleanly on multi-weapon templates where `auditWeaponRigidity` stops at `multi-part`). */
export function auditWeaponUnitRigidity(
  template: StaticTemplate,
  doc: SkelDoc,
  regionName: string,
  originalSize: { width: number; height: number },
): WeaponUnitRigidityReport {
  const { uses, hasLinkedMesh, isMounted } = collectOrderedWeaponUses(template, doc, regionName);
  if (!uses.length || !isMounted) {
    return {
      regionName,
      isRigid: false,
      isMounted: false,
      reason: 'unmounted',
      uses,
      minDominantBoneShare: 1,
      minFullControlBoneShare: 1,
      maxSetupFitErrorPx: 0,
      maxDeformOffset: 0,
      maxWorldResidual: 0,
    };
  }
  if (hasLinkedMesh) {
    return {
      regionName,
      isRigid: false,
      isMounted: true,
      reason: 'linked-mesh',
      uses,
      minDominantBoneShare: 1,
      minFullControlBoneShare: 1,
      maxSetupFitErrorPx: 0,
      maxDeformOffset: 0,
      maxWorldResidual: 0,
    };
  }

  const meshUses = uses.filter((u) => u.kind === 'mesh');
  if (!meshUses.length) {
    return {
      regionName,
      isRigid: true,
      isMounted: true,
      reason: 'ok',
      uses,
      minDominantBoneShare: 1,
      minFullControlBoneShare: 1,
      maxSetupFitErrorPx: 0,
      maxDeformOffset: 0,
      maxWorldResidual: 0,
    };
  }

  let minDominant = 1;
  let minFullControl = 1;
  let maxFitError = 0;
  let maxDeformOffset = 0;
  let maxWorldResidual = 0;
  let failReason: 'not-rigid-grip' | 'deforming-mesh' | null = null;

  const sameSizeBox: WeaponPlacement = {
    width: originalSize.width,
    height: originalSize.height,
    offsetX: 0,
    offsetY: 0,
  };

  for (const use of meshUses) {
    const entry = doc.skins[use.skin]?.slots
      .find((g) => g.slot === use.slot)?.entries
      .find((e) => refString(doc, e.key) === use.attachment);
    if (!entry || entry.attachment.type !== 'mesh') continue;
    const mesh = entry.attachment as SkelMesh;
    const slotBone = doc.slots[use.slot].bone;
    const pts = meshSetupPointsInBone(doc, mesh, slotBone, slotBone);
    const px = pts.map((_, idx): [number, number] => [
      mesh.uvs[idx * 2] * originalSize.width,
      mesh.uvs[idx * 2 + 1] * originalSize.height,
    ]);
    const fit = fitAffineLocal(px, pts);
    const domShare = dominantBoneShare(mesh, slotBone);
    const fullShare = fullControlBoneShare(mesh, slotBone, MIN_FULL_CONTROL_WEIGHT);
    minDominant = Math.min(minDominant, domShare);
    minFullControl = Math.min(minFullControl, fullShare);
    maxFitError = Math.max(maxFitError, fit.maxError);

    // Gate 1: Full-control single-bone weight & setup-pose undistorted UV affine check (`MAX_FIT_ERROR_PX = 1.5`).
    if (
      fullShare < MIN_RIGID_FULL_CONTROL_SHARE - 1e-9
      || !Number.isFinite(fit.maxError)
      || fit.maxError > MAX_FIT_ERROR_PX
    ) {
      failReason ??= 'not-rigid-grip';
    }

    for (const anim of doc.animations) {
      for (const dSkin of anim.deform) {
        if (dSkin.skin !== use.skin) continue;
        for (const dSlot of dSkin.slots) {
          if (dSlot.slot !== use.slot) continue;
          for (const dAtt of dSlot.attachments) {
            if (refString(doc, dAtt.key) !== use.attachment) continue;
            for (const frame of dAtt.frames) {
              for (const val of frame.values) {
                const abs = Math.abs(val);
                if (abs > maxDeformOffset) maxDeformOffset = abs;
              }
            }
          }
        }
      }
    }
    if (maxDeformOffset > MAX_RIGID_DEFORM_OFFSET) {
      failReason ??= 'deforming-mesh';
    }

    // Gate 3: Cross-animation world-space vertex residual check against simulated rigid RegionAttachment (`regionUvWorldPoint`).
    if (Number.isFinite(fit.maxError)) {
      const [simRegion] = weaponRegions(doc, { regionName, uses: [use] }, originalSize, sameSizeBox, null);
      const skinName = doc.skins[use.skin]?.isDefault
        ? 'default'
        : (refString(doc, doc.skins[use.skin]?.name ?? 0) ?? undefined);
      const evaluator = createSkeletonEvaluator(doc, skinName);

      const checkPose = (bones: readonly BoneWorld[], deform: readonly number[] | null) => {
        const mPts = meshWorldPoints(mesh, slotBone, bones, deform);
        const bone = bones[slotBone];
        if (!bone) return;
        for (let i = 0; i < mPts.length; i += 1) {
          const u = mesh.uvs[i * 2];
          const v = mesh.uvs[i * 2 + 1];
          const [rx, ry] = regionUvWorldPoint(simRegion, bone, u, v);
          const err = Math.hypot(mPts[i][0] - rx, mPts[i][1] - ry);
          if (err > maxWorldResidual) maxWorldResidual = err;
        }
      };

      evaluator.setToSetupPose();
      const setupPose = evaluator.snapshot();
      if (setupPose.activeSlots.some((s) => s.slot === use.slot && s.attachment === use.attachment)) {
        checkPose(setupPose.bones, null);
      }
      for (const anim of doc.animations) {
        if (!anim.name) continue;
        for (const t of collectRigidAuditTimes(anim)) {
          evaluator.setToSetupPose();
          evaluator.applyAnimation(anim.name, t, false);
          const pose = evaluator.snapshot();
          if (!pose.activeSlots.some((s) => s.slot === use.slot && s.attachment === use.attachment)) continue;
          checkPose(pose.bones, evaluator.getDeform(use.slot, use.attachment));
        }
      }
      if (maxWorldResidual > MAX_MULTI_ANIM_RIGID_RESIDUAL) {
        failReason ??= maxDeformOffset > MAX_RIGID_DEFORM_OFFSET ? 'deforming-mesh' : 'not-rigid-grip';
      }
    }
  }

  return {
    regionName,
    isRigid: failReason === null,
    isMounted: true,
    reason: failReason ?? 'ok',
    uses,
    minDominantBoneShare: minDominant,
    minFullControlBoneShare: minFullControl,
    maxSetupFitErrorPx: maxFitError,
    maxDeformOffset,
    maxWorldResidual,
  };
}

function unclampedBoneOriginInImage(
  doc: SkelDoc,
  use: WeaponUse,
  originalSize: { width: number; height: number },
): { x: number; y: number } | null {
  const [a, b, c, d, e, f] = weaponImageAffine(doc, use, originalSize);
  const det = a * e - b * d;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null;
  const x = (b * f - c * e) / det;
  const y = (c * d - a * f) / det;
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function isRepeatingChainTileUnit(doc: SkelDoc, regionName: string, uses: readonly WeaponUse[], size: { width: number; height: number }): boolean {
  if (uses.length >= 4 && Math.max(size.width, size.height) <= 96) return true;
  if (CHAIN_TILE_TOKEN_RE.test(regionName) && uses.length >= 3) return true;
  const chainSlotCount = uses.filter((u) => CHAIN_TILE_TOKEN_RE.test(doc.slots[u.slot]?.name ?? '')).length;
  return chainSlotCount >= 3 && Math.max(size.width, size.height) <= 120;
}

function isLeftOrRightLimbBone(doc: SkelDoc, boneIndex: number): 'left' | 'right' | null {
  for (let b = boneIndex, guard = 0; b > 0 && b < doc.bones.length && guard <= doc.bones.length; b = doc.bones[b].parent, guard += 1) {
    const n = doc.bones[b]?.name ?? '';
    if (/(?:zuo|left|^z(?:shou|xiaobi|dabi|bi))/iu.test(n)) return 'left';
    if (/(?:you|right|^y(?:shou|xiaobi|dabi|bi))/iu.test(n)) return 'right';
  }
  return null;
}

const BOW_BODY_OR_LIMB_UNIT_RE =
  /^(?:gong|gonga\d*|gongshang|gongxia|bow(?:_?(?:upper|lower|limb|body))?)$/iu;
const BOWSTRING_UNIT_RE = /(?:^|[_-])(?:gong)?xian\d*$/iu;
const ARM_OR_HAND_LIMB_TOKEN_RE =
  /(?:^|[_/\d-])(?:zuo|zou|you|left|right|z|y)?(?:shou|sho|shouzhang|shouwan|huwan|xiaobi|qianbi|xiabi|dabi|shangbi|hand|wrist|forearm|upper[_-]?arm|arm)(?:$|[_/\d-])/iu;

function isBowBodyOrStringWeaponRegion(regionName: string): boolean {
  const base = regionName.split('/').at(-1) ?? regionName;
  return BOW_BODY_OR_LIMB_UNIT_RE.test(base) || BOWSTRING_UNIT_RE.test(base);
}

function isBoneDescendantLocal(doc: SkelDoc, bone: number, ancestor: number): boolean {
  if (bone < 0 || ancestor < 0) return false;
  for (let cur = bone, guard = 0; cur >= 0 && cur < doc.bones.length && guard <= doc.bones.length; cur = doc.bones[cur].parent, guard += 1) {
    if (cur === ancestor) return true;
  }
  return false;
}

function isArmOrHandBoneChain(doc: SkelDoc, boneIndex: number): boolean {
  if (isLeftOrRightLimbBone(doc, boneIndex) !== null) return true;
  for (let b = boneIndex, guard = 0; b > 0 && b < doc.bones.length && guard <= doc.bones.length; b = doc.bones[b].parent, guard += 1) {
    if (ARM_OR_HAND_LIMB_TOKEN_RE.test(doc.bones[b]?.name ?? '')) return true;
  }
  return false;
}

function isProximalHandheldHiltForChain(
  doc: SkelDoc,
  unitBones: readonly number[],
  chainLinkBones: ReadonlySet<number>,
): boolean {
  const validBones = unitBones.filter((b) => b > 0);
  if (!validBones.length || !chainLinkBones.size) return false;
  // Must reside on a hand/arm bone chain, must NOT descend from any chain-link bone, and must be a strict ancestor of at least one chain-link bone.
  const onArm = validBones.some((rb) => isArmOrHandBoneChain(doc, rb));
  if (!onArm) return false;
  const descendsFromChain = validBones.some((rb) => [...chainLinkBones].some((cb) => isBoneDescendantLocal(doc, rb, cb)));
  if (descendsFromChain) return false;
  return validBones.some((rb) => [...chainLinkBones].some((cb) => cb !== rb && isBoneDescendantLocal(doc, cb, rb)));
}

/**
 * Discovers & classifies `ResolvedWeaponGroup[]` directly from `(template, doc)` when pre-built DNA groups
 * are not passed, accurately handling `single`, `independent`, `mirrored`, `chain`, `composite`, `state_swap`, and `articulated`.
 */
export function analyzeWeaponGroups(template: StaticTemplate, doc: SkelDoc): ResolvedWeaponGroup[] {
  void collectAuditTimestamps;
  const weaponParts = classifyParts(template).filter(
    (p) => p.lane === 'weapon' && !isAnatomicalLimbFalseWeaponRegion(doc, p.regionName),
  );
  if (!weaponParts.length) return [];

  const partSizeByName = new Map(
    template.runtimeSets[0].parts.map((p) => [p.regionName, { width: p.region.originalWidth, height: p.region.originalHeight }]),
  );

  const audits = weaponParts
    .map((p) => auditWeaponUnitRigidity(template, doc, p.regionName, partSizeByName.get(p.regionName) ?? { width: 1, height: 1 }))
    .filter((report) => report.isMounted && report.uses.length > 0);

  if (!audits.length) return [];

  const buildResolvedUnit = (report: WeaponUnitRigidityReport, strategy: WeaponUnitStrategy): ResolvedWeaponUnit => {
    const originalSize = partSizeByName.get(report.regionName) ?? { width: 1, height: 1 };
    const primaryUse = report.uses[0];
    const target: WeaponTarget = { regionName: report.regionName, uses: report.uses };
    return {
      regionName: report.regionName,
      strategy,
      originalSize,
      uses: report.uses,
      slots: [...new Set(report.uses.map((u) => u.slot))].sort((a, b) => a - b),
      primaryGripBone: primaryUse ? doc.slots[primaryUse.slot].bone : 0,
      grip: primaryUse ? weaponGrip(doc, target, originalSize) : null,
      unclampedBoneOriginPx: primaryUse ? unclampedBoneOriginInImage(doc, primaryUse, originalSize) : null,
      rigidity: report,
    };
  };

  // Detect chain group (repeating link tiles + distal/root strike head, separating any proximal handheld hilt like `218 夏侯惇` `z_wuqi1_1`).
  const chainTiles = audits.filter((r) => isRepeatingChainTileUnit(doc, r.regionName, r.uses, partSizeByName.get(r.regionName)!));
  if (chainTiles.length > 0 && audits.length > chainTiles.length) {
    const chainBoneSet = new Set<number>(
      chainTiles.flatMap((ct) => ct.uses.map((u) => doc.slots[u.slot]?.bone ?? -1)).filter((b) => b > 0),
    );
    const nonTiles = audits.filter((r) => !chainTiles.includes(r));
    const strikeHeads = nonTiles.filter((r) => !isProximalHandheldHiltForChain(
      doc,
      r.uses.map((u) => doc.slots[u.slot]?.bone ?? -1),
      chainBoneSet,
    ));
    const effectiveHeads = strikeHeads.length > 0 ? strikeHeads : nonTiles;
    const separateHilts = strikeHeads.length > 0 ? nonTiles.filter((r) => !strikeHeads.includes(r)) : [];

    const outChainGroups: ResolvedWeaponGroup[] = [];
    for (const hilt of separateHilts) {
      const hiltStrategy: WeaponUnitStrategy = hilt.isRigid ? 'rigid_free_reshape' : 'mesh_preserving_repaint';
      outChainGroups.push({
        groupId: `weapon-single-${hilt.regionName}`,
        label: `主手剑柄 (${hilt.regionName})`,
        relation: 'single',
        enforceSharedGeometry: false,
        constraints: {
          hasStateSwap: false,
          hasSharedTexture: hilt.uses.length > 1,
          hasPivotCoupling: false,
          hasSlotTransfer: hilt.uses.some((u) => refString(doc, doc.slots[u.slot]?.attachment ?? 0) !== u.attachment),
          hasRigidAssembly: hilt.isRigid,
        },
        units: [buildResolvedUnit(hilt, hiltStrategy)],
      });
    }

    const units: ResolvedWeaponUnit[] = [
      ...effectiveHeads.map((r) => buildResolvedUnit(r, r.isRigid ? 'rigid_free_reshape' : 'mesh_preserving_repaint')),
      ...chainTiles.map((r) => buildResolvedUnit(r, 'repeating_chain_tile')),
    ];
    outChainGroups.push({
      groupId: 'weapon-chain-0',
      label: '锁链武器组',
      relation: 'chain',
      enforceSharedGeometry: false,
      constraints: {
        hasStateSwap: false,
        hasSharedTexture: true,
        hasPivotCoupling: true,
        hasSlotTransfer: false,
        hasRigidAssembly: effectiveHeads.every((h) => h.isRigid),
      },
      units,
    });
    return outChainGroups;
  }

  // Single mounted weapon texture (`single` or `mirrored`).
  if (audits.length === 1) {
    const only = audits[0];
    const activeSetupSlots = only.uses.filter((u) => refString(doc, doc.slots[u.slot]?.attachment ?? 0) === u.attachment);
    const activeHands = new Set(activeSetupSlots.map((u) => isLeftOrRightLimbBone(doc, doc.slots[u.slot].bone)).filter(Boolean));
    const isMirrored = activeSetupSlots.length >= 2 && (activeHands.size >= 2 || new Set(activeSetupSlots.map((u) => doc.slots[u.slot].bone)).size >= 2);
    const hasSlotTransfer = only.uses.some((u) => refString(doc, doc.slots[u.slot]?.attachment ?? 0) !== u.attachment);
    const strategy: WeaponUnitStrategy = only.isRigid ? 'rigid_free_reshape' : 'mesh_preserving_repaint';
    return [{
      groupId: isMirrored ? 'weapon-mirrored-0' : 'weapon-single-0',
      label: isMirrored ? '镜像双持武器组' : '主武器',
      relation: isMirrored ? 'mirrored' : 'single',
      enforceSharedGeometry: true,
      constraints: {
        hasStateSwap: false,
        hasSharedTexture: only.uses.length > 1,
        hasPivotCoupling: false,
        hasSlotTransfer,
        hasRigidAssembly: only.isRigid,
      },
      units: [buildResolvedUnit(only, strategy)],
    }];
  }

  // Partition multi-texture weapons into connected components by:
  // 1) shared slot (`state_swap`),
  // 2) exact same primary bone (`composite`), or
  // 3) shared dedicated weapon-pivot parent bone (`articulated`, e.g. `24:ko` on `6002 赵忠`).
  const auditByName = new Map(audits.map((a) => [a.regionName, a]));
  const weaponBones = new Set(audits.map((a) => doc.slots[a.uses[0].slot].bone));
  const adjacency = new Map<string, Set<string>>(audits.map((a) => [a.regionName, new Set()]));
  const connect = (a: string, b: string) => {
    if (a === b) return;
    adjacency.get(a)?.add(b);
    adjacency.get(b)?.add(a);
  };

  // Same-slot multi-region swap -> connected (`state_swap` / `articulated`).
  const regionsBySlot = new Map<number, string[]>();
  for (const a of audits) {
    for (const u of a.uses) {
      const list = regionsBySlot.get(u.slot) ?? [];
      if (!list.includes(a.regionName)) list.push(a.regionName);
      regionsBySlot.set(u.slot, list);
    }
  }
  for (const list of regionsBySlot.values()) {
    for (let i = 1; i < list.length; i += 1) connect(list[0], list[i]);
  }

  // Identify bones that directly carry character-lane hand/body attachments so independent dangles
  // hanging from a character's hand bone (e.g. `201 张宝` floating `zheng*` under hand bone `22:bone20`,
  // or `233 华佗` flexible charm under staff hand) never drag rigid weapons down into mesh repaint!
  const charRegions = new Set(classifyParts(template).filter((p) => p.lane === 'character').map((p) => p.regionName));
  const characterCarryingBones = new Set<number>();
  for (const skin of doc.skins) {
    for (const gr of skin.slots) {
      for (const en of gr.entries) {
        const att = en.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
        const r = attachmentPath(doc, en.key, att);
        if (r && charRegions.has(r)) characterCarryingBones.add(doc.slots[gr.slot].bone);
      }
    }
  }
  const isDedicatedWeaponPivotBone = (bIdx: number) =>
    bIdx > 0 && weaponBones.has(bIdx) && !characterCarryingBones.has(bIdx);

  // Same primary bone (`composite`, e.g. `shanzi + shanzi1` both on `22:bone20`) or dedicated weapon pivot parent (`24:ko`).
  for (let i = 0; i < audits.length; i += 1) {
    for (let j = i + 1; j < audits.length; j += 1) {
      const a = audits[i];
      const b = audits[j];
      if (isBowBodyOrStringWeaponRegion(a.regionName) && isBowBodyOrStringWeaponRegion(b.regionName)) {
        connect(a.regionName, b.regionName);
        continue;
      }
      const boneA = doc.slots[a.uses[0].slot].bone;
      const boneB = doc.slots[b.uses[0].slot].bone;
      if (boneA === boneB && a.isRigid === b.isRigid) {
        connect(a.regionName, b.regionName);
        continue;
      }
      const parentA = doc.bones[boneA]?.parent ?? -1;
      const parentB = doc.bones[boneB]?.parent ?? -1;
      const pivotCoupled =
        (parentA === boneB && isDedicatedWeaponPivotBone(boneB) && (a.isRigid === b.isRigid || doc.bones[boneB]?.name === 'ko'))
        || (parentB === boneA && isDedicatedWeaponPivotBone(boneA) && (a.isRigid === b.isRigid || doc.bones[boneA]?.name === 'ko'))
        || (parentA > 0 && parentA === parentB && isDedicatedWeaponPivotBone(parentA));
      if (pivotCoupled) {
        connect(a.regionName, b.regionName);
      }
    }
  }

  const visited = new Set<string>();
  const components: WeaponUnitRigidityReport[][] = [];
  for (const a of audits) {
    if (visited.has(a.regionName)) continue;
    const comp: WeaponUnitRigidityReport[] = [];
    const queue = [a.regionName];
    visited.add(a.regionName);
    while (queue.length) {
      const cur = queue.shift()!;
      comp.push(auditByName.get(cur)!);
      for (const nxt of adjacency.get(cur) ?? []) {
        if (!visited.has(nxt)) {
          visited.add(nxt);
          queue.push(nxt);
        }
      }
    }
    components.push(comp);
  }

  // If multiple disconnected rigid singletons exist (e.g. `228 庞德` `00z_7` blade + `dun` shield), bundle them as one `independent` group!
  const disconnectedRigidSingletons = components.filter((c) => c.length === 1 && c[0].isRigid);
  const otherComponents = components.filter((c) => !(c.length === 1 && c[0].isRigid));
  const outGroups: ResolvedWeaponGroup[] = [];

  if (disconnectedRigidSingletons.length >= 2) {
    const reports = disconnectedRigidSingletons.map((c) => c[0]);
    outGroups.push({
      groupId: 'weapon-independent-0',
      label: '独立多武器组',
      relation: 'independent',
      enforceSharedGeometry: false,
      constraints: {
        hasStateSwap: false,
        hasSharedTexture: reports.some((r) => r.uses.length > 1),
        hasPivotCoupling: false,
        hasSlotTransfer: reports.some((r) => r.uses.some((u) => refString(doc, doc.slots[u.slot]?.attachment ?? 0) !== u.attachment)),
        hasRigidAssembly: true,
      },
      units: reports.map((r) => buildResolvedUnit(r, 'rigid_free_reshape')),
    });
  } else if (disconnectedRigidSingletons.length === 1) {
    const only = disconnectedRigidSingletons[0][0];
    outGroups.push({
      groupId: `weapon-single-${only.regionName}`,
      label: `刚性武器 (${only.regionName})`,
      relation: 'single',
      enforceSharedGeometry: false,
      constraints: {
        hasStateSwap: false,
        hasSharedTexture: only.uses.length > 1,
        hasPivotCoupling: false,
        hasSlotTransfer: only.uses.some((u) => refString(doc, doc.slots[u.slot]?.attachment ?? 0) !== u.attachment),
        hasRigidAssembly: true,
      },
      units: [buildResolvedUnit(only, 'rigid_free_reshape')],
    });
  }

  otherComponents.forEach((comp, idx) => {
    if (comp.length === 1) {
      const r = comp[0];
      outGroups.push({
        groupId: `weapon-mesh-${idx}`,
        label: `保网格武器 (${r.regionName})`,
        relation: 'single',
        enforceSharedGeometry: true,
        constraints: {
          hasStateSwap: false,
          hasSharedTexture: r.uses.length > 1,
          hasPivotCoupling: false,
          hasSlotTransfer: r.uses.some((u) => refString(doc, doc.slots[u.slot]?.attachment ?? 0) !== u.attachment),
          hasRigidAssembly: false,
        },
        units: [buildResolvedUnit(r, 'mesh_preserving_repaint')],
      });
      return;
    }

    const compNames = new Set(comp.map((r) => r.regionName));
    const hasSameSlotSwap = [...regionsBySlot.values()].some((list) => list.filter((n) => compNames.has(n)).length >= 2);
    const primaryBones = comp.map((r) => doc.slots[r.uses[0].slot].bone);
    const uniquePrimaryBones = new Set(primaryBones);
    const compBoneSet = new Set(primaryBones);
    const hasPivotCoupling = primaryBones.some((b) => compBoneSet.has(doc.bones[b]?.parent ?? -1));
    const allRigid = comp.every((r) => r.isRigid);

    const isBowComposite = comp.every((r) => isBowBodyOrStringWeaponRegion(r.regionName));
    let relation: WeaponGroupRelation;
    if (isBowComposite) relation = 'composite';
    else if (hasPivotCoupling && uniquePrimaryBones.size >= 2) relation = 'articulated';
    else if (hasSameSlotSwap) relation = 'state_swap';
    else if (uniquePrimaryBones.size === 1) relation = 'composite';
    else relation = 'state_swap';

    const enforceSharedGeometry = true;
    const unitStrategy: WeaponUnitStrategy = allRigid && relation === 'composite'
      ? 'rigid_free_reshape'
      : 'mesh_preserving_repaint';

    outGroups.push({
      groupId: `weapon-${relation}-${idx}`,
      label: `耦合武器组 (${relation})`,
      relation,
      enforceSharedGeometry,
      constraints: {
        hasStateSwap: hasSameSlotSwap,
        hasSharedTexture: comp.some((r) => r.uses.length > 1),
        hasPivotCoupling,
        hasSlotTransfer: comp.some((r) => r.uses.some((u) => refString(doc, doc.slots[u.slot]?.attachment ?? 0) !== u.attachment)),
        hasRigidAssembly: unitStrategy === 'rigid_free_reshape',
      },
      units: comp.map((r) => buildResolvedUnit(r, unitStrategy)),
    });
  });

  return outGroups;
}

/**
 * Resolves duck-typed `WeaponGroupInput[]` (from `@dna-plan`) or auto-discovers groups from `(template, doc)`,
 * attaching ordered attachment `uses`, `grip`, and enforcing `enforceSharedGeometry` mesh-preservation safety!
 */
export function resolveWeaponGroups(
  template: StaticTemplate,
  doc: SkelDoc,
  groups?: readonly WeaponGroupInput[] | null,
): ResolvedWeaponGroup[] {
  if (!groups || !groups.length) return analyzeWeaponGroups(template, doc);

  const partSizeByName = new Map(
    template.runtimeSets[0].parts.map((p) => [p.regionName, { width: p.region.originalWidth, height: p.region.originalHeight }]),
  );

  return groups.map((group) => {
    const rawUnits = group.units
      .map((u) => {
        const originalSize = u.originalSize ?? partSizeByName.get(u.regionName) ?? { width: 1, height: 1 };
        const rigidity = auditWeaponUnitRigidity(template, doc, u.regionName, originalSize);
        const orderedUses = rigidity.uses.length ? rigidity.uses : [...(u.uses ?? [])];
        let requestedStrategy: WeaponUnitStrategy = u.strategy ?? (
          isRepeatingChainTileUnit(doc, u.regionName, orderedUses, originalSize)
            ? 'repeating_chain_tile'
            : rigidity.isRigid
              ? 'rigid_free_reshape'
              : 'mesh_preserving_repaint'
        );
        // Never allow `rigid_free_reshape` on a unit that fails the 4-gate rigidity check!
        if (requestedStrategy === 'rigid_free_reshape' && !rigidity.isRigid) {
          requestedStrategy = 'mesh_preserving_repaint';
        }
        return { u, originalSize, rigidity, orderedUses, requestedStrategy };
      })
      .filter((entry) => entry.rigidity.isMounted && entry.orderedUses.length > 0);

    const forceGroupMeshRepaint =
      (group.enforceSharedGeometry || group.relation === 'state_swap' || group.relation === 'articulated')
      && rawUnits.some((entry) => entry.requestedStrategy === 'mesh_preserving_repaint' || !entry.rigidity.isRigid);

    const resolvedUnits: ResolvedWeaponUnit[] = rawUnits.map(({ originalSize, rigidity, orderedUses, requestedStrategy }) => {
      const strategy: WeaponUnitStrategy =
        forceGroupMeshRepaint && requestedStrategy !== 'keep_original'
          ? 'mesh_preserving_repaint'
          : requestedStrategy;
      const primaryUse = orderedUses[0];
      const target: WeaponTarget = { regionName: rigidity.regionName, uses: orderedUses };
      return {
        regionName: rigidity.regionName,
        strategy,
        originalSize,
        uses: orderedUses,
        slots: [...new Set(orderedUses.map((use) => use.slot))].sort((a, b) => a - b),
        primaryGripBone: primaryUse ? doc.slots[primaryUse.slot].bone : 0,
        grip: primaryUse ? weaponGrip(doc, target, originalSize) : null,
        unclampedBoneOriginPx: primaryUse ? unclampedBoneOriginInImage(doc, primaryUse, originalSize) : null,
        rigidity,
      };
    });

    return {
      groupId: group.groupId,
      label: group.label ?? group.groupId,
      relation: group.relation,
      enforceSharedGeometry: group.enforceSharedGeometry || group.relation === 'state_swap' || group.relation === 'articulated',
      constraints: {
        hasStateSwap: group.constraints?.hasStateSwap ?? (group.relation === 'state_swap'),
        hasSharedTexture: group.constraints?.hasSharedTexture ?? resolvedUnits.some((u) => u.uses.length > 1),
        hasPivotCoupling: group.constraints?.hasPivotCoupling ?? (group.relation === 'articulated' || group.relation === 'chain'),
        hasSlotTransfer: group.constraints?.hasSlotTransfer ?? false,
        hasRigidAssembly: group.constraints?.hasRigidAssembly ?? resolvedUnits.every((u) => u.strategy === 'rigid_free_reshape'),
      },
      units: resolvedUnits,
    };
  }).filter((g) => g.units.length > 0);
}

// ============================================================================
// Dual-Chamber Weapon Canvas for `independent` Dual Rigid Weapons
// ============================================================================

export interface DualChamberEntry {
  regionName: string;
  chamberBounds: { x: number; y: number; width: number; height: number };
  scale: number;
  slot: { regionName: string; x: number; y: number; width: number; height: number; label: string };
  guide: { grip: [number, number]; from: [number, number]; to: [number, number] };
}

export interface DualChamberWeaponPlan {
  plan: SheetPlan;
  chambers: [DualChamberEntry, DualChamberEntry];
}

const DUAL_CANVAS_W = 1536;
const DUAL_CANVAS_H = 1024;
const DUAL_CHAMBER_GAP = 48;
const GUIDE_TONE_SHIFT = 36;
const MIN_WEAPON_OPAQUE_SHARE = 0.0128;

function drawWeaponGuideLineAndRing(
  out: RgbaImage,
  backgroundColor: string,
  guide: { grip: [number, number]; from: [number, number]; to: [number, number] },
  clip?: { x: number; y: number; width: number; height: number },
): void {
  const background = parseHexColor(backgroundColor);
  const brightest = Math.max(...background);
  const tone = (brightest >= 128
    ? background.map((c) => Math.round((c * (brightest - GUIDE_TONE_SHIFT)) / brightest))
    : background.map((c) => Math.min(255, c + GUIDE_TONE_SHIFT))) as [number, number, number];
  const side = clip ? Math.min(clip.width, clip.height) : Math.min(out.width, out.height);
  const halfLine = Math.max(3, Math.round(side * 0.005));
  const ringOuter = Math.max(10, Math.round(side * 0.028));
  const ringInner = ringOuter - Math.max(4, Math.round(side * 0.007));
  const { grip: [gx, gy], from: [ax, ay], to: [bx, by] } = guide;
  const dx = bx - ax;
  const dy = by - ay;
  const lengthSq = dx * dx + dy * dy;
  const x0 = clip ? Math.max(0, clip.x) : 0;
  const y0 = clip ? Math.max(0, clip.y) : 0;
  const x1 = clip ? Math.min(out.width, clip.x + clip.width) : out.width;
  const y1 = clip ? Math.min(out.height, clip.y + clip.height) : out.height;
  for (let y = y0; y < y1; y += 1) {
    for (let x = x0; x < x1; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      const t = lengthSq ? Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lengthSq)) : 0;
      const onLine = lengthSq > 0 && Math.hypot(px - (ax + t * dx), py - (ay + t * dy)) <= halfLine;
      const fromGrip = Math.hypot(px - gx, py - gy);
      if (onLine || (fromGrip <= ringOuter && fromGrip >= ringInner)) {
        out.rgba.set(tone, (y * out.width + x) * 4);
      }
    }
  }
}

/** Plans a single `1536×1024` dual-chamber weapon canvas for 2 independent rigid weapons (e.g. `228 庞德` blade + shield). */
export function planDualChamberWeaponCanvas(
  units: readonly [ResolvedWeaponUnit, ResolvedWeaponUnit],
  originals: ReadonlyMap<string, RgbaImage>,
  backgroundColor: string,
): DualChamberWeaponPlan {
  const chamberW = Math.floor((DUAL_CANVAS_W - DUAL_CHAMBER_GAP) / 2);
  const topBand = LABEL_BAND_PX + 8;
  const chamberH = DUAL_CANVAS_H - topBand - 16;

  const buildChamber = (unit: ResolvedWeaponUnit, index: 0 | 1): DualChamberEntry => {
    const orig = originals.get(unit.regionName) ?? createImage(unit.originalSize.width, unit.originalSize.height, [128, 128, 128, 255]);
    const chamberX = index === 0 ? 0 : chamberW + DUAL_CHAMBER_GAP;
    const chamberBounds = { x: chamberX, y: topBand, width: chamberW, height: chamberH };
    const single = planWeaponCanvas(unit.regionName, orig, backgroundColor, unit.grip);
    const boxW = orig.width * WEAPON_EXPANSION;
    const boxH = orig.height * WEAPON_EXPANSION;
    const scale = Math.min(SHEET_MAX_SCALE, Math.max(0.35, Math.min(chamberW / boxW, chamberH / boxH)));
    const slotW = Math.max(1, Math.round(orig.width * scale));
    const slotH = Math.max(1, Math.round(orig.height * scale));
    const gxFrac = Math.min(1, Math.max(0, (unit.grip?.x ?? orig.width / 2) / Math.max(1, orig.width)));
    const gyFrac = Math.min(1, Math.max(0, (unit.grip?.y ?? orig.height / 2) / Math.max(1, orig.height)));
    const slotX = chamberX + Math.round(gxFrac * Math.max(0, chamberW - slotW));
    const slotY = topBand + Math.round(gyFrac * Math.max(0, chamberH - slotH));
    const label = index === 0 ? 'WEAPON 1' : 'WEAPON 2';

    // Map single-plan guide from original pixels into this chamber's coordinates.
    const [singleSlot] = single.slots;
    const toOrig = ([cx, cy]: [number, number]): [number, number] => [
      (cx - singleSlot.x) / single.scale,
      (cy - singleSlot.y) / single.scale,
    ];
    const toChamber = ([ox, oy]: [number, number]): [number, number] => [
      slotX + ox * scale,
      slotY + oy * scale,
    ];
    const g = single.guide ?? {
      grip: [singleSlot.x + singleSlot.width / 2, singleSlot.y + singleSlot.height / 2],
      from: [singleSlot.x, singleSlot.y + singleSlot.height / 2],
      to: [singleSlot.x + singleSlot.width, singleSlot.y + singleSlot.height / 2],
    };

    return {
      regionName: unit.regionName,
      chamberBounds,
      scale,
      slot: { regionName: unit.regionName, x: slotX, y: slotY, width: slotW, height: slotH, label },
      guide: {
        grip: toChamber(toOrig(g.grip)),
        from: toChamber(toOrig(g.from)),
        to: toChamber(toOrig(g.to)),
      },
    };
  };

  const c0 = buildChamber(units[0], 0);
  const c1 = buildChamber(units[1], 1);
  return {
    plan: {
      sheetIndex: 0,
      width: DUAL_CANVAS_W,
      height: DUAL_CANVAS_H,
      scale: Math.min(c0.scale, c1.scale),
      backgroundColor,
      labelBand: LABEL_BAND_PX,
      detailLossWarning: false,
      slots: [c0.slot, c1.slot],
    },
    chambers: [c0, c1],
  };
}

export function renderDualChamberWeaponCanvas(dualPlan: DualChamberWeaponPlan): RgbaImage {
  const bg = parseHexColor(dualPlan.plan.backgroundColor);
  const out = createImage(dualPlan.plan.width, dualPlan.plan.height, [...bg, 255]);
  for (const chamber of dualPlan.chambers) {
    drawWeaponGuideLineAndRing(out, dualPlan.plan.backgroundColor, chamber.guide, chamber.chamberBounds);
    drawSlotLabel(
      out,
      { regionName: chamber.regionName, x: chamber.chamberBounds.x + 16, y: chamber.chamberBounds.y, width: chamber.chamberBounds.width - 32, height: chamber.chamberBounds.height },
      chamber.slot.label,
      dualPlan.plan.backgroundColor,
      LABEL_BAND_PX,
    );
  }
  return out;
}

export function extractDualChamberWeapons(
  dualPlan: DualChamberWeaponPlan,
  result: RgbaImage,
  detail = 1,
): Map<string, { image: RgbaImage; placement: WeaponPlacement; touchesEdge: boolean }> {
  const { result: matched } = matchResult(dualPlan.plan, result);
  const kx = matched.width / dualPlan.plan.width;
  const ky = matched.height / dualPlan.plan.height;
  const background = borderBackground(matched);
  const out = new Map<string, { image: RgbaImage; placement: WeaponPlacement; touchesEdge: boolean }>();

  for (const chamber of dualPlan.chambers) {
    const cx = Math.round(chamber.chamberBounds.x * kx);
    const cy = Math.round(chamber.chamberBounds.y * ky);
    const cw = Math.round(chamber.chamberBounds.width * kx);
    const ch = Math.round(chamber.chamberBounds.height * ky);
    const sub = readRect(matched, cx, cy, cw, ch);
    const { keyed, opaque } = keyOut(sub, background);
    const scaleX = chamber.scale * kx;
    const scaleY = chamber.scale * ky;
    const slotW = chamber.slot.width * kx;
    const slotH = chamber.slot.height * ky;
    if (opaque < slotW * slotH * MIN_WEAPON_OPAQUE_SHARE) continue;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -1;
    let maxY = -1;
    for (let idx = 0; idx < keyed.width * keyed.height; idx += 1) {
      if (!keyed.rgba[idx * 4 + 3]) continue;
      const x = idx % keyed.width;
      const y = (idx - x) / keyed.width;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    if (maxX < minX) continue;
    const crop = readRect(keyed, minX, minY, maxX - minX + 1, maxY - minY + 1);
    decontaminateSoftEdges(crop, background);
    removeOutlineSpill(crop, background);
    despillOutline(crop, background);
    bleedEdges(crop, background);

    const width = Math.max(1, Math.round(crop.width / scaleX));
    const height = Math.max(1, Math.round(crop.height / scaleY));
    const fine = Math.max(1, Math.min(detail, scaleX, scaleY));
    const image = resizeRgba(crop, Math.round(width * fine), Math.round(height * fine));
    const slotLocalX = chamber.slot.x * kx - cx;
    const slotLocalY = chamber.slot.y * ky - cy;
    const touchesEdge = minX <= 0 || minY <= 0 || maxX >= keyed.width - 1 || maxY >= keyed.height - 1;
    out.set(chamber.regionName, {
      image,
      placement: {
        width,
        height,
        offsetX: (minX - slotLocalX) / scaleX,
        offsetY: (minY - slotLocalY) / scaleY,
      },
      touchesEdge,
    });
  }
  return out;
}

// ============================================================================
// Group Planning & Unified Multi-Weapon Skeleton/Atlas Assembly
// ============================================================================

export interface ReshapedWeaponUnitInput {
  regionName: string;
  image: RgbaImage;
  /** Raw cutout placement (in original weapon pixels) from `extractWeapon` / `extractDualChamberWeapons`. */
  placement: WeaponPlacement;
  /** When true, `placement` is already fitted to the grip and skipped from auto-snap/auto-length scaling. */
  fitted?: boolean;
  /** Percentage scale around grip (`100` = 100%, `135` = 135%). */
  sizePercent?: number;
  /** Clockwise degrees around grip (`0` = unrotated). */
  turnDegrees?: number;
  /** Use whole-weapon span instead of shaft-axis length during auto-fit. */
  bySpan?: boolean;
  touchesEdge?: boolean;
}

export interface PlannedWeaponGroupRequests {
  rigidUnitPlans: Array<{ groupId: string; regionName: string; plan: SheetPlan; canvas: RgbaImage }>;
  dualChamberPlans: Array<{ groupId: string; dualPlan: DualChamberWeaponPlan; canvas: RgbaImage }>;
  lockedRepaintSheets: SheetPlan[];
}

/** Plans weapon requests across all resolved weapon groups (rigid weapon canvases + 1:1 locked tile/mesh sheets). */
export function planWeaponGroupRequests(input: {
  groups: readonly ResolvedWeaponGroup[];
  originals: ReadonlyMap<string, RgbaImage>;
  backgroundColor: string;
  independentMode?: 'per-unit' | 'dual-chamber';
}): PlannedWeaponGroupRequests {
  const rigidUnitPlans: PlannedWeaponGroupRequests['rigidUnitPlans'] = [];
  const dualChamberPlans: PlannedWeaponGroupRequests['dualChamberPlans'] = [];
  const lockedParts: Array<{ regionName: string; width: number; height: number; weapon: boolean }> = [];

  for (const group of input.groups) {
    const rigidUnits = group.units.filter((u) => u.strategy === 'rigid_free_reshape');
    const lockedUnits = group.units.filter(
      (u) => u.strategy === 'mesh_preserving_repaint' || u.strategy === 'repeating_chain_tile',
    );

    for (const lu of lockedUnits) {
      lockedParts.push({
        regionName: lu.regionName,
        width: lu.originalSize.width,
        height: lu.originalSize.height,
        weapon: true,
      });
    }

    if (
      group.relation === 'independent'
      && input.independentMode === 'dual-chamber'
      && rigidUnits.length === 2
    ) {
      const dualPlan = planDualChamberWeaponCanvas([rigidUnits[0], rigidUnits[1]], input.originals, input.backgroundColor);
      dualChamberPlans.push({
        groupId: group.groupId,
        dualPlan,
        canvas: renderDualChamberWeaponCanvas(dualPlan),
      });
      continue;
    }

    for (const ru of rigidUnits) {
      const orig = input.originals.get(ru.regionName) ?? createImage(ru.originalSize.width, ru.originalSize.height, [128, 128, 128, 255]);
      const plan = planWeaponCanvas(ru.regionName, orig, input.backgroundColor, ru.grip);
      rigidUnitPlans.push({
        groupId: group.groupId,
        regionName: ru.regionName,
        plan,
        canvas: renderWeaponCanvas(plan, orig),
      });
    }
  }

  const lockedRepaintSheets = lockedParts.length > 0 ? planSheets(lockedParts, input.backgroundColor) : [];
  return { rigidUnitPlans, dualChamberPlans, lockedRepaintSheets };
}

/**
 * Fits a reshaped strike head of a `chain` weapon group (e.g. `206 樊稠` `tieqiu`) so its rear chain-connection
 * collar stays pinned to the strike-head bone's origin `(0, 0)` (coupled to the last chain link across every
 * swing frame), while any extra length/size extends forward along `+direction` away from the chain!
 */
export function fitChainStrikeHeadToRearAnchor(input: {
  original: RgbaImage;
  image: RgbaImage;
  placement: WeaponPlacement;
  anchor: { x: number; y: number };
  direction: [number, number];
  sizePercent?: number;
  turnDegrees?: number;
  bySpan?: boolean;
  fitted?: boolean;
}): { placement: WeaponPlacement; turn: WeaponTurn } {
  const sizePct = input.sizePercent ?? 100;
  const turnDeg = input.turnDegrees ?? 0;
  if (input.fitted) {
    return {
      placement: scalePlacementAboutGrip(input.placement, input.anchor, sizePct / 100),
      turn: { degrees: turnDeg, x: input.anchor.x, y: input.anchor.y },
    };
  }

  const norm = Math.hypot(input.direction[0], input.direction[1]) || 1;
  const ux = input.direction[0] / norm;
  const uy = input.direction[1] / norm;
  const origBox: WeaponPlacement = { width: input.original.width, height: input.original.height, offsetX: 0, offsetY: 0 };

  // Measure original rear-collar rim depth `origLow` relative to `anchor` along `+direction`.
  let origLow = Infinity;
  for (let y = 0; y < input.original.height; y += 1) {
    for (let x = 0; x < input.original.width; x += 1) {
      if (input.original.rgba[(y * input.original.width + x) * 4 + 3] <= 128) continue;
      const along = (x + 0.5 - input.anchor.x) * ux + (y + 0.5 - input.anchor.y) * uy;
      if (along < origLow) origLow = along;
    }
  }
  if (!Number.isFinite(origLow)) origLow = 0;

  const snapped = snapPlacementToGrip(input.image, input.placement, input.original, input.anchor, [ux, uy]);
  const baseFactor = input.bySpan
    ? autoLengthFactor(weaponSpan(input.original, origBox), weaponSpan(input.image, snapped))
    : autoLengthFactor(
        weaponLengthAlong(input.original, origBox, [ux, uy]),
        weaponLengthAlong(input.image, snapped, [ux, uy]),
      );
  const scaled = scalePlacementAboutGrip(snapped, input.anchor, (baseFactor * sizePct) / 100);

  // Measure the scaled strike head's rear-most rim along `+direction` and pin it to `origLow` so `anchor` (`bone(0,0)`)
  // always sits at the exact original collar depth without swallowing or pulling away from the terminal chain link.
  const sx = scaled.width / input.image.width;
  const sy = scaled.height / input.image.height;
  let newLow = Infinity;
  for (let y = 0; y < input.image.height; y += 1) {
    for (let x = 0; x < input.image.width; x += 1) {
      if (input.image.rgba[(y * input.image.width + x) * 4 + 3] <= 128) continue;
      const px = scaled.offsetX + (x + 0.5) * sx;
      const py = scaled.offsetY + (y + 0.5) * sy;
      const along = (px - input.anchor.x) * ux + (py - input.anchor.y) * uy;
      if (along < newLow) newLow = along;
    }
  }
  const shiftAlong = Number.isFinite(newLow) ? origLow - newLow : 0;
  return {
    placement: {
      ...scaled,
      offsetX: scaled.offsetX + ux * shiftAlong,
      offsetY: scaled.offsetY + uy * shiftAlong,
    },
    turn: { degrees: turnDeg, x: input.anchor.x, y: input.anchor.y },
  };
}

/**
 * Scales & turns all rigid units of a `composite` weapon group (e.g. `201 张宝` `shanzi + shanzi1`)
 * synchronously about their shared bone origin `(0, 0)` so their mutual bone-space seam drifts by `0.000` units!
 */
export function scaleCompositeGroupUnitsCoupled(
  units: readonly ResolvedWeaponUnit[],
  placementsByRegion: ReadonlyMap<string, WeaponPlacement>,
  factor: number,
  turnDegrees = 0,
): Map<string, { placement: WeaponPlacement; turn: WeaponTurn | null }> {
  const out = new Map<string, { placement: WeaponPlacement; turn: WeaponTurn | null }>();
  for (const unit of units) {
    const base = placementsByRegion.get(unit.regionName) ?? {
      width: unit.originalSize.width,
      height: unit.originalSize.height,
      offsetX: 0,
      offsetY: 0,
    };
    const pivot = unit.unclampedBoneOriginPx ?? unit.grip ?? {
      x: base.offsetX + base.width / 2,
      y: base.offsetY + base.height / 2,
    };
    const scaled = scalePlacementAboutGrip(base, pivot, factor);
    const turn = turnDegrees !== 0 ? { degrees: turnDegrees, x: pivot.x, y: pivot.y } : null;
    out.set(unit.regionName, { placement: scaled, turn });
  }
  return out;
}

export interface AssembleWeaponGroupsInput {
  template: StaticTemplate;
  doc: SkelDoc;
  atlasDoc: AtlasDoc | string;
  pagesPma: readonly RgbaImage[];
  groups?: readonly WeaponGroupInput[] | null;
  weaponPolicy?: WeaponPolicy;
  /** Template straight-alpha original images keyed by `regionName` (used for grip-fitting when `fitted !== true`). */
  originals?: ReadonlyMap<string, RgbaImage>;
  /** Reshaped rigid weapon cutouts for `rigid_free_reshape` units. */
  reshapedUnits?: readonly ReshapedWeaponUnitInput[] | ReadonlyMap<string, ReshapedWeaponUnitInput>;
  /** 1:1 repainted straight-alpha textures for `mesh_preserving_repaint` and `repeating_chain_tile` units. */
  repaintedTextures?: ReadonlyMap<string, RgbaImage> | Readonly<Record<string, RgbaImage>>;
  /** Optional uniform scale (%) & turn (deg) applied to `composite` rigid groups around their shared bone origin. */
  compositeGroupTransform?: { sizePercent?: number; turnDegrees?: number };
  maxSide?: number;
}

export interface AppliedWeaponUnitSummary {
  groupId: string;
  relation: WeaponGroupRelation;
  regionName: string;
  strategy: WeaponUnitStrategy;
  rewrittenAttachments: number;
  preservedMeshesAndDeforms: boolean;
  finalPlacement: WeaponPlacement;
}

export interface AssembleWeaponGroupsResult {
  doc: SkelDoc;
  skeletonBytes: Uint8Array;
  atlasDoc: AtlasDoc;
  atlasText: string;
  pagesPma: RgbaImage[];
  resolvedGroups: ResolvedWeaponGroup[];
  appliedUnits: AppliedWeaponUnitSummary[];
}

function lookupRepainted(
  store: ReadonlyMap<string, RgbaImage> | Readonly<Record<string, RgbaImage>> | undefined,
  regionName: string,
): RgbaImage | undefined {
  if (!store) return undefined;
  return store instanceof Map ? store.get(regionName) : (store as Readonly<Record<string, RgbaImage>>)[regionName];
}

/**
 * Compiles multi-weapon group outputs (`independent`, `mirrored`, `chain`, `composite`, `state_swap`, `articulated`, `single`)
 * into a cloned `SkelDoc` and repacked `AtlasDoc`.
 */
export function assembleWeaponGroups(input: AssembleWeaponGroupsInput): AssembleWeaponGroupsResult {
  const policy = input.weaponPolicy ?? 'custom_ref';
  const parsedAtlas = typeof input.atlasDoc === 'string'
    ? parseAtlasText(input.atlasDoc)
    : structuredClone(input.atlasDoc);
  const workingPages = input.pagesPma.map((p) => ({ width: p.width, height: p.height, rgba: p.rgba.slice() }));
  const resolvedGroups = resolveWeaponGroups(input.template, input.doc, input.groups);

  if (policy === 'hide') {
    const rawWpnSlots = weaponSlots(input.template, input.doc).filter((slotIdx) => {
      // Never amputate anatomical arm/leg/forearm-plume slots (`500魔神张飞`).
      const entriesForSlot: string[] = [];
      for (const skin of input.doc.skins) {
        const gr = skin.slots.find((g) => g.slot === slotIdx);
        for (const en of gr?.entries ?? []) {
          const att = en.attachment;
          if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
          const reg = attachmentPath(input.doc, en.key, att);
          if (reg) entriesForSlot.push(reg);
        }
      }
      return !(entriesForSlot.length > 0 && entriesForSlot.every((r) => isAnatomicalLimbFalseWeaponRegion(input.doc, r)));
    });
    const allWeaponSlots = new Set<number>(rawWpnSlots);
    for (const g of resolvedGroups) for (const u of g.units) for (const s of u.slots) allWeaponSlots.add(s);
    const hiddenDoc = hideSkeletonSlots(input.doc, [...allWeaponSlots]);
    return {
      doc: hiddenDoc,
      skeletonBytes: writeSkel(hiddenDoc),
      atlasDoc: parsedAtlas,
      atlasText: writeAtlasText(parsedAtlas),
      pagesPma: workingPages,
      resolvedGroups,
      appliedUnits: [],
    };
  }

  if (policy === 'keep_original') {
    const cloned = structuredClone(input.doc);
    return {
      doc: cloned,
      skeletonBytes: writeSkel(cloned),
      atlasDoc: parsedAtlas,
      atlasText: writeAtlasText(parsedAtlas),
      pagesPma: workingPages,
      resolvedGroups,
      appliedUnits: [],
    };
  }

  const reshapedMap = new Map<string, ReshapedWeaponUnitInput>();
  if (input.reshapedUnits) {
    const isList = (v: unknown): v is readonly ReshapedWeaponUnitInput[] => Array.isArray(v);
    if (isList(input.reshapedUnits)) {
      for (const item of input.reshapedUnits) reshapedMap.set(item.regionName, item);
    } else {
      for (const [k, v] of input.reshapedUnits) reshapedMap.set(k, v);
    }
  }

  let workingDoc = structuredClone(input.doc);
  const atlasReplacements: Array<{ name: string; image: RgbaImage }> = [];
  const appliedUnits: AppliedWeaponUnitSummary[] = [];

  for (const group of resolvedGroups) {
    // Handle `composite` rigid group with coupled bone-origin seam locking when group transform or reshaped units exist.
    if (
      group.relation === 'composite'
      && group.units.every((u) => u.strategy === 'rigid_free_reshape')
      && (input.compositeGroupTransform || group.units.some((u) => reshapedMap.has(u.regionName) || lookupRepainted(input.repaintedTextures, u.regionName)))
    ) {
      const basePlacements = new Map<string, WeaponPlacement>();
      for (const u of group.units) {
        const rs = reshapedMap.get(u.regionName);
        basePlacements.set(u.regionName, rs?.placement ?? {
          width: u.originalSize.width,
          height: u.originalSize.height,
          offsetX: 0,
          offsetY: 0,
        });
      }
      const factor = (input.compositeGroupTransform?.sizePercent ?? 100) / 100;
      const turnDeg = input.compositeGroupTransform?.turnDegrees ?? 0;
      const coupled = scaleCompositeGroupUnitsCoupled(group.units, basePlacements, factor, turnDeg);

      for (const unit of group.units) {
        const rs = reshapedMap.get(unit.regionName);
        const rep = lookupRepainted(input.repaintedTextures, unit.regionName) ?? input.originals?.get(unit.regionName);
        const img = rs?.image ?? rep;
        if (!img) continue;
        const c = coupled.get(unit.regionName)!;
        const target: WeaponTarget = { regionName: unit.regionName, uses: unit.uses };
        workingDoc = replaceWeapon(workingDoc, target, unit.originalSize, c.placement, c.turn);
        atlasReplacements.push({ name: unit.regionName, image: premultiply(img) });
        appliedUnits.push({
          groupId: group.groupId,
          relation: group.relation,
          regionName: unit.regionName,
          strategy: 'rigid_free_reshape',
          rewrittenAttachments: unit.uses.length,
          preservedMeshesAndDeforms: false,
          finalPlacement: c.placement,
        });
      }
      continue;
    }

    for (const unit of group.units) {
      if (unit.strategy === 'keep_original') continue;

      if (unit.strategy === 'repeating_chain_tile' || unit.strategy === 'mesh_preserving_repaint') {
        const rawTex = lookupRepainted(input.repaintedTextures, unit.regionName)
          ?? reshapedMap.get(unit.regionName)?.image;
        if (!rawTex) continue;
        // Lock 1:1 to `unit.originalSize` so chain link tiles keep exact link pitch and mesh weapons keep 100% UVs/deforms.
        const lockedTex = (rawTex.width === unit.originalSize.width && rawTex.height === unit.originalSize.height)
          ? rawTex
          : resizeRgba(rawTex, unit.originalSize.width, unit.originalSize.height);
        atlasReplacements.push({ name: unit.regionName, image: premultiply(lockedTex) });
        appliedUnits.push({
          groupId: group.groupId,
          relation: group.relation,
          regionName: unit.regionName,
          strategy: unit.strategy,
          rewrittenAttachments: 0,
          preservedMeshesAndDeforms: true,
          finalPlacement: { width: unit.originalSize.width, height: unit.originalSize.height, offsetX: 0, offsetY: 0 },
        });
        continue;
      }

      // `rigid_free_reshape` (`independent`, `mirrored`, `chain` strike head, `single`).
      const rs = reshapedMap.get(unit.regionName);
      if (!rs) {
        // Fallback if only a 1:1 repainted texture was supplied for a rigid unit.
        const rep = lookupRepainted(input.repaintedTextures, unit.regionName);
        if (!rep) continue;
        const locked = (rep.width === unit.originalSize.width && rep.height === unit.originalSize.height)
          ? rep
          : resizeRgba(rep, unit.originalSize.width, unit.originalSize.height);
        atlasReplacements.push({ name: unit.regionName, image: premultiply(locked) });
        appliedUnits.push({
          groupId: group.groupId,
          relation: group.relation,
          regionName: unit.regionName,
          strategy: 'rigid_free_reshape',
          rewrittenAttachments: 0,
          preservedMeshesAndDeforms: false,
          finalPlacement: { width: unit.originalSize.width, height: unit.originalSize.height, offsetX: 0, offsetY: 0 },
        });
        continue;
      }

      const originalImg = input.originals?.get(unit.regionName);
      let finalPlacement = rs.placement;
      let finalTurn: WeaponTurn | null = null;

      const groupChainBones = group.relation === 'chain'
        ? new Set<number>(
            group.units
              .filter((u) => u.strategy === 'repeating_chain_tile')
              .flatMap((u) => u.uses.map((use) => workingDoc.slots[use.slot]?.bone ?? -1))
              .filter((b) => b > 0),
          )
        : null;
      const isChainHilt = groupChainBones
        ? isProximalHandheldHiltForChain(
            workingDoc,
            unit.uses.map((use) => workingDoc.slots[use.slot]?.bone ?? -1),
            groupChainBones,
          )
        : false;

      if (group.relation === 'chain' && !isChainHilt && unit.grip && originalImg) {
        const anchor = unit.unclampedBoneOriginPx ?? { x: unit.grip.x, y: unit.grip.y };
        const fitted = fitChainStrikeHeadToRearAnchor({
          original: originalImg,
          image: rs.image,
          placement: rs.placement,
          anchor,
          direction: [unit.grip.dirX, unit.grip.dirY],
          sizePercent: rs.sizePercent,
          turnDegrees: rs.turnDegrees,
          bySpan: rs.bySpan,
          fitted: rs.fitted,
        });
        finalPlacement = fitted.placement;
        finalTurn = fitted.turn.degrees ? fitted.turn : null;
      } else if (unit.grip && originalImg) {
        const sizePct = rs.sizePercent ?? 100;
        const turnDeg = rs.turnDegrees ?? 0;
        const dir: [number, number] = [unit.grip.dirX, unit.grip.dirY];
        const origBox: PartPlacement = { width: originalImg.width, height: originalImg.height, offsetX: 0, offsetY: 0 };
        let held = rs.placement;
        let factor = 1;
        if (!rs.fitted) {
          held = snapPlacementToGrip(rs.image, rs.placement, originalImg, unit.grip, dir);
          factor = rs.bySpan
            ? autoLengthFactor(weaponSpan(originalImg, origBox), weaponSpan(rs.image, held))
            : autoLengthFactor(weaponLengthAlong(originalImg, origBox, dir), weaponLengthAlong(rs.image, held, dir));
        }
        finalPlacement = scalePlacementAboutGrip(held, unit.grip, (factor * sizePct) / 100);
        finalTurn = turnDeg ? { degrees: turnDeg, x: unit.grip.x, y: unit.grip.y } : null;
      } else if (rs.turnDegrees) {
        const cx = rs.placement.offsetX + rs.placement.width / 2;
        const cy = rs.placement.offsetY + rs.placement.height / 2;
        finalTurn = { degrees: rs.turnDegrees, x: cx, y: cy };
      }

      const target: WeaponTarget = { regionName: unit.regionName, uses: unit.uses };
      workingDoc = replaceWeapon(workingDoc, target, unit.originalSize, finalPlacement, finalTurn);
      atlasReplacements.push({ name: unit.regionName, image: premultiply(rs.image) });
      appliedUnits.push({
        groupId: group.groupId,
        relation: group.relation,
        regionName: unit.regionName,
        strategy: 'rigid_free_reshape',
        rewrittenAttachments: unit.uses.length,
        preservedMeshesAndDeforms: false,
        finalPlacement,
      });
    }
  }

  if (!atlasReplacements.length) {
    return {
      doc: workingDoc,
      skeletonBytes: writeSkel(workingDoc),
      atlasDoc: parsedAtlas,
      atlasText: writeAtlasText(parsedAtlas),
      pagesPma: workingPages,
      resolvedGroups,
      appliedUnits,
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
    resolvedGroups,
    appliedUnits,
  };
}

export { extractWeapon, planWeaponCanvas, renderWeaponCanvas };

// Objective Spatio-Temporal Template DNA v2.3 Analyzer for Spine 3.8.75 templates.
// Pure CPU module: zero DOM, WebGL, or bare npm package imports.

import type {
  StaticTemplate,
  TemplateAnatomyRole,
  TemplateCoreBones,
  TemplateFacing,
  TemplateOriginalPart,
  TemplateRigArchetype,
  TemplateRigProfile,
} from '../../template-index/staticTemplateContracts.ts';
import { refString, type SkelAnimation, type SkelAttachment, type SkelDoc, type SkelMesh } from '../skel/codec.ts';
import { evaluateSpineCurvePercent } from '../skel/evaluator.ts';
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
import {
  collectAnimationSwitchTimes,
  resolveAnimationSampleTime,
  type AnimationSampleTime,
  type AnimationSamplingMode,
  type ResolvedAnimationSampleTime,
} from '../skel/sampleTime.ts';
import { classifyParts, idleAnimationOf, idleReferenceTimeOf } from './classify.ts';
import type {
  ReskinCompanionPolicy,
  ReskinSharedLrPolicy,
  ReskinWeaponPolicy,
  UserReskinConfig,
  WeaponPlacement,
  WeaponUse,
} from './contracts.ts';
import { extractBaselineContactConstraints, type ContactConstraint } from './differentialQa.ts';
import { buildLiveAttachmentIndex, type LiveAttachmentIndex } from './handTopology.ts';
import { buildDominantMeshBoneMap, buildTemplateRigProfile } from './rigProfiler.ts';
import { sanitizeSlotLabel } from './slotLabels.ts';
import {
  attachmentPath,
  collectRigidAuditTimes,
  isAnatomicalLimbFalseWeaponRegion,
  MAX_FIT_ERROR_PX,
  MAX_MULTI_ANIM_RIGID_RESIDUAL,
  MAX_RIGID_DEFORM_OFFSET,
  MIN_RIGID_FULL_CONTROL_SHARE,
  regionUvWorldPoint,
  weaponRegions,
} from './weaponSkeleton.ts';

export type {
  ContactConstraint,
  ReskinCompanionPolicy,
  ReskinSharedLrPolicy,
  ReskinWeaponPolicy,
  UserReskinConfig,
};

export const TEMPLATE_DNA_ALGORITHM_REVISION = 1;

export type EntityPresenceMode =
  | 'resident'
  | 'intermittent'
  | 'skill_summoned'
  | 'unused';

export interface TemporalReferenceFrame {
  sampleTime: ResolvedAnimationSampleTime;
  /** Average foreground transmittance visibility (0..1) of the target entity's active parts at this frame. */
  foregroundVisibility: number;
  mountedRegionCount: number;
}

export interface TemporalActivationProfile {
  presenceMode: EntityPresenceMode;
  activeAnimations: string[];
  /** Best unobstructed frame for rendering guides and capturing `PoseFrame`. */
  referenceFrame: TemporalReferenceFrame;
  /** Additional frames where parts hidden/occluded at `referenceFrame` become visible (e.g. `502` `kl_fa6` in `hit`, `kl_81` in `skill1`). */
  supplementaryRevealFrames: TemporalReferenceFrame[];
}

export type CompanionKind =
  | 'phantom_avatar'
  | 'mount'
  | 'pet_bird'
  | 'floating_construct'
  | 'pure_creature';

export interface CompanionInstance {
  instanceId: string;
  rootBone: number;
  rootBoneName: string;
  boneIndices: number[];
  slotIndices: number[];
  regions: string[];
  /** True for the single representative instance isolated during `visible-slots` capture. */
  isPrimaryRepresentative: boolean;
}

export interface CompanionAsset {
  assetId: string;
  label: string;
  kind: CompanionKind;
  subtreeRootBone: number;
  subtreeRootBoneName: string;
  /** All referenced atlas regions under this companion's subtree (including any `static_unmounted` slice). */
  regions: string[];
  /** Actively mounted regions in setup or at least one animation. */
  activeRegions: string[];
  /** Skin-defined regions under this companion subtree that are never mounted in setup or any animation. */
  unmountedRegions: string[];
  /** Worst-case completion candidate regions (used by Stage A `planSheets()` pre-layout on `phantom_avatar`). */
  completionCandidateRegions: string[];
  slotIndices: number[];
  instances: CompanionInstance[];
  activation: TemporalActivationProfile;
  defaultPolicy: ReskinCompanionPolicy;
}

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

export type DnaVisibilityTier =
  | 'static_unreferenced'
  | 'static_unmounted'
  | 'sampled_transparent'
  | 'sampled_occluded'
  | 'visible_intermittent'
  | 'visible_resident';

export interface WeaponUnitGateMetrics {
  passesAllGates: boolean;
  failureReason: 'not-rigid-grip' | 'deforming-mesh' | 'linked-mesh' | 'static-unmounted' | null;
  minDominantBoneShare: number;
  minFullControlBoneShare: number;
  maxSetupFitErrorPx: number;
  deformKeyframeCount: number;
  nonZeroDeformKeyframeCount: number;
  maxDeformOffset: number;
  maxWorldResidual: number;
  worstAnimation: string | null;
}

export interface TemplateWeaponUnit {
  unitId: string;
  regionName: string;
  label: string;
  originalSize: { width: number; height: number };
  primaryBone: number;
  primaryBoneName: string;
  slotIndices: number[];
  activeSlotIndices: number[];
  uses: WeaponUse[];
  isRepeatingChainLink: boolean;
  isPivotRivet: boolean;
  visibilityTier: DnaVisibilityTier;
  gateMetrics: WeaponUnitGateMetrics;
  strategy: WeaponUnitStrategy;
}

export interface WeaponGroupConstraints {
  hasStateSwap: boolean;
  hasSharedTexture: boolean;
  hasPivotCoupling: boolean;
  hasSlotTransfer: boolean;
  hasRigidAssembly: boolean;
}

export interface WeaponGroup {
  groupId: string;
  label: string;
  relation: WeaponGroupRelation;
  /** When true, any unit failing the 4 rigidity gates demotes the entire group to `mesh_preserving_repaint`. */
  enforceSharedGeometry: boolean;
  constraints: WeaponGroupConstraints;
  gripBone: number;
  gripBoneName: string;
  slotIndices: number[];
  activation: TemporalActivationProfile;
  units: Array<TemplateWeaponUnit & { strategy: WeaponUnitStrategy }>;
}

export interface SharedLrPair {
  regionName: string;
  anatomyRole: TemplateAnatomyRole;
  label: string;
  leftSlots: number[];
  rightSlots: number[];
  leftSlotNames: string[];
  rightSlotNames: string[];
  leftBones: number[];
  rightBones: number[];
  /** True when both left and right slot uses are live in setup or animations. */
  liveBothSides: boolean;
  /** Default split decision under `sharedLRPolicy: 'auto_dna'`. */
  splitByDefault: boolean;
}

export type PrimaryPostureKind =
  | 'grounded_normal'
  | 'floating_airborne'
  | 'mounted_straddle'
  | 'pure_creature';

export interface PrimaryEntityProfile {
  entityKind: 'humanoid_protagonist' | 'pure_creature';
  posture: PrimaryPostureKind;
  facing: TemplateFacing;
  rootBone: number;
  rootBoneName: string;
  regions: string[];
  slotIndices: number[];
  activation: TemporalActivationProfile;
}

export interface DnaPartVisibilityEntry {
  regionName: string;
  tier: DnaVisibilityTier;
  idleVisibility: number;
  maxVisibility: number;
  bestAnimation: string | null;
  bestTimeSeconds: number;
  isAdditiveOrMultiplyOnly: boolean;
}

export interface DnaVisibilitySummary {
  totalRegions: number;
  staticUnreferencedRegions: string[];
  staticUnmountedRegions: string[];
  sampledTransparentRegions: string[];
  sampledOccludedRegions: string[];
  visibleIntermittentRegions: string[];
  visibleResidentRegions: string[];
  byRegion: Record<string, DnaPartVisibilityEntry>;
}

export type DnaEntityOwnerKind = 'primary' | 'companion' | 'weapon' | 'effect';

export interface DnaOwnerOverrideEntry {
  owner: DnaEntityOwnerKind;
  companionKind?: CompanionKind;
  companionAssetId?: string;
  label?: string;
}

export interface DnaReferenceSampleInput {
  animation: string;
  timeSeconds?: number;
  sourceTimeSeconds?: number;
  samplingMode?: AnimationSamplingMode;
}

export interface TemplateDnaUserOverrides {
  primaryPosture?: PrimaryPostureKind;
  primaryReferenceSample?: DnaReferenceSampleInput;
  companionOverrides?: Record<string, {
    kind?: CompanionKind;
    defaultPolicy?: ReskinCompanionPolicy;
    referenceSample?: DnaReferenceSampleInput;
  }>;
  weaponGroupOverrides?: Record<string, {
    relation?: WeaponGroupRelation;
    enforceSharedGeometry?: boolean;
    unitStrategies?: Record<string, WeaponUnitStrategy>;
  }>;
  boneSubtreeOverrides?: Record<string, DnaOwnerOverrideEntry>;
  regionOwnerOverrides?: Record<string, DnaOwnerOverrideEntry>;
  sharedLrSplits?: Record<string, boolean>;
  forcedSkipRegions?: string[];
}

export interface BuildTemplateDnaOptions {
  rigProfile?: TemplateRigProfile;
  idleAnimation?: string;
  idleReferenceTime?: number;
  overrides?: TemplateDnaUserOverrides | null;
  /** Sampling resolution for reverse-DrawOrder transmittance visibility grid (default 72). */
  visibilityGridSize?: number;
  /** Max regular samples per animation during temporal scanning (default 7). */
  samplesPerAnimation?: number;
}

export interface TemplateDnaV23 {
  schemaVersion: '2.3';
  algorithmRevision: number;
  templateId: string;
  templateKey: string;
  templateVersion: string;
  archetype: TemplateRigArchetype;
  primaryEntity: PrimaryEntityProfile;
  companions: CompanionAsset[];
  weaponGroups: WeaponGroup[];
  sharedLrPairs: SharedLrPair[];
  effectRegions: string[];
  visibility: DnaVisibilitySummary;
  contactConstraints: ContactConstraint[];
  overrides?: TemplateDnaUserOverrides;
}

/** Creates a full `UserReskinConfig` populated with safe v2.3 defaults. */
export function defaultUserReskinConfig(
  dna?: Pick<TemplateDnaV23, 'companions'> | null,
  partial: Partial<UserReskinConfig> = {},
): UserReskinConfig {
  const companionPolicies: Record<string, ReskinCompanionPolicy> = {};
  for (const comp of dna?.companions ?? []) {
    companionPolicies[comp.assetId] = comp.defaultPolicy;
  }
  if (partial.companionPolicies) {
    for (const [k, v] of Object.entries(partial.companionPolicies)) {
      companionPolicies[k] = v;
    }
  }
  const hasWeaponRef = Boolean(partial.hasWeaponReference);
  return {
    partMode: partial.partMode ?? 'free',
    withDesign: partial.withDesign ?? true,
    hasWeaponReference: hasWeaponRef,
    weaponPolicy: partial.weaponPolicy ?? (hasWeaponRef ? 'custom_ref' : 'keep_original'),
    companionPolicies,
    sharedLRPolicy: partial.sharedLRPolicy ?? 'auto_dna',
    harmonizeEffects: partial.harmonizeEffects ?? true,
    autoBudgetCap: partial.autoBudgetCap ?? null,
  };
}

// ---- Bone & Slot Topology Helpers ----

function isDescendantOf(doc: SkelDoc, bone: number, ancestor: number | undefined): boolean {
  if (ancestor === undefined || ancestor < 0 || bone < 0) return false;
  for (let at = bone, guard = 0; at >= 0 && at < doc.bones.length && guard <= doc.bones.length; at = doc.bones[at].parent, guard += 1) {
    if (at === ancestor) return true;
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

function collectSubtreeBones(doc: SkelDoc, rootBone: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < doc.bones.length; i += 1) {
    if (isDescendantOf(doc, i, rootBone)) out.push(i);
  }
  return out;
}

const LEFT_SIDE_TOKEN_RE = /(?:^|[_/\d-])(?:zuo|zou|left)(?=[_a-z0-9-]|$)|(?:^|[_/])z(?:dabi|shangbi|xiaobi|qianbi|xiabi|shou|sho|zhi|wan|huwan|bi|datui|xiaotui|tui|ku|jiao|xie|jian|xiu|xiuzi|qun|piaodai|bing|ti)|(?:_l|(?:db|xb|dt|xt|shou|erhuan|toulh|xiuzi|zhua)z)\d*$/iu;
const RIGHT_SIDE_TOKEN_RE = /(?:^|[_/\d-])(?:you|yuoyi|right)(?=[_a-z0-9-]|$)|(?:^|[_/])y(?:dabi|shangbi|xiaobi|qianbi|xiabi|shou|sho|zhi|wan|huwan|bi|datui|xiaotui|tui|ku|jiao|xie|jian|xiu|xiuzi|qun|piaodai|bing|ti)|(?:_r|(?:db|xb|dt|xt|shou|erhuan|toulh|xiuzi|zhua)y)\d*$/iu;
const STRIP_PREFIX_RE = /^(?:00[a-z]?|11z|sc\d+|dz\d*|nb\d+|zhen|bm|a|b|bk|back|bei|c|alt|s|z_z|z|ce)_+/iu;

function inferSlotAnatomicalSide(doc: SkelDoc, slotIndex: number): 'left' | 'right' | null {
  const slot = doc.slots[slotIndex];
  if (!slot) return null;
  const candidates: string[] = [];
  if (slot.name) candidates.push(slot.name);
  for (const b of boneAncestors(doc, slot.bone)) {
    if (b <= 0) break;
    const bName = doc.bones[b]?.name;
    if (bName) candidates.push(bName);
  }
  for (const raw of candidates) {
    const stripped = raw.replace(STRIP_PREFIX_RE, '');
    for (const s of [stripped, raw]) {
      const isL = LEFT_SIDE_TOKEN_RE.test(s);
      const isR = RIGHT_SIDE_TOKEN_RE.test(s);
      if (isL && !isR) return 'left';
      if (isR && !isL) return 'right';
    }
  }
  return null;
}

// ---- Slot Alpha & Reverse-DrawOrder Transmittance Sampling ----

function alphaFromColor8888(color: number | null | undefined): number {
  if (color === null || color === undefined) return 1;
  return ((color >>> 0) & 0xff) / 255;
}

function sampleSlotAlphaAt(doc: SkelDoc, anim: SkelAnimation | null, slotIndex: number, timeSeconds: number): number {
  const slot = doc.slots[slotIndex];
  if (!slot) return 0;
  const setupAlpha = alphaFromColor8888(slot.color);
  if (!anim) return setupAlpha;
  const slotGroup = anim.slots.find((s) => s.slot === slotIndex);
  if (!slotGroup) return setupAlpha;
  // type 1 = SLOT_COLOR, type 2 = SLOT_TWO_COLOR
  const colorTl = slotGroup.timelines.find((tl) => tl.type === 1 || tl.type === 2);
  if (!colorTl || colorTl.frames.length === 0) return setupAlpha;
  const frames = colorTl.frames;
  const firstTime = Number(frames[0].values[0] ?? 0);
  if (timeSeconds < firstTime) return setupAlpha;
  const lastFrame = frames[frames.length - 1];
  const lastTime = Number(lastFrame.values[0] ?? 0);
  if (timeSeconds >= lastTime) return alphaFromColor8888(Number(lastFrame.values[1] ?? -1));

  let idx = 0;
  for (let i = 0; i + 1 < frames.length; i += 1) {
    if (Number(frames[i + 1].values[0] ?? 0) <= timeSeconds) idx = i + 1;
    else break;
  }
  const f0 = frames[idx];
  const f1 = frames[idx + 1];
  const t0 = Number(f0.values[0] ?? 0);
  const t1 = Number(f1.values[0] ?? t0);
  const a0 = alphaFromColor8888(Number(f0.values[1] ?? -1));
  const a1 = alphaFromColor8888(Number(f1.values[1] ?? -1));
  if (t1 <= t0) return a1;
  const pct = evaluateSpineCurvePercent(f0.curve, (timeSeconds - t0) / (t1 - t0));
  return Math.max(0, Math.min(1, a0 + (a1 - a0) * pct));
}

type WorldBox = { minX: number; minY: number; maxX: number; maxY: number };

function computeAttachmentWorldBox(
  slotBone: number,
  att: SkelAttachment,
  bones: readonly BoneWorld[],
  deform: readonly number[] | null,
  resolvedMesh?: SkelMesh | null,
): WorldBox | null {
  const bw = bones[slotBone];
  if (!bw) return null;
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  if (att.type === 'region') {
    const hw = (att.width * att.scaleX) / 2;
    const hh = (att.height * att.scaleY) / 2;
    const rad = (att.rotation * Math.PI) / 180;
    const cos = Math.cos(rad);
    const sin = Math.sin(rad);
    for (const [lx0, ly0] of [[-hw, -hh], [hw, -hh], [hw, hh], [-hw, hh]] as const) {
      const lx = att.x + lx0 * cos - ly0 * sin;
      const ly = att.y + lx0 * sin + ly0 * cos;
      const wx = bw.a * lx + bw.b * ly + bw.worldX;
      const wy = bw.c * lx + bw.d * ly + bw.worldY;
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
    }
  } else if (att.type === 'mesh' || (att.type === 'linkedmesh' && resolvedMesh)) {
    const mesh = att.type === 'mesh' ? att : resolvedMesh!;
    const pts = meshWorldPoints(mesh, slotBone, bones, deform);
    for (const [wx, wy] of pts) {
      if (wx < minX) minX = wx;
      if (wx > maxX) maxX = wx;
      if (wy < minY) minY = wy;
      if (wy > maxY) maxY = wy;
    }
  } else {
    return null;
  }

  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return { minX, minY, maxX, maxY };
}

type FrameTransmittanceSample = {
  resolved: ResolvedAnimationSampleTime;
  /** Per-region foreground transmittance visibility ratio (0..1) on this frame. */
  regionVisibility: Map<string, number>;
  /** Per-region max effective slot*attachment alpha mounted on this frame. */
  mountedAlpha: Map<string, number>;
};

function evaluateFrameReverseTransmittance(
  doc: SkelDoc,
  evaluator: ReturnType<typeof createSkeletonEvaluator>,
  anim: SkelAnimation | null,
  sample: AnimationSampleTime,
  switchTimes: readonly number[] | undefined,
  gridSize: number,
  restrictToSlots?: ReadonlySet<number>,
): FrameTransmittanceSample {
  const durationSeconds = anim ? skelAnimationDuration(anim) : 0;
  const resolved = resolveAnimationSampleTime(sample, { durationSeconds, switchTimes });
  evaluator.setToSetupPose();
  if (resolved.applyAnimation && anim && anim.name) {
    evaluator.applyAnimation(anim.name, resolved.effectiveTimeSeconds, false);
  }
  const snapshot = evaluator.snapshot();
  const snapshotSlotAlphas = (snapshot as { slotAlphas?: readonly number[] }).slotAlphas;
  const activeBySlot = new Map<number, string>();
  for (const s of snapshot.activeSlots) activeBySlot.set(s.slot, s.attachment);

  type Layer = {
    slotIndex: number;
    regionName: string;
    blendMode: number;
    alpha: number;
    box: WorldBox;
  };

  const layersInDrawOrder: Layer[] = [];
  const mountedAlpha = new Map<string, number>();
  let globalMinX = Infinity;
  let globalMinY = Infinity;
  let globalMaxX = -Infinity;
  let globalMaxY = -Infinity;

  for (const slotIndex of snapshot.drawOrder) {
    if (restrictToSlots && !restrictToSlots.has(slotIndex)) continue;
    const attName = activeBySlot.get(slotIndex);
    if (!attName) continue;
    const found = evaluator.getAttachment(slotIndex, attName);
    if (!found) continue;
    const att = found.attachment;
    if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
    const regionName = attachmentPath(doc, found.key, att);
    if (!regionName) continue;

    let parentMesh: SkelMesh | null = null;
    if (att.type === 'linkedmesh') {
      const parentName = refString(doc, att.parent);
      if (parentName) {
        const pFound = evaluator.getAttachment(slotIndex, parentName);
        if (pFound?.attachment.type === 'mesh') parentMesh = pFound.attachment;
      }
    }

    const slotAlpha = snapshotSlotAlphas && snapshotSlotAlphas[slotIndex] !== undefined
      ? snapshotSlotAlphas[slotIndex]
      : sampleSlotAlphaAt(doc, resolved.applyAnimation ? anim : null, slotIndex, resolved.effectiveTimeSeconds);
    const attAlpha = alphaFromColor8888(att.color);
    const effectiveAlpha = Math.max(0, Math.min(1, slotAlpha * attAlpha));
    mountedAlpha.set(regionName, Math.max(mountedAlpha.get(regionName) ?? 0, effectiveAlpha));

    if (effectiveAlpha <= 1e-4) continue;
    const slotObj = doc.slots[slotIndex];
    const deform = evaluator.getDeform(slotIndex, attName);
    const box = computeAttachmentWorldBox(slotObj.bone, att, snapshot.bones, deform, parentMesh);
    if (!box) continue;

    if (box.minX < globalMinX) globalMinX = box.minX;
    if (box.minY < globalMinY) globalMinY = box.minY;
    if (box.maxX > globalMaxX) globalMaxX = box.maxX;
    if (box.maxY > globalMaxY) globalMaxY = box.maxY;

    layersInDrawOrder.push({
      slotIndex,
      regionName,
      blendMode: slotObj.blendMode,
      alpha: effectiveAlpha,
      box,
    });
  }

  const regionVisibility = new Map<string, number>();
  if (!layersInDrawOrder.length || !Number.isFinite(globalMinX)) {
    return { resolved, regionVisibility, mountedAlpha };
  }

  const spanX = Math.max(1, globalMaxX - globalMinX);
  const spanY = Math.max(1, globalMaxY - globalMinY);
  const G = Math.max(24, gridSize);
  const tFront = new Float32Array(G * G);
  tFront.fill(1.0);

  // Reverse DrawOrder (Foreground -> Background) accumulating T_front!
  // Non-normal blend layers (additive = 1, multiply = 2, screen = 3) record their own coverage without zeroing T_front of solid bodies behind them.
  const contribSumByRegion = new Map<string, number>();
  const cellCountByRegion = new Map<string, number>();

  for (let li = layersInDrawOrder.length - 1; li >= 0; li -= 1) {
    const layer = layersInDrawOrder[li];
    const x0 = Math.max(0, Math.min(G - 1, Math.floor(((layer.box.minX - globalMinX) / spanX) * G)));
    const x1 = Math.max(x0, Math.min(G - 1, Math.ceil(((layer.box.maxX - globalMinX) / spanX) * G) - 1));
    const y0 = Math.max(0, Math.min(G - 1, Math.floor(((layer.box.minY - globalMinY) / spanY) * G)));
    const y1 = Math.max(y0, Math.min(G - 1, Math.ceil(((layer.box.maxY - globalMinY) / spanY) * G) - 1));
    // Approximate interior fill factor (~0.72 for bounding-box rasterization so overlapping bounding boxes don't over-occlude 100%).
    const effectiveOpacity = layer.alpha * (layer.blendMode === 0 ? 0.78 : 1.0);
    let sumContrib = 0;
    let cells = 0;
    for (let gy = y0; gy <= y1; gy += 1) {
      const rowOffset = gy * G;
      for (let gx = x0; gx <= x1; gx += 1) {
        const idx = rowOffset + gx;
        const tf = tFront[idx];
        const deltaC = tf * layer.alpha;
        sumContrib += deltaC;
        cells += 1;
        if (layer.blendMode === 0) {
          tFront[idx] = tf * (1 - effectiveOpacity);
        }
      }
    }
    if (cells > 0) {
      contribSumByRegion.set(layer.regionName, (contribSumByRegion.get(layer.regionName) ?? 0) + sumContrib);
      cellCountByRegion.set(layer.regionName, (cellCountByRegion.get(layer.regionName) ?? 0) + cells);
    }
  }

  for (const [regionName, sum] of contribSumByRegion) {
    const cells = cellCountByRegion.get(regionName) ?? 1;
    regionVisibility.set(regionName, Math.max(0, Math.min(1, sum / cells)));
  }

  return { resolved, regionVisibility, mountedAlpha };
}

function buildAnimationSampleSchedule(doc: SkelDoc, idleName: string, idleTime: number, maxRegularSamples: number): Array<{ anim: SkelAnimation; sample: AnimationSampleTime; switchTimes: number[] }> {
  const schedule: Array<{ anim: SkelAnimation; sample: AnimationSampleTime; switchTimes: number[] }> = [];
  for (const anim of doc.animations) {
    if (!anim.name) continue;
    const dur = skelAnimationDuration(anim);
    const switchTimes = collectAnimationSwitchTimes(anim);
    const seen = new Set<string>();
    const pushSample = (t: number, mode: AnimationSampleTime['samplingMode']) => {
      const resolved = resolveAnimationSampleTime(
        { animation: anim.name!, sourceTimeSeconds: t, samplingMode: mode },
        { durationSeconds: dur, switchTimes },
      );
      const key = resolved.cacheKeyToken;
      if (seen.has(key)) return;
      seen.add(key);
      schedule.push({ anim, sample: { animation: anim.name!, sourceTimeSeconds: t, samplingMode: mode }, switchTimes });
    };

    if (anim.name === idleName) {
      pushSample(idleTime, 'continuous');
    }
    pushSample(0, 'at_key');
    if (dur > 0) {
      const steps = Math.max(2, maxRegularSamples);
      for (let i = 1; i < steps; i += 1) {
        pushSample((dur * i) / steps, 'continuous');
      }
      for (const sw of switchTimes) {
        if (sw >= 0 && sw <= dur) pushSample(sw, 'at_key');
      }
      pushSample(dur, 'animation_end');
    }
  }
  return schedule;
}

// ---- Companion Subtree & Multi-Instance Clone Detection ----

const HELPER_OR_WEAPON_BRANCH_RE = /^(?:headposianim|boxcenteranim|roleposianim|target\d*|ik\d*|jiaodi|di\d+|yingzi|shadow|wuqi\d*|wq\d*|dao\d*|jian\d*|gonga?\d*|fazhang\d*|fuchen\d*|ko\d*|tieqiu\d*|znv73)$/iu;
const PHANTOM_TOKEN_RE = /(?:^|[_/\d-])(?:kl|kulou|skull|faxiang|demon|ghost|phantom)(?:$|[_/\d-])/iu;
const MOUNT_TOKEN_RE = /(?:^|[_/\d-])(?:ma|zuoqi|horse|mount|ctm|jitou|jizui|weilin|dianbu|maan)(?:$|[_/\d-])|^j_z_/iu;
const BIRD_OR_WING_TOKEN_RE = /(?:^|[_/\d-])(?:niao\d*|yniao|chibang|wing|zhua\d*|chi\d*|liaodatui)(?:$|[_/\d-])/iu;

function classifyCompanionKind(
  doc: SkelDoc,
  branchBone: number,
  parts: readonly TemplateOriginalPart[],
): CompanionKind {
  const bName = doc.bones[branchBone]?.name ?? '';
  const allTokens = [
    bName,
    ...collectSubtreeBones(doc, branchBone).map((b) => doc.bones[b]?.name ?? ''),
    ...parts.map((p) => p.regionName),
    ...parts.flatMap((p) => p.attachmentUses.map((u) => u.slotName)),
  ];
  const phantomHits = parts.filter((p) => PHANTOM_TOKEN_RE.test(p.regionName) || p.attachmentUses.some((u) => PHANTOM_TOKEN_RE.test(u.slotName))).length;
  if (phantomHits >= 4 || PHANTOM_TOKEN_RE.test(bName)) {
    return 'phantom_avatar';
  }
  const birdHits = allTokens.filter((t) => BIRD_OR_WING_TOKEN_RE.test(t)).length;
  const mountHits = allTokens.filter((t) => MOUNT_TOKEN_RE.test(t)).length;
  if (MOUNT_TOKEN_RE.test(bName) || /^(?:ji|ma)$/iu.test(bName) || (mountHits >= 4 && !/niao/iu.test(bName))) {
    return 'mount';
  }
  if (birdHits >= 3 || /niao/iu.test(bName)) {
    return 'pet_bird';
  }
  return 'floating_construct';
}

function countMeshWeightedBones(mesh: SkelMesh): number {
  if (!mesh.vertices.weighted) return 1;
  const bones = new Set<number>();
  for (const pv of mesh.vertices.perVertex) {
    for (const [bIdx, , , w] of pv) {
      if (w > 0.02) bones.add(bIdx);
    }
  }
  return Math.max(1, bones.size);
}

function selectPhantomCompletionCandidates(
  doc: SkelDoc,
  activeRegions: readonly string[],
  partsByName: ReadonlyMap<string, TemplateOriginalPart>,
  liveIndex: LiveAttachmentIndex,
  visibilityByRegion: Readonly<Record<string, DnaPartVisibilityEntry>>,
): string[] {
  void doc;
  void liveIndex;
  const activeParts = activeRegions
    .map((r) => partsByName.get(r))
    .filter((p): p is TemplateOriginalPart => Boolean(p));

  // Include ALL active demotable phantom slices (`maxVisibility > 0.02`, i.e. not purely dead/transparent;
  // on `502 魔神司马懿` & `502-tx`, all 41 active phantom slices including `kl_*` and `yidai1..4` / `z_houfa` / `z_z_*yixiu22`)
  // because Stage B `phantomSplit.ts` can demote ANY active slice failing geometric coverage, tangent alignment,
  // adjacent boundary separation, or directional seam checks into `completionRegions`.
  // Including all demotable slices guarantees Stage A `maxTotal` is a true mathematical upper bound for Stage B!
  const candidates: string[] = [];
  for (const part of activeParts) {
    const vis = visibilityByRegion[part.regionName];
    if (
      vis
      && (vis.tier === 'static_unreferenced' || vis.tier === 'static_unmounted' || vis.tier === 'sampled_transparent')
    ) {
      continue;
    }
    candidates.push(part.regionName);
  }
  return candidates.sort();
}

function buildTemporalActivationProfile(
  doc: SkelDoc,
  evaluator: ReturnType<typeof createSkeletonEvaluator>,
  idleName: string,
  idleTime: number,
  targetRegions: ReadonlySet<string>,
  targetSlots: ReadonlySet<number>,
  allFrames: readonly FrameTransmittanceSample[],
  gridSize: number,
): TemporalActivationProfile {
  const fallbackAnim = doc.animations.find((a) => a.name === idleName) ?? doc.animations[0] ?? null;
  const fallbackResolved = resolveAnimationSampleTime(
    {
      animation: fallbackAnim?.name ?? idleName,
      sourceTimeSeconds: idleTime,
      samplingMode: fallbackAnim ? 'continuous' : 'setup_pose',
    },
    { durationSeconds: fallbackAnim ? skelAnimationDuration(fallbackAnim) : 0 },
  );

  if (!targetRegions.size) {
    return {
      presenceMode: 'unused',
      activeAnimations: [],
      referenceFrame: { sampleTime: fallbackResolved, foregroundVisibility: 0, mountedRegionCount: 0 },
      supplementaryRevealFrames: [],
    };
  }

  // Measure isolated unobstructed visibility on candidate frames where at least 1 target region is mounted.
  const activeAnimSet = new Set<string>();
  let idleMaxMounted = 0;
  let hasIdleSample = false;

  type ScoredFrame = {
    frame: FrameTransmittanceSample;
    mountedCount: number;
    avgVisibility: number;
    isolatedVisibility: Map<string, number>;
  };
  const scored: ScoredFrame[] = [];

  for (const f of allFrames) {
    let mountedCount = 0;
    for (const r of targetRegions) {
      if ((f.mountedAlpha.get(r) ?? 0) > 0.02) mountedCount += 1;
    }
    if (f.resolved.animation === idleName) {
      hasIdleSample = true;
      idleMaxMounted = Math.max(idleMaxMounted, mountedCount);
    }
    if (mountedCount === 0) continue;
    activeAnimSet.add(f.resolved.animation);

    // Evaluate isolated `visible-slots` transmittance for this entity's slots so protagonist occlusion doesn't penalize companion reference frames!
    const animObj = doc.animations.find((a) => a.name === f.resolved.animation) ?? null;
    const switchTimes = animObj ? collectAnimationSwitchTimes(animObj) : undefined;
    const isolated = evaluateFrameReverseTransmittance(
      doc,
      evaluator,
      animObj,
      {
        animation: f.resolved.animation,
        sourceTimeSeconds: f.resolved.sourceTimeSeconds,
        samplingMode: f.resolved.samplingMode,
      },
      switchTimes,
      gridSize,
      targetSlots,
    );
    let visSum = 0;
    let visCnt = 0;
    for (const r of targetRegions) {
      if ((isolated.mountedAlpha.get(r) ?? 0) > 0.02) {
        visSum += isolated.regionVisibility.get(r) ?? 0;
        visCnt += 1;
      }
    }
    const avgVisibility = visCnt > 0 ? visSum / visCnt : 0;
    scored.push({
      frame: f,
      mountedCount,
      avgVisibility,
      isolatedVisibility: isolated.regionVisibility,
    });
  }

  if (!scored.length) {
    return {
      presenceMode: 'unused',
      activeAnimations: [],
      referenceFrame: { sampleTime: fallbackResolved, foregroundVisibility: 0, mountedRegionCount: 0 },
      supplementaryRevealFrames: [],
    };
  }

  let presenceMode: EntityPresenceMode;
  if (hasIdleSample && idleMaxMounted > 0) {
    // Check if present right at canonical idle frame or only intermittently
    const canonicalIdle = scored.find(
      (s) => s.frame.resolved.animation === idleName && Math.abs(s.frame.resolved.sourceTimeSeconds - idleTime) <= 1e-3,
    ) ?? scored.find((s) => s.frame.resolved.animation === idleName);
    presenceMode = canonicalIdle && canonicalIdle.mountedCount >= Math.max(1, Math.floor(idleMaxMounted * 0.5))
      ? 'resident'
      : 'intermittent';
  } else {
    presenceMode = 'skill_summoned';
  }

  // Pick optimal `referenceFrame`:
  // - If `presenceMode === 'resident'`, prefer canonical `idle` frames when they mount >= 85% of max mounted regions;
  // - Otherwise (e.g. `skill_summoned` horse in `skill_charge2`), maximize `mountedCount` then `avgVisibility`!
  const maxMounted = Math.max(...scored.map((s) => s.mountedCount));
  const pool = presenceMode === 'resident'
    ? scored.filter((s) => s.frame.resolved.animation === idleName && s.mountedCount >= Math.floor(maxMounted * 0.85))
    : scored.filter((s) => s.mountedCount >= Math.floor(maxMounted * 0.9));
  const effectivePool = pool.length ? pool : scored;

  effectivePool.sort((a, b) => {
    const aCanonical = a.frame.resolved.animation === idleName && Math.abs(a.frame.resolved.sourceTimeSeconds - idleTime) <= 1e-3 ? 1 : 0;
    const bCanonical = b.frame.resolved.animation === idleName && Math.abs(b.frame.resolved.sourceTimeSeconds - idleTime) <= 1e-3 ? 1 : 0;
    if (presenceMode === 'resident' && aCanonical !== bCanonical) return bCanonical - aCanonical;
    if (b.mountedCount !== a.mountedCount) return b.mountedCount - a.mountedCount;
    return b.avgVisibility - a.avgVisibility;
  });

  const best = effectivePool[0];
  const referenceFrame: TemporalReferenceFrame = {
    sampleTime: best.frame.resolved,
    foregroundVisibility: Math.round(best.avgVisibility * 1000) / 1000,
    mountedRegionCount: best.mountedCount,
  };

  // Collect supplementary reveal frames for parts invisible or heavily occluded (< 0.15) at `referenceFrame`
  // that achieve significantly higher visibility (> 0.20) in another frame (e.g. `kl_fa6` in `hit`, `kl_81` in `skill1`).
  const hiddenAtRef = [...targetRegions].filter((r) => (best.isolatedVisibility.get(r) ?? 0) < 0.15);
  const supplementaryRevealFrames: TemporalReferenceFrame[] = [];
  const coveredSupplementary = new Set<string>();

  for (const r of hiddenAtRef) {
    if (coveredSupplementary.has(r)) continue;
    let bestReveal: ScoredFrame | null = null;
    let bestVis = 0.20;
    for (const cand of scored) {
      const v = cand.isolatedVisibility.get(r) ?? 0;
      if (v > bestVis) {
        bestVis = v;
        bestReveal = cand;
      }
    }
    if (bestReveal) {
      supplementaryRevealFrames.push({
        sampleTime: bestReveal.frame.resolved,
        foregroundVisibility: Math.round(bestReveal.avgVisibility * 1000) / 1000,
        mountedRegionCount: bestReveal.mountedCount,
      });
      for (const other of hiddenAtRef) {
        if ((bestReveal.isolatedVisibility.get(other) ?? 0) >= 0.20) coveredSupplementary.add(other);
      }
    }
  }

  return {
    presenceMode,
    activeAnimations: [...activeAnimSet].sort(),
    referenceFrame,
    supplementaryRevealFrames,
  };
}

// ---- Per-Unit 4-Gate Kinematic Weapon Rigidity Audit ----

function fitAffineLocal(pixels: Array<[number, number]>, points: Array<[number, number]>): { maxError: number } {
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
  if (!Number.isFinite(d) || Math.abs(d) < 1e-12) return { maxError: Infinity };
  const solve = (rhs: number[]) =>
    [0, 1, 2].map((col) => det3(m.map((row, i) => row.map((val, j) => (j === col ? rhs[i] : val)))) / d);
  const [a, b, c] = solve(rx);
  const [dd, e, f] = solve(ry);
  const unitsPerPixel = Math.sqrt(Math.abs(a * e - b * dd)) || 1;
  let maxError = 0;
  pixels.forEach(([px, py], index) => {
    const err = Math.hypot(a * px + b * py + c - points[index][0], dd * px + e * py + f - points[index][1]) / unitsPerPixel;
    if (err > maxError) maxError = err;
  });
  return { maxError };
}

function auditSingleWeaponRegionGates(
  doc: SkelDoc,
  regionName: string,
  original: { width: number; height: number },
): { uses: WeaponUse[]; metrics: WeaponUnitGateMetrics } {
  const uses: WeaponUse[] = [];
  let linked = false;

  doc.skins.forEach((skin, skinIndex) => {
    skin.slots.forEach((group) => {
      group.entries.forEach((entry) => {
        const att = entry.attachment;
        if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') return;
        if (attachmentPath(doc, entry.key, att) !== regionName) return;
        if (att.type === 'linkedmesh') {
          linked = true;
          return;
        }
        const keyName = refString(doc, entry.key);
        if (keyName) {
          uses.push({ skin: skinIndex, slot: group.slot, attachment: keyName, kind: att.type });
        }
      });
    });
  });

  const meshKeys = new Set(uses.filter((u) => u.kind === 'mesh').map((u) => `${u.slot}/${u.attachment}`));
  for (const skin of doc.skins) {
    for (const group of skin.slots) {
      for (const entry of group.entries) {
        if (entry.attachment.type === 'linkedmesh' && meshKeys.has(`${group.slot}/${refString(doc, entry.attachment.parent)}`)) {
          linked = true;
        }
      }
    }
  }

  if (linked) {
    return {
      uses,
      metrics: {
        passesAllGates: false,
        failureReason: 'linked-mesh',
        minDominantBoneShare: 1,
        minFullControlBoneShare: 1,
        maxSetupFitErrorPx: 0,
        deformKeyframeCount: 0,
        nonZeroDeformKeyframeCount: 0,
        maxDeformOffset: 0,
        maxWorldResidual: 0,
        worstAnimation: null,
      },
    };
  }

  const meshUses = uses.filter((u) => u.kind === 'mesh');
  if (!meshUses.length) {
    return {
      uses,
      metrics: {
        passesAllGates: uses.length > 0,
        failureReason: uses.length > 0 ? null : 'static-unmounted',
        minDominantBoneShare: 1,
        minFullControlBoneShare: 1,
        maxSetupFitErrorPx: 0,
        deformKeyframeCount: 0,
        nonZeroDeformKeyframeCount: 0,
        maxDeformOffset: 0,
        maxWorldResidual: 0,
        worstAnimation: null,
      },
    };
  }

  let minDominant = 1;
  let minFullControl = 1;
  let maxFitErr = 0;
  let deformKeyframeCount = 0;
  let nonZeroDeformKeyframeCount = 0;
  let maxDeformOffset = 0;
  let maxWorldResidual = 0;
  let worstAnimation: string | null = null;
  let failureReason: WeaponUnitGateMetrics['failureReason'] = null;
  const sameSizeBox: WeaponPlacement = { width: original.width, height: original.height, offsetX: 0, offsetY: 0 };

  for (const use of meshUses) {
    const entry = doc.skins[use.skin]?.slots.find((g) => g.slot === use.slot)?.entries.find((e) => refString(doc, e.key) === use.attachment);
    if (!entry || entry.attachment.type !== 'mesh') continue;
    const mesh = entry.attachment;
    const slotBone = doc.slots[use.slot].bone;
    const points = meshSetupPointsInBone(doc, mesh, slotBone, slotBone);
    const pixels = points.map((_, idx): [number, number] => [mesh.uvs[idx * 2] * original.width, mesh.uvs[idx * 2 + 1] * original.height]);
    const fit = fitAffineLocal(pixels, points);
    const domShare = dominantBoneShare(mesh, slotBone);
    const fullShare = fullControlBoneShare(mesh, slotBone, MIN_FULL_CONTROL_WEIGHT);

    minDominant = Math.min(minDominant, domShare);
    minFullControl = Math.min(minFullControl, fullShare);
    maxFitErr = Math.max(maxFitErr, fit.maxError);

    // Gate 1: Single-bone full-control weight (`>= 0.98` across 100% vertices) & setup affine fit (`<= MAX_FIT_ERROR_PX = 1.5px`)
    if (
      fullShare < MIN_RIGID_FULL_CONTROL_SHARE - 1e-9
      || !Number.isFinite(fit.maxError)
      || fit.maxError > MAX_FIT_ERROR_PX
    ) {
      failureReason ??= 'not-rigid-grip';
    }

    // Gate 2: Deform timeline check (ignores all-zero placeholder deform frames)
    for (const anim of doc.animations) {
      for (const dSkin of anim.deform) {
        if (dSkin.skin !== use.skin) continue;
        for (const dSlot of dSkin.slots) {
          if (dSlot.slot !== use.slot) continue;
          for (const dAtt of dSlot.attachments) {
            if (refString(doc, dAtt.key) !== use.attachment) continue;
            for (const frame of dAtt.frames) {
              deformKeyframeCount += 1;
              let hasNonZero = false;
              for (const val of frame.values) {
                const abs = Math.abs(val);
                if (abs > 1e-6) hasNonZero = true;
                if (abs > maxDeformOffset) {
                  maxDeformOffset = abs;
                  worstAnimation ??= anim.name;
                }
              }
              if (hasNonZero) nonZeroDeformKeyframeCount += 1;
            }
          }
        }
      }
    }
    if (maxDeformOffset > MAX_RIGID_DEFORM_OFFSET) {
      failureReason ??= 'deforming-mesh';
    }

    // Gate 3: Cross-animation world-space vertex residual check against simulated rigid RegionAttachment (`regionUvWorldPoint`)
    if (Number.isFinite(fit.maxError)) {
      const [simRegion] = weaponRegions(doc, { regionName, uses: [use] }, original, sameSizeBox, null);
      const skinName = doc.skins[use.skin]?.isDefault
        ? 'default'
        : (refString(doc, doc.skins[use.skin]?.name ?? 0) ?? undefined);
      const evaluator = createSkeletonEvaluator(doc, skinName);

      const checkPose = (bones: readonly BoneWorld[], deform: readonly number[] | null, animName: string) => {
        const meshPts = meshWorldPoints(mesh, slotBone, bones, deform);
        const bone = bones[slotBone];
        if (!bone) return;
        for (let i = 0; i < meshPts.length; i += 1) {
          const u = mesh.uvs[i * 2];
          const v = mesh.uvs[i * 2 + 1];
          const [rx, ry] = regionUvWorldPoint(simRegion, bone, u, v);
          const err = Math.hypot(meshPts[i][0] - rx, meshPts[i][1] - ry);
          if (err > maxWorldResidual) {
            maxWorldResidual = err;
            worstAnimation = animName;
          }
        }
      };

      evaluator.setToSetupPose();
      const setupPose = evaluator.snapshot();
      if (setupPose.activeSlots.some((s) => s.slot === use.slot && s.attachment === use.attachment)) {
        checkPose(setupPose.bones, null, 'setup_pose');
      }
      for (const anim of doc.animations) {
        if (!anim.name) continue;
        for (const t of collectRigidAuditTimes(anim)) {
          evaluator.setToSetupPose();
          evaluator.applyAnimation(anim.name, t, false);
          const pose = evaluator.snapshot();
          if (!pose.activeSlots.some((s) => s.slot === use.slot && s.attachment === use.attachment)) continue;
          checkPose(pose.bones, evaluator.getDeform(use.slot, use.attachment), anim.name);
        }
      }
      if (maxWorldResidual > MAX_MULTI_ANIM_RIGID_RESIDUAL) {
        failureReason ??= maxDeformOffset > MAX_RIGID_DEFORM_OFFSET ? 'deforming-mesh' : 'not-rigid-grip';
      }
    }
  }

  return {
    uses,
    metrics: {
      passesAllGates: failureReason === null,
      failureReason,
      minDominantBoneShare: Math.round(minDominant * 10000) / 10000,
      minFullControlBoneShare: Math.round(minFullControl * 10000) / 10000,
      maxSetupFitErrorPx: Math.round(maxFitErr * 1000) / 1000,
      deformKeyframeCount,
      nonZeroDeformKeyframeCount,
      maxDeformOffset: Math.round(maxDeformOffset * 1000) / 1000,
      maxWorldResidual: Math.round(maxWorldResidual * 1000) / 1000,
      worstAnimation,
    },
  };
}

const BOW_BODY_OR_LIMB_UNIT_RE =
  /^(?:gong|gonga\d*|gongshang|gongxia|bow(?:_?(?:upper|lower|limb|body))?)$/iu;
const BOWSTRING_UNIT_RE = /(?:^|[_-])(?:gong)?xian\d*$/iu;
const ARM_OR_HAND_BONE_NAME_RE =
  /(?:^|[_/\d-])(?:zuo|zou|you|left|right|z|y)?(?:shou|sho|shouzhang|shouwan|huwan|xiaobi|qianbi|xiabi|dabi|shangbi|hand|wrist|forearm|upper[_-]?arm|arm)(?:$|[_/\d-])/iu;

function isBowBodyOrStringWeaponRegion(regionName: string): boolean {
  const base = regionName.split('/').at(-1) ?? regionName;
  return BOW_BODY_OR_LIMB_UNIT_RE.test(base) || BOWSTRING_UNIT_RE.test(base);
}

type DnaLiveBuildContext = {
  template: StaticTemplate;
  doc: SkelDoc;
  rigProfile: TemplateRigProfile;
  gridSize: number;
  samplesPerAnimation: number;
  idleName: string;
  idleTime: number;
};

const dnaBuildContextMap = new WeakMap<TemplateDnaV23, DnaLiveBuildContext>();

function resolveBoneIndexByKey(doc: SkelDoc, rawKey: string): number {
  const trimmed = rawKey.trim();
  if (!trimmed) return -1;
  if (/^\d+$/u.test(trimmed)) {
    const idx = Number(trimmed);
    return idx >= 0 && idx < doc.bones.length ? idx : -1;
  }
  const colonMatch = /^(\d+):(.+)$/u.exec(trimmed);
  if (colonMatch) {
    const idx = Number(colonMatch[1]);
    if (idx >= 0 && idx < doc.bones.length) return idx;
  }
  return doc.bones.findIndex((b) => b.name === trimmed);
}

// ---- Main Builder ----

export function buildTemplateDna(
  template: StaticTemplate,
  doc: SkelDoc,
  options: BuildTemplateDnaOptions = {},
): TemplateDnaV23 {
  void countMeshWeightedBones;
  const runtime = template.runtimeSets[0];
  const allParts = runtime?.parts ?? [];
  const partsByName = new Map<string, TemplateOriginalPart>(allParts.map((p) => [p.regionName, p]));
  const rigProfile = options.rigProfile ?? template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const classifiedParts = classifyParts(template);
  const laneByRegion = new Map(classifiedParts.map((p) => [p.regionName, p.lane]));

  // Respect explicit `options.idleAnimation` / `options.idleReferenceTime` and top-level `template.custom` edits over stale `rigProfile`!
  const idleName = (options.idleAnimation && options.idleAnimation.trim())
    || (template.custom?.idleAnimation && template.custom.idleAnimation.trim())
    || rigProfile.idleAnimation
    || idleAnimationOf(template);
  const idleTime = (typeof options.idleReferenceTime === 'number' && Number.isFinite(options.idleReferenceTime))
    ? options.idleReferenceTime
    : (typeof template.custom?.idleReferenceTime === 'number' && Number.isFinite(template.custom.idleReferenceTime))
      ? template.custom.idleReferenceTime
      : (rigProfile.idleReferenceTime ?? idleReferenceTimeOf(template));
  const gridSize = options.visibilityGridSize ?? 72;
  const samplesPerAnimation = options.samplesPerAnimation ?? 7;

  const liveIndex = buildLiveAttachmentIndex(doc, idleName, idleTime);
  const dominantMeshBoneByRegion = buildDominantMeshBoneMap(doc, liveIndex);
  const evaluator = createSkeletonEvaluator(doc);

  // 1. Sample all animations with unified six-state sampleTime semantics and reverse-DrawOrder transmittance.
  const schedule = buildAnimationSampleSchedule(doc, idleName, idleTime, samplesPerAnimation);
  const sampledFrames: FrameTransmittanceSample[] = schedule.map(({ anim, sample, switchTimes }) =>
    evaluateFrameReverseTransmittance(doc, evaluator, anim, sample, switchTimes, gridSize),
  );
  if (sampledFrames.length === 0) {
    sampledFrames.push(
      evaluateFrameReverseTransmittance(
        doc,
        evaluator,
        null,
        { animation: idleName || 'setup', sourceTimeSeconds: 0, samplingMode: 'setup_pose' },
        undefined,
        gridSize,
      ),
    );
  }

  const canonicalIdleSample = sampledFrames.find(
    (f) => f.resolved.animation === idleName && Math.abs(f.resolved.sourceTimeSeconds - idleTime) <= 1e-3,
  ) ?? sampledFrames.find((f) => f.resolved.animation === idleName) ?? sampledFrames[0];

  // 2. Five-Tier Visibility Funnel Classification.
  const staticUnreferencedRegions: string[] = [];
  const staticUnmountedRegions: string[] = [];
  const sampledTransparentRegions: string[] = [];
  const sampledOccludedRegions: string[] = [];
  const visibleIntermittentRegions: string[] = [];
  const visibleResidentRegions: string[] = [];
  const byRegionVis: Record<string, DnaPartVisibilityEntry> = {};

  for (const part of allParts) {
    const rName = part.regionName;
    const allUses = liveIndex.allUsesOf(rName);
    const isAdditiveOrMultiplyOnly = part.attachmentUses.length > 0
      && !part.attachmentUses.some((u) => u.blendMode === null || u.blendMode === 'normal');

    if (part.attachmentUses.length === 0 || allUses.length === 0) {
      staticUnreferencedRegions.push(rName);
      byRegionVis[rName] = {
        regionName: rName,
        tier: 'static_unreferenced',
        idleVisibility: 0,
        maxVisibility: 0,
        bestAnimation: null,
        bestTimeSeconds: 0,
        isAdditiveOrMultiplyOnly,
      };
      continue;
    }

    const hasAnyLiveUse = allUses.some((u) => u.isLive);
    if (!hasAnyLiveUse) {
      staticUnmountedRegions.push(rName);
      byRegionVis[rName] = {
        regionName: rName,
        tier: 'static_unmounted',
        idleVisibility: 0,
        maxVisibility: 0,
        bestAnimation: null,
        bestTimeSeconds: 0,
        isAdditiveOrMultiplyOnly,
      };
      continue;
    }

    const idleVis = canonicalIdleSample?.regionVisibility.get(rName) ?? 0;
    let maxVis = 0;
    let maxMountedAlpha = 0;
    let bestAnim: string | null = null;
    let bestTime = 0;
    for (const f of sampledFrames) {
      const ma = f.mountedAlpha.get(rName) ?? 0;
      if (ma > maxMountedAlpha) maxMountedAlpha = ma;
      const v = f.regionVisibility.get(rName) ?? 0;
      if (v > maxVis) {
        maxVis = v;
        bestAnim = f.resolved.animation;
        bestTime = f.resolved.effectiveTimeSeconds;
      }
    }

    let tier: DnaVisibilityTier;
    if (maxMountedAlpha <= 0.02) {
      tier = 'sampled_transparent';
      sampledTransparentRegions.push(rName);
    } else if (maxVis <= 0.02) {
      tier = 'sampled_occluded';
      sampledOccludedRegions.push(rName);
    } else if (idleVis > 0.02) {
      tier = 'visible_resident';
      visibleResidentRegions.push(rName);
    } else {
      tier = 'visible_intermittent';
      visibleIntermittentRegions.push(rName);
    }

    byRegionVis[rName] = {
      regionName: rName,
      tier,
      idleVisibility: Math.round(idleVis * 1000) / 1000,
      maxVisibility: Math.round(maxVis * 1000) / 1000,
      bestAnimation: bestAnim,
      bestTimeSeconds: Math.round(bestTime * 1e6) / 1e6,
      isAdditiveOrMultiplyOnly,
    };
  }

  const visibility: DnaVisibilitySummary = {
    totalRegions: allParts.length,
    staticUnreferencedRegions: staticUnreferencedRegions.sort(),
    staticUnmountedRegions: staticUnmountedRegions.sort(),
    sampledTransparentRegions: sampledTransparentRegions.sort(),
    sampledOccludedRegions: sampledOccludedRegions.sort(),
    visibleIntermittentRegions: visibleIntermittentRegions.sort(),
    visibleResidentRegions: visibleResidentRegions.sort(),
    byRegion: byRegionVis,
  };

  // 3. Companion Subtree & Multi-Instance Clone Discovery.
  const coreBones: TemplateCoreBones = rigProfile.coreBones ?? {};
  const archetype = rigProfile.archetype;
  const protagonistCoreBoneSet = new Set<number>(
    [
      coreBones.pelvis,
      coreBones.torso,
      coreBones.chest,
      coreBones.neck,
      coreBones.head,
      coreBones.lUpperArm,
      coreBones.lForearm,
      coreBones.lHand,
      coreBones.rUpperArm,
      coreBones.rForearm,
      coreBones.rHand,
      coreBones.lThigh,
      coreBones.lShin,
      coreBones.lFoot,
      coreBones.rThigh,
      coreBones.rShin,
      coreBones.rFoot,
    ].filter((b): b is number => b !== undefined && b > 0),
  );

  // Identify the lowest common wrapper bone if all protagonist core bones sit under a shared wrapper (e.g. `1:all` or `1:bone`).
  const hasProtagonistCoreInside = (branchBone: number): boolean => {
    for (const cb of protagonistCoreBoneSet) {
      if (isDescendantOf(doc, cb, branchBone)) return true;
    }
    return false;
  };

  const isWeaponRegionRaw = (part: TemplateOriginalPart): boolean => {
    // Exclude anatomical arm/leg/forearm-plume limb slices (`[dist] 500魔神张飞` `bm_xiaoshoubi4`, `sc1_zxiaobi`, `bihou1`, `bihou2`)!
    if (isAnatomicalLimbFalseWeaponRegion(doc, part.regionName)) return false;
    const role = rigProfile.partRoles[part.regionName];
    if (role?.kind === 'weapon') return true;
    return laneByRegion.get(part.regionName) === 'weapon';
  };

  const isPureEffectOrSequencePart = (part: TemplateOriginalPart): boolean => {
    if (part.attachmentUses.length === 0 || part.regionName.includes('/')) return true;
    const role = rigProfile.partRoles[part.regionName];
    if (role?.multiplyShadow) return true;
    const hasNormal = part.attachmentUses.some((u) => u.blendMode === null || u.blendMode === 'normal');
    return !hasNormal;
  };

  const companions: CompanionAsset[] = [];
  const companionClaimedRegions = new Set<string>();
  const companionClaimedSlots = new Set<number>();

  if (archetype !== 'quadruped_creature' && protagonistCoreBoneSet.size > 0) {
    // Explore candidate branch roots: start at children of `0:root`; if a child contains protagonist core bones AND is a top-level wrapper
    // (`all`, `bone`, etc.) that itself is NOT in `protagonistCoreBoneSet`, also inspect its direct children (catching `211祝融` `8:ji` + `66:niao2`
    // and `505魔神马超` `2:ma` / `6028吕布` `6:ma`!).
    const candidateBranches: number[] = [];
    const queue: number[] = [];
    for (let i = 1; i < doc.bones.length; i += 1) {
      if (doc.bones[i].parent === 0) queue.push(i);
    }
    while (queue.length > 0) {
      const b = queue.shift()!;
      const bName = doc.bones[b]?.name ?? '';
      if (HELPER_OR_WEAPON_BRANCH_RE.test(bName)) continue;
      if (!hasProtagonistCoreInside(b)) {
        candidateBranches.push(b);
      } else if (!protagonistCoreBoneSet.has(b) && doc.bones[b].parent === 0) {
        for (let c = 1; c < doc.bones.length; c += 1) {
          if (doc.bones[c].parent === b) queue.push(c);
        }
      }
    }

    for (const branchBone of candidateBranches) {
      const branchParts = allParts.filter((part) => {
        if (part.attachmentUses.length === 0 || companionClaimedRegions.has(part.regionName)) return false;
        if (isPureEffectOrSequencePart(part) || isWeaponRegionRaw(part)) return false;
        // Every normal-blend use of this part must reside inside `branchBone`'s subtree!
        // For weighted meshes parked on a slot-wrapper container (`root`, `ALL`, `TU`, `bone8`, etc.),
        // resolve via `dominantMeshBoneByRegion` so protagonist body meshes are never misclassified as companions.
        const normalUses = part.attachmentUses.filter((u) => u.blendMode === null || u.blendMode === 'normal');
        const domBone = dominantMeshBoneByRegion.get(part.regionName);
        return normalUses.length > 0 && normalUses.every((u) => isDescendantOf(doc, domBone ?? (doc.slots[u.slotIndex]?.bone ?? -1), branchBone));
      });

      if (branchParts.length < 4) continue;

      const kind = classifyCompanionKind(doc, branchBone, branchParts);
      const branchRegions = branchParts.map((p) => p.regionName).sort();
      const activeRegions = branchRegions.filter((r) => visibility.byRegion[r]?.tier !== 'static_unmounted');
      const unmountedRegions = branchRegions.filter((r) => visibility.byRegion[r]?.tier === 'static_unmounted');

      const branchRegionSet = new Set(branchRegions);
      // Include ALL child slots whose bone is inside `branchBone`'s subtree (including additive/effect flame slots
      // like `pifeng_tx*`, `body_up*`, `fire_r_*`, `hand_*_fire`, `eff/shoubi*` under `38:bone195` on `502-tx`,
      // and horse hoof flames under `2:ma` on `505魔神马超`) so `companionPolicies[id] = 'hide'` leaves 0 disembodied flames!
      const slotIndicesSet = new Set<number>();
      for (let sIdx = 0; sIdx < doc.slots.length; sIdx += 1) {
        if (isDescendantOf(doc, doc.slots[sIdx]?.bone ?? -1, branchBone)) {
          slotIndicesSet.add(sIdx);
        }
      }
      for (const p of branchParts) {
        for (const u of p.attachmentUses) {
          if (isDescendantOf(doc, doc.slots[u.slotIndex]?.bone ?? -1, branchBone)) {
            slotIndicesSet.add(u.slotIndex);
          }
        }
      }
      const slotIndices = [...slotIndicesSet].sort((a, b) => a - b);

      // Detect multi-instance clone children (e.g. `211 祝融` `66:niao2` -> `67:niao2zx` & `142:niao2zx2`)!
      const partSlotSet = new Set<number>(
        branchParts.flatMap((p) => p.attachmentUses.map((u) => u.slotIndex)).filter((s) => isDescendantOf(doc, doc.slots[s]?.bone ?? -1, branchBone)),
      );
      const directSlotsOnBranch = [...partSlotSet].filter((s) => doc.slots[s]?.bone === branchBone);
      const childBones = doc.bones
        .map((b, idx) => ({ idx, name: b.name ?? `bone_${idx}`, parent: b.parent }))
        .filter((b) => b.parent === branchBone);

      const childBuckets = childBones
        .map((cb) => {
          const cSlots = slotIndices.filter((s) => isDescendantOf(doc, doc.slots[s]?.bone ?? -1, cb.idx));
          const cSlotSet = new Set(cSlots);
          const cRegions = branchParts
            .filter((p) => p.attachmentUses.some((u) => cSlotSet.has(u.slotIndex)))
            .map((p) => p.regionName)
            .sort();
          return { child: cb, slots: cSlots, regions: cRegions };
        })
        .filter((b) => b.regions.length > 0);

      let instances: CompanionInstance[];
      const isMultiClone = directSlotsOnBranch.length === 0
        && childBuckets.length >= 2
        && childBuckets.every((bucket) => bucket.regions.length >= Math.ceil(branchRegions.length * 0.6));

      if (isMultiClone) {
        instances = childBuckets.map((bucket, idx) => ({
          instanceId: `companion_${branchBone}_inst_${idx + 1}`,
          rootBone: bucket.child.idx,
          rootBoneName: bucket.child.name,
          boneIndices: collectSubtreeBones(doc, bucket.child.idx),
          slotIndices: bucket.slots,
          regions: bucket.regions,
          isPrimaryRepresentative: idx === 0,
        }));
      } else {
        instances = [{
          instanceId: `companion_${branchBone}_inst_1`,
          rootBone: branchBone,
          rootBoneName: doc.bones[branchBone]?.name ?? `bone_${branchBone}`,
          boneIndices: collectSubtreeBones(doc, branchBone),
          slotIndices,
          regions: branchRegions,
          isPrimaryRepresentative: true,
        }];
      }

      const primaryInstanceSlots = new Set(instances[0].slotIndices);
      const activation = buildTemporalActivationProfile(
        doc,
        evaluator,
        idleName,
        idleTime,
        new Set(activeRegions),
        primaryInstanceSlots,
        sampledFrames,
        gridSize,
      );

      const completionCandidateRegions = kind === 'phantom_avatar'
        ? selectPhantomCompletionCandidates(doc, activeRegions, partsByName, liveIndex, visibility.byRegion)
        : [];

      const bName = doc.bones[branchBone]?.name ?? `bone_${branchBone}`;
      const labelByKind: Record<CompanionKind, string> = {
        phantom_avatar: `半身法相（${bName}）`,
        mount: `坐骑（${bName}）`,
        pet_bird: `伴生飞禽/灵兽（${bName}）`,
        floating_construct: `独立构装体（${bName}）`,
        pure_creature: `独立生物（${bName}）`,
      };

      companions.push({
        assetId: `companion_${kind}_${branchBone}`,
        label: labelByKind[kind],
        kind,
        subtreeRootBone: branchBone,
        subtreeRootBoneName: bName,
        regions: branchRegions,
        activeRegions,
        unmountedRegions,
        completionCandidateRegions,
        slotIndices,
        instances,
        activation,
        defaultPolicy: 'redesign',
      });

      for (const r of branchRegionSet) companionClaimedRegions.add(r);
      for (const s of slotIndices) companionClaimedSlots.add(s);
    }
  }

  // 4. Weapon Units, 4-Gate Kinematic Audit & WeaponGroup Partitioning.
  const activeWeaponUnits: TemplateWeaponUnit[] = [];
  const weaponClaimedRegions = new Set<string>();

  for (const part of allParts) {
    if (companionClaimedRegions.has(part.regionName)) continue;
    if (isPureEffectOrSequencePart(part)) continue;
    if (!isWeaponRegionRaw(part)) continue;
    weaponClaimedRegions.add(part.regionName);

    const visTier = visibility.byRegion[part.regionName]?.tier ?? 'static_unreferenced';
    if (visTier === 'static_unreferenced' || visTier === 'static_unmounted') {
      // Skip static dead/unmounted weapon slices (`200 刀兵` `dao2`) so active weapon groups converge cleanly!
      continue;
    }

    const originalSize = { width: part.region.originalWidth, height: part.region.originalHeight };
    const { uses, metrics } = auditSingleWeaponRegionGates(doc, part.regionName, originalSize);
    const liveUses = liveIndex.effectiveUsesOf(part.regionName).filter((u) => u.isLive);
    const primaryUse = liveIndex.primaryUseOf(part.regionName);
    const primaryBone = primaryUse?.boneIndex ?? (doc.slots[part.attachmentUses[0]?.slotIndex ?? 0]?.bone ?? 0);
    const primaryBoneName = doc.bones[primaryBone]?.name ?? `bone_${primaryBone}`;
    const slotIndices = [...new Set(uses.map((u) => u.slot))].sort((a, b) => a - b);
    const activeSlotIndices = [...new Set(liveUses.map((u) => u.slotIndex))].sort((a, b) => a - b);

    const isRepeatingChainLink = activeSlotIndices.length >= 5
      || (/liantiao|tielian|tiehuan|suolian|chain/iu.test(part.regionName) && activeSlotIndices.length >= 3);

    const baseStrategy: WeaponUnitStrategy = isRepeatingChainLink
      ? 'repeating_chain_tile'
      : metrics.passesAllGates
        ? 'rigid_free_reshape'
        : 'mesh_preserving_repaint';

    activeWeaponUnits.push({
      unitId: `weapon_unit_${part.regionName}`,
      regionName: part.regionName,
      label: sanitizeSlotLabel(rigProfile.partRoles[part.regionName]?.label ?? 'WEAPON') || 'WEAPON',
      originalSize,
      primaryBone,
      primaryBoneName,
      slotIndices,
      activeSlotIndices: activeSlotIndices.length ? activeSlotIndices : slotIndices,
      uses,
      isRepeatingChainLink,
      isPivotRivet: false,
      visibilityTier: visTier,
      gateMetrics: metrics,
      strategy: baseStrategy,
    });
  }

  // Mark pivot rivets (small central rivet bone like `24:ko` on `6002 赵忠` parenting >=2 larger sibling weapon blade bones).
  const unitsByPrimaryBone = new Map<number, TemplateWeaponUnit[]>();
  for (const u of activeWeaponUnits) {
    const list = unitsByPrimaryBone.get(u.primaryBone) ?? [];
    list.push(u);
    unitsByPrimaryBone.set(u.primaryBone, list);
  }
  const pivotParentBones = new Set<number>();
  for (let b = 1; b < doc.bones.length; b += 1) {
    if (protagonistCoreBoneSet.has(b)) continue;
    const childWeaponBones = new Set<number>();
    const childWeaponUnits: TemplateWeaponUnit[] = [];
    for (const u of activeWeaponUnits) {
      if (u.isRepeatingChainLink) continue;
      for (const s of u.activeSlotIndices) {
        const sb = doc.slots[s]?.bone ?? -1;
        if (sb > 0 && doc.bones[sb]?.parent === b) {
          childWeaponBones.add(sb);
          childWeaponUnits.push(u);
        }
      }
    }
    if (childWeaponBones.size < 2) continue;
    const parentUnits = unitsByPrimaryBone.get(b) ?? [];
    const childSharesSlot = childWeaponUnits.some((a, i) =>
      childWeaponUnits.slice(i + 1).some((c) => a.regionName !== c.regionName && a.slotIndices.some((s) => c.slotIndices.includes(s))),
    );
    const parentIsSmallRivet = parentUnits.length > 0 && parentUnits.every((pu) => {
      const puArea = pu.originalSize.width * pu.originalSize.height;
      return childWeaponUnits.every((cu) => cu === pu || puArea < 0.25 * cu.originalSize.width * cu.originalSize.height);
    });
    if (childSharesSlot || parentIsSmallRivet) {
      pivotParentBones.add(b);
      for (const pu of parentUnits) pu.isPivotRivet = true;
    }
  }

  const isHandOrArmDescendant = (boneIdx: number): boolean => {
    for (const armBone of [
      coreBones.lUpperArm, coreBones.lForearm, coreBones.lHand,
      coreBones.rUpperArm, coreBones.rForearm, coreBones.rHand,
    ]) {
      if (armBone !== undefined && isDescendantOf(doc, boneIdx, armBone)) return true;
    }
    for (const anc of boneAncestors(doc, boneIdx)) {
      if (anc > 0 && ARM_OR_HAND_BONE_NAME_RE.test(doc.bones[anc]?.name ?? '')) return true;
    }
    return false;
  };

  // Connected components for strongly coupled weapon units.
  const nW = activeWeaponUnits.length;
  const parentUf = Array.from({ length: nW }, (_, i) => i);
  const findUf = (x: number): number => {
    let cur = x;
    while (parentUf[cur] !== cur) cur = parentUf[cur];
    return cur;
  };
  const unionUf = (a: number, b: number) => {
    const ra = findUf(a);
    const rb = findUf(b);
    if (ra !== rb) parentUf[rb] = ra;
  };

  const hasAnyChainLink = activeWeaponUnits.some((u) => u.isRepeatingChainLink);
  if (hasAnyChainLink) {
    // Chain weapon (`206 樊稠` vs `218 夏侯惇`):
    // Separate any proximal handheld hilt (`218 夏侯惇` `z_wuqi1_1` on `41:z_wuqi1_1 -> 40:z_zuoshou`, which sits on the hand
    // above chain bone `42:liantiao`) from the `chain` group (`liantiao1` + distal strike blade `z_wuqi1` on `49:z_wuqi1`)!
    // On `206 樊稠`, `tieqiu` (`1:tieqiu -> 0:root`) is NOT on an arm bone and is the sole strike head, so all 3 units unite!
    const chainLinkBones = new Set<number>(
      activeWeaponUnits
        .filter((u) => u.isRepeatingChainLink)
        .flatMap((u) => u.slotIndices.map((s) => doc.slots[s]?.bone ?? -1))
        .filter((b) => b > 0),
    );
    const nonLinkIndices = activeWeaponUnits
      .map((u, idx) => ({ u, idx }))
      .filter(({ u }) => !u.isRepeatingChainLink);
    const isProximalChainHilt = (u: TemplateWeaponUnit): boolean => {
      const uBones = [u.primaryBone, ...u.slotIndices.map((s) => doc.slots[s]?.bone ?? -1)].filter((b) => b > 0);
      if (!uBones.some(isHandOrArmDescendant)) return false;
      if (uBones.some((ub) => [...chainLinkBones].some((cb) => isDescendantOf(doc, ub, cb)))) return false;
      return uBones.some((ub) => [...chainLinkBones].some((cb) => cb !== ub && isDescendantOf(doc, cb, ub)));
    };
    const distalHeadIndices = nonLinkIndices.filter(({ u }) => !isProximalChainHilt(u)).map(({ idx }) => idx);
    const chainMemberIndices = [
      ...activeWeaponUnits.map((u, idx) => ({ u, idx })).filter(({ u }) => u.isRepeatingChainLink).map(({ idx }) => idx),
      ...(distalHeadIndices.length > 0 ? distalHeadIndices : nonLinkIndices.map(({ idx }) => idx)),
    ];
    for (let k = 1; k < chainMemberIndices.length; k += 1) {
      unionUf(chainMemberIndices[0], chainMemberIndices[k]);
    }
  } else {
    for (let i = 0; i < nW; i += 1) {
      const ui = activeWeaponUnits[i];
      for (let j = i + 1; j < nW; j += 1) {
        const uj = activeWeaponUnits[j];
        // 1. Shared slot (`state_swap` like `234 孟获` `wq/wq2`, `204 石锤兵` `wuqi/wuqi11`, `6002 赵忠` `jiandao1/2`)
        const sharesSlot = ui.slotIndices.some((s) => uj.slotIndices.includes(s));
        // 2. Same primary grip bone (`composite` like `201 张宝` `shanzi + shanzi1` on `22:bone20`)
        const sameBone = ui.primaryBone > 0 && ui.primaryBone === uj.primaryBone;
        // 3. Verified mechanical pivot coupling (`6002 赵忠` `ko + jiandao1 + jiandao2`)
        const samePivot = [...pivotParentBones].some(
          (pb) => (ui.primaryBone === pb || doc.bones[ui.primaryBone]?.parent === pb)
            && (uj.primaryBone === pb || doc.bones[uj.primaryBone]?.parent === pb),
        );
        // 4. Bow assembly coupling (`216 火攻兵1` `gong + gongxia + gongxian`, `6013 孙尚香` `gonga2 + xian`, keeping arrows `gongjian` / `jian` separate!)
        const isBowStringPair = (
          (isBowBodyOrStringWeaponRegion(ui.regionName) && isBowBodyOrStringWeaponRegion(uj.regionName))
          || (/xian/iu.test(ui.regionName) && doc.bones[ui.primaryBone]?.parent === uj.primaryBone)
          || (/xian/iu.test(uj.regionName) && doc.bones[uj.primaryBone]?.parent === ui.primaryBone)
        );
        if (sharesSlot || sameBone || samePivot || isBowStringPair) {
          unionUf(i, j);
        }
      }
    }
  }

  const rawBuckets = new Map<number, TemplateWeaponUnit[]>();
  for (let i = 0; i < nW; i += 1) {
    const r = findUf(i);
    const list = rawBuckets.get(r) ?? [];
    list.push(activeWeaponUnits[i]);
    rawBuckets.set(r, list);
  }

  // Merge physically independent opposite-arm singletons (neither descending from the other's weapon bone, e.g. `228 庞德` `00z_7` + `dun`,
  // `230 蔡瑁` `nan3_2` + `nan34_2`, `6008 张春华` `dao1` + `dao2`) into an `independent` multi-weapon group (`enforceSharedGeometry: false`)!
  // Dependent child hangings (e.g. `233 华佗` `h_138` under `h_139`'s bone, `201 张宝` `zheng*` under `shanzi`'s bone) stay separate groups!
  const unmergedBuckets = [...rawBuckets.values()];
  const independentEligibleIdx: number[] = [];
  if (unmergedBuckets.length >= 2) {
    for (let idx = 0; idx < unmergedBuckets.length; idx += 1) {
      const b = unmergedBuckets[idx];
      if (b.length !== 1) continue;
      const u = b[0];
      const hasAncestorOrDescendantWeapon = activeWeaponUnits.some(
        (other) => other !== u && (isDescendantOf(doc, u.primaryBone, other.primaryBone) || isDescendantOf(doc, other.primaryBone, u.primaryBone)),
      );
      if (!hasAncestorOrDescendantWeapon && u.gateMetrics.passesAllGates) {
        independentEligibleIdx.push(idx);
      }
    }
  }

  const finalGroupBuckets: Array<{ units: TemplateWeaponUnit[]; forceIndependent: boolean }> = [];
  if (independentEligibleIdx.length >= 2) {
    const mergedSet = new Set(independentEligibleIdx);
    finalGroupBuckets.push({
      units: independentEligibleIdx.flatMap((idx) => unmergedBuckets[idx]),
      forceIndependent: true,
    });
    unmergedBuckets.forEach((units, idx) => {
      if (!mergedSet.has(idx)) finalGroupBuckets.push({ units, forceIndependent: false });
    });
  } else {
    for (const units of unmergedBuckets) {
      finalGroupBuckets.push({ units, forceIndependent: false });
    }
  }

  evaluator.setToSetupPose();
  const canonicalIdleAnimObj = doc.animations.find((a) => a.name === idleName) ?? null;
  if (canonicalIdleAnimObj && canonicalIdleSample?.resolved.applyAnimation && canonicalIdleAnimObj.name) {
    evaluator.applyAnimation(canonicalIdleAnimObj.name, canonicalIdleSample.resolved.effectiveTimeSeconds, false);
  }
  const canonicalIdlePoseSnap = evaluator.snapshot();

  const weaponGroups: WeaponGroup[] = finalGroupBuckets.map(({ units, forceIndependent }, gIdx) => {
    const groupSlots = [...new Set(units.flatMap((u) => u.slotIndices))].sort((a, b) => a - b);
    const groupRegions = new Set(units.map((u) => u.regionName));

    // Analyze group kinematic constraints
    const hasStateSwap = groupSlots.some((slotIdx) => {
      const regionsOnSlot = units.filter((u) => u.slotIndices.includes(slotIdx));
      return regionsOnSlot.length >= 2;
    });

    // Genuine `mirrored` dual-wielding requires >= 2 distinct weapon slots on distinct bones simultaneously active
    // in the canonical `idle` reference pose (or setup pose when unanimated), preventing transient keyframe overlap
    // on hand/drop slot-transfer rigs (`6018 董卓`, `505 魔神马超`, `227 长戟兵`, `213 铁甲兵`, `6007 李典`, `210 南蛮女卫`)
    // from false-positiving as `'mirrored'`.
    let maxIdleDistinctBonesForOneTexture = 1;
    for (const u of units) {
      if (u.slotIndices.length < 2) continue;
      const activeBonesInIdle = new Set<number>();
      for (const as of canonicalIdlePoseSnap.activeSlots) {
        if (!u.slotIndices.includes(as.slot)) continue;
        const found = evaluator.getAttachment(as.slot, as.attachment);
        if (found && attachmentPath(doc, found.key, found.attachment) === u.regionName) {
          const b = doc.slots[as.slot]?.bone ?? -1;
          if (b >= 0) activeBonesInIdle.add(b);
        }
      }
      if (activeBonesInIdle.size > maxIdleDistinctBonesForOneTexture) {
        maxIdleDistinctBonesForOneTexture = activeBonesInIdle.size;
      }
    }

    const hasSharedTexture = maxIdleDistinctBonesForOneTexture >= 2
      || units.some((u) => !u.isRepeatingChainLink && u.activeSlotIndices.length >= 2 && hasStateSwap);

    const hasPivotCoupling = units.some((u) => u.isPivotRivet)
      || [...pivotParentBones].some((pb) => units.some((u) => u.primaryBone === pb || doc.bones[u.primaryBone]?.parent === pb));

    // `hasSlotTransfer`: a weapon unit has uses across >= 2 distinct bones (e.g. hand bone -> root death-drop bone or hand-to-hand transfer).
    const hasSlotTransfer = units.some((u) => {
      if (u.isRepeatingChainLink) return false;
      const distinctBones = new Set(u.uses.map((use) => doc.slots[use.slot]?.bone ?? -1).filter((b) => b >= 0));
      if (distinctBones.size < 2) return false;
      const hasArm = [...distinctBones].some(isHandOrArmDescendant);
      const hasNonArm = [...distinctBones].some((b) => !isHandOrArmDescendant(b));
      return (hasArm && hasNonArm) || distinctBones.size >= 2;
    });

    let relation: WeaponGroupRelation;
    if (units.some((u) => u.isRepeatingChainLink)) {
      relation = 'chain';
    } else if (units.length >= 2 && units.every((u) => isBowBodyOrStringWeaponRegion(u.regionName))) {
      relation = 'composite';
    } else if (hasPivotCoupling) {
      relation = 'articulated';
    } else if (forceIndependent) {
      relation = 'independent';
    } else if (units.length === 1) {
      relation = maxIdleDistinctBonesForOneTexture >= 2 ? 'mirrored' : 'single';
    } else if (hasStateSwap) {
      relation = 'state_swap';
    } else {
      relation = 'composite';
    }

    const enforceSharedGeometry = relation === 'state_swap' || relation === 'articulated' || relation === 'composite';
    const anyGateFailed = units.some((u) => !u.isRepeatingChainLink && !u.gateMetrics.passesAllGates);

    const resolvedUnits = units.map((u) => {
      let strategy: WeaponUnitStrategy = u.strategy;
      if (enforceSharedGeometry && anyGateFailed && strategy !== 'keep_original') {
        strategy = 'mesh_preserving_repaint';
      }
      return { ...u, strategy };
    });

    const hasRigidAssembly = resolvedUnits.some((u) => u.strategy === 'rigid_free_reshape');
    const gripUnit = resolvedUnits.find((u) => !u.isRepeatingChainLink) ?? resolvedUnits[0];
    let activation = buildTemporalActivationProfile(
      doc,
      evaluator,
      idleName,
      idleTime,
      groupRegions,
      new Set(groupSlots),
      sampledFrames,
      gridSize,
    );
    // If a `chain` weapon group's chain links are completely unmounted in `idle` (e.g. `218 夏侯惇` `liantiao1`,
    // which is only summoned in `attack` / `skill1` while the blade sits collapsed against the hilt in `idle`),
    // drive the chain group's activation from the chain-link activation (`presenceMode: 'skill_summoned'`)!
    if (relation === 'chain') {
      const chainLinkUnits = resolvedUnits.filter((u) => u.isRepeatingChainLink);
      if (chainLinkUnits.length > 0) {
        const chainLinkRegions = new Set(chainLinkUnits.map((u) => u.regionName));
        const chainLinkSlots = new Set(chainLinkUnits.flatMap((u) => u.slotIndices));
        const chainAct = buildTemporalActivationProfile(
          doc,
          evaluator,
          idleName,
          idleTime,
          chainLinkRegions,
          chainLinkSlots,
          sampledFrames,
          gridSize,
        );
        if (chainAct.presenceMode === 'skill_summoned') {
          const refFrameSample = sampledFrames.find(
            (sf) => sf.resolved.cacheKeyToken === chainAct.referenceFrame.sampleTime.cacheKeyToken,
          );
          let mountedInChainRef = chainAct.referenceFrame.mountedRegionCount;
          if (refFrameSample) {
            mountedInChainRef = [...groupRegions].filter((r) => (refFrameSample.mountedAlpha.get(r) ?? 0) > 0.02).length;
          }
          activation = {
            ...chainAct,
            referenceFrame: {
              ...chainAct.referenceFrame,
              mountedRegionCount: Math.max(mountedInChainRef, chainAct.referenceFrame.mountedRegionCount),
            },
          };
        }
      }
    }

    return {
      groupId: `weapon_group_${gIdx + 1}`,
      label: finalGroupBuckets.length > 1 ? `武器组 ${gIdx + 1}（${gripUnit.primaryBoneName}）` : `主武器组（${gripUnit.primaryBoneName}）`,
      relation,
      enforceSharedGeometry,
      constraints: {
        hasStateSwap,
        hasSharedTexture,
        hasPivotCoupling,
        hasSlotTransfer,
        hasRigidAssembly,
      },
      gripBone: gripUnit.primaryBone,
      gripBoneName: gripUnit.primaryBoneName,
      slotIndices: groupSlots,
      activation,
      units: resolvedUnits,
    };
  });

  // 5. Primary Entity & Posture Classification.
  const effectRegions: string[] = [];
  const primaryRegions: string[] = [];
  const primarySlotSet = new Set<number>();

  for (const part of allParts) {
    const rName = part.regionName;
    const visTier = visibility.byRegion[rName]?.tier;
    if (visTier === 'static_unreferenced') continue;
    if (companionClaimedRegions.has(rName) || weaponClaimedRegions.has(rName)) continue;
    if (isPureEffectOrSequencePart(part) || laneByRegion.get(rName) === 'effect') {
      effectRegions.push(rName);
      continue;
    }
    if (visTier === 'static_unmounted') continue;
    primaryRegions.push(rName);
    for (const u of part.attachmentUses) {
      if (!companionClaimedSlots.has(u.slotIndex)) primarySlotSet.add(u.slotIndex);
    }
  }
  primaryRegions.sort();
  effectRegions.sort();

  const primaryActivation = buildTemporalActivationProfile(
    doc,
    evaluator,
    idleName,
    idleTime,
    new Set(primaryRegions),
    primarySlotSet,
    sampledFrames,
    gridSize,
  );

  // Evaluate canonical idle pose to determine `grounded_normal` vs `floating_airborne` vs `mounted_straddle` vs `pure_creature`.
  let posture: PrimaryPostureKind = 'grounded_normal';
  if (archetype === 'quadruped_creature') {
    posture = 'pure_creature';
  } else if (companions.some((c) => c.kind === 'mount' && c.activation.presenceMode === 'resident')) {
    posture = 'mounted_straddle';
  } else {
    evaluator.setToSetupPose();
    const idleAnim = doc.animations.find((a) => a.name === idleName);
    if (idleAnim) evaluator.applyAnimation(idleName, idleTime, false);
    const idleBones = evaluator.snapshot().bones;
    const rootY = idleBones[0]?.worldY ?? 0;
    const headY = coreBones.head !== undefined ? (idleBones[coreBones.head]?.worldY ?? rootY) : rootY;
    const footBones = [coreBones.lFoot, coreBones.rFoot].filter((b): b is number => b !== undefined && b > 0);
    if (headY - rootY > 20 && footBones.length > 0) {
      const footYs = footBones.map((b) => idleBones[b]?.worldY ?? rootY);
      const minFootY = Math.min(...footYs);
      const maxFootY = Math.max(...footYs);
      const elevationRatio = (minFootY - rootY) / (headY - rootY);
      const kneeAsymmetry = (maxFootY - minFootY) / (headY - rootY);
      if (elevationRatio >= 0.20 && (kneeAsymmetry >= 0.05 || companions.some((c) => c.kind === 'phantom_avatar'))) {
        posture = 'floating_airborne';
      }
    }
  }

  let primaryRootBone = 1;
  if (doc.bones.length <= 1) {
    primaryRootBone = 0;
  } else if (coreBones.pelvis !== undefined) {
    const chain = boneAncestors(doc, coreBones.pelvis).filter(
      (b) => b > 0 && !companions.some((c) => isDescendantOf(doc, c.subtreeRootBone, b)),
    );
    primaryRootBone = chain.at(-1) ?? coreBones.pelvis;
  }

  const primaryEntity: PrimaryEntityProfile = {
    entityKind: archetype === 'quadruped_creature' ? 'pure_creature' : 'humanoid_protagonist',
    posture,
    facing: rigProfile.facing,
    rootBone: primaryRootBone,
    rootBoneName: doc.bones[primaryRootBone]?.name ?? `bone_${primaryRootBone}`,
    regions: primaryRegions,
    slotIndices: [...primarySlotSet].sort((a, b) => a - b),
    activation: primaryActivation,
  };

  // 6. Shared L/R Texture Pairs (`LRshare`) across character/protagonist parts.
  const primaryRegionSet = new Set(primaryRegions);
  const sharedLrPairs: SharedLrPair[] = [];

  for (const regionName of primaryRegions) {
    if (!primaryRegionSet.has(regionName)) continue;
    const allNormalUses = liveIndex.allUsesOf(regionName).filter((u) => u.blendMode === 0);
    const leftUses = allNormalUses.filter((u) => inferSlotAnatomicalSide(doc, u.slotIndex) === 'left');
    const rightUses = allNormalUses.filter((u) => inferSlotAnatomicalSide(doc, u.slotIndex) === 'right');
    if (!leftUses.length || !rightUses.length) continue;

    const leftSlots = [...new Set(leftUses.map((u) => u.slotIndex))].sort((a, b) => a - b);
    const rightSlots = [...new Set(rightUses.map((u) => u.slotIndex))].sort((a, b) => a - b);
    // Disjoint slot sets required
    if (leftSlots.every((s) => rightSlots.includes(s))) continue;

    const roleEntry = rigProfile.partRoles[regionName];
    const liveBothSides = leftUses.some((u) => u.isLive) && rightUses.some((u) => u.isLive);

    sharedLrPairs.push({
      regionName,
      anatomyRole: roleEntry?.anatomyRole ?? 'torso',
      label: sanitizeSlotLabel(roleEntry?.label ?? regionName) || 'PART',
      leftSlots,
      rightSlots,
      leftSlotNames: leftSlots.map((s) => doc.slots[s]?.name ?? `slot_${s}`),
      rightSlotNames: rightSlots.map((s) => doc.slots[s]?.name ?? `slot_${s}`),
      leftBones: [...new Set(leftSlots.map((s) => doc.slots[s]?.bone ?? 0))],
      rightBones: [...new Set(rightSlots.map((s) => doc.slots[s]?.bone ?? 0))],
      liveBothSides,
      splitByDefault: liveBothSides,
    });
  }

  // 7. Baseline interval-aware `ContactConstraint[]` across all animations.
  const contactConstraints = extractBaselineContactConstraints(template, doc);

  const baseDna: TemplateDnaV23 = {
    schemaVersion: '2.3',
    algorithmRevision: TEMPLATE_DNA_ALGORITHM_REVISION,
    templateId: template.templateId,
    templateKey: template.templateKey,
    templateVersion: template.version,
    archetype,
    primaryEntity,
    companions,
    weaponGroups,
    sharedLrPairs,
    effectRegions,
    visibility,
    contactConstraints,
  };
  const liveCtx: DnaLiveBuildContext = {
    template,
    doc,
    rigProfile,
    gridSize,
    samplesPerAnimation,
    idleName,
    idleTime,
  };
  dnaBuildContextMap.set(baseDna, liveCtx);

  if (options.overrides) {
    const overridden = applyTemplateDnaOverrides(baseDna, options.overrides, doc);
    dnaBuildContextMap.set(overridden, liveCtx);
    return overridden;
  }
  return baseDna;
}

function normalizeReferenceSampleInput(raw: DnaReferenceSampleInput): AnimationSampleTime {
  const sec = typeof raw.sourceTimeSeconds === 'number' && Number.isFinite(raw.sourceTimeSeconds)
    ? raw.sourceTimeSeconds
    : (typeof raw.timeSeconds === 'number' && Number.isFinite(raw.timeSeconds) ? raw.timeSeconds : 0);
  return {
    animation: raw.animation,
    sourceTimeSeconds: sec,
    samplingMode: raw.samplingMode ?? 'continuous',
  };
}

function resolveOverrideSampleTime(
  raw: DnaReferenceSampleInput,
  fallbackPrev: ResolvedAnimationSampleTime,
  doc?: SkelDoc,
  template?: StaticTemplate,
): ResolvedAnimationSampleTime {
  const normalized = normalizeReferenceSampleInput(raw);
  if (doc) {
    const anim = doc.animations.find((a) => a.name === normalized.animation);
    if (anim) {
      return resolveAnimationSampleTime(normalized, {
        durationSeconds: skelAnimationDuration(anim),
        switchTimes: collectAnimationSwitchTimes(anim),
      });
    }
  }
  if (template) {
    const animMeta = template.runtimeSets[0]?.animations.find((a) => a.name === normalized.animation);
    if (animMeta) {
      return resolveAnimationSampleTime(normalized, {
        durationSeconds: Math.max(0, (animMeta.durationMicros ?? 0) / 1_000_000),
      });
    }
  }
  const durationSeconds = normalized.animation === fallbackPrev.animation
    ? fallbackPrev.durationSeconds
    : Math.max(fallbackPrev.durationSeconds, normalized.sourceTimeSeconds, 0);
  return resolveAnimationSampleTime(normalized, { durationSeconds });
}

const COMPANION_LABEL_BY_KIND: Record<CompanionKind, (boneName: string) => string> = {
  phantom_avatar: (b) => `半身法相（${b}）`,
  mount: (b) => `坐骑（${b}）`,
  pet_bird: (b) => `伴生飞禽/灵兽（${b}）`,
  floating_construct: (b) => `独立构装体（${b}）`,
  pure_creature: (b) => `独立生物（${b}）`,
};

/** Non-destructively applies manual `TemplateDnaUserOverrides` onto an objective `TemplateDnaV23` record. */
export function applyTemplateDnaOverrides(
  dna: TemplateDnaV23,
  overrides?: TemplateDnaUserOverrides | null,
  explicitDoc?: SkelDoc,
): TemplateDnaV23 {
  if (!overrides) return dna;
  const ctx = dnaBuildContextMap.get(dna);
  const doc = explicitDoc ?? ctx?.doc;
  const template = ctx?.template;
  const next = structuredClone(dna);
  next.overrides = structuredClone(overrides);
  if (ctx) dnaBuildContextMap.set(next, ctx);

  // 1. Subtree & Region Ownership Overrides (`boneSubtreeOverrides` -> `regionOwnerOverrides`)
  const effectiveRegionOwners = new Map<string, DnaOwnerOverrideEntry>();
  const matchedCompanionOverridesByBone = new Map<string, { boneIdx: number; boneName: string; entry: DnaOwnerOverrideEntry }>();

  if (overrides.boneSubtreeOverrides) {
    for (const [boneKey, entry] of Object.entries(overrides.boneSubtreeOverrides)) {
      if (!entry || !entry.owner) continue;
      if (doc) {
        const bIdx = resolveBoneIndexByKey(doc, boneKey);
        if (bIdx > 0) {
          const bName = doc.bones[bIdx]?.name ?? `bone_${bIdx}`;
          const assetId = entry.companionAssetId ?? `companion_${entry.companionKind ?? 'floating_construct'}_${bIdx}`;
          if (entry.owner === 'companion') {
            matchedCompanionOverridesByBone.set(assetId, { boneIdx: bIdx, boneName: bName, entry });
          }
          // Collect all regions whose attachments reside inside `bIdx`'s subtree
          const allParts = template?.runtimeSets[0]?.parts ?? [];
          if (allParts.length > 0) {
            for (const part of allParts) {
              const inSubtree = part.attachmentUses.length > 0
                && part.attachmentUses.some((u) => isDescendantOf(doc, doc.slots[u.slotIndex]?.bone ?? -1, bIdx));
              if (inSubtree) {
                effectiveRegionOwners.set(part.regionName, {
                  ...entry,
                  ...(entry.owner === 'companion' ? { companionAssetId: assetId } : {}),
                });
              }
            }
          } else {
            for (const skin of doc.skins) {
              for (const gr of skin.slots) {
                if (!isDescendantOf(doc, doc.slots[gr.slot]?.bone ?? -1, bIdx)) continue;
                for (const en of gr.entries) {
                  const att = en.attachment;
                  if (att.type !== 'region' && att.type !== 'mesh' && att.type !== 'linkedmesh') continue;
                  const reg = attachmentPath(doc, en.key, att);
                  if (reg) {
                    effectiveRegionOwners.set(reg, {
                      ...entry,
                      ...(entry.owner === 'companion' ? { companionAssetId: assetId } : {}),
                    });
                  }
                }
              }
            }
          }
          continue;
        }
      }

      // Pure-JSON fallback when `doc` is not available: match existing companion / weaponGroup / primaryEntity by bone index, bone name, or assetId
      const trimmedKey = boneKey.trim();
      const matchedComp = next.companions.find(
        (c) => c.assetId === trimmedKey
          || String(c.subtreeRootBone) === trimmedKey
          || c.subtreeRootBoneName === trimmedKey
          || `${c.subtreeRootBone}:${c.subtreeRootBoneName}` === trimmedKey,
      );
      if (matchedComp) {
        if (entry.owner === 'companion') {
          if (entry.companionKind) matchedComp.kind = entry.companionKind;
          matchedComp.label = entry.label ?? COMPANION_LABEL_BY_KIND[matchedComp.kind](matchedComp.subtreeRootBoneName);
        } else {
          for (const r of matchedComp.regions) {
            effectiveRegionOwners.set(r, entry);
          }
        }
        continue;
      }
      const matchedWg = next.weaponGroups.find(
        (wg) => wg.groupId === trimmedKey
          || String(wg.gripBone) === trimmedKey
          || wg.gripBoneName === trimmedKey
          || `${wg.gripBone}:${wg.gripBoneName}` === trimmedKey,
      );
      if (matchedWg) {
        for (const u of matchedWg.units) {
          effectiveRegionOwners.set(u.regionName, entry);
        }
      }
    }
  }

  if (overrides.regionOwnerOverrides) {
    for (const [regionName, entry] of Object.entries(overrides.regionOwnerOverrides)) {
      if (entry && entry.owner) {
        effectiveRegionOwners.set(regionName, entry);
      }
    }
  }

  if (effectiveRegionOwners.size > 0) {
    const detachRegionFromAll = (regionName: string) => {
      next.primaryEntity.regions = next.primaryEntity.regions.filter((r) => r !== regionName);
      next.effectRegions = next.effectRegions.filter((r) => r !== regionName);
      for (const comp of next.companions) {
        comp.regions = comp.regions.filter((r) => r !== regionName);
        comp.activeRegions = comp.activeRegions.filter((r) => r !== regionName);
        comp.unmountedRegions = comp.unmountedRegions.filter((r) => r !== regionName);
        comp.completionCandidateRegions = comp.completionCandidateRegions.filter((r) => r !== regionName);
        for (const inst of comp.instances) {
          inst.regions = inst.regions.filter((r) => r !== regionName);
        }
      }
      for (const wg of next.weaponGroups) {
        wg.units = wg.units.filter((u) => u.regionName !== regionName);
      }
    };

    for (const [regionName, entry] of effectiveRegionOwners) {
      const visEntry = next.visibility.byRegion[regionName];
      if (visEntry?.tier === 'static_unreferenced') continue;
      const isUnmounted = visEntry?.tier === 'static_unmounted';
      detachRegionFromAll(regionName);

      if (entry.owner === 'primary') {
        if (!isUnmounted && !next.primaryEntity.regions.includes(regionName)) {
          next.primaryEntity.regions.push(regionName);
        }
      } else if (entry.owner === 'effect') {
        if (!next.effectRegions.includes(regionName)) {
          next.effectRegions.push(regionName);
        }
      } else if (entry.owner === 'companion') {
        const wantedKind: CompanionKind = entry.companionKind ?? 'floating_construct';
        let targetComp = (entry.companionAssetId
          ? next.companions.find((c) => c.assetId === entry.companionAssetId)
          : undefined)
          ?? (entry.companionKind
            ? next.companions.find((c) => c.kind === entry.companionKind)
            : undefined)
          ?? (!entry.companionAssetId ? next.companions[0] : undefined);

        if (!targetComp) {
          const boneMeta = entry.companionAssetId ? matchedCompanionOverridesByBone.get(entry.companionAssetId) : undefined;
          const rootBone = boneMeta?.boneIdx ?? 0;
          const rootBoneName = boneMeta?.boneName ?? 'override';
          const assetId = entry.companionAssetId ?? `companion_${wantedKind}_${rootBone || 'override'}`;
          const subtreeSlots: number[] = [];
          if (doc && rootBone > 0) {
            for (let s = 0; s < doc.slots.length; s += 1) {
              if (isDescendantOf(doc, doc.slots[s]?.bone ?? -1, rootBone)) subtreeSlots.push(s);
            }
          }
          targetComp = {
            assetId,
            label: entry.label ?? COMPANION_LABEL_BY_KIND[wantedKind](rootBoneName),
            kind: wantedKind,
            subtreeRootBone: rootBone,
            subtreeRootBoneName: rootBoneName,
            regions: [],
            activeRegions: [],
            unmountedRegions: [],
            completionCandidateRegions: [],
            slotIndices: subtreeSlots,
            instances: [{
              instanceId: `${assetId}_inst_1`,
              rootBone,
              rootBoneName,
              boneIndices: doc && rootBone > 0 ? collectSubtreeBones(doc, rootBone) : [rootBone],
              slotIndices: [...subtreeSlots],
              regions: [],
              isPrimaryRepresentative: true,
            }],
            activation: structuredClone(next.primaryEntity.activation),
            defaultPolicy: 'redesign',
          };
          next.companions.push(targetComp);
        } else {
          if (entry.companionKind) targetComp.kind = entry.companionKind;
          if (entry.label) targetComp.label = entry.label;
        }

        if (!targetComp.regions.includes(regionName)) targetComp.regions.push(regionName);
        if (isUnmounted) {
          if (!targetComp.unmountedRegions.includes(regionName)) targetComp.unmountedRegions.push(regionName);
        } else {
          if (!targetComp.activeRegions.includes(regionName)) targetComp.activeRegions.push(regionName);
          if (
            targetComp.kind === 'phantom_avatar'
            && visEntry?.tier !== 'sampled_transparent'
            && !targetComp.completionCandidateRegions.includes(regionName)
          ) {
            targetComp.completionCandidateRegions.push(regionName);
          }
        }
        for (const inst of targetComp.instances) {
          if (!inst.regions.includes(regionName)) inst.regions.push(regionName);
        }
      } else if (entry.owner === 'weapon') {
        if (isUnmounted) continue;
        const part = template?.runtimeSets[0]?.parts.find((p) => p.regionName === regionName);
        const origSize = part
          ? { width: part.region.originalWidth, height: part.region.originalHeight }
          : { width: 64, height: 64 };
        const audited = doc
          ? auditSingleWeaponRegionGates(doc, regionName, origSize)
          : {
              uses: [] as WeaponUse[],
              metrics: {
                passesAllGates: false,
                failureReason: 'not-rigid-grip' as const,
                minDominantBoneShare: 1,
                minFullControlBoneShare: 0,
                maxSetupFitErrorPx: 0,
                deformKeyframeCount: 0,
                nonZeroDeformKeyframeCount: 0,
                maxDeformOffset: 0,
                maxWorldResidual: 0,
                worstAnimation: null,
              },
            };
        const slotIndices = [...new Set(audited.uses.map((u) => u.slot))].sort((a, b) => a - b);
        const primaryBone = doc && slotIndices.length > 0 ? (doc.slots[slotIndices[0]]?.bone ?? 0) : 0;
        const primaryBoneName = doc ? (doc.bones[primaryBone]?.name ?? `bone_${primaryBone}`) : 'override';
        const strategy: WeaponUnitStrategy = audited.metrics.passesAllGates ? 'rigid_free_reshape' : 'mesh_preserving_repaint';
        const newUnit: TemplateWeaponUnit & { strategy: WeaponUnitStrategy } = {
          unitId: `weapon_unit_${regionName}`,
          regionName,
          label: sanitizeSlotLabel(entry.label ?? 'WEAPON') || 'WEAPON',
          originalSize: origSize,
          primaryBone,
          primaryBoneName,
          slotIndices,
          activeSlotIndices: slotIndices,
          uses: audited.uses,
          isRepeatingChainLink: false,
          isPivotRivet: false,
          visibilityTier: visEntry?.tier ?? 'visible_resident',
          gateMetrics: audited.metrics,
          strategy,
        };
        next.weaponGroups.push({
          groupId: `weapon_group_override_${regionName}`,
          label: entry.label ?? `覆写武器组（${regionName}）`,
          relation: 'single',
          enforceSharedGeometry: !audited.metrics.passesAllGates,
          constraints: {
            hasStateSwap: false,
            hasSharedTexture: audited.uses.length > 1,
            hasPivotCoupling: false,
            hasSlotTransfer: false,
            hasRigidAssembly: strategy === 'rigid_free_reshape',
          },
          gripBone: primaryBone,
          gripBoneName: primaryBoneName,
          slotIndices,
          activation: structuredClone(next.primaryEntity.activation),
          units: [newUnit],
        });
      }
    }

    next.primaryEntity.regions.sort();
    next.effectRegions.sort();
    next.companions = next.companions.filter((c) => c.regions.length > 0);
    for (const comp of next.companions) {
      comp.regions.sort();
      comp.activeRegions.sort();
      comp.unmountedRegions.sort();
      comp.completionCandidateRegions = comp.kind === 'phantom_avatar'
        ? comp.activeRegions.filter((r) => next.visibility.byRegion[r]?.tier !== 'sampled_transparent').sort()
        : [];
      for (const inst of comp.instances) inst.regions.sort();
    }
    next.weaponGroups = next.weaponGroups.filter((wg) => wg.units.length > 0);
    for (const wg of next.weaponGroups) {
      wg.slotIndices = [...new Set(wg.units.flatMap((u) => u.slotIndices))].sort((a, b) => a - b);
      wg.constraints.hasRigidAssembly = wg.units.some((u) => u.strategy === 'rigid_free_reshape');
    }
    // Keep `sharedLrPairs` scoped to active `primaryEntity.regions`
    const primarySetAfter = new Set(next.primaryEntity.regions);
    next.sharedLrPairs = next.sharedLrPairs.filter((p) => primarySetAfter.has(p.regionName));
  }

  if (overrides.primaryPosture) {
    next.primaryEntity.posture = overrides.primaryPosture;
  }
  if (overrides.primaryReferenceSample) {
    next.primaryEntity.activation.referenceFrame.sampleTime = resolveOverrideSampleTime(
      overrides.primaryReferenceSample,
      next.primaryEntity.activation.referenceFrame.sampleTime,
      doc,
      template,
    );
  }

  if (overrides.forcedSkipRegions?.length) {
    const skip = new Set(overrides.forcedSkipRegions);
    next.primaryEntity.regions = next.primaryEntity.regions.filter((r) => !skip.has(r));
    for (const comp of next.companions) {
      comp.activeRegions = comp.activeRegions.filter((r) => !skip.has(r));
      comp.completionCandidateRegions = comp.completionCandidateRegions.filter((r) => !skip.has(r));
    }
  }

  if (overrides.companionOverrides) {
    for (const comp of next.companions) {
      const ov = overrides.companionOverrides[comp.assetId];
      if (!ov) continue;
      if (ov.kind) {
        comp.kind = ov.kind;
        comp.completionCandidateRegions = comp.kind === 'phantom_avatar'
          ? comp.activeRegions.filter((r) => next.visibility.byRegion[r]?.tier !== 'sampled_transparent').sort()
          : [];
      }
      if (ov.defaultPolicy) comp.defaultPolicy = ov.defaultPolicy;
      if (ov.referenceSample) {
        comp.activation.referenceFrame.sampleTime = resolveOverrideSampleTime(
          ov.referenceSample,
          comp.activation.referenceFrame.sampleTime,
          doc,
          template,
        );
      }
    }
  }

  if (overrides.weaponGroupOverrides) {
    for (const group of next.weaponGroups) {
      const ov = overrides.weaponGroupOverrides[group.groupId];
      if (!ov) continue;
      if (ov.relation) group.relation = ov.relation;
      if (ov.enforceSharedGeometry !== undefined) group.enforceSharedGeometry = ov.enforceSharedGeometry;
      if (ov.unitStrategies) {
        for (const unit of group.units) {
          const st = ov.unitStrategies[unit.regionName] ?? ov.unitStrategies[unit.unitId];
          if (st) unit.strategy = st;
        }
      }
      if (group.enforceSharedGeometry && group.units.some((u) => !u.isRepeatingChainLink && !u.gateMetrics.passesAllGates)) {
        for (const unit of group.units) {
          if (unit.strategy === 'rigid_free_reshape') unit.strategy = 'mesh_preserving_repaint';
        }
      }
      group.constraints.hasRigidAssembly = group.units.some((u) => u.strategy === 'rigid_free_reshape');
    }
  }

  if (overrides.sharedLrSplits) {
    for (const pair of next.sharedLrPairs) {
      if (pair.regionName in overrides.sharedLrSplits) {
        pair.splitByDefault = Boolean(overrides.sharedLrSplits[pair.regionName]);
      }
    }
  }

  return next;
}

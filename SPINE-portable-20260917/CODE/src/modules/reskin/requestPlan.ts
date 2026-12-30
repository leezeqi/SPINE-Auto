// How many image requests a reskin sends, shared across single composer, batch composer, post-layout breakdown, and auto-advance budget cap.
import type { StaticTemplate } from '../template-index/staticTemplateContracts';
import { isFreeShapeCandidate } from './core/bodyParts.ts';
import { classifyParts, presetOf } from './core/classify.ts';
import {
  compilePreExecutionPlan,
  freezePostPoseExecutionPlan,
  summarizeExecutionPlan,
  type FreezePostPoseOptions,
  type FrozenExecutionPlan,
  type PreExecutionPlan,
  type ReskinExecutionPlan,
} from './core/executionPlan.ts';
import { freePlacement, freeSheetMaxCount } from './core/freePart.ts';
import type {
  PartPlacement,
  ReskinCompanionPolicy,
  ReskinPartMode,
  ReskinRequest,
  ReskinRunRecord,
  ReskinSharedLrPolicy,
  ReskinWeaponPolicy,
  UserReskinConfig,
} from './core/contracts.ts';
import { latestSheetGroup } from './core/revisions.ts';
import { sheetSizes } from './core/pipeline.ts';
import { FREE_MAX_SLOTS_PER_SHEET, FREE_MIN_SCALE, FREE_MIN_SHORT_SIDE, planSheets } from './core/sheet.ts';
import { buildSlotLabels, LABEL_BAND_PX } from './core/slotLabels.ts';
import {
  applyTemplateDnaOverrides,
  buildTemplateDna,
  defaultUserReskinConfig,
  type TemplateDnaUserOverrides,
  type TemplateDnaV23,
} from './core/templateDna.ts';
import { readSkel, type SkelDoc } from './skel/codec.ts';

export {
  compilePreExecutionPlan,
  freezePostPoseExecutionPlan,
  summarizeExecutionPlan,
  type FreezePostPoseOptions,
  type FrozenExecutionPlan,
  type PreExecutionPlan,
  type ReskinExecutionPlan,
};

/** The weapon part that gets its own new-shape request on this template, or null. */
export function reshapedWeaponOf(template: StaticTemplate): string | null {
  const weapon = presetOf(template)?.weapon;
  return weapon?.ok ? weapon.target.regionName : null;
}

/** True when `template` can accept a custom weapon reference image in `partMode` (including multi-part weapon groups in cross-structure `free` mode or v2.3 DNA rigid groups). */
export function canReshapeWeaponInMode(
  template: StaticTemplate,
  partMode: 'template' | 'free' = 'template',
  dna?: TemplateDnaV23 | null,
): boolean {
  if (reshapedWeaponOf(template)) return true;
  const effectiveDna = dna ?? resolveTemplateDnaForPlan(template);
  if (effectiveDna && effectiveDna.weaponGroups.length > 0) {
    const hasAnyRigidUnit = effectiveDna.weaponGroups.some((g) =>
      g.units.some((u) => u.strategy === 'rigid_free_reshape'),
    );
    if (partMode === 'free' && hasAnyRigidUnit) return true;
    // In legacy `'template'` mode, non-rigid coupled multi-part templates (e.g. `216火攻兵1` bow+string,
    // `6013孙尚香` bow+string, `205张让` fly-whisk) include a `mesh_preserving_repaint` group and must keep
    // returning `false` so `weaponReferenceDroppedOnMultiPartTemplate` stays 100% compatible, while rigid
    // multi-weapon templates (`228庞德` blade+shield, `206樊稠` iron ball+chain, `6017典韦`, `200刀兵`) return `true`.
    const allGroupsHaveRigidUnit = effectiveDna.weaponGroups.every((g) =>
      g.units.some((u) => u.strategy === 'rigid_free_reshape'),
    );
    if (allGroupsHaveRigidUnit) return true;
  }
  if (partMode === 'free') {
    if ((template.custom?.rigProfile?.anchors.weaponGroups?.length ?? 0) > 0) return true;
    return classifyParts(template).some((part) => part.lane === 'weapon');
  }
  return false;
}

/**
 * Weapon regions omitted from first-generation parts sheets:
 * - Without a weapon reference image: all weapon regions are skipped so the template's original weapon is kept untouched
 *   (unless the template has no character parts at all).
 * - With a weapon reference image in free-shape mode: the reshapable weapon is omitted from sheets because it gets its
 *   own dedicated weapon request (preserving higher sheet resolution).
 * - With a weapon reference image in template mode: kept on sheets as a fallback alongside the dedicated weapon request.
 */
export function firstGenerationSkippedWeapons(
  template: StaticTemplate,
  partMode: 'template' | 'free' = 'template',
  hasWeaponReference = false,
): Set<string> {
  if (!hasWeaponReference) {
    const parts = classifyParts(template);
    if (!parts.some((part) => part.lane === 'character')) return new Set();
    return new Set(parts.filter((part) => part.lane === 'weapon').map((part) => part.regionName));
  }
  if (partMode === 'free') {
    const weapon = reshapedWeaponOf(template);
    return weapon ? new Set([weapon]) : new Set();
  }
  return new Set();
}

/** Padded boxes for free-shape character candidates on a template (excluding weapons/effects/mounts and linked meshes when `canModify` is supplied). */
export function freePartsPreviewMap(template: StaticTemplate, canModify?: (regionName: string) => boolean): Map<string, PartPlacement> {
  const map = new Map<string, PartPlacement>();
  for (const part of classifyParts(template)) {
    if (part.lane !== 'character') continue;
    if (!isFreeShapeCandidate(template, part.regionName)) continue;
    if (canModify && !canModify(part.regionName)) continue;
    map.set(part.regionName, freePlacement({ width: part.region.originalWidth, height: part.region.originalHeight }));
  }
  return map;
}

export function estimateFirstGenerationSheets(
  template: StaticTemplate,
  partMode: 'template' | 'free' = 'template',
  skipRegions?: ReadonlySet<string>,
) {
  if (partMode !== 'free') return planSheets(sheetSizes(template, undefined, skipRegions), '#000000');
  const labels = buildSlotLabels(template, classifyParts(template));
  const sizes = sheetSizes(template, freePartsPreviewMap(template), skipRegions);
  return planSheets(sizes, '#000000', freeSheetMaxCount(sizes.length, FREE_MAX_SLOTS_PER_SHEET), {
    labels,
    labelBand: LABEL_BAND_PX,
    minShortSide: FREE_MIN_SHORT_SIDE,
    minScale: FREE_MIN_SCALE,
    maxSlotsPerSheet: FREE_MAX_SLOTS_PER_SHEET,
  });
}

export function firstGenerationRequests(
  template: StaticTemplate,
  sheetCount: number,
  hasWeaponReference = false,
): { sheets: number; weapon: 0 | 1; total: number } {
  const weapon = hasWeaponReference && reshapedWeaponOf(template) ? 1 : 0;
  return { sheets: sheetCount, weapon, total: sheetCount + weapon };
}

/** 「3 次生图请求（部件版 2 次 + 武器 1 次）」, or just 「2 次生图请求」 without a weapon request. */
export function requestCountText(sheets: number, weapon: number): string {
  return weapon ? `${sheets + weapon} 次生图请求（部件版 ${sheets} 次 + 武器 ${weapon} 次）` : `${sheets} 次生图请求`;
}

const APPENDAGE_CUE_PATTERN = /长发|披肩发|及腰|长马尾|双马尾|披风|斗篷|翅膀|羽翼|飘带|绶带|披帛|丝带|腰带垂带|腰飘带|long\s*hair|ponytail|cape|cloak|wing|ribbon|sash|streamer/iu;
const SHORT_HAIR_ONLY_PATTERN = /短发|齐耳|丸子头|盘发|short\s*hair|bob\s*hair|updo/iu;
const NON_HAIR_APPENDAGE_PATTERN = /披风|斗篷|翅膀|羽翼|飘带|绶带|披帛|丝带|腰带垂带|腰飘带|cape|cloak|wing|ribbon|sash|streamer/iu;
const LARGE_COSTUME_CUE_PATTERN = /广袖|宽袖|大袖|水袖|长裙|连衣裙|大摆裙|百褶裙|wide\s*sleeve|gown|dress|long\s*skirt/iu;

/** Detects whether prompt text or uploaded weapon explicitly implies a Step 3A continuous appendage/weapon sheet. */
export function promptImpliesAppendageSheet(userPrompt: string, hasWeaponReference = false): boolean {
  if (hasWeaponReference) return true;
  const text = (userPrompt ?? '').trim();
  if (!text) return false;
  if (NON_HAIR_APPENDAGE_PATTERN.test(text)) return true;
  if (SHORT_HAIR_ONLY_PATTERN.test(text) && !/长发|披肩发|及腰|长马尾|双马尾|long\s*hair|ponytail/iu.test(text)) {
    return false;
  }
  return APPENDAGE_CUE_PATTERN.test(text);
}

export type ReskinBudgetEstimateInput = {
  template: StaticTemplate;
  partMode: ReskinPartMode;
  withDesign: boolean;
  hasOwnDesign?: boolean;
  hasOwnPose?: boolean;
  hasWeaponReference?: boolean;
  userPrompt?: string;
  vlmEnabled?: boolean;
  /** Optional v2.3 Template DNA or raw `.skel.bytes` for unified Stage A `compilePreExecutionPlan` budgeting. */
  dna?: TemplateDnaV23 | null;
  skeletonBytes?: Uint8Array | null;
  dnaOverrides?: TemplateDnaUserOverrides | null;
  weaponPolicy?: ReskinWeaponPolicy;
  companionPolicies?: Readonly<Record<string, ReskinCompanionPolicy>>;
  sharedLRPolicy?: ReskinSharedLrPolicy;
  harmonizeEffects?: boolean;
  autoBudgetCap?: number | null;
  backgroundHex?: string;
  phantomCandidateRegionsOverride?: readonly string[];
};

export type ReskinBudgetEstimate = {
  /** Dual-domain pipeline v2 is active when `partMode === 'free'` and a Pose Master will exist (`withDesign || hasOwnPose`). */
  dualDomain: boolean;
  designRequests: 0 | 1;
  /** Total pose-stage requests (`protagonistPoseRequests + companionPoseRequests`, e.g. `2` on `502`, `3` on `211祝融`). */
  poseRequests: number;
  protagonistPoseRequests: 0 | 1;
  minWaveRequests: number;
  likelyWaveRequests: number;
  maxWaveRequests: number;
  minTotal: number;
  likelyTotal: number;
  maxTotal: number;
  /** Separate non-image multimodal VLM audit call count (0 when `vlmEnabled !== true` or not dual-domain). */
  vlmRequests: 0 | 1;
  vlmImageCount: 0 | 1 | 2;
  /** True when layout after Pose Master / Phantom Pose may add extra completion sheet(s) beyond `minTotal`. */
  dynamicAfterPose: boolean;
  detailLossWarning: boolean;
  /** Unified v2.3 Stage A breakdown fields. */
  baseRequests: number;
  optionalCompletionRange: [0, number];
  companionPoseRequests: number;
  companionSheetRequests: number;
  weaponRequests: number;
  virtualLrSplitCount: number;
  exceedsAutoBudgetCapAtMin: boolean;
  exceedsAutoBudgetCapAtMax: boolean;
  prePlan?: PreExecutionPlan;
};

/** Resolves `TemplateDnaV23` synchronously from explicit `dna`, persisted `template.custom.templateDna`, precompiled `presetOf(template)?.templateDna`, or decoded `SkelDoc` / `skeletonBytes`. */
export function resolveTemplateDnaForPlan(
  template: StaticTemplate,
  options?: {
    dna?: TemplateDnaV23 | null;
    doc?: SkelDoc | null;
    skeletonBytes?: Uint8Array | null;
    overrides?: TemplateDnaUserOverrides | null;
  },
): TemplateDnaV23 | null {
  const customInfo = template.custom as (StaticTemplate['custom'] & {
    templateDna?: TemplateDnaV23 | null;
    templateDnaOverrides?: TemplateDnaUserOverrides | null;
  }) | undefined;
  const effectiveOverrides = options?.overrides ?? customInfo?.templateDnaOverrides ?? null;
  const doc = options?.doc ?? (options?.skeletonBytes ? readSkel(options.skeletonBytes) : null);
  const applyOverridesIfNeeded = (base: TemplateDnaV23): TemplateDnaV23 => {
    if (options?.overrides) return applyTemplateDnaOverrides(base, options.overrides, doc ?? undefined);
    if (effectiveOverrides && !base.overrides) return applyTemplateDnaOverrides(base, effectiveOverrides, doc ?? undefined);
    return base;
  };
  if (options?.dna) {
    return applyOverridesIfNeeded(options.dna);
  }
  const hasFreshSchema = (candidate: TemplateDnaV23 | null | undefined): candidate is TemplateDnaV23 =>
    Boolean(
      candidate
      && Array.isArray((candidate as { contactConstraints?: unknown }).contactConstraints)
      && typeof candidate.primaryEntity?.activation?.referenceFrame?.sampleTime?.cacheKeyToken === 'string',
    );
  if (customInfo?.templateDna && (hasFreshSchema(customInfo.templateDna) || !doc)) {
    return applyOverridesIfNeeded(customInfo.templateDna);
  }
  const presetDna = (presetOf(template) as { templateDna?: TemplateDnaV23 | null } | null)?.templateDna;
  if (presetDna && (hasFreshSchema(presetDna) || !doc)) {
    return applyOverridesIfNeeded(presetDna);
  }
  if (!doc) return null;
  return buildTemplateDna(template, doc, {
    rigProfile: template.custom?.rigProfile,
    idleAnimation: template.custom?.idleAnimation,
    idleReferenceTime: template.custom?.idleReferenceTime,
    overrides: effectiveOverrides,
  });
}

/** Normalizes `ReskinBudgetEstimateInput` into a full `UserReskinConfig`. */
export function resolveUserReskinConfigForInput(
  input: Pick<
    ReskinBudgetEstimateInput,
    | 'template'
    | 'partMode'
    | 'withDesign'
    | 'hasWeaponReference'
    | 'weaponPolicy'
    | 'companionPolicies'
    | 'sharedLRPolicy'
    | 'harmonizeEffects'
    | 'autoBudgetCap'
  >,
  dna?: TemplateDnaV23 | null,
): UserReskinConfig {
  const effectiveDna = dna ?? resolveTemplateDnaForPlan(input.template);
  const canWeapon = canReshapeWeaponInMode(input.template, input.partMode, effectiveDna);
  const hasTemplateWeapon = Boolean(
    (effectiveDna && effectiveDna.weaponGroups.length > 0)
    || canWeapon
    || classifyParts(input.template).some((part) => part.lane === 'weapon'),
  );
  const disallowWeaponRef = input.weaponPolicy === 'keep_original' || input.weaponPolicy === 'hide';
  const hasWeaponRef = Boolean(
    input.hasWeaponReference
    && !disallowWeaponRef
    && (canWeapon || ((input.weaponPolicy === 'custom_ref' || Boolean(input.template.custom)) && hasTemplateWeapon)),
  );
  const resolvedWeaponPolicy: ReskinWeaponPolicy | undefined = input.weaponPolicy
    ? (input.weaponPolicy === 'custom_ref' && !hasWeaponRef ? 'keep_original' : input.weaponPolicy)
    : undefined;
  const defaultSharedLr: ReskinSharedLrPolicy =
    effectiveDna?.sharedLrPairs.some((p) => p.splitByDefault) ? 'auto_dna' : 'force_symmetric_reuse';
  return defaultUserReskinConfig(effectiveDna, {
    partMode: input.partMode,
    withDesign: input.withDesign,
    hasWeaponReference: hasWeaponRef,
    ...(resolvedWeaponPolicy ? { weaponPolicy: resolvedWeaponPolicy } : {}),
    ...(input.companionPolicies ? { companionPolicies: { ...input.companionPolicies } } : {}),
    sharedLRPolicy: input.sharedLRPolicy ?? defaultSharedLr,
    ...(input.harmonizeEffects !== undefined ? { harmonizeEffects: input.harmonizeEffects } : {}),
    ...(input.autoBudgetCap !== undefined ? { autoBudgetCap: input.autoBudgetCap } : {}),
  });
}

/** Directly compiles a Stage A `PreExecutionPlan` from template + DNA / `.skel.bytes` + config. */
export function compileReskinPrePlan(
  input: ReskinBudgetEstimateInput & { doc?: SkelDoc | null },
): PreExecutionPlan | null {
  const dna = resolveTemplateDnaForPlan(input.template, {
    dna: input.dna,
    doc: input.doc,
    skeletonBytes: input.skeletonBytes,
    overrides: input.dnaOverrides,
  });
  if (!dna) return null;
  const config = resolveUserReskinConfigForInput(input, dna);
  return compilePreExecutionPlan({
    template: input.template,
    dna,
    config: {
      ...config,
      hasOwnDesign: Boolean(input.hasOwnDesign),
      hasOwnPose: Boolean(input.hasOwnPose),
    },
    ...(input.backgroundHex ? { backgroundHex: input.backgroundHex } : {}),
    ...(input.phantomCandidateRegionsOverride
      ? { phantomCandidateRegionsOverride: input.phantomCandidateRegionsOverride }
      : {}),
  });
}

/** Stage B post-pose plan freezer shared between budget preview and runner layout. */
export function freezeReskinPostPosePlan(
  prePlan: PreExecutionPlan,
  actualCompletionRegions: readonly string[],
  consumedSoFar: number,
  options?: FreezePostPoseOptions,
): FrozenExecutionPlan {
  return freezePostPoseExecutionPlan(prePlan, actualCompletionRegions, consumedSoFar, options);
}

/**
 * Unified pre-submission request budget estimator shared by Single Composer, Batch Composer, and Stage A `ReskinExecutionPlan`.
 * When `dna`, `skeletonBytes`, or persisted `template.custom.templateDna` is available, delegates directly to Stage A
 * `compilePreExecutionPlan` (real `planSheets()` capacity packing on protagonist, companions, virtual L/R splits, and optional phantom completion).
 * Preserves 100% backward-compatible deterministic 1:1 calculation when only static catalog metadata is loaded.
 */
export function estimateReskinRequestBudget(input: ReskinBudgetEstimateInput): ReskinBudgetEstimate {
  const hasOwnDesign = Boolean(input.hasOwnDesign);
  const hasOwnPose = Boolean(input.hasOwnPose);
  const normalizedCap = typeof input.autoBudgetCap === 'number' && Number.isFinite(input.autoBudgetCap) && input.autoBudgetCap > 0
    ? Math.floor(input.autoBudgetCap)
    : null;

  const prePlan = compileReskinPrePlan(input);
  if (prePlan) {
    const effectiveCompanionPoseRequests = hasOwnPose ? 0 : prePlan.companionPoseRequests;
    const companionPoseDelta = effectiveCompanionPoseRequests - prePlan.companionPoseRequests;
    const actualWeaponRequests = reshapedWeaponOf(input.template) && prePlan.weaponRequests > 0
      ? 1
      : prePlan.weaponTracks.reduce(
          (sum, track) => sum + (track.dedicatedWeaponRequests > 0 ? Math.max(1, track.dedicatedRigidUnits.length) : 0),
          0,
        );
    const weaponDelta = actualWeaponRequests - prePlan.weaponRequests;
    const totalDelta = companionPoseDelta + weaponDelta;

    const totalPoseRequests = prePlan.protagonistPoseRequests + effectiveCompanionPoseRequests;
    const baseRequests = Math.max(0, prePlan.baseRequests + totalDelta);
    const minTotal = Math.max(0, prePlan.minTotal + totalDelta);
    const likelyTotal = Math.max(0, prePlan.likelyTotal + totalDelta);
    const maxTotal = Math.max(0, prePlan.maxTotal + totalDelta);
    const early = prePlan.designRequests + totalPoseRequests;
    const minWaveRequests = Math.max(0, baseRequests - early);
    const likelyWaveRequests = Math.max(0, likelyTotal - early);
    const maxWaveRequests = Math.max(0, maxTotal - early);

    return {
      dualDomain: false,
      designRequests: prePlan.designRequests,
      poseRequests: totalPoseRequests,
      protagonistPoseRequests: prePlan.protagonistPoseRequests,
      minWaveRequests,
      likelyWaveRequests,
      maxWaveRequests,
      minTotal,
      likelyTotal,
      maxTotal,
      vlmRequests: 0,
      vlmImageCount: 0,
      dynamicAfterPose: prePlan.maxOptionalCompletionSheets > 0,
      detailLossWarning: prePlan.detailLossWarning,
      baseRequests,
      optionalCompletionRange: prePlan.optionalCompletionRange,
      companionPoseRequests: effectiveCompanionPoseRequests,
      companionSheetRequests: prePlan.companionBaseSheetRequests,
      weaponRequests: actualWeaponRequests,
      virtualLrSplitCount: prePlan.virtualLrSlots.length / 2,
      exceedsAutoBudgetCapAtMin: normalizedCap !== null && minTotal > normalizedCap,
      exceedsAutoBudgetCapAtMax: normalizedCap !== null && maxTotal > normalizedCap,
      prePlan,
    };
  }

  const canWeapon = canReshapeWeaponInMode(input.template, input.partMode);
  const hasTemplateWeapon = canWeapon || classifyParts(input.template).some((part) => part.lane === 'weapon');
  const disallowWeaponRef = input.weaponPolicy === 'keep_original' || input.weaponPolicy === 'hide';
  const hasWeaponRef = Boolean(
    input.hasWeaponReference
    && !disallowWeaponRef
    && (canWeapon || ((input.weaponPolicy === 'custom_ref' || Boolean(input.template.custom)) && hasTemplateWeapon)),
  );

  const designRequests: 0 | 1 = input.withDesign && !hasOwnDesign && !hasOwnPose ? 1 : 0;
  const poseRequests: 0 | 1 = hasOwnPose ? 0 : (input.withDesign ? 1 : 0);
  const dualDomain = false;

  if (dualDomain) {
    const promptText = (input.userPrompt ?? '').trim();
    const minAppendage = hasWeaponRef ? 1 : 0;
    const likelyAppendage = promptImpliesAppendageSheet(promptText, hasWeaponRef) ? 1 : 0;
    const maxAppendage = 1;

    const charPartCount = classifyParts(input.template).filter((p) => p.lane === 'character').length;
    const minPaperDoll = 1;
    const likelyPaperDoll = charPartCount >= 26 && LARGE_COSTUME_CUE_PATTERN.test(promptText) ? 2 : 1;
    const maxPaperDoll = 2;

    const minWaveRequests = minAppendage + minPaperDoll;
    const likelyWaveRequests = likelyAppendage + likelyPaperDoll;
    const maxWaveRequests = maxAppendage + maxPaperDoll;
    const early = designRequests + poseRequests;

    const vlmRequests: 0 | 1 = input.vlmEnabled ? 1 : 0;
    const hasDesignForVlm = hasOwnDesign || designRequests === 1;
    const vlmImageCount: 0 | 1 | 2 = vlmRequests ? (hasDesignForVlm ? 2 : 1) : 0;

    return {
      dualDomain: true,
      designRequests,
      poseRequests,
      protagonistPoseRequests: poseRequests,
      minWaveRequests,
      likelyWaveRequests,
      maxWaveRequests,
      minTotal: early + minWaveRequests,
      likelyTotal: early + likelyWaveRequests,
      maxTotal: early + maxWaveRequests,
      vlmRequests,
      vlmImageCount,
      dynamicAfterPose: minWaveRequests !== maxWaveRequests,
      detailLossWarning: false,
      baseRequests: early + minWaveRequests,
      optionalCompletionRange: [0, Math.max(0, maxWaveRequests - minWaveRequests)],
      companionPoseRequests: 0,
      companionSheetRequests: 0,
      weaponRequests: hasWeaponRef ? 1 : 0,
      virtualLrSplitCount: 0,
      exceedsAutoBudgetCapAtMin: normalizedCap !== null && early + minWaveRequests > normalizedCap,
      exceedsAutoBudgetCapAtMax: normalizedCap !== null && early + maxWaveRequests > normalizedCap,
    };
  }

  const skip = firstGenerationSkippedWeapons(input.template, input.partMode, hasWeaponRef);
  const sheets = estimateFirstGenerationSheets(input.template, input.partMode, skip.size ? skip : undefined);
  const first = firstGenerationRequests(input.template, sheets.length, hasWeaponRef);
  const early = designRequests + poseRequests;
  const total = early + first.total;

  return {
    dualDomain: false,
    designRequests,
    poseRequests,
    protagonistPoseRequests: poseRequests,
    minWaveRequests: first.total,
    likelyWaveRequests: first.total,
    maxWaveRequests: first.total,
    minTotal: total,
    likelyTotal: total,
    maxTotal: total,
    vlmRequests: 0,
    vlmImageCount: 0,
    dynamicAfterPose: false,
    detailLossWarning: sheets.some((s) => s.detailLossWarning),
    baseRequests: total,
    optionalCompletionRange: [0, 0],
    companionPoseRequests: 0,
    companionSheetRequests: 0,
    weaponRequests: first.weapon,
    virtualLrSplitCount: 0,
    exceedsAutoBudgetCapAtMin: normalizedCap !== null && total > normalizedCap,
    exceedsAutoBudgetCapAtMax: normalizedCap !== null && total > normalizedCap,
  };
}

export type BatchReskinBudgetSummary = {
  taskCount: number;
  minTotal: number;
  likelyTotal: number;
  maxTotal: number;
  vlmRequests: number;
  dynamicAfterPose: boolean;
  items: ReskinBudgetEstimate[];
};

export function estimateBatchRequestBudget(inputs: readonly ReskinBudgetEstimateInput[]): BatchReskinBudgetSummary {
  const items = inputs.map((entry) => estimateReskinRequestBudget(entry));
  let minTotal = 0;
  let likelyTotal = 0;
  let maxTotal = 0;
  let vlmRequests = 0;
  let dynamicAfterPose = false;
  for (const item of items) {
    minTotal += item.minTotal;
    likelyTotal += item.likelyTotal;
    maxTotal += item.maxTotal;
    vlmRequests += item.vlmRequests;
    if (item.dynamicAfterPose) dynamicAfterPose = true;
  }
  return {
    taskCount: items.length,
    minTotal,
    likelyTotal,
    maxTotal,
    vlmRequests,
    dynamicAfterPose,
    items,
  };
}

/** Formats human-readable range or exact request count text (e.g. `预计 5 次（基础 4 次 + 法相可选补全 0–2 次，范围 4–6 次）` or `3 次`). */
export function formatBudgetCountText(
  budget: Pick<ReskinBudgetEstimate, 'minTotal' | 'likelyTotal' | 'maxTotal' | 'dynamicAfterPose'> & {
    baseRequests?: number;
    optionalCompletionRange?: [0, number];
  },
): string {
  if (!budget.dynamicAfterPose || budget.minTotal === budget.maxTotal) {
    return `${budget.likelyTotal} 次`;
  }
  const optMax = budget.optionalCompletionRange?.[1] ?? 0;
  if (optMax > 0 && budget.baseRequests !== undefined) {
    return `预计 ${budget.likelyTotal} 次（基础 ${budget.baseRequests} 次 + 可选补全 0–${optMax} 次，总范围 ${budget.minTotal}–${budget.maxTotal} 次）`;
  }
  return `预计 ${budget.likelyTotal} 次（视长发/飘带/大裙摆排版范围 ${budget.minTotal}–${budget.maxTotal} 次）`;
}

export type PostLayoutRequestBreakdown = {
  paidDesignCount: number;
  paidPoseCount: number;
  paidCompanionPoseCount: number;
  paidOtherCount: number;
  paidSoFar: number;
  pendingAppendageSheets: number;
  pendingPaperDollSheets: number;
  pendingStandardSheets: number;
  /** Pending companion/phantom sheet requests (`trackRole === 'companion-sheet' | 'phantom-completion'`). */
  pendingCompanionSheets: number;
  /** Subset of `pendingCompanionSheets` specifically for `trackRole === 'phantom-completion'`. */
  pendingPhantomCompletionSheets: number;
  pendingWeaponRequests: number;
  pendingWaveTotal: number;
  projectedTotal: number;
  exceedsCap: boolean;
  cap: number | null;
  summaryText: string;
};

const isPaidModelRequest = (req: ReskinRequest): boolean => (
  !req.uploaded && (req.status === 'received' || req.status === 'sent' || (req.status === 'unknown' && Boolean(req.operationId)))
);

/**
 * Computes the exact post-layout request breakdown of a run at `checkpoint === 'sheets'` (or any step),
 * used both to display exact itemized details on Step ① and to enforce `autoBudgetCap` before auto-advancing!
 */
export function summarizeRunRequestBreakdown(record: Pick<ReskinRunRecord, 'requests' | 'autoBudgetCap'>): PostLayoutRequestBreakdown {
  let paidDesignCount = 0;
  let paidPoseCount = 0;
  let paidCompanionPoseCount = 0;
  let paidOtherCount = 0;

  const activeWave = latestSheetGroup(record.requests);
  let pendingAppendageSheets = 0;
  let pendingPaperDollSheets = 0;
  let pendingStandardSheets = 0;
  let pendingCompanionSheets = 0;
  let pendingPhantomCompletionSheets = 0;
  let pendingWeaponRequests = 0;

  for (const req of record.requests) {
    if (isPaidModelRequest(req)) {
      if (req.kind === 'design') paidDesignCount += 1;
      else if (req.kind === 'pose') {
        paidPoseCount += 1;
        if (req.trackRole === 'companion-pose') paidCompanionPoseCount += 1;
      } else paidOtherCount += 1;
      continue;
    }
    if (req.group === activeWave && req.status === 'pending' && !req.uploaded) {
      if (req.kind === 'sheet') {
        if (req.dualDomainKind === 'appendages') pendingAppendageSheets += 1;
        else if (req.dualDomainKind === 'paperdoll') pendingPaperDollSheets += 1;
        else if (req.trackRole === 'companion-sheet' || req.trackRole === 'phantom-completion') {
          pendingCompanionSheets += 1;
          if (req.trackRole === 'phantom-completion') pendingPhantomCompletionSheets += 1;
        } else pendingStandardSheets += 1;
      } else if (req.kind === 'weapon') {
        pendingWeaponRequests += 1;
      }
    }
  }

  const paidProtagonistPoseCount = Math.max(0, paidPoseCount - paidCompanionPoseCount);
  const pendingNonPhantomCompanionSheets = Math.max(0, pendingCompanionSheets - pendingPhantomCompletionSheets);
  const paidSoFar = paidDesignCount + paidPoseCount + paidOtherCount;
  const pendingWaveTotal = pendingAppendageSheets
    + pendingPaperDollSheets
    + pendingStandardSheets
    + pendingCompanionSheets
    + pendingWeaponRequests;
  const projectedTotal = paidSoFar + pendingWaveTotal;
  const cap = typeof record.autoBudgetCap === 'number' && Number.isFinite(record.autoBudgetCap) && record.autoBudgetCap > 0
    ? Math.floor(record.autoBudgetCap)
    : null;
  const exceedsCap = cap !== null && projectedTotal > cap;

  const paidParts: string[] = [];
  if (paidDesignCount) paidParts.push(`三视图 ${paidDesignCount} 次`);
  if (paidPoseCount) {
    if (paidCompanionPoseCount > 0 && paidProtagonistPoseCount > 0) {
      paidParts.push(`同姿势图 ${paidPoseCount} 次（本体 ${paidProtagonistPoseCount} + 副主体 ${paidCompanionPoseCount}）`);
    } else if (paidCompanionPoseCount > 0) {
      paidParts.push(`副主体同姿势图 ${paidCompanionPoseCount} 次`);
    } else {
      paidParts.push(`同姿势图 ${paidPoseCount} 次`);
    }
  }
  if (paidOtherCount) paidParts.push(`已生成部件 ${paidOtherCount} 次`);

  const pendingParts: string[] = [];
  if (pendingAppendageSheets) pendingParts.push(`连续柔体/武器版 ${pendingAppendageSheets} 次`);
  if (pendingPaperDollSheets) pendingParts.push(`解剖纸娃娃版 ${pendingPaperDollSheets} 次`);
  if (pendingStandardSheets) {
    pendingParts.push(pendingCompanionSheets > 0 ? `本体部件版 ${pendingStandardSheets} 次` : `部件版 ${pendingStandardSheets} 次`);
  }
  if (pendingNonPhantomCompanionSheets) pendingParts.push(`副主体部件版 ${pendingNonPhantomCompanionSheets} 次`);
  if (pendingPhantomCompletionSheets) pendingParts.push(`法相补全版 ${pendingPhantomCompletionSheets} 次`);
  if (pendingWeaponRequests) pendingParts.push(`武器换形 ${pendingWeaponRequests} 次`);

  const clauses: string[] = [];
  if (paidParts.length) clauses.push(`已完成 ${paidSoFar} 次（${paidParts.join(' + ')}）`);
  if (pendingParts.length) clauses.push(`本轮待发 ${pendingWaveTotal} 次（${pendingParts.join(' + ')}）`);
  clauses.push(`累计共 ${projectedTotal} 次生图请求`);
  if (cap !== null) clauses.push(`设定上限 ${cap} 次${exceedsCap ? '（已超上限）' : ''}`);

  return {
    paidDesignCount,
    paidPoseCount,
    paidCompanionPoseCount,
    paidOtherCount,
    paidSoFar,
    pendingAppendageSheets,
    pendingPaperDollSheets,
    pendingStandardSheets,
    pendingCompanionSheets,
    pendingPhantomCompletionSheets,
    pendingWeaponRequests,
    pendingWaveTotal,
    projectedTotal,
    exceedsCap,
    cap,
    summaryText: clauses.join(' · '),
  };
}

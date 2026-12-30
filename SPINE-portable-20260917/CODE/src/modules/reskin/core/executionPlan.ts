// Two-Stage Reskin Execution Plan (Stage A `compilePreExecutionPlan` + Stage B `freezePostPoseExecutionPlan`).
// Replaces naive `Math.ceil(N / 16)` slot division with real `planSheets()` pre-layout capacity packing.
// Pure CPU module: zero DOM, WebGL, or bare npm package imports.

import type { StaticTemplate, TemplateOriginalPart } from '../../template-index/staticTemplateContracts.ts';
import { isFreeShapeCandidate, isHead } from './bodyParts.ts';
import { classifyParts } from './classify.ts';
import type {
  ReskinCompanionPolicy,
  ReskinExecutionPlanSummary,
  ReskinWeaponPolicy,
  SheetPlan,
  UserReskinConfig,
} from './contracts.ts';
import { freePlacement, freeSheetMaxCount } from './freePart.ts';
import { headPlacement } from './headPicture.ts';
import { STUDIO_MID_GRAY_HEX } from './neuralMatting.ts';
import {
  FREE_MAX_SLOTS_PER_SHEET,
  FREE_MIN_SCALE,
  FREE_MIN_SHORT_SIDE,
  planSheets,
  SHEET_MAX_COUNT,
  type SheetPartSize,
} from './sheet.ts';
import { buildSlotLabels, LABEL_BAND_PX, labelWithPrefix, sanitizeSlotLabel } from './slotLabels.ts';
import {
  TEMPLATE_DNA_ALGORITHM_REVISION,
  type CompanionKind,
  type TemplateDnaV23,
  type TemporalReferenceFrame,
  type WeaponGroupRelation,
} from './templateDna.ts';

export interface VirtualLrPlannedSlot {
  sourceRegionName: string;
  virtualRegionName: string;
  side: 'left' | 'right';
  label: string;
  width: number;
  height: number;
}

export interface CompanionTrackPlan {
  assetId: string;
  label: string;
  kind: CompanionKind;
  policy: ReskinCompanionPolicy;
  referenceFrame: TemporalReferenceFrame;
  primaryInstanceId: string | null;
  /** Slots to hide so `visible-slots` framing isolates strictly the single primary representative instance. */
  hiddenSlotIndicesForCapture: number[];
  poseRequests: 0 | 1;
  baseSheets: SheetPlan[];
  worstCaseOptionalSheets: SheetPlan[];
  candidateCompletionRegions: string[];
}

export interface WeaponTrackPlan {
  groupId: string;
  label: string;
  relation: WeaponGroupRelation;
  policy: ReskinWeaponPolicy;
  dedicatedWeaponRequests: number;
  dedicatedRigidUnits: string[];
  sheetEmbeddedUnits: string[];
  skippedUnits: string[];
}

export interface PlannedPartDimensionMeta {
  regionName: string;
  originalWidth: number;
  originalHeight: number;
  paddedWidth: number;
  paddedHeight: number;
  label: string;
  weapon?: boolean;
}

export interface CompilePreExecutionPlanInput {
  template: StaticTemplate;
  dna: TemplateDnaV23;
  config: UserReskinConfig & {
    hasOwnDesign?: boolean;
    hasOwnPose?: boolean;
  };
  backgroundHex?: string;
  /** Optional explicit phantom completion candidate region list override for worst-case Stage A pre-layout. */
  phantomCandidateRegionsOverride?: readonly string[];
}

export interface PreExecutionPlan {
  stage: 'pre_execution';
  algorithmRevision: number;
  templateId: string;
  templateVersion: string;
  backgroundHex: string;
  config: UserReskinConfig & {
    hasOwnDesign?: boolean;
    hasOwnPose?: boolean;
  };
  designRequests: 0 | 1;
  protagonistPoseRequests: 0 | 1;
  protagonistSheets: SheetPlan[];
  virtualLrSlots: VirtualLrPlannedSlot[];
  companionTracks: CompanionTrackPlan[];
  companionPoseRequests: number;
  companionBaseSheetRequests: number;
  weaponTracks: WeaponTrackPlan[];
  weaponRequests: number;
  worstCaseCompletionSheets: SheetPlan[];
  /** Non-optional base request count (early design/poses + protagonist sheets + companion base sheets + weapon requests). */
  baseRequests: number;
  /** Worst-case optional phantom completion sheets computed by real `planSheets()` (never `Math.ceil(N / 16)`!). */
  maxOptionalCompletionSheets: number;
  optionalCompletionRange: [0, number];
  minTotal: number;
  likelyTotal: number;
  maxTotal: number;
  exceedsAutoBudgetCapAtMin: boolean;
  exceedsAutoBudgetCapAtMax: boolean;
  detailLossWarning: boolean;
  partMetaByRegion: Record<string, PlannedPartDimensionMeta>;
}

export type PostPoseFreezeStatus = 'ok' | 'paused_budget_cap' | 'fallback_harmonize';

export interface FreezePostPoseOptions {
  /** When `'fallback_harmonize'` and dropping optional completion sheets fits within `autoBudgetCap`, degrade gracefully instead of pausing. */
  onCapExceeded?: 'pause' | 'fallback_harmonize';
  /** Optional explicit remaining unpaid wave base request count override. */
  remainingWaveBaseRequests?: number;
}

export interface FrozenExecutionPlan {
  stage: 'frozen_post_pose';
  status: PostPoseFreezeStatus;
  prePlan: PreExecutionPlan;
  actualCompletionRegions: string[];
  completionSheets: SheetPlan[];
  wouldHaveNeededCompletionSheets: SheetPlan[];
  consumedSoFar: number;
  remainingBaseRequests: number;
  totalRequests: number;
  autoBudgetCap: number | null;
}

export type ReskinExecutionPlan = PreExecutionPlan | FrozenExecutionPlan;

function normalizePositiveCap(cap: number | null | undefined): number | null {
  return typeof cap === 'number' && Number.isFinite(cap) && cap > 0 ? Math.floor(cap) : null;
}

function computePartBox(
  template: StaticTemplate,
  part: TemplateOriginalPart,
  partMode: 'free' | 'template',
  forceFreePadding = false,
): { width: number; height: number } {
  const orig = { width: part.region.originalWidth, height: part.region.originalHeight };
  if (isHead(template, part.regionName)) {
    const hb = headPlacement(orig);
    return { width: hb.width, height: hb.height };
  }
  if (partMode === 'free' && (forceFreePadding || isFreeShapeCandidate(template, part.regionName))) {
    const fb = freePlacement(orig);
    return { width: fb.width, height: fb.height };
  }
  return orig;
}

function runRealSheetPlanner(
  boxes: SheetPartSize[],
  labels: ReadonlyMap<string, string>,
  partMode: 'free' | 'template',
  backgroundHex: string,
): SheetPlan[] {
  if (!boxes.length) return [];
  if (partMode !== 'free') {
    return planSheets(boxes, backgroundHex, SHEET_MAX_COUNT);
  }
  return planSheets(boxes, backgroundHex, freeSheetMaxCount(boxes.length, FREE_MAX_SLOTS_PER_SHEET), {
    labels,
    labelBand: LABEL_BAND_PX,
    minShortSide: FREE_MIN_SHORT_SIDE,
    minScale: FREE_MIN_SCALE,
    maxSlotsPerSheet: FREE_MAX_SLOTS_PER_SHEET,
  });
}

/**
 * Stage A: Compiles the pre-execution plan before any paid model call is sent.
 * Uses real `planSheets()` shelf/LPT capacity packing with `freePlacement` padded boxes & `LABEL_BAND_PX`
 * on worst-case phantom completion candidates so large multi-strip phantoms (e.g. `502 魔神司马懿` 15 large `kl_*` slices)
 * report exact sheet counts (`2` sheets instead of `Math.ceil(15 / 16) = 1`).
 */
export function compilePreExecutionPlan(input: CompilePreExecutionPlanInput): PreExecutionPlan {
  const { template, dna, config } = input;
  const backgroundHex = input.backgroundHex ?? STUDIO_MID_GRAY_HEX;
  const runtime = template.runtimeSets[0];
  const allParts = runtime?.parts ?? [];
  const partsByName = new Map<string, TemplateOriginalPart>(allParts.map((p) => [p.regionName, p]));
  const totalSlotCount = Math.max(
    0,
    ...allParts.flatMap((p) => p.attachmentUses.map((u) => u.slotIndex + 1)),
  );

  const classified = classifyParts(template);
  const baseLabels = buildSlotLabels(template, classified);

  const partMetaByRegion: Record<string, PlannedPartDimensionMeta> = {};
  for (const part of allParts) {
    const orig = { width: part.region.originalWidth, height: part.region.originalHeight };
    const padded = computePartBox(template, part, 'free', true);
    const rawLabel = baseLabels.get(part.regionName)
      ?? template.custom?.rigProfile?.partRoles?.[part.regionName]?.label
      ?? sanitizeSlotLabel(part.regionName)
      ?? 'PART';
    partMetaByRegion[part.regionName] = {
      regionName: part.regionName,
      originalWidth: orig.width,
      originalHeight: orig.height,
      paddedWidth: padded.width,
      paddedHeight: padded.height,
      label: sanitizeSlotLabel(rawLabel) || 'PART',
    };
  }

  const hasOwnDesign = Boolean(config.hasOwnDesign);
  const hasOwnPose = Boolean(config.hasOwnPose);
  const designRequests: 0 | 1 = config.withDesign && !hasOwnDesign && !hasOwnPose ? 1 : 0;
  const protagonistPoseRequests: 0 | 1 = hasOwnPose ? 0 : (config.withDesign ? 1 : 0);

  // 1. Weapon tracks
  const effectiveWeaponActive = (config.weaponPolicy === 'custom_ref' && config.hasWeaponReference)
    || config.weaponPolicy === 'auto_theme';
  const weaponTracks: WeaponTrackPlan[] = [];
  const sheetEmbeddedWeaponRegions: string[] = [];
  let weaponRequests = 0;

  for (const group of dna.weaponGroups) {
    if (!effectiveWeaponActive) {
      weaponTracks.push({
        groupId: group.groupId,
        label: group.label,
        relation: group.relation,
        policy: config.weaponPolicy,
        dedicatedWeaponRequests: 0,
        dedicatedRigidUnits: [],
        sheetEmbeddedUnits: [],
        skippedUnits: group.units.map((u) => u.regionName),
      });
      continue;
    }

    const rigidUnits = group.units.filter((u) => u.strategy === 'rigid_free_reshape').map((u) => u.regionName);
    const meshOrTileUnits = group.units
      .filter((u) => u.strategy === 'mesh_preserving_repaint' || u.strategy === 'repeating_chain_tile')
      .map((u) => u.regionName);
    const keptUnits = group.units.filter((u) => u.strategy === 'keep_original').map((u) => u.regionName);

    const dedicatedCount = rigidUnits.length;
    weaponRequests += dedicatedCount;

    // In `template` mode with a rigid weapon request, legacy fallback also embeds weapon on sheet; in `free` mode rigid weapons stay off character sheets.
    const embedRigidFallback = config.partMode === 'template' && rigidUnits.length > 0 ? rigidUnits : [];
    const embedded = [...embedRigidFallback, ...meshOrTileUnits];
    sheetEmbeddedWeaponRegions.push(...embedded);

    weaponTracks.push({
      groupId: group.groupId,
      label: group.label,
      relation: group.relation,
      policy: config.weaponPolicy,
      dedicatedWeaponRequests: dedicatedCount,
      dedicatedRigidUnits: rigidUnits,
      sheetEmbeddedUnits: embedded,
      skippedUnits: keptUnits,
    });
  }

  // 2. Virtual L/R split slots + Protagonist character sheets
  const splitPairMap = new Map(
    config.sharedLRPolicy === 'auto_dna'
      ? dna.sharedLrPairs.filter((p) => p.splitByDefault).map((p) => [p.regionName, p])
      : [],
  );

  const virtualLrSlots: VirtualLrPlannedSlot[] = [];
  const protagonistBoxes: SheetPartSize[] = [];
  const protagonistLabels = new Map<string, string>();

  for (const regionName of dna.primaryEntity.regions) {
    const part = partsByName.get(regionName);
    if (!part) continue;
    const box = computePartBox(template, part, config.partMode, false);
    const baseLbl = partMetaByRegion[regionName]?.label ?? 'PART';
    const splitPair = splitPairMap.get(regionName);

    if (splitPair) {
      const stem = baseLbl.replace(/^(?:L|R|LEFT|RIGHT)\s+/u, '').trim() || baseLbl;
      const leftVirtual = `${regionName}__LR_L`;
      const rightVirtual = `${regionName}__LR_R`;
      const leftLabel = sanitizeSlotLabel(labelWithPrefix(stem, 'L')) || 'L PART';
      const rightLabel = sanitizeSlotLabel(labelWithPrefix(stem, 'R')) || 'R PART';

      virtualLrSlots.push(
        { sourceRegionName: regionName, virtualRegionName: leftVirtual, side: 'left', label: leftLabel, width: box.width, height: box.height },
        { sourceRegionName: regionName, virtualRegionName: rightVirtual, side: 'right', label: rightLabel, width: box.width, height: box.height },
      );
      protagonistBoxes.push(
        { regionName: leftVirtual, width: box.width, height: box.height },
        { regionName: rightVirtual, width: box.width, height: box.height },
      );
      protagonistLabels.set(leftVirtual, leftLabel);
      protagonistLabels.set(rightVirtual, rightLabel);
    } else {
      protagonistBoxes.push({ regionName, width: box.width, height: box.height });
      protagonistLabels.set(regionName, baseLbl);
    }
  }

  for (const wRegion of new Set(sheetEmbeddedWeaponRegions)) {
    const part = partsByName.get(wRegion);
    if (!part) continue;
    // `mesh_preserving_repaint` and `repeating_chain_tile` weapons keep exact 1:1 original dimensions (no free-shape padding!).
    const box = { width: part.region.originalWidth, height: part.region.originalHeight };
    protagonistBoxes.push({ regionName: wRegion, width: box.width, height: box.height, weapon: true });
    protagonistLabels.set(wRegion, 'WEAPON');
    if (partMetaByRegion[wRegion]) partMetaByRegion[wRegion].weapon = true;
  }

  const protagonistSheets = runRealSheetPlanner(protagonistBoxes, protagonistLabels, config.partMode, backgroundHex);

  // 3. Companion tracks & Real `planSheets()` Worst-Case Completion Pre-Layout
  const companionTracks: CompanionTrackPlan[] = [];
  const allCompletionCandidateBoxes: SheetPartSize[] = [];
  const allCompletionCandidateLabels = new Map<string, string>();
  let companionPoseRequests = 0;
  let companionBaseSheetRequests = 0;

  for (const comp of dna.companions) {
    const policy: ReskinCompanionPolicy = config.companionPolicies[comp.assetId] ?? comp.defaultPolicy;
    const primaryInst = comp.instances.find((inst) => inst.isPrimaryRepresentative) ?? comp.instances[0] ?? null;
    const primarySlotSet = new Set<number>(primaryInst?.slotIndices ?? comp.slotIndices);
    const hiddenSlotIndicesForCapture: number[] = [];
    for (let s = 0; s < totalSlotCount; s += 1) {
      if (!primarySlotSet.has(s)) hiddenSlotIndicesForCapture.push(s);
    }

    if (policy !== 'redesign' || comp.activeRegions.length === 0) {
      companionTracks.push({
        assetId: comp.assetId,
        label: comp.label,
        kind: comp.kind,
        policy,
        referenceFrame: comp.activation.referenceFrame,
        primaryInstanceId: primaryInst?.instanceId ?? null,
        hiddenSlotIndicesForCapture,
        poseRequests: 0,
        baseSheets: [],
        worstCaseOptionalSheets: [],
        candidateCompletionRegions: [],
      });
      continue;
    }

    const poseReq: 0 | 1 = config.withDesign ? 1 : 0;
    companionPoseRequests += poseReq;

    if (comp.kind === 'phantom_avatar') {
      const candRegions = [
        ...new Set(
          input.phantomCandidateRegionsOverride
            ? [...input.phantomCandidateRegionsOverride]
            : comp.completionCandidateRegions,
        ),
      ].filter((r) => partsByName.has(r));

      const candBoxes: SheetPartSize[] = [];
      const candLabels = new Map<string, string>();
      for (const rName of candRegions) {
        const meta = partMetaByRegion[rName];
        const w = config.partMode === 'free' ? meta.paddedWidth : meta.originalWidth;
        const h = config.partMode === 'free' ? meta.paddedHeight : meta.originalHeight;
        candBoxes.push({ regionName: rName, width: w, height: h });
        candLabels.set(rName, meta.label);
        allCompletionCandidateBoxes.push({ regionName: rName, width: w, height: h });
        allCompletionCandidateLabels.set(rName, meta.label);
      }

      const worstSheets = runRealSheetPlanner(candBoxes, candLabels, config.partMode, backgroundHex);
      companionTracks.push({
        assetId: comp.assetId,
        label: comp.label,
        kind: comp.kind,
        policy,
        referenceFrame: comp.activation.referenceFrame,
        primaryInstanceId: primaryInst?.instanceId ?? null,
        hiddenSlotIndicesForCapture,
        poseRequests: poseReq,
        baseSheets: [],
        worstCaseOptionalSheets: worstSheets,
        candidateCompletionRegions: candRegions,
      });
    } else {
      const compBoxes: SheetPartSize[] = [];
      const compLabels = new Map<string, string>();
      for (const rName of comp.activeRegions) {
        const part = partsByName.get(rName);
        if (!part) continue;
        const box = computePartBox(template, part, config.partMode, true);
        const lbl = partMetaByRegion[rName]?.label ?? 'PART';
        compBoxes.push({ regionName: rName, width: box.width, height: box.height });
        compLabels.set(rName, lbl);
      }
      const compSheets = runRealSheetPlanner(compBoxes, compLabels, config.partMode, backgroundHex);
      companionBaseSheetRequests += compSheets.length;

      companionTracks.push({
        assetId: comp.assetId,
        label: comp.label,
        kind: comp.kind,
        policy,
        referenceFrame: comp.activation.referenceFrame,
        primaryInstanceId: primaryInst?.instanceId ?? null,
        hiddenSlotIndicesForCapture,
        poseRequests: poseReq,
        baseSheets: compSheets,
        worstCaseOptionalSheets: [],
        candidateCompletionRegions: [],
      });
    }
  }

  // Handle explicit override candidate regions even if passed on a test fixture without a phantom_avatar entry
  if (allCompletionCandidateBoxes.length === 0 && input.phantomCandidateRegionsOverride?.length) {
    for (const rName of new Set(input.phantomCandidateRegionsOverride)) {
      const meta = partMetaByRegion[rName];
      if (!meta) continue;
      const w = config.partMode === 'free' ? meta.paddedWidth : meta.originalWidth;
      const h = config.partMode === 'free' ? meta.paddedHeight : meta.originalHeight;
      allCompletionCandidateBoxes.push({ regionName: rName, width: w, height: h });
      allCompletionCandidateLabels.set(rName, meta.label);
    }
  }

  const worstCaseCompletionSheets = runRealSheetPlanner(
    allCompletionCandidateBoxes,
    allCompletionCandidateLabels,
    config.partMode,
    backgroundHex,
  );
  const maxOptionalCompletionSheets = worstCaseCompletionSheets.length;

  const baseRequests = designRequests
    + protagonistPoseRequests
    + protagonistSheets.length
    + companionPoseRequests
    + companionBaseSheetRequests
    + weaponRequests;
  const minTotal = baseRequests;
  const maxTotal = baseRequests + maxOptionalCompletionSheets;
  const likelyTotal = baseRequests + Math.ceil(maxOptionalCompletionSheets / 2);

  const cap = normalizePositiveCap(config.autoBudgetCap);
  const exceedsAutoBudgetCapAtMin = cap !== null && minTotal > cap;
  const exceedsAutoBudgetCapAtMax = cap !== null && maxTotal > cap;
  const detailLossWarning = protagonistSheets.some((s) => s.detailLossWarning)
    || companionTracks.some((t) => t.baseSheets.some((s) => s.detailLossWarning))
    || worstCaseCompletionSheets.some((s) => s.detailLossWarning);

  return {
    stage: 'pre_execution',
    algorithmRevision: dna.algorithmRevision ?? TEMPLATE_DNA_ALGORITHM_REVISION,
    templateId: template.templateId,
    templateVersion: template.version,
    backgroundHex,
    config: structuredClone(config),
    designRequests,
    protagonistPoseRequests,
    protagonistSheets,
    virtualLrSlots,
    companionTracks,
    companionPoseRequests,
    companionBaseSheetRequests,
    weaponTracks,
    weaponRequests,
    worstCaseCompletionSheets,
    baseRequests,
    maxOptionalCompletionSheets,
    optionalCompletionRange: [0, maxOptionalCompletionSheets],
    minTotal,
    likelyTotal,
    maxTotal,
    exceedsAutoBudgetCapAtMin,
    exceedsAutoBudgetCapAtMax,
    detailLossWarning,
    partMetaByRegion,
  };
}

/**
 * Stage B: Freezes the post-pose execution plan by running real `planSheets()` on the actual phantom/occluded
 * regions requiring completion redraw and validating total projected quota against `config.autoBudgetCap`.
 */
export function freezePostPoseExecutionPlan(
  prePlan: PreExecutionPlan,
  actualCompletionRegions: readonly string[],
  consumedSoFar: number,
  options: FreezePostPoseOptions = {},
): FrozenExecutionPlan {
  const uniqueRegions = [...new Set(actualCompletionRegions)];
  const boxes: SheetPartSize[] = [];
  const labels = new Map<string, string>();

  for (const regionName of uniqueRegions) {
    const meta = prePlan.partMetaByRegion[regionName];
    const width = meta
      ? (prePlan.config.partMode === 'free' ? meta.paddedWidth : meta.originalWidth)
      : 160;
    const height = meta
      ? (prePlan.config.partMode === 'free' ? meta.paddedHeight : meta.originalHeight)
      : 160;
    const label = meta?.label ?? (sanitizeSlotLabel(regionName) || 'PART');
    boxes.push({ regionName, width, height, ...(meta?.weapon ? { weapon: true } : {}) });
    labels.set(regionName, label);
  }

  const plannedSheets = runRealSheetPlanner(boxes, labels, prePlan.config.partMode, prePlan.backgroundHex);

  const earlyPlanned = prePlan.designRequests + prePlan.protagonistPoseRequests + prePlan.companionPoseRequests;
  const defaultRemainingWaveBase = Math.max(0, prePlan.baseRequests - earlyPlanned);
  const remainingBaseRequests = options.remainingWaveBaseRequests ?? defaultRemainingWaveBase;
  const safeConsumed = Math.max(0, Math.floor(Number.isFinite(consumedSoFar) ? consumedSoFar : 0));
  const effectiveBaseTotal = Math.max(prePlan.baseRequests, safeConsumed + remainingBaseRequests);
  const projectedWithCompletion = effectiveBaseTotal + plannedSheets.length;

  const cap = normalizePositiveCap(prePlan.config.autoBudgetCap);
  if (cap !== null && projectedWithCompletion > cap) {
    if (options.onCapExceeded === 'fallback_harmonize' && plannedSheets.length > 0 && effectiveBaseTotal <= cap) {
      return {
        stage: 'frozen_post_pose',
        status: 'fallback_harmonize',
        prePlan,
        actualCompletionRegions: [],
        completionSheets: [],
        wouldHaveNeededCompletionSheets: plannedSheets,
        consumedSoFar: safeConsumed,
        remainingBaseRequests,
        totalRequests: effectiveBaseTotal,
        autoBudgetCap: cap,
      };
    }
    return {
      stage: 'frozen_post_pose',
      status: 'paused_budget_cap',
      prePlan,
      actualCompletionRegions: uniqueRegions,
      completionSheets: plannedSheets,
      wouldHaveNeededCompletionSheets: plannedSheets,
      consumedSoFar: safeConsumed,
      remainingBaseRequests,
      totalRequests: projectedWithCompletion,
      autoBudgetCap: cap,
    };
  }

  return {
    stage: 'frozen_post_pose',
    status: 'ok',
    prePlan,
    actualCompletionRegions: uniqueRegions,
    completionSheets: plannedSheets,
    wouldHaveNeededCompletionSheets: plannedSheets,
    consumedSoFar: safeConsumed,
    remainingBaseRequests,
    totalRequests: projectedWithCompletion,
    autoBudgetCap: cap,
  };
}

/** Converts a `PreExecutionPlan` or `FrozenExecutionPlan` into a compact `ReskinExecutionPlanSummary` for `ReskinRunRecord`. */
export function summarizeExecutionPlan(plan: ReskinExecutionPlan): ReskinExecutionPlanSummary {
  const pre = plan.stage === 'pre_execution' ? plan : plan.prePlan;
  const activeCompanionIds = pre.companionTracks.filter((t) => t.policy === 'redesign').map((t) => t.assetId);
  const rigidWeaponGroupIds = pre.weaponTracks.filter((t) => t.dedicatedWeaponRequests > 0).map((t) => t.groupId);
  const meshPreservingWeaponRegions = pre.weaponTracks.flatMap((t) => t.sheetEmbeddedUnits);

  if (plan.stage === 'pre_execution') {
    return {
      algorithmRevision: pre.algorithmRevision,
      stage: 'pre',
      baseRequests: pre.baseRequests,
      optionalCompletionRange: [0, pre.maxOptionalCompletionSheets],
      minTotal: pre.minTotal,
      maxTotal: pre.maxTotal,
      virtualLrSplitCount: pre.virtualLrSlots.length / 2,
      activeCompanionIds,
      rigidWeaponGroupIds,
      meshPreservingWeaponRegions,
    };
  }

  return {
    algorithmRevision: pre.algorithmRevision,
    stage: 'frozen',
    baseRequests: pre.baseRequests,
    optionalCompletionRange: [0, pre.maxOptionalCompletionSheets],
    actualCompletionSheets: plan.completionSheets.length,
    minTotal: pre.minTotal,
    maxTotal: pre.maxTotal,
    frozenTotal: plan.totalRequests,
    virtualLrSplitCount: pre.virtualLrSlots.length / 2,
    activeCompanionIds,
    rigidWeaponGroupIds,
    meshPreservingWeaponRegions,
    completionRegions: plan.actualCompletionRegions,
    status: plan.status,
  };
}

import type { StaticTemplate, TemplatePartView } from '../../template-index/staticTemplateContracts';
import { workflowBlobHash, type WorkflowReferenceInput } from '../../workflow-generation';
import { poseFacingOverridePrompt, syncReskinPromptBackgroundHex } from '../../workflow-generation/prompts';
import type { ReskinOutputKind } from '../../workflow-generation/reskinReferenceShapes';
import {
  BUDGET_CAP_EXCEEDED_CODE,
  getBudgetSummary,
  markBudgetReservationConsumed,
  normalizeAutoBudgetCap,
  reserveBudgetSlot,
} from '../budgetLedger.ts';
import { extractOriginalPart } from '../core/atlasPage.ts';
import { isFreeShapeCandidate } from '../core/bodyParts.ts';
import { classifyParts } from '../core/classify.ts';
import type {
  PartPlacement,
  ReskinCheckpoint,
  ReskinCompanionPolicy,
  ReskinLastRepaint,
  ReskinPartMode,
  ReskinRequest,
  ReskinRunRecord,
  ReskinSharedLrPolicy,
  ReskinWeaponPolicy,
  RgbaImage,
  SheetPlan,
  UserReskinConfig,
} from '../core/contracts.ts';
import { fakeDesignSheet, planDesignRequest } from '../core/designSheet.ts';
import {
  extractDominantOklchPalette,
  harmonizeTextureOklab,
  oklchToSrgb,
  srgbToOklch,
} from '../core/effectHarmonizer.ts';
import { fakeExplodedSheet, fakeRepaintFreeSheet, freeSheetMaxCount, freeSheetSlotNote, extractExplodedSheet, planExplodedRequest, renderGripPoseGuidePart, renderPureSilhouettePart, viewSheetPromptNote } from '../core/freePart.ts';
import { fakeRepaintSheet } from '../core/fakeRepaint.ts';
import { clampGrowth, EVEN_GROWTH, framePose, GROWTH_LIMIT } from '../core/growth.ts';
import { layInto } from '../core/headPicture.ts';
import { channelDistance, cloneImage, createImage, parseHexColor, writeRect } from '../core/image.ts';
import { KEY_NEAR } from '../core/keying.ts';
import { buildRigPoseFrame, computeRigViewport, fakePoseMasterFromMannequin, renderRigMannequinGuide, type VlmCrossStructureHint } from '../core/mannequinGuide.ts';
import { isNeutralStudioBackground, pickStudioGrayBackground, STUDIO_MID_GRAY_HEX } from '../core/neuralMatting.ts';
import { fakeAppendageSheetResult } from '../core/appendageSheet.ts';
import { fakePaperDollSheetResult } from '../core/paperDollSheet.ts';
import { laidOutOriginal, placementOf, type PreparedReskin } from '../core/pipeline.ts';
import { patchSingleSlotOnSheets, renderPureSilhouetteSheet, renderTransparentPartsSheet } from '../core/poseDecompose.ts';
import { fakePoseImage, planPoseRequest } from '../core/poseImage.ts';
import { resizeRgba } from '../core/resample.ts';
import { buildCompanionSlotLabels, buildSlotLabels, LABEL_BAND_PX, resolveSlotLabelInput, sanitizeSlotLabel } from '../core/slotLabels.ts';
import {
  anchorPlan, beginRepaint, defaultPicks, hasCompletedGeneration, hasPaidResult, hueWordsIn, isLegacyRun,
  latestCompanionPose as latestCompanionPoseRev, latestCompletedSheetGroup, latestDesign,
  latestPose as latestProtagonistPoseRev, latestSheetGroup, nextSheetWaveGroup, ORIGINAL_VERSION,
  pickRequest, planRepaint, producedRegionsOf, recentlyRepainted, repaintPrompt, unsendUnfinished,
} from '../core/revisions.ts';
import { SHARP_SCALE } from '../core/sharpOutput.ts';
import { FREE_MAX_SLOTS_PER_SHEET, FREE_MIN_SCALE, FREE_MIN_SHORT_SIDE, planSheets, planSheetsByViewGroup, renderSheet, SHEET_MAX_COUNT } from '../core/sheet.ts';
import {
  describeTemplateAlignmentSlots, sanitizeAndEnforceSlotAlignment, slotAlignmentSheetNote,
  type SlotAlignmentPlan, type SlotTrimRule,
} from '../core/slotAlignment.ts';
import { buildTemplateRigProfile } from '../core/rigProfiler.ts';
import {
  isReskinStyleLockActive, normalizeReskinStylePresetId, sanitizeReskinStylePrompt,
  shouldAttachOriginalStyleAnchorForPose, type ReskinStylePresetId,
} from '../core/stylePresets.ts';
import type { CompanionAsset } from '../core/templateDna.ts';
import { fakeRepaintWeapon, renderWeaponCanvas } from '../core/weaponImage.ts';
import { planDualDomainFromPoseMaster, prepareCrossStructurePoseStage } from '../crossStructurePipeline';
import { matteRgbaImage } from '../mattingClient';
import * as promptPreviewModule from '../promptPreview';
import { buildEarlyUserPrompt, buildMultiViewPosePromptExtra, buildRepaintSheetPromptText, buildSingleSecondaryViewPosePromptExtra, compileReskinPreviewPrompt, rewritePosePromptForCompanion, usesMannequinPoseGuide, type ReskinReferenceRole } from '../promptPreview';
import { canReshapeWeaponInMode, firstGenerationSkippedWeapons, reshapedWeaponOf } from '../requestPlan';
import { broadcastRunsChanged, withRunLock } from '../runLocks';
import { heavyComputeMutex, QueueCancelledError, requestConcurrencyPool } from '../scheduler';
import { readSkel } from '../skel/codec.ts';
import { blobKey, deleteBlob, deleteRun, getBlob, listBlobKeys } from '../storage';
import { decodePng, loadTemplateForReskin } from '../templateFiles';
import { findCurrentTemplate, findRunTemplate } from '../templateLibrary';
import { listVlmModelChoices, readPreferredVlmModelId, readVlmAutoReviewEnabled, requestVlmCrossStructureAudit, requestVlmSlotAlignment } from '../vlmClient';
import {
  cachedPoseFrame, companionAiPoseGuideOf, companionTemplateGuideOf, freeMannequinGuideOf,
  guideNoWeaponOf, multiViewPoseGuideOf, poseAiGuideOf, protagonistPoseAiGuideOf, protagonistTemplateGuideOf,
  selectCompositePoseViewGroups, viewGroupAiPoseGuideOf,
} from './capture.ts';
import { applyExplodedResult, applyPictureResult, applyResult, rebuildPage } from './outputBuilder.ts';
import {
  buildDilatedShapeMask, computeUniformWidenBox, computeUniformWidenPad, currentImages,
  extractAndCacheBackAccessory, poseReferenceContextOf, sheetSlotImages, softClampRegionsOf, unionPartPlacements,
} from './partAssembly.ts';
import {
  allTemplateOriginalsOf, colourPictures, compileRunPreExecutionPlan, decomposePoseForRecord,
  decomposeSecondaryViewsForRecord,
  expandedLrLayoutOf, finalizeFreeModeContext, freeModeContext, freePartsForTemplate,
  freezeRunPostPosePlan, headExtraRegionsOfDoc, multiWeaponPlansOf, outlinesOf,
  parseVirtualLrRegionName, phantomUvBlobKey, planCompanionAndPhantomTracks,
  preparedForRecord, prepareFreeModeBase, prepareRun, protagonistPoseFramingOf, requestFreeModeVlmAlignment,
  resolveRunUserConfig, rigProfileWithViewGroupsOfDoc, rigidWeaponUnitsOf, summarizeExecutionPlan, templateDnaOf, templateDnaOfDoc,
  viewGroupsOfDoc, weaponCanvasOf, weaponGrippingHandRegionsOfDoc, weaponTargetOf,
  type FreeModeContext, type PrepareFreeCtx,
} from './rigPrep.ts';
import {
  active, activeCompletedGroup, backAccessoryBlobKey, backAccessoryOutsideMaskCache, buildReferenceThumbBlob, bytesOf,
  cancelRequested, decodeResult, deletedError, deletedRuns, ensureMultiViewPanelsSliced, errorCode, forget, imageCache, isDeleted, isRedrawn,
  mannequinGuideBlobKey, namedAfter, newRequest, normalizePicture, normalizeReferenceImage, normalizeSkinName,
  normalizeUpload, notReady, outlinesKey, persistBlob, persistRun, persistRunWith, pickRunBackground, pngBlob,
  poseAuditCache, poseBlob, poseDecomposeCache, poseHeadsCache, poseMasterMattedBlobKey, poseRefCtxCache,
  preparedCache, projectIdOf, qaReportCache, randomRunId, regionsOf, releaseRun, requestOutlineMeta,
  requireRun, sheetPartBaselineBlobKey, sheetPartOverrideBlobKey, sheetPlansOf, sheetPoseBlobKey, sheetTemplateBlobKey,
  spineFilesOf, staleBackAccessoryBlobs, staleSheetPartOverrideBlobs, templateCanBeSharp, templateOf, useStudioGrayCanvas,
  viewPoseBlob, isReskinModel,
} from './state.ts';
import {
  cancelOperation, characterInput, dualDomainAppendageReferences, dualDomainPaperDollReferences,
  loadPoseMasterMatted, recordHasAiDesign, recordOriginalStyleAnchorBlob, referenceInput, sendRequest,
  sheetReferences, weaponReferences, withoutRepeats,
} from './transport.ts';
import {
  defaultReskinDeps, GUIDE_SIZE, HEAD_DIRECTION_NOTE_RE, POSE_RULES, SHEET_LAYOUT_RULES,
  type Outcome, type ReskinModelChoice, type ReskinProgress, type ReskinServiceDeps,
} from './types.ts';
import { headOfPose, straightenPoses, widenAfterPose, widenAllRound, widenChoiceOf } from './widen.ts';

/**
 * Step ① (or the design step first, with `design`): stores the pictures and lays out the parts sheets — or
 * one design request — locally. Sends nothing; a failure leaves no record behind. A weapon picture is kept
 * only when the template's weapon can take a new shape. Without `design`, a design sheet and a pose image the
 * user already has (`designSheet`, `poseImage`) are taken as if approved on those steps: the parts are painted
 * after them, and widened to the pose image.
 */
export async function prepareReskinRun(input: {
  template: StaticTemplate;
  reference: Blob;
  weaponReference?: Blob | null;
  companionReference?: Blob | null;
  companionReferences?: Readonly<Record<string, Blob | null | undefined>> | null;
  userPrompt: string;
  choice: ReskinModelChoice | null;
  fake: boolean;
  design?: boolean;
  designSheet?: Blob | null;
  poseImage?: Blob | null;
  partMode?: ReskinPartMode;
  stylePresetId?: ReskinStylePresetId | null;
  stylePrompt?: string | null;
  skinName?: string;
  autoAdvance?: boolean;
  autoBudgetCap?: number | null;
  batchId?: string;
  userConfig?: Partial<UserReskinConfig>;
  weaponPolicy?: ReskinWeaponPolicy;
  companionPolicies?: Record<string, ReskinCompanionPolicy>;
  sharedLRPolicy?: ReskinSharedLrPolicy;
  harmonizeEffects?: boolean;
  /** Optional multi-view pose strategy for templates with 2+ views ('composite' = 1-shot multi-panel pose sheet, 'separate' = per-view pose calls, 'single_front' = front only). */
  multiViewPoseMode?: 'composite' | 'separate' | 'single_front';
  /** When true and `design` is requested, automatically skips the 3-view design step on confirmed single-view (front-only) templates to save 1 paid generation. */
  autoSkipDesignForSingleView?: boolean;
}): Promise<ReskinRunRecord> {
  if (!input.fake && (!input.choice || !isReskinModel(input.choice))) throw new Error('RESKIN_MODEL_UNSUPPORTED');
  const skinName = normalizeSkinName(input.skinName);
  const normalizedStylePreset = input.stylePresetId ? normalizeReskinStylePresetId(input.stylePresetId, 'none') : undefined;
  const cleanedStylePrompt = normalizedStylePreset === 'custom' ? sanitizeReskinStylePrompt(input.stylePrompt) : undefined;
  const normalizedCap = typeof input.autoBudgetCap === 'number' && Number.isFinite(input.autoBudgetCap) && input.autoBudgetCap > 0
    ? Math.floor(input.autoBudgetCap)
    : undefined;
  const record: ReskinRunRecord = {
    runId: randomRunId(), createdAt: new Date().toISOString(), templateId: input.template.templateId, templateVersion: input.template.version, ...namedAfter(input.template),
    ...(skinName ? { skinName } : {}),
    ...(input.autoAdvance ? { autoAdvance: true } : {}),
    ...(normalizedCap !== undefined ? { autoBudgetCap: normalizedCap } : {}),
    ...(input.batchId ? { batchId: input.batchId } : {}),
    userPrompt: input.userPrompt.trim(), status: 'preparing', checkpoint: null, requests: [], picks: {}, lastRepaint: null, sheetCount: 0,
    warnings: [], suspectRegions: [], errorCode: null, fake: input.fake, remoteModelId: input.fake ? null : input.choice!.remoteModelId, weaponBySpan: true, outputScale: templateCanBeSharp(input.template) ? 2 : 1,
    ...(input.partMode === 'free' ? { partMode: 'free' } : {}),
    ...(normalizedStylePreset && normalizedStylePreset !== 'none' ? { stylePresetId: normalizedStylePreset } : {}),
    ...(cleanedStylePrompt ? { stylePrompt: cleanedStylePrompt } : {}),
    ...(input.userConfig ? { userConfig: structuredClone(input.userConfig) } : {}),
    ...(input.weaponPolicy ? { weaponPolicy: input.weaponPolicy } : {}),
    ...(input.companionPolicies ? { companionPolicies: { ...input.companionPolicies } } : {}),
    ...(input.sharedLRPolicy ? { sharedLRPolicy: input.sharedLRPolicy } : {}),
    ...(input.harmonizeEffects !== undefined ? { harmonizeEffects: input.harmonizeEffects } : {}),
    ...(input.multiViewPoseMode ? { multiViewPoseMode: input.multiViewPoseMode } : {}),
  };
  active.add(record.runId);
  try {
    await persistRun(record);
    const reference = await normalizeReferenceImage(input.reference);
    await persistBlob(blobKey.reference(record.runId), reference);
    try {
      const thumb = buildReferenceThumbBlob(decodePng(await bytesOf(reference)));
      await persistBlob(blobKey.referenceThumb(record.runId), thumb);
    } catch { /* fallback reads full reference */ }
    const dna = await templateDnaOf(input.template).catch(() => null);
    const explicitWeaponPolicy = input.weaponPolicy ?? input.userConfig?.weaponPolicy;
    const templateHasWeapons = Boolean(
      (dna && dna.weaponGroups.length > 0)
      || classifyParts(input.template).some((p) => p.lane === 'weapon'),
    );
    const allowWeaponRefUpload = explicitWeaponPolicy !== 'keep_original'
      && explicitWeaponPolicy !== 'hide'
      && (
        canReshapeWeaponInMode(input.template, input.partMode ?? 'template', dna)
        || (explicitWeaponPolicy === 'custom_ref' && templateHasWeapons)
        || (Boolean(input.template.custom) && templateHasWeapons)
      );
    if (input.weaponReference && allowWeaponRefUpload) {
      const picture = await normalizePicture(input.weaponReference, 'WEAPON');
      // The character picture given again adds nothing, and the Host refuses one picture in two roles.
      if (await workflowBlobHash(picture) !== await workflowBlobHash(reference)) {
        await persistBlob(blobKey.weaponReference(record.runId), picture);
        record.hasWeaponReference = true;
      }
    }
    if (dna && dna.companions.length > 0 && (input.companionReferences || input.companionReference)) {
      const effectiveCompanionPolicies = input.companionPolicies ?? input.userConfig?.companionPolicies ?? {};
      const storedCompanionIds: string[] = [];
      for (let i = 0; i < dna.companions.length; i += 1) {
        const comp = dna.companions[i];
        const policy = effectiveCompanionPolicies[comp.assetId] ?? comp.defaultPolicy;
        if (policy === 'hide') continue;
        const rawCompBlob = input.companionReferences?.[comp.assetId]
          ?? (i === 0 ? (input.companionReference ?? null) : null);
        if (!rawCompBlob) continue;
        const picture = await normalizePicture(rawCompBlob, 'COMPANION');
        await persistBlob(blobKey.companionReference(record.runId, comp.assetId), picture);
        storedCompanionIds.push(comp.assetId);
      }
      if (storedCompanionIds.length > 0) {
        record.companionReferenceAssetIds = storedCompanionIds;
      }
    }
    if (dna) {
      try {
        const { prePlan } = await compileRunPreExecutionPlan(record, input.template);
        record.executionPlan = summarizeExecutionPlan(prePlan);
      } catch { /* non-fatal on synthetic fixtures */ }
    }
    // Automatically enable Mode A (`composite` 1536x1024 multi-view pose sheet) by default for multi-view templates
    // when the caller did not explicitly choose a mode, so back/side views get genuine 1:1 pose decomposition in 1 shot.
    if (!input.multiViewPoseMode && record.pipelineVersion !== 2 && dna?.primaryEntity.entityKind !== 'pure_creature') {
      try {
        const files = await spineFilesOf(input.template);
        const doc = readSkel(files.skeletonBytes);
        const vg = viewGroupsOfDoc(input.template, doc);
        if (vg.majorViewGroups.length >= 2) {
          record.multiViewPoseMode = 'composite';
        }
      } catch { /* single-view fallback */ }
    }
    if (input.poseImage) {
      await takeUploadedPictures(record, input.template, reference, input.designSheet ?? null, input.poseImage);
      await layOutSheets(record, input.template, reference);
      return record;
    }
    if (input.design && input.designSheet) {
      const picture = await normalizePicture(input.designSheet, 'DESIGN');
      const hasSeparateOriginal = await workflowBlobHash(picture) !== await workflowBlobHash(reference);
      record.design = 0;
      if (hasSeparateOriginal) record.hasSeparateOriginalCharacter = true;
      record.requests = [uploadedRequest('design', planDesignRequest(useStudioGrayCanvas(record) ? STUDIO_MID_GRAY_HEX : '#22cc44'))];
      record.pose = null;
      record.status = 'waiting';
      record.checkpoint = 'pose';
      await persistRunWith(record, [[blobKey.result(record.runId, 0), picture]]);
      return record;
    }
    if (input.design) {
      let skipDesignSingleView = false;
      if (input.autoSkipDesignForSingleView && !record.hasWeaponReference) {
        try {
          const files = await spineFilesOf(input.template);
          const doc = readSkel(files.skeletonBytes);
          const vg = viewGroupsOfDoc(input.template, doc);
          if (vg.majorViewGroups.length <= 1) skipDesignSingleView = true;
        } catch { /* fall back to standard design step */ }
      }
      if (skipDesignSingleView) {
        record.design = null;
        record.pose = null;
        record.requests = [];
        record.status = 'waiting';
        record.checkpoint = 'pose';
        await persistRun(record);
        return record;
      }
      const pictures = [decodePng(await bytesOf(reference))];
      if (record.hasWeaponReference) pictures.push(decodePng(await bytesOf((await getBlob(blobKey.weaponReference(record.runId)))!)));
      record.requests = [newRequest('design', 0, planDesignRequest(pickRunBackground(record, pictures)), '')];
      record.status = 'waiting'; record.checkpoint = 'design';
      await persistRun(record);
      return record;
    }
    await takeUploadedPictures(record, input.template, reference, input.designSheet ?? null, null);
    await layOutSheets(record, input.template, reference);
    return record;
  } catch (error) {
    forget(record.runId); await deleteRun(record.runId);
    throw error;
  } finally { releaseRun(record.runId); }
}

/** A request standing for a picture the user gave on a step: received, never sent. */
export const uploadedRequest = (kind: 'design' | 'pose', plan: SheetPlan): ReskinRequest => ({ ...newRequest(kind, 0, plan, ''), status: 'received', uploaded: true });

/**
 * The user's own design sheet and pose image, each stored as the result of a request that was never sent and taken as
 * the approved one; the pose image is given the template picture's shape first and is widened to.
 */
export async function takeUploadedPictures(record: ReskinRunRecord, template: StaticTemplate, reference: Blob, designSheet: Blob | null, poseImage: Blob | null): Promise<void> {
  const pictures: Array<[string, Blob]> = [];
  const defaultBg = useStudioGrayCanvas(record) ? STUDIO_MID_GRAY_HEX : '#22cc44';
  if (designSheet) {
    const picture = await normalizePicture(designSheet, 'DESIGN');
    record.design = record.requests.length;
    record.requests.push(uploadedRequest('design', planDesignRequest(defaultBg)));
    pictures.push([blobKey.result(record.runId, record.design), picture]);
  }
  if (poseImage) {
    const given = await normalizePicture(poseImage, 'POSE'), picture = await decodeResult(given), framed = framePose(picture, GUIDE_SIZE, GUIDE_SIZE);
    record.pose = record.requests.length;
    record.requests.push({ ...uploadedRequest('pose', planPoseRequest(defaultBg)), ...(record.design != null ? { design: record.design } : {}) });
    pictures.push([blobKey.result(record.runId, record.pose), framed === picture ? given : pngBlob(framed)]);
  }
  if (!pictures.length) return;
  await persistRunWith(record, pictures);
  if (record.pose != null && record.pipelineVersion !== 2 && (record.partMode ?? 'template') !== 'free') {
    record.backAccessory = undefined;
    record.widen = await widenAfterPose(record, template, reference);
    const plain = await prepareRun(template, reference, null);
    await extractAndCacheBackAccessory(record, template, plain.templateOriginals);
  }
}

export type PreloadedSheetLayoutContext = {
  dualPoseIndex?: number;
  dualPoseMaster?: RgbaImage;
  dualVlmHint?: VlmCrossStructureHint | null;
  hasDualVlmHint?: boolean;
  skipAutoVlmAlignment?: boolean;
  precomputedFree?: {
    redrawn: ReturnType<typeof classifyParts>;
    extracted: FreeModeContext;
  };
};

/**
 * Lays out the parts sheets (and the weapon request) after any requests the run already has, and waits at ①.
 * Sheet pictures are stored by request index, so they follow the design requests when there are any.
 * Live VLM HTTP calls execute outside `heavyComputeMutex` so network latency never stalls other tasks' local edits or view rebuilds.
 */
export async function layOutSheets(record: ReskinRunRecord, template: StaticTemplate, reference: Blob): Promise<void> {
  const mode: ReskinPartMode = record.partMode ?? 'template';
  if (mode === 'free' && record.pipelineVersion === 2 && record.pose != null) {
    const poseIdx = record.pose;
    const poseFile = await poseBlob(record, poseIdx);
    let preloaded: PreloadedSheetLayoutContext | undefined;
    if (poseFile) {
      const rawPoseMaster = await decodeResult(poseFile);
      const dualVlmHint = await tryFetchOptionalVlmHint(record, template, rawPoseMaster);
      preloaded = { dualPoseIndex: poseIdx, dualPoseMaster: rawPoseMaster, dualVlmHint, hasDualVlmHint: true };
    }
    return heavyComputeMutex.run(() => {
      if (isDeleted(record.runId)) throw deletedError();
      return layOutSheetsInner(record, template, reference, preloaded);
    });
  }

  const needsAutoVlmSlotAlignment = (
    mode === 'free'
    && record.pipelineVersion !== 2
    && record.pose != null
    && !(record.slotAlignment && record.slotAlignment.poseIndex === record.pose)
    && !record.fake
    && typeof fetch === 'function'
    && readVlmAutoReviewEnabled()
  );
  if (needsAutoVlmSlotAlignment) {
    const choices = await listVlmModelChoices().catch(() => []);
    if (choices.length > 0) {
      const prep = await heavyComputeMutex.run(async () => {
        if (isDeleted(record.runId)) throw deletedError();
        const loaded = await loadTemplateForReskin(template);
        const freeParts = await freePartsForTemplate(template);
        const parts = classifyParts(template);
        const redrawn = parts.filter(isRedrawn);
        const templateOriginals = new Map<string, RgbaImage>();
        for (const part of redrawn) {
          templateOriginals.set(part.regionName, loaded.originals.get(part.regionName) ?? extractOriginalPart(loaded.pagePma, part.region));
        }
        const base = await prepareFreeModeBase(record, template, templateOriginals, parts, freeParts, null);
        return { parts, redrawn, templateOriginals, base };
      });
      const vlmPlan = (prep.base.ok && prep.base.decodedPose && !prep.base.hasFreshPlanForPose)
        ? await requestFreeModeVlmAlignment(record, prep.base, choices)
        : null;
      return heavyComputeMutex.run(() => {
        if (isDeleted(record.runId)) throw deletedError();
        const extracted = finalizeFreeModeContext(record, template, prep.templateOriginals, prep.parts, prep.base, vlmPlan, null);
        return layOutSheetsInner(record, template, reference, {
          skipAutoVlmAlignment: true,
          precomputedFree: {
            redrawn: prep.redrawn,
            extracted,
          },
        });
      });
    }
  }

  return heavyComputeMutex.run(() => {
    if (isDeleted(record.runId)) throw deletedError();
    return layOutSheetsInner(record, template, reference, { skipAutoVlmAlignment: true });
  });
}

/** Removes an unsent sheet wave from the tail of `requests` (returning true), or cancels it in place if later entries exist so array indexes never shift. */
export function trimOrCancelUnsentWave(record: ReskinRunRecord, waveGroup: number): boolean {
  let tail = record.requests.length;
  while (tail > 0) {
    const req = record.requests[tail - 1];
    if (req.group === waveGroup && (req.kind === 'sheet' || req.kind === 'weapon') && !req.operationId && req.status !== 'received') tail -= 1;
    else break;
  }
  const hasEarlier = record.requests.slice(0, tail).some((req) => req.group === waveGroup && (req.kind === 'sheet' || req.kind === 'weapon'));
  if (!hasEarlier && tail < record.requests.length) {
    record.requests = record.requests.slice(0, tail);
    return true;
  }
  for (const req of record.requests) {
    if (req.group === waveGroup && (req.kind === 'sheet' || req.kind === 'weapon') && !req.operationId && req.status !== 'received') {
      req.status = 'cancelled';
    }
  }
  return false;
}

export function cancelPendingInWave(record: ReskinRunRecord, waveGroup: number): void {
  for (const req of record.requests) {
    if (req.group === waveGroup && (req.kind === 'sheet' || req.kind === 'weapon') && req.status === 'pending' && !req.operationId) {
      req.status = 'cancelled';
    }
  }
}

export async function tryFetchOptionalVlmHint(
  record: ReskinRunRecord,
  template: StaticTemplate,
  rawPoseMaster: RgbaImage,
): Promise<VlmCrossStructureHint | null> {
  if (record.fake || typeof fetch !== 'function') return null;
  try {
    const choices = await listVlmModelChoices();
    if (!choices.length) return null;
    const activeChoice = choices.find((c) => c.activeForTools) ?? choices[0];
    const designFile = record.design != null ? await getBlob(blobKey.result(record.runId, record.design)) : null;
    const designImage = designFile ? await decodeResult(designFile).catch(() => null) : null;
    const res = await requestVlmCrossStructureAudit({
      modelId: activeChoice.id,
      designImage,
      poseMasterImage: rawPoseMaster,
      templateSummary: {
        templateId: template.templateId,
        archetype: template.custom?.rigProfile?.archetype ?? 'humanoid',
        facing: template.custom?.rigProfile?.facing ?? 'right',
      },
    });
    if (!res.ok) return null;
    return {
      hasBackHair: res.audit.hasBackHair,
      hasCape: res.audit.hasCapeOrWings,
      ribbonCount: res.audit.ribbonCount,
      lowerGarment: res.audit.lowerGarmentKind,
      wideSleeves: res.audit.wideSleeves,
    };
  } catch {
    return null;
  }
}

export async function layOutDualDomainSheetsInner(
  record: ReskinRunRecord,
  template: StaticTemplate,
  reference: Blob,
  preloaded?: PreloadedSheetLayoutContext,
): Promise<void> {
  const files = await spineFilesOf(template);
  let rawPoseMaster: RgbaImage;
  if (preloaded?.dualPoseMaster && preloaded.dualPoseIndex === record.pose) {
    rawPoseMaster = preloaded.dualPoseMaster;
  } else {
    const poseFile = await poseBlob(record, record.pose!);
    if (!poseFile) throw notReady();
    rawPoseMaster = await decodeResult(poseFile);
  }
  const avoid = [decodePng(await bytesOf(reference)), ...(await colourPictures(record))];
  const bgHex = pickStudioGrayBackground(avoid);
  const stage = {
    ...prepareCrossStructurePoseStage({ template, skelBytes: files.skeletonBytes, canvasSize: GUIDE_SIZE }),
    backgroundHex: bgHex,
  };
  const vlmHint = (preloaded?.hasDualVlmHint && preloaded.dualPoseIndex === record.pose)
    ? (preloaded.dualVlmHint ?? null)
    : await tryFetchOptionalVlmHint(record, template, rawPoseMaster);
  const planned = await planDualDomainFromPoseMaster({
    template,
    skelBytes: files.skeletonBytes,
    stage,
    rawPoseMaster,
    hasWeaponReference: Boolean(record.hasWeaponReference),
    userPrompt: record.userPrompt,
    vlmHint,
  });

  const mKey = poseMasterMattedBlobKey(record.runId, record.pose!);
  await persistBlob(mKey, pngBlob(planned.poseMasterMatted));
  imageCache.set(mKey, planned.poseMasterMatted);

  const primaryWeaponRegion = stage.rigProfile.anchors.weaponGroups?.[0]?.regions[0] ?? reshapedWeaponOf(template) ?? null;
  const waveGroup = nextSheetWaveGroup(record.requests);
  const pictures: Array<[string, Blob | null]> = [];

  if (planned.appendagePlan && planned.appendageGuide) {
    const idx = record.requests.length;
    const producedRegions = planned.appendagePlan.chambers.flatMap((ch) => (
      ch.kind === 'weapon' ? (primaryWeaponRegion ? [primaryWeaponRegion] : []) : [ch.id]
    ));
    record.requests.push({
      ...newRequest('sheet', waveGroup, planned.appendagePlan.sheetPlan, ''),
      sheetLayoutRules: SHEET_LAYOUT_RULES,
      partMode: 'free',
      dualDomainKind: 'appendages',
      dualDomainSheetIndex: 0,
      producedRegions,
    });
    pictures.push([blobKey.sheet(record.runId, idx), pngBlob(planned.appendageGuide)]);
  }

  for (let sIdx = 0; sIdx < planned.paperDollBundle.sheets.length; sIdx += 1) {
    const sh = planned.paperDollBundle.sheets[sIdx];
    const idx = record.requests.length;
    const producedRegions = sh.parts.flatMap((p) => (
      p.id === 'skirt' && !p.targetRegions.length
        ? ['ext_one_piece_skirt']
        : p.targetRegions[0]
          ? [p.targetRegions[0]]
          : []
    ));
    record.requests.push({
      ...newRequest('sheet', waveGroup, sh.sheetPlan, ''),
      heads: sh.parts.some((p) => p.id === 'head'),
      sheetLayoutRules: SHEET_LAYOUT_RULES,
      partMode: 'free',
      dualDomainKind: 'paperdoll',
      dualDomainSheetIndex: sIdx,
      producedRegions,
    });
    pictures.push([blobKey.sheet(record.runId, idx), pngBlob(planned.paperDollGuides[sIdx])]);
  }

  const superseded = new Set<string>(planned.paperDollBundle.supersededTemplateRegions);
  for (const p of planned.paperDollBundle.allParts) {
    for (const sec of p.targetRegions.slice(1)) superseded.add(sec);
  }
  const firstWpnGroup = stage.rigProfile.anchors.weaponGroups?.[0];
  if (planned.appendagePlan?.chambers.some((c) => c.kind === 'weapon') && firstWpnGroup) {
    for (const sec of firstWpnGroup.regions.slice(1)) superseded.add(sec);
  }

  record.dualDomain = {
    waveGroup,
    poseIndex: record.pose!,
    backgroundHex: bgHex,
    inventory: planned.inventory,
    appendagePlan: planned.appendagePlan,
    paperDollBundle: planned.paperDollBundle,
  };
  record.autoHiddenRegions = superseded.size ? [...superseded].sort() : undefined;
  record.sheetCount = (planned.appendagePlan ? 1 : 0) + planned.paperDollBundle.sheets.length;
  record.status = 'waiting';
  record.checkpoint = 'sheets';
  await persistRunWith(record, [...await staleSheets(record), ...pictures]);
  poseAuditCache.delete(record.runId);
  qaReportCache.delete(record.runId);
}

async function loadCustomSheetPartOverrides(record: ReskinRunRecord): Promise<Map<string, RgbaImage>> {
  const regions = Object.keys(record.customSheetPartOverrides ?? {});
  const out = new Map<string, RgbaImage>();
  if (!regions.length) return out;
  await Promise.all(regions.map(async (regionName) => {
    const blob = await getBlob(sheetPartOverrideBlobKey(record.runId, regionName));
    if (!blob) return;
    try {
      out.set(regionName, await decodeResult(blob));
    } catch { /* unreadable manual override blob is skipped cleanly */ }
  }));
  return out;
}

function padDecomposedImageToExpandedBox(
  img: RgbaImage,
  basePlace: PartPlacement,
  newPlace: PartPlacement,
): RgbaImage {
  if (basePlace.width === newPlace.width && basePlace.height === newPlace.height) return img;
  const sx = img.width / Math.max(1, basePlace.width);
  const sy = img.height / Math.max(1, basePlace.height);
  const dstW = Math.max(1, Math.round(newPlace.width * sx));
  const dstH = Math.max(1, Math.round(newPlace.height * sy));
  const out = createImage(dstW, dstH);
  writeRect(
    out,
    img,
    Math.round((basePlace.offsetX - newPlace.offsetX) * sx),
    Math.round((basePlace.offsetY - newPlace.offsetY) * sy),
  );
  return out;
}

function fitOverrideImageToSlotBox(
  overrideImg: RgbaImage,
  place: PartPlacement,
  basePlace?: PartPlacement,
): RgbaImage {
  if (overrideImg.width === place.width && overrideImg.height === place.height) {
    return overrideImg;
  }
  if (
    basePlace
    && (basePlace.width < place.width || basePlace.height < place.height)
    && overrideImg.width === basePlace.width
    && overrideImg.height === basePlace.height
  ) {
    const canvas = createImage(place.width, place.height);
    writeRect(canvas, overrideImg, basePlace.offsetX - place.offsetX, basePlace.offsetY - place.offsetY);
    return canvas;
  }
  return resizeRgba(overrideImg, place.width, place.height);
}

function latestProtagonistPose(requests: readonly ReskinRequest[], design: number | null | undefined): number | null {
  return latestProtagonistPoseRev(requests, design);
}

function latestCompanionPose(requests: readonly ReskinRequest[], design: number | null | undefined, assetId: string): number | null {
  return latestCompanionPoseRev(requests, design, assetId);
}

type PromptPreviewExtras = {
  buildCompanionPosePromptExtra?: (comp: { kind: string; label: string }, hasCompanionReference?: boolean) => string;
  buildCompanionSheetPromptExtra?: (comp: { kind: string; label: string }, isPhantomCompletion: boolean, hasCompanionReference?: boolean) => string;
  buildMultiWeaponPromptExtra?: (unit: { regionName: string; label: string }, autoTheme: boolean) => string;
  rewritePosePromptForPureCreature?: (finalPrompt: string) => string;
};

function rewritePureCreaturePosePromptFallback(finalPrompt: string): string {
  const shared = (promptPreviewModule as unknown as PromptPreviewExtras).rewritePosePromptForPureCreature;
  if (typeof shared === 'function') return shared(finalPrompt);
  return finalPrompt
    .replace(/（头部已替换为Q版无五官雕塑假人头[^）]*）/gu, '（独立生物/坐骑无遮挡灰阶姿态底图，完整展示生物头颈、躯干、四肢/羽翼与尾部关节结构）')
    .replace(/严禁把假人头球体、十字线、灰阶底色或旧模板衣纹花纹画进成图，全身服装、长相、配色与材质必须100%重绘为图2目标角色唯一完整人物/gu, '严禁保留灰阶底色或旧模板生物原色与旧花纹，全身毛羽/鳞甲、头部特征、配色与材质必须100%重绘为图2目标生物唯一完整主体')
    .replace(/站姿动作、肩宽、手臂手腕与双手屈指\/握持手势、躯干3\/4朝向、头部偏转与视线方向、双脚落位及画面大小/gu, '生物姿态动作、躯干体量、四肢/羽翼关节角度、头部朝向与视线方向、蹄爪落位及画面大小')
    .replace(/严禁把假人头球体、十字线或石膏(?:灰色|体块)画出/gu, '严禁保留石膏灰阶底色')
    .replace(/对齐([^的\n]+)朝向与鼻楔十字线/gu, '对齐$1生物头部与躯干朝向')
    .replace(/每只可见的手均放在[^。]+。/gu, '')
    .replace(/双手保持空手：[^。]+。/gu, '')
    .replace(/唯一一个完整连贯的目标角色（严禁双层肩膀、多余手臂或旧模板身体覆盖残留）/gu, '唯一一只完整连贯的目标生物主体（严禁在背上或身旁添加骑乘人物、多余肢体或旧模板残留）');
}

function resolveCompanionPosePromptExtra(comp: { kind: string; label: string }, hasCompanionReference = false): string {
  const shared = (promptPreviewModule as unknown as PromptPreviewExtras).buildCompanionPosePromptExtra;
  if (typeof shared === 'function') return shared(comp, hasCompanionReference);
  if (comp.kind === 'phantom_avatar') {
    return [
      `【守护法相 / 背后巨型魂体独立姿态轨（${comp.label}）】`,
      hasCompanionReference
        ? 'Image 1 是已隐藏前方小体人偶后的无遮挡巨型守护法相/魂体灰阶姿态底图；Image 2 是用户上传的魂体/法相参考图。'
        : 'Image 1 是已隐藏前方小体人偶后的无遮挡巨型守护法相/魂体灰阶姿态底图；Image 2 是新角色的三视图设定图。',
      hasCompanionReference
        ? '请严格锁定 Image 1 的张臂巨型半身轮廓、躯干头肩体量、长发条带走向与手掌姿态，严格按照 Image 2 魂体/法相参考图的造型、面容神态、冠角发饰、甲胄纹饰与主副配色重绘该守护法相/魔神魂体。'
        : '请严格锁定 Image 1 的张臂巨型半身轮廓、躯干头肩体量、长发条带走向与手掌姿态，结合 Image 2 新角色的冠冕发饰母题、甲胄纹样与主副配色，全新设计一尊与新角色同源配套的巨型半身守护法相/神魔魂体。',
      '严禁在画面前排画出小型本体人物，严禁照抄 Image 1 旧模板原本的紫色色调或旧五官面容。',
    ].join('\n');
  }
  return [
    `【副主体 / 坐骑伴生灵兽独立姿态轨（${comp.label}）】`,
    hasCompanionReference
      ? 'Image 1 是已隐藏骑乘人物后的无遮挡独立坐骑/伴生灵兽灰阶姿态底图；Image 2 是用户上传的坐骑/副主体参考图。'
      : 'Image 1 是已隐藏骑乘人物后的无遮挡独立坐骑/伴生灵兽灰阶姿态底图；Image 2 是新角色的三视图设定图。',
    hasCompanionReference
      ? '请严格锁定 Image 1 的生物朝向、四肢/双翼关节角度、躯干比例与鞍具连接位置，按 Image 2 坐骑/副主体参考图的物种外形、毛羽鳞甲、鞍具纹饰与主题配色重绘该坐骑/伴生灵兽。'
      : '请严格锁定 Image 1 的生物朝向、四肢/双翼关节角度、躯干比例与鞍具连接位置，按 Image 2 新角色的阵营风格、甲具纹样与主题配色重绘配套的坐骑/伴生灵兽。',
    '严禁在坐骑背上或身旁画出骑乘人物，严禁残留旧模板原色。',
  ].join('\n');
}

function resolveCompanionSheetPromptExtra(
  comp: { kind: string; label: string },
  isPhantomCompletion: boolean,
  hasCompanionReference = false,
): string {
  const shared = (promptPreviewModule as unknown as PromptPreviewExtras).buildCompanionSheetPromptExtra;
  if (typeof shared === 'function') return shared(comp, isPhantomCompletion, hasCompanionReference);
  if (isPhantomCompletion || comp.kind === 'phantom_avatar') {
    return `【守护法相独立补全部件版（${comp.label}）】本版所有槽位均属于背后巨型守护法相/魂体（对应参考图中的法相同姿势图${hasCompanionReference ? '与魂体参考图' : ''}），绝非前方小型本体角色；请按新法相的主题配色与材质绘制完整独立的法相条带/部件。`;
  }
  return `【副主体拆件版（${comp.label}）】本版所有槽位均属于独立坐骑/伴生灵兽（对应参考图中的副主体同姿势图${hasCompanionReference ? '与坐骑参考图' : ''}），绝非骑乘人物本体；请按副主体同姿势图的外观与配色逐槽绘制完整单件。`;
}

function resolveMultiWeaponPromptExtra(unit: { regionName: string; label: string }, autoTheme: boolean): string {
  const shared = (promptPreviewModule as unknown as PromptPreviewExtras).buildMultiWeaponPromptExtra;
  if (typeof shared === 'function') return shared(unit, autoTheme);
  return autoTheme
    ? `【按新角色主题自动配武（${unit.label || unit.regionName}）】未上传独立武器参考图，请根据三视图/角色参考图的阵营材质、纹样与主副色，沿画布握持环与主轴线设计一件与新角色高度配套的专属武器单件。`
    : `【多武器独立换形（${unit.label || unit.regionName}）】请严格对准画布握持定位环与轴线方向，绘制当前独立武器单元（${unit.label || unit.regionName}）。`;
}

async function matteCompanionPoseImage(raw: RgbaImage, expectedBgHex: string): Promise<RgbaImage> {
  if (raw.width >= 8 && raw.height >= 8) {
    const corners = [
      3,
      (raw.width - 1) * 4 + 3,
      (raw.height - 1) * raw.width * 4 + 3,
      ((raw.height - 1) * raw.width + (raw.width - 1)) * 4 + 3,
    ];
    if (corners.every((idx) => raw.rgba[idx] < 32)) {
      return raw;
    }
  }
  if (isNeutralStudioBackground(expectedBgHex)) {
    return (await matteRgbaImage(raw, { expectedBackgroundHex: expectedBgHex, minSpeckShare: 0.001 })).image;
  }
  return extractExplodedSheet(raw, expectedBgHex);
}

function resolvePaletteWithNoteHues(targetRefImages: readonly RgbaImage[], noteText = '', extraHueShiftDeg = 0) {
  const base = extractDominantOklchPalette(targetRefImages);
  const noteHues = hueWordsIn(noteText);
  let primaryHue = base.primary.h;
  let accentHue = base.accent.h;
  let primaryChroma = Math.max(0.11, base.primary.C);
  let accentChroma = Math.max(0.10, base.accent.C);
  if (noteHues.length > 0) {
    primaryHue = (noteHues[0] + extraHueShiftDeg) % 360;
    accentHue = ((noteHues[1] ?? (noteHues[0] + 45)) + extraHueShiftDeg) % 360;
    primaryChroma = Math.max(0.14, primaryChroma);
    accentChroma = Math.max(0.13, accentChroma);
  } else if (extraHueShiftDeg !== 0) {
    primaryHue = (primaryHue + extraHueShiftDeg) % 360;
    accentHue = (accentHue + extraHueShiftDeg) % 360;
  }
  return {
    primary: { L: Math.max(0.42, Math.min(0.78, base.primary.L || 0.65)), C: primaryChroma, h: primaryHue },
    accent: { L: Math.max(0.40, Math.min(0.80, base.accent.L || 0.62)), C: accentChroma, h: accentHue },
  };
}

/**
 * Offline `fake: true` companion/phantom pose stand-in:
 * Shifts chromatic template pixels (e.g. `502` purple phantom) in OKLab AND tints bright neutral white/gray pixels
 * (e.g. `主角召唤` white warhorse) toward the new character's palette while preserving crisp dark ink outlines & internal
 * Sobel stripe gradients on solid `backgroundColor`.
 */
function fakeCompanionPoseImage(
  companionGuide: RgbaImage,
  targetRefImages: readonly RgbaImage[],
  backgroundColor: string,
  noteText = '',
): RgbaImage {
  const bg = parseHexColor(backgroundColor);
  const palette = resolvePaletteWithNoteHues(targetRefImages, noteText);
  const harmonized = harmonizeTextureOklab(companionGuide, palette, {
    hueStrength: 1.0,
    chromaAdaptation: 0.85,
    neutralChromaEpsilon: 0.024,
  });
  const out = createImage(GUIDE_SIZE, GUIDE_SIZE, [...bg, 255]);
  const copyW = Math.min(GUIDE_SIZE, harmonized.width);
  const copyH = Math.min(GUIDE_SIZE, harmonized.height);

  const corners = companionGuide.width >= 8 && companionGuide.height >= 8
    ? [
        0,
        (companionGuide.width - 1) * 4,
        (companionGuide.height - 1) * companionGuide.width * 4,
        ((companionGuide.height - 1) * companionGuide.width + (companionGuide.width - 1)) * 4,
      ]
    : [];
  const c0: [number, number, number] = [companionGuide.rgba[0] ?? 0, companionGuide.rgba[1] ?? 0, companionGuide.rgba[2] ?? 0];
  const opaqueCornerBg: [number, number, number] | null = corners.length === 4
    && corners.every((at) => companionGuide.rgba[at + 3] >= 220 && channelDistance(companionGuide.rgba, at, c0) <= 14)
    ? c0
    : null;

  for (let y = 0; y < copyH; y += 1) {
    for (let x = 0; x < copyW; x += 1) {
      const sAt = (y * harmonized.width + x) * 4;
      const alpha = companionGuide.rgba[sAt + 3];
      if (alpha < 48) continue;
      if (opaqueCornerBg && channelDistance(companionGuide.rgba, sAt, opaqueCornerBg) <= 18) continue;

      let r = harmonized.rgba[sAt];
      let g = harmonized.rgba[sAt + 1];
      let b = harmonized.rgba[sAt + 2];
      const lch = srgbToOklch(r, g, b);
      // Tint neutral white/gray body areas (e.g. white warhorse) while keeping dark ink contour lines (`L <= 0.24`) crisp!
      if (lch.C < 0.05 && lch.L > 0.24) {
        [r, g, b] = oklchToSrgb({
          L: Math.max(0.30, Math.min(0.86, lch.L * 0.90)),
          C: Math.max(0.10, palette.primary.C * 0.78),
          h: palette.primary.h,
        });
      }
      // Guarantee clear separation from the chroma background so downstream matting never erodes foreground pixels.
      if (Math.max(Math.abs(r - bg[0]), Math.abs(g - bg[1]), Math.abs(b - bg[2])) <= KEY_NEAR + 24) {
        [r, g, b] = oklchToSrgb({
          L: bg[1] > 140 ? 0.45 : 0.76,
          C: Math.max(0.13, palette.accent.C),
          h: (palette.primary.h + 32) % 360,
        });
      }
      const dAt = (y * GUIDE_SIZE + x) * 4;
      const aNorm = alpha / 255;
      out.rgba[dAt] = Math.round(r * aNorm + bg[0] * (1 - aNorm));
      out.rgba[dAt + 1] = Math.round(g * aNorm + bg[1] * (1 - aNorm));
      out.rgba[dAt + 2] = Math.round(b * aNorm + bg[2] * (1 - aNorm));
      out.rgba[dAt + 3] = 255;
    }
  }
  return out;
}

/**
 * Offline `fake: true` themed parts-sheet painter for `phantom-completion` & `companion-sheet` (and their repaints):
 * Tints every slot using the target character reference palette so all cut-out textures carry distinct non-template theme colors.
 */
function fakeRepaintThemedTrackSheet(
  sheet: RgbaImage,
  plan: SheetPlan,
  originalsBySlot: ReadonlyMap<string, RgbaImage>,
  targetRefImages: readonly RgbaImage[],
  noteText = '',
  extraHueShiftDeg = 0,
): RgbaImage {
  const bg = parseHexColor(plan.backgroundColor);
  const out = createImage(sheet.width, sheet.height, [...bg, 255]);
  const palette = resolvePaletteWithNoteHues(targetRefImages, noteText, extraHueShiftDeg);

  plan.slots.forEach((slot, slotIdx) => {
    const slotAnchor = slotIdx % 2 === 0 ? palette.primary : palette.accent;
    let safeRgb = oklchToSrgb({
      L: Math.max(0.45, Math.min(0.76, slotAnchor.L)),
      C: Math.max(0.13, slotAnchor.C),
      h: slotAnchor.h,
    });
    if (Math.max(Math.abs(safeRgb[0] - bg[0]), Math.abs(safeRgb[1] - bg[1]), Math.abs(safeRgb[2] - bg[2])) <= KEY_NEAR + 36) {
      safeRgb = oklchToSrgb({
        L: bg[1] > 140 ? 0.44 : 0.78,
        C: 0.16,
        h: (slotAnchor.h + 55) % 360,
      });
    }

    const baseOrig = originalsBySlot.get(slot.regionName);
    const sw = Math.max(1, Math.min(sheet.width - slot.x, slot.width));
    const sh = Math.max(1, Math.min(sheet.height - slot.y, slot.height));
    if (baseOrig && sw > 2 && sh > 2) {
      const scaledOrig = baseOrig.width === sw && baseOrig.height === sh
        ? baseOrig
        : resizeRgba(baseOrig, sw, sh);
      const harmonized = harmonizeTextureOklab(scaledOrig, { primary: slotAnchor, accent: palette.accent }, {
        hueStrength: 1.0,
        chromaAdaptation: 0.90,
        neutralChromaEpsilon: 0.022,
      });
      let paintedPixels = 0;
      for (let ly = 0; ly < sh; ly += 1) {
        const py = slot.y + ly;
        if (py < 0 || py >= sheet.height) continue;
        for (let lx = 0; lx < sw; lx += 1) {
          const px = slot.x + lx;
          if (px < 0 || px >= sheet.width) continue;
          const sAt = (ly * sw + lx) * 4;
          if (scaledOrig.rgba[sAt + 3] < 40) continue;
          let r = harmonized.rgba[sAt];
          let g = harmonized.rgba[sAt + 1];
          let b = harmonized.rgba[sAt + 2];
          const lch = srgbToOklch(r, g, b);
          if (lch.C < 0.055) {
            const shade = 0.62 + 0.52 * lch.L;
            r = Math.max(0, Math.min(255, Math.round(safeRgb[0] * shade)));
            g = Math.max(0, Math.min(255, Math.round(safeRgb[1] * shade)));
            b = Math.max(0, Math.min(255, Math.round(safeRgb[2] * shade)));
          }
          if (Math.max(Math.abs(r - bg[0]), Math.abs(g - bg[1]), Math.abs(b - bg[2])) <= KEY_NEAR + 28) {
            [r, g, b] = safeRgb;
          }
          const dAt = (py * sheet.width + px) * 4;
          out.rgba[dAt] = r;
          out.rgba[dAt + 1] = g;
          out.rgba[dAt + 2] = b;
          out.rgba[dAt + 3] = 255;
          paintedPixels += 1;
        }
      }
      if (paintedPixels >= 16) return;
    }

    // Fallback geometric fill inside slot when original slice is empty/tiny
    const cx = slot.x + slot.width / 2;
    const cy = slot.y + slot.height / 2;
    const rx = Math.max(3, slot.width * 0.42);
    const ry = Math.max(3, slot.height * 0.42);
    for (let y = Math.max(0, slot.y + 3); y < Math.min(sheet.height, slot.y + slot.height - 3); y += 1) {
      for (let x = Math.max(0, slot.x + 3); x < Math.min(sheet.width, slot.x + slot.width - 3); x += 1) {
        const nx = (x + 0.5 - cx) / rx;
        const ny = (y + 0.5 - cy) / ry;
        if (nx * nx + ny * ny <= 1.0) {
          const shade = 0.78 + 0.22 * (1 - Math.hypot(nx, ny));
          const dAt = (y * sheet.width + x) * 4;
          out.rgba[dAt] = Math.min(255, Math.round(safeRgb[0] * shade));
          out.rgba[dAt + 1] = Math.min(255, Math.round(safeRgb[1] * shade));
          out.rgba[dAt + 2] = Math.min(255, Math.round(safeRgb[2] * shade));
          out.rgba[dAt + 3] = 255;
        }
      }
    }
  });

  return out;
}

function tintWeaponForFakeAutoTheme(wpnOrig: RgbaImage, targetRefImages: readonly RgbaImage[]): RgbaImage {
  const palette = resolvePaletteWithNoteHues(targetRefImages);
  const out = cloneImage(wpnOrig);
  const anchorRgb = oklchToSrgb({
    L: Math.max(0.50, Math.min(0.78, palette.primary.L)),
    C: Math.max(0.14, palette.primary.C),
    h: palette.primary.h,
  });
  for (let i = 0; i < out.rgba.length; i += 4) {
    if (out.rgba[i + 3] < 24) continue;
    const luma = (0.299 * out.rgba[i] + 0.587 * out.rgba[i + 1] + 0.114 * out.rgba[i + 2]) / 255;
    const shade = 0.55 + 0.65 * luma;
    // Pre-rotate [G, B, R] because `fakeRepaintWeapon` Permutes `[b, r, g]`!
    out.rgba[i] = Math.min(255, Math.round(anchorRgb[1] * shade));
    out.rgba[i + 1] = Math.min(255, Math.round(anchorRgb[2] * shade));
    out.rgba[i + 2] = Math.min(255, Math.round(anchorRgb[0] * shade));
  }
  return out;
}

async function loadTargetPaletteImages(record: ReskinRunRecord, reference: Blob): Promise<RgbaImage[]> {
  const imgs: RgbaImage[] = [];
  if (record.design != null) {
    const dBlob = await getBlob(blobKey.result(record.runId, record.design));
    if (dBlob) {
      const dImg = await decodeResult(dBlob).catch(() => null);
      if (dImg) imgs.push(dImg);
    }
  }
  imgs.push(decodePng(await bytesOf(reference)));
  return imgs;
}

export async function layOutSheetsInner(
  record: ReskinRunRecord,
  template: StaticTemplate,
  reference: Blob,
  preloaded?: PreloadedSheetLayoutContext,
): Promise<void> {
  if (record.requests.some((request) => request.kind === 'sheet')) {
    const prevWave = latestSheetGroup(record.requests);
    const prevReqs = record.requests.filter((request) => request.group === prevWave && (request.kind === 'sheet' || request.kind === 'weapon'));
    const prevSheets = prevReqs.filter((request) => request.kind === 'sheet');
    if (prevReqs.length && prevReqs.every((request) => !request.operationId && request.status !== 'received')) {
      trimOrCancelUnsentWave(record, prevWave);
    } else if (prevSheets.some((request) => request.status !== 'received')) {
      cancelPendingInWave(record, prevWave);
    }
  }
  const mode: ReskinPartMode = record.partMode ?? 'template';
  if (mode === 'free' && record.pipelineVersion === 2 && record.pose != null) {
    return layOutDualDomainSheetsInner(record, template, reference, preloaded);
  }
  record.dualDomain = null;
  const skelDoc = readSkel((await spineFilesOf(template)).skeletonBytes);
  const dna = templateDnaOfDoc(template, skelDoc);
  const runConfig = resolveRunUserConfig(record, dna);
  const outlines = await outlinesOf(record);
  const avoid = await colourPictures(record);
  const hasWeaponRef = Boolean(record.hasWeaponReference);
  const effectiveWeaponActive = (hasWeaponRef && runConfig.weaponPolicy === 'custom_ref')
    || runConfig.weaponPolicy === 'auto_theme';
  const target = effectiveWeaponActive ? await weaponTargetOf(template) : null;

  // Compute protagonist sheet skip set:
  // 1) Companion/phantom subtree regions (`dna.companions`) MUST stay off protagonist sheets (e.g. `502` `yidai1..4`/`z_houfa`);
  // 2) ALL `static_unmounted` / `static_unreferenced` dead slices across ALL lanes (character + weapon + companion), matching Stage A `PreExecutionPlan` 1:1;
  // 3) Dedicated `rigid_free_reshape` weapon units in `free` mode (or all weapons when `!effectiveWeaponActive`),
  //    while keeping active `mesh_preserving_repaint` / `repeating_chain_tile` weapon units embedded when `effectiveWeaponActive`!
  const companionAllRegions = new Set<string>(dna.companions.flatMap((c) => c.regions));
  const allDeadRegions = new Set<string>([
    ...dna.visibility.staticUnmountedRegions,
    ...dna.visibility.staticUnreferencedRegions,
  ]);
  let weaponSkip: Set<string>;
  if (!effectiveWeaponActive) {
    weaponSkip = new Set<string>([
      ...allDeadRegions,
      ...firstGenerationSkippedWeapons(template, mode, false),
    ]);
  } else if (mode === 'free') {
    const rigidWeaponRegions = new Set<string>(allDeadRegions);
    if (target) rigidWeaponRegions.add(target.regionName);
    for (const grp of dna.weaponGroups) {
      for (const u of grp.units) {
        if (u.strategy === 'rigid_free_reshape') rigidWeaponRegions.add(u.regionName);
      }
    }
    weaponSkip = rigidWeaponRegions;
  } else {
    weaponSkip = allDeadRegions;
  }
  const mandatoryProtagonistSkips = new Set<string>([
    ...allDeadRegions,
    ...weaponSkip,
    ...companionAllRegions,
  ]);

  let freeCtx: PrepareFreeCtx | undefined;
  let routedClothRegions = new Set<string>();
  if (mode === 'free') {
    let redrawn: ReturnType<typeof classifyParts>;
    let extracted: FreeModeContext;
    if (preloaded?.precomputedFree) {
      redrawn = preloaded.precomputedFree.redrawn;
      extracted = preloaded.precomputedFree.extracted;
    } else {
      const loaded = await loadTemplateForReskin(template);
      const freeParts = await freePartsForTemplate(template);
      const parts = classifyParts(template);
      redrawn = parts.filter(isRedrawn);
      const templateOriginals = new Map<string, RgbaImage>();
      for (const part of redrawn) {
        templateOriginals.set(part.regionName, loaded.originals.get(part.regionName) ?? extractOriginalPart(loaded.pagePma, part.region));
      }
      extracted = await freeModeContext(record, template, templateOriginals, parts, freeParts, {
        skipAutoVlmAlignment: preloaded?.skipAutoVlmAlignment,
      });
    }
    routedClothRegions = extracted.clothChainRegions;
    const skipRegions = new Set<string>([...extracted.absentRegions, ...mandatoryProtagonistSkips]);
    if (!redrawn.some((part) => !skipRegions.has(part.regionName))) {
      // Pure-creature / weapon-only fallback: keep at least non-dead primary parts if everything was skipped
      skipRegions.clear();
      for (const r of allDeadRegions) skipRegions.add(r);
      if (dna.primaryEntity.regions.length > 0) {
        for (const r of companionAllRegions) skipRegions.add(r);
      }
    }
    record.slotAlignment = extracted.slotAlignment;
    const protagonistAbsent = [...extracted.absentRegions].filter((r) => !companionAllRegions.has(r) && !allDeadRegions.has(r));
    record.autoHiddenRegions = protagonistAbsent.length ? protagonistAbsent.sort() : undefined;
    freeCtx = { ...extracted, skipRegions };
  } else {
    record.slotAlignment = null;
    record.autoHiddenRegions = undefined;
    if (mandatoryProtagonistSkips.size) {
      const redrawn = classifyParts(template).filter(isRedrawn);
      if (redrawn.some((part) => !mandatoryProtagonistSkips.has(part.regionName))) {
        freeCtx = { skipRegions: mandatoryProtagonistSkips };
      } else if (allDeadRegions.size) {
        freeCtx = { skipRegions: allDeadRegions };
      }
    }
  }
  const loadedForViews = await loadTemplateForReskin(template);
  const vgAnalysis = viewGroupsOfDoc(template, skelDoc, loadedForViews.originals);
  const regionViewMeta = new Map<string, { viewGroupId: string; view: TemplatePartView }>();
  if (vgAnalysis.majorViewGroups.length >= 2) {
    for (const [rName, gid] of Object.entries(vgAnalysis.regionToViewGroupId)) {
      const v = vgAnalysis.regionToView[rName];
      if (gid && v) regionViewMeta.set(rName, { viewGroupId: gid, view: v });
    }
  }
  if (regionViewMeta.size > 0) {
    freeCtx = { ...(freeCtx ?? {}), regionViewMeta };
  }
  const prepared = await prepareRun(template, reference, outlines, avoid, true, undefined, mode, freeCtx);
  let activeSheetViewMeta = prepared.sheetViewMeta ? [...prepared.sheetViewMeta] : [];
  const sheetBgHex = prepared.sheets[0]?.backgroundColor ?? '#22cc44';
  const customOverrides = mode === 'free' && record.customSheetPartOverrides && Object.keys(record.customSheetPartOverrides).length > 0
    ? await loadCustomSheetPartOverrides(record)
    : new Map<string, RgbaImage>();
  const customBoxes = mode === 'free' ? (record.customSheetPartBoxes ?? {}) : {};

  const templateSlotParts = new Map<string, RgbaImage>();
  const slotPlacements = new Map<string, PartPlacement>();
  for (const part of prepared.parts.filter(isRedrawn)) {
    const orig = prepared.templateOriginals.get(part.regionName)!;
    templateSlotParts.set(part.regionName, laidOutOriginal(prepared, part.regionName));
    slotPlacements.set(part.regionName, placementOf(prepared, part.regionName) ?? { width: orig.width, height: orig.height, offsetX: 0, offsetY: 0 });
  }
  const baseProtagonistPlacements = new Map(slotPlacements);
  let protagonistBoxExpanded = false;
  if (mode === 'free') {
    for (const [name, box] of Object.entries(customBoxes)) {
      if (parseVirtualLrRegionName(name) || !prepared.templateOriginals.has(name)) continue;
      const baseOrig = prepared.templateOriginals.get(name)!;
      const basePlace = baseProtagonistPlacements.get(name) ?? { width: baseOrig.width, height: baseOrig.height, offsetX: 0, offsetY: 0 };
      const newPlace: PartPlacement = {
        offsetX: basePlace.offsetX - box.extraPadX,
        offsetY: basePlace.offsetY - box.extraPadY,
        width: box.width,
        height: box.height,
      };
      const laid = layInto(baseOrig, newPlace);
      slotPlacements.set(name, newPlace);
      templateSlotParts.set(name, laid);
      prepared.originals.set(name, laid);
      if (prepared.heads.has(name)) {
        prepared.heads.set(name, newPlace);
      } else {
        prepared.freeParts.set(name, newPlace);
        prepared.placeholders.add(name);
      }
      protagonistBoxExpanded = true;
    }
  }
  const hasPrecomputedDecomposed = Boolean(
    mode === 'free' && freeCtx && 'decomposedPoseParts' in freeCtx && (freeCtx as FreeModeContext).decomposedPoseParts.size > 0,
  );
  const decomposedPosePartsRaw = hasPrecomputedDecomposed
    ? (freeCtx as FreeModeContext).decomposedPoseParts
    : record.pose != null
      ? await decomposePoseForRecord(record, template, prepared.templateOriginals, slotPlacements)
      : new Map<string, RgbaImage>();
  const decomposedPoseParts = new Map(decomposedPosePartsRaw);
  if (hasPrecomputedDecomposed && vgAnalysis.majorViewGroups.length >= 2 && record.viewPoses) {
    const rigProfileForViews = rigProfileWithViewGroupsOfDoc(template, skelDoc, prepared.templateOriginals);
    const gripHandsForViews = (freeCtx as FreeModeContext | undefined)?.gripHandRegions;
    const absorbedForViews = record.slotAlignment?.absorptions.length
      ? new Set(record.slotAlignment.absorptions.map((a) => a.hostRegion))
      : undefined;
    await decomposeSecondaryViewsForRecord({
      record,
      template,
      doc: skelDoc,
      rigProfile: rigProfileForViews,
      vgAnalysis,
      templateOriginals: prepared.templateOriginals,
      placements: slotPlacements,
      baseDecomposed: decomposedPoseParts,
      gripHandRegions: gripHandsForViews,
      absorbedRegions: absorbedForViews,
    });
  }
  if (mode === 'free' && protagonistBoxExpanded) {
    for (const [name] of Object.entries(customBoxes)) {
      if (parseVirtualLrRegionName(name) || customOverrides.has(name)) continue;
      const curImg = decomposedPoseParts.get(name);
      const basePlace = baseProtagonistPlacements.get(name);
      const newPlace = slotPlacements.get(name);
      if (curImg && basePlace && newPlace) {
        if (hasPrecomputedDecomposed) {
          decomposedPoseParts.set(name, padDecomposedImageToExpandedBox(curImg, basePlace, newPlace));
        } else if (curImg.width !== newPlace.width || curImg.height !== newPlace.height) {
          decomposedPoseParts.set(name, resizeRgba(curImg, newPlace.width, newPlace.height));
        }
      }
    }
  }
  const customOverrideRegions = new Set<string>();
  if (mode === 'free' && customOverrides.size > 0) {
    for (const [regionName, overrideImg] of customOverrides) {
      customOverrideRegions.add(regionName);
      if (parseVirtualLrRegionName(regionName)) continue;
      const targetPlace = slotPlacements.get(regionName);
      const fittedOverride = targetPlace
        ? fitOverrideImageToSlotBox(overrideImg, targetPlace, baseProtagonistPlacements.get(regionName))
        : overrideImg;
      decomposedPoseParts.set(regionName, fittedOverride);
    }
  }
  if (mode === 'free') {
    if (protagonistBoxExpanded) {
      const protagonistSheetParts = prepared.parts.filter(
        (part) => isRedrawn(part) && !freeCtx?.skipRegions?.has(part.regionName),
      );
      if (protagonistSheetParts.length > 0) {
        const expandedSizes = protagonistSheetParts.map((part) => {
          const boxImg = templateSlotParts.get(part.regionName) ?? prepared.originals.get(part.regionName)!;
          return {
            regionName: part.regionName,
            width: boxImg.width,
            height: boxImg.height,
            weapon: part.lane === 'weapon',
          };
        });
        const expandedOpts = {
          ...(freeCtx?.labels?.size ? { labels: freeCtx.labels, labelBand: LABEL_BAND_PX } : {}),
          minShortSide: FREE_MIN_SHORT_SIDE,
          minScale: FREE_MIN_SCALE,
          maxSlotsPerSheet: FREE_MAX_SLOTS_PER_SHEET,
        };
        if (regionViewMeta.size > 0) {
          const grouped = planSheetsByViewGroup(
            expandedSizes,
            sheetBgHex,
            freeSheetMaxCount(protagonistSheetParts.length, FREE_MAX_SLOTS_PER_SHEET),
            expandedOpts,
            regionViewMeta,
          );
          prepared.sheets = grouped.map((g) => g.plan);
          prepared.sheetViewMeta = grouped.map((g) => ({ viewGroupId: g.viewGroupId, viewKind: g.viewKind }));
          activeSheetViewMeta = [...prepared.sheetViewMeta];
        } else {
          prepared.sheets = planSheets(
            expandedSizes,
            sheetBgHex,
            freeSheetMaxCount(protagonistSheetParts.length, FREE_MAX_SLOTS_PER_SHEET),
            expandedOpts,
          );
        }
      }
    }
    const gripHands = (freeCtx as FreeModeContext | undefined)?.gripHandRegions ?? new Set<string>();
    const gripGuideParts = new Map<string, RgbaImage>();
    for (const headRegion of prepared.heads.keys()) prepared.placeholders.add(headRegion);
    for (const [regionName, decomposedImg] of decomposedPoseParts) {
      if ((prepared.freeParts.has(regionName) && (!gripHands.has(regionName) || customOverrideRegions.has(regionName))) || prepared.heads.has(regionName)) {
        prepared.pictures.set(regionName, decomposedImg);
      }
    }
    for (const regionName of gripHands) {
      if (customOverrideRegions.has(regionName)) continue;
      const tplSlot = templateSlotParts.get(regionName);
      if (tplSlot) gripGuideParts.set(regionName, tplSlot);
    }
    prepared.sheetImages = prepared.sheets.map((plan) => (
      renderPureSilhouetteSheet(
        plan,
        decomposedPoseParts.size > 0 ? decomposedPoseParts : templateSlotParts,
        { fallbackParts: templateSlotParts, labels: freeCtx?.labels, gripGuideParts },
      )
    ));
  }
  const waveGroup = nextSheetWaveGroup(record.requests);
  const pictures: Array<[string, Blob | null]> = [];
  const phantomUvPrefix = phantomUvBlobKey(record.runId, '');
  for (const existingKey of await listBlobKeys(record.runId)) {
    if (existingKey.startsWith(phantomUvPrefix)) pictures.push([existingKey, null]);
  }

  // Optional Stage 4 `LRshare` virtual slot expansion (`${regionName}__LR_L`, `${regionName}__LR_R`) when `sharedLRPolicy === 'auto_dna'`.
  let activeProtagonistSheets = prepared.sheets;
  let activeProtagonistSheetImages = prepared.sheetImages;
  const virtualLrLookup = new Map<string, { baseRegion: string; side: 'L' | 'R' }>();

  if (runConfig.sharedLRPolicy === 'auto_dna' && dna.sharedLrPairs.some((p) => p.splitByDefault)) {
    const activeSheetRegionOrder = prepared.sheets.flatMap((s) => s.slots.map((sl) => sl.regionName));
    const partByRegion = new Map(prepared.parts.map((p) => [p.regionName, p]));
    const orderedParts = activeSheetRegionOrder
      .map((rName) => partByRegion.get(rName))
      .filter((p): p is NonNullable<typeof p> => Boolean(p));
    const lrExpanded = expandedLrLayoutOf(dna, orderedParts, 'auto_dna', {
      baseLabels: freeCtx?.labels,
      originals: templateSlotParts,
      placements: slotPlacements,
    });
    if (lrExpanded.splitRegionCount > 0) {
      for (const [virtualName, meta] of lrExpanded.virtualToPair) {
        virtualLrLookup.set(virtualName, {
          baseRegion: meta.regionName,
          side: meta.side === 'left' ? 'L' : 'R',
        });
        const baseTplOrig = prepared.templateOriginals.get(meta.regionName);
        if (baseTplOrig) prepared.templateOriginals.set(virtualName, baseTplOrig);
        const basePlace = slotPlacements.get(meta.regionName)
          ?? prepared.freeParts.get(meta.regionName)
          ?? (baseTplOrig ? { offsetX: 0, offsetY: 0, width: baseTplOrig.width, height: baseTplOrig.height } : undefined);
        const baseDecomp = decomposedPoseParts.get(meta.regionName);
        const vBox = mode === 'free' ? customBoxes[virtualName] : undefined;
        if (vBox && baseTplOrig && basePlace) {
          const vPlace: PartPlacement = {
            offsetX: basePlace.offsetX - vBox.extraPadX,
            offsetY: basePlace.offsetY - vBox.extraPadY,
            width: vBox.width,
            height: vBox.height,
          };
          const vLaid = layInto(baseTplOrig, vPlace);
          slotPlacements.set(virtualName, vPlace);
          templateSlotParts.set(virtualName, vLaid);
          prepared.originals.set(virtualName, vLaid);
          prepared.freeParts.set(virtualName, vPlace);
          prepared.placeholders.add(virtualName);
          if (customOverrides.has(virtualName)) {
            const fittedV = fitOverrideImageToSlotBox(customOverrides.get(virtualName)!, vPlace, basePlace);
            decomposedPoseParts.set(virtualName, fittedV);
            prepared.pictures.set(virtualName, fittedV);
          } else if (baseDecomp) {
            const paddedV = padDecomposedImageToExpandedBox(baseDecomp, basePlace, vPlace);
            decomposedPoseParts.set(virtualName, paddedV);
            prepared.pictures.set(virtualName, paddedV);
          }
        } else {
          const baseTpl = templateSlotParts.get(meta.regionName);
          if (baseTpl) templateSlotParts.set(virtualName, baseTpl);
          const baseFree = prepared.freeParts.get(meta.regionName);
          if (baseFree) prepared.freeParts.set(virtualName, { ...baseFree });
          if (basePlace) slotPlacements.set(virtualName, { ...basePlace });
          const baseOrig = prepared.originals.get(meta.regionName);
          if (baseOrig) prepared.originals.set(virtualName, baseOrig);
          if (prepared.placeholders.has(meta.regionName)) prepared.placeholders.add(virtualName);
          if (mode === 'free' && customOverrides.has(virtualName)) {
            const fittedV = basePlace
              ? fitOverrideImageToSlotBox(customOverrides.get(virtualName)!, basePlace)
              : customOverrides.get(virtualName)!;
            decomposedPoseParts.set(virtualName, fittedV);
            prepared.pictures.set(virtualName, fittedV);
          } else if (baseDecomp) {
            decomposedPoseParts.set(virtualName, baseDecomp);
          }
        }
      }
      const lrSizes = lrExpanded.parts.map((vp) => {
        const boxImg = templateSlotParts.get(vp.regionName) ?? prepared.originals.get(vp.sourceRegionName)!;
        return {
          regionName: vp.regionName,
          width: boxImg.width,
          height: boxImg.height,
          weapon: vp.lane === 'weapon',
        };
      });
      const lrSheetOpts = mode === 'free'
        ? {
            labels: lrExpanded.labels,
            labelBand: LABEL_BAND_PX,
            minShortSide: FREE_MIN_SHORT_SIDE,
            minScale: FREE_MIN_SCALE,
            maxSlotsPerSheet: FREE_MAX_SLOTS_PER_SHEET,
          }
        : { labels: lrExpanded.labels, labelBand: LABEL_BAND_PX };
      if (regionViewMeta.size > 0) {
        const lrViewMeta = new Map(regionViewMeta);
        for (const vp of lrExpanded.parts) {
          const baseMeta = regionViewMeta.get(vp.sourceRegionName);
          if (baseMeta) lrViewMeta.set(vp.regionName, baseMeta);
        }
        const grouped = planSheetsByViewGroup(
          lrSizes,
          sheetBgHex,
          mode === 'free' ? freeSheetMaxCount(lrSizes.length, FREE_MAX_SLOTS_PER_SHEET) : SHEET_MAX_COUNT,
          lrSheetOpts,
          lrViewMeta,
        );
        activeProtagonistSheets = grouped.map((g) => g.plan);
        prepared.sheetViewMeta = grouped.map((g) => ({ viewGroupId: g.viewGroupId, viewKind: g.viewKind }));
        activeSheetViewMeta = [...prepared.sheetViewMeta];
      } else {
        activeProtagonistSheets = planSheets(
          lrSizes,
          sheetBgHex,
          mode === 'free' ? freeSheetMaxCount(lrSizes.length, FREE_MAX_SLOTS_PER_SHEET) : SHEET_MAX_COUNT,
          lrSheetOpts,
        );
      }
      if (mode === 'free') {
        const gripHands = (freeCtx as FreeModeContext | undefined)?.gripHandRegions ?? new Set<string>();
        const gripGuideParts = new Map<string, RgbaImage>();
        for (const regionName of gripHands) {
          if (customOverrideRegions.has(regionName)) continue;
          const tplSlot = templateSlotParts.get(regionName);
          if (tplSlot) gripGuideParts.set(regionName, tplSlot);
        }
        activeProtagonistSheetImages = activeProtagonistSheets.map((plan) =>
          renderPureSilhouetteSheet(
            plan,
            decomposedPoseParts.size > 0 ? decomposedPoseParts : templateSlotParts,
            { fallbackParts: templateSlotParts, labels: lrExpanded.labels, gripGuideParts },
          ),
        );
      } else {
        const shown = new Map([...prepared.originals, ...prepared.pictures, ...templateSlotParts]);
        activeProtagonistSheetImages = activeProtagonistSheets.map((plan) =>
          renderSheet(plan, shown, prepared.placeholders),
        );
      }
      prepared.sheets = activeProtagonistSheets;
      prepared.sheetImages = activeProtagonistSheetImages;
    }
  }

  const base = record.requests.length;
  for (let index = 0; index < activeProtagonistSheets.length; index += 1) {
    if (index > 0 && typeof window !== 'undefined') {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    const plan = activeProtagonistSheets[index];
    const reqIdx = base + index;
    pictures.push([blobKey.sheet(record.runId, reqIdx), pngBlob(activeProtagonistSheetImages[index])]);
    pictures.push([sheetTemplateBlobKey(record.runId, reqIdx), pngBlob(renderTransparentPartsSheet(plan, templateSlotParts))]);
    pictures.push([
      sheetPoseBlobKey(record.runId, reqIdx),
      decomposedPoseParts.size > 0 ? pngBlob(renderTransparentPartsSheet(plan, decomposedPoseParts)) : null,
    ]);
  }
  record.requests.push(...activeProtagonistSheets.map((plan, sheetOffset) => {
    const slotNames = plan.slots.map((slot) => slot.regionName);
    const freeEntries = mode === 'free' ? slotNames.filter((name) => prepared.freeParts.has(name)).map((name) => [name, prepared.freeParts.get(name)!] as const) : [];
    const hasRoutedCloth = mode === 'free' && routedClothRegions.size > 0 && slotNames.some((name) => {
      const baseName = virtualLrLookup.get(name)?.baseRegion ?? name;
      return routedClothRegions.has(baseName) && prepared.freeParts.has(name);
    });
    const lrEntries = slotNames
      .filter((name) => virtualLrLookup.has(name))
      .map((name) => [name, virtualLrLookup.get(name)!] as const);
    const outlineMeta = requestOutlineMeta(record, prepared, slotNames);
    const expandedHeadPlacements = mode === 'free'
      ? slotNames.filter((name) => prepared.heads.has(name) && Boolean(customBoxes[name])).map((name) => [name, prepared.heads.get(name)!] as const)
      : [];
    const mergedPlacements = (outlineMeta.placements || expandedHeadPlacements.length)
      ? { ...(outlineMeta.placements ?? {}), ...Object.fromEntries(expandedHeadPlacements) }
      : undefined;
    const viewMeta = activeSheetViewMeta[sheetOffset];
    return {
      ...newRequest('sheet', waveGroup, plan, ''), heads: true, sheetLayoutRules: SHEET_LAYOUT_RULES,
      ...(mode === 'free' ? { partMode: 'free' as const } : {}),
      ...(viewMeta?.viewGroupId && viewMeta?.viewKind ? { viewGroupId: viewMeta.viewGroupId, viewKind: viewMeta.viewKind } : {}),
      ...(freeEntries.length ? { freeParts: Object.fromEntries(freeEntries) } : {}),
      ...(lrEntries.length ? { virtualLrMap: Object.fromEntries(lrEntries) } : {}),
      ...(hasRoutedCloth ? { clothChainRouted: true } : {}),
      ...(sheetOffset === 0 && record.autoHiddenRegions?.length ? { absentRegions: [...record.autoHiddenRegions] } : {}),
      ...outlineMeta,
      ...(mergedPlacements ? { placements: mergedPlacements } : {}),
    };
  }));

  // Optional Stage 4/5 Companion & Phantom 2D Hybrid Split tracks when `companionPolicies` has `'redesign'` entries.
  let allOriginalsCache: Map<string, RgbaImage> | null = null;
  const loadAllOriginals = async (): Promise<Map<string, RgbaImage>> => {
    if (!allOriginalsCache) {
      const loadedAll = await loadTemplateForReskin(template);
      allOriginalsCache = allTemplateOriginalsOf(template, loadedAll);
    }
    return allOriginalsCache;
  };

  let actualCompletionRegions: string[] = [];
  if (Object.values(runConfig.companionPolicies).some((policy) => policy === 'redesign')) {
    const allOriginals = await loadAllOriginals();
    const companionPoseImages = new Map<string, RgbaImage>();
    for (const comp of dna.companions) {
      if (runConfig.companionPolicies[comp.assetId] !== 'redesign') continue;
      const storedIdx = record.companionPoses?.[comp.assetId];
      const compPoseIdx = (
        storedIdx !== undefined
        && record.requests[storedIdx]?.kind === 'pose'
        && record.requests[storedIdx]?.trackRole === 'companion-pose'
        && record.requests[storedIdx]?.status === 'received'
      )
        ? storedIdx
        : latestCompanionPose(record.requests, record.design, comp.assetId);
      if (compPoseIdx === null || compPoseIdx === undefined) continue;
      const compPoseFile = await poseBlob(record, compPoseIdx);
      if (!compPoseFile) continue;
      const rawCompPose = await decodeResult(compPoseFile).catch(() => null);
      if (!rawCompPose) continue;
      const bgColor = record.requests[compPoseIdx]?.plan.backgroundColor ?? sheetBgHex;
      const mattedCompPose = await matteCompanionPoseImage(rawCompPose, bgColor);
      companionPoseImages.set(comp.assetId, mattedCompPose);
      if (record.companionPoses?.[comp.assetId] !== compPoseIdx) {
        record.companionPoses = { ...(record.companionPoses ?? {}), [comp.assetId]: compPoseIdx };
      }
    }
    const paletteImgs = await loadTargetPaletteImages(record, reference);
    const targetPalette = extractDominantOklchPalette([...paletteImgs, ...avoid]);
    const companionPalettes = new Map<string, ReturnType<typeof extractDominantOklchPalette>>();
    for (const assetId of record.companionReferenceAssetIds ?? []) {
      const compRefBlob = await getBlob(blobKey.companionReference(record.runId, assetId));
      if (compRefBlob) {
        const decodedComp = decodePng(await bytesOf(compRefBlob));
        companionPalettes.set(assetId, extractDominantOklchPalette([decodedComp]));
      }
    }
    const tracks = planCompanionAndPhantomTracks({
      template,
      doc: skelDoc,
      dna,
      config: runConfig,
      originals: allOriginals,
      companionPoseImages,
      targetPalette,
      companionPalettes,
      backgroundColor: sheetBgHex,
      customSlotLabels: record.customSlotLabels,
    });
    actualCompletionRegions = tracks.actualCompletionRegions;

    for (const { assetId, split } of tracks.phantomSplits) {
      const phantomComp = dna.companions.find((c) => c.assetId === assetId && c.kind === 'phantom_avatar');
      for (const rName of phantomComp?.regions ?? split.phantomRegions) {
        if (!split.readyTextures.has(rName)) {
          pictures.push([phantomUvBlobKey(record.runId, rName), null]);
        }
      }
      for (const [rName, tex] of split.readyTextures) {
        pictures.push([phantomUvBlobKey(record.runId, rName), pngBlob(tex)]);
        const prevPick = record.picks[rName];
        if (prevPick !== undefined && prevPick !== ORIGINAL_VERSION) {
          const prevReq = record.requests[prevPick];
          const isSyntheticAutoUvBatch = prevReq?.kind === 'repaint'
            && prevReq.uploaded === true
            && prevReq.trackRole === 'phantom-completion'
            && prevReq.plan.sheetIndex === -1;
          if (prevReq?.kind === 'sheet' || isSyntheticAutoUvBatch) {
            delete record.picks[rName];
          }
        }
      }
      const baseCompletionPlacements = new Map<string, PartPlacement>();
      const completionLabels = new Map<string, string>();
      for (const sh of split.completionSheets) {
        for (const sl of sh.slots) {
          if (sl.label) completionLabels.set(sl.regionName, sl.label);
        }
      }
      if (record.customSlotLabels) {
        for (const rName of split.completionRegions) {
          const cleanLbl = sanitizeSlotLabel(record.customSlotLabels[rName] ?? '');
          if (cleanLbl) completionLabels.set(rName, cleanLbl);
        }
      }
      let anyCompletionBoxExpanded = false;
      if (mode === 'free') {
        for (const regionName of split.completionRegions) {
          const orig = allOriginals.get(regionName);
          const basePlace = split.completionPlacements[regionName]
            ?? (orig ? { offsetX: 0, offsetY: 0, width: orig.width, height: orig.height } : undefined);
          if (basePlace) baseCompletionPlacements.set(regionName, { ...basePlace });
          const box = customBoxes[regionName];
          if (box && basePlace) {
            split.completionPlacements[regionName] = {
              offsetX: basePlace.offsetX - box.extraPadX,
              offsetY: basePlace.offsetY - box.extraPadY,
              width: box.width,
              height: box.height,
            };
            anyCompletionBoxExpanded = true;
          }
        }
        if (anyCompletionBoxExpanded && split.completionRegions.length > 0) {
          const completionSizes = split.completionRegions.flatMap((regionName) => {
            const orig = allOriginals.get(regionName);
            const place = split.completionPlacements[regionName]
              ?? (orig ? { offsetX: 0, offsetY: 0, width: orig.width, height: orig.height } : undefined);
            return place ? [{ regionName, width: place.width, height: place.height }] : [];
          });
          const compBg = split.completionSheets[0]?.backgroundColor ?? sheetBgHex;
          split.completionSheets = planSheets(
            completionSizes,
            compBg,
            freeSheetMaxCount(completionSizes.length, FREE_MAX_SLOTS_PER_SHEET),
            {
              ...(completionLabels.size ? { labels: completionLabels, labelBand: LABEL_BAND_PX } : {}),
              minShortSide: FREE_MIN_SHORT_SIDE,
              minScale: FREE_MIN_SCALE,
              maxSlotsPerSheet: FREE_MAX_SLOTS_PER_SHEET,
            },
          );
        }
      }
      for (const plan of split.completionSheets) {
        const reqIdx = record.requests.length;
        const templateSlotMap = new Map<string, RgbaImage>();
        const silhouetteSlotMap = new Map<string, RgbaImage>();
        const freeEntries: Array<[string, PartPlacement]> = [];
        for (const slot of plan.slots) {
          const orig = allOriginals.get(slot.regionName);
          const place = split.completionPlacements[slot.regionName]
            ?? (orig ? { offsetX: 0, offsetY: 0, width: orig.width, height: orig.height } : undefined);
          if (orig && place) {
            const tplLaid = layInto(orig, place);
            templateSlotMap.set(slot.regionName, tplLaid);
            const overrideImg = mode === 'free' ? customOverrides.get(slot.regionName) : undefined;
            silhouetteSlotMap.set(
              slot.regionName,
              overrideImg
                ? fitOverrideImageToSlotBox(overrideImg, place, baseCompletionPlacements.get(slot.regionName))
                : tplLaid,
            );
            freeEntries.push([slot.regionName, place]);
          } else if (orig) {
            templateSlotMap.set(slot.regionName, orig);
            const overrideImg = mode === 'free' ? customOverrides.get(slot.regionName) : undefined;
            silhouetteSlotMap.set(
              slot.regionName,
              overrideImg ? resizeRgba(overrideImg, orig.width, orig.height) : orig,
            );
          }
        }
        const sheetImg = renderPureSilhouetteSheet(plan, silhouetteSlotMap, {
          fallbackParts: templateSlotMap,
          ...(completionLabels.size ? { labels: completionLabels } : {}),
        });
        pictures.push([blobKey.sheet(record.runId, reqIdx), pngBlob(sheetImg)]);
        pictures.push([sheetTemplateBlobKey(record.runId, reqIdx), pngBlob(renderTransparentPartsSheet(plan, templateSlotMap))]);
        record.requests.push({
          ...newRequest('sheet', waveGroup, plan, ''),
          sheetLayoutRules: SHEET_LAYOUT_RULES,
          partMode: 'free',
          trackRole: 'phantom-completion',
          trackEntityId: assetId,
          ...(freeEntries.length ? { freeParts: Object.fromEntries(freeEntries) } : {}),
        });
      }
    }

    for (const { assetId, kind: compKind, planned } of tracks.companionSheets) {
      const sheetTrackRole = compKind === 'phantom_avatar' ? 'phantom-completion' : 'companion-sheet';
      const baseCompanionPlacements = new Map<string, PartPlacement>();
      let anyCompBoxExpanded = false;
      if (mode === 'free') {
        for (const regionName of planned.includedRegions) {
          const orig = allOriginals.get(regionName);
          const basePlace = planned.placements.get(regionName)
            ?? (orig ? { offsetX: 0, offsetY: 0, width: orig.width, height: orig.height } : undefined);
          if (basePlace) baseCompanionPlacements.set(regionName, { ...basePlace });
          const box = customBoxes[regionName];
          if (box && basePlace) {
            planned.placements.set(regionName, {
              offsetX: basePlace.offsetX - box.extraPadX,
              offsetY: basePlace.offsetY - box.extraPadY,
              width: box.width,
              height: box.height,
            });
            anyCompBoxExpanded = true;
          }
        }
        if (anyCompBoxExpanded && planned.includedRegions.length > 0) {
          const compSizes = planned.includedRegions.flatMap((regionName) => {
            const orig = allOriginals.get(regionName);
            const place = planned.placements.get(regionName)
              ?? (orig ? { offsetX: 0, offsetY: 0, width: orig.width, height: orig.height } : undefined);
            return place ? [{ regionName, width: place.width, height: place.height }] : [];
          });
          const compBg = planned.sheets[0]?.backgroundColor ?? sheetBgHex;
          planned.sheets = planSheets(
            compSizes,
            compBg,
            freeSheetMaxCount(compSizes.length, FREE_MAX_SLOTS_PER_SHEET),
            {
              ...(planned.labels.size ? { labels: planned.labels, labelBand: LABEL_BAND_PX } : {}),
              minShortSide: FREE_MIN_SHORT_SIDE,
              minScale: FREE_MIN_SCALE,
              maxSlotsPerSheet: FREE_MAX_SLOTS_PER_SHEET,
            },
          );
        }
      }
      for (const plan of planned.sheets) {
        const reqIdx = record.requests.length;
        const templateSlotMap = new Map<string, RgbaImage>();
        const silhouetteSlotMap = new Map<string, RgbaImage>();
        const freeEntries: Array<[string, PartPlacement]> = [];
        for (const slot of plan.slots) {
          const orig = allOriginals.get(slot.regionName);
          const place = planned.placements.get(slot.regionName);
          if (orig && place) {
            const tplLaid = layInto(orig, place);
            templateSlotMap.set(slot.regionName, tplLaid);
            const overrideImg = mode === 'free' ? customOverrides.get(slot.regionName) : undefined;
            silhouetteSlotMap.set(
              slot.regionName,
              overrideImg
                ? fitOverrideImageToSlotBox(overrideImg, place, baseCompanionPlacements.get(slot.regionName))
                : tplLaid,
            );
            if (mode === 'free') freeEntries.push([slot.regionName, place]);
          } else if (orig) {
            templateSlotMap.set(slot.regionName, orig);
            const overrideImg = mode === 'free' ? customOverrides.get(slot.regionName) : undefined;
            silhouetteSlotMap.set(
              slot.regionName,
              overrideImg ? resizeRgba(overrideImg, orig.width, orig.height) : orig,
            );
          }
        }
        const sheetImg = mode === 'free'
          ? renderPureSilhouetteSheet(plan, silhouetteSlotMap, { fallbackParts: templateSlotMap, labels: planned.labels })
          : renderSheet(plan, templateSlotMap);
        pictures.push([blobKey.sheet(record.runId, reqIdx), pngBlob(sheetImg)]);
        pictures.push([sheetTemplateBlobKey(record.runId, reqIdx), pngBlob(renderTransparentPartsSheet(plan, templateSlotMap))]);
        record.requests.push({
          ...newRequest('sheet', waveGroup, plan, ''),
          sheetLayoutRules: SHEET_LAYOUT_RULES,
          ...(mode === 'free' ? { partMode: 'free' as const } : {}),
          trackRole: sheetTrackRole,
          trackEntityId: assetId,
          ...(freeEntries.length ? { freeParts: Object.fromEntries(freeEntries) } : {}),
        });
      }
    }
  }

  // Dedicated rigid weapon canvas requests (`custom_ref` with uploaded weapon OR `auto_theme` without uploaded weapon!).
  let weaponOriginal = target ? prepared.templateOriginals.get(target.regionName) : undefined;
  if (target && !weaponOriginal) {
    const allOriginals = await loadAllOriginals();
    weaponOriginal = allOriginals.get(target.regionName);
  }
  if (target && weaponOriginal) {
    const plan = await weaponCanvasOf(template, target, weaponOriginal, sheetBgHex);
    pictures.push([blobKey.sheet(record.runId, record.requests.length), pngBlob(renderWeaponCanvas(plan, weaponOriginal))]);
    record.requests.push(newRequest('weapon', waveGroup, plan, ''));
  } else if (!target && effectiveWeaponActive) {
    const allOriginals = await loadAllOriginals();
    const multiPlans = await multiWeaponPlansOf(template, skelDoc, dna, runConfig, allOriginals, sheetBgHex);
    if (multiPlans && multiPlans.rigidUnitPlans.length > 0) {
      for (const unitPlan of multiPlans.rigidUnitPlans) {
        pictures.push([blobKey.sheet(record.runId, record.requests.length), pngBlob(unitPlan.canvas)]);
        record.requests.push({
          ...newRequest('weapon', waveGroup, unitPlan.plan, ''),
          trackRole: 'multi-weapon',
          weaponGroupId: unitPlan.groupId,
        });
      }
    }
  }

  // Freeze Stage B `FrozenExecutionPlan` summary on `record.executionPlan`.
  try {
    const { prePlan } = await compileRunPreExecutionPlan(record, template, skelDoc, sheetBgHex);
    const frozenPlan = freezeRunPostPosePlan(record, prePlan, actualCompletionRegions);
    record.executionPlan = summarizeExecutionPlan(frozenPlan);
  } catch { /* non-fatal on synthetic fixtures */ }

  record.sheetCount = record.requests.filter((r) => r.kind === 'sheet' && r.group === waveGroup).length;
  record.status = 'waiting'; record.checkpoint = 'sheets';
  const mergedBlobs = [...new Map<string, Blob | null>([...await staleSheets(record), ...pictures]).entries()];
  await persistRunWith(record, mergedBlobs);
  poseAuditCache.delete(record.runId);
  if (!isDeleted(record.runId)) preparedCache.set(record.runId, { key: outlinesKey(record), prepared: Promise.resolve(prepared) });
}

/** Pictures of parts sheets the run no longer has a request for, to be deleted. */
export async function staleSheets(record: ReskinRunRecord): Promise<Array<[string, null]>> {
  const prefixes = [
    blobKey.sheet(record.runId, 0).slice(0, -1),
    sheetTemplateBlobKey(record.runId, 0).slice(0, -1),
    sheetPoseBlobKey(record.runId, 0).slice(0, -1),
  ];
  return (await listBlobKeys(record.runId))
    .filter((key) => prefixes.some((prefix) => key.startsWith(prefix) && Number(key.slice(prefix.length)) >= record.requests.length))
    .map((key) => [key, null]);
}

/** A design or pose request's wording: the user's note for the whole run, non-weapon changes kept from the design sheet, and this redraw's change note. */
export const earlyPrompt = (step: EarlyStep, userPrompt: string, note: string, designNote: string): string => (
  buildEarlyUserPrompt(step, userPrompt, note, designNote)
);

export type EarlyStep = 'design' | 'pose';
/** What one early step draws from: the offline stand-in, and the pictures a real request sends. */
export type EarlyInputs = {
  outputKind?: ReskinOutputKind;
  extraPrompt?: string;
  customPromptOverride?: string | null;
  fake: (plan: SheetPlan) => Promise<RgbaImage>;
  references: () => Promise<WorkflowReferenceInput[]>;
};

/**
 * The design or pose step: sends all newly queued `status === 'pending'` requests in the batch (fail-cancelling only
 * stale interrupted requests strictly older than `batchStartIndex`), building per-request `EarlyInputs` for multi-track poses!
 */
export async function sendEarlyStep(
  step: EarlyStep,
  runId: string,
  choice: ReskinModelChoice | null,
  onProgress: ReskinProgress,
  deps: ReskinServiceDeps,
  inputsOf: (record: ReskinRunRecord, request: ReskinRequest, index: number) => Promise<EarlyInputs>,
  customPrompt?: string | null,
  batchStartIndex?: number,
): Promise<ReskinRunRecord> {
  const locked = await withRunLock(runId, async () => {
    const record = await requireRun(runId);
    if (active.has(runId) || record.status !== 'waiting' || record.checkpoint !== step) throw notReady();
    if (!record.fake && (!choice || !isReskinModel(choice))) throw new Error('RESKIN_MODEL_UNSUPPORTED');
    active.add(runId);
    try {
      record.status = 'generating'; record.errorCode = null; await persistRun(record);
      // Only requests queued in the current batch (or the single newest unsent request when `batchStartIndex` is omitted) are sent;
      // stale pending leftovers from an interrupted session before `batchStartIndex` are marked failed.
      const unsent = record.requests.map((request, index) => ({ request, index })).filter(({ request }) => request.kind === step && request.status === 'pending');
      const staleCutoff = batchStartIndex !== undefined
        ? batchStartIndex
        : (unsent.at(-1)?.index ?? record.requests.length);
      for (const { request, index } of unsent) {
        if (index < staleCutoff && !request.operationId) {
          request.status = 'failed';
          request.errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND';
        }
      }
      const pending = unsent.filter(({ request }) => request.status === 'pending');
      for (const [position, { request, index }] of pending.entries()) {
        const inputs = await inputsOf(record, request, index);
        const effectiveCustomPrompt = inputs.customPromptOverride !== undefined ? inputs.customPromptOverride : customPrompt;
        let outcome: Outcome = { outcome: 'received', errorCode: null };
        const detail = { sheet: position + 1, of: pending.length };
        if (cancelRequested.has(runId) || isDeleted(runId)) outcome = { outcome: 'cancelled', errorCode: null };
        else if (record.fake) {
          const fakeBudgetCap = normalizeAutoBudgetCap(record.autoBudgetCap);
          const reservedFake = await reserveBudgetSlot({
            runId,
            ...(record.batchId ? { batchId: record.batchId } : {}),
            requestIndex: index,
            cap: fakeBudgetCap,
            recordRequests: record.requests,
          });
          if (!reservedFake.ok) {
            outcome = { outcome: 'failed', errorCode: reservedFake.errorCode };
          } else {
            let release: (() => void) | null = null;
            try {
              release = await requestConcurrencyPool.acquire({
                key: runId,
                isCancelled: () => cancelRequested.has(runId) || isDeleted(runId),
                onQueued: () => onProgress('queued', detail),
              });
              onProgress('generating', detail);
              try {
                const fakeRefs = await inputs.references();
                const fakeKind = inputs.outputKind ?? `reskin-${step}`;
                const fakeUserPrompt = [earlyPrompt(step, record.userPrompt, request.note, request.design === undefined ? '' : record.requests[request.design].note), inputs.extraPrompt].filter(Boolean).join('\n');
                const trimmedCustom = typeof effectiveCustomPrompt === 'string' ? effectiveCustomPrompt.trim() : '';
                request.finalPrompt = trimmedCustom
                  ? syncReskinPromptBackgroundHex(trimmedCustom, request.plan.backgroundColor)
                  : compileReskinPreviewPrompt({
                    outputKind: fakeKind,
                    roles: fakeRefs.map((r) => r.roles[0] as ReskinReferenceRole),
                    userPrompt: fakeUserPrompt,
                    width: request.plan.width,
                    height: request.plan.height,
                    backgroundColor: request.plan.backgroundColor,
                    stylePresetId: record.stylePresetId,
                    stylePrompt: record.stylePrompt,
                  }).finalPrompt;
              } catch { /* non-fatal in offline fake mode */ }
              await persistBlob(blobKey.result(runId, index), pngBlob(await inputs.fake(request.plan)));
              await markBudgetReservationConsumed({
                reservationId: reservedFake.reservation.reservationId,
                runId,
                requestIndex: index,
              });
            } catch (error) {
              if (error instanceof QueueCancelledError || cancelRequested.has(runId) || isDeleted(runId)) outcome = { outcome: 'cancelled', errorCode: null };
              else throw error;
            } finally { release?.(); }
          }
        } else {
          outcome = await sendRequest(
            record, index, choice!, deps, await inputs.references(),
            [earlyPrompt(step, record.userPrompt, request.note, request.design === undefined ? '' : record.requests[request.design].note), inputs.extraPrompt].filter(Boolean).join('\n'),
            inputs.outputKind ?? `reskin-${step}`,
            (state) => onProgress(state === 'queued' ? 'queued' : 'generating', detail),
            effectiveCustomPrompt,
          );
        }
        if (isDeleted(runId)) return record;
        if (outcome.outcome === 'paused') { record.errorCode = 'RESKIN_RECEIVE_PAUSED'; await persistRun(record); return record; }
        if (outcome.outcome === 'cancelled') {
          // A design sheet or earlier result was already paid for: then only this request is cancelled and the run stays at its step.
          const keep = latestDesign(record.requests) !== null || hasPaidResult(record.requests);
          request.status = 'cancelled'; record.errorCode = null;
          record.status = keep ? 'waiting' : 'cancelled'; record.checkpoint = keep ? step : null;
          await persistRun(record); return record;
        }
        if (outcome.outcome !== 'received') {
          request.status = outcome.outcome === 'unknown' ? 'unknown' : 'failed';
          request.errorCode = outcome.errorCode;
        } else {
          await applyPictureResult(record, index);
          if (request.status === 'received' && request.trackRole === 'companion-pose' && request.trackEntityId) {
            record.companionPoses = { ...(record.companionPoses ?? {}), [request.trackEntityId]: index };
          }
          if (request.status === 'received' && request.kind === 'pose') {
            if (request.multiViewPanels?.length) {
              await ensureMultiViewPanelsSliced(record, index);
              const nextViews: Record<string, number> = { ...(record.viewPoses ?? {}) };
              for (const panel of request.multiViewPanels) {
                nextViews[panel.viewGroupId] = index;
              }
              record.viewPoses = nextViews;
            } else if (request.viewGroupId) {
              record.viewPoses = { ...(record.viewPoses ?? {}), [request.viewGroupId]: index };
            }
          }
        }
        await persistRun(record);
      }
      const failedInBatch = pending.find(({ index }) => record.requests[index]?.status !== 'received');
      const lastFailedReq = failedInBatch ? record.requests[failedInBatch.index] : undefined;
      record.status = 'waiting'; record.checkpoint = step;
      record.errorCode = lastFailedReq ? lastFailedReq.errorCode ?? 'RESKIN_FAILED' : null;
      await persistRun(record);
      onProgress('done');
      return record;
    } catch (error) {
      if (isDeleted(runId) || errorCode(error) === 'RESKIN_RUN_DELETED') return record;
      if (record.requests.some((request) => request.status === 'sent')) { record.errorCode = 'RESKIN_RECEIVE_PAUSED'; await persistRun(record); return record; }
      record.status = 'waiting'; record.checkpoint = step; record.errorCode = errorCode(error); await persistRun(record);
      return record;
    } finally { releaseRun(runId, true); }
  });
  if (!locked.acquired) throw notReady();
  return locked.value;
}

/** The design step: draws the character picture (and the weapon picture / optional extra reference, if any) as a design sheet. */
export async function generateDesign(runId: string, choice: ReskinModelChoice | null, onProgress: ReskinProgress, deps: ReskinServiceDeps = defaultReskinDeps, extraReference?: Blob | null, customPrompt?: string | null): Promise<ReskinRunRecord> {
  return sendEarlyStep('design', runId, choice, onProgress, deps, async (record) => {
    const reference = (await getBlob(blobKey.reference(runId)))!;
    const effectiveWeaponPolicy = record.weaponPolicy ?? record.userConfig?.weaponPolicy ?? (record.hasWeaponReference ? 'custom_ref' : 'keep_original');
    const shouldAttachWeapon = Boolean(record.hasWeaponReference && effectiveWeaponPolicy === 'custom_ref');
    const picture = shouldAttachWeapon ? await getBlob(blobKey.weaponReference(runId)) : null;
    return {
      fake: async (plan) => fakeDesignSheet(decodePng(await bytesOf(reference)), picture ? decodePng(await bytesOf(picture)) : null, plan.backgroundColor),
      references: async () => withoutRepeats([
        await referenceInput('reference', reference, 'reskin-target-character', 'uploaded'),
        ...(picture ? [await referenceInput('weapon-picture', picture, 'reskin-target-weapon', 'uploaded')] : []),
        ...(extraReference ? [await referenceInput('design-reference', extraReference, 'reskin-part-reference', 'uploaded')] : []),
      ]),
    };
  }, customPrompt);
}

/** A run at `step` that may get one more request there. The model is checked before anything is added: a request left pending would be sent with the next one. */
export async function redrawable(step: EarlyStep, runId: string, choice: ReskinModelChoice | null): Promise<ReskinRunRecord> {
  const record = await requireRun(runId);
  if (active.has(runId) || record.status !== 'waiting' || record.checkpoint !== step) throw notReady();
  if (!record.fake && (!choice || !isReskinModel(choice))) throw new Error('RESKIN_MODEL_UNSUPPORTED');
  return record;
}

/** 再画一次 on the design step: one more design request, with the change note and optional reference image, sent right away. */
export async function redrawDesign(runId: string, note: string, choice: ReskinModelChoice | null, onProgress: ReskinProgress, deps: ReskinServiceDeps = defaultReskinDeps, reference?: Blob | null, customPrompt?: string | null): Promise<ReskinRunRecord> {
  await redrawable('design', runId, choice);
  // Checked before anything changes: an unreadable reference sends nothing and leaves the run as it was.
  const extra = reference ? await normalizePicture(reference, 'PART') : null;
  const record = await redrawable('design', runId, choice);
  const previous = record.requests.filter((request) => request.kind === 'design').at(-1);
  let background = previous?.plan.backgroundColor ?? (useStudioGrayCanvas(record) ? STUDIO_MID_GRAY_HEX : '#22cc44');
  if (extra || !previous) {
    const pictures = [decodePng(await bytesOf((await getBlob(blobKey.reference(runId)))!))];
    const weapon = record.hasWeaponReference ? await getBlob(blobKey.weaponReference(runId)) : null;
    if (weapon) pictures.push(decodePng(await bytesOf(weapon)));
    if (extra) pictures.push(decodePng(await bytesOf(extra)));
    background = pickRunBackground(record, pictures);
  }
  record.requests.push(newRequest('design', 0, planDesignRequest(background), note.trim()));
  await persistRun(record);
  return generateDesign(runId, choice, onProgress, deps, extra, customPrompt);
}

/** 直接替换 on the design step: stores the user's own design sheet as a received local version. Sends nothing. */
export async function uploadDesignSheet(runId: string, file: Blob): Promise<ReskinRunRecord> {
  const first = await requireRun(runId);
  if (active.has(runId) || first.status !== 'waiting' || first.checkpoint !== 'design' || isLegacyRun(first)) throw notReady();
  const picture = await normalizePicture(file, 'DESIGN');
  const record = await requireRun(runId);
  if (active.has(runId) || record.status !== 'waiting' || record.checkpoint !== 'design' || isLegacyRun(record)) throw notReady();
  active.add(runId);
  try {
    const bg = pickRunBackground(record, [decodePng(await bytesOf(picture))]);
    const refBlob = await getBlob(blobKey.reference(runId));
    if (refBlob && (await workflowBlobHash(picture)) !== (await workflowBlobHash(refBlob))) {
      record.hasSeparateOriginalCharacter = true;
    }
    const index = record.requests.length;
    record.requests.push({ ...newRequest('design', 0, planDesignRequest(bg), ''), status: 'received', uploaded: true, fromStep: true });
    record.errorCode = null;
    await persistRunWith(record, [[blobKey.result(runId, index), picture]]);
    return record;
  } finally { releaseRun(runId); }
}

/** 再来一次 of a run with design sheets: a new run at the design step with the same pictures, note and design sheets. Sends nothing. */
export async function repeatFromDesign(runId: string): Promise<ReskinRunRecord> {
  const from = await requireRun(runId);
  // Drawn design sheets and those uploaded on the design step (a composer-only upload starts again via takeUploadedPictures).
  const designs = from.requests.flatMap((request, index) => (request.kind === 'design' && request.status === 'received' && (!request.uploaded || request.fromStep) ? [{ request, index }] : []));
  // Design sheets show the character alone, so they also serve the template's current version.
  const template = await findCurrentTemplate(from.templateId) ?? await findRunTemplate(from.templateId, from.templateVersion);
  if (!designs.length) throw notReady();
  if (!template) throw new Error('RESKIN_TEMPLATE_CHANGED');
  const record: ReskinRunRecord = {
    runId: randomRunId(), createdAt: new Date().toISOString(), templateId: from.templateId, templateVersion: template.version, ...namedAfter(template),
    ...(from.skinName ? { skinName: from.skinName } : {}),
    userPrompt: from.userPrompt,
    status: 'waiting', checkpoint: 'design', requests: designs.map(({ request }) => structuredClone(request)), picks: {}, lastRepaint: null, sheetCount: 0,
    warnings: [], suspectRegions: [], errorCode: null, fake: from.fake, remoteModelId: from.remoteModelId, hasWeaponReference: from.hasWeaponReference, weaponBySpan: true, outputScale: templateCanBeSharp(template) ? 2 : 1,
    ...(from.companionReferenceAssetIds?.length ? { companionReferenceAssetIds: [...from.companionReferenceAssetIds] } : {}),
    ...(from.partMode === 'free' ? { partMode: 'free' } : {}),
    ...(from.stylePresetId ? { stylePresetId: from.stylePresetId } : {}),
    ...(from.stylePrompt ? { stylePrompt: from.stylePrompt } : {}),
    ...(from.hasSeparateOriginalCharacter ? { hasSeparateOriginalCharacter: true } : {}),
    ...(from.userConfig ? { userConfig: structuredClone(from.userConfig) } : {}),
    ...(from.weaponPolicy ? { weaponPolicy: from.weaponPolicy } : {}),
    ...(from.companionPolicies ? { companionPolicies: { ...from.companionPolicies } } : {}),
    ...(from.sharedLRPolicy ? { sharedLRPolicy: from.sharedLRPolicy } : {}),
    ...(from.harmonizeEffects !== undefined ? { harmonizeEffects: from.harmonizeEffects } : {}),
    ...(from.autoBudgetCap !== undefined ? { autoBudgetCap: from.autoBudgetCap } : {}),
    ...(from.multiViewPoseMode ? { multiViewPoseMode: from.multiViewPoseMode } : {}),
  };
  try {
    const { prePlan } = await compileRunPreExecutionPlan(record, template);
    record.executionPlan = summarizeExecutionPlan(prePlan);
  } catch { /* non-fatal on synthetic fixtures */ }
  const pictures: Array<[string, Blob]> = [];
  for (const key of [blobKey.reference, blobKey.referenceThumb, blobKey.weaponReference]) { const blob = await getBlob(key(runId)); if (blob) pictures.push([key(record.runId), blob]); }
  for (const assetId of from.companionReferenceAssetIds ?? []) {
    const blob = await getBlob(blobKey.companionReference(runId, assetId));
    if (blob) pictures.push([blobKey.companionReference(record.runId, assetId), blob]);
  }
  for (const [position, { index }] of designs.entries()) { const blob = await getBlob(blobKey.result(runId, index)); if (!blob) throw notReady(); pictures.push([blobKey.result(record.runId, position), blob]); }
  if (!pictures.some(([key]) => key === blobKey.reference(record.runId))) throw notReady();
  await persistRunWith(record, pictures);
  return record;
}

/** 满意，下一步 on the design step: the chosen (default: latest) design sheet stands in for the character from now on; goes on to the pose image. Sends nothing. */
export async function acceptDesign(runId: string, index?: number): Promise<ReskinRunRecord> {
  const record = await requireRun(runId);
  const chosen = index ?? latestDesign(record.requests);
  if (active.has(runId) || record.status !== 'waiting' || record.checkpoint !== 'design' || chosen === null || record.requests[chosen]?.kind !== 'design' || record.requests[chosen].status !== 'received') throw notReady();
  await templateOf(record);
  const hadGenerated = hasCompletedGeneration(record);
  record.design = chosen;
  if (!hadGenerated) {
    record.pose = null;
    record.companionPoses = undefined;
  }
  record.checkpoint = 'pose'; record.errorCode = null;
  await persistRun(record);
  return record;
}

/** Switches a multi-view template's Step 2 pose generation mode between Mode A (`composite` 1536×1024) and `single_front` (1024×1024). Sends nothing. */
export async function setReskinMultiViewPoseMode(
  runId: string,
  mode: 'composite' | 'single_front',
): Promise<ReskinRunRecord> {
  const locked = await withRunLock(runId, async () => {
    const record = await requireRun(runId);
    if (active.has(runId) || record.status !== 'waiting' || record.checkpoint !== 'pose' || isLegacyRun(record)) throw notReady();
    if (record.multiViewPoseMode === mode) return record;
    record.multiViewPoseMode = mode;
    record.errorCode = null;
    await persistRun(record);
    return record;
  });
  if (!locked.acquired) throw notReady();
  return locked.value;
}

/**
 * 生成同姿势图 and 再画一次 on the pose step:
 * - When `targetTrackEntityId` is omitted/null AND no `companion-pose` exists yet for `record.design` (initial `生成同姿势图` or `autoAdvance`):
 *   queues the protagonist `pose` request PLUS one `kind: 'pose', trackRole: 'companion-pose', trackEntityId: comp.assetId`
 *   request for EVERY companion in `dna.companions` whose `runConfig.companionPolicies[comp.assetId] === 'redesign'`!
 * - When `targetTrackEntityId` IS specified (`'protagonist'` or `comp.assetId` from Step 2 UI reroll/edit), or when
 *   companion poses already exist and `targetTrackEntityId` is null: queues & sends ONLY that single track's `pose` request!
 */
export async function drawPose(
  runId: string,
  note: string,
  choice: ReskinModelChoice | null,
  onProgress: ReskinProgress,
  deps: ReskinServiceDeps = defaultReskinDeps,
  reference?: Blob | null,
  customPrompt?: string | null,
  basePoseIndex?: number | null,
  targetTrackEntityId?: string | null,
  customPrompts?: Readonly<Record<string, string>>,
): Promise<ReskinRunRecord> {
  await redrawable('pose', runId, choice);
  const extra = reference ? await normalizePicture(reference, 'PART') : null;
  const record = await redrawable('pose', runId, choice);
  const templateForPlan = await templateOf(record);
  const skelForPlan = readSkel((await spineFilesOf(templateForPlan)).skeletonBytes);
  const planDna = templateDnaOfDoc(templateForPlan, skelForPlan);
  const runConfig = resolveRunUserConfig(record, planDna);
  const redesignCompanions = planDna.companions.filter((c) => runConfig.companionPolicies[c.assetId] === 'redesign');
  const vgAnalysisForPlan = viewGroupsOfDoc(templateForPlan, skelForPlan);
  const rigProfileForPlan = rigProfileWithViewGroupsOfDoc(templateForPlan, skelForPlan);

  const design = record.design ?? null;
  const resolvedCustomPrompts: Readonly<Record<string, string>> | undefined = customPrompts
    ?? (typeof targetTrackEntityId === 'object' && targetTrackEntityId !== null
      ? (targetTrackEntityId as unknown as Readonly<Record<string, string>>)
      : undefined);
  const normalizedTarget = typeof targetTrackEntityId === 'string' ? (targetTrackEntityId.trim() || null) : null;
  const isExplicitProtagonist = normalizedTarget === 'protagonist';
  const explicitViewId = normalizedTarget?.startsWith('view:') ? normalizedTarget.slice('view:'.length).trim() : null;
  const targetViewGroup = explicitViewId
    ? vgAnalysisForPlan.majorViewGroups.find((g) => g.id === explicitViewId) ?? null
    : null;
  const targetCompanion = normalizedTarget && !isExplicitProtagonist && !explicitViewId
    ? redesignCompanions.find((c) => c.assetId === normalizedTarget) ?? planDna.companions.find((c) => c.assetId === normalizedTarget) ?? null
    : null;
  if (normalizedTarget && !isExplicitProtagonist && !targetCompanion && !targetViewGroup) {
    throw notReady();
  }

  const validBasePoseForTrack = (trackCompId: string | null): number | null => {
    if (basePoseIndex == null) return null;
    const baseReq = record.requests[basePoseIndex];
    if (!baseReq || baseReq.kind !== 'pose' || baseReq.status !== 'received' || (baseReq.design ?? null) !== design) {
      return null;
    }
    if (trackCompId === null) {
      return baseReq.trackRole !== 'companion-pose' ? basePoseIndex : null;
    }
    return baseReq.trackRole === 'companion-pose' && baseReq.trackEntityId === trackCompId ? basePoseIndex : null;
  };

  const characterRef = (await getBlob(blobKey.reference(runId)))!;
  const sheet = design != null ? (await getBlob(blobKey.result(runId, design)))! : characterRef;
  const decodedRef = decodePng(await bytesOf(characterRef));
  const decodedDesign = design != null ? await decodeResult(sheet) : null;
  const decodedExtra = extra ? decodePng(await bytesOf(extra)) : null;
  const refImages = [decodedRef, ...(decodedDesign ? [decodedDesign] : []), ...(decodedExtra ? [decodedExtra] : [])];
  const companionBgFor = async (assetId: string): Promise<string> => {
    if (record.companionReferenceAssetIds?.includes(assetId)) {
      const compRefBlob = await getBlob(blobKey.companionReference(runId, assetId));
      if (compRefBlob) {
        const decodedComp = decodePng(await bytesOf(compRefBlob));
        return pickRunBackground(record, [decodedComp, ...(decodedExtra ? [decodedExtra] : [])]);
      }
    }
    return pickRunBackground(record, refImages);
  };

  const batchStartIndex = record.requests.length;
  const useMannequin = usesMannequinPoseGuide(record);
  const hasExistingProtagonistPose = latestProtagonistPose(record.requests, design) !== null;
  const missingRedesignCompanions = redesignCompanions.filter(
    (comp) => latestCompanionPose(record.requests, design, comp.assetId) === null,
  );
  const hasAnyExistingCompanionPoseForDesign = record.requests.some(
    (r) => r.kind === 'pose' && r.trackRole === 'companion-pose' && r.status === 'received' && (r.design ?? null) === design,
  );

  if (targetViewGroup) {
    const validBase = validBasePoseForTrack(null);
    const prevBaseBg = validBase != null ? record.requests[validBase]?.plan.backgroundColor : undefined;
    const bg = prevBaseBg && /^#[a-f0-9]{6}$/iu.test(prevBaseBg) && !extra
      ? prevBaseBg
      : pickRunBackground(record, refImages);
    record.requests.push({
      ...newRequest('pose', 0, planPoseRequest(bg), note.trim()),
      ...(design != null ? { design } : {}),
      ...(validBase != null ? { basePose: validBase } : {}),
      viewGroupId: targetViewGroup.id,
      viewKind: targetViewGroup.view,
      ...(targetViewGroup.view !== 'front' ? { head: { changed: false, turned: false, enlarged: false, turn: false }, headRules: POSE_RULES } : {}),
    });
  } else if (targetCompanion) {
    const validBase = validBasePoseForTrack(targetCompanion.assetId);
    const prevBaseBg = validBase != null ? record.requests[validBase]?.plan.backgroundColor : undefined;
    const bg = prevBaseBg && /^#[a-f0-9]{6}$/iu.test(prevBaseBg) && !extra
      ? prevBaseBg
      : await companionBgFor(targetCompanion.assetId);
    record.requests.push({
      ...newRequest('pose', 0, planPoseRequest(bg), note.trim()),
      ...(design != null ? { design } : {}),
      ...(validBase != null ? { basePose: validBase } : {}),
      trackRole: 'companion-pose',
      trackEntityId: targetCompanion.assetId,
      head: { changed: false, turned: false, enlarged: false, turn: false },
      headRules: POSE_RULES,
    });
  } else if (
    !isExplicitProtagonist
    && hasExistingProtagonistPose
    && missingRedesignCompanions.length > 0
    && !note.trim()
    && !extra
    && basePoseIndex == null
    && !customPrompt
  ) {
    // Partial Step-2 resume when protagonist pose already succeeded and one or more companion poses are missing:
    // queue ONLY the missing companion tracks without duplicating a paid protagonist pose call!
    for (const comp of missingRedesignCompanions) {
      const compBg = await companionBgFor(comp.assetId);
      record.requests.push({
        ...newRequest('pose', 0, planPoseRequest(compBg), note.trim()),
        ...(design != null ? { design } : {}),
        trackRole: 'companion-pose',
        trackEntityId: comp.assetId,
        head: { changed: false, turned: false, enlarged: false, turn: false },
        headRules: POSE_RULES,
      });
    }
  } else {
    // Queue protagonist pose request (1536x1024 multi-panel composite when Mode A is active on a 2+ view template)
    const validBase = validBasePoseForTrack(null);
    const prevBaseBg = validBase != null ? record.requests[validBase]?.plan.backgroundColor : undefined;
    const bg = prevBaseBg && /^#[a-f0-9]{6}$/iu.test(prevBaseBg) && !extra
      ? prevBaseBg
      : pickRunBackground(record, refImages);
    const useCompositeMultiView = Boolean(
      record.multiViewPoseMode === 'composite'
      && record.pipelineVersion !== 2
      && !useMannequin
      && planDna.primaryEntity.entityKind !== 'pure_creature'
      && vgAnalysisForPlan.majorViewGroups.length >= 2,
    );
    const compositePlan: SheetPlan = useCompositeMultiView
      ? { sheetIndex: 0, width: 1536, height: 1024, scale: 1, backgroundColor: bg, detailLossWarning: false, slots: [] }
      : planPoseRequest(bg);
    record.requests.push({
      ...newRequest('pose', 0, compositePlan, note.trim()),
      ...(design != null ? { design } : {}),
      ...(validBase != null ? { basePose: validBase } : {}),
      ...(useMannequin ? { mannequinPose: true } : {}),
      ...(useCompositeMultiView ? { head: { changed: false, turned: false, enlarged: false, turn: false }, headRules: POSE_RULES } : {}),
      ...(planDna.companions.length > 0 ? { trackRole: 'protagonist-pose' as const } : {}),
    });

    // On initial multi-track pose generation (`targetTrackEntityId` omitted/null and no companion-pose exists yet for `design`),
    // queue one `companion-pose` request per `'redesign'` companion!
    if (!isExplicitProtagonist && !hasAnyExistingCompanionPoseForDesign && redesignCompanions.length > 0) {
      for (const comp of redesignCompanions) {
        const compBg = await companionBgFor(comp.assetId);
        record.requests.push({
          ...newRequest('pose', 0, planPoseRequest(compBg), note.trim()),
          ...(design != null ? { design } : {}),
          trackRole: 'companion-pose',
          trackEntityId: comp.assetId,
          head: { changed: false, turned: false, enlarged: false, turn: false },
          headRules: POSE_RULES,
        });
      }
    }
  }

  await persistRun(record);
  const queuedCount = record.requests.length - batchStartIndex;

  return sendEarlyStep('pose', runId, choice, onProgress, deps, async (current, req) => {
    const template = await templateOf(current), ref = (await getBlob(blobKey.reference(runId)))!;
    const hasUploadedDesign = Boolean(current.design != null && current.requests[current.design]?.uploaded);
    const hasSeparateOriginal = hasUploadedDesign
      ? (current.hasSeparateOriginalCharacter ?? ((await workflowBlobHash(ref)) !== (await workflowBlobHash(sheet))))
      : false;
    if (hasSeparateOriginal && !current.hasSeparateOriginalCharacter) {
      current.hasSeparateOriginalCharacter = true;
    }
    const attachPoseStyleAnchor = shouldAttachOriginalStyleAnchorForPose({
      styleLockActive: isReskinStyleLockActive(current.stylePresetId, current.stylePrompt),
      hasAiDesign: recordHasAiDesign(current),
      hasSeparateOriginalCharacter: hasSeparateOriginal,
      hasExtraReference: Boolean(extra),
    });
    const reqBaseIdx = req.basePose ?? null;
    const rawBasePoseBlob = reqBaseIdx != null ? await poseBlob(current, reqBaseIdx) : null;
    const basePoseBlob = rawBasePoseBlob && (await workflowBlobHash(rawBasePoseBlob)) !== (await workflowBlobHash(sheet))
      ? rawBasePoseBlob
      : null;

    // Companion / Phantom Avatar Track (`trackRole === 'companion-pose'`)
    if (req.trackRole === 'companion-pose' && req.trackEntityId) {
      const files = await spineFilesOf(template);
      const doc = readSkel(files.skeletonBytes);
      const dna = templateDnaOfDoc(template, doc);
      const comp = dna.companions.find((c) => c.assetId === req.trackEntityId) ?? targetCompanion;
      if (!comp) throw notReady();
      const compRefBlob = current.companionReferenceAssetIds?.includes(comp.assetId)
        ? (await getBlob(blobKey.companionReference(runId, comp.assetId))) ?? null
        : null;
      const hasCompanionRef = Boolean(compRefBlob);
      const compExtraPrompt = resolveCompanionPosePromptExtra(comp, hasCompanionRef);
      const paletteTargets = compRefBlob
        ? [decodePng(await bytesOf(compRefBlob))]
        : [...(decodedDesign ? [decodedDesign] : []), decodedRef];
      const compMapCustom = resolvedCustomPrompts?.[`pose:companion:${comp.assetId}`]
        ?? resolvedCustomPrompts?.[`companion-pose:${comp.assetId}`];
      const compBasePoseBlob = rawBasePoseBlob && compRefBlob
        ? ((await workflowBlobHash(rawBasePoseBlob)) !== (await workflowBlobHash(compRefBlob)) ? rawBasePoseBlob : null)
        : basePoseBlob;
      const buildCompReferences = async () => withoutRepeats([
        await referenceInput(
          `companion-pose-ai-guide-${comp.assetId}`,
          await companionAiPoseGuideOf(runId, template, comp),
          'reskin-assembly-guide',
          'composed',
        ),
        ...(compBasePoseBlob ? [await referenceInput('pose-edit-base', compBasePoseBlob, 'reskin-pose-image', 'generated')] : []),
        compRefBlob
          ? await referenceInput(`companion-ref-${comp.assetId}`, compRefBlob, 'reskin-target-companion', 'uploaded')
          : await referenceInput('design', sheet, 'reskin-design-sheet', 'generated'),
        ...(extra
          ? [await referenceInput('pose-reference', extra, 'reskin-part-reference', 'uploaded')]
          : !hasCompanionRef && attachPoseStyleAnchor
            ? [await referenceInput('pose-style-anchor', await recordOriginalStyleAnchorBlob(current, ref), 'reskin-style-anchor', 'composed')]
            : []),
      ]);
      let compCustomOverride: string | null = compMapCustom !== undefined
        ? compMapCustom
        : (queuedCount === 1 && targetCompanion?.assetId === comp.assetId && customPrompt !== undefined
          ? customPrompt
          : null);
      if (!compCustomOverride || !compCustomOverride.trim()) {
        const refsForComp = await buildCompReferences();
        const userPromptForComp = [
          earlyPrompt('pose', current.userPrompt, req.note, req.design === undefined ? '' : current.requests[req.design].note),
          compExtraPrompt,
        ].filter(Boolean).join('\n');
        const compiledCompDefault = compileReskinPreviewPrompt({
          outputKind: 'reskin-pose',
          roles: refsForComp.map((r) => r.roles[0] as ReskinReferenceRole),
          userPrompt: userPromptForComp,
          width: req.plan.width,
          height: req.plan.height,
          backgroundColor: req.plan.backgroundColor,
          stylePresetId: current.stylePresetId,
          stylePrompt: current.stylePrompt,
        }).finalPrompt;
        compCustomOverride = rewritePosePromptForCompanion(compiledCompDefault, {
          kind: comp.kind,
          label: comp.label ?? '',
        }, hasCompanionRef);
      }
      return {
        outputKind: 'reskin-pose',
        extraPrompt: compExtraPrompt,
        customPromptOverride: compCustomOverride,
        fake: async (plan) => {
          const compGuideBlob = await companionTemplateGuideOf(runId, template, comp);
          const compGuideImg = decodePng(await bytesOf(compGuideBlob));
          return fakeCompanionPoseImage(compGuideImg, paletteTargets, plan.backgroundColor, req.note);
        },
        references: buildCompReferences,
      };
    }

    const protagMapCustom = resolvedCustomPrompts?.['pose'];
    const resolvedProtagUserCustom: string | null | undefined = protagMapCustom !== undefined
      ? protagMapCustom
      : (!targetCompanion ? customPrompt : null);

    // Dedicated single secondary-view pose track (`req.viewGroupId` && `req.viewKind !== 'front'`)
    if (req.viewGroupId && req.viewKind && req.viewKind !== 'front') {
      const vg = vgAnalysisForPlan.majorViewGroups.find((g) => g.id === req.viewGroupId) ?? targetViewGroup;
      if (!vg) throw notReady();
      const viewGuideBlob = await viewGroupAiPoseGuideOf(
        runId,
        template,
        skelForPlan,
        rigProfileForPlan,
        vg,
        vgAnalysisForPlan.protagonistSlotIndices,
      );
      const viewExtraPrompt = buildSingleSecondaryViewPosePromptExtra(vg);
      const charRefEntry = design != null
        ? await referenceInput('design', sheet, 'reskin-design-sheet', 'generated')
        : await referenceInput('reference', ref, 'reskin-target-character', 'uploaded');
      return {
        outputKind: 'reskin-pose',
        extraPrompt: viewExtraPrompt,
        ...(resolvedProtagUserCustom !== undefined ? { customPromptOverride: resolvedProtagUserCustom } : {}),
        fake: async (plan) => fakePoseImage(decodePng(await bytesOf(viewGuideBlob)), decodedDesign ?? decodePng(await bytesOf(ref)), plan.backgroundColor),
        references: async () => withoutRepeats([
          await referenceInput(`view-pose-guide-${vg.id}`, viewGuideBlob, 'reskin-assembly-guide', 'composed'),
          ...(basePoseBlob ? [await referenceInput('pose-edit-base', basePoseBlob, 'reskin-pose-image', 'generated')] : []),
          charRefEntry,
          ...(extra
            ? [await referenceInput('pose-reference', extra, 'reskin-part-reference', 'uploaded')]
            : attachPoseStyleAnchor
              ? [await referenceInput('pose-style-anchor', await recordOriginalStyleAnchorBlob(current, ref), 'reskin-style-anchor', 'composed')]
              : []),
        ]),
      };
    }

    // Mode A 1-shot composite multi-view pose (`1536x1024`, 2–3 horizontal panels)
    if (req.plan.width === 1536 && req.plan.height === 1024 && current.multiViewPoseMode === 'composite' && vgAnalysisForPlan.majorViewGroups.length >= 2) {
      const selectedGroups = selectCompositePoseViewGroups(vgAnalysisForPlan.majorViewGroups);
      const { blob: compositeGuideBlob, panels } = await multiViewPoseGuideOf(
        runId,
        template,
        skelForPlan,
        rigProfileForPlan,
        selectedGroups,
        vgAnalysisForPlan.protagonistSlotIndices,
      );
      req.multiViewPanels = panels;
      const multiExtraPrompt = buildMultiViewPosePromptExtra(panels);
      const charRefEntry = design != null
        ? await referenceInput('design', sheet, 'reskin-design-sheet', 'generated')
        : await referenceInput('reference', ref, 'reskin-target-character', 'uploaded');
      return {
        outputKind: 'reskin-pose',
        extraPrompt: multiExtraPrompt,
        ...(resolvedProtagUserCustom !== undefined ? { customPromptOverride: resolvedProtagUserCustom } : {}),
        fake: async (plan) => {
          const bg = parseHexColor(plan.backgroundColor);
          const out = createImage(plan.width, plan.height, [...bg, 255]);
          const charTargetImg = decodedDesign ?? decodePng(await bytesOf(ref));
          for (const p of panels) {
            const g = selectedGroups.find((item) => item.id === p.viewGroupId);
            if (!g) continue;
            const gBlob = await viewGroupAiPoseGuideOf(
              runId,
              template,
              skelForPlan,
              rigProfileForPlan,
              g,
              vgAnalysisForPlan.protagonistSlotIndices,
            );
            const panelFake = fakePoseImage(decodePng(await bytesOf(gBlob)), charTargetImg, plan.backgroundColor);
            const fitted = resizeRgba(panelFake, p.width, p.height);
            writeRect(out, fitted, p.x, p.y);
          }
          return out;
        },
        references: async () => withoutRepeats([
          await referenceInput('multi-view-pose-guide', compositeGuideBlob, 'reskin-assembly-guide', 'composed'),
          ...(basePoseBlob ? [await referenceInput('pose-edit-base', basePoseBlob, 'reskin-pose-image', 'generated')] : []),
          charRefEntry,
          ...(extra
            ? [await referenceInput('pose-reference', extra, 'reskin-part-reference', 'uploaded')]
            : attachPoseStyleAnchor
              ? [await referenceInput('pose-style-anchor', await recordOriginalStyleAnchorBlob(current, ref), 'reskin-style-anchor', 'composed')]
              : []),
        ]),
      };
    }

    if (current.pipelineVersion === 2) {
      const files = await spineFilesOf(template);
      const doc = readSkel(files.skeletonBytes);
      const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
      const { guide: mannequinImg, viewport } = renderRigMannequinGuide(template, doc, {
        rigProfile,
        canvasSize: GUIDE_SIZE,
        backgroundHex: req.plan.backgroundColor,
      });
      const mannequinBlob = pngBlob(mannequinImg);
      await persistBlob(mannequinGuideBlobKey(runId), mannequinBlob);
      const facingOverride = poseFacingOverridePrompt(rigProfile.facing);
      return {
        outputKind: 'reskin-pose-master',
        ...(facingOverride ? { extraPrompt: facingOverride } : {}),
        fake: async (plan) => fakePoseMasterFromMannequin(
          viewport,
          await decodeResult(sheet),
          plan.backgroundColor,
          {
            longBackHair: !/短发|光头|寸头|short\s*hair|bald/iu.test(current.userPrompt),
            onePieceSkirt: /长裙|连衣裙|百褶裙|裙|gown|dress|skirt/iu.test(current.userPrompt),
            ribbons: /飘带|丝带|绶带|腰带|ribbon|sash/iu.test(current.userPrompt),
            wideSleeves: /广袖|宽袖|水袖|大袖|wide\s*sleeve/iu.test(current.userPrompt),
            cape: /披风|斗篷|翅膀|羽翼|cape|cloak|wing/iu.test(current.userPrompt),
          },
        ),
        references: async () => withoutRepeats([
          await referenceInput('mannequin-guide', mannequinBlob, 'reskin-mannequin-guide', 'composed'),
          ...(basePoseBlob ? [await referenceInput('pose-edit-base', basePoseBlob, 'reskin-pose-image', 'generated')] : []),
          design != null
            ? await referenceInput('design', sheet, 'reskin-design-sheet', 'generated')
            : await referenceInput('reference', ref, 'reskin-target-character', 'uploaded'),
          ...(extra
            ? [await referenceInput('pose-reference', extra, 'reskin-part-reference', 'uploaded')]
            : attachPoseStyleAnchor
              ? [await referenceInput('pose-style-anchor', await recordOriginalStyleAnchorBlob(current, ref), 'reskin-style-anchor', 'composed')]
              : []),
        ]),
      };
    }

    if (usesMannequinPoseGuide(current)) {
      const files = await spineFilesOf(template);
      const doc = readSkel(files.skeletonBytes);
      const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
      const poseDna = templateDnaOfDoc(template, doc);
      const isolateProtagonist = poseDna.companions.length > 0 && poseDna.primaryEntity.entityKind === 'humanoid_protagonist';
      const framingOpts = isolateProtagonist ? { framing: 'visible-slots' as const } : {};
      const mannequinBlob = await freeMannequinGuideOf(runId, template, framingOpts);
      const facingOverride = !basePoseBlob ? poseFacingOverridePrompt(rigProfile.facing) : '';
      return {
        outputKind: 'reskin-pose-master',
        ...(facingOverride ? { extraPrompt: facingOverride } : {}),
        fake: async (plan) => {
          let pixiW2I: [number, number, number, number, number, number] | undefined;
          try {
            const f = await cachedPoseFrame(template, doc, framingOpts);
            if (f.worldToImage) {
              pixiW2I = [f.worldToImage[0], 0, 0, Math.abs(f.worldToImage[3] || f.worldToImage[0]), f.worldToImage[4], f.worldToImage[5]];
            }
          } catch { /* headless fallback uses computeRigViewport */ }
          const vp = computeRigViewport(template, doc, rigProfile, GUIDE_SIZE, 48, pixiW2I, framingOpts);
          return fakePoseMasterFromMannequin(
            vp,
            await decodeResult(sheet),
            plan.backgroundColor,
            {
              longBackHair: !/短发|光头|寸头|short\s*hair|bald/iu.test(current.userPrompt),
              onePieceSkirt: /长裙|连衣裙|百褶裙|裙|gown|dress|skirt/iu.test(current.userPrompt),
              ribbons: /飘带|丝带|绶带|腰带|ribbon|sash/iu.test(current.userPrompt),
              wideSleeves: /广袖|宽袖|水袖|大袖|wide\s*sleeve/iu.test(current.userPrompt),
              cape: /披风|斗篷|翅膀|羽翼|cape|cloak|wing/iu.test(current.userPrompt),
            },
          );
        },
        references: async () => withoutRepeats([
          await referenceInput('mannequin-guide', mannequinBlob, 'reskin-mannequin-guide', 'composed'),
          ...(basePoseBlob ? [await referenceInput('pose-edit-base', basePoseBlob, 'reskin-pose-image', 'generated')] : []),
          design != null
            ? await referenceInput('design', sheet, 'reskin-design-sheet', 'generated')
            : await referenceInput('reference', ref, 'reskin-target-character', 'uploaded'),
          ...(extra
            ? [await referenceInput('pose-reference', extra, 'reskin-part-reference', 'uploaded')]
            : attachPoseStyleAnchor
              ? [await referenceInput('pose-style-anchor', await recordOriginalStyleAnchorBlob(current, ref), 'reskin-style-anchor', 'composed')]
              : []),
        ]),
      };
    }

    const classicFacing = template.custom?.rigProfile?.facing ?? (template.custom?.faces === 'left' ? 'left' : undefined);
    const classicFacingOverride = !basePoseBlob ? poseFacingOverridePrompt(classicFacing) : '';
    const poseDna = await templateDnaOf(template).catch(() => null);
    const isPureCreature = poseDna?.primaryEntity.entityKind === 'pure_creature';
    const isolateProtagonistFromCompanions = Boolean(
      poseDna && poseDna.companions.length > 0 && poseDna.primaryEntity.entityKind === 'humanoid_protagonist',
    );
    const creatureExtra = isPureCreature
      ? '【独立非人形生物姿态轨】本模板为纯生物/动物骨架（绝非人形角色，未使用人形雕塑假人头或十字线引导）：请严格对齐图1生物的头颈、躯干、四肢/双翼与尾部姿态、左右朝向及画面落位，按图2设定重绘唯一完整生物主体，严禁添加人类骑手或人形手脚。'
      : '';
    const combinedExtraPrompt = [classicFacingOverride, creatureExtra].filter(Boolean).join('\n');
    const buildReferences = async () => withoutRepeats([
      // Faceless Q-chibi plaster pose guide (or unmasked desaturated creature guide on `pure_creature`): isolates protagonist via `visible-slots` whenever companions/phantoms exist!
      await referenceInput(
        'pose-ai-guide',
        isolateProtagonistFromCompanions
          ? await protagonistPoseAiGuideOf(runId, template)
          : await poseAiGuideOf(runId, template),
        'reskin-assembly-guide',
        'composed',
      ),
      ...(basePoseBlob ? [await referenceInput('pose-edit-base', basePoseBlob, 'reskin-pose-image', 'generated')] : []),
      design != null
        ? await referenceInput('design', sheet, 'reskin-design-sheet', 'generated')
        : await referenceInput('reference', ref, 'reskin-target-character', 'uploaded'),
      ...(extra
        ? [await referenceInput('pose-reference', extra, 'reskin-part-reference', 'uploaded')]
        : attachPoseStyleAnchor
          ? [await referenceInput('pose-style-anchor', await recordOriginalStyleAnchorBlob(current, ref), 'reskin-style-anchor', 'composed')]
          : []),
    ]);

    let protagCustomOverride: string | null | undefined = resolvedProtagUserCustom;
    if (isPureCreature && (!protagCustomOverride || !protagCustomOverride.trim())) {
      const refsForCreature = await buildReferences();
      const userPromptForCreature = [
        earlyPrompt('pose', current.userPrompt, req.note, req.design === undefined ? '' : current.requests[req.design].note),
        combinedExtraPrompt,
      ].filter(Boolean).join('\n');
      const compiledDefault = compileReskinPreviewPrompt({
        outputKind: 'reskin-pose',
        roles: refsForCreature.map((r) => r.roles[0] as ReskinReferenceRole),
        userPrompt: userPromptForCreature,
        width: req.plan.width,
        height: req.plan.height,
        backgroundColor: req.plan.backgroundColor,
        stylePresetId: current.stylePresetId,
        stylePrompt: current.stylePrompt,
      }).finalPrompt;
      protagCustomOverride = rewritePureCreaturePosePromptFallback(compiledDefault);
    }

    return {
      ...(combinedExtraPrompt ? { extraPrompt: combinedExtraPrompt } : {}),
      ...(protagCustomOverride !== undefined ? { customPromptOverride: protagCustomOverride } : {}),
      fake: async (plan) => {
        const guideBlob = isolateProtagonistFromCompanions
          ? await protagonistTemplateGuideOf(runId, template)
          : await guideNoWeaponOf(runId, template);
        const charTargetImg = decodedDesign ?? decodePng(await bytesOf(ref));
        return fakePoseImage(decodePng(await bytesOf(guideBlob)), charTargetImg, plan.backgroundColor);
      },
      references: buildReferences,
    };
  }, customPrompt, batchStartIndex);
}

/** 直接替换 on the pose step: stores the user's own pose image (framed to the template's square guide) for the protagonist or a target companion track. Sends nothing. */
export async function uploadPoseImage(
  runId: string,
  file: Blob,
  targetTrackEntityId?: string | null,
): Promise<ReskinRunRecord> {
  const first = await requireRun(runId);
  const canPose = (item: ReskinRunRecord) => item.design != null || item.requests.some((request) => request.kind === 'pose');
  if (active.has(runId) || first.status !== 'waiting' || first.checkpoint !== 'pose' || !canPose(first) || isLegacyRun(first)) throw notReady();
  const given = await normalizePicture(file, 'POSE');
  const record = await requireRun(runId);
  if (active.has(runId) || record.status !== 'waiting' || record.checkpoint !== 'pose' || !canPose(record) || isLegacyRun(record)) throw notReady();
  active.add(runId);
  try {
    const normalizedTarget = targetTrackEntityId?.trim() || null;
    const isCompanionUpload = Boolean(normalizedTarget && normalizedTarget !== 'protagonist');
    if (isCompanionUpload) {
      const template = await templateOf(record);
      const dna = await templateDnaOf(template);
      if (!dna.companions.some((c) => c.assetId === normalizedTarget)) throw notReady();
    }
    const picture = await decodeResult(given), framed = framePose(picture, GUIDE_SIZE, GUIDE_SIZE);
    const stored = framed === picture ? given : pngBlob(framed);
    const index = record.requests.length;
    record.requests.push({
      ...newRequest('pose', 0, planPoseRequest(useStudioGrayCanvas(record) ? STUDIO_MID_GRAY_HEX : '#22cc44'), ''),
      ...(record.design != null ? { design: record.design } : {}),
      ...(isCompanionUpload ? { trackRole: 'companion-pose' as const, trackEntityId: normalizedTarget! } : {}),
      status: 'received',
      uploaded: true,
      fromStep: true,
      head: { changed: false, turned: false, enlarged: false, turn: false },
      headRules: POSE_RULES,
    });
    if (isCompanionUpload) {
      record.companionPoses = { ...(record.companionPoses ?? {}), [normalizedTarget!]: index };
    }
    record.errorCode = null;
    await persistRunWith(record, [[blobKey.result(runId, index), stored]]);
    return record;
  } finally { releaseRun(runId); }
}

/** 满意，下一步 on the pose step: freezes the approved protagonist pose & per-companion poses (`companionPoses`) and lays out ①. Sends nothing. */
export async function acceptPose(
  runId: string,
  index?: number,
  companionPoseOverrides?: Readonly<Record<string, number>>,
): Promise<ReskinRunRecord> {
  const initialRecord = await requireRun(runId);
  if (initialRecord.pipelineVersion !== 2) {
    await straightenPoses(runId, await templateOf(initialRecord));
  }
  const record = await requireRun(runId);
  const latestProt = latestProtagonistPose(record.requests, record.design);
  const chosen = index === undefined ? null : record.requests[index];
  let pose: number | null;
  if (index === undefined) {
    pose = latestProt;
  } else if (
    chosen?.kind === 'pose'
    && chosen.status === 'received'
    && (chosen.design ?? null) === (record.design ?? null)
  ) {
    if (chosen.trackRole === 'companion-pose' && chosen.trackEntityId) {
      record.companionPoses = { ...(record.companionPoses ?? {}), [chosen.trackEntityId]: index };
      pose = latestProt;
    } else {
      pose = index;
    }
  } else {
    pose = null;
  }
  if (active.has(runId) || record.status !== 'waiting' || record.checkpoint !== 'pose' || pose === null) throw notReady();
  active.add(runId);
  try {
    const template = await templateOf(record);
    const reference = (await getBlob(blobKey.reference(runId)))!;
    const skelDoc = readSkel((await spineFilesOf(template)).skeletonBytes);
    const dna = templateDnaOfDoc(template, skelDoc);
    const runConfig = resolveRunUserConfig(record, dna);
    const resolvedCompanionPoses: Record<string, number> = { ...(record.companionPoses ?? {}) };
    for (const comp of dna.companions) {
      if (runConfig.companionPolicies[comp.assetId] !== 'redesign') continue;
      const overrideIdx = companionPoseOverrides?.[comp.assetId];
      if (
        overrideIdx !== undefined
        && record.requests[overrideIdx]?.kind === 'pose'
        && record.requests[overrideIdx]?.trackRole === 'companion-pose'
        && record.requests[overrideIdx]?.trackEntityId === comp.assetId
        && record.requests[overrideIdx]?.status === 'received'
        && (record.requests[overrideIdx]?.design ?? null) === (record.design ?? null)
      ) {
        resolvedCompanionPoses[comp.assetId] = overrideIdx;
        continue;
      }
      const curIdx = resolvedCompanionPoses[comp.assetId];
      const curValid = curIdx !== undefined
        && record.requests[curIdx]?.kind === 'pose'
        && record.requests[curIdx]?.trackRole === 'companion-pose'
        && record.requests[curIdx]?.trackEntityId === comp.assetId
        && record.requests[curIdx]?.status === 'received'
        && (record.requests[curIdx]?.design ?? null) === (record.design ?? null);
      if (!curValid) {
        const latestComp = latestCompanionPose(record.requests, record.design, comp.assetId);
        if (latestComp !== null) resolvedCompanionPoses[comp.assetId] = latestComp;
        else delete resolvedCompanionPoses[comp.assetId];
      }
    }
    record.companionPoses = Object.keys(resolvedCompanionPoses).length > 0 ? resolvedCompanionPoses : undefined;
    record.pose = pose; record.errorCode = null;
    // Freeze per-view pose mapping (`viewPoses`) from approved composite pose panels and any dedicated per-view pose requests.
    const approvedPoseReq = record.requests[pose];
    const resolvedViewPoses: Record<string, number> = { ...(record.viewPoses ?? {}) };
    if (approvedPoseReq?.multiViewPanels?.length) {
      await ensureMultiViewPanelsSliced(record, pose);
      for (const panel of approvedPoseReq.multiViewPanels) {
        resolvedViewPoses[panel.viewGroupId] = pose;
      }
    } else {
      resolvedViewPoses.front = pose;
    }
    record.requests.forEach((r, rIdx) => {
      if (
        r.kind === 'pose'
        && r.status === 'received'
        && r.viewGroupId
        && (r.design ?? null) === (record.design ?? null)
        && (rIdx > pose || !(r.viewGroupId in resolvedViewPoses))
      ) {
        resolvedViewPoses[r.viewGroupId] = rIdx;
      }
    });
    record.viewPoses = Object.keys(resolvedViewPoses).length > 0 ? resolvedViewPoses : undefined;
    record.backAccessory = undefined;
    record.dualDomain = null;
    record.customSheetPartOverrides = undefined;
    record.customSheetPartBoxes = undefined;
    for (const [staleKey] of await staleSheetPartOverrideBlobs(runId)) {
      await deleteBlob(staleKey);
    }
    for (const key of [...poseRefCtxCache.keys()]) if (key.startsWith(`${runId}:`)) poseRefCtxCache.delete(key);
    for (const key of [...poseHeadsCache.keys()]) if (key.startsWith(`${runId}:`)) poseHeadsCache.delete(key);
    for (const key of [...poseDecomposeCache.keys()]) if (key.startsWith(`${runId}:`)) poseDecomposeCache.delete(key);
    for (const key of [...backAccessoryOutsideMaskCache.keys()]) if (key.startsWith(`${runId}:`)) backAccessoryOutsideMaskCache.delete(key);
    poseAuditCache.delete(runId);
    qaReportCache.delete(runId);
    if (record.pipelineVersion !== 2 && (record.partMode ?? 'template') !== 'free') {
      record.widen = await widenAfterPose(record, template, reference);
      const plain = await prepareRun(template, reference, null);
      await extractAndCacheBackAccessory(record, template, plain.templateOriginals);
    } else {
      record.widen = null;
    }
    await layOutSheets(record, template, reference);
    return record;
  } finally { releaseRun(runId); }
}

/** 头左右翻转 on the pose step: manually mirrors the head in place (or restores the raw image when toggled off). Sends nothing. */
export async function turnPoseHead(runId: string, index: number, turn: boolean): Promise<ReskinRunRecord> {
  const record = await requireRun(runId), request = record.requests[index];
  if (active.has(runId) || record.status !== 'waiting' || record.checkpoint !== 'pose' || request?.kind !== 'pose' || request.status !== 'received') throw notReady();
  active.add(runId);
  try {
    const { head, image } = await headOfPose(record, await templateOf(record), (await getBlob(blobKey.reference(runId)))!, index, turn);
    request.head = head; request.headRules = POSE_RULES;
    for (const key of [...poseHeadsCache.keys()]) if (key.startsWith(`${runId}:`)) poseHeadsCache.delete(key);
    for (const key of [...poseDecomposeCache.keys()]) if (key.startsWith(`${runId}:`)) poseDecomposeCache.delete(key);
    for (const key of [...poseRefCtxCache.keys()]) if (key.startsWith(`${runId}:`)) poseRefCtxCache.delete(key);
    preparedCache.delete(runId);
    await persistRunWith(record, [[blobKey.poseHead(runId, index), image]]);
    return record;
  } finally { releaseRun(runId); }
}

/** 返回设定图 on the pose step: the design sheets are all still there; pose images already drawn stay with the sheet they came from. */
export async function backToDesign(runId: string): Promise<ReskinRunRecord> {
  const record = await requireRun(runId);
  if (active.has(runId) || record.status !== 'waiting' || record.checkpoint !== 'pose') throw notReady();
  record.design = null; record.pose = null; record.companionPoses = undefined; record.checkpoint = 'design'; record.errorCode = null;
  await persistRun(record);
  return record;
}

/** Where the parts sheets start in a run still at ① (after a pose image, with `pose`), with none of them sent. */
export function unsentSheetsFrom(record: ReskinRunRecord, pose = true): number {
  const first = record.requests.findIndex((request) => request.kind === 'sheet');
  if (active.has(record.runId) || record.status !== 'waiting' || record.checkpoint !== 'sheets' || (pose && record.pose == null) || first < 0 || record.requests.slice(first).some((request) => request.operationId)) throw notReady();
  return first;
}

/** 返回同姿势图 at ①: the parts sheets laid out but not sent go away, with the widening; the paid design sheet and pose image stay. Not for a pose image uploaded at the composer (there is no pose step to go back to). */
export async function backToPose(runId: string): Promise<ReskinRunRecord> {
  const record = await requireRun(runId);
  if (record.pose != null && record.requests[record.pose].uploaded && !record.requests[record.pose].fromStep) throw notReady();
  record.requests = record.requests.slice(0, unsentSheetsFrom(record));
  const outlines = [...Object.keys(record.widen?.parts ?? {}).flatMap((regionName) => [blobKey.widened(runId, regionName), blobKey.picture(runId, regionName)]), ...(record.widen?.heads ?? []).map((regionName) => blobKey.picture(runId, regionName))].map((key): [string, null] => [key, null]);
  record.pose = null; record.widen = null; record.dualDomain = null; record.backAccessory = undefined; record.autoHiddenRegions = undefined; record.slotAlignment = null; record.customSheetPartOverrides = undefined; record.customSheetPartBoxes = undefined; record.sheetCount = 0; record.checkpoint = 'pose'; record.errorCode = null;
  await persistRunWith(record, [...await staleSheets(record), ...outlines, ...await staleBackAccessoryBlobs(runId), ...await staleSheetPartOverrideBlobs(runId)]);
  forget(runId);
  return record;
}

/** Checks whether the run at ① can change sheet layout settings: either the active wave is unsent, or it is a completed wave being re-edited. */
export function editableSheetsState(record: ReskinRunRecord): 'unsent' | 'completed' {
  if (active.has(record.runId) || record.status !== 'waiting' || record.checkpoint !== 'sheets') throw notReady();
  const waveGroup = latestSheetGroup(record.requests);
  const waveReqs = record.requests.filter((request) => request.group === waveGroup && (request.kind === 'sheet' || request.kind === 'weapon'));
  const waveSheets = waveReqs.filter((request) => request.kind === 'sheet');
  if (!waveSheets.length) throw notReady();
  if (waveReqs.every((request) => !request.operationId && request.status !== 'received')) return 'unsent';
  if (hasCompletedGeneration(record) && waveSheets.every((request) => request.status === 'received')) return 'completed';
  throw notReady();
}

/**
 * 衣服跟着变宽 and its 扩展比例 at ① (a share of a part's size, clamped to GROWTH_RANGE): lays the parts sheets out again
 * with or without the wider parts, worked out again for another share. Without a matching pose image the parts grow all
 * round. Sends nothing.
 */
export async function setReskinWiden(runId: string, change: boolean | { enabled?: boolean; limit?: number }): Promise<ReskinRunRecord> {
  const record = await requireRun(runId), wanted = typeof change === 'boolean' ? { enabled: change } : change;
  const waveState = editableSheetsState(record);
  const choice = widenChoiceOf(record), before = record.widen;
  if (!choice) throw notReady();
  const enabled = wanted.enabled ?? (choice === 'pose' || before?.mode === 'even' ? before!.enabled : false);
  const limit = clampGrowth(wanted.limit ?? (choice === 'pose' || before?.mode === 'even' ? before!.limit : undefined) ?? (choice === 'pose' ? GROWTH_LIMIT : EVEN_GROWTH));
  const same = choice === 'pose' || before?.mode === 'even' ? before!.enabled === enabled && (before!.limit ?? GROWTH_LIMIT) === limit : !enabled && limit === EVEN_GROWTH;
  if (same) return record;
  active.add(runId);
  try {
    const template = await templateOf(record), reference = (await getBlob(blobKey.reference(runId)))!;
    // Only the share changes while it is off: the sheets stay as they are.
    if (!enabled && !before?.enabled && choice === 'even') { record.widen = await widenAllRound(record, template, reference, limit, false); await persistRun(record); return record; }
    if (waveState === 'unsent') trimOrCancelUnsentWave(record, latestSheetGroup(record.requests));
    record.errorCode = null;
    const gone = Object.keys(before?.parts ?? {}).filter((regionName) => !before?.heads?.includes(regionName));
    if (choice === 'even') record.widen = await widenAllRound(record, template, reference, limit, enabled);
    else if ((before?.limit ?? GROWTH_LIMIT) === limit) record.widen = { ...before!, enabled, limit };
    else {
      // Also while it is off, so that turning it on shows this share. Smaller, the pose image may leave no part to widen: then none is, and the choice stays.
      const widen = await widenAfterPose(record, template, reference, limit);
      record.widen = widen.reason === 'failed' ? { ...before!, enabled: false } : { ...widen, reason: 'ok', enabled };
    }
    // Pictures of parts no longer widened go; the rest were written anew.
    const stale = gone.filter((regionName) => !(regionName in (record.widen?.parts ?? {}))).flatMap((regionName) => [blobKey.widened(runId, regionName), blobKey.picture(runId, regionName)]);
    for (const key of stale) await deleteBlob(key);
    await layOutSheets(record, template, reference);
    return record;
  } finally { releaseRun(runId); }
}

function trimRuleSignature(rule: SlotTrimRule | undefined): string {
  return rule ? `${[...rule.trimEdges].sort().join(',')}:${Math.round(rule.trimRatio * 100)}` : '';
}

/**
 * Updates `record.slotAlignment` from pre-generation manual edits on Step ① (`部件版`) and immediately re-lays out
 * the silhouette sheets & prompts locally (`0` network requests, `< 1s`), enforcing core-anatomy & switch-group guardrails.
 */
export async function updateReskinSlotAlignment(
  runId: string,
  patch: Partial<Pick<SlotAlignmentPlan, 'omittedRegions' | 'absorptions' | 'trims' | 'regionNotes' | 'userRegionOverrides'>>,
): Promise<ReskinRunRecord> {
  const record = await requireRun(runId);
  const waveState = editableSheetsState(record);
  if ((record.partMode ?? 'template') !== 'free') throw notReady();
  active.add(runId);
  try {
    const template = await templateOf(record);
    const reference = (await getBlob(blobKey.reference(runId)))!;
    const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
    const descriptors = describeTemplateAlignmentSlots({
      template,
      doc,
      hasWeaponReference: Boolean(record.hasWeaponReference),
    });
    const prev = record.slotAlignment;
    record.slotAlignment = sanitizeAndEnforceSlotAlignment(
      {
        ...(prev ?? {}),
        ...patch,
        source: 'user-edited',
      },
      descriptors,
      {
        poseIndex: record.pose ?? null,
        defaultSource: 'user-edited',
      },
    );
    if (patch.trims !== undefined && (record.customSheetPartOverrides || record.customSheetPartBoxes)) {
      const oldTrimByRegion = new Map((prev?.trims ?? []).map((t) => [t.regionName, trimRuleSignature(t)]));
      const newTrimByRegion = new Map((record.slotAlignment.trims ?? []).map((t) => [t.regionName, trimRuleSignature(t)]));
      const nextCustom = { ...(record.customSheetPartOverrides ?? {}) };
      const nextBoxes = { ...(record.customSheetPartBoxes ?? {}) };
      const candidateRegions = new Set([...Object.keys(nextCustom), ...Object.keys(nextBoxes)]);
      let changedCustom = false;
      for (const regionName of candidateRegions) {
        if ((oldTrimByRegion.get(regionName) ?? '') !== (newTrimByRegion.get(regionName) ?? '')) {
          delete nextCustom[regionName];
          delete nextBoxes[regionName];
          await deleteBlob(sheetPartOverrideBlobKey(runId, regionName));
          await deleteBlob(sheetPartBaselineBlobKey(runId, regionName));
          changedCustom = true;
        }
      }
      if (changedCustom) {
        record.customSheetPartOverrides = Object.keys(nextCustom).length > 0 ? nextCustom : undefined;
        record.customSheetPartBoxes = Object.keys(nextBoxes).length > 0 ? nextBoxes : undefined;
      }
    }
    if (waveState === 'unsent') trimOrCancelUnsentWave(record, latestSheetGroup(record.requests));
    record.errorCode = null;
    preparedCache.delete(runId);
    for (const key of [...poseDecomposeCache.keys()]) if (key.startsWith(`${runId}:`)) poseDecomposeCache.delete(key);
    await layOutSheets(record, template, reference);
    return record;
  } finally {
    releaseRun(runId);
  }
}

/** Loads the pre-override untouched cutout baseline stored before a user manually edited a single slot on Step 3. */
export async function loadReskinSheetPartBaseline(runId: string, regionName: string): Promise<Blob | null> {
  return (await getBlob(sheetPartBaselineBlobKey(runId, regionName))) ?? null;
}

/** Loads a user's saved single-slot manual crop/erase/doodle override PNG on Step 3, if present. */
export async function loadReskinSheetPartOverride(runId: string, regionName: string): Promise<Blob | null> {
  return (await getBlob(sheetPartOverrideBlobKey(runId, regionName))) ?? null;
}

/** Saves a user's single-slot manual crop/erase/doodle/expand cutout on Step 3 and patches or repacks sheets cleanly. */
export async function saveReskinSheetPartOverride(
  runId: string,
  regionName: string,
  editedBlob: Blob,
  baselineBlob?: Blob | null,
  boxDelta?: { deltaPadX: number; deltaPadY: number } | null,
): Promise<ReskinRunRecord> {
  const locked = await withRunLock(runId, async () => {
    const record = await requireRun(runId);
    const waveState = editableSheetsState(record);
    if ((record.partMode ?? 'template') !== 'free' || record.dualDomain) throw notReady();
    active.add(runId);
    try {
      const editedImg = await decodeResult(editedBlob);
      let opaqueCount = 0;
      for (let i = 3; i < editedImg.rgba.length; i += 4) {
        if (editedImg.rgba[i] >= 16) opaqueCount += 1;
      }
      if (opaqueCount < 16) throw new Error('RESKIN_PART_EMPTY');

      const deltaPadX = Math.max(0, Math.round(boxDelta?.deltaPadX ?? 0));
      const deltaPadY = Math.max(0, Math.round(boxDelta?.deltaPadY ?? 0));
      const waveGroup = latestSheetGroup(record.requests);
      const activeReqIdx = record.requests.findIndex(
        (req) => req.group === waveGroup
          && req.kind === 'sheet'
          && req.status !== 'cancelled'
          && req.plan.slots.some((slot) => slot.regionName === regionName),
      );
      const activeReq = activeReqIdx >= 0 ? record.requests[activeReqIdx] : undefined;
      const activeSlot = activeReq?.plan.slots.find((slot) => slot.regionName === regionName);

      if (deltaPadX > 0 || deltaPadY > 0) {
        const prev = record.customSheetPartBoxes?.[regionName];
        const prevImgW = Math.max(1, editedImg.width - 2 * deltaPadX);
        const prevImgH = Math.max(1, editedImg.height - 2 * deltaPadY);
        const curPlace = activeReq?.freeParts?.[regionName]
          ?? activeReq?.placements?.[regionName]
          ?? (prev ? { offsetX: 0, offsetY: 0, width: prev.width, height: prev.height } : undefined)
          ?? (activeReq && activeSlot && activeReq.plan.scale > 0
            ? {
                offsetX: 0,
                offsetY: 0,
                width: Math.max(1, Math.round(activeSlot.width / activeReq.plan.scale)),
                height: Math.max(1, Math.round(activeSlot.height / activeReq.plan.scale)),
              }
            : undefined);
        const scaleX = curPlace && curPlace.width > 0 ? prevImgW / curPlace.width : 1;
        const scaleY = curPlace && curPlace.height > 0 ? prevImgH / curPlace.height : 1;
        const placeDeltaX = deltaPadX > 0 ? Math.max(1, Math.round(deltaPadX / scaleX)) : 0;
        const placeDeltaY = deltaPadY > 0 ? Math.max(1, Math.round(deltaPadY / scaleY)) : 0;
        const nextWidth = curPlace ? curPlace.width + 2 * placeDeltaX : editedImg.width;
        const nextHeight = curPlace ? curPlace.height + 2 * placeDeltaY : editedImg.height;
        record.customSheetPartBoxes = {
          ...(record.customSheetPartBoxes ?? {}),
          [regionName]: {
            extraPadX: (prev?.extraPadX ?? 0) + placeDeltaX,
            extraPadY: (prev?.extraPadY ?? 0) + placeDeltaY,
            width: nextWidth,
            height: nextHeight,
          },
        };
      }

      const existingBaseline = await getBlob(sheetPartBaselineBlobKey(runId, regionName));
      const blobs: Array<[string, Blob | null]> = [
        [sheetPartOverrideBlobKey(runId, regionName), pngBlob(editedImg)],
      ];
      if (baselineBlob && !existingBaseline) {
        blobs.push([sheetPartBaselineBlobKey(runId, regionName), baselineBlob]);
      }
      record.customSheetPartOverrides = {
        ...(record.customSheetPartOverrides ?? {}),
        [regionName]: Date.now(),
      };

      if (waveState === 'unsent' && deltaPadX === 0 && deltaPadY === 0) {
        const reqIdx = record.requests.findIndex(
          (req) => req.group === waveGroup
            && req.kind === 'sheet'
            && !req.operationId
            && req.status !== 'received'
            && req.status !== 'cancelled'
            && req.plan.slots.some((slot) => slot.regionName === regionName),
        );
        const targetSlot = reqIdx >= 0
          ? record.requests[reqIdx].plan.slots.find((slot) => slot.regionName === regionName)
          : undefined;
        if (
          reqIdx >= 0
          && targetSlot
          && targetSlot.width === editedImg.width
          && targetSlot.height === editedImg.height
        ) {
          const [sheetBlob, poseSheetBlob] = await Promise.all([
            getBlob(blobKey.sheet(runId, reqIdx)),
            getBlob(sheetPoseBlobKey(runId, reqIdx)),
          ]);
          if (sheetBlob) {
            const silhouetteSheet = await decodeResult(sheetBlob);
            const poseSheet = poseSheetBlob ? await decodeResult(poseSheetBlob).catch(() => null) : null;
            const patched = patchSingleSlotOnSheets(record.requests[reqIdx].plan, poseSheet, silhouetteSheet, regionName, editedImg);
            if (patched) {
              if (poseSheet !== null) {
                blobs.push([sheetPoseBlobKey(runId, reqIdx), pngBlob(patched.poseSheet)]);
              }
              blobs.push([blobKey.sheet(runId, reqIdx), pngBlob(patched.silhouetteSheet)]);
              record.errorCode = null;
              preparedCache.delete(runId);
              poseAuditCache.delete(runId);
              await persistRunWith(record, blobs);
              return record;
            }
          }
        }
      }

      for (const [k, b] of blobs) {
        if (b) await persistBlob(k, b);
      }
      const template = await templateOf(record);
      const reference = (await getBlob(blobKey.reference(runId)))!;
      record.errorCode = null;
      preparedCache.delete(runId);
      poseAuditCache.delete(runId);
      await layOutSheets(record, template, reference);
      return record;
    } finally {
      releaseRun(runId);
    }
  });
  if (!locked.acquired) throw notReady();
  return locked.value;
}

/** Clears a single-slot manual crop/erase/expand override on Step 3 and restores the automatic cutout & default box for that slot cleanly. */
export async function resetReskinSheetPartOverride(
  runId: string,
  regionName: string,
): Promise<ReskinRunRecord> {
  const locked = await withRunLock(runId, async () => {
    const record = await requireRun(runId);
    const waveState = editableSheetsState(record);
    if ((record.partMode ?? 'template') !== 'free' || record.dualDomain) throw notReady();
    active.add(runId);
    try {
      if (record.customSheetPartOverrides && regionName in record.customSheetPartOverrides) {
        const nextCustom = { ...record.customSheetPartOverrides };
        delete nextCustom[regionName];
        record.customSheetPartOverrides = Object.keys(nextCustom).length > 0 ? nextCustom : undefined;
      }
      let hadBoxExpansion = false;
      if (record.customSheetPartBoxes && regionName in record.customSheetPartBoxes) {
        hadBoxExpansion = true;
        const nextBoxes = { ...record.customSheetPartBoxes };
        delete nextBoxes[regionName];
        record.customSheetPartBoxes = Object.keys(nextBoxes).length > 0 ? nextBoxes : undefined;
      }

      const template = await templateOf(record);
      const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
      const gripHands = weaponGrippingHandRegionsOfDoc(template, doc);
      const baselineBlob = !hadBoxExpansion && waveState === 'unsent' && !gripHands.has(regionName)
        ? await getBlob(sheetPartBaselineBlobKey(runId, regionName))
        : undefined;

      if (!hadBoxExpansion && waveState === 'unsent' && baselineBlob) {
        const waveGroup = latestSheetGroup(record.requests);
        const reqIdx = record.requests.findIndex(
          (req) => req.group === waveGroup
            && req.kind === 'sheet'
            && !req.operationId
            && req.status !== 'received'
            && req.status !== 'cancelled'
            && req.plan.slots.some((slot) => slot.regionName === regionName),
        );
        if (reqIdx >= 0) {
          const [sheetBlob, poseSheetBlob] = await Promise.all([
            getBlob(blobKey.sheet(runId, reqIdx)),
            getBlob(sheetPoseBlobKey(runId, reqIdx)),
          ]);
          if (sheetBlob) {
            const baselineImg = await decodeResult(baselineBlob);
            const silhouetteSheet = await decodeResult(sheetBlob);
            const poseSheet = poseSheetBlob ? await decodeResult(poseSheetBlob).catch(() => null) : null;
            const patched = patchSingleSlotOnSheets(record.requests[reqIdx].plan, poseSheet, silhouetteSheet, regionName, baselineImg);
            if (patched) {
              record.errorCode = null;
              preparedCache.delete(runId);
              poseAuditCache.delete(runId);
              await persistRunWith(record, [
                [sheetPartOverrideBlobKey(runId, regionName), null],
                [sheetPartBaselineBlobKey(runId, regionName), null],
                ...(poseSheet !== null ? [[sheetPoseBlobKey(runId, reqIdx), pngBlob(patched.poseSheet)] as [string, Blob]] : []),
                [blobKey.sheet(runId, reqIdx), pngBlob(patched.silhouetteSheet)],
              ]);
              return record;
            }
          }
        }
      }

      await deleteBlob(sheetPartOverrideBlobKey(runId, regionName));
      await deleteBlob(sheetPartBaselineBlobKey(runId, regionName));
      const reference = (await getBlob(blobKey.reference(runId)))!;
      record.errorCode = null;
      preparedCache.delete(runId);
      poseAuditCache.delete(runId);
      await layOutSheets(record, template, reference);
      return record;
    } finally {
      releaseRun(runId);
    }
  });
  if (!locked.acquired) throw notReady();
  return locked.value;
}

/**
 * Updates (or clears when `nextLabel` is null/empty) a per-run semantic slot label override (`customSlotLabels[regionName]`).
 * - At `generated` / `preview` / `done`: persists locally in `< 10ms` (`0` network requests) so focused repaint prompts & sheet bitmap labels immediately adopt it.
 * - At `sheets` (Step ①): also re-lays out unsent/completed sheets locally so Panel ③'s 5×7 bitmap label updates at once.
 */
export async function setReskinSlotLabel(
  runId: string,
  regionName: string,
  nextLabel: string | null,
): Promise<ReskinRunRecord> {
  const locked = await withRunLock(runId, async () => {
    const record = await requireRun(runId);
    const allowed = record.status === 'done'
      || (record.status === 'waiting' && ['sheets', 'generated', 'preview'].includes(record.checkpoint ?? ''));
    if (active.has(runId) || !allowed || isLegacyRun(record) || !regionName.trim()) throw notReady();
    const cleaned = nextLabel ? resolveSlotLabelInput(nextLabel) : '';
    const prevVal = record.customSlotLabels?.[regionName] ?? '';
    if (cleaned === prevVal) return record;
    active.add(runId);
    try {
      const nextMap: Record<string, string> = { ...(record.customSlotLabels ?? {}) };
      if (cleaned) nextMap[regionName] = cleaned;
      else delete nextMap[regionName];
      record.customSlotLabels = Object.keys(nextMap).length > 0 ? nextMap : undefined;
      preparedCache.delete(runId);

      if (record.status === 'waiting' && record.checkpoint === 'sheets' && (record.partMode ?? 'template') === 'free' && !record.dualDomain) {
        const waveGroup = latestSheetGroup(record.requests);
        const waveReqs = record.requests.filter((req) => req.group === waveGroup && (req.kind === 'sheet' || req.kind === 'weapon'));
        const waveSheets = waveReqs.filter((req) => req.kind === 'sheet');
        const isUnsent = waveSheets.length > 0 && waveReqs.every((req) => !req.operationId && req.status !== 'received');
        const isCompleted = waveSheets.length > 0 && hasCompletedGeneration(record) && waveSheets.every((req) => req.status === 'received');
        if (isUnsent || isCompleted) {
          if (isUnsent) trimOrCancelUnsentWave(record, waveGroup);
          const template = await templateOf(record);
          const reference = await getBlob(blobKey.reference(runId));
          if (reference) {
            record.errorCode = null;
            await layOutSheets(record, template, reference);
            return record;
          }
        }
      }

      await persistRun(record);
      return record;
    } finally {
      releaseRun(runId);
    }
  });
  if (!locked.acquired) throw notReady();
  return locked.value;
}

/**
 * Explicitly runs VLM visual slot-topology alignment (`slot-topology-alignment`) against the approved pose image
 * (or uploaded character reference when pose step was skipped) and re-lays out Step ① (`部件版`).
 */
export async function rerunReskinVlmSlotAlignment(
  runId: string,
  options?: { modelId?: string; resetUserOverrides?: boolean },
): Promise<ReskinRunRecord> {
  const record = await requireRun(runId);
  const waveState = editableSheetsState(record);
  if ((record.partMode ?? 'template') !== 'free') throw notReady();
  active.add(runId);
  try {
    const template = await templateOf(record);
    const reference = (await getBlob(blobKey.reference(runId)))!;
    const [files, targetBlob, designBlob] = await Promise.all([
      spineFilesOf(template),
      record.pose != null ? poseBlob(record, record.pose) : Promise.resolve(reference),
      record.design != null ? getBlob(blobKey.result(runId, record.design)) : Promise.resolve(undefined),
    ]);
    if (!targetBlob) throw notReady();
    const doc = readSkel(files.skeletonBytes);
    const targetImage = await decodeResult(targetBlob);
    const designImage = designBlob ? await decodeResult(designBlob).catch(() => null) : null;
    let templateGuideImage: RgbaImage | null = null;
    try {
      const framingOpts = protagonistPoseFramingOf(template, doc);
      templateGuideImage = (await cachedPoseFrame(template, doc, framingOpts)).guide;
    } catch {
      try {
        const loadedTpl = await loadTemplateForReskin(template);
        const tplOrigs = allTemplateOriginalsOf(template, loadedTpl);
        templateGuideImage = buildRigPoseFrame(template, doc, tplOrigs, {
          canvasSize: GUIDE_SIZE,
          ...protagonistPoseFramingOf(template, doc),
        }).frame.guide;
      } catch {
        templateGuideImage = null;
      }
    }
    const descriptors = describeTemplateAlignmentSlots({
      template,
      doc,
      hasWeaponReference: Boolean(record.hasWeaponReference),
    });
    const baselineOmitted = headExtraRegionsOfDoc(template, doc);
    const keptOverrides = options?.resetUserOverrides ? undefined : record.slotAlignment?.userRegionOverrides;

    const vlmRes = await requestVlmSlotAlignment({
      modelId: options?.modelId || record.vlmModelId || readPreferredVlmModelId() || undefined,
      targetPoseImage: targetImage,
      designImage,
      templateGuideImage,
      slots: descriptors,
      userPrompt: record.userPrompt,
      hasWeaponReference: Boolean(record.hasWeaponReference),
      poseIndex: record.pose ?? null,
      baselineOmitted,
      userRegionOverrides: keptOverrides,
    });
    if (!vlmRes.ok) {
      throw new Error(vlmRes.code === 'VLM_NOT_CONFIGURED' ? 'RESKIN_VLM_NOT_CONFIGURED' : `RESKIN_VLM_FAILED:${vlmRes.code}`);
    }
    record.slotAlignment = vlmRes.plan;
    if (options?.resetUserOverrides) {
      record.customSheetPartOverrides = undefined;
      record.customSheetPartBoxes = undefined;
      for (const [staleKey] of await staleSheetPartOverrideBlobs(runId)) {
        await deleteBlob(staleKey);
      }
    }
    if (waveState === 'unsent') trimOrCancelUnsentWave(record, latestSheetGroup(record.requests));
    record.errorCode = null;
    preparedCache.delete(runId);
    for (const key of [...poseDecomposeCache.keys()]) if (key.startsWith(`${runId}:`)) poseDecomposeCache.delete(key);
    await layOutSheets(record, template, reference);
    return record;
  } finally {
    releaseRun(runId);
  }
}

/** Switches step ① between template-locked mode and free-shape mode, relayouting sheets locally (starts a new wave if re-editing a completed run). Sends nothing. */
export async function setReskinPartMode(runId: string, mode: ReskinPartMode): Promise<ReskinRunRecord> {
  const record = await requireRun(runId);
  const waveState = editableSheetsState(record);
  const current: ReskinPartMode = record.partMode ?? 'template';
  if (current === mode) return record;
  active.add(runId);
  try {
    const template = await templateOf(record), reference = (await getBlob(blobKey.reference(runId)))!;
    record.partMode = mode === 'free' ? 'free' : undefined;
    record.pipelineVersion = undefined;
    record.dualDomain = null;
    record.customSheetPartOverrides = undefined;
    record.customSheetPartBoxes = undefined;
    for (const [staleKey] of await staleSheetPartOverrideBlobs(runId)) {
      await deleteBlob(staleKey);
    }
    if (waveState === 'unsent') trimOrCancelUnsentWave(record, latestSheetGroup(record.requests));
    record.errorCode = null;
    await layOutSheets(record, template, reference);
    return record;
  } finally { releaseRun(runId); }
}

/**
 * 1-click Step 3 budget-cap fallback: switches all `'redesign'` companions on `runId` to `'harmonize'`
 * (`0` extra companion/phantom-completion requests) and immediately re-lays out Stage B sheets locally!
 */
export async function switchRunCompanionsToHarmonize(runId: string): Promise<ReskinRunRecord> {
  const locked = await withRunLock(runId, async () => {
    const record = await requireRun(runId);
    if (active.has(runId) || isLegacyRun(record)) throw notReady();
    active.add(runId);
    try {
      const template = await templateOf(record);
      const skelDoc = readSkel((await spineFilesOf(template)).skeletonBytes);
      const dna = templateDnaOfDoc(template, skelDoc);
      const currentPolicies: Record<string, ReskinCompanionPolicy> = {
        ...(record.userConfig?.companionPolicies ?? {}),
        ...(record.companionPolicies ?? {}),
      };
      const nextPolicies: Record<string, ReskinCompanionPolicy> = { ...currentPolicies };
      for (const comp of dna.companions) {
        const cur = nextPolicies[comp.assetId] ?? comp.defaultPolicy;
        if (cur === 'redesign') {
          nextPolicies[comp.assetId] = 'harmonize';
        }
      }
      record.companionPolicies = nextPolicies;
      if (record.userConfig) {
        record.userConfig = {
          ...record.userConfig,
          companionPolicies: { ...nextPolicies },
        };
      }
      if (record.errorCode === BUDGET_CAP_EXCEEDED_CODE) {
        record.errorCode = null;
      }

      if (record.status === 'waiting' && record.checkpoint === 'sheets') {
        const reference = (await getBlob(blobKey.reference(runId)))!;
        const waveGroup = latestSheetGroup(record.requests);
        const waveReqs = record.requests.filter((r) => r.group === waveGroup && (r.kind === 'sheet' || r.kind === 'weapon'));
        if (waveReqs.length > 0 && waveReqs.every((r) => !r.operationId && r.status !== 'received')) {
          trimOrCancelUnsentWave(record, waveGroup);
        }
        preparedCache.delete(runId);
        await layOutSheets(record, template, reference);
        return record;
      }

      if (record.status === 'waiting' && (record.checkpoint === 'design' || record.checkpoint === 'pose')) {
        const { prePlan } = await compileRunPreExecutionPlan(record, template, skelDoc);
        record.executionPlan = summarizeExecutionPlan(prePlan);
        await persistRun(record);
        return record;
      }

      if (record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'))) {
        const { prepared } = await preparedForRecord(record);
        await rebuildPage(record, prepared);
        await persistRun(record);
        return record;
      }

      await persistRun(record);
      return record;
    } finally {
      releaseRun(runId);
    }
  });
  if (!locked.acquired) throw notReady();
  return locked.value;
}

/**
 * Generates one standalone exploded free-parts sheet from the approved design sheet (or uploaded character image)
 * plus optional weapon image and optional user reference image. Works at step ①, ②, ③ or done without disturbing picked parts.
 */
export async function generateExplodedSheet(
  runId: string, note: string, choice: ReskinModelChoice | null, onProgress: ReskinProgress, deps: ReskinServiceDeps = defaultReskinDeps, extraReference?: Blob | null, customPrompt?: string | null,
): Promise<ReskinRunRecord> {
  const locked = await withRunLock(runId, async () => {
    const initial = await requireRun(runId);
    const canRun = (item: ReskinRunRecord) => item.status === 'done' || (item.status === 'waiting' && ['sheets', 'generated', 'preview'].includes(item.checkpoint ?? ''));
    if (active.has(runId) || !canRun(initial) || isLegacyRun(initial)) throw notReady();
    if (!initial.fake && (!choice || !isReskinModel(choice))) throw new Error('RESKIN_MODEL_UNSUPPORTED');
    const extra = extraReference ? await normalizePicture(extraReference, 'PART') : null;
    const record = await requireRun(runId);
    if (active.has(runId) || !canRun(record) || isLegacyRun(record)) throw notReady();
    const wasDone = record.status === 'done', previousCheckpoint = record.checkpoint;
    active.add(runId);
    try {
      const reference = (await getBlob(blobKey.reference(runId)))!;
      const bg = pickRunBackground(record, [decodePng(await bytesOf(reference)), ...(await colourPictures(record)), ...(extra ? [decodePng(await bytesOf(extra))] : [])]);
      const group = Math.max(0, ...record.requests.map((request) => request.group)) + 1;
      const index = record.requests.length;
      record.requests.push(newRequest('exploded', group, planExplodedRequest(bg), note.trim()));
      record.status = 'generating'; record.errorCode = null;
      await persistRun(record);
      let outcome: Outcome = { outcome: 'received', errorCode: null };
      const detail = { sheet: 1, of: 1 };
      if (cancelRequested.has(runId) || isDeleted(runId)) outcome = { outcome: 'cancelled', errorCode: null };
      else if (record.fake) {
        let release: (() => void) | null = null;
        try {
          release = await requestConcurrencyPool.acquire({
            key: runId,
            isCancelled: () => cancelRequested.has(runId) || isDeleted(runId),
            onQueued: () => onProgress('queued', detail),
          });
          onProgress('generating', detail);
          try {
            const effectiveWeaponPolicy = record.weaponPolicy ?? record.userConfig?.weaponPolicy ?? (record.hasWeaponReference ? 'custom_ref' : 'keep_original');
            const attachWpn = Boolean(record.hasWeaponReference && effectiveWeaponPolicy === 'custom_ref');
            const fakeRoles: ReskinReferenceRole[] = [
              record.design != null ? 'reskin-design-sheet' : 'reskin-target-character',
              ...(attachWpn ? ['reskin-target-weapon' as const] : []),
              ...(extra ? ['reskin-part-reference' as const] : []),
            ];
            const fakePrompt = [record.userPrompt, note.trim() ? `修改要求：${note.trim()}` : ''].filter(Boolean).join('\n');
            const trimmedCustom = typeof customPrompt === 'string' ? customPrompt.trim() : '';
            record.requests[index].finalPrompt = trimmedCustom
              ? syncReskinPromptBackgroundHex(trimmedCustom, bg)
              : compileReskinPreviewPrompt({
                outputKind: 'reskin-exploded',
                roles: fakeRoles,
                userPrompt: fakePrompt,
                width: record.requests[index].plan.width,
                height: record.requests[index].plan.height,
                backgroundColor: bg,
              }).finalPrompt;
          } catch { /* non-fatal in offline fake mode */ }
          await persistBlob(blobKey.result(runId, index), pngBlob(fakeExplodedSheet(bg)));
        } catch (error) {
          if (error instanceof QueueCancelledError || cancelRequested.has(runId) || isDeleted(runId)) outcome = { outcome: 'cancelled', errorCode: null };
          else throw error;
        } finally { release?.(); }
      } else {
        const effectiveWeaponPolicy = record.weaponPolicy ?? record.userConfig?.weaponPolicy ?? (record.hasWeaponReference ? 'custom_ref' : 'keep_original');
        const weapon = record.hasWeaponReference && effectiveWeaponPolicy === 'custom_ref' ? await getBlob(blobKey.weaponReference(runId)) : null;
        const references = withoutRepeats([
          await characterInput(record, reference),
          ...(weapon ? [await referenceInput('weapon-picture', weapon, 'reskin-target-weapon', 'uploaded')] : []),
          ...(extra ? [await referenceInput('exploded-reference', extra, 'reskin-part-reference', 'uploaded')] : []),
        ]);
        const prompt = [record.userPrompt, note.trim() ? `修改要求：${note.trim()}` : ''].filter(Boolean).join('\n');
        outcome = await sendRequest(record, index, choice!, deps, references, prompt, 'reskin-exploded', (state) => onProgress(state === 'queued' ? 'queued' : 'generating', detail), customPrompt);
      }
      if (isDeleted(runId)) return record;
      if (outcome.outcome === 'paused') { record.errorCode = 'RESKIN_RECEIVE_PAUSED'; await persistRun(record); return record; }
      if (outcome.outcome !== 'received') {
        record.requests[index].status = outcome.outcome; record.requests[index].errorCode = outcome.errorCode;
        record.status = wasDone ? 'done' : 'waiting'; record.checkpoint = wasDone ? null : previousCheckpoint;
        record.errorCode = outcome.outcome === 'cancelled' ? null : outcome.errorCode ?? 'RESKIN_FAILED';
        await persistRun(record); return record;
      }
      await applyExplodedResult(record, index);
      record.status = wasDone ? 'done' : 'waiting'; record.checkpoint = wasDone ? null : previousCheckpoint;
      record.errorCode = record.requests[index].status === 'received' ? null : record.requests[index].errorCode;
      await persistRun(record);
      onProgress('done');
      return record;
    } catch (error) {
      if (isDeleted(runId) || errorCode(error) === 'RESKIN_RUN_DELETED') return record;
      if (record.requests.some((request) => request.status === 'sent')) { record.errorCode = 'RESKIN_RECEIVE_PAUSED'; await persistRun(record); return record; }
      record.status = wasDone ? 'done' : 'waiting'; record.checkpoint = wasDone ? null : previousCheckpoint;
      record.errorCode = errorCode(error); await persistRun(record);
      return record;
    } finally { releaseRun(runId, true); }
  });
  if (!locked.acquired) throw notReady();
  return locked.value;
}

/** 直接替换 for standalone exploded free-parts sheet: keeps already-transparent PNGs or keys out solid backgrounds locally. Sends nothing. */
export async function uploadExplodedSheet(runId: string, file: Blob): Promise<ReskinRunRecord> {
  const canRun = (item: ReskinRunRecord) => item.status === 'done' || (item.status === 'waiting' && ['sheets', 'generated', 'preview'].includes(item.checkpoint ?? ''));
  const initial = await requireRun(runId);
  if (active.has(runId) || !canRun(initial) || isLegacyRun(initial)) throw notReady();
  const picture = await normalizeUpload(file);
  const decoded = decodePng(await bytesOf(picture));
  let hasAlpha = false, hasOpaque = false;
  for (let i = 3; i < decoded.rgba.length; i += 4) {
    if (decoded.rgba[i] < 250) hasAlpha = true;
    if (decoded.rgba[i] > 10) hasOpaque = true;
  }
  if (!hasOpaque) throw new Error('RESKIN_UPLOAD_EMPTY');
  const record = await requireRun(runId);
  if (active.has(runId) || !canRun(record) || isLegacyRun(record)) throw notReady();
  active.add(runId);
  try {
    const defaultBg = useStudioGrayCanvas(record) ? STUDIO_MID_GRAY_HEX : '#22cc44';
    const transparent = hasAlpha
      ? picture
      : pngBlob(
        isNeutralStudioBackground([decoded.rgba[0], decoded.rgba[1], decoded.rgba[2]])
          ? (await matteRgbaImage(decoded, { minSpeckShare: 0 })).image
          : extractExplodedSheet(decoded),
      );
    const group = Math.max(0, ...record.requests.map((request) => request.group)) + 1;
    const index = record.requests.length;
    record.requests.push({ ...newRequest('exploded', group, planExplodedRequest(defaultBg), ''), status: 'received', uploaded: true, fromStep: true });
    record.errorCode = null;
    await persistRunWith(record, [
      [blobKey.result(runId, index), picture],
      [blobKey.exploded(runId, index), transparent],
    ]);
    return record;
  } finally { releaseRun(runId); }
}

/** ① or the design step, 返回修改: nothing was sent, so the record goes away; once a request was sent or parts were generated it stays as it is, to be opened again from the list. */
export async function discardPreparedRun(runId: string): Promise<void> {
  const record = await requireRun(runId).catch(() => undefined);
  if (!record) return;
  if (active.has(runId) || record.status !== 'waiting' || !['sheets', 'design', 'pose'].includes(record.checkpoint ?? '')) throw notReady();
  if (record.requests.some((request) => request.operationId) || hasCompletedGeneration(record)) return;
  forget(runId); await deleteRun(runId);
}

/** Deletes a run at any time — including while generating/resuming — stopping future writes and requesting Host cancellation best-effort. */
export async function deleteReskinRun(runId: string, deps: ReskinServiceDeps = defaultReskinDeps): Promise<void> {
  const wasActive = active.has(runId);
  deletedRuns.add(runId);
  cancelRequested.add(runId);
  requestConcurrencyPool.cancelQueued(runId);
  const record = await requireRun(runId).catch(() => undefined);
  forget(runId);
  await deleteRun(runId);
  broadcastRunsChanged(runId, 'deleted');
  if (record) {
    for (const request of record.requests) {
      if (request.operationId && request.status !== 'received') {
        void cancelOperation(request.operationId, projectIdOf(runId), deps);
      }
    }
  }
  if (!wasActive && !active.has(runId)) {
    cancelRequested.delete(runId);
    deletedRuns.delete(runId);
  }
}

/**
 * A parts sheet did not come back. With nothing paid for yet that ends the run; otherwise (a design sheet, a pose
 * image, another sheet) it waits at ① again, with only the unfinished requests left to send.
 */
export async function stopFirstGeneration(record: ReskinRunRecord, index: number, outcome: 'failed' | 'cancelled' | 'unknown', code: string | null): Promise<void> {
  record.requests[index].status = outcome; record.requests[index].errorCode = code;
  if (!hasPaidResult(record.requests)) {
    record.status = outcome; record.errorCode = code; record.checkpoint = null;
    return persistRun(record);
  }
  const unsent = unsendUnfinished(record.requests);
  record.status = 'waiting'; record.checkpoint = 'sheets';
  record.errorCode = outcome === 'cancelled' ? 'RESKIN_GENERATION_CANCELLED' : outcome === 'unknown' ? 'RESKIN_OUTCOME_UNKNOWN' : code ?? 'RESKIN_FAILED';
  // An unreadable result must not be taken for the new one.
  await persistRunWith(record, unsent.map((position) => [blobKey.result(record.runId, position), null]));
}

/** Sheet wave finished: every part shows its new version, auto-detected absent parts get reversible hidden versions, and the page is written. Re-running on an already-generated run keeps prior versions and records `lastRepaint` for 1-click undo. */
export async function finishWaveGeneration(record: ReskinRunRecord, prepared: PreparedReskin, waveGroup: number): Promise<void> {
  record.status = 'processing'; await persistRun(record);
  const hadPicks = Object.keys(record.picks).length > 0;
  const waveRequests = record.requests
    .map((request, index) => ({ request, index }))
    .filter(({ request }) => request.group === waveGroup && (request.kind === 'sheet' || request.kind === 'weapon'));
  const nextPicks: Record<string, number> = hadPicks ? { ...record.picks } : defaultPicks(record.requests);
  const touchedRegions = new Set<string>();
  if (hadPicks) {
    for (const { request, index } of waveRequests) {
      if (request.kind === 'sheet' && request.status === 'received') {
        for (const regionName of producedRegionsOf(request)) { nextPicks[regionName] = index; touchedRegions.add(regionName); }
      }
    }
    for (const { request, index } of waveRequests) {
      if (request.kind === 'weapon' && request.status === 'received' && request.weapon) {
        for (const regionName of producedRegionsOf(request)) { nextPicks[regionName] = index; touchedRegions.add(regionName); }
      }
    }
  }
  for (const regionName of record.autoHiddenRegions ?? []) {
    if (hadPicks ? touchedRegions.has(regionName) : regionName in nextPicks) continue;
    const original = prepared.templateOriginals.get(regionName);
    if (!original) continue;
    const { width, height } = original;
    const blank = createImage(width, height);
    const detail = createImage(width * SHARP_SCALE, height * SHARP_SCALE);
    const idx = record.requests.length;
    const plan: SheetPlan = { sheetIndex: -1, width, height, scale: 1, backgroundColor: '#000000', slots: [{ regionName, x: 0, y: 0, width, height }], detailLossWarning: false };
    record.requests.push({ ...newRequest('repaint', waveGroup, plan, ''), status: 'received', uploaded: true, hidden: true });
    const versionKey = blobKey.version(record.runId, idx, regionName);
    const detailKey = blobKey.upload(record.runId, idx);
    await persistBlob(versionKey, pngBlob(blank)); imageCache.set(versionKey, blank);
    await persistBlob(detailKey, pngBlob(detail)); imageCache.set(detailKey, detail);
    nextPicks[regionName] = idx;
    touchedRegions.add(regionName);
  }

  // Register UV-extracted phantom textures (`${runId}:phantom-uv:${regionName}`) not already produced by a completion sheet
  // as a zero-cost local version (`uploaded: true`, `trackRole: 'phantom-completion'`) so Step 4 `view.parts`, version switching,
  // 1-click undo, and `repaintReskinParts` treat all 41 phantom slices uniformly!
  const uvPrefix = phantomUvBlobKey(record.runId, '');
  const completionProduced = new Set<string>();
  let phantomAssetId: string | undefined;
  for (const { request } of waveRequests) {
    if (request.trackRole === 'phantom-completion' && request.status === 'received') {
      phantomAssetId ??= request.trackEntityId;
      for (const rName of producedRegionsOf(request)) completionProduced.add(rName);
    }
  }
  const uvEntries: Array<{ regionName: string; blob: Blob; image: RgbaImage }> = [];
  for (const key of await listBlobKeys(record.runId)) {
    if (!key.startsWith(uvPrefix)) continue;
    const rName = key.slice(uvPrefix.length);
    if (!rName || completionProduced.has(rName)) continue;
    const blob = await getBlob(key);
    if (!blob) continue;
    const img = await decodeResult(blob).catch(() => null);
    if (img) uvEntries.push({ regionName: rName, blob, image: img });
  }
  if (uvEntries.length > 0) {
    if (!phantomAssetId) {
      try {
        const tpl = await templateOf(record);
        const dna = await templateDnaOf(tpl);
        phantomAssetId = dna.companions.find((c) => c.kind === 'phantom_avatar')?.assetId;
      } catch { /* optional */ }
    }
    const uvReqIdx = record.requests.length;
    const uvRegionNames = uvEntries.map((e) => e.regionName).sort();
    const uvPlan: SheetPlan = {
      sheetIndex: -1,
      width: 64,
      height: 64,
      scale: 1,
      backgroundColor: '#000000',
      slots: uvRegionNames.map((regionName) => ({ regionName, x: 0, y: 0, width: 64, height: 64 })),
      detailLossWarning: false,
    };
    record.requests.push({
      ...newRequest('repaint', waveGroup, uvPlan, ''),
      status: 'received',
      uploaded: true,
      trackRole: 'phantom-completion',
      ...(phantomAssetId ? { trackEntityId: phantomAssetId } : {}),
      producedRegions: uvRegionNames,
    });
    for (const entry of uvEntries) {
      const vKey = blobKey.version(record.runId, uvReqIdx, entry.regionName);
      await persistBlob(vKey, entry.blob);
      imageCache.set(vKey, entry.image);
      nextPicks[entry.regionName] = uvReqIdx;
      touchedRegions.add(entry.regionName);
    }
  }

  if (hadPicks && touchedRegions.size > 0) {
    record.lastRepaint = beginRepaint(record.picks, [...touchedRegions], waveGroup);
    record.partWiden = undefined;
  }
  record.picks = nextPicks;
  record.sheetCount = waveRequests.filter(({ request }) => request.kind === 'sheet').length || record.sheetCount;
  await rebuildPage(record, prepared);
  record.status = 'waiting'; record.checkpoint = 'generated'; record.errorCode = null;
  await persistRun(record);
}

/** Step ②: sends the active wave's parts sheets that have no result yet, in order, and waits at 'generated'. When re-run on an already-completed wave, lays out a fresh wave first. */
export async function generateReskinRun(runId: string, choice: ReskinModelChoice | null, onProgress: ReskinProgress, deps: ReskinServiceDeps = defaultReskinDeps, customPrompts?: Readonly<Record<string, string>>): Promise<ReskinRunRecord> {
  const locked = await withRunLock(runId, async () => {
    const record = await requireRun(runId);
    if (active.has(runId) || record.status !== 'waiting' || record.checkpoint !== 'sheets') throw notReady();
    if (!record.fake && (!choice || !isReskinModel(choice))) throw new Error('RESKIN_MODEL_UNSUPPORTED');
    active.add(runId);
    try {
      let waveGroup = latestSheetGroup(record.requests);
      let sheets = record.requests.map((request, index) => ({ request, index })).filter(({ request }) => request.kind === 'sheet' && request.group === waveGroup);
      if (hasCompletedGeneration(record) && sheets.length > 0 && sheets.every(({ request }) => request.status === 'received')) {
        const template = await templateOf(record), reference = (await getBlob(blobKey.reference(runId)))!;
        await layOutSheets(record, template, reference);
        waveGroup = latestSheetGroup(record.requests);
        sheets = record.requests.map((request, index) => ({ request, index })).filter(({ request }) => request.kind === 'sheet' && request.group === waveGroup);
      }
      const weapons = record.requests.map((request, index) => ({ request, index })).filter(({ request }) => request.kind === 'weapon' && request.group === waveGroup);

      // Upfront Stage B wave budget gate: check `occupied + pendingWaveRequests > autoBudgetCap` BEFORE firing half-wave paid calls (including in `fake: true` when `autoBudgetCap` is explicitly set)!
      const budgetCap = normalizeAutoBudgetCap(record.autoBudgetCap);
      if (budgetCap !== null) {
        const pendingWaveRequests = sheets.filter(
          ({ request }) => !request.uploaded && request.status !== 'received' && !request.operationId,
        ).length + weapons.filter(
          ({ request }) => !request.uploaded && (request.status === 'pending' || request.status === 'sent') && !request.operationId,
        ).length;
        if (pendingWaveRequests > 0) {
          const summary = await getBudgetSummary({
            runId: record.runId,
            ...(record.batchId ? { batchId: record.batchId } : {}),
            recordRequests: record.requests,
            activeWaveToExclude: waveGroup,
          });
          if (summary.occupied + pendingWaveRequests > budgetCap) {
            record.status = 'waiting';
            record.checkpoint = 'sheets';
            record.errorCode = BUDGET_CAP_EXCEEDED_CODE;
            if (record.executionPlan) {
              record.executionPlan = { ...record.executionPlan, status: 'paused_budget_cap' };
            }
            await persistRun(record);
            throw new Error(BUDGET_CAP_EXCEEDED_CODE);
          }
        }
      }

      record.status = 'generating'; record.checkpoint = 'generated'; record.errorCode = null; await persistRun(record);
      const { template, reference, prepared } = await preparedForRecord(record);
      const skelDoc = readSkel((await spineFilesOf(template)).skeletonBytes);
      const dna = templateDnaOfDoc(template, skelDoc);
      const runConfig = resolveRunUserConfig(record, dna);
      const hasCompanionEntities = dna.companions.length > 0 && dna.primaryEntity.entityKind === 'humanoid_protagonist';
      const paletteImgs = record.fake ? await loadTargetPaletteImages(record, reference) : [];
      let allOriginalsMap: Map<string, RgbaImage> | null = null;
      const getAllOriginals = () => {
        if (!allOriginalsMap) {
          allOriginalsMap = new Map(prepared.templateOriginals);
          for (const p of template.runtimeSets[0]?.parts ?? []) {
            if (!allOriginalsMap.has(p.regionName)) {
              allOriginalsMap.set(p.regionName, extractOriginalPart(prepared.pagePma, p.region));
            }
          }
        }
        return allOriginalsMap;
      };

      const total = sheets.length + weapons.length;
      for (const [position, { request, index }] of sheets.entries()) {
        if (request.status === 'received') continue;
        let outcome: Outcome = { outcome: 'received', errorCode: null };
        const detail = { sheet: position + 1, of: total };
        const isCompanionSheet = request.trackRole === 'phantom-completion' || request.trackRole === 'companion-sheet';
        const compAsset = isCompanionSheet && request.trackEntityId
          ? dna.companions.find((c) => c.assetId === request.trackEntityId) ?? null
          : null;
        const sameTrackOffset = sheets
          .slice(0, position)
          .filter((s) => s.request.trackRole === request.trackRole && (s.request.trackEntityId ?? null) === (request.trackEntityId ?? null))
          .length;
        // Prioritize Step 3 `sheet:<position>` user edits over earlier Composer `phantom-completion:*` / `companion-sheet:*` draft keys!
        const sheetCustom = customPrompts?.[`sheet:${position}`]
          ?? (request.trackRole === 'phantom-completion' ? customPrompts?.[`phantom-completion:${sameTrackOffset}`] : undefined)
          ?? (request.trackRole === 'companion-sheet' && request.trackEntityId ? customPrompts?.[`companion-sheet:${request.trackEntityId}:${sameTrackOffset}`] : undefined);
        if (!(await getBlob(blobKey.result(runId, index)))) {
          if (cancelRequested.has(runId) || isDeleted(runId)) outcome = { outcome: 'cancelled', errorCode: null };
          else if (record.fake) {
            let release: (() => void) | null = null;
            try {
              release = await requestConcurrencyPool.acquire({
                key: runId,
                isCancelled: () => cancelRequested.has(runId) || isDeleted(runId),
                onQueued: () => onProgress('queued', detail),
              });
              onProgress('generating', detail);
              if (sheetCustom?.trim()) {
                request.finalPrompt = syncReskinPromptBackgroundHex(sheetCustom.trim(), request.plan.backgroundColor);
              }
              let out: RgbaImage;
              if (request.dualDomainKind === 'appendages' && record.dualDomain?.appendagePlan) {
                const poseMatted = await loadPoseMasterMatted(record);
                const wpnBlob = record.hasWeaponReference ? await getBlob(blobKey.weaponReference(runId)) : null;
                out = fakeAppendageSheetResult(
                  record.dualDomain.appendagePlan,
                  poseMatted,
                  wpnBlob ? decodePng(await bytesOf(wpnBlob)) : null,
                );
              } else if (request.dualDomainKind === 'paperdoll' && record.dualDomain) {
                const poseMatted = await loadPoseMasterMatted(record);
                const charBlob = record.design != null ? await getBlob(blobKey.result(runId, record.design)) : reference;
                const charImg = charBlob ? await decodeResult(charBlob) : decodePng(await bytesOf(reference));
                const stage = prepareCrossStructurePoseStage({
                  template,
                  skelBytes: (await spineFilesOf(template)).skeletonBytes,
                  canvasSize: GUIDE_SIZE,
                });
                const sh = record.dualDomain.paperDollBundle.sheets[request.dualDomainSheetIndex ?? 0];
                out = fakePaperDollSheetResult(sh, poseMatted, stage.viewport, charImg);
              } else if (isCompanionSheet) {
                const sheet = decodePng(await bytesOf((await getBlob(blobKey.sheet(runId, index)))!));
                const allOrig = getAllOriginals();
                const customOverrides = record.customSheetPartOverrides
                  ? await loadCustomSheetPartOverrides(record)
                  : new Map<string, RgbaImage>();
                const laidOutBySlot = new Map<string, RgbaImage>();
                for (const sl of request.plan.slots) {
                  const orig = allOrig.get(sl.regionName);
                  if (!orig) continue;
                  const fb = request.freeParts?.[sl.regionName];
                  const targetPlace: PartPlacement = fb ?? { offsetX: 0, offsetY: 0, width: orig.width, height: orig.height };
                  const baseLaid = fb ? layInto(orig, fb) : orig;
                  const overrideImg = customOverrides.get(sl.regionName);
                  if (overrideImg) {
                    const fitted = fitOverrideImageToSlotBox(overrideImg, targetPlace);
                    const combined = createImage(targetPlace.width, targetPlace.height);
                    for (let p = 0; p < targetPlace.width * targetPlace.height; p += 1) {
                      const idx = p * 4;
                      const ovA = fitted.rgba[idx + 3];
                      if (ovA < 16) continue;
                      const baseA = baseLaid.rgba[idx + 3];
                      if (baseA >= 16) {
                        combined.rgba[idx] = baseLaid.rgba[idx];
                        combined.rgba[idx + 1] = baseLaid.rgba[idx + 1];
                        combined.rgba[idx + 2] = baseLaid.rgba[idx + 2];
                        combined.rgba[idx + 3] = Math.max(baseA, ovA);
                      } else {
                        combined.rgba[idx] = fitted.rgba[idx];
                        combined.rgba[idx + 1] = fitted.rgba[idx + 1];
                        combined.rgba[idx + 2] = fitted.rgba[idx + 2];
                        combined.rgba[idx + 3] = ovA;
                      }
                    }
                    laidOutBySlot.set(sl.regionName, combined);
                  } else {
                    laidOutBySlot.set(sl.regionName, baseLaid);
                  }
                }
                let compFakePaletteImgs = paletteImgs;
                if (request.trackEntityId && record.companionReferenceAssetIds?.includes(request.trackEntityId)) {
                  const compRefBlob = await getBlob(blobKey.companionReference(runId, request.trackEntityId));
                  if (compRefBlob) compFakePaletteImgs = [decodePng(await bytesOf(compRefBlob))];
                }
                out = fakeRepaintThemedTrackSheet(sheet, request.plan, laidOutBySlot, compFakePaletteImgs, request.note);
              } else {
                const sheet = (await getBlob(blobKey.sheet(runId, index)))!;
                const reqPlaceholders = new Set<string>([
                  ...prepared.placeholders,
                  ...Object.keys(request.freeParts ?? {}),
                ]);
                out = request.partMode === 'free'
                  ? fakeRepaintFreeSheet(decodePng(await bytesOf(sheet)), request.plan.backgroundColor, reqPlaceholders, request.plan)
                  : fakeRepaintSheet(decodePng(await bytesOf(sheet)), request.plan.backgroundColor);
              }
              await persistBlob(blobKey.result(runId, index), pngBlob(out));
            } catch (error) {
              if (error instanceof QueueCancelledError || cancelRequested.has(runId) || isDeleted(runId)) outcome = { outcome: 'cancelled', errorCode: null };
              else throw error;
            } finally { release?.(); }
          } else {
            const sheet = (await getBlob(blobKey.sheet(runId, index)))!;
            if (request.dualDomainKind === 'appendages') {
              const references = await dualDomainAppendageReferences(record, index, sheet, reference);
              outcome = await sendRequest(record, index, choice!, deps, references, record.userPrompt, 'reskin-appendages', (state) => onProgress(state === 'queued' ? 'queued' : 'generating', detail), sheetCustom);
            } else if (request.dualDomainKind === 'paperdoll') {
              const prevPd = sheets.slice(0, position).reverse().find((s) => s.request.dualDomainKind === 'paperdoll' && s.request.status === 'received');
              const anchor = prevPd ? await getBlob(blobKey.result(runId, prevPd.index)) : undefined;
              const references = await dualDomainPaperDollReferences(record, index, sheet, reference, anchor);
              outcome = await sendRequest(record, index, choice!, deps, references, record.userPrompt, 'reskin-paperdoll', (state) => onProgress(state === 'queued' ? 'queued' : 'generating', detail), sheetCustom);
            } else {
              const outputKind = request.partMode === 'free' ? 'reskin-sheet-free' : 'reskin-sheet';
              // Only reuse a previous sheet as style anchor when it belongs to the exact same entity track!
              const prevSameTrack = sheets
                .slice(0, position)
                .reverse()
                .find((s) => (
                  s.request.status === 'received'
                  && (s.request.trackRole ?? 'protagonist') === (request.trackRole ?? 'protagonist')
                  && (s.request.trackEntityId ?? null) === (request.trackEntityId ?? null)
                ));
              const previous = prevSameTrack ? await getBlob(blobKey.result(runId, prevSameTrack.index)) : undefined;
              const references = await sheetReferences(record, index, sheet, reference, template, { anchor: previous });
              const hasCompRef = Boolean(compAsset && record.companionReferenceAssetIds?.includes(compAsset.assetId));
              const trackExtra = compAsset
                ? resolveCompanionSheetPromptExtra(compAsset, request.trackRole === 'phantom-completion', hasCompRef)
                : '';
              const isSecondaryView = !isCompanionSheet && Boolean(request.viewKind && request.viewKind !== 'front' && request.viewKind !== 'local_variant');
              const hasOwnViewPose = Boolean(
                isSecondaryView && request.viewGroupId && (await viewPoseBlob(record, request.viewGroupId)),
              );
              const viewNote = isSecondaryView ? viewSheetPromptNote(request.viewKind, hasOwnViewPose) : '';
              const slotNote = outputKind === 'reskin-sheet-free'
                ? [
                    freeSheetSlotNote(request.plan),
                    !isCompanionSheet ? slotAlignmentSheetNote(request.plan, record.slotAlignment) : '',
                  ].filter(Boolean).join('\n')
                : '';
              const promptText = [record.userPrompt, trackExtra, viewNote, slotNote].filter(Boolean).join('\n');
              outcome = await sendRequest(record, index, choice!, deps, references, promptText, outputKind, (state) => onProgress(state === 'queued' ? 'queued' : 'generating', detail), sheetCustom);
            }
          }
        }
        if (isDeleted(runId)) return record;
        if (outcome.outcome === 'paused') { record.errorCode = 'RESKIN_RECEIVE_PAUSED'; await persistRun(record); return record; }
        if (outcome.outcome !== 'received') { await stopFirstGeneration(record, index, outcome.outcome, outcome.errorCode); return record; }
        try { await applyResult(record, index, prepared); }
        catch (error) {
          if (isDeleted(runId) || errorCode(error) === 'RESKIN_RUN_DELETED') return record;
          if (errorCode(error) !== 'RESKIN_RESULT_UNREADABLE') throw error;
          await stopFirstGeneration(record, index, 'failed', 'RESKIN_RESULT_UNREADABLE'); return record;
        }
        await persistRun(record);
      }
      // The weapon request: when it fails or is cancelled, the weapon stays as the parts sheet has it.
      for (const [offset, { request, index }] of weapons.entries()) {
        if (request.status !== 'pending' && request.status !== 'sent') continue;
        let outcome: Outcome = { outcome: 'received', errorCode: null };
        const detail = { sheet: sheets.length + offset + 1, of: total };
        const weaponCustom = customPrompts?.[`weapon:${offset}`] ?? (offset === 0 ? customPrompts?.['weapon:0'] : undefined);
        const wpnRegionName = request.plan.slots[0].regionName;
        const baseWpnName = parseVirtualLrRegionName(wpnRegionName)?.baseRegionName ?? wpnRegionName;
        const isAutoThemeWeapon = runConfig.weaponPolicy === 'auto_theme' || !record.hasWeaponReference;
        const wpnUnitMeta = dna.weaponGroups.flatMap((g) => g.units).find((u) => u.regionName === baseWpnName);
        if (!(await getBlob(blobKey.result(runId, index)))) {
          if (cancelRequested.has(runId) || isDeleted(runId)) outcome = { outcome: 'cancelled', errorCode: null };
          else if (record.fake) {
            let release: (() => void) | null = null;
            try {
              release = await requestConcurrencyPool.acquire({
                key: runId,
                isCancelled: () => cancelRequested.has(runId) || isDeleted(runId),
                onQueued: () => onProgress('queued', detail),
              });
              onProgress('generating', detail);
              if (weaponCustom?.trim()) {
                request.finalPrompt = syncReskinPromptBackgroundHex(weaponCustom.trim(), request.plan.backgroundColor);
              }
              let wpnOrig = prepared.originals.get(baseWpnName) ?? prepared.templateOriginals.get(baseWpnName);
              if (!wpnOrig) {
                const partMeta = template.runtimeSets[0]?.parts.find((p) => p.regionName === baseWpnName);
                wpnOrig = partMeta ? extractOriginalPart(prepared.pagePma, partMeta.region) : createImage(128, 128, [128, 128, 128, 255]);
              }
              const tintedWpnOrig = isAutoThemeWeapon ? tintWeaponForFakeAutoTheme(wpnOrig, paletteImgs) : wpnOrig;
              await persistBlob(blobKey.result(runId, index), pngBlob(fakeRepaintWeapon(request.plan, tintedWpnOrig)));
            } catch (error) {
              if (error instanceof QueueCancelledError || cancelRequested.has(runId) || isDeleted(runId)) outcome = { outcome: 'cancelled', errorCode: null };
              else throw error;
            } finally { release?.(); }
          } else {
            const canvas = (await getBlob(blobKey.sheet(runId, index)))!;
            const wpnGuideBlob = hasCompanionEntities
              ? await protagonistTemplateGuideOf(runId, template)
              : await guideNoWeaponOf(runId, template);
            const references = await weaponReferences(record, index, canvas, reference, wpnGuideBlob);
            const wpnPrompt = (request.trackRole === 'multi-weapon' || isAutoThemeWeapon)
              ? [record.userPrompt, resolveMultiWeaponPromptExtra({ regionName: baseWpnName, label: wpnUnitMeta?.label ?? baseWpnName }, isAutoThemeWeapon)].filter(Boolean).join('\n')
              : record.userPrompt;
            outcome = await sendRequest(record, index, choice!, deps, references, wpnPrompt, 'reskin-weapon', (state) => onProgress(state === 'queued' ? 'queued' : 'generating', detail), weaponCustom);
          }
        }
        if (isDeleted(runId)) return record;
        if (outcome.outcome === 'paused') { record.errorCode = 'RESKIN_RECEIVE_PAUSED'; await persistRun(record); return record; }
        if (outcome.outcome !== 'received') { request.status = outcome.outcome; request.errorCode = outcome.errorCode; await persistRun(record); continue; }
        await applyResult(record, index, prepared); await persistRun(record);
      }
      onProgress('processing');
      await finishWaveGeneration(record, prepared, waveGroup);
      onProgress('done');
      return record;
    } catch (error) {
      if (isDeleted(runId) || errorCode(error) === 'RESKIN_RUN_DELETED') return record;
      if (errorCode(error) === BUDGET_CAP_EXCEEDED_CODE) throw error;
      // A request may be in flight: keep the run for resumePendingRuns instead of discarding it.
      if (record.requests.some((request) => request.status === 'sent')) { record.errorCode = 'RESKIN_RECEIVE_PAUSED'; await persistRun(record); return record; }
      record.status = 'failed'; record.errorCode = errorCode(error); record.checkpoint = null; await persistRun(record);
      return record;
    } finally { releaseRun(runId, true); }
  });
  if (!locked.acquired) throw notReady();
  return locked.value;
}

/**
 * Steps ② and ③: redraws only the chosen parts. Each received request becomes the new version of
 * its parts at once, so a repaint that stops half way keeps what was already paid for.
 */
export async function repaintReskinParts(
  runId: string, input: { regions: string[]; note: string; choice: ReskinModelChoice | null; /** Optional picture for the pieces being redrawn. */ reference?: Blob | null; /** Optional override mode for this repaint ('template' or 'free'); defaults to the run's mode. */ partMode?: ReskinPartMode; /** Optional per-slot user-edited Chinese prompt overrides (`repaint:sheet:0`, `repaint:weapon`). */ customPrompts?: Readonly<Record<string, string>> },
  onProgress: ReskinProgress, deps: ReskinServiceDeps = defaultReskinDeps,
): Promise<{ record: ReskinRunRecord; failedRegions: string[]; errorCode: string | null }> {
  const locked = await withRunLock(runId, async () => {
    const record = await requireRun(runId);
    if (active.has(runId) || record.status !== 'waiting' || (record.checkpoint !== 'generated' && record.checkpoint !== 'preview') || isLegacyRun(record)) throw notReady();
    if (!input.regions.length) throw new Error('RESKIN_REPAINT_EMPTY');
    if (!record.fake && (!input.choice || !isReskinModel(input.choice))) throw new Error('RESKIN_MODEL_UNSUPPORTED');
    // Checked before anything changes: an unreadable picture sends nothing and leaves the run as it was.
    const part = input.reference ? await normalizePicture(input.reference, 'PART') : null;
    if (active.has(runId)) throw notReady();
    active.add(runId);
    const previousLast: ReskinLastRepaint | null = record.lastRepaint;
    const first = record.requests.length;
    const notReceived = () => record.requests.slice(first).filter((request) => request.status !== 'received');
    const endWithout = (stopped: ReskinRequest['status'], code: string | null) => {
      for (const request of notReceived()) { request.status = stopped; request.errorCode ??= code; }
      if (!record.requests.slice(first).some((request) => request.status === 'received')) record.lastRepaint = previousLast;
      record.status = 'waiting';
      return notReceived().flatMap(regionsOf);
    };
    try {
      const { template, reference, prepared: cachedPrepared } = await preparedForRecord(record);
      const prepared: PreparedReskin = {
        ...cachedPrepared,
        templateOriginals: new Map(cachedPrepared.templateOriginals),
        originals: new Map(cachedPrepared.originals),
        freeParts: new Map(cachedPrepared.freeParts),
      };
      const skelDoc = readSkel((await spineFilesOf(template)).skeletonBytes);
      const dna = templateDnaOfDoc(template, skelDoc);
      const runConfig = resolveRunUserConfig(record, dna);
      const companionByRegion = new Map<string, CompanionAsset>();
      for (const comp of dna.companions) {
        const p = runConfig.companionPolicies[comp.assetId];
        if (p === 'redesign' || p === 'harmonize') {
          for (const rName of comp.activeRegions) companionByRegion.set(rName, comp);
        }
      }

      // Augment `prepared` with companion/phantom & virtual L/R originals so local part repaint works on `kl_*`, `ctm_*`, `Yniao_*`, and `__LR_L/__LR_R`!
      const runtimePartByName = new Map((template.runtimeSets[0]?.parts ?? []).map((p) => [p.regionName, p]));
      for (const rName of input.regions) {
        if (prepared.templateOriginals.has(rName) && prepared.originals.has(rName)) continue;
        const parsedLr = parseVirtualLrRegionName(rName);
        const baseName = parsedLr?.baseRegionName ?? rName;
        const meta = runtimePartByName.get(baseName);
        if (!meta) continue;
        const origImg = prepared.templateOriginals.get(baseName) ?? extractOriginalPart(prepared.pagePma, meta.region);
        if (!prepared.templateOriginals.has(rName)) prepared.templateOriginals.set(rName, origImg);
        if (!prepared.originals.has(rName)) prepared.originals.set(rName, origImg);
      }

      const repaintMode: ReskinPartMode = input.partMode ?? record.partMode ?? 'template';
      const baseFreeParts = repaintMode === 'free' ? await freePartsForTemplate(template) : new Map<string, PartPlacement>();
      if (repaintMode === 'free') {
        for (const rName of input.regions) {
          if (baseFreeParts.has(rName)) continue;
          const compOwner = companionByRegion.get(rName);
          const parsedLr = parseVirtualLrRegionName(rName);
          if (compOwner) {
            const orig = prepared.templateOriginals.get(rName);
            if (orig && (compOwner.kind === 'phantom_avatar' || isFreeShapeCandidate(template, rName))) {
              const room = Math.min(96, Math.max(12, Math.ceil(0.22 * Math.max(orig.width, orig.height))));
              baseFreeParts.set(rName, {
                width: orig.width + 2 * room,
                height: orig.height + 2 * room,
                offsetX: -room,
                offsetY: -room,
              });
            }
          } else if (parsedLr && baseFreeParts.has(parsedLr.baseRegionName)) {
            baseFreeParts.set(rName, { ...baseFreeParts.get(parsedLr.baseRegionName)! });
          }
        }
      }

      const repaintFreeCtx = repaintMode === 'free'
        ? await freeModeContext(record, template, prepared.templateOriginals, prepared.parts, baseFreeParts, { targetRegions: input.regions })
        : undefined;
      const companionRepaintLabels = dna.companions.length > 0
        ? buildCompanionSlotLabels(template, skelDoc, dna.companions, record.customSlotLabels)
        : new Map<string, string>();
      const repaintLabels = repaintFreeCtx
        ? repaintFreeCtx.labels
        : buildSlotLabels(template, prepared.parts, undefined, undefined, undefined, record.customSlotLabels);
      for (const [rName, cLabel] of companionRepaintLabels) {
        repaintLabels.set(rName, cLabel);
      }
      if (record.customSlotLabels) {
        for (const [rName, customLbl] of Object.entries(record.customSlotLabels)) {
          const cleanCustom = sanitizeSlotLabel(customLbl);
          if (cleanCustom) repaintLabels.set(rName, cleanCustom);
        }
      }
      for (const rName of input.regions) {
        if (!repaintLabels.has(rName)) {
          repaintLabels.set(rName, sanitizeSlotLabel(rName) || 'PART');
        }
      }
      for (const [rName] of companionByRegion) {
        const meta = runtimePartByName.get(rName);
        if (!meta || prepared.templateOriginals.has(rName)) continue;
        const orig = extractOriginalPart(prepared.pagePma, meta.region);
        prepared.templateOriginals.set(rName, orig);
        prepared.originals.set(rName, orig);
      }
      const repaintFreeParts = new Map<string, PartPlacement>(
        repaintMode === 'free' ? (repaintFreeCtx?.placements ?? baseFreeParts) : [],
      );
      for (const rName of input.regions) {
        const isCompOrLr = companionByRegion.has(rName) || Boolean(parseVirtualLrRegionName(rName));
        if (!isCompOrLr && prepared.heads.has(rName)) continue;
        const widenLimit = record.partWiden?.[rName]?.limit ?? 0;
        if (widenLimit <= 0) continue;
        const orig = prepared.templateOriginals.get(rName);
        if (!orig) continue;
        if (repaintMode !== 'free' && !isCompOrLr) continue;
        const widenBox = computeUniformWidenBox(orig.width, orig.height, widenLimit);
        const curPick = record.picks[rName] ?? ORIGINAL_VERSION;
        const curReq = curPick !== ORIGINAL_VERSION ? record.requests[curPick] : undefined;
        const pickedFree = curReq?.freeParts?.[rName];
        const isUnshiftedSingle = curReq?.uploaded === true && Boolean(
          pickedFree && pickedFree.offsetX === 0 && pickedFree.offsetY === 0
          && (pickedFree.width !== orig.width || pickedFree.height !== orig.height),
        );
        let unionBox = widenBox;
        const existingFree = repaintFreeParts.get(rName);
        if (existingFree) unionBox = unionPartPlacements(unionBox, existingFree);
        if (pickedFree && !isUnshiftedSingle) unionBox = unionPartPlacements(unionBox, pickedFree);
        repaintFreeParts.set(rName, unionBox);
      }
      const outlines = repaintMode === 'template' && prepared.partMode === 'free' ? await outlinesOf(record) : null;
      const sizeFor = (regionName: string) => {
        if (!companionByRegion.has(regionName) && prepared.heads.has(regionName)) return prepared.heads.get(regionName)!;
        if (repaintFreeParts.has(regionName)) return repaintFreeParts.get(regionName)!;
        if (prepared.partMode === 'free' && repaintMode === 'template') return outlines?.widened.get(regionName)?.placement ?? prepared.templateOriginals.get(regionName)!;
        return prepared.originals.get(regionName) ?? prepared.templateOriginals.get(regionName)!;
      };
      const poseCtx = record.pose != null ? await poseReferenceContextOf(record, template, prepared) : null;
      const softClamp = await softClampRegionsOf(record, template);
      const images = await currentImages(record, prepared, 1, poseCtx, softClamp);
      const sizeMap = new Map<string, { regionName: string; width: number; height: number; weapon: boolean }>();
      for (const p of prepared.parts.filter(isRedrawn)) {
        if (companionByRegion.has(p.regionName)) continue;
        const box = sizeFor(p.regionName);
        sizeMap.set(p.regionName, { regionName: p.regionName, width: box.width, height: box.height, weapon: p.lane === 'weapon' });
      }
      for (const [rName] of companionByRegion) {
        const meta = runtimePartByName.get(rName);
        if (!meta) continue;
        if (!prepared.templateOriginals.has(rName)) {
          const orig = extractOriginalPart(prepared.pagePma, meta.region);
          prepared.templateOriginals.set(rName, orig);
          prepared.originals.set(rName, orig);
        }
        const box = sizeFor(rName);
        sizeMap.set(rName, { regionName: rName, width: box.width, height: box.height, weapon: false });
      }
      for (const rName of Object.keys(record.picks)) {
        if (sizeMap.has(rName)) continue;
        const parsedLr = parseVirtualLrRegionName(rName);
        if (parsedLr && prepared.templateOriginals.has(rName)) {
          const box = sizeFor(rName);
          sizeMap.set(rName, { regionName: rName, width: box.width, height: box.height, weapon: false });
        }
      }

      const sizes = [...sizeMap.values()];
      const known = new Set(sizes.map((size) => size.regionName));
      const regions = input.regions.filter((region) => known.has(region));
      if (!regions.length) throw new Error('RESKIN_REPAINT_EMPTY');
      const note = input.note.trim();
      // Rigid single-weapon & multi-weapon (`228 庞德`, `206 樊稠`, `201 张宝`, `233 华佗`, `6011 郭嘉`) reshape routing:
      // Any selected rigid weapon unit uses its dedicated grip-guided `weapon` request whenever a weapon reference exists,
      // `weaponPolicy === 'auto_theme'`, or that unit is currently picked from a shaped `weapon` version!
      const singleTarget = await weaponTargetOf(template);
      const rigidWeaponMap = await rigidWeaponUnitsOf(template, skelDoc);
      const reshapeWeaponEntries: Array<{
        regionName: string;
        target: NonNullable<typeof singleTarget>;
        isMultiWeapon: boolean;
        weaponGroupId?: string;
      }> = [];
      for (const region of regions) {
        if (!prepared.originals.has(region)) continue;
        const curPick = record.picks[region];
        const currentlyShaped = curPick !== undefined && curPick !== ORIGINAL_VERSION && record.requests[curPick]?.kind === 'weapon';
        const wantsWeaponReshape = Boolean(record.hasWeaponReference || part || runConfig.weaponPolicy === 'auto_theme' || currentlyShaped);
        if (!wantsWeaponReshape) continue;
        if (singleTarget && singleTarget.regionName === region && rigidWeaponMap.size <= 1) {
          reshapeWeaponEntries.push({ regionName: region, target: singleTarget, isMultiWeapon: false });
        } else if (rigidWeaponMap.has(region)) {
          const desc = rigidWeaponMap.get(region)!;
          reshapeWeaponEntries.push({
            regionName: region,
            target: desc.target,
            isMultiWeapon: !(singleTarget && singleTarget.regionName === region),
            weaponGroupId: desc.groupId,
          });
        }
      }
      const reshapeWeaponSet = new Set(reshapeWeaponEntries.map((e) => e.regionName));
      const sheetRegions = regions.filter((region) => !reshapeWeaponSet.has(region));
      const repaintAvoidImages = [...images.values(), ...(repaintFreeCtx ? [...repaintFreeCtx.poseParts.values()] : []), decodePng(await bytesOf(reference)), ...(await colourPictures(record)), ...(part ? [decodePng(await bytesOf(part))] : [])];

      // Partition `sheetRegions` by entity track so protagonist & each companion/phantom repaint against their own pose image!
      const protagonistSheetRegions = sheetRegions.filter((r) => !companionByRegion.has(r));
      const companionRegionsByAsset = new Map<string, { comp: CompanionAsset; regions: string[] }>();
      for (const r of sheetRegions) {
        const comp = companionByRegion.get(r);
        if (!comp) continue;
        let bucket = companionRegionsByAsset.get(comp.assetId);
        if (!bucket) {
          bucket = { comp, regions: [] };
          companionRegionsByAsset.set(comp.assetId, bucket);
        }
        bucket.regions.push(r);
      }

      const sheetOptions = repaintMode === 'free'
        ? { labels: repaintLabels, labelBand: LABEL_BAND_PX, minShortSide: FREE_MIN_SHORT_SIDE, maxSlotsPerSheet: FREE_MAX_SLOTS_PER_SHEET }
        : { labels: repaintLabels };
      let sharedBackground: string | undefined;
      const plannedTrackSheets: Array<{
        plan: SheetPlan;
        trackRole?: 'phantom-completion' | 'companion-sheet';
        trackEntityId?: string;
        comp?: CompanionAsset;
      }> = [];

      if (protagonistSheetRegions.length > 0) {
        const protPlanned = planRepaint({
          sizes,
          selected: protagonistSheetRegions,
          avoidImages: repaintAvoidImages,
          note,
          maxSheets: repaintMode === 'free' ? freeSheetMaxCount(protagonistSheetRegions.length, FREE_MAX_SLOTS_PER_SHEET) : SHEET_MAX_COUNT,
          sheetOptions,
        });
        sharedBackground = protPlanned.background;
        for (const plan of protPlanned.plans) {
          plannedTrackSheets.push({ plan });
        }
      }

      for (const { comp, regions: compRegs } of companionRegionsByAsset.values()) {
        const compPlanned = planRepaint({
          sizes,
          selected: compRegs,
          avoidImages: repaintAvoidImages,
          note,
          maxSheets: repaintMode === 'free' ? freeSheetMaxCount(compRegs.length, FREE_MAX_SLOTS_PER_SHEET) : SHEET_MAX_COUNT,
          sheetOptions,
          ...(sharedBackground ? { backgroundColor: sharedBackground } : {}),
        });
        sharedBackground ??= compPlanned.background;
        const trackRole = comp.kind === 'phantom_avatar' ? 'phantom-completion' : 'companion-sheet';
        for (const plan of compPlanned.plans) {
          plannedTrackSheets.push({ plan, trackRole, trackEntityId: comp.assetId, comp });
        }
      }

      const background = sharedBackground ?? pickRunBackground(record, repaintAvoidImages);
      const group = Math.max(0, ...record.requests.map((request) => request.group)) + 1;
      record.lastRepaint = beginRepaint(record.picks, regions, group);
      const repaintVgAnalysis = viewGroupsOfDoc(template, skelDoc, prepared.templateOriginals);
      const repaintRoutedCloth = repaintFreeCtx?.clothChainRegions ?? new Set<string>();
      record.requests.push(...plannedTrackSheets.map(({ plan, trackRole, trackEntityId }) => {
        const slotNames = plan.slots.map((slot) => slot.regionName);
        const useFreeTrackMode = repaintMode === 'free' || Boolean(trackRole && slotNames.some((name) => repaintFreeParts.has(name)));
        const freeEntries = useFreeTrackMode ? slotNames.filter((name) => repaintFreeParts.has(name)).map((name) => [name, repaintFreeParts.get(name)!] as const) : [];
        const hasRoutedCloth = useFreeTrackMode && repaintRoutedCloth.size > 0 && slotNames.some((name) => repaintRoutedCloth.has(name) && repaintFreeParts.has(name));
        const lrEntries = slotNames
          .map((name) => {
            const parsed = parseVirtualLrRegionName(name);
            return parsed ? ([name, { baseRegion: parsed.baseRegionName, side: parsed.side === 'left' ? 'L' as const : 'R' as const }] as const) : null;
          })
          .filter((e): e is NonNullable<typeof e> => Boolean(e));
        // If all slots on a protagonist repaint sheet belong to one secondary view (e.g. all `back` or `side_right`),
        // tag the request with that view so `sheetReferences` routes it to the matching view pose or design-leading order!
        let repaintViewGroupId: string | undefined;
        let repaintViewKind: TemplatePartView | undefined;
        if (!trackRole && repaintVgAnalysis.majorViewGroups.length >= 2 && slotNames.length > 0) {
          const baseNames = slotNames.map((n) => parseVirtualLrRegionName(n)?.baseRegionName ?? n);
          const gids = new Set(baseNames.map((n) => repaintVgAnalysis.regionToViewGroupId[n]).filter(Boolean));
          if (gids.size === 1) {
            const onlyGid = [...gids][0]!;
            const onlyView = repaintVgAnalysis.regionToView[baseNames[0]];
            if (onlyView && onlyView !== 'front' && onlyView !== 'local_variant') {
              repaintViewGroupId = onlyGid;
              repaintViewKind = onlyView;
            }
          }
        }
        return {
          ...newRequest('repaint', group, plan, note), heads: !trackRole,
          ...(useFreeTrackMode ? { partMode: 'free' as const } : {}),
          ...(trackRole ? { trackRole, trackEntityId } : {}),
          ...(repaintViewGroupId && repaintViewKind ? { viewGroupId: repaintViewGroupId, viewKind: repaintViewKind } : {}),
          ...(freeEntries.length ? { freeParts: Object.fromEntries(freeEntries) } : {}),
          ...(lrEntries.length ? { virtualLrMap: Object.fromEntries(lrEntries) } : {}),
          ...(hasRoutedCloth ? { clothChainRouted: true } : {}),
          ...(useFreeTrackMode || trackRole ? {} : requestOutlineMeta(record, prepared, slotNames)),
        };
      }));
      for (const entry of reshapeWeaponEntries) {
        const wPlan = await weaponCanvasOf(template, entry.target, prepared.templateOriginals.get(entry.regionName)!, background);
        record.requests.push({
          ...newRequest('weapon', group, wPlan, note),
          ...(entry.isMultiWeapon ? { trackRole: 'multi-weapon' as const } : {}),
          ...(entry.weaponGroupId ? { weaponGroupId: entry.weaponGroupId } : {}),
        });
      }
      const added = record.requests.length - first;
      record.status = 'generating'; record.errorCode = null; await persistRun(record);
      const sheetGroup = activeCompletedGroup(record);
      const allSheetRequests = record.requests.filter((request) => request.kind === 'sheet' && request.group === sheetGroup);
      const protagonistSheetRequests = allSheetRequests.filter((request) => !request.trackRole);
      const sameModePlans = protagonistSheetRequests.filter((request) => (request.partMode ?? 'template') === repaintMode).map((request) => request.plan);
      const fallbackPlans = protagonistSheetRequests.length ? protagonistSheetRequests.map((request) => request.plan) : sheetPlansOf(record);
      const anchor = protagonistSheetRegions.length ? (anchorPlan(sameModePlans, protagonistSheetRegions, background) ?? anchorPlan(fallbackPlans, protagonistSheetRegions, background)) : null;
      const anchorReq = anchor
        ? (
            protagonistSheetRequests.find((request) => request.plan.sheetIndex === anchor.sheetIndex && (request.partMode ?? 'template') === repaintMode)
            ?? protagonistSheetRequests.find((request) => request.plan.sheetIndex === anchor.sheetIndex)
            ?? allSheetRequests.find((request) => request.plan.sheetIndex === anchor.sheetIndex)
          )
        : undefined;
      // As fine as it was drawn: the model takes over how soft or crisp this picture is.
      const anchorBlob = anchor && !record.fake ? pngBlob(renderSheet(anchor, await sheetSlotImages(record, prepared, anchor, SHARP_SCALE, anchorReq, poseCtx, softClamp))) : null;
      const fakePaletteImgs = record.fake ? await loadTargetPaletteImages(record, reference) : [];
      const emptyWeaponRegions: string[] = [];
      let weaponRepaintOffset = 0;
      for (let position = 0; position < added; position += 1) {
        const index = first + position, request = record.requests[index];
        const isWeapon = request.kind === 'weapon';
        const reqWeaponRegion = isWeapon ? request.plan.slots[0]?.regionName ?? null : null;
        const isCompanionRepaintTrack = request.trackRole === 'phantom-completion' || request.trackRole === 'companion-sheet';
        const repaintPictures = new Map<string, RgbaImage>();
        const repaintPlaceholders = new Set<string>();
        const repaintGripHands = repaintFreeCtx?.gripHandRegions ?? new Set<string>();
        const repaintGripGuideParts = new Map<string, RgbaImage>();
        if (!isWeapon) {
          for (const slot of request.plan.slots) {
            const regionName = slot.regionName;
            const freeBox = request.freeParts?.[regionName];
            if (freeBox) {
              const baseOrig = prepared.templateOriginals.get(regionName)!;
              const padded = layInto(baseOrig, freeBox);
              const widenLimit = record.partWiden?.[regionName]?.limit ?? 0;
              if (repaintGripHands.has(regionName)) {
                repaintPictures.set(regionName, padded);
                repaintGripGuideParts.set(regionName, padded);
              } else {
                const decomposed = isCompanionRepaintTrack ? undefined : repaintFreeCtx?.decomposedPoseParts.get(regionName);
                let silSource = decomposed ?? padded;
                if (widenLimit > 0) {
                  const padPx = computeUniformWidenPad(baseOrig.width, baseOrig.height, widenLimit);
                  const sizedSil = silSource.width === freeBox.width && silSource.height === freeBox.height
                    ? silSource
                    : resizeRgba(silSource, freeBox.width, freeBox.height);
                  const dilatedMask = buildDilatedShapeMask(baseOrig, padPx, freeBox, sizedSil);
                  const mergedSil = cloneImage(dilatedMask);
                  for (let p = 0; p < freeBox.width * freeBox.height; p += 1) {
                    const idx = p * 4;
                    if (sizedSil.rgba[idx + 3] >= 16) {
                      mergedSil.rgba[idx] = sizedSil.rgba[idx];
                      mergedSil.rgba[idx + 1] = sizedSil.rgba[idx + 1];
                      mergedSil.rgba[idx + 2] = sizedSil.rgba[idx + 2];
                      mergedSil.rgba[idx + 3] = Math.max(mergedSil.rgba[idx + 3], sizedSil.rgba[idx + 3]);
                    }
                  }
                  silSource = mergedSil;
                }
                repaintPictures.set(regionName, silSource);
              }
              repaintPlaceholders.add(regionName);
            } else if (prepared.heads.has(regionName)) {
              const suppressPoseHead = Boolean(note && HEAD_DIRECTION_NOTE_RE.test(note));
              const poseHead = suppressPoseHead || isCompanionRepaintTrack
                ? undefined
                : (repaintFreeCtx?.decomposedPoseParts.get(regionName) ?? prepared.pictures.get(regionName));
              repaintPictures.set(regionName, poseHead ?? prepared.originals.get(regionName)!);
              if (request.partMode === 'free') repaintPlaceholders.add(regionName);
            } else if (prepared.partMode === 'free' && repaintMode === 'template') {
              repaintPictures.set(regionName, outlines?.widened.get(regionName)?.image ?? prepared.templateOriginals.get(regionName)!);
            } else if (request.partMode === 'free') {
              const tplOrig = prepared.originals.get(regionName)!;
              if (repaintGripHands.has(regionName)) {
                repaintPictures.set(regionName, tplOrig);
                repaintGripGuideParts.set(regionName, tplOrig);
              } else {
                const decomposed = isCompanionRepaintTrack ? undefined : repaintFreeCtx?.decomposedPoseParts.get(regionName);
                repaintPictures.set(regionName, decomposed ?? tplOrig);
              }
            } else {
              repaintPictures.set(regionName, prepared.pictures.get(regionName) ?? prepared.originals.get(regionName)!);
            }
          }
        }
        let sheet: RgbaImage;
        if (isWeapon) {
          sheet = renderWeaponCanvas(request.plan, prepared.templateOriginals.get(reqWeaponRegion!)!);
        } else if (request.partMode === 'free') {
          const hasExplicitEdit = Boolean(note) || Boolean(part);
          let inPlacePictures: Map<string, RgbaImage> | null = null;
          if (hasExplicitEdit) {
            const currentSlotMap = await sheetSlotImages(record, prepared, request.plan, 1, request, poseCtx, softClamp);
            const editSet = new Set<string>();
            for (const slot of request.plan.slots) {
              const regionName = slot.regionName;
              const picked = record.picks[regionName] ?? ORIGINAL_VERSION;
              if (
                picked !== ORIGINAL_VERSION
                && !record.requests[picked]?.hidden
                && !repaintGripHands.has(regionName)
                && currentSlotMap.has(regionName)
              ) {
                editSet.add(regionName);
              }
            }
            if (editSet.size > 0) {
              inPlacePictures = new Map<string, RgbaImage>();
              for (const slot of request.plan.slots) {
                const regionName = slot.regionName;
                if (editSet.has(regionName)) {
                  inPlacePictures.set(regionName, currentSlotMap.get(regionName)!);
                } else if (repaintGripHands.has(regionName)) {
                  inPlacePictures.set(regionName, renderGripPoseGuidePart(repaintGripGuideParts.get(regionName)!, request.plan.backgroundColor, true));
                } else {
                  inPlacePictures.set(regionName, renderPureSilhouettePart(repaintPictures.get(regionName)!, request.plan.backgroundColor, true));
                }
              }
            }
          }
          sheet = inPlacePictures
            ? renderSheet(request.plan, inPlacePictures)
            : renderPureSilhouetteSheet(request.plan, repaintPictures, { labels: repaintLabels, gripGuideParts: repaintGripGuideParts });
        } else {
          sheet = renderSheet(request.plan, repaintPictures, repaintPlaceholders);
        }
        const sheetBlob = pngBlob(sheet);
        await persistBlob(blobKey.sheet(runId, index), sheetBlob);
        let outcome: Outcome;
        const detail = { sheet: position + 1, of: added };
        const curWeaponOffset = isWeapon ? weaponRepaintOffset++ : -1;
        const repaintCustom = isWeapon
          ? (input.customPrompts?.[`repaint:weapon:${curWeaponOffset}`] ?? (curWeaponOffset === 0 ? input.customPrompts?.['repaint:weapon'] : undefined))
          : input.customPrompts?.[`repaint:sheet:${position}`];
        if (cancelRequested.has(runId) || isDeleted(runId)) outcome = { outcome: 'cancelled', errorCode: null };
        else if (record.fake) {
          let release: (() => void) | null = null;
          try {
            release = await requestConcurrencyPool.acquire({
              key: runId,
              isCancelled: () => cancelRequested.has(runId) || isDeleted(runId),
              onQueued: () => onProgress('queued', detail),
            });
            onProgress('repainting', detail);
            if (repaintCustom?.trim()) {
              request.finalPrompt = syncReskinPromptBackgroundHex(repaintCustom.trim(), request.plan.backgroundColor);
            }
            const isCompanionRepaint = request.trackRole === 'phantom-completion' || request.trackRole === 'companion-sheet';
            const isAutoThemeWeapon = isWeapon && !part && (runConfig.weaponPolicy === 'auto_theme' || !record.hasWeaponReference);
            const wpnOrigForFake = isWeapon ? prepared.templateOriginals.get(reqWeaponRegion!)! : null;
            let repaintFakePalette = fakePaletteImgs;
            if (isCompanionRepaint && request.trackEntityId && record.companionReferenceAssetIds?.includes(request.trackEntityId)) {
              const compRefBlob = await getBlob(blobKey.companionReference(runId, request.trackEntityId));
              if (compRefBlob) repaintFakePalette = [decodePng(await bytesOf(compRefBlob))];
            }
            const fakeOut = isWeapon
              ? fakeRepaintWeapon(
                  request.plan,
                  isAutoThemeWeapon ? tintWeaponForFakeAutoTheme(wpnOrigForFake!, fakePaletteImgs) : wpnOrigForFake!,
                )
              : isCompanionRepaint
                ? fakeRepaintThemedTrackSheet(sheet, request.plan, repaintPictures, repaintFakePalette, note, 42 * group)
                : request.partMode === 'free'
                  ? fakeRepaintFreeSheet(sheet, background, repaintPlaceholders, request.plan, 120 + 60 * group)
                  : fakeRepaintSheet(sheet, background, 120 + 60 * group);
            await persistBlob(blobKey.result(runId, index), pngBlob(fakeOut));
            outcome = { outcome: 'received', errorCode: null };
          } catch (error) {
            if (error instanceof QueueCancelledError || cancelRequested.has(runId) || isDeleted(runId)) outcome = { outcome: 'cancelled', errorCode: null };
            else throw error;
          } finally { release?.(); }
        } else if (isWeapon) {
          const wpnGuideBlob = dna.companions.length > 0 && dna.primaryEntity.entityKind === 'humanoid_protagonist'
            ? await protagonistTemplateGuideOf(runId, template)
            : await guideNoWeaponOf(runId, template);
          const references = await weaponReferences(record, index, sheetBlob, reference, wpnGuideBlob, part);
          const isAutoThemeWeapon = !part && (runConfig.weaponPolicy === 'auto_theme' || !record.hasWeaponReference);
          const wpnUnitMeta = dna.weaponGroups.flatMap((g) => g.units).find((u) => u.regionName === reqWeaponRegion);
          const baseWpnPrompt = repaintPrompt(record.userPrompt, note);
          const wpnPrompt = (request.trackRole === 'multi-weapon' || isAutoThemeWeapon) && reqWeaponRegion
            ? [baseWpnPrompt, resolveMultiWeaponPromptExtra({ regionName: reqWeaponRegion, label: wpnUnitMeta?.label ?? reqWeaponRegion }, isAutoThemeWeapon)].filter(Boolean).join('\n')
            : baseWpnPrompt;
          outcome = await sendRequest(record, index, input.choice!, deps, references, wpnPrompt, 'reskin-weapon', (state) => onProgress(state === 'queued' ? 'queued' : 'repainting', detail), repaintCustom);
        } else {
          const isCompanionRepaint = request.trackRole === 'phantom-completion' || request.trackRole === 'companion-sheet';
          const compAsset = isCompanionRepaint && request.trackEntityId
            ? dna.companions.find((c) => c.assetId === request.trackEntityId) ?? null
            : null;
          const outputKind = request.partMode === 'free' ? 'reskin-sheet-free' : 'reskin-sheet';
          const references = await sheetReferences(record, index, sheetBlob, reference, template, {
            anchor: isCompanionRepaint ? null : anchorBlob,
            part,
          });
          const basePromptText = buildRepaintSheetPromptText({
            userPrompt: record.userPrompt,
            note,
            plan: request.plan,
            slotAlignment: isCompanionRepaint ? null : record.slotAlignment,
            labels: repaintLabels,
            hasPartReference: Boolean(part),
            outputKind,
          });
          const hasCompRef = Boolean(compAsset && record.companionReferenceAssetIds?.includes(compAsset.assetId));
          const isSecondaryViewRepaint = !isCompanionRepaint && Boolean(request.viewKind && request.viewKind !== 'front' && request.viewKind !== 'local_variant');
          const hasOwnViewPoseRepaint = Boolean(
            isSecondaryViewRepaint && request.viewGroupId && (await viewPoseBlob(record, request.viewGroupId)),
          );
          const repaintViewNote = isSecondaryViewRepaint ? viewSheetPromptNote(request.viewKind, hasOwnViewPoseRepaint) : '';
          const promptText = [
            basePromptText,
            compAsset ? resolveCompanionSheetPromptExtra(compAsset, request.trackRole === 'phantom-completion', hasCompRef) : '',
            repaintViewNote,
          ].filter(Boolean).join('\n');
          outcome = await sendRequest(record, index, input.choice!, deps, references, promptText, outputKind, (state) => onProgress(state === 'queued' ? 'queued' : 'repainting', detail), repaintCustom);
        }
        if (isDeleted(runId)) return { record, failedRegions: [], errorCode: null };
        if (outcome.outcome === 'paused') { record.errorCode = 'RESKIN_RECEIVE_PAUSED'; await persistRun(record); return { record, failedRegions: [], errorCode: 'RESKIN_RECEIVE_PAUSED' }; }
        if (outcome.outcome !== 'received') {
          request.status = outcome.outcome; request.errorCode = outcome.errorCode;
          const failedRegions = endWithout(outcome.outcome === 'cancelled' ? 'cancelled' : 'failed', outcome.errorCode);
          await persistRun(record);
          return { record, failedRegions, errorCode: outcome.outcome === 'cancelled' ? null : outcome.errorCode ?? 'RESKIN_FAILED' };
        }
        await applyResult(record, index, prepared);
        // A weapon request that came back without a weapon leaves the weapon as it was.
        if (isWeapon && !request.weapon) {
          if (reqWeaponRegion) emptyWeaponRegions.push(reqWeaponRegion);
          await persistRun(record);
          continue;
        }
        record.picks = pickRequest(record.picks, index, regionsOf(request));
        await rebuildPage(record, prepared); await persistRun(record);
      }
      if (emptyWeaponRegions.length > 0 && !recentlyRepainted(record).length) record.lastRepaint = previousLast;
      record.status = 'waiting'; await persistRun(record);
      return emptyWeaponRegions.length > 0
        ? { record, failedRegions: emptyWeaponRegions, errorCode: 'RESKIN_WEAPON_EMPTY' }
        : { record, failedRegions: [], errorCode: null };
    } catch (error) {
      if (isDeleted(runId) || errorCode(error) === 'RESKIN_RUN_DELETED') return { record, failedRegions: [], errorCode: null };
      if (record.requests.slice(first).some((request) => request.status === 'sent')) {
        record.status = 'generating'; record.errorCode = 'RESKIN_RECEIVE_PAUSED'; await persistRun(record);
        return { record, failedRegions: [], errorCode: 'RESKIN_RECEIVE_PAUSED' };
      }
      const code = errorCode(error);
      const failedRegions = record.requests.length > first ? endWithout('failed', code) : input.regions;
      record.status = 'waiting'; await persistRun(record);
      return { record, failedRegions, errorCode: code };
    } finally { releaseRun(runId, true); }
  });
  if (!locked.acquired) throw notReady();
  return locked.value;
}

/**
 * Moves between steps cleanly without losing paid work. Before generation, backward moves delegate to the pre-generation
 * step-back helpers; once generation has completed, any reached step (design / pose / sheets / generated / preview / done)
 * can be reopened for secondary editing.
 */
export async function setReskinCheckpoint(runId: string, to: ReskinCheckpoint | 'done'): Promise<ReskinRunRecord> {
  const record = await requireRun(runId);
  const from = record.status === 'done' ? 'done' : record.status === 'waiting' ? record.checkpoint : null;
  if (active.has(runId) || isLegacyRun(record) || !from) throw notReady();
  if (from === to) return record;

  const hasGenerated = hasCompletedGeneration(record);
  const hasDesign = record.requests.some((request) => request.kind === 'design');
  const hasPose = record.requests.some((request) => request.kind === 'pose') || hasDesign;
  const hasSheets = record.requests.some((request) => request.kind === 'sheet');

  if (!hasGenerated) {
    if (from === 'pose' && to === 'design' && hasDesign) return backToDesign(runId);
    if (from === 'sheets' && to === 'pose') return backToPose(runId);
    if (from === 'sheets' && to === 'design' && hasDesign) {
      unsentSheetsFrom(record, false);
      const removed = trimOrCancelUnsentWave(record, latestSheetGroup(record.requests));
      const outlines = [...Object.keys(record.widen?.parts ?? {}).flatMap((regionName) => [blobKey.widened(runId, regionName), blobKey.picture(runId, regionName)]), ...(record.widen?.heads ?? []).map((regionName) => blobKey.picture(runId, regionName))].map((key): [string, null] => [key, null]);
      record.design = null; record.pose = null; record.companionPoses = undefined; record.widen = null; record.dualDomain = null; record.backAccessory = undefined; record.autoHiddenRegions = undefined; record.customSheetPartOverrides = undefined; record.customSheetPartBoxes = undefined; record.sheetCount = 0; record.checkpoint = 'design'; record.errorCode = null;
      await persistRunWith(record, [...(removed ? await staleSheets(record) : []), ...outlines, [backAccessoryBlobKey(runId), null], ...await staleSheetPartOverrideBlobs(runId)]);
      forget(runId);
      return record;
    }
    throw notReady();
  }

  const allowed = to === 'done' || to === 'preview' || to === 'generated'
    || (to === 'sheets' && hasSheets)
    || (to === 'pose' && hasPose)
    || (to === 'design' && hasDesign);
  if (!allowed) throw notReady();

  if (from === 'done' && !record.completedAt) record.completedAt = new Date().toISOString();

  let blobsToDelete: Array<[string, null]> = [];
  if (to === 'generated' || to === 'preview' || to === 'done') {
    const activeWave = latestSheetGroup(record.requests);
    const completedWave = latestCompletedSheetGroup(record.requests);
    if (completedWave !== null && activeWave !== completedWave) {
      const waveReqs = record.requests.filter((request) => request.group === activeWave && (request.kind === 'sheet' || request.kind === 'weapon'));
      if (waveReqs.length > 0 && waveReqs.every((request) => !request.operationId && request.status !== 'received')) {
        if (trimOrCancelUnsentWave(record, activeWave)) blobsToDelete = await staleSheets(record);
        const completedSheet = record.requests.find((request) => request.kind === 'sheet' && request.group === completedWave);
        record.partMode = completedSheet?.partMode === 'free' ? 'free' : undefined;
      }
    }
  }

  if (to === 'done') {
    record.status = 'done';
    record.checkpoint = null;
    record.completedAt ??= new Date().toISOString();
  } else {
    record.status = 'waiting';
    record.checkpoint = to;
  }
  record.errorCode = null;
  if (blobsToDelete.length) await persistRunWith(record, blobsToDelete);
  else await persistRun(record);
  return record;
}

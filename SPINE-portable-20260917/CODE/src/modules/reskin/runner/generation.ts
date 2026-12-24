import type { StaticTemplate } from '../../template-index/staticTemplateContracts';
import { workflowBlobHash, type WorkflowReferenceInput } from '../../workflow-generation';
import { poseFacingOverridePrompt, syncReskinPromptBackgroundHex } from '../../workflow-generation/prompts';
import type { ReskinOutputKind } from '../../workflow-generation/reskinReferenceShapes';
import { extractOriginalPart } from '../core/atlasPage.ts';
import { classifyParts } from '../core/classify.ts';
import type { PartPlacement, ReskinCheckpoint, ReskinLastRepaint, ReskinPartMode, ReskinRequest, ReskinRunRecord, RgbaImage, SheetPlan } from '../core/contracts.ts';
import { fakeDesignSheet, planDesignRequest } from '../core/designSheet.ts';
import { fakeExplodedSheet, fakeRepaintFreeSheet, FREE_SHEET_MAX_COUNT, freeSheetSlotNote, extractExplodedSheet, planExplodedRequest, renderGripPoseGuidePart, renderPureSilhouettePart } from '../core/freePart.ts';
import { fakeRepaintSheet } from '../core/fakeRepaint.ts';
import { clampGrowth, EVEN_GROWTH, framePose, GROWTH_LIMIT } from '../core/growth.ts';
import { layInto } from '../core/headPicture.ts';
import { createImage } from '../core/image.ts';
import { computeRigViewport, fakePoseMasterFromMannequin, renderRigMannequinGuide, type VlmCrossStructureHint } from '../core/mannequinGuide.ts';
import { isNeutralStudioBackground, pickStudioGrayBackground, STUDIO_MID_GRAY_HEX } from '../core/neuralMatting.ts';
import { fakeAppendageSheetResult } from '../core/appendageSheet.ts';
import { fakePaperDollSheetResult } from '../core/paperDollSheet.ts';
import { laidOutOriginal, placementOf, type PreparedReskin } from '../core/pipeline.ts';
import { patchSingleSlotOnSheets, renderPureSilhouetteSheet, renderTransparentPartsSheet } from '../core/poseDecompose.ts';
import { fakePoseImage, planPoseRequest } from '../core/poseImage.ts';
import { LABEL_BAND_PX } from '../core/slotLabels.ts';
import {
  anchorPlan, beginRepaint, defaultPicks, hasCompletedGeneration, hasPaidResult, isLegacyRun,
  latestCompletedSheetGroup, latestDesign, latestPose, latestSheetGroup, nextSheetWaveGroup, ORIGINAL_VERSION,
  pickRequest, planRepaint, producedRegionsOf, recentlyRepainted, repaintPrompt, unsendUnfinished,
} from '../core/revisions.ts';
import { SHARP_SCALE } from '../core/sharpOutput.ts';
import { FREE_MIN_SHORT_SIDE, renderSheet, SHEET_MAX_COUNT } from '../core/sheet.ts';
import {
  describeTemplateAlignmentSlots, sanitizeAndEnforceSlotAlignment, slotAlignmentSheetNote,
  type SlotAlignmentPlan, type SlotTrimRule,
} from '../core/slotAlignment.ts';
import { buildTemplateRigProfile } from '../core/rigProfiler.ts';
import {
  isReskinStyleLockActive, normalizeReskinStylePresetId, sanitizeReskinStylePrompt,
  shouldAttachOriginalStyleAnchorForPose, type ReskinStylePresetId,
} from '../core/stylePresets.ts';
import { fakeRepaintWeapon, renderWeaponCanvas } from '../core/weaponImage.ts';
import { planDualDomainFromPoseMaster, prepareCrossStructurePoseStage } from '../crossStructurePipeline';
import { matteRgbaImage } from '../mattingClient';
import { buildEarlyUserPrompt, buildRepaintSheetPromptText, compileReskinPreviewPrompt, usesMannequinPoseGuide, type ReskinReferenceRole } from '../promptPreview';
import { canReshapeWeaponInMode, firstGenerationSkippedWeapons, reshapedWeaponOf } from '../requestPlan';
import { broadcastRunsChanged, withRunLock } from '../runLocks';
import { heavyComputeMutex, QueueCancelledError, requestConcurrencyPool } from '../scheduler';
import { readSkel } from '../skel/codec.ts';
import { blobKey, deleteBlob, deleteRun, getBlob, listBlobKeys } from '../storage';
import { decodePng, loadTemplateForReskin } from '../templateFiles';
import { findCurrentTemplate, findRunTemplate } from '../templateLibrary';
import { listVlmModelChoices, readPreferredVlmModelId, readVlmAutoReviewEnabled, requestVlmCrossStructureAudit, requestVlmSlotAlignment } from '../vlmClient';
import { cachedPoseFrame, freeMannequinGuideOf, guideNoWeaponOf, poseAiGuideOf } from './capture.ts';
import { applyExplodedResult, applyPictureResult, applyResult, rebuildPage } from './outputBuilder.ts';
import {
  currentImages, extractAndCacheBackAccessory, poseReferenceContextOf, sheetSlotImages, softClampRegionsOf,
} from './partAssembly.ts';
import {
  colourPictures, decomposePoseForRecord, finalizeFreeModeContext, freeModeContext, freePartsForTemplate,
  headExtraRegionsOfDoc, outlinesOf, preparedForRecord, prepareFreeModeBase, prepareRun,
  requestFreeModeVlmAlignment, weaponCanvasOf, weaponGrippingHandRegionsOfDoc, weaponTargetOf,
  type FreeModeContext, type PrepareFreeCtx,
} from './rigPrep.ts';
import {
  active, activeCompletedGroup, backAccessoryBlobKey, backAccessoryOutsideMaskCache, buildReferenceThumbBlob, bytesOf,
  cancelRequested, decodeResult, deletedError, deletedRuns, errorCode, forget, imageCache, isDeleted, isRedrawn,
  mannequinGuideBlobKey, namedAfter, newRequest, normalizePicture, normalizeReferenceImage, normalizeSkinName,
  normalizeUpload, notReady, outlinesKey, persistBlob, persistRun, persistRunWith, pickRunBackground, pngBlob,
  poseAuditCache, poseBlob, poseDecomposeCache, poseHeadsCache, poseMasterMattedBlobKey, poseRefCtxCache,
  preparedCache, projectIdOf, qaReportCache, randomRunId, regionsOf, releaseRun, requestOutlineMeta,
  requireRun, sheetPartBaselineBlobKey, sheetPartOverrideBlobKey, sheetPlansOf, sheetPoseBlobKey, sheetTemplateBlobKey,
  spineFilesOf, staleBackAccessoryBlobs, staleSheetPartOverrideBlobs, templateCanBeSharp, templateOf, useStudioGrayCanvas,
  isReskinModel,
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
  batchId?: string;
}): Promise<ReskinRunRecord> {
  if (!input.fake && (!input.choice || !isReskinModel(input.choice))) throw new Error('RESKIN_MODEL_UNSUPPORTED');
  const skinName = normalizeSkinName(input.skinName);
  const normalizedStylePreset = input.stylePresetId ? normalizeReskinStylePresetId(input.stylePresetId, 'none') : undefined;
  const cleanedStylePrompt = normalizedStylePreset === 'custom' ? sanitizeReskinStylePrompt(input.stylePrompt) : undefined;
  const record: ReskinRunRecord = {
    runId: randomRunId(), createdAt: new Date().toISOString(), templateId: input.template.templateId, templateVersion: input.template.version, ...namedAfter(input.template),
    ...(skinName ? { skinName } : {}),
    ...(input.autoAdvance ? { autoAdvance: true } : {}),
    ...(input.batchId ? { batchId: input.batchId } : {}),
    userPrompt: input.userPrompt.trim(), status: 'preparing', checkpoint: null, requests: [], picks: {}, lastRepaint: null, sheetCount: 0,
    warnings: [], suspectRegions: [], errorCode: null, fake: input.fake, remoteModelId: input.fake ? null : input.choice!.remoteModelId, weaponBySpan: true, outputScale: templateCanBeSharp(input.template) ? 2 : 1,
    ...(input.partMode === 'free' ? { partMode: 'free' } : {}),
    ...(normalizedStylePreset && normalizedStylePreset !== 'none' ? { stylePresetId: normalizedStylePreset } : {}),
    ...(cleanedStylePrompt ? { stylePrompt: cleanedStylePrompt } : {}),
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
    if (input.weaponReference && canReshapeWeaponInMode(input.template, input.partMode ?? 'template')) {
      const picture = await normalizePicture(input.weaponReference, 'WEAPON');
      // The character picture given again adds nothing, and the Host refuses one picture in two roles.
      if (await workflowBlobHash(picture) !== await workflowBlobHash(reference)) {
        await persistBlob(blobKey.weaponReference(record.runId), picture);
        record.hasWeaponReference = true;
      }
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
  const outlines = await outlinesOf(record);
  const avoid = await colourPictures(record);
  const hasWeaponRef = Boolean(record.hasWeaponReference);
  const target = hasWeaponRef ? await weaponTargetOf(template) : null;
  const weaponSkip = firstGenerationSkippedWeapons(template, mode, Boolean(target));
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
    const skipRegions = new Set<string>([...extracted.absentRegions, ...weaponSkip]);
    if (!redrawn.some((part) => !skipRegions.has(part.regionName))) skipRegions.clear();
    record.slotAlignment = extracted.slotAlignment;
    record.autoHiddenRegions = extracted.absentRegions.size ? [...extracted.absentRegions].sort() : undefined;
    freeCtx = { ...extracted, skipRegions };
  } else {
    record.slotAlignment = null;
    record.autoHiddenRegions = undefined;
    if (weaponSkip.size) freeCtx = { skipRegions: weaponSkip };
  }
  const prepared = await prepareRun(template, reference, outlines, avoid, true, undefined, mode, freeCtx);
  const templateSlotParts = new Map<string, RgbaImage>();
  const slotPlacements = new Map<string, PartPlacement>();
  for (const part of prepared.parts.filter(isRedrawn)) {
    const orig = prepared.templateOriginals.get(part.regionName)!;
    templateSlotParts.set(part.regionName, laidOutOriginal(prepared, part.regionName));
    slotPlacements.set(part.regionName, placementOf(prepared, part.regionName) ?? { width: orig.width, height: orig.height, offsetX: 0, offsetY: 0 });
  }
  const decomposedPosePartsRaw = mode === 'free' && freeCtx && 'decomposedPoseParts' in freeCtx && (freeCtx as FreeModeContext).decomposedPoseParts.size > 0
    ? (freeCtx as FreeModeContext).decomposedPoseParts
    : record.pose != null
      ? await decomposePoseForRecord(record, template, prepared.templateOriginals, slotPlacements)
      : new Map<string, RgbaImage>();
  const decomposedPoseParts = new Map(decomposedPosePartsRaw);
  const customOverrideRegions = new Set<string>();
  if (mode === 'free' && record.customSheetPartOverrides && Object.keys(record.customSheetPartOverrides).length > 0) {
    const customOverrides = await loadCustomSheetPartOverrides(record);
    for (const [regionName, overrideImg] of customOverrides) {
      decomposedPoseParts.set(regionName, overrideImg);
      customOverrideRegions.add(regionName);
    }
  }
  if (mode === 'free') {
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
  const base = record.requests.length;
  const pictures: Array<[string, Blob | null]> = [];
  for (let index = 0; index < prepared.sheets.length; index += 1) {
    if (index > 0 && typeof window !== 'undefined') {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    }
    const plan = prepared.sheets[index];
    const reqIdx = base + index;
    pictures.push([blobKey.sheet(record.runId, reqIdx), pngBlob(prepared.sheetImages[index])]);
    pictures.push([sheetTemplateBlobKey(record.runId, reqIdx), pngBlob(renderTransparentPartsSheet(plan, templateSlotParts))]);
    pictures.push([
      sheetPoseBlobKey(record.runId, reqIdx),
      decomposedPoseParts.size > 0 ? pngBlob(renderTransparentPartsSheet(plan, decomposedPoseParts)) : null,
    ]);
  }
  record.requests.push(...prepared.sheets.map((plan, sheetOffset) => {
    const slotNames = plan.slots.map((slot) => slot.regionName);
    const freeEntries = mode === 'free' ? slotNames.filter((name) => prepared.freeParts.has(name)).map((name) => [name, prepared.freeParts.get(name)!] as const) : [];
    const hasRoutedCloth = mode === 'free' && routedClothRegions.size > 0 && slotNames.some((name) => routedClothRegions.has(name) && prepared.freeParts.has(name));
    return {
      ...newRequest('sheet', waveGroup, plan, ''), heads: true, sheetLayoutRules: SHEET_LAYOUT_RULES,
      ...(mode === 'free' ? { partMode: 'free' as const } : {}),
      ...(freeEntries.length ? { freeParts: Object.fromEntries(freeEntries) } : {}),
      ...(hasRoutedCloth ? { clothChainRouted: true } : {}),
      ...(sheetOffset === 0 && record.autoHiddenRegions?.length ? { absentRegions: [...record.autoHiddenRegions] } : {}),
      ...requestOutlineMeta(record, prepared, slotNames),
    };
  }));
  // When a weapon reference image was provided, the weapon gets its own request sent after the sheets
  // (in template mode it also stays on the sheets as a fallback); without one, template weapons stay untouched.
  const weaponOriginal = target ? prepared.templateOriginals.get(target.regionName) : undefined;
  if (target && weaponOriginal) {
    const plan = await weaponCanvasOf(template, target, weaponOriginal, prepared.sheets[0]?.backgroundColor ?? '#22cc44');
    pictures.push([blobKey.sheet(record.runId, record.requests.length), pngBlob(renderWeaponCanvas(plan, weaponOriginal))]);
    record.requests.push(newRequest('weapon', waveGroup, plan, ''));
  }
  record.sheetCount = prepared.sheets.length; record.status = 'waiting'; record.checkpoint = 'sheets';
  await persistRunWith(record, [...await staleSheets(record), ...pictures]);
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
export type EarlyInputs = { outputKind?: ReskinOutputKind; extraPrompt?: string; fake: (plan: SheetPlan) => Promise<RgbaImage>; references: () => Promise<WorkflowReferenceInput[]> };

/** The design or pose step: sends its newest unsent request and waits at that step. A failure stays there, with its reason. */
export async function sendEarlyStep(step: EarlyStep, runId: string, choice: ReskinModelChoice | null, onProgress: ReskinProgress, deps: ReskinServiceDeps, inputsOf: (record: ReskinRunRecord) => Promise<EarlyInputs>, customPrompt?: string | null): Promise<ReskinRunRecord> {
  const locked = await withRunLock(runId, async () => {
    const record = await requireRun(runId);
    if (active.has(runId) || record.status !== 'waiting' || record.checkpoint !== step) throw notReady();
    if (!record.fake && (!choice || !isReskinModel(choice))) throw new Error('RESKIN_MODEL_UNSUPPORTED');
    active.add(runId);
    try {
      record.status = 'generating'; record.errorCode = null; await persistRun(record);
      const inputs = await inputsOf(record);
      // Only the newest unsent request is sent; older ones (left by an interrupted page) never are.
      const unsent = record.requests.map((request, index) => ({ request, index })).filter(({ request }) => request.kind === step && request.status === 'pending');
      for (const { request } of unsent.slice(0, -1)) if (!request.operationId) { request.status = 'failed'; request.errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND'; }
      const pending = unsent.filter(({ request }) => request.status === 'pending');
      for (const [position, { request, index }] of pending.entries()) {
        let outcome: Outcome = { outcome: 'received', errorCode: null };
        const detail = { sheet: position + 1, of: pending.length };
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
              const fakeRefs = await inputs.references();
              const fakeKind = inputs.outputKind ?? `reskin-${step}`;
              const fakeUserPrompt = [earlyPrompt(step, record.userPrompt, request.note, request.design === undefined ? '' : record.requests[request.design].note), inputs.extraPrompt].filter(Boolean).join('\n');
              const trimmedCustom = typeof customPrompt === 'string' ? customPrompt.trim() : '';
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
          } catch (error) {
            if (error instanceof QueueCancelledError || cancelRequested.has(runId) || isDeleted(runId)) outcome = { outcome: 'cancelled', errorCode: null };
            else throw error;
          } finally { release?.(); }
        } else {
          outcome = await sendRequest(
            record, index, choice!, deps, await inputs.references(),
            [earlyPrompt(step, record.userPrompt, request.note, request.design === undefined ? '' : record.requests[request.design].note), inputs.extraPrompt].filter(Boolean).join('\n'),
            inputs.outputKind ?? `reskin-${step}`,
            (state) => onProgress(state === 'queued' ? 'queued' : 'generating', detail),
            customPrompt,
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
        if (outcome.outcome !== 'received') { request.status = outcome.outcome === 'unknown' ? 'unknown' : 'failed'; request.errorCode = outcome.errorCode; }
        else await applyPictureResult(record, index);
        await persistRun(record);
      }
      const last = record.requests[pending.at(-1)?.index ?? -1];
      record.status = 'waiting'; record.checkpoint = step;
      record.errorCode = last && last.status !== 'received' ? last.errorCode ?? 'RESKIN_FAILED' : null;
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
    const picture = record.hasWeaponReference ? await getBlob(blobKey.weaponReference(runId)) : null;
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
    ...(from.partMode === 'free' ? { partMode: 'free' } : {}),
    ...(from.stylePresetId ? { stylePresetId: from.stylePresetId } : {}),
    ...(from.stylePrompt ? { stylePrompt: from.stylePrompt } : {}),
    ...(from.hasSeparateOriginalCharacter ? { hasSeparateOriginalCharacter: true } : {}),
  };
  const pictures: Array<[string, Blob]> = [];
  for (const key of [blobKey.reference, blobKey.referenceThumb, blobKey.weaponReference]) { const blob = await getBlob(key(runId)); if (blob) pictures.push([key(record.runId), blob]); }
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
  if (!hadGenerated) record.pose = null;
  record.checkpoint = 'pose'; record.errorCode = null;
  await persistRun(record);
  return record;
}

/** 生成同姿势图 and 再画一次 on the pose step: one request that draws the approved design sheet's character in the template's pose, with optional local-edit base pose & extra reference image. */
export async function drawPose(
  runId: string,
  note: string,
  choice: ReskinModelChoice | null,
  onProgress: ReskinProgress,
  deps: ReskinServiceDeps = defaultReskinDeps,
  reference?: Blob | null,
  customPrompt?: string | null,
  basePoseIndex?: number | null,
): Promise<ReskinRunRecord> {
  await redrawable('pose', runId, choice);
  const extra = reference ? await normalizePicture(reference, 'PART') : null;
  const record = await redrawable('pose', runId, choice);
  const design = record.design ?? null;
  const validBasePose = basePoseIndex != null
    && record.requests[basePoseIndex]?.kind === 'pose'
    && record.requests[basePoseIndex]?.status === 'received'
    && (record.requests[basePoseIndex]?.design ?? null) === design
    ? basePoseIndex
    : null;
  const characterRef = (await getBlob(blobKey.reference(runId)))!;
  const sheet = design != null ? (await getBlob(blobKey.result(runId, design)))! : characterRef;
  const refImages = [decodePng(await bytesOf(characterRef)), ...(design != null ? [await decodeResult(sheet)] : []), ...(extra ? [decodePng(await bytesOf(extra))] : [])];
  const prevBaseBg = validBasePose != null ? record.requests[validBasePose]?.plan.backgroundColor : undefined;
  const background = prevBaseBg && /^#[a-f0-9]{6}$/iu.test(prevBaseBg) && !extra
    ? prevBaseBg
    : pickRunBackground(record, refImages);
  const useMannequin = usesMannequinPoseGuide(record);
  record.requests.push({
    ...newRequest('pose', 0, planPoseRequest(background), note.trim()),
    ...(design != null ? { design } : {}),
    ...(validBasePose != null ? { basePose: validBasePose } : {}),
    ...(useMannequin ? { mannequinPose: true } : {}),
  });
  await persistRun(record);
  return sendEarlyStep('pose', runId, choice, onProgress, deps, async (current) => {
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
    const rawBasePoseBlob = validBasePose != null ? await poseBlob(current, validBasePose) : null;
    const basePoseBlob = rawBasePoseBlob && (await workflowBlobHash(rawBasePoseBlob)) !== (await workflowBlobHash(sheet))
      ? rawBasePoseBlob
      : null;

    if (current.pipelineVersion === 2) {
      const files = await spineFilesOf(template);
      const doc = readSkel(files.skeletonBytes);
      const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
      const { guide: mannequinImg, viewport } = renderRigMannequinGuide(template, doc, {
        rigProfile,
        canvasSize: GUIDE_SIZE,
        backgroundHex: background,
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
      const mannequinBlob = await freeMannequinGuideOf(runId, template);
      const facingOverride = !basePoseBlob ? poseFacingOverridePrompt(rigProfile.facing) : '';
      return {
        outputKind: 'reskin-pose-master',
        ...(facingOverride ? { extraPrompt: facingOverride } : {}),
        fake: async (plan) => {
          let pixiW2I: [number, number, number, number, number, number] | undefined;
          try {
            const f = await cachedPoseFrame(template, doc);
            if (f.worldToImage) {
              pixiW2I = [f.worldToImage[0], 0, 0, Math.abs(f.worldToImage[3] || f.worldToImage[0]), f.worldToImage[4], f.worldToImage[5]];
            }
          } catch { /* headless fallback uses computeRigViewport */ }
          const vp = computeRigViewport(template, doc, rigProfile, GUIDE_SIZE, 48, pixiW2I);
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
    return {
      ...(classicFacingOverride ? { extraPrompt: classicFacingOverride } : {}),
      fake: async (plan) => fakePoseImage(decodePng(await bytesOf(await guideNoWeaponOf(runId, template))), decodePng(await bytesOf(ref)), plan.backgroundColor),
      references: async () => withoutRepeats([
        // Faceless Q-chibi plaster pose guide: preserves exact body pose, head tilt & 3/4 facing cross-lines while removing template face & texture pollution.
        await referenceInput('pose-ai-guide', await poseAiGuideOf(runId, template), 'reskin-assembly-guide', 'composed'),
        ...(basePoseBlob ? [await referenceInput('pose-edit-base', basePoseBlob, 'reskin-pose-image', 'generated')] : []),
        await referenceInput('design', sheet, 'reskin-design-sheet', 'generated'),
        ...(extra
          ? [await referenceInput('pose-reference', extra, 'reskin-part-reference', 'uploaded')]
          : attachPoseStyleAnchor
            ? [await referenceInput('pose-style-anchor', await recordOriginalStyleAnchorBlob(current, ref), 'reskin-style-anchor', 'composed')]
            : []),
      ]),
    };
  }, customPrompt);
}

/** 直接替换 on the pose step: stores the user's own pose image (framed to the template's square guide) as a received local version. Sends nothing. */
export async function uploadPoseImage(runId: string, file: Blob): Promise<ReskinRunRecord> {
  const first = await requireRun(runId);
  const canPose = (item: ReskinRunRecord) => item.design != null || item.requests.some((request) => request.kind === 'pose');
  if (active.has(runId) || first.status !== 'waiting' || first.checkpoint !== 'pose' || !canPose(first) || isLegacyRun(first)) throw notReady();
  const given = await normalizePicture(file, 'POSE');
  const record = await requireRun(runId);
  if (active.has(runId) || record.status !== 'waiting' || record.checkpoint !== 'pose' || !canPose(record) || isLegacyRun(record)) throw notReady();
  active.add(runId);
  try {
    const picture = await decodeResult(given), framed = framePose(picture, GUIDE_SIZE, GUIDE_SIZE);
    const stored = framed === picture ? given : pngBlob(framed);
    const index = record.requests.length;
    record.requests.push({
      ...newRequest('pose', 0, planPoseRequest(useStudioGrayCanvas(record) ? STUDIO_MID_GRAY_HEX : '#22cc44'), ''),
      ...(record.design != null ? { design: record.design } : {}),
      status: 'received',
      uploaded: true,
      fromStep: true,
      head: { changed: false, turned: false, enlarged: false, turn: false },
      headRules: POSE_RULES,
    });
    record.errorCode = null;
    await persistRunWith(record, [[blobKey.result(runId, index), stored]]);
    return record;
  } finally { releaseRun(runId); }
}

/** 满意，下一步 on the pose step: the chosen (default: latest) pose image of the approved design sheet is what the parts are painted after, and widened to; lays out ①. Sends nothing. */
export async function acceptPose(runId: string, index?: number): Promise<ReskinRunRecord> {
  const initialRecord = await requireRun(runId);
  if (initialRecord.pipelineVersion !== 2) {
    await straightenPoses(runId, await templateOf(initialRecord));
  }
  const record = await requireRun(runId);
  const latest = latestPose(record.requests, record.design), chosen = index === undefined ? null : record.requests[index];
  const pose = index === undefined ? latest : chosen?.kind === 'pose' && chosen.status === 'received' && (chosen.design ?? null) === (record.design ?? null) ? index : null;
  if (active.has(runId) || record.status !== 'waiting' || record.checkpoint !== 'pose' || pose === null) throw notReady();
  active.add(runId);
  try {
    const template = await templateOf(record);
    const reference = (await getBlob(blobKey.reference(runId)))!;
    record.pose = pose; record.errorCode = null;
    record.backAccessory = undefined;
    record.dualDomain = null;
    record.customSheetPartOverrides = undefined;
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
  record.design = null; record.pose = null; record.checkpoint = 'design'; record.errorCode = null;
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
  record.pose = null; record.widen = null; record.dualDomain = null; record.backAccessory = undefined; record.autoHiddenRegions = undefined; record.slotAlignment = null; record.customSheetPartOverrides = undefined; record.sheetCount = 0; record.checkpoint = 'pose'; record.errorCode = null;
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
    if (patch.trims !== undefined && record.customSheetPartOverrides) {
      const oldTrimByRegion = new Map((prev?.trims ?? []).map((t) => [t.regionName, trimRuleSignature(t)]));
      const newTrimByRegion = new Map((record.slotAlignment.trims ?? []).map((t) => [t.regionName, trimRuleSignature(t)]));
      const nextCustom = { ...record.customSheetPartOverrides };
      let changedCustom = false;
      for (const regionName of Object.keys(nextCustom)) {
        if ((oldTrimByRegion.get(regionName) ?? '') !== (newTrimByRegion.get(regionName) ?? '')) {
          delete nextCustom[regionName];
          await deleteBlob(sheetPartOverrideBlobKey(runId, regionName));
          await deleteBlob(sheetPartBaselineBlobKey(runId, regionName));
          changedCustom = true;
        }
      }
      if (changedCustom) {
        record.customSheetPartOverrides = Object.keys(nextCustom).length > 0 ? nextCustom : undefined;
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

/** Saves a user's single-slot manual crop/erase cutout on Step 3 and immediately patches Panel ② & ③ without affecting sibling slots. */
export async function saveReskinSheetPartOverride(
  runId: string,
  regionName: string,
  editedBlob: Blob,
  baselineBlob?: Blob | null,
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

      if (waveState === 'unsent') {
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
            const silhouetteSheet = await decodeResult(sheetBlob);
            const poseSheet = poseSheetBlob ? await decodeResult(poseSheetBlob).catch(() => null) : null;
            const patched = patchSingleSlotOnSheets(record.requests[reqIdx].plan, poseSheet, silhouetteSheet, regionName, editedImg);
            if (patched) {
              blobs.push([sheetPoseBlobKey(runId, reqIdx), pngBlob(patched.poseSheet)]);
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
      await layOutSheets(record, template, reference);
      return record;
    } finally {
      releaseRun(runId);
    }
  });
  if (!locked.acquired) throw notReady();
  return locked.value;
}

/** Clears a single-slot manual crop/erase override on Step 3 and restores the automatic cutout for that slot cleanly. */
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

      const template = await templateOf(record);
      const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
      const gripHands = weaponGrippingHandRegionsOfDoc(template, doc);
      const baselineBlob = waveState === 'unsent' && !gripHands.has(regionName)
        ? await getBlob(sheetPartBaselineBlobKey(runId, regionName))
        : undefined;

      if (waveState === 'unsent' && baselineBlob) {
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
                [sheetPoseBlobKey(runId, reqIdx), pngBlob(patched.poseSheet)],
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
      templateGuideImage = (await cachedPoseFrame(template, doc)).guide;
    } catch {
      templateGuideImage = null;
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
            const fakeRoles: ReskinReferenceRole[] = [
              record.design != null ? 'reskin-design-sheet' : 'reskin-target-character',
              ...(record.hasWeaponReference ? ['reskin-target-weapon' as const] : []),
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
        const weapon = record.hasWeaponReference ? await getBlob(blobKey.weaponReference(runId)) : null;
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
      record.status = 'generating'; record.checkpoint = 'generated'; record.errorCode = null; await persistRun(record);
      const { template, reference, prepared } = await preparedForRecord(record);
      const weapons = record.requests.map((request, index) => ({ request, index })).filter(({ request }) => request.kind === 'weapon' && request.group === waveGroup);
      const total = sheets.length + weapons.length;
      for (const [position, { request, index }] of sheets.entries()) {
        if (request.status === 'received') continue;
        let outcome: Outcome = { outcome: 'received', errorCode: null };
        const detail = { sheet: position + 1, of: total };
        const sheetCustom = customPrompts?.[`sheet:${position}`];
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
              } else {
                const sheet = (await getBlob(blobKey.sheet(runId, index)))!;
                out = request.partMode === 'free'
                  ? fakeRepaintFreeSheet(decodePng(await bytesOf(sheet)), request.plan.backgroundColor, prepared.placeholders, request.plan)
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
              const previous = position > 0 ? await getBlob(blobKey.result(runId, sheets[position - 1].index)) : undefined;
              const references = await sheetReferences(record, index, sheet, reference, template, { anchor: previous });
              const slotNote = outputKind === 'reskin-sheet-free'
                ? [freeSheetSlotNote(request.plan), slotAlignmentSheetNote(request.plan, record.slotAlignment)].filter(Boolean).join('\n')
                : '';
              const promptText = [record.userPrompt, slotNote].filter(Boolean).join('\n');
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
        const weaponCustom = customPrompts?.[`weapon:${offset}`] ?? customPrompts?.['weapon:0'];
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
              await persistBlob(blobKey.result(runId, index), pngBlob(fakeRepaintWeapon(request.plan, prepared.originals.get(request.plan.slots[0].regionName)!)));
            } catch (error) {
              if (error instanceof QueueCancelledError || cancelRequested.has(runId) || isDeleted(runId)) outcome = { outcome: 'cancelled', errorCode: null };
              else throw error;
            } finally { release?.(); }
          } else {
            const canvas = (await getBlob(blobKey.sheet(runId, index)))!;
            const references = await weaponReferences(record, index, canvas, reference, await guideNoWeaponOf(runId, template));
            outcome = await sendRequest(record, index, choice!, deps, references, record.userPrompt, 'reskin-weapon', (state) => onProgress(state === 'queued' ? 'queued' : 'generating', detail), weaponCustom);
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
      const { template, reference, prepared } = await preparedForRecord(record);
      const repaintMode: ReskinPartMode = input.partMode ?? record.partMode ?? 'template';
      const baseFreeParts = repaintMode === 'free' ? await freePartsForTemplate(template) : new Map<string, PartPlacement>();
      const repaintFreeCtx = repaintMode === 'free'
        ? await freeModeContext(record, template, prepared.templateOriginals, prepared.parts, baseFreeParts, { targetRegions: input.regions })
        : undefined;
      const repaintFreeParts = repaintMode === 'free' ? (repaintFreeCtx?.placements ?? baseFreeParts) : new Map<string, PartPlacement>();
      const outlines = repaintMode === 'template' && prepared.partMode === 'free' ? await outlinesOf(record) : null;
      const sizeFor = (regionName: string) => {
        if (prepared.heads.has(regionName)) return prepared.heads.get(regionName)!;
        if (repaintFreeParts.has(regionName)) return repaintFreeParts.get(regionName)!;
        if (prepared.partMode === 'free' && repaintMode === 'template') return outlines?.widened.get(regionName)?.placement ?? prepared.templateOriginals.get(regionName)!;
        return prepared.originals.get(regionName)!;
      };
      const poseCtx = record.pose != null ? await poseReferenceContextOf(record, template, prepared) : null;
      const softClamp = await softClampRegionsOf(record, template);
      const images = await currentImages(record, prepared, 1, poseCtx, softClamp);
      const sizes = prepared.parts.filter(isRedrawn).map((p) => {
        const box = sizeFor(p.regionName);
        return { regionName: p.regionName, width: box.width, height: box.height, weapon: p.lane === 'weapon' };
      });
      const known = new Set(sizes.map((size) => size.regionName));
      const regions = input.regions.filter((region) => known.has(region));
      if (!regions.length) throw new Error('RESKIN_REPAINT_EMPTY');
      const note = input.note.trim();
      // A reshapable weapon uses its own weapon request only when a weapon reference exists (attached to the run or
      // uploaded for this repaint); otherwise it stays on the repaint sheet to recolor inside the template silhouette.
      const target = record.hasWeaponReference || part ? await weaponTargetOf(template) : null;
      const weaponRegion = target && regions.includes(target.regionName) && prepared.originals.has(target.regionName) ? target.regionName : null;
      const sheetRegions = regions.filter((region) => region !== weaponRegion);
      const repaintAvoidImages = [...images.values(), ...(repaintFreeCtx ? [...repaintFreeCtx.poseParts.values()] : []), decodePng(await bytesOf(reference)), ...(await colourPictures(record)), ...(part ? [decodePng(await bytesOf(part))] : [])];
      const { background, plans } = planRepaint({
        sizes, selected: sheetRegions,
        avoidImages: repaintAvoidImages,
        note, maxSheets: repaintMode === 'free' ? FREE_SHEET_MAX_COUNT : SHEET_MAX_COUNT,
        sheetOptions: repaintFreeCtx ? { labels: repaintFreeCtx.labels, labelBand: LABEL_BAND_PX, minShortSide: FREE_MIN_SHORT_SIDE } : undefined,
      });
      const group = Math.max(0, ...record.requests.map((request) => request.group)) + 1;
      record.lastRepaint = beginRepaint(record.picks, regions, group);
      const repaintRoutedCloth = repaintFreeCtx?.clothChainRegions ?? new Set<string>();
      record.requests.push(...plans.map((plan) => {
        const slotNames = plan.slots.map((slot) => slot.regionName);
        const freeEntries = repaintMode === 'free' ? slotNames.filter((name) => repaintFreeParts.has(name)).map((name) => [name, repaintFreeParts.get(name)!] as const) : [];
        const hasRoutedCloth = repaintMode === 'free' && repaintRoutedCloth.size > 0 && slotNames.some((name) => repaintRoutedCloth.has(name) && repaintFreeParts.has(name));
        return {
          ...newRequest('repaint', group, plan, note), heads: true,
          ...(repaintMode === 'free' ? { partMode: 'free' as const } : {}),
          ...(freeEntries.length ? { freeParts: Object.fromEntries(freeEntries) } : {}),
          ...(hasRoutedCloth ? { clothChainRouted: true } : {}),
          ...(repaintMode === 'free' ? {} : requestOutlineMeta(record, prepared, slotNames)),
        };
      }));
      if (weaponRegion) record.requests.push(newRequest('weapon', group, await weaponCanvasOf(template, target!, prepared.templateOriginals.get(weaponRegion)!, background), note));
      const added = record.requests.length - first;
      record.status = 'generating'; record.errorCode = null; await persistRun(record);
      const sheetGroup = activeCompletedGroup(record);
      const allSheetRequests = record.requests.filter((request) => request.kind === 'sheet' && request.group === sheetGroup);
      const sameModePlans = allSheetRequests.filter((request) => (request.partMode ?? 'template') === repaintMode).map((request) => request.plan);
      const anchor = plans.length ? (anchorPlan(sameModePlans, sheetRegions, background) ?? anchorPlan(sheetPlansOf(record), sheetRegions, background)) : null;
      const anchorReq = anchor ? allSheetRequests.find((request) => request.plan.sheetIndex === anchor.sheetIndex && (request.partMode ?? 'template') === repaintMode) ?? allSheetRequests.find((request) => request.plan.sheetIndex === anchor.sheetIndex) : undefined;
      // As fine as it was drawn: the model takes over how soft or crisp this picture is.
      const anchorBlob = anchor && !record.fake ? pngBlob(renderSheet(anchor, await sheetSlotImages(record, prepared, anchor, SHARP_SCALE, anchorReq, poseCtx, softClamp))) : null;
      let emptyWeapon = false;
      for (let position = 0; position < added; position += 1) {
        const index = first + position, request = record.requests[index];
        const isWeapon = request.kind === 'weapon';
        const repaintPictures = new Map<string, RgbaImage>();
        const repaintPlaceholders = new Set<string>();
        const repaintGripHands = repaintFreeCtx?.gripHandRegions ?? new Set<string>();
        const repaintGripGuideParts = new Map<string, RgbaImage>();
        if (!isWeapon) {
          for (const slot of request.plan.slots) {
            const regionName = slot.regionName;
            const freeBox = request.freeParts?.[regionName];
            if (freeBox) {
              const padded = layInto(prepared.templateOriginals.get(regionName)!, freeBox);
              if (repaintGripHands.has(regionName)) {
                repaintPictures.set(regionName, padded);
                repaintGripGuideParts.set(regionName, padded);
              } else {
                const decomposed = repaintFreeCtx?.decomposedPoseParts.get(regionName);
                repaintPictures.set(regionName, decomposed ?? padded);
              }
              repaintPlaceholders.add(regionName);
            } else if (prepared.heads.has(regionName)) {
              const suppressPoseHead = Boolean(note && HEAD_DIRECTION_NOTE_RE.test(note));
              const poseHead = suppressPoseHead ? undefined : (repaintFreeCtx?.decomposedPoseParts.get(regionName) ?? prepared.pictures.get(regionName));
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
                repaintPictures.set(regionName, repaintFreeCtx?.decomposedPoseParts.get(regionName) ?? tplOrig);
              }
            } else {
              repaintPictures.set(regionName, prepared.pictures.get(regionName) ?? prepared.originals.get(regionName)!);
            }
          }
        }
        let sheet: RgbaImage;
        if (isWeapon) {
          sheet = renderWeaponCanvas(request.plan, prepared.templateOriginals.get(weaponRegion!)!);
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
            : renderPureSilhouetteSheet(request.plan, repaintPictures, { labels: repaintFreeCtx?.labels, gripGuideParts: repaintGripGuideParts });
        } else {
          sheet = renderSheet(request.plan, repaintPictures, repaintPlaceholders);
        }
        const sheetBlob = pngBlob(sheet);
        await persistBlob(blobKey.sheet(runId, index), sheetBlob);
        let outcome: Outcome;
        const detail = { sheet: position + 1, of: added };
        const repaintCustom = isWeapon ? input.customPrompts?.['repaint:weapon'] : input.customPrompts?.[`repaint:sheet:${position}`];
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
            const fakeOut = isWeapon ? fakeRepaintWeapon(request.plan, prepared.templateOriginals.get(weaponRegion!)!)
              : request.partMode === 'free' ? fakeRepaintFreeSheet(sheet, background, repaintPlaceholders, request.plan, 120 + 60 * group)
                : fakeRepaintSheet(sheet, background, 120 + 60 * group);
            await persistBlob(blobKey.result(runId, index), pngBlob(fakeOut));
            outcome = { outcome: 'received', errorCode: null };
          } catch (error) {
            if (error instanceof QueueCancelledError || cancelRequested.has(runId) || isDeleted(runId)) outcome = { outcome: 'cancelled', errorCode: null };
            else throw error;
          } finally { release?.(); }
        } else if (isWeapon) {
          const references = await weaponReferences(record, index, sheetBlob, reference, await guideNoWeaponOf(runId, template), part);
          outcome = await sendRequest(record, index, input.choice!, deps, references, repaintPrompt(record.userPrompt, note), 'reskin-weapon', (state) => onProgress(state === 'queued' ? 'queued' : 'repainting', detail), repaintCustom);
        } else {
          const outputKind = request.partMode === 'free' ? 'reskin-sheet-free' : 'reskin-sheet';
          const references = await sheetReferences(record, index, sheetBlob, reference, template, { anchor: anchorBlob, part });
          const promptText = buildRepaintSheetPromptText({
            userPrompt: record.userPrompt,
            note,
            plan: request.plan,
            slotAlignment: record.slotAlignment,
            labels: repaintFreeCtx?.labels,
            hasPartReference: Boolean(part),
            outputKind,
          });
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
        if (isWeapon && !request.weapon) { emptyWeapon = true; await persistRun(record); continue; }
        record.picks = pickRequest(record.picks, index, regionsOf(request));
        await rebuildPage(record, prepared); await persistRun(record);
      }
      if (emptyWeapon && !recentlyRepainted(record).length) record.lastRepaint = previousLast;
      record.status = 'waiting'; await persistRun(record);
      return emptyWeapon ? { record, failedRegions: [weaponRegion!], errorCode: 'RESKIN_WEAPON_EMPTY' } : { record, failedRegions: [], errorCode: null };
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
      record.design = null; record.pose = null; record.widen = null; record.dualDomain = null; record.backAccessory = undefined; record.autoHiddenRegions = undefined; record.sheetCount = 0; record.checkpoint = 'design'; record.errorCode = null;
      await persistRunWith(record, [...(removed ? await staleSheets(record) : []), ...outlines, [backAccessoryBlobKey(runId), null]]);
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

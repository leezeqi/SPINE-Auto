// One reskin run in four confirmed steps (parts sheets → generation → preview → done), with every
// step persisted so a closed tab can resume receiving. Only generateReskinRun and
// repaintReskinParts send requests, and only when the user asked; resuming never sends.
import * as PIXI from 'pixi.js';
import { zipSync } from 'fflate';
import { reskinModelIssue } from '../../domain/api-settings/dmxImageBindingManifest.ts';
import type { ImageDetail } from '../../domain/api-settings/imageDetail.ts';
import type { HostGenerationModelChoice } from '../component-editor/generationModelChoices';
import { captureSpineFrame, captureSpineFrameWithSnapshot } from '../frame-capture/browserCapture';
import { prepareImageInput } from '../image-processing/browserImageInput';
import { encodeBrowserRgbaPng, encodeLargeRgbaPng } from '../image-processing/browserPngCodec';
import type { StaticTemplate } from '../template-index/staticTemplateContracts';
import { loadTemplateRuntime, type FixedImagePlace, type RuntimeOverride, type SlotLocalTransform } from '../template-index/staticTemplateRepository';
import {
  cancelWorkflowGeneration, getWorkflowGeneration, getWorkflowGenerationBatch, prepareWorkflowGeneration, receiveWorkflowGeneration, startWorkflowGeneration, workflowBlobHash,
  type WorkflowReferenceInput,
} from '../workflow-generation';
import { WORKFLOW_POLL_MS } from '../workflow-generation/readScheduler';
import { syncReskinPromptBackgroundHex } from '../workflow-generation/prompts';
import type { ReskinOutputKind } from '../workflow-generation/reskinReferenceShapes';
import type { ReskinBackAccessoryMeta, ReskinCheckpoint, ReskinLastRepaint, ReskinPartMode, ReskinPartWiden, ReskinRequest, ReskinRibbonMode, ReskinRibbonStrandMeta, ReskinRunRecord, ReskinWiden, RgbaImage, PartPlacement, SheetPlan, WeaponPlacement, WeaponTarget, WeaponTurn, WidenedPart, PoseHead } from './core/contracts.ts';
import { ATLAS_MAX_SIDE, parseAtlasText, repackAtlas, writeAtlasText } from './core/atlasWrite.ts';
import { extractOriginalPart } from './core/atlasPage.ts';
import { extractAppendageSheetParts, fakeAppendageSheetResult, type ExtractedAppendagePart } from './core/appendageSheet.ts';
import { backAccessoryRegions, extractBackAccessory, type BackAccessoryAttachment, type RibbonStrand } from './core/backAccessory.ts';
import { isFreeShapeCandidate, isHead, isJointAnchor } from './core/bodyParts.ts';
import { clothChainRegions, detectClothChains, hasSideClothChains, type ClothChainInfo } from './core/clothChains.ts';
import { compileCrossStructureSpine } from './core/crossStructureCompiler.ts';
import { fakeDesignSheet, planDesignRequest } from './core/designSheet.ts';
import type { Mask } from './core/distance.ts';
import { extractExplodedSheet, fakeExplodedSheet, fakeRepaintFreeSheet, FREE_SHEET_MAX_COUNT, freePlacement, freeSheetSlotNote, planExplodedRequest } from './core/freePart.ts';
import { clipImageToOutline, composePieceIntoBox, opaqueBoundsOf, pasteWorkspaceBox, tightPastePlacement, type ExplodedPiece, type PasteTransform } from './core/explodedSlice.ts';
import { fakePoseImage, planPoseRequest } from './core/poseImage.ts';
import { fakeRepaintSheet } from './core/fakeRepaint.ts';
import { extractWeapon, fakeRepaintWeapon, fitWeaponInto, planWeaponCanvas, renderWeaponCanvas, weaponFitter } from './core/weaponImage.ts';
import { anatomicalHintsFromFrame, clampGrowth, EVEN_GROWTH, extractFreePartsFromPose, extractPoseHeadsForRig, findGrowth, framePose, growEvenly, GROWTH_LIMIT, placePartVersion, straightenHead, widenEvenly } from './core/growth.ts';
import { adjustHead, alignHeadFacingToPose, fitHead, headGauge, headTurnInImage, isHeadMirrored, placeHead, type HeadFit, type HeadGauge } from './core/headFit.ts';
import { headPlacement, layInto, polishCutoutEdges } from './core/headPicture.ts';
import { decomposePoseToTemplateParts, renderPureSilhouetteSheet, renderTransparentPartsSheet } from './core/poseDecompose.ts';
import { cloneImage, createImage, premultiply, readRect, writeRect } from './core/image.ts';
import {
  buildRigPoseFrame,
  fakePoseMasterFromMannequin,
  overlayFacelessPoseDummyHead,
  poseGuideHeadHiddenSlots,
  renderRigMannequinGuide,
  type VlmCrossStructureHint,
} from './core/mannequinGuide.ts';
import { buildTemplateRigProfile } from './core/rigProfiler.ts';
import { isNeutralStudioBackground, pickStudioGrayBackground, STUDIO_MID_GRAY_HEX } from './core/neuralMatting.ts';
import { extractPaperDollParts, fakePaperDollSheetResult, type ExtractedPaperDollPart } from './core/paperDollSheet.ts';
import { auditIdleAgainstPose, blendVisiblePosePixels, buildPoseReferenceContext, clampPartToPoseSilhouette, type PoseAuditReport, type PoseReferenceContext } from './core/poseConsistency.ts';
import { runReskinQaGate, type ReskinQaReport } from './core/qaGate.ts';
import { attachmentName, slotsOnHead, type PoseBones, type PoseFrame } from './core/poseGeometry.ts';
import { resizeRgba } from './core/resample.ts';
import { buildShapedOutput, type ShapedPart, type ShapedWeapon } from './core/shapedOutput.ts';
import { canBeSharp, enlargeOutline, sharpBase, sharpenOutput, SHARP_SCALE, type SharpBase } from './core/sharpOutput.ts';
import { analyzeWeaponTarget, attachmentPath, expandHiddenWeaponSlots, hideSkeletonSlots, listWeaponSlots, weaponGrip, weaponImageAffine, weaponRegions, weaponSlots, type WeaponSlotInfo } from './core/weaponSkeleton.ts';
import { partUses } from './core/widenSkeleton.ts';
import { readSkel, refString, writeSkel } from './skel/codec.ts';
import { decoupleLinkedMeshes, evaluateAnimationPose, evaluateSetupWorldTransforms } from './skel/pose.ts';
import { cutRequest, drawnHeadOf, laidOutOriginal, placementOf, prepareReskin, type PreparedReskin } from './core/pipeline.ts';
import { classifyParts, idleAnimationOf, idleReferenceTimeOf, presetOf } from './core/classify.ts';
import {
  anchorPlan, beginRepaint, cancelScope, composePage, defaultPicks, hasCompletedGeneration, hasPaidResult, isLegacyRun, isSheetWaveGroup, latestCompletedSheetGroup, latestDesign, latestPose, latestSheetGroup, migrateLegacyRequests, nextSheetWaveGroup, ORIGINAL_VERSION, pickRequest, planRepaint,
  producedRegionsOf, recentlyRepainted, repaintPrompt, resumePlan, summarizeWarnings, undoRepaint, unsendUnfinished, versionsOf,
} from './core/revisions.ts';
import { FREE_MIN_SHORT_SIDE, matchResult, pickBackgroundColor, renderSheet, SHEET_MAX_COUNT } from './core/sheet.ts';
import {
  composeOriginalStyleAnchorImage,
  isReskinStyleLockActive,
  normalizeReskinStylePresetId,
  resolveReskinStylePrompt,
  sanitizeReskinStylePrompt,
  shouldAttachOriginalStyleAnchorForPose,
  shouldAttachOriginalStyleAnchorForSheet,
  type ReskinStylePresetId,
} from './core/stylePresets.ts';
import {
  applySlotAlignmentPlacements,
  describeTemplateAlignmentSlots,
  sanitizeAndEnforceSlotAlignment,
  slotAlignmentSheetNote,
  type SlotAlignmentPlan,
  type TemplateAlignmentSlotDescriptor,
} from './core/slotAlignment.ts';
import { buildSlotLabels, LABEL_BAND_PX, type AnatomicalHint } from './core/slotLabels.ts';
import { fitUpload, type UploadBox, type UploadNote } from './core/uploadPart.ts';
import { planDualDomainFromPoseMaster, prepareCrossStructurePoseStage } from './crossStructurePipeline';
import { matteRgbaImage, matteSheetSlots } from './mattingClient';
import { canReshapeWeaponInMode, firstGenerationSkippedWeapons, reshapedWeaponOf } from './requestPlan';
import { buildEarlyUserPrompt, compileReskinPreviewPrompt, type ReskinReferenceRole } from './promptPreview';
import {
  listVlmModelChoices,
  readPreferredVlmModelId,
  readVlmAutoReviewEnabled,
  requestVlmCrossStructureAudit,
  requestVlmSlotAlignment,
} from './vlmClient';
import { buildBatchReskinZip, buildReskinZipFiles, sanitizeFileSegment, zipReskinFiles } from './package';
import { broadcastRunsChanged, isRunLockedElsewhere, withRunLock } from './runLocks';
import { BatchStatusPoller, heavyComputeMutex, QueueCancelledError, requestConcurrencyPool, webglComputeMutex } from './scheduler';
import {
  buildCleanSingleSkinEditorBundle,
  buildSpineProjectHelperFiles,
  SPINE_PROJECT_DIR,
  spineProjectBaseName,
  type PoseReferenceOverlayInput,
} from './spineBundle';
import { blobKey, deleteBlob, deleteRun, getBlob, getRun, listBlobKeys, listRuns, putBlob, saveRun, saveRunWith } from './storage';
import { decodePng, loadTemplateForReskin, loadTemplateSpineFiles } from './templateFiles';
import { findCurrentTemplate, findRunTemplate } from './templateLibrary';

export const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
export const MAX_REFERENCE_SIDE = 2048;
/** An uploaded part may be larger than a reference: twice the largest part box, widened, still fits (and stays within 16 M pixels). */
export const MAX_UPLOAD_SIDE = 4000;
export type { UploadNote } from './core/uploadPart.ts';
export type { PoseAuditReport, SlotPoseDeviation } from './core/poseConsistency.ts';
export type { ReskinQaReport } from './core/qaGate.ts';
export type { WeaponSlotInfo } from './core/weaponSkeleton.ts';

/** The chosen model, with the 画质 its pictures are asked for in (left out: what the model always gets). */
export type ReskinModelChoice = HostGenerationModelChoice & { detail?: ImageDetail };
export type ReskinStage = 'queued' | 'preparing' | 'generating' | 'processing' | 'repainting' | 'done';
export type ReskinProgress = (stage: ReskinStage, detail?: { sheet: number; of: number }) => void;
export type ReskinServiceDeps = {
  prepare: typeof prepareWorkflowGeneration;
  start: typeof startWorkflowGeneration;
  get: typeof getWorkflowGeneration;
  getBatch?: typeof getWorkflowGenerationBatch;
  receive: typeof receiveWorkflowGeneration;
  cancel: typeof cancelWorkflowGeneration;
  pollMs?: number;
};
export const defaultReskinDeps: ReskinServiceDeps = {
  prepare: prepareWorkflowGeneration, start: startWorkflowGeneration, get: getWorkflowGeneration,
  getBatch: getWorkflowGenerationBatch,
  receive: receiveWorkflowGeneration, cancel: cancelWorkflowGeneration, pollMs: WORKFLOW_POLL_MS,
};
const defaultBatchPoller = new BatchStatusPoller({
  batchFetch: getWorkflowGenerationBatch,
  singleFetch: getWorkflowGeneration,
});

/** Per-part mesh expansion state shown in the single-part bar (② ③). */
export type ReskinPartExpansion = {
  canExpand: boolean;
  source: 'none' | 'pose' | 'even' | 'part';
  limit: number;
  fill: boolean;
  reason?: 'head' | 'weapon' | 'linked' | 'free';
};
/** One part as the page shows it: its current version, every version it has, and whether the last repaint drew it. */
export type ReskinPartView = {
  regionName: string; lane: 'character' | 'weapon';
  /** The size it is redrawn at (a widened or free-shape part's is larger than the template's). */
  width: number; height: number;
  suspect: boolean; current: number; versions: number[]; thumb: Blob; isNew: boolean;
  /** This part is the weapon that its own weapon request redraws, shape included. */
  reshapable: boolean;
  /** The versions (request indexes) that came from a weapon request and so have the reference's shape. */
  shapedVersions: number[];
  /** The versions (request indexes) drawn in free-shape mode (padded faint placeholder, keyed out freely). */
  freeVersions: number[];
  /** True when switching to free-shape mode opens up this part's silhouette (clothes/hair/ornaments; non-linked). */
  freeCandidate: boolean;
  /** The versions (request indexes) the user uploaded (上传替换), ascending. */
  uploadedVersions: number[];
  /** The versions (request indexes) pasted from an exploded free-parts sheet, ascending. */
  explodedPasteVersions: number[];
  /** The versions (request indexes) hidden via one-click 隐藏此部件, ascending. */
  hiddenVersions: number[];
  /** Its current version is a head with its own outline: 头部大小 and 头部高低 move it. */
  adjustable: boolean;
  /** True when this region is driven by a built-in multi-bone cloth chain on the template (Route A). */
  isClothChain?: boolean;
  /** True when this region is visible on an active slot in the template's canonical idle reference frame (false = animation switch-frame attachment). */
  idleActive?: boolean;
  /** True when this optional extra hair/ornament part was auto-suppressed because HEAD already includes the target character's hairstyle. */
  autoHidden?: boolean;
  /** Mesh expansion state and controls for this part after generation (② ③). */
  expansion: ReskinPartExpansion;
};
export type ActiveRibbonStrategy = 'cloth-chain' | 'ribbon-rig' | 'off';
export type ReskinExplodedView = { index: number; raw: Blob; transparent: Blob | null; note: string; uploaded?: boolean };
export type ReskinRunView = {
  record: ReskinRunRecord; template: StaticTemplate; legacy: boolean;
  /** Cannot be edited any more (legacy record, or its template was updated since): open and download only. */
  readOnly: boolean;
  page: Blob | null;
  /** 成品清晰度 can be switched to twice the template's pixels: the pages stay within what engines take. */
  canBeSharp: boolean;
  /** One entry per first-generation sheet: template original parts (1), pose-decomposed parts (2), the AI input sheet as sent (3), and current generated versions. */
  sheets: Array<{ original: Blob; templateOriginal: Blob | null; poseDecomposed: Blob | null; current: Blob | null; plan?: SheetPlan }>;
  parts: ReskinPartView[];
  /** What the preview plays: the new page(s), plus a rewritten skeleton and atlas while a new-shape weapon or a widened part is picked. */
  runtime: RuntimeOverride | null;
  /** The approved design sheet, or on the design step the latest one that came back; null without one. */
  designSheet: Blob | null;
  /** The approved pose image, or on the pose step the latest one drawn from the approved design sheet; null without one. */
  poseImage: Blob | null;
  /** On those two steps: every design sheet that came back, or every pose image of the approved design sheet, oldest first. */
  designs: Array<{ index: number; image: Blob; uploaded?: boolean }>; poses: Array<{ index: number; image: Blob; /** What was done to its head; null when no face was found. */ head: PoseHead | null; uploaded?: boolean }>;
  /** Standalone free-form exploded parts sheets generated for this run, oldest first. */
  exploded: ReskinExplodedView[];
  /** The template in its pose (without its weapon), to compare the pose image with; only for runs with that step. */
  poseTemplate: Blob | null;
  /** Faceless 3D Loomis dummy-head pose guide actually sent to the AI model & VLM reviewer on `reskin-pose`. */
  poseAiGuide?: Blob | null;
  /** Active weapon-carrying slots in the template skeleton, for per-slot weapon visibility controls. */
  weaponSlots: WeaponSlotInfo[];
  /** True when a template-external back accessory (long ribbons/banners/capes) was extracted from the approved pose image. */
  hasBackAccessory: boolean;
  /** Number of built-in multi-bone cloth chains detected on this template (Route A). */
  clothChainCount: number;
  /** True when Route B procedural multi-bone ribbon strands were extracted for the approved pose image. */
  hasRibbonRig: boolean;
  /** Number of independent side-split ribbon strands extracted for Route B (0 when none). */
  ribbonStrandCount: number;
  /** Currently active ribbon strategy (`'cloth-chain'` Route A, `'ribbon-rig'` Route B, or `'off'`). */
  activeRibbonStrategy: ActiveRibbonStrategy;
  /** Number of ribbon slots currently prepended at draw-order index 0 (`0` when Route A or off). */
  ribbonSlotCount: number;
  /** Cached local idle-vs-pose consistency audit report (zero paid requests); null when no pose image or audit unavailable. */
  poseAudit: PoseAuditReport | null;
  /** Full-animation Spine 3.8 QA hard gate report (skel round-trip, multi-page atlas, SA anchors, switch frames, mesh Jacobian). */
  qaReport: ReskinQaReport | null;
  /** Resolved uppercase anatomical slot labels per region for accurate free-mode repaint prompt previews. */
  slotLabels?: Record<string, string>;
  /** Authoritative slot alignment descriptors (core-anatomy lock, switch-group cascade, Chinese/English labels) for pre-generation manual review. */
  alignmentSlots?: TemplateAlignmentSlotDescriptor[];
};

const cancelRequested = new Set<string>();
const deletedRuns = new Set<string>();
const active = new Set<string>();
const isDeleted = (runId: string) => deletedRuns.has(runId);
const deletedError = () => new Error('RESKIN_RUN_DELETED');
const runIdOfKey = (key: string) => { const at = key.indexOf(':'); return at >= 0 ? key.slice(0, at) : key; };
async function persistRun(record: ReskinRunRecord): Promise<void> {
  if (isDeleted(record.runId)) throw deletedError();
  await saveRun(record);
  broadcastRunsChanged(record.runId, 'updated');
}
async function persistRunWith(record: ReskinRunRecord, blobs: Array<[key: string, blob: Blob | null]>): Promise<void> {
  if (isDeleted(record.runId)) throw deletedError();
  await saveRunWith(record, blobs);
  broadcastRunsChanged(record.runId, 'updated');
}
async function persistBlob(key: string, blob: Blob): Promise<void> {
  if (isDeleted(runIdOfKey(key))) throw deletedError();
  await putBlob(key, blob);
}
function releaseRun(runId: string, clearCancel = false): void {
  active.delete(runId);
  if (deletedRuns.has(runId)) {
    forget(runId);
    cancelRequested.delete(runId);
    deletedRuns.delete(runId);
    void deleteRun(runId).catch(() => undefined);
  } else if (clearCancel) {
    cancelRequested.delete(runId);
  }
}
/** By run; `key` says which outlines it was prepared with, as another tab may have chosen others since. */
const preparedCache = new Map<string, { key: string; prepared: Promise<PreparedReskin> }>();
const slotAlignmentKey = (plan: SlotAlignmentPlan | null | undefined) => (
  plan
    ? `${plan.omittedRegions.join(',')}|${plan.absorptions.map((a) => `${a.hostRegion}:${a.expandTier}:${(a.directions ?? []).join('')}`).join(';')}`
    : ''
);
const partWidenKey = (record: ReskinRunRecord) => Object.entries(record.partWiden ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([name, entry]) => `${name}=${entry.limit}`).join(';');
const outlinesKey = (record: ReskinRunRecord) => `${isLegacyRun(record) ? 'legacy' : ''}${record.partMode ?? 'template'}:${latestSheetGroup(record.requests)}/${latestCompletedSheetGroup(record.requests) ?? ''}:${record.pose ?? ''}:${record.pose != null && record.requests[record.pose]?.head?.changed ? 'turned' : ''}/${record.widen?.enabled ? `${record.widen.mode ?? 'pose'}:${record.widen.limit ?? GROWTH_LIMIT}:${Object.keys(record.widen.parts).join(',')}` : ''}|${partWidenKey(record)}|${slotAlignmentKey(record.slotAlignment)}`;
const evenWidenCache = new Map<string, WidenedPart | null>();
function cachedEvenWiden(template: StaticTemplate, regionName: string, original: RgbaImage, limit: number): WidenedPart | null {
  const key = `${template.templateId}:${template.version}:${regionName}:${limit}`;
  if (evenWidenCache.has(key)) return evenWidenCache.get(key)!;
  const result = widenEvenly(original, limit);
  if (evenWidenCache.size >= 64) evenWidenCache.delete(evenWidenCache.keys().next().value!);
  evenWidenCache.set(key, result);
  return result;
}
const boxOfImage = (image: { width: number; height: number }): PartPlacement => ({ width: image.width, height: image.height, offsetX: 0, offsetY: 0 });
function requestOutlineMeta(record: ReskinRunRecord, prepared: PreparedReskin, regions: string[]): Pick<ReskinRequest, 'placements' | 'widenLimits'> {
  const placements: Record<string, PartPlacement> = {}, widenLimits: Record<string, number> = {};
  for (const regionName of regions) {
    if (prepared.heads.has(regionName)) continue;
    const widened = prepared.widened.get(regionName);
    if (widened) placements[regionName] = widened.placement;
    if (record.partWiden && regionName in record.partWiden) widenLimits[regionName] = record.partWiden[regionName].limit;
  }
  return {
    ...(Object.keys(placements).length ? { placements } : {}),
    ...(Object.keys(widenLimits).length ? { widenLimits } : {}),
  };
}
function versionPlacementOf(record: ReskinRunRecord, prepared: PreparedReskin, requestIndex: number, regionName: string, versionSize: { width: number; height: number }): PartPlacement {
  const request = record.requests[requestIndex], original = prepared.templateOriginals.get(regionName)!;
  if (request?.placements?.[regionName]) return request.placements[regionName];
  const stepOne = record.widen?.enabled ? record.widen.parts[regionName] : undefined;
  if (stepOne && stepOne.width === versionSize.width && stepOne.height === versionSize.height) return stepOne;
  if (original.width === versionSize.width && original.height === versionSize.height) return boxOfImage(original);
  return { width: versionSize.width, height: versionSize.height, offsetX: Math.round((original.width - versionSize.width) / 2), offsetY: Math.round((original.height - versionSize.height) / 2) };
}
/** Map-compatible bounded LRU cache to prevent unbounded RAM growth across batch runs. */
function createBoundedCache<K, V>(maxEntries: number) {
  const map = new Map<K, V>();
  return {
    get(key: K): V | undefined {
      if (!map.has(key)) return undefined;
      const val = map.get(key)!;
      map.delete(key);
      map.set(key, val);
      return val;
    },
    set(key: K, value: V) {
      if (map.has(key)) map.delete(key);
      map.set(key, value);
      while (map.size > maxEntries) {
        const oldest = map.keys().next().value;
        if (oldest === undefined) break;
        map.delete(oldest);
      }
      return this;
    },
    has(key: K): boolean { return map.has(key); },
    delete(key: K): boolean { return map.delete(key); },
    keys(): IterableIterator<K> { return map.keys(); },
    clear(): void { map.clear(); },
  };
}

const imageCache = createBoundedCache<string, RgbaImage>(96);
const originalPngCache = createBoundedCache<string, Blob>(96);
const spineFilesCache = createBoundedCache<string, ReturnType<typeof loadTemplateSpineFiles>>(8);
/** Cached idle PoseFrame per template version, shared across widening, free-mode extraction, back-accessory, and pose-guard. */
const poseFrameCache = new Map<string, Promise<PoseFrame>>();
/** Cached template multi-bone cloth chains per template version + pose source (`idle` or `setup`). */
const clothChainsCache = new Map<string, ClothChainInfo[]>();
/** Cached aligned pose-reference context per run + pose revision. */
const poseRefCtxCache = createBoundedCache<string, Promise<PoseReferenceContext | null>>(6);
/** Cached pure-CPU pose-extracted active idle heads per run + pose revision (for pre-anchoring HEAD and post-generation facing lock). */
const poseHeadsCache = createBoundedCache<string, Promise<Map<string, RgbaImage>>>(8);
/** Cached per-part pose decomposition map per run + pose + mode + layout placements. */
const poseDecomposeCache = createBoundedCache<string, Promise<Map<string, RgbaImage>>>(8);
const SHEET_LAYOUT_RULES = 2;
const sheetTemplateBlobKey = (runId: string, index: number) => `${runId}:sheet-template:${index}`;
const sheetPoseBlobKey = (runId: string, index: number) => `${runId}:sheet-pose:${index}`;
const HEAD_DIRECTION_NOTE_RE = /朝左|朝右|向左|向右|看左|看右|转身|转头|翻转|镜像|侧面|背面|turn\s+head|flip\s+head|face\s+(?:left|right)/iu;
/** Monotonic local output revision counter per run for invalidating cached pose audits. */
const outputRevision = new Map<string, number>();
const poseAuditCache = createBoundedCache<string, { key: string; report: PoseAuditReport | null }>(16);
/** Run-scoped blob key for the composite/legacy back accessory PNG. */
const backAccessoryBlobKey = (runId: string) => `${runId}:back-accessory`;
/** Run-scoped blob key for one side-split Route B ribbon strand PNG. */
const backAccessoryStrandBlobKey = (runId: string, regionName: string) => `${runId}:back-accessory:${regionName}`;
/** Run-scoped blob key for the costume-free Anatomical Rig Mannequin Guide (`pipelineVersion === 2`). */
const mannequinGuideBlobKey = (runId: string) => `${runId}:mannequin-guide`;
/** Run-scoped blob key for the faceless 3D Loomis dummy-head AI pose guide (`reskin-pose`), eliminating template face leakage. */
const poseAiGuideBlobKey = (runId: string) => `${runId}:pose-ai-guide`;
/** Run-scoped blob key for the ONNX-matted 2K Pose Master (`pipelineVersion === 2`). */
const poseMasterMattedBlobKey = (runId: string, poseIndex: number) => `${runId}:pose-master-matted:${poseIndex}`;
/** Cached extracted Dual-Domain parts per run + wave + sheet revisions so local toggles rebuild in <30ms without re-running ONNX. */
const dualDomainExtractCache = createBoundedCache<string, Promise<{ appendageParts: ExtractedAppendagePart[]; paperDollParts: ExtractedPaperDollPart[] }>>(8);
/** Lists run-scoped back-accessory blob keys (composite + per-strand) not in `keepKeys` for clean deletion. */
async function staleBackAccessoryBlobs(runId: string, keepKeys?: ReadonlySet<string>): Promise<Array<[string, null]>> {
  const base = backAccessoryBlobKey(runId);
  const strandPrefix = `${base}:`;
  return (await listBlobKeys(runId))
    .filter((key) => (key === base || key.startsWith(strandPrefix)) && !keepKeys?.has(key))
    .map((key) => [key, null]);
}
/** Cached guide-space outside mask claimed by backAccessory per run + pose revision, so free-mode body slots never duplicate ribbons. */
const backAccessoryOutsideMaskCache = createBoundedCache<string, Mask | null>(12);
const poseCacheKey = (record: ReskinRunRecord) => `${record.runId}:${record.pose}:${Boolean(record.requests[record.pose!]?.head?.changed)}`;
/** Effective configured ribbon mode, mapping legacy `backAccessoryEnabled === false` to `'off'`. */
function configuredRibbonMode(record: Pick<ReskinRunRecord, 'ribbonMode' | 'backAccessoryEnabled'>): ReskinRibbonMode {
  if (record.ribbonMode) return record.ribbonMode;
  if (record.backAccessoryEnabled === false) return 'off';
  return 'auto';
}
function hasRouteARoutedRequests(record: ReskinRunRecord): boolean {
  const group = activeCompletedGroup(record);
  return record.requests.some(
    (request) => request.status === 'received'
      && request.clothChainRouted === true
      && ((request.kind === 'sheet' && request.group === group) || (request.kind === 'repaint' && request.group >= group)),
  );
}
function hasReceivedSheetRequests(record: ReskinRunRecord): boolean {
  const group = activeCompletedGroup(record);
  return record.requests.some((request) => request.kind === 'sheet' && request.group === group && request.status === 'received');
}
function hasUpgradedRibbonMeta(record: ReskinRunRecord): boolean {
  const meta = record.backAccessory;
  return Boolean(
    record.pose != null
    && meta
    && meta.poseIndex === record.pose
    && Array.isArray(meta.strands)
    && meta.strands.length > 0
    && meta.groundY !== undefined,
  );
}
/** Resolves the active ribbon strategy (`'cloth-chain'` Route A, `'ribbon-rig'` Route B, or `'off'`) universally across templates and legacy runs. */
function resolveRibbonMode(input: {
  record: ReskinRunRecord;
  chains: readonly ClothChainInfo[];
  hasRibbonRig: boolean;
  forSheetLayout?: boolean;
}): ActiveRibbonStrategy {
  const { record, chains, hasRibbonRig, forSheetLayout = false } = input;
  const mode = configuredRibbonMode(record);
  const sideCloth = hasSideClothChains(chains);
  const anyCloth = chains.length > 0;

  if (mode === 'off') return 'off';
  if (mode === 'cloth-chain') return anyCloth ? 'cloth-chain' : 'off';
  if (mode === 'ribbon-rig') return hasRibbonRig || forSheetLayout ? 'ribbon-rig' : 'off';

  // 'auto' mode: strictly keep 1:1 original template parts & built-in cloth chains without injecting non-template external slots.
  // Users can still explicitly click `ribbon-rig` in the UI if they want procedural external ribbon strands on a rig without cloth chains.
  if ((record.partMode ?? 'template') === 'free') {
    return anyCloth ? 'cloth-chain' : 'off';
  }
  if (forSheetLayout) {
    if (sideCloth) return 'cloth-chain';
    return hasRibbonRig ? 'ribbon-rig' : 'off';
  }
  if (sideCloth) {
    if (hasRouteARoutedRequests(record) || (!hasReceivedSheetRequests(record) && (record.partMode ?? 'template') === 'free')) {
      return 'cloth-chain';
    }
    return hasRibbonRig ? 'ribbon-rig' : 'cloth-chain';
  }
  return hasRibbonRig ? 'ribbon-rig' : 'off';
}
/** The parts of one request's result at the sharp output's size, by run and request. */
const sharpCuts = createBoundedCache<string, Promise<Map<string, RgbaImage>>>(12);
/** Small LRU of templates at 2x size (at most 2 kept, ~60 MB each) so parallel runs across templates do not thrash. */
const sharpTemplateCache = new Map<string, SharpBase>();
function getSharpTemplateBase(key: string, atlasText: string, pagePma: RgbaImage): SharpBase {
  const existing = sharpTemplateCache.get(key);
  if (existing) {
    sharpTemplateCache.delete(key);
    sharpTemplateCache.set(key, existing);
    return existing;
  }
  const base = sharpBase(atlasText, [pagePma]);
  if (sharpTemplateCache.size >= 2) sharpTemplateCache.delete(sharpTemplateCache.keys().next().value!);
  sharpTemplateCache.set(key, base);
  return base;
}
/** Raised when finished requests have to be made into the output in another way: 1 = heads fitted to template size/neck; 2 = pose-based runs apply pose-silhouette clamping and extract/attach template-external back accessories; 3 = unified Route A (template cloth chains) + Route B (multi-bone spring-damper ribbon rig) routing and soft cloth-chain clamping; 4 = anti-collapse pose alignment + topology-preserving & anchor-safe pose silhouette clamping + head-duplicate auto-hiding; 5 = pose-aligned head fit (pale anime skin & no crown blowup) + full head-bone duplicate suppression across all templates + local preview auto-refresh. */
const OUTPUT_RULES = 9;
export const CURRENT_OUTPUT_RULES = OUTPUT_RULES;
/** Raised when pose images have to be handled differently: 4 = keep the model's raw pose image untouched by default; head flip is manual only. */
const POSE_RULES = 4;
/** Extra pages new-shape parts can add; stale ones are removed when they are unpicked. */
const MAX_EXTRA_PAGES = 8;
const extraPages = Array.from({ length: MAX_EXTRA_PAGES }, (_, index) => index + 1);
/** The template picture the model sees, and the pose image drawn after it. */
const GUIDE_SIZE = 1024;
const projectIdOf = (runId: string) => `reskin-${runId}`;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const errorCode = (error: unknown) => (error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : error instanceof Error ? error.message : 'RESKIN_FAILED');
const pngBlob = (image: RgbaImage) => new Blob([encodeBrowserRgbaPng(image) as Uint8Array<ArrayBuffer>], { type: 'image/png' });
const bytesOf = async (blob: Blob) => new Uint8Array(await blob.arrayBuffer());
const notReady = () => new Error('RESKIN_RUN_NOT_READY');
const regionsOf = (request: ReskinRequest) => producedRegionsOf(request);
const slotRegionsOf = (request: ReskinRequest) => request.plan.slots.map((slot) => slot.regionName);
const activeCompletedGroup = (record: ReskinRunRecord) => latestCompletedSheetGroup(record.requests) ?? latestSheetGroup(record.requests);
const useStudioGrayCanvas = (record: Pick<ReskinRunRecord, 'pipelineVersion' | 'partMode'>): boolean => (
  record.pipelineVersion === 2
);
const isMannequinPoseRequest = (
  record: Pick<ReskinRunRecord, 'pipelineVersion' | 'requests'>,
  poseIndex: number | null | undefined,
): boolean => {
  if (record.pipelineVersion === 2) return true;
  const prompt = poseIndex != null ? record.requests[poseIndex]?.finalPrompt : null;
  return Boolean(prompt && prompt.includes('anatomical mannequin'));
};
const pickRunBackground = (record: Pick<ReskinRunRecord, 'pipelineVersion' | 'partMode'>, images: readonly RgbaImage[]): string => (
  useStudioGrayCanvas(record) ? pickStudioGrayBackground(images) : pickBackgroundColor([...images])
);
const isDualDomainWaveActive = (record: ReskinRunRecord, waveGroup = activeCompletedGroup(record)): boolean => Boolean(
  record.pipelineVersion === 2
  && record.dualDomain
  && record.dualDomain.waveGroup === waveGroup
  && record.requests.some((request) => request.kind === 'sheet' && request.group === waveGroup && Boolean(request.dualDomainKind)),
);
const isKnownRunRegion = (record: ReskinRunRecord, prepared: PreparedReskin, regionName: string): boolean => (
  prepared.originals.has(regionName) || regionName in record.picks
);
const sheetPlansOf = (record: ReskinRunRecord) => {
  const group = activeCompletedGroup(record);
  return record.requests.filter((request) => request.kind === 'sheet' && request.group === group).map((request) => request.plan);
};
const isRedrawn = (part: { lane: string }) => part.lane === 'character' || part.lane === 'weapon';
const newRequest = (kind: ReskinRequest['kind'], group: number, plan: SheetPlan, note: string): ReskinRequest => ({
  kind, group, plan, note, operationId: null, finalPrompt: null, status: 'pending', errorCode: null, suspects: [], aspectMismatch: false,
});

export function isReskinModel(choice: { remoteModelId?: string } | null | undefined): boolean {
  return reskinModelIssue(choice?.remoteModelId ?? '') === null;
}

/** A weapon, part, design sheet or pose image picture: the same checks as the character picture, reported as that picture's own. */
async function normalizePicture(file: Blob, kind: 'WEAPON' | 'PART' | 'DESIGN' | 'POSE'): Promise<Blob> {
  try { return await normalizeReferenceImage(file); }
  catch (error) { throw new Error(errorCode(error).replace('RESKIN_REFERENCE_', `RESKIN_${kind}_REFERENCE_`)); }
}

/** A part picture the user made (上传替换): the same checks as the character picture, up to MAX_UPLOAD_SIDE, reported as an upload's own. */
async function normalizeUpload(file: Blob): Promise<Blob> {
  try { return await normalizeReferenceImage(file, MAX_UPLOAD_SIDE); }
  catch (error) { throw new Error(errorCode(error).replace('RESKIN_REFERENCE_', 'RESKIN_UPLOAD_')); }
}

/** PNG copy of the user's picture, long side ≤ `maxSide`; rejects files over 20 MB, and anything that is not a readable picture. */
export async function normalizeReferenceImage(file: Blob, maxSide = MAX_REFERENCE_SIDE): Promise<Blob> {
  if (file.size > MAX_REFERENCE_BYTES) throw new Error('RESKIN_REFERENCE_TOO_LARGE');
  const read = async (options?: Parameters<typeof prepareImageInput>[2]) => {
    try { return await prepareImageInput(file, 'reference', options); } catch { throw new Error('RESKIN_REFERENCE_UNREADABLE'); }
  };
  const first = await read();
  const { width, height } = first.originalSize, long = Math.max(width, height);
  if (long > maxSide) {
    const copySize = { width: Math.max(1, Math.round((width * maxSide) / long)), height: Math.max(1, Math.round((height * maxSide) / long)) };
    const resized = await read({ copySize });
    if (resized.kind !== 'ready') throw new Error('RESKIN_REFERENCE_UNREADABLE');
    return resized.working.png;
  }
  if (first.kind !== 'ready') throw new Error('RESKIN_REFERENCE_UNREADABLE');
  return first.working.png;
}

async function decodeResult(blob: Blob): Promise<RgbaImage> {
  try { return decodePng(await bytesOf(blob)); }
  catch {
    const prepared = await prepareImageInput(blob, 'result.png');
    if (prepared.kind !== 'ready') throw new Error('RESKIN_RESULT_UNREADABLE');
    return decodePng(await bytesOf(prepared.working.png));
  }
}

const weaponGrippingHandsCache = new Map<string, Set<string>>();

/**
 * Universal skeleton-graph & bone-origin proximity detector for hands that grip a handheld weapon.
 * Weapon-gripping hands stay silhouette-locked on free-mode sheets (repainting skin, gloves, or bracers inside the exact closed-fist grip)
 * so weaponless pose images ("Keep hands empty") never replace sword/spear/fan fists with giant open palms floating over weapons.
 */
function weaponGrippingHandRegionsOfDoc(template: StaticTemplate, doc: ReturnType<typeof readSkel>): Set<string> {
  const key = `${template.templateId}:${template.version}`;
  const cached = weaponGrippingHandsCache.get(key);
  if (cached) return cached;
  const allWpnSlots = weaponSlots(template, doc);
  const gripHands = new Set<string>();
  if (allWpnSlots.length > 0) {
    const prof = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
    const idleName = idleAnimationOf(template);
    const pose = doc.animations.some((a) => a.name === idleName)
      ? evaluateAnimationPose(doc, idleName, idleReferenceTimeOf(template))
      : null;
    const bones = pose?.bones ?? evaluateSetupWorldTransforms(doc);
    const idleActiveSet = new Set<number>(
      pose
        ? pose.activeSlots.map((a) => a.slot)
        : doc.slots.flatMap((slot, idx) => (refString(doc, slot.attachment) ? [idx] : [])),
    );
    const idleWpnSlots = allWpnSlots.filter((s) => idleActiveSet.has(s));
    const wSlots = new Set(idleWpnSlots.length > 0 ? idleWpnSlots : allWpnSlots);
    const coreSet = new Set<number>(
      [prof.coreBones.root, prof.coreBones.pelvis, prof.coreBones.torso, prof.coreBones.chest, prof.coreBones.neck, prof.coreBones.head]
        .filter((b): b is number => b !== undefined),
    );
    let minY = Infinity, maxY = -Infinity;
    for (let i = 1; i < bones.length; i += 1) {
      if (bones[i].worldY < minY) minY = bones[i].worldY;
      if (bones[i].worldY > maxY) maxY = bones[i].worldY;
    }
    const charH = Math.max(60, Number.isFinite(maxY - minY) ? maxY - minY : 200);
    const wBones = [...wSlots].map((s) => doc.slots[s]?.bone).filter((b): b is number => b !== undefined && b > 0 && !coreSet.has(b));
    const wPts = wBones.map((b) => [bones[b].worldX, bones[b].worldY] as const);
    for (const part of classifyParts(template)) {
      if (part.lane !== 'character' || !isJointAnchor(template, part.regionName)) continue;
      const role = prof.partRoles[part.regionName];
      const zone = role?.anatomyRole;
      const pBones = partUses(doc, part.regionName).map((u) => doc.slots[u.slot]?.bone).filter((b): b is number => b !== undefined && b > 0);
      if (!pBones.length) continue;
      const hasLegBone = pBones.some((b) => {
        for (let c = b; c > 0; c = doc.bones[c]?.parent ?? -1) {
          if (/tui|jiao|xie|leg|thigh|shin|calf|foot|boot|ankle|knee/iu.test(doc.bones[c]?.name ?? '')) return true;
        }
        return false;
      });
      const isNonHand = hasLegBone
        || /jiao|xie|foot|boot|shoe|biao\d|huzi/iu.test(part.regionName)
        || zone === 'l_foot'
        || zone === 'r_foot'
        || zone === 'l_shin'
        || zone === 'r_shin'
        || zone === 'l_thigh'
        || zone === 'r_thigh'
        || zone === 'head'
        || zone === 'face_swap'
        || pBones.every((b) => bones[b].worldY < minY + 0.22 * charH);
      if (isNonHand) continue;
      const directBoneLink = pBones.some((hb) => wBones.some((wb) => {
        const hp = doc.bones[hb]?.parent ?? -1;
        const wp = doc.bones[wb]?.parent ?? -1;
        const wpp = wp > 0 ? (doc.bones[wp]?.parent ?? -1) : -1;
        return wb === hb || wp === hb || wpp === hb || (hp > 0 && !coreSet.has(hp) && (wb === hp || wp === hp));
      }));
      const nearWpn = pBones.some((hb) => wPts.some(([wx, wy]) => Math.hypot(bones[hb].worldX - wx, bones[hb].worldY - wy) <= 0.11 * charH));
      if (directBoneLink || nearWpn) gripHands.add(part.regionName);
    }
  }
  if (weaponGrippingHandsCache.size >= 32) weaponGrippingHandsCache.delete(weaponGrippingHandsCache.keys().next().value!);
  weaponGrippingHandsCache.set(key, gripHands);
  return gripHands;
}

/** Padded boxes for parts that open up their outer silhouette in free-shape mode (character lane only, skipping linked meshes and weapon-gripping fists). */
async function freePartsForTemplate(template: StaticTemplate): Promise<Map<string, PartPlacement>> {
  const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
  const gripHands = weaponGrippingHandRegionsOfDoc(template, doc);
  const map = new Map<string, PartPlacement>();
  for (const part of classifyParts(template)) {
    if (part.lane !== 'character') continue;
    if (!isFreeShapeCandidate(template, part.regionName)) continue;
    if (gripHands.has(part.regionName)) continue;
    if (!partUses(doc, part.regionName).length) continue;
    map.set(part.regionName, freePlacement({ width: part.region.originalWidth, height: part.region.originalHeight }));
  }
  return map;
}

/** Reconstructs saved adaptive free-mode placement boxes from the active sheet wave's requests. */
function savedFreePartsOf(record: ReskinRunRecord): Map<string, PartPlacement> | undefined {
  const group = record.checkpoint === 'sheets' ? latestSheetGroup(record.requests) : activeCompletedGroup(record);
  const map = new Map<string, PartPlacement>();
  for (const request of record.requests) {
    if (request.kind !== 'sheet' || request.group !== group || !request.freeParts) continue;
    for (const [regionName, placement] of Object.entries(request.freeParts)) map.set(regionName, placement);
  }
  return map.size ? map : undefined;
}

/** Captures (and caches per template version) the weaponless idle PoseFrame shared across pose-aware steps. */
function cachedPoseFrame(template: StaticTemplate, doc: ReturnType<typeof readSkel>): Promise<PoseFrame> {
  const key = `${template.templateId}:${template.version}`;
  let cached = poseFrameCache.get(key);
  if (!cached) {
    if (poseFrameCache.size >= 4) poseFrameCache.delete(poseFrameCache.keys().next().value!);
    cached = capturePoseFrame(template, weaponSlots(template, doc));
    poseFrameCache.set(key, cached);
    cached.catch(() => poseFrameCache.delete(key));
  }
  return cached;
}

/** Detects and caches template built-in multi-bone cloth chains per template version + frame mode (`idle` or `setup`). */
function cachedClothChains(
  template: StaticTemplate,
  doc: ReturnType<typeof readSkel>,
  frame?: Pick<PoseFrame, 'bones' | 'worldToImage' | 'active'>,
): ClothChainInfo[] {
  const key = `${template.templateId}:${template.version}:${frame ? 'idle' : 'setup'}`;
  let chains = clothChainsCache.get(key);
  if (!chains) {
    if (clothChainsCache.size >= 16) clothChainsCache.delete(clothChainsCache.keys().next().value!);
    chains = detectClothChains(template, doc, frame);
    clothChainsCache.set(key, chains);
  }
  return chains;
}

const FACIAL_FEATURE_REGION_RE = /(?:^|[_/])(?:yan(?:zhu|jing)?|eye|zui|mouth|mei(?:mao)?|brow|biao\d*)/iu;
const headExtraRegionsCache = new Map<string, Set<string>>();

/**
 * Pure-CPU detection of redundant template head-subtree hair/beard/crown/feather/ornament child slots (`slotsOnHead`)
 * already drawn as part of the free-shape `HEAD` assembly (`daiji`/`tou`/`lian`/`00bu_0`).
 */
function headExtraRegionsOfDoc(template: StaticTemplate, doc: ReturnType<typeof readSkel>): Set<string> {
  const key = `${template.templateId}:${template.version}`;
  const cached = headExtraRegionsCache.get(key);
  if (cached) return cached;
  const lanes = new Map(classifyParts(template).map((part) => [part.regionName, part.lane]));
  const idleName = idleAnimationOf(template);
  const idleEval = doc.animations.some((a) => a.name === idleName)
    ? evaluateAnimationPose(doc, idleName, idleReferenceTimeOf(template))
    : null;
  const activeBySlot = new Map<number, string>();
  if (idleEval) {
    for (const active of idleEval.activeSlots) activeBySlot.set(active.slot, active.attachment);
  } else {
    doc.slots.forEach((slot, sIdx) => {
      const name = refString(doc, slot.attachment);
      if (name) activeBySlot.set(sIdx, name);
    });
  }
  const activeRegionBySlot = new Map<number, string>();
  for (const group of doc.skins[0]?.slots ?? []) {
    const wanted = activeBySlot.get(group.slot);
    if (!wanted) continue;
    for (const entry of group.entries) {
      if (entry.attachment.type !== 'region' && entry.attachment.type !== 'mesh' && entry.attachment.type !== 'linkedmesh') continue;
      const rName = attachmentPath(doc, entry.key, entry.attachment);
      const keyStr = refString(doc, entry.attachment.name) ?? refString(doc, entry.key);
      if (rName && (keyStr === wanted || rName === wanted) && lanes.get(rName) === 'character') {
        activeRegionBySlot.set(group.slot, rName);
        break;
      }
    }
  }
  const onHead = slotsOnHead(doc, activeRegionBySlot, (regionName) => isHead(template, regionName));
  const slotsByRegion = new Map<string, number[]>();
  for (const [slotIdx, regionName] of activeRegionBySlot) {
    const list = slotsByRegion.get(regionName);
    if (list) list.push(slotIdx);
    else slotsByRegion.set(regionName, [slotIdx]);
  }
  const extras = new Set<string>();
  for (const [regionName, slotIndices] of slotsByRegion) {
    if (isHead(template, regionName) || FACIAL_FEATURE_REGION_RE.test(regionName)) continue;
    if (slotIndices.length > 0 && slotIndices.every((slotIdx) => onHead.has(slotIdx))) {
      extras.add(regionName);
    }
  }
  if (headExtraRegionsCache.size >= 32) headExtraRegionsCache.delete(headExtraRegionsCache.keys().next().value!);
  headExtraRegionsCache.set(key, extras);
  return extras;
}

async function headExtraRegionsForRecord(record: ReskinRunRecord, knownTemplate?: StaticTemplate | null): Promise<Set<string>> {
  if ((record.partMode ?? 'template') !== 'free') return new Set();
  const tpl = knownTemplate ?? await templateOf(record);
  const doc = readSkel((await spineFilesOf(tpl)).skeletonBytes);
  return headExtraRegionsOfDoc(tpl, doc);
}

/** Resolves template cloth chains, preferring the cached idle `PoseFrame` when `preferIdleFrame` is true. */
async function clothChainsOf(
  template: StaticTemplate,
  doc: ReturnType<typeof readSkel>,
  preferIdleFrame = true,
): Promise<ClothChainInfo[]> {
  const idleKey = `${template.templateId}:${template.version}:idle`;
  const cachedIdle = clothChainsCache.get(idleKey);
  if (cachedIdle) return cachedIdle;
  if (preferIdleFrame) {
    try {
      const frame = await cachedPoseFrame(template, doc);
      return cachedClothChains(template, doc, frame);
    } catch {
      // Fall back to setup pose detection when WebGL frame capture is unavailable.
    }
  }
  return cachedClothChains(template, doc);
}

type FreeModeContext = {
  poseParts: Map<string, RgbaImage>;
  poseHeads: Map<string, RgbaImage>;
  decomposedPoseParts: Map<string, RgbaImage>;
  placements: Map<string, PartPlacement>;
  occludedMasks: Map<string, Mask>;
  absentMasks: Map<string, Mask>;
  absentRegions: Set<string>;
  labels: Map<string, string>;
  /** Non-empty when Route A template cloth-chain routing was active for this free-mode sheet/repaint layout. */
  clothChainRegions: Set<string>;
  /** Resolved VLM / local / user-edited slot alignment plan for this wave. */
  slotAlignment: SlotAlignmentPlan | null;
};

/**
 * Pure-CPU extraction & caching of active idle `HEAD` cutouts from the run's approved Pose Image.
 * Used both to pre-anchor the `HEAD` slot on `free`-mode parts sheets and to enforce 1:1 Pose-vs-Head horizontal facing consistency.
 */
async function poseHeadsOfRecord(
  record: ReskinRunRecord,
  template: StaticTemplate,
  templateOriginals: Map<string, RgbaImage>,
): Promise<Map<string, RgbaImage>> {
  if (record.pose == null) return new Map();
  const poseReq = record.requests[record.pose];
  const key = `${record.runId}:${record.pose}:${Boolean(poseReq?.head?.changed)}`;
  let cached = poseHeadsCache.get(key);
  if (!cached) {
    cached = (async () => {
      try {
        const poseFile = await poseBlob(record, record.pose!);
        if (!poseFile) return new Map<string, RgbaImage>();
        const [pose, files] = await Promise.all([decodeResult(poseFile), spineFilesOf(template)]);
        const doc = readSkel(files.skeletonBytes);
        const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
        if (isMannequinPoseRequest(record, record.pose)) {
          const { frame, viewport } = buildRigPoseFrame(template, doc, templateOriginals, { rigProfile, canvasSize: GUIDE_SIZE });
          const { guide: mannequinGuide } = renderRigMannequinGuide(template, doc, { rigProfile, viewport, canvasSize: GUIDE_SIZE });
          return extractPoseHeadsForRig({ template, doc, frame, pose, originals: templateOriginals, mannequinGuide });
        }
        let frame: PoseFrame;
        try {
          frame = await cachedPoseFrame(template, doc);
        } catch {
          frame = buildRigPoseFrame(template, doc, templateOriginals, { rigProfile, canvasSize: GUIDE_SIZE }).frame;
        }
        return extractPoseHeadsForRig({ template, doc, frame, pose, originals: templateOriginals });
      } catch (error) {
        console.warn('reskin: pose-head extraction skipped', error);
        return new Map<string, RgbaImage>();
      }
    })();
    poseHeadsCache.set(key, cached);
    cached.catch(() => poseHeadsCache.delete(key));
  }
  return cached;
}

/** Ensures any model-generated active idle head matches the approved Pose Image's left/right facing direction 1:1. */
async function orientHeadToPoseIfApplicable(
  record: ReskinRunRecord,
  template: StaticTemplate,
  prepared: PreparedReskin,
  requestIndex: number,
  regionName: string,
  headImage: RgbaImage,
): Promise<RgbaImage> {
  if (record.pose == null || requestIndex === ORIGINAL_VERSION) return headImage;
  if (!prepared.heads.has(regionName)) return headImage;
  const request = record.requests[requestIndex];
  if (!request || !request.heads || request.uploaded || request.hidden || request.fromExploded) return headImage;
  if (request.note && HEAD_DIRECTION_NOTE_RE.test(request.note)) return headImage;
  const poseHeads = await poseHeadsOfRecord(record, template, prepared.templateOriginals);
  const poseHead = poseHeads.get(regionName);
  if (!poseHead) return headImage;
  return alignHeadFacingToPose(headImage, poseHead).image;
}

/**
 * Computes generous anti-clipping padded placements and anatomical slot labels for 1:1 original-slot free-shape sheets.
 * Never pre-stamps chopped pose cutouts onto slots (`poseParts` stays empty) and never mass-hides original template parts (`absentRegions` stays empty),
 * ensuring every template part is generated as a 100% complete, unclipped standalone piece matching the 1:1 original rig topology.
 */
async function freeModeContext(
  record: ReskinRunRecord,
  template: StaticTemplate,
  templateOriginals: Map<string, RgbaImage>,
  parts: Array<{ regionName: string; lane: string }>,
  freeParts: ReadonlyMap<string, PartPlacement>,
  _options?: { targetRegions?: readonly string[] },
): Promise<FreeModeContext> {
  let hints: Map<string, AnatomicalHint> | undefined;
  const poseParts = new Map<string, RgbaImage>();
  let poseHeads = new Map<string, RgbaImage>();
  let decomposedPoseParts = new Map<string, RgbaImage>();
  let placements = new Map<string, PartPlacement>(freeParts);
  const occludedMasks = new Map<string, Mask>();
  const absentMasks = new Map<string, Mask>();
  let absentRegions = new Set<string>();
  let activeChainMap: Map<string, ClothChainInfo> | undefined;
  let activeClothRegions = new Set<string>();
  let resolvedAlignment: SlotAlignmentPlan | null = record.slotAlignment ?? null;
  let resolvedLabels: Map<string, string> | undefined;
  try {
    const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
    if (record.pose != null) {
      poseHeads = await poseHeadsOfRecord(record, template, templateOriginals);
    }
    let frame: PoseFrame | undefined;
    try {
      frame = await cachedPoseFrame(template, doc);
    } catch {
      frame = buildRigPoseFrame(template, doc, templateOriginals, { canvasSize: GUIDE_SIZE }).frame;
    }
    const chains = cachedClothChains(template, doc, frame);
    const allChainMap = new Map(chains.map((chain) => [chain.regionName, chain]));
    if (chains.length > 0 && configuredRibbonMode(record) !== 'off') {
      activeChainMap = allChainMap;
      activeClothRegions = clothChainRegions(chains);
    }
    const explicitTargets = _options?.targetRegions ? new Set(_options.targetRegions) : null;
    for (const extraRegion of headExtraRegionsOfDoc(template, doc)) {
      if (!explicitTargets?.has(extraRegion)) absentRegions.add(extraRegion);
    }
    // Start every free-shape candidate with generous anti-clipping padding (larger for multi-bone cloth/hair/sleeve/skirt chains & joint anchors).
    for (const regionName of freeParts.keys()) {
      const orig = templateOriginals.get(regionName);
      if (!orig) continue;
      if (isJointAnchor(template, regionName)) {
        const long = Math.max(orig.width, orig.height);
        const maxSymRoom = Math.max(0, Math.floor((ATLAS_MAX_SIDE - long) / 2));
        const room = Math.min(maxSymRoom, Math.max(10, Math.ceil(0.22 * long)));
        placements.set(regionName, {
          width: orig.width + 2 * room,
          height: orig.height + 2 * room,
          offsetX: -room,
          offsetY: -room,
        });
      } else {
        const long = Math.max(orig.width, orig.height);
        const maxSymRoom = Math.max(0, Math.floor((ATLAS_MAX_SIDE - long) / 2));
        const share = allChainMap.has(regionName) ? 0.40 : 0.25;
        const minPx = allChainMap.has(regionName) ? 16 : 12;
        const room = Math.min(maxSymRoom, Math.max(minPx, Math.ceil(share * long)));
        placements.set(regionName, {
          width: orig.width + 2 * room,
          height: orig.height + 2 * room,
          offsetX: -room,
          offsetY: -room,
        });
      }
    }

    let decodedPose: RgbaImage | null = null;
    if (frame && record.pose != null) {
      const poseFile = await poseBlob(record, record.pose);
      if (poseFile) {
        const pose = await decodeResult(poseFile);
        decodedPose = pose;
        const extracted = extractFreePartsFromPose(
          { template, doc, frame, pose, originals: templateOriginals },
          freeParts,
          activeChainMap ? { clothChains: activeChainMap } : undefined,
        );
        hints = extracted.hints;
        if (extracted.matched) {
          if (!explicitTargets) {
            for (const absent of extracted.absentRegions) {
              if ((extracted.coverage.get(absent) ?? 0) < 0.08) absentRegions.add(absent);
            }
          }
          // Only ever expand boxes outward when the approved pose image shows wider sleeves/bows/skirts/hair; never shrink below generous base padding!
          for (const [regionName, grownBox] of extracted.placements) {
            const baseBox = placements.get(regionName);
            const orig = templateOriginals.get(regionName);
            if (!baseBox || !orig) continue;
            const left = Math.min(baseBox.offsetX, grownBox.offsetX);
            const top = Math.min(baseBox.offsetY, grownBox.offsetY);
            const right = Math.max(baseBox.offsetX + baseBox.width, grownBox.offsetX + grownBox.width);
            const bottom = Math.max(baseBox.offsetY + baseBox.height, grownBox.offsetY + grownBox.height);
            placements.set(regionName, {
              offsetX: left,
              offsetY: top,
              width: right - left,
              height: bottom - top,
            });
          }
        }
      }
    }
    if (!hints && frame) hints = anatomicalHintsFromFrame(template, doc, frame, templateOriginals);
    resolvedLabels = buildSlotLabels(template, parts, hints, activeChainMap);

    // Compute or apply VLM + kinematic-guarded `SlotAlignmentPlan` (Cases 1 / 2 / 3).
    const slotDescriptors = describeTemplateAlignmentSlots({
      template,
      doc,
      labels: resolvedLabels,
      hasWeaponReference: Boolean(record.hasWeaponReference),
    });
    const currentPoseIdx = record.pose ?? null;
    const hasFreshPlanForPose = Boolean(
      record.slotAlignment
      && record.slotAlignment.poseIndex === currentPoseIdx,
    );

    if (!explicitTargets && decodedPose && !hasFreshPlanForPose && !record.fake && typeof fetch === 'function' && readVlmAutoReviewEnabled()) {
      try {
        const choices = await listVlmModelChoices();
        if (choices.length > 0) {
          const preferred = record.vlmModelId || readPreferredVlmModelId();
          const chosen = (preferred && choices.find((c) => c.id === preferred || c.remoteModelId === preferred))
            || choices.find((c) => c.activeForTools)
            || choices[0];
          const designFile = record.design != null ? await getBlob(blobKey.result(record.runId, record.design)) : null;
          const designImage = designFile ? await decodeResult(designFile).catch(() => null) : null;
          const vlmRes = await requestVlmSlotAlignment({
            modelId: chosen.id,
            targetPoseImage: decodedPose,
            designImage,
            templateGuideImage: frame?.guide ?? null,
            slots: slotDescriptors,
            userPrompt: record.userPrompt,
            hasWeaponReference: Boolean(record.hasWeaponReference),
            poseIndex: currentPoseIdx,
            baselineOmitted: absentRegions,
            userRegionOverrides: record.slotAlignment?.userRegionOverrides,
          });
          if (vlmRes.ok) {
            resolvedAlignment = vlmRes.plan;
          }
        }
      } catch {
        // Non-fatal: fall through to local kinematic-guarded fallback below.
      }
    }

    if (!resolvedAlignment || resolvedAlignment.poseIndex !== currentPoseIdx) {
      resolvedAlignment = sanitizeAndEnforceSlotAlignment(
        hasFreshPlanForPose ? record.slotAlignment : (record.slotAlignment?.userRegionOverrides ? { userRegionOverrides: record.slotAlignment.userRegionOverrides } : null),
        slotDescriptors,
        {
          poseIndex: currentPoseIdx,
          defaultSource: hasFreshPlanForPose && record.slotAlignment ? record.slotAlignment.source : 'local-fallback',
          baselineOmitted: absentRegions,
        },
      );
    } else {
      resolvedAlignment = sanitizeAndEnforceSlotAlignment(
        resolvedAlignment,
        slotDescriptors,
        {
          poseIndex: currentPoseIdx,
          defaultSource: resolvedAlignment.source,
          modelLabel: resolvedAlignment.modelLabel,
          baselineOmitted: resolvedAlignment.source === 'user-edited' ? undefined : absentRegions,
        },
      );
    }

    if (!explicitTargets && resolvedAlignment) {
      absentRegions = new Set(resolvedAlignment.omittedRegions);
    }
    if (resolvedAlignment) {
      const expanded = applySlotAlignmentPlacements(placements, templateOriginals, resolvedAlignment);
      placements = new Map(expanded);
    }

    if (frame && decodedPose) {
      const allSlotPlacements = new Map<string, PartPlacement>();
      for (const [regionName, orig] of templateOriginals) {
        if (isHead(template, regionName)) allSlotPlacements.set(regionName, headPlacement(orig));
        else if (placements.has(regionName)) allSlotPlacements.set(regionName, placements.get(regionName)!);
        else allSlotPlacements.set(regionName, { width: orig.width, height: orig.height, offsetX: 0, offsetY: 0 });
      }
      let mannequinGuide: RgbaImage | undefined;
      if (isMannequinPoseRequest(record, record.pose)) {
        const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
        const { viewport } = buildRigPoseFrame(template, doc, templateOriginals, { rigProfile, canvasSize: GUIDE_SIZE });
        mannequinGuide = renderRigMannequinGuide(template, doc, { rigProfile, viewport, canvasSize: GUIDE_SIZE }).guide;
      }
      const absorbedSet = resolvedAlignment?.absorptions.length
        ? new Set(resolvedAlignment.absorptions.map((a) => a.hostRegion))
        : undefined;
      const decomposed = decomposePoseToTemplateParts({
        template,
        doc,
        frame,
        pose: decodedPose,
        templateOriginals,
        placements: allSlotPlacements,
        clothChains: activeChainMap,
        gripHandRegions: weaponGrippingHandRegionsOfDoc(template, doc),
        absorbedRegions: absorbedSet,
        poseHeads,
        mannequinGuide,
      });
      if (decomposed.matched) decomposedPoseParts = decomposed.decomposedParts;
    }
  } catch (error) {
    console.warn('reskin: free-mode pose analysis skipped, falling back to base padded slots', error);
  }
  return {
    poseParts,
    poseHeads,
    decomposedPoseParts,
    placements,
    occludedMasks,
    absentMasks,
    absentRegions,
    labels: resolvedLabels ?? buildSlotLabels(template, parts, hints, activeChainMap),
    clothChainRegions: activeClothRegions,
    slotAlignment: resolvedAlignment,
  };
}

/** Decomposes the run's approved Pose Image into per-slot template parts (cached per run + pose + placement signature). */
async function decomposePoseForRecord(
  record: ReskinRunRecord,
  template: StaticTemplate,
  templateOriginals: ReadonlyMap<string, RgbaImage>,
  placements: ReadonlyMap<string, PartPlacement>,
): Promise<Map<string, RgbaImage>> {
  if (record.pose == null) return new Map();
  const poseReq = record.requests[record.pose];
  const placeSig = [...placements.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, p]) => `${k}:${p.width}x${p.height}@${p.offsetX},${p.offsetY}`)
    .join(';');
  const absorbedSig = (record.slotAlignment?.absorptions ?? []).map((a) => a.hostRegion).sort().join(',');
  const key = `${record.runId}:${record.pose}:${Boolean(poseReq?.head?.changed)}:${configuredRibbonMode(record)}:${absorbedSig}:${placeSig}`;
  let cached = poseDecomposeCache.get(key);
  if (!cached) {
    cached = (async () => {
      try {
        const poseFile = await poseBlob(record, record.pose!);
        if (!poseFile) return new Map<string, RgbaImage>();
        const [pose, files] = await Promise.all([decodeResult(poseFile), spineFilesOf(template)]);
        const doc = readSkel(files.skeletonBytes);
        const origMap = new Map(templateOriginals);
        let frame: PoseFrame;
        try {
          frame = await cachedPoseFrame(template, doc);
        } catch {
          frame = buildRigPoseFrame(template, doc, origMap, { canvasSize: GUIDE_SIZE }).frame;
        }
        const chains = cachedClothChains(template, doc, frame);
        const activeChainMap = chains.length > 0 && configuredRibbonMode(record) !== 'off'
          ? new Map(chains.map((c) => [c.regionName, c]))
          : undefined;
        const poseHeads = await poseHeadsOfRecord(record, template, origMap);
        let mannequinGuide: RgbaImage | undefined;
        if (isMannequinPoseRequest(record, record.pose)) {
          const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
          const { viewport } = buildRigPoseFrame(template, doc, origMap, { rigProfile, canvasSize: GUIDE_SIZE });
          mannequinGuide = renderRigMannequinGuide(template, doc, { rigProfile, viewport, canvasSize: GUIDE_SIZE }).guide;
        }
        const absorbedSet = record.slotAlignment?.absorptions.length
          ? new Set(record.slotAlignment.absorptions.map((a) => a.hostRegion))
          : undefined;
        const res = decomposePoseToTemplateParts({
          template,
          doc,
          frame,
          pose,
          templateOriginals: origMap,
          placements,
          clothChains: activeChainMap,
          gripHandRegions: weaponGrippingHandRegionsOfDoc(template, doc),
          absorbedRegions: absorbedSet,
          poseHeads,
          mannequinGuide,
        });
        return res.matched ? res.decomposedParts : new Map<string, RgbaImage>();
      } catch (error) {
        console.warn('reskin: pose decomposition skipped', error);
        return new Map<string, RgbaImage>();
      }
    })();
    poseDecomposeCache.set(key, cached);
    cached.catch(() => poseDecomposeCache.delete(key));
  }
  return cached;
}

type Outlines = { widened: Map<string, WidenedPart>; pictures: Map<string, RgbaImage> };
type PrepareFreeCtx = {
  freeParts?: ReadonlyMap<string, PartPlacement>;
  placements?: ReadonlyMap<string, PartPlacement>;
  poseParts?: ReadonlyMap<string, RgbaImage>;
  poseHeads?: ReadonlyMap<string, RgbaImage>;
  occludedMasks?: ReadonlyMap<string, Mask>;
  absentMasks?: ReadonlyMap<string, Mask>;
  skipRegions?: ReadonlySet<string>;
  labels?: ReadonlyMap<string, string>;
};
async function prepareRun(template: StaticTemplate, reference: Blob, outlines: Outlines | null, avoid: RgbaImage[] = [], heads = true, partWiden?: Record<string, ReskinPartWiden>, partMode: ReskinPartMode = 'template', freeCtx?: PrepareFreeCtx): Promise<PreparedReskin> {
  const loaded = await loadTemplateForReskin(template);
  const freeParts = partMode === 'free' ? await freePartsForTemplate(template) : new Map<string, PartPlacement>();
  if (partMode === 'free') {
    const adaptive = freeCtx?.placements ?? freeCtx?.freeParts;
    if (adaptive) for (const [regionName, placement] of adaptive) if (freeParts.has(regionName)) freeParts.set(regionName, placement);
  }
  let effective = outlines;
  if (partWiden && Object.keys(partWiden).length) {
    const widened = new Map(outlines?.widened ?? []), pictures = new Map(outlines?.pictures ?? []);
    const partRegions = new Map(template.runtimeSets[0].parts.map((part) => [part.regionName, part.region]));
    for (const [regionName, entry] of Object.entries(partWiden)) {
      if ((heads && isHead(template, regionName)) || freeParts.has(regionName)) continue;
      if (entry.limit <= 0) { widened.delete(regionName); pictures.delete(regionName); continue; }
      const region = partRegions.get(regionName);
      if (!region) continue;
      const original = loaded.originals.get(regionName) ?? extractOriginalPart(loaded.pagePma, region);
      const grown = cachedEvenWiden(template, regionName, original, entry.limit);
      pictures.delete(regionName);
      if (grown) widened.set(regionName, grown); else widened.delete(regionName);
    }
    effective = { widened, pictures };
  }
  if (freeCtx?.poseHeads?.size) {
    const pictures = new Map(effective?.pictures ?? []);
    for (const [regionName, headPic] of freeCtx.poseHeads) pictures.set(regionName, headPic);
    effective = { widened: new Map(effective?.widened ?? []), pictures };
  }
  const refDecoded = decodePng(await bytesOf(reference));
  return prepareReskin({
    template, pagePma: loaded.pagePma, originals: loaded.originals, reference: refDecoded,
    avoid, heads, partMode, freeParts, poseParts: freeCtx?.poseParts, occludedMasks: freeCtx?.occludedMasks,
    absentMasks: freeCtx?.absentMasks, skipRegions: freeCtx?.skipRegions, labels: freeCtx?.labels,
    ...(effective ?? {}),
  });
}

/** What the pose image changes about the parts sheets: the parts shown and cut wider than the template has them (none when 衣服跟着变宽 is off), and the heads as it shows them. */
async function outlinesOf(record: ReskinRunRecord): Promise<Outlines> {
  const parts = new Map<string, WidenedPart>(), pictures = new Map<string, RgbaImage>();
  const pictureOf = async (regionName: string) => { const blob = await getBlob(blobKey.picture(record.runId, regionName)); return blob ? decodePng(await bytesOf(blob)) : undefined; };
  for (const regionName of record.widen?.heads ?? []) { const picture = await pictureOf(regionName); if (picture) pictures.set(regionName, picture); }
  if (record.widen?.enabled) for (const [regionName, placement] of Object.entries(record.widen.parts)) {
    const blob = await getBlob(blobKey.widened(record.runId, regionName));
    if (!blob) throw new Error(`RESKIN_VERSION_MISSING:${regionName}`);
    parts.set(regionName, { image: decodePng(await bytesOf(blob)), placement, picture: await pictureOf(regionName) });
  }
  return { widened: parts, pictures };
}

/** A pose image as it is used: with its head put right where that was needed. */
async function poseBlob(record: ReskinRunRecord, index: number): Promise<Blob | undefined> {
  const changed = record.requests[index].head?.changed ? await getBlob(blobKey.poseHead(record.runId, index)) : undefined;
  return changed ?? getBlob(blobKey.result(record.runId, index));
}

/** Pictures besides the character picture whose colours the new parts may take: the weapon picture and the approved design sheet and pose image. */
async function colourPictures(record: ReskinRunRecord): Promise<RgbaImage[]> {
  const pictures: RgbaImage[] = [];
  const weapon = record.hasWeaponReference ? await getBlob(blobKey.weaponReference(record.runId)) : null;
  if (weapon) pictures.push(decodePng(await bytesOf(weapon)));
  const design = record.design != null ? await getBlob(blobKey.result(record.runId, record.design)) : null;
  if (design) pictures.push(await decodeResult(design));
  const pose = record.pose != null ? await poseBlob(record, record.pose) : null;
  if (pose) pictures.push(await decodeResult(pose));
  return pictures;
}

/** The template's skeleton and atlas, read once per template version. */
function spineFilesOf(template: StaticTemplate): ReturnType<typeof loadTemplateSpineFiles> {
  const key = `${template.templateId}:${template.version}`;
  let cached = spineFilesCache.get(key);
  if (!cached) { cached = loadTemplateSpineFiles(template); spineFilesCache.set(key, cached); cached.catch(() => spineFilesCache.delete(key)); }
  return cached;
}

/** The weapon that can take a new shape (the preset says whether; the skeleton itself is checked again), or null. */
async function weaponTargetOf(template: StaticTemplate): Promise<WeaponTarget | null> {
  if (!presetOf(template)?.weapon.ok) return null;
  const result = analyzeWeaponTarget(template, (await spineFilesOf(template)).skeletonBytes);
  return result.ok ? result.target : null;
}

/** The weapon request's canvas: room for a longer weapon around where the template holds it. */
async function weaponCanvasOf(template: StaticTemplate, target: WeaponTarget, original: RgbaImage, background: string): Promise<SheetPlan> {
  const grip = weaponGrip(readSkel((await spineFilesOf(template)).skeletonBytes), target, original);
  return planWeaponCanvas(target.regionName, original, background, grip);
}

/** The run's template, refusing one that changed since the run started (its regions may have moved). */
async function templateOf(record: ReskinRunRecord): Promise<StaticTemplate> {
  const template = await findRunTemplate(record.templateId, record.templateVersion);
  if (!template || template.version !== record.templateVersion) throw new Error('RESKIN_TEMPLATE_CHANGED');
  return template;
}

/** Template page, originals and sheet plans of a run, loaded once per tab and choice of outlines. */
function preparedOf(record: ReskinRunRecord, template: StaticTemplate, reference: Blob): Promise<PreparedReskin> {
  const runId = record.runId, key = outlinesKey(record);
  let cached = preparedCache.get(runId);
  if (cached?.key !== key) {
    const isFree = (record.partMode ?? 'template') === 'free';
    const savedFree = isFree ? savedFreePartsOf(record) : undefined;
    cached = {
      key,
      prepared: (async () => {
        const outlines = await outlinesOf(record);
        let poseHeads: Map<string, RgbaImage> | undefined;
        if (isFree && record.pose != null) {
          const loaded = await loadTemplateForReskin(template);
          const templateOriginals = new Map<string, RgbaImage>();
          for (const part of classifyParts(template).filter(isRedrawn)) {
            templateOriginals.set(part.regionName, loaded.originals.get(part.regionName) ?? extractOriginalPart(loaded.pagePma, part.region));
          }
          poseHeads = await poseHeadsOfRecord(record, template, templateOriginals);
        }
        const freeCtx: PrepareFreeCtx | undefined = (savedFree || poseHeads?.size)
          ? { ...(savedFree ? { freeParts: savedFree } : {}), ...(poseHeads?.size ? { poseHeads } : {}) }
          : undefined;
        const prep = await prepareRun(template, reference, outlines, [], !isLegacyRun(record), record.partWiden, record.partMode ?? 'template', freeCtx);
        if (isFree) {
          for (const headRegion of prep.heads.keys()) prep.placeholders.add(headRegion);
        }
        return prep;
      })(),
    };
    preparedCache.set(runId, cached);
    cached.prepared.catch(() => preparedCache.delete(runId));
  }
  return cached!.prepared;
}

async function preparedForRecord(record: ReskinRunRecord): Promise<{ template: StaticTemplate; reference: Blob; prepared: PreparedReskin }> {
  const template = await templateOf(record);
  const reference = await getBlob(blobKey.reference(record.runId));
  if (!reference) throw new Error('RESKIN_TEMPLATE_CHANGED');
  return { template, reference, prepared: await preparedOf(record, template, reference) };
}

function forget(runId: string): void {
  preparedCache.delete(runId);
  poseAuditCache.delete(runId);
  qaReportCache.delete(runId);
  outputRevision.delete(runId);
  for (const key of [...imageCache.keys()]) if (key.startsWith(`${runId}:`)) imageCache.delete(key);
  for (const key of [...sharpCuts.keys()]) if (key.startsWith(`${runId}:`)) sharpCuts.delete(key);
  for (const key of [...originalPngCache.keys()]) if (key.startsWith(`${runId}:`)) originalPngCache.delete(key);
  for (const key of [...poseRefCtxCache.keys()]) if (key.startsWith(`${runId}:`)) poseRefCtxCache.delete(key);
  for (const key of [...poseHeadsCache.keys()]) if (key.startsWith(`${runId}:`)) poseHeadsCache.delete(key);
  for (const key of [...poseDecomposeCache.keys()]) if (key.startsWith(`${runId}:`)) poseDecomposeCache.delete(key);
  for (const key of [...backAccessoryOutsideMaskCache.keys()]) if (key.startsWith(`${runId}:`)) backAccessoryOutsideMaskCache.delete(key);
  for (const key of [...dualDomainExtractCache.keys()]) if (key.startsWith(`${runId}:`)) dualDomainExtractCache.delete(key);
  for (const key of [...freeNeuralMatteCache.keys()]) if (key.startsWith(`${runId}:`)) freeNeuralMatteCache.delete(key);
}

/** Builds and caches the aligned pose-reference context for silhouette clamping, visible-pixel blending, and idle auditing. */
async function poseReferenceContextOf(record: ReskinRunRecord, template: StaticTemplate, prepared: PreparedReskin): Promise<PoseReferenceContext | null> {
  if (record.pose == null) return null;
  const poseReq = record.requests[record.pose];
  const key = `${record.runId}:${record.pose}:${Boolean(poseReq?.head?.changed)}`;
  let cached = poseRefCtxCache.get(key);
  if (!cached) {
    cached = (async () => {
      try {
        const poseFile = await poseBlob(record, record.pose!);
        if (!poseFile) return null;
        const [pose, files] = await Promise.all([decodeResult(poseFile), spineFilesOf(template)]);
        const doc = readSkel(files.skeletonBytes);
        const frame = await cachedPoseFrame(template, doc);
        let mannequinBoneTargets: Array<[number, number]> | undefined;
        if (isMannequinPoseRequest(record, record.pose)) {
          const stage = prepareCrossStructurePoseStage({ template, skelBytes: files.skeletonBytes, canvasSize: GUIDE_SIZE });
          mannequinBoneTargets = stage.viewport.bones.map((b) => stage.viewport.toImage(b.worldX, b.worldY));
        }
        return buildPoseReferenceContext({ template, doc, frame, pose, originals: prepared.templateOriginals, mannequinBoneTargets });
      } catch (error) {
        console.warn('reskin: pose reference context skipped', error);
        return null;
      }
    })();
    poseRefCtxCache.set(key, cached);
    cached.catch(() => poseRefCtxCache.delete(key));
  }
  return cached;
}

/** True when a picked part version is a model-drawn free-mode character part eligible for pose silhouette clamping or fidelity blending. */
function isPoseGuardCandidate(record: ReskinRunRecord, prepared: PreparedReskin, requestIndex: number, regionName: string): boolean {
  if (record.pose == null || requestIndex === ORIGINAL_VERSION) return false;
  const request = record.requests[requestIndex];
  if (!request) return false;
  if (request.kind === 'weapon' || request.uploaded === true || request.hidden === true || request.fromExploded === true) return false;
  if (prepared.heads.has(regionName)) return false;
  return Boolean(request.freeParts?.[regionName]);
}

function hasPoseExtractedHead(record: ReskinRunRecord, prepared: PreparedReskin): boolean {
  for (const headRegion of prepared.heads.keys()) {
    const pick = record.picks[headRegion];
    if (pick !== undefined && pick !== ORIGINAL_VERSION && record.requests[pick]?.heads === true) return true;
  }
  return false;
}

/**
 * True when `regionName` is an extra head-bone hair/beard/hat/feather/ornament child slot (`slotsOnHead`)
 * that is already absorbed into the pose-extracted `HEAD` in free-shape mode, and was not explicitly
 * uploaded or targeted by a small manual repaint.
 */
function isAutoSuppressedHeadExtra(
  record: ReskinRunRecord,
  prepared: PreparedReskin,
  requestIndex: number,
  regionName: string,
  headExtras?: ReadonlySet<string> | null,
): boolean {
  if ((record.partMode ?? 'template') !== 'free' || requestIndex === ORIGINAL_VERSION) return false;
  if (!headExtras?.has(regionName)) return false;
  if (!hasPoseExtractedHead(record, prepared)) return false;
  const request = record.requests[requestIndex];
  if (!request || request.uploaded === true || request.fromExploded === true || request.hidden === true) return false;
  if (request.kind === 'repaint' && request.plan.slots.length <= 6) return false;
  return true;
}

function shouldApplyPoseGuard(record: ReskinRunRecord, prepared: PreparedReskin, requestIndex: number, regionName: string): boolean {
  const allowBlend = (record.partMode ?? 'template') !== 'free' && record.poseFidelityBlend === true;
  return isPoseGuardCandidate(record, prepared, requestIndex, regionName) && (
    record.poseClamp === true
    || allowBlend
  );
}

function applyPoseGuard(
  record: ReskinRunRecord,
  prepared: PreparedReskin,
  requestIndex: number,
  regionName: string,
  image: RgbaImage,
  placement: PartPlacement,
  poseCtx: PoseReferenceContext | null,
  softClampRegions?: ReadonlySet<string>,
  headExtras?: ReadonlySet<string> | null,
): RgbaImage {
  if (isAutoSuppressedHeadExtra(record, prepared, requestIndex, regionName, headExtras ?? poseCtx?.headExtraRegions)) {
    return createImage(image.width, image.height);
  }
  if (!poseCtx || !shouldApplyPoseGuard(record, prepared, requestIndex, regionName)) return image;
  let out = image;
  if (record.poseClamp === true) {
    out = clampPartToPoseSilhouette({
      image: out,
      placement,
      regionName,
      ctx: poseCtx,
      ...(softClampRegions?.size ? { softClampRegions } : {}),
    }).image;
  }
  if ((record.partMode ?? 'template') !== 'free' && record.poseFidelityBlend === true) {
    out = blendVisiblePosePixels({ image: out, placement, regionName, ctx: poseCtx }).image;
  }
  return out;
}

/** Resolves soft silhouette-clamp regions for Route A cloth-chain parts so AI-completed waist roots are preserved cleanly. */
async function softClampRegionsOf(
  record: ReskinRunRecord,
  template: StaticTemplate,
  activeStrategy?: ActiveRibbonStrategy,
): Promise<ReadonlySet<string> | undefined> {
  if (record.pose == null || record.poseClamp !== true) return undefined;
  const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
  const chains = await clothChainsOf(template, doc, true);
  if (!chains.length) return undefined;
  const strategy = activeStrategy ?? resolveRibbonMode({
    record,
    chains,
    hasRibbonRig: hasUpgradedRibbonMeta(record),
  });
  return strategy === 'cloth-chain' ? clothChainRegions(chains) : undefined;
}

/** Extracts and caches per-side Route B procedural ribbon strands (plus composite fallback) for the run's approved pose image. */
async function extractAndCacheBackAccessory(
  record: ReskinRunRecord,
  template: StaticTemplate,
  templateOriginals: Map<string, RgbaImage>,
): Promise<BackAccessoryAttachment | null> {
  if (record.pose == null) return null;
  const compositeKey = backAccessoryBlobKey(record.runId);
  try {
    const poseFile = await poseBlob(record, record.pose);
    if (!poseFile) return null;
    const [pose, files] = await Promise.all([decodeResult(poseFile), spineFilesOf(template)]);
    const doc = readSkel(files.skeletonBytes);
    const frame = await cachedPoseFrame(template, doc);
    const extracted = extractBackAccessory({ template, doc, frame, pose, originals: templateOriginals });
    backAccessoryOutsideMaskCache.set(poseCacheKey(record), extracted ? extracted.outsideMask : null);
    if (!extracted || !extracted.strands.length) {
      record.backAccessory = null;
      const stale = await staleBackAccessoryBlobs(record.runId);
      for (const [key] of stale) {
        imageCache.delete(key);
        await deleteBlob(key).catch(() => undefined);
      }
      return null;
    }
    const compactFrame: Pick<PoseFrame, 'bones' | 'worldToImage'> & { animation?: string } = {
      bones: frame.bones,
      worldToImage: frame.worldToImage,
      animation: frame.animation,
    };
    const strandMetas: ReskinRibbonStrandMeta[] = extracted.strands.map((strand) => ({
      id: strand.id,
      regionName: strand.regionName,
      guideBounds: strand.guideBounds,
      anchorGuide: strand.anchorGuide,
      tipGuide: strand.tipGuide,
      pixelCount: strand.pixelCount,
      side: strand.side,
    }));
    const meta: ReskinBackAccessoryMeta = {
      regionName: extracted.regionName,
      guideBounds: extracted.guideBounds,
      pixelCount: extracted.pixelCount,
      shareOfCharacter: extracted.shareOfCharacter,
      boneIndex: extracted.boneIndex,
      poseIndex: record.pose,
      frame: compactFrame,
      strands: strandMetas,
      groundY: extracted.groundY,
    };
    record.backAccessory = meta;
    const keepKeys = new Set<string>([compositeKey]);
    await persistBlob(compositeKey, pngBlob(extracted.image));
    imageCache.set(compositeKey, extracted.image);
    for (const strand of extracted.strands) {
      const strandKey = backAccessoryStrandBlobKey(record.runId, strand.regionName);
      keepKeys.add(strandKey);
      await persistBlob(strandKey, pngBlob(strand.image));
      imageCache.set(strandKey, strand.image);
    }
    const stale = await staleBackAccessoryBlobs(record.runId, keepKeys);
    for (const [key] of stale) {
      imageCache.delete(key);
      await deleteBlob(key).catch(() => undefined);
    }
    return {
      image: extracted.image,
      regionName: meta.regionName,
      guideBounds: meta.guideBounds,
      frame: compactFrame,
      boneIndex: meta.boneIndex,
      template,
      strands: extracted.strands,
      groundY: extracted.groundY,
    };
  } catch (error) {
    if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
    console.warn('reskin: back-accessory extraction skipped', error);
    return null;
  }
}

/** Resolves the cached multi-strand Route B ribbon rig for the run's current pose, re-extracting lazily for legacy/missing entries. */
async function resolveBackAccessory(record: ReskinRunRecord, template: StaticTemplate, prepared: PreparedReskin): Promise<BackAccessoryAttachment | null> {
  if (record.pose == null) return null;
  if (record.backAccessory === null) return null;
  const meta = record.backAccessory;
  if (meta && meta.poseIndex === record.pose && Array.isArray(meta.strands) && meta.strands.length > 0 && meta.groundY !== undefined) {
    const readCachedImage = async (key: string): Promise<RgbaImage | null> => {
      let image = imageCache.get(key);
      if (!image) {
        const blob = await getBlob(key);
        if (blob) {
          image = decodePng(await bytesOf(blob));
          imageCache.set(key, image);
        }
      }
      return image ?? null;
    };
    const composite = await readCachedImage(backAccessoryBlobKey(record.runId));
    const strands: RibbonStrand[] = [];
    let allStrandsPresent = true;
    for (const strandMeta of meta.strands) {
      const strandImage = await readCachedImage(backAccessoryStrandBlobKey(record.runId, strandMeta.regionName));
      if (!strandImage) { allStrandsPresent = false; break; }
      strands.push({ ...strandMeta, image: strandImage });
    }
    if (allStrandsPresent && strands.length > 0) {
      return {
        image: composite ?? strands[0].image,
        regionName: meta.regionName,
        guideBounds: meta.guideBounds,
        frame: meta.frame,
        template,
        ...(meta.boneIndex !== undefined ? { boneIndex: meta.boneIndex } : {}),
        strands,
        groundY: meta.groundY,
      };
    }
  }
  return extractAndCacheBackAccessory(record, template, prepared.templateOriginals);
}

/** An uploaded part as the user gave it (fitUpload's detail), or null when that is not stored. */
async function uploadDetail(record: ReskinRunRecord, index: number): Promise<RgbaImage | null> {
  const key = blobKey.upload(record.runId, index), cached = imageCache.get(key);
  if (cached) return cached;
  const blob = await getBlob(key);
  if (!blob) return null;
  const image = decodePng(await bytesOf(blob));
  imageCache.set(key, image);
  return image;
}

async function versionImage(runId: string, requestIndex: number, regionName: string): Promise<RgbaImage> {
  const key = blobKey.version(runId, requestIndex, regionName);
  const cached = imageCache.get(key);
  if (cached) return cached;
  const blob = await getBlob(key);
  if (!blob) throw new Error(`RESKIN_VERSION_MISSING:${regionName}`);
  const image = decodePng(await bytesOf(blob));
  imageCache.set(key, image);
  return image;
}

/**
 * Returns one picked version fitted into the part's current target box (`prepared.widened` or template original), applying
 * the part's `fill` choice when expanded after generation (② ③). Heads and reshaped weapons are returned unchanged.
 */
async function versionInCurrentBox(record: ReskinRunRecord, prepared: PreparedReskin, requestIndex: number, regionName: string, scale: 1 | 2): Promise<RgbaImage> {
  const raw = scale === 1 ? await versionImage(record.runId, requestIndex, regionName) : await sharpVersion(record, prepared, requestIndex, regionName);
  if (prepared.heads.has(regionName) || record.requests[requestIndex]?.kind === 'weapon' || record.requests[requestIndex]?.freeParts?.[regionName]) return raw;
  const stored = scale === 1 ? raw : await versionImage(record.runId, requestIndex, regionName);
  const original = prepared.templateOriginals.get(regionName)!, from = versionPlacementOf(record, prepared, requestIndex, regionName, stored);
  const targetWidened = prepared.widened.get(regionName);
  const to = targetWidened?.placement ?? boxOfImage(original), targetShape = targetWidened?.image ?? original;
  const fill = record.partWiden?.[regionName]?.fill === true && record.requests[requestIndex]?.widenLimits?.[regionName] !== record.partWiden[regionName].limit;
  return placePartVersion({ image: raw, from, to, targetShape, scale, fill });
}

/**
 * What every redrawn part shows now, laid out like the template: its picked version, or the template
 * original. A new-shape weapon has another size, so it is shrunk to fit the old weapon's box (②'s
 * 当前结果 and the repaint style reference then show the weapon actually used).
 */
async function currentImages(record: ReskinRunRecord, prepared: PreparedReskin, scale: 1 | 2 = 1, poseCtx: PoseReferenceContext | null = null, softClampRegions?: ReadonlySet<string>): Promise<Map<string, RgbaImage>> {
  const images = new Map<string, RgbaImage>();
  // The new parts may come in twice the template's pixels: drawn onto a sheet they are then about as fine as it is.
  const versionAt = (pick: number, regionName: string) => (scale === 1 ? versionImage(record.runId, pick, regionName) : sharpVersion(record, prepared, pick, regionName));
  const headExtras = await headExtraRegionsForRecord(record);
  // Parts sheets laid out before heads had room around them keep the head's own box.
  const sheetGroup = activeCompletedGroup(record);
  const roomy = record.requests.find((request) => request.kind === 'sheet' && request.group === sheetGroup)?.heads === true;
  for (const [regionName, original] of prepared.originals) {
    const pick = record.picks[regionName] ?? ORIGINAL_VERSION, head = prepared.heads.get(regionName);
    if (head) {
      const original = prepared.templateOriginals.get(regionName)!, version = pick === ORIGINAL_VERSION ? original : await versionAt(pick, regionName), by = pick === ORIGINAL_VERSION ? 1 : scale;
      const box: PartPlacement = { width: head.width * by, height: head.height * by, offsetX: head.offsetX * by, offsetY: head.offsetY * by };
      const withRoom = pick !== ORIGINAL_VERSION && record.requests[pick].heads === true;
      images.set(regionName, withRoom === roomy ? version : roomy ? layInto(version, box) : readRect(version, -box.offsetX, -box.offsetY, original.width * by, original.height * by));
      continue;
    }
    const shaped = pick !== ORIGINAL_VERSION && record.requests[pick]?.kind === 'weapon';
    const pickedDualDomain = pick !== ORIGINAL_VERSION && Boolean(record.requests[pick]?.dualDomainKind);
    if (pickedDualDomain) {
      images.set(regionName, fitWeaponInto(await versionAt(pick, regionName), original.width * scale, original.height * scale));
      continue;
    }
    const pickedFree = pick !== ORIGINAL_VERSION ? record.requests[pick]?.freeParts?.[regionName] : undefined;
    if (shaped) { images.set(regionName, fitWeaponInto(await versionAt(pick, regionName), original.width * scale, original.height * scale)); continue; }
    if (pickedFree && !prepared.freeParts.has(regionName)) {
      const raw = await versionAt(pick, regionName);
      const guarded = applyPoseGuard(record, prepared, pick, regionName, raw, pickedFree, poseCtx, softClampRegions, headExtras);
      images.set(regionName, fitWeaponInto(guarded, original.width * scale, original.height * scale));
      continue;
    }
    if (pickedFree) {
      const raw = await versionAt(pick, regionName);
      images.set(regionName, applyPoseGuard(record, prepared, pick, regionName, raw, pickedFree, poseCtx, softClampRegions, headExtras));
      continue;
    }
    if (pick !== ORIGINAL_VERSION && !pickedFree && prepared.freeParts.has(regionName)) {
      const base = await versionAt(pick, regionName), freeBox = prepared.freeParts.get(regionName)!;
      const scaledBox: PartPlacement = { width: freeBox.width * scale, height: freeBox.height * scale, offsetX: freeBox.offsetX * scale, offsetY: freeBox.offsetY * scale };
      images.set(regionName, base.width === scaledBox.width && base.height === scaledBox.height ? base : layInto(fitWeaponInto(base, prepared.templateOriginals.get(regionName)!.width * scale, prepared.templateOriginals.get(regionName)!.height * scale), scaledBox));
      continue;
    }
    images.set(regionName, pick === ORIGINAL_VERSION ? laidOutOriginal(prepared, regionName) : await versionInCurrentBox(record, prepared, pick, regionName, scale));
  }
  return images;
}

/** Ensures every slot of a specific sheet plan has an image matching its slot box aspect (used for comparison sheets and style anchors). */
async function sheetSlotImages(record: ReskinRunRecord, prepared: PreparedReskin, plan: SheetPlan, scale: 1 | 2, request?: ReskinRequest, poseCtx: PoseReferenceContext | null = null, softClampRegions?: ReadonlySet<string>): Promise<Map<string, RgbaImage>> {
  const images = await currentImages(record, prepared, scale, poseCtx, softClampRegions);
  const slotFree = request?.freeParts;
  for (const slot of plan.slots) {
    const regionName = slot.regionName;
    if (prepared.heads.has(regionName)) continue;
    const expectedFree = slotFree?.[regionName];
    const current = images.get(regionName);
    if (!current) continue;
    const targetBox = expectedFree ? { width: expectedFree.width * scale, height: expectedFree.height * scale } : { width: prepared.templateOriginals.get(regionName)!.width * scale, height: prepared.templateOriginals.get(regionName)!.height * scale };
    if (current.width === targetBox.width && current.height === targetBox.height) continue;
    images.set(regionName, fitWeaponInto(current, targetBox.width, targetBox.height));
  }
  return images;
}

/** The new weapon as request `index` drew it, and where it goes at any size and turn (weaponFitter). */
async function weaponFitOf(record: ReskinRunRecord, prepared: PreparedReskin, skelBytes: Uint8Array, target: WeaponTarget, index: number): Promise<{ image: RgbaImage; fit: (size: number, turn: number) => { placement: WeaponPlacement; turn: WeaponTurn } }> {
  const original = prepared.templateOriginals.get(target.regionName)!, image = await versionImage(record.runId, index, target.regionName), { weapon } = record.requests[index];
  return { image, fit: weaponFitter({ original, image, placement: weapon!.placement, grip: weaponGrip(readSkel(skelBytes), target, original), bySpan: record.weaponBySpan === true, fitted: weapon!.fitted === true }) };
}

/** A weapon shown `scale` times as large as its stored picture: cut finer from the request's result again, so it does not blur; the stored one when that is not there any more. */
async function enlargedWeapon(record: ReskinRunRecord, index: number, image: RgbaImage, scale: number): Promise<RgbaImage> {
  const { plan } = record.requests[index], detail = Math.ceil(scale * 4) / 4;
  if (scale <= 1.05 || detail <= 1) return image;
  const key = `${record.runId}:weapon:${index}:${detail}`;
  let finer = imageCache.get(key);
  if (!finer) {
    try {
      // An upload has no result to cut again: the picture as the user gave it, as fine as it is (like extractWeapon), and never
      // larger than an atlas page takes.
      if (record.requests[index].uploaded) {
        const upload = await uploadDetail(record, index);
        const fine = upload ? Math.min(detail, upload.width / image.width, upload.height / image.height, ATLAS_MAX_SIDE / Math.max(image.width, image.height)) : 1;
        finer = fine > 1 ? resizeRgba(upload!, Math.round(image.width * fine), Math.round(image.height * fine)) : image;
      }
      else { const result = await getBlob(blobKey.result(record.runId, index)); finer = result ? extractWeapon(plan, await decodeResult(result), detail)?.image : undefined; }
    } catch { /* the stored picture serves */ }
    imageCache.set(key, finer ??= image);
  }
  return finer;
}

/** The result of one request cut into its parts, `scale` times as large as the template has them. */
function cutResult(request: ReskinRequest, result: RgbaImage, prepared: PreparedReskin, scale: 1 | 2 = 1, overrides?: Map<string, { image: RgbaImage; picture?: RgbaImage }>) {
  const reqFree = new Map(Object.entries(request.freeParts ?? {}));
  const scaledFree = new Map<string, PartPlacement>();
  const originals = new Map(slotRegionsOf(request).map((regionName) => {
    const freeBox = reqFree.get(regionName);
    if (freeBox) {
      scaledFree.set(regionName, { width: freeBox.width * scale, height: freeBox.height * scale, offsetX: freeBox.offsetX * scale, offsetY: freeBox.offsetY * scale });
      const padded = layInto(prepared.templateOriginals.get(regionName)!, freeBox);
      return [regionName, scale === 1 ? padded : enlargeOutline(padded, scale)];
    }
    const custom = overrides?.get(regionName);
    if (custom) return [regionName, scale === 1 ? custom.image : custom.picture ? resizeRgba(custom.picture, custom.image.width * scale, custom.image.height * scale) : enlargeOutline(custom.image, scale)];
    // Sheets laid out before heads had room around them are cut by the template's outlines, heads included.
    // A template-mode repaint inside a free-mode run uses the template original outline, not the padded box.
    const useTemplate = (!request.heads && prepared.heads.has(regionName)) || (!reqFree.has(regionName) && prepared.freeParts.has(regionName));
    const image = (useTemplate ? prepared.templateOriginals : prepared.originals).get(regionName)!;
    const picture = useTemplate ? undefined : prepared.widened.get(regionName)?.picture;
    return [regionName, scale === 1 ? image : picture ? resizeRgba(picture, image.width * scale, image.height * scale) : enlargeOutline(image, scale)];
  }));
  return cutRequest(request.plan, result, originals, request.heads ? prepared.heads : new Map(), prepared.pictures, scaledFree);
}

/** Outlines each slot of `request` was originally laid out with, for cutting older requests after `partWiden` changed `prepared`. */
async function requestCutOverrides(record: ReskinRunRecord, prepared: PreparedReskin, request: ReskinRequest): Promise<Map<string, { image: RgbaImage; picture?: RgbaImage }> | undefined> {
  if (!record.partWiden || !Object.keys(record.partWiden).length) return undefined;
  const overrides = new Map<string, { image: RgbaImage; picture?: RgbaImage }>();
  let template: StaticTemplate | null = null;
  for (const regionName of slotRegionsOf(request)) {
    if (prepared.heads.has(regionName)) continue;
    if (request.widenLimits && regionName in request.widenLimits) {
      const limit = request.widenLimits[regionName], original = prepared.templateOriginals.get(regionName)!;
      if (limit <= 0) overrides.set(regionName, { image: original });
      else {
        template ??= await templateOf(record);
        overrides.set(regionName, { image: cachedEvenWiden(template, regionName, original, limit)?.image ?? original });
      }
      continue;
    }
    if (regionName in record.partWiden) {
      if (record.widen?.enabled && regionName in record.widen.parts) {
        const blob = await getBlob(blobKey.widened(record.runId, regionName));
        const pictureBlob = await getBlob(blobKey.picture(record.runId, regionName));
        if (blob) { overrides.set(regionName, { image: decodePng(await bytesOf(blob)), picture: pictureBlob ? decodePng(await bytesOf(pictureBlob)) : undefined }); continue; }
      }
      overrides.set(regionName, { image: prepared.templateOriginals.get(regionName)! });
    }
  }
  return overrides.size ? overrides : undefined;
}

const freeNeuralMatteCache = new Map<string, Promise<Map<string, { detail: RgbaImage; suspect: boolean }> | null>>();

/**
 * Neural-mattes a studio-gray `free`-mode parts sheet using Bundled ONNX ISNet-1024 + linear-sRGB unmixing + `polishCutoutEdges`.
 * Cached per `(runId, requestIndex)` so `applyResult`, `sharpVersion` (`2x`), and `drawnHead` all share the exact burr-free full-res cutouts.
 */
function neuralMattedFreeSheetOf(
  record: ReskinRunRecord,
  index: number,
  request: ReskinRequest,
  prepared: PreparedReskin,
  decodedResult?: RgbaImage,
): Promise<Map<string, { detail: RgbaImage; suspect: boolean }> | null> {
  if (request.partMode !== 'free' || !isNeutralStudioBackground(request.plan.backgroundColor)) {
    return Promise.resolve(null);
  }
  const key = `${record.runId}:neural-free:${index}`;
  let cached = freeNeuralMatteCache.get(key);
  if (!cached) {
    cached = (async () => {
      const raw = decodedResult ?? await (async () => {
        const blob = await getBlob(blobKey.result(record.runId, index));
        return blob ? decodeResult(blob) : null;
      })();
      if (!raw) return null;
      const { plan: sizedPlan, result: sized } = matchResult(request.plan, raw);
      const matted = await matteSheetSlots(sized, sizedPlan.slots, sizedPlan.backgroundColor);
      if (!matted.size) return null;
      const out = new Map<string, { detail: RgbaImage; suspect: boolean }>();
      for (const slot of sizedPlan.slots) {
        const regionName = slot.regionName;
        const isFreeOrHead = Boolean(request.freeParts?.[regionName]) || (Boolean(request.heads) && prepared.heads.has(regionName));
        if (!isFreeOrHead) continue;
        const entry = matted.get(regionName);
        if (!entry) continue;
        const detail = cloneImage(entry.image);
        polishCutoutEdges(detail);
        let onRim = 0;
        for (let x = 0; x < detail.width; x += 1) {
          if (detail.rgba[x * 4 + 3] >= 128) onRim += 1;
          if (detail.rgba[((detail.height - 1) * detail.width + x) * 4 + 3] >= 128) onRim += 1;
        }
        for (let y = 1; y < detail.height - 1; y += 1) {
          if (detail.rgba[(y * detail.width) * 4 + 3] >= 128) onRim += 1;
          if (detail.rgba[(y * detail.width + detail.width - 1) * 4 + 3] >= 128) onRim += 1;
        }
        const freeBox = request.freeParts?.[regionName];
        const expectedImg = freeBox
          ? layInto(prepared.templateOriginals.get(regionName)!, freeBox)
          : prepared.originals.get(regionName)!;
        let expectedCount = 0;
        for (let a = 3; a < expectedImg.rgba.length; a += 4) if (expectedImg.rgba[a] > 128) expectedCount += 1;
        const scaledExpected = expectedCount * ((detail.width * detail.height) / Math.max(1, expectedImg.width * expectedImg.height));
        let drawnOpaque = 0;
        for (let a = 3; a < detail.rgba.length; a += 4) if (detail.rgba[a] > 128) drawnOpaque += 1;
        const tooSmall = scaledExpected > 0 ? drawnOpaque < scaledExpected * 0.08 : drawnOpaque === 0;
        const clipped = onRim > 0.025 * (slot.width + slot.height);
        out.set(regionName, { detail, suspect: tooSmall || clipped });
      }
      return out.size ? out : null;
    })().catch(() => null);
    freeNeuralMatteCache.set(key, cached);
  }
  return cached;
}

/** One version of a part in SHARP_SCALE times the pixels, cut from the request's result again; its stored version enlarged when that is not there any more. */
async function sharpVersion(record: ReskinRunRecord, prepared: PreparedReskin, index: number, regionName: string): Promise<RgbaImage> {
  const key = `${record.runId}:${index}`, request = record.requests[index], stored = await versionImage(record.runId, index, regionName);
  const enlarged = (image: RgbaImage) => resizeRgba(image, stored.width * SHARP_SCALE, stored.height * SHARP_SCALE);
  if (request.kind === 'weapon') return enlarged(await enlargedWeapon(record, index, stored, SHARP_SCALE));
  // A single-part upload stores its own detail blob; a whole-sheet upload stores a result blob and cuts at SHARP_SCALE below.
  if (request.uploaded) {
    const detail = await uploadDetail(record, index);
    if (detail) return resizeRgba(detail, stored.width * SHARP_SCALE, stored.height * SHARP_SCALE);
    if (!(await getBlob(blobKey.result(record.runId, index)))) return enlarged(stored);
  }
  let cuts = sharpCuts.get(key);
  if (!cuts) {
    cuts = (async () => {
      const result = await getBlob(blobKey.result(record.runId, index));
      if (!result) return new Map<string, RgbaImage>();
      const decoded = await decodeResult(result);
      const neuralMap = await neuralMattedFreeSheetOf(record, index, request, prepared, decoded);
      const overrides = await requestCutOverrides(record, prepared, request);
      const baseCuts = new Map(cutResult(request, decoded, prepared, SHARP_SCALE, overrides).parts.map((part) => [part.regionName, part.image]));
      if (neuralMap) {
        for (const [name, { detail }] of neuralMap) {
          const targetBox = request.freeParts?.[name]
            ?? (request.heads && prepared.heads.has(name) ? prepared.heads.get(name) : undefined)
            ?? prepared.templateOriginals.get(name);
          if (targetBox) {
            baseCuts.set(name, resizeRgba(detail, targetBox.width * SHARP_SCALE, targetBox.height * SHARP_SCALE));
          }
        }
      }
      if (request.heads && record.pose != null) {
        let tpl: StaticTemplate | null = null;
        for (const [name, cutImg] of baseCuts) {
          if (!prepared.heads.has(name)) continue;
          tpl ??= await templateOf(record);
          baseCuts.set(name, await orientHeadToPoseIfApplicable(record, tpl, prepared, index, name, cutImg));
        }
      }
      return baseCuts;
    })().catch(() => new Map<string, RgbaImage>());
    sharpCuts.set(key, cuts);
  }
  return (await cuts).get(regionName) ?? enlarged(stored);
}

/** The template's pages are small enough for a sharp output. */
function templateCanBeSharp(template: StaticTemplate): boolean {
  return canBeSharp(template.runtimeSets[0].pages.map((page) => { const file = template.files.find((entry) => entry.relativePath === page.relativePath); return { width: file?.width ?? Infinity, height: file?.height ?? Infinity }; }));
}

/** A head as large as the model drew it, cut from the request's result again; its stored version when that is not there any more. */
async function drawnHead(record: ReskinRunRecord, prepared: PreparedReskin, index: number, regionName: string): Promise<RgbaImage> {
  const key = `${record.runId}:head:${index}:${regionName}`, cached = imageCache.get(key);
  if (cached) return cached;
  let image: RgbaImage | undefined;
  // A single-part uploaded head is as large as the user gave it; a whole-sheet upload cuts from its stored result.
  if (record.requests[index].uploaded) image = (await uploadDetail(record, index)) ?? undefined;
  if (!image) try {
    const neuralMap = await neuralMattedFreeSheetOf(record, index, record.requests[index], prepared);
    const neuralHead = neuralMap?.get(regionName);
    if (neuralHead) image = neuralHead.detail;
    else {
      const result = await getBlob(blobKey.result(record.runId, index));
      if (result) image = drawnHeadOf(record.requests[index].plan, await decodeResult(result), regionName, prepared.originals, prepared.pictures);
    }
  } catch { /* the stored version serves */ }
  image ??= await versionImage(record.runId, index, regionName);
  image = await orientHeadToPoseIfApplicable(record, await templateOf(record), prepared, index, regionName, image);
  imageCache.set(key, image);
  return image;
}

/** The template head's size and chin, which a new head is fitted to (headFit.ts); null when its skeleton does not say. */
async function gaugeOf(prepared: PreparedReskin, template: StaticTemplate, regionName: string): Promise<HeadGauge | null> {
  return headGauge(template, readSkel((await spineFilesOf(template)).skeletonBytes), regionName, prepared.templateOriginals.get(regionName)!);
}

/** How a head version is made as big as the template's and put on its neck, before the sliders: measured on its picture, or for an upload kept from the head it replaced. */
async function baseHeadFit(record: ReskinRunRecord, prepared: PreparedReskin, gauge: HeadGauge | null, index: number, regionName: string): Promise<HeadFit | null> {
  const request = record.requests[index];
  if (request.uploaded) return request.headFit ?? null;
  return gauge && fitHead(
    await versionImage(record.runId, index, regionName),
    prepared.heads.get(regionName)!,
    gauge,
    record.pose != null ? { poseAligned: true } : undefined,
  );
}

/** Where a new head goes: as big as the template's and on its neck (headFit.ts), then as the three sliders say. */
async function placedHeadAtScale(
  record: ReskinRunRecord,
  prepared: PreparedReskin,
  template: StaticTemplate,
  index: number,
  regionName: string,
  detailScale: 1 | 2 = 1,
): Promise<ShapedPart> {
  const original = prepared.templateOriginals.get(regionName)!, placement = prepared.heads.get(regionName)!;
  const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
  const gauge = headGauge(template, doc, regionName, original);
  const turn = headTurnInImage(doc, regionName, original, record.headTurn ?? 0);
  const fit = adjustHead(
    await baseHeadFit(record, prepared, gauge, index, regionName),
    gauge?.chin ?? [original.width / 2, original.height],
    original.height,
    record.headSize ?? 100,
    record.headRise ?? 0,
    turn,
  );
  if (fit) {
    const placed = placeHead(await drawnHead(record, prepared, index, regionName), placement, fit, detailScale);
    return { regionName, original, widened: placed, image: placed.image };
  }
  const image = detailScale === 1
    ? await versionImage(record.runId, index, regionName)
    : resizeRgba(await drawnHead(record, prepared, index, regionName), placement.width * detailScale, placement.height * detailScale);
  return { regionName, original, widened: { image, placement }, image };
}

async function placedHead(record: ReskinRunRecord, prepared: PreparedReskin, template: StaticTemplate, index: number, regionName: string): Promise<ShapedPart> {
  return placedHeadAtScale(record, prepared, template, index, regionName, 1);
}

/**
 * Writes the output the picks describe: the template page with the picked versions, and — while a new-shape
 * weapon or a version of a widened part is picked — the rewritten skeleton, atlas and any extra page.
 * Refreshes the warnings, and saves the record with the output it describes.
 */
async function rebuildPage(record: ReskinRunRecord, prepared: PreparedReskin): Promise<void> {
  return heavyComputeMutex.run(() => rebuildPageInner(record, prepared));
}

async function extractDualDomainWaveParts(
  record: ReskinRunRecord,
  template: StaticTemplate,
  skelBytes: Uint8Array,
  waveGroup: number,
): Promise<{ appendageParts: ExtractedAppendagePart[]; paperDollParts: ExtractedPaperDollPart[] }> {
  const meta = record.dualDomain!;
  const waveSheetIndices = record.requests
    .map((req, idx) => ({ req, idx }))
    .filter(({ req }) => req.kind === 'sheet' && req.group === waveGroup && Boolean(req.dualDomainKind));
  const sig = `${record.runId}:${waveGroup}:${waveSheetIndices.map(({ req, idx }) => `${idx}:${req.dualDomainKind}:${req.status}`).join(',')}`;
  const cached = dualDomainExtractCache.get(sig);
  if (cached) return cached;

  const task = (async () => {
    const stage = { ...prepareCrossStructurePoseStage({ template, skelBytes, canvasSize: GUIDE_SIZE }), backgroundHex: meta.backgroundHex };
    const appReq = waveSheetIndices.find(({ req }) => req.dualDomainKind === 'appendages');
    let appendageParts: ExtractedAppendagePart[] = [];
    if (appReq && meta.appendagePlan) {
      const appBlob = await getBlob(blobKey.result(record.runId, appReq.idx));
      if (appBlob) {
        appendageParts = await extractAppendageSheetParts(
          meta.appendagePlan,
          await decodeResult(appBlob),
          (sheet, slots, bgHex) => matteSheetSlots(sheet, slots, bgHex),
        );
      }
    }

    const pdReqs = waveSheetIndices
      .filter(({ req }) => req.dualDomainKind === 'paperdoll')
      .sort((a, b) => (a.req.dualDomainSheetIndex ?? 0) - (b.req.dualDomainSheetIndex ?? 0));
    const pdResults: RgbaImage[] = [];
    for (const entry of pdReqs) {
      const blob = await getBlob(blobKey.result(record.runId, entry.idx));
      if (!blob) throw new Error(`PAPERDOLL_SHEET_RESULT_MISSING:${entry.idx}`);
      pdResults.push(await decodeResult(blob));
    }
    const paperDollParts = await extractPaperDollParts(
      meta.paperDollBundle,
      pdResults,
      stage.viewport,
      (sheet, slots, bgHex) => matteSheetSlots(sheet, slots, bgHex),
    );
    return { appendageParts, paperDollParts };
  })();

  dualDomainExtractCache.set(sig, task);
  task.catch(() => dualDomainExtractCache.delete(sig));
  return task;
}

async function rebuildDualDomainOutput(record: ReskinRunRecord, prepared: PreparedReskin): Promise<void> {
  const template = await templateOf(record);
  const files = await spineFilesOf(template);
  const meta = record.dualDomain!;
  const waveGroup = meta.waveGroup;
  const stage = {
    ...prepareCrossStructurePoseStage({ template, skelBytes: files.skeletonBytes, canvasSize: GUIDE_SIZE }),
    backgroundHex: meta.backgroundHex,
  };
  const { appendageParts, paperDollParts } = await extractDualDomainWaveParts(record, template, files.skeletonBytes, waveGroup);

  const compiled = compileCrossStructureSpine({
    template,
    skelBytes: files.skeletonBytes,
    atlasText: files.atlasText,
    pagesPma: [prepared.pagePma],
    rigProfile: stage.rigProfile,
    viewport: stage.viewport,
    inventory: meta.inventory,
    paperDollParts,
    appendageParts,
    supersededTemplateRegions: meta.paperDollBundle.supersededTemplateRegions,
  });

  // Sync exact compiled straight-alpha part textures into each wave request's version blobs so thumbnails & 2x `.spine` export match 1:1.
  const waveReqs = record.requests
    .map((request, index) => ({ request, index }))
    .filter(({ request }) => request.kind === 'sheet' && request.group === waveGroup && request.status === 'received' && Boolean(request.dualDomainKind));
  for (const { request, index } of waveReqs) {
    for (const regionName of producedRegionsOf(request)) {
      const exact = compiled.straightAlphaImages.get(regionName);
      if (!exact) continue;
      const vKey = blobKey.version(record.runId, index, regionName);
      const cur = imageCache.get(vKey);
      if (!cur || cur.width !== exact.width || cur.height !== exact.height) {
        await persistBlob(vKey, pngBlob(exact));
        imageCache.set(vKey, exact);
      }
    }
  }

  const effectiveStraightImages = new Map(compiled.straightAlphaImages);
  const extraReplacements = new Map<string, RgbaImage>();
  const userHiddenRegions = new Set<string>();
  const pickedStats: Array<{ suspect: boolean; aspectMismatch: boolean }> = [];
  const suspects: string[] = [];

  for (const [regionName, pick] of Object.entries(record.picks)) {
    if (pick === ORIGINAL_VERSION) {
      if (compiled.hiddenRegions.has(regionName)) continue;
      const orig = prepared.templateOriginals.get(regionName);
      if (orig) {
        effectiveStraightImages.set(regionName, orig);
        extraReplacements.set(regionName, premultiply(orig));
      } else {
        userHiddenRegions.add(regionName);
      }
      continue;
    }
    const req = record.requests[pick];
    if (!req) continue;
    const suspect = req.suspects.includes(regionName);
    pickedStats.push({ suspect, aspectMismatch: req.aspectMismatch });
    if (suspect) suspects.push(regionName);

    if (req.dualDomainKind && req.group === waveGroup) continue;
    if (req.hidden === true) {
      userHiddenRegions.add(regionName);
      const base = effectiveStraightImages.get(regionName) ?? prepared.templateOriginals.get(regionName);
      if (base) {
        const blank = createImage(base.width, base.height);
        effectiveStraightImages.set(regionName, blank);
        extraReplacements.set(regionName, blank);
      }
      continue;
    }
    const overrideImg = await versionImage(record.runId, pick, regionName);
    const base = compiled.straightAlphaImages.get(regionName) ?? prepared.templateOriginals.get(regionName);
    const fitted = base && (overrideImg.width !== base.width || overrideImg.height !== base.height)
      ? fitWeaponInto(overrideImg, base.width, base.height)
      : overrideImg;
    effectiveStraightImages.set(regionName, fitted);
    extraReplacements.set(regionName, premultiply(fitted));
  }

  let finalDoc = compiled.doc;
  const slotsToHide = new Set<number>();
  if (record.hiddenWeaponSlots?.length) {
    const baseDoc = readSkel(files.skeletonBytes);
    const expanded = expandHiddenWeaponSlots(template, baseDoc, record.hiddenWeaponSlots);
    const wantedSlotNames = new Set(expanded.map((idx) => baseDoc.slots[idx]?.name).filter(Boolean));
    for (let sIdx = 0; sIdx < finalDoc.slots.length; sIdx += 1) {
      if (wantedSlotNames.has(finalDoc.slots[sIdx]?.name)) slotsToHide.add(sIdx);
    }
  }
  if (userHiddenRegions.size > 0) {
    for (let sIdx = 0; sIdx < finalDoc.slots.length; sIdx += 1) {
      const group = finalDoc.skins[0]?.slots.find((g) => g.slot === sIdx);
      if (!group || !group.entries.length) continue;
      const allHidden = group.entries.every((entry) => {
        const r = attachmentPath(finalDoc, entry.key, entry.attachment);
        return r !== null && userHiddenRegions.has(r);
      });
      if (allHidden) slotsToHide.add(sIdx);
    }
  }
  const finalSkelBytes = slotsToHide.size > 0 ? writeSkel(hideSkeletonSlots(finalDoc, [...slotsToHide])) : compiled.skeletonBytes;

  let finalAtlasText = compiled.atlasText;
  let finalPagesPma = compiled.pagesPma;
  if (extraReplacements.size > 0) {
    const repacked = repackAtlas({
      doc: parseAtlasText(compiled.atlasText),
      pagesPma: compiled.pagesPma.map((p) => p.image),
      replace: [...extraReplacements.entries()].map(([name, image]) => ({ name, image })),
    });
    finalAtlasText = writeAtlasText(repacked.doc);
    finalPagesPma = repacked.doc.pages.map((p, idx) => ({ name: p.name, image: repacked.pagesPma[idx] }));
  }

  record.warnings = summarizeWarnings(sheetPlansOf(record), pickedStats);
  record.suspectRegions = suspects.sort();
  record.outputRules = OUTPUT_RULES;

  if (record.outputScale === SHARP_SCALE) {
    const sharpEligible = canBeSharp(finalPagesPma.map((p) => ({ width: p.image.width, height: p.image.height })));
    if (sharpEligible) {
      try {
        const pictures = new Map<string, RgbaImage>();
        for (const [regionName, img] of effectiveStraightImages) {
          pictures.set(regionName, resizeRgba(img, img.width * SHARP_SCALE, img.height * SHARP_SCALE));
        }
        const sharpBaseForTemplate = getSharpTemplateBase(`${template.templateId}:${template.version}`, files.atlasText, prepared.pagePma);
        const sharp = sharpenOutput({
          atlasText: finalAtlasText,
          pages: finalPagesPma.map((p) => p.image),
          base: sharpBaseForTemplate,
          pictures,
        });
        const sharpPages: Blob[] = [];
        for (const { image } of sharp.pagesPma) {
          sharpPages.push(new Blob([await encodeLargeRgbaPng(image) as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
        }
        await saveOutput(record, { pages: sharpPages, skeleton: finalSkelBytes, atlasText: sharp.atlasText });
        return;
      } catch (error) {
        if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
        console.warn('reskin: dual-domain sharp output kept at native 2K scale', error);
      }
    }
    record.outputScale = 1;
  }

  await saveOutput(record, {
    pages: finalPagesPma.map((entry) => pngBlob(entry.image)),
    skeleton: finalSkelBytes,
    atlasText: finalAtlasText,
  });
}

async function rebuildPageInner(record: ReskinRunRecord, prepared: PreparedReskin): Promise<void> {
  if (isDualDomainWaveActive(record)) return rebuildDualDomainOutput(record, prepared);
  const chosen = new Map<string, RgbaImage>();
  const picked: Array<{ suspect: boolean; aspectMismatch: boolean; touchesEdge?: boolean }> = [];
  const suspects: string[] = [];
  const widened: ShapedPart[] = [];
  let shaped: { index: number; regionName: string } | null = null, template: StaticTemplate | null = null;
  let files: Awaited<ReturnType<typeof spineFilesOf>> | null = null;
  let output: ReturnType<typeof buildShapedOutput> | null = null, sharpWeapon: { regionName: string; picture: () => Promise<RgbaImage> } | null = null;

  // Resolve Route A (template multi-bone cloth chains) vs Route B (procedural 3-bone ribbon rig) up front so
  // both soft cloth-chain clamping and skeleton attachment agree on the exact active strategy.
  let chains: ClothChainInfo[] = [];
  let resolvedBackAcc: BackAccessoryAttachment | null = null;
  let activeStrategy: ActiveRibbonStrategy = 'off';
  if (record.pose != null) {
    template ??= await templateOf(record);
    files ??= await spineFilesOf(template);
    const doc = readSkel(files.skeletonBytes);
    chains = await clothChainsOf(template, doc, true);
    const mode = configuredRibbonMode(record);
    const hasCachedRig = hasUpgradedRibbonMeta(record);
    const needsRigCheck = mode === 'ribbon-rig'
      || (mode === 'auto' && (record.partMode ?? 'template') !== 'free' && (!hasSideClothChains(chains) || !hasRouteARoutedRequests(record) || record.backAccessory === undefined));
    if (needsRigCheck) {
      resolvedBackAcc = await resolveBackAccessory(record, template, prepared);
    }
    activeStrategy = resolveRibbonMode({
      record,
      chains,
      hasRibbonRig: Boolean(resolvedBackAcc && (resolvedBackAcc.strands?.length ?? 1) > 0) || hasCachedRig,
    });
    if (activeStrategy === 'ribbon-rig' && !resolvedBackAcc) {
      resolvedBackAcc = await resolveBackAccessory(record, template, prepared);
      if (!resolvedBackAcc) activeStrategy = 'off';
    }
  }
  const attachedBackAcc = activeStrategy === 'ribbon-rig' ? resolvedBackAcc : null;
  const softClampRegions = activeStrategy === 'cloth-chain' && chains.length > 0 ? clothChainRegions(chains) : undefined;

  const headExtras = await headExtraRegionsForRecord(record, template);
  const needsPoseGuard = Object.entries(record.picks).some(([regionName, index]) => shouldApplyPoseGuard(record, prepared, index, regionName));
  const poseCtx = needsPoseGuard ? await poseReferenceContextOf(record, template ??= await templateOf(record), prepared) : null;
  for (const [regionName, index] of Object.entries(record.picks)) {
    if (index === ORIGINAL_VERSION) continue;
    const request = record.requests[index];
    if (request.kind === 'weapon') {
      shaped = { index, regionName };
      const suspect = request.suspects.includes(regionName);
      picked.push({ suspect, aspectMismatch: false, touchesEdge: Boolean(request.weapon?.touchesEdge) });
      if (suspect) suspects.push(regionName);
      continue;
    }
    const freeBox = request.freeParts?.[regionName];
    const wider = prepared.widened.get(regionName), original = prepared.templateOriginals.get(regionName)!;
    // A free-shape part, a widened part or a head with its own outline does not fit its place on the template's page; the template's own version (原版) still does.
    if (request.heads && prepared.heads.has(regionName)) widened.push(await placedHead(record, prepared, template ??= await templateOf(record), index, regionName));
    else if (freeBox) {
      const raw = await versionImage(record.runId, index, regionName);
      const image = applyPoseGuard(record, prepared, index, regionName, raw, freeBox, poseCtx, softClampRegions, headExtras);
      widened.push({ regionName, original, widened: { image, placement: freeBox }, image });
    } else {
      const image = await versionInCurrentBox(record, prepared, index, regionName, 1);
      if (wider) widened.push({ regionName, original, widened: wider, image });
      else chosen.set(regionName, image);
    }
    const suspect = request.suspects.includes(regionName);
    picked.push({ suspect, aspectMismatch: request.aspectMismatch });
    if (suspect) suspects.push(regionName);
  }
  const page = composePage(prepared.pagePma, new Map(prepared.parts.map((part) => [part.regionName, part.region])), chosen);
  record.warnings = summarizeWarnings(sheetPlansOf(record), picked);
  record.suspectRegions = suspects.sort(); record.outputRules = OUTPUT_RULES;
  const placed = shaped ? record.requests[shaped.index].weapon : null;
  const wantsHiddenWeapons = Boolean(record.hiddenWeaponSlots?.length);
  if (placed || widened.length || wantsHiddenWeapons || attachedBackAcc) template ??= await templateOf(record);
  const target = template && placed ? await weaponTargetOf(template) : null;
  const region = shaped ? prepared.parts.find((part) => part.regionName === shaped.regionName)?.region : undefined;
  if (template && ((target && region) || widened.length || wantsHiddenWeapons || attachedBackAcc)) files ??= await spineFilesOf(template);
  const expandedHidden = template && files && wantsHiddenWeapons
    ? expandHiddenWeaponSlots(template, readSkel(files.skeletonBytes), record.hiddenWeaponSlots!)
    : [];
  if (template && files && ((target && region) || widened.length || expandedHidden.length || attachedBackAcc)) {
    const build = (weapon: ShapedWeapon | null) => buildShapedOutput({
      skelBytes: files!.skeletonBytes, atlasText: files!.atlasText, pagesPma: [page], weapon, widened, idle: record.widen?.idle ?? null,
      ...(expandedHidden.length ? { hiddenWeaponSlots: expandedHidden } : {}),
      ...(attachedBackAcc ? { backAccessory: attachedBackAcc } : {}),
    });
    if (shaped && placed && target && region) {
      try {
        const { image, fit } = await weaponFitOf(record, prepared, files.skeletonBytes, target, shaped.index), at = fit(record.weaponLength ?? 100, record.weaponTurn ?? 0);
        const { index, regionName } = shaped, size = at.placement.width / image.width, weapon = await enlargedWeapon(record, index, image, size);
        output = build({ target, original: { width: region.originalWidth, height: region.originalHeight }, image: weapon, ...at });
        sharpWeapon = { regionName, picture: async () => resizeRgba(await enlargedWeapon(record, index, image, size * SHARP_SCALE), weapon.width * SHARP_SCALE, weapon.height * SHARP_SCALE) };
      } catch (error) {
        if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
        // The new-shape weapon cannot be built into the skeleton: it stops being a version, and the weapon
        // falls back to its latest other version (the sheet's in the first generation).
        const request = record.requests[shaped.index];
        request.status = 'failed'; request.errorCode = errorCode(error); request.weapon = null;
        record.picks = { ...record.picks, [shaped.regionName]: versionsOf(record.requests, shaped.regionName).at(-1) ?? ORIGINAL_VERSION };
        return rebuildPageInner(record, prepared);
      }
    } else output = build(null);
  }
  if (record.outputScale === SHARP_SCALE) {
    try { return await saveOutput(record, await sharpOutputOf(record, prepared, template ?? await templateOf(record), { page, output, chosen: [...chosen.keys()], widened, weapon: sharpWeapon, poseCtx, softClampRegions, backAccessory: attachedBackAcc })); }
    catch (error) {
      if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
      console.warn('reskin: output kept at the size of the template', error);
      record.outputScale = 1;
      if (!record.warnings.includes('sharp-output-fallback')) record.warnings = [...record.warnings, 'sharp-output-fallback'];
    }
  }
  await saveOutput(record, output ? { pages: output.pagesPma.map((entry) => pngBlob(entry.image)), skeleton: output.skeleton, atlasText: output.atlasText } : { pages: [pngBlob(page)], skeleton: null, atlasText: null });
}

type SavedOutput = { pages: Blob[]; /** Null: the template's own go with it. */ skeleton: Uint8Array | null; atlasText: string | null };
async function saveOutput(record: ReskinRunRecord, { pages, skeleton, atlasText }: SavedOutput): Promise<void> {
  const runId = record.runId;
  const pagePrefix = `${runId}:page:`;
  const existingExtraKeys = (await listBlobKeys(runId)).filter((k) => k.startsWith(pagePrefix));
  const keepCount = pages.length;
  const staleDeletes: Array<[string, null]> = [];
  const clearedIndices = new Set<number>();
  for (const index of extraPages) {
    if (index >= keepCount) {
      staleDeletes.push([blobKey.pageAt(runId, index), null]);
      clearedIndices.add(index);
    }
  }
  for (const key of existingExtraKeys) {
    const idx = Number(key.slice(pagePrefix.length));
    if (Number.isInteger(idx) && idx >= keepCount && !clearedIndices.has(idx)) {
      staleDeletes.push([key, null]);
    }
  }
  const extraWrites: Array<[string, Blob]> = pages.slice(1).map((blob, offset) => [blobKey.pageAt(runId, offset + 1), blob]);
  await persistRunWith(record, [
    [blobKey.page(runId), pages[0]],
    ...extraWrites,
    ...staleDeletes,
    [blobKey.skeleton(runId), skeleton && new Blob([skeleton as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' })],
    [blobKey.atlas(runId), atlasText === null ? null : new Blob([atlasText], { type: 'text/plain' })],
  ]);
  outputRevision.set(runId, (outputRevision.get(runId) ?? 0) + 1);
  poseAuditCache.delete(runId);
}

/** The same output in SHARP_SCALE times the pixels: `page` or `output` is the one at the template's size, whose skeleton serves as it is. */
async function sharpOutputOf(record: ReskinRunRecord, prepared: PreparedReskin, template: StaticTemplate, at: { page: RgbaImage; output: ReturnType<typeof buildShapedOutput> | null; chosen: string[]; widened: ShapedPart[]; weapon: { regionName: string; picture: () => Promise<RgbaImage> } | null; poseCtx: PoseReferenceContext | null; softClampRegions?: ReadonlySet<string>; backAccessory: BackAccessoryAttachment | null }): Promise<SavedOutput> {
  const { output } = at, files = await spineFilesOf(template), key = `${template.templateId}:${template.version}`, pictures = new Map<string, RgbaImage>();
  const headExtras = await headExtraRegionsForRecord(record, template);
  for (const regionName of at.chosen) pictures.set(regionName, await versionInCurrentBox(record, prepared, record.picks[regionName], regionName, SHARP_SCALE));
  for (const { regionName, widened: { placement } } of at.widened) {
    const box = output!.boxes.get(regionName)!, index = record.picks[regionName], picture = createImage(box.width * SHARP_SCALE, box.height * SHARP_SCALE);
    // A head with its own outline was moved and enlarged to fit the neck: it is taken as large as it was drawn.
    const isHeadPart = record.requests[index].heads === true && prepared.heads.has(regionName);
    let drawn = isHeadPart ? (await placedHeadAtScale(record, prepared, template, index, regionName, SHARP_SCALE)).image : await versionInCurrentBox(record, prepared, index, regionName, SHARP_SCALE);
    if (!isHeadPart) drawn = applyPoseGuard(record, prepared, index, regionName, drawn, placement, at.poseCtx, at.softClampRegions, headExtras);
    writeRect(picture, drawn, (placement.offsetX - box.offsetX) * SHARP_SCALE, (placement.offsetY - box.offsetY) * SHARP_SCALE);
    pictures.set(regionName, picture);
  }
  if (at.weapon) pictures.set(at.weapon.regionName, await at.weapon.picture());
  if (at.backAccessory) {
    for (const region of backAccessoryRegions(at.backAccessory)) {
      pictures.set(region.name, resizeRgba(region.image, region.image.width * SHARP_SCALE, region.image.height * SHARP_SCALE));
    }
  }
  const sharpBaseForTemplate = getSharpTemplateBase(key, files.atlasText, prepared.pagePma);
  const sharp = sharpenOutput({ atlasText: output?.atlasText ?? files.atlasText, pages: output ? output.pagesPma.map((entry) => entry.image) : [at.page], base: sharpBaseForTemplate, pictures });
  const pages: Blob[] = [];
  for (const { image } of sharp.pagesPma) pages.push(new Blob([await encodeLargeRgbaPng(image) as Uint8Array<ArrayBuffer>], { type: 'image/png' }));
  return { pages, skeleton: output?.skeleton ?? files.skeletonBytes, atlasText: sharp.atlasText };
}

/** A design sheet or pose image is shown and sent as it is: it only has to be a readable picture. */
async function applyPictureResult(record: ReskinRunRecord, index: number): Promise<void> {
  const request = record.requests[index];
  try { await decodeResult((await getBlob(blobKey.result(record.runId, index)))!); request.status = 'received'; request.errorCode = null; }
  catch (error) { if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error; request.status = 'failed'; request.errorCode = errorCode(error); }
}

/** A standalone exploded free-parts sheet: keeps raw result and writes a background-keyed or neural-matted transparent PNG. */
async function applyExplodedResult(record: ReskinRunRecord, index: number): Promise<void> {
  const request = record.requests[index];
  try {
    const raw = await decodeResult((await getBlob(blobKey.result(record.runId, index)))!);
    const transparent = isNeutralStudioBackground(request.plan.backgroundColor)
      ? (await matteRgbaImage(raw, { expectedBackgroundHex: request.plan.backgroundColor, minSpeckShare: 0 })).image
      : extractExplodedSheet(raw, request.plan.backgroundColor);
    await persistBlob(blobKey.exploded(record.runId, index), pngBlob(transparent));
    request.status = 'received'; request.errorCode = null;
  } catch (error) {
    if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
    request.status = 'failed'; request.errorCode = errorCode(error);
  }
}

/** Cuts one received result into part versions and stores them; a weapon result becomes one new-shape weapon (or nothing). */
async function applyResult(record: ReskinRunRecord, index: number, prepared: PreparedReskin): Promise<void> {
  const request = record.requests[index];
  if (request.kind === 'design' || request.kind === 'pose') return applyPictureResult(record, index);
  if (request.kind === 'exploded') return applyExplodedResult(record, index);
  if (request.dualDomainKind === 'appendages' && record.dualDomain?.appendagePlan) {
    let result: RgbaImage;
    try { result = await decodeResult((await getBlob(blobKey.result(record.runId, index)))!); }
    catch { throw new Error('RESKIN_RESULT_UNREADABLE'); }
    const template = await templateOf(record);
    const files = await spineFilesOf(template);
    const stage = prepareCrossStructurePoseStage({ template, skelBytes: files.skeletonBytes, canvasSize: GUIDE_SIZE });
    const primaryWeaponRegion = stage.rigProfile.anchors.weaponGroups?.[0]?.regions[0] ?? reshapedWeaponOf(template) ?? null;
    const extracted = await extractAppendageSheetParts(
      record.dualDomain.appendagePlan,
      result,
      (sheet, slots, bgHex) => matteSheetSlots(sheet, slots, bgHex),
    );
    const written = new Set<string>();
    for (const part of extracted) {
      const targetRegion = part.kind === 'weapon' ? primaryWeaponRegion : part.id;
      if (!targetRegion) continue;
      const key = blobKey.version(record.runId, index, targetRegion);
      await persistBlob(key, pngBlob(part.croppedImage));
      imageCache.set(key, part.croppedImage);
      written.add(targetRegion);
    }
    const suspects: string[] = [];
    for (const regionName of producedRegionsOf(request)) {
      if (written.has(regionName)) continue;
      const blank = createImage(32, 32);
      const key = blobKey.version(record.runId, index, regionName);
      await persistBlob(key, pngBlob(blank));
      imageCache.set(key, blank);
      suspects.push(regionName);
    }
    request.suspects = suspects;
    request.aspectMismatch = false;
    request.status = 'received'; request.errorCode = null;
    return;
  }
  if (request.dualDomainKind === 'paperdoll' && record.dualDomain) {
    let result: RgbaImage;
    try { result = await decodeResult((await getBlob(blobKey.result(record.runId, index)))!); }
    catch { throw new Error('RESKIN_RESULT_UNREADABLE'); }
    const template = await templateOf(record);
    const files = await spineFilesOf(template);
    const stage = {
      ...prepareCrossStructurePoseStage({ template, skelBytes: files.skeletonBytes, canvasSize: GUIDE_SIZE }),
      backgroundHex: record.dualDomain.backgroundHex,
    };
    const shIdx = request.dualDomainSheetIndex ?? 0;
    const sh = record.dualDomain.paperDollBundle.sheets[shIdx];
    const extracted = sh
      ? await extractPaperDollParts(
        { sheets: [sh], allParts: sh.parts, supersededTemplateRegions: record.dualDomain.paperDollBundle.supersededTemplateRegions },
        [result],
        stage.viewport,
        (sheet, slots, bgHex) => matteSheetSlots(sheet, slots, bgHex),
      )
      : [];
    const written = new Set<string>();
    const suspects: string[] = [];
    for (const part of extracted) {
      const targetRegion = part.spec.id === 'skirt' && !part.spec.targetRegions.length
        ? 'ext_one_piece_skirt'
        : part.spec.targetRegions[0] ?? null;
      if (!targetRegion) continue;
      const bounds = opaqueBoundsOf(part.poseAlignedImage, 12);
      let stored = part.poseAlignedImage;
      if (bounds) {
        const pad = 2;
        const minX = Math.max(0, bounds.x - pad), minY = Math.max(0, bounds.y - pad);
        const maxX = Math.min(stored.width - 1, bounds.x + bounds.width - 1 + pad);
        const maxY = Math.min(stored.height - 1, bounds.y + bounds.height - 1 + pad);
        stored = readRect(stored, minX, minY, maxX - minX + 1, maxY - minY + 1);
      }
      const key = blobKey.version(record.runId, index, targetRegion);
      await persistBlob(key, pngBlob(stored));
      imageCache.set(key, stored);
      written.add(targetRegion);
      if (part.opaquePixels < 16) suspects.push(targetRegion);
    }
    for (const regionName of producedRegionsOf(request)) {
      if (written.has(regionName)) continue;
      const blank = createImage(32, 32);
      const key = blobKey.version(record.runId, index, regionName);
      await persistBlob(key, pngBlob(blank));
      imageCache.set(key, blank);
      suspects.push(regionName);
    }
    request.suspects = suspects;
    request.aspectMismatch = false;
    request.status = 'received'; request.errorCode = null;
    return;
  }
  if (request.kind === 'weapon') {
    // A weapon result that cannot be read or cut out fails only the weapon request: the run goes on with the sheet version.
    const regionName = request.plan.slots[0].regionName;
    let extracted: ReturnType<typeof extractWeapon>;
    try {
      extracted = extractWeapon(request.plan, await decodeResult((await getBlob(blobKey.result(record.runId, index)))!));
      if (extracted) {
        const key = blobKey.version(record.runId, index, regionName);
        await persistBlob(key, pngBlob(extracted.image));
        imageCache.set(key, extracted.image);
      }
    } catch (error) {
      if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
      request.weapon = null; request.suspects = []; request.aspectMismatch = false;
      request.status = 'failed'; request.errorCode = errorCode(error);
      return;
    }
    request.weapon = extracted ? { placement: extracted.placement, touchesEdge: extracted.touchesEdge } : null;
    // Cut off by the canvas edge: flagged like a part that may be drawn wrong, so 「可能画错的」 selects it.
    request.suspects = extracted?.touchesEdge ? [regionName] : []; request.aspectMismatch = false;
    request.status = 'received'; request.errorCode = null;
    return;
  }
  let result: RgbaImage;
  try { result = await decodeResult((await getBlob(blobKey.result(record.runId, index)))!); }
  catch { throw new Error('RESKIN_RESULT_UNREADABLE'); }
  const cut = cutResult(request, result, prepared);
  const neuralMap = await neuralMattedFreeSheetOf(record, index, request, prepared, result);
  let headOrientTemplate: StaticTemplate | null = null;
  for (const part of cut.parts) {
    const neuralEntry = neuralMap?.get(part.regionName);
    let finalImg = neuralEntry
      ? resizeRgba(neuralEntry.detail, part.image.width, part.image.height)
      : part.image;
    if (request.heads && prepared.heads.has(part.regionName) && record.pose != null) {
      headOrientTemplate ??= await templateOf(record);
      finalImg = await orientHeadToPoseIfApplicable(record, headOrientTemplate, prepared, index, part.regionName, finalImg);
    }
    if (neuralEntry) part.suspect = neuralEntry.suspect;
    const key = blobKey.version(record.runId, index, part.regionName);
    await persistBlob(key, pngBlob(finalImg));
    imageCache.set(key, finalImg);
  }
  request.suspects = cut.parts.filter((part) => part.suspect).map((part) => part.regionName);
  request.aspectMismatch = cut.aspectMismatch;
  request.status = 'received'; request.errorCode = null;
}

/** The template's calibrated idle reference frame (`idleReferenceTimeOf`, defaulting to 0s) on a square picture. */
function guideSpec(template: StaticTemplate) {
  const animName = idleAnimationOf(template);
  const animDurMicros = template.runtimeSets[0]?.animations.find((a) => a.name === animName)?.durationMicros ?? 0;
  const wantedMicros = Math.max(0, Math.round(idleReferenceTimeOf(template) * 1e6));
  const clampedMicros = animDurMicros > 0 ? Math.min(wantedMicros, animDurMicros) : 0;
  return {
    schemaVersion: 'frame-capture-spec-1', templateId: template.templateId, animationName: animName, time: { kind: 'microseconds', value: clampedMicros },
    loop: false, skinName: null, canvas: { width: GUIDE_SIZE, height: GUIDE_SIZE, padding: 48 }, includeSlotIdMap: false, framing: 'full-skeleton',
  } as const;
}

let sharedOffscreenRenderer: PIXI.Renderer | null = null;
function getSharedOffscreenRenderer(width: number, height: number): PIXI.Renderer {
  if (sharedOffscreenRenderer) {
    const lost = typeof sharedOffscreenRenderer.gl?.isContextLost === 'function' && sharedOffscreenRenderer.gl.isContextLost();
    if (lost) {
      try { sharedOffscreenRenderer.destroy(); } catch { /* ignore */ }
      sharedOffscreenRenderer = null;
    }
  }
  if (!sharedOffscreenRenderer) {
    sharedOffscreenRenderer = new PIXI.Renderer({ width, height, backgroundAlpha: 0, preserveDrawingBuffer: true, antialias: true });
  } else if (sharedOffscreenRenderer.width !== width || sharedOffscreenRenderer.height !== height) {
    sharedOffscreenRenderer.resize(width, height);
  }
  return sharedOffscreenRenderer;
}

/** The template in its idle pose, so the model can see how the pieces assemble; `hiddenSlotIndices` leaves those slots out (the weapon, for weapon requests). */
async function captureGuide(template: StaticTemplate, hiddenSlotIndices: number[] = []): Promise<Blob> {
  return webglComputeMutex.run(async () => {
    const runtime = template.runtimeSets[0];
    const loaded = await loadTemplateRuntime(template, runtime.runtimeSetId);
    const renderer = getSharedOffscreenRenderer(GUIDE_SIZE, GUIDE_SIZE);
    try {
      const spec = guideSpec(template);
      // The snapshot variant refuses hidden slots; the plain capture keeps the same framing.
      const color = hiddenSlotIndices.length ? (await captureSpineFrame(loaded, renderer, { ...spec, hiddenSlotIndices: [...hiddenSlotIndices] })).color : (await captureSpineFrameWithSnapshot(loaded, renderer, { ...spec, hiddenSlotIndices: [] })).capture.color;
      return new Blob([color.bytes as Uint8Array<ArrayBuffer>], { type: 'image/png' });
    } finally { loaded.dispose(); }
  });
}

/**
 * The same first idle frame with what widening needs: which slot is in front at every pixel, and where every
 * bone is. Picture frame and pose are those of the guide, which the pose image was drawn after.
 */
export async function capturePoseFrame(template: StaticTemplate, hiddenSlotIndices: number[]): Promise<PoseFrame> {
  return webglComputeMutex.run(async () => {
    const runtime = template.runtimeSets[0];
    const loaded = await loadTemplateRuntime(template, runtime.runtimeSetId);
    const renderer = getSharedOffscreenRenderer(GUIDE_SIZE, GUIDE_SIZE);
    try {
      const frame = await captureSpineFrame(loaded, renderer, { ...guideSpec(template), hiddenSlotIndices: [...hiddenSlotIndices], includeSlotIdMap: true });
      const ids = decodePng(frame.slotId!.bytes), slotAt = new Uint16Array(GUIDE_SIZE * GUIDE_SIZE);
      for (let at = 0; at < slotAt.length; at += 1) if (ids.rgba[at * 4 + 3]) slotAt[at] = ids.rgba[at * 4] + ids.rgba[at * 4 + 1] * 256;
      const { x, y, width, height, scale } = frame.localBounds;
      return {
        guide: decodePng(frame.color.bytes), slotAt, animation: frame.spec.animationName, bones: frame.bones,
        active: frame.drawOrder.flatMap((entry) => (entry.visible && entry.attachmentName ? [{ slot: entry.slotIndex, attachment: entry.attachmentName }] : [])),
        worldToImage: [scale, 0, 0, scale, GUIDE_SIZE / 2 - (x + width / 2) * scale, GUIDE_SIZE / 2 - (y + height / 2) * scale],
      };
    } finally { loaded.dispose(); }
  });
}

/**
 * What the approved pose image changes about the parts: which ones it makes wider (by at most `share` of their size), and
 * how the heads look, with the pictures stored for the run. Anything that goes wrong only means nothing changes: the run
 * goes on with the template's.
 */
async function widenAfterPose(record: ReskinRunRecord, template: StaticTemplate, reference: Blob, share = GROWTH_LIMIT): Promise<ReskinWiden> {
  return heavyComputeMutex.run(() => widenAfterPoseInner(record, template, reference, share));
}

async function widenAfterPoseInner(record: ReskinRunRecord, template: StaticTemplate, reference: Blob, share = GROWTH_LIMIT): Promise<ReskinWiden> {
  const limit = clampGrowth(share);
  let idle: PoseBones | null = null;
  try {
    const files = await spineFilesOf(template), doc = readSkel(files.skeletonBytes);
    const frame = await cachedPoseFrame(template, doc);
    idle = { animation: frame.animation, bones: frame.bones, active: frame.active };
    const pose = await decodeResult((await poseBlob(record, record.pose!))!);
    const plain = await prepareRun(template, reference, null);
    const found = findGrowth(
      { template, doc, frame, pose, originals: plain.templateOriginals },
      limit,
      (record.partMode ?? 'template') === 'free' ? { absorbHeadOrnaments: true } : undefined,
    );
    if (!found.parts.size && !found.heads.size) return { enabled: false, reason: found.reason, parts: {}, idle, limit };
    const heads = [...found.heads].map(([regionName, picture]) => { const placement = placementOf(plain, regionName)!, image = resizeRgba(picture, placement.width, placement.height); return { regionName, original: plain.templateOriginals.get(regionName)!, widened: { image, placement }, image }; });
    // Built once as it will be at the end, so what cannot be built is known before anything is sent.
    buildShapedOutput({
      skelBytes: files.skeletonBytes, atlasText: files.atlasText, pagesPma: [plain.pagePma], idle,
      widened: [...heads, ...[...found.parts].map(([regionName, widened]) => ({ regionName, original: plain.templateOriginals.get(regionName)!, widened, image: widened.image }))],
    });
    for (const [regionName, { image, picture }] of found.parts) {
      await persistBlob(blobKey.widened(record.runId, regionName), pngBlob(image));
      if (picture) await persistBlob(blobKey.picture(record.runId, regionName), pngBlob(picture));
    }
    for (const [regionName, picture] of found.heads) await persistBlob(blobKey.picture(record.runId, regionName), pngBlob(picture));
    return { enabled: found.reason === 'ok', reason: found.reason, parts: Object.fromEntries([...found.parts].map(([regionName, { placement }]) => [regionName, placement])), heads: [...found.heads.keys()], idle, limit };
  } catch (error) {
    if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
    console.warn('reskin: widening skipped', error);
    return { enabled: false, reason: 'failed', parts: {}, idle, limit };
  }
}

/**
 * Without a pose image to follow: every part that can be widened grows by `share` of its size all round, the pictures
 * stored for the run. Turned off, only the share is kept. 'none-needed' when the template has no such part, 'failed' when
 * the output could not be built with them.
 */
async function widenAllRound(record: ReskinRunRecord, template: StaticTemplate, reference: Blob, share: number, enabled: boolean): Promise<ReskinWiden> {
  return heavyComputeMutex.run(() => widenAllRoundInner(record, template, reference, share, enabled));
}

async function widenAllRoundInner(record: ReskinRunRecord, template: StaticTemplate, reference: Blob, share: number, enabled: boolean): Promise<ReskinWiden> {
  const limit = clampGrowth(share), off: ReskinWiden = { mode: 'even', enabled: false, reason: 'ok', parts: {}, heads: [], idle: null, limit };
  if (!enabled) return off;
  try {
    const files = await spineFilesOf(template), plain = await prepareRun(template, reference, null);
    const parts = growEvenly(template, plain.templateOriginals, limit);
    if (!parts.size) return { ...off, reason: 'none-needed' };
    buildShapedOutput({ skelBytes: files.skeletonBytes, atlasText: files.atlasText, pagesPma: [plain.pagePma], idle: null, widened: [...parts].map(([regionName, widened]) => ({ regionName, original: plain.templateOriginals.get(regionName)!, widened, image: widened.image })) });
    // No finer picture for the sheet: one left by an earlier pose image must not be shown instead.
    for (const [regionName, { image }] of parts) { await persistBlob(blobKey.widened(record.runId, regionName), pngBlob(image)); await deleteBlob(blobKey.picture(record.runId, regionName)); }
    return { ...off, enabled: true, parts: Object.fromEntries([...parts].map(([regionName, { placement }]) => [regionName, placement])) };
  } catch (error) {
    if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
    console.warn('reskin: widening all round skipped', error);
    return { ...off, reason: 'failed' };
  }
}

/** The run's widening worked out again as it was chosen (after the pose image, or all round), e.g. for parts sheets laid out anew. */
async function widenAgain(record: ReskinRunRecord, template: StaticTemplate, reference: Blob): Promise<ReskinWiden | null> {
  const before = record.widen;
  if (before?.mode === 'even') return widenAllRound(record, template, reference, before.limit ?? EVEN_GROWTH, before.enabled);
  if (record.pose == null) return null;
  const widen = await widenAfterPose(record, template, reference, before?.limit ?? GROWTH_LIMIT);
  if (before && !before.enabled) widen.enabled = false;
  return widen;
}

/**
 * Manual head flip for one pose image. Default (`turn === false`) leaves the model's raw image completely untouched so
 * heuristic face detection can never slice or mirror a good picture (e.g., scars, bangs, beards, non-warm skin, or varied poses).
 */
async function headOfPose(record: ReskinRunRecord, template: StaticTemplate, reference: Blob, index: number, turn: boolean): Promise<{ head: PoseHead; image: Blob | null }> {
  if (!turn) return { head: { changed: false, turned: false, enlarged: false, turn: false }, image: null };
  try {
    const doc = readSkel((await spineFilesOf(template)).skeletonBytes), frame = await capturePoseFrame(template, weaponSlots(template, doc));
    const pose = await decodeResult((await getBlob(blobKey.result(record.runId, index)))!), originals = (await prepareRun(template, reference, null)).templateOriginals;
    const found = straightenHead({ template, doc, frame, pose, originals }, { turn: true, mode: 'manual' });
    return found?.image
      ? { head: { changed: true, turned: true, enlarged: false, turn: true }, image: pngBlob(found.image) }
      : { head: { changed: false, turned: false, enlarged: false, turn: false, blocked: true }, image: null };
  } catch (error) {
    console.warn('reskin: pose head left as drawn', error);
    return { head: { changed: false, turned: false, enlarged: false, turn: false, blocked: true }, image: null };
  }
}

const lookingAtPoses = new Map<string, Promise<void>>();
/** On the pose step, every picture drawn from the approved design sheet gets its head put right once. Sends nothing. */
async function straightenPoses(runId: string, template: StaticTemplate): Promise<void> {
  const running = lookingAtPoses.get(runId);
  if (running) return running;
  const work = (async () => {
    const record = await requireRun(runId), reference = await getBlob(blobKey.reference(runId));
    const waiting = record.requests.flatMap((request, index) => (request.kind === 'pose' && request.status === 'received' && request.headRules !== POSE_RULES && (request.design ?? null) === (record.design ?? null) ? [index] : []));
    if (!reference || !waiting.length || record.status !== 'waiting' || record.checkpoint !== 'pose' || template.version !== record.templateVersion) return;
    const found = [];
    for (const index of waiting) found.push({ index, ...await headOfPose(record, template, reference, index, record.requests[index].head?.turn ?? false) });
    // Only these fields are written, into the run as it is now.
    const now = await getRun(runId);
    if (!now || isDeleted(runId) || now.status !== 'waiting' || now.checkpoint !== 'pose') return;
    for (const { index, head } of found) { now.requests[index].head = head; now.requests[index].headRules = POSE_RULES; }
    await persistRunWith(now, found.map(({ index, image }): [string, Blob | null] => [blobKey.poseHead(runId, index), image]));
  })().finally(() => lookingAtPoses.delete(runId));
  lookingAtPoses.set(runId, work);
  return work;
}

/** Pure-CPU textured template idle pose fallback when WebGL offscreen capture is unavailable (e.g. headless Node tests). */
async function cpuTemplateGuideOf(template: StaticTemplate, hideWeapon: boolean): Promise<Blob> {
  const [loaded, files] = await Promise.all([loadTemplateForReskin(template), spineFilesOf(template)]);
  const doc = readSkel(files.skeletonBytes);
  const templateOriginals = new Map<string, RgbaImage>();
  for (const part of template.runtimeSets[0]?.parts ?? []) {
    templateOriginals.set(part.regionName, loaded.originals.get(part.regionName) ?? extractOriginalPart(loaded.pagePma, part.region));
  }
  const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const hiddenSlotIndices = hideWeapon ? new Set<number>(weaponSlots(template, doc)) : new Set<number>();
  const { frame } = buildRigPoseFrame(template, doc, templateOriginals, {
    rigProfile,
    canvasSize: GUIDE_SIZE,
    hiddenSlotIndices,
  });
  return pngBlob(frame.guide);
}

async function guideOf(runId: string, template: StaticTemplate): Promise<Blob> {
  let guide = await getBlob(blobKey.guide(runId));
  if (!guide) {
    try {
      guide = await captureGuide(template);
    } catch (error) {
      if (typeof document === 'undefined') guide = await cpuTemplateGuideOf(template, false);
      else throw error;
    }
    await persistBlob(blobKey.guide(runId), guide);
  }
  return guide;
}

/** The guide with the template weapon hidden, for weapon requests and UI pose comparison. */
async function guideNoWeaponOf(runId: string, template: StaticTemplate): Promise<Blob> {
  let guide = await getBlob(blobKey.guideNoWeapon(runId));
  if (!guide) {
    try {
      guide = await captureGuide(template, weaponSlots(template, readSkel((await spineFilesOf(template)).skeletonBytes)));
    } catch (error) {
      if (typeof document === 'undefined') guide = await cpuTemplateGuideOf(template, true);
      else throw error;
    }
    await persistBlob(blobKey.guideNoWeapon(runId), guide);
  }
  return guide;
}

/**
 * Captures the weaponless template body pose with 100% of the template character's head/face/eyes/hair/horns/mask
 * slots hidden and replaced by a cool-stone Faceless 3D Loomis Mannequin Head (3/4 facial cross-lines + nose wedge)
 * so multimodal models lock exact head tilt & facing direction while never copying the template character's face.
 */
async function captureFacelessPoseGuide(template: StaticTemplate): Promise<Blob> {
  const [loadedTpl, files] = await Promise.all([loadTemplateForReskin(template), spineFilesOf(template)]);
  const doc = readSkel(files.skeletonBytes);
  const templateOriginals = new Map<string, RgbaImage>();
  for (const part of template.runtimeSets[0]?.parts ?? []) {
    templateOriginals.set(part.regionName, loadedTpl.originals.get(part.regionName) ?? extractOriginalPart(loadedTpl.pagePma, part.region));
  }
  const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const hiddenSlots = [...new Set<number>([
    ...weaponSlots(template, doc),
    ...poseGuideHeadHiddenSlots(template, doc, rigProfile),
  ])].sort((a, b) => a - b);

  try {
    const captured = await webglComputeMutex.run(async () => {
      const runtime = template.runtimeSets[0];
      const loaded = await loadTemplateRuntime(template, runtime.runtimeSetId);
      const renderer = getSharedOffscreenRenderer(GUIDE_SIZE, GUIDE_SIZE);
      try {
        return await captureSpineFrame(loaded, renderer, {
          ...guideSpec(template),
          hiddenSlotIndices: hiddenSlots,
        });
      } finally {
        loaded.dispose();
      }
    });
    const headlessImg = decodePng(captured.color.bytes);
    const { x, y, width, height, scale } = captured.localBounds;
    const pixiWorldToImage: [number, number, number, number, number, number] = [
      scale,
      0,
      0,
      scale,
      GUIDE_SIZE / 2 - (x + width / 2) * scale,
      GUIDE_SIZE / 2 - (y + height / 2) * scale,
    ];
    return pngBlob(
      overlayFacelessPoseDummyHead(headlessImg, {
        template,
        doc,
        originals: templateOriginals,
        rigProfile,
        pixiWorldToImage,
      }),
    );
  } catch (error) {
    if (typeof document !== 'undefined') throw error;
    const { frame } = buildRigPoseFrame(template, doc, templateOriginals, {
      rigProfile,
      canvasSize: GUIDE_SIZE,
      hiddenSlotIndices: new Set<number>(hiddenSlots),
    });
    return pngBlob(
      overlayFacelessPoseDummyHead(frame.guide, {
        template,
        doc,
        originals: templateOriginals,
        rigProfile,
      }),
    );
  }
}

async function poseAiGuideOf(runId: string, template: StaticTemplate): Promise<Blob> {
  const key = poseAiGuideBlobKey(runId);
  let guide = await getBlob(key);
  if (!guide) {
    guide = await captureFacelessPoseGuide(template);
    await persistBlob(key, guide);
  }
  return guide;
}

/** Costume-free Anatomical Rig Mannequin Guide, rendered purely on CPU without old costume pollution. */
async function mannequinGuideOf(runId: string, template: StaticTemplate, backgroundHex?: string): Promise<Blob> {
  const key = mannequinGuideBlobKey(runId);
  const existing = await getBlob(key);
  if (existing && !backgroundHex) return existing;
  const files = await spineFilesOf(template);
  const doc = readSkel(files.skeletonBytes);
  const rigProfile = template.custom?.rigProfile ?? buildTemplateRigProfile({ template, doc });
  const { guide } = renderRigMannequinGuide(template, doc, {
    rigProfile,
    canvasSize: GUIDE_SIZE,
    backgroundHex: backgroundHex ?? STUDIO_MID_GRAY_HEX,
  });
  const blob = pngBlob(guide);
  await persistBlob(key, blob);
  return blob;
}

/** Loads (or lazily neural-mattes) the approved 2K Pose Master for Dual-Domain generation and export. */
async function loadPoseMasterMatted(record: ReskinRunRecord): Promise<RgbaImage> {
  const poseIdx = record.dualDomain?.poseIndex ?? record.pose;
  if (poseIdx == null) throw notReady();
  const mKey = poseMasterMattedBlobKey(record.runId, poseIdx);
  const cached = imageCache.get(mKey);
  if (cached) return cached;
  const stored = await getBlob(mKey);
  if (stored) {
    const decoded = decodePng(await bytesOf(stored));
    imageCache.set(mKey, decoded);
    return decoded;
  }
  const rawBlob = await poseBlob(record, poseIdx);
  if (!rawBlob) throw notReady();
  const raw = await decodeResult(rawBlob);
  const bgHex = record.dualDomain?.backgroundHex ?? record.requests[poseIdx]?.plan.backgroundColor ?? STUDIO_MID_GRAY_HEX;
  const matted = (await matteRgbaImage(raw, { expectedBackgroundHex: bgHex, minSpeckShare: 0.002 })).image;
  await persistBlob(mKey, pngBlob(matted));
  imageCache.set(mKey, matted);
  return matted;
}

async function dualDomainAppendageReferences(
  record: ReskinRunRecord,
  index: number,
  sheet: Blob,
  reference: Blob,
): Promise<WorkflowReferenceInput[]> {
  const pose = await referenceInput('pose', (await poseBlob(record, record.pose!))!, 'reskin-pose-image', 'generated');
  const character = await characterInput(record, reference);
  const weapon = record.hasWeaponReference ? await getBlob(blobKey.weaponReference(record.runId)) : null;
  return withoutRepeats([
    await referenceInput(`appendages-${index + 1}`, sheet, 'reskin-parts-sheet', 'composed'),
    pose,
    character,
    ...(weapon ? [await referenceInput('weapon-picture', weapon, 'reskin-target-weapon', 'uploaded')] : []),
  ]);
}

async function recordOriginalStyleAnchorBlob(record: ReskinRunRecord, reference?: Blob | null): Promise<Blob> {
  const refBlob = reference ?? (await getBlob(blobKey.reference(record.runId)))!;
  const decoded = decodePng(await bytesOf(refBlob));
  return pngBlob(composeOriginalStyleAnchorImage(decoded));
}

function recordHasAiDesign(record: ReskinRunRecord): boolean {
  return record.design != null && !record.requests[record.design]?.uploaded;
}

function recordHasAiDesignOrPose(record: ReskinRunRecord): boolean {
  return recordHasAiDesign(record) || (record.pose != null && !record.requests[record.pose]?.uploaded);
}

async function dualDomainPaperDollReferences(
  record: ReskinRunRecord,
  index: number,
  sheet: Blob,
  reference: Blob,
  anchor?: Blob | null,
): Promise<WorkflowReferenceInput[]> {
  const pose = await referenceInput('pose', (await poseBlob(record, record.pose!))!, 'reskin-pose-image', 'generated');
  const character = await characterInput(record, reference);
  const styleActive = isReskinStyleLockActive(record.stylePresetId, record.stylePrompt);
  const effectiveAnchor = anchor ?? (
    shouldAttachOriginalStyleAnchorForSheet({
      styleLockActive: styleActive,
      hasAiDesignOrPose: recordHasAiDesignOrPose(record),
      existingExtraRole: null,
    })
      ? await recordOriginalStyleAnchorBlob(record, reference)
      : null
  );
  return withoutRepeats([
    await referenceInput(`paperdoll-${index + 1}`, sheet, 'reskin-parts-sheet', 'composed'),
    pose,
    character,
    ...(effectiveAnchor ? [await referenceInput(`anchor-${index + 1}`, effectiveAnchor, 'reskin-style-anchor', 'composed')] : []),
  ]);
}

/** The target character for the sheet and weapon requests: the approved design sheet, else the uploaded picture. */
async function characterInput(record: ReskinRunRecord, reference: Blob): Promise<WorkflowReferenceInput> {
  if (record.design != null) return referenceInput('design', (await getBlob(blobKey.result(record.runId, record.design)))!, 'reskin-design-sheet', 'generated');
  return referenceInput('reference', reference, 'reskin-target-character', 'uploaded');
}

/** A picture the user gives may be one the request already sends; the Host refuses one picture in two roles, so the extra one is left out. */
function withoutRepeats(references: WorkflowReferenceInput[]): WorkflowReferenceInput[] {
  const extra = (entry: WorkflowReferenceInput) => entry.roles[0] === 'reskin-part-reference' || entry.roles[0] === 'reskin-target-weapon';
  return references.filter((entry) => !extra(entry) || !references.some((other) => other !== entry && other.sha256 === entry.sha256));
}

/**
 * A parts-sheet request: the sheet, who to paint, and how the pieces fit together — the approved pose image (with
 * the design sheet for what it does not show) or else the character and the guide. The user's picture for the
 * pieces being redrawn takes the style anchor's place, as at most 4 images can be sent.
 */
async function sheetReferences(record: ReskinRunRecord, index: number, sheet: Blob, reference: Blob, template: StaticTemplate, extra: { anchor?: Blob | null; part?: Blob | null }): Promise<WorkflowReferenceInput[]> {
  const start = [await referenceInput(`sheet-${index + 1}`, sheet, 'reskin-parts-sheet', 'composed')];
  // An uploaded design sheet or pose image is sent as if drawn here: the request shapes (reskinReferenceShapes.ts) know them so.
  // A pose image goes with a design sheet; with an uploaded one and none, the character picture stands in for it.
  const character = await characterInput(record, reference);
  const pose = record.pose == null ? null : await referenceInput('pose', (await poseBlob(record, record.pose))!, 'reskin-pose-image', 'generated');
  // The same picture twice (a pose image that is the character picture) would be refused: then it goes as without one.
  if (pose && pose.sha256 !== character.sha256) {
    const design = character.roles[0] === 'reskin-design-sheet' ? character : { ...character, imageId: 'design', roles: ['reskin-design-sheet'] as WorkflowReferenceInput['roles'], sourceKind: 'generated' as const };
    // Both template and free-shape modes put the approved pose image BEFORE the design sheet so the pose image is authoritative for visible details.
    start.push(pose, design);
  }
  else start.push(
    character,
    await referenceInput(
      'guide',
      (record.partMode ?? 'template') === 'free'
        ? await poseAiGuideOf(record.runId, template)
        : await guideOf(record.runId, template),
      'reskin-assembly-guide',
      'composed',
    ),
  );
  const withPart = extra.part ? withoutRepeats([...start, await referenceInput('part-reference', extra.part, 'reskin-part-reference', 'uploaded')]) : start;
  if (withPart.length > start.length) return withPart;
  if (extra.anchor) return [...start, await referenceInput(`anchor-${index + 1}`, extra.anchor, 'reskin-style-anchor', 'composed')];
  if (shouldAttachOriginalStyleAnchorForSheet({
    styleLockActive: isReskinStyleLockActive(record.stylePresetId, record.stylePrompt),
    hasAiDesignOrPose: recordHasAiDesignOrPose(record),
    existingExtraRole: null,
  })) {
    const origAnchor = await recordOriginalStyleAnchorBlob(record, reference);
    return [...start, await referenceInput(`orig-style-anchor-${index + 1}`, origAnchor, 'reskin-style-anchor', 'composed')];
  }
  return withPart;
}

/** A weapon request sends its canvas, the weapon picture (`part` for this redraw, else the one given with the run), the character and the guide without the old weapon. */
async function weaponReferences(record: ReskinRunRecord, index: number, canvas: Blob, reference: Blob, guide: Blob, part: Blob | null = null): Promise<WorkflowReferenceInput[]> {
  const picture = part ?? (record.hasWeaponReference ? await getBlob(blobKey.weaponReference(record.runId)) : null);
  return withoutRepeats([
    await referenceInput(`weapon-${index + 1}`, canvas, 'reskin-weapon-canvas', 'composed'),
    ...(picture ? [await referenceInput('weapon-picture', picture, 'reskin-target-weapon', 'uploaded')] : []),
    await characterInput(record, reference),
    await referenceInput('guide-no-weapon', guide, 'reskin-assembly-guide', 'composed'),
  ]);
}

async function referenceInput(imageId: string, blob: Blob, role: WorkflowReferenceInput['roles'][number], sourceKind: 'composed' | 'uploaded' | 'generated'): Promise<WorkflowReferenceInput> {
  return { imageId, version: 'v1', sha256: await workflowBlobHash(blob), roles: [role], sourceKind, blob };
}

type Outcome = { outcome: 'received' | 'failed' | 'cancelled' | 'unknown' | 'paused'; errorCode: string | null };
const MAX_TRANSIENT_FAILURES = 10;
const MAX_BACKOFF_MS = 30_000;
const cancelledOperations = new Set<string>();
const outcomeKnown = (error: unknown) => Boolean(error && typeof error === 'object' && 'outcomeKnown' in error && error.outcomeKnown === true);

/** Cancels one Host request once it exists; a cancel that found nothing may be retried later. */
async function cancelOperation(operationId: string, projectId: string, deps: ReskinServiceDeps): Promise<void> {
  if (cancelledOperations.has(operationId)) return;
  try { if (await deps.cancel(operationId, projectId)) cancelledOperations.add(operationId); } catch { /* not created yet, or already finished */ }
}

/**
 * Polls one request until it ends; stores the result before the Host is told it was received.
 * Network blips and failed downloads are retried with backoff; after 10 in a row it reports
 * 'paused' so the run stays in flight and the next page load resumes it. Nothing is re-sent.
 * Never changes the run's status: the caller decides what the outcome means.
 */
async function waitForRequest(record: ReskinRunRecord, index: number, deps: ReskinServiceDeps): Promise<Outcome> {
  const operationId = record.requests[index].operationId!, projectId = projectIdOf(record.runId), pollMs = deps.pollMs ?? WORKFLOW_POLL_MS;
  const useBatch = deps.get === defaultReskinDeps.get && deps.getBatch === defaultReskinDeps.getBatch;
  let failures = 0;
  for (;;) {
    if (cancelRequested.has(record.runId) || isDeleted(record.runId)) { await cancelOperation(operationId, projectId, deps); return { outcome: 'cancelled', errorCode: null }; }
    try {
      const receipt = useBatch ? await defaultBatchPoller.poll(operationId, projectId) : await deps.get(operationId, projectId);
      if (receipt.status === 'complete') {
        await deps.receive(receipt, async (output) => { if (output.outputIndex === 0) await persistBlob(blobKey.result(record.runId, index), output.blob); });
        if (!(await getBlob(blobKey.result(record.runId, index)))) throw new Error('RESKIN_RESULT_MISSING');
        return { outcome: 'received', errorCode: null };
      }
      if (receipt.status === 'failed' || receipt.status === 'unknown' || receipt.status === 'cancelled') return { outcome: receipt.status, errorCode: receipt.errorCode ?? null };
      failures = 0;
      // Synchronize multi-run poll ticks to the same pollMs boundary so BatchStatusPoller merges them into 1 HTTP call.
      await sleep(useBatch ? Math.max(300, pollMs - (Date.now() % pollMs)) : pollMs);
    } catch (error) {
      if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') { await cancelOperation(operationId, projectId, deps); return { outcome: 'cancelled', errorCode: null }; }
      if (errorCode(error) === 'WORKFLOW_REQUEST_NOT_FOUND') return { outcome: 'failed', errorCode: 'RESKIN_INTERRUPTED_BEFORE_SEND' };
      if (outcomeKnown(error)) return { outcome: 'failed', errorCode: errorCode(error) };
      failures += 1;
      if (failures >= MAX_TRANSIENT_FAILURES) return { outcome: 'paused', errorCode: 'RESKIN_RECEIVE_PAUSED' };
      await sleep(Math.min(MAX_BACKOFF_MS, pollMs * 2 ** failures));
    }
  }
}

const isRateLimitedCode = (code: string | null | undefined) => Boolean(code && (/provider-http-(?:status-)?429(?:-|$)/u.test(code) || code === 'RATE_LIMITED'));

/** Freezes, records and sends one request, then waits for it. The operation is saved before the paid call starts. */
async function sendRequest(
  record: ReskinRunRecord,
  index: number,
  choice: ReskinModelChoice,
  deps: ReskinServiceDeps,
  references: WorkflowReferenceInput[],
  userPrompt: string,
  outputKind: ReskinOutputKind = 'reskin-sheet',
  onSlotState?: (state: 'queued' | 'active') => void,
  customFinalPrompt?: string | null,
): Promise<Outcome> {
  const request = record.requests[index], plan = request.plan, runId = record.runId;
  let releaseSlot: (() => void) | null = null;
  try {
    releaseSlot = await requestConcurrencyPool.acquire({
      key: runId,
      isCancelled: () => cancelRequested.has(runId) || isDeleted(runId),
      onQueued: () => onSlotState?.('queued'),
    });
  } catch (error) {
    if (error instanceof QueueCancelledError || cancelRequested.has(runId) || isDeleted(runId)) {
      return { outcome: 'cancelled', errorCode: null };
    }
    return { outcome: 'failed', errorCode: errorCode(error) };
  }
  onSlotState?.('active');
  try {
    let frozen;
    try {
      const trimmedCustom = typeof customFinalPrompt === 'string' ? customFinalPrompt.trim() : '';
      const resolvedStylePrompt = resolveReskinStylePrompt({
        stylePresetId: record.stylePresetId,
        stylePrompt: record.stylePrompt,
        outputKind,
      });
      frozen = await deps.prepare({
        projectId: projectIdOf(runId), outputKind, intent: 'new', userPrompt,
        ...(trimmedCustom ? { customFinalPrompt: trimmedCustom } : {}),
        ...(resolvedStylePrompt ? { reskinStylePrompt: resolvedStylePrompt } : {}),
        model: choice, capabilities: choice.capabilities,
        parameters: { size: `${plan.width}x${plan.height}`, background: 'solid', backgroundColor: plan.backgroundColor, ...(choice.detail?.resolution ? { resolution: choice.detail.resolution } : {}), quality: choice.detail?.quality ?? 'auto' }, references,
      });
    } catch (error) {
      // Uploading the pictures failed: no request exists, so nothing was charged.
      const code = errorCode(error);
      if (isRateLimitedCode(code)) requestConcurrencyPool.triggerCooldown(10_000);
      return cancelRequested.has(runId) || isDeleted(runId) ? { outcome: 'cancelled', errorCode: null } : { outcome: 'failed', errorCode: code };
    }
    // Cancelled while the pictures were uploading: stop before the paid request is created.
    if (cancelRequested.has(runId) || isDeleted(runId)) return { outcome: 'cancelled', errorCode: null };
    request.operationId = frozen.operationId;
    request.finalPrompt = frozen.finalPrompt;
    request.remoteModelId = choice.remoteModelId;
    request.modelName = choice.modelName;
    request.status = 'sent';
    record.remoteModelId = choice.remoteModelId;
    await persistRun(record);
    try { await deps.start(frozen); }
    catch (error) {
      if (outcomeKnown(error)) {
        const code = errorCode(error);
        if (isRateLimitedCode(code)) requestConcurrencyPool.triggerCooldown(10_000);
        return { outcome: 'failed', errorCode: code };
      }
      // Outcome unknown (the reply was lost): ask the Host below instead of abandoning a possibly paid request.
    }
    const outcome = await waitForRequest(record, index, deps);
    if (isRateLimitedCode(outcome.errorCode)) requestConcurrencyPool.triggerCooldown(10_000);
    return outcome;
  } finally {
    releaseSlot();
  }
}

function randomRunId(): string {
  return [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

const namedAfter = (template: StaticTemplate) => (template.custom ? { templateName: template.custom.name } : {});

async function requireRun(runId: string): Promise<ReskinRunRecord> {
  const record = await getRun(runId);
  if (!record) throw new Error('RESKIN_RUN_NOT_FOUND');
  return record;
}

const REFERENCE_THUMB_MAX_SIDE = 96;
function buildReferenceThumbBlob(decoded: RgbaImage): Blob {
  const long = Math.max(decoded.width, decoded.height);
  if (long <= REFERENCE_THUMB_MAX_SIDE) return pngBlob(decoded);
  const scale = REFERENCE_THUMB_MAX_SIDE / long;
  const width = Math.max(1, Math.round(decoded.width * scale));
  const height = Math.max(1, Math.round(decoded.height * scale));
  return pngBlob(resizeRgba(decoded, width, height));
}

function normalizeSkinName(value: string | null | undefined): string | undefined {
  const trimmed = (value ?? '').trim().slice(0, 60);
  return trimmed || undefined;
}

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
const uploadedRequest = (kind: 'design' | 'pose', plan: SheetPlan): ReskinRequest => ({ ...newRequest(kind, 0, plan, ''), status: 'received', uploaded: true });

/**
 * The user's own design sheet and pose image, each stored as the result of a request that was never sent and taken as
 * the approved one; the pose image is given the template picture's shape first and is widened to.
 */
async function takeUploadedPictures(record: ReskinRunRecord, template: StaticTemplate, reference: Blob, designSheet: Blob | null, poseImage: Blob | null): Promise<void> {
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

/**
 * Lays out the parts sheets (and the weapon request) after any requests the run already has, and waits at ①.
 * Sheet pictures are stored by request index, so they follow the design requests when there are any.
 */
async function layOutSheets(record: ReskinRunRecord, template: StaticTemplate, reference: Blob): Promise<void> {
  return heavyComputeMutex.run(() => layOutSheetsInner(record, template, reference));
}

/** Removes an unsent sheet wave from the tail of `requests` (returning true), or cancels it in place if later entries exist so array indexes never shift. */
function trimOrCancelUnsentWave(record: ReskinRunRecord, waveGroup: number): boolean {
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

function cancelPendingInWave(record: ReskinRunRecord, waveGroup: number): void {
  for (const req of record.requests) {
    if (req.group === waveGroup && (req.kind === 'sheet' || req.kind === 'weapon') && req.status === 'pending' && !req.operationId) {
      req.status = 'cancelled';
    }
  }
}

async function tryFetchOptionalVlmHint(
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

async function layOutDualDomainSheetsInner(record: ReskinRunRecord, template: StaticTemplate, reference: Blob): Promise<void> {
  const files = await spineFilesOf(template);
  const poseFile = await poseBlob(record, record.pose!);
  if (!poseFile) throw notReady();
  const rawPoseMaster = await decodeResult(poseFile);
  const avoid = [decodePng(await bytesOf(reference)), ...(await colourPictures(record))];
  const bgHex = pickStudioGrayBackground(avoid);
  const stage = {
    ...prepareCrossStructurePoseStage({ template, skelBytes: files.skeletonBytes, canvasSize: GUIDE_SIZE }),
    backgroundHex: bgHex,
  };
  const vlmHint = await tryFetchOptionalVlmHint(record, template, rawPoseMaster);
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

async function layOutSheetsInner(record: ReskinRunRecord, template: StaticTemplate, reference: Blob): Promise<void> {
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
    return layOutDualDomainSheetsInner(record, template, reference);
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
    const loaded = await loadTemplateForReskin(template);
    const freeParts = await freePartsForTemplate(template);
    const parts = classifyParts(template);
    const redrawn = parts.filter(isRedrawn);
    const templateOriginals = new Map<string, RgbaImage>();
    for (const part of redrawn) {
      templateOriginals.set(part.regionName, loaded.originals.get(part.regionName) ?? extractOriginalPart(loaded.pagePma, part.region));
    }
    const extracted = await freeModeContext(record, template, templateOriginals, parts, freeParts);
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
  const decomposedPoseParts = mode === 'free' && freeCtx && 'decomposedPoseParts' in freeCtx && (freeCtx as FreeModeContext).decomposedPoseParts.size > 0
    ? (freeCtx as FreeModeContext).decomposedPoseParts
    : record.pose != null
      ? await decomposePoseForRecord(record, template, prepared.templateOriginals, slotPlacements)
      : new Map<string, RgbaImage>();
  if (mode === 'free') {
    for (const headRegion of prepared.heads.keys()) prepared.placeholders.add(headRegion);
    for (const [regionName, decomposedImg] of decomposedPoseParts) {
      if (prepared.freeParts.has(regionName) || prepared.heads.has(regionName)) {
        prepared.pictures.set(regionName, decomposedImg);
      }
    }
    prepared.sheetImages = prepared.sheets.map((plan) => (
      renderPureSilhouetteSheet(
        plan,
        decomposedPoseParts.size > 0 ? decomposedPoseParts : templateSlotParts,
        { fallbackParts: templateSlotParts, labels: freeCtx?.labels },
      )
    ));
  }
  const waveGroup = nextSheetWaveGroup(record.requests);
  const base = record.requests.length;
  const pictures: Array<[string, Blob | null]> = [];
  prepared.sheets.forEach((plan, index) => {
    const reqIdx = base + index;
    pictures.push([blobKey.sheet(record.runId, reqIdx), pngBlob(prepared.sheetImages[index])]);
    pictures.push([sheetTemplateBlobKey(record.runId, reqIdx), pngBlob(renderTransparentPartsSheet(plan, templateSlotParts))]);
    pictures.push([
      sheetPoseBlobKey(record.runId, reqIdx),
      decomposedPoseParts.size > 0 ? pngBlob(renderTransparentPartsSheet(plan, decomposedPoseParts)) : null,
    ]);
  });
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
async function staleSheets(record: ReskinRunRecord): Promise<Array<[string, null]>> {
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
const earlyPrompt = (step: EarlyStep, userPrompt: string, note: string, designNote: string): string => (
  buildEarlyUserPrompt(step, userPrompt, note, designNote)
);

type EarlyStep = 'design' | 'pose';
/** What one early step draws from: the offline stand-in, and the pictures a real request sends. */
type EarlyInputs = { outputKind?: ReskinOutputKind; extraPrompt?: string; fake: (plan: SheetPlan) => Promise<RgbaImage>; references: () => Promise<WorkflowReferenceInput[]> };

/** The design or pose step: sends its newest unsent request and waits at that step. A failure stays there, with its reason. */
async function sendEarlyStep(step: EarlyStep, runId: string, choice: ReskinModelChoice | null, onProgress: ReskinProgress, deps: ReskinServiceDeps, inputsOf: (record: ReskinRunRecord) => Promise<EarlyInputs>, customPrompt?: string | null): Promise<ReskinRunRecord> {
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
async function redrawable(step: EarlyStep, runId: string, choice: ReskinModelChoice | null): Promise<ReskinRunRecord> {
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

/** 生成同姿势图 and 再画一次 on the pose step: one request that draws the approved design sheet's character in the template's pose, with optional reference image. */
export async function drawPose(runId: string, note: string, choice: ReskinModelChoice | null, onProgress: ReskinProgress, deps: ReskinServiceDeps = defaultReskinDeps, reference?: Blob | null, customPrompt?: string | null): Promise<ReskinRunRecord> {
  await redrawable('pose', runId, choice);
  const extra = reference ? await normalizePicture(reference, 'PART') : null;
  const record = await redrawable('pose', runId, choice);
  const design = record.design ?? null;
  const characterRef = (await getBlob(blobKey.reference(runId)))!;
  const sheet = design != null ? (await getBlob(blobKey.result(runId, design)))! : characterRef;
  const refImages = [decodePng(await bytesOf(characterRef)), ...(design != null ? [await decodeResult(sheet)] : []), ...(extra ? [decodePng(await bytesOf(extra))] : [])];
  const background = pickRunBackground(record, refImages);
  record.requests.push({ ...newRequest('pose', 0, planPoseRequest(background), note.trim()), ...(design != null ? { design } : {}) });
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
      const facingGuard = rigProfile.facing === 'right'
        ? '头部与 3/4 面部必须朝向画面右侧（严格对齐图1的鼻楔与面部十字线），即使参考图中的角色朝向相反也必须转过来。'
        : rigProfile.facing === 'left'
          ? '头部与 3/4 面部必须朝向画面左侧（严格对齐图1的鼻楔与面部十字线），即使参考图中的角色朝向相反也必须转过来。'
          : undefined;
      return {
        outputKind: 'reskin-pose-master',
        ...(facingGuard ? { extraPrompt: facingGuard } : {}),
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
    return {
      fake: async (plan) => fakePoseImage(decodePng(await bytesOf(await guideNoWeaponOf(runId, template))), decodePng(await bytesOf(ref)), plan.backgroundColor),
      references: async () => withoutRepeats([
        // Faceless 3D Loomis dummy-head pose guide: preserves exact body pose, head tilt & 3/4 facing cross-lines while removing 100% of the template's facial features.
        await referenceInput('pose-ai-guide', await poseAiGuideOf(runId, template), 'reskin-assembly-guide', 'composed'),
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
function unsentSheetsFrom(record: ReskinRunRecord, pose = true): number {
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
  record.pose = null; record.widen = null; record.dualDomain = null; record.backAccessory = undefined; record.autoHiddenRegions = undefined; record.slotAlignment = null; record.sheetCount = 0; record.checkpoint = 'pose'; record.errorCode = null;
  await persistRunWith(record, [...await staleSheets(record), ...outlines, ...await staleBackAccessoryBlobs(runId)]);
  forget(runId);
  return record;
}

/**
 * How the clothes may be widened at ①: after the pose image when it matches the template, else all round (no pose
 * image, or one that does not match); null when neither (the pose image says nothing has to be widened, or was not looked at).
 */
export function widenChoiceOf(record: ReskinRunRecord): 'pose' | 'even' | null {
  const widen = record.widen;
  if (widen?.mode === 'even') return 'even';
  if (widen?.reason === 'ok') return 'pose';
  if (record.pose == null) return widen ? null : 'even';
  return widen && (widen.reason === 'pose-mismatch' || widen.reason === 'failed') ? 'even' : null;
}

/** Checks whether the run at ① can change sheet layout settings: either the active wave is unsent, or it is a completed wave being re-edited. */
function editableSheetsState(record: ReskinRunRecord): 'unsent' | 'completed' {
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

/**
 * Updates `record.slotAlignment` from pre-generation manual edits on Step ① (`部件版`) and immediately re-lays out
 * the silhouette sheets & prompts locally (`0` network requests, `< 1s`), enforcing core-anatomy & switch-group guardrails.
 */
export async function updateReskinSlotAlignment(
  runId: string,
  patch: Partial<Pick<SlotAlignmentPlan, 'omittedRegions' | 'absorptions' | 'regionNotes' | 'userRegionOverrides'>>,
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
  const record = await getRun(runId);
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
  const record = await getRun(runId);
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
async function stopFirstGeneration(record: ReskinRunRecord, index: number, outcome: 'failed' | 'cancelled' | 'unknown', code: string | null): Promise<void> {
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
async function finishWaveGeneration(record: ReskinRunRecord, prepared: PreparedReskin, waveGroup: number): Promise<void> {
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
      const sizes = prepared.parts.filter(isRedrawn).map((part) => {
        const box = sizeFor(part.regionName);
        return { regionName: part.regionName, width: box.width, height: box.height, weapon: part.lane === 'weapon' };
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
        if (!isWeapon) {
          for (const slot of request.plan.slots) {
            const regionName = slot.regionName;
            const freeBox = request.freeParts?.[regionName];
            if (freeBox) {
              const padded = layInto(prepared.templateOriginals.get(regionName)!, freeBox);
              const decomposed = repaintFreeCtx?.decomposedPoseParts.get(regionName);
              repaintPictures.set(regionName, decomposed ?? padded);
              repaintPlaceholders.add(regionName);
            } else if (prepared.heads.has(regionName)) {
              const suppressPoseHead = Boolean(note && HEAD_DIRECTION_NOTE_RE.test(note));
              const poseHead = suppressPoseHead ? undefined : (repaintFreeCtx?.decomposedPoseParts.get(regionName) ?? prepared.pictures.get(regionName));
              repaintPictures.set(regionName, poseHead ?? prepared.originals.get(regionName)!);
              if (request.partMode === 'free') repaintPlaceholders.add(regionName);
            } else if (prepared.partMode === 'free' && repaintMode === 'template') {
              repaintPictures.set(regionName, outlines?.widened.get(regionName)?.image ?? prepared.templateOriginals.get(regionName)!);
            } else if (request.partMode === 'free') {
              repaintPictures.set(regionName, repaintFreeCtx?.decomposedPoseParts.get(regionName) ?? prepared.originals.get(regionName)!);
            } else {
              repaintPictures.set(regionName, prepared.pictures.get(regionName) ?? prepared.originals.get(regionName)!);
            }
          }
        }
        const sheet = isWeapon
          ? renderWeaponCanvas(request.plan, prepared.templateOriginals.get(weaponRegion!)!)
          : request.partMode === 'free'
            ? renderPureSilhouetteSheet(request.plan, repaintPictures, { labels: repaintFreeCtx?.labels })
            : renderSheet(request.plan, repaintPictures, repaintPlaceholders);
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
          const slotNote = outputKind === 'reskin-sheet-free'
            ? [freeSheetSlotNote(request.plan), slotAlignmentSheetNote(request.plan, record.slotAlignment)].filter(Boolean).join('\n')
            : '';
          const promptText = [repaintPrompt(record.userPrompt, note), slotNote].filter(Boolean).join('\n');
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

async function editablePrepared(record: ReskinRunRecord): Promise<PreparedReskin> {
  if (active.has(record.runId) || record.status !== 'waiting' || (record.checkpoint !== 'generated' && record.checkpoint !== 'preview')) throw notReady();
  return (await preparedForRecord(record)).prepared;
}

/** Exclusive cross-tab mutation wrapper: refuses concurrent edits on the same runId across tabs or within this tab. */
async function runExclusiveMutation<T>(runId: string, fn: () => Promise<T>): Promise<T> {
  if (active.has(runId)) throw notReady();
  const locked = await withRunLock(runId, fn);
  if (!locked.acquired) throw notReady();
  return locked.value;
}

/** Shows another version of one part (-1 = the template original). Local only. */
export async function chooseReskinPartVersion(runId: string, regionName: string, requestIndex: number): Promise<ReskinRunRecord> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    const prepared = await editablePrepared(record);
    if (!versionsOf(record.requests, regionName).includes(requestIndex) || !isKnownRunRegion(record, prepared, regionName)) throw notReady();
    if (requestIndex === ORIGINAL_VERSION && !prepared.originals.has(regionName)) throw notReady();
    active.add(runId);
    try {
      record.picks = { ...record.picks, [regionName]: requestIndex };
      await rebuildPage(record, prepared); await persistRun(record);
      return record;
    } finally { releaseRun(runId); }
  });
}

/**
 * Where an upload into one part goes: the box of the picture it shows now, and that picture. Ordinary parts and widened
 * clothes keep their outline; a head keeps the fit of the head it replaces, a new-shape weapon the place it is held at now.
 */
type UploadTarget =
  | { kind: 'part'; box: UploadBox; current: RgbaImage; outline: RgbaImage }
  | { kind: 'free'; box: UploadBox; current: RgbaImage; placement: PartPlacement }
  | { kind: 'head'; box: UploadBox; current: RgbaImage; headFit: HeadFit | null }
  | { kind: 'weapon'; box: UploadBox; current: RgbaImage; placement: WeaponPlacement };

const inBox = (image: RgbaImage, box: UploadBox) => (image.width === box.width && image.height === box.height ? image : resizeRgba(image, box.width, box.height));

async function uploadTargetOf(record: ReskinRunRecord, prepared: PreparedReskin, regionName: string): Promise<UploadTarget> {
  const pick = record.picks[regionName] ?? ORIGINAL_VERSION, request = pick === ORIGINAL_VERSION ? null : record.requests[pick];
  if (!prepared.originals.has(regionName) || request?.dualDomainKind) {
    const current = pick === ORIGINAL_VERSION && prepared.templateOriginals.has(regionName)
      ? prepared.templateOriginals.get(regionName)!
      : await versionImage(record.runId, pick, regionName);
    const placement: PartPlacement = { width: current.width, height: current.height, offsetX: 0, offsetY: 0 };
    return { kind: 'free', box: { width: current.width, height: current.height }, current, placement };
  }
  if (request?.kind === 'weapon' && request.weapon) {
    // The new-shape weapon in use: its own picture and box, held where it is at 100 %.
    const template = await templateOf(record), target = await weaponTargetOf(template);
    if (!target) throw notReady();
    const current = await versionImage(record.runId, pick, regionName), { fit } = await weaponFitOf(record, prepared, (await spineFilesOf(template)).skeletonBytes, target, pick);
    return { kind: 'weapon', box: { width: current.width, height: current.height }, current, placement: fit(100, 0).placement };
  }
  const redrawn = prepared.originals.get(regionName)!, box = { width: redrawn.width, height: redrawn.height }, head = prepared.heads.get(regionName);
  if (head) {
    // A head goes into the box with room around it; one shown in the template's own box (原版, an older parts sheet) is laid into it, where it stays.
    const roomy = request?.heads === true, shown = pick === ORIGINAL_VERSION ? prepared.templateOriginals.get(regionName)! : await versionImage(record.runId, pick, regionName);
    const headFit = roomy ? await baseHeadFit(record, prepared, await gaugeOf(prepared, await templateOf(record), regionName), pick, regionName) : null;
    return { kind: 'head', box, current: inBox(roomy ? shown : layInto(shown, head), box), headFit };
  }
  const freeBox = request?.freeParts?.[regionName];
  if (freeBox) {
    const raw = await versionImage(record.runId, pick, regionName);
    const guardNeeded = shouldApplyPoseGuard(record, prepared, pick, regionName);
    const template = guardNeeded ? await templateOf(record) : null;
    const poseCtx = template ? await poseReferenceContextOf(record, template, prepared) : null;
    const softClamp = template ? await softClampRegionsOf(record, template) : undefined;
    const shown = applyPoseGuard(record, prepared, pick, regionName, raw, freeBox, poseCtx, softClamp);
    return { kind: 'free', box: { width: freeBox.width, height: freeBox.height }, current: inBox(shown, { width: freeBox.width, height: freeBox.height }), placement: freeBox };
  }
  // Ordinary parts and widened clothes: the box they are redrawn in (the template's, or the widened one), and its outline.
  const shown = pick === ORIGINAL_VERSION ? laidOutOriginal(prepared, regionName) : await versionInCurrentBox(record, prepared, pick, regionName, 1);
  return { kind: 'part', box, outline: redrawn, current: inBox(shown, box) };
}

/** 下载这个部件: what the part shows now, in the box an upload goes into; twice as large while the output is. */
export async function reskinPartPicture(runId: string, regionName: string): Promise<Blob> {
  const record = await requireRun(runId);
  if (isLegacyRun(record)) throw notReady();
  const { template, prepared } = await preparedForRecord(record);
  if (!isKnownRunRegion(record, prepared, regionName)) throw notReady();
  const target = await uploadTargetOf(record, prepared, regionName), pick = record.picks[regionName] ?? ORIGINAL_VERSION;
  if (record.outputScale !== SHARP_SCALE) return pngBlob(target.current);
  // As fine as the output has it; a picture laid into a larger box (原版) has no more detail than it shows.
  if (target.kind === 'part' && pick !== ORIGINAL_VERSION) return pngBlob(await versionInCurrentBox(record, prepared, pick, regionName, SHARP_SCALE));
  const stored = pick === ORIGINAL_VERSION ? null : await versionImage(runId, pick, regionName);
  if (stored && stored.width === target.box.width && stored.height === target.box.height) {
    let sharp = await sharpVersion(record, prepared, pick, regionName);
    if (target.kind === 'free' && shouldApplyPoseGuard(record, prepared, pick, regionName)) {
      const poseCtx = await poseReferenceContextOf(record, template, prepared);
      const softClamp = await softClampRegionsOf(record, template);
      sharp = applyPoseGuard(record, prepared, pick, regionName, sharp, target.placement, poseCtx, softClamp);
    }
    return pngBlob(sharp);
  }
  return pngBlob(resizeRgba(target.current, target.box.width * SHARP_SCALE, target.box.height * SHARP_SCALE));
}

/**
 * 上传替换: the user's own picture becomes a new version of one part, where the version it replaces is (fitUpload). It is
 * recorded as a request that was received without being sent, so picking, undo, the output and the ZIP treat it like a
 * repaint. Local only.
 */
export async function uploadReskinPart(runId: string, regionName: string, file: Blob): Promise<{ record: ReskinRunRecord; notes: UploadNote[] }> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    if (isLegacyRun(record)) throw notReady();
    const prepared = await editablePrepared(record);
    if (!isKnownRunRegion(record, prepared, regionName)) throw notReady();
    active.add(runId);
    try {
      const picture = decodePng(await bytesOf(await normalizeUpload(file)));
      const target = await uploadTargetOf(record, prepared, regionName);
      const fitted = fitUpload({ picture, box: target.box, outline: target.kind === 'part' ? target.outline : null, current: target.current, scale: record.outputScale === SHARP_SCALE ? SHARP_SCALE : 1 });
      const index = record.requests.length, group = Math.max(0, ...record.requests.map((request) => request.group)) + 1, { width, height } = target.box;
      const plan: SheetPlan = { sheetIndex: -1, width, height, scale: 1, backgroundColor: '#000000', slots: [{ regionName, x: 0, y: 0, width, height }], detailLossWarning: false };
      const request: ReskinRequest = {
        ...newRequest(target.kind === 'weapon' ? 'weapon' : 'repaint', group, plan, ''), status: 'received', uploaded: true,
        ...(target.kind === 'free' ? { partMode: 'free' as const, freeParts: { [regionName]: target.placement } } : target.kind === 'part' ? requestOutlineMeta(record, prepared, [regionName]) : {}),
      };
      if (target.kind === 'weapon') request.weapon = { placement: target.placement, touchesEdge: false, fitted: true };
      if (target.kind === 'head') { request.heads = true; request.headFit = target.headFit; }
      record.requests.push(request);
      const versionKey = blobKey.version(runId, index, regionName), detailKey = blobKey.upload(runId, index);
      await persistBlob(versionKey, pngBlob(fitted.image)); imageCache.set(versionKey, fitted.image);
      await persistBlob(detailKey, pngBlob(fitted.detail)); imageCache.set(detailKey, fitted.detail);
      record.lastRepaint = beginRepaint(record.picks, [regionName], group);
      record.picks = pickRequest(record.picks, index, [regionName]);
      record.errorCode = null;
      await rebuildPage(record, prepared); await persistRun(record);
      if (record.requests[index].status !== 'received') throw new Error('RESKIN_UPLOAD_NOT_USED');
      return { record, notes: fitted.notes };
    } finally { releaseRun(runId); }
  });
}

/** Alignment metadata for pasting an exploded piece into one target Spine slot. */
export type ReskinPasteTargetInfo = {
  regionName: string;
  /** 'head' = head roomy box; 'weapon' = reshapable weapon; 'free' = expandable mesh/region; 'locked' = linked mesh fixed to original box. */
  kind: 'head' | 'weapon' | 'free' | 'locked';
  /** Template original image (exact origW × origH, at (0,0)..(origW,origH) in template-original pixel coordinates). */
  original: RgbaImage;
  /** Currently displayed image for this slot and its placement in 1x template-original pixel coordinates. */
  current: RgbaImage;
  currentPlacement: PartPlacement;
  /** Alignment workspace box in 1x template-original pixel coordinates. */
  workspaceBox: PartPlacement;
  /** True when the slot supports keeping the pasted piece's silhouette beyond the template outline. */
  canKeepSilhouette: boolean;
};

/** Decodes a standalone exploded sheet Blob (transparent or raw) into RGBA pixels for slicing. */
export async function decodeExplodedSheet(blob: Blob): Promise<RgbaImage> {
  return decodeResult(blob);
}

/** Packages sliced exploded pieces as individual transparent PNGs inside a downloadable ZIP archive. */
export function buildExplodedPiecesZip(pieces: readonly ExplodedPiece[]): Blob {
  const files: Record<string, [Uint8Array, { level: 0 }]> = {};
  for (const piece of pieces) {
    const name = `piece-${String(piece.id).padStart(2, '0')}.png`;
    files[name] = [encodeBrowserRgbaPng(piece.image), { level: 0 }];
  }
  return new Blob([zipSync(files) as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
}

async function resolvePasteTarget(record: ReskinRunRecord, template: StaticTemplate, prepared: PreparedReskin, regionName: string): Promise<ReskinPasteTargetInfo> {
  const original = prepared.templateOriginals.get(regionName)!;
  const pick = record.picks[regionName] ?? ORIGINAL_VERSION;
  const request = pick === ORIGINAL_VERSION ? null : record.requests[pick];
  const headBox = prepared.heads.get(regionName);
  if (headBox) {
    let current = original;
    let currentPlacement = boxOfImage(original);
    if (pick !== ORIGINAL_VERSION) {
      if (request?.heads === true) {
        const placed = await placedHead(record, prepared, template, pick, regionName);
        current = placed.image;
        currentPlacement = placed.widened.placement;
      } else {
        current = await versionImage(record.runId, pick, regionName);
        currentPlacement = boxOfImage(original);
      }
    }
    return { regionName, kind: 'head', original, current, currentPlacement, workspaceBox: headBox, canKeepSilhouette: true };
  }
  const target = await weaponTargetOf(template);
  if (target?.regionName === regionName) {
    let current = original;
    let currentPlacement = boxOfImage(original);
    if (pick !== ORIGINAL_VERSION) {
      if (request?.kind === 'weapon' && request.weapon) {
        const { image, fit } = await weaponFitOf(record, prepared, (await spineFilesOf(template)).skeletonBytes, target, pick);
        const at = fit(record.weaponLength ?? 100, 0);
        current = image;
        currentPlacement = at.placement;
      } else {
        current = await versionImage(record.runId, pick, regionName);
      }
    }
    const workspaceBox = pasteWorkspaceBox(original, { minBox: currentPlacement, canExpand: true, roomRatio: 0.7 });
    return { regionName, kind: 'weapon', original, current, currentPlacement, workspaceBox, canKeepSilhouette: true };
  }
  const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
  const canExpand = partUses(doc, regionName).length > 0;
  let current = original;
  let currentPlacement = boxOfImage(original);
  if (pick !== ORIGINAL_VERSION) {
    const freeBox = request?.freeParts?.[regionName];
    if (freeBox) {
      current = await versionImage(record.runId, pick, regionName);
      currentPlacement = freeBox;
    } else if (prepared.widened.get(regionName)) {
      current = await versionInCurrentBox(record, prepared, pick, regionName, 1);
      currentPlacement = prepared.widened.get(regionName)!.placement;
    } else {
      current = await versionInCurrentBox(record, prepared, pick, regionName, 1);
    }
  }
  const workspaceBox = pasteWorkspaceBox(original, { minBox: canExpand ? currentPlacement : null, canExpand });
  return { regionName, kind: canExpand ? 'free' : 'locked', original, current, currentPlacement, workspaceBox, canKeepSilhouette: canExpand };
}

/** Loads original/current images and workspace box for aligning an exploded piece onto `regionName`. */
export async function getReskinPasteTarget(runId: string, regionName: string): Promise<ReskinPasteTargetInfo> {
  const record = await requireRun(runId);
  const allowed = record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'));
  if (isLegacyRun(record) || !allowed) throw notReady();
  const { template, prepared } = await preparedForRecord(record);
  if (!prepared.originals.has(regionName)) throw notReady();
  return resolvePasteTarget(record, template, prepared, regionName);
}

/**
 * Pastes a cutout piece from a standalone exploded sheet directly onto one Spine template slot using the user's
 * scale/rotation/offset/flip transform. Expands non-linked meshes/regions cleanly when `clipToTemplate` is false,
 * writes both 1x and 2x detail blobs, rebuilds the preview/skeleton immediately, and records an undoable local version.
 */
export async function pasteExplodedPart(
  runId: string,
  input: { regionName: string; piece: RgbaImage; transform: PasteTransform; clipToTemplate?: boolean },
): Promise<ReskinRunRecord> {
  const { regionName, piece, transform, clipToTemplate = false } = input;
  const record = await requireRun(runId);
  const allowed = record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'));
  if (active.has(runId) || isLegacyRun(record) || !allowed) throw notReady();
  active.add(runId);
  try {
    const { template, prepared } = await preparedForRecord(record);
    if (!prepared.originals.has(regionName)) throw notReady();
    const target = await resolvePasteTarget(record, template, prepared, regionName);
    const index = record.requests.length;
    const group = Math.max(0, ...record.requests.map((request) => request.group)) + 1;
    let image1x: RgbaImage;
    let detail2x: RgbaImage;
    let request: ReskinRequest;

    if (target.kind === 'head') {
      const box = target.workspaceBox;
      image1x = composePieceIntoBox(piece, box, transform, 1);
      detail2x = composePieceIntoBox(piece, box, transform, SHARP_SCALE);
      if (clipToTemplate) {
        const mask = layInto(target.original, box);
        clipImageToOutline(image1x, mask);
        clipImageToOutline(detail2x, mask);
      }
      if (!opaqueBoundsOf(image1x, 4)) throw new Error(clipToTemplate ? 'RESKIN_UPLOAD_OUTSIDE' : 'RESKIN_UPLOAD_EMPTY');
      const plan: SheetPlan = { sheetIndex: -1, width: box.width, height: box.height, scale: 1, backgroundColor: '#000000', slots: [{ regionName, x: 0, y: 0, width: box.width, height: box.height }], detailLossWarning: false };
      request = { ...newRequest('repaint', group, plan, ''), status: 'received', uploaded: true, fromExploded: true, heads: true, headFit: null };
      if (prepared.heads.size === 1) { record.headSize = 100; record.headRise = 0; record.headTurn = 0; }
    } else if (target.kind === 'weapon' && !clipToTemplate) {
      const raw1x = composePieceIntoBox(piece, target.workspaceBox, transform, 1);
      const tight = tightPastePlacement(raw1x, target.workspaceBox, 2);
      if (!tight) throw new Error('RESKIN_UPLOAD_EMPTY');
      image1x = composePieceIntoBox(piece, tight, transform, 1);
      detail2x = composePieceIntoBox(piece, tight, transform, SHARP_SCALE);
      const plan: SheetPlan = { sheetIndex: -1, width: tight.width, height: tight.height, scale: 1, backgroundColor: '#000000', slots: [{ regionName, x: 0, y: 0, width: tight.width, height: tight.height }], detailLossWarning: false };
      request = {
        ...newRequest('weapon', group, plan, ''),
        status: 'received', uploaded: true, fromExploded: true,
        weapon: { placement: tight, touchesEdge: false, fitted: true },
      };
      record.weaponLength = 100;
      record.weaponTurn = 0;
    } else if (target.kind === 'free' && !clipToTemplate) {
      const raw1x = composePieceIntoBox(piece, target.workspaceBox, transform, 1);
      const tight = tightPastePlacement(raw1x, target.workspaceBox, 2);
      if (!tight) throw new Error('RESKIN_UPLOAD_EMPTY');
      image1x = composePieceIntoBox(piece, tight, transform, 1);
      detail2x = composePieceIntoBox(piece, tight, transform, SHARP_SCALE);
      const plan: SheetPlan = { sheetIndex: -1, width: tight.width, height: tight.height, scale: 1, backgroundColor: '#000000', slots: [{ regionName, x: 0, y: 0, width: tight.width, height: tight.height }], detailLossWarning: false };
      request = {
        ...newRequest('repaint', group, plan, ''),
        status: 'received', uploaded: true, fromExploded: true,
        partMode: 'free',
        freeParts: { [regionName]: tight },
      };
    } else {
      const widened = target.kind !== 'locked' ? prepared.widened.get(regionName) : undefined;
      const box = widened?.placement ?? boxOfImage(target.original);
      const outline = widened?.image ?? target.original;
      image1x = composePieceIntoBox(piece, box, transform, 1);
      detail2x = composePieceIntoBox(piece, box, transform, SHARP_SCALE);
      if (clipToTemplate) {
        clipImageToOutline(image1x, outline);
        clipImageToOutline(detail2x, outline);
      }
      if (!opaqueBoundsOf(image1x, 4)) throw new Error(clipToTemplate ? 'RESKIN_UPLOAD_OUTSIDE' : 'RESKIN_UPLOAD_EMPTY');
      const plan: SheetPlan = { sheetIndex: -1, width: box.width, height: box.height, scale: 1, backgroundColor: '#000000', slots: [{ regionName, x: 0, y: 0, width: box.width, height: box.height }], detailLossWarning: false };
      request = {
        ...newRequest('repaint', group, plan, ''),
        status: 'received', uploaded: true, fromExploded: true,
        ...requestOutlineMeta(record, prepared, [regionName]),
      };
    }

    record.requests.push(request);
    const versionKey = blobKey.version(runId, index, regionName), detailKey = blobKey.upload(runId, index);
    await persistBlob(versionKey, pngBlob(image1x)); imageCache.set(versionKey, image1x);
    await persistBlob(detailKey, pngBlob(detail2x)); imageCache.set(detailKey, detail2x);
    record.lastRepaint = beginRepaint(record.picks, [regionName], group);
    record.picks = pickRequest(record.picks, index, [regionName]);
    record.errorCode = null;
    await rebuildPage(record, prepared);
    await persistRun(record);
    if (record.requests[index].status !== 'received') throw new Error('RESKIN_UPLOAD_NOT_USED');
    return record;
  } finally {
    releaseRun(runId);
  }
}

/**
 * 隐藏此部件: stores a fully transparent local version so unwanted template armor/accessories vanish cleanly
 * without Photoshop or paid image requests. Reversible via 撤销 or version buttons.
 */
export async function hideReskinPart(runId: string, regionName: string): Promise<ReskinRunRecord> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    if (isLegacyRun(record)) throw notReady();
    const prepared = await editablePrepared(record);
    if (!isKnownRunRegion(record, prepared, regionName)) throw notReady();
    active.add(runId);
    try {
      const target = await uploadTargetOf(record, prepared, regionName);
      const { width, height } = target.box;
      const blank = createImage(width, height);
      const detail = record.outputScale === SHARP_SCALE ? createImage(width * SHARP_SCALE, height * SHARP_SCALE) : blank;
      const index = record.requests.length, group = Math.max(0, ...record.requests.map((request) => request.group)) + 1;
      const plan: SheetPlan = { sheetIndex: -1, width, height, scale: 1, backgroundColor: '#000000', slots: [{ regionName, x: 0, y: 0, width, height }], detailLossWarning: false };
      const request: ReskinRequest = {
        ...newRequest(target.kind === 'weapon' ? 'weapon' : 'repaint', group, plan, ''), status: 'received', uploaded: true, hidden: true,
        ...(target.kind === 'free' ? { partMode: 'free' as const, freeParts: { [regionName]: target.placement } } : target.kind === 'part' ? requestOutlineMeta(record, prepared, [regionName]) : {}),
      };
      if (target.kind === 'weapon') request.weapon = { placement: target.placement, touchesEdge: false, fitted: true };
      if (target.kind === 'head') { request.heads = true; request.headFit = target.headFit; }
      record.requests.push(request);
      const versionKey = blobKey.version(runId, index, regionName), detailKey = blobKey.upload(runId, index);
      await persistBlob(versionKey, pngBlob(blank)); imageCache.set(versionKey, blank);
      await persistBlob(detailKey, pngBlob(detail)); imageCache.set(detailKey, detail);
      record.lastRepaint = beginRepaint(record.picks, [regionName], group);
      record.picks = pickRequest(record.picks, index, [regionName]);
      record.errorCode = null;
      await rebuildPage(record, prepared); await persistRun(record);
      if (record.requests[index].status !== 'received') throw new Error('RESKIN_UPLOAD_NOT_USED');
      return record;
    } finally { releaseRun(runId); }
  });
}

/**
 * 直接替换整张部件版结果 (② ③): cuts a locally uploaded parts-sheet image by the same layout as sheet `sheetPosition`,
 * records all parts as a new undoable uploaded repaint version, and rebuilds the page/preview. Sends nothing.
 */
export async function uploadReskinSheet(runId: string, sheetPosition: number, file: Blob): Promise<ReskinRunRecord> {
  const initial = await requireRun(runId);
  if (isLegacyRun(initial)) throw notReady();
  await editablePrepared(initial);
  const picture = await normalizeUpload(file);
  const decoded = decodePng(await bytesOf(picture));
  let hasOpaque = false;
  for (let i = 3; i < decoded.rgba.length; i += 4) if (decoded.rgba[i] > 10) { hasOpaque = true; break; }
  if (!hasOpaque) throw new Error('RESKIN_UPLOAD_EMPTY');
  const record = await requireRun(runId);
  if (isLegacyRun(record)) throw notReady();
  const prepared = await editablePrepared(record);
  const sheetGroup = activeCompletedGroup(record);
  const sheetReq = record.requests.filter((request) => request.kind === 'sheet' && request.group === sheetGroup)[sheetPosition];
  if (!sheetReq) throw notReady();
  active.add(runId);
  try {
    const group = Math.max(0, ...record.requests.map((request) => request.group)) + 1;
    const index = record.requests.length;
    const request: ReskinRequest = {
      ...newRequest('repaint', group, structuredClone(sheetReq.plan), ''),
      status: 'pending',
      uploaded: true,
      fromStep: true,
      ...(sheetReq.heads ? { heads: true } : {}),
      ...(sheetReq.partMode ? { partMode: sheetReq.partMode } : {}),
      ...(sheetReq.freeParts ? { freeParts: structuredClone(sheetReq.freeParts) } : {}),
      ...(sheetReq.placements ? { placements: structuredClone(sheetReq.placements) } : {}),
      ...(sheetReq.widenLimits ? { widenLimits: { ...sheetReq.widenLimits } } : {}),
      ...(sheetReq.dualDomainKind ? {
        dualDomainKind: sheetReq.dualDomainKind,
        dualDomainSheetIndex: sheetReq.dualDomainSheetIndex,
        ...(sheetReq.producedRegions ? { producedRegions: [...sheetReq.producedRegions] } : {}),
      } : {}),
    };
    record.requests.push(request);
    await persistBlob(blobKey.result(runId, index), picture);
    await applyResult(record, index, prepared);
    const regions = regionsOf(request);
    record.lastRepaint = beginRepaint(record.picks, regions, group);
    record.picks = pickRequest(record.picks, index, regions);
    record.errorCode = null;
    await rebuildPage(record, prepared);
    await persistRun(record);
    return record;
  } finally { releaseRun(runId); }
}

/** 武器大小 (30–300 % of the automatic size) and 武器旋转 (−180…180° clockwise), both in steps of 5 and about the grip. Local only. */
export async function setReskinWeapon(runId: string, change: { size?: number; turn?: number }): Promise<ReskinRunRecord> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    const prepared = await editablePrepared(record);
    active.add(runId);
    try {
      if (change.size !== undefined) record.weaponLength = Math.min(300, Math.max(30, Math.round(change.size / 5) * 5));
      if (change.turn !== undefined) record.weaponTurn = Math.min(180, Math.max(-180, Math.round(change.turn / 5) * 5));
      await rebuildPage(record, prepared); await persistRun(record);
      return record;
    } finally { releaseRun(runId); }
  });
}

/** Where the new-shape weapon in use goes at any size and turn, so the preview can follow the sliders at once; null while the weapon has the template's shape. */
export async function weaponPlacesOf(runId: string): Promise<((size: number, turn: number) => FixedImagePlace[]) | null> {
  const record = await requireRun(runId), index = Object.values(record.picks).find((pick) => pick !== ORIGINAL_VERSION && record.requests[pick]?.kind === 'weapon' && record.requests[pick].weapon);
  if (index === undefined) return null;
  const { template, prepared } = await preparedForRecord(record), target = await weaponTargetOf(template);
  if (!target) return null;
  const { skeletonBytes } = await spineFilesOf(template), doc = readSkel(skeletonBytes), original = prepared.templateOriginals.get(target.regionName)!, { fit } = await weaponFitOf(record, prepared, skeletonBytes, target, index);
  const output = await outputOf(runId);
  const liveDoc = output ? readSkel(output.skeleton) : doc;
  const slotShift = Math.max(0, liveDoc.slots.length - doc.slots.length);
  const skinShift = Math.max(0, liveDoc.skins.length - doc.skins.length);
  return (size, turn) => {
    const at = fit(size, turn);
    return weaponRegions(doc, target, original, at.placement, at.turn).map(({ x, y, rotation, width, height }, use) => ({
      skin: target.uses[use].skin + skinShift, slot: target.uses[use].slot + slotShift, attachment: target.uses[use].attachment, x, y, rotation, width, height,
    }));
  };
}

type Affine2x3 = [number, number, number, number, number, number];

function mulAffine2x3([a0, b0, c0, d0, e0, f0]: Affine2x3, [a1, b1, c1, d1, e1, f1]: Affine2x3): Affine2x3 {
  return [
    a0 * a1 + b0 * d1,
    a0 * b1 + b0 * e1,
    a0 * c1 + b0 * f1 + c0,
    d0 * a1 + e0 * d1,
    d0 * b1 + e0 * e1,
    d0 * c1 + e0 * f1 + f0,
  ];
}

function invAffine2x3([a, b, c, d, e, f]: Affine2x3): Affine2x3 | null {
  const det = a * e - b * d;
  if (!Number.isFinite(det) || Math.abs(det) < 1e-8) return null;
  return [
    e / det,
    -b / det,
    (b * f - c * e) / det,
    -d / det,
    a / det,
    (c * d - a * f) / det,
  ];
}

function headSliderAffine(chin: [number, number], height: number, size: number, rise: number, turnInImg: number): Affine2x3 {
  const by = size / 100;
  const vy = -(height * rise) / 100;
  const rad = (turnInImg * Math.PI) / 180;
  const cos = Math.cos(rad), sin = Math.sin(rad);
  const a = by * cos, b = -by * sin;
  const d = by * sin, e = by * cos;
  return [
    a, b, chin[0] - a * chin[0] - b * chin[1],
    d, e, chin[1] + vy - d * chin[0] - e * chin[1],
  ];
}

/** Live bone-local delta transforms for adjustable head attachments (`region` and `mesh`) so preview follows sliders at 60fps while dragging. */
export async function headPlacesOf(runId: string): Promise<((size: number, rise: number, turn: number) => SlotLocalTransform[] | null) | null> {
  const record = await requireRun(runId);
  const { template, prepared } = await preparedForRecord(record);
  const pickedHeads = [...prepared.heads.keys()].filter((regionName) => {
    const pick = record.picks[regionName] ?? ORIGINAL_VERSION;
    return pick !== ORIGINAL_VERSION && record.requests[pick]?.heads === true;
  });
  if (!pickedHeads.length) return null;
  const { skeletonBytes } = await spineFilesOf(template);
  const doc = readSkel(skeletonBytes);
  for (const regionName of pickedHeads) decoupleLinkedMeshes(doc, regionName);
  const output = await outputOf(runId);
  const liveDoc = output ? readSkel(output.skeleton) : doc;
  const slotShift = Math.max(0, liveDoc.slots.length - doc.slots.length);
  const baseSize = record.headSize ?? 100, baseRise = record.headRise ?? 0, baseTurn = record.headTurn ?? 0;

  type PreparedHeadUse = {
    slot: number;
    attachment: string;
    chin: [number, number];
    height: number;
    mirrored: boolean;
    invBase: Affine2x3;
    imgToBone: Affine2x3;
    boneToImg: Affine2x3;
  };
  const uses: PreparedHeadUse[] = [];
  const seen = new Set<string>();
  for (const regionName of pickedHeads) {
    const original = prepared.templateOriginals.get(regionName)!;
    const gauge = headGauge(template, doc, regionName, original);
    const chin: [number, number] = gauge?.chin ?? [original.width / 2, original.height];
    const height = original.height;
    const mirrored = isHeadMirrored(doc, regionName, original);
    const invBase = invAffine2x3(headSliderAffine(chin, height, baseSize, baseRise, mirrored ? -baseTurn : baseTurn));
    if (!invBase) continue;
    for (const [skinIndex, skin] of doc.skins.entries()) {
      for (const group of skin.slots) {
        for (const entry of group.entries) {
          const att = entry.attachment;
          if ((att.type !== 'region' && att.type !== 'mesh') || attachmentPath(doc, entry.key, att) !== regionName) continue;
          const entryKey = refString(doc, entry.key);
          const runtimeAttName = attachmentName(doc, entry.key, att);
          if (!entryKey || !runtimeAttName) continue;
          const liveSlot = group.slot + slotShift;
          const dedup = `${liveSlot}\0${runtimeAttName}`;
          if (seen.has(dedup)) continue;
          const imgToBone = weaponImageAffine(doc, { skin: skinIndex, slot: group.slot, attachment: entryKey, kind: att.type }, original) as Affine2x3;
          const boneToImg = invAffine2x3(imgToBone);
          if (!boneToImg) continue;
          seen.add(dedup);
          uses.push({ slot: liveSlot, attachment: runtimeAttName, chin, height, mirrored, invBase, imgToBone, boneToImg });
        }
      }
    }
  }
  if (!uses.length) return null;
  return (size, rise, turn) => {
    if (size === baseSize && rise === baseRise && turn === baseTurn) return null;
    return uses.map((use) => {
      const draft = headSliderAffine(use.chin, use.height, size, rise, use.mirrored ? -turn : turn);
      const deltaImg = mulAffine2x3(draft, use.invBase);
      const affine = mulAffine2x3(use.imgToBone, mulAffine2x3(deltaImg, use.boneToImg));
      return { slot: use.slot, attachment: use.attachment, affine };
    });
  };
}

/** 头部大小 (60–160 % in steps of 5), 头部高低 (−30…30 % of the template head's height, upwards) and 头部旋转 (−45…45° clockwise), on top of the automatic fit. Local only. */
export async function setReskinHead(runId: string, change: { size?: number; rise?: number; turn?: number }): Promise<ReskinRunRecord> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    const prepared = await editablePrepared(record);
    active.add(runId);
    try {
      if (change.size !== undefined) record.headSize = Math.min(160, Math.max(60, Math.round(change.size / 5) * 5));
      if (change.rise !== undefined) record.headRise = Math.min(30, Math.max(-30, Math.round(change.rise)));
      if (change.turn !== undefined) record.headTurn = Math.min(45, Math.max(-45, Math.round(change.turn)));
      await rebuildPage(record, prepared); await persistRun(record);
      return record;
    } finally { releaseRun(runId); }
  });
}

function partExpansionOf(record: ReskinRunRecord, prepared: PreparedReskin, doc: ReturnType<typeof readSkel>, regionName: string, current: number): ReskinPartExpansion {
  if (prepared.heads.has(regionName)) return { canExpand: false, source: 'none', limit: 0, fill: false, reason: 'head' };
  if (current !== ORIGINAL_VERSION && record.requests[current]?.kind === 'weapon') return { canExpand: false, source: 'none', limit: 0, fill: false, reason: 'weapon' };
  if (current !== ORIGINAL_VERSION && record.requests[current]?.freeParts?.[regionName]) return { canExpand: false, source: 'none', limit: 0, fill: false, reason: 'free' };
  if (!partUses(doc, regionName).length) return { canExpand: false, source: 'none', limit: 0, fill: false, reason: 'linked' };
  const override = record.partWiden?.[regionName];
  if (override) return override.limit <= 0 ? { canExpand: true, source: 'none', limit: 0, fill: false } : { canExpand: true, source: 'part', limit: override.limit, fill: Boolean(override.fill) };
  if (record.widen?.enabled && regionName in record.widen.parts) {
    return record.widen.mode === 'even'
      ? { canExpand: true, source: 'even', limit: record.widen.limit ?? EVEN_GROWTH, fill: false }
      : { canExpand: true, source: 'pose', limit: record.widen.limit ?? GROWTH_LIMIT, fill: false };
  }
  return { canExpand: true, source: 'none', limit: 0, fill: false };
}

/**
 * Per-part mesh expansion after generation (② ③): 0 = template outline (overriding any step ① widening on that part),
 * 0.01–1 = uniform all-round growth of √(width·height) from the template original. `fill = false` (default) leaves newly
 * expanded space transparent; `fill = true` fills it with smoothed edge colours. Local only: sends nothing.
 */
export async function setReskinPartWiden(runId: string, regionName: string, change: { limit?: number; fill?: boolean }): Promise<ReskinRunRecord> {
  const record = await requireRun(runId);
  const currentPrepared = await editablePrepared(record);
  if (!currentPrepared.originals.has(regionName)) throw notReady();
  const template = await templateOf(record), doc = readSkel((await spineFilesOf(template)).skeletonBytes);
  const state = partExpansionOf(record, currentPrepared, doc, regionName, record.picks[regionName] ?? ORIGINAL_VERSION);
  if (!state.canExpand) throw new Error(state.reason === 'linked' ? 'RESKIN_WIDEN_UNSUPPORTED' : 'RESKIN_RUN_NOT_READY');
  const nextLimit = change.limit === undefined ? state.limit : (!Number.isFinite(change.limit) || Math.round(change.limit * 100) <= 0 ? 0 : clampGrowth(change.limit));
  const nextFill = nextLimit <= 0 ? false : Boolean(change.fill ?? (state.source === 'part' ? state.fill : false));
  const same = (state.source === 'none' && nextLimit === 0) || (state.source === 'part' && state.limit === nextLimit && state.fill === nextFill);
  if (same) return record;
  const previous = record.partWiden ? { ...record.partWiden } : undefined;
  const nextMap: Record<string, ReskinPartWiden> = { ...(record.partWiden ?? {}) };
  const stepOneHas = Boolean(record.widen?.enabled && regionName in record.widen.parts);
  if (nextLimit <= 0 && !stepOneHas) delete nextMap[regionName];
  else nextMap[regionName] = nextLimit <= 0 ? { limit: 0 } : { limit: nextLimit, ...(nextFill ? { fill: true } : {}) };
  record.partWiden = Object.keys(nextMap).length ? nextMap : undefined;
  active.add(runId);
  try {
    const reference = await getBlob(blobKey.reference(runId));
    if (!reference) throw new Error('RESKIN_TEMPLATE_CHANGED');
    const prepared = await preparedOf(record, template, reference);
    await rebuildPage(record, prepared);
    return record;
  } catch (error) {
    record.partWiden = previous;
    forget(runId);
    throw error;
  } finally { releaseRun(runId); }
}

/** 成品清晰度: the output in the template's own pixels, or in twice as many each way. Also for a finished run; nothing is drawn again. Local only. */
export async function setReskinSharp(runId: string, sharp: boolean): Promise<ReskinRunRecord> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId), finished = record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'));
    if (active.has(runId) || !finished || isLegacyRun(record)) throw notReady();
    active.add(runId);
    try {
      const { template, prepared } = await preparedForRecord(record);
      if (sharp && !templateCanBeSharp(template)) throw notReady();
      record.outputScale = sharp ? SHARP_SCALE : 1;
      await rebuildPage(record, prepared);
      if (sharp && record.outputScale !== SHARP_SCALE) throw new Error('RESKIN_SHARP_FAILED');
      return record;
    } finally { releaseRun(runId); }
  });
}

/** Local pose-guard & ribbon strategy options (轮廓防膨胀 / 同姿势高保真 / 飘带处理): rebuilds output locally with 0 paid requests. */
export async function setReskinPoseOptions(
  runId: string,
  options: { poseClamp?: boolean; poseFidelityBlend?: boolean; ribbonMode?: ReskinRibbonMode; backAccessoryEnabled?: boolean },
): Promise<ReskinRunRecord> {
  const record = await requireRun(runId);
  const allowed = record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'));
  if (active.has(runId) || !allowed || isLegacyRun(record)) throw notReady();
  active.add(runId);
  try {
    const { prepared } = await preparedForRecord(record);
    if (options.poseClamp !== undefined) record.poseClamp = options.poseClamp;
    if (options.poseFidelityBlend !== undefined) record.poseFidelityBlend = options.poseFidelityBlend;
    if (options.ribbonMode !== undefined) {
      record.ribbonMode = options.ribbonMode;
      record.backAccessoryEnabled = options.ribbonMode !== 'off';
    } else if (options.backAccessoryEnabled !== undefined) {
      record.backAccessoryEnabled = options.backAccessoryEnabled;
      record.ribbonMode = options.backAccessoryEnabled ? 'auto' : 'off';
    }
    await rebuildPage(record, prepared);
    return record;
  } finally { releaseRun(runId); }
}

/** Per-slot weapon visibility override: hides chosen weapon slots across all Spine animations locally (0 paid requests). */
export async function setReskinHiddenWeaponSlots(runId: string, slotIndices: number[]): Promise<ReskinRunRecord> {
  const record = await requireRun(runId);
  const allowed = record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'));
  if (active.has(runId) || !allowed || isLegacyRun(record)) throw notReady();
  active.add(runId);
  try {
    const { template, prepared } = await preparedForRecord(record);
    const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
    const validSlots = new Set(listWeaponSlots(template, doc).map((entry) => entry.slotIndex));
    const normalized = [...new Set(slotIndices.filter((slot) => Number.isInteger(slot) && slot >= 0 && slot < doc.slots.length && (!validSlots.size || validSlots.has(slot))))].sort((a, b) => a - b);
    record.hiddenWeaponSlots = normalized.length ? normalized : undefined;
    await rebuildPage(record, prepared);
    return record;
  } finally { releaseRun(runId); }
}

/** Puts the parts of the latest repaint back to what they showed before it. Local only. */
export async function undoReskinRepaint(runId: string): Promise<ReskinRunRecord> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    const prepared = await editablePrepared(record);
    if (!record.lastRepaint) throw notReady();
    active.add(runId);
    try {
      record.picks = undoRepaint(record.picks, record.lastRepaint); record.lastRepaint = null;
      await rebuildPage(record, prepared); await persistRun(record);
      return record;
    } finally { releaseRun(runId); }
  });
}

/** Updates non-destructive metadata (`skinName`, `autoAdvance`, `stylePresetId`, `stylePrompt`) on a run without blocking parallel work. */
export async function setReskinMeta(
  runId: string,
  patch: {
    skinName?: string;
    autoAdvance?: boolean;
    stylePresetId?: ReskinStylePresetId | null;
    stylePrompt?: string | null;
  },
): Promise<ReskinRunRecord | undefined> {
  const record = await getRun(runId);
  if (!record || isDeleted(runId)) return undefined;
  if ('skinName' in patch) {
    const cleaned = normalizeSkinName(patch.skinName);
    if (cleaned) record.skinName = cleaned;
    else delete record.skinName;
  }
  if ('autoAdvance' in patch) {
    if (patch.autoAdvance) record.autoAdvance = true;
    else delete record.autoAdvance;
  }
  if ('stylePresetId' in patch) {
    const preset = normalizeReskinStylePresetId(patch.stylePresetId, 'none');
    if (preset === 'none') {
      delete record.stylePresetId;
      delete record.stylePrompt;
    } else {
      record.stylePresetId = preset;
      if (preset !== 'custom') delete record.stylePrompt;
    }
  }
  if ('stylePrompt' in patch) {
    const cleaned = sanitizeReskinStylePrompt(patch.stylePrompt);
    if (cleaned && record.stylePresetId === 'custom') record.stylePrompt = cleaned;
    else delete record.stylePrompt;
  }
  await persistRun(record);
  return record;
}

/** Cancel during the first generation stops it (what was paid for is kept, see stopFirstGeneration); during a repaint only that repaint. */
export async function cancelReskinRun(runId: string, deps: ReskinServiceDeps = defaultReskinDeps): Promise<ReskinRunRecord | undefined> {
  // Decided once, up front: a run worked on in this tab records the outcome itself, even if its loop
  // finishes while this cancel is still waiting on the Host. Writing here then would overwrite that result.
  const wasActive = active.has(runId);
  cancelRequested.add(runId);
  requestConcurrencyPool.cancelQueued(runId);
  const record = await getRun(runId);
  if (!record || ['done', 'waiting', 'failed', 'unknown', 'cancelled'].includes(record.status)) { if (!wasActive) cancelRequested.delete(runId); return record; }
  const scope = cancelScope(record.requests);
  const lastGroup = Math.max(0, ...record.requests.map((request) => request.group));
  const targets = record.requests.map((request, index) => ({ request, index }))
    .filter(({ request }) => request.status !== 'received' && (scope === 'run' || request.group === lastGroup));
  for (const { request, index } of targets) {
    if (request.operationId && !(await getBlob(blobKey.result(runId, index)))) await cancelOperation(request.operationId, projectIdOf(runId), deps);
  }
  if (wasActive) return record;
  // Not worked on in this tab (e.g. stuck after a paused receive): read it again, since a resume may have moved it on.
  const fresh = await getRun(runId);
  if (!fresh || active.has(runId) || isDeleted(runId) || !['generating', 'processing'].includes(fresh.status)) { cancelRequested.delete(runId); return fresh; }
  const indexes = new Set(targets.map(({ index }) => index));
  fresh.requests.forEach((request, index) => { if (indexes.has(index) && request.status !== 'received') request.status = 'cancelled'; });
  if (scope === 'run' && hasPaidResult(fresh.requests) && fresh.requests.some((request) => request.kind === 'sheet')) { unsendUnfinished(fresh.requests); fresh.status = 'waiting'; fresh.checkpoint = 'sheets'; fresh.errorCode = 'RESKIN_GENERATION_CANCELLED'; }
  else if (scope === 'run') { fresh.status = 'cancelled'; fresh.checkpoint = null; }
  else {
    fresh.status = fresh.checkpoint === null && fresh.requests.some((request) => request.kind === 'sheet' && request.status === 'received') ? 'done' : 'waiting';
    if (!fresh.requests.some((request) => request.group === lastGroup && request.status === 'received')) fresh.lastRepaint = null;
  }
  if (!isDeleted(runId)) await saveRun(fresh);
  cancelRequested.delete(runId);
  return fresh;
}

/** Picks up runs interrupted by a reload: receives what was already sent concurrently, skipping runs actively owned by sibling tabs. Never sends anything new. */
export async function resumePendingRuns(deps: ReskinServiceDeps = defaultReskinDeps): Promise<ReskinRunRecord[]> {
  const pending = (await listRuns()).filter((run) => ['preparing', 'generating', 'processing'].includes(run.status) && !active.has(run.runId));
  const updated: ReskinRunRecord[] = [];
  await Promise.all(pending.map(async (initial) => {
    if (isDeleted(initial.runId) || active.has(initial.runId)) return;
    if (await isRunLockedElsewhere(initial.runId)) return;
    await withRunLock(initial.runId, async () => {
      const record = await getRun(initial.runId);
      if (!record || isDeleted(record.runId) || active.has(record.runId) || !['preparing', 'generating', 'processing'].includes(record.status)) return;
      active.add(record.runId);
      try {
        if (record.status === 'preparing') { record.status = 'failed'; record.errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND'; await persistRun(record); return; }
        let loaded;
        try { loaded = await preparedForRecord(record); }
        catch (error) {
          if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') return;
          record.status = 'failed'; record.errorCode = 'RESKIN_TEMPLATE_CHANGED'; record.checkpoint = null; await persistRun(record); return;
        }
        const { prepared } = loaded;
        if (isLegacyRun(record)) { record.requests = migrateLegacyRequests(record, prepared.sheets); record.checkpoint = 'generated'; await persistRun(record); }
        if (!record.requests.length) { record.status = 'failed'; record.errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND'; await persistRun(record); return; }
        const stored = new Set<number>();
        for (let index = 0; index < record.requests.length; index += 1) if (await getBlob(blobKey.result(record.runId, index))) stored.add(index);
        const plan = resumePlan(record.requests, (index) => stored.has(index));
        const applyOne = async (index: number) => {
          await applyResult(record, index, prepared);
          const request = record.requests[index];
          // Sheet-wave results are picked when the wave finishes; a repaint's take effect at once.
          if (request.kind === 'repaint' || (request.kind === 'weapon' && !isSheetWaveGroup(record.requests, request.group) && request.weapon)) { record.picks = pickRequest(record.picks, index, regionsOf(request)); await rebuildPage(record, prepared); }
          await persistRun(record);
        };
        let stopped = false, repaintStopped = false;
        /** True when the result was no picture: a parts sheet stops the first generation, anything else is reported as before. */
        const unreadable = async (index: number): Promise<boolean> => {
          try { await applyOne(index); return false; }
          catch (error) {
            if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') throw error;
            if (errorCode(error) !== 'RESKIN_RESULT_UNREADABLE' || record.requests[index].kind !== 'sheet') throw error;
            await stopFirstGeneration(record, index, 'failed', 'RESKIN_RESULT_UNREADABLE'); return true;
          }
        };
        for (const index of plan.apply) if (!stopped) stopped = await unreadable(index);
        for (const index of stopped ? [] : plan.receive) {
          if (isDeleted(record.runId)) { stopped = true; break; }
          const outcome = await waitForRequest(record, index, deps);
          if (isDeleted(record.runId)) { stopped = true; break; }
          if (outcome.outcome === 'received') { if (await unreadable(index)) { stopped = true; break; } continue; }
          if (outcome.outcome === 'paused') { record.errorCode = 'RESKIN_RECEIVE_PAUSED'; await persistRun(record); stopped = true; break; }
          const request = record.requests[index];
          if (request.kind === 'sheet') { await stopFirstGeneration(record, index, outcome.outcome, outcome.errorCode); stopped = true; break; }
          request.status = outcome.outcome; request.errorCode = outcome.errorCode;
          // A wave's weapon request falling through just keeps the sheet version of the weapon;
          // a design or pose request that did not come back leaves the run at that step with its reason.
          if ((request.kind === 'weapon' && isSheetWaveGroup(record.requests, request.group)) || request.kind === 'design' || request.kind === 'pose' || request.kind === 'exploded') { await persistRun(record); continue; }
          repaintStopped = true; await persistRun(record);
        }
        if (stopped || isDeleted(record.runId)) return;
        for (const index of plan.unsentRepaints) { record.requests[index].status = 'failed'; record.requests[index].errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND'; repaintStopped = true; }
        for (const index of plan.unsentExploded) { record.requests[index].status = 'failed'; record.requests[index].errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND'; }
        for (const index of plan.unsentWeapons) {
          const request = record.requests[index];
          // Never sent: a repaint's weapon fails like the rest of that repaint; a sheet wave's falls back
          // to the sheet version — unless sheets are unsent too, then 开始生成 sends it with them.
          const isWaveWeapon = isSheetWaveGroup(record.requests, request.group);
          if (isWaveWeapon && plan.unsentSheets.length) continue;
          request.status = 'failed'; request.errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND';
          if (!isWaveWeapon) repaintStopped = true;
        }
        for (const index of [...plan.unsentDesigns, ...plan.unsentPoses]) { record.requests[index].status = 'failed'; record.requests[index].errorCode = 'RESKIN_INTERRUPTED_BEFORE_SEND'; }
        // At the design or pose step (either before sheets exist or during a secondary edit): wait there with its reason.
        if (record.checkpoint === 'design' || record.checkpoint === 'pose' || !record.requests.some((request) => request.kind === 'sheet')) {
          const step = record.checkpoint === 'design' || record.checkpoint === 'pose' ? record.checkpoint : (record.design != null ? 'pose' : 'design');
          const last = record.requests.filter((request) => request.kind === step).at(-1);
          record.status = 'waiting'; record.checkpoint = step;
          record.errorCode = last && last.status !== 'received' ? last.errorCode ?? 'RESKIN_FAILED' : null;
          await persistRun(record); return;
        }
        if (plan.unsentSheets.length) {
          record.status = 'waiting'; record.checkpoint = 'sheets'; record.errorCode = 'RESKIN_GENERATION_INTERRUPTED'; await persistRun(record); return;
        }
        const activeWave = latestSheetGroup(record.requests);
        const waveApplied = record.requests.some((request, index) => request.group === activeWave && request.kind === 'sheet' && Object.values(record.picks).includes(index));
        if (!Object.keys(record.picks).length || (record.checkpoint === 'generated' && !waveApplied && latestCompletedSheetGroup(record.requests) === activeWave)) {
          await finishWaveGeneration(record, prepared, activeWave); return;
        }
        if (record.status === 'processing') await rebuildPage(record, prepared);
        if (record.lastRepaint && !recentlyRepainted(record).length) record.lastRepaint = null;
        record.status = 'waiting'; record.checkpoint ??= 'generated'; record.errorCode = repaintStopped ? 'RESKIN_REPAINT_INTERRUPTED' : null;
        await persistRun(record);
      } catch (error) {
        if (isDeleted(record.runId) || errorCode(error) === 'RESKIN_RUN_DELETED') return;
        record.errorCode = errorCode(error); await persistRun(record).catch(() => undefined);
      } finally {
        const wasDeleted = isDeleted(record.runId);
        releaseRun(record.runId);
        if (!wasDeleted) updated.push(record);
      }
    });
  }));
  return updated;
}

async function originalPng(runId: string, regionName: string, image: RgbaImage): Promise<Blob> {
  const key = `${runId}:${regionName}`;
  let blob = originalPngCache.get(key);
  if (!blob) { blob = pngBlob(image); originalPngCache.set(key, blob); }
  return blob;
}

/** The run's own output: page blobs by name, plus the rewritten skeleton and atlas while a new-shape weapon is picked. */
async function outputOf(runId: string): Promise<{ skeleton: Uint8Array; atlasText: string; pages: Array<{ name: string; blob: Blob }> } | null> {
  const [skeleton, atlas, page] = await Promise.all([getBlob(blobKey.skeleton(runId)), getBlob(blobKey.atlas(runId)), getBlob(blobKey.page(runId))]);
  if (!skeleton || !atlas || !page) return null;
  const atlasText = await atlas.text();
  const pages: Array<{ name: string; blob: Blob }> = [];
  for (const [index, entry] of parseAtlasText(atlasText).pages.entries()) {
    const blob = index === 0 ? page : await getBlob(blobKey.pageAt(runId, index));
    if (!blob) return null;
    pages.push({ name: entry.name, blob });
  }
  return { skeleton: new Uint8Array(await skeleton.arrayBuffer()), atlasText, pages };
}

async function runtimeOf(runId: string, template: StaticTemplate, page: Blob | null): Promise<RuntimeOverride | null> {
  const output = await outputOf(runId);
  if (output) return { pages: Object.fromEntries(output.pages.map((entry) => [entry.name, entry.blob])), skeleton: output.skeleton, atlasText: output.atlasText };
  return page ? { pages: { [template.runtimeSets[0].pages[0].pageName]: page } } : null;
}

/** ① of a run laid out by an earlier version, nothing sent yet: laid out again the way its request will now be worded, before its cost is shown. */
async function refreshUnsentSheets(record: ReskinRunRecord, template: StaticTemplate): Promise<void> {
  const first = record.requests.findIndex((request) => request.kind === 'sheet'), rest = record.requests.slice(first);
  if (first < 0 || active.has(record.runId) || record.status !== 'waiting' || record.checkpoint !== 'sheets' || template.version !== record.templateVersion) return;
  const needsUpgrade = rest.some((request) => request.kind === 'sheet' && (!request.heads || (request.sheetLayoutRules ?? 0) < SHEET_LAYOUT_RULES));
  if (rest.some((request) => request.operationId || request.status === 'received') || !needsUpgrade) return;
  const reference = await getBlob(blobKey.reference(record.runId));
  if (!reference) return;
  active.add(record.runId);
  try {
    record.requests = record.requests.slice(0, first);
    record.widen = await widenAgain(record, template, reference);
    await layOutSheets(record, template, reference);
  } finally { releaseRun(record.runId); }
}

const refreshing = new Map<string, Promise<void>>();

/**
 * Non-destructive historical view loading rule:
 * - Completed/approved (`done`) runs that ALREADY have `outputRules >= 1` are NEVER silently recompiled on view open
 *   (users who explicitly want to recompile an older completed run call `upgradeReskinRunOutput(runId)`).
 * - Unapproved in-progress runs (`waiting` at `generated`/`preview`) automatically recompile locally (0 paid requests)
 *   whenever `OUTPUT_RULES` advances, and pre-v1 records lacking `outputRules` perform one-time initialization.
 */
async function refreshOutput(record: ReskinRunRecord, template: StaticTemplate): Promise<boolean> {
  const runId = record.runId, finished = record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'));
  if (record.status === 'done' && record.outputRules !== undefined && record.outputRules >= 1) return false;
  if (record.outputRules !== undefined && record.outputRules >= OUTPUT_RULES) return false;
  const needsHeadRefresh = record.requests.some((request) => request.heads);
  const needsPoseRefresh = record.pose != null;
  if (isLegacyRun(record) || !finished || (!needsHeadRefresh && !needsPoseRefresh) || template.version !== record.templateVersion) return false;
  let running = refreshing.get(runId);
  if (!running) {
    if (active.has(runId)) return false;
    active.add(runId);
    running = (async () => {
      try {
        await withRunLock(runId, async () => {
          const { prepared } = await preparedForRecord(record);
          if (needsHeadRefresh) {
            for (const key of [...imageCache.keys()]) if (key.startsWith(`${runId}:head:`)) imageCache.delete(key);
            for (const key of [...sharpCuts.keys()]) if (key.startsWith(`${runId}:`)) sharpCuts.delete(key);
            for (const [index, request] of record.requests.entries()) if (request.heads && request.status === 'received') for (const { regionName } of request.plan.slots) {
              const head = prepared.heads.get(regionName);
              if (!head) continue;
              const image = resizeRgba(await drawnHead(record, prepared, index, regionName), head.width, head.height), key = blobKey.version(runId, index, regionName);
              await persistBlob(key, pngBlob(image)); imageCache.set(key, image);
            }
          }
          if (!isDeleted(runId) && JSON.stringify(await getRun(runId)) === JSON.stringify(record)) {
            if (needsPoseRefresh && record.widen && !record.widen.idle) {
              try {
                const frame = await cachedPoseFrame(template, readSkel((await spineFilesOf(template)).skeletonBytes));
                record.widen = { ...record.widen, idle: { animation: frame.animation, bones: frame.bones, active: frame.active } };
              } catch { /* rebuildPage continues without refreshed idle */ }
            }
            await rebuildPage(record, prepared);
          }
        });
      } catch (error) { if (!isDeleted(runId) && errorCode(error) !== 'RESKIN_RUN_DELETED') console.warn('reskin: output not refreshed', error); } finally { releaseRun(runId); refreshing.delete(runId); }
    })();
    refreshing.set(runId, running);
  }
  await running;
  return true;
}

/** Explicit opt-in upgrade action to recompile an older run's output under the current `OUTPUT_RULES` without silent view-load mutation. */
export async function upgradeReskinRunOutput(runId: string): Promise<ReskinRunRecord> {
  return runExclusiveMutation(runId, async () => {
    const record = await requireRun(runId);
    const finished = record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'));
    if (isLegacyRun(record) || !finished) throw notReady();
    active.add(runId);
    try {
      const { prepared } = await preparedForRecord(record);
      await rebuildPage(record, prepared);
      await persistRun(record);
      return record;
    } finally { releaseRun(runId); }
  });
}

/** Captures a weaponless idle frame of the current reskinned runtime aligned pixel-for-pixel with `frame.worldToImage` for local pose auditing. */
async function captureReskinnedIdleFrame(
  template: StaticTemplate,
  runtimeOverride: RuntimeOverride,
  frame: PoseFrame,
  weaponSlotNames: ReadonlySet<string>,
): Promise<RgbaImage> {
  return webglComputeMutex.run(async () => {
    const loaded = await loadTemplateRuntime(template, template.runtimeSets[0].runtimeSetId, undefined, runtimeOverride);
    const { width, height } = frame.guide;
    const renderer = getSharedOffscreenRenderer(width, height);
    let spine: ReturnType<typeof loaded.createSpine> | null = null;
    let renderTexture: PIXI.RenderTexture | null = null;
    try {
      spine = loaded.createSpine();
      renderTexture = PIXI.RenderTexture.create({ width, height, resolution: 1 });
      spine.autoUpdate = false;
      spine.state.clearTracks();
      spine.skeleton.setToSetupPose();
      spine.state.setAnimation(0, frame.animation, false);
      spine.state.update(0);
      spine.state.apply(spine.skeleton);
      if (weaponSlotNames.size) {
        for (const slot of spine.skeleton.slots) {
          if (weaponSlotNames.has(slot.data.name)) slot.setAttachment(null as never);
        }
      }
      spine.skeleton.updateWorldTransform();
      spine.update(0);
      const [scale, , , , tx, ty] = frame.worldToImage;
      spine.scale.set(scale);
      spine.position.set(tx, ty);
      renderer.render(spine as unknown as PIXI.DisplayObject, { renderTexture, clear: true });
      renderer.gl.finish();
      const pixels = renderer.extract.pixels(renderTexture);
      return { width, height, rgba: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength).slice() };
    } finally {
      renderTexture?.destroy(true);
      spine?.destroy({ children: true });
      loaded.dispose();
    }
  });
}

/** Local pose-consistency audit cached per output revision so repeated view loads stay instantaneous and never send requests. */
const qaReportCache = new Map<string, { key: string; report: ReskinQaReport }>();

async function cachedQaReport(
  record: ReskinRunRecord,
  template: StaticTemplate,
  runtime: RuntimeOverride | null,
  activeRibbonStrategy: ActiveRibbonStrategy,
): Promise<ReskinQaReport | null> {
  const pickSig = Object.entries(record.picks).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join(',');
  const key = `${outputRevision.get(record.runId) ?? 0}|${record.templateVersion}|${record.outputScale ?? 1}|${activeRibbonStrategy}|${(record.hiddenWeaponSlots ?? []).join(',')}|${pickSig}`;
  const cached = qaReportCache.get(record.runId);
  if (cached?.key === key) return cached.report;
  try {
    const files = await spineFilesOf(template);
    const skeletonBytes = runtime?.skeleton ?? files.skeletonBytes;
    const atlasText = runtime?.atlasText ?? files.atlasText;
    const reskinnedRegions = new Set<string>();
    const hiddenRegions = new Set<string>(record.autoHiddenRegions ?? []);
    for (const [regionName, pick] of Object.entries(record.picks)) {
      if (pick === ORIGINAL_VERSION) continue;
      if (record.requests[pick]?.hidden === true) hiddenRegions.add(regionName);
      else reskinnedRegions.add(regionName);
    }
    const report = runReskinQaGate({
      template,
      skeletonBytes,
      atlasText,
      reskinnedRegions,
      hiddenRegions,
      rigProfile: template.custom?.rigProfile,
    });
    if (qaReportCache.size >= 40) {
      const oldest = qaReportCache.keys().next().value;
      if (oldest !== undefined) qaReportCache.delete(oldest);
    }
    qaReportCache.set(record.runId, { key, report });
    return report;
  } catch (error) {
    console.warn('reskin: QA gate evaluation skipped', error);
    return null;
  }
}
async function cachedPoseAudit(
  record: ReskinRunRecord,
  prepared: PreparedReskin,
  template: StaticTemplate,
  doc: ReturnType<typeof readSkel>,
  runtime: RuntimeOverride | null,
  poseCtx: PoseReferenceContext | null,
  activeRibbonStrategy: ActiveRibbonStrategy,
): Promise<PoseAuditReport | null> {
  if (!poseCtx || !runtime || record.pose == null) return null;
  const pickSig = Object.entries(record.picks).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join(',');
  const key = `${outputRevision.get(record.runId) ?? 0}|${record.outputRules ?? 0}|${record.pose}|${record.outputScale ?? 1}|${record.poseClamp === true}|${Boolean(record.poseFidelityBlend)}|${configuredRibbonMode(record)}|${activeRibbonStrategy}|${(record.hiddenWeaponSlots ?? []).join(',')}|${pickSig}`;
  const cached = poseAuditCache.get(record.runId);
  if (cached?.key === key) return cached.report;
  try {
    const auditHeadExtras = headExtraRegionsOfDoc(template, doc);
    const weaponSlotNames = new Set(
      weaponSlots(template, doc).map((slotIndex) => doc.slots[slotIndex]?.name).filter((name): name is string => Boolean(name)),
    );
    const hiddenRegions = new Set<string>(record.autoHiddenRegions ?? []);
    for (const [regionName, pick] of Object.entries(record.picks)) {
      if (pick !== ORIGINAL_VERSION && (
        record.requests[pick]?.hidden === true
        || isAutoSuppressedHeadExtra(record, prepared, pick, regionName, auditHeadExtras)
      )) {
        hiddenRegions.add(regionName);
      }
    }
    const renderedIdle = await captureReskinnedIdleFrame(template, runtime, poseCtx.frame, weaponSlotNames);
    const report = auditIdleAgainstPose({ renderedIdle, ctx: poseCtx, hiddenRegions });
    poseAuditCache.set(record.runId, { key, report });
    return report;
  } catch (error) {
    console.warn('reskin: local pose audit skipped', error);
    return null;
  }
}

/** Everything a step's screen shows for one run. */
export async function loadReskinRunView(runId: string): Promise<ReskinRunView> {
  let record = await requireRun(runId);
  const template = await findRunTemplate(record.templateId, record.templateVersion);
  if (!template) throw new Error('RESKIN_TEMPLATE_CHANGED');
  await refreshUnsentSheets(record, template);
  if (await refreshOutput(record, template)) record = await requireRun(runId);
  if (record.checkpoint === 'pose') { await straightenPoses(runId, template); record = await requireRun(runId); }
  const legacy = isLegacyRun(record);
  const page = (await getBlob(blobKey.page(runId))) ?? null;
  const runtime = await runtimeOf(runId, template, page);
  const doc = readSkel((await spineFilesOf(template)).skeletonBytes);
  const weaponSlotsList = listWeaponSlots(template, doc);
  const dualActive = isDualDomainWaveActive(record);
  const chains = await clothChainsOf(template, doc, !dualActive && record.pipelineVersion !== 2 && record.pose != null);
  const clothRegionSet = clothChainRegions(chains);
  const clothChainCount = chains.length;
  const dualSoftChambers = dualActive
    ? (record.dualDomain?.appendagePlan?.chambers.filter((ch) => ch.kind !== 'weapon') ?? [])
    : [];
  const ribbonMeta = record.pose != null && record.backAccessory && record.backAccessory.poseIndex === record.pose ? record.backAccessory : null;
  const hasRibbonRig = dualActive ? dualSoftChambers.length > 0 : Boolean(ribbonMeta && (ribbonMeta.strands ? ribbonMeta.strands.length > 0 : true));
  const hasBackAccessory = hasRibbonRig;
  const ribbonStrandCount = dualActive ? dualSoftChambers.length : (ribbonMeta ? (ribbonMeta.strands?.length || 1) : 0);
  const activeRibbonStrategy: ActiveRibbonStrategy = dualActive
    ? (dualSoftChambers.length > 0 ? 'ribbon-rig' : (clothChainCount > 0 ? 'cloth-chain' : 'off'))
    : (record.pose != null ? resolveRibbonMode({ record, chains, hasRibbonRig }) : 'off');
  const ribbonSlotCount = activeRibbonStrategy === 'ribbon-rig' ? ribbonStrandCount : 0;
  const ribbonSummary = { hasBackAccessory, clothChainCount, hasRibbonRig, ribbonStrandCount, activeRibbonStrategy, ribbonSlotCount };
  const shownDesign = record.design ?? (record.checkpoint === 'design' ? latestDesign(record.requests) : null);
  const designSheet = shownDesign === null ? null : (await getBlob(blobKey.result(runId, shownDesign))) ?? null;
  const poseMatchesDesign = record.pose != null && (record.requests[record.pose]?.design ?? null) === (record.design ?? null);
  const shownPose = record.checkpoint === 'pose'
    ? (poseMatchesDesign ? record.pose! : latestPose(record.requests, record.design))
    : (record.pose ?? null);
  const poseImage = shownPose === null ? null : (await poseBlob(record, shownPose)) ?? null;
  const drawn = async (kind: 'design' | 'pose') => {
    const list: Array<{ index: number; image: Blob; head: PoseHead | null; uploaded?: boolean }> = [];
    if (record.checkpoint === kind) for (const [index, request] of record.requests.entries()) {
      if (request.kind !== kind || request.status !== 'received' || (kind === 'pose' && (request.design ?? null) !== (record.design ?? null))) continue;
      const image = kind === 'pose' ? await poseBlob(record, index) : await getBlob(blobKey.result(runId, index));
      if (image) list.push({ index, image, head: request.head ?? null, ...(request.uploaded ? { uploaded: true } : {}) });
    }
    return list;
  };
  const [designs, poses] = [await drawn('design'), await drawn('pose')];
  const exploded: ReskinExplodedView[] = [];
  for (const [index, request] of record.requests.entries()) {
    if (request.kind !== 'exploded' || request.status !== 'received') continue;
    const raw = await getBlob(blobKey.result(runId, index));
    if (raw) exploded.push({ index, raw, transparent: (await getBlob(blobKey.exploded(runId, index))) ?? null, note: request.note, ...(request.uploaded ? { uploaded: true } : {}) });
  }
  const [poseTemplate, poseAiGuide] = record.pose != null || record.checkpoint === 'pose'
    ? (record.pipelineVersion === 2
      ? [await mannequinGuideOf(runId, template).catch(() => null), null]
      : await Promise.all([
        guideNoWeaponOf(runId, template).catch(() => null),
        poseAiGuideOf(runId, template).catch(() => null),
      ]))
    : [null, null];
  const shownSheetGroup = record.checkpoint === 'sheets' ? latestSheetGroup(record.requests) : activeCompletedGroup(record);
  const sheetIndexes = legacy ? Array.from({ length: record.sheetCount }, (_, index) => index)
    : record.requests.flatMap((request, index) => (request.kind === 'sheet' && request.group === shownSheetGroup ? [index] : []));
  const [originals, storedTplSheets, storedPoseSheets] = await Promise.all([
    Promise.all(sheetIndexes.map((index) => getBlob(blobKey.sheet(runId, index)))),
    Promise.all(sheetIndexes.map((index) => getBlob(sheetTemplateBlobKey(runId, index)))),
    Promise.all(sheetIndexes.map((index) => getBlob(sheetPoseBlobKey(runId, index)))),
  ]);
  const tplCompareBlobs: Array<Blob | null> = storedTplSheets.map((b) => b ?? null);
  const poseCompareBlobs: Array<Blob | null> = storedPoseSheets.map((b) => b ?? null);
  const needsLazyCompare = !legacy && sheetIndexes.some((reqIdx, pos) => {
    const req = record.requests[reqIdx];
    if (!req || req.dualDomainKind || !req.plan.slots.length) return false;
    return !tplCompareBlobs[pos] || (record.pose != null && !poseCompareBlobs[pos]);
  });
  let preloadedPrepared: PreparedReskin | null = null;
  if (needsLazyCompare) {
    try {
      preloadedPrepared = (await preparedForRecord(record)).prepared;
      const tplSlotParts = new Map<string, RgbaImage>();
      const lazyPlacements = new Map<string, PartPlacement>();
      for (const reqIdx of sheetIndexes) {
        const req = record.requests[reqIdx];
        if (!req) continue;
        for (const slot of req.plan.slots) {
          const orig = preloadedPrepared.templateOriginals.get(slot.regionName);
          if (!orig) continue;
          const box = req.freeParts?.[slot.regionName]
            ?? (req.heads && preloadedPrepared.heads.has(slot.regionName) ? preloadedPrepared.heads.get(slot.regionName)! : undefined)
            ?? req.placements?.[slot.regionName]
            ?? placementOf(preloadedPrepared, slot.regionName)
            ?? { width: orig.width, height: orig.height, offsetX: 0, offsetY: 0 };
          lazyPlacements.set(slot.regionName, box);
          tplSlotParts.set(slot.regionName, layInto(orig, box));
        }
      }
      const lazyDecomposed = record.pose != null
        ? await decomposePoseForRecord(record, template, preloadedPrepared.templateOriginals, lazyPlacements)
        : new Map<string, RgbaImage>();
      for (let pos = 0; pos < sheetIndexes.length; pos += 1) {
        const reqIdx = sheetIndexes[pos];
        const req = record.requests[reqIdx];
        if (!req || req.dualDomainKind || !req.plan.slots.length) continue;
        if (!tplCompareBlobs[pos]) {
          const blob = pngBlob(renderTransparentPartsSheet(req.plan, tplSlotParts));
          tplCompareBlobs[pos] = blob;
          await persistBlob(sheetTemplateBlobKey(runId, reqIdx), blob).catch(() => undefined);
        }
        if (record.pose != null && !poseCompareBlobs[pos] && lazyDecomposed.size > 0) {
          const blob = pngBlob(renderTransparentPartsSheet(req.plan, lazyDecomposed));
          poseCompareBlobs[pos] = blob;
          await persistBlob(sheetPoseBlobKey(runId, reqIdx), blob).catch(() => undefined);
        }
      }
    } catch { /* non-fatal on legacy or altered templates */ }
  }
  const slotLabelsMap = buildSlotLabels(
    template,
    classifyParts(template),
    undefined,
    chains.length > 0 && configuredRibbonMode(record) !== 'off' ? new Map(chains.map((c) => [c.regionName, c])) : undefined,
  );
  for (const idx of sheetIndexes) {
    for (const slot of record.requests[idx]?.plan.slots ?? []) {
      if (slot.label) slotLabelsMap.set(slot.regionName, slot.label);
    }
  }
  const slotLabels = Object.fromEntries(slotLabelsMap);
  const alignmentSlots = describeTemplateAlignmentSlots({
    template,
    doc,
    labels: slotLabelsMap,
    hasWeaponReference: Boolean(record.hasWeaponReference),
  });
  const plainSheets = () => sheetIndexes.flatMap((reqIdx, pos) => (
    originals[pos]
      ? [{
          original: originals[pos]!,
          templateOriginal: tplCompareBlobs[pos],
          poseDecomposed: poseCompareBlobs[pos],
          current: null,
          plan: legacy ? undefined : record.requests[reqIdx]?.plan,
        }]
      : []
  ));
  const editable = !legacy && record.checkpoint !== 'design' && record.checkpoint !== 'pose' && record.checkpoint !== 'sheets' && Object.keys(record.picks).length > 0;
  if (!editable) return { record, template, legacy, readOnly: legacy, page, canBeSharp: false, sheets: plainSheets(), parts: [], runtime, designSheet, poseImage, designs, poses, exploded, poseTemplate, poseAiGuide, weaponSlots: weaponSlotsList, ...ribbonSummary, poseAudit: null, qaReport: null, slotLabels, alignmentSlots };
  let prepared: PreparedReskin;
  try { prepared = preloadedPrepared ?? (await preparedForRecord(record)).prepared; }
  catch (error) {
    // The template was updated since this run: its parts may have moved, so it can be opened and downloaded, not edited.
    if (errorCode(error) !== 'RESKIN_TEMPLATE_CHANGED') throw error;
    return { record, template, legacy, readOnly: true, page, canBeSharp: false, sheets: plainSheets(), parts: [], runtime, designSheet, poseImage, designs, poses, exploded, poseTemplate, poseAiGuide, weaponSlots: weaponSlotsList, ...ribbonSummary, poseAudit: null, qaReport: null, slotLabels, alignmentSlots };
  }
  const fresh = new Set(recentlyRepainted(record));
  const reshapable = (await weaponTargetOf(template))?.regionName ?? null;
  const needsViewPoseGuard = Object.entries(record.picks).some(([regionName, index]) => shouldApplyPoseGuard(record, prepared, index, regionName));
  const poseCtx = !dualActive && record.pipelineVersion !== 2 && record.pose != null && needsViewPoseGuard
    ? await poseReferenceContextOf(record, template, prepared)
    : null;
  const softClampRegions = activeRibbonStrategy === 'cloth-chain' && clothRegionSet.size > 0 ? clothRegionSet : undefined;
  const idleActiveRegions = (() => {
    const set = new Set<string>();
    const idleName = idleAnimationOf(template);
    const idleEval = doc.animations.some((a) => a.name === idleName)
      ? evaluateAnimationPose(doc, idleName, idleReferenceTimeOf(template))
      : null;
    const activeBySlot = new Map<number, string>();
    if (idleEval) {
      for (const active of idleEval.activeSlots) activeBySlot.set(active.slot, active.attachment);
    } else {
      doc.slots.forEach((slot, sIdx) => {
        const name = refString(doc, slot.attachment);
        if (name) activeBySlot.set(sIdx, name);
      });
    }
    for (const group of doc.skins[0]?.slots ?? []) {
      const wanted = activeBySlot.get(group.slot);
      if (!wanted) continue;
      for (const entry of group.entries) {
        if (entry.attachment.type !== 'region' && entry.attachment.type !== 'mesh' && entry.attachment.type !== 'linkedmesh') continue;
        const rName = attachmentPath(doc, entry.key, entry.attachment);
        const keyStr = refString(doc, entry.attachment.name) ?? refString(doc, entry.key);
        if (rName && (keyStr === wanted || rName === wanted)) set.add(rName);
      }
    }
    return set;
  })();
  const viewGripHands = (record.partMode ?? 'template') === 'free' ? weaponGrippingHandRegionsOfDoc(template, doc) : new Set<string>();
  const viewHeadExtras = (record.partMode ?? 'template') === 'free' ? headExtraRegionsOfDoc(template, doc) : new Set<string>();
  const isPartAutoHidden = (regionName: string): boolean => {
    const cur = record.picks[regionName] ?? ORIGINAL_VERSION;
    if (cur === ORIGINAL_VERSION) return false;
    if (record.autoHiddenRegions?.includes(regionName) && record.requests[cur]?.hidden === true) return true;
    return isAutoSuppressedHeadExtra(record, prepared, cur, regionName, viewHeadExtras);
  };
  const parts: ReskinPartView[] = [];
  const orderedParts = [...prepared.parts.filter(isRedrawn)].sort((a, b) => {
    const aRank = a.lane === 'weapon' ? 3 : isPartAutoHidden(a.regionName) ? 2 : idleActiveRegions.has(a.regionName) ? 0 : 1;
    const bRank = b.lane === 'weapon' ? 3 : isPartAutoHidden(b.regionName) ? 2 : idleActiveRegions.has(b.regionName) ? 0 : 1;
    return aRank - bRank;
  });
  for (const part of orderedParts) {
    const current = record.picks[part.regionName] ?? ORIGINAL_VERSION;
    const currentFreeBox = current !== ORIGINAL_VERSION ? record.requests[current]?.freeParts?.[part.regionName] : undefined;
    const currentIsFree = Boolean(currentFreeBox);
    const autoSuppressed = isAutoSuppressedHeadExtra(record, prepared, current, part.regionName, viewHeadExtras);
    const autoHiddenFlag = isPartAutoHidden(part.regionName);
    const overridden = !currentIsFree && Boolean(record.partWiden && part.regionName in record.partWiden);
    let thumb: Blob;
    if (current === ORIGINAL_VERSION) {
      thumb = await originalPng(runId, part.regionName, prepared.templateOriginals.get(part.regionName)!);
    } else if (autoSuppressed) {
      thumb = pngBlob(createImage(32, 32));
    } else if (currentFreeBox && poseCtx && shouldApplyPoseGuard(record, prepared, current, part.regionName)) {
      const raw = await versionImage(runId, current, part.regionName);
      thumb = pngBlob(applyPoseGuard(record, prepared, current, part.regionName, raw, currentFreeBox, poseCtx, softClampRegions, viewHeadExtras));
    } else if (overridden) {
      thumb = pngBlob(await versionInCurrentBox(record, prepared, current, part.regionName, 1));
    } else {
      thumb = (await getBlob(blobKey.version(runId, current, part.regionName)))!;
    }
    const versions = versionsOf(record.requests, part.regionName);
    parts.push({
      regionName: part.regionName, lane: part.lane as 'character' | 'weapon', width: prepared.originals.get(part.regionName)!.width, height: prepared.originals.get(part.regionName)!.height,
      suspect: !autoHiddenFlag && current !== ORIGINAL_VERSION && record.requests[current].suspects.includes(part.regionName),
      current, versions, thumb, isNew: fresh.has(part.regionName),
      reshapable: part.regionName === reshapable,
      shapedVersions: versions.filter((index) => index !== ORIGINAL_VERSION && record.requests[index].kind === 'weapon'),
      freeVersions: versions.filter((index) => index !== ORIGINAL_VERSION && Boolean(record.requests[index].freeParts?.[part.regionName])),
      freeCandidate: part.lane === 'character' && isFreeShapeCandidate(template, part.regionName) && !viewGripHands.has(part.regionName) && partUses(doc, part.regionName).length > 0,
      uploadedVersions: versions.filter((index) => index !== ORIGINAL_VERSION && record.requests[index].uploaded === true && record.requests[index].hidden !== true && record.requests[index].fromExploded !== true),
      explodedPasteVersions: versions.filter((index) => index !== ORIGINAL_VERSION && record.requests[index].fromExploded === true && record.requests[index].hidden !== true),
      hiddenVersions: versions.filter((index) => index !== ORIGINAL_VERSION && record.requests[index].hidden === true),
      adjustable: current !== ORIGINAL_VERSION && record.requests[current].heads === true && prepared.heads.has(part.regionName),
      idleActive: part.lane === 'weapon' ? true : idleActiveRegions.has(part.regionName),
      ...(autoHiddenFlag ? { autoHidden: true } : {}),
      ...(clothRegionSet.has(part.regionName) ? { isClothChain: true } : {}),
      expansion: partExpansionOf(record, prepared, doc, part.regionName, current),
    });
  }
  for (const extRegion of Object.keys(record.picks).sort()) {
    if (prepared.originals.has(extRegion)) continue;
    const current = record.picks[extRegion] ?? ORIGINAL_VERSION;
    if (current === ORIGINAL_VERSION) continue;
    const thumb = await getBlob(blobKey.version(runId, current, extRegion));
    if (!thumb) continue;
    const img = await versionImage(runId, current, extRegion).catch(() => null);
    const versions = versionsOf(record.requests, extRegion).filter((index) => index !== ORIGINAL_VERSION);
    parts.push({
      regionName: extRegion,
      lane: 'character',
      width: img?.width ?? 128,
      height: img?.height ?? 128,
      suspect: record.requests[current]?.suspects.includes(extRegion) ?? false,
      current,
      versions,
      thumb,
      isNew: fresh.has(extRegion),
      reshapable: false,
      shapedVersions: [],
      freeVersions: versions,
      freeCandidate: true,
      uploadedVersions: versions.filter((index) => record.requests[index]?.uploaded === true && record.requests[index]?.hidden !== true && record.requests[index]?.fromExploded !== true),
      explodedPasteVersions: versions.filter((index) => record.requests[index]?.fromExploded === true && record.requests[index]?.hidden !== true),
      hiddenVersions: versions.filter((index) => record.requests[index]?.hidden === true),
      adjustable: false,
      ...(extRegion !== 'ext_one_piece_skirt' ? { isClothChain: true } : {}),
      expansion: { canExpand: false, source: 'none', limit: 0, fill: false, reason: 'free' },
    });
  }
  const sheetScale: 1 | 2 = record.checkpoint === 'generated' && record.outputScale === SHARP_SCALE ? SHARP_SCALE : 1;
  const sheets = await Promise.all(sheetIndexes.map(async (index, position) => ({
    original: originals[position]!,
    templateOriginal: tplCompareBlobs[position],
    poseDecomposed: poseCompareBlobs[position],
    plan: record.requests[index]?.plan,
    current: record.requests[index].dualDomainKind
      ? ((await getBlob(blobKey.result(runId, index))) ?? null)
      : pngBlob(renderSheet(record.requests[index].plan, await sheetSlotImages(record, prepared, record.requests[index].plan, sheetScale, record.requests[index], poseCtx, softClampRegions))),
  })));
  const poseAudit = await cachedPoseAudit(record, prepared, template, doc, runtime, poseCtx, activeRibbonStrategy);
  const qaReport = await cachedQaReport(record, template, runtime, activeRibbonStrategy);
  return { record, template, legacy, readOnly: false, page, canBeSharp: templateCanBeSharp(template), sheets, parts, runtime, designSheet, poseImage, designs, poses, exploded, poseTemplate, poseAiGuide, weaponSlots: weaponSlotsList, ...ribbonSummary, poseAudit, qaReport, slotLabels, alignmentSlots };
}

function uint8ToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunk) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(bytes.length, offset + chunk)));
  }
  return btoa(binary);
}

function base64ToUint8(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/** Asks the local workbench host to generate `<baseName>.spine` via Spine CLI if installed (passing unpacked `images/*.png`). Returns null gracefully otherwise. */
async function tryBuildSpineProjectOnHost(
  baseName: string,
  skelBytes: Uint8Array,
  images: ReadonlyArray<{ regionName: string; png: Uint8Array }>,
): Promise<{ fileName: string; bytes: Uint8Array } | null> {
  if (typeof fetch !== 'function') return null;
  try {
    const statusResponse = await fetch('/api/spine-project/status', { cache: 'no-store', credentials: 'same-origin' });
    if (!statusResponse.ok) return null;
    if (!statusResponse.headers.get('content-type')?.includes('application/json')) return null;
    const status = await statusResponse.json() as { available?: boolean };
    if (!status?.available) return null;

    const buildResponse = await fetch('/api/spine-project/build', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        baseName,
        skelBase64: uint8ToBase64(skelBytes),
        images: images.map((item) => ({ regionName: item.regionName, pngBase64: uint8ToBase64(item.png) })),
      }),
    });
    if (!buildResponse.ok) return null;
    const built = await buildResponse.json() as { ok?: boolean; fileName?: string; spineBase64?: string };
    if (!built?.ok || typeof built.fileName !== 'string' || typeof built.spineBase64 !== 'string') return null;
    return { fileName: built.fileName, bytes: base64ToUint8(built.spineBase64) };
  } catch {
    return null;
  }
}

async function buildSpineEditorExtras(input: {
  skeletonName: string;
  skeletonBytes: Uint8Array;
  atlasText: string;
  pages: Array<{ name: string; png: Uint8Array }>;
  outputScale: 1 | 2;
  directStraightParts?: ReadonlyMap<string, RgbaImage>;
  hiddenRegions?: ReadonlySet<string>;
  poseReference?: PoseReferenceOverlayInput | null;
}) {
  const baseName = spineProjectBaseName(input.skeletonName);
  const spineFileName = `${baseName}.spine`;
  const decodedPages = input.pages.map((entry) => ({ name: entry.name, image: decodePng(entry.png) }));
  const cleanBundle = buildCleanSingleSkinEditorBundle({
    skeletonBytes: input.skeletonBytes,
    atlasText: input.atlasText,
    pagesPma: decodedPages,
    outputScale: input.outputScale,
    directStraightParts: input.directStraightParts,
    hiddenRegions: input.hiddenRegions,
    poseReference: input.poseReference,
  });
  const editorSkelBytes = cleanBundle.editorSkelBytes;
  const isBytesSuffix = /\.skel\.bytes$/iu.test(input.skeletonName);
  const editorSkelChanged = !bytesEqual(editorSkelBytes, input.skeletonBytes);
  const editorSkel = isBytesSuffix
    ? { path: `${baseName}.skel`, bytes: editorSkelBytes }
    : editorSkelChanged
      ? { path: `${SPINE_PROJECT_DIR}/${baseName}.skel`, bytes: editorSkelBytes }
      : undefined;
  const editorSkelPath = editorSkel ? editorSkel.path : input.skeletonName;

  const images = cleanBundle.images.map(({ regionName, image }) => ({ regionName, png: encodeBrowserRgbaPng(image) }));
  const spineProject = await tryBuildSpineProjectOnHost(baseName, editorSkelBytes, images);
  const spineLauncher = buildSpineProjectHelperFiles({ baseName, editorSkelPath, spineFileName });
  return { images, ...(editorSkel ? { editorSkel } : {}), ...(spineProject ? { spineProject } : {}), spineLauncher };
}

export function isRunExportable(record: ReskinRunRecord | null | undefined): boolean {
  return Boolean(record && (record.status === 'done' || (record.status === 'waiting' && (record.checkpoint === 'generated' || record.checkpoint === 'preview'))));
}

export function reskinExportBaseName(record: Pick<ReskinRunRecord, 'templateId' | 'templateName' | 'skinName' | 'createdAt'>): string {
  const tpl = sanitizeFileSegment(record.templateName ?? record.templateId, 'spine');
  const skin = record.skinName ? `-${sanitizeFileSegment(record.skinName)}` : '';
  return `${tpl}${skin}-换皮-${record.createdAt.slice(0, 10)}`;
}

export function reskinZipFilename(record: Pick<ReskinRunRecord, 'templateId' | 'templateName' | 'skinName' | 'createdAt'>): string {
  return `${reskinExportBaseName(record)}.zip`;
}

async function collectReskinRunFiles(runId: string): Promise<{ record: ReskinRunRecord; files: Record<string, Uint8Array> }> {
  const record = await getRun(runId);
  if (!record || !isRunExportable(record)) throw new Error('RESKIN_RUN_NOT_DONE');
  const template = await findRunTemplate(record.templateId, record.templateVersion);
  if (!template) throw new Error('RESKIN_TEMPLATE_CHANGED');
  const files = await loadTemplateSpineFiles(template);
  const read = async (key: string) => bytesOf((await getBlob(key))!);
  if (isLegacyRun(record)) {
    const keys = await listBlobKeys(runId);
    const partPrefix = `${runId}:part:`;
    const pages = [{ name: files.pageName, png: await read(blobKey.page(runId)) }];
    const extras = await buildSpineEditorExtras({
      skeletonName: files.skeletonName, skeletonBytes: files.skeletonBytes,
      atlasText: files.atlasText, pages, outputScale: 1,
    });
    return {
      record,
      files: buildReskinZipFiles({
        skeletonName: files.skeletonName, skeletonBytes: files.skeletonBytes, atlasName: files.atlasName, atlasText: files.atlasText,
        pages,
        parts: await Promise.all(keys.filter((key) => key.startsWith(partPrefix)).sort().map(async (key) => ({ regionName: key.slice(partPrefix.length), png: await read(key) }))),
        ...extras,
        sheets: await Promise.all(Array.from({ length: record.sheetCount }, (_, index) => read(blobKey.sheet(runId, index)))),
        results: await Promise.all(Array.from({ length: record.sheetCount }, (_, index) => read(blobKey.result(runId, index)))),
        manifest: JSON.parse(await (await getBlob(blobKey.manifest(runId)))!.text()),
      }),
    };
  }
  const withResults: number[] = [];
  for (let index = 0; index < record.requests.length; index += 1) {
    if (record.requests[index].status === 'received' && (await getBlob(blobKey.sheet(runId, index))) && (await getBlob(blobKey.result(runId, index)))) withResults.push(index);
  }
  const picked = Object.entries(record.picks).filter(([, index]) => index !== ORIGINAL_VERSION).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const manifest = {
    schemaVersion: 'reskin-run-manifest-2', templateId: record.templateId, ...(record.templateName ? { templateName: record.templateName } : {}), ...(record.skinName ? { skinName: record.skinName } : {}), ...(record.batchId ? { batchId: record.batchId } : {}), templateVersion: record.templateVersion, createdAt: record.createdAt,
    partMode: record.partMode ?? 'template',
    referenceSha256: await workflowBlobHash((await getBlob(blobKey.reference(runId)))!), remoteModelId: record.remoteModelId, fake: record.fake,
    requests: record.requests.map((request, index) => ({
      kind: request.kind, group: request.group, note: request.note, operationId: request.operationId, finalPrompt: request.finalPrompt,
      regions: regionsOf(request), status: request.status, debugIndex: withResults.includes(index) ? withResults.indexOf(index) + 1 : null,
      ...(request.partMode ? { partMode: request.partMode } : {}),
      ...(request.freeParts ? { freeParts: Object.keys(request.freeParts) } : {}),
      ...(request.kind === 'weapon' ? { weapon: request.weapon ?? null } : {}), ...(request.heads ? { heads: true } : {}), ...(request.uploaded ? { uploaded: true } : {}),
    })),
    picks: record.picks, weaponLength: record.weaponLength ?? 100, weaponTurn: record.weaponTurn ?? 0, outputScale: record.outputScale ?? 1, head: { size: record.headSize ?? 100, rise: record.headRise ?? 0, turn: record.headTurn ?? 0 },
    ...(record.poseClamp !== undefined ? { poseClamp: record.poseClamp } : {}),
    ...(record.poseFidelityBlend ? { poseFidelityBlend: true } : {}),
    ...(record.ribbonMode ? { ribbonMode: record.ribbonMode } : {}),
    ...(record.backAccessoryEnabled !== undefined ? { backAccessoryEnabled: record.backAccessoryEnabled } : {}),
    ...(record.hiddenWeaponSlots?.length ? { hiddenWeaponSlots: record.hiddenWeaponSlots } : {}),
    ...(record.autoHiddenRegions?.length ? { autoHiddenRegions: record.autoHiddenRegions } : {}),
    widen: record.widen ? { enabled: record.widen.enabled, reason: record.widen.reason, parts: record.widen.parts, heads: record.widen.heads ?? [], mode: record.widen.mode ?? 'pose', limit: record.widen.limit ?? GROWTH_LIMIT } : null,
    ...(record.partWiden && Object.keys(record.partWiden).length ? { partWiden: record.partWiden } : {}),
    parts: picked.map(([regionName, index]) => ({ regionName, request: index, suspect: record.requests[index].suspects.includes(regionName) })),
    selfCheck: presetOf(template)?.selfCheck ?? null, warnings: record.warnings,
  };
  const output = await outputOf(runId);
  // The single parts in the pixels the pages have (and expanded/filled/pose-guarded as configured).
  const preparedForParts = await preparedForRecord(record).catch(() => null);
  const dualExportActive = isDualDomainWaveActive(record);
  const needsPoseGuardExport = !dualExportActive && record.pipelineVersion !== 2 && record.pose != null && (record.poseClamp === true || record.poseFidelityBlend === true);
  const poseCtxForExport = !dualExportActive && record.pipelineVersion !== 2 && preparedForParts && (needsPoseGuardExport || (record.pose != null && (record.partMode ?? 'template') !== 'free'))
    ? await poseReferenceContextOf(record, preparedForParts.template, preparedForParts.prepared)
    : null;
  const softClampForExport = preparedForParts && needsPoseGuardExport ? await softClampRegionsOf(record, preparedForParts.template) : undefined;
  const partScale: 1 | 2 = record.outputScale === SHARP_SCALE ? SHARP_SCALE : 1;
  const finalSkeletonBytes = output?.skeleton ?? files.skeletonBytes;
  const finalAtlasText = output?.atlasText ?? files.atlasText;
  const finalPages = output ? await Promise.all(output.pages.map(async (entry) => ({ name: entry.name, png: await bytesOf(entry.blob) }))) : [{ name: files.pageName, png: await read(blobKey.page(runId)) }];

  const exportHeadExtras = await headExtraRegionsForRecord(record, template);
  // Collect full-resolution straight-alpha part images & hidden regions so `images/` preserves 2x sharpness without PMA loss!
  const directStraightParts = new Map<string, RgbaImage>();
  const hiddenRegions = new Set<string>([
    ...(record.autoHiddenRegions ?? []),
    ...(record.dualDomain?.paperDollBundle.supersededTemplateRegions ?? []),
  ]);
  const builtParts: Array<{ regionName: string; png: Uint8Array }> = [];
  const finalAtlasRegions = parseAtlasText(finalAtlasText).pages.flatMap((p) => p.regions);
  for (const [regionName, index] of picked) {
    if (record.requests[index]?.hidden === true || (preparedForParts && isAutoSuppressedHeadExtra(record, preparedForParts.prepared, index, regionName, exportHeadExtras))) {
      hiddenRegions.add(regionName);
      builtParts.push({ regionName, png: await read(blobKey.version(runId, index, regionName)) });
      continue;
    }
    if (dualExportActive || record.requests[index]?.dualDomainKind || !preparedForParts?.prepared.originals.has(regionName)) {
      let verImg = await versionImage(runId, index, regionName);
      if (partScale === SHARP_SCALE) {
        const detail = record.requests[index]?.uploaded ? await uploadDetail(record, index) : null;
        verImg = detail && detail.width === verImg.width * SHARP_SCALE && detail.height === verImg.height * SHARP_SCALE
          ? detail
          : resizeRgba(verImg, verImg.width * SHARP_SCALE, verImg.height * SHARP_SCALE);
      }
      const atlasEntry = finalAtlasRegions.find((r) => r.name === regionName);
      const origMatch = atlasEntry?.lines.find((l) => l.trimStart().startsWith('orig:'))?.split(':')[1]?.split(',').map((v) => Number(v.trim()));
      if (!origMatch || (origMatch[0] === verImg.width && origMatch[1] === verImg.height)) {
        directStraightParts.set(regionName, verImg);
      }
      builtParts.push({ regionName, png: encodeBrowserRgbaPng(verImg) });
      continue;
    }
    if (!preparedForParts) {
      const png = await read(blobKey.version(runId, index, regionName));
      directStraightParts.set(regionName, decodePng(png));
      builtParts.push({ regionName, png });
      continue;
    }
    const isHeadPart = record.requests[index]?.heads === true && preparedForParts.prepared.heads.has(regionName);
    let img: RgbaImage;
    if (isHeadPart) {
      const headPlaced = await placedHead(record, preparedForParts.prepared, preparedForParts.template, index, regionName);
      const box = output?.skeleton ? parseAtlasText(finalAtlasText).pages.flatMap((p) => p.regions).find((r) => r.name === regionName) : null;
      if (partScale === SHARP_SCALE) {
        const drawn = (await placedHeadAtScale(record, preparedForParts.prepared, preparedForParts.template, index, regionName, SHARP_SCALE)).image;
        img = drawn;
        // Align to final atlas box if padded
        if (box && (box.packedWidth !== drawn.width || box.packedHeight !== drawn.height)) {
          img = undefined as unknown as RgbaImage; // let cleanBundle unpack exact placed head frame from 2x atlas
        }
      } else {
        img = box ? undefined as unknown as RgbaImage : headPlaced.image;
      }
      const partImg = await versionInCurrentBox(record, preparedForParts.prepared, index, regionName, partScale);
      builtParts.push({ regionName, png: await bytesOf(pngBlob(partImg)) });
      if (img) directStraightParts.set(regionName, img);
      continue;
    }
    if (record.requests[index]?.kind === 'weapon') {
      // Reshaped weapons are cropped/scaled into their exact placed box in the atlas; let cleanBundle extract at full 2x scale or store part preview.
      const partImg = await versionInCurrentBox(record, preparedForParts.prepared, index, regionName, partScale);
      builtParts.push({ regionName, png: await bytesOf(pngBlob(partImg)) });
      continue;
    }
    img = await versionInCurrentBox(record, preparedForParts.prepared, index, regionName, partScale);
    const freeBox = record.requests[index]?.freeParts?.[regionName];
    if (freeBox && (poseCtxForExport || exportHeadExtras.size) && (needsPoseGuardExport || exportHeadExtras.size > 0)) {
      img = applyPoseGuard(record, preparedForParts.prepared, index, regionName, img, freeBox, poseCtxForExport, softClampForExport, exportHeadExtras);
    }
    // Only feed directStraightParts when dimensions match the atlas region's `orig` size at `partScale` (no extra ring padding mismatch).
    const atlasEntry = parseAtlasText(finalAtlasText).pages.flatMap((p) => p.regions).find((r) => r.name === regionName);
    const origMatch = atlasEntry?.lines.find((l) => l.trimStart().startsWith('orig:'))?.split(':')[1]?.split(',').map((v) => Number(v.trim()));
    if (!origMatch || (origMatch[0] === img.width && origMatch[1] === img.height)) {
      directStraightParts.set(regionName, img);
    }
    builtParts.push({ regionName, png: await bytesOf(pngBlob(img)) });
  }

  // Reference artwork folder (`参考图/`) + optional 1:1 `[REF_同姿势母版]` backdrop slot inside `.spine` editor project.
  const references: Array<{ fileName: string; png: Uint8Array }> = [];
  if (record.design != null) {
    const designFile = await getBlob(blobKey.result(runId, record.design));
    if (designFile) {
      const designImg = await decodeResult(designFile).catch(() => null);
      if (designImg) references.push({ fileName: '三视图设定图.png', png: encodeBrowserRgbaPng(designImg) });
    }
  }
  let poseReference: PoseReferenceOverlayInput | null = null;
  if (record.pose != null) {
    const poseFile = await poseBlob(record, record.pose);
    if (poseFile) {
      const poseImg = await decodeResult(poseFile).catch(() => null);
      if (poseImg) {
        references.push({ fileName: '同姿势母版.png', png: encodeBrowserRgbaPng(poseImg) });
        if (record.pipelineVersion === 2 || (record.partMode ?? 'template') === 'free' || !poseCtxForExport?.frame.bones[0]) {
          const stage = prepareCrossStructurePoseStage({
            template,
            skelBytes: files.skeletonBytes,
            canvasSize: GUIDE_SIZE,
          });
          const b0 = stage.viewport.bones[0];
          const cornerHasAlpha = poseImg.rgba[3] < 250;
          const cleanRefImg = cornerHasAlpha
            ? poseImg
            : isNeutralStudioBackground([poseImg.rgba[0], poseImg.rgba[1], poseImg.rgba[2]])
              ? ((await loadPoseMasterMatted(record).catch(() => null)) ?? poseImg)
              : extractExplodedSheet(poseImg, record.requests[record.pose]?.plan.backgroundColor);
          if (b0) {
            poseReference = {
              image: cleanRefImg,
              worldToImage: [
                stage.viewport.scale,
                0,
                0,
                stage.viewport.scale,
                stage.viewport.worldToImage[4],
                stage.viewport.worldToImage[5],
              ],
              rootBoneWorld: { ...b0, c: -b0.c, d: -b0.d, worldY: -b0.worldY },
              guideSize: stage.viewport.canvasSize,
            };
          }
        } else if (poseCtxForExport?.frame.bones[0]) {
          poseReference = {
            image: poseImg,
            worldToImage: poseCtxForExport.frame.worldToImage,
            rootBoneWorld: poseCtxForExport.frame.bones[0],
            guideSize: poseCtxForExport.frame.guide.width,
          };
        }
      }
    }
  }

  const extras = await buildSpineEditorExtras({
    skeletonName: files.skeletonName,
    skeletonBytes: finalSkeletonBytes,
    atlasText: finalAtlasText,
    pages: finalPages,
    outputScale: partScale,
    directStraightParts,
    hiddenRegions,
    poseReference,
  });
  const explodedEntries: Array<{ raw: Uint8Array; transparent: Uint8Array | null }> = [];
  for (const [index, request] of record.requests.entries()) {
    if (request.kind !== 'exploded' || request.status !== 'received') continue;
    const rawBlob = await getBlob(blobKey.result(runId, index));
    if (!rawBlob) continue;
    const transparentBlob = await getBlob(blobKey.exploded(runId, index));
    explodedEntries.push({ raw: await bytesOf(rawBlob), transparent: transparentBlob ? await bytesOf(transparentBlob) : null });
  }
  return {
    record,
    files: buildReskinZipFiles({
      skeletonName: files.skeletonName, atlasName: files.atlasName,
      skeletonBytes: finalSkeletonBytes, atlasText: finalAtlasText,
      pages: finalPages,
      parts: builtParts,
      ...(references.length ? { references } : {}),
      ...extras,
      sheets: await Promise.all(withResults.map((index) => read(blobKey.sheet(runId, index)))),
      results: await Promise.all(withResults.map((index) => read(blobKey.result(runId, index)))),
      ...(explodedEntries.length ? { exploded: explodedEntries } : {}),
      manifest,
    }),
  };
}

export async function exportReskinRunZip(runId: string): Promise<Blob> {
  const { files } = await collectReskinRunFiles(runId);
  return new Blob([zipReskinFiles(files) as Uint8Array<ArrayBuffer>], { type: 'application/zip' });
}

/** Exports multiple completed/previewable runs into one ZIP archive, each under its own `{template}-{skin}` folder. */
export async function exportReskinBatchZip(runIds: string[]): Promise<{ blob: Blob; exportedCount: number; skippedCount: number }> {
  const entries: Array<{ folderName: string; files: Record<string, Uint8Array> }> = [];
  let skippedCount = 0;
  for (const runId of runIds) {
    try {
      const { record, files } = await collectReskinRunFiles(runId);
      const base = sanitizeFileSegment(record.templateName ?? record.templateId, 'spine');
      const folderName = record.skinName ? `${base}-${sanitizeFileSegment(record.skinName)}` : base;
      entries.push({ folderName, files });
    } catch {
      skippedCount += 1;
    }
  }
  if (!entries.length) throw new Error('RESKIN_RUN_NOT_DONE');
  const bytes = buildBatchReskinZip(entries);
  return {
    blob: new Blob([bytes as Uint8Array<ArrayBuffer>], { type: 'application/zip' }),
    exportedCount: entries.length,
    skippedCount,
  };
}

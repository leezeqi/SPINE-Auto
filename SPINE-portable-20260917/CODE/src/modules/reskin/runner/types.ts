import type { ImageDetail } from '../../../domain/api-settings/imageDetail.ts';
import type { HostGenerationModelChoice } from '../../component-editor/generationModelChoices';
import type { StaticTemplate, TemplatePartView } from '../../template-index/staticTemplateContracts';
import type { RuntimeOverride } from '../../template-index/staticTemplateRepository';
import {
  cancelWorkflowGeneration, getWorkflowGeneration, getWorkflowGenerationBatch, prepareWorkflowGeneration,
  receiveWorkflowGeneration, startWorkflowGeneration,
} from '../../workflow-generation';
import { WORKFLOW_POLL_MS } from '../../workflow-generation/readScheduler';
import type {
  PartPlacement, PoseHead, ReskinRequest, ReskinRibbonMode, ReskinRunRecord, RgbaImage, SheetPlan,
} from '../core/contracts.ts';
import type { PoseAuditReport, SlotPoseDeviation } from '../core/poseConsistency.ts';
import type { ReskinQaReport } from '../core/qaGate.ts';
import type { TemplateAlignmentSlotDescriptor } from '../core/slotAlignment.ts';
import type { UploadNote } from '../core/uploadPart.ts';
import type { WeaponSlotInfo } from '../core/weaponSkeleton.ts';
import { BatchStatusPoller } from '../scheduler';

export type { UploadNote, PoseAuditReport, SlotPoseDeviation, ReskinQaReport, WeaponSlotInfo };

export const MAX_REFERENCE_BYTES = 20 * 1024 * 1024;
export const MAX_REFERENCE_SIDE = 2048;
/** An uploaded part may be larger than a reference: twice the largest part box, widened, still fits (and stays within 16 M pixels). */
export const MAX_UPLOAD_SIDE = 4000;

export const SHEET_LAYOUT_RULES = 3;
export const HEAD_DIRECTION_NOTE_RE = /朝左|朝右|向左|向右|看左|看右|转身|转头|翻转|镜像|侧面|背面|turn\s+head|flip\s+head|face\s+(?:left|right)/iu;
export const FACIAL_FEATURE_REGION_RE = /(?:^|[_/])(?:yan(?:zhu|jing)?|eye|zui|mouth|mei(?:mao)?|brow|biao\d*)/iu;

/** Raised when finished requests have to be made into the output in another way: 1 = heads fitted to template size/neck; 2 = pose-based runs apply pose-silhouette clamping and extract/attach template-external back accessories; 3 = unified Route A (template cloth chains) + Route B (multi-bone spring-damper ribbon rig) routing and soft cloth-chain clamping; 4 = anti-collapse pose alignment + topology-preserving & anchor-safe pose silhouette clamping + head-duplicate auto-hiding; 5 = pose-aligned head fit (pale anime skin & no crown blowup) + full head-bone duplicate suppression across all templates + local preview auto-refresh. */
export const OUTPUT_RULES = 9;
export const CURRENT_OUTPUT_RULES = OUTPUT_RULES;
/** Raised when pose images have to be handled differently: 4 = keep the model's raw pose image untouched by default; head flip is manual only. */
export const POSE_RULES = 4;
/** Extra pages new-shape parts can add; stale ones are removed when they are unpicked. */
export const MAX_EXTRA_PAGES = 8;
export const extraPages = Array.from({ length: MAX_EXTRA_PAGES }, (_, index) => index + 1);
/** The template picture the model sees, and the pose image drawn after it. */
export const GUIDE_SIZE = 1024;
export const MAX_TRANSIENT_FAILURES = 10;
export const MAX_BACKOFF_MS = 30_000;
export const REFERENCE_THUMB_MAX_SIDE = 96;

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

export const defaultBatchPoller = new BatchStatusPoller({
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

export type ReskinPoseTrackKind =
  | 'protagonist'
  | 'phantom_avatar'
  | 'mount'
  | 'pet_bird'
  | 'floating_construct'
  | 'pure_creature';

export type ReskinPoseTrackView = {
  trackId: 'protagonist' | string;
  entityId: string | null;
  label: string;
  kind: ReskinPoseTrackKind;
  poseTemplate: Blob | null;
  poseAiGuide: Blob | null;
  poseImage: Blob | null;
  chosenIndex: number | null;
  poses: Array<{ index: number; image: Blob; head: PoseHead | null; uploaded?: boolean }>;
};

/** One part as the page shows it: its current version, every version it has, and whether the last repaint drew it. */
export type ReskinPartView = {
  regionName: string; lane: 'character' | 'weapon';
  /** Optional v2.3 companion / phantom entity metadata when this part belongs to a non-protagonist track. */
  trackEntityId?: string;
  trackKind?: ReskinPoseTrackKind;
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
  /** Its current version is a head with its own outline: 头部大小, 头部高低, 头部左右 and 头部旋转 move it. */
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

export type ReskinMultiViewPosePanelView = {
  viewGroupId: string;
  view: TemplatePartView;
  label: string;
  guideBlob: Blob | null;
  poseBlob: Blob | null;
  requestIndex: number | null;
  isStandalone: boolean;
};

export type ReskinTemplateViewGroupSummary = {
  id: string;
  view: TemplatePartView;
  label: string;
  partCount: number;
};

export type ReskinRunView = {
  record: ReskinRunRecord; template: StaticTemplate; legacy: boolean;
  /** Cannot be edited any more (legacy record, or its template was updated since): open and download only. */
  readOnly: boolean;
  page: Blob | null;
  /** 成品清晰度 can be switched to twice the template's pixels: the pages stay within what engines take. */
  canBeSharp: boolean;
  /** One entry per first-generation sheet: template original parts (1), pose-decomposed parts (2), the AI input sheet as sent (3), and current generated versions. */
  sheets: Array<{
    original: Blob;
    templateOriginal: Blob | null;
    poseDecomposed: Blob | null;
    current: Blob | null;
    plan?: SheetPlan;
    trackRole?: ReskinRequest['trackRole'];
    trackEntityId?: string;
    uvDirectCount?: number;
    viewGroupId?: string;
    viewKind?: TemplatePartView;
  }>;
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
  /** Multi-entity pose tracks (Protagonist track + each `'redesign'` companion/phantom track with isolated guides & poses). */
  poseTracks?: ReskinPoseTrackView[];
  /** Template major view groups (`front`, `side_right`, `side_left`, `back`) discovered deterministically from `.skel` animations. */
  majorViewGroups?: ReskinTemplateViewGroupSummary[];
  /** Per-view sliced/standalone pose panels for multi-view templates on Step 2 (`PoseStepView`). */
  multiViewPosePanels?: ReskinMultiViewPosePanelView[];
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
  /** Default auto-inferred uppercase anatomical slot labels per region (before per-run `customSlotLabels` overrides). */
  defaultSlotLabels?: Record<string, string>;
  /** Authoritative slot alignment descriptors (core-anatomy lock, switch-group cascade, Chinese/English labels) for pre-generation manual review. */
  alignmentSlots?: TemplateAlignmentSlotDescriptor[];
};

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

export type Outcome = { outcome: 'received' | 'failed' | 'cancelled' | 'unknown' | 'paused'; errorCode: string | null };

export type { ReskinRibbonMode };

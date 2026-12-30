// Shared types for one-click reskin. Pure module: no DOM, no bare package imports.
import type { TemplateAtlasRegion, TemplatePartView } from '../../template-index/staticTemplateContracts.ts';
import type { AppendageSheetPlan } from './appendageSheet.ts';
import type { CrossStructureInventory, VlmCrossStructureHint } from './mannequinGuide.ts';
import type { PaperDollPlanBundle } from './paperDollSheet.ts';
import type { PoseBones, PoseFrame } from './poseGeometry.ts';
import type { SlotAlignmentPlan } from './slotAlignment.ts';
import type { ReskinStylePresetId } from './stylePresets.ts';
import type { TemplateDnaV23 } from './templateDna.ts';

export type PoseVisualDefectKind =
  | 'template_bleed'
  | 'double_limbs'
  | 'guide_artifact'
  | 'facing_mismatch'
  | 'pose_mismatch'
  | 'identity_drift'
  | 'weapon_leak'
  | 'framing_cut';

export type PoseVisualDefect = {
  kind: PoseVisualDefectKind;
  severity: 'high' | 'medium';
  detail: string;
};

export type PoseVisualAudit = {
  status: 'pass' | 'warn' | 'fail';
  templateBleed: boolean;
  anatomyDefect: boolean;
  facingMismatch?: boolean;
  poseMismatch: boolean;
  identityDrift: boolean;
  recommendedAction: 'accept' | 'edit' | 'reroll';
  summary: string;
  defects: PoseVisualDefect[];
  fixPrompt: string;
  modelLabel?: string;
  auditedAt?: string;
};

export type DualDomainKind = 'appendages' | 'paperdoll';

export type ReskinMattingTelemetry = {
  backend: 'injected-onnx' | 'local-inference-anime' | 'local-inference-birefnet' | 'bundled-isnet-onnx-wasm' | 'synthetic-studio-fallback';
  degraded: boolean;
  fallbackReason?: string | null;
  updatedAt: string;
};

export type ReskinVlmCacheEntry = {
  inputKey: string;
  modelId: string;
  modelLabel: string;
  imageCount: number;
  hint: VlmCrossStructureHint;
  analyzedAt: string;
};

export type ReskinDualDomainMeta = {
  waveGroup: number;
  poseIndex: number;
  backgroundHex: string;
  inventory: CrossStructureInventory;
  appendagePlan: AppendageSheetPlan | null;
  paperDollBundle: PaperDollPlanBundle;
};

export type ReskinLane = 'character' | 'weapon' | 'effect' | 'mount';
/** How non-head character parts are generated: locked to template silhouette ('template') or redesigned from the design sheet in padded slots ('free'). */
export type ReskinPartMode = 'template' | 'free';
/** How long flowing ribbons/sashes/capes are handled: automatic Route A/B selection, template built-in cloth chains, procedural 3-bone spring-damper ribbon rig, or off. */
export type ReskinRibbonMode = 'auto' | 'cloth-chain' | 'ribbon-rig' | 'off';

export type ReskinWeaponPolicy = 'custom_ref' | 'auto_theme' | 'keep_original' | 'hide';
export type ReskinCompanionPolicy = 'redesign' | 'harmonize' | 'hide';
export type ReskinSharedLrPolicy = 'auto_dna' | 'force_symmetric_reuse';

export interface UserReskinConfig {
  partMode: 'free' | 'template';
  withDesign: boolean;
  hasWeaponReference: boolean;
  /** 武器处理策略：按参考图换武 | 按新角色主题自动配武 | 保留原武器 | 隐藏武器 */
  weaponPolicy: ReskinWeaponPolicy;
  /** 副主体按 assetId 配置的策略：全新造型重绘（默认） | 仅同调换色 | 隐藏副主体 */
  companionPolicies: Record<string, ReskinCompanionPolicy>;
  /** 左右共用贴图策略：按 DNA 默认拆槽 | 强制全部对称复用省槽位 */
  sharedLRPolicy: ReskinSharedLrPolicy;
  /** 特效序列帧是否开启本地 OKLab 主色相自动跟随 */
  harmonizeEffects: boolean;
  /** 全局模型生图请求硬上限（null 表示不设上限） */
  autoBudgetCap: number | null;
}

export type BudgetReservationStatus = 'reserved' | 'submitted' | 'consumed' | 'released' | 'unknown';

export interface BudgetReservation {
  reservationId: string;
  runId: string;
  batchId?: string;
  requestIndex: number;
  operationId: string | null;
  status: BudgetReservationStatus;
  updatedAt: string;
}

export interface ReskinExecutionPlanSummary {
  algorithmRevision: number;
  stage: 'pre' | 'frozen';
  baseRequests: number;
  optionalCompletionRange: [number, number];
  actualCompletionSheets?: number;
  minTotal: number;
  maxTotal: number;
  frozenTotal?: number;
  virtualLrSplitCount: number;
  activeCompanionIds: string[];
  rigidWeaponGroupIds: string[];
  meshPreservingWeaponRegions: string[];
  completionRegions?: string[];
  status?: 'ok' | 'paused_budget_cap' | 'fallback_harmonize';
}

export interface ReskinDifferentialQaSummary {
  ok: boolean;
  critical: boolean;
  checkedAnimations: number;
  checkedFrames: number;
  totalConstraints: number;
  detachedIntervals: number;
  contactViolationCount: number;
  meshPreservingCount: number;
  maxDocStructuralDiff: number;
  maxEvaluatorWorldDiff: number;
  pixiCrossChecked: boolean;
  maxPixiWorldDiff: number | null;
  warnings: string[];
}

/** Row-major RGBA8 pixels. Straight alpha unless the variable name says Pma. */
export type RgbaImage = { width: number; height: number; rgba: Uint8Array };

export type SelfCheckResult = { ok: boolean; maxAlphaDelta: number; maxRgbDelta: number; failedRegions: string[] };

export type ReskinPart = {
  regionName: string;
  lane: ReskinLane;
  region: TemplateAtlasRegion;
  /** Original image path when the file exists and matches the region's original size; otherwise null. */
  originalRelativePath: string | null;
};

export type SheetSlot = { regionName: string; x: number; y: number; width: number; height: number; /** Optional short uppercase anatomical label drawn strictly above the slot in free-shape mode. */ label?: string };

export type SheetPlan = {
  sheetIndex: number;
  width: number;
  height: number;
  scale: number;
  backgroundColor: string;
  slots: SheetSlot[];
  /** Optional vertical margin reserved above each slot for `slot.label` (pixels at the plan's size). */
  labelBand?: number;
  /** Weapon canvas only: where the template holds its weapon and the line the weapon runs along, in canvas pixels. */
  guide?: { grip: [number, number]; from: [number, number]; to: [number, number] };
  detailLossWarning: boolean;
};

export type RecoveredPart = { regionName: string; image: RgbaImage; overlap: number; suspect: boolean; dx: number; dy: number };

/** One attachment showing the weapon image: in which skin and slot, under which name, and its kind. */
export type WeaponUse = { skin: number; slot: number; attachment: string; kind: 'region' | 'mesh' };
export type WeaponTarget = { regionName: string; uses: WeaponUse[] };
export type WeaponRejectReason =
  | 'no-weapon'
  | 'multi-part'
  | 'not-rigid-grip'
  | 'deforming-mesh'
  | 'linked-mesh'
  | 'roundtrip-mismatch';
export type WeaponTargetResult = { ok: true; target: WeaponTarget } | { ok: false; reason: WeaponRejectReason };
/** Where the new weapon image sits in the original weapon image's pixels (top-left origin; may be negative). */
export type WeaponPlacement = { width: number; height: number; offsetX: number; offsetY: number };
/** The placed weapon turned about a spot of the template weapon's picture (its grip): `degrees` clockwise, as the first slot showing it looks on screen. */
export type WeaponTurn = { degrees: number; x: number; y: number };
/** The same for any part that takes another size: its new picture's box in the original picture's pixels. */
export type PartPlacement = WeaponPlacement;
/** A part's original picture made wider after the pose image, and where the original sits in it. */
export type WidenedPart = { image: RgbaImage; placement: PartPlacement; /** The same picture at the pose image's own detail, for the parts sheet. */ picture?: RgbaImage };

export type ReskinPreset = {
  templateVersion: string;
  profileLanes: Record<string, ReskinLane>;
  selfCheck: SelfCheckResult;
  weapon: WeaponTargetResult;
  templateDna?: TemplateDnaV23;
};

/** Where a run waits for the user, or returns to once the work in flight ends. */
export type ReskinCheckpoint = 'design' | 'pose' | 'sheets' | 'generated' | 'preview';
/**
 * 'sheet' = first generation; 'repaint' = redrawing chosen parts; 'weapon' = a new-shape weapon (its plan is a one-slot
 * canvas); 'design' = the design sheet drawn before the parts sheets; 'pose' = the character in the template's
 * pose, drawn from an approved design sheet (the plans of both have no slots, group 0); 'exploded' = standalone
 * free-form exploded parts sheet drawn from the design sheet/character (no slots).
 */
export type ReskinRequestKind = 'sheet' | 'repaint' | 'weapon' | 'design' | 'pose' | 'exploded';
export type ReskinRequestStatus = 'pending' | 'sent' | 'received' | 'failed' | 'cancelled' | 'unknown';

/** One image request of a run. Its sheet and result blobs are keyed by its index in `requests`. */
export type ReskinRequest = {
  kind: ReskinRequestKind;
  /** 0 for the first-generation sheets; each repaint takes the next number. */
  group: number;
  plan: SheetPlan;
  /** The user's change note; '' for first-generation sheets. */
  note: string;
  /** Null until the Host request exists. */
  operationId: string | null;
  finalPrompt: string | null;
  /** Model ID and display name actually called for this request (omitted on older records and local uploads). */
  remoteModelId?: string | null;
  modelName?: string | null;
  status: ReskinRequestStatus;
  errorCode: string | null;
  /** Regions judged suspect when this request's result was cut. */
  suspects: string[];
  aspectMismatch: boolean;
  /** Weapon requests only, once received: where the cut-out weapon sits, or null when nothing was cut out. */
  weapon?: { placement: WeaponPlacement; touchesEdge: boolean; /** Uploaded weapons: the placement is final, not snapped to the grip nor resized again. */ fitted?: true } | null;
  /** Uploaded heads only: where the head they replaced was put; used instead of measuring the upload. Null: as the template's. */
  headFit?: { scale: number; dx: number; dy: number } | null;
  /** Parts sheets only: the head is laid out with room around it and cut by the outline the model drew (headPicture.ts). */
  heads?: boolean;
  /** Pose requests only: the design request whose sheet this image was drawn from. */
  design?: number;
  /** Pose requests only: index of the earlier pose request attached as the local-edit baseline (`reskin-pose-image`). */
  basePose?: number;
  /** Pose requests only: true when generated against the costume-free anatomical rig mannequin guide (`reskin-pose-master`). */
  mannequinPose?: boolean;
  /** Pose requests only, once looked at (straightenHead): what was done to the head of the picture without asking the model; null when no face was found. `turn` is the user's 头左右翻转. */
  head?: PoseHead | null;
  /** Pose requests only: post-generation VLM visual quality audit comparing template vs target character vs generated pose. */
  poseVisualAudit?: PoseVisualAudit | null;
  /** Which rules that was done by (POSE_RULES of the runner); still on the pose step, an older picture is put right again. */
  headRules?: number;
  /** The picture came from a file the user uploaded (a design sheet, a pose image, a parts sheet, a single part or an exploded sheet), not from the model: nothing was sent, so there is nothing to receive or cancel. */
  uploaded?: true;
  /** True when this uploaded part version was pasted directly from an exploded free-parts sheet. */
  fromExploded?: true;
  /** True when an uploaded design sheet, pose image, parts sheet or exploded sheet was uploaded on its step (not skipped from the composer), so back-navigation and repeatFromDesign keep the step flow. */
  fromStep?: true;
  /** Local one-click hide version (fully transparent image stored as a local version so undo/version switching work identically). */
  hidden?: true;
  /** Per-region placement (in template-original pixels) when this request's parts were laid out, for parts differing from the template original. */
  placements?: Record<string, PartPlacement>;
  /** Per-region uniform expansion share (0 = template original, 0.01–1 = widenEvenly) when this request was laid out under a `partWiden` override. */
  widenLimits?: Record<string, number>;
  /** Part generation mode used for this sheet/repaint request. Omitted = 'template' (existing silhouette-locked flow). */
  partMode?: ReskinPartMode;
  /** Free-mode parts only: padded boxes (in template-original pixels) for regions drawn as faint placeholders and keyed out freely. */
  freeParts?: Record<string, PartPlacement>;
  /** Free-mode sheets only: non-core regions detected as absent in the approved pose image and skipped from the sheet. */
  absentRegions?: string[];
  /** Free-mode sheets/repaints only: true when Route A template cloth-chain routing was active for at least one cloth-chain slot on this request. */
  clothChainRouted?: boolean;
  /** Layout rule revision for parts sheets (2 = 3-sheet comparison + pure solid-color pose-decomposed silhouette sheet). */
  sheetLayoutRules?: number;
  /** Closed-loop Dual-Domain sheets only: Step 3A unbroken appendages/weapon ('appendages') or Step 3B exploded anatomy ('paperdoll'). */
  dualDomainKind?: DualDomainKind;
  /** Closed-loop Dual-Domain sheets only: 0-based index within its `dualDomainKind` group. */
  dualDomainSheetIndex?: number;
  /** Final Spine atlas region names compiled from this request when differing from raw sheet zone IDs (Step 3A/3B Dual-Domain). */
  producedRegions?: string[];
  /** Optional multi-entity / phantom / multi-weapon track metadata (v2.3). */
  trackEntityId?: string;
  trackRole?:
    | 'protagonist'
    | 'protagonist-pose'
    | 'companion-pose'
    | 'phantom-completion'
    | 'companion-sheet'
    | 'multi-weapon';
  weaponGroupId?: string;
  /** Virtual L/R split slot mapping (`virtualSlotName -> { baseRegion, side }`) when `sharedLRPolicy === 'auto_dna'`. */
  virtualLrMap?: Record<string, { baseRegion: string; side: 'L' | 'R' }>;
  /** Template view group this pose or parts-sheet request belongs to (e.g. 'front', 'back', 'side_right'). */
  viewGroupId?: string;
  /** Semantic camera view of this request ('front' | 'side_right' | 'side_left' | 'back' | 'local_variant'). */
  viewKind?: TemplatePartView;
  /** Multi-view composite pose request only: ordered panel metadata mapping each horizontal panel back to its `viewGroupId`. */
  multiViewPanels?: Array<{
    viewGroupId: string;
    view: TemplatePartView;
    label: string;
    x: number;
    y: number;
    width: number;
    height: number;
  }>;
};
/** `changed`: the picture to use is the stored one with its head put right, not the result as it came. `blocked`: manual flip was refused to avoid tearing the face. */
export type PoseHead = { changed: boolean; turned: boolean; enlarged: boolean; turn: boolean; blocked?: true };

/** The picks a repaint replaced, so the latest repaint can be undone. */
export type ReskinLastRepaint = { group: number; before: Record<string, number> };

/**
 * What the approved pose image does to the outlines: the parts it makes wider (their wider pictures are blobs)
 * and the idle pose that was found in. `enabled` is the user's choice, off when there is nothing to widen.
 */
export type ReskinWiden = {
  enabled: boolean;
  reason: 'ok' | 'none-needed' | 'pose-mismatch' | 'failed';
  parts: Record<string, PartPlacement>;
  /** The heads shown on the parts sheet as the pose image has them (their pictures are blobs). */
  heads?: string[];
  idle: PoseBones | null;
  /**
   * How far a part may grow outward, as a share of its own size (√(width·height)), 0.01–1: after a pose image the most it
   * follows that picture, with 'even' how much every part that can be widened grows all round. Not stored: 0.35.
   */
  limit?: number;
  /** 'even': no pose image to follow (none, or one that does not match the template), so the parts grow by `limit` all round. Not stored: after the pose image. */
  mode?: 'pose' | 'even';
};

/** Per-part mesh expansion override chosen after generation (② ③). */
export type ReskinPartWiden = {
  /** Share of the template original's size (√(width·height)): 0 = template outline, 0.01–1 = uniform all-round growth. */
  limit: number;
  /** True = fill the newly expanded outer ring with smoothed edge colours; false/omitted = leave it transparent. */
  fill?: boolean;
};

/** Step 3 single-slot symmetric box expansion persisted across layout waves (`extraPadX`/`extraPadY` in 1x placement pixels). */
export type SheetSlotBoxExpansion = {
  extraPadX: number;
  extraPadY: number;
  width: number;
  height: number;
};

/** Serializable metadata for one side-split ribbon strand (cropped PNG stored in IndexedDB under `${runId}:back-accessory:${regionName}`). */
export type ReskinRibbonStrandMeta = {
  id: 'left' | 'right' | 'center' | string;
  regionName: string;
  guideBounds: { minX: number; minY: number; maxX: number; maxY: number };
  anchorGuide: [number, number];
  tipGuide: [number, number];
  pixelCount: number;
  side: 'left' | 'right' | 'center';
};

/** Extracted template-external back accessory metadata (composite PNG under `${runId}:back-accessory`, per-strand PNGs under `${runId}:back-accessory:${regionName}`). */
export type ReskinBackAccessoryMeta = {
  regionName: string;
  guideBounds: { minX: number; minY: number; maxX: number; maxY: number };
  pixelCount: number;
  shareOfCharacter: number;
  /** Preferred pelvis/waist bone index chosen during extraction. */
  boneIndex?: number;
  /** Pose request index this back accessory was extracted from. */
  poseIndex: number;
  /** Idle frame camera, bone transforms, and optional idle animation name for pixel-accurate bone-local attachment & physics baking. */
  frame: Pick<PoseFrame, 'bones' | 'worldToImage'> & { animation?: string };
  /** Independent side-split ribbon strands for Route B procedural 3-bone rigging (omitted on legacy single-region records). */
  strands?: ReskinRibbonStrandMeta[];
  /** Character lowest foot/ground Y in guide coordinates for ground-clamped animation physics baking. */
  groundY?: number;
};

export type ReskinRunStatus = 'preparing' | 'waiting' | 'generating' | 'processing' | 'done' | 'failed' | 'unknown' | 'cancelled';

export type ReskinRunRecord = {
  runId: string;
  createdAt: string;
  templateId: string;
  templateVersion: string;
  /** Uploaded templates only: what it was called, to show also after it was deleted. */
  templateName?: string;
  /** Optional user-facing skin name / label (e.g. filename stem or custom note) to distinguish parallel runs on the same template. */
  skinName?: string;
  /** When true, the task manager advances through design/pose/sheets automatically until preview. */
  autoAdvance?: boolean;
  /** Optional maximum total paid image-generation requests allowed during auto-advance before pausing for confirmation. */
  autoBudgetCap?: number | null;
  /** Explicit opt-in switch for VLM cross-structure visual audit during pose->sheets layout (default false = 0 VLM calls). */
  vlmEnabled?: boolean;
  /** Preferred VLM model ID when `vlmEnabled === true`. */
  vlmModelId?: string | null;
  /** Cached VLM visual analysis results keyed by pose/design input signature so repeated layouts reuse prior analysis with 0 network calls. */
  vlmAuditCache?: Record<string, ReskinVlmCacheEntry>;
  /** Actual neural matting backend & fallback reason recorded when matting ran on this task. */
  mattingTelemetry?: ReskinMattingTelemetry | null;
  /** Monotonic revision counter for IndexedDB optimistic concurrency & cross-tab field-level metadata preservation. */
  revision?: number;
  /** Monotonic counter incremented specifically on metadata edits (`skinName`, `autoAdvance`, `autoBudgetCap`, `vlmEnabled`) so late generation commits preserve concurrent renames. */
  metaRevision?: number;
  /** Shared identifier for runs submitted together from the batch composer. */
  batchId?: string;
  userPrompt: string;
  status: ReskinRunStatus;
  /** Null when done, and for records made before step-by-step confirmation. */
  checkpoint: ReskinCheckpoint | null;
  /** ISO timestamp recorded when the run first reached `done`, so returning to earlier steps keeps Step 6 reachable. */
  completedAt?: string;
  requests: ReskinRequest[];
  /** Region → index of the request whose version is shown, or -1 for the template original. */
  picks: Record<string, number>;
  lastRepaint: ReskinLastRepaint | null;
  /** Number of first-generation sheets (kind 'sheet' requests). */
  sheetCount: number;
  warnings: string[];
  suspectRegions: string[];
  errorCode: string | null;
  fake: boolean;
  remoteModelId: string | null;
  /** The design request the user approved; from then on its result stands in for the character picture. */
  design?: number | null;
  /** The pose request the user approved: the parts sheets are painted after it. */
  pose?: number | null;
  /** Per-companion approved pose request index (`companionAsset.assetId -> request index`). */
  companionPoses?: Record<string, number>;
  /** Per-view approved pose request index (`viewGroupId -> request index`, pointing to either a dedicated per-view pose or a multi-view composite pose request whose panel is sliced locally). */
  viewPoses?: Record<string, number>;
  /** Preferred multi-view pose generation mode when a template has 2+ view groups: 'composite' (1 multi-panel 2K pose sheet), 'separate' (independent per-view poses), or 'single_front' (front pose only). */
  multiViewPoseMode?: 'composite' | 'separate' | 'single_front';
  /** Set with `pose`: which parts are made wider after it. */
  widen?: ReskinWiden | null;
  /** Per-part mesh expansion set after generation (② ③); overrides `widen` for that region. `limit: 0` resets to the template outline. */
  partWiden?: Record<string, ReskinPartWiden>;
  /** Default part generation mode chosen for this run (omitted = 'template'). Individual repaints can still switch freely. */
  partMode?: ReskinPartMode;
  /** Art-style & proportion lock preset chosen for this run (omitted = 'none' on historical records; UI defaults new runs to 'dark-comic-chibi-4h'). */
  stylePresetId?: ReskinStylePresetId;
  /** Custom art-style lock prompt text when `stylePresetId === 'custom'`. */
  stylePrompt?: string;
  /** Closed-loop pipeline version: 2 = Neutral Studio Gray + ONNX Matting + Rig Mannequin Pose Master + Dual-Domain Step 3A/3B + CrossStructureSpineCompiler. */
  pipelineVersion?: 2;
  /** Active Dual-Domain Step 3A/3B layout & cross-structure inventory planned from the approved 2K Pose Master. */
  dualDomain?: ReskinDualDomainMeta | null;
  /** Free-mode silhouette guard (default true when `partMode === 'free'` and `pose != null`): clips hallucinated pixels outside approved pose silhouette. */
  poseClamp?: boolean;
  /** Opt-in high-fidelity pose blending (default false): blends unobstructed interior pixels from approved pose image into free-mode parts. */
  poseFidelityBlend?: boolean;
  /** Unified ribbon handling mode (omitted = 'auto'; legacy `backAccessoryEnabled === false` maps to 'off'). */
  ribbonMode?: ReskinRibbonMode;
  /** Legacy template-external back accessory toggle kept for backward compatibility with older IndexedDB records. */
  backAccessoryEnabled?: boolean;
  /** Extracted back accessory metadata for the approved pose image; `null` means checked for the current pose and none found. */
  backAccessory?: ReskinBackAccessoryMeta | null;
  /** Per-slot weapon visibility override (template slot indices to hide in preview and exported Spine skeleton). */
  hiddenWeaponSlots?: number[];
  /** Non-core regions automatically detected as absent in the approved pose image and hidden locally (still restorable in 1 click). */
  autoHiddenRegions?: string[];
  /** VLM + kinematic-guarded slot topology alignment plan (1:1 keep / extra-feature absorption & box expansion / missing-part blank omission) with pre-generation manual override support. */
  slotAlignment?: SlotAlignmentPlan | null;
  /** Step 3 single-part manual crop/erase overrides (`regionName -> revision timestamp`) stored in blob storage. */
  customSheetPartOverrides?: Record<string, number>;
  /** Step 3 single-part manual box expansion overrides (`regionName -> cumulative expansion & target slot box`). */
  customSheetPartBoxes?: Record<string, SheetSlotBoxExpansion>;
  /** Per-run user overrides for uppercase anatomical slot labels (`regionName -> sanitized ASCII label`), applied to both sheet bitmap labels and prompts. */
  customSlotLabels?: Record<string, string>;
  /** A weapon picture was given (and kept: the template's weapon can take a new shape). */
  hasWeaponReference?: boolean;
  /** Companion `assetId`s for which the user uploaded an explicit mount/phantom/companion reference image (`blobKey.companionReference(runId, assetId)`). */
  companionReferenceAssetIds?: string[];
  /** True when the user provided BOTH a primary character reference portrait AND a distinct uploaded design sheet (`sha256(design) !== sha256(reference)`). */
  hasSeparateOriginalCharacter?: boolean;
  /** 武器大小 and 武器旋转 of a new-shape weapon, about the grip: the size in % of the automatic one (default 100), and degrees clockwise (default 0). */
  weaponLength?: number;
  weaponTurn?: number;
  /** The automatic weapon size compares the whole weapons; runs from before this compared them along the line they are held by, and keep doing so. */
  weaponBySpan?: boolean;
  /** 头部大小, 头部高低, 头部左右 and 头部旋转, on top of the automatic fit (headFit.ts): the size in % (default 100), how far the head is raised in % of the template head's height (default 0), how far the head is shifted rightwards on screen in % of the template head's width (default 0), and degrees clockwise (default 0). */
  headSize?: number;
  headRise?: number;
  headShift?: number;
  headTurn?: number;
  /** 成品清晰度: 2 = the output has twice the template's pixels each way (sharpOutput.ts); left out or 1 = the template's own. */
  outputScale?: 1 | 2;
  /** Which rules the output was built by (OUTPUT_RULES of the runner); an older output is built again when the run is opened. */
  outputRules?: number;
  /** v2.3 multi-entity, weapon policy, shared L/R split, OKLab effect harmonization, execution plan summary, and differential QA report. */
  userConfig?: Partial<UserReskinConfig>;
  weaponPolicy?: ReskinWeaponPolicy;
  companionPolicies?: Record<string, ReskinCompanionPolicy>;
  sharedLRPolicy?: ReskinSharedLrPolicy;
  harmonizeEffects?: boolean;
  executionPlan?: ReskinExecutionPlanSummary | null;
  differentialQa?: ReskinDifferentialQaSummary | null;
  /** Legacy records only (before requests existed): one operation and prompt per sheet. */
  operationIds?: string[];
  finalPrompts?: string[];
  receivedSheets?: number;
};

export type { TemplateAtlasRegion };

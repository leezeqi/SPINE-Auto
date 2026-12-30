import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent } from 'react';
import {
  Download, Layers, LoaderCircle, RotateCcw, Shuffle, SlidersHorizontal, Sparkles, Trash2, Undo2, Wand2, X,
} from 'lucide-react';
import './reskin.css';
import './templates.css';
import { listGenerationModelCatalogFromHost, type HostGenerationModelChoice } from '../../modules/component-editor/generationModelChoices';
import { nearestImageDetail, type ImageQuality, type ImageResolution } from '../../domain/api-settings/imageDetail';
import { classifyParts, idleAnimationOf } from '../../modules/reskin/core/classify.ts';
import type {
  PoseVisualAudit,
  ReskinCompanionPolicy,
  ReskinPartMode,
  ReskinRibbonMode,
  ReskinSharedLrPolicy,
  ReskinWeaponPolicy,
  RgbaImage,
  UserReskinConfig,
} from '../../modules/reskin/core/contracts.ts';
import { clampGrowth, EVEN_GROWTH, GROWTH_LIMIT, GROWTH_RANGE } from '../../modules/reskin/core/growth.ts';
import { freePlacement } from '../../modules/reskin/core/freePart.ts';
import { hasCompletedGeneration, latestCompletedSheetGroup, latestPose, latestSheetGroup } from '../../modules/reskin/core/revisions.ts';
import { pickBackgroundColor } from '../../modules/reskin/core/sheet.ts';
import {
  DEFAULT_UI_STYLE_PRESET_ID,
  normalizeReskinStylePresetId,
  type ReskinStylePresetId,
} from '../../modules/reskin/core/stylePresets.ts';
import {
  buildTemplateDna,
  defaultUserReskinConfig,
  type TemplateDnaUserOverrides,
  type TemplateDnaV23,
} from '../../modules/reskin/core/templateDna.ts';
import {
  atOf, ERROR_TEXT, errorTextOf, isPendingStatus, problemFor, RESUME_NOTICE, runDisplayLabel,
  skinNameFromFile, STATUS_TEXT, UPLOAD_NOTE_TEXT, weaponNoticeOf, type ReskinAt, type ReskinProblem,
} from '../../modules/reskin/messages';
import {
  buildComposerPromptPreviews, buildComposerReviewImages, buildDesignStepPromptPreview, buildPoseReviewImages,
  buildPoseStepPromptPreview, buildRepaintPromptPreviews, buildRepaintReviewImages, buildRunSentPromptItems,
  buildSheetsReviewImages, buildSheetsStepPromptPreviews, buildStoredRequestPromptItem,
  collectPriorPoseNotes, type ReskinPromptPreviewItem,
} from '../../modules/reskin/promptPreview';
import {
  canReshapeWeaponInMode,
  estimateFirstGenerationSheets,
  estimateReskinRequestBudget,
  firstGenerationRequests,
  firstGenerationSkippedWeapons,
  formatBudgetCountText,
  requestCountText,
  reshapedWeaponOf,
  resolveTemplateDnaForPlan,
  summarizeRunRequestBreakdown,
} from '../../modules/reskin/requestPlan';
import { readSkel } from '../../modules/reskin/skel/codec.ts';
import { subscribeRunsChanged } from '../../modules/reskin/runLocks';
import {
  acceptDesign, acceptPose, backToDesign, backToPose, chooseReskinPartVersion, discardPreparedRun,
  exportReskinBatchZip, exportReskinRunZip, headPlacesOf, hideReskinPart, isReskinModel, loadReskinRunView, normalizeReferenceImage,
  repeatFromDesign, rerunReskinVlmSlotAlignment, resetReskinSheetPartOverride, reskinPartPicture, reskinZipFilename, savePoseVisualAudit, saveReskinSheetPartOverride, setReskinCheckpoint, setReskinHead,
  setReskinHiddenWeaponSlots, setReskinMeta, setReskinMultiViewPoseMode, setReskinPartMode, setReskinPartWiden, setReskinPoseOptions,
  setReskinSharp, setReskinSlotLabel, setReskinWeapon, setReskinWiden, turnPoseHead, undoReskinRepaint, updateReskinSlotAlignment, upgradeReskinRunOutput,
  uploadDesignSheet, uploadPoseImage, uploadReskinPart, uploadReskinSheet, weaponPlacesOf,
  widenChoiceOf, type ReskinRunView,
} from '../../modules/reskin/runner';
import { requestConcurrencyPool } from '../../modules/reskin/scheduler';
import { blobKey, getBlob, getRun, getRunThumbnails, listRuns, type ReskinRunRecord } from '../../modules/reskin/storage';
import { describePendingRunTask, reskinTaskManager, switchRunCompanionsToHarmonize, type LocalWorkingHint, type SubmitReskinInput } from '../../modules/reskin/taskManager';
import { decodePng, loadTemplateSpineFiles } from '../../modules/reskin/templateFiles';
import {
  findCurrentTemplate,
  loadReskinTemplateIndex,
  loadTemplateDetail,
  primeTemplateCache,
  restoreTemplate,
  summaryOfTemplate,
  templateErrorText,
  templateLabel,
  type DeletedTemplate,
  type LibraryState,
  type TemplateSummary,
} from '../../modules/reskin/templateLibrary';
import type { StaticTemplate } from '../../modules/template-index/staticTemplateContracts';
import type { FixedImagePlace, SlotLocalTransform } from '../../modules/template-index/staticTemplateRepository';
import { workflowBlobHash } from '../../modules/workflow-generation';
import {
  listVlmModelChoices, readPreferredVlmModelId, readVlmAutoReviewEnabled, requestVlmPoseResultAudit,
} from '../../modules/reskin/vlmClient';
import { AppShell, type ShellStatus } from '../shell/AppShell';
import { BatchComposer } from './BatchComposer';
import { DesignStepView } from './DesignStepView';
import {
  activeModelDisplay, describeGeneration, formatClock, GeneratingStage, OutcomeBanner,
  type ActiveGeneration, type GenerationKind, type VlmReviewLiveProgress,
} from './GeneratingFeedback';
import { ImageLightbox, type LightboxImage } from './ImageLightbox';
import { ClarityCard, PoseEnhanceCard } from './PoseEnhanceCard';
import {
  PosePairPreview,
  PoseStepView,
  type PoseTrackRenderedTab,
  type PoseTrackViewItem,
} from './PoseStepView';
import { PreviewCompareStage } from './PreviewCompareStage';
import { blobObjectId, PromptPreviewBox, type PromptReviewImageMap, type VlmPromptActionGate } from './PromptPreviewBox';
import { vlmErrorText } from './promptPreviewHelpers';
import { RepaintPanel } from './RepaintPanel';
import { ReskinQaCard } from './ReskinQaCard';
import { RunSteps, type RevisitStep, type StepTarget } from './RunSteps';
import { SheetsStepView } from './SheetsStepView';
import { SheetTrioComparison, type HoveredSheetSlot } from './SheetTrioComparison';
import { SingleComposerPanel } from './SingleComposerPanel';
import { StepModelBox, type StepModelScope } from './StepModelBox';
import { StylePresetBox } from './StylePresetBox';
import { TaskSidebarList } from './TaskSidebarList';
import { TemplateDialog } from './TemplateDialog';
import { TemplateEditor } from './TemplateEditor';
import {
  downloadBlobFile, earlyVersionLabel, EMPTY_EARLY_NOTES, firstImage,
  LAST_AUTO_KEY, LAST_CUSTOM_STYLE_KEY, LAST_DETAIL_KEY, LAST_MODEL_KEY, LAST_STYLE_PRESET_KEY, LAST_TEMPLATE_KEY,
  modelKeyOf, OWN_NAMES, type OwnKind, readLastAuto, readLastCustomStylePrompt, readLastDetail, readLastModel,
  readLastStylePreset, readLastTemplate, REVISIT_NAMES, runNameOf, type SessionBootstrap,
  type ViewUrls, type ComposerMode,
} from './reskinPrefs';

const LazySettingsPanel = lazy(() => import('../api-settings/ApiSettingsPage').then((module) => ({ default: module.ApiSettingsPanel })));

type RawPoseTrackUrlEntry = {
  poseTemplateUrl: string;
  poseImageUrl: string;
  poses: Record<number, string>;
};

function poseTrackKeyOf(track: Pick<PoseTrackViewItem, 'kind' | 'entityId' | 'trackId'>): string {
  return track.kind === 'protagonist' || !track.entityId ? 'protagonist' : `comp:${track.entityId}`;
}

export function ReskinPage({ sessionBootstrap }: { sessionBootstrap: SessionBootstrap }) {
  const fake = useMemo(() => new URLSearchParams(window.location.search).has('reskinFake'), []);
  const tm = useSyncExternalStore(reskinTaskManager.subscribe, reskinTaskManager.getSnapshot);
  const pool = useSyncExternalStore(
    useCallback((listener: () => void) => requestConcurrencyPool.subscribe(listener), []),
    useCallback(() => requestConcurrencyPool.getSnapshot(), []),
  );

  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [templateDetails, setTemplateDetails] = useState<Record<string, StaticTemplate>>({});
  const templateDetailsRef = useRef<Record<string, StaticTemplate>>({});
  templateDetailsRef.current = templateDetails;
  const [deletedTemplates, setDeletedTemplates] = useState<DeletedTemplate[]>([]);
  const [library, setLibrary] = useState<LibraryState | 'loading'>('loading');
  const [templateWindow, setTemplateWindow] = useState<{ preview: StaticTemplate } | { edit: StaticTemplate | null } | null>(null);
  const [composerMode, setComposerMode] = useState<ComposerMode>('single');
  const [templateId, setTemplateId] = useState('');
  const [reference, setReference] = useState<Blob | null>(null);
  const [referenceUrl, setReferenceUrl] = useState('');
  const [skinName, setSkinName] = useState('');
  const [skinNameManual, setSkinNameManual] = useState(false);
  const [weaponPicture, setWeaponPicture] = useState<Blob | null>(null);
  const [weaponUrl, setWeaponUrl] = useState('');
  const [companionPicture, setCompanionPicture] = useState<Blob | null>(null);
  const [companionUrl, setCompanionUrl] = useState('');
  const [extraCompanionPictures, setExtraCompanionPictures] = useState<Record<string, Blob>>({});
  const [extraCompanionUrls, setExtraCompanionUrls] = useState<Record<string, string>>({});
  const [withDesign, setWithDesign] = useState(true);
  const [partMode, setPartMode] = useState<ReskinPartMode>('free');
  const [stylePresetId, setStylePresetId] = useState<ReskinStylePresetId>(readLastStylePreset);
  const [customStylePrompt, setCustomStylePrompt] = useState<string>(readLastCustomStylePrompt);
  const [autoAdvance, setAutoAdvance] = useState(readLastAuto);
  const [asyncDnaByKey, setAsyncDnaByKey] = useState<Record<string, TemplateDnaV23>>({});
  const [weaponPolicy, setWeaponPolicy] = useState<ReskinWeaponPolicy>('keep_original');
  const [companionPolicies, setCompanionPolicies] = useState<Record<string, ReskinCompanionPolicy>>({});
  const [sharedLRPolicy, setSharedLRPolicy] = useState<ReskinSharedLrPolicy>('force_symmetric_reuse');
  const [harmonizeEffects, setHarmonizeEffects] = useState(true);
  const [autoBudgetCap, setAutoBudgetCap] = useState<number | null>(null);
  const [own, setOwn] = useState<Record<OwnKind, Blob | null>>({ design: null, pose: null });
  const [ownUrls, setOwnUrls] = useState<Record<OwnKind, string>>({ design: '', pose: '' });
  const [growthDraft, setGrowthDraft] = useState<{ key: string; text: string } | null>(null);
  const [earlyNotesByRun, setEarlyNotesByRun] = useState<Record<string, { design: string; pose: string }>>({});
  const [poseRedrawModeByRun, setPoseRedrawModeByRun] = useState<Record<string, 'edit' | 'reroll'>>({});
  const [earlyRefs, setEarlyRefs] = useState<Record<OwnKind, Blob | null>>({ design: null, pose: null });
  const [earlyRefUrls, setEarlyRefUrls] = useState<Record<OwnKind, string>>({ design: '', pose: '' });
  const [earlyRefDragging, setEarlyRefDragging] = useState<OwnKind | null>(null);
  const [revisiting, setRevisiting] = useState<RevisitStep | null>(null);
  const [prompt, setPrompt] = useState('');
  const [models, setModels] = useState<HostGenerationModelChoice[]>([]);
  const [modelsLoaded, setModelsLoaded] = useState(false);
  const [modelId, setModelId] = useState('');
  const [wantedDetail, setWantedDetail] = useState(readLastDetail);

  const [selectedRunId, setSelectedRunId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [batchExporting, setBatchExporting] = useState(false);
  const [showBonesOverlay, setShowBonesOverlay] = useState(false);
  const [showMeshOverlay, setShowMeshOverlay] = useState(false);
  const [showPoseRefOverlay, setShowPoseRefOverlay] = useState(false);
  const [inspectorTab, setInspectorTab] = useState<'parts' | 'tune'>('parts');
  const [view, setView] = useState<ReskinRunView | null>(null);
  const [rawUrls, setRawUrls] = useState<ViewUrls | null>(null);
  const [rawPoseTrackUrls, setRawPoseTrackUrls] = useState<{ runId: string; byKey: Record<string, RawPoseTrackUrlEntry> } | null>(null);
  const [selectedPoseTrackByRun, setSelectedPoseTrackByRun] = useState<Record<string, string>>({});
  const [poseNotesByTrack, setPoseNotesByTrack] = useState<Record<string, string>>({});
  const [poseModeByTrack, setPoseModeByTrack] = useState<Record<string, 'edit' | 'reroll'>>({});
  const [posePickByTrack, setPosePickByTrack] = useState<Record<string, { sig: string; index: number }>>({});
  const urls = rawUrls && rawUrls.runId === selectedRunId ? rawUrls : null;
  const poseTrackUrlsByKey = rawPoseTrackUrls && rawPoseTrackUrls.runId === selectedRunId ? rawPoseTrackUrls.byKey : null;
  const earlyNotes = (selectedRunId && earlyNotesByRun[selectedRunId]) || EMPTY_EARLY_NOTES;
  const poseRedrawMode: 'edit' | 'reroll' = (selectedRunId && poseRedrawModeByRun[selectedRunId]) || 'edit';
  const setRunEarlyNote = useCallback((targetRunId: string, kind: OwnKind, text: string) => {
    if (!targetRunId) return;
    setEarlyNotesByRun((prev) => {
      const cur = prev[targetRunId] ?? EMPTY_EARLY_NOTES;
      if (cur[kind] === text) return prev;
      return { ...prev, [targetRunId]: { ...cur, [kind]: text } };
    });
  }, []);
  const [earlyPick, setEarlyPick] = useState<{ key: string; index: number } | null>(null);
  const [pageNotice, setPageNotice] = useState('');
  const [pageProblem, setPageProblem] = useState<ReskinProblem | null>(null);
  const [runs, setRuns] = useState<ReskinRunRecord[]>([]);
  const [runThumbUrls, setRunThumbUrls] = useState<Record<string, string>>({});
  const [openingRunId, setOpeningRunId] = useState('');
  const [deletingIds, setDeletingIds] = useState<string[]>([]);
  const [animation, setAnimation] = useState('');
  const [playing, setPlaying] = useState(false);
  const [compareMode, setCompareMode] = useState<'original' | 'pose' | 'single'>('original');
  const [previewHideWeapons, setPreviewHideWeapons] = useState(false);
  const [poseBg, setPoseBg] = useState<'checker' | 'white' | 'black'>('checker');
  const [dragging, setDragging] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [lightbox, setLightbox] = useState<LightboxImage | null>(null);
  const [renamingRunId, setRenamingRunId] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [composerInitialBg, setComposerInitialBg] = useState<string | null>(null);
  const [composerOverrides, setComposerOverrides] = useState<Record<string, string>>({});
  const [stepComputedBg, setStepComputedBg] = useState<{ key: string; bg: string; hasSeparateOriginal?: boolean } | null>(null);
  const [liveGenRecord, setLiveGenRecord] = useState<ReskinRunRecord | null>(null);
  const [runRefBlobs, setRunRefBlobs] = useState<{
    runId: string;
    reference: Blob | null;
    weapon: Blob | null;
    companions: Record<string, Blob>;
  }>({
    runId: '',
    reference: null,
    weapon: null,
    companions: {},
  });
  const [composerVlmProgress, setComposerVlmProgress] = useState<VlmReviewLiveProgress | null>(null);
  const [composerPromptGate, setComposerPromptGate] = useState<VlmPromptActionGate | null>(null);
  const [stepVlmState, setStepVlmState] = useState<{ runId: string; progress: VlmReviewLiveProgress } | null>(null);
  const [stepPromptGateState, setStepPromptGateState] = useState<{ runId: string; gate: VlmPromptActionGate } | null>(null);
  const [poseQaRuntime, setPoseQaRuntime] = useState<Record<string, { status: 'auditing' | 'done' | 'error'; audit?: PoseVisualAudit; error?: string }>>({});
  const [poseQaManualReq, setPoseQaManualReq] = useState<{ key: string; seq: number }>({ key: '', seq: 0 });
  const poseQaAutoAttemptedRef = useRef(new Set<string>());
  const poseQaAutoSwitchedRef = useRef(new Set<string>());
  const poseQaHandledManualSeqRef = useRef(0);
  const poseQaBlobsRef = useRef<{ template: Blob | null; target: Blob | null; generated: Blob | null }>({
    template: null,
    target: null,
    generated: null,
  });
  const stepVlmProgress = selectedRunId && stepVlmState?.runId === selectedRunId ? stepVlmState.progress : null;
  const stepPromptGate = selectedRunId && stepPromptGateState?.runId === selectedRunId ? stepPromptGateState.gate : null;
  const makeStepVlmHandler = useCallback((targetRunId: string) => (prog: VlmReviewLiveProgress | null) => {
    setStepVlmState((prev) => {
      if (prog) return { runId: targetRunId, progress: prog };
      return prev?.runId === targetRunId ? null : prev;
    });
  }, []);
  const makeStepPromptGateHandler = useCallback((targetRunId: string) => (gate: VlmPromptActionGate | null) => {
    setStepPromptGateState((prev) => {
      if (gate) return { runId: targetRunId, gate };
      return prev?.runId === targetRunId ? null : prev;
    });
  }, []);

  const extraCompSig = Object.entries(extraCompanionPictures)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${blobObjectId(v)}`)
    .join(',');
  const composerMediaSig = `${blobObjectId(reference)}:${blobObjectId(weaponPicture)}:${blobObjectId(companionPicture)}:${extraCompSig}:${blobObjectId(own.design)}:${blobObjectId(own.pose)}`;
  const composerStrategySig = `${weaponPolicy}:${sharedLRPolicy}:${harmonizeEffects ? '1' : '0'}:${autoBudgetCap ?? ''}:${Object.entries(companionPolicies).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}=${v}`).join(',')}`;
  const composerOverrideScope = `${templateId}:${partMode}:${stylePresetId}:${stylePresetId === 'custom' ? customStylePrompt : ''}:${composerStrategySig}:${composerMediaSig}`;
  const [syncedComposerScope, setSyncedComposerScope] = useState(composerOverrideScope);
  if (syncedComposerScope !== composerOverrideScope) {
    setSyncedComposerScope(composerOverrideScope);
    if (Object.keys(composerOverrides).length > 0) setComposerOverrides({});
  }

  const updateComposerOverride = useCallback((slotKey: string, next: string | null) => {
    setComposerOverrides((current) => {
      if (next == null || !next.trim()) {
        if (!(slotKey in current)) return current;
        const copy = { ...current };
        delete copy[slotKey];
        return copy;
      }
      if (current[slotKey] === next) return current;
      return { ...current, [slotKey]: next };
    });
  }, []);

  const makeRunDraftPromptUpdater = useCallback((targetRunId: string) => (slotKey: string, next: string | null) => {
    if (targetRunId) reskinTaskManager.setDraftPrompt(targetRunId, slotKey, next);
  }, []);

  const runDraftPrompts = selectedRunId ? tm.draftPrompts[selectedRunId] : undefined;

  const openLightbox = useCallback((src: string, title: string, transparent?: boolean) => {
    if (src) setLightbox({ src, title, transparent });
  }, []);
  const [hoveredSheetSlot, setHoveredSheetSlot] = useState<HoveredSheetSlot | null>(null);
  const [generatedRefTab, setGeneratedRefTab] = useState<'ai' | 'pose' | 'template'>('ai');

  const openSeq = useRef(0);
  const runRevisionsRef = useRef(tm.runRevisions);
  runRevisionsRef.current = tm.runRevisions;
  const baseTitle = useRef(typeof document !== 'undefined' && document.title ? document.title : 'SPINE 换皮');
  const viewId = useRef('');
  const deletingRef = useRef(new Set<string>());
  const shownTemplate = useRef('');
  const thumbCacheRef = useRef(new Map<string, string>());
  const fileInput = useRef<HTMLInputElement>(null);
  const weaponInput = useRef<HTMLInputElement>(null);
  const weaponBox = useRef<HTMLDivElement>(null);
  const companionInput = useRef<HTMLInputElement>(null);
  const companionBox = useRef<HTMLDivElement>(null);
  const ownInputs = { design: useRef<HTMLInputElement>(null), pose: useRef<HTMLInputElement>(null) };
  const ownBoxes = { design: useRef<HTMLDivElement>(null), pose: useRef<HTMLDivElement>(null) };
  const earlyRefInputs = { design: useRef<HTMLInputElement>(null), pose: useRef<HTMLInputElement>(null) };
  const earlyReplaceInputs = { design: useRef<HTMLInputElement>(null), pose: useRef<HTMLInputElement>(null) };
  const sheetReplaceInputs = useRef<Record<number, HTMLInputElement | null>>({});
  const content = useRef<HTMLElement>(null);

  useEffect(() => {
    reskinTaskManager.setViewedRunId(selectedRunId);
  }, [selectedRunId]);

  const externalPendingStartedAtRef = useRef<Record<string, number>>({});
  const selectedRunFromList = selectedRunId ? (runs.find((entry) => entry.runId === selectedRunId) ?? null) : null;
  const externalPendingRecord = selectedRunId && !tm.tasks[selectedRunId]
    ? (view && view.record.runId === selectedRunId && isPendingStatus(view.record.status)
      ? view.record
      : selectedRunFromList && isPendingStatus(selectedRunFromList.status)
        ? selectedRunFromList
        : null)
    : null;
  const externalPendingTask = useMemo(() => {
    if (!externalPendingRecord) return null;
    const rid = externalPendingRecord.runId;
    if (!externalPendingStartedAtRef.current[rid]) {
      externalPendingStartedAtRef.current[rid] = Date.now();
    }
    return describePendingRunTask(externalPendingRecord, externalPendingStartedAtRef.current[rid]);
  }, [externalPendingRecord]);
  useEffect(() => {
    if (selectedRunId && !externalPendingRecord) {
      delete externalPendingStartedAtRef.current[selectedRunId];
    }
  }, [selectedRunId, externalPendingRecord]);
  const currentTask = selectedRunId ? (tm.tasks[selectedRunId] ?? externalPendingTask) : null;
  const isCurrentGenBusy = Boolean(currentTask && currentTask.kind !== 'edit');
  const isCurrentEditBusy = Boolean(currentTask && currentTask.kind === 'edit');
  const panelBusy = isCurrentGenBusy || isCurrentEditBusy;
  const currentProgress = isCurrentGenBusy ? currentTask!.progress : null;
  const currentActiveGen: ActiveGeneration | null = isCurrentGenBusy && currentTask ? {
    kind: currentTask.kind as GenerationKind,
    startedAt: currentTask.startedAt,
    title: currentTask.title,
    subject: currentTask.subject,
    redraw: currentTask.redraw,
    expectedRequests: currentTask.expectedRequests,
    regions: currentTask.regions,
    fake: currentTask.fake,
    modelName: currentTask.modelName,
    modelDetail: currentTask.modelDetail,
    modelTitle: currentTask.modelTitle,
    autoAdvance: currentTask.autoAdvance,
    autoStopping: currentTask.autoStopping,
    autoStepText: currentTask.autoStepText,
  } : null;
  const currentWorking: LocalWorkingHint | null = isCurrentEditBusy ? (currentTask?.working ?? null) : null;
  const currentOutcome = selectedRunId ? (tm.outcomes[selectedRunId] ?? null) : null;
  const currentProblem = (selectedRunId ? tm.problems[selectedRunId] : null) ?? pageProblem;
  const currentNotice = (selectedRunId ? tm.notices[selectedRunId] : '') || pageNotice;

  useEffect(() => {
    const base = baseTitle.current;
    if (tm.activeGenCount > 1) {
      const q = tm.queuedCount > 0 ? `·排队 ${tm.queuedCount}` : '';
      document.title = `生成中 ${tm.activeGenCount}${q} · ${base}`;
      return;
    }
    if (currentActiveGen) {
      const syncLiveTitle = () => {
        const sec = Math.max(0, Math.floor((Date.now() - currentActiveGen.startedAt) / 1000));
        const copy = describeGeneration(currentActiveGen, currentProgress, sec);
        document.title = `${copy.badge} ${formatClock(sec)} · ${base}`;
      };
      syncLiveTitle();
      const timer = window.setInterval(syncLiveTitle, 1000);
      return () => { window.clearInterval(timer); };
    }
    if (tm.activeGenCount === 1) {
      document.title = `后台生成中 1 · ${base}`;
      return;
    }
    if (tm.alerts.length > 0) {
      document.title = `✓ ${tm.alerts.length} 个任务有进展 · ${base}`;
      return;
    }
    if (currentOutcome?.tone === 'done') {
      document.title = `✓ ${currentOutcome.title} · ${base}`;
      const restore = () => { document.title = base; };
      window.addEventListener('focus', restore, { once: true });
      const timer = window.setTimeout(restore, 8000);
      return () => {
        window.removeEventListener('focus', restore);
        window.clearTimeout(timer);
        document.title = base;
      };
    }
    document.title = base;
  }, [tm.activeGenCount, tm.queuedCount, tm.alerts.length, currentActiveGen, currentProgress, currentOutcome]);

  const selectedSummary = useMemo(
    () => templates.find((entry) => entry.templateId === templateId) ?? null,
    [templates, templateId],
  );
  const template = selectedSummary
    ? (templateDetails[`${selectedSummary.templateId}:${selectedSummary.version}`] ?? null)
    : null;
  const ensureTemplateDetail = useCallback(async (summary: Pick<TemplateSummary, 'templateId' | 'version'>): Promise<StaticTemplate | null> => {
    const key = `${summary.templateId}:${summary.version}`;
    const existing = templateDetailsRef.current[key];
    if (existing) return existing;
    const loaded = await loadTemplateDetail(summary);
    if (loaded) {
      setTemplateDetails((prev) => (prev[key] === loaded ? prev : { ...prev, [key]: loaded }));
    }
    return loaded;
  }, []);
  useEffect(() => {
    if (!selectedSummary) return;
    if (templateDetailsRef.current[`${selectedSummary.templateId}:${selectedSummary.version}`]) return;
    void ensureTemplateDetail(selectedSummary).catch(() => undefined);
  }, [selectedSummary, ensureTemplateDetail]);
  const model = models.find((entry) => entry.id === modelId) ?? null;
  const syncTemplateDna = useMemo(() => (template ? resolveTemplateDnaForPlan(template) : null), [template]);
  const templateDnaCacheKey = template ? `${template.templateId}:${template.version}` : '';
  const templateDna: TemplateDnaV23 | null = syncTemplateDna ?? (templateDnaCacheKey ? (asyncDnaByKey[templateDnaCacheKey] ?? null) : null);

  useEffect(() => {
    if (!template || syncTemplateDna || !templateDnaCacheKey) return undefined;
    if (asyncDnaByKey[templateDnaCacheKey]) return undefined;
    const controller = new AbortController();
    void loadTemplateSpineFiles(template, controller.signal)
      .then(({ skeletonBytes }) => {
        if (controller.signal.aborted) return;
        const doc = readSkel(skeletonBytes);
        const overrides = (template.custom as (StaticTemplate['custom'] & { templateDnaOverrides?: TemplateDnaUserOverrides | null }) | undefined)?.templateDnaOverrides ?? null;
        const computed = buildTemplateDna(template, doc, {
          rigProfile: template.custom?.rigProfile,
          overrides,
        });
        setAsyncDnaByKey((prev) => (prev[templateDnaCacheKey] ? prev : { ...prev, [templateDnaCacheKey]: computed }));
      })
      .catch(() => undefined);
    return () => { controller.abort(); };
  }, [template, syncTemplateDna, templateDnaCacheKey, asyncDnaByKey]);

  const canReshape = template ? canReshapeWeaponInMode(template, partMode, templateDna) : false;
  const hasTemplateWeapons = useMemo(
    () => Boolean(template && ((templateDna?.weaponGroups.length ?? 0) > 0 || canReshape || classifyParts(template).some((p) => p.lane === 'weapon'))),
    [template, templateDna, canReshape],
  );
  const hasTemplateEffectsOrCompanions = useMemo(
    () => Boolean(
      template && (
        (templateDna && (
          templateDna.effectRegions.length > 0
          || templateDna.companions.length > 0
          || templateDna.visibility.sampledOccludedRegions.length > 0
        ))
        || classifyParts(template).some((p) => p.lane === 'effect')
      ),
    ),
    [template, templateDna],
  );

  const dnaInitScope = `${templateId}:${templateDna ? `${templateDna.algorithmRevision}:${templateDna.templateVersion}` : 'pending'}`;
  const [syncedDnaInitScope, setSyncedDnaInitScope] = useState('');
  if (syncedDnaInitScope !== dnaInitScope) {
    setSyncedDnaInitScope(dnaInitScope);
    const defaults = defaultUserReskinConfig(templateDna, {
      partMode,
      withDesign,
      hasWeaponReference: Boolean(canReshape && weaponPicture),
      weaponPolicy: canReshape && weaponPicture ? 'custom_ref' : 'keep_original',
      sharedLRPolicy: templateDna?.sharedLrPairs.some((p) => p.splitByDefault) ? 'auto_dna' : 'force_symmetric_reuse',
      harmonizeEffects: hasTemplateEffectsOrCompanions,
      autoBudgetCap,
    });
    setWeaponPolicy(defaults.weaponPolicy);
    setCompanionPolicies(defaults.companionPolicies);
    setSharedLRPolicy(defaults.sharedLRPolicy);
    setHarmonizeEffects(defaults.harmonizeEffects);
  }

  const effectiveWeaponPolicy: ReskinWeaponPolicy = !hasTemplateWeapons
    ? 'keep_original'
    : weaponPolicy === 'custom_ref' && (!canReshape || !weaponPicture)
      ? 'keep_original'
      : weaponPolicy;
  const hasWeaponRef = Boolean(canReshape && weaponPicture && effectiveWeaponPolicy === 'custom_ref');
  const plan = useMemo(() => {
    if (!template) return [];
    const skip = firstGenerationSkippedWeapons(template, partMode, hasWeaponRef);
    return estimateFirstGenerationSheets(template, partMode, skip.size ? skip : undefined);
  }, [template, partMode, hasWeaponRef]);
  const needsSetup = !fake && modelsLoaded && !model;
  const detailOptions = model?.capabilities.resolutions ? { resolutions: model.capabilities.resolutions, qualities: model.capabilities.qualities ?? [] } : null;
  const detail = nearestImageDetail(detailOptions ?? {}, wantedDetail);
  const choice = fake || !model ? null : { ...model, detail };

  const refreshRunsTimerRef = useRef<number | null>(null);
  const refreshRunsSeqRef = useRef(0);
  const refreshRuns = useCallback(() => {
    if (refreshRunsTimerRef.current !== null) return;
    refreshRunsTimerRef.current = window.setTimeout(() => {
      refreshRunsTimerRef.current = null;
      const seq = ++refreshRunsSeqRef.current;
      void listRuns().then((next) => {
        if (seq !== refreshRunsSeqRef.current) return;
        setRuns(next);
        if (!next.some((run) => isPendingStatus(run.status))) setPageNotice((current) => (current === RESUME_NOTICE ? '' : current));
      });
    }, 24);
  }, []);
  useEffect(() => () => {
    if (refreshRunsTimerRef.current !== null) window.clearTimeout(refreshRunsTimerRef.current);
  }, []);

  useEffect(() => {
    refreshRuns();
  }, [tm.runsRevision, refreshRuns]);

  useEffect(() => subscribeRunsChanged((event) => {
    reskinTaskManager.notifyExternalChange(event.runId);
  }), []);

  useEffect(() => {
    let cancelled = false;
    const activeIds = new Set(runs.slice(0, 60).map((run) => run.runId));
    const cache = thumbCacheRef.current;
    let pruned = false;
    for (const [id, url] of cache.entries()) {
      if (!activeIds.has(id)) {
        URL.revokeObjectURL(url);
        cache.delete(id);
        pruned = true;
      }
    }
    const missing = [...activeIds].filter((id) => !cache.has(id));
    if (pruned && !missing.length) {
      setRunThumbUrls(Object.fromEntries(cache.entries()));
      return;
    }
    if (!missing.length) return;
    void getRunThumbnails(missing).then((blobs) => {
      if (cancelled) return;
      let added = false;
      for (const [id, blob] of Object.entries(blobs)) {
        if (!cache.has(id) && activeIds.has(id)) {
          cache.set(id, URL.createObjectURL(blob));
          added = true;
        }
      }
      if (added || pruned) setRunThumbUrls(Object.fromEntries(cache.entries()));
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [runs]);

  useEffect(() => () => {
    for (const url of thumbCacheRef.current.values()) URL.revokeObjectURL(url);
    thumbCacheRef.current.clear();
  }, []);

  const loadModels = useCallback(() => {
    void sessionBootstrap.catch(() => undefined)
      .then(() => listGenerationModelCatalogFromHost('component'))
      .then(({ choices }) => {
        const usable = choices.filter((entry) => isReskinModel(entry) && entry.credentialConfigured);
        setModels(usable);
        const last = readLastModel();
        const preferred = last ? usable.find((entry) => modelKeyOf(entry) === last) : undefined;
        setModelId((current) =>
          preferred?.id ??
          (usable.some((entry) => entry.id === current) ? current : (usable[0]?.id ?? '')),
        );
      })
      .catch(() => setModels([]))
      .finally(() => setModelsLoaded(true));
  }, [sessionBootstrap]);

  useEffect(() => {
    const onPreferredChanged = (event: Event) => {
      const nextKey =
        (event as CustomEvent<{ modelKey?: string }>).detail?.modelKey ?? readLastModel();
      if (!nextKey) return;
      setModels((currentModels) => {
        const matched = currentModels.find((entry) => modelKeyOf(entry) === nextKey);
        if (matched) setModelId(matched.id);
        return currentModels;
      });
    };
    window.addEventListener('spine:preferred-model-changed', onPreferredChanged);
    return () => window.removeEventListener('spine:preferred-model-changed', onPreferredChanged);
  }, []);

  const pickModel = (id: string) => {
    setModelId(id);
    const picked = models.find((entry) => entry.id === id);
    try { if (picked) window.localStorage.setItem(LAST_MODEL_KEY, modelKeyOf(picked)); } catch { /* ignore */ }
  };

  const pickDetail = (change: { resolution?: ImageResolution; quality?: ImageQuality }) => {
    const next = { ...wantedDetail, ...change };
    setWantedDetail(next);
    try { window.localStorage.setItem(LAST_DETAIL_KEY, JSON.stringify(next)); } catch { /* ignore */ }
  };

  const toggleAutoAdvance = (checked: boolean) => {
    setAutoAdvance(checked);
    try { window.localStorage.setItem(LAST_AUTO_KEY, checked ? '1' : '0'); } catch { /* ignore */ }
  };

  const lastTemplatesSigRef = useRef('');
  const lastDeletedSigRef = useRef('');
  const refreshTemplates = useCallback(async () => {
    const { templates: ready, shippedTemplates, deleted, library: found } = await loadReskinTemplateIndex();
    setLibrary(found);
    if (shippedTemplates.length > 0) {
      setTemplateDetails((prev) => {
        let changed = false;
        let next = prev;
        for (const tpl of shippedTemplates) {
          const key = `${tpl.templateId}:${tpl.version}`;
          if (!prev[key]) {
            if (!changed) { next = { ...prev }; changed = true; }
            next[key] = tpl;
          }
        }
        return next;
      });
    }
    if (found === 'unreachable') {
      setTemplates((now) => [...now.filter((entry) => entry.isCustom), ...ready]);
    } else {
      const nextSig = ready.map((entry) => `${entry.templateId}:${entry.version}:${entry.name}:${entry.code}:${entry.updatedAt ?? ''}`).join('|');
      if (nextSig !== lastTemplatesSigRef.current) {
        lastTemplatesSigRef.current = nextSig;
        setTemplates(ready);
      }
      const nextDelSig = deleted.map((entry) => `${entry.templateId}:${entry.deletedAt}:${entry.name}:${entry.code}`).join('|');
      if (nextDelSig !== lastDeletedSigRef.current) {
        lastDeletedSigRef.current = nextDelSig;
        setDeletedTemplates(deleted);
      }
    }
    const last = readLastTemplate();
    setTemplateId((current) => {
      if (current && ready.some((entry) => entry.templateId === current)) return current;
      if (last && ready.some((entry) => entry.templateId === last)) return last;
      return ready[0]?.templateId ?? '';
    });
  }, []);

  useEffect(() => {
    const onFocus = () => { void refreshTemplates().catch(() => undefined); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [refreshTemplates]);

  useEffect(() => {
    void refreshTemplates().catch((reason) => setPageProblem(problemFor(reason)));
    loadModels();
    void listRuns().then((existing) => {
      setRuns(existing);
      if (existing.some((run) => isPendingStatus(run.status))) setPageNotice(RESUME_NOTICE);
      return reskinTaskManager.resumePendingRuns();
    }).catch(() => []).finally(() => {
      refreshRuns();
    });
  }, [loadModels, refreshRuns, refreshTemplates]);

  useEffect(() => {
    if (!reference) { setReferenceUrl(''); return; }
    const url = URL.createObjectURL(reference); setReferenceUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [reference]);

  useEffect(() => {
    if (!weaponPicture) { setWeaponUrl(''); return; }
    const url = URL.createObjectURL(weaponPicture); setWeaponUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [weaponPicture]);

  useEffect(() => {
    if (!companionPicture) { setCompanionUrl(''); return; }
    const url = URL.createObjectURL(companionPicture); setCompanionUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [companionPicture]);

  useEffect(() => {
    const made: Record<string, string> = {};
    for (const [assetId, blob] of Object.entries(extraCompanionPictures)) {
      made[assetId] = URL.createObjectURL(blob);
    }
    setExtraCompanionUrls(made);
    return () => { for (const url of Object.values(made)) URL.revokeObjectURL(url); };
  }, [extraCompanionPictures]);

  useEffect(() => {
    const made = { design: own.design ? URL.createObjectURL(own.design) : '', pose: own.pose ? URL.createObjectURL(own.pose) : '' };
    setOwnUrls(made);
    return () => { for (const url of Object.values(made)) if (url) URL.revokeObjectURL(url); };
  }, [own]);

  useEffect(() => {
    const made = { design: earlyRefs.design ? URL.createObjectURL(earlyRefs.design) : '', pose: earlyRefs.pose ? URL.createObjectURL(earlyRefs.pose) : '' };
    setEarlyRefUrls(made);
    return () => { for (const url of Object.values(made)) if (url) URL.revokeObjectURL(url); };
  }, [earlyRefs]);

  useEffect(() => {
    setLightbox(null);
    if (!view) { setRawUrls(null); return; }
    const made: string[] = [];
    const url = (blob: Blob | null) => { if (!blob) return ''; const value = URL.createObjectURL(blob); made.push(value); return value; };
    setRawUrls({
      runId: view.record.runId,
      sheets: view.sheets.map((sheet) => ({
        original: url(sheet.original),
        templateOriginal: url(sheet.templateOriginal),
        poseDecomposed: url(sheet.poseDecomposed),
        current: url(sheet.current),
        plan: sheet.plan,
      })),
      thumbs: Object.fromEntries(view.parts.map((part) => [part.regionName, url(part.thumb)])),
      design: url(view.designSheet),
      pose: url(view.poseImage),
      poseTemplate: url(view.poseTemplate),
      designs: Object.fromEntries(view.designs.map((entry) => [entry.index, url(entry.image)])),
      poses: Object.fromEntries(view.poses.map((entry) => [entry.index, url(entry.image)])),
      ...(view.multiViewPosePanels?.length
        ? {
            multiViewPanels: view.multiViewPosePanels.map((panel) => ({
              viewGroupId: panel.viewGroupId,
              view: panel.view,
              label: panel.label,
              guideUrl: url(panel.guideBlob),
              poseUrl: url(panel.poseBlob),
              requestIndex: panel.requestIndex,
              isStandalone: panel.isStandalone,
            })),
          }
        : {}),
    });
    return () => { for (const value of made) URL.revokeObjectURL(value); };
  }, [view?.record.runId, view?.sheets, view?.parts, view?.designSheet, view?.poseImage, view?.poseTemplate, view?.designs, view?.poses, view?.multiViewPosePanels]); // eslint-disable-line react-hooks/exhaustive-deps

  const viewPoseTracksRef = view?.poseTracks;
  useEffect(() => {
    if (!view || !viewPoseTracksRef || viewPoseTracksRef.length === 0) {
      setRawPoseTrackUrls(null);
      return undefined;
    }
    const made: string[] = [];
    const makeUrl = (blob: Blob | null) => {
      if (!blob) return '';
      const val = URL.createObjectURL(blob);
      made.push(val);
      return val;
    };
    const byKey: Record<string, RawPoseTrackUrlEntry> = {};
    for (const track of viewPoseTracksRef) {
      const key = poseTrackKeyOf(track);
      byKey[key] = {
        poseTemplateUrl: makeUrl(track.poseTemplate),
        poseImageUrl: makeUrl(track.poseImage),
        poses: Object.fromEntries(track.poses.map((entry) => [entry.index, makeUrl(entry.image)])),
      };
    }
    setRawPoseTrackUrls({ runId: view.record.runId, byKey });
    return () => {
      for (const value of made) URL.revokeObjectURL(value);
    };
  }, [view?.record.runId, viewPoseTracksRef]); // eslint-disable-line react-hooks/exhaustive-deps

  const [weaponPlaces, setWeaponPlaces] = useState<{ key: string; at: (size: number, turn: number) => FixedImagePlace[] } | null>(null);
  const [weaponMove, setWeaponMove] = useState<{ runId: string; size?: number; turn?: number }>({ runId: '' });
  const [headPlaces, setHeadPlaces] = useState<{ key: string; at: (size: number, rise: number, shift: number, turn: number) => SlotLocalTransform[] | null } | null>(null);
  const [headMove, setHeadMove] = useState<{ runId: string; size?: number; rise?: number; shift?: number; turn?: number }>({ runId: '' });

  const viewMatchesSelection = Boolean(view && view.record.runId === selectedRunId);
  const activeView = viewMatchesSelection ? view : null;
  const viewAt: ReskinAt | null = activeView
    ? (
      atOf(activeView.record)
      ?? (
        isCurrentGenBusy && currentTask && activeView.record.checkpoint === currentTask.runningAt
          ? currentTask.runningAt
          : null
      )
    )
    : null;
  const isFinalStage = viewAt === 'generated' || viewAt === 'preview' || viewAt === 'done';
  const at: ReskinAt | null = isCurrentGenBusy && currentTask ? currentTask.runningAt : viewAt;
  const showView = Boolean(activeView && urls && viewAt && !(isCurrentGenBusy && currentTask && currentTask.runningAt !== viewAt));

  viewId.current = selectedRunId;
  const shownKey = activeView ? `${activeView.record.runId}:${viewAt}` : '';
  const scrollToRun = useCallback((defer = false) => {
    const go = () => {
      const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      content.current?.scrollTo({ top: 0, behavior: smooth ? 'smooth' : 'auto' });
    };
    if (defer) window.requestAnimationFrame(go);
    else go();
  }, []);

  const [revisitKey, setRevisitKey] = useState(shownKey);
  const preferLatestEarly = useRef('');
  if (revisitKey !== shownKey) { setRevisitKey(shownKey); setRevisiting(null); setHoveredSheetSlot(null); preferLatestEarly.current = ''; }
  useEffect(() => {
    if (!shownKey) return;
    scrollToRun();
  }, [shownKey, scrollToRun]);

  const choosePicture = useCallback((file: Blob | null) => {
    if (!file || submitting) return;
    setReference(file);
    setPageProblem(null);
    if (!skinNameManual) {
      const suggested = skinNameFromFile(file);
      if (suggested) setSkinName(suggested);
    }
  }, [submitting, skinNameManual]);

  const chooseWeaponPicture = useCallback((file: Blob | null) => {
    if (!file || submitting) return;
    setWeaponPicture(file);
    setWeaponPolicy('custom_ref');
    setPageProblem(null);
  }, [submitting]);

  const templateCompanions = templateDna?.companions ?? [];
  const primaryTemplateCompanion = templateCompanions[0] ?? null;

  const chooseCompanionPicture = useCallback((file: Blob | null, assetId?: string) => {
    if (!file || submitting) return;
    const targetId = assetId ?? primaryTemplateCompanion?.assetId;
    if (!targetId || targetId === primaryTemplateCompanion?.assetId) {
      setCompanionPicture(file);
    } else {
      setExtraCompanionPictures((prev) => ({ ...prev, [targetId]: file }));
    }
    if (targetId) {
      setCompanionPolicies((prev) => (prev[targetId] === 'redesign' ? prev : { ...prev, [targetId]: 'redesign' }));
    }
    setPageProblem(null);
  }, [submitting, primaryTemplateCompanion?.assetId]);

  const chooseOwn = useCallback((kind: OwnKind, file: Blob | null) => {
    if (!file || submitting) return;
    setOwn((now) => ({ ...now, [kind]: file })); setPageProblem(null);
  }, [submitting]);

  useEffect(() => {
    if (composerMode !== 'single' || Boolean(selectedRunId)) return;
    if (settingsOpen || Boolean(lightbox) || Boolean(templateWindow)) return;
    const onPaste = (event: ClipboardEvent) => {
      const file = firstImage(event.clipboardData?.files);
      if (!file) return;
      event.preventDefault();
      const ownKind = (['design', 'pose'] as const).find((kind) => ownBoxes[kind].current?.contains(document.activeElement));
      if (canReshape && weaponBox.current?.contains(document.activeElement)) chooseWeaponPicture(file);
      else if (templateCompanions.length > 0 && companionBox.current?.contains(document.activeElement)) chooseCompanionPicture(file, primaryTemplateCompanion?.assetId);
      else if (ownKind) chooseOwn(ownKind, file);
      else choosePicture(file);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [composerMode, selectedRunId, settingsOpen, lightbox, templateWindow, choosePicture, chooseWeaponPicture, chooseCompanionPicture, chooseOwn, canReshape, templateCompanions.length, primaryTemplateCompanion?.assetId]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { setSettingsOpen(false); loadModels(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [settingsOpen, loadModels]);

  function pickTemplate(id: string) {
    setTemplateId(id);
    try { window.localStorage.setItem(LAST_TEMPLATE_KEY, id); } catch { /* ignore */ }
  }

  function openUpload() {
    setPageProblem(null);
    if (library === 'none') setPageProblem({ text: '工作台还是旧版本。先双击「停止工作台.cmd」，再双击「启动工作台.cmd」，就能上传模板了。' });
    else setTemplateWindow({ edit: null });
  }
  function closeTemplateWindow() { setTemplateWindow(null); void refreshTemplates().catch(() => undefined); }

  async function templateSaved(saved: StaticTemplate, isNew: boolean) {
    setTemplateWindow(null); setPageProblem(null); pickTemplate(saved.templateId);
    setPageNotice(isNew ? `「${templateLabel(saved).name}」已保存并自动选中。` : `「${templateLabel(saved).name}」的修改已保存。`);
    primeTemplateCache(saved);
    const savedKey = `${saved.templateId}:${saved.version}`;
    setTemplateDetails((prev) => ({ ...prev, [savedKey]: saved }));
    const savedSummary = summaryOfTemplate(saved);
    lastTemplatesSigRef.current = '';
    setTemplates((now) => [savedSummary, ...now.filter((entry) => entry.templateId !== saved.templateId)]);
    await refreshTemplates().catch(() => undefined);
  }

  async function bringBack(entry: DeletedTemplate) {
    setPageProblem(null);
    try { await restoreTemplate(entry.templateId); } catch (reason) { setPageProblem({ text: templateErrorText(reason) }); }
    await refreshTemplates().catch(() => undefined);
  }

  function removePicture() {
    setReference(null);
    if (!skinNameManual) setSkinName('');
    if (fileInput.current) fileInput.current.value = '';
  }

  function removeWeaponPicture() {
    setWeaponPicture(null);
    setWeaponPolicy((current) => (current === 'custom_ref' ? 'keep_original' : current));
    if (weaponInput.current) weaponInput.current.value = '';
  }

  function removeCompanionPicture(assetId?: string) {
    if (!assetId || assetId === primaryTemplateCompanion?.assetId) {
      setCompanionPicture(null);
      if (companionInput.current) companionInput.current.value = '';
      return;
    }
    setExtraCompanionPictures((prev) => {
      if (!(assetId in prev)) return prev;
      const copy = { ...prev };
      delete copy[assetId];
      return copy;
    });
  }

  function removeOwn(kind: OwnKind) {
    setOwn((now) => ({ ...now, [kind]: null }));
    const input = ownInputs[kind].current;
    if (input) input.value = '';
  }

  function chooseEarlyRef(kind: OwnKind, file: Blob | null) {
    if (!file || panelBusy) return;
    setEarlyRefs((now) => ({ ...now, [kind]: file }));
    if (selectedRunId) reskinTaskManager.setProblem(selectedRunId, null);
  }

  function clearEarlyRef(kind: OwnKind) {
    setEarlyRefs((now) => ({ ...now, [kind]: null }));
    const input = earlyRefInputs[kind].current;
    if (input) input.value = '';
  }

  function closeSettings() { setSettingsOpen(false); loadModels(); }

  function clearRunView() {
    setView(null);
    setPlaying(false);
    setPreviewHideWeapons(false);
    setRenamingRunId('');
  }

  /** Switches to the spacious New Run Studio without interrupting any background tasks! */
  function newRun() {
    openSeq.current += 1;
    setOpeningRunId('');
    setSelectedRunId('');
    clearRunView();
    setPageNotice('');
    setPageProblem(null);
    content.current?.scrollTo({ top: 0 });
  }

  function resetComposerDraft() {
    setPrompt('');
    setComposerOverrides({});
    setSkinName('');
    setSkinNameManual(false);
    removePicture();
    removeWeaponPicture();
    setCompanionPicture(null);
    setExtraCompanionPictures({});
    if (companionInput.current) companionInput.current.value = '';
    removeOwn('design');
    removeOwn('pose');
  }

  function onDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault(); setDragging(false);
    choosePicture(firstImage(event.dataTransfer?.files));
  }

  const openRun = useCallback(async (runId: string, seq = openSeq.current): Promise<boolean> => {
    const next = await loadReskinRunView(runId);
    if (openSeq.current !== seq || deletingRef.current.has(runId) || viewId.current !== runId) return false;
    if (shownTemplate.current !== next.template.templateId) {
      shownTemplate.current = next.template.templateId;
      setAnimation(idleAnimationOf(next.template));
      setPlaying(false);
    }
    setView(next);
    const code = next.record.errorCode;
    if (code === 'RESKIN_GENERATION_INTERRUPTED') {
      const wave = latestSheetGroup(next.record.requests);
      const left = next.record.requests.filter((request) => request.kind === 'sheet' && request.group === wave && request.status !== 'received').length;
      reskinTaskManager.setNotice(runId, `上次生成被中断，还有 ${left} 张部件版未发出。点击「开始生成部件」将只发送剩余部分。`);
    } else if (code === 'RESKIN_REPAINT_INTERRUPTED') {
      reskinTaskManager.setNotice(runId, ERROR_TEXT[code]);
    } else if (code && next.record.checkpoint === 'sheets') {
      reskinTaskManager.setNotice(runId, `${errorTextOf(code) ?? `请求未成功（${code}）。`}已生成的图均已保留，点击「开始生成部件」仅发送剩余部分。`);
    }
    return true;
  }, []);

  const showRunById = useCallback(async (runId: string) => {
    if (!runId || deletingRef.current.has(runId)) return;
    const prevRunId = viewId.current;
    if (prevRunId !== runId) {
      if (prevRunId) {
        clearEarlyRef('design');
        clearEarlyRef('pose');
      }
      setEarlyRefDragging(null);
      setLightbox(null);
      setHoveredSheetSlot(null);
      setInspectorTab('parts');
    }
    const seq = ++openSeq.current;
    viewId.current = runId;
    lastLoadedRev.current = { runId, rev: runRevisionsRef.current[runId] ?? 0 };
    setSelectedRunId(runId);
    setOpeningRunId(runId);
    setPageNotice('');
    setPageProblem(null);
    setRenamingRunId('');
    try {
      const fresh = await getRun(runId);
      if (openSeq.current !== seq || deletingRef.current.has(runId)) return;
      if (!fresh) {
        if (viewId.current === runId) { setSelectedRunId(''); clearRunView(); }
        setRuns((now) => now.filter((entry) => entry.runId !== runId));
        setPageNotice('这条任务记录已被删除。');
        scrollToRun(true);
        return;
      }
      const liveTask = reskinTaskManager.getTask(runId);
      if (!atOf(fresh)) {
        if ((liveTask && liveTask.kind !== 'edit') || isPendingStatus(fresh.status)) {
          try { await openRun(runId, seq); } catch { clearRunView(); }
          scrollToRun(true);
          return;
        }
        clearRunView();
        const noticeText = fresh.errorCode === 'RESKIN_RECEIVE_PAUSED'
          ? ERROR_TEXT.RESKIN_RECEIVE_PAUSED
          : fresh.errorCode && fresh.status === 'failed'
            ? `任务未完成：${problemFor(new Error(fresh.errorCode)).text}`
            : `当前状态：${STATUS_TEXT[fresh.status] ?? ''}`;
        reskinTaskManager.setNotice(runId, noticeText);
        scrollToRun(true);
        return;
      }
      const opened = await openRun(fresh.runId, seq);
      if (!opened || openSeq.current !== seq) return;
      const weaponNote = fresh.status === 'waiting' && !fresh.errorCode ? weaponNoticeOf(fresh) : '';
      if (weaponNote) reskinTaskManager.setNotice(runId, weaponNote);
    } catch (reason) {
      if (openSeq.current !== seq || deletingRef.current.has(runId)) return;
      if ((reason instanceof Error ? reason.message : '') === 'RESKIN_RUN_DELETED') return;
      clearRunView();
      reskinTaskManager.setNotice(runId, reason instanceof Error && reason.message === 'RESKIN_TEMPLATE_CHANGED' ? '该记录的模板或图片已不存在。' : problemFor(reason).text);
      scrollToRun(true);
    } finally {
      setOpeningRunId((current) => (current === runId ? '' : current));
    }
  }, [openRun, scrollToRun]);

  const deepLinkedRef = useRef(false);
  useEffect(() => {
    if (deepLinkedRef.current) return;
    deepLinkedRef.current = true;
    const requested = new URLSearchParams(window.location.search).get('run');
    if (requested) void showRunById(requested);
  }, [showRunById]);

  const selectedRunRevision = selectedRunId ? (tm.runRevisions[selectedRunId] ?? 0) : 0;
  const lastLoadedRev = useRef<{ runId: string; rev: number }>({ runId: '', rev: -1 });
  useEffect(() => {
    if (!selectedRunId) {
      lastLoadedRev.current = { runId: '', rev: -1 };
      return;
    }
    if (lastLoadedRev.current.runId === selectedRunId && lastLoadedRev.current.rev === selectedRunRevision) return;
    lastLoadedRev.current = { runId: selectedRunId, rev: selectedRunRevision };
    if (selectedRunRevision === 0) return;
    const seq = ++openSeq.current;
    void getRun(selectedRunId).then((fresh) => {
      if (openSeq.current !== seq || deletingRef.current.has(selectedRunId) || viewId.current !== selectedRunId) return;
      if (!fresh) { setSelectedRunId(''); clearRunView(); return; }
      if (atOf(fresh) || isPendingStatus(fresh.status)) {
        return openRun(selectedRunId, seq);
      }
      if (!reskinTaskManager.getTask(selectedRunId)) {
        clearRunView();
      }
      return undefined;
    }).catch(() => undefined);
  }, [selectedRunId, selectedRunRevision, openRun]);

  const effectiveReference = reference ?? own.design ?? own.pose;
  const canStart = Boolean(template && effectiveReference && !submitting && (fake || model));
  const ownGiven = (['design', 'pose'] as const).filter((kind) => own[kind]);
  const startAtDesign = withDesign && !own.design && !own.pose;
  const startAtPose = withDesign && Boolean(own.design) && !own.pose;

  useEffect(() => {
    const primary = startAtPose && own.design ? own.design : effectiveReference;
    if (!primary) {
      setComposerInitialBg(null);
      return;
    }
    let cancelled = false;
    void (async () => {
      const blobs: Blob[] = [primary];
      if (startAtDesign && hasWeaponRef && weaponPicture) blobs.push(weaponPicture);
      if (startAtPose && reference && own.design) blobs.unshift(reference);
      const decoded: RgbaImage[] = [];
      for (const blob of blobs) {
        const png = await normalizeReferenceImage(blob);
        if (cancelled) return;
        decoded.push(decodePng(new Uint8Array(await png.arrayBuffer())));
      }
      if (!cancelled && decoded.length) {
        setComposerInitialBg(pickBackgroundColor(decoded));
      }
    })().catch(() => {
      if (!cancelled) setComposerInitialBg(null);
    });
    return () => { cancelled = true; };
  }, [effectiveReference, reference, own.design, weaponPicture, hasWeaponRef, startAtDesign, startAtPose]);

  useEffect(() => {
    if (!selectedRunId || !isCurrentGenBusy) {
      setLiveGenRecord(null);
      return;
    }
    let cancelled = false;
    void getRun(selectedRunId).then((fresh) => {
      if (!cancelled) setLiveGenRecord(fresh ?? null);
    }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [selectedRunId, isCurrentGenBusy, currentProgress?.stage, currentProgress?.detail?.sheet, tm.runsRevision]);

  const pickStylePreset = useCallback((next: ReskinStylePresetId) => {
    const normalized = normalizeReskinStylePresetId(next, DEFAULT_UI_STYLE_PRESET_ID);
    setStylePresetId(normalized);
    try { window.localStorage.setItem(LAST_STYLE_PRESET_KEY, normalized); } catch { /* ignore */ }
  }, []);

  const changeCustomStylePrompt = useCallback((next: string) => {
    setCustomStylePrompt(next);
    try { window.localStorage.setItem(LAST_CUSTOM_STYLE_KEY, next); } catch { /* ignore */ }
  }, []);

  const singleBudget = useMemo(() => {
    if (!template) return null;
    return estimateReskinRequestBudget({
      template,
      partMode,
      withDesign,
      hasOwnDesign: Boolean(own.design),
      hasOwnPose: Boolean(own.pose),
      hasWeaponReference: hasWeaponRef,
      userPrompt: prompt,
      dna: templateDna,
      weaponPolicy: effectiveWeaponPolicy,
      companionPolicies,
      sharedLRPolicy,
      harmonizeEffects,
      autoBudgetCap,
    });
  }, [
    template, partMode, withDesign, own.design, own.pose,
    hasWeaponRef, prompt, templateDna,
    effectiveWeaponPolicy, companionPolicies, sharedLRPolicy, harmonizeEffects, autoBudgetCap,
  ]);

  const budgetCapWarning = useMemo(() => {
    if (!singleBudget || autoBudgetCap === null) return '';
    if (singleBudget.exceedsAutoBudgetCapAtMin) {
      return `当前基础请求（${singleBudget.baseRequests} 次）高于设定上限（${autoBudgetCap} 次），自动直出将在触达上限前暂停等待确认。`;
    }
    if (singleBudget.exceedsAutoBudgetCapAtMax) {
      return `若触发可选补全版，总请求最多 ${singleBudget.maxTotal} 次（高于上限 ${autoBudgetCap} 次），超限时将自动降级同调换色或暂停确认。`;
    }
    return '';
  }, [singleBudget, autoBudgetCap]);

  const activeCompanionReferences = useMemo(() => {
    const out: Record<string, Blob> = {};
    for (let i = 0; i < templateCompanions.length; i += 1) {
      const comp = templateCompanions[i];
      const policy = companionPolicies[comp.assetId] ?? comp.defaultPolicy;
      if (policy === 'hide') continue;
      const blob = i === 0 ? companionPicture : (extraCompanionPictures[comp.assetId] ?? null);
      if (blob) out[comp.assetId] = blob;
    }
    return out;
  }, [templateCompanions, companionPolicies, companionPicture, extraCompanionPictures]);

  const activeCompanionRefAssetIds = useMemo(
    () => Object.keys(activeCompanionReferences),
    [activeCompanionReferences],
  );

  const composerPromptPreview = useMemo(() => buildComposerPromptPreviews({
    template,
    userPrompt: prompt,
    partMode,
    withDesign,
    autoAdvance,
    hasWeaponReference: hasWeaponRef,
    ...(activeCompanionRefAssetIds.length > 0 ? { companionReferenceAssetIds: activeCompanionRefAssetIds } : {}),
    hasOwnDesign: Boolean(own.design),
    hasOwnPose: Boolean(own.pose),
    hasSeparateCharacterAndDesign: Boolean(reference && own.design && reference !== own.design),
    poseIsOnlyReference: Boolean(!reference && !own.design && own.pose),
    initialBackgroundColor: composerInitialBg,
    stylePresetId,
    stylePrompt: stylePresetId === 'custom' ? customStylePrompt : undefined,
    dna: templateDna,
    weaponPolicy: effectiveWeaponPolicy,
    companionPolicies,
    sharedLRPolicy,
    harmonizeEffects,
    autoBudgetCap,
  }), [
    template, prompt, partMode, withDesign, autoAdvance, hasWeaponRef, activeCompanionRefAssetIds,
    own.design, own.pose, reference, composerInitialBg, stylePresetId, customStylePrompt,
    templateDna, effectiveWeaponPolicy, companionPolicies, sharedLRPolicy, harmonizeEffects, autoBudgetCap,
  ]);

  const openSettingsDrawer = useCallback(() => setSettingsOpen(true), []);

  const composerReviewImages = useMemo<PromptReviewImageMap>(() => ({
    ...buildComposerReviewImages({
      items: composerPromptPreview.items,
      characterReference: effectiveReference ?? null,
      weaponReference: hasWeaponRef ? weaponPicture : null,
      companionReferences: activeCompanionReferences,
      ownDesign: own.design,
      ownPose: own.pose,
    }),
    hasRedrawIntent: Boolean(prompt.trim() || (stylePresetId === 'custom' && customStylePrompt.trim())),
    onOpenSettings: openSettingsDrawer,
  }), [composerPromptPreview.items, effectiveReference, hasWeaponRef, weaponPicture, activeCompanionReferences, own.design, own.pose, prompt, stylePresetId, customStylePrompt, openSettingsDrawer]);

  async function submitSingle(overrides?: {
    withDesign?: boolean;
    autoAdvance?: boolean;
    focusNew?: boolean;
    custom?: {
      template: StaticTemplate;
      reference: Blob;
      weaponPicture: Blob | null;
      companionReferences?: Readonly<Record<string, Blob>>;
      prompt: string;
      designSheet: Blob | null;
      poseImage: Blob | null;
      partMode: ReskinPartMode;
      stylePresetId?: ReskinStylePresetId;
      stylePrompt?: string;
      skinName?: string;
      userConfig?: Partial<UserReskinConfig>;
      weaponPolicy?: ReskinWeaponPolicy;
      companionPolicies?: Record<string, ReskinCompanionPolicy>;
      sharedLRPolicy?: ReskinSharedLrPolicy;
      harmonizeEffects?: boolean;
      autoBudgetCap?: number | null;
    };
  }) {
    if (submitting || (!overrides?.custom && composerVlmProgress)) return;
    const effectiveWithDesign = overrides?.withDesign ?? withDesign;
    const effectiveAuto = overrides?.autoAdvance ?? autoAdvance;
    const src = overrides?.custom ?? (template && effectiveReference ? {
      template,
      reference: effectiveReference,
      weaponPicture: hasWeaponRef ? weaponPicture : null,
      ...(activeCompanionRefAssetIds.length > 0 ? { companionReferences: activeCompanionReferences } : {}),
      prompt,
      designSheet: own.design,
      poseImage: own.pose,
      partMode,
      stylePresetId,
      stylePrompt: stylePresetId === 'custom' ? customStylePrompt : undefined,
      skinName: skinName.trim(),
      userConfig: {
        partMode,
        withDesign: effectiveWithDesign,
        hasWeaponReference: hasWeaponRef,
        weaponPolicy: effectiveWeaponPolicy,
        companionPolicies: { ...companionPolicies },
        sharedLRPolicy,
        harmonizeEffects,
        autoBudgetCap,
      } satisfies UserReskinConfig,
      weaponPolicy: effectiveWeaponPolicy,
      companionPolicies: { ...companionPolicies },
      sharedLRPolicy,
      harmonizeEffects,
      autoBudgetCap,
    } : null);
    if (!src) return;
    if (!fake && !model) { setSettingsOpen(true); return; }

    setSubmitting(true);
    setPageProblem(null);
    setPageNotice('');
    try {
      const submitPayload: SubmitReskinInput = {
        template: src.template,
        reference: src.reference,
        weaponPicture: src.weaponPicture,
        ...(src.companionReferences && Object.keys(src.companionReferences).length > 0
          ? { companionReferences: src.companionReferences }
          : {}),
        prompt: src.prompt,
        designSheet: src.designSheet,
        poseImage: src.poseImage,
        withDesign: effectiveWithDesign,
        partMode: src.partMode,
        stylePresetId: src.stylePresetId,
        stylePrompt: src.stylePrompt,
        skinName: src.skinName,
        autoAdvance: effectiveAuto,
        choice,
        fake,
        ...(src.userConfig ? { userConfig: src.userConfig } : {}),
        ...(src.weaponPolicy ? { weaponPolicy: src.weaponPolicy } : {}),
        ...(src.companionPolicies ? { companionPolicies: src.companionPolicies } : {}),
        ...(src.sharedLRPolicy ? { sharedLRPolicy: src.sharedLRPolicy } : {}),
        ...(src.harmonizeEffects !== undefined ? { harmonizeEffects: src.harmonizeEffects } : {}),
        ...(src.autoBudgetCap !== undefined ? { autoBudgetCap: src.autoBudgetCap } : {}),
        ...(!overrides?.custom && Object.keys(composerOverrides).length > 0 ? { customPrompts: composerOverrides } : {}),
      };
      const record = await reskinTaskManager.submitNewRun(submitPayload);
      if (!overrides?.custom) {
        resetComposerDraft();
      }
      await showRunById(record.runId);
    } catch (reason) {
      if ((reason instanceof Error ? reason.message : '') !== 'RESKIN_RUN_DELETED') {
        setPageProblem(problemFor(reason));
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function submitBatchRuns(items: Array<{
    template: StaticTemplate;
    reference: Blob;
    weaponPicture: Blob | null;
    companionReferences?: Readonly<Record<string, Blob>>;
    skinName: string;
    prompt: string;
    customPrompts?: Readonly<Record<string, string>>;
    userConfig: UserReskinConfig;
    weaponPolicy: ReskinWeaponPolicy;
    companionPolicies: Record<string, ReskinCompanionPolicy>;
    sharedLRPolicy: ReskinSharedLrPolicy;
    harmonizeEffects: boolean;
    autoBudgetCap: number | null;
  }>): Promise<boolean> {
    if (submitting || !items.length) return false;
    if (!fake && !model) { setSettingsOpen(true); return false; }
    setSubmitting(true);
    setPageProblem(null);
    setPageNotice('');
    try {
      const batchInputs: Array<SubmitReskinInput & {
        userConfig?: Partial<UserReskinConfig>;
        weaponPolicy?: ReskinWeaponPolicy;
        companionPolicies?: Record<string, ReskinCompanionPolicy>;
        sharedLRPolicy?: ReskinSharedLrPolicy;
        harmonizeEffects?: boolean;
        autoBudgetCap?: number | null;
      }> = items.map((item) => ({
        template: item.template,
        reference: item.reference,
        weaponPicture: item.weaponPicture,
        ...(item.companionReferences && Object.keys(item.companionReferences).length > 0
          ? { companionReferences: item.companionReferences }
          : {}),
        prompt: item.prompt,
        withDesign,
        partMode,
        stylePresetId,
        stylePrompt: stylePresetId === 'custom' ? customStylePrompt : undefined,
        skinName: item.skinName,
        autoAdvance,
        choice,
        fake,
        customPrompts: item.customPrompts,
        userConfig: item.userConfig,
        weaponPolicy: item.weaponPolicy,
        companionPolicies: item.companionPolicies,
        sharedLRPolicy: item.sharedLRPolicy,
        harmonizeEffects: item.harmonizeEffects,
        autoBudgetCap: item.autoBudgetCap,
      }));
      const result = await reskinTaskManager.submitBatch(batchInputs);
      if (result.started.length) {
        await showRunById(result.started[0].runId);
        const failSuffix = result.failed.length ? `（${result.failed.length} 条图片未通过校验）` : '';
        reskinTaskManager.setNotice(
          result.started[0].runId,
          `已批量加入 ${result.started.length} 个并行任务（最大 ${pool.maxConcurrency} 路并发）${failSuffix}，可在左侧队列随时切换查看。`,
        );
      }
      if (result.failed.length && !result.started.length) {
        setPageProblem(result.failed[0].problem);
      }
      return result.started.length > 0;
    } catch (reason) {
      setPageProblem(problemFor(reason));
      return false;
    } finally {
      setSubmitting(false);
    }
  }

  /** Local edit scoped strictly to the open runId; transparently unlocks `done` runs into `preview` if needed. */
  function edit(action: () => Promise<unknown>, shown = false, says: LocalWorkingHint | null = null, keepDoneState = false): boolean {
    if (!activeView || panelBusy) return false;
    const runId = activeView.record.runId;
    const label = runDisplayLabel(templateLabel(activeView.template).name, activeView.record.skinName);
    const where = viewAt ?? 'done';
    const needsUnlock = !keepDoneState && activeView.record.status === 'done' && !activeView.readOnly;
    void reskinTaskManager.runLocalEdit({
      runId,
      where,
      displayLabel: label,
      fake: activeView.record.fake,
      working: says,
      action: async () => {
        if (needsUnlock) await setReskinCheckpoint(runId, 'preview');
        return action();
      },
      afterSuccess: async (value) => {
        if (deletingRef.current.has(runId) || viewId.current !== runId) return false;
        if (shown && !needsUnlock) {
          setView((now) => (now && now.record.runId === runId ? { ...now, record: value as ReskinRunRecord } : now));
          return true;
        }
        const seq = ++openSeq.current;
        return openRun(runId, seq);
      },
    });
    return true;
  }

  async function drawEarly(step: 'design' | 'pose') {
    if (!activeView || panelBusy || stepVlmProgress) return;
    if (needsSetup && !activeView.record.fake) { setSettingsOpen(true); return; }
    const runId = activeView.record.runId;
    const label = runDisplayLabel(templateLabel(activeView.template).name, activeView.record.skinName);
    if (step === 'design') {
      const hadPicture = Boolean(urls?.design);
      const result = await reskinTaskManager.runEarlyStep({
        runId,
        step: 'design',
        note: earlyNotes.design,
        choice,
        fake: activeView.record.fake,
        displayLabel: label,
        hadPicture,
        extraRef: earlyRefs.design,
        basePoseIndex: null,
      });
      if (result.ok) {
        preferLatestEarly.current = `${runId}:design`;
        setEarlyPick(null);
        setRunEarlyNote(runId, 'design', '');
        clearEarlyRef('design');
      }
      return;
    }

    const rawTracks = activeView.poseTracks;
    const isMultiPose = Boolean(rawTracks && rawTracks.length > 1);
    const anyTrackHasPose = isMultiPose
      ? rawTracks!.some((t) => t.poses.length > 0 || Boolean(t.poseImage))
      : Boolean(urls?.pose);
    const hadPicture = Boolean(posePicture);
    const targetTrackEntityId: string | null | undefined = !isMultiPose || !anyTrackHasPose
      ? undefined
      : selectedPoseRawTrack
        ? (selectedPoseRawTrack.kind === 'protagonist'
          ? (selectedPoseRawTrack.entityId ?? 'protagonist')
          : (selectedPoseRawTrack.entityId ?? undefined))
        : undefined;
    const basePoseIndex = hadPicture && activePoseRedrawMode === 'edit' && earlyIndex !== undefined
      ? earlyIndex
      : null;
    const customSlotKey = isMultiPose && selectedPoseRawTrack && selectedPoseRawTrack.kind !== 'protagonist' && selectedPoseRawTrack.entityId
      ? `pose:companion:${selectedPoseRawTrack.entityId}`
      : 'pose';
    const customPromptForTrack = runDraftPrompts?.[customSlotKey]
      ?? (customSlotKey !== 'pose' ? runDraftPrompts?.[`companion-pose:${selectedPoseRawTrack?.entityId}`] : undefined);
    const isInitialMultiTrackDraw = isMultiPose && !anyTrackHasPose;

    const result = await reskinTaskManager.runEarlyStep({
      runId,
      step: 'pose',
      note: activePoseNote,
      choice,
      fake: activeView.record.fake,
      displayLabel: label,
      hadPicture,
      extraRef: earlyRefs.pose,
      basePoseIndex,
      ...(!isInitialMultiTrackDraw && customPromptForTrack !== undefined ? { customPrompt: customPromptForTrack } : {}),
      ...(runDraftPrompts && Object.keys(runDraftPrompts).length > 0 ? { customPrompts: runDraftPrompts } : {}),
      ...(targetTrackEntityId !== undefined ? { targetTrackEntityId } : {}),
    });
    if (result.ok) {
      if (isMultiPose) {
        if (!anyTrackHasPose) {
          const keysToClear = ['pose'];
          for (const trk of rawTracks ?? []) {
            if (trk.kind !== 'protagonist' && trk.entityId) {
              keysToClear.push(`pose:companion:${trk.entityId}`, `companion-pose:${trk.entityId}`);
            }
          }
          reskinTaskManager.clearDraftPrompts(runId, keysToClear);
          preferLatestEarly.current = `${runId}:pose:*`;
          setPosePickByTrack((prev) => {
            const copy = { ...prev };
            for (const k of Object.keys(copy)) {
              if (k.startsWith(`${runId}:`)) delete copy[k];
            }
            return copy;
          });
        } else {
          const keysToClear = customSlotKey !== 'pose' && selectedPoseRawTrack?.entityId
            ? [customSlotKey, `companion-pose:${selectedPoseRawTrack.entityId}`]
            : ['pose'];
          reskinTaskManager.clearDraftPrompts(runId, keysToClear);
          preferLatestEarly.current = `${runId}:pose:${activePoseTrackKey}`;
          setPosePickByTrack((prev) => {
            const scoped = `${runId}:${activePoseTrackKey}`;
            if (!(scoped in prev)) return prev;
            const copy = { ...prev };
            delete copy[scoped];
            return copy;
          });
        }
        setActivePoseNote('');
        setActivePoseRedrawMode('edit');
      } else {
        reskinTaskManager.clearDraftPrompts(runId, ['pose']);
        preferLatestEarly.current = `${runId}:pose`;
        setEarlyPick(null);
        setRunEarlyNote(runId, 'pose', '');
        setPoseRedrawModeByRun((prev) => (prev[runId] === 'edit' ? prev : { ...prev, [runId]: 'edit' }));
      }
      clearEarlyRef('pose');
    }
  }

  async function generate() {
    if (!activeView || panelBusy || stepVlmProgress) return;
    if (needsSetup && !activeView.record.fake) { setSettingsOpen(true); return; }
    const runId = activeView.record.runId;
    const label = runDisplayLabel(templateLabel(activeView.template).name, activeView.record.skinName);
    const expected = Math.max(1, sheetsNeedRegenerate ? (regenerateSheetsCount + regenerateWeaponsCount) : (pendingSheets + pendingWeapons));
    await reskinTaskManager.runGenerateSheets({
      runId,
      choice,
      fake: activeView.record.fake,
      displayLabel: label,
      expectedRequests: expected,
    });
  }

  async function repaint(regions: string[], note: string, partRef: Blob | null, repaintMode: ReskinPartMode, customPrompts?: Readonly<Record<string, string>>): Promise<boolean> {
    if (!activeView || panelBusy) return false;
    if (needsSetup && !activeView.record.fake) { setSettingsOpen(true); return false; }
    const runId = activeView.record.runId;
    const label = runDisplayLabel(templateLabel(activeView.template).name, activeView.record.skinName);
    if (activeView.record.status === 'done' && !activeView.readOnly) {
      await setReskinCheckpoint(runId, 'preview');
    }
    return reskinTaskManager.runRepaint({
      runId,
      where: viewAt === 'done' ? 'preview' : (viewAt ?? 'preview'),
      regions,
      note,
      reference: partRef,
      partMode: repaintMode,
      choice,
      fake: activeView.record.fake,
      displayLabel: label,
      expectedRequests: Math.max(1, costFor(regions, repaintMode, Boolean(partRef))),
      customPrompts,
    });
  }

  function startAutoContinue() {
    if (!activeView || panelBusy || stepVlmProgress) return;
    if (needsSetup && !activeView.record.fake) { setSettingsOpen(true); return; }
    const label = runDisplayLabel(templateLabel(activeView.template).name, activeView.record.skinName);
    reskinTaskManager.startAutoAdvance(activeView.record.runId, choice, activeView.record.fake, label);
  }

  async function backToComposer() {
    if (!activeView || panelBusy) return;
    try { await discardPreparedRun(activeView.record.runId); } catch (reason) { setPageProblem({ text: problemFor(reason).text }); return; }
    openSeq.current += 1;
    setOpeningRunId('');
    setSelectedRunId('');
    clearRunView();
    setPageNotice('');
    refreshRuns();
    content.current?.scrollTo({ top: 0, behavior: 'smooth' });
  }

  async function retryCurrentProblem() {
    if (submitting) return;
    if (selectedRunId) {
      const rec = activeView?.record ?? await getRun(selectedRunId).catch(() => undefined);
      if (rec) {
        const picture = await getBlob(blobKey.reference(rec.runId)).catch(() => undefined);
        const summaryFallback = templates.find((entry) => entry.templateId === rec.templateId) ?? null;
        const tpl = activeView?.template
          ?? await findCurrentTemplate(rec.templateId).catch(() => null)
          ?? (summaryFallback ? await ensureTemplateDetail(summaryFallback).catch(() => null) : null)
          ?? null;
        if (picture && tpl) {
          const weaponPictureOfRun = rec.hasWeaponReference ? (await getBlob(blobKey.weaponReference(rec.runId)).catch(() => undefined)) ?? null : null;
          const compRefsOfRun: Record<string, Blob> = {};
          for (const assetId of rec.companionReferenceAssetIds ?? []) {
            const cBlob = await getBlob(blobKey.companionReference(rec.runId, assetId)).catch(() => undefined);
            if (cBlob) compRefsOfRun[assetId] = cBlob;
          }
          const ownOfRun = async (index: number | null | undefined) => (
            index != null && rec.requests[index]?.uploaded
              ? (await getBlob(blobKey.result(rec.runId, index)).catch(() => undefined)) ?? null
              : null
          );
          await submitSingle({
            withDesign: false,
            autoAdvance: false,
            focusNew: true,
            custom: {
              template: tpl,
              reference: picture,
              weaponPicture: weaponPictureOfRun,
              ...(Object.keys(compRefsOfRun).length > 0 ? { companionReferences: compRefsOfRun } : {}),
              prompt: rec.userPrompt,
              designSheet: await ownOfRun(rec.design),
              poseImage: await ownOfRun(rec.pose),
              partMode: rec.partMode ?? 'template',
              stylePresetId: rec.stylePresetId ?? 'none',
              stylePrompt: rec.stylePrompt,
              skinName: rec.skinName,
              userConfig: rec.userConfig,
              weaponPolicy: rec.weaponPolicy,
              companionPolicies: rec.companionPolicies,
              sharedLRPolicy: rec.sharedLRPolicy,
              harmonizeEffects: rec.harmonizeEffects,
              autoBudgetCap: rec.autoBudgetCap,
            },
          });
          return;
        }
      }
    }
    if (canStart) {
      await submitSingle({ withDesign: false, autoAdvance: false, focusNew: true });
    }
  }

  async function retry(rec: ReskinRunRecord, owner: StaticTemplate) {
    if (rec.requests.some((request) => request.kind === 'design' && request.status === 'received' && (!request.uploaded || request.fromStep))) {
      setSubmitting(true); setPageProblem(null); setPageNotice('');
      try {
        const repeated = await repeatFromDesign(rec.runId);
        await showRunById(repeated.runId);
        reskinTaskManager.setNotice(repeated.runId, '已沿用上次的三视图，免重复生成。确认后点击「满意，下一步」。');
      } catch (reason) {
        setPageProblem({ text: problemFor(reason).text });
      } finally {
        setSubmitting(false);
        refreshRuns();
      }
      return;
    }
    const picture = await getBlob(blobKey.reference(rec.runId));
    if (!picture) { setPageProblem({ text: '原角色图已不存在，请新建换皮并重新上传。' }); return; }
    const weaponPictureOfRun = rec.hasWeaponReference ? (await getBlob(blobKey.weaponReference(rec.runId))) ?? null : null;
    const compRefsOfRun: Record<string, Blob> = {};
    for (const assetId of rec.companionReferenceAssetIds ?? []) {
      const cBlob = await getBlob(blobKey.companionReference(rec.runId, assetId)).catch(() => undefined);
      if (cBlob) compRefsOfRun[assetId] = cBlob;
    }
    const ownOfRun = async (index: number | null | undefined) => (index != null && rec.requests[index]?.uploaded ? (await getBlob(blobKey.result(rec.runId, index))) ?? null : null);
    const current = await findCurrentTemplate(rec.templateId).catch(() => null) ?? owner;
    await submitSingle({
      withDesign: false,
      autoAdvance: false,
      focusNew: true,
      custom: {
        template: current,
        reference: picture,
        weaponPicture: weaponPictureOfRun,
        ...(Object.keys(compRefsOfRun).length > 0 ? { companionReferences: compRefsOfRun } : {}),
        prompt: rec.userPrompt,
        designSheet: await ownOfRun(rec.design),
        poseImage: await ownOfRun(rec.pose),
        partMode: rec.partMode ?? 'template',
        stylePresetId: rec.stylePresetId ?? 'none',
        stylePrompt: rec.stylePrompt,
        skinName: rec.skinName,
        userConfig: rec.userConfig,
        weaponPolicy: rec.weaponPolicy,
        companionPolicies: rec.companionPolicies,
        sharedLRPolicy: rec.sharedLRPolicy,
        harmonizeEffects: rec.harmonizeEffects,
        autoBudgetCap: rec.autoBudgetCap,
      },
    });
  }

  async function cancelRun(runId: string) {
    if (!runId) return;
    await reskinTaskManager.cancelRun(runId);
  }

  async function download(rec: ReskinRunRecord) {
    if (downloading) return;
    setDownloading(true);
    try {
      downloadBlobFile(await exportReskinRunZip(rec.runId), reskinZipFilename(rec));
      if (rec.status === 'waiting' && (rec.checkpoint === 'generated' || rec.checkpoint === 'preview') && !activeView?.readOnly && !panelBusy) {
        await setReskinCheckpoint(rec.runId, 'done').catch(() => undefined);
        reskinTaskManager.notifyExternalChange(rec.runId);
      }
      reskinTaskManager.setNotice(rec.runId, '已导出 Spine 压缩包：解压后可直接导入 Spine 3.8 或双击包内启动脚本打开。');
    } catch (reason) {
      reskinTaskManager.setProblem(rec.runId, problemFor(reason));
    } finally {
      setDownloading(false);
    }
  }

  async function handleBatchExport(runIds: string[]) {
    if (batchExporting || !runIds.length) return;
    setBatchExporting(true);
    setPageProblem(null);
    try {
      const { blob, exportedCount, skippedCount } = await exportReskinBatchZip(runIds);
      const day = new Date().toISOString().slice(0, 10);
      downloadBlobFile(blob, `SPINE换皮批量导出-${day}-${exportedCount}套.zip`);
      setPageNotice(`已打包下载 ${exportedCount} 套换皮文件${skippedCount ? `（跳过 ${skippedCount} 条未完成记录）` : ''}。`);
    } catch (reason) {
      setPageProblem(problemFor(reason));
    } finally {
      setBatchExporting(false);
    }
  }

  async function downloadPart(regionName: string) {
    if (!activeView) return;
    try {
      downloadBlobFile(await reskinPartPicture(activeView.record.runId, regionName), `${regionName.replaceAll('/', '_')}.png`);
    } catch (reason) {
      reskinTaskManager.setProblem(activeView.record.runId, { text: problemFor(reason).text });
    }
  }

  function replaceEarly(step: 'design' | 'pose', file: File): boolean {
    if (!activeView) return false;
    const runId = activeView.record.runId;
    if (step === 'design') {
      return edit(async () => {
        const updated = await uploadDesignSheet(runId, file);
        preferLatestEarly.current = `${runId}:design`;
        setEarlyPick(null);
        reskinTaskManager.setOutcome(runId, {
          tone: 'done', kind: 'design', title: '已替换三视图',
          detail: '本地替换不消耗请求，可随时切回旧版',
        });
        return updated;
      });
    }
    const rawTracks = activeView.poseTracks;
    const isMultiPose = Boolean(rawTracks && rawTracks.length > 1);
    const targetTrack = isMultiPose ? selectedPoseRawTrack : null;
    const targetEntityId = targetTrack && targetTrack.kind !== 'protagonist' ? targetTrack.entityId : undefined;
    const trackKey = targetTrack ? poseTrackKeyOf(targetTrack) : 'protagonist';
    const trackTitle = targetTrack ? `已替换「${targetTrack.label}」同姿势图` : '已替换同姿势图';
    return edit(async () => {
      const updated = await uploadPoseImage(runId, file, targetEntityId);
      if (isMultiPose) {
        preferLatestEarly.current = `${runId}:pose:${trackKey}`;
        setPosePickByTrack((prev) => {
          const scoped = `${runId}:${trackKey}`;
          if (!(scoped in prev)) return prev;
          const copy = { ...prev };
          delete copy[scoped];
          return copy;
        });
      } else {
        preferLatestEarly.current = `${runId}:pose`;
        setEarlyPick(null);
      }
      reskinTaskManager.setOutcome(runId, {
        tone: 'done', kind: 'pose', title: trackTitle,
        detail: '本地替换不消耗请求，可随时切回旧版',
      });
      return updated;
    });
  }

  function replaceSheet(sheetIndex: number, file: File): boolean {
    if (!activeView) return false;
    const runId = activeView.record.runId;
    return edit(async () => {
      const updated = await uploadReskinSheet(runId, sheetIndex, file);
      reskinTaskManager.setOutcome(runId, { tone: 'done', kind: 'repaint', title: `已替换部件版 ${sheetIndex + 1}`, detail: '本地切分贴回完成（0 请求），不满意可在右侧撤销' });
      return updated;
    });
  }

  function uploadPart(regionName: string, file: File): boolean {
    if (!activeView) return false;
    const runId = activeView.record.runId;
    return edit(async () => {
      const { record: updated, notes } = await uploadReskinPart(runId, regionName, file);
      if (notes.length) reskinTaskManager.setNotice(runId, notes.map((note) => UPLOAD_NOTE_TEXT[note]).join(''));
      return updated;
    });
  }

  async function runAwaitableSheetPartEdit(action: (targetRunId: string) => Promise<unknown>): Promise<void> {
    if (!activeView || panelBusy) throw new Error('当前任务有其他操作正在进行，请稍候再试。');
    const targetRunId = activeView.record.runId;
    const label = runDisplayLabel(templateLabel(activeView.template).name, activeView.record.skinName);
    reskinTaskManager.clearDraftPrompts(targetRunId);
    const result = await reskinTaskManager.runLocalEdit({
      runId: targetRunId,
      where: 'sheets',
      displayLabel: label,
      fake: activeView.record.fake,
      working: { where: 'widen', text: '正在更新单部件裁剪并刷新轮廓图…' },
      action: () => action(targetRunId),
      afterSuccess: async () => {
        if (deletingRef.current.has(targetRunId) || viewId.current !== targetRunId) return false;
        const seq = ++openSeq.current;
        return openRun(targetRunId, seq);
      },
    });
    if (!result.ok) {
      throw new Error(result.error?.text ?? '更新单部件裁剪失败');
    }
  }

  function hidePart(regionName: string): boolean {
    if (!activeView) return false;
    return edit(() => hideReskinPart(activeView.record.runId, regionName));
  }

  function expandPart(regionName: string, change: { limit?: number; fill?: boolean }): boolean {
    if (!activeView) return false;
    return edit(() => setReskinPartWiden(activeView.record.runId, regionName, change), false, { where: 'part-widen', text: '正在更新网格扩展…' });
  }

  async function saveSkinRename(runId: string) {
    const cleaned = renameDraft.trim().slice(0, 60);
    setRenamingRunId('');
    const updated = await setReskinMeta(runId, { skinName: cleaned });
    if (updated && viewId.current === runId) {
      setView((now) => (now && now.record.runId === runId ? { ...now, record: updated } : now));
    }
    refreshRuns();
  }

  async function remove(rec: ReskinRunRecord) {
    const runId = rec.runId;
    if (deletingRef.current.has(runId)) return;
    deletingRef.current.add(runId);
    setDeletingIds([...deletingRef.current]);
    const wasPending = Boolean(reskinTaskManager.getTask(runId)) || isPendingStatus(rec.status);
    const wasShown = viewId.current === runId;
    if (wasShown || openingRunId === runId) {
      openSeq.current += 1;
      setOpeningRunId('');
      if (wasShown) {
        viewId.current = '';
        setSelectedRunId('');
        clearRunView();
      }
    }
    try {
      await reskinTaskManager.deleteRun(runId);
      setRuns((now) => now.filter((entry) => entry.runId !== runId));
      if (wasPending) setPageNotice(`已删除「${runDisplayLabel(runNameOf(rec), rec.skinName)}」并停止生成。`);
      else if (wasShown) setPageNotice('');
    } catch (reason) {
      setPageProblem({ text: problemFor(reason).text });
    } finally {
      deletingRef.current.delete(runId);
      setDeletingIds([...deletingRef.current]);
      refreshRuns();
    }
  }

  const record = activeView?.record ?? null;
  const runFake = record?.fake ?? fake;
  const fakeSuffix = runFake ? '（模拟）' : '';
  const warning = record && (record.warnings.includes('many-suspect') || record.warnings.includes('aspect-mismatch') || record.warnings.includes('weapon-cropped'));
  const status: ShellStatus = fake ? { tone: 'pending', text: '离线模拟模式' }
    : !modelsLoaded ? { tone: 'pending', text: '正在检查接口…' }
      : model ? { tone: 'ok', text: model.modelName } : { tone: 'warn', text: '未配置生图模型' };
  const runName = activeView ? templateLabel(activeView.template).name : '';
  const runFullTitle = activeView ? runDisplayLabel(runName, activeView.record.skinName) : '';

  const viewSizes = useMemo(() => (activeView?.parts ?? []).map((part) => ({ regionName: part.regionName, width: part.width, height: part.height, weapon: part.lane === 'weapon' })), [activeView]);
  const viewFreeSizes = useMemo(() => {
    if (!activeView) return [];
    const freeSet = new Set(activeView.parts.filter((part) => part.freeCandidate).map((part) => part.regionName));
    const originals = new Map(activeView.template.runtimeSets[0].parts.map((part) => [part.regionName, part.region]));
    const viewDna = resolveTemplateDnaForPlan(activeView.template);
    const compKindByRegion = new Map<string, string>();
    for (const comp of viewDna?.companions ?? []) {
      for (const rName of comp.regions) compKindByRegion.set(rName, comp.kind);
    }
    const savedFree = new Map<string, { width: number; height: number }>();
    const completedWave = latestCompletedSheetGroup(activeView.record.requests) ?? latestSheetGroup(activeView.record.requests);
    for (const req of activeView.record.requests) {
      if ((req.kind === 'sheet' || req.kind === 'repaint') && req.group === completedWave && req.freeParts) {
        for (const [name, placement] of Object.entries(req.freeParts)) savedFree.set(name, placement);
      }
    }
    return activeView.parts.map((part) => {
      const saved = savedFree.get(part.regionName);
      if (saved) return { regionName: part.regionName, width: saved.width, height: saved.height, weapon: part.lane === 'weapon' };
      const baseName = part.regionName.replace(/__LR_(?:L|R)$/u, '');
      const orig = originals.get(part.regionName) ?? originals.get(baseName);
      const compKind = compKindByRegion.get(part.regionName) ?? compKindByRegion.get(baseName);
      if (compKind && orig && (compKind === 'phantom_avatar' || freeSet.has(part.regionName) || freeSet.has(baseName))) {
        const room = Math.min(96, Math.max(12, Math.ceil(0.22 * Math.max(orig.originalWidth, orig.originalHeight))));
        return {
          regionName: part.regionName,
          width: orig.originalWidth + 2 * room,
          height: orig.originalHeight + 2 * room,
          weapon: false,
        };
      }
      if (!freeSet.has(part.regionName) && !freeSet.has(baseName)) {
        return { regionName: part.regionName, width: part.width, height: part.height, weapon: part.lane === 'weapon' };
      }
      const box = orig ? freePlacement({ width: orig.originalWidth, height: orig.originalHeight }) : { width: part.width, height: part.height };
      return { regionName: part.regionName, width: box.width, height: box.height, weapon: part.lane === 'weapon' };
    });
  }, [activeView]);
  const viewHasWeaponRef = Boolean(activeView?.record.hasWeaponReference);
  const viewHasTemplateWeapons = useMemo(() => (activeView ? classifyParts(activeView.template).some((part) => part.lane === 'weapon') : false), [activeView]);

  const previewRepaintPromptsFor = useCallback((regions: string[], mode: ReskinPartMode, note: string, hasPartRef: boolean) => {
    if (!activeView) return [];
    return buildRepaintPromptPreviews({
      record: activeView.record,
      template: activeView.template,
      selectedRegions: regions,
      partMode: mode,
      note,
      hasPartReference: hasPartRef,
      templateSizes: viewSizes,
      freeSizes: viewFreeSizes,
      slotLabels: activeView.slotLabels,
    });
  }, [activeView, viewSizes, viewFreeSizes]);

  const costFor = useCallback(
    (regions: string[], mode: ReskinPartMode, hasPartRef = false) => previewRepaintPromptsFor(regions, mode, '', hasPartRef).length,
    [previewRepaintPromptsFor],
  );

  const hasRequest = (kind: 'design' | 'pose') => Boolean(activeView?.record.requests.some((request) => request.kind === kind));
  const hasDesignStep = Boolean(at === 'design' || at === 'pose' || hasRequest('design'));
  const hasPoseStep = Boolean(at === 'design' || at === 'pose' || hasRequest('pose'));
  const hasGenerated = Boolean(activeView && hasCompletedGeneration(activeView.record));
  const hasCompletedOnce = Boolean(activeView && (viewAt === 'done' || activeView.record.completedAt));
  const activeWave = record ? latestSheetGroup(record.requests) : 0;
  const activeWaveSheets = record ? record.requests.filter((request) => request.kind === 'sheet' && request.group === activeWave) : [];
  const activeWaveWeapons = record ? record.requests.filter((request) => request.kind === 'weapon' && request.group === activeWave) : [];
  const activeWaveHasSent = activeWaveSheets.some((request) => Boolean(request.operationId) || request.status === 'received')
    || activeWaveWeapons.some((request) => Boolean(request.operationId) || request.status === 'received');
  const activeWaveCompleted = hasGenerated && activeWaveSheets.length > 0 && activeWaveSheets.every((request) => request.status === 'received');
  const activeWavePartial = activeWaveHasSent && !activeWaveCompleted;
  const widen = activeView?.record.widen ?? null;
  const canChangeWiden = Boolean(activeView && !activeView.readOnly && !activeWavePartial);
  const canReturnToPose = Boolean(
    canChangeWiden && (
      (hasGenerated && hasPoseStep)
      || (activeView?.record.pose != null && (!activeView.record.requests[activeView.record.pose]?.uploaded || Boolean(activeView.record.requests[activeView.record.pose]?.fromStep)))
    ),
  );
  const reachedSteps = useMemo(() => {
    const set = new Set<StepTarget>();
    if (!activeView || !viewAt || activeView.readOnly) return set;
    if (hasGenerated) {
      if (hasDesignStep) set.add('design');
      if (hasPoseStep) set.add('pose');
      if (activeView.record.requests.some((request) => request.kind === 'sheet')) set.add('sheets');
      set.add('generated');
      set.add('preview');
      if (hasCompletedOnce) set.add('done');
    } else {
      if (viewAt === 'pose' && hasDesignStep) set.add('design');
      if (viewAt === 'sheets') {
        if (canChangeWiden && hasDesignStep) set.add('design');
        if (canReturnToPose && hasPoseStep) set.add('pose');
      }
      if (viewAt === 'design' && activeView.record.design != null && latestPose(activeView.record.requests, activeView.record.design) !== null) {
        set.add('pose');
      }
    }
    return set;
  }, [activeView, viewAt, hasGenerated, hasCompletedOnce, hasDesignStep, hasPoseStep, canChangeWiden, canReturnToPose]);

  function jumpToStep(target: StepTarget) {
    if (!activeView || panelBusy || activeView.readOnly || target === viewAt) return;
    setRevisiting(null);
    void edit(() => setReskinCheckpoint(activeView.record.runId, target), false, null, true);
  }

  const widenChoice = activeView ? widenChoiceOf(activeView.record) : null;
  const widenOn = Boolean(widen?.enabled && (widenChoice === 'pose' || widen.mode === 'even'));
  const growthPercent = Math.round((widen && (widenChoice === 'pose' || widen.mode === 'even') ? widen.limit ?? (widenChoice === 'pose' ? GROWTH_LIMIT : EVEN_GROWTH) : widenChoice === 'pose' ? GROWTH_LIMIT : EVEN_GROWTH) * 100);
  const growthKey = activeView ? `${activeView.record.runId}:${viewAt}:${growthPercent}` : '';
  const growthText = growthDraft?.key === growthKey ? growthDraft.text : String(growthPercent);
  const typedGrowth = (): number | null => { const value = Number(growthText.trim().replace(/[%％]$/u, '')); return growthText.trim() && Number.isFinite(value) ? clampGrowth(value / 100) : null; };
  const widenText = !activeView || !widenChoice ? ''
    : widenChoice === 'pose' ? widen!.enabled ? `已按同姿势图加宽 ${Object.keys(widen!.parts).length} 个部件（上限 ${growthPercent}%）。` : '已关闭加宽，沿用模板原轮廓。'
      : widenOn ? `${Object.keys(widen!.parts).length} 个衣服部件已均匀加宽 ${growthPercent}%。`
        : `可开启均匀加宽（${GROWTH_RANGE[0] * 100}–${GROWTH_RANGE[1] * 100}%）。`;
  const changeWiden = (change: { enabled?: boolean }) => {
    if (!activeView) return;
    const limit = typedGrowth() ?? growthPercent / 100;
    if (edit(() => setReskinWiden(activeView.record.runId, { ...change, limit }), false, { where: 'widen', text: '正在重算轮廓加宽并排布部件版…' })) setGrowthDraft(null);
  };

  const reshapedPart = activeView?.parts.find((part) => part.reshapable);
  const weaponFit = activeView && reshapedPart && reshapedPart.shapedVersions.includes(reshapedPart.current) ? { size: activeView.record.weaponLength ?? 100, turn: activeView.record.weaponTurn ?? 0 } : null;
  const weaponKey = weaponFit && isFinalStage
    ? `${activeView!.record.runId}:${reshapedPart!.current}:${activeView!.ribbonSlotCount}`
    : '';
  useEffect(() => {
    if (!weaponKey) return;
    let left = false;
    void weaponPlacesOf(weaponKey.slice(0, weaponKey.indexOf(':'))).then((atFn) => { if (!left) setWeaponPlaces(atFn && { key: weaponKey, at: atFn }); }).catch(() => undefined);
    return () => { left = true; };
  }, [weaponKey]);
  const activeHeadRunId = activeView?.record.runId ?? '';
  const placeWeapon = weaponKey && weaponPlaces?.key === weaponKey ? weaponPlaces.at : null;
  const weaponSize = (weaponMove.runId === activeHeadRunId ? weaponMove.size : undefined) ?? weaponFit?.size ?? 100;
  const weaponTurn = (weaponMove.runId === activeHeadRunId ? weaponMove.turn : undefined) ?? weaponFit?.turn ?? 0;
  const imagePlaces = useMemo(() => placeWeapon?.(weaponSize, weaponTurn) ?? null, [placeWeapon, weaponSize, weaponTurn]);

  const adjustableHeadParts = activeView ? activeView.parts.filter((part) => part.adjustable) : [];
  const headFit = activeView && adjustableHeadParts.length > 0
    ? { size: activeView.record.headSize ?? 100, rise: activeView.record.headRise ?? 0, shift: activeView.record.headShift ?? 0, turn: activeView.record.headTurn ?? 0 }
    : null;
  const headKey = headFit && isFinalStage
    ? `${activeView!.record.runId}:${adjustableHeadParts.map((part) => `${part.regionName}=${part.current}`).join(',')}:${headFit.size}:${headFit.rise}:${headFit.shift}:${headFit.turn}:${activeView!.ribbonSlotCount}`
    : '';
  useEffect(() => {
    if (!headKey) return;
    let left = false;
    void headPlacesOf(headKey.slice(0, headKey.indexOf(':'))).then((atFn) => { if (!left) setHeadPlaces(atFn && { key: headKey, at: atFn }); }).catch(() => undefined);
    return () => { left = true; };
  }, [headKey]);
  const placeHeadLive = headKey && headPlaces?.key === headKey ? headPlaces.at : null;
  const headSize = (headMove.runId === activeHeadRunId ? headMove.size : undefined) ?? headFit?.size ?? 100;
  const headRise = (headMove.runId === activeHeadRunId ? headMove.rise : undefined) ?? headFit?.rise ?? 0;
  const headShift = (headMove.runId === activeHeadRunId ? headMove.shift : undefined) ?? headFit?.shift ?? 0;
  const headTurn = (headMove.runId === activeHeadRunId ? headMove.turn : undefined) ?? headFit?.turn ?? 0;
  const slotTransforms = useMemo(
    () => placeHeadLive?.(headSize, headRise, headShift, headTurn) ?? null,
    [placeHeadLive, headSize, headRise, headShift, headTurn],
  );

  const runningLabel = currentProgress ? {
    label: currentProgress.stage === 'queued' ? '排队中'
      : currentProgress.stage === 'repainting' ? `重画中${currentProgress.detail ? ` ${currentProgress.detail.sheet}/${currentProgress.detail.of}` : ''}`
        : currentProgress.stage === 'generating' ? (currentProgress.detail ? `第 ${currentProgress.detail.sheet}/${currentProgress.detail.of} 次` : '发送中')
          : currentProgress.stage === 'processing' ? '贴回中' : currentProgress.stage === 'preparing' ? '准备中' : '',
    startedAt: currentActiveGen?.startedAt,
  } : null;
  const canCancel = isCurrentGenBusy && (currentProgress?.stage === 'queued' || currentProgress?.stage === 'generating' || currentProgress?.stage === 'repainting');
  const designGenerating = currentActiveGen?.kind === 'design';
  const poseGenerating = currentActiveGen?.kind === 'pose';
  const isRepainting = currentActiveGen?.kind === 'repaint';
  const activeModelInfo = currentActiveGen ? activeModelDisplay(currentActiveGen) : null;
  const activeModelSuffix = activeModelInfo ? ` · ${activeModelInfo.text}` : '';

  const recent = (
    <TaskSidebarList
      runs={runs}
      thumbs={runThumbUrls}
      tasks={tm.tasks}
      pool={pool}
      activeRunId={selectedRunId}
      openingRunId={openingRunId}
      deletingIds={deletingIds}
      batchExporting={batchExporting}
      onOpen={(run) => void showRunById(run.runId)}
      onCancel={(runId) => void cancelRun(runId)}
      onDelete={(run) => void remove(run)}
      onSetConcurrency={(limit) => requestConcurrencyPool.setMaxConcurrency(limit)}
      onBatchExport={handleBatchExport}
    />
  );

  const effectiveCompareMode = compareMode === 'pose' && !urls?.pose ? 'original' : compareMode;
  const isSplitCompare = effectiveCompareMode !== 'single';
  const previewHiddenSlotNames = useMemo(
    () => (previewHideWeapons && activeView?.weaponSlots.length ? activeView.weaponSlots.map((slot) => slot.slotName) : undefined),
    [previewHideWeapons, activeView?.weaponSlots],
  );
  const poseDeviatedCount = useMemo(
    () => (activeView?.poseAudit?.parts ?? []).filter((entry) => entry.severity !== 'ok').length,
    [activeView?.poseAudit],
  );

  const renderSkinBadge = (rec: ReskinRunRecord) => {
    if (renamingRunId === rec.runId) {
      return (
        <span className="rs-skin-rename">
          <input
            type="text"
            maxLength={60}
            aria-label="修改皮肤名"
            placeholder="输入皮肤名"
            value={renameDraft}
            autoFocus
            onChange={(event) => setRenameDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void saveSkinRename(rec.runId);
              if (event.key === 'Escape') setRenamingRunId('');
            }}
          />
          <button type="button" className="rs-quiet" onClick={() => void saveSkinRename(rec.runId)}>保存</button>
        </span>
      );
    }
    return (
      <button
        type="button"
        className="rs-skin-tag-btn"
        title="点击修改皮肤名（导出文件名自动带上它）"
        onClick={() => { setRenamingRunId(rec.runId); setRenameDraft(rec.skinName ?? ''); }}
      >
        {rec.skinName ? rec.skinName : '+ 标皮肤名'}
      </button>
    );
  };

  const togglePoseOption = (change: { poseClamp?: boolean; poseFidelityBlend?: boolean; ribbonMode?: ReskinRibbonMode; backAccessoryEnabled?: boolean }) => {
    if (!activeView) return;
    edit(() => setReskinPoseOptions(activeView.record.runId, change), false, { where: 'enhance', text: '正在本地重新贴回…' }, true);
  };
  const toggleWeaponSlot = (slotIndex: number) => {
    if (!activeView) return;
    const next = new Set(activeView.record.hiddenWeaponSlots ?? []);
    if (next.has(slotIndex)) next.delete(slotIndex);
    else next.add(slotIndex);
    edit(() => setReskinHiddenWeaponSlots(activeView.record.runId, [...next]), false, { where: 'enhance', text: '正在更新武器槽位…' }, true);
  };
  const toggleAllWeaponSlots = (hideAll: boolean) => {
    if (!activeView) return;
    const next = hideAll ? activeView.weaponSlots.map((slot) => slot.slotIndex) : [];
    edit(() => setReskinHiddenWeaponSlots(activeView.record.runId, next), false, { where: 'enhance', text: '正在更新武器槽位…' }, true);
  };

  const enhanceCard = activeView && (
    <PoseEnhanceCard
      activeView={activeView}
      panelBusy={panelBusy}
      currentWorking={currentWorking}
      poseDeviatedCount={poseDeviatedCount}
      onTogglePoseOption={togglePoseOption}
      onUpgradeOutput={() => edit(() => upgradeReskinRunOutput(activeView.record.runId), false, { where: 'enhance', text: '正在按最新规则本地重算贴回…' })}
      onToggleWeaponSlot={toggleWeaponSlot}
      onToggleAllWeaponSlots={toggleAllWeaponSlots}
    />
  );

  const sharpOn = activeView?.record.outputScale === 2;
  const activeRunIdForBlobs = activeView?.record.runId ?? '';
  const activeRunHasWeaponForBlobs = Boolean(activeView?.record.hasWeaponReference);
  const activeRunCompRefKey = (activeView?.record.companionReferenceAssetIds ?? []).join(',');
  useEffect(() => {
    if (!activeRunIdForBlobs) {
      setRunRefBlobs({ runId: '', reference: null, weapon: null, companions: {} });
      return;
    }
    let cancelled = false;
    const compIds = activeRunCompRefKey ? activeRunCompRefKey.split(',') : [];
    void (async () => {
      const [refBlob, wpnBlob, ...compBlobs] = await Promise.all([
        getBlob(blobKey.reference(activeRunIdForBlobs)).catch(() => null),
        activeRunHasWeaponForBlobs ? getBlob(blobKey.weaponReference(activeRunIdForBlobs)).catch(() => null) : Promise.resolve(null),
        ...compIds.map((assetId) => getBlob(blobKey.companionReference(activeRunIdForBlobs, assetId)).catch(() => null)),
      ]);
      if (!cancelled) {
        const companions: Record<string, Blob> = {};
        compIds.forEach((assetId, idx) => {
          const b = compBlobs[idx];
          if (b) companions[assetId] = b;
        });
        setRunRefBlobs({ runId: activeRunIdForBlobs, reference: refBlob ?? null, weapon: wpnBlob ?? null, companions });
      }
    })();
    return () => { cancelled = true; };
  }, [activeRunIdForBlobs, activeRunHasWeaponForBlobs, activeRunCompRefKey]);

  const currentRunRefBlob = activeView && runRefBlobs.runId === activeView.record.runId ? runRefBlobs.reference : null;
  const currentRunWeaponBlob = activeView && runRefBlobs.runId === activeView.record.runId ? runRefBlobs.weapon : null;
  const currentRunCompanionBlobs = activeView && runRefBlobs.runId === activeView.record.runId ? runRefBlobs.companions : {};

  const sharedRunReviewBlobs = useMemo(() => ({
    'reskin-design-sheet': activeView?.designSheet ?? null,
    'reskin-target-character': currentRunRefBlob,
    'reskin-target-weapon': currentRunWeaponBlob,
    'reskin-target-companion': Object.values(currentRunCompanionBlobs)[0] ?? null,
    'reskin-style-anchor': currentRunRefBlob,
  }), [activeView?.designSheet, currentRunRefBlob, currentRunWeaponBlob, currentRunCompanionBlobs]);

  const repaintReviewImagesFor = useCallback((items: readonly ReskinPromptPreviewItem[], partReference: Blob | null): PromptReviewImageMap => ({
    ...buildRepaintReviewImages({
      items,
      parts: activeView?.parts ?? null,
      poseTracks: activeView?.poseTracks ?? null,
      poseImage: activeView?.poseImage ?? null,
      poseTemplate: activeView?.poseTemplate ?? null,
      poseAiGuide: activeView?.poseAiGuide ?? null,
      designSheet: activeView?.designSheet ?? null,
      characterReference: currentRunRefBlob,
      weaponReference: currentRunWeaponBlob,
      companionReferences: currentRunCompanionBlobs,
      partReference,
    }),
    onOpenSettings: openSettingsDrawer,
  }), [
    activeView?.parts, activeView?.poseTracks, activeView?.poseImage, activeView?.poseTemplate,
    activeView?.poseAiGuide, activeView?.designSheet, currentRunRefBlob, currentRunWeaponBlob, currentRunCompanionBlobs, openSettingsDrawer,
  ]);

  const activeRunStylePresetId = normalizeReskinStylePresetId(activeView?.record.stylePresetId, 'none');
  const activeRunCustomStylePrompt = activeView?.record.stylePrompt ?? customStylePrompt;
  const updateActiveRunStylePreset = useCallback((nextPreset: ReskinStylePresetId) => {
    if (!activeView || panelBusy) return;
    const runId = activeView.record.runId;
    const normalized = normalizeReskinStylePresetId(nextPreset, 'none');
    const nextPrompt = normalized === 'custom'
      ? (activeView.record.stylePrompt ?? customStylePrompt)
      : undefined;
    reskinTaskManager.clearDraftPrompts(runId);
    setView((now) => {
      if (!now || now.record.runId !== runId) return now;
      const nextRecord = { ...now.record };
      if (normalized === 'none') {
        delete nextRecord.stylePresetId;
        delete nextRecord.stylePrompt;
      } else {
        nextRecord.stylePresetId = normalized;
        if (normalized === 'custom' && nextPrompt) nextRecord.stylePrompt = nextPrompt;
        else delete nextRecord.stylePrompt;
      }
      return { ...now, record: nextRecord };
    });
    void setReskinMeta(runId, {
      stylePresetId: normalized,
      stylePrompt: nextPrompt ?? null,
    }).then(() => reskinTaskManager.notifyExternalChange(runId));
  }, [activeView, panelBusy, customStylePrompt]);

  const updateActiveRunCustomStylePrompt = useCallback((nextText: string) => {
    if (!activeView || panelBusy) return;
    const runId = activeView.record.runId;
    changeCustomStylePrompt(nextText);
    reskinTaskManager.clearDraftPrompts(runId);
    setView((now) => {
      if (!now || now.record.runId !== runId) return now;
      return {
        ...now,
        record: {
          ...now.record,
          stylePresetId: 'custom',
          stylePrompt: nextText,
        },
      };
    });
    void setReskinMeta(runId, {
      stylePresetId: 'custom',
      stylePrompt: nextText,
    }).then(() => reskinTaskManager.notifyExternalChange(runId));
  }, [activeView, panelBusy, changeCustomStylePrompt]);

  const renderActiveRunStyleBox = (scope: string) => (
    activeView && !activeView.readOnly ? (
      <StylePresetBox
        scope={scope}
        compact
        label="任务画风锁定"
        presetId={activeRunStylePresetId}
        customPrompt={activeRunCustomStylePrompt}
        disabled={panelBusy}
        onChangePreset={updateActiveRunStylePreset}
        onChangeCustomPrompt={updateActiveRunCustomStylePrompt}
      />
    ) : null
  );

  const renderActiveRunModelBox = (
    scope: StepModelScope,
    layout: 'stack' | 'inline' = 'stack',
    embedded = false,
  ) => (
    activeView && !activeView.readOnly ? (
      <StepModelBox
        scope={scope}
        layout={layout}
        embedded={embedded}
        models={models}
        model={model}
        modelId={modelId}
        modelsLoaded={modelsLoaded}
        fake={runFake}
        detailOptions={detailOptions}
        detail={detail}
        disabled={panelBusy}
        pixelShape={scope === 'pose' ? '1024x1024' : '1536x1024'}
        onPickModel={pickModel}
        onPickDetail={pickDetail}
        onOpenSettings={openSettingsDrawer}
      />
    ) : null
  );

  const clarity = activeView && (
    <ClarityCard
      activeView={activeView}
      sharpOn={sharpOn}
      panelBusy={panelBusy}
      onSetSharp={(sharp) => edit(() => setReskinSharp(activeView.record.runId, sharp), false, null, true)}
    />
  );

  const renderRepaintSection = (section: 'parts' | 'sliders') => (
    activeView && urls && activeView.parts.length > 0 && (
      <RepaintPanel
        key={`${activeView.record.runId}:${section}`}
        section={section}
        modelBox={section === 'parts' ? renderActiveRunModelBox('repaint', 'stack', true) : undefined}
        parts={activeView.parts}
        thumbs={urls.thumbs}
        busy={panelBusy}
        fake={runFake}
        defaultPartMode={activeView.record.partMode ?? 'template'}
        hasDesign={activeView.record.design != null}
        hasWeaponReference={viewHasWeaponRef}
        lastRepaintCount={activeView.parts.filter((part) => part.isNew).length}
        costFor={costFor}
        previewPromptsFor={previewRepaintPromptsFor}
        onRepaint={repaint}
        onChooseVersion={(regionName, index) => void edit(() => chooseReskinPartVersion(activeView.record.runId, regionName, index))}
        onDownload={(regionName) => void downloadPart(regionName)}
        onUpload={uploadPart}
        onHide={hidePart}
        onExpandPart={expandPart}
        expanding={currentWorking?.where === 'part-widen'}
        onUndo={() => void edit(() => undoReskinRepaint(activeView.record.runId))}
        weapon={weaponFit}
        onWeaponMove={(change) => setWeaponMove((now) => (now.runId === activeView.record.runId ? { ...now, ...change } : { runId: activeView.record.runId, ...change }))}
        onWeapon={(change) => edit(() => setReskinWeapon(activeView.record.runId, change), Boolean(imagePlaces) && change.size === undefined)}
        head={headFit}
        onHeadMove={(change) => setHeadMove((now) => (now.runId === activeView.record.runId ? { ...now, ...change } : { runId: activeView.record.runId, ...change }))}
        onHead={(change) => edit(() => setReskinHead(activeView.record.runId, change))}
        previewing={isFinalStage}
        repaintingRegions={isRepainting ? currentActiveGen?.regions : undefined}
        repaintProgress={isRepainting && currentActiveGen ? { active: currentActiveGen, progress: currentProgress } : null}
        poseAudit={activeView.poseAudit}
        autoHiddenRegions={activeView.record.autoHiddenRegions}
        reviewBaseBlobs={sharedRunReviewBlobs}
        reviewImagesFor={repaintReviewImagesFor}
        onOpenSettings={openSettingsDrawer}
        slotLabels={activeView.slotLabels}
        defaultSlotLabels={activeView.defaultSlotLabels}
        customSlotLabels={activeView.record.customSlotLabels}
        onChangeSlotLabel={(regionName, nextLabel) => {
          const targetRunId = activeView.record.runId;
          reskinTaskManager.clearDraftPrompts(targetRunId);
          void edit(
            () => setReskinSlotLabel(targetRunId, regionName, nextLabel),
            false,
            { where: 'mode', text: '正在更新部件提示词部位标签…' },
            true,
          );
        }}
      />
    )
  );

  const pendingSheets = activeWaveSheets.filter((request) => request.status !== 'received').length;
  const pendingWeapons = activeWaveWeapons.filter((request) => request.status === 'pending' || request.status === 'sent').length;
  const sheetsNeedRegenerate = activeWaveCompleted;
  const regenerateSheetsCount = activeWaveSheets.length;
  const regenerateWeaponsCount = activeWaveWeapons.length || (activeView && activeView.record.hasWeaponReference && reshapedWeaponOf(activeView.template) ? 1 : 0);
  const firstRequests = template ? firstGenerationRequests(template, plan.length, hasWeaponRef) : null;
  const redrawnCount = activeWaveSheets.reduce((sum, request) => sum + request.plan.slots.length, 0);

  const promptRecord = liveGenRecord?.runId === selectedRunId
    ? liveGenRecord
    : activeView?.record ?? runs.find((entry) => entry.runId === selectedRunId) ?? null;
  const allRunSentPrompts = useMemo(() => buildRunSentPromptItems(promptRecord), [promptRecord]);
  const liveGeneratingPrompts = useMemo((): ReskinPromptPreviewItem[] => {
    if (!isCurrentGenBusy || !promptRecord) return [];
    const inFlight = allRunSentPrompts.filter((entry) => entry.status === 'sending');
    if (inFlight.length) return inFlight;
    const promptSummary = templates.find((t) => t.templateId === promptRecord.templateId) ?? null;
    const tpl = activeView?.template
      ?? (promptSummary ? (templateDetails[`${promptSummary.templateId}:${promptSummary.version}`] ?? null) : null);
    if (currentActiveGen?.kind === 'design') {
      const lastDesign = promptRecord.requests.filter((r) => r.kind === 'design').at(-1);
      return [buildDesignStepPromptPreview({ record: promptRecord, note: lastDesign?.note ?? '', hasExtraReference: false })];
    }
    if (currentActiveGen?.kind === 'pose') {
      const pendingPoses = promptRecord.requests.filter((r) => r.kind === 'pose' && (r.status === 'pending' || r.status === 'sent'));
      const targets = pendingPoses.length > 0
        ? pendingPoses
        : [promptRecord.requests.filter((r) => r.kind === 'pose').at(-1)].filter((r): r is NonNullable<typeof r> => Boolean(r));
      if (targets.length > 0) {
        return targets.map((req) => buildPoseStepPromptPreview({
          record: promptRecord,
          template: tpl,
          note: req.note ?? '',
          hasExtraReference: false,
          ...(req.trackRole === 'companion-pose' && req.trackEntityId ? { trackEntityId: req.trackEntityId } : {}),
        }));
      }
      return [buildPoseStepPromptPreview({ record: promptRecord, template: tpl, note: '', hasExtraReference: false })];
    }
    if (currentActiveGen?.kind === 'generate' && tpl) {
      const upcomingSheets = buildSheetsStepPromptPreviews({ record: promptRecord, template: tpl });
      if (upcomingSheets.length) return upcomingSheets;
    }
    return allRunSentPrompts.slice(-2);
  }, [isCurrentGenBusy, promptRecord, allRunSentPrompts, activeView?.template, templates, templateDetails, currentActiveGen?.kind]);

  const runPartMode: ReskinPartMode = record?.partMode ?? 'template';

  const rawPoseTracks = activeView?.poseTracks ?? null;
  const isMultiTrackPose = Boolean(rawPoseTracks && rawPoseTracks.length > 1);
  const resolvePoseTrackChosenIdx = (track: PoseTrackViewItem): number | undefined => {
    if (!activeView) return undefined;
    const tKey = poseTrackKeyOf(track);
    const sig = `${activeView.record.runId}:${tKey}:${track.poses.map((e) => e.index).join(',')}`;
    const picked = posePickByTrack[`${activeView.record.runId}:${tKey}`];
    if (picked?.sig === sig && track.poses.some((e) => e.index === picked.index)) {
      return picked.index;
    }
    const preferTrackLatest = preferLatestEarly.current === `${activeView.record.runId}:pose:${tKey}`
      || preferLatestEarly.current === `${activeView.record.runId}:pose:*`;
    const approved = track.chosenIndex ?? (
      track.kind === 'protagonist'
        ? (activeView.record.pose ?? null)
        : (track.entityId ? (activeView.record.companionPoses?.[track.entityId] ?? null) : null)
    );
    if (!preferTrackLatest && approved !== null && track.poses.some((e) => e.index === approved)) {
      return approved;
    }
    return track.poses.at(-1)?.index;
  };

  const poseTrackTabs: PoseTrackRenderedTab[] | undefined = isMultiTrackPose && rawPoseTracks && activeView
    ? rawPoseTracks.map((track) => {
        const tKey = poseTrackKeyOf(track);
        const urlBundle = poseTrackUrlsByKey?.[tKey];
        const chosenIdx = resolvePoseTrackChosenIdx(track);
        const imgUrl = (chosenIdx !== undefined ? urlBundle?.poses[chosenIdx] : undefined) ?? urlBundle?.poseImageUrl ?? '';
        return {
          trackKey: tKey,
          trackId: track.trackId,
          entityId: track.entityId,
          label: track.label,
          kind: track.kind,
          hasPose: Boolean(imgUrl || track.poseImage || track.poses.length > 0),
          versionCount: track.poses.length,
          poseTemplateUrl: urlBundle?.poseTemplateUrl ?? '',
          poseImageUrl: imgUrl,
        };
      })
    : undefined;

  const activePoseTrackKey = (() => {
    if (!isMultiTrackPose || !rawPoseTracks || !activeView) return 'protagonist';
    const saved = selectedPoseTrackByRun[activeView.record.runId];
    if (saved && rawPoseTracks.some((t) => poseTrackKeyOf(t) === saved)) return saved;
    return poseTrackKeyOf(rawPoseTracks[0]);
  })();
  const selectedPoseRawTrack: PoseTrackViewItem | null = isMultiTrackPose && rawPoseTracks
    ? (rawPoseTracks.find((t) => poseTrackKeyOf(t) === activePoseTrackKey) ?? rawPoseTracks[0] ?? null)
    : null;

  const activePoseTrackScopedKey = selectedRunId ? `${selectedRunId}:${activePoseTrackKey}` : '';
  const activePoseNote = isMultiTrackPose && activePoseTrackKey !== 'protagonist'
    ? (activePoseTrackScopedKey ? (poseNotesByTrack[activePoseTrackScopedKey] ?? '') : '')
    : earlyNotes.pose;
  const setActivePoseNote = (text: string) => {
    if (!selectedRunId) return;
    if (isMultiTrackPose && activePoseTrackKey !== 'protagonist') {
      setPoseNotesByTrack((prev) => (prev[activePoseTrackScopedKey] === text ? prev : { ...prev, [activePoseTrackScopedKey]: text }));
    } else {
      setRunEarlyNote(selectedRunId, 'pose', text);
    }
  };

  const activePoseRedrawMode: 'edit' | 'reroll' = isMultiTrackPose && activePoseTrackKey !== 'protagonist'
    ? ((activePoseTrackScopedKey && poseModeByTrack[activePoseTrackScopedKey]) || 'edit')
    : poseRedrawMode;
  const setActivePoseRedrawMode = (mode: 'edit' | 'reroll') => {
    if (!selectedRunId) return;
    if (isMultiTrackPose && activePoseTrackKey !== 'protagonist') {
      setPoseModeByTrack((prev) => (prev[activePoseTrackScopedKey] === mode ? prev : { ...prev, [activePoseTrackScopedKey]: mode }));
    } else {
      setPoseRedrawModeByRun((prev) => (prev[selectedRunId] === mode ? prev : { ...prev, [selectedRunId]: mode }));
    }
  };

  const early = !activeView
    ? []
    : viewAt === 'design'
      ? activeView.designs
      : viewAt === 'pose'
        ? (selectedPoseRawTrack ? selectedPoseRawTrack.poses : activeView.poses)
        : [];
  const earlyKey = activeView ? `${activeView.record.runId}:${viewAt}:${activePoseTrackKey}:${early.map((entry) => entry.index).join(',')}` : '';
  const approvedEarlyIndex = !activeView
    ? null
    : viewAt === 'design'
      ? (activeView.record.design ?? null)
      : viewAt === 'pose'
        ? (selectedPoseRawTrack
          ? (selectedPoseRawTrack.chosenIndex ?? (
            selectedPoseRawTrack.kind === 'protagonist'
              ? (activeView.record.pose ?? null)
              : (selectedPoseRawTrack.entityId ? (activeView.record.companionPoses?.[selectedPoseRawTrack.entityId] ?? null) : null)
          ))
          : (activeView.record.pose ?? null))
        : null;
  const preferLatest = Boolean(
    activeView && (
      preferLatestEarly.current === `${activeView.record.runId}:${viewAt}`
      || (viewAt === 'pose' && (
        preferLatestEarly.current === `${activeView.record.runId}:pose:${activePoseTrackKey}`
        || preferLatestEarly.current === `${activeView.record.runId}:pose:*`
      ))
    ),
  );
  const defaultEarlyIndex = !preferLatest && approvedEarlyIndex !== null && early.some((entry) => entry.index === approvedEarlyIndex)
    ? approvedEarlyIndex
    : early.at(-1)?.index;
  const earlyIndex = viewAt === 'pose' && isMultiTrackPose && selectedPoseRawTrack
    ? resolvePoseTrackChosenIdx(selectedPoseRawTrack)
    : (earlyPick?.key === earlyKey ? earlyPick.index : defaultEarlyIndex);
  const earlyUrl = earlyIndex === undefined
    ? (viewAt === 'pose' && isMultiTrackPose ? (poseTrackUrlsByKey?.[activePoseTrackKey]?.poseImageUrl ?? '') : '')
    : viewAt === 'design'
      ? (urls?.designs?.[earlyIndex] ?? urls?.design ?? '')
      : isMultiTrackPose
        ? (poseTrackUrlsByKey?.[activePoseTrackKey]?.poses[earlyIndex] ?? poseTrackUrlsByKey?.[activePoseTrackKey]?.poseImageUrl ?? '')
        : (urls?.poses?.[earlyIndex] ?? urls?.pose ?? '');
  const earlyChoice = early.length > 1 && (
    <div className="rs-versions" role="group" aria-label="选一张">
      <span>共 {early.length} 版：</span>
      {early.map((entry) => (
        <button
          key={entry.index}
          type="button"
          aria-pressed={entry.index === earlyIndex}
          disabled={panelBusy}
          onClick={() => {
            if (entry.index !== earlyIndex && activeView && (viewAt === 'pose' || viewAt === 'design')) {
              const slotToClear = viewAt === 'pose' && isMultiTrackPose && selectedPoseRawTrack && selectedPoseRawTrack.kind !== 'protagonist' && selectedPoseRawTrack.entityId
                ? `pose:companion:${selectedPoseRawTrack.entityId}`
                : viewAt;
              reskinTaskManager.setDraftPrompt(activeView.record.runId, slotToClear, null);
            }
            if (viewAt === 'pose' && isMultiTrackPose && activeView && selectedPoseRawTrack) {
              const tKey = poseTrackKeyOf(selectedPoseRawTrack);
              const sig = `${activeView.record.runId}:${tKey}:${selectedPoseRawTrack.poses.map((e) => e.index).join(',')}`;
              setPosePickByTrack((prev) => ({
                ...prev,
                [`${activeView.record.runId}:${tKey}`]: { sig, index: entry.index },
              }));
            } else {
              setEarlyPick({ key: earlyKey, index: entry.index });
            }
          }}
        >
          {earlyVersionLabel(early, entry)}
        </button>
      ))}
    </div>
  );
  const activeEarlyBlob = earlyIndex === undefined
    ? (viewAt === 'pose' && selectedPoseRawTrack ? selectedPoseRawTrack.poseImage : null)
    : (
      viewAt === 'design'
        ? activeView?.designs.find((entry) => entry.index === earlyIndex)?.image
        : viewAt === 'pose'
          ? (selectedPoseRawTrack
            ? (selectedPoseRawTrack.poses.find((entry) => entry.index === earlyIndex)?.image ?? selectedPoseRawTrack.poseImage)
            : activeView?.poses.find((entry) => entry.index === earlyIndex)?.image)
          : null
    ) ?? null;
  const activePoseEntry = viewAt === 'pose' && earlyIndex !== undefined
    ? (selectedPoseRawTrack
      ? selectedPoseRawTrack.poses.find((entry) => entry.index === earlyIndex)
      : activeView?.poses.find((entry) => entry.index === earlyIndex))
    : undefined;
  const activePoseVersionText = activePoseEntry && early.length > 0 ? earlyVersionLabel(early, activePoseEntry) : '当前图';
  const posePicture = viewAt === 'pose' ? earlyUrl : urls?.pose;
  const effectiveBasePoseIndex = viewAt === 'pose' && Boolean(posePicture) && activePoseRedrawMode === 'edit' && earlyIndex !== undefined
    ? earlyIndex
    : null;
  const priorPoseNotes = useMemo(() => {
    if (!activeView || viewAt !== 'pose') return [];
    if (!isMultiTrackPose || !selectedPoseRawTrack) return collectPriorPoseNotes(activeView.record);
    return collectPriorPoseNotes(
      activeView.record,
      undefined,
      selectedPoseRawTrack.kind === 'protagonist' ? 'protagonist' : selectedPoseRawTrack.entityId,
    );
  }, [activeView, viewAt, isMultiTrackPose, selectedPoseRawTrack]);
  const activePoseLineage = useMemo(() => {
    if (!activeView || viewAt !== 'pose' || earlyIndex === undefined) return null;
    const req = activeView.record.requests[earlyIndex];
    if (!req || req.kind !== 'pose') return null;
    const baseEntry = req.basePose != null ? early.find((e) => e.index === req.basePose) : undefined;
    const baseLabel = baseEntry ? earlyVersionLabel(early, baseEntry) : null;
    const noteText = req.note.trim();
    if (!baseLabel && !noteText) return null;
    return { baseLabel, noteText };
  }, [activeView, viewAt, earlyIndex, early]);
  const poseHead = viewAt === 'pose' ? activePoseEntry?.head : undefined;

  const activeEarlyRef = viewAt === 'design' ? earlyRefs.design : viewAt === 'pose' ? earlyRefs.pose : null;
  const activePoseCompRefId = viewAt === 'pose' && isMultiTrackPose && selectedPoseRawTrack && selectedPoseRawTrack.kind !== 'protagonist' && selectedPoseRawTrack.entityId && activeView?.record.companionReferenceAssetIds?.includes(selectedPoseRawTrack.entityId)
    ? selectedPoseRawTrack.entityId
    : '';
  const stepBgKey = activeView && (viewAt === 'design' || viewAt === 'pose')
    ? `${activeView.record.runId}:${viewAt}:${activeView.record.design ?? ''}:${activePoseCompRefId}:${activeEarlyRef ? `${activeEarlyRef.size}:${activeEarlyRef.type}` : 'none'}`
    : '';

  useEffect(() => {
    if (!stepBgKey || !activeView || (viewAt !== 'design' && viewAt !== 'pose')) return;
    if (activeView.record.pipelineVersion === 2) return;
    let cancelled = false;
    const runId = activeView.record.runId;
    void (async () => {
      let blobs: Blob[];
      let hasSeparateOriginal = Boolean(activeView.record.hasSeparateOriginalCharacter);
      if (activePoseCompRefId) {
        const compRefBlob = await getBlob(blobKey.companionReference(runId, activePoseCompRefId));
        if (!compRefBlob || cancelled) return;
        blobs = [compRefBlob];
      } else {
        const refBlob = await getBlob(blobKey.reference(runId));
        if (!refBlob || cancelled) return;
        blobs = [refBlob];
        if (viewAt === 'design' && activeView.record.hasWeaponReference) {
          const wpn = await getBlob(blobKey.weaponReference(runId));
          if (wpn) blobs.push(wpn);
        }
        if (viewAt === 'pose' && activeView.record.design != null) {
          const des = await getBlob(blobKey.result(runId, activeView.record.design));
          if (des) {
            blobs.push(des);
            if (activeView.record.requests[activeView.record.design]?.uploaded && !hasSeparateOriginal) {
              const [refNorm, desNorm] = await Promise.all([normalizeReferenceImage(refBlob), normalizeReferenceImage(des)]);
              hasSeparateOriginal = (await workflowBlobHash(refNorm)) !== (await workflowBlobHash(desNorm));
            }
          }
        }
      }
      if (activeEarlyRef) {
        blobs.push(await normalizeReferenceImage(activeEarlyRef));
      }
      if (cancelled) return;
      const decoded: RgbaImage[] = [];
      for (const b of blobs) {
        const png = await normalizeReferenceImage(b);
        if (cancelled) return;
        decoded.push(decodePng(new Uint8Array(await png.arrayBuffer())));
      }
      if (!cancelled && decoded.length) {
        setStepComputedBg({ key: stepBgKey, bg: pickBackgroundColor(decoded), hasSeparateOriginal });
      }
    })().catch(() => undefined);
    return () => { cancelled = true; };
  }, [stepBgKey, activeView, viewAt, activeEarlyRef, activePoseCompRefId]);

  const exactStepBg = stepComputedBg?.key === stepBgKey ? stepComputedBg.bg : null;
  const stepHasSeparateOriginal = stepComputedBg?.key === stepBgKey
    ? Boolean(stepComputedBg.hasSeparateOriginal)
    : Boolean(activeView?.record.hasSeparateOriginalCharacter);

  const designUpcomingPrompt = useMemo(() => (
    activeView && viewAt === 'design'
      ? buildDesignStepPromptPreview({
        record: activeView.record,
        note: earlyNotes.design,
        hasExtraReference: Boolean(earlyRefs.design),
        backgroundColor: earlyRefs.design ? exactStepBg : undefined,
      })
      : null
  ), [activeView, viewAt, earlyNotes.design, earlyRefs.design, exactStepBg]);

  const designSentPrompts = useMemo(() => {
    if (!activeView || viewAt !== 'design') return [];
    if (earlyIndex !== undefined) {
      const single = buildStoredRequestPromptItem(activeView.record, earlyIndex, 1);
      if (single) return [single];
    }
    return allRunSentPrompts.filter((entry) => entry.outputKind === 'reskin-design');
  }, [activeView, viewAt, earlyIndex, allRunSentPrompts]);

  const poseUpcomingPrompt = useMemo(() => {
    if (!activeView || viewAt !== 'pose') return null;
    const isCompanionTrack = Boolean(isMultiTrackPose && selectedPoseRawTrack && selectedPoseRawTrack.kind !== 'protagonist' && selectedPoseRawTrack.entityId);
    return buildPoseStepPromptPreview({
      record: activeView.record,
      template: activeView.template,
      note: activePoseNote,
      hasExtraReference: Boolean(earlyRefs.pose),
      hasSeparateOriginalCharacter: stepHasSeparateOriginal,
      backgroundColor: exactStepBg,
      isRedraw: Boolean(posePicture),
      basePoseIndex: effectiveBasePoseIndex,
      ...(!isCompanionTrack && activeView.multiViewPosePanels?.length
        ? {
            multiViewPanels: activeView.multiViewPosePanels.map((p) => ({
              viewGroupId: p.viewGroupId,
              view: p.view,
              label: p.label,
            })),
          }
        : {}),
      ...(isCompanionTrack && selectedPoseRawTrack?.entityId
        ? {
            trackEntityId: selectedPoseRawTrack.entityId,
            companion: {
              assetId: selectedPoseRawTrack.entityId,
              kind: selectedPoseRawTrack.kind,
              label: selectedPoseRawTrack.label,
            },
          }
        : {}),
    });
  }, [
    activeView, viewAt, activePoseNote, earlyRefs.pose, stepHasSeparateOriginal,
    exactStepBg, posePicture, effectiveBasePoseIndex, isMultiTrackPose, selectedPoseRawTrack,
  ]);

  const poseSentPrompts = useMemo(() => {
    if (!activeView || viewAt !== 'pose') return [];
    if (earlyIndex !== undefined) {
      const single = buildStoredRequestPromptItem(activeView.record, earlyIndex, 1);
      if (single) return [single];
    }
    if (isMultiTrackPose && selectedPoseRawTrack && selectedPoseRawTrack.kind !== 'protagonist') {
      return [];
    }
    return allRunSentPrompts.filter((entry) => entry.outputKind === 'reskin-pose' || entry.outputKind === 'reskin-pose-master');
  }, [activeView, viewAt, earlyIndex, isMultiTrackPose, selectedPoseRawTrack, allRunSentPrompts]);

  const allPoseTracksUpcomingPrompts = useMemo((): ReskinPromptPreviewItem[] => {
    if (!activeView || viewAt !== 'pose' || !isMultiTrackPose || !rawPoseTracks) return [];
    const anyHasPose = rawPoseTracks.some((t) => t.poses.length > 0 || Boolean(t.poseImage));
    if (anyHasPose) return [];
    return rawPoseTracks.map((trk) => {
      const trkKey = poseTrackKeyOf(trk);
      const trkNote = trk.kind === 'protagonist'
        ? earlyNotes.pose
        : (selectedRunId ? (poseNotesByTrack[`${selectedRunId}:${trkKey}`] ?? '') : '');
      const isComp = trk.kind !== 'protagonist' && Boolean(trk.entityId);
      return buildPoseStepPromptPreview({
        record: activeView.record,
        template: activeView.template,
        note: trkNote,
        hasExtraReference: Boolean(earlyRefs.pose),
        hasSeparateOriginalCharacter: stepHasSeparateOriginal,
        backgroundColor: exactStepBg,
        isRedraw: false,
        basePoseIndex: null,
        ...(!isComp && activeView.multiViewPosePanels?.length
          ? {
              multiViewPanels: activeView.multiViewPosePanels.map((p) => ({
                viewGroupId: p.viewGroupId,
                view: p.view,
                label: p.label,
              })),
            }
          : {}),
        ...(isComp && trk.entityId
          ? {
              trackEntityId: trk.entityId,
              companion: {
                assetId: trk.entityId,
                kind: trk.kind,
                label: trk.label,
              },
            }
          : {}),
      });
    });
  }, [
    activeView, viewAt, isMultiTrackPose, rawPoseTracks, earlyNotes.pose,
    selectedRunId, poseNotesByTrack, earlyRefs.pose, stepHasSeparateOriginal, exactStepBg,
  ]);

  const sheetsUpcomingPrompts = useMemo(() => (
    activeView && viewAt === 'sheets'
      ? buildSheetsStepPromptPreviews({
        record: activeView.record,
        template: activeView.template,
      })
      : []
  ), [activeView, viewAt]);

  const sheetsLegacyKeyBySlot = useMemo(() => {
    const map: Record<string, string[]> = {};
    if (!activeView || viewAt !== 'sheets') return map;
    activeWaveSheets.forEach((req, pos) => {
      const sameTrackOffset = activeWaveSheets
        .slice(0, pos)
        .filter((s) => s.trackRole === req.trackRole && (s.trackEntityId ?? null) === (req.trackEntityId ?? null))
        .length;
      const keys: string[] = [];
      if (req.trackRole === 'phantom-completion') {
        keys.push(`phantom-completion:${sameTrackOffset}`);
      } else if (req.trackRole === 'companion-sheet' && req.trackEntityId) {
        keys.push(`companion-sheet:${req.trackEntityId}:${sameTrackOffset}`);
      }
      if (keys.length > 0) map[`sheet:${pos}`] = keys;
    });
    return map;
  }, [activeView, viewAt, activeWaveSheets]);

  const sheetsDraftPrompts = useMemo(() => {
    if (!runDraftPrompts) return undefined;
    const merged: Record<string, string> = { ...runDraftPrompts };
    for (const [slotKey, legacyKeys] of Object.entries(sheetsLegacyKeyBySlot)) {
      if (merged[slotKey] !== undefined) continue;
      for (const lk of legacyKeys) {
        if (runDraftPrompts[lk] !== undefined) {
          merged[slotKey] = runDraftPrompts[lk];
          break;
        }
      }
    }
    return merged;
  }, [runDraftPrompts, sheetsLegacyKeyBySlot]);

  const handleSheetsDraftPromptChange = useCallback((slotKey: string, next: string | null) => {
    if (!selectedRunId) return;
    reskinTaskManager.setDraftPrompt(selectedRunId, slotKey, next);
    if (next == null || !next.trim()) {
      const legacyKeys = sheetsLegacyKeyBySlot[slotKey];
      if (legacyKeys?.length) {
        reskinTaskManager.clearDraftPrompts(selectedRunId, legacyKeys);
      }
    }
  }, [selectedRunId, sheetsLegacyKeyBySlot]);

  const step3BudgetBreakdown = useMemo(
    () => (activeView && viewAt === 'sheets' ? summarizeRunRequestBreakdown(activeView.record) : null),
    [activeView, viewAt],
  );
  const step3PausedByBudgetCap = Boolean(
    activeView
    && viewAt === 'sheets'
    && (
      activeView.record.executionPlan?.status === 'paused_budget_cap'
      || step3BudgetBreakdown?.exceedsCap
      || activeView.record.errorCode === 'RESKIN_BUDGET_CAP_EXCEEDED'
    ),
  );
  const step3CanSwitchCompanionsToHarmonize = useMemo(() => {
    if (!activeView || viewAt !== 'sheets') return false;
    if ((step3BudgetBreakdown?.pendingCompanionSheets ?? 0) > 0) return true;
    const dna = resolveTemplateDnaForPlan(activeView.template);
    if (!dna || dna.companions.length === 0) return false;
    const policies = activeView.record.companionPolicies ?? activeView.record.userConfig?.companionPolicies ?? {};
    return dna.companions.some((c) => (policies[c.assetId] ?? c.defaultPolicy) === 'redesign');
  }, [activeView, viewAt, step3BudgetBreakdown]);

  const designReviewImages = useMemo(() => {
    const hasAttemptedDesign = Boolean(
      urls?.design
      || activeView?.record.requests.some((req) => req.kind === 'design' && req.status !== 'pending'),
    );
    return {
      byRole: {
        'reskin-target-character': currentRunRefBlob,
        'reskin-target-weapon': currentRunWeaponBlob,
        'reskin-part-reference': earlyRefs.design,
      },
      previousOutputBySlot: activeEarlyBlob ? { design: activeEarlyBlob } : undefined,
      autoTriggerMode: hasAttemptedDesign ? ('on-note-or-manual' as const) : ('immediate' as const),
      hasRedrawIntent: Boolean(earlyNotes.design.trim() || earlyRefs.design),
      onOpenSettings: openSettingsDrawer,
    };
  }, [activeView, currentRunRefBlob, currentRunWeaponBlob, earlyRefs.design, activeEarlyBlob, urls?.design, earlyNotes.design, openSettingsDrawer]);

  const selectedTrackGuideBlob = selectedPoseRawTrack
    ? (selectedPoseRawTrack.poseAiGuide ?? selectedPoseRawTrack.poseTemplate ?? activeView?.poseAiGuide ?? activeView?.poseTemplate ?? null)
    : (activeView?.poseAiGuide ?? activeView?.poseTemplate ?? null);
  const selectedTrackTemplateCompareBlob = selectedPoseRawTrack
    ? (selectedPoseRawTrack.poseTemplate ?? activeView?.poseTemplate ?? null)
    : (activeView?.poseTemplate ?? null);
  const activePoseSlotKey = isMultiTrackPose && selectedPoseRawTrack && selectedPoseRawTrack.kind !== 'protagonist' && selectedPoseRawTrack.entityId
    ? `pose:companion:${selectedPoseRawTrack.entityId}`
    : 'pose';

  const poseReviewImages = useMemo<PromptReviewImageMap>(() => {
    const chosenIndexBySlot: Record<string, number | undefined> = {};
    const redrawModeBySlot: Record<string, 'edit' | 'reroll'> = {};
    if (rawPoseTracks && rawPoseTracks.length > 0 && activeView) {
      for (const trk of rawPoseTracks) {
        const isProtag = trk.kind === 'protagonist' || !trk.entityId;
        const slotKey = isProtag ? 'pose' : `pose:companion:${trk.entityId}`;
        const tKey = poseTrackKeyOf(trk);
        const sig = `${activeView.record.runId}:${tKey}:${trk.poses.map((e) => e.index).join(',')}`;
        const picked = posePickByTrack[`${activeView.record.runId}:${tKey}`];
        let chosenIdx: number | undefined;
        if (picked?.sig === sig && trk.poses.some((e) => e.index === picked.index)) {
          chosenIdx = picked.index;
        } else {
          const preferTrackLatest = preferLatestEarly.current === `${activeView.record.runId}:pose:${tKey}`
            || preferLatestEarly.current === `${activeView.record.runId}:pose:*`;
          const approved = trk.chosenIndex ?? (
            isProtag
              ? (activeView.record.pose ?? null)
              : (trk.entityId ? (activeView.record.companionPoses?.[trk.entityId] ?? null) : null)
          );
          chosenIdx = !preferTrackLatest && approved !== null && trk.poses.some((e) => e.index === approved)
            ? approved
            : trk.poses.at(-1)?.index;
        }
        chosenIndexBySlot[slotKey] = isMultiTrackPose ? chosenIdx : earlyIndex;
        redrawModeBySlot[slotKey] = isMultiTrackPose && tKey !== 'protagonist'
          ? ((selectedRunId && poseModeByTrack[`${selectedRunId}:${tKey}`]) || 'edit')
          : poseRedrawMode;
      }
    }
    const anyTrackHasPose = isMultiTrackPose && rawPoseTracks
      ? rawPoseTracks.some((t) => t.poses.length > 0 || Boolean(t.poseImage))
      : Boolean(posePicture);
    const hasAttemptedPose = Boolean(
      (anyTrackHasPose ? Boolean(posePicture) : false)
      || activeView?.record.requests.some((req) => {
        if (req.kind !== 'pose' || req.status === 'pending') return false;
        if ((req.design ?? null) !== (activeView.record.design ?? null)) return false;
        if (!anyTrackHasPose) return true;
        if (isMultiTrackPose && selectedPoseRawTrack && selectedPoseRawTrack.kind !== 'protagonist') {
          return req.trackRole === 'companion-pose' && req.trackEntityId === selectedPoseRawTrack.entityId;
        }
        return req.trackRole !== 'companion-pose';
      }),
    );
    return {
      ...buildPoseReviewImages({
        poseTracks: rawPoseTracks,
        chosenIndexBySlot,
        redrawModeBySlot,
        singleTrackGuide: selectedTrackGuideBlob,
        singleTrackPoseBlob: activeEarlyBlob,
        singleTrackIsEditMode: effectiveBasePoseIndex !== null,
        designSheet: activeView?.designSheet ?? null,
        characterReference: currentRunRefBlob,
        companionReferences: currentRunCompanionBlobs,
        extraReference: earlyRefs.pose,
      }),
      autoTriggerMode: hasAttemptedPose ? ('on-note-or-manual' as const) : ('immediate' as const),
      hasRedrawIntent: Boolean(activePoseNote.trim() || earlyRefs.pose),
      onOpenSettings: openSettingsDrawer,
    };
  }, [
    rawPoseTracks, activeView, posePickByTrack, isMultiTrackPose, selectedPoseRawTrack, earlyIndex,
    selectedRunId, poseModeByTrack, poseRedrawMode, selectedTrackGuideBlob,
    activeEarlyBlob, effectiveBasePoseIndex, currentRunRefBlob, currentRunCompanionBlobs, earlyRefs.pose,
    posePicture, activePoseNote, openSettingsDrawer,
  ]);

  const poseQaRunId = activeView && viewAt === 'pose' ? activeView.record.runId : '';
  const activePoseRequest = poseQaRunId && earlyIndex !== undefined ? activeView?.record.requests[earlyIndex] : undefined;
  const poseQaKey = poseQaRunId && earlyIndex !== undefined && activePoseRequest?.kind === 'pose' && activePoseRequest.status === 'received' && !activePoseRequest.uploaded
    ? `${poseQaRunId}:${earlyIndex}`
    : '';
  const persistedPoseQa = activePoseRequest?.poseVisualAudit ?? null;
  const runtimePoseQa = poseQaKey ? poseQaRuntime[poseQaKey] : undefined;
  const poseQaAudit = runtimePoseQa?.audit ?? persistedPoseQa ?? null;
  const poseQaStatus: 'idle' | 'auditing' | 'done' | 'error' = runtimePoseQa?.status === 'auditing'
    ? 'auditing'
    : poseQaAudit
      ? 'done'
      : runtimePoseQa?.status === 'error'
        ? 'error'
        : 'idle';
  const poseQaError = runtimePoseQa?.status === 'error' ? (runtimePoseQa.error ?? '') : '';
  const activeTrackCompRefBlob = isMultiTrackPose && selectedPoseRawTrack && selectedPoseRawTrack.kind !== 'protagonist' && selectedPoseRawTrack.entityId
    ? (currentRunCompanionBlobs[selectedPoseRawTrack.entityId] ?? null)
    : null;
  const poseQaTargetBlob = activeTrackCompRefBlob ?? activeView?.designSheet ?? currentRunRefBlob ?? null;
  const poseQaTemplateBlob = selectedTrackTemplateCompareBlob;
  const poseQaGeneratedBlob = activeEarlyBlob;
  poseQaBlobsRef.current = {
    template: poseQaTemplateBlob,
    target: poseQaTargetBlob,
    generated: poseQaGeneratedBlob,
  };
  const hasPoseQaBlobs = Boolean(poseQaTemplateBlob && poseQaTargetBlob && poseQaGeneratedBlob);
  const poseQaFake = Boolean(activeView?.record.fake);
  const rawPoseQaUserPrompt = activeView?.record.userPrompt ?? '';
  const activePosePanels = earlyIndex !== undefined ? activeView?.record.requests[earlyIndex]?.multiViewPanels : undefined;
  const poseQaUserPrompt = isMultiTrackPose && selectedPoseRawTrack && selectedPoseRawTrack.kind !== 'protagonist'
    ? (activeTrackCompRefBlob
      ? `【当前验收副主体独立轨道：${selectedPoseRawTrack.label}（已隔离隐藏本体人物，请对照用户上传的坐骑/魂体参考图核查物种造型、材质与配色一致性）】${rawPoseQaUserPrompt ? ` ${rawPoseQaUserPrompt}` : ''}`
      : `【当前验收副主体独立轨道：${selectedPoseRawTrack.label}（已隔离隐藏本体人物，画面仅含该副主体）】${rawPoseQaUserPrompt ? ` ${rawPoseQaUserPrompt}` : ''}`)
    : (activePosePanels && activePosePanels.length >= 2
      ? `【多视角同姿势拼板验收（共 ${activePosePanels.length} 格横排：${activePosePanels.map((p, i) => `第${i + 1}格=${p.label}(${p.view})`).join('、')}）】请逐格对照图1核验每格的朝向、动作与外观，绝不误判为拼贴三视图！${rawPoseQaUserPrompt ? ` ${rawPoseQaUserPrompt}` : ''}`
      : rawPoseQaUserPrompt);
  const poseQaHasWeaponRef = Boolean(activeView?.record.hasWeaponReference);

  useEffect(() => {
    if (!poseQaKey || !poseQaRunId || earlyIndex === undefined || !poseQaAudit) return;
    if (poseQaAudit.status !== 'fail' && poseQaAudit.recommendedAction !== 'reroll') return;
    if (poseQaAutoSwitchedRef.current.has(poseQaKey)) return;
    poseQaAutoSwitchedRef.current.add(poseQaKey);
    if (isMultiTrackPose && activePoseTrackKey !== 'protagonist') {
      const scoped = `${poseQaRunId}:${activePoseTrackKey}`;
      setPoseModeByTrack((prev) => (prev[scoped] === 'reroll' ? prev : { ...prev, [scoped]: 'reroll' }));
    } else {
      setPoseRedrawModeByRun((prev) => (prev[poseQaRunId] === 'reroll' ? prev : { ...prev, [poseQaRunId]: 'reroll' }));
    }
  }, [poseQaKey, poseQaRunId, earlyIndex, poseQaAudit, isMultiTrackPose, activePoseTrackKey]);

  useEffect(() => {
    if (!poseQaKey || !poseQaRunId || earlyIndex === undefined || poseQaFake || panelBusy || !hasPoseQaBlobs) return undefined;
    const { template: tplBlob, target: tgtBlob, generated: genBlob } = poseQaBlobsRef.current;
    if (!tplBlob || !tgtBlob || !genBlob) return undefined;
    const manualTriggered = poseQaManualReq.key === poseQaKey && poseQaManualReq.seq > poseQaHandledManualSeqRef.current;
    const prevHandledSeq = poseQaHandledManualSeqRef.current;
    if (manualTriggered) {
      poseQaHandledManualSeqRef.current = poseQaManualReq.seq;
    } else {
      if (persistedPoseQa || !readVlmAutoReviewEnabled() || poseQaAutoAttemptedRef.current.has(poseQaKey)) {
        return undefined;
      }
      poseQaAutoAttemptedRef.current.add(poseQaKey);
    }
    const targetKey = poseQaKey;
    const targetRunId = poseQaRunId;
    const targetIdx = earlyIndex;
    const manualSeq = poseQaManualReq.seq;
    const controller = new AbortController();
    let completed = false;
    setPoseQaRuntime((prev) => ({ ...prev, [targetKey]: { status: 'auditing' } }));
    void (async () => {
      try {
        const choices = await listVlmModelChoices();
        if (controller.signal.aborted) return;
        if (!choices.length) {
          setPoseQaRuntime((prev) => {
            if (manualTriggered) return { ...prev, [targetKey]: { status: 'error', error: '尚未添加视觉推理模型（VLM）' } };
            const copy = { ...prev };
            delete copy[targetKey];
            return copy;
          });
          return;
        }
        const preferred = readPreferredVlmModelId();
        const chosen = (preferred ? choices.find((c) => c.id === preferred || c.remoteModelId === preferred) : undefined)
          ?? choices.find((c) => c.activeForTools)
          ?? choices[0];
        const res = await requestVlmPoseResultAudit({
          modelId: chosen.id,
          templateGuideBlob: tplBlob,
          targetCharacterBlob: tgtBlob,
          generatedPoseBlob: genBlob,
          userPrompt: poseQaUserPrompt,
          hasWeaponReference: poseQaHasWeaponRef,
          bypassCache: manualTriggered,
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (!res.ok) {
          if (res.code === 'VLM_ABORTED') return;
          setPoseQaRuntime((prev) => {
            if (manualTriggered) return { ...prev, [targetKey]: { status: 'error', error: vlmErrorText(res.code, res.httpStatus) } };
            const copy = { ...prev };
            delete copy[targetKey];
            return copy;
          });
          return;
        }
        setPoseQaRuntime((prev) => ({ ...prev, [targetKey]: { status: 'done', audit: res.audit } }));
        await savePoseVisualAudit(targetRunId, targetIdx, res.audit);
        if (controller.signal.aborted) return;
        setView((now) => {
          if (!now || now.record.runId !== targetRunId) return now;
          const nextReqs = now.record.requests.map((req, idx) => (idx === targetIdx ? { ...req, poseVisualAudit: res.audit } : req));
          return { ...now, record: { ...now.record, requests: nextReqs } };
        });
      } catch {
        if (!controller.signal.aborted) {
          setPoseQaRuntime((prev) => {
            const copy = { ...prev };
            delete copy[targetKey];
            return copy;
          });
        }
      } finally {
        if (!controller.signal.aborted) {
          completed = true;
        }
      }
    })();
    return () => {
      controller.abort();
      if (!completed) {
        if (manualTriggered) {
          if (poseQaHandledManualSeqRef.current === manualSeq) {
            poseQaHandledManualSeqRef.current = prevHandledSeq;
          }
        } else {
          poseQaAutoAttemptedRef.current.delete(targetKey);
        }
        setPoseQaRuntime((prev) => {
          if (prev[targetKey]?.status !== 'auditing') return prev;
          const copy = { ...prev };
          delete copy[targetKey];
          return copy;
        });
      }
    };
  }, [
    poseQaKey, poseQaRunId, earlyIndex, poseQaFake, panelBusy,
    hasPoseQaBlobs,
    persistedPoseQa, poseQaManualReq.key, poseQaManualReq.seq,
    poseQaUserPrompt, poseQaHasWeaponRef,
  ]);

  const sheetsReviewImages = useMemo<PromptReviewImageMap>(() => {
    const sheetsAutoMode = (sheetsNeedRegenerate || activeWaveHasSent) ? ('on-note-or-manual' as const) : ('immediate' as const);
    if (!activeView) {
      return {
        byRole: sharedRunReviewBlobs,
        autoTriggerMode: sheetsAutoMode,
        onOpenSettings: openSettingsDrawer,
      };
    }
    return {
      ...buildSheetsReviewImages({
        record: activeView.record,
        sheets: activeView.sheets,
        poseTracks: activeView.poseTracks ?? null,
        poseImage: activeView.poseImage ?? null,
        poseTemplate: activeView.poseTemplate ?? null,
        poseAiGuide: activeView.poseAiGuide ?? null,
        designSheet: activeView.designSheet ?? null,
        characterReference: currentRunRefBlob,
        weaponReference: currentRunWeaponBlob,
        companionReferences: currentRunCompanionBlobs,
        includePreviousOutputs: sheetsNeedRegenerate,
      }),
      autoTriggerMode: sheetsAutoMode,
      onOpenSettings: openSettingsDrawer,
    };
  }, [activeView, sharedRunReviewBlobs, currentRunRefBlob, currentRunWeaponBlob, currentRunCompanionBlobs, sheetsNeedRegenerate, activeWaveHasSent, openSettingsDrawer]);

  const runHistoryPromptsBox = allRunSentPrompts.length > 0 && (
    <PromptPreviewBox
      key={`run-history:${selectedRunId}`}
      ownerKey={selectedRunId}
      scope="run-history"
      compact
      items={allRunSentPrompts}
      heading="已发送提示词记录"
      badge={`共 ${allRunSentPrompts.length} 次请求`}
    />
  );

  const players = activeView && urls && (
    <PreviewCompareStage
      activeView={activeView}
      urls={urls}
      runFullTitle={runFullTitle}
      effectiveCompareMode={effectiveCompareMode}
      onCompareModeChange={setCompareMode}
      isSplitCompare={isSplitCompare}
      poseBg={poseBg}
      onPoseBgChange={setPoseBg}
      previewHideWeapons={previewHideWeapons}
      onToggleHideWeapons={() => setPreviewHideWeapons((value) => !value)}
      previewHiddenSlotNames={previewHiddenSlotNames}
      showBonesOverlay={showBonesOverlay}
      onToggleBonesOverlay={() => setShowBonesOverlay((v) => !v)}
      showMeshOverlay={showMeshOverlay}
      onToggleMeshOverlay={() => setShowMeshOverlay((v) => !v)}
      showPoseRefOverlay={showPoseRefOverlay}
      onTogglePoseRefOverlay={() => setShowPoseRefOverlay((v) => !v)}
      animation={animation}
      onAnimationChange={setAnimation}
      playing={playing}
      onPlayingChange={setPlaying}
      imagePlaces={imagePlaces}
      slotTransforms={slotTransforms}
      poseDeviatedCount={poseDeviatedCount}
      warning={Boolean(warning)}
      isRepainting={isRepainting}
      currentActiveGen={currentActiveGen}
      currentProgress={currentProgress}
      canCancel={canCancel}
      panelBusy={panelBusy}
      generatedRefTab={generatedRefTab}
      onGeneratedRefTabChange={setGeneratedRefTab}
      sheetReplaceInputs={sheetReplaceInputs}
      onReplaceSheet={replaceSheet}
      onDownloadBlob={downloadBlobFile}
      onCancelRun={() => void cancelRun(selectedRunId)}
      onOpenLightbox={openLightbox}
    />
  );

  const singleCostText = (() => {
    if (!template) return '先在右侧选择一个 Spine 模板';
    const name = templateLabel(template).name;
    const fakeTxt = fake ? '（离线模拟）' : '';
    const capTxt = autoBudgetCap !== null ? ` · 上限 ${autoBudgetCap} 次` : '';
    if (autoAdvance) {
      if (singleBudget) {
        if (singleBudget.dynamicAfterPose && singleBudget.minTotal !== singleBudget.maxTotal) {
          return `${name} · 自动直出${formatBudgetCountText(singleBudget)}${capTxt}${fakeTxt}`;
        }
        return `${name} · 自动直出预计 ${singleBudget.likelyTotal} 次请求${capTxt}${fakeTxt}`;
      }
      const earlyReqs = startAtDesign ? 2 : startAtPose ? 1 : 0;
      const total = earlyReqs + (firstRequests?.total ?? 0);
      return `${name} · 自动直出预计 ${total} 次请求${capTxt}${fakeTxt}`;
    }
    if (startAtDesign) {
      if (singleBudget && (singleBudget.companionPoseRequests > 0 || singleBudget.dynamicAfterPose || singleBudget.companionSheetRequests > 0 || singleBudget.weaponRequests > 0)) {
        return `${name} · 先生成三视图（1 次请求 · 全流程${formatBudgetCountText(singleBudget)}）${capTxt}${fakeTxt}`;
      }
      return `${name} · 先生成三视图（1 次请求）${capTxt}${fakeTxt}`;
    }
    if (startAtPose) {
      const poseStageReqs = singleBudget?.poseRequests ?? 1;
      if (poseStageReqs > 1 && singleBudget) {
        return `${name} · 跳过三视图，直接生成同姿势图（主副共 ${poseStageReqs} 轨请求 · 全流程${formatBudgetCountText(singleBudget)}）${capTxt}${fakeTxt}`;
      }
      return `${name} · 跳过三视图，直接生成同姿势图（1 次请求）${capTxt}${fakeTxt}`;
    }
    if (singleBudget) {
      if (singleBudget.minWaveRequests !== singleBudget.maxWaveRequests) {
        return `${name} · ${ownGiven.length ? `使用已传${ownGiven.map((kind) => OWN_NAMES[kind]).join('+')}，` : ''}确认部件版后发送 ${singleBudget.minWaveRequests}–${singleBudget.maxWaveRequests} 次生图请求${capTxt}${fakeTxt}`;
      }
      const sheetsOnly = Math.max(0, singleBudget.minWaveRequests - singleBudget.weaponRequests);
      return `${name} · ${ownGiven.length ? `使用已传${ownGiven.map((kind) => OWN_NAMES[kind]).join('+')}，` : ''}确认部件版后发送 ${requestCountText(sheetsOnly, singleBudget.weaponRequests)}${capTxt}${fakeTxt}`;
    }
    return `${name} · ${ownGiven.length ? `使用已传${ownGiven.map((kind) => OWN_NAMES[kind]).join('+')}，` : ''}确认部件版后发送 ${requestCountText(firstRequests!.sheets, firstRequests!.weapon)}${capTxt}${fakeTxt}`;
  })();

  const singleStartLabel = autoAdvance
    ? '自动直出换皮'
    : startAtDesign ? '生成三视图' : startAtPose ? '生成同姿势图' : '开始换皮';

  const qaBlocked = Boolean(activeView?.qaReport && !activeView.qaReport.ok);

  return (
    <AppShell
      active="reskin"
      creatingNew={!selectedRunId}
      onNewRun={newRun}
      newRunDisabled={false}
      onOpenSettings={openSettingsDrawer}
      recent={recent}
      status={status}
    >
      <main ref={content} className="sh-content rs-page">
        <div className="rs-workspace">
          {tm.alerts.length > 0 && (
            <div className="rs-bg-alerts" data-reskin-bg-alerts role="status" aria-live="polite">
              {tm.alerts.map((alert) => (
                <div key={alert.id} className="rs-bg-alert" data-tone={alert.tone}>
                  <span className="rs-bg-alert-text">
                    <strong>{alert.label}</strong>
                    <span>{alert.title}{alert.detail ? ` · ${alert.detail}` : ''}</span>
                  </span>
                  <button type="button" className="rs-quiet rs-bg-alert-go" onClick={() => void showRunById(alert.runId)}>查看</button>
                  <button type="button" className="rs-bg-alert-close" aria-label="关闭提醒" onClick={() => reskinTaskManager.dismissAlert(alert.id)}><X size={13} /></button>
                </div>
              ))}
            </div>
          )}

          {!selectedRunId ? (
            <section
              className="rs-create-studio"
              data-reskin-drop
              data-dragging={dragging || undefined}
              aria-label="新建换皮工作台"
              onDragOver={composerMode === 'single' ? (event) => { event.preventDefault(); if (!submitting) setDragging(true); } : undefined}
              onDragLeave={composerMode === 'single' ? (event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); } : undefined}
              onDrop={composerMode === 'single' ? onDrop : undefined}
            >
              <header className="rs-create-head">
                <div className="rs-create-title">
                  <h1>新建 Spine 角色换皮</h1>
                  <p>上传角色原画并选择模板，支持单条精细把关或多任务后台并行直出</p>
                </div>
                <div className="rs-composer-mode-switch" role="tablist" aria-label="创建方式">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={composerMode === 'single'}
                    data-reskin-mode="single"
                    onClick={() => setComposerMode('single')}
                  >
                    <Sparkles size={13} aria-hidden="true" />单个换皮
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={composerMode === 'batch'}
                    data-reskin-mode="batch"
                    onClick={() => setComposerMode('batch')}
                  >
                    <Layers size={13} aria-hidden="true" />批量投递
                  </button>
                </div>
              </header>

              {(pageProblem || pageNotice) && (
                <section className="rs-status" role="status">
                  {pageProblem && (
                    <div className="rs-problem" role="alert">
                      <p>{pageProblem.text}</p>
                      {pageProblem.action === 'settings' && <button type="button" className="rs-quiet" onClick={() => setSettingsOpen(true)}>去接口设置</button>}
                      {pageProblem.action === 'retry' && canStart && <button type="button" className="rs-quiet" onClick={() => void retryCurrentProblem()}>重试</button>}
                    </div>
                  )}
                  {pageNotice && (
                    pageNotice === RESUME_NOTICE
                      ? <p className="rs-notice rs-notice-live"><LoaderCircle size={14} className="rs-spin" aria-hidden="true" /><span>{pageNotice}</span></p>
                      : <p className="rs-notice">{pageNotice}</p>
                  )}
                </section>
              )}

              {composerMode === 'batch' ? (
                <BatchComposer
                  templates={templates}
                  templateDetails={templateDetails}
                  onEnsureTemplateDetail={ensureTemplateDetail}
                  defaultTemplateId={templateId}
                  onDefaultTemplateChange={pickTemplate}
                  models={models}
                  model={model}
                  modelId={modelId}
                  fake={fake}
                  needsSetup={needsSetup}
                  detailOptions={detailOptions}
                  detail={detail}
                  withDesign={withDesign}
                  partMode={partMode}
                  stylePresetId={stylePresetId}
                  customStylePrompt={customStylePrompt}
                  autoAdvance={autoAdvance}
                  maxConcurrency={pool.maxConcurrency}
                  submitting={submitting}
                  onPickModel={pickModel}
                  onPickDetail={pickDetail}
                  onWithDesignChange={setWithDesign}
                  onPartModeChange={setPartMode}
                  onStylePresetChange={pickStylePreset}
                  onCustomStylePromptChange={changeCustomStylePrompt}
                  onAutoAdvanceChange={toggleAutoAdvance}
                  onOpenSettings={openSettingsDrawer}
                  onSubmitBatch={submitBatchRuns}
                />
              ) : (
                <SingleComposerPanel
                  templates={templates}
                  deletedTemplates={deletedTemplates}
                  template={template}
                  templateDna={templateDna}
                  templateId={templateId}
                  library={library}
                  referenceUrl={referenceUrl}
                  weaponUrl={weaponUrl}
                  companionUrl={companionUrl}
                  extraCompanionUrls={extraCompanionUrls}
                  canReshape={canReshape}
                  hasTemplateWeapons={hasTemplateWeapons}
                  hasTemplateEffectsOrCompanions={hasTemplateEffectsOrCompanions}
                  weaponPolicy={weaponPolicy}
                  companionPolicies={companionPolicies}
                  sharedLRPolicy={sharedLRPolicy}
                  harmonizeEffects={harmonizeEffects}
                  autoBudgetCap={autoBudgetCap}
                  budgetCapWarning={budgetCapWarning}
                  effectiveReference={effectiveReference}
                  skinName={skinName}
                  prompt={prompt}
                  own={own}
                  ownUrls={ownUrls}
                  models={models}
                  model={model}
                  modelId={modelId}
                  fake={fake}
                  needsSetup={needsSetup}
                  detailOptions={detailOptions}
                  detail={detail}
                  withDesign={withDesign}
                  partMode={partMode}
                  stylePresetId={stylePresetId}
                  customStylePrompt={customStylePrompt}
                  autoAdvance={autoAdvance}
                  submitting={submitting}
                  canStart={canStart}
                  singleCostText={singleCostText}
                  singleStartLabel={singleStartLabel}
                  composerOverrideScope={composerOverrideScope}
                  composerPromptPreview={composerPromptPreview}
                  composerOverrides={composerOverrides}
                  composerReviewImages={composerReviewImages}
                  composerVlmProgress={composerVlmProgress}
                  composerPromptGate={composerPromptGate}
                  fileInput={fileInput}
                  weaponBox={weaponBox}
                  weaponInput={weaponInput}
                  companionBox={companionBox}
                  companionInput={companionInput}
                  ownBoxes={ownBoxes}
                  ownInputs={ownInputs}
                  onChoosePicture={choosePicture}
                  onRemovePicture={removePicture}
                  onChooseWeaponPicture={chooseWeaponPicture}
                  onRemoveWeaponPicture={removeWeaponPicture}
                  onChooseCompanionPicture={chooseCompanionPicture}
                  onRemoveCompanionPicture={removeCompanionPicture}
                  onWeaponPolicyChange={setWeaponPolicy}
                  onCompanionPolicyChange={(assetId, nextPolicy) => {
                    setCompanionPolicies((prev) => (prev[assetId] === nextPolicy ? prev : { ...prev, [assetId]: nextPolicy }));
                  }}
                  onSharedLRPolicyChange={setSharedLRPolicy}
                  onHarmonizeEffectsChange={setHarmonizeEffects}
                  onAutoBudgetCapChange={setAutoBudgetCap}
                  onSetDragging={setDragging}
                  onSkinNameChange={(val) => {
                    setSkinName(val);
                    setSkinNameManual(Boolean(val.trim()));
                  }}
                  onPromptChange={setPrompt}
                  onChooseOwn={chooseOwn}
                  onRemoveOwn={removeOwn}
                  onPickTemplate={pickTemplate}
                  onPreviewTemplate={(entry) => {
                    void ensureTemplateDetail(entry)
                      .then((full) => { if (full) setTemplateWindow({ preview: full }); })
                      .catch((reason) => setPageProblem({ text: templateErrorText(reason) }));
                  }}
                  onOpenUpload={openUpload}
                  onRestoreTemplate={(entry) => void bringBack(entry)}
                  onPickModel={pickModel}
                  onPickDetail={pickDetail}
                  onWithDesignChange={setWithDesign}
                  onToggleAutoAdvance={toggleAutoAdvance}
                  onPartModeChange={setPartMode}
                  onPickStylePreset={pickStylePreset}
                  onChangeCustomStylePrompt={changeCustomStylePrompt}
                  onUpdateComposerOverride={updateComposerOverride}
                  onReviewProgressChange={setComposerVlmProgress}
                  onPromptGateChange={setComposerPromptGate}
                  onOpenSettings={openSettingsDrawer}
                  onSubmitSingle={() => void submitSingle()}
                />
              )}
            </section>
          ) : (
            <div className="rs-run">
              {at && (
                <RunSteps
                  at={at}
                  title={runName || (runs.find((r) => r.runId === selectedRunId) ? runNameOf(runs.find((r) => r.runId === selectedRunId)!) : undefined)}
                  skinBadge={activeView ? renderSkinBadge(activeView.record) : undefined}
                  withDesign={hasDesignStep}
                  withPose={hasPoseStep}
                  running={runningLabel}
                  autoAdvance={Boolean(currentTask?.autoAdvance)}
                  autoStopping={Boolean(currentTask?.autoStopping)}
                  onPauseAuto={currentTask?.autoAdvance ? () => reskinTaskManager.pauseAutoAdvance(selectedRunId) : undefined}
                  onCancel={canCancel ? () => void cancelRun(selectedRunId) : undefined}
                  reachedSteps={reachedSteps}
                  onNavigate={activeView && !activeView.readOnly && !isCurrentGenBusy ? jumpToStep : undefined}
                  disabled={panelBusy}
                  onRevisit={activeView && activeView.readOnly && !isCurrentGenBusy ? (step) => setRevisiting((current) => (current === step ? null : step)) : undefined}
                  revisiting={revisiting}
                />
              )}

              {revisiting && activeView && urls && (
                <section className="rs-side-card rs-revisit" data-reskin-peek={revisiting} aria-label={`${REVISIT_NAMES[revisiting]}（回看）`}>
                  <header className="rs-revisit-head">
                    <strong>{REVISIT_NAMES[revisiting]}（只读回看）</strong>
                    <div className="rs-spacer" />
                    <button type="button" className="rs-quiet" onClick={() => setRevisiting(null)}>收起</button>
                  </header>
                  {revisiting === 'design' ? (
                    urls.design ? <div className="rs-design"><img src={urls.design} alt="三视图" className="rs-zoomable" onClick={() => openLightbox(urls.design, '三视图')} /></div> : <p className="rs-notice">本次未生成三视图。</p>
                  ) : revisiting === 'pose' ? (
                    <PosePairPreview
                      urls={urls}
                      posePicture={posePicture}
                      liveStep={false}
                      poseGenerating={false}
                      currentActiveGen={null}
                      currentProgress={null}
                      stepVlmProgress={null}
                      canCancel={false}
                      isAutoAdvance={false}
                      onCancelRun={() => undefined}
                      onPauseAuto={() => undefined}
                      onOpenLightbox={openLightbox}
                    />
                  ) : (
                    <SheetTrioComparison
                      urls={urls}
                      activeView={activeView}
                      runFullTitle={runFullTitle}
                      runPartMode={runPartMode}
                      panelBusy={panelBusy}
                      hoveredSheetSlot={hoveredSheetSlot}
                      onHoverSlot={setHoveredSheetSlot}
                      onOpenLightbox={openLightbox}
                      onDownloadBlob={downloadBlobFile}
                      allowDownload={false}
                    />
                  )}
                </section>
              )}

              {currentOutcome && !isCurrentGenBusy && (
                <OutcomeBanner outcome={currentOutcome} onDismiss={() => { if (selectedRunId) reskinTaskManager.setOutcome(selectedRunId, null); }} />
              )}

              {(currentProblem || currentNotice) && (
                <section className="rs-status" role="status">
                  {currentProblem && (
                    <div className="rs-problem" role="alert">
                      <p>{currentProblem.text}</p>
                      {currentProblem.action === 'settings' && <button type="button" className="rs-quiet" onClick={() => setSettingsOpen(true)}>去接口设置</button>}
                      {currentProblem.action === 'retry' && <button type="button" className="rs-quiet" onClick={() => void retryCurrentProblem()}>重试</button>}
                    </div>
                  )}
                  {currentNotice && (
                    currentNotice === RESUME_NOTICE
                      ? <p className="rs-notice rs-notice-live"><LoaderCircle size={14} className="rs-spin" aria-hidden="true" /><span>{currentNotice}</span></p>
                      : <p className="rs-notice">{currentNotice}</p>
                  )}
                </section>
              )}

              {!showView && isCurrentGenBusy && currentActiveGen && (
                <GeneratingStage
                  active={currentActiveGen}
                  progress={currentProgress}
                  inputSheets={currentActiveGen.kind === 'generate' ? urls?.sheets : undefined}
                  activePrompts={liveGeneratingPrompts}
                  onCancel={canCancel ? () => void cancelRun(selectedRunId) : undefined}
                  onPauseAuto={currentTask?.autoAdvance ? () => reskinTaskManager.pauseAutoAdvance(selectedRunId) : undefined}
                />
              )}

              {showView && activeView && urls && viewAt === 'design' && (
                <DesignStepView
                  activeView={activeView}
                  urls={urls}
                  runFullTitle={runFullTitle}
                  modelBox={renderActiveRunModelBox('design', 'stack')}
                  styleBox={renderActiveRunStyleBox('run-design')}
                  designGenerating={designGenerating}
                  currentActiveGen={currentActiveGen}
                  currentProgress={currentProgress}
                  activeModelSuffix={activeModelSuffix}
                  stepVlmProgress={stepVlmProgress}
                  stepPromptGate={stepPromptGate}
                  currentWorking={currentWorking}
                  earlyUrl={earlyUrl}
                  earlyChoice={earlyChoice}
                  earlyIndex={earlyIndex}
                  activeEarlyBlob={activeEarlyBlob}
                  earlyNote={earlyNotes.design}
                  earlyRefUrl={earlyRefUrls.design}
                  earlyRefDragging={earlyRefDragging === 'design'}
                  earlyRefInput={earlyRefInputs.design}
                  earlyReplaceInput={earlyReplaceInputs.design}
                  designUpcomingPrompt={designUpcomingPrompt}
                  designSentPrompts={designSentPrompts}
                  runDraftPrompts={runDraftPrompts}
                  designReviewImages={designReviewImages}
                  panelBusy={panelBusy}
                  canCancel={canCancel}
                  isAutoAdvance={Boolean(currentTask?.autoAdvance)}
                  hasGenerated={hasGenerated}
                  hasCompletedOnce={hasCompletedOnce}
                  fakeSuffix={fakeSuffix}
                  onCancelRun={() => void cancelRun(selectedRunId)}
                  onPauseAuto={() => reskinTaskManager.pauseAutoAdvance(selectedRunId)}
                  onOpenLightbox={openLightbox}
                  onDownloadBlob={downloadBlobFile}
                  onSetEarlyNote={(text) => setRunEarlyNote(activeView.record.runId, 'design', text)}
                  onSetDragging={(drag) => setEarlyRefDragging(drag ? 'design' : (cur) => (cur === 'design' ? null : cur))}
                  onChooseEarlyRef={(file) => chooseEarlyRef('design', file)}
                  onClearEarlyRef={() => clearEarlyRef('design')}
                  onDraftPromptChange={makeRunDraftPromptUpdater(activeView.record.runId)}
                  onVlmProgressChange={makeStepVlmHandler(activeView.record.runId)}
                  onPromptGateChange={makeStepPromptGateHandler(activeView.record.runId)}
                  onJumpToStep={jumpToStep}
                  onBackToComposer={() => void backToComposer()}
                  onDrawEarly={() => void drawEarly('design')}
                  onReplaceEarly={(file) => replaceEarly('design', file)}
                  onAutoContinue={startAutoContinue}
                  onAcceptDesign={(idx) => void edit(() => acceptDesign(activeView.record.runId, idx), false, { where: 'design', text: '正在准备同姿势对齐底图…' })}
                />
              )}

              {showView && activeView && urls && viewAt === 'pose' && (
                <PoseStepView
                  activeView={activeView}
                  urls={urls}
                  poseTracks={poseTrackTabs}
                  selectedTrackKey={activePoseTrackKey}
                  onSelectTrack={(nextKey) => {
                    const targetRunId = activeView.record.runId;
                    setSelectedPoseTrackByRun((prev) => (prev[targetRunId] === nextKey ? prev : { ...prev, [targetRunId]: nextKey }));
                  }}
                  runFullTitle={runFullTitle}
                  modelBox={renderActiveRunModelBox('pose', 'stack')}
                  styleBox={renderActiveRunStyleBox('run-pose')}
                  posePicture={posePicture}
                  poseHead={poseHead}
                  poseGenerating={poseGenerating}
                  currentActiveGen={currentActiveGen}
                  currentProgress={currentProgress}
                  activeModelSuffix={activeModelSuffix}
                  stepVlmProgress={stepVlmProgress}
                  stepPromptGate={stepPromptGate}
                  currentWorking={currentWorking}
                  earlyUrl={earlyUrl}
                  earlyChoice={earlyChoice}
                  earlyIndex={earlyIndex}
                  activeEarlyBlob={activeEarlyBlob}
                  activePoseLineage={activePoseLineage}
                  poseRedrawMode={activePoseRedrawMode}
                  priorPoseNotes={priorPoseNotes}
                  activePoseVersionText={activePoseVersionText}
                  earlyNote={activePoseNote}
                  earlyRefUrl={earlyRefUrls.pose}
                  earlyRefDragging={earlyRefDragging === 'pose'}
                  earlyRefInput={earlyRefInputs.pose}
                  earlyReplaceInput={earlyReplaceInputs.pose}
                  poseUpcomingPrompt={poseUpcomingPrompt}
                  allTracksUpcomingPrompts={allPoseTracksUpcomingPrompts}
                  poseSentPrompts={poseSentPrompts}
                  runDraftPrompts={runDraftPrompts}
                  poseReviewImages={poseReviewImages}
                  poseQaStatus={poseQaStatus}
                  poseQaAudit={poseQaAudit}
                  poseQaError={poseQaError}
                  panelBusy={panelBusy}
                  canCancel={canCancel}
                  isAutoAdvance={Boolean(currentTask?.autoAdvance)}
                  hasDesignRequest={hasRequest('design')}
                  hasGenerated={hasGenerated}
                  hasCompletedOnce={hasCompletedOnce}
                  fakeSuffix={fakeSuffix}
                  onCancelRun={() => void cancelRun(selectedRunId)}
                  onPauseAuto={() => reskinTaskManager.pauseAutoAdvance(selectedRunId)}
                  onOpenLightbox={openLightbox}
                  onDownloadBlob={downloadBlobFile}
                  onTurnHead={(idx, turn) => void edit(() => turnPoseHead(activeView.record.runId, idx, turn))}
                  onSelectRedrawMode={(mode, applyPrior) => {
                    const targetRunId = activeView.record.runId;
                    reskinTaskManager.setDraftPrompt(targetRunId, activePoseSlotKey, null);
                    setActivePoseRedrawMode(mode);
                    if (applyPrior) {
                      setActivePoseNote(priorPoseNotes.join('；'));
                    }
                  }}
                  onRerunPoseQa={() => {
                    if (!poseQaKey) return;
                    setPoseQaManualReq((prev) => ({ key: poseQaKey, seq: prev.seq + 1 }));
                  }}
                  onApplyPoseQaFix={(fixPrompt, action) => {
                    const targetRunId = activeView.record.runId;
                    reskinTaskManager.setDraftPrompt(targetRunId, activePoseSlotKey, null);
                    setActivePoseRedrawMode(action);
                    setActivePoseNote(fixPrompt);
                  }}
                  onSetEarlyNote={(text) => setActivePoseNote(text)}
                  onSetDragging={(drag) => setEarlyRefDragging(drag ? 'pose' : (cur) => (cur === 'pose' ? null : cur))}
                  onChooseEarlyRef={(file) => chooseEarlyRef('pose', file)}
                  onClearEarlyRef={() => clearEarlyRef('pose')}
                  onDraftPromptChange={makeRunDraftPromptUpdater(activeView.record.runId)}
                  onVlmProgressChange={makeStepVlmHandler(activeView.record.runId)}
                  onPromptGateChange={makeStepPromptGateHandler(activeView.record.runId)}
                  onReturnToDesign={() => void edit(() => (hasGenerated ? setReskinCheckpoint(activeView.record.runId, 'design') : backToDesign(activeView.record.runId)))}
                  onJumpToStep={jumpToStep}
                  onDrawEarly={() => void drawEarly('pose')}
                  onReplaceEarly={(file) => replaceEarly('pose', file)}
                  onSetMultiViewPoseMode={(nextMode) => {
                    const targetRunId = activeView.record.runId;
                    reskinTaskManager.setDraftPrompt(targetRunId, 'pose', null);
                    void edit(
                      () => setReskinMultiViewPoseMode(targetRunId, nextMode),
                      false,
                      { where: 'pose', text: nextMode === 'composite' ? '正在切换为多视角拼板底图…' : '正在切换为正面单图底图…' },
                    );
                  }}
                  onRedrawViewPanel={(viewGroupId) => {
                    if (panelBusy || stepVlmProgress) return;
                    if (needsSetup && !activeView.record.fake) { setSettingsOpen(true); return; }
                    const targetRunId = activeView.record.runId;
                    const label = runDisplayLabel(templateLabel(activeView.template).name, activeView.record.skinName);
                    void reskinTaskManager.runEarlyStep({
                      runId: targetRunId,
                      step: 'pose',
                      note: activePoseNote,
                      choice,
                      fake: activeView.record.fake,
                      displayLabel: label,
                      hadPicture: true,
                      extraRef: earlyRefs.pose,
                      basePoseIndex: null,
                      targetTrackEntityId: `view:${viewGroupId}`,
                    }).then((res) => {
                      if (res.ok) {
                        clearEarlyRef('pose');
                      }
                    });
                  }}
                  onAutoContinue={startAutoContinue}
                  onAcceptPose={(idx) => {
                    if (isMultiTrackPose && rawPoseTracks) {
                      const protTrack = rawPoseTracks.find((t) => t.kind === 'protagonist') ?? rawPoseTracks[0];
                      const protIdx = protTrack ? resolvePoseTrackChosenIdx(protTrack) : idx;
                      const compOverrides: Record<string, number> = {};
                      for (const track of rawPoseTracks) {
                        if (track.kind === 'protagonist' || !track.entityId) continue;
                        const cIdx = resolvePoseTrackChosenIdx(track);
                        if (cIdx !== undefined) compOverrides[track.entityId] = cIdx;
                      }
                      void edit(() => acceptPose(activeView.record.runId, protIdx, compOverrides), false, { where: 'pose', text: '正在按多轨同姿势图拆解部件版…' });
                      return;
                    }
                    void edit(() => acceptPose(activeView.record.runId, idx), false, { where: 'pose', text: '正在按同姿势图拆解部件版…' });
                  }}
                />
              )}

              {showView && activeView && urls && viewAt === 'sheets' && step3PausedByBudgetCap && (
                <div className="rs-audit-banner rs-audit-warn" role="alert" data-reskin-budget-cap-banner>
                  <span>
                    <strong>已触达单任务请求上限，本轮部件生图已暂停确认：</strong>
                    {step3BudgetBreakdown
                      ? `${step3BudgetBreakdown.summaryText}。`
                      : `当前待发部件版预计超出设定请求上限（${activeView.record.autoBudgetCap ?? ''} 次）。`}
                    {step3CanSwitchCompanionsToHarmonize
                      ? '可一键将副主体切换为本地 OKLab 同调换色（省去全部副主体/法相补全版请求，0 额外消耗），或调整策略后继续生成。'
                      : '请确认额度或返回新建调整请求上限。'}
                  </span>
                  {step3CanSwitchCompanionsToHarmonize && !activeView.readOnly && (
                    <div className="rs-audit-actions">
                      <button
                        type="button"
                        className="rs-send"
                        data-reskin-switch-companions-harmonize
                        disabled={panelBusy}
                        onClick={() => {
                          const targetRunId = activeView.record.runId;
                          reskinTaskManager.clearDraftPrompts(targetRunId);
                          reskinTaskManager.setProblem(targetRunId, null);
                          void edit(
                            async () => {
                              const updated = await switchRunCompanionsToHarmonize(targetRunId);
                              reskinTaskManager.setNotice(
                                targetRunId,
                                '已切换副主体为仅同调换色（0 额外请求）并重新排布部件版，确认后可点击「开始生成部件」。',
                              );
                              return updated;
                            },
                            false,
                            { where: 'mode', text: '正在切换副主体为仅同调换色并重排部件版…' },
                          );
                        }}
                      >
                        切换副主体为仅同调换色（0 额外请求）
                      </button>
                    </div>
                  )}
                </div>
              )}

              {showView && activeView && urls && viewAt === 'sheets' && (
                <SheetsStepView
                  activeView={activeView}
                  urls={urls}
                  runFullTitle={runFullTitle}
                  runPartMode={runPartMode}
                  modelBox={renderActiveRunModelBox('sheets', 'inline')}
                  styleBox={renderActiveRunStyleBox('run-sheets')}
                  panelBusy={panelBusy}
                  currentWorking={currentWorking}
                  stepVlmProgress={stepVlmProgress}
                  stepPromptGate={stepPromptGate}
                  hoveredSheetSlot={hoveredSheetSlot}
                  onHoverSlot={setHoveredSheetSlot}
                  onOpenLightbox={openLightbox}
                  onDownloadBlob={downloadBlobFile}
                  canChangeWiden={canChangeWiden}
                  widen={widen}
                  widenChoice={widenChoice}
                  widenOn={widenOn}
                  growthText={growthText}
                  growthPercent={growthPercent}
                  typedGrowth={typedGrowth()}
                  widenText={widenText}
                  redrawnCount={redrawnCount}
                  viewHasTemplateWeapons={viewHasTemplateWeapons}
                  needsSetup={needsSetup}
                  sheetsNeedRegenerate={sheetsNeedRegenerate}
                  regenerateSheetsCount={regenerateSheetsCount}
                  regenerateWeaponsCount={regenerateWeaponsCount}
                  pendingSheets={pendingSheets}
                  pendingWeapons={pendingWeapons}
                  fakeSuffix={fakeSuffix}
                  canReturnToPose={canReturnToPose}
                  hasDesignRequest={hasRequest('design')}
                  hasGenerated={hasGenerated}
                  hasCompletedOnce={hasCompletedOnce}
                  sheetsUpcomingPrompts={sheetsUpcomingPrompts}
                  allRunSentPrompts={allRunSentPrompts}
                  runDraftPrompts={sheetsDraftPrompts}
                  sheetsReviewImages={sheetsReviewImages}
                  onSetPartMode={(nextMode) => {
                    reskinTaskManager.clearDraftPrompts(activeView.record.runId);
                    edit(() => setReskinPartMode(activeView.record.runId, nextMode), false, {
                      where: 'mode',
                      text: nextMode === 'free' ? '正在切换为按皮肤全新生成…' : '正在切回沿用模板轮廓…',
                    });
                  }}
                  onUpdateSlotAlignment={(patch) => {
                    const targetRunId = activeView.record.runId;
                    reskinTaskManager.clearDraftPrompts(targetRunId);
                    edit(
                      () => updateReskinSlotAlignment(targetRunId, patch),
                      false,
                      { where: 'widen', text: '正在按对齐设置重新排布部件版…' },
                    );
                  }}
                  onRunVlmSlotAlignment={(opts) => {
                    const targetRunId = activeView.record.runId;
                    reskinTaskManager.clearDraftPrompts(targetRunId);
                    edit(
                      () => rerunReskinVlmSlotAlignment(targetRunId, opts),
                      false,
                      { where: 'widen', text: '正在调用视觉模型分析槽位拓扑…' },
                    );
                  }}
                  onSaveSheetPartOverride={(regionName, editedBlob, baselineBlob, boxDelta) => (
                    runAwaitableSheetPartEdit((targetRunId) => saveReskinSheetPartOverride(targetRunId, regionName, editedBlob, baselineBlob, boxDelta))
                  )}
                  onResetSheetPartOverride={(regionName) => (
                    runAwaitableSheetPartEdit((targetRunId) => resetReskinSheetPartOverride(targetRunId, regionName))
                  )}
                  onChangeSlotLabel={(regionName, nextLabel) => (
                    runAwaitableSheetPartEdit((targetRunId) => setReskinSlotLabel(targetRunId, regionName, nextLabel))
                  )}
                  onToggleWiden={(enabled) => changeWiden({ enabled })}
                  onGrowthDraftChange={(text) => setGrowthDraft({ key: growthKey, text })}
                  onApplyWidenGrowth={() => changeWiden({})}
                  onDraftPromptChange={handleSheetsDraftPromptChange}
                  onVlmProgressChange={makeStepVlmHandler(activeView.record.runId)}
                  onPromptGateChange={makeStepPromptGateHandler(activeView.record.runId)}
                  onReturnToPose={() => void edit(() => (hasGenerated ? setReskinCheckpoint(activeView.record.runId, 'pose') : backToPose(activeView.record.runId)))}
                  onJumpToStep={jumpToStep}
                  onBackToComposer={() => void backToComposer()}
                  onOpenSettings={openSettingsDrawer}
                  onGenerate={() => void generate()}
                  onStartAutoContinue={startAutoContinue}
                />
              )}

              {showView && activeView && urls && isFinalStage && (
                <section
                  className="rs-result rs-split"
                  data-reskin-result
                  data-reskin-step={viewAt}
                  aria-label="预览与导出"
                >
                  {players}

                  <div className="rs-split-side">
                    <div className="rs-side-card rs-delivery-card">
                      <ReskinQaCard report={activeView.qaReport} outputScale={sharpOn ? 2 : 1} />

                      <button
                        type="button"
                        className="rs-send rs-send-full"
                        disabled={downloading || qaBlocked}
                        onClick={() => void download(activeView.record)}
                      >
                        {downloading
                          ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />正在打包 ZIP…</>
                          : <><Download size={15} />导出 Spine 工程包 (.zip)</>}
                      </button>

                      <div className="rs-delivery-subactions">
                        {!activeView.readOnly && activeView.record.requests.some((r) => r.kind === 'sheet') && (
                          <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => jumpToStep('sheets')}>
                            <Undo2 size={13} />部件版
                          </button>
                        )}
                        <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => void retry(activeView.record, activeView.template)}>
                          <RotateCcw size={13} />再来一次
                        </button>
                        <button type="button" className="rs-quiet" disabled={panelBusy} onClick={newRun}>
                          <Shuffle size={13} />新建换皮
                        </button>
                        <button
                          type="button"
                          className="rs-quiet rs-danger rs-icon-only"
                          title="删除此条记录"
                          aria-label="删除这条记录"
                          disabled={deletingIds.includes(activeView.record.runId)}
                          onClick={() => void remove(activeView.record)}
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </div>

                    {!activeView.readOnly && activeView.parts.length > 0 ? (
                      <>
                        <div className="rs-inspector-tabs" role="tablist" aria-label="微调面板切换">
                          <button
                            type="button"
                            role="tab"
                            aria-selected={inspectorTab === 'parts'}
                            onClick={() => setInspectorTab('parts')}
                          >
                            <Wand2 size={13} aria-hidden="true" />部件重画与替换
                          </button>
                          <button
                            type="button"
                            role="tab"
                            aria-selected={inspectorTab === 'tune'}
                            onClick={() => setInspectorTab('tune')}
                          >
                            <SlidersHorizontal size={13} aria-hidden="true" />位置与贴回设置
                          </button>
                        </div>

                        {inspectorTab === 'parts' ? (
                          renderRepaintSection('parts')
                        ) : (
                          <div className="rs-tune-stack">
                            {renderRepaintSection('sliders')}
                            {clarity}
                            {enhanceCard}
                            {renderActiveRunStyleBox('run-preview')}
                            {runHistoryPromptsBox}
                          </div>
                        )}
                      </>
                    ) : (
                      <div className="rs-tune-stack">
                        {clarity}
                        {runHistoryPromptsBox}
                      </div>
                    )}
                  </div>
                </section>
              )}
            </div>
          )}
        </div>
      </main>

      {templateWindow && 'preview' in templateWindow && (
        <TemplateDialog
          key={`${templateWindow.preview.templateId}:${templateWindow.preview.version}`}
          template={templateWindow.preview}
          busy={submitting}
          onUse={() => { pickTemplate(templateWindow.preview.templateId); setTemplateWindow(null); }}
          onEdit={() => setTemplateWindow({ edit: templateWindow.preview })}
          onDeleted={() => {
            setTemplateWindow(null);
            setPageNotice(`「${templateLabel(templateWindow.preview).name}」已移入已删除，可随时恢复。`);
            void refreshTemplates().catch(() => undefined);
          }}
          onClose={closeTemplateWindow}
        />
      )}
      {templateWindow && 'edit' in templateWindow && (
        <TemplateEditor
          template={templateWindow.edit}
          onSaved={(saved) => void templateSaved(saved, !templateWindow.edit)}
          onClose={closeTemplateWindow}
        />
      )}

      {lightbox && <ImageLightbox image={lightbox} onClose={() => setLightbox(null)} />}

      {settingsOpen && (
        <div className="rs-drawer-backdrop" onClick={closeSettings}>
          <aside
            className="rs-drawer provider-settings-host"
            data-settings-drawer
            role="dialog"
            aria-modal="true"
            aria-label="接口与模型设置"
            onClick={(event) => event.stopPropagation()}
          >
            <Suspense
              fallback={
                <>
                  <header className="rs-drawer-head">
                    <h2>模型与通道</h2>
                    <button type="button" className="rs-icon" aria-label="关闭接口设置" onClick={closeSettings}><X size={18} /></button>
                  </header>
                  <div className="rs-drawer-body">
                    <p className="rs-notice rs-drawer-loading">正在加载接口设置…</p>
                  </div>
                </>
              }
            >
              <LazySettingsPanel sessionBootstrap={sessionBootstrap} onChanged={loadModels} onClose={closeSettings} />
            </Suspense>
          </aside>
        </div>
      )}
    </AppShell>
  );
}

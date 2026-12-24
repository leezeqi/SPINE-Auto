import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent } from 'react';
import {
  Check, Download, Layers, LoaderCircle, PanelLeftClose, PanelLeftOpen, PencilLine, RotateCcw, Shuffle, Trash2, Undo2, X,
} from 'lucide-react';
import './reskin.css';
import './templates.css';
import { listGenerationModelCatalogFromHost, type HostGenerationModelChoice } from '../../modules/component-editor/generationModelChoices';
import { nearestImageDetail, type ImageQuality, type ImageResolution } from '../../domain/api-settings/imageDetail';
import { classifyParts, idleAnimationOf } from '../../modules/reskin/core/classify.ts';
import type { PoseVisualAudit, ReskinPartMode, ReskinRibbonMode, RgbaImage } from '../../modules/reskin/core/contracts.ts';
import type { PasteTransform } from '../../modules/reskin/core/explodedSlice.ts';
import { clampGrowth, EVEN_GROWTH, GROWTH_LIMIT, GROWTH_RANGE } from '../../modules/reskin/core/growth.ts';
import { FREE_SHEET_MAX_COUNT, freePlacement } from '../../modules/reskin/core/freePart.ts';
import { hasCompletedGeneration, latestCompletedSheetGroup, latestPose, latestSheetGroup } from '../../modules/reskin/core/revisions.ts';
import { FREE_MIN_SHORT_SIDE, pickBackgroundColor, planSheets } from '../../modules/reskin/core/sheet.ts';
import {
  DEFAULT_UI_STYLE_PRESET_ID,
  normalizeReskinStylePresetId,
  type ReskinStylePresetId,
} from '../../modules/reskin/core/stylePresets.ts';
import { buildSlotLabels, LABEL_BAND_PX } from '../../modules/reskin/core/slotLabels.ts';
import {
  atOf, ERROR_TEXT, errorTextOf, isPendingStatus, problemFor, RESUME_NOTICE, runDisplayLabel,
  skinNameFromFile, STATUS_TEXT, UPLOAD_NOTE_TEXT, weaponNoticeOf, type ReskinAt, type ReskinProblem,
} from '../../modules/reskin/messages';
import {
  buildComposerPromptPreviews, buildDesignStepPromptPreview, buildExplodedPromptPreview, buildPoseStepPromptPreview,
  buildRepaintPromptPreviews, buildRunSentPromptItems, buildSheetsStepPromptPreviews, buildStoredRequestPromptItem,
  collectPriorPoseNotes, type ReskinPromptPreviewItem,
} from '../../modules/reskin/promptPreview';
import { canReshapeWeaponInMode, estimateFirstGenerationSheets, firstGenerationRequests, firstGenerationSkippedWeapons, requestCountText, reshapedWeaponOf } from '../../modules/reskin/requestPlan';
import { subscribeRunsChanged } from '../../modules/reskin/runLocks';
import {
  acceptDesign, acceptPose, backToDesign, backToPose, chooseReskinPartVersion, discardPreparedRun,
  exportReskinBatchZip, exportReskinRunZip, headPlacesOf, hideReskinPart, isReskinModel, loadReskinRunView, normalizeReferenceImage, pasteExplodedPart,
  repeatFromDesign, rerunReskinVlmSlotAlignment, resetReskinSheetPartOverride, reskinPartPicture, reskinZipFilename, resumePendingRuns, savePoseVisualAudit, saveReskinSheetPartOverride, setReskinCheckpoint, setReskinHead,
  setReskinHiddenWeaponSlots, setReskinMeta, setReskinPartMode, setReskinPartWiden, setReskinPoseOptions,
  setReskinSharp, setReskinWeapon, setReskinWiden, turnPoseHead, undoReskinRepaint, updateReskinSlotAlignment, upgradeReskinRunOutput,
  uploadDesignSheet, uploadExplodedSheet, uploadPoseImage, uploadReskinPart, uploadReskinSheet, weaponPlacesOf,
  widenChoiceOf, type ReskinExplodedView, type ReskinRunView,
} from '../../modules/reskin/runner';
import { requestConcurrencyPool } from '../../modules/reskin/scheduler';
import { blobKey, getBlob, getRun, getRunThumbnails, listRuns, type ReskinRunRecord } from '../../modules/reskin/storage';
import { reskinTaskManager, type LocalWorkingHint } from '../../modules/reskin/taskManager';
import { decodePng } from '../../modules/reskin/templateFiles';
import { findCurrentTemplate, loadReskinTemplates, restoreTemplate, templateErrorText, templateLabel, type DeletedTemplate, type LibraryState } from '../../modules/reskin/templateLibrary';
import type { StaticTemplate } from '../../modules/template-index/staticTemplateContracts';
import type { FixedImagePlace, SlotLocalTransform } from '../../modules/template-index/staticTemplateRepository';
import { workflowBlobHash } from '../../modules/workflow-generation';
import {
  listVlmModelChoices, readPreferredVlmModelId, readVlmAutoReviewEnabled, requestVlmPoseResultAudit,
} from '../../modules/reskin/vlmClient';
import { AppShell, type ShellStatus } from '../shell/AppShell';
import { BatchComposer } from './BatchComposer';
import { DesignStepView } from './DesignStepView';
import { ExplodedPanel } from './ExplodedPanel';
import { ExplodedPasteDialog } from './ExplodedPasteDialog';
import { GeneratedStepView } from './GeneratedStepView';
import {
  activeModelDisplay, describeGeneration, formatClock, GeneratingStage, OutcomeBanner,
  type ActiveGeneration, type GenerationKind, type VlmReviewLiveProgress,
} from './GeneratingFeedback';
import { ImageLightbox, type LightboxImage } from './ImageLightbox';
import { ClarityCard, PoseEnhanceCard } from './PoseEnhanceCard';
import { PosePairPreview, PoseStepView } from './PoseStepView';
import { PreviewCompareStage } from './PreviewCompareStage';
import { blobObjectId, PromptPreviewBox } from './PromptPreviewBox';
import { vlmErrorText } from './promptPreviewHelpers';
import { RepaintPanel } from './RepaintPanel';
import { ReskinQaCard } from './ReskinQaCard';
import { RunSteps, type RevisitStep, type StepTarget } from './RunSteps';
import { SheetsStepView } from './SheetsStepView';
import { SheetTrioComparison, type HoveredSheetSlot } from './SheetTrioComparison';
import { SingleComposerPanel } from './SingleComposerPanel';
import { StylePresetBox } from './StylePresetBox';
import { TaskSidebarList } from './TaskSidebarList';
import { TemplateDialog } from './TemplateDialog';
import { TemplateEditor } from './TemplateEditor';
import {
  downloadBlobFile, earlyVersionLabel, EMPTY_EARLY_NOTES, firstImage,
  LAST_AUTO_KEY, LAST_CUSTOM_STYLE_KEY, LAST_DETAIL_KEY, LAST_MODEL_KEY, LAST_STYLE_PRESET_KEY, LAST_TEMPLATE_KEY,
  modelKeyOf, OWN_NAMES, type OwnKind, readLastAuto, readLastCustomStylePrompt, readLastDetail, readLastModel,
  readLastStylePreset, readLastTemplate, REVISIT_NAMES, runNameOf, type SessionBootstrap,
  type ViewUrls, type ComposerMode, WIDEN_TEXT,
} from './reskinPrefs';

const LazySettingsPanel = lazy(() => import('../api-settings/ApiSettingsPage').then((module) => ({ default: module.ApiSettingsPanel })));

export function ReskinPage({ sessionBootstrap }: { sessionBootstrap: SessionBootstrap }) {
  const fake = useMemo(() => new URLSearchParams(window.location.search).has('reskinFake'), []);
  const tm = useSyncExternalStore(reskinTaskManager.subscribe, reskinTaskManager.getSnapshot);
  const pool = useSyncExternalStore(
    useCallback((listener: () => void) => requestConcurrencyPool.subscribe(listener), []),
    useCallback(() => requestConcurrencyPool.getSnapshot(), []),
  );

  const [templates, setTemplates] = useState<StaticTemplate[]>([]);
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
  const [withDesign, setWithDesign] = useState(true);
  const [partMode, setPartMode] = useState<ReskinPartMode>('free');
  const [stylePresetId, setStylePresetId] = useState<ReskinStylePresetId>(readLastStylePreset);
  const [customStylePrompt, setCustomStylePrompt] = useState<string>(readLastCustomStylePrompt);
  const [autoAdvance, setAutoAdvance] = useState(readLastAuto);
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
  const [view, setView] = useState<ReskinRunView | null>(null);
  const [rawUrls, setRawUrls] = useState<ViewUrls | null>(null);
  const urls = rawUrls && rawUrls.runId === selectedRunId ? rawUrls : null;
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
  const [composerCollapsed, setComposerCollapsed] = useState(false);
  const [lightbox, setLightbox] = useState<LightboxImage | null>(null);
  const [pasteDialogEntry, setPasteDialogEntry] = useState<ReskinExplodedView | null>(null);
  const [renamingRunId, setRenamingRunId] = useState('');
  const [renameDraft, setRenameDraft] = useState('');
  const [composerInitialBg, setComposerInitialBg] = useState<string | null>(null);
  const [composerOverrides, setComposerOverrides] = useState<Record<string, string>>({});
  const [stepComputedBg, setStepComputedBg] = useState<{ key: string; bg: string; hasSeparateOriginal?: boolean } | null>(null);
  const [liveGenRecord, setLiveGenRecord] = useState<ReskinRunRecord | null>(null);
  const [runRefBlobs, setRunRefBlobs] = useState<{ runId: string; reference: Blob | null; weapon: Blob | null }>({
    runId: '',
    reference: null,
    weapon: null,
  });
  const [composerVlmProgress, setComposerVlmProgress] = useState<VlmReviewLiveProgress | null>(null);
  const [stepVlmState, setStepVlmState] = useState<{ runId: string; progress: VlmReviewLiveProgress } | null>(null);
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
  const makeStepVlmHandler = useCallback((targetRunId: string) => (prog: VlmReviewLiveProgress | null) => {
    setStepVlmState((prev) => {
      if (prog) return { runId: targetRunId, progress: prog };
      return prev?.runId === targetRunId ? null : prev;
    });
  }, []);

  const composerMediaSig = `${blobObjectId(reference)}:${blobObjectId(weaponPicture)}:${blobObjectId(own.design)}:${blobObjectId(own.pose)}`;
  const composerOverrideScope = `${templateId}:${partMode}:${stylePresetId}:${stylePresetId === 'custom' ? customStylePrompt : ''}:${composerMediaSig}`;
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
  const ownInputs = { design: useRef<HTMLInputElement>(null), pose: useRef<HTMLInputElement>(null) };
  const ownBoxes = { design: useRef<HTMLDivElement>(null), pose: useRef<HTMLDivElement>(null) };
  const earlyRefInputs = { design: useRef<HTMLInputElement>(null), pose: useRef<HTMLInputElement>(null) };
  const earlyReplaceInputs = { design: useRef<HTMLInputElement>(null), pose: useRef<HTMLInputElement>(null) };
  const sheetReplaceInputs = useRef<Record<number, HTMLInputElement | null>>({});
  const content = useRef<HTMLElement>(null);
  const runArea = useRef<HTMLDivElement>(null);

  // Sync viewed run id with task manager so background alerts fire only for runs not currently on screen.
  useEffect(() => {
    reskinTaskManager.setViewedRunId(selectedRunId);
  }, [selectedRunId]);

  const currentTask = selectedRunId ? (tm.tasks[selectedRunId] ?? null) : null;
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

  // Browser tab title summarizes either the single running task or multi-task parallel counts without re-rendering ReskinPage every second.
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

  const template = templates.find((entry) => entry.templateId === templateId) ?? null;
  const model = models.find((entry) => entry.id === modelId) ?? null;
  const canReshape = template ? canReshapeWeaponInMode(template, partMode) : false;
  const hasWeaponRef = Boolean(canReshape && weaponPicture);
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

  // Refresh run list whenever TaskManager bumps runsRevision or a sibling tab broadcasts a change.
  useEffect(() => {
    refreshRuns();
  }, [tm.runsRevision, refreshRuns]);

  useEffect(() => subscribeRunsChanged((event) => {
    reskinTaskManager.notifyExternalChange(event.runId);
  }), []);

  // Load small 96x96 sidebar thumbnails incrementally without revoking unchanged entries.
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
        setModelId((current) => (usable.some((entry) => entry.id === current) ? current : (usable.find((entry) => modelKeyOf(entry) === last) ?? usable[0])?.id ?? ''));
      })
      .catch(() => setModels([]))
      .finally(() => setModelsLoaded(true));
  }, [sessionBootstrap]);

  const pickModel = (id: string) => {
    setModelId(id);
    const picked = models.find((entry) => entry.id === id);
    try { if (picked) window.localStorage.setItem(LAST_MODEL_KEY, modelKeyOf(picked)); } catch { /* not remembered */ }
  };

  const pickDetail = (change: { resolution?: ImageResolution; quality?: ImageQuality }) => {
    const next = { ...wantedDetail, ...change };
    setWantedDetail(next);
    try { window.localStorage.setItem(LAST_DETAIL_KEY, JSON.stringify(next)); } catch { /* not remembered */ }
  };

  const toggleAutoAdvance = (checked: boolean) => {
    setAutoAdvance(checked);
    try { window.localStorage.setItem(LAST_AUTO_KEY, checked ? '1' : '0'); } catch { /* ignore */ }
  };

  const refreshTemplates = useCallback(async () => {
    const { templates: ready, deleted, library: found } = await loadReskinTemplates();
    setLibrary(found);
    if (found === 'unreachable') setTemplates((now) => [...now.filter((entry) => entry.custom), ...ready]);
    else { setTemplates(ready); setDeletedTemplates(deleted); }
    const last = readLastTemplate();
    if (ready.some((entry) => entry.templateId === last)) setTemplateId((current) => current || last);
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
      return resumePendingRuns();
    }).catch(() => []).finally(() => {
      refreshRuns();
      reskinTaskManager.notifyExternalChange();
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
      design: url(view.designSheet), pose: url(view.poseImage), poseTemplate: url(view.poseTemplate),
      designs: Object.fromEntries(view.designs.map((entry) => [entry.index, url(entry.image)])), poses: Object.fromEntries(view.poses.map((entry) => [entry.index, url(entry.image)])),
    });
    return () => { for (const value of made) URL.revokeObjectURL(value); };
  }, [view?.record.runId, view?.sheets, view?.parts, view?.designSheet, view?.poseImage, view?.poseTemplate, view?.designs, view?.poses]); // eslint-disable-line react-hooks/exhaustive-deps

  const [weaponPlaces, setWeaponPlaces] = useState<{ key: string; at: (size: number, turn: number) => FixedImagePlace[] } | null>(null);
  const [weaponMove, setWeaponMove] = useState<{ runId: string; size?: number; turn?: number }>({ runId: '' });
  const [headPlaces, setHeadPlaces] = useState<{ key: string; at: (size: number, rise: number, shift: number, turn: number) => SlotLocalTransform[] | null } | null>(null);
  const [headMove, setHeadMove] = useState<{ runId: string; size?: number; rise?: number; shift?: number; turn?: number }>({ runId: '' });

  const viewMatchesSelection = Boolean(view && view.record.runId === selectedRunId);
  const activeView = viewMatchesSelection ? view : null;
  const viewAt = activeView ? atOf(activeView.record) : null;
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
    setWeaponPicture(file); setPageProblem(null);
  }, [submitting]);

  const chooseOwn = useCallback((kind: OwnKind, file: Blob | null) => {
    if (!file || submitting) return;
    setOwn((now) => ({ ...now, [kind]: file })); setPageProblem(null);
  }, [submitting]);

  useEffect(() => {
    if (composerMode !== 'single') return;
    if (composerCollapsed && Boolean(selectedRunId)) return;
    if (settingsOpen || Boolean(lightbox) || Boolean(pasteDialogEntry) || Boolean(templateWindow)) return;
    const onPaste = (event: ClipboardEvent) => {
      const file = firstImage(event.clipboardData?.files);
      if (!file) return;
      event.preventDefault();
      const ownKind = (['design', 'pose'] as const).find((kind) => ownBoxes[kind].current?.contains(document.activeElement));
      if (canReshape && weaponBox.current?.contains(document.activeElement)) chooseWeaponPicture(file);
      else if (ownKind) chooseOwn(ownKind, file);
      else choosePicture(file);
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [composerMode, composerCollapsed, selectedRunId, settingsOpen, lightbox, pasteDialogEntry, templateWindow, choosePicture, chooseWeaponPicture, chooseOwn, canReshape]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!settingsOpen) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { setSettingsOpen(false); loadModels(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [settingsOpen, loadModels]);

  function pickTemplate(id: string) {
    setTemplateId(id);
    try { window.localStorage.setItem(LAST_TEMPLATE_KEY, id); } catch { /* not remembered */ }
  }

  function openUpload() {
    setPageProblem(null);
    if (library === 'none') setPageProblem({ text: '工作台还是旧版本。先双击「停止工作台.cmd」，再双击「启动工作台.cmd」，就能上传模板了。' });
    else setTemplateWindow({ edit: null });
  }
  function closeTemplateWindow() { setTemplateWindow(null); void refreshTemplates().catch(() => undefined); }

  async function templateSaved(saved: StaticTemplate, isNew: boolean) {
    setTemplateWindow(null); setPageProblem(null); pickTemplate(saved.templateId);
    setPageNotice(isNew ? `「${templateLabel(saved).name}」已经保存，下次换皮就用它。` : `「${templateLabel(saved).name}」的修改已经保存。`);
    setTemplates((now) => [saved, ...now.filter((entry) => entry.templateId !== saved.templateId)]);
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
    if (weaponInput.current) weaponInput.current.value = '';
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

  /** Clears the right-hand workspace for starting another run — never interrupts background tasks! */
  function newRun() {
    openSeq.current += 1;
    setOpeningRunId('');
    setSelectedRunId('');
    clearRunView();
    setComposerMode('single');
    setComposerCollapsed(false);
    setPageNotice('');
    setPageProblem(null);
    setPrompt('');
    setComposerOverrides({});
    setSkinName('');
    setSkinNameManual(false);
    removePicture();
    removeWeaponPicture();
    removeOwn('design');
    removeOwn('pose');
    clearEarlyRef('design');
    clearEarlyRef('pose');
    setWithDesign(true);
    setPartMode('free');
    content.current?.scrollTo({ top: 0 });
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
      reskinTaskManager.setNotice(runId, `上次生成被中断，还有 ${left} 张部件版没发出。点「开始生成」只发剩下的。`);
    } else if (code === 'RESKIN_REPAINT_INTERRUPTED') {
      reskinTaskManager.setNotice(runId, ERROR_TEXT[code]);
    } else if (code && next.record.checkpoint === 'sheets') {
      reskinTaskManager.setNotice(runId, `${errorTextOf(code) ?? `请求没有成功（${code}）。`}已经画好的图都还在，点「开始生成」只发剩下的。`);
    }
    return true;
  }, []);

  /** Switches the right-hand workspace freely to any run (waiting, done, failed, or actively generating). */
  const showRunById = useCallback(async (runId: string) => {
    if (!runId || deletingRef.current.has(runId)) return;
    const prevRunId = viewId.current;
    if (prevRunId !== runId) {
      if (prevRunId) {
        clearEarlyRef('design');
        clearEarlyRef('pose');
      }
      setEarlyRefDragging(null);
      setPasteDialogEntry(null);
      setLightbox(null);
      setHoveredSheetSlot(null);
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
        setPageNotice('这条换皮已经删除了。');
        scrollToRun(true);
        return;
      }
      const liveTask = reskinTaskManager.getTask(runId);
      if (!atOf(fresh)) {
        // Still load existing sheets/design/pose when running so overlays and input sheets can display cleanly.
        if (liveTask && liveTask.kind !== 'edit') {
          try { await openRun(runId, seq); } catch { clearRunView(); }
          scrollToRun(true);
          return;
        }
        clearRunView();
        const noticeText = fresh.errorCode === 'RESKIN_RECEIVE_PAUSED'
          ? ERROR_TEXT.RESKIN_RECEIVE_PAUSED
          : fresh.errorCode && fresh.status === 'failed'
            ? `这次换皮没有完成：${problemFor(new Error(fresh.errorCode)).text}`
            : `这次换皮${STATUS_TEXT[fresh.status] ?? ''}。`;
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
      reskinTaskManager.setNotice(runId, reason instanceof Error && reason.message === 'RESKIN_TEMPLATE_CHANGED' ? '这条结果的模板或图片已经找不到了。' : problemFor(reason).text);
      scrollToRun(true);
    } finally {
      setOpeningRunId((current) => (current === runId ? '' : current));
    }
  }, [openRun, scrollToRun]);

  // Support deep linking via /?run=<runId> for optional multi-window comparison.
  const deepLinkedRef = useRef(false);
  useEffect(() => {
    if (deepLinkedRef.current) return;
    deepLinkedRef.current = true;
    const requested = new URLSearchParams(window.location.search).get('run');
    if (requested) void showRunById(requested);
  }, [showRunById]);

  // Automatically refresh the open run's view whenever its background task finishes a step or updates IndexedDB.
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
      if (atOf(fresh)) {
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

  // Compute exact chroma-key solid background hex for the Single Composer preview whenever uploaded pictures change.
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

  // Keep a fresh copy of the selected run's record while a generation request is in flight so `finalPrompt` shows live.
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

  const composerPromptPreview = useMemo(() => buildComposerPromptPreviews({
    template,
    userPrompt: prompt,
    partMode,
    withDesign,
    autoAdvance,
    hasWeaponReference: hasWeaponRef,
    hasOwnDesign: Boolean(own.design),
    hasOwnPose: Boolean(own.pose),
    hasSeparateCharacterAndDesign: Boolean(reference && own.design && reference !== own.design),
    poseIsOnlyReference: Boolean(!reference && !own.design && own.pose),
    initialBackgroundColor: composerInitialBg,
    stylePresetId,
    stylePrompt: stylePresetId === 'custom' ? customStylePrompt : undefined,
  }), [template, prompt, partMode, withDesign, autoAdvance, hasWeaponRef, own.design, own.pose, reference, composerInitialBg, stylePresetId, customStylePrompt]);

  const openSettingsDrawer = useCallback(() => setSettingsOpen(true), []);

  const composerReviewImages = useMemo(() => ({
    byRole: {
      'reskin-target-character': effectiveReference ?? null,
      'reskin-target-weapon': canReshape ? weaponPicture : null,
      'reskin-design-sheet': own.design,
      'reskin-pose-image': own.pose,
      'reskin-style-anchor': effectiveReference ?? null,
    },
    onOpenSettings: openSettingsDrawer,
  }), [effectiveReference, canReshape, weaponPicture, own.design, own.pose, openSettingsDrawer]);

  /** Submits a single run from the left composer into the parallel TaskManager. */
  async function submitSingle(overrides?: { withDesign?: boolean; autoAdvance?: boolean; focusNew?: boolean; custom?: { template: StaticTemplate; reference: Blob; weaponPicture: Blob | null; prompt: string; designSheet: Blob | null; poseImage: Blob | null; partMode: ReskinPartMode; stylePresetId?: ReskinStylePresetId; stylePrompt?: string; skinName?: string } }) {
    if (submitting || (!overrides?.custom && composerVlmProgress)) return;
    const src = overrides?.custom ?? (template && effectiveReference ? {
      template,
      reference: effectiveReference,
      weaponPicture: canReshape ? weaponPicture : null,
      prompt,
      designSheet: own.design,
      poseImage: own.pose,
      partMode,
      stylePresetId,
      stylePrompt: stylePresetId === 'custom' ? customStylePrompt : undefined,
      skinName: skinName.trim(),
    } : null);
    if (!src) return;
    if (!fake && !model) { setSettingsOpen(true); return; }

    setSubmitting(true);
    setPageProblem(null);
    setPageNotice('');
    try {
      const effectiveWithDesign = overrides?.withDesign ?? withDesign;
      const effectiveAuto = overrides?.autoAdvance ?? autoAdvance;
      const hadOpenRun = Boolean(selectedRunId);
      const record = await reskinTaskManager.submitNewRun({
        template: src.template,
        reference: src.reference,
        weaponPicture: src.weaponPicture,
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
        ...(!overrides?.custom && Object.keys(composerOverrides).length > 0 ? { customPrompts: composerOverrides } : {}),
      });
      if (!overrides?.custom) {
        if (Object.keys(composerOverrides).length > 0) setComposerOverrides({});
        setSkinNameManual(false);
      }
      // If user is on the Hero screen (or explicitly requested focus, e.g. retry), open the new run immediately;
      // if user is actively reviewing another run on the right, keep them uninterrupted and offer a quick jump pill!
      if (overrides?.focusNew || !hadOpenRun) {
        await showRunById(record.runId);
      } else {
        const label = runDisplayLabel(templateLabel(src.template).name, src.skinName);
        setPageNotice(`已加入并行队列：「${label}」，可在左侧随时切换查看。`);
      }
    } catch (reason) {
      if ((reason instanceof Error ? reason.message : '') !== 'RESKIN_RUN_DELETED') {
        setPageProblem(problemFor(reason));
      }
    } finally {
      setSubmitting(false);
    }
  }

  /** Submits a batch of runs (same template multi-skin or mixed templates) into parallel execution. */
  async function submitBatchRuns(items: Array<{ template: StaticTemplate; reference: Blob; weaponPicture: Blob | null; skinName: string; prompt: string; customPrompts?: Readonly<Record<string, string>> }>): Promise<boolean> {
    if (submitting || !items.length) return false;
    if (!fake && !model) { setSettingsOpen(true); return false; }
    setSubmitting(true);
    setPageProblem(null);
    setPageNotice('');
    try {
      const result = await reskinTaskManager.submitBatch(items.map((item) => ({
        template: item.template,
        reference: item.reference,
        weaponPicture: item.weaponPicture,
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
      })));
      if (result.started.length) {
        const first = result.started[0];
        if (!selectedRunId) await showRunById(first.runId);
        const failSuffix = result.failed.length ? `（有 ${result.failed.length} 条图片未通过校验）` : '';
        setPageNotice(`已批量加入 ${result.started.length} 个并行任务（最大 ${pool.maxConcurrency} 路并发）${autoAdvance ? '，将自动直出到贴回预览' : ''}${failSuffix}。`);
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

  /** Local edit scoped strictly to the currently open runId (never blocks other runs or the composer). */
  function edit(action: () => Promise<unknown>, shown = false, says: LocalWorkingHint | null = null): boolean {
    if (!activeView || panelBusy) return false;
    const runId = activeView.record.runId;
    const label = runDisplayLabel(templateLabel(activeView.template).name, activeView.record.skinName);
    const where = viewAt ?? 'done';
    void reskinTaskManager.runLocalEdit({
      runId,
      where,
      displayLabel: label,
      fake: activeView.record.fake,
      working: says,
      action,
    }).then((result) => {
      if (!result.ok || deletingRef.current.has(runId) || viewId.current !== runId) return;
      if (shown) {
        setView((now) => (now && now.record.runId === runId ? { ...now, record: result.value as ReskinRunRecord } : now));
      } else {
        const seq = ++openSeq.current;
        void openRun(runId, seq);
      }
    });
    return true;
  }

  async function drawEarly(step: 'design' | 'pose') {
    if (!activeView || panelBusy || stepVlmProgress) return;
    if (needsSetup && !activeView.record.fake) { setSettingsOpen(true); return; }
    const runId = activeView.record.runId;
    const label = runDisplayLabel(templateLabel(activeView.template).name, activeView.record.skinName);
    const hadPicture = step === 'design' ? Boolean(urls?.design) : Boolean(urls?.pose);
    const basePoseIndex = step === 'pose' && hadPicture && poseRedrawMode === 'edit' && earlyIndex !== undefined
      ? earlyIndex
      : null;
    const result = await reskinTaskManager.runEarlyStep({
      runId,
      step,
      note: earlyNotes[step],
      choice,
      fake: activeView.record.fake,
      displayLabel: label,
      hadPicture,
      extraRef: earlyRefs[step],
      basePoseIndex,
    });
    if (result.ok) {
      preferLatestEarly.current = `${runId}:${step}`;
      setEarlyPick(null);
      setRunEarlyNote(runId, step, '');
      if (step === 'pose') {
        setPoseRedrawModeByRun((prev) => (prev[runId] === 'edit' ? prev : { ...prev, [runId]: 'edit' }));
      }
      clearEarlyRef(step);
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
    return reskinTaskManager.runRepaint({
      runId,
      where: viewAt ?? 'generated',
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

  async function generateExploded(note: string, extraRef: Blob | null = null, customPrompt?: string | null): Promise<boolean> {
    if (!activeView || panelBusy) return false;
    if (needsSetup && !activeView.record.fake) { setSettingsOpen(true); return false; }
    const runId = activeView.record.runId;
    const label = runDisplayLabel(templateLabel(activeView.template).name, activeView.record.skinName);
    const beforeCount = activeView.record.requests.filter((entry) => entry.kind === 'exploded' && entry.status === 'received').length;
    return reskinTaskManager.runExploded({
      runId,
      where: viewAt ?? 'done',
      note,
      extraRef,
      choice,
      fake: activeView.record.fake,
      displayLabel: label,
      beforeCount,
      customPrompt,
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
    setComposerCollapsed(false);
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
        const tpl = activeView?.template
          ?? await findCurrentTemplate(rec.templateId).catch(() => null)
          ?? templates.find((entry) => entry.templateId === rec.templateId)
          ?? null;
        if (picture && tpl) {
          const weaponPictureOfRun = rec.hasWeaponReference ? (await getBlob(blobKey.weaponReference(rec.runId)).catch(() => undefined)) ?? null : null;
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
              prompt: rec.userPrompt,
              designSheet: await ownOfRun(rec.design),
              poseImage: await ownOfRun(rec.pose),
              partMode: rec.partMode ?? 'template',
              stylePresetId: rec.stylePresetId ?? 'none',
              stylePrompt: rec.stylePrompt,
              skinName: rec.skinName,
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
        reskinTaskManager.setNotice(repeated.runId, '三视图沿用上次的，不用重新生成。满意就点「满意，下一步」。');
      } catch (reason) {
        setPageProblem({ text: problemFor(reason).text });
      } finally {
        setSubmitting(false);
        refreshRuns();
      }
      return;
    }
    const picture = await getBlob(blobKey.reference(rec.runId));
    if (!picture) { setPageProblem({ text: '这条结果的角色图已经找不到了，请重新放一张图。' }); return; }
    const weaponPictureOfRun = rec.hasWeaponReference ? (await getBlob(blobKey.weaponReference(rec.runId))) ?? null : null;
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
        prompt: rec.userPrompt,
        designSheet: await ownOfRun(rec.design),
        poseImage: await ownOfRun(rec.pose),
        partMode: rec.partMode ?? 'template',
        stylePresetId: rec.stylePresetId ?? 'none',
        stylePrompt: rec.stylePrompt,
        skinName: rec.skinName,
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
      reskinTaskManager.setNotice(rec.runId, '已下载压缩包：解压后双击「双击打开Spine工程.cmd」（若包里已有 .spine 文件，也可直接双击打开）。');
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
      setPageNotice(`已打包下载 ${exportedCount} 套换皮文件${skippedCount ? `（跳过 ${skippedCount} 条未完成的记录）` : ''}。`);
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
    const label = step === 'design' ? '三视图' : '同姿势图';
    return edit(async () => {
      const updated = await (step === 'design' ? uploadDesignSheet : uploadPoseImage)(runId, file);
      preferLatestEarly.current = `${runId}:${step}`;
      setEarlyPick(null);
      reskinTaskManager.setOutcome(runId, {
        tone: 'done', kind: step, title: `已直接替换${label}`,
        detail: '本地替换不发请求，可随时切回之前的版本，满意后点「满意，下一步」',
      });
      return updated;
    });
  }

  function replaceExploded(file: File): boolean {
    if (!activeView) return false;
    const runId = activeView.record.runId;
    return edit(async () => {
      const updated = await uploadExplodedSheet(runId, file);
      reskinTaskManager.setOutcome(runId, { tone: 'done', kind: 'exploded', title: '已直接替换自由拆件图', detail: '本地替换不发请求，已自动处理透明底，可随时切回之前的版本或下载' });
      return updated;
    });
  }

  function replaceSheet(sheetIndex: number, file: File): boolean {
    if (!activeView) return false;
    const runId = activeView.record.runId;
    return edit(async () => {
      const updated = await uploadReskinSheet(runId, sheetIndex, file);
      reskinTaskManager.setOutcome(runId, { tone: 'done', kind: 'repaint', title: `已直接替换部件版 ${sheetIndex + 1}`, detail: '本地切分并贴回完成（不发请求），不满意可在右侧点「撤销」' });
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
    if (!activeView || panelBusy) throw new Error('当前这条换皮有其他操作正在进行，请稍候再试。');
    const targetRunId = activeView.record.runId;
    const label = runDisplayLabel(templateLabel(activeView.template).name, activeView.record.skinName);
    reskinTaskManager.clearDraftPrompts(targetRunId);
    const result = await reskinTaskManager.runLocalEdit({
      runId: targetRunId,
      where: 'sheets',
      displayLabel: label,
      fake: activeView.record.fake,
      working: { where: 'widen', text: '正在更新单部件裁剪并刷新纯轮廓图…' },
      action: () => action(targetRunId),
    });
    if (!result.ok) {
      throw new Error(result.error?.text ?? '更新单部件裁剪失败');
    }
    if (!deletingRef.current.has(targetRunId) && viewId.current === targetRunId) {
      const seq = ++openSeq.current;
      await openRun(targetRunId, seq);
    }
  }

  async function pasteExplodedToSlot(input: { regionName: string; piece: RgbaImage; transform: PasteTransform; clipToTemplate: boolean }): Promise<{ ok: true } | { ok: false; error: string }> {
    if (!activeView || panelBusy) return { ok: false, error: '当前这条换皮有其他操作正在进行，请稍候再试。' };
    const runId = activeView.record.runId;
    const label = runDisplayLabel(templateLabel(activeView.template).name, activeView.record.skinName);
    const result = await reskinTaskManager.runLocalEdit({
      runId,
      where: viewAt ?? 'done',
      displayLabel: label,
      fake: activeView.record.fake,
      action: () => pasteExplodedPart(runId, input),
    });
    if (!result.ok) return { ok: false, error: result.error?.text ?? '粘贴没有完成。' };
    if (viewId.current === runId) {
      const seq = ++openSeq.current;
      await openRun(runId, seq);
    }
    return { ok: true };
  }

  function hidePart(regionName: string): boolean {
    if (!activeView) return false;
    return edit(() => hideReskinPart(activeView.record.runId, regionName));
  }

  function expandPart(regionName: string, change: { limit?: number; fill?: boolean }): boolean {
    if (!activeView) return false;
    return edit(() => setReskinPartWiden(activeView.record.runId, regionName, change), false, { where: 'part-widen', text: '正在调整这个部件的扩展范围…' });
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
      if (wasPending) setPageNotice(`已删除「${runDisplayLabel(runNameOf(rec), rec.skinName)}」，已停止这次生成。`);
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
  const fakeSuffix = runFake ? '（离线模拟，不会真正发送）' : '';
  const warning = record && (record.warnings.includes('many-suspect') || record.warnings.includes('aspect-mismatch') || record.warnings.includes('weapon-cropped'));
  const status: ShellStatus = fake ? { tone: 'pending', text: '离线模拟，不会发送请求' }
    : !modelsLoaded ? { tone: 'pending', text: '正在检查接口' }
      : model ? { tone: 'ok', text: `已连接 ${model.modelName}` } : { tone: 'warn', text: '还没配置接口' };
  const runName = activeView ? templateLabel(activeView.template).name : '';
  const runFullTitle = activeView ? runDisplayLabel(runName, activeView.record.skinName) : '';

  const viewSizes = useMemo(() => (activeView?.parts ?? []).map((part) => ({ regionName: part.regionName, width: part.width, height: part.height, weapon: part.lane === 'weapon' })), [activeView]);
  const viewFreeSizes = useMemo(() => {
    if (!activeView) return [];
    const freeSet = new Set(activeView.parts.filter((part) => part.freeCandidate).map((part) => part.regionName));
    const originals = new Map(activeView.template.runtimeSets[0].parts.map((part) => [part.regionName, part.region]));
    const savedFree = new Map<string, { width: number; height: number }>();
    const completedWave = latestCompletedSheetGroup(activeView.record.requests) ?? latestSheetGroup(activeView.record.requests);
    for (const req of activeView.record.requests) {
      if (req.kind === 'sheet' && req.group === completedWave && req.freeParts) {
        for (const [name, placement] of Object.entries(req.freeParts)) savedFree.set(name, placement);
      }
    }
    return activeView.parts.map((part) => {
      if (!freeSet.has(part.regionName)) return { regionName: part.regionName, width: part.width, height: part.height, weapon: part.lane === 'weapon' };
      const orig = originals.get(part.regionName);
      const box = savedFree.get(part.regionName) ?? (orig ? freePlacement({ width: orig.originalWidth, height: orig.originalHeight }) : { width: part.width, height: part.height });
      return { regionName: part.regionName, width: box.width, height: box.height, weapon: part.lane === 'weapon' };
    });
  }, [activeView]);
  const viewWeapon = useMemo(() => (activeView ? reshapedWeaponOf(activeView.template) : null), [activeView]);
  const viewHasWeaponRef = Boolean(activeView?.record.hasWeaponReference);
  const viewHasTemplateWeapons = useMemo(() => (activeView ? classifyParts(activeView.template).some((part) => part.lane === 'weapon') : false), [activeView]);
  const costFor = useCallback((regions: string[], mode: ReskinPartMode, hasPartRef = false) => {
    const reshapeWeapon = viewWeapon && (viewHasWeaponRef || hasPartRef) ? viewWeapon : null;
    const chosen = new Set(regions.filter((region) => region !== reshapeWeapon));
    const list = mode === 'free' ? viewFreeSizes : viewSizes;
    const labels = activeView?.slotLabels
      ? new Map(Object.entries(activeView.slotLabels))
      : activeView ? buildSlotLabels(activeView.template, activeView.parts) : undefined;
    const options = mode === 'free' && labels ? { labels, labelBand: LABEL_BAND_PX, minShortSide: FREE_MIN_SHORT_SIDE } : undefined;
    return planSheets(list.filter((size) => chosen.has(size.regionName)), '#000000', mode === 'free' ? FREE_SHEET_MAX_COUNT : undefined, options).length + (reshapeWeapon && regions.includes(reshapeWeapon) ? 1 : 0);
  }, [activeView, viewSizes, viewFreeSizes, viewWeapon, viewHasWeaponRef]);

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

  const previewExplodedPromptFor = useCallback((note: string, hasExtraRef: boolean) => {
    if (!activeView) {
      throw new Error('RESKIN_RUN_NOT_READY');
    }
    return buildExplodedPromptPreview({
      record: activeView.record,
      note,
      hasExtraReference: hasExtraRef,
    });
  }, [activeView]);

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
      if (viewAt !== 'generated' || hasCompletedOnce) set.add('preview');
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
    void edit(() => setReskinCheckpoint(activeView.record.runId, target));
  }
  const widenChoice = activeView ? widenChoiceOf(activeView.record) : null;
  const widenOn = Boolean(widen?.enabled && (widenChoice === 'pose' || widen.mode === 'even'));
  const growthPercent = Math.round((widen && (widenChoice === 'pose' || widen.mode === 'even') ? widen.limit ?? (widenChoice === 'pose' ? GROWTH_LIMIT : EVEN_GROWTH) : widenChoice === 'pose' ? GROWTH_LIMIT : EVEN_GROWTH) * 100);
  const growthKey = activeView ? `${activeView.record.runId}:${viewAt}:${growthPercent}` : '';
  const growthText = growthDraft?.key === growthKey ? growthDraft.text : String(growthPercent);
  const typedGrowth = (): number | null => { const value = Number(growthText.trim().replace(/[%％]$/u, '')); return growthText.trim() && Number.isFinite(value) ? clampGrowth(value / 100) : null; };
  const widenText = !activeView || !widenChoice ? ''
    : widenChoice === 'pose' ? widen!.enabled ? `照同姿势图加宽了 ${Object.keys(widen!.parts).length} 个部件（每个最多 ${growthPercent}%），上面的部件版里已经是加宽后的形状。${canChangeWiden ? '不想要就取消勾选。' : ''}` : '已关掉，衣服沿用模板的轮廓。'
      : widenOn ? `${Object.keys(widen!.parts).length} 个衣服部件四周各加宽了 ${growthPercent}%，上面的部件版里已经是加宽后的形状，模型会照它来画。`
        : [
          widen?.mode === 'even' && widen.reason === 'none-needed' ? '这个模板没有能加宽的衣服部件。' : widen?.mode === 'even' && widen.reason === 'failed' ? '这次没能加宽，衣服沿用模板的轮廓。' : '',
          activeView.record.pose == null ? '没有同姿势图，' : widen && widen.mode !== 'even' && widen.reason !== 'ok' ? WIDEN_TEXT[widen.reason] : '同姿势图没法用来加宽。',
          widen?.reason === 'pose-mismatch' && canReturnToPose ? '可以返回同姿势图再画一次，或者' : '',
          `勾选「衣服加宽」把衣服四周按比例均匀加宽（${GROWTH_RANGE[0] * 100}–${GROWTH_RANGE[1] * 100}%）。`,
        ].join('');
  const changeWiden = (change: { enabled?: boolean }) => {
    if (!activeView) return;
    const limit = typedGrowth() ?? growthPercent / 100;
    if (edit(() => setReskinWiden(activeView.record.runId, { ...change, limit }), false, { where: 'widen', text: '正在重新计算衣服加宽，排部件版，要几秒…' })) setGrowthDraft(null);
  };

  const reshapedPart = activeView?.parts.find((part) => part.reshapable);
  const weaponFit = activeView && reshapedPart && reshapedPart.shapedVersions.includes(reshapedPart.current) ? { size: activeView.record.weaponLength ?? 100, turn: activeView.record.weaponTurn ?? 0 } : null;
  const weaponKey = weaponFit && viewAt === 'preview'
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
  const headKey = headFit && viewAt === 'preview'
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
    label: currentProgress.stage === 'queued' ? '（排队中）'
      : currentProgress.stage === 'repainting' ? ` · 重画中${currentProgress.detail ? `（第 ${currentProgress.detail.sheet}/${currentProgress.detail.of} 次）` : ''}`
        : currentProgress.stage === 'generating' ? (currentProgress.detail ? `（第 ${currentProgress.detail.sheet}/${currentProgress.detail.of} 次）` : '（准备发送）')
          : currentProgress.stage === 'processing' ? '（贴回中）' : currentProgress.stage === 'preparing' ? '（准备中）' : '',
    startedAt: currentActiveGen?.startedAt,
  } : null;
  const canCancel = isCurrentGenBusy && (currentProgress?.stage === 'queued' || currentProgress?.stage === 'generating' || currentProgress?.stage === 'repainting');
  const designGenerating = currentActiveGen?.kind === 'design';
  const poseGenerating = currentActiveGen?.kind === 'pose';
  const isRepainting = currentActiveGen?.kind === 'repaint';
  const isExplodedGenerating = currentActiveGen?.kind === 'exploded';
  const activeModelInfo = currentActiveGen ? activeModelDisplay(currentActiveGen) : null;
  const activeModelSuffix = activeModelInfo ? ` · 模型 ${activeModelInfo.text}` : '';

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
        title="点击修改皮肤名（导出文件名会自动带上它）"
        onClick={() => { setRenamingRunId(rec.runId); setRenameDraft(rec.skinName ?? ''); }}
      >
        {rec.skinName ? rec.skinName : '+ 标皮肤名'}
      </button>
    );
  };

  const players = activeView && urls && (
    <PreviewCompareStage
      activeView={activeView}
      urls={urls}
      runName={runName}
      runFullTitle={runFullTitle}
      skinBadge={renderSkinBadge(activeView.record)}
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
      viewAt={viewAt}
      currentActiveGen={currentActiveGen}
      currentProgress={currentProgress}
      canCancel={canCancel}
      onCancelRun={() => void cancelRun(selectedRunId)}
      onOpenLightbox={openLightbox}
    />
  );

  const togglePoseOption = (change: { poseClamp?: boolean; poseFidelityBlend?: boolean; ribbonMode?: ReskinRibbonMode; backAccessoryEnabled?: boolean }) => {
    if (!activeView) return;
    edit(() => setReskinPoseOptions(activeView.record.runId, change), false, { where: 'enhance', text: '正在本地重新贴回…' });
  };
  const toggleWeaponSlot = (slotIndex: number) => {
    if (!activeView) return;
    const next = new Set(activeView.record.hiddenWeaponSlots ?? []);
    if (next.has(slotIndex)) next.delete(slotIndex);
    else next.add(slotIndex);
    edit(() => setReskinHiddenWeaponSlots(activeView.record.runId, [...next]), false, { where: 'enhance', text: '正在更新武器槽位…' });
  };
  const toggleAllWeaponSlots = (hideAll: boolean) => {
    if (!activeView) return;
    const next = hideAll ? activeView.weaponSlots.map((slot) => slot.slotIndex) : [];
    edit(() => setReskinHiddenWeaponSlots(activeView.record.runId, next), false, { where: 'enhance', text: '正在更新武器槽位…' });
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
  useEffect(() => {
    if (!activeRunIdForBlobs) {
      setRunRefBlobs({ runId: '', reference: null, weapon: null });
      return;
    }
    let cancelled = false;
    void (async () => {
      const [refBlob, wpnBlob] = await Promise.all([
        getBlob(blobKey.reference(activeRunIdForBlobs)).catch(() => null),
        activeRunHasWeaponForBlobs ? getBlob(blobKey.weaponReference(activeRunIdForBlobs)).catch(() => null) : Promise.resolve(null),
      ]);
      if (!cancelled) {
        setRunRefBlobs({ runId: activeRunIdForBlobs, reference: refBlob ?? null, weapon: wpnBlob ?? null });
      }
    })();
    return () => { cancelled = true; };
  }, [activeRunIdForBlobs, activeRunHasWeaponForBlobs]);

  const currentRunRefBlob = activeView && runRefBlobs.runId === activeView.record.runId ? runRefBlobs.reference : null;
  const currentRunWeaponBlob = activeView && runRefBlobs.runId === activeView.record.runId ? runRefBlobs.weapon : null;

  const sharedRunReviewBlobs = useMemo(() => ({
    'reskin-pose-image': activeView?.poseImage ?? null,
    'reskin-design-sheet': activeView?.designSheet ?? null,
    'reskin-target-character': currentRunRefBlob,
    'reskin-target-weapon': currentRunWeaponBlob,
    'reskin-assembly-guide': activeView?.poseTemplate ?? null,
    'reskin-mannequin-guide': activeView?.poseTemplate ?? null,
    'reskin-style-anchor': currentRunRefBlob,
  }), [activeView?.poseImage, activeView?.designSheet, activeView?.poseTemplate, currentRunRefBlob, currentRunWeaponBlob]);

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
        label="当前任务画风锁定"
        presetId={activeRunStylePresetId}
        customPrompt={activeRunCustomStylePrompt}
        disabled={panelBusy}
        onChangePreset={updateActiveRunStylePreset}
        onChangeCustomPrompt={updateActiveRunCustomStylePrompt}
      />
    ) : null
  );
  const clarity = activeView && (
    <ClarityCard
      activeView={activeView}
      sharpOn={sharpOn}
      panelBusy={panelBusy}
      onSetSharp={(sharp) => edit(() => setReskinSharp(activeView.record.runId, sharp))}
    />
  );

  const panel = activeView && urls && activeView.parts.length > 0 && <RepaintPanel key={activeView.record.runId} parts={activeView.parts} thumbs={urls.thumbs} busy={panelBusy} fake={runFake}
    defaultPartMode={activeView.record.partMode ?? 'template'} hasDesign={activeView.record.design != null} hasWeaponReference={viewHasWeaponRef}
    lastRepaintCount={activeView.parts.filter((part) => part.isNew).length} costFor={costFor} previewPromptsFor={previewRepaintPromptsFor} onRepaint={repaint}
    onChooseVersion={(regionName, index) => void edit(() => chooseReskinPartVersion(activeView.record.runId, regionName, index))}
    onDownload={(regionName) => void downloadPart(regionName)} onUpload={uploadPart} onHide={hidePart}
    onExpandPart={expandPart} expanding={currentWorking?.where === 'part-widen'}
    onUndo={() => void edit(() => undoReskinRepaint(activeView.record.runId))}
    weapon={weaponFit} onWeaponMove={(change) => setWeaponMove((now) => (now.runId === activeView.record.runId ? { ...now, ...change } : { runId: activeView.record.runId, ...change }))}
    onWeapon={(change) => edit(() => setReskinWeapon(activeView.record.runId, change), Boolean(imagePlaces) && change.size === undefined)}
    head={headFit}
    onHeadMove={(change) => setHeadMove((now) => (now.runId === activeView.record.runId ? { ...now, ...change } : { runId: activeView.record.runId, ...change }))}
    onHead={(change) => edit(() => setReskinHead(activeView.record.runId, change))} previewing={viewAt === 'preview'}
    repaintingRegions={isRepainting ? currentActiveGen?.regions : undefined}
    repaintProgress={isRepainting && currentActiveGen ? { active: currentActiveGen, progress: currentProgress } : null}
    poseAudit={activeView.poseAudit}
    autoHiddenRegions={activeView.record.autoHiddenRegions}
    reviewBaseBlobs={sharedRunReviewBlobs}
    onOpenSettings={openSettingsDrawer} />;

  const pendingSheets = activeWaveSheets.filter((request) => request.status !== 'received').length;
  const pendingWeapons = activeWaveWeapons.filter((request) => request.status === 'pending' || request.status === 'sent').length;
  const sheetsNeedRegenerate = activeWaveCompleted;
  const regenerateSheetsCount = activeWaveSheets.length;
  const regenerateWeaponsCount = activeWaveWeapons.length || (activeView && activeView.record.hasWeaponReference && reshapedWeaponOf(activeView.template) ? 1 : 0);
  const firstRequests = template ? firstGenerationRequests(template, plan.length, hasWeaponRef) : null;
  const redrawnCount = activeWaveSheets.reduce((sum, request) => sum + request.plan.slots.length, 0);
  const explodedFailure = (() => {
    const last = record?.requests.filter((request) => request.kind === 'exploded').at(-1);
    if (!last || last.status === 'received' || last.status === 'cancelled') return '';
    const code = last.errorCode ?? '';
    return errorTextOf(code) ?? (code ? `请求没有成功（${code}）。` : '请求没有成功。');
  })();
  const promptRecord = liveGenRecord?.runId === selectedRunId
    ? liveGenRecord
    : activeView?.record ?? runs.find((entry) => entry.runId === selectedRunId) ?? null;
  const allRunSentPrompts = useMemo(() => buildRunSentPromptItems(promptRecord), [promptRecord]);
  const sentExplodedPrompts = useMemo(
    () => allRunSentPrompts.filter((entry) => entry.outputKind === 'reskin-exploded'),
    [allRunSentPrompts],
  );
  const liveGeneratingPrompts = useMemo((): ReskinPromptPreviewItem[] => {
    if (!isCurrentGenBusy || !promptRecord) return [];
    const inFlight = allRunSentPrompts.filter((entry) => entry.status === 'sending');
    if (inFlight.length) return inFlight;
    const tpl = activeView?.template ?? templates.find((t) => t.templateId === promptRecord.templateId) ?? null;
    if (currentActiveGen?.kind === 'design') {
      const lastDesign = promptRecord.requests.filter((r) => r.kind === 'design').at(-1);
      return [buildDesignStepPromptPreview({ record: promptRecord, note: lastDesign?.note ?? '', hasExtraReference: false })];
    }
    if (currentActiveGen?.kind === 'pose') {
      const lastPose = promptRecord.requests.filter((r) => r.kind === 'pose').at(-1);
      return [buildPoseStepPromptPreview({ record: promptRecord, note: lastPose?.note ?? '', hasExtraReference: false })];
    }
    if (currentActiveGen?.kind === 'generate' && tpl) {
      const upcomingSheets = buildSheetsStepPromptPreviews({ record: promptRecord, template: tpl });
      if (upcomingSheets.length) return upcomingSheets;
    }
    return allRunSentPrompts.slice(-2);
  }, [isCurrentGenBusy, promptRecord, allRunSentPrompts, activeView?.template, templates, currentActiveGen?.kind]);

  const explodedPanel = activeView && !activeView.readOnly && <ExplodedPanel key={activeView.record.runId} exploded={activeView.exploded} hasDesign={activeView.record.design != null} hasWeapon={Boolean(activeView.record.hasWeaponReference)} busy={panelBusy} fake={runFake} errorText={explodedFailure}
    generatingState={isExplodedGenerating && currentActiveGen ? { active: currentActiveGen, progress: currentProgress, onCancel: canCancel ? () => void cancelRun(selectedRunId) : undefined } : null}
    previewPromptFor={previewExplodedPromptFor} sentPrompts={sentExplodedPrompts}
    onGenerate={generateExploded} onReplace={replaceExploded}
    onOpenPaste={activeView.parts.length > 0 ? (entry) => setPasteDialogEntry(entry) : undefined}
    onZoom={openLightbox}
    reviewBaseBlobs={sharedRunReviewBlobs}
    onOpenSettings={openSettingsDrawer} />;
  const runPartMode: ReskinPartMode = record?.partMode ?? 'template';

  const early = !activeView ? [] : viewAt === 'design' ? activeView.designs : viewAt === 'pose' ? activeView.poses : [];
  const earlyKey = activeView ? `${activeView.record.runId}:${viewAt}:${early.map((entry) => entry.index).join(',')}` : '';
  const approvedEarlyIndex = !activeView ? null : viewAt === 'design' ? (activeView.record.design ?? null) : viewAt === 'pose' ? (activeView.record.pose ?? null) : null;
  const preferLatest = Boolean(activeView && preferLatestEarly.current === `${activeView.record.runId}:${viewAt}`);
  const defaultEarlyIndex = !preferLatest && approvedEarlyIndex !== null && early.some((entry) => entry.index === approvedEarlyIndex)
    ? approvedEarlyIndex
    : early.at(-1)?.index;
  const earlyIndex = earlyPick?.key === earlyKey ? earlyPick.index : defaultEarlyIndex;
  const earlyUrl = earlyIndex === undefined ? '' : (viewAt === 'design' ? urls?.designs : urls?.poses)?.[earlyIndex] ?? (viewAt === 'design' ? urls?.design : urls?.pose) ?? '';
  const earlyChoice = early.length > 1 && <div className="rs-versions" role="group" aria-label="选一张">
    <span>{early.some((entry) => entry.uploaded) ? `共 ${early.length} 张，用哪一张：` : `画过 ${early.length} 张，用哪一张：`}</span>
    {early.map((entry) => (
      <button
        key={entry.index}
        type="button"
        aria-pressed={entry.index === earlyIndex}
        disabled={panelBusy}
        onClick={() => {
          if (entry.index !== earlyIndex && activeView && (viewAt === 'pose' || viewAt === 'design')) {
            reskinTaskManager.setDraftPrompt(activeView.record.runId, viewAt, null);
          }
          setEarlyPick({ key: earlyKey, index: entry.index });
        }}
      >
        {earlyVersionLabel(early, entry)}
      </button>
    ))}
  </div>;
  const activeEarlyBlob = earlyIndex === undefined ? null : (viewAt === 'design' ? activeView?.designs.find((entry) => entry.index === earlyIndex)?.image : viewAt === 'pose' ? activeView?.poses.find((entry) => entry.index === earlyIndex)?.image : null) ?? null;
  const activePoseEntry = viewAt === 'pose' && earlyIndex !== undefined ? activeView?.poses.find((entry) => entry.index === earlyIndex) : undefined;
  const activePoseVersionText = activePoseEntry && early.length > 0 ? earlyVersionLabel(early, activePoseEntry) : '当前这张图';
  const effectiveBasePoseIndex = viewAt === 'pose' && Boolean(urls?.pose) && poseRedrawMode === 'edit' && earlyIndex !== undefined
    ? earlyIndex
    : null;
  const priorPoseNotes = useMemo(
    () => (activeView && viewAt === 'pose' ? collectPriorPoseNotes(activeView.record) : []),
    [activeView, viewAt],
  );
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
  const posePicture = viewAt === 'pose' ? earlyUrl : urls?.pose;
  const poseHead = viewAt === 'pose' ? activeView?.poses.find((entry) => entry.index === earlyIndex)?.head : undefined;

  const activeEarlyRef = viewAt === 'design' ? earlyRefs.design : viewAt === 'pose' ? earlyRefs.pose : null;
  const stepBgKey = activeView && (viewAt === 'design' || viewAt === 'pose')
    ? `${activeView.record.runId}:${viewAt}:${activeView.record.design ?? ''}:${activeEarlyRef ? `${activeEarlyRef.size}:${activeEarlyRef.type}` : 'none'}`
    : '';

  useEffect(() => {
    if (!stepBgKey || !activeView || (viewAt !== 'design' && viewAt !== 'pose')) return;
    if (activeView.record.pipelineVersion === 2) return;
    let cancelled = false;
    const runId = activeView.record.runId;
    void (async () => {
      const refBlob = await getBlob(blobKey.reference(runId));
      if (!refBlob || cancelled) return;
      const blobs: Blob[] = [refBlob];
      if (viewAt === 'design' && activeView.record.hasWeaponReference) {
        const wpn = await getBlob(blobKey.weaponReference(runId));
        if (wpn) blobs.push(wpn);
      }
      let hasSeparateOriginal = Boolean(activeView.record.hasSeparateOriginalCharacter);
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
  }, [stepBgKey, activeView, viewAt, activeEarlyRef]);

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

  const poseUpcomingPrompt = useMemo(() => (
    activeView && viewAt === 'pose'
      ? buildPoseStepPromptPreview({
        record: activeView.record,
        note: earlyNotes.pose,
        hasExtraReference: Boolean(earlyRefs.pose),
        hasSeparateOriginalCharacter: stepHasSeparateOriginal,
        backgroundColor: exactStepBg,
        isRedraw: Boolean(urls?.pose),
        basePoseIndex: effectiveBasePoseIndex,
      })
      : null
  ), [activeView, viewAt, earlyNotes.pose, earlyRefs.pose, stepHasSeparateOriginal, exactStepBg, urls?.pose, effectiveBasePoseIndex]);

  const poseSentPrompts = useMemo(() => {
    if (!activeView || viewAt !== 'pose') return [];
    if (earlyIndex !== undefined) {
      const single = buildStoredRequestPromptItem(activeView.record, earlyIndex, 1);
      if (single) return [single];
    }
    return allRunSentPrompts.filter((entry) => entry.outputKind === 'reskin-pose' || entry.outputKind === 'reskin-pose-master');
  }, [activeView, viewAt, earlyIndex, allRunSentPrompts]);

  const sheetsUpcomingPrompts = useMemo(() => (
    activeView && viewAt === 'sheets'
      ? buildSheetsStepPromptPreviews({
        record: activeView.record,
        template: activeView.template,
      })
      : []
  ), [activeView, viewAt]);

  const designReviewImages = useMemo(() => ({
    byRole: {
      'reskin-target-character': currentRunRefBlob,
      'reskin-target-weapon': currentRunWeaponBlob,
      'reskin-part-reference': earlyRefs.design,
    },
    previousOutputBySlot: activeEarlyBlob ? { design: activeEarlyBlob } : undefined,
    autoTriggerMode: urls?.design ? ('on-note-or-manual' as const) : ('immediate' as const),
    hasRedrawIntent: Boolean(earlyNotes.design.trim() || earlyRefs.design),
    onOpenSettings: openSettingsDrawer,
  }), [currentRunRefBlob, currentRunWeaponBlob, earlyRefs.design, activeEarlyBlob, urls?.design, earlyNotes.design, openSettingsDrawer]);

  const poseReviewImages = useMemo(() => ({
    byRole: {
      'reskin-assembly-guide': activeView?.poseAiGuide ?? activeView?.poseTemplate ?? null,
      'reskin-mannequin-guide': activeView?.poseAiGuide ?? activeView?.poseTemplate ?? null,
      'reskin-pose-image': effectiveBasePoseIndex !== null ? activeEarlyBlob : null,
      'reskin-design-sheet': activeView?.designSheet ?? null,
      'reskin-target-character': currentRunRefBlob,
      'reskin-style-anchor': currentRunRefBlob,
      'reskin-part-reference': earlyRefs.pose,
    },
    previousOutputBySlot: urls?.pose && effectiveBasePoseIndex === null && activeEarlyBlob ? { pose: activeEarlyBlob } : undefined,
    autoTriggerMode: urls?.pose ? ('on-note-or-manual' as const) : ('immediate' as const),
    hasRedrawIntent: Boolean(earlyNotes.pose.trim() || earlyRefs.pose),
    onOpenSettings: openSettingsDrawer,
  }), [activeView?.poseAiGuide, activeView?.poseTemplate, activeView?.designSheet, currentRunRefBlob, earlyRefs.pose, urls?.pose, activeEarlyBlob, earlyNotes.pose, openSettingsDrawer, effectiveBasePoseIndex]);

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
  const poseQaTargetBlob = activeView?.designSheet ?? currentRunRefBlob ?? null;
  const poseQaTemplateBlob = activeView?.poseTemplate ?? null;
  const poseQaGeneratedBlob = activeEarlyBlob;
  poseQaBlobsRef.current = {
    template: poseQaTemplateBlob,
    target: poseQaTargetBlob,
    generated: poseQaGeneratedBlob,
  };
  const hasPoseQaBlobs = Boolean(poseQaTemplateBlob && poseQaTargetBlob && poseQaGeneratedBlob);
  const poseQaFake = Boolean(activeView?.record.fake);
  const poseQaUserPrompt = activeView?.record.userPrompt ?? '';
  const poseQaHasWeaponRef = Boolean(activeView?.record.hasWeaponReference);

  useEffect(() => {
    if (!poseQaKey || !poseQaRunId || earlyIndex === undefined || !poseQaAudit) return;
    if (poseQaAudit.status !== 'fail' && poseQaAudit.recommendedAction !== 'reroll') return;
    if (poseQaAutoSwitchedRef.current.has(poseQaKey)) return;
    poseQaAutoSwitchedRef.current.add(poseQaKey);
    setPoseRedrawModeByRun((prev) => (prev[poseQaRunId] === 'reroll' ? prev : { ...prev, [poseQaRunId]: 'reroll' }));
  }, [poseQaKey, poseQaRunId, earlyIndex, poseQaAudit]);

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

  const sheetsReviewImages = useMemo(() => {
    const bySlotRole: Record<string, Partial<Record<'reskin-parts-sheet' | 'reskin-style-anchor', Blob | null>>> = {};
    const prevBySlot: Record<string, Blob | null> = {};
    if (activeView) {
      activeView.sheets.forEach((sheet, idx) => {
        bySlotRole[`sheet:${idx}`] = {
          'reskin-parts-sheet': sheet.original,
          'reskin-style-anchor': idx > 0
            ? (activeView.sheets[0]?.current ?? activeView.sheets[0]?.original ?? currentRunRefBlob)
            : currentRunRefBlob,
        };
        if (sheetsNeedRegenerate && sheet.current) {
          prevBySlot[`sheet:${idx}`] = sheet.current;
        }
      });
    }
    return {
      byRole: sharedRunReviewBlobs,
      bySlotRole,
      ...(sheetsNeedRegenerate ? { previousOutputBySlot: prevBySlot } : {}),
      autoTriggerMode: sheetsNeedRegenerate ? ('on-note-or-manual' as const) : ('immediate' as const),
      onOpenSettings: openSettingsDrawer,
    };
  }, [activeView, sharedRunReviewBlobs, sheetsNeedRegenerate, openSettingsDrawer]);

  const runHistoryPromptsBox = allRunSentPrompts.length > 0 && (
    <PromptPreviewBox
      key={`run-history:${selectedRunId}`}
      ownerKey={selectedRunId}
      scope="run-history"
      compact
      defaultOpen={viewAt === 'done'}
      items={allRunSentPrompts}
      heading="本次换皮已发送的全部提示词记录"
      badge={`共 ${allRunSentPrompts.length} 次生图请求`}
    />
  );

  const renderPosePair = (liveStep: boolean) => urls && (
    <PosePairPreview
      urls={urls}
      posePicture={posePicture}
      liveStep={liveStep}
      poseGenerating={poseGenerating}
      currentActiveGen={currentActiveGen}
      currentProgress={currentProgress}
      stepVlmProgress={stepVlmProgress}
      canCancel={canCancel}
      isAutoAdvance={Boolean(currentTask?.autoAdvance)}
      onCancelRun={() => void cancelRun(selectedRunId)}
      onPauseAuto={() => reskinTaskManager.pauseAutoAdvance(selectedRunId)}
      onOpenLightbox={openLightbox}
    />
  );

  const renderSheetTrioList = (allowDownload: boolean) => urls && activeView && (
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
      allowDownload={allowDownload}
    />
  );

  // Dynamic single-run cost text (accounting for autoAdvance when enabled).
  const singleCostText = (() => {
    if (!template) return '先选一个模板';
    const name = templateLabel(template).name;
    const fakeTxt = fake ? '（离线模拟，不会真正发送）' : '';
    const detailTxt = (detail.resolution === '2K' || detail.resolution === '4K') ? `。${detail.resolution} 比 1K 慢，也更贵` : '';
    if (autoAdvance) {
      const earlyReqs = startAtDesign ? 2 : startAtPose ? 1 : 0;
      const total = earlyReqs + (firstRequests?.total ?? 0);
      return `${name}：自动直出到贴回预览，预计共发送 ${total} 次生图请求，后台自动推进${fakeTxt}${detailTxt}`;
    }
    if (startAtDesign) return `${name}：先生成三视图，将发送 1 次生图请求，约 1 分钟${fakeTxt}${detailTxt}`;
    if (startAtPose) return `${name}：已放三视图，跳过三视图生成，直接生成同姿势图（1 次生图请求，约 1 分钟）${fakeTxt}${detailTxt}`;
    const lossTxt = plan.some((sheet) => sheet.detailLossWarning) ? '。这个模板部件很多，细节会有些损失' : '';
    return `${name}：${ownGiven.length ? `照你的${ownGiven.map((kind) => OWN_NAMES[kind]).join('和')}（不再重新生成），` : ''}先给你看部件版，确认了才发送 ${requestCountText(firstRequests!.sheets, firstRequests!.weapon)}，约 ${firstRequests!.total} 分钟${fakeTxt}${lossTxt}${detailTxt}`;
  })();

  const singleStartLabel = autoAdvance
    ? '自动直出换皮'
    : startAtDesign ? '生成三视图' : startAtPose ? '生成同姿势图' : '开始换皮';

  return <AppShell active="reskin" onNewRun={newRun} newRunDisabled={false} recent={recent} status={status}>
    <main ref={content} className="sh-content rs-page">
      <div className="rs-layout" data-composer-collapsed={(composerCollapsed && Boolean(selectedRunId)) || undefined}>
        <aside className="rs-composer-col" aria-label="新建换皮设置">
          {composerCollapsed && Boolean(selectedRunId) ? (
            <button type="button" className="rs-composer-rail" data-reskin-composer-toggle title="展开换皮设置" aria-label="展开换皮设置" onClick={() => setComposerCollapsed(false)}>
              <PanelLeftOpen size={18} aria-hidden="true" />
              <span>换皮设置</span>
            </button>
          ) : (
            <section className="rs-composer" data-reskin-drop data-dragging={dragging || undefined} aria-label="换皮设置"
              onDragOver={composerMode === 'single' ? (event) => { event.preventDefault(); if (!submitting) setDragging(true); } : undefined}
              onDragLeave={composerMode === 'single' ? (event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDragging(false); } : undefined}
              onDrop={composerMode === 'single' ? onDrop : undefined}>
              <header className="rs-composer-head">
                <div className="rs-composer-mode-switch" role="tablist" aria-label="创建方式">
                  <button type="button" role="tab" aria-selected={composerMode === 'single'} data-reskin-mode="single" onClick={() => setComposerMode('single')}>单个换皮</button>
                  <button type="button" role="tab" aria-selected={composerMode === 'batch'} data-reskin-mode="batch" onClick={() => setComposerMode('batch')}><Layers size={13} aria-hidden="true" />批量投递</button>
                </div>
                {Boolean(selectedRunId) && <button type="button" className="rs-composer-collapse" data-reskin-composer-toggle title="收起左侧设置，扩大右侧预览" aria-label="收起换皮设置" onClick={() => setComposerCollapsed(true)}><PanelLeftClose size={16} aria-hidden="true" /><span>收起</span></button>}
              </header>

              {composerMode === 'batch' ? (
                <BatchComposer
                  templates={templates}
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
                  onOpenSettings={() => setSettingsOpen(true)}
                  onSubmitBatch={submitBatchRuns}
                />
              ) : (
                <SingleComposerPanel
                  templates={templates}
                  deletedTemplates={deletedTemplates}
                  template={template}
                  templateId={templateId}
                  library={library}
                  referenceUrl={referenceUrl}
                  weaponUrl={weaponUrl}
                  canReshape={canReshape}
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
                  fileInput={fileInput}
                  weaponBox={weaponBox}
                  weaponInput={weaponInput}
                  ownBoxes={ownBoxes}
                  ownInputs={ownInputs}
                  onChoosePicture={choosePicture}
                  onRemovePicture={removePicture}
                  onChooseWeaponPicture={chooseWeaponPicture}
                  onRemoveWeaponPicture={removeWeaponPicture}
                  onSetDragging={setDragging}
                  onSkinNameChange={(val) => {
                    setSkinName(val);
                    setSkinNameManual(Boolean(val.trim()));
                  }}
                  onPromptChange={setPrompt}
                  onChooseOwn={chooseOwn}
                  onRemoveOwn={removeOwn}
                  onPickTemplate={pickTemplate}
                  onPreviewTemplate={(entry) => setTemplateWindow({ preview: entry })}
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
                  onOpenSettings={() => setSettingsOpen(true)}
                  onSubmitSingle={() => void submitSingle()}
                />
              )}
            </section>
          )}
        </aside>

        <div className="rs-workspace-col">
          <div ref={runArea} className="rs-run">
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

            {!selectedRunId && <header className="rs-hero">
              <span className="rs-hero-seal" aria-hidden="true">换</span>
              <h1>放一张角色图，换到 Spine 模板上</h1>
              <p>在左侧上传角色图并选好模板，右侧实时查看每一步结果。支持多模板或同模板多皮肤同时并行换皮，下载后直接能在 Spine 里打开。</p>
              <ol className="rs-hero-steps">
                <li><strong>1. 单条或批量配置</strong><span>支持连续发起并行，或批量拖入多张皮肤图</span></li>
                <li><strong>2. 分步把关 / 自动直出</strong><span>可逐关确认，也可勾选自动直出后台推进</span></li>
                <li><strong>3. 实时预览与批量导出</strong><span>双画面对比微调，支持单条或批量导出 Spine</span></li>
              </ol>
            </header>}

            {at && selectedRunId && <RunSteps at={at} withDesign={hasDesignStep} withPose={hasPoseStep} running={runningLabel}
              autoAdvance={Boolean(currentTask?.autoAdvance)}
              autoStopping={Boolean(currentTask?.autoStopping)}
              onPauseAuto={currentTask?.autoAdvance ? () => reskinTaskManager.pauseAutoAdvance(selectedRunId) : undefined}
              onCancel={canCancel ? () => void cancelRun(selectedRunId) : undefined}
              reachedSteps={reachedSteps}
              onNavigate={activeView && !activeView.readOnly && !isCurrentGenBusy ? jumpToStep : undefined}
              disabled={panelBusy}
              onRevisit={activeView && activeView.readOnly && !isCurrentGenBusy ? (step) => setRevisiting((current) => (current === step ? null : step)) : undefined}
              revisiting={revisiting} />}

            {revisiting && activeView && urls && <section className="rs-step rs-revisit" data-reskin-peek={revisiting} aria-label={`${REVISIT_NAMES[revisiting]}（回看）`}>
              <header className="rs-revisit-head"><strong>{REVISIT_NAMES[revisiting]}</strong><small>只看，不会重新发送 · 点图可放大</small><div className="rs-spacer" /><button type="button" className="rs-quiet" onClick={() => setRevisiting(null)}>收起</button></header>
              {revisiting === 'design' ? urls.design ? <div className="rs-design"><img src={urls.design} alt="三视图" className="rs-zoomable" title="点击查看大图" onClick={() => openLightbox(urls.design, '三视图')} /></div> : <p className="rs-notice">这次换皮没有三视图。</p>
                : revisiting === 'pose' ? renderPosePair(false)
                  : renderSheetTrioList(false)}
            </section>}

            {currentOutcome && !isCurrentGenBusy && <OutcomeBanner outcome={currentOutcome} onDismiss={() => { if (selectedRunId) reskinTaskManager.setOutcome(selectedRunId, null); }} />}

            {(currentProblem || currentNotice) && <section className="rs-status" role="status">
              {currentProblem && <div className="rs-problem" role="alert"><p>{currentProblem.text}</p>
                {currentProblem.action === 'settings' && <button type="button" className="rs-quiet" onClick={() => setSettingsOpen(true)}>去接口设置</button>}
                {currentProblem.action === 'retry' && (Boolean(selectedRunId) || canStart) && <button type="button" className="rs-quiet" onClick={() => void retryCurrentProblem()}>重试</button>}
              </div>}
              {currentNotice && (currentNotice === RESUME_NOTICE
                ? <p className="rs-notice rs-notice-live"><LoaderCircle size={14} className="rs-spin" aria-hidden="true" /><span>{currentNotice}</span></p>
                : <p className="rs-notice">{currentNotice}</p>)}
            </section>}

            {!showView && isCurrentGenBusy && currentActiveGen && <GeneratingStage active={currentActiveGen} progress={currentProgress} inputSheets={currentActiveGen.kind === 'generate' ? urls?.sheets : undefined} activePrompts={liveGeneratingPrompts} onCancel={canCancel ? () => void cancelRun(selectedRunId) : undefined} onPauseAuto={currentTask?.autoAdvance ? () => reskinTaskManager.pauseAutoAdvance(selectedRunId) : undefined} />}

            {showView && activeView && urls && viewAt === 'design' && (
              <DesignStepView
                activeView={activeView}
                urls={urls}
                runName={runName}
                runFullTitle={runFullTitle}
                skinBadge={renderSkinBadge(activeView.record)}
                styleBox={renderActiveRunStyleBox('run-design')}
                designGenerating={designGenerating}
                currentActiveGen={currentActiveGen}
                currentProgress={currentProgress}
                activeModelSuffix={activeModelSuffix}
                stepVlmProgress={stepVlmProgress}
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
                onJumpToStep={jumpToStep}
                onBackToComposer={() => void backToComposer()}
                onDrawEarly={() => void drawEarly('design')}
                onReplaceEarly={(file) => replaceEarly('design', file)}
                onAutoContinue={startAutoContinue}
                onAcceptDesign={(idx) => void edit(() => acceptDesign(activeView.record.runId, idx))}
              />
            )}

            {showView && activeView && urls && viewAt === 'pose' && (
              <PoseStepView
                activeView={activeView}
                urls={urls}
                runName={runName}
                runFullTitle={runFullTitle}
                skinBadge={renderSkinBadge(activeView.record)}
                styleBox={renderActiveRunStyleBox('run-pose')}
                posePicture={posePicture}
                poseHead={poseHead}
                poseGenerating={poseGenerating}
                currentActiveGen={currentActiveGen}
                currentProgress={currentProgress}
                activeModelSuffix={activeModelSuffix}
                stepVlmProgress={stepVlmProgress}
                currentWorking={currentWorking}
                earlyUrl={earlyUrl}
                earlyChoice={earlyChoice}
                earlyIndex={earlyIndex}
                activeEarlyBlob={activeEarlyBlob}
                activePoseLineage={activePoseLineage}
                poseRedrawMode={poseRedrawMode}
                priorPoseNotes={priorPoseNotes}
                activePoseVersionText={activePoseVersionText}
                earlyNote={earlyNotes.pose}
                earlyRefUrl={earlyRefUrls.pose}
                earlyRefDragging={earlyRefDragging === 'pose'}
                earlyRefInput={earlyRefInputs.pose}
                earlyReplaceInput={earlyReplaceInputs.pose}
                poseUpcomingPrompt={poseUpcomingPrompt}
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
                  reskinTaskManager.setDraftPrompt(targetRunId, 'pose', null);
                  setPoseRedrawModeByRun((prev) => ({ ...prev, [targetRunId]: mode }));
                  if (applyPrior) {
                    setRunEarlyNote(targetRunId, 'pose', priorPoseNotes.join('；'));
                  }
                }}
                onRerunPoseQa={() => {
                  if (!poseQaKey) return;
                  setPoseQaManualReq((prev) => ({ key: poseQaKey, seq: prev.seq + 1 }));
                }}
                onApplyPoseQaFix={(fixPrompt, action) => {
                  const targetRunId = activeView.record.runId;
                  reskinTaskManager.setDraftPrompt(targetRunId, 'pose', null);
                  setPoseRedrawModeByRun((prev) => ({ ...prev, [targetRunId]: action }));
                  setRunEarlyNote(targetRunId, 'pose', fixPrompt);
                }}
                onSetEarlyNote={(text) => setRunEarlyNote(activeView.record.runId, 'pose', text)}
                onSetDragging={(drag) => setEarlyRefDragging(drag ? 'pose' : (cur) => (cur === 'pose' ? null : cur))}
                onChooseEarlyRef={(file) => chooseEarlyRef('pose', file)}
                onClearEarlyRef={() => clearEarlyRef('pose')}
                onDraftPromptChange={makeRunDraftPromptUpdater(activeView.record.runId)}
                onVlmProgressChange={makeStepVlmHandler(activeView.record.runId)}
                onReturnToDesign={() => void edit(() => (hasGenerated ? setReskinCheckpoint(activeView.record.runId, 'design') : backToDesign(activeView.record.runId)))}
                onJumpToStep={jumpToStep}
                onDrawEarly={() => void drawEarly('pose')}
                onReplaceEarly={(file) => replaceEarly('pose', file)}
                onAutoContinue={startAutoContinue}
                onAcceptPose={(idx) => void edit(() => acceptPose(activeView.record.runId, idx), false, { where: 'pose', text: '正在照同姿势图算衣服加宽，排部件版，要几秒…' })}
              />
            )}

            {showView && activeView && urls && viewAt === 'sheets' && (
              <SheetsStepView
                activeView={activeView}
                urls={urls}
                runName={runName}
                runFullTitle={runFullTitle}
                runPartMode={runPartMode}
                skinBadge={renderSkinBadge(activeView.record)}
                styleBox={renderActiveRunStyleBox('run-sheets')}
                panelBusy={panelBusy}
                currentWorking={currentWorking}
                stepVlmProgress={stepVlmProgress}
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
                runDraftPrompts={runDraftPrompts}
                sheetsReviewImages={sheetsReviewImages}
                onSetPartMode={(nextMode) => {
                  reskinTaskManager.clearDraftPrompts(activeView.record.runId);
                  edit(() => setReskinPartMode(activeView.record.runId, nextMode), false, {
                    where: 'mode',
                    text: nextMode === 'free' ? '正在切换为按皮肤全新生成，重新排部件版…' : '正在切回沿用模板轮廓，重新排部件版…',
                  });
                }}
                onUpdateSlotAlignment={(patch) => {
                  const targetRunId = activeView.record.runId;
                  reskinTaskManager.clearDraftPrompts(targetRunId);
                  edit(
                    () => updateReskinSlotAlignment(targetRunId, patch),
                    false,
                    { where: 'widen', text: '正在按对齐调整重新排布纯轮廓部件版与提示词…' },
                  );
                }}
                onRunVlmSlotAlignment={(opts) => {
                  const targetRunId = activeView.record.runId;
                  reskinTaskManager.clearDraftPrompts(targetRunId);
                  edit(
                    () => rerunReskinVlmSlotAlignment(targetRunId, opts),
                    false,
                    { where: 'widen', text: '正在调用视觉模型对比新皮肤与模板槽位结构…' },
                  );
                }}
                onSaveSheetPartOverride={(regionName, editedBlob, baselineBlob) => (
                  runAwaitableSheetPartEdit((targetRunId) => saveReskinSheetPartOverride(targetRunId, regionName, editedBlob, baselineBlob))
                )}
                onResetSheetPartOverride={(regionName) => (
                  runAwaitableSheetPartEdit((targetRunId) => resetReskinSheetPartOverride(targetRunId, regionName))
                )}
                onToggleWiden={(enabled) => changeWiden({ enabled })}
                onGrowthDraftChange={(text) => setGrowthDraft({ key: growthKey, text })}
                onApplyWidenGrowth={() => changeWiden({})}
                onDraftPromptChange={makeRunDraftPromptUpdater(activeView.record.runId)}
                onVlmProgressChange={makeStepVlmHandler(activeView.record.runId)}
                onReturnToPose={() => void edit(() => (hasGenerated ? setReskinCheckpoint(activeView.record.runId, 'pose') : backToPose(activeView.record.runId)))}
                onJumpToStep={jumpToStep}
                onBackToComposer={() => void backToComposer()}
                onOpenSettings={() => setSettingsOpen(true)}
                onGenerate={() => void generate()}
                onStartAutoContinue={startAutoContinue}
              />
            )}

            {showView && activeView && urls && viewAt === 'generated' && (
              <GeneratedStepView
                activeView={activeView}
                urls={urls}
                runName={runName}
                runFullTitle={runFullTitle}
                skinBadge={renderSkinBadge(activeView.record)}
                styleBox={renderActiveRunStyleBox('run-generated')}
                generatedRefTab={generatedRefTab}
                onGeneratedRefTabChange={setGeneratedRefTab}
                isRepainting={isRepainting}
                currentActiveGen={currentActiveGen}
                currentProgress={currentProgress}
                activeModelSuffix={activeModelSuffix}
                canCancel={canCancel}
                onCancelRun={() => void cancelRun(selectedRunId)}
                panelBusy={panelBusy}
                sheetReplaceInputs={sheetReplaceInputs}
                onOpenLightbox={openLightbox}
                onDownloadBlob={downloadBlobFile}
                onReplaceSheet={replaceSheet}
                panel={panel}
                explodedPanel={explodedPanel}
                runHistoryPromptsBox={runHistoryPromptsBox}
                onJumpToStep={jumpToStep}
                onAcceptGenerated={() => void edit(() => setReskinCheckpoint(activeView.record.runId, 'preview'))}
              />
            )}

            {showView && activeView && urls && (viewAt === 'preview' || viewAt === 'done') && <section className="rs-result rs-split" data-reskin-result data-reskin-step={viewAt} aria-label={viewAt === 'preview' ? '第 3 步：贴回预览' : '换皮结果'}>
              {players}
              <div className="rs-split-side">
                {viewAt === 'preview' ? <>
                  <ReskinQaCard report={activeView.qaReport} outputScale={activeView.record.outputScale === 2 ? 2 : 1} />
                  {enhanceCard}
                  {clarity}
                  {renderActiveRunStyleBox('run-preview')}
                  {panel}
                  {explodedPanel}
                  {runHistoryPromptsBox}
                  <div className="rs-sticky-dock"><div className="rs-step-actions rs-sticky-actions">
                    <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => void edit(() => setReskinCheckpoint(activeView.record.runId, 'generated'))}><Undo2 size={15} />返回上一步</button>
                    <div className="rs-spacer" />
                    <button type="button" className="rs-send" disabled={panelBusy} onClick={() => void edit(() => setReskinCheckpoint(activeView.record.runId, 'done'))}><Check size={16} />满意，完成</button>
                  </div></div>
                </> : <>
                  <div className="rs-side-card rs-done-card">
                    <div className="rs-section-head"><strong>导出与后续操作</strong><small>可直接导入 Spine 3.8</small></div>
                    <button type="button" className="rs-send rs-send-full" disabled={downloading} onClick={() => void download(activeView.record)}>
                      {downloading ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />正在打包…</> : <><Download size={16} />下载 Spine 文件</>}
                    </button>
                    <div className="rs-result-actions">
                      {!activeView.readOnly && <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => void edit(() => setReskinCheckpoint(activeView.record.runId, 'preview'))}><PencilLine size={15} />继续修改</button>}
                      <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => void retry(activeView.record, activeView.template)}><RotateCcw size={15} />再来一次</button>
                      <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => { setSelectedRunId(''); clearRunView(); setComposerCollapsed(false); content.current?.scrollTo({ top: 0, behavior: 'smooth' }); }}><Shuffle size={15} />换个模板</button>
                    </div>
                    {!activeView.readOnly && <small className="rs-done-reedit-hint">也可直接点击顶部步骤条，返回任意一步二次编辑（已有版本会保留）。</small>}
                    <div className="rs-done-foot">
                      <button type="button" className="rs-quiet rs-danger" disabled={deletingIds.includes(activeView.record.runId)} onClick={() => void remove(activeView.record)}><Trash2 size={15} />删除这条</button>
                    </div>
                  </div>
                  <ReskinQaCard report={activeView.qaReport} outputScale={activeView.record.outputScale === 2 ? 2 : 1} />
                  {enhanceCard}
                  {clarity}
                  <details className="rs-side-card rs-debug"><summary>查看部件版和生成图</summary>
                    {activeView.record.suspectRegions.length > 0 && <p>可能画错的部件：{activeView.record.suspectRegions.join('、')}</p>}
                    <div className="rs-debug-images">{urls.sheets.map((sheet, index) => <figure key={sheet.original || index}><img src={sheet.original} alt={`部件版 ${index + 1}`} className="rs-zoomable" title="点击查看大图" onClick={() => openLightbox(sheet.original, `部件版 ${index + 1}`)} /><figcaption>部件版 {index + 1}</figcaption></figure>)}
                      {urls.sheets.filter((sheet) => sheet.current).map((sheet, index) => <figure key={sheet.current}><img src={sheet.current} alt={`当前结果 ${index + 1}`} className="rs-zoomable" title="点击查看大图" onClick={() => openLightbox(sheet.current, `当前结果 ${index + 1}`)} /><figcaption>当前结果 {index + 1}</figcaption></figure>)}</div>
                  </details>
                  {explodedPanel}
                  {runHistoryPromptsBox}
                </>}
              </div>
            </section>}
          </div>
        </div>
      </div>
    </main>

    {templateWindow && 'preview' in templateWindow && <TemplateDialog key={`${templateWindow.preview.templateId}:${templateWindow.preview.version}`} template={templateWindow.preview} busy={submitting}
      onUse={() => { pickTemplate(templateWindow.preview.templateId); setTemplateWindow(null); }} onEdit={() => setTemplateWindow({ edit: templateWindow.preview })}
      onDeleted={() => { setTemplateWindow(null); setPageNotice(`「${templateLabel(templateWindow.preview).name}」已经删除，可以在「已删除」里恢复。`); void refreshTemplates().catch(() => undefined); }} onClose={closeTemplateWindow} />}
    {templateWindow && 'edit' in templateWindow && <TemplateEditor template={templateWindow.edit} onSaved={(saved) => void templateSaved(saved, !templateWindow.edit)} onClose={closeTemplateWindow} />}

    {lightbox && <ImageLightbox image={lightbox} onClose={() => setLightbox(null)} />}

    {pasteDialogEntry && activeView && urls && activeView.parts.length > 0 && <ExplodedPasteDialog
      key={`${activeView.record.runId}:${pasteDialogEntry.index}`}
      runId={activeView.record.runId}
      entry={pasteDialogEntry}
      parts={activeView.parts}
      thumbs={urls.thumbs}
      busy={panelBusy}
      onPaste={pasteExplodedToSlot}
      onClose={() => setPasteDialogEntry(null)}
    />}

    {settingsOpen && <div className="rs-drawer-backdrop" onClick={closeSettings}>
      <aside className="rs-drawer provider-settings-host" data-settings-drawer role="dialog" aria-modal="true" aria-label="接口设置" onClick={(event) => event.stopPropagation()}>
        <header className="rs-drawer-head"><h2>接口设置</h2><p>填好接口地址和 Key，添加标着「可换皮」的生图模型即可换皮；同时可添加「推理与视觉分析模型（VLM）」，用于在生图前自动看图审核并优化提示词。</p>
          <button type="button" className="rs-icon" aria-label="关闭接口设置" onClick={closeSettings}><X size={18} /></button></header>
        <div className="rs-drawer-body"><Suspense fallback={<p className="rs-notice">正在打开接口设置…</p>}><LazySettingsPanel sessionBootstrap={sessionBootstrap} onChanged={loadModels} /></Suspense></div>
      </aside>
    </div>}
  </AppShell>;
}

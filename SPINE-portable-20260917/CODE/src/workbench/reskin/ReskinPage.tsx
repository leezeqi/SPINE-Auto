import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type DragEvent } from 'react';
import {
  ArrowRight, ArrowUp, Check, Download, Eye, EyeOff, FileImage, FlipHorizontal2, ImagePlus, Layers, LoaderCircle,
  Maximize2, Minimize2, PanelLeftClose, PanelLeftOpen, Pause, PencilLine, PersonStanding, Play, RotateCcw, Shuffle,
  Sword, Trash2, Undo2, Upload, X, Zap,
} from 'lucide-react';
import './reskin.css';
import './templates.css';
import { listGenerationModelCatalogFromHost, type HostGenerationModelChoice } from '../../modules/component-editor/generationModelChoices';
import { IMAGE_QUALITIES, IMAGE_RESOLUTIONS, imagePixels, nearestImageDetail, type ImageDetail, type ImageQuality, type ImageResolution } from '../../domain/api-settings/imageDetail';
import { TemplateSpinePlayer } from '../../modules/role-production-workbench/TemplateSpinePlayer';
import { classifyParts, idleAnimationOf } from '../../modules/reskin/core/classify.ts';
import type { PoseHead, ReskinPartMode, ReskinRibbonMode, ReskinWiden, RgbaImage, SheetPlan } from '../../modules/reskin/core/contracts.ts';
import type { PasteTransform } from '../../modules/reskin/core/explodedSlice.ts';
import { clampGrowth, EVEN_GROWTH, GROWTH_LIMIT, GROWTH_RANGE } from '../../modules/reskin/core/growth.ts';
import { FREE_SHEET_MAX_COUNT, freePlacement } from '../../modules/reskin/core/freePart.ts';
import { hasCompletedGeneration, latestCompletedSheetGroup, latestPose, latestSheetGroup } from '../../modules/reskin/core/revisions.ts';
import { FREE_MIN_SHORT_SIDE, pickBackgroundColor, planSheets } from '../../modules/reskin/core/sheet.ts';
import {
  DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT,
  DEFAULT_UI_STYLE_PRESET_ID,
  normalizeReskinStylePresetId,
  type ReskinStylePresetId,
} from '../../modules/reskin/core/stylePresets.ts';
import { buildSlotLabels, chineseSlotLabelOf, LABEL_BAND_PX } from '../../modules/reskin/core/slotLabels.ts';
import {
  atOf, earlyFailure, ERROR_TEXT, errorTextOf, isPendingStatus, problemFor, RESUME_NOTICE, runDisplayLabel,
  skinNameFromFile, STATUS_TEXT, UPLOAD_NOTE_TEXT, weaponNoticeOf, type ReskinAt, type ReskinProblem,
} from '../../modules/reskin/messages';
import {
  buildComposerPromptPreviews, buildDesignStepPromptPreview, buildExplodedPromptPreview, buildPoseStepPromptPreview,
  buildRepaintPromptPreviews, buildRunSentPromptItems, buildSheetsStepPromptPreviews, buildStoredRequestPromptItem,
  type ReskinPromptPreviewItem,
} from '../../modules/reskin/promptPreview';
import { canReshapeWeaponInMode, estimateFirstGenerationSheets, firstGenerationRequests, firstGenerationSkippedWeapons, requestCountText, reshapedWeaponOf } from '../../modules/reskin/requestPlan';
import { subscribeRunsChanged } from '../../modules/reskin/runLocks';
import {
  acceptDesign, acceptPose, backToDesign, backToPose, chooseReskinPartVersion, CURRENT_OUTPUT_RULES, discardPreparedRun,
  exportReskinBatchZip, exportReskinRunZip, headPlacesOf, hideReskinPart, isReskinModel, loadReskinRunView, normalizeReferenceImage, pasteExplodedPart,
  repeatFromDesign, rerunReskinVlmSlotAlignment, reskinPartPicture, reskinZipFilename, resumePendingRuns, setReskinCheckpoint, setReskinHead,
  setReskinHiddenWeaponSlots, setReskinMeta, setReskinPartMode, setReskinPartWiden, setReskinPoseOptions,
  setReskinSharp, setReskinWeapon, setReskinWiden, turnPoseHead, undoReskinRepaint, updateReskinSlotAlignment, upgradeReskinRunOutput,
  uploadDesignSheet, uploadExplodedSheet, uploadPoseImage, uploadReskinPart, uploadReskinSheet, weaponPlacesOf,
  widenChoiceOf, type ReskinExplodedView, type ReskinRunView,
} from '../../modules/reskin/runner';
import { requestConcurrencyPool } from '../../modules/reskin/scheduler';
import { blobKey, getBlob, getRun, getRunThumbnails, listRuns, type ReskinRunRecord } from '../../modules/reskin/storage';
import { reskinTaskManager, type LocalWorkingHint } from '../../modules/reskin/taskManager';
import { decodePng } from '../../modules/reskin/templateFiles';
import { findCurrentTemplate, loadReskinTemplates, restoreTemplate, splitKey, templateErrorText, templateLabel, type DeletedTemplate, type LibraryState } from '../../modules/reskin/templateLibrary';
import type { StaticTemplate } from '../../modules/template-index/staticTemplateContracts';
import type { FixedImagePlace, SlotLocalTransform } from '../../modules/template-index/staticTemplateRepository';
import { workflowBlobHash } from '../../modules/workflow-generation';
import { AppShell, type ShellStatus } from '../shell/AppShell';
import { BatchComposer } from './BatchComposer';
import { ExplodedPanel } from './ExplodedPanel';
import { ExplodedPasteDialog } from './ExplodedPasteDialog';
import { PromptPreviewBox } from './PromptPreviewBox';
import { ReskinQaCard } from './ReskinQaCard';
import { SlotAlignmentCard } from './SlotAlignmentCard';
import { StylePresetBox } from './StylePresetBox';
import {
  activeModelDisplay, describeGeneration, formatClock, GeneratingCanvas, GeneratingOverlay, GeneratingStage, OutcomeBanner,
  useElapsedSeconds, VlmReviewingCanvas, VlmReviewingInlineStatus, VlmReviewingOverlay, VlmReviewingStageBanner,
  type ActiveGeneration, type GenerationKind, type VlmReviewLiveProgress,
} from './GeneratingFeedback';
import { RepaintPanel } from './RepaintPanel';
import { RunSteps, type RevisitStep, type StepTarget } from './RunSteps';
import { TaskSidebarList } from './TaskSidebarList';
import { TemplateDialog } from './TemplateDialog';
import { TemplateEditor } from './TemplateEditor';
import { TemplatePicker } from './TemplatePicker';

type SessionBootstrap = Promise<'absent' | 'established' | 'failed'>;
type ViewUrls = {
  sheets: Array<{
    original: string;
    templateOriginal: string;
    poseDecomposed: string;
    current: string;
    plan?: SheetPlan;
  }>;
  thumbs: Record<string, string>;
  design: string;
  pose: string;
  designs: Record<number, string>;
  poses: Record<number, string>;
  poseTemplate: string;
};
type OwnKind = 'design' | 'pose';
type ComposerMode = 'single' | 'batch';
const OWN_NAMES: Record<OwnKind, string> = { design: '设定图', pose: '同姿势图' };

const LazySettingsPanel = lazy(() => import('../api-settings/ApiSettingsPage').then((module) => ({ default: module.ApiSettingsPanel })));

const LAST_TEMPLATE_KEY = 'spine-reskin-last-template';
const LAST_MODEL_KEY = 'spine-reskin-last-model';
const LAST_DETAIL_KEY = 'spine-reskin-last-detail';
const LAST_AUTO_KEY = 'spine-reskin-last-auto';
const LAST_STYLE_PRESET_KEY = 'spine-reskin-style-preset';
const LAST_CUSTOM_STYLE_KEY = 'spine-reskin-custom-style-prompt';

const WIDEN_TEXT: Record<Exclude<ReskinWiden['reason'], 'ok'>, string> = {
  'none-needed': '同姿势图里的衣服没有超出模板的轮廓，不用加宽。',
  'pose-mismatch': '同姿势图和模板对不上，这次衣服沿用模板的轮廓。',
  failed: '这次没能算出哪里要加宽，衣服沿用模板的轮廓。',
};

const timeText = (iso: string) => new Date(iso).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
const runNameOf = (run: ReskinRunRecord) => run.templateName ?? splitKey(run.templateId).name;
const firstImage = (files: FileList | null | undefined) => [...(files ?? [])].find((file) => file.type.startsWith('image/')) ?? null;
const REVISIT_NAMES: Record<RevisitStep, string> = { design: '设定图', pose: '同姿势图', sheets: '部件版' };
const modelKeyOf = (model: HostGenerationModelChoice) => `${model.providerId}/${model.remoteModelId}`;
const readLastModel = () => { try { return window.localStorage.getItem(LAST_MODEL_KEY) ?? ''; } catch { return ''; } };
const QUALITY_TEXT: Record<ImageQuality, string> = { auto: '自动', low: '低', medium: '中', high: '高', xhigh: '很高', max: '最高' };

function readLastDetail(): ImageDetail {
  const fallback: ImageDetail = { resolution: '2K', quality: 'auto' };
  try {
    const { resolution, quality } = JSON.parse(window.localStorage.getItem(LAST_DETAIL_KEY) ?? '{}') as Partial<ImageDetail>;
    return { resolution: IMAGE_RESOLUTIONS.find((entry) => entry === resolution) ?? fallback.resolution, quality: IMAGE_QUALITIES.find((entry) => entry === quality) ?? fallback.quality };
  } catch { return fallback; }
}
const readLastTemplate = () => { try { return window.localStorage.getItem(LAST_TEMPLATE_KEY) ?? ''; } catch { return ''; } };
const readLastAuto = () => { try { return window.localStorage.getItem(LAST_AUTO_KEY) === '1'; } catch { return false; } };
const readLastStylePreset = (): ReskinStylePresetId => {
  try {
    return normalizeReskinStylePresetId(window.localStorage.getItem(LAST_STYLE_PRESET_KEY), DEFAULT_UI_STYLE_PRESET_ID);
  } catch {
    return DEFAULT_UI_STYLE_PRESET_ID;
  }
};
const readLastCustomStylePrompt = (): string => {
  try {
    return window.localStorage.getItem(LAST_CUSTOM_STYLE_KEY) ?? DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT;
  } catch {
    return DARK_COMIC_CHIBI_4H_CHARACTER_STYLE_PROMPT;
  }
};

type LightboxImage = { src: string; title: string; transparent?: boolean };

function ImageLightbox({ image, onClose }: { image: LightboxImage; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [actualSize, setActualSize] = useState(false);
  useEffect(() => { setActualSize(false); }, [image.src]);
  useEffect(() => {
    const element = dialog.current;
    if (element && !element.open) element.showModal();
    return () => element?.close();
  }, []);
  return <dialog ref={dialog} className="rs-lightbox" data-reskin-lightbox aria-label={`查看大图：${image.title}`}
    onCancel={(event) => { if (event.target === dialog.current) { event.preventDefault(); onClose(); } }}
    onClick={(event) => { if (event.target === dialog.current) onClose(); }}>
    <header className="rs-lightbox-head">
      <strong>{image.title}</strong>
      <button type="button" className="rs-quiet" onClick={() => setActualSize((value) => !value)}>
        {actualSize ? <><Minimize2 size={14} aria-hidden="true" />适应窗口</> : <><Maximize2 size={14} aria-hidden="true" />100% 原图</>}
      </button>
      <button type="button" className="rs-lightbox-close" aria-label="关闭大图" onClick={onClose}><X size={18} /></button>
    </header>
    <div className="rs-lightbox-body" data-transparent={image.transparent || undefined} data-actual={actualSize || undefined}>
      <img src={image.src} alt={image.title} title={actualSize ? '点击适应窗口' : '点击查看 100% 原图'} onClick={() => setActualSize((value) => !value)} />
    </div>
  </dialog>;
}

function poseHeadText(head: PoseHead | null | undefined): string {
  if (head?.blocked) return '没能安全识别出完整的脸（可能有刀疤、遮挡、胡须或特殊肤色），已保留原图未改动。建议点「再画一次」。';
  if (head?.turn && head.changed) return '已按你的要求翻转头部（仅局部补救，若接缝或朝向不自然建议点「再画一次」）。';
  if (head?.turned && !head.turn) return '模型把头画反了，先翻了过来，看着可能有点歪。介意的话点「再画一次」。';
  if (head?.enlarged) return '模型把头画小了，已经放大到模板的大小，没有花请求。';
  return '当前显示模型原图（未自动改动头部）。朝向不对可点「头左右翻转」局部补救，或直接「再画一次」。';
}

function earlyVersionLabel(list: Array<{ index: number; uploaded?: boolean }>, entry: { index: number; uploaded?: boolean }): string {
  if (entry.uploaded) {
    const uploaded = list.filter((item) => item.uploaded);
    return uploaded.length > 1 ? `我上传的 ${uploaded.indexOf(entry) + 1}` : '我上传的';
  }
  const drawn = list.filter((item) => !item.uploaded);
  return `第 ${drawn.indexOf(entry) + 1} 张`;
}

function downloadBlobFile(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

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
  const [earlyNotes, setEarlyNotes] = useState({ design: '', pose: '' });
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
  const [urls, setUrls] = useState<ViewUrls | null>(null);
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
  const [stepVlmProgress, setStepVlmProgress] = useState<VlmReviewLiveProgress | null>(null);

  const composerOverrideScope = `${templateId}:${partMode}:${stylePresetId}:${stylePresetId === 'custom' ? customStylePrompt : ''}`;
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

  const updateRunDraftPrompt = useCallback((slotKey: string, next: string | null) => {
    if (selectedRunId) reskinTaskManager.setDraftPrompt(selectedRunId, slotKey, next);
  }, [selectedRunId]);

  const runDraftPrompts = selectedRunId ? tm.draftPrompts[selectedRunId] : undefined;

  const openLightbox = useCallback((src: string, title: string, transparent?: boolean) => {
    if (src) setLightbox({ src, title, transparent });
  }, []);
  const [hoveredSheetSlot, setHoveredSheetSlot] = useState<{
    sheetIndex: number;
    regionName: string;
    label: string;
    zhLabel: string;
  } | null>(null);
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

  const elapsedSec = useElapsedSeconds(currentActiveGen?.startedAt ?? null);

  // Browser tab title summarizes either the single running task or multi-task parallel counts.
  useEffect(() => {
    const base = baseTitle.current;
    if (tm.activeGenCount > 1) {
      const q = tm.queuedCount > 0 ? `·排队 ${tm.queuedCount}` : '';
      document.title = `生成中 ${tm.activeGenCount}${q} · ${base}`;
      return;
    }
    if (currentActiveGen) {
      const copy = describeGeneration(currentActiveGen, currentProgress, elapsedSec);
      document.title = `${copy.badge} ${formatClock(elapsedSec)} · ${base}`;
      return;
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
  }, [tm.activeGenCount, tm.queuedCount, tm.alerts.length, currentActiveGen, currentProgress, elapsedSec, currentOutcome]);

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

  const refreshRuns = useCallback(() => {
    void listRuns().then((next) => {
      setRuns(next);
      if (!next.some((run) => isPendingStatus(run.status))) setPageNotice((current) => (current === RESUME_NOTICE ? '' : current));
    });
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
    if (!view) { setUrls(null); return; }
    const made: string[] = [];
    const url = (blob: Blob | null) => { if (!blob) return ''; const value = URL.createObjectURL(blob); made.push(value); return value; };
    setUrls({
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
  }, [view?.sheets, view?.parts]); // eslint-disable-line react-hooks/exhaustive-deps

  const [weaponPlaces, setWeaponPlaces] = useState<{ key: string; at: (size: number, turn: number) => FixedImagePlace[] } | null>(null);
  const [weaponMove, setWeaponMove] = useState<{ size?: number; turn?: number }>({});
  const moveWeapon = useCallback((change: { size?: number; turn?: number }) => setWeaponMove((now) => ({ ...now, ...change })), []);
  const [headPlaces, setHeadPlaces] = useState<{ key: string; at: (size: number, rise: number, turn: number) => SlotLocalTransform[] | null } | null>(null);
  const [headMove, setHeadMove] = useState<{ runId: string; size?: number; rise?: number; turn?: number }>({ runId: '' });

  const viewMatchesSelection = Boolean(view && view.record.runId === selectedRunId);
  const activeView = viewMatchesSelection ? view : null;
  const viewAt = activeView ? atOf(activeView.record) : null;
  const at: ReskinAt | null = isCurrentGenBusy && currentTask ? currentTask.runningAt : viewAt;
  const showView = Boolean(activeView && viewAt && !(isCurrentGenBusy && currentTask && currentTask.runningAt !== viewAt));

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
  }, [composerMode, choosePicture, chooseWeaponPicture, chooseOwn, canReshape]); // eslint-disable-line react-hooks/exhaustive-deps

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
    setEarlyNotes({ design: '', pose: '' });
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
    if (prevRunId && prevRunId !== runId) {
      clearEarlyRef('design');
      clearEarlyRef('pose');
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
      if (!overrides?.custom && Object.keys(composerOverrides).length > 0) {
        setComposerOverrides({});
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
    const result = await reskinTaskManager.runEarlyStep({
      runId,
      step,
      note: earlyNotes[step],
      choice,
      fake: activeView.record.fake,
      displayLabel: label,
      hadPicture,
      extraRef: earlyRefs[step],
    });
    if (result.ok) {
      preferLatestEarly.current = `${runId}:${step}`;
      setEarlyPick(null);
      setEarlyNotes((notes) => ({ ...notes, [step]: '' }));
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

  async function retry(rec: ReskinRunRecord, owner: StaticTemplate) {
    if (rec.requests.some((request) => request.kind === 'design' && request.status === 'received' && (!request.uploaded || request.fromStep))) {
      setSubmitting(true); setPageProblem(null); setPageNotice('');
      try {
        const repeated = await repeatFromDesign(rec.runId);
        await showRunById(repeated.runId);
        reskinTaskManager.setNotice(repeated.runId, '设定图沿用上次的，不用重新生成。满意就点「满意，下一步」。');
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
    const label = step === 'design' ? '设定图' : '同姿势图';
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
  const placeWeapon = weaponKey && weaponPlaces?.key === weaponKey ? weaponPlaces.at : null;
  const weaponSize = weaponMove.size ?? weaponFit?.size ?? 100, weaponTurn = weaponMove.turn ?? weaponFit?.turn ?? 0;
  const imagePlaces = useMemo(() => placeWeapon?.(weaponSize, weaponTurn) ?? null, [placeWeapon, weaponSize, weaponTurn]);

  const adjustableHeadParts = activeView ? activeView.parts.filter((part) => part.adjustable) : [];
  const headFit = activeView && adjustableHeadParts.length > 0
    ? { size: activeView.record.headSize ?? 100, rise: activeView.record.headRise ?? 0, turn: activeView.record.headTurn ?? 0 }
    : null;
  const headKey = headFit && viewAt === 'preview'
    ? `${activeView!.record.runId}:${adjustableHeadParts.map((part) => `${part.regionName}=${part.current}`).join(',')}:${headFit.size}:${headFit.rise}:${headFit.turn}:${activeView!.ribbonSlotCount}`
    : '';
  useEffect(() => {
    if (!headKey) return;
    let left = false;
    void headPlacesOf(headKey.slice(0, headKey.indexOf(':'))).then((atFn) => { if (!left) setHeadPlaces(atFn && { key: headKey, at: atFn }); }).catch(() => undefined);
    return () => { left = true; };
  }, [headKey]);
  const placeHeadLive = headKey && headPlaces?.key === headKey ? headPlaces.at : null;
  const activeHeadRunId = activeView?.record.runId ?? '';
  const headSize = (headMove.runId === activeHeadRunId ? headMove.size : undefined) ?? headFit?.size ?? 100;
  const headRise = (headMove.runId === activeHeadRunId ? headMove.rise : undefined) ?? headFit?.rise ?? 0;
  const headTurn = (headMove.runId === activeHeadRunId ? headMove.turn : undefined) ?? headFit?.turn ?? 0;
  const slotTransforms = useMemo(
    () => placeHeadLive?.(headSize, headRise, headTurn) ?? null,
    [placeHeadLive, headSize, headRise, headTurn],
  );

  const runningLabel = currentProgress ? {
    label: currentProgress.stage === 'queued' ? '（排队中）'
      : currentProgress.stage === 'repainting' ? ` · 重画中${currentProgress.detail ? `（第 ${currentProgress.detail.sheet}/${currentProgress.detail.of} 次）` : ''}`
        : currentProgress.stage === 'generating' ? (currentProgress.detail ? `（第 ${currentProgress.detail.sheet}/${currentProgress.detail.of} 次）` : '（准备发送）')
          : currentProgress.stage === 'processing' ? '（贴回中）' : currentProgress.stage === 'preparing' ? '（准备中）' : '',
    elapsed: currentActiveGen ? formatClock(elapsedSec) : undefined,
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

  const players = activeView && <div className="rs-split-stage is-player">
    <header className="rs-result-head">
      <div className="rs-result-title">
        <h2>{runName}</h2>
        {renderSkinBadge(activeView.record)}
        <small>{timeText(activeView.record.createdAt)}{activeView.record.fake ? '，离线模拟' : ''}</small>
      </div>
      <div className="rs-result-controls">
        <div className="rs-segment" role="group" aria-label="预览方式">
          <button type="button" aria-pressed={effectiveCompareMode === 'original'} onClick={() => setCompareMode('original')}>对比原版</button>
          {urls?.pose && <button type="button" data-reskin-compare-pose aria-pressed={effectiveCompareMode === 'pose'} onClick={() => setCompareMode('pose')}>同姿势图对照</button>}
          <button type="button" aria-pressed={effectiveCompareMode === 'single'} onClick={() => setCompareMode('single')}>只看新皮</button>
        </div>
        {activeView.weaponSlots.length > 0 && <button type="button" className="rs-quiet rs-preview-toggle" data-reskin-preview-hide-weapons aria-pressed={previewHideWeapons} title="仅在预览中临时隐藏武器，方便对照无武器的同姿势图（不影响导出文件）" onClick={() => setPreviewHideWeapons((value) => !value)}>
          {previewHideWeapons ? <><Eye size={14} aria-hidden="true" />显示武器</> : <><EyeOff size={14} aria-hidden="true" />隐藏武器对比</>}
        </button>}
        <button type="button" className="rs-quiet rs-preview-toggle" data-reskin-preview-bones aria-pressed={showBonesOverlay} title="在预览画布上实时显示骨骼与柔体物理骨链（用于核对动作跟随与锚点）" onClick={() => setShowBonesOverlay((v) => !v)}>骨骼</button>
        <button type="button" className="rs-quiet rs-preview-toggle" data-reskin-preview-mesh aria-pressed={showMeshOverlay} title="在预览画布上实时显示变形网格三角线框（用于核对跨骨蒙皮与长裙折痕）" onClick={() => setShowMeshOverlay((v) => !v)}>网格</button>
        {urls?.pose && <button type="button" className="rs-quiet rs-preview-toggle" data-reskin-preview-pose-overlay aria-pressed={showPoseRefOverlay} title="半透明叠印已确认的同姿势母版，核对待机姿态 1:1 贴合度" onClick={() => setShowPoseRefOverlay((v) => !v)}>母版叠印</button>}
        <select aria-label="换皮预览动作" value={animation} onChange={(event) => { setAnimation(event.target.value); setPlaying(false); }}>{activeView.template.runtimeSets[0].animations.map((entry) => <option key={entry.name} value={entry.name}>{entry.name}</option>)}</select>
        <button type="button" className="rs-quiet" onClick={() => setPlaying((value) => !value)}>{playing ? <><Pause size={14} aria-hidden="true" />暂停</> : <><Play size={14} aria-hidden="true" />播放</>}</button>
      </div>
    </header>
    {warning && <p className="rs-warning" role="alert">这次可能有部件画乱了，可以选「可能画错的」重画。</p>}
    <div className="rs-players" data-compare={isSplitCompare || undefined}>
      {effectiveCompareMode === 'original' && <TemplateSpinePlayer compact template={activeView.template} runtime={activeView.template.runtimeSets[0]} title="原版" hiddenSlotNames={previewHiddenSlotNames} syncAnimation={animation} syncPlaying={playing} onAnimationChange={setAnimation} onPlayingChange={setPlaying} />}
      {effectiveCompareMode === 'pose' && urls?.pose && <section className="tl-player wf-compact-player rs-pose-compare" data-reskin-pose-compare aria-label="同姿势图对照">
        <div className="tl-player-main">
          <div className="tl-toolbar">
            <span className="tl-player-title">同姿势图</span>
            <label>背景<select aria-label="同姿势图背景" value={poseBg} onChange={(event) => setPoseBg(event.target.value as 'checker' | 'white' | 'black')}><option value="checker">棋盘</option><option value="white">白色</option><option value="black">黑色</option></select></label>
            <button type="button" className="lp-button" onClick={() => openLightbox(urls.pose, `${runFullTitle} · 同姿势图`)}>查看大图</button>
          </div>
          <div className={`tl-player-stage rs-pose-compare-stage is-${poseBg}`}>
            <img src={urls.pose} alt="同姿势图" className="rs-zoomable" title="点击查看大图" onClick={() => openLightbox(urls.pose, `${runFullTitle} · 同姿势图`)} />
          </div>
          <div className="tl-player-zoom rs-pose-compare-foot">
            {activeView.poseAudit
              ? <span className={`rs-audit-pill${poseDeviatedCount > 0 ? ' is-warn' : ''}`} data-reskin-pose-audit>
                  轮廓重合度 {Math.round(activeView.poseAudit.silhouetteIoU * 100)}%{poseDeviatedCount > 0 ? ` · ${poseDeviatedCount} 处偏离` : ' · 贴合良好'}
                </span>
              : <span>已确认的同姿势参考图（无武器）</span>}
            <output>对照参考</output>
          </div>
        </div>
      </section>}
      <TemplateSpinePlayer compact template={activeView.template} runtime={activeView.template.runtimeSets[0]} title="换皮后" runtimeOverride={activeView.runtime ?? undefined} imagePlaces={imagePlaces} slotTransforms={slotTransforms} hiddenSlotNames={previewHiddenSlotNames} showBones={showBonesOverlay} showMeshWireframe={showMeshOverlay} poseOverlayUrl={urls?.pose ?? null} showPoseOverlay={showPoseRefOverlay} syncAnimation={animation} syncPlaying={playing} onAnimationChange={setAnimation} onPlayingChange={setPlaying} />
      {isRepainting && currentActiveGen && viewAt === 'preview' && <GeneratingOverlay active={currentActiveGen} progress={currentProgress} elapsedSec={elapsedSec} onCancel={canCancel ? () => void cancelRun(selectedRunId) : undefined} />}
    </div>
  </div>;

  const hasFreeParts = Boolean(activeView && (activeView.record.partMode === 'free' || activeView.parts.some((part) => part.freeVersions.length > 0)));
  const hasRibbonControls = Boolean(activeView && activeView.record.pose != null && (activeView.clothChainCount > 0 || activeView.hasRibbonRig));
  const showPoseGuardControls = Boolean(activeView && !activeView.readOnly && activeView.record.pose != null && (hasFreeParts || hasRibbonControls));
  const showWeaponSlotControls = Boolean(activeView && !activeView.readOnly && activeView.weaponSlots.length > 0);
  const ribbonMode: ReskinRibbonMode = activeView?.record.ribbonMode ?? (activeView?.record.backAccessoryEnabled === false ? 'off' : 'auto');
  const hiddenWeaponSlotSet = new Set(activeView?.record.hiddenWeaponSlots ?? []);
  const allWeaponsHidden = Boolean(activeView && activeView.weaponSlots.length > 0 && activeView.weaponSlots.every((slot) => hiddenWeaponSlotSet.has(slot.slotIndex)));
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

  const enhanceCard = activeView && (showPoseGuardControls || showWeaponSlotControls) && <div className="rs-side-card rs-enhance" data-reskin-enhance>
    <div className="rs-section-head">
      <strong>{showPoseGuardControls && showWeaponSlotControls ? '贴回优化与武器槽位' : showPoseGuardControls ? '贴回优化' : '武器槽位控制'}</strong>
      <small>本地即时生效 · 不发请求</small>
    </div>
    {showPoseGuardControls && <div className="rs-enhance-group">
      {hasFreeParts && <div className="rs-enhance-toggles">
        <label className="rs-design-toggle" title="默认不勾以保持每个独立部件轮廓完整与关节旋转重叠区；仅在个别部件明显超出轮廓时勾选辅助修边">
          <input type="checkbox" data-reskin-pose-clamp checked={activeView.record.poseClamp === true} disabled={panelBusy} onChange={(event) => togglePoseOption({ poseClamp: event.target.checked })} />溢出修边（默认不勾）
        </label>
        {(activeView.record.partMode ?? 'template') !== 'free' && <label className="rs-design-toggle" title="在无遮挡的正面区域融合同姿势图高清纹理，接缝与遮挡区域平滑过渡">
          <input type="checkbox" data-reskin-pose-blend checked={activeView.record.poseFidelityBlend === true} disabled={panelBusy} onChange={(event) => togglePoseOption({ poseFidelityBlend: event.target.checked })} />同姿势高保真
        </label>}
      </div>}
      {hasRibbonControls && <div className="rs-enhance-ribbon" data-reskin-ribbon-controls>
        <div className="rs-enhance-label">
          <span>飘带处理</span>
          <span className="rs-ribbon-status" data-reskin-ribbon-strategy={activeView.activeRibbonStrategy}>
            {activeView.activeRibbonStrategy === 'cloth-chain'
              ? `模板柔体链（${activeView.clothChainCount} 条）`
              : activeView.activeRibbonStrategy === 'ribbon-rig'
                ? `物理飘带骨链（${activeView.ribbonStrandCount} 条独立骨链）`
                : '已关闭'}
          </span>
        </div>
        <div className="rs-segment rs-ribbon-segment" role="group" aria-label="飘带处理" data-reskin-ribbon-mode>
          <button
            type="button"
            data-reskin-ribbon-opt="auto"
            aria-pressed={ribbonMode === 'auto'}
            disabled={panelBusy}
            title="自动选择最佳方案：新版自由生成优先沿用模板自带柔体布料链，无自带布料链或旧版生成图自动启用 3 骨物理飘带"
            onClick={() => { if (ribbonMode !== 'auto') togglePoseOption({ ribbonMode: 'auto' }); }}
          >自动</button>
          {activeView.clothChainCount > 0 && <button
            type="button"
            data-reskin-ribbon-opt="cloth-chain"
            aria-pressed={ribbonMode === 'cloth-chain'}
            disabled={panelBusy}
            title={`沿用模板自带的 ${activeView.clothChainCount} 条多骨柔体布料链，保持全动作自然甩动，不额外叠挂背饰`}
            onClick={() => { if (ribbonMode !== 'cloth-chain') togglePoseOption({ ribbonMode: 'cloth-chain' }); }}
          >模板柔体链</button>}
          {activeView.hasRibbonRig && <button
            type="button"
            data-reskin-ribbon-opt="ribbon-rig"
            aria-pressed={ribbonMode === 'ribbon-rig'}
            disabled={panelBusy}
            title={`为左右独立飘带绑定 3 骨弹簧阻尼物理骨链，在待机/跑动/攻击/受击/倒地等全动作中自动柔和甩动且贴地防穿模（${activeView.ribbonStrandCount} 条独立骨链，0 请求即时生效）`}
            onClick={() => { if (ribbonMode !== 'ribbon-rig') togglePoseOption({ ribbonMode: 'ribbon-rig' }); }}
          >物理飘带骨链</button>}
          <button
            type="button"
            data-reskin-ribbon-opt="off"
            aria-pressed={ribbonMode === 'off'}
            disabled={panelBusy}
            title="关闭额外物理飘带挂载与柔体链特殊处理"
            onClick={() => { if (ribbonMode !== 'off') togglePoseOption({ ribbonMode: 'off' }); }}
          >关闭</button>
        </div>
      </div>}
      {activeView.poseAudit && <small>本地同姿势核对：轮廓重合度 {Math.round(activeView.poseAudit.silhouetteIoU * 100)}%{poseDeviatedCount > 0 ? `，检测到 ${poseDeviatedCount} 个部件有偏离（下方点「偏离同姿势图」可一键选中）` : '，整体轮廓与同姿势图贴合良好'}。</small>}
      {(activeView.record.outputRules ?? 0) < CURRENT_OUTPUT_RULES && <button
        type="button"
        className="rs-quiet"
        data-reskin-upgrade-output
        disabled={panelBusy}
        title="用当前最新对齐与贴回规则本地重算预览和导出文件（不发付费生图请求）"
        onClick={() => edit(() => upgradeReskinRunOutput(activeView.record.runId), false, { where: 'enhance', text: '正在按最新规则本地重算贴回…' })}
      >按最新规则本地重算贴回</button>}
    </div>}
    {showWeaponSlotControls && <div className="rs-enhance-group">
      <div className="rs-enhance-label">
        <span>{activeView.weaponSlots.length > 1 ? '武器槽位（导出 Spine 生效，双持可单持或空手）' : '武器显示（导出 Spine 生效）'}</span>
      </div>
      <div className="rs-weapon-chips" role="group" aria-label="武器槽位开关">
        {activeView.weaponSlots.map((slot) => {
          const isHidden = hiddenWeaponSlotSet.has(slot.slotIndex);
          return <button key={slot.slotIndex} type="button" className="rs-weapon-chip" data-reskin-weapon-slot={slot.slotIndex} data-hidden={isHidden || undefined} aria-pressed={isHidden} disabled={panelBusy} title={isHidden ? `点击恢复显示 ${slot.label}` : `点击在预览和导出的 Spine 文件中隐藏 ${slot.label}`} onClick={() => toggleWeaponSlot(slot.slotIndex)}>
            {isHidden ? <EyeOff size={13} aria-hidden="true" /> : <Eye size={13} aria-hidden="true" />}
            <span>{activeView.weaponSlots.length > 1 ? slot.label : isHidden ? '武器已隐藏' : '隐藏武器'}</span>
            {activeView.weaponSlots.length > 1 && isHidden && <span>· 已隐藏</span>}
          </button>;
        })}
        {activeView.weaponSlots.length > 1 && <button type="button" className="rs-quiet rs-weapon-chip-all" data-reskin-weapon-all disabled={panelBusy} onClick={() => toggleAllWeaponSlots(!allWeaponsHidden)}>
          {allWeaponsHidden ? '全部显示' : '隐藏全部武器'}
        </button>}
      </div>
    </div>}
    {currentWorking?.where === 'enhance' && <p className="rs-working" role="status" data-reskin-enhance-working><LoaderCircle size={14} aria-hidden="true" />{currentWorking.text}</p>}
  </div>;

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
  const clarity = activeView && !activeView.readOnly && (activeView.canBeSharp || sharpOn) && <div className="rs-side-card rs-clarity" data-reskin-clarity>
    <div className="rs-clarity-row">
      <strong>成品清晰度</strong>
      <div className="rs-segment" role="group" aria-label="成品清晰度">
        <button type="button" aria-pressed={!sharpOn} disabled={panelBusy} onClick={() => { if (sharpOn) edit(() => setReskinSharp(activeView.record.runId, false)); }}>模板原尺寸</button>
        <button type="button" aria-pressed={sharpOn} disabled={panelBusy} onClick={() => { if (!sharpOn) edit(() => setReskinSharp(activeView.record.runId, true)); }}>2 倍清晰</button>
      </div>
    </div>
    <small>{sharpOn ? '贴图的长和宽是模板的 2 倍，骨骼、动作和在游戏里的大小都不变。' : '贴图和模板一样大，模型画的细节会丢掉一些。'}切换不花请求。</small>
  </div>;

  const panel = activeView && urls && activeView.parts.length > 0 && <RepaintPanel key={activeView.record.runId} parts={activeView.parts} thumbs={urls.thumbs} busy={panelBusy} fake={runFake}
    defaultPartMode={activeView.record.partMode ?? 'template'} hasDesign={activeView.record.design != null} hasWeaponReference={viewHasWeaponRef}
    lastRepaintCount={activeView.parts.filter((part) => part.isNew).length} costFor={costFor} previewPromptsFor={previewRepaintPromptsFor} onRepaint={repaint}
    onChooseVersion={(regionName, index) => void edit(() => chooseReskinPartVersion(activeView.record.runId, regionName, index))}
    onDownload={(regionName) => void downloadPart(regionName)} onUpload={uploadPart} onHide={hidePart}
    onExpandPart={expandPart} expanding={currentWorking?.where === 'part-widen'}
    onUndo={() => void edit(() => undoReskinRepaint(activeView.record.runId))}
    weapon={weaponFit} onWeaponMove={moveWeapon}
    onWeapon={(change) => edit(() => setReskinWeapon(activeView.record.runId, change), Boolean(imagePlaces) && change.size === undefined)}
    head={headFit}
    onHeadMove={(change) => setHeadMove((now) => (now.runId === activeView.record.runId ? { ...now, ...change } : { runId: activeView.record.runId, ...change }))}
    onHead={(change) => edit(() => setReskinHead(activeView.record.runId, change))} previewing={viewAt === 'preview'}
    repaintingRegions={isRepainting ? currentActiveGen?.regions : undefined}
    repaintProgress={isRepainting && currentActiveGen ? { active: currentActiveGen, progress: currentProgress, elapsedSec } : null}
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

  const explodedPanel = activeView && !activeView.readOnly && <ExplodedPanel exploded={activeView.exploded} hasDesign={activeView.record.design != null} hasWeapon={Boolean(activeView.record.hasWeaponReference)} busy={panelBusy} fake={runFake} errorText={explodedFailure}
    generatingState={isExplodedGenerating && currentActiveGen ? { active: currentActiveGen, progress: currentProgress, elapsedSec, onCancel: canCancel ? () => void cancelRun(selectedRunId) : undefined } : null}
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
    {early.map((entry) => <button key={entry.index} type="button" aria-pressed={entry.index === earlyIndex} disabled={panelBusy} onClick={() => setEarlyPick({ key: earlyKey, index: entry.index })}>{earlyVersionLabel(early, entry)}</button>)}
  </div>;
  const activeEarlyBlob = earlyIndex === undefined ? null : (viewAt === 'design' ? activeView?.designs.find((entry) => entry.index === earlyIndex)?.image : viewAt === 'pose' ? activeView?.poses.find((entry) => entry.index === earlyIndex)?.image : null) ?? null;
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
      })
      : null
  ), [activeView, viewAt, earlyNotes.pose, earlyRefs.pose, stepHasSeparateOriginal, exactStepBg, urls?.pose]);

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
      'reskin-mannequin-guide': activeView?.poseTemplate ?? null,
      'reskin-design-sheet': activeView?.designSheet ?? null,
      'reskin-target-character': currentRunRefBlob,
      'reskin-style-anchor': currentRunRefBlob,
      'reskin-part-reference': earlyRefs.pose,
    },
    previousOutputBySlot: urls?.pose && activeEarlyBlob ? { pose: activeEarlyBlob } : undefined,
    autoTriggerMode: urls?.pose ? ('on-note-or-manual' as const) : ('immediate' as const),
    hasRedrawIntent: Boolean(earlyNotes.pose.trim() || earlyRefs.pose),
    onOpenSettings: openSettingsDrawer,
  }), [activeView?.poseAiGuide, activeView?.poseTemplate, activeView?.designSheet, currentRunRefBlob, earlyRefs.pose, urls?.pose, activeEarlyBlob, earlyNotes.pose, openSettingsDrawer]);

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
      scope="run-history"
      compact
      defaultOpen={viewAt === 'done'}
      items={allRunSentPrompts}
      heading="本次换皮已发送的全部提示词记录"
      badge={`共 ${allRunSentPrompts.length} 次生图请求`}
    />
  );

  const renderPosePair = (liveStep: boolean) => urls && <div className="rs-pose-pair">
    <figure>{urls.poseTemplate ? <img src={urls.poseTemplate} alt="模板姿势" className="rs-zoomable" title="点击查看大图" onClick={() => openLightbox(urls.poseTemplate, '模板姿势')} /> : <p className="rs-notice">模板的图没有截下来，不影响生成。</p>}<figcaption>模板</figcaption></figure>
    <figure>
      {posePicture
        ? <div className="rs-image-frame rs-pose-frame">
          <img key={posePicture} src={posePicture} alt="同姿势图" className="rs-zoomable rs-image-reveal" title="点击查看大图" onClick={() => { if (!(liveStep && (poseGenerating || Boolean(stepVlmProgress)))) openLightbox(posePicture, '同姿势图'); }} />
          {liveStep && poseGenerating && currentActiveGen
            ? <GeneratingOverlay active={currentActiveGen} progress={currentProgress} elapsedSec={elapsedSec} onCancel={canCancel ? () => void cancelRun(selectedRunId) : undefined} onPauseAuto={currentTask?.autoAdvance ? () => reskinTaskManager.pauseAutoAdvance(selectedRunId) : undefined} />
            : liveStep && stepVlmProgress
              ? <VlmReviewingOverlay progress={stepVlmProgress} subject="同姿势图重画" />
              : null}
        </div>
        : liveStep && poseGenerating && currentActiveGen
          ? <GeneratingCanvas active={currentActiveGen} progress={currentProgress} elapsedSec={elapsedSec} className="rs-pose-generating" onCancel={canCancel ? () => void cancelRun(selectedRunId) : undefined} onPauseAuto={currentTask?.autoAdvance ? () => reskinTaskManager.pauseAutoAdvance(selectedRunId) : undefined} />
          : liveStep && stepVlmProgress
            ? <VlmReviewingCanvas progress={stepVlmProgress} subject="同姿势图" className="rs-pose-generating" />
            : <div className="rs-pose-empty">还没生成</div>}
      <figcaption>{liveStep && poseGenerating ? '同姿势图 · 正在生成中…' : liveStep && stepVlmProgress ? '同姿势图 · 视觉 AI 正在审核优化提示词…' : posePicture ? '同姿势图（纯色底用于自动抠图，进入下一步会自动去掉）' : '同姿势图'}</figcaption>
    </figure>
  </div>;

  const renderSheetTrioList = (allowDownload: boolean) => {
    if (!urls || !activeView) return null;
    const labelMap = activeView.slotLabels ?? {};
    return (
      <div className="rs-sheet-trio-list" data-reskin-sheet-trio-list>
        {urls.sheets.map((sheet, index) => {
          const rawSheet = activeView.sheets[index];
          const sheetTitle = urls.sheets.length > 1 ? `部件版 ${index + 1}` : '部件版';
          const planSlots = (sheet.plan?.slots ?? []).map((slot) => {
            const label = (labelMap[slot.regionName] ?? slot.regionName).trim();
            const zhLabel = chineseSlotLabelOf(label);
            return { ...slot, label, zhLabel };
          });
          const activeHover = hoveredSheetSlot?.sheetIndex === index ? hoveredSheetSlot : null;
          const renderSlotOverlay = (includeLabelBand: boolean) => {
            if (!sheet.plan || !planSlots.length) return null;
            return (
              <svg
                className="rs-sheet-slot-overlay"
                viewBox={`0 0 ${sheet.plan.width} ${sheet.plan.height}`}
                preserveAspectRatio="xMidYMid meet"
                aria-hidden="true"
              >
                {planSlots.map((slot) => {
                  const isActive = activeHover?.regionName === slot.regionName;
                  const topExtend = includeLabelBand ? Math.min(Math.max(0, slot.y - 1), LABEL_BAND_PX) : 3;
                  const boxX = Math.max(1, slot.x - 3);
                  const boxY = Math.max(1, slot.y - topExtend);
                  const boxW = Math.min(sheet.plan!.width - boxX - 1, slot.width + 6);
                  const boxH = Math.min(sheet.plan!.height - boxY - 1, slot.height + topExtend + 3);
                  return (
                    <rect
                      key={slot.regionName}
                      className="rs-sheet-slot-rect"
                      data-active={isActive || undefined}
                      x={boxX}
                      y={boxY}
                      width={boxW}
                      height={boxH}
                      rx={8}
                      onMouseEnter={() => setHoveredSheetSlot({
                        sheetIndex: index,
                        regionName: slot.regionName,
                        label: slot.label,
                        zhLabel: slot.zhLabel,
                      })}
                    />
                  );
                })}
              </svg>
            );
          };

          return (
            <article key={sheet.original || index} className="rs-sheet-trio-block" data-reskin-sheet-trio={index}>
              <div className="rs-sheet-trio-bar">
                <div className="rs-sheet-trio-bar-title">
                  <strong>{urls.sheets.length > 1 ? `${sheetTitle} · 三图对比` : '部件拆解与发送轮廓三图对比'}</strong>
                  <span>{planSlots.length > 0 ? `共 ${planSlots.length} 个部位槽位 · 悬停任一部件三图同步高亮，点击任意图可 100% 放大` : '点击任意图可 100% 放大查看'}</span>
                </div>
                {activeHover && (
                  <span className="rs-sheet-hover-pill" data-reskin-sheet-hover-pill>
                    <span>对照部位：</span>
                    <strong>{activeHover.zhLabel}</strong>
                    <span>{activeHover.label}</span>
                    <code>{activeHover.regionName}</code>
                  </span>
                )}
              </div>

              <div className="rs-sheet-trio">
                <figure className="rs-sheet-trio-col" data-reskin-sheet-col="template">
                  <div className="rs-sheet-col-head">
                    <span className="rs-sheet-col-num">1</span>
                    <strong>模板的原始部件图</strong>
                  </div>
                  {sheet.templateOriginal ? (
                    <div
                      className="rs-sheet-trio-media is-checker rs-zoomable"
                      title="点击放大查看模板的原始部件图"
                      onMouseLeave={() => setHoveredSheetSlot((cur) => (cur?.sheetIndex === index ? null : cur))}
                      onClick={() => openLightbox(sheet.templateOriginal, `${runFullTitle} · ${sheetTitle} · 1. 模板的原始部件图`, true)}
                    >
                      <div className="rs-sheet-trio-canvas">
                        <img src={sheet.templateOriginal} alt={`${sheetTitle} · 模板的原始部件图`} className="rs-image-reveal" />
                        {renderSlotOverlay(false)}
                      </div>
                    </div>
                  ) : (
                    <div className="rs-sheet-trio-empty">未读取到模板原始部件图</div>
                  )}
                  <figcaption className="rs-sheet-col-caption">
                    <span>原 Spine 模板各槽位原始部件（同版位 1:1 排布）</span>
                    {allowDownload && rawSheet?.templateOriginal && (
                      <button
                        type="button"
                        className="rs-quiet"
                        disabled={panelBusy}
                        onClick={() => downloadBlobFile(rawSheet.templateOriginal!, `${runFullTitle}-${sheetTitle}-1-模板原始部件图.png`)}
                      >
                        <Download size={12} />下载
                      </button>
                    )}
                  </figcaption>
                </figure>

                <figure className="rs-sheet-trio-col" data-reskin-sheet-col="pose">
                  <div className="rs-sheet-col-head">
                    <span className="rs-sheet-col-num">2</span>
                    <strong>姿势图按模板拆解后的部件图</strong>
                  </div>
                  {sheet.poseDecomposed ? (
                    <div
                      className="rs-sheet-trio-media is-checker rs-zoomable"
                      title="点击放大查看姿势图按模板部件拆解后的部件图"
                      onMouseLeave={() => setHoveredSheetSlot((cur) => (cur?.sheetIndex === index ? null : cur))}
                      onClick={() => openLightbox(sheet.poseDecomposed, `${runFullTitle} · ${sheetTitle} · 2. 姿势图按模板拆解后的部件图`, true)}
                    >
                      <div className="rs-sheet-trio-canvas">
                        <img src={sheet.poseDecomposed} alt={`${sheetTitle} · 姿势图按模板拆解后的部件图`} className="rs-image-reveal" />
                        {renderSlotOverlay(false)}
                      </div>
                    </div>
                  ) : (
                    <div className="rs-sheet-trio-empty">
                      本次未生成同姿势图，跳过姿势图拆解，右侧直接按模板部件生成纯轮廓
                    </div>
                  )}
                  <figcaption className="rs-sheet-col-caption">
                    <span>{sheet.poseDecomposed ? '皮肤同姿势图按模板部件拆解切片并补齐关节遮挡后的部件图' : '未启用同姿势图时无姿势拆解图'}</span>
                    {allowDownload && rawSheet?.poseDecomposed && (
                      <button
                        type="button"
                        className="rs-quiet"
                        disabled={panelBusy}
                        onClick={() => downloadBlobFile(rawSheet.poseDecomposed!, `${runFullTitle}-${sheetTitle}-2-姿势图拆解部件图.png`)}
                      >
                        <Download size={12} />下载
                      </button>
                    )}
                  </figcaption>
                </figure>

                <figure className="rs-sheet-trio-col is-send" data-reskin-sheet-col="ai-input">
                  <div className="rs-sheet-col-head">
                    <span className="rs-sheet-col-num is-send">3</span>
                    <strong>{runPartMode === 'free' ? '即将发送给 AI 生图的纯轮廓部件图' : '即将发送给 AI 生图的部件底图'}</strong>
                    <span className="rs-sheet-send-badge">发送给 AI</span>
                  </div>
                  <div
                    className="rs-sheet-trio-media rs-zoomable"
                    title="点击放大查看即将发送给 AI 生图的纯轮廓部件图"
                    onMouseLeave={() => setHoveredSheetSlot((cur) => (cur?.sheetIndex === index ? null : cur))}
                    onClick={() => openLightbox(sheet.original, `${runFullTitle} · ${sheetTitle} · 3. ${runPartMode === 'free' ? '即将发送给 AI 生图的纯轮廓部件图' : '即将发送给 AI 生图的部件底图'}`)}
                  >
                    <div className="rs-sheet-trio-canvas">
                      <img src={sheet.original} alt={`${sheetTitle} · 即将发送给 AI 生图的纯轮廓部件图`} className="rs-image-reveal" />
                      {renderSlotOverlay(true)}
                    </div>
                  </div>
                  <figcaption className="rs-sheet-col-caption">
                    <span>
                      {runPartMode === 'free'
                        ? (sheet.poseDecomposed
                          ? '按左图拆解后的部件进行轮廓纯色填充，并在每个轮廓上方标注对应部位'
                          : '按模板部件进行轮廓纯色填充，并在每个轮廓上方标注对应部位')
                        : '发送给生图模型上色换装的部件底图'}
                    </span>
                    {allowDownload && rawSheet?.original && (
                      <button
                        type="button"
                        className="rs-quiet"
                        disabled={panelBusy}
                        onClick={() => downloadBlobFile(rawSheet.original, `${runFullTitle}-${sheetTitle}-3-AI生图纯轮廓部件图.png`)}
                      >
                        <Download size={12} />下载
                      </button>
                    )}
                  </figcaption>
                </figure>
              </div>

              {planSlots.length > 0 && (
                <div
                  className="rs-sheet-legend"
                  aria-label="轮廓部位标注对照"
                  onMouseLeave={() => setHoveredSheetSlot((cur) => (cur?.sheetIndex === index ? null : cur))}
                >
                  <span className="rs-sheet-legend-title">部位标注对照：</span>
                  {planSlots.map((slot) => {
                    const isActive = activeHover?.regionName === slot.regionName;
                    return (
                      <button
                        key={slot.regionName}
                        type="button"
                        className="rs-sheet-legend-chip"
                        data-active={isActive || undefined}
                        title={`${slot.zhLabel} · ${slot.label}（模板部件名：${slot.regionName}）`}
                        onMouseEnter={() => setHoveredSheetSlot({
                          sheetIndex: index,
                          regionName: slot.regionName,
                          label: slot.label,
                          zhLabel: slot.zhLabel,
                        })}
                        onFocus={() => setHoveredSheetSlot({
                          sheetIndex: index,
                          regionName: slot.regionName,
                          label: slot.label,
                          zhLabel: slot.zhLabel,
                        })}
                      >
                        <strong>{slot.zhLabel}</strong>
                        <span>{slot.label}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </article>
          );
        })}
      </div>
    );
  };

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
    if (startAtDesign) return `${name}：先生成设定图，将发送 1 次生图请求，约 1 分钟${fakeTxt}${detailTxt}`;
    if (startAtPose) return `${name}：已放设定图，跳过设定图生成，直接生成同姿势图（1 次生图请求，约 1 分钟）${fakeTxt}${detailTxt}`;
    const lossTxt = plan.some((sheet) => sheet.detailLossWarning) ? '。这个模板部件很多，细节会有些损失' : '';
    return `${name}：${ownGiven.length ? `照你的${ownGiven.map((kind) => OWN_NAMES[kind]).join('和')}（不再重新生成），` : ''}先给你看部件版，确认了才发送 ${requestCountText(firstRequests!.sheets, firstRequests!.weapon)}，约 ${firstRequests!.total} 分钟${fakeTxt}${lossTxt}${detailTxt}`;
  })();

  const singleStartLabel = autoAdvance
    ? '自动直出换皮'
    : startAtDesign ? '生成设定图' : startAtPose ? '生成同姿势图' : '开始换皮';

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
                <>
                  <div className="rs-composer-body">
                    <div className="rs-composer-main">
                      <div className="rs-composer-uploads">
                        <div className="rs-picture">
                          {referenceUrl
                            ? <figure><img src={referenceUrl} alt="角色图" data-reskin-reference-preview />
                              <button type="button" className="rs-picture-remove" aria-label="移除角色图" disabled={submitting} onClick={removePicture}><X size={14} /></button></figure>
                            : <button type="button" className="rs-picture-empty" disabled={submitting} onClick={() => fileInput.current?.click()}><ImagePlus size={20} /><span>角色图</span></button>}
                          <input ref={fileInput} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传角色图" data-reskin-reference-input disabled={submitting}
                            onChange={(event) => { choosePicture(event.target.files?.[0] ?? null); event.target.value = ''; }} />
                        </div>
                        <div ref={weaponBox} className="rs-picture rs-picture-weapon" data-reskin-weapon-box
                          onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
                          onDrop={(event) => { event.preventDefault(); event.stopPropagation(); setDragging(false); if (canReshape) chooseWeaponPicture(firstImage(event.dataTransfer?.files)); }}>
                          {weaponUrl && canReshape
                            ? <figure><img src={weaponUrl} alt="武器图" data-reskin-weapon-preview />
                              <button type="button" className="rs-picture-remove" aria-label="移除武器图" disabled={submitting} onClick={removeWeaponPicture}><X size={14} /></button></figure>
                            : <button type="button" className="rs-picture-empty" disabled={submitting || !canReshape} title={template && !canReshape ? '这个模板的武器不能换形' : '不传时默认直接沿用模板原版武器'} onClick={() => weaponInput.current?.click()}><Sword size={18} /><span>武器图（可选）</span>{canReshape && <small>不传用模板武器</small>}</button>}
                          <input ref={weaponInput} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传武器图" data-reskin-weapon-input disabled={submitting || !canReshape}
                            onChange={(event) => { chooseWeaponPicture(event.target.files?.[0] ?? null); event.target.value = ''; }} />
                          {template && !canReshape && <small className="rs-picture-note">这个模板的武器不能换形</small>}
                        </div>
                      </div>
                      <div className="rs-skin-name-row">
                        <input
                          type="text"
                          maxLength={60}
                          aria-label="皮肤名称"
                          data-reskin-skin-name
                          disabled={submitting}
                          placeholder="皮肤名称（可选，如：冰霜皮肤；多套并行时方便区分）"
                          value={skinName}
                          onChange={(event) => {
                            const val = event.target.value;
                            setSkinName(val);
                            setSkinNameManual(Boolean(val.trim()));
                          }}
                        />
                      </div>
                      <div className="rs-composer-text">
                        <p className="rs-drop-hint">{effectiveReference ? '图片已放好。想强调的细节可以写在下面；提交后可直接换图或换模板继续并行。' : '拖入角色图（或直接在下方放入已有设定图/同姿势图），Ctrl+V 粘贴或点上方上传（PNG/JPG，20 MB 内）。'}</p>
                        <textarea value={prompt} disabled={submitting} maxLength={500} rows={2} aria-label="补充说明" data-reskin-prompt-input="single-composer" placeholder="补充说明（可以不填），比如：保留银灰长发和红色披帛" onChange={(event) => setPrompt(event.target.value)} />
                      </div>
                    </div>

                    <div className="rs-own-early" data-reskin-own-early>
                      <div className="rs-own-boxes">
                        {(['design', 'pose'] as const).map((kind) => <div key={kind} ref={ownBoxes[kind]} className="rs-picture rs-picture-small" data-reskin-own={kind}
                          onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); }}
                          onDrop={(event) => { event.preventDefault(); event.stopPropagation(); setDragging(false); chooseOwn(kind, firstImage(event.dataTransfer?.files)); }}>
                          {ownUrls[kind]
                            ? <figure><img src={ownUrls[kind]} alt={OWN_NAMES[kind]} data-reskin-own-preview={kind} />
                              <button type="button" className="rs-picture-remove" aria-label={`移除${OWN_NAMES[kind]}`} disabled={submitting} onClick={() => removeOwn(kind)}><X size={14} /></button></figure>
                            : <button type="button" className="rs-picture-empty" disabled={submitting} onClick={() => ownInputs[kind].current?.click()}>{kind === 'design' ? <FileImage size={16} /> : <PersonStanding size={16} />}<span>{OWN_NAMES[kind]}</span><small>可选</small></button>}
                          <input ref={ownInputs[kind]} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label={`上传${OWN_NAMES[kind]}`} data-reskin-own-input={kind} disabled={submitting}
                            onChange={(event) => { chooseOwn(kind, event.target.files?.[0] ?? null); event.target.value = ''; }} />
                        </div>)}
                      </div>
                      <p className="rs-own-hint">{own.design && own.pose
                        ? '已放设定图和同姿势图，将直接使用它们排部件版，不再重新生成（省 2 次请求）。'
                        : own.pose
                          ? '已放同姿势图，将直接使用它排部件版，不再重新生成设定图和同姿势图（省 2 次请求）。'
                          : own.design && withDesign
                            ? '已放设定图，将跳过设定图生成，直接生成同姿势图（省 1 次请求）。'
                            : own.design
                              ? '已放设定图，将直接使用它排部件版，不再重新生成。'
                              : '已有三视图（设定图）或同姿势图可直接放这里——传了就跳过对应生成，不浪费算力。'}</p>
                    </div>

                    <TemplatePicker templates={templates} deleted={deletedTemplates} selectedId={templateId} busy={submitting} loaded={library !== 'loading'} onPick={pickTemplate} onPreview={(entry) => setTemplateWindow({ preview: entry })} onUpload={openUpload} onRestore={(entry) => void bringBack(entry)} />

                    <div className="rs-composer-settings">
                      <div className="rs-composer-options">
                        {fake ? <span className="rs-model">离线模拟</span>
                          : models.length > 1 ? <select className="rs-model" aria-label="生图模型" value={modelId} disabled={submitting} onChange={(event) => pickModel(event.target.value)}>{models.map((entry) => <option key={entry.id} value={entry.id}>{models.some((other) => other.providerId !== entry.providerId) ? entry.label || entry.modelName : entry.modelName}</option>)}</select>
                            : model ? <span className="rs-model">{model.modelName}</span> : null}
                        {model && detailOptions && <label className="rs-detail" title={detailOptions.resolutions.length > 1 ? '模型画出来的图有多大。越大越清楚，也越慢、越贵' : '这个模型只有这一档'}>画质
                          <select aria-label="画质" data-reskin-resolution value={detail.resolution} disabled={submitting || detailOptions.resolutions.length < 2} onChange={(event) => pickDetail({ resolution: event.target.value as ImageResolution })}>
                            {detailOptions.resolutions.map((entry) => <option key={entry} value={entry}>{entry}（{imagePixels(model.remoteModelId, '1536x1024', entry).replace('x', '×')}）</option>)}
                          </select></label>}
                        {model && detailOptions && detailOptions.qualities.length > 0 && <label className="rs-detail" title="模型画得有多细。越高越慢、越贵">精细度
                          <select aria-label="精细度" data-reskin-quality value={detail.quality} disabled={submitting} onChange={(event) => pickDetail({ quality: event.target.value as ImageQuality })}>
                            {detailOptions.qualities.map((entry) => <option key={entry} value={entry}>{QUALITY_TEXT[entry]}</option>)}
                          </select></label>}
                        {model && !detailOptions && <span className="rs-detail-note" data-reskin-detail-note>重启一次工作台就能选画质，现在还是 1K</span>}
                        <label className="rs-design-toggle"><input type="checkbox" data-reskin-design-toggle checked={withDesign} disabled={submitting} onChange={(event) => setWithDesign(event.target.checked)} />{own.pose ? '先生成设定图和同姿势图（已上传同姿势图，将自动跳过）' : own.design ? '先生成设定图和同姿势图（已上传设定图，仅生成同姿势图，多 1 次请求）' : '先生成设定图和同姿势图（推荐，多 2 次请求）'}</label>
                        <label className="rs-design-toggle rs-auto-toggle"><input type="checkbox" data-reskin-auto-toggle checked={autoAdvance} disabled={submitting} onChange={(event) => toggleAutoAdvance(event.target.checked)} /><Zap size={13} aria-hidden="true" /><span>自动直出到贴回预览（中间免确认，跑完统一微调）</span></label>
                      </div>
                      <div className="rs-mode-row">
                        <span>部件生成方式</span>
                        <div className="rs-segment" role="group" aria-label="部件生成方式" data-reskin-part-mode>
                          <button type="button" aria-pressed={partMode === 'template'} disabled={submitting} onClick={() => setPartMode('template')}>沿用模板轮廓</button>
                          <button type="button" aria-pressed={partMode === 'free'} disabled={submitting} onClick={() => setPartMode('free')}>按三视图全新生成</button>
                        </div>
                        <small className="rs-mode-hint">{partMode === 'free'
                          ? `1:1 原槽位完整部件自由生成：按模板原姿势图对齐动作与朝向 → 每个原模板部件留足防裁切边距独立完整重画（不增删野生部件）→ 自适应外推原骨骼权重贴回全部动作。${detail.resolution === '1K' ? '（强烈建议上方画质选 2K，避免小槽位细节拥挤）' : ''}`
                          : '严格贴合模板轮廓：只换颜色、花纹和材质（头部除外），手型和衣服轮廓跟模板一致，动画最稳。'}</small>
                      </div>
                      <StylePresetBox
                        scope="single-composer"
                        presetId={stylePresetId}
                        customPrompt={customStylePrompt}
                        disabled={submitting}
                        onChangePreset={pickStylePreset}
                        onChangeCustomPrompt={changeCustomStylePrompt}
                      />
                    </div>

                    <PromptPreviewBox
                      scope="single-composer"
                      compact
                      items={composerPromptPreview.items}
                      overrides={composerOverrides}
                      onChangeOverride={updateComposerOverride}
                      reviewImages={composerReviewImages}
                      onReviewProgressChange={setComposerVlmProgress}
                      disabled={submitting}
                      heading={composerPromptPreview.immediateSend
                        ? (autoAdvance ? '自动直出各步即将发送的提示词' : '本次开始即将发送给生图模型的提示词')
                        : '排好部件版后即将发送给生图模型的提示词'}
                      emptyHint="先选择一个模板，这里会实时显示并可直接编辑即将发送给生图模型的完整中文提示词"
                    />
                  </div>

                  <div className="rs-composer-bar">
                    {composerVlmProgress ? <VlmReviewingInlineStatus progress={composerVlmProgress} /> : <p className="rs-cost">{singleCostText}</p>}
                    {needsSetup
                      ? <button type="button" className="rs-send rs-send-full" onClick={() => setSettingsOpen(true)}>先配置接口</button>
                      : <button type="button" className="rs-send rs-send-full" data-generating={submitting || undefined} disabled={!canStart || Boolean(composerVlmProgress)} onClick={() => void submitSingle()}>
                        {submitting
                          ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />正在加入队列…</>
                          : composerVlmProgress
                            ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />AI 审稿优化中，请稍候…</>
                            : <>{singleStartLabel}<ArrowUp size={16} /></>}
                      </button>}
                  </div>
                </>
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
              {revisiting === 'design' ? urls.design ? <div className="rs-design"><img src={urls.design} alt="设定图" className="rs-zoomable" title="点击查看大图" onClick={() => openLightbox(urls.design, '设定图')} /></div> : <p className="rs-notice">这次换皮没有设定图。</p>
                : revisiting === 'pose' ? renderPosePair(false)
                  : renderSheetTrioList(false)}
            </section>}

            {currentOutcome && !isCurrentGenBusy && <OutcomeBanner outcome={currentOutcome} onDismiss={() => { if (selectedRunId) reskinTaskManager.setOutcome(selectedRunId, null); }} />}

            {(currentProblem || currentNotice) && <section className="rs-status" role="status">
              {currentProblem && <div className="rs-problem" role="alert"><p>{currentProblem.text}</p>
                {currentProblem.action === 'settings' && <button type="button" className="rs-quiet" onClick={() => setSettingsOpen(true)}>去接口设置</button>}
                {currentProblem.action === 'retry' && canStart && <button type="button" className="rs-quiet" onClick={() => void submitSingle({ withDesign: false, autoAdvance: false, focusNew: true })}>重试</button>}
              </div>}
              {currentNotice && (currentNotice === RESUME_NOTICE
                ? <p className="rs-notice rs-notice-live"><LoaderCircle size={14} className="rs-spin" aria-hidden="true" /><span>{currentNotice}</span></p>
                : <p className="rs-notice">{currentNotice}</p>)}
            </section>}

            {!showView && isCurrentGenBusy && currentActiveGen && <GeneratingStage active={currentActiveGen} progress={currentProgress} elapsedSec={elapsedSec} inputSheets={currentActiveGen.kind === 'generate' ? urls?.sheets : undefined} activePrompts={liveGeneratingPrompts} onCancel={canCancel ? () => void cancelRun(selectedRunId) : undefined} onPauseAuto={currentTask?.autoAdvance ? () => reskinTaskManager.pauseAutoAdvance(selectedRunId) : undefined} />}

            {showView && activeView && urls && viewAt === 'design' && <section className="rs-step-stack" data-reskin-step="design" aria-label="设定图">
              <div className="rs-stage-card">
                <header className="rs-stage-head">
                  <div className="rs-stage-title-row">
                    <h2 className="rs-step-title">{runName} · 设定图</h2>
                    {renderSkinBadge(activeView.record)}
                  </div>
                  <small>{designGenerating ? `正在生成新的设定图${activeModelSuffix} · 已用时 ${formatClock(elapsedSec)}` : stepVlmProgress ? '视觉 AI 正在看图审核优化重画提示词，完成后自动解锁重画按钮' : '确认三视图造型后再生成同姿势图'}</small>
                </header>
                {urls.design && earlyFailure(activeView.record, 'design') && <p className="rs-notice" role="status">这次没画成：{earlyFailure(activeView.record, 'design')}下面是上一张设定图，可以再画一次。</p>}
                <div className="rs-design rs-image-frame">{earlyUrl
                  ? <>
                    <img key={earlyUrl} src={earlyUrl} alt="设定图" className="rs-zoomable rs-image-reveal" title="点击查看大图" onClick={() => { if (!designGenerating && !stepVlmProgress) openLightbox(earlyUrl, `${runFullTitle} · 设定图`); }} />
                    {designGenerating && currentActiveGen
                      ? <GeneratingOverlay active={currentActiveGen} progress={currentProgress} elapsedSec={elapsedSec} onCancel={canCancel ? () => void cancelRun(selectedRunId) : undefined} onPauseAuto={currentTask?.autoAdvance ? () => reskinTaskManager.pauseAutoAdvance(selectedRunId) : undefined} />
                      : stepVlmProgress
                        ? <VlmReviewingOverlay progress={stepVlmProgress} subject="设定图重画" />
                        : null}
                  </>
                  : designGenerating && currentActiveGen
                    ? <GeneratingCanvas active={currentActiveGen} progress={currentProgress} elapsedSec={elapsedSec} className="rs-gen-design-slot" onCancel={canCancel ? () => void cancelRun(selectedRunId) : undefined} onPauseAuto={currentTask?.autoAdvance ? () => reskinTaskManager.pauseAutoAdvance(selectedRunId) : undefined} />
                    : stepVlmProgress
                      ? <VlmReviewingCanvas progress={stepVlmProgress} subject="设定图" className="rs-gen-design-slot" />
                      : <p className="rs-notice">设定图没有画成{earlyFailure(activeView.record, 'design') ? `：${earlyFailure(activeView.record, 'design')}` : '。'}可以再画一次，或者返回修改。</p>}</div>
              </div>
              <div className="rs-side-card rs-stack-controls"
                onPaste={(event) => {
                  const file = firstImage(event.clipboardData?.files);
                  if (!file || panelBusy) return;
                  event.preventDefault(); event.nativeEvent.stopPropagation(); chooseEarlyRef('design', file);
                }}>
                <div className="rs-section-head">
                  <strong>设定图调整</strong>
                  {earlyChoice || <small>不满意可补充说明或上传参考图重画，也可以直接替换</small>}
                </div>
                {renderActiveRunStyleBox('run-design')}
                <div className="rs-repaint-note">
                  <textarea value={earlyNotes.design} disabled={panelBusy} maxLength={300} rows={2} aria-label="设定图修改要求" data-reskin-prompt-input="step-design" placeholder={activeView.record.hasWeaponReference ? '修改要求（可以不填），比如：袖子更宽，手里拿的是毛笔' : '修改要求（可以不填），比如：袖子更宽，发饰改成银色'} onChange={(event) => setEarlyNotes((notes) => ({ ...notes, design: event.target.value }))} />
                  <div className="rs-part-reference" data-dragging={earlyRefDragging === 'design' || undefined}
                    onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); if (!panelBusy) setEarlyRefDragging('design'); }}
                    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setEarlyRefDragging((cur) => (cur === 'design' ? null : cur)); }}
                    onDrop={(event) => { event.preventDefault(); event.stopPropagation(); setEarlyRefDragging(null); chooseEarlyRef('design', firstImage(event.dataTransfer?.files)); }}>
                    {earlyRefUrls.design
                      ? <figure><img src={earlyRefUrls.design} alt="设定图参考图" data-reskin-design-reference-preview />
                        <button type="button" className="rs-picture-remove" aria-label="移除设定图参考图" disabled={panelBusy} onClick={() => clearEarlyRef('design')}><X size={14} /></button></figure>
                      : <button type="button" className="rs-quiet" data-reskin-design-reference disabled={panelBusy} onClick={() => earlyRefInputs.design.current?.click()}><ImagePlus size={15} />参考图（可选）</button>}
                    <input ref={earlyRefInputs.design} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传设定图参考图" data-reskin-design-reference-input disabled={panelBusy}
                      onChange={(event) => { chooseEarlyRef('design', event.target.files?.[0] ?? null); event.target.value = ''; }} />
                    <small>只对这次重画生效，可上传服饰、武器、发型或细节参考图（支持拖入或 Ctrl+V 粘贴）。</small>
                  </div>
                </div>
                {designUpcomingPrompt && (
                  <PromptPreviewBox
                    scope="step-design"
                    items={[designUpcomingPrompt]}
                    sentItems={designSentPrompts}
                    overrides={runDraftPrompts}
                    onChangeOverride={updateRunDraftPrompt}
                    reviewImages={designReviewImages}
                    onReviewProgressChange={setStepVlmProgress}
                    disabled={panelBusy}
                    heading="再画一次 · 即将发送给生图模型的提示词"
                    sentTabLabel="当前设定图已发送"
                  />
                )}
                <div className="rs-step-actions rs-stack-actions">
                  {hasGenerated
                    ? <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => jumpToStep(hasCompletedOnce ? 'done' : 'preview')}><Undo2 size={15} />{hasCompletedOnce ? '返回完成页' : '返回预览'}</button>
                    : <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => void backToComposer()}><Undo2 size={15} />返回修改</button>}
                  <button type="button" className="rs-quiet" data-generating={designGenerating || undefined} disabled={panelBusy || Boolean(stepVlmProgress)} onClick={() => void drawEarly('design')}>
                    {designGenerating
                      ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />正在生成…</>
                      : stepVlmProgress
                        ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />AI 审稿中…</>
                        : <><RotateCcw size={15} />再画一次</>}
                  </button>
                  <button type="button" className="rs-quiet" data-reskin-design-replace disabled={panelBusy} title="直接上传本地设定图（不发请求，可随时切回之前版本）" onClick={() => earlyReplaceInputs.design.current?.click()}>
                    <Upload size={15} />直接替换
                  </button>
                  <input ref={earlyReplaceInputs.design} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传替换设定图" data-reskin-design-replace-input disabled={panelBusy}
                    onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) replaceEarly('design', file); }} />
                  {activeEarlyBlob && <button type="button" className="rs-quiet" data-reskin-design-download disabled={panelBusy} title="下载当前设定图，可在外部改好后再直接替换" onClick={() => downloadBlobFile(activeEarlyBlob, `${runFullTitle}-设定图.png`)}>
                    <Download size={15} />下载设定图
                  </button>}
                  {stepVlmProgress ? <VlmReviewingInlineStatus progress={stepVlmProgress} /> : <p className="rs-cost">再画一次将发送 1 次生图请求，约 1 分钟；直接替换不发请求{fakeSuffix}</p>}
                  {earlyUrl && <button type="button" className="rs-quiet" data-reskin-auto-continue disabled={panelBusy || Boolean(stepVlmProgress)} title="从当前设定图起自动推进同姿势图、部件版与贴回" onClick={startAutoContinue}><Zap size={14} />自动直出后续</button>}
                  <button type="button" className="rs-send" disabled={panelBusy || !earlyUrl || Boolean(stepVlmProgress)} onClick={() => void edit(() => acceptDesign(activeView.record.runId, earlyIndex))}>满意，下一步<ArrowRight size={16} /></button>
                </div>
              </div>
            </section>}

            {showView && activeView && urls && viewAt === 'pose' && <section className="rs-step-stack" data-reskin-step="pose" aria-label="同姿势图">
              <div className="rs-stage-card">
                <header className="rs-stage-head">
                  <div className="rs-stage-title-row">
                    <h2 className="rs-step-title">{runName} · 同姿势图</h2>
                    {renderSkinBadge(activeView.record)}
                  </div>
                  <small>{poseGenerating ? `正在生成同姿势图${activeModelSuffix} · 已用时 ${formatClock(elapsedSec)}` : stepVlmProgress ? '视觉 AI 正在看图审核优化提示词，完成后自动解锁生图按钮' : '左右对比模板姿势与生成角色'}</small>
                </header>
                {earlyFailure(activeView.record, 'pose') && <p className="rs-notice" role="status">这次没画成：{earlyFailure(activeView.record, 'pose')}{urls.pose ? '下面是上一张同姿势图，可以再画一次。' : '可以再画一次。'}</p>}
                {renderPosePair(true)}
              </div>
              <div className="rs-side-card rs-stack-controls"
                onPaste={(event) => {
                  const file = firstImage(event.clipboardData?.files);
                  if (!file || panelBusy) return;
                  event.preventDefault(); event.nativeEvent.stopPropagation(); chooseEarlyRef('pose', file);
                }}>
                <div className="rs-section-head">
                  <strong>同姿势图核对</strong>
                  {earlyChoice || <small>{urls.pose ? '满意后每个部件都会照右边这张图来画' : '生成和模板同姿势的角色图，手里不画武器；也可直接上传替换'}</small>}
                </div>
                {renderActiveRunStyleBox('run-pose')}
                {urls.pose && earlyIndex !== undefined && <div className="rs-pose-head is-inline">
                  <button type="button" className="rs-quiet" data-reskin-turn-head aria-pressed={Boolean(poseHead?.turn)} disabled={panelBusy} onClick={() => void edit(() => turnPoseHead(activeView.record.runId, earlyIndex, !poseHead?.turn))}><FlipHorizontal2 size={15} />头左右翻转</button>
                  <small>{poseHeadText(poseHead)}</small>
                </div>}
                <p className="rs-pose-hint">{urls.pose ? '对比一下姿势、脸和衣服。满意后，每个部件都会照右边这张图来画。' : activeView.record.hasWeaponReference ? '把设定图里的角色画成和模板一样的姿势，方便对比，后面的部件也照它来画。手里不画武器，武器在后面的步骤里按武器图画。' : '把设定图里的角色画成和模板一样的姿势，方便对比，后面的部件也照它来画。手里不画武器，默认沿用模板原版武器。'}</p>
                <div className="rs-repaint-note">
                  <textarea value={earlyNotes.pose} disabled={panelBusy} maxLength={300} rows={2} aria-label="同姿势图修改要求" data-reskin-prompt-input="step-pose" placeholder="修改要求（可以不填），比如：表情改成微笑、手画成爪子、保留腰间红符牌" onChange={(event) => setEarlyNotes((notes) => ({ ...notes, pose: event.target.value }))} />
                  <div className="rs-part-reference" data-dragging={earlyRefDragging === 'pose' || undefined}
                    onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); if (!panelBusy) setEarlyRefDragging('pose'); }}
                    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setEarlyRefDragging((cur) => (cur === 'pose' ? null : cur)); }}
                    onDrop={(event) => { event.preventDefault(); event.stopPropagation(); setEarlyRefDragging(null); chooseEarlyRef('pose', firstImage(event.dataTransfer?.files)); }}>
                    {earlyRefUrls.pose
                      ? <figure><img src={earlyRefUrls.pose} alt="同姿势图参考图" data-reskin-pose-reference-preview />
                        <button type="button" className="rs-picture-remove" aria-label="移除同姿势图参考图" disabled={panelBusy} onClick={() => clearEarlyRef('pose')}><X size={14} /></button></figure>
                      : <button type="button" className="rs-quiet" data-reskin-pose-reference disabled={panelBusy} onClick={() => earlyRefInputs.pose.current?.click()}><ImagePlus size={15} />参考图（可选）</button>}
                    <input ref={earlyRefInputs.pose} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传同姿势图参考图" data-reskin-pose-reference-input disabled={panelBusy}
                      onChange={(event) => { chooseEarlyRef('pose', event.target.files?.[0] ?? null); event.target.value = ''; }} />
                    <small>只对这次生成/重画生效，可上传服饰、脸部或细节参考图（支持拖入或 Ctrl+V 粘贴）。</small>
                  </div>
                </div>
                {currentWorking?.where === 'pose' && <p className="rs-working" role="status" data-reskin-working><LoaderCircle size={14} aria-hidden="true" />{currentWorking.text}</p>}
                {poseUpcomingPrompt && (
                  <PromptPreviewBox
                    scope="step-pose"
                    items={[poseUpcomingPrompt]}
                    sentItems={poseSentPrompts}
                    overrides={runDraftPrompts}
                    onChangeOverride={updateRunDraftPrompt}
                    reviewImages={poseReviewImages}
                    onReviewProgressChange={setStepVlmProgress}
                    disabled={panelBusy}
                    heading={urls.pose ? '再画一次 · 即将发送给生图模型的提示词' : '生成同姿势图 · 即将发送给生图模型的提示词'}
                    sentTabLabel="当前同姿势图已发送"
                  />
                )}
                <div className="rs-step-actions rs-stack-actions">
                  {hasRequest('design')
                    ? <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => void edit(() => (hasGenerated ? setReskinCheckpoint(activeView.record.runId, 'design') : backToDesign(activeView.record.runId)))}><Undo2 size={15} />返回设定图</button>
                    : hasGenerated
                      ? <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => jumpToStep(hasCompletedOnce ? 'done' : 'preview')}><Undo2 size={15} />{hasCompletedOnce ? '返回完成页' : '返回预览'}</button>
                      : null}
                  {urls.pose && <button type="button" className="rs-quiet" data-generating={poseGenerating || undefined} disabled={panelBusy || Boolean(stepVlmProgress)} onClick={() => void drawEarly('pose')}>
                    {poseGenerating
                      ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />正在生成…</>
                      : stepVlmProgress
                        ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />AI 审稿中…</>
                        : <><RotateCcw size={15} />再画一次</>}
                  </button>}
                  <button type="button" className="rs-quiet" data-reskin-pose-replace disabled={panelBusy} title="直接上传本地同姿势图（不发请求，需与模板同姿势，可随时切回之前版本）" onClick={() => earlyReplaceInputs.pose.current?.click()}>
                    <Upload size={15} />直接替换
                  </button>
                  <input ref={earlyReplaceInputs.pose} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label="上传替换同姿势图" data-reskin-pose-replace-input disabled={panelBusy}
                    onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) replaceEarly('pose', file); }} />
                  {activeEarlyBlob && <button type="button" className="rs-quiet" data-reskin-pose-download disabled={panelBusy} title="下载当前同姿势图，可在外部改好后再直接替换" onClick={() => downloadBlobFile(activeEarlyBlob, `${runFullTitle}-同姿势图.png`)}>
                    <Download size={15} />下载当前图
                  </button>}
                  {stepVlmProgress ? <VlmReviewingInlineStatus progress={stepVlmProgress} /> : <p className="rs-cost">{urls.pose ? '再画一次将发送' : '将发送'} 1 次生图请求，约 1 分钟；直接替换不发请求{fakeSuffix}</p>}
                  {!urls.pose && <button type="button" className="rs-send" data-generating={poseGenerating || undefined} disabled={panelBusy || Boolean(stepVlmProgress)} onClick={() => void drawEarly('pose')}>
                    {poseGenerating
                      ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />正在生成…</>
                      : stepVlmProgress
                        ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />AI 审稿中，请稍候…</>
                        : <>生成同姿势图<ArrowRight size={16} /></>}
                  </button>}
                  {earlyUrl && <button type="button" className="rs-quiet" data-reskin-auto-continue disabled={panelBusy || Boolean(stepVlmProgress)} title="自动排部件版、生成全部部件并进入贴回预览" onClick={startAutoContinue}><Zap size={14} />自动直出后续</button>}
                  <button type="button" className="rs-send" disabled={panelBusy || !earlyUrl || Boolean(stepVlmProgress)} onClick={() => void edit(() => acceptPose(activeView.record.runId, earlyIndex), false, { where: 'pose', text: '正在照同姿势图算衣服加宽，排部件版，要几秒…' })}>
                    {currentWorking?.where === 'pose' ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />正在整理…</> : <>满意，下一步<ArrowRight size={16} /></>}
                  </button>
                </div>
              </div>
            </section>}

            {showView && activeView && urls && viewAt === 'sheets' && <section className="rs-step-stack" data-reskin-step="sheets" aria-label="第 1 步：部件版">
              <div className="rs-stage-card" data-working={(currentWorking?.where === 'widen' || currentWorking?.where === 'mode') || undefined}>
                <header className="rs-stage-head">
                  <div className="rs-stage-title-row">
                    <h2 className="rs-step-title">{runName} · 部件版</h2>
                    {renderSkinBadge(activeView.record)}
                  </div>
                  <small>{currentWorking?.where === 'widen' || currentWorking?.where === 'mode' ? currentWorking.text : stepVlmProgress ? '视觉 AI 正在逐张审核优化部件版提示词，完成后自动解锁开始生成按钮' : !activeView.record.hasWeaponReference && viewHasTemplateWeapons ? `将重画 ${redrawnCount} 个部件，武器、特效和坐骑保持原样` : `将重画 ${redrawnCount} 个部件，特效和坐骑保持原样`}</small>
                </header>
                {stepVlmProgress && <VlmReviewingStageBanner progress={stepVlmProgress} subject="部件版" />}
                {renderSheetTrioList(true)}
              </div>
              <div className="rs-side-card rs-step-text rs-stack-controls">
                <div className="rs-section-head"><strong>生成设置</strong></div>
                {renderActiveRunStyleBox('run-sheets')}
                {canChangeWiden && <div className="rs-mode-row">
                  <span>部件生成方式</span>
                  <div className="rs-segment" role="group" aria-label="部件生成方式" data-reskin-step-part-mode>
                    <button type="button" aria-pressed={runPartMode === 'template'} disabled={panelBusy} onClick={() => { if (runPartMode !== 'template') { reskinTaskManager.clearDraftPrompts(activeView.record.runId); edit(() => setReskinPartMode(activeView.record.runId, 'template'), false, { where: 'mode', text: '正在切回沿用模板轮廓，重新排部件版…' }); } }}>沿用模板轮廓</button>
                    <button type="button" aria-pressed={runPartMode === 'free'} disabled={panelBusy} onClick={() => { if (runPartMode !== 'free') { reskinTaskManager.clearDraftPrompts(activeView.record.runId); edit(() => setReskinPartMode(activeView.record.runId, 'free'), false, { where: 'mode', text: '正在切换为按三视图全新生成，重新排部件版…' }); } }}>按三视图全新生成</button>
                  </div>
                  {currentWorking?.where === 'mode' && <p className="rs-working" role="status" data-reskin-working><LoaderCircle size={14} aria-hidden="true" />{currentWorking.text}</p>}
                </div>}
                {runPartMode === 'free' && activeView.record.dualDomain
                  ? <p className="rs-mode-hint">历史双域记录：共 {activeView.record.sheetCount} 张双域画布。</p>
                  : runPartMode === 'free' && <p className="rs-mode-hint">1:1 姿势拆解纯轮廓模式：{activeView.record.pose != null ? '已将已确认的皮肤同姿势图按模板骨骼部件拆解切片，' : ''}全部 {redrawnCount} 个槽位均按拆解后的部件转为纯色轮廓并在上方标注对应部位（不含旧模板花纹、不预印局部彩图），AI 将参照同姿势图与三视图完整重画每个部件并沿用原模板骨骼与多骨柔体链动作。{activeView.record.design == null ? '本次没有设定图，将直接照角色图/同姿势图生成。' : ''}</p>}
                {runPartMode === 'free' && activeView.record.pose != null && activeView.clothChainCount > 0 && <p className="rs-cloth-chain-note" data-reskin-cloth-chain-note>已识别模板自带 {activeView.clothChainCount} 条柔体布料链，飘带/衣摆将按完整件重画并沿用全动作甩动。</p>}
                {runPartMode === 'free' && !activeView.record.dualDomain && canChangeWiden && (
                  <SlotAlignmentCard
                    plan={activeView.record.slotAlignment}
                    slots={activeView.alignmentSlots}
                    disabled={panelBusy}
                    vlmBusy={currentWorking?.where === 'widen' && currentWorking.text.includes('视觉')}
                    onUpdatePlan={(patch) => {
                      const targetRunId = activeView.record.runId;
                      reskinTaskManager.clearDraftPrompts(targetRunId);
                      edit(
                        () => updateReskinSlotAlignment(targetRunId, patch),
                        false,
                        { where: 'widen', text: '正在按对齐调整重新排布纯轮廓部件版与提示词…' },
                      );
                    }}
                    onRunVlm={(opts) => {
                      const targetRunId = activeView.record.runId;
                      reskinTaskManager.clearDraftPrompts(targetRunId);
                      edit(
                        () => rerunReskinVlmSlotAlignment(targetRunId, opts),
                        false,
                        { where: 'widen', text: '正在调用视觉模型对比新皮肤与模板槽位结构…' },
                      );
                    }}
                  />
                )}
                {runPartMode === 'free' && Boolean(activeView.record.autoHiddenRegions?.length) && <p className="rs-auto-hidden-note" data-reskin-auto-hidden-note>已自动跳过同姿势图中不存在的 {activeView.record.autoHiddenRegions!.length} 个多余模板件（{activeView.record.autoHiddenRegions!.join('、')}），生成后将自动隐藏，可随时一键恢复或重画。</p>}
                {Boolean(widen?.heads?.length) && <p className="rs-widen-none">{runPartMode === 'free' ? '头部轮廓已按同姿势图的实际发型与头饰提取拆解，不受旧模板头部轮廓限制。' : '头部已经换成同姿势图里的样子，发型不受模板轮廓限制。'}</p>}
                {runPartMode !== 'free' && widenChoice && (canChangeWiden || widenOn) && <div className="rs-widen" data-reskin-widen={widenChoice}>
                  {canChangeWiden && <label className="rs-design-toggle"><input type="checkbox" data-reskin-widen-toggle checked={widenOn} disabled={panelBusy} onChange={(event) => changeWiden({ enabled: event.target.checked })} />{widenChoice === 'pose' ? '衣服跟着变宽' : '衣服加宽'}</label>}
                  {canChangeWiden && <label className="rs-growth" title={widenChoice === 'pose' ? '照同姿势图加宽时，每个部件最多往外长出自身大小的百分之几' : '每个衣服部件四周往外长出自身大小的百分之几'}>{widenChoice === 'pose' ? '最多扩展' : '扩展'}
                    <input type="text" inputMode="numeric" aria-label="扩展比例" data-reskin-growth value={growthText} disabled={panelBusy} maxLength={4}
                      onChange={(event) => setGrowthDraft({ key: growthKey, text: event.target.value })} onKeyDown={(event) => { if (event.key === 'Enter' && growthText !== String(growthPercent) && typedGrowth() !== null) changeWiden({}); }} />%
                    {growthText !== String(growthPercent) && <button type="button" className="rs-quiet" data-reskin-growth-apply disabled={panelBusy || typedGrowth() === null} onClick={() => changeWiden({})}>应用</button>}
                  </label>}
                  <small>{widenText}</small>
                  {currentWorking?.where === 'widen' && <p className="rs-working" role="status" data-reskin-working><LoaderCircle size={14} aria-hidden="true" />{currentWorking.text}</p>}
                </div>}
                {runPartMode !== 'free' && widen && !widenChoice && widen.reason !== 'ok' && <p className="rs-widen-none">{WIDEN_TEXT[widen.reason]}</p>}
                <PromptPreviewBox
                  scope="step-sheets"
                  items={sheetsUpcomingPrompts}
                  sentItems={allRunSentPrompts}
                  overrides={runDraftPrompts}
                  onChangeOverride={updateRunDraftPrompt}
                  reviewImages={sheetsReviewImages}
                  onReviewProgressChange={setStepVlmProgress}
                  disabled={panelBusy}
                  heading={sheetsNeedRegenerate ? '重新生成部件版 · 即将发送给生图模型的提示词' : '开始生成部件版 · 即将发送给生图模型的提示词'}
                  sentTabLabel="前序步骤已发送"
                />
                <div className="rs-step-actions rs-stack-actions">
                  {canReturnToPose
                    ? <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => void edit(() => (hasGenerated ? setReskinCheckpoint(activeView.record.runId, 'pose') : backToPose(activeView.record.runId)))}><Undo2 size={15} />返回同姿势图</button>
                    : hasGenerated && hasRequest('design')
                      ? <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => jumpToStep('design')}><Undo2 size={15} />返回设定图</button>
                      : hasGenerated
                        ? <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => jumpToStep(hasCompletedOnce ? 'done' : 'preview')}><Undo2 size={15} />{hasCompletedOnce ? '返回完成页' : '返回预览'}</button>
                        : <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => void backToComposer()}><Undo2 size={15} />返回修改</button>}
                  {stepVlmProgress
                    ? <VlmReviewingInlineStatus progress={stepVlmProgress} />
                    : <p className="rs-cost">{sheetsNeedRegenerate
                      ? `当前部件版已生成；点「重新生成」将发送 ${requestCountText(regenerateSheetsCount, regenerateWeaponsCount)}，约 ${regenerateSheetsCount + regenerateWeaponsCount} 分钟（旧版本会保留）${fakeSuffix}`
                      : `将发送 ${requestCountText(pendingSheets, pendingWeapons)}，约 ${pendingSheets + pendingWeapons} 分钟${fakeSuffix}`}</p>}
                  {needsSetup && !activeView.record.fake
                    ? <button type="button" className="rs-send" onClick={() => setSettingsOpen(true)}>先配置接口</button>
                    : sheetsNeedRegenerate
                      ? <>
                        <button type="button" className="rs-quiet" disabled={panelBusy || Boolean(stepVlmProgress)} onClick={() => void generate()}>
                          {stepVlmProgress ? <><LoaderCircle size={15} className="rs-spin" aria-hidden="true" />AI 审稿中…</> : <><RotateCcw size={15} />重新生成</>}
                        </button>
                        <button type="button" className="rs-send" disabled={panelBusy || Boolean(stepVlmProgress)} onClick={() => jumpToStep('generated')}>查看当前结果<ArrowRight size={16} /></button>
                      </>
                      : <>
                        <button type="button" className="rs-quiet" data-reskin-auto-continue disabled={panelBusy || Boolean(stepVlmProgress)} title="生成完成后直接进入贴回预览" onClick={startAutoContinue}><Zap size={14} />直出到预览</button>
                        <button type="button" className="rs-send" disabled={panelBusy || Boolean(stepVlmProgress)} onClick={() => void generate()}>
                          {stepVlmProgress
                            ? <><LoaderCircle size={16} className="rs-spin" aria-hidden="true" />AI 审稿中{stepVlmProgress.totalCount > 1 ? `（${Math.min(stepVlmProgress.totalCount, stepVlmProgress.doneCount + 1)}/${stepVlmProgress.totalCount}）` : ''}…</>
                            : <>{hasGenerated ? '重新生成' : '开始生成'}<ArrowRight size={16} /></>}
                        </button>
                      </>}
                </div>
              </div>
            </section>}

            {showView && activeView && urls && viewAt === 'generated' && <section className="rs-split" data-reskin-step="generated" aria-label="第 2 步：生成">
              <div className="rs-split-stage">
                <header className="rs-stage-head">
                  <div className="rs-stage-title-row">
                    <h2 className="rs-step-title">{runName}</h2>
                    {renderSkinBadge(activeView.record)}
                  </div>
                  <small>{isRepainting ? `正在重画选中的部件${activeModelSuffix} · 已用时 ${formatClock(elapsedSec)}` : '对照输入底图与当前结果，在右侧挑选需局部重画的部件'}</small>
                </header>
                <div className="rs-sheet-pairs">{urls.sheets.map((sheet, index) => {
                  const effectiveTab = generatedRefTab === 'pose' && !sheet.poseDecomposed
                    ? 'ai'
                    : generatedRefTab === 'template' && !sheet.templateOriginal
                      ? 'ai'
                      : generatedRefTab;
                  const leftSrc = effectiveTab === 'pose'
                    ? sheet.poseDecomposed
                    : effectiveTab === 'template'
                      ? sheet.templateOriginal
                      : sheet.original;
                  const leftTitle = effectiveTab === 'pose'
                    ? '姿势图拆解部件图'
                    : effectiveTab === 'template'
                      ? '模板原始部件图'
                      : 'AI 纯轮廓底图';
                  const leftTransparent = effectiveTab !== 'ai';
                  return <div key={sheet.original || index} className="rs-sheet-pair">
                  <figure>
                    <div className={`rs-image-frame rs-gen-ref-frame${leftTransparent ? ' is-checker' : ''}`}>
                      <img src={leftSrc} alt={`部件版 ${index + 1} ${leftTitle}`} className="rs-zoomable" title="点击查看大图" onClick={() => openLightbox(leftSrc, `部件版 ${index + 1} · ${leftTitle}`, leftTransparent)} />
                    </div>
                    <figcaption className="rs-sheet-caption">
                      <span>{leftTitle}</span>
                      {(sheet.poseDecomposed || sheet.templateOriginal) && (
                        <span className="rs-sheet-ref-tabs" role="group" aria-label="左侧对照底图切换">
                          <button type="button" className="rs-quiet" aria-pressed={effectiveTab === 'ai'} onClick={() => setGeneratedRefTab('ai')}>纯轮廓底图</button>
                          {sheet.poseDecomposed && <button type="button" className="rs-quiet" aria-pressed={effectiveTab === 'pose'} onClick={() => setGeneratedRefTab('pose')}>姿势拆解图</button>}
                          {sheet.templateOriginal && <button type="button" className="rs-quiet" aria-pressed={effectiveTab === 'template'} onClick={() => setGeneratedRefTab('template')}>模板原部件</button>}
                        </span>
                      )}
                    </figcaption>
                  </figure>
                  <figure>
                    <div className="rs-image-frame">
                      <img key={sheet.current} src={sheet.current} alt={`部件版 ${index + 1} 当前结果`} className="rs-zoomable rs-image-reveal" title="点击查看大图" onClick={() => { if (!isRepainting) openLightbox(sheet.current, `部件版 ${index + 1} · 当前结果`); }} />
                      {isRepainting && currentActiveGen && <GeneratingOverlay active={currentActiveGen} progress={currentProgress} elapsedSec={elapsedSec} compact onCancel={canCancel ? () => void cancelRun(selectedRunId) : undefined} />}
                    </div>
                    <figcaption className="rs-sheet-caption">
                      <span>{isRepainting ? '当前结果 · 正在重画中…' : '当前结果'}</span>
                      {!activeView.readOnly && activeView.sheets[index]?.current && <span className="rs-sheet-caption-actions">
                        <button type="button" className="rs-quiet" aria-label={`下载部件版 ${index + 1} 当前结果`} disabled={panelBusy} onClick={() => downloadBlobFile(activeView.sheets[index].current!, `${runFullTitle}-部件版${index + 1}-当前结果.png`)}><Download size={13} />下载</button>
                        <button type="button" className="rs-quiet" data-reskin-sheet-replace={index} aria-label={`直接替换部件版 ${index + 1}`} disabled={panelBusy} title="在外部改好整张部件版后直接上传替换（不发请求，可随时撤销）" onClick={() => sheetReplaceInputs.current[index]?.click()}><Upload size={13} />直接替换整张</button>
                        <input ref={(element) => { sheetReplaceInputs.current[index] = element; }} className="rs-file" type="file" accept="image/png,image/jpeg,image/webp" tabIndex={-1} aria-label={`上传替换部件版 ${index + 1}`} data-reskin-sheet-replace-input={index} disabled={panelBusy}
                          onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) replaceSheet(index, file); }} />
                      </span>}
                    </figcaption>
                  </figure>
                </div>;
                })}</div>
              </div>
              <div className="rs-split-side">
                {renderActiveRunStyleBox('run-generated')}
                {panel}
                {explodedPanel}
                {runHistoryPromptsBox}
                <div className="rs-sticky-dock"><div className="rs-step-actions rs-sticky-actions">
                  {!activeView.readOnly && <button type="button" className="rs-quiet" disabled={panelBusy} onClick={() => jumpToStep('sheets')}><Undo2 size={15} />返回上一步</button>}
                  <div className="rs-spacer" />
                  <button type="button" className="rs-send" disabled={panelBusy} onClick={() => void edit(() => setReskinCheckpoint(activeView.record.runId, 'preview'))}>满意，下一步<ArrowRight size={16} /></button>
                </div></div>
              </div>
            </section>}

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

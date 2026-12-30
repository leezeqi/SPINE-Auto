// Centralized multi-task coordinator for parallel reskin runs (Plan A + Plan B):
// - Tracks per-run live progress, queued status, local edits, outcomes, problems, and background alerts.
// - Decouples background execution from whichever run is currently open on screen.
// - Orchestrates optional auto-advance pipelines (design -> pose -> sheets -> preview) with safe manual handoff.

import type { StaticTemplate } from '../template-index/staticTemplateContracts';
import type {
  ReskinCompanionPolicy,
  ReskinPartMode,
  ReskinRunRecord,
  ReskinSharedLrPolicy,
  ReskinWeaponPolicy,
  UserReskinConfig,
} from './core/contracts.ts';
import type { ReskinStylePresetId } from './core/stylePresets.ts';
import { executeAutoAdvancePipeline, type AutoAdvanceDeps } from './core/autoAdvance.ts';
export { executeAutoAdvancePipeline, type AutoAdvanceDeps };
import {
  atOf, describeGenerationModel, earlyFailure, ERROR_TEXT, formatDurationCompact, inferPendingRunTaskSummary, problemFor, RESUME_NOTICE, runDisplayLabel, weaponNoticeOf,
  type ReskinAt, type ReskinProblem,
} from './messages';
import {
  acceptDesign, acceptPose, cancelReskinRun, deleteReskinRun, drawPose, generateDesign, generateExplodedSheet,
  generateReskinRun, prepareReskinRun, redrawDesign, repaintReskinParts, resumePendingRuns, savePoseVisualAudit, setReskinCheckpoint,
  setReskinMeta, type ReskinModelChoice, type ReskinServiceDeps, type ReskinStage,
} from './runner';
import { switchRunCompanionsToHarmonize } from './runner/generation.ts';
export { switchRunCompanionsToHarmonize };
import { companionTemplateGuideOf, guideNoWeaponOf, protagonistTemplateGuideOf } from './runner/capture.ts';
import { templateDnaOf } from './runner/rigPrep.ts';
import { poseBlob } from './runner/state.ts';
import { blobKey, getBlob, getRun } from './storage';
import { findRunTemplate, splitKey, templateLabel } from './templateLibrary';
import {
  listVlmModelChoices, readPreferredVlmModelId, readVlmAutoReviewEnabled, requestVlmPoseResultAudit,
} from './vlmClient';

export type LiveTaskKind = 'prepare' | 'design' | 'pose' | 'generate' | 'repaint' | 'exploded' | 'edit';
export type LiveProgress = { stage: ReskinStage; detail?: { sheet: number; of: number } };
export type LocalWorkingHint = { where: 'design' | 'widen' | 'pose' | 'part-widen' | 'mode' | 'enhance'; text: string };

export type LiveTask = {
  runId: string;
  kind: LiveTaskKind;
  runningAt: ReskinAt;
  startedAt: number;
  title: string;
  subject: string;
  redraw: boolean;
  expectedRequests: number;
  regions?: string[];
  fake: boolean;
  /** Model actually being called for this task (omitted for local-only edits and offline fake runs). */
  modelName?: string;
  modelDetail?: string;
  modelTitle?: string;
  progress: LiveProgress;
  autoAdvance: boolean;
  /** True after user clicked 转为分步把关 while an auto-advance step is still in flight. */
  autoStopping?: boolean;
  autoStepText?: string;
  working?: LocalWorkingHint | null;
};

export type RunOutcome = {
  id: number;
  tone: 'done' | 'warn' | 'cancelled';
  kind: Exclude<LiveTaskKind, 'edit'>;
  title: string;
  detail?: string;
};

export type BackgroundAlert = {
  id: number;
  runId: string;
  label: string;
  tone: 'done' | 'warn' | 'error';
  title: string;
  detail?: string;
  at: number;
};

export type TaskManagerSnapshot = {
  tasks: Readonly<Record<string, LiveTask>>;
  outcomes: Readonly<Record<string, RunOutcome>>;
  problems: Readonly<Record<string, ReskinProblem>>;
  notices: Readonly<Record<string, string>>;
  draftPrompts: Readonly<Record<string, Readonly<Record<string, string>>>>;
  alerts: readonly BackgroundAlert[];
  /** Count of active generation/preparation tasks (excluding quick local edits). */
  activeGenCount: number;
  /** Count of tasks currently waiting in the concurrency pool queue. */
  queuedCount: number;
  /** Bumped whenever the sidebar run list should reload from IndexedDB. */
  runsRevision: number;
  /** Bumped per runId whenever that run's stored record/blobs changed. */
  runRevisions: Readonly<Record<string, number>>;
};

export type SubmitReskinInput = {
  template: StaticTemplate;
  reference: Blob;
  weaponPicture?: Blob | null;
  companionReferences?: Readonly<Record<string, Blob | null | undefined>> | null;
  prompt: string;
  designSheet?: Blob | null;
  poseImage?: Blob | null;
  withDesign: boolean;
  partMode: ReskinPartMode;
  stylePresetId?: ReskinStylePresetId | null;
  stylePrompt?: string | null;
  skinName?: string;
  autoAdvance?: boolean;
  autoBudgetCap?: number | null;
  batchId?: string;
  choice: ReskinModelChoice | null;
  fake: boolean;
  customPrompts?: Readonly<Record<string, string>>;
  userConfig?: Partial<UserReskinConfig>;
  weaponPolicy?: ReskinWeaponPolicy;
  companionPolicies?: Record<string, ReskinCompanionPolicy>;
  sharedLRPolicy?: ReskinSharedLrPolicy;
  harmonizeEffects?: boolean;
};

const defaultAutoDeps: AutoAdvanceDeps<ReskinModelChoice> = {
  getRun,
  generateDesign: (runId, choice, onProgress, customPrompt) => generateDesign(runId, choice, onProgress, undefined, null, customPrompt),
  acceptDesign,
  drawPose: (runId, note, choice, onProgress, customPrompt, targetTrackEntityId, customPrompts) => (
    drawPose(runId, note, choice, onProgress, undefined, null, customPrompt, null, targetTrackEntityId, customPrompts)
  ),
  auditPose: async (runId, poseIndex) => {
    try {
      const record = await getRun(runId);
      if (!record || record.fake || !readVlmAutoReviewEnabled()) return null;
      const req = record.requests[poseIndex];
      if (!req || req.kind !== 'pose' || req.status !== 'received' || req.uploaded) return null;
      const choices = await listVlmModelChoices();
      if (!choices.length) return null;
      const preferred = readPreferredVlmModelId();
      const chosen = (preferred ? choices.find((c) => c.id === preferred || c.remoteModelId === preferred) : undefined)
        ?? choices.find((c) => c.activeForTools)
        ?? choices[0];
      const template = await findRunTemplate(record.templateId, record.templateVersion);
      if (!template) return null;
      const dna = await templateDnaOf(template).catch(() => null);
      const comp = req.trackRole === 'companion-pose' && req.trackEntityId
        ? dna?.companions.find((c) => c.assetId === req.trackEntityId) ?? null
        : null;
      const guidePromise = comp
        ? companionTemplateGuideOf(runId, template, comp).catch(() => null)
        : dna && dna.companions.length > 0 && dna.primaryEntity.entityKind === 'humanoid_protagonist'
          ? protagonistTemplateGuideOf(runId, template).catch(() => null)
          : guideNoWeaponOf(runId, template).catch(() => null);
      const compRefPromise = comp && record.companionReferenceAssetIds?.includes(comp.assetId)
        ? getBlob(blobKey.companionReference(runId, comp.assetId)).catch(() => null)
        : Promise.resolve(null);
      const [templateGuideBlob, compRefBlob, fallbackTargetBlob, generatedPoseBlob] = await Promise.all([
        guidePromise,
        compRefPromise,
        record.design != null ? getBlob(blobKey.result(runId, record.design)) : getBlob(blobKey.reference(runId)),
        poseBlob(record, poseIndex),
      ]);
      const targetBlob = compRefBlob ?? fallbackTargetBlob;
      if (!templateGuideBlob || !targetBlob || !generatedPoseBlob) return null;
      const multiPanels = req.multiViewPanels;
      const auditUserPrompt = comp
        ? [
            record.userPrompt,
            compRefBlob
              ? `【副主体独立姿态轨：${comp.label}（${comp.kind}），画面仅含该独立副主体/坐骑/守护法相，请对照用户上传的独立坐骑/魂体参考图核查物种造型、材质与配色一致性，不含前方人类主角】`
              : `【副主体独立姿态轨：${comp.label}（${comp.kind}），画面仅含该独立副主体/守护法相，不含前方人类主角，配色与主题元素跟随目标角色设定】`,
          ].filter(Boolean).join('\n')
        : (multiPanels && multiPanels.length >= 2
          ? [
              `【多视角同姿势拼板验收（共 ${multiPanels.length} 格横排：${multiPanels.map((p, i) => `第${i + 1}格=${p.label}(${p.view})`).join('、')}）】请逐格核验每格的左右朝向与动作（尤其核查侧面格是否被反方向照抄），绝不要求重抽为单人！`,
              record.userPrompt,
            ].filter(Boolean).join('\n')
          : record.userPrompt);
      const res = await requestVlmPoseResultAudit({
        modelId: chosen.id,
        templateGuideBlob,
        targetCharacterBlob: targetBlob,
        generatedPoseBlob,
        userPrompt: auditUserPrompt,
        hasWeaponReference: Boolean(record.hasWeaponReference && !comp),
      });
      if (!res.ok) return null;
      await savePoseVisualAudit(runId, poseIndex, res.audit);
      return res.audit;
    } catch {
      return null;
    }
  },
  acceptPose,
  generateReskinRun: (runId, choice, onProgress, customPrompts) => generateReskinRun(runId, choice, onProgress, undefined, customPrompts),
  setReskinCheckpoint,
  setReskinMeta,
};

const MAX_ALERTS = 5;

function labelOfRecord(record: ReskinRunRecord, fallbackTemplateName?: string): string {
  const tpl = fallbackTemplateName ?? record.templateName ?? splitKey(record.templateId).name;
  return runDisplayLabel(tpl, record.skinName);
}

/** Synthesizes a `LiveTask` view from a persisted pending/generating run (after reload or while another tab owns it). */
export function describePendingRunTask(record: ReskinRunRecord, startedAt = Date.now()): LiveTask {
  const displayLabel = labelOfRecord(record);
  const info = inferPendingRunTaskSummary(record);
  return {
    runId: record.runId,
    kind: info.kind,
    runningAt: info.runningAt,
    startedAt,
    title: `${displayLabel} · ${info.subject}`,
    subject: info.subject,
    redraw: info.redraw,
    expectedRequests: info.expectedRequests,
    fake: record.fake,
    ...(info.modelName ? { modelName: info.modelName } : {}),
    ...(info.modelDetail ? { modelDetail: info.modelDetail } : {}),
    ...(info.modelTitle ? { modelTitle: info.modelTitle } : {}),
    progress: { stage: info.stage },
    autoAdvance: false,
  };
}

export class ReskinTaskManager {
  #tasks: Record<string, LiveTask> = {};
  #outcomes: Record<string, RunOutcome> = {};
  #problems: Record<string, ReskinProblem> = {};
  #notices: Record<string, string> = {};
  #draftPrompts: Record<string, Record<string, string>> = {};
  #alerts: BackgroundAlert[] = [];
  #runsRevision = 0;
  #runRevisions: Record<string, number> = {};
  #listeners = new Set<() => void>();
  #viewedRunId = '';
  #seq = 0;
  #autoPaused = new Set<string>();
  #deleted = new Set<string>();
  #resumePromise: Promise<ReskinRunRecord[]> | null = null;
  #snapshot: TaskManagerSnapshot;

  constructor() {
    this.#snapshot = this.#buildSnapshot();
  }

  #buildSnapshot(): TaskManagerSnapshot {
    const list = Object.values(this.#tasks);
    const activeGenCount = list.filter((task) => task.kind !== 'edit').length;
    const queuedCount = list.filter((task) => task.kind !== 'edit' && task.progress.stage === 'queued').length;
    return {
      tasks: this.#tasks,
      outcomes: this.#outcomes,
      problems: this.#problems,
      notices: this.#notices,
      draftPrompts: this.#draftPrompts,
      alerts: this.#alerts,
      activeGenCount,
      queuedCount,
      runsRevision: this.#runsRevision,
      runRevisions: this.#runRevisions,
    };
  }

  #emit(): void {
    this.#snapshot = this.#buildSnapshot();
    for (const listener of this.#listeners) listener();
  }

  subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => { this.#listeners.delete(listener); };
  };

  getSnapshot = (): TaskManagerSnapshot => this.#snapshot;

  setViewedRunId(runId: string): void {
    this.#viewedRunId = runId;
    if (runId && this.#alerts.some((alert) => alert.runId === runId)) {
      this.#alerts = this.#alerts.filter((alert) => alert.runId !== runId);
      this.#emit();
    }
  }

  getTask(runId: string): LiveTask | null {
    return this.#tasks[runId] ?? null;
  }

  isBusy(runId: string): boolean {
    return Boolean(this.#tasks[runId]);
  }

  #bumpRuns(runId?: string): void {
    this.#runsRevision += 1;
    if (runId) {
      this.#runRevisions = { ...this.#runRevisions, [runId]: (this.#runRevisions[runId] ?? 0) + 1 };
    }
  }

  #setTask(runId: string, task: LiveTask | null): void {
    if (task) {
      this.#tasks = { ...this.#tasks, [runId]: task };
    } else if (runId in this.#tasks) {
      const next = { ...this.#tasks };
      delete next[runId];
      this.#tasks = next;
    }
    this.#emit();
  }

  #patchTask(runId: string, patch: Partial<LiveTask>): void {
    const current = this.#tasks[runId];
    if (!current) return;
    this.#tasks = { ...this.#tasks, [runId]: { ...current, ...patch } };
    this.#emit();
  }

  setOutcome(runId: string, outcome: Omit<RunOutcome, 'id'> | null): void {
    if (outcome) {
      this.#outcomes = { ...this.#outcomes, [runId]: { ...outcome, id: ++this.#seq } };
    } else if (runId in this.#outcomes) {
      const next = { ...this.#outcomes };
      delete next[runId];
      this.#outcomes = next;
    }
    this.#emit();
  }

  setProblem(runId: string, problem: ReskinProblem | null): void {
    if (problem) {
      this.#problems = { ...this.#problems, [runId]: problem };
    } else if (runId in this.#problems) {
      const next = { ...this.#problems };
      delete next[runId];
      this.#problems = next;
    }
    this.#emit();
  }

  setNotice(runId: string, text: string): void {
    if (text) {
      this.#notices = { ...this.#notices, [runId]: text };
    } else if (runId in this.#notices) {
      const next = { ...this.#notices };
      delete next[runId];
      this.#notices = next;
    }
    this.#emit();
  }

  /** Updates (or clears when `next` is null/empty) a user-edited prompt override for `runId` + `slotKey`. */
  setDraftPrompt(runId: string, slotKey: string, next: string | null): void {
    if (!runId || !slotKey) return;
    const current = this.#draftPrompts[runId] ?? {};
    if (next == null || !next.trim()) {
      if (!(slotKey in current)) return;
      const copy = { ...current };
      delete copy[slotKey];
      const nextMap = { ...this.#draftPrompts };
      if (Object.keys(copy).length > 0) nextMap[runId] = copy;
      else delete nextMap[runId];
      this.#draftPrompts = nextMap;
      this.#emit();
      return;
    }
    if (current[slotKey] === next) return;
    this.#draftPrompts = {
      ...this.#draftPrompts,
      [runId]: { ...current, [slotKey]: next },
    };
    this.#emit();
  }

  /** Clears all (or selected `slotKeys`) draft prompt overrides for `runId`. */
  clearDraftPrompts(runId: string, slotKeys?: readonly string[]): void {
    const current = this.#draftPrompts[runId];
    if (!current) return;
    if (!slotKeys || slotKeys.length === 0) {
      const nextMap = { ...this.#draftPrompts };
      delete nextMap[runId];
      this.#draftPrompts = nextMap;
      this.#emit();
      return;
    }
    let changed = false;
    const copy = { ...current };
    for (const key of slotKeys) {
      if (key in copy) {
        delete copy[key];
        changed = true;
      }
    }
    if (!changed) return;
    const nextMap = { ...this.#draftPrompts };
    if (Object.keys(copy).length > 0) nextMap[runId] = copy;
    else delete nextMap[runId];
    this.#draftPrompts = nextMap;
    this.#emit();
  }

  clearMessages(runId: string): void {
    let changed = false;
    if (runId in this.#outcomes) { const next = { ...this.#outcomes }; delete next[runId]; this.#outcomes = next; changed = true; }
    if (runId in this.#problems) { const next = { ...this.#problems }; delete next[runId]; this.#problems = next; changed = true; }
    if (runId in this.#notices) { const next = { ...this.#notices }; delete next[runId]; this.#notices = next; changed = true; }
    if (changed) this.#emit();
  }

  #pushBackgroundAlert(runId: string, label: string, tone: BackgroundAlert['tone'], title: string, detail?: string): void {
    if (this.#viewedRunId === runId || this.#deleted.has(runId)) return;
    const alert: BackgroundAlert = { id: ++this.#seq, runId, label, tone, title, detail, at: Date.now() };
    const filtered = this.#alerts.filter((entry) => entry.runId !== runId);
    this.#alerts = [alert, ...filtered].slice(0, MAX_ALERTS);
    this.#emit();
  }

  dismissAlert(id: number): void {
    const next = this.#alerts.filter((entry) => entry.id !== id);
    if (next.length !== this.#alerts.length) {
      this.#alerts = next;
      this.#emit();
    }
  }

  clearAlerts(): void {
    if (this.#alerts.length) {
      this.#alerts = [];
      this.#emit();
    }
  }

  notifyExternalChange(runId?: string): void {
    this.#bumpRuns(runId);
    this.#emit();
  }

  /**
   * Creates a new run in IndexedDB and immediately starts its first step (or full auto-advance pipeline) in the background.
   * Resolves as soon as the run is prepared and persisted so the composer unlocks immediately for the next task.
   */
  async submitNewRun(input: SubmitReskinInput): Promise<ReskinRunRecord> {
    const startAtDesign = input.withDesign && !input.designSheet && !input.poseImage;
    const startAtPose = input.withDesign && Boolean(input.designSheet) && !input.poseImage;
    const autoAdvance = Boolean(input.autoAdvance);
    const tplName = templateLabel(input.template).name;
    const displayLabel = runDisplayLabel(tplName, input.skinName);

    const record = await prepareReskinRun({
      template: input.template,
      reference: input.reference,
      weaponReference: input.weaponPicture ?? null,
      ...(input.companionReferences ? { companionReferences: input.companionReferences } : {}),
      userPrompt: input.prompt,
      choice: input.choice,
      fake: input.fake,
      design: startAtDesign || startAtPose,
      designSheet: input.designSheet ?? null,
      poseImage: input.poseImage ?? null,
      partMode: input.partMode,
      stylePresetId: input.stylePresetId,
      stylePrompt: input.stylePrompt,
      skinName: input.skinName,
      autoAdvance,
      autoBudgetCap: input.autoBudgetCap,
      batchId: input.batchId,
      userConfig: input.userConfig,
      weaponPolicy: input.weaponPolicy,
      companionPolicies: input.companionPolicies,
      sharedLRPolicy: input.sharedLRPolicy,
      harmonizeEffects: input.harmonizeEffects,
    });

    const initialOverrides: Record<string, string> = {};
    if (input.customPrompts) {
      for (const [k, v] of Object.entries(input.customPrompts)) {
        if (typeof v === 'string' && v.trim()) initialOverrides[k] = v;
      }
    }
    if (Object.keys(initialOverrides).length > 0) {
      this.#draftPrompts = { ...this.#draftPrompts, [record.runId]: initialOverrides };
    }

    this.#deleted.delete(record.runId);
    this.#autoPaused.delete(record.runId);
    this.#bumpRuns(record.runId);
    this.#emit();

    if (autoAdvance) {
      void this.#runAutoAdvanceTask(record.runId, input.choice, input.fake, displayLabel, initialOverrides);
    } else if (startAtDesign) {
      void this.#runEarlyTask(record.runId, 'design', '', input.choice, input.fake, displayLabel, false, null, true, false, initialOverrides['design']);
    } else if (startAtPose) {
      void this.#runEarlyTask(record.runId, 'pose', '', input.choice, input.fake, displayLabel, false, null, false, true, initialOverrides['pose'], null, null, initialOverrides);
    }

    return record;
  }

  /** Submits multiple runs in one batch; each starts executing in parallel as soon as its record is prepared. */
  async submitBatch(inputs: SubmitReskinInput[]): Promise<{
    batchId: string;
    started: ReskinRunRecord[];
    failed: Array<{ label: string; problem: ReskinProblem }>;
  }> {
    const batchId = `batch-${(typeof crypto !== 'undefined' && crypto.randomUUID ? crypto.randomUUID() : Math.random().toString(36).slice(2)).slice(0, 8)}`;
    const started: ReskinRunRecord[] = [];
    const failed: Array<{ label: string; problem: ReskinProblem }> = [];
    for (const item of inputs) {
      const label = runDisplayLabel(templateLabel(item.template).name, item.skinName);
      try {
        const record = await this.submitNewRun({ ...item, batchId });
        started.push(record);
      } catch (reason) {
        failed.push({ label, problem: problemFor(reason) });
      }
    }
    return { batchId, started, failed };
  }

  /** Starts (or resumes) auto-advance on an existing waiting run from its current checkpoint to preview. */
  startAutoAdvance(runId: string, choice: ReskinModelChoice | null, fake: boolean, displayLabel: string, customPrompts?: Readonly<Record<string, string>>): void {
    if (this.#tasks[runId]) return;
    this.#autoPaused.delete(runId);
    const effectivePrompts = customPrompts ?? this.#draftPrompts[runId];
    void setReskinMeta(runId, { autoAdvance: true }).then(() => {
      this.#bumpRuns(runId);
      void this.#runAutoAdvanceTask(runId, choice, fake, displayLabel, effectivePrompts);
    });
  }

  /** Requests switching an auto-advancing run back to step-by-step confirmation after the active request completes. */
  pauseAutoAdvance(runId: string): void {
    this.#autoPaused.add(runId);
    const current = this.#tasks[runId];
    if (current?.autoAdvance) {
      this.#patchTask(runId, { autoAdvance: false, autoStopping: true, autoStepText: '本步完成后转为分步把关' });
    }
    void setReskinMeta(runId, { autoAdvance: false }).then(() => {
      this.#bumpRuns(runId);
      this.#emit();
    });
  }

  async #runAutoAdvanceTask(runId: string, choice: ReskinModelChoice | null, fake: boolean, displayLabel: string, customPrompts?: Readonly<Record<string, string>>): Promise<void> {
    if (this.#tasks[runId]) return;
    const startedAt = Date.now();
    this.clearMessages(runId);
    this.#setTask(runId, {
      runId,
      kind: 'design',
      runningAt: 'design',
      startedAt,
      title: `${displayLabel} · 自动直出`,
      subject: '自动直出',
      redraw: false,
      expectedRequests: 1,
      fake,
      ...describeGenerationModel(choice, fake),
      progress: { stage: 'preparing' },
      autoAdvance: true,
      autoStepText: '自动直出 · 准备中',
    });

    try {
      const outcome = await executeAutoAdvancePipeline({
        runId,
        choice,
        customPrompts,
        isStopped: () => this.#autoPaused.has(runId),
        isDeleted: () => this.#deleted.has(runId),
        onStepUpdate: (update) => {
          const paused = this.#autoPaused.has(runId);
          this.#patchTask(runId, {
            kind: update.kind,
            runningAt: update.runningAt,
            title: `${displayLabel} · ${update.subject}`,
            subject: update.subject,
            expectedRequests: update.expectedRequests,
            progress: update.progress,
            autoAdvance: !paused,
            autoStopping: paused || undefined,
            autoStepText: paused ? '本步完成后转为分步把关' : update.autoStepText,
          });
        },
        onRecordChanged: () => {
          this.#bumpRuns(runId);
          this.#emit();
        },
        deps: defaultAutoDeps,
      });

      if (outcome.status === 'deleted' || this.#deleted.has(runId)) return;
      const elapsed = formatDurationCompact(Date.now() - startedAt);
      const label = outcome.record ? labelOfRecord(outcome.record, displayLabel.split(' · ')[0]) : displayLabel;

      if (outcome.status === 'reached-preview') {
        this.clearDraftPrompts(runId);
        const weaponNote = outcome.record ? weaponNoticeOf(outcome.record) : '';
        if (weaponNote) this.setNotice(runId, weaponNote);
        this.setOutcome(runId, {
          tone: 'done',
          kind: 'generate',
          title: '自动直出已完成，请检查贴回预览',
          detail: `总用时 ${elapsed} · 可直接对比动作、局部重画或导出 Spine`,
        });
        this.#pushBackgroundAlert(runId, label, 'done', '自动直出完成', `用时 ${elapsed}，点击查看贴回预览`);
      } else if (outcome.status === 'paused-pose-qa') {
        const qaText = outcome.poseQaSummary ? `（${outcome.poseQaSummary}）` : '';
        this.setNotice(runId, `同姿势图未通过视觉 AI 验收${qaText}，已暂停等你核对或彻底重抽。`);
        this.#pushBackgroundAlert(runId, label, 'warn', '同姿势图质检未通过', outcome.poseQaSummary || '点击核对或彻底重抽');
      } else if (outcome.status === 'paused-budget') {
        const detail = outcome.budgetDetail;
        const budgetMsg = detail
          ? `预计总请求 ${detail.projectedTotal} 次已超出你设定的上限 ${detail.cap} 次（已消耗 ${detail.paidSoFar} 次，下一步需 ${detail.pendingWave} 次），已自动暂停。可提高上限或将副主体切换为仅同调换色（0 额外请求）后继续。`
          : '预计请求数超出你设定的自动直出预算上限，已自动暂停。';
        this.setNotice(runId, budgetMsg);
        this.#pushBackgroundAlert(runId, label, 'warn', '触达请求上限已暂停', budgetMsg);
      } else if (outcome.status === 'paused-manual') {
        this.setNotice(runId, '已转为分步把关，请核对当前步骤后继续。');
        this.#pushBackgroundAlert(runId, label, 'warn', '已转为分步把关', '点击核对当前结果');
      } else if (outcome.status === 'cancelled') {
        this.setOutcome(runId, { tone: 'cancelled', kind: 'generate', title: '已取消自动直出', detail: `已用时 ${elapsed} · 已生成的步骤均已保留` });
      } else if (outcome.status === 'paused-network') {
        this.setNotice(runId, ERROR_TEXT.RESKIN_RECEIVE_PAUSED);
        this.#pushBackgroundAlert(runId, label, 'warn', '暂时连不上服务', '已发出的请求会保留，稍后自动续收');
      } else {
        const prob = problemFor(new Error(outcome.errorCode ?? 'RESKIN_FAILED'));
        this.setProblem(runId, prob);
        this.setNotice(runId, '自动直出已在当前步骤暂停，已生成的图都保留着，可以手动重试或调整。');
        this.#pushBackgroundAlert(runId, label, 'error', '自动直出中断', prob.text);
      }
    } catch (reason) {
      if (!this.#deleted.has(runId) && (reason instanceof Error ? reason.message : '') !== 'RESKIN_RUN_DELETED') {
        await setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
        const prob = problemFor(reason);
        this.setProblem(runId, prob);
        this.#pushBackgroundAlert(runId, displayLabel, 'error', '自动直出未完成', prob.text);
      }
    } finally {
      this.#autoPaused.delete(runId);
      this.#setTask(runId, null);
      this.#bumpRuns(runId);
      this.#emit();
    }
  }

  /** Runs a design or pose generation/redraw step for one run without blocking other runs. */
  async runEarlyStep(input: {
    runId: string;
    step: 'design' | 'pose';
    note: string;
    choice: ReskinModelChoice | null;
    fake: boolean;
    displayLabel: string;
    hadPicture: boolean;
    extraRef?: Blob | null;
    customPrompt?: string | null;
    customPrompts?: Readonly<Record<string, string>>;
    basePoseIndex?: number | null;
    targetTrackEntityId?: string | null;
  }): Promise<{ ok: boolean; record: ReskinRunRecord | null }> {
    const draftMap = this.#draftPrompts[input.runId];
    const mergedPromptMap: Record<string, string> | undefined = (draftMap || input.customPrompts)
      ? { ...(draftMap ?? {}), ...(input.customPrompts ?? {}) }
      : undefined;
    const draftSlotKey = input.step === 'pose' && input.targetTrackEntityId && input.targetTrackEntityId !== 'protagonist'
      ? (mergedPromptMap?.[`pose:companion:${input.targetTrackEntityId}`] !== undefined
        ? `pose:companion:${input.targetTrackEntityId}`
        : mergedPromptMap?.[`companion-pose:${input.targetTrackEntityId}`] !== undefined
          ? `companion-pose:${input.targetTrackEntityId}`
          : undefined)
      : input.step;
    const custom = input.customPrompt !== undefined
      ? input.customPrompt
      : (draftSlotKey ? mergedPromptMap?.[draftSlotKey] : undefined);
    return this.#runEarlyTask(
      input.runId, input.step, input.note, input.choice, input.fake, input.displayLabel,
      input.hadPicture, input.extraRef ?? null, false, false, custom, input.basePoseIndex ?? null,
      input.targetTrackEntityId ?? null, mergedPromptMap,
    );
  }

  async #runEarlyTask(
    runId: string,
    step: 'design' | 'pose',
    note: string,
    choice: ReskinModelChoice | null,
    fake: boolean,
    displayLabel: string,
    hadPicture: boolean,
    extraRef: Blob | null,
    initialDesign: boolean,
    fromOwnDesign = false,
    customPrompt?: string | null,
    basePoseIndex: number | null = null,
    targetTrackEntityId: string | null = null,
    customPrompts?: Readonly<Record<string, string>>,
  ): Promise<{ ok: boolean; record: ReskinRunRecord | null }> {
    if (this.#tasks[runId]) return { ok: false, record: null };
    const startedAt = Date.now();
    const subject = step === 'design' ? '三视图' : '同姿势图';
    this.clearMessages(runId);
    this.#setTask(runId, {
      runId,
      kind: step,
      runningAt: step,
      startedAt,
      title: `${displayLabel} · ${subject}`,
      subject,
      redraw: hadPicture,
      expectedRequests: 1,
      fake,
      ...describeGenerationModel(choice, fake),
      progress: { stage: 'generating' },
      autoAdvance: false,
    });

    try {
      const beforeRecord = await getRun(runId);
      const beforeReqCount = beforeRecord?.requests.length ?? 0;
      const onProgress = (stage: ReskinStage, detail?: { sheet: number; of: number }) => {
        this.#patchTask(runId, {
          ...(detail?.of ? { expectedRequests: detail.of } : {}),
          progress: { stage, detail },
        });
      };
      let record: ReskinRunRecord;
      if (step === 'design') {
        if (initialDesign) {
          record = await generateDesign(runId, choice, onProgress, undefined, null, customPrompt);
        } else {
          record = await redrawDesign(runId, note, choice, onProgress, undefined, extraRef, customPrompt);
        }
      } else {
        record = await drawPose(
          runId, note, choice, onProgress, undefined, extraRef, customPrompt, basePoseIndex, targetTrackEntityId, customPrompts,
        );
      }

      if (this.#deleted.has(runId)) return { ok: false, record: null };
      const elapsed = formatDurationCompact(Date.now() - startedAt);
      const failedMsg = earlyFailure(record, step);
      const batchReqs = record.requests
        .slice(beforeReqCount)
        .filter((request) => request.kind === step && (step === 'design' || (request.design ?? null) === (record.design ?? null)));
      const lastReq = batchReqs.at(-1)
        ?? record.requests.filter((request) => request.kind === step && (step === 'design' || (request.design ?? null) === (record.design ?? null))).at(-1);
      const allBatchSucceeded = batchReqs.length > 0
        ? batchReqs.every((r) => r.status === 'received')
        : lastReq?.status === 'received';

      if (record.errorCode === 'RESKIN_RECEIVE_PAUSED') {
        this.setNotice(runId, ERROR_TEXT.RESKIN_RECEIVE_PAUSED);
        return { ok: false, record };
      }
      if (atOf(record) && !failedMsg && allBatchSucceeded) {
        if (step === 'design') {
          this.clearDraftPrompts(runId, ['design']);
        } else {
          const keysToClear = new Set<string>();
          for (const r of batchReqs) {
            if (r.trackRole === 'companion-pose' && r.trackEntityId) {
              keysToClear.add(`pose:companion:${r.trackEntityId}`);
              keysToClear.add(`companion-pose:${r.trackEntityId}`);
            } else {
              keysToClear.add('pose');
            }
          }
          if (keysToClear.size === 0) {
            if (targetTrackEntityId && targetTrackEntityId !== 'protagonist') {
              keysToClear.add(`pose:companion:${targetTrackEntityId}`);
              keysToClear.add(`companion-pose:${targetTrackEntityId}`);
            } else {
              keysToClear.add('pose');
            }
          }
          this.clearDraftPrompts(runId, [...keysToClear]);
        }
        const detail = step === 'design'
          ? `用时 ${elapsed} · 请核对三视图造型，满意后点「满意，下一步」`
          : fromOwnDesign
            ? `用时 ${elapsed} · 已沿用你上传的三视图（省去三视图生成），满意后点「满意，下一步」`
            : `用时 ${elapsed} · 请左右核对姿势与外观，满意后点「满意，下一步」`;
        this.setOutcome(runId, {
          tone: 'done',
          kind: step,
          title: hadPicture ? `新的${subject}已生成完成` : `${subject}已生成完成`,
          detail,
        });
        this.#pushBackgroundAlert(runId, displayLabel, 'done', `${subject}已生成`, `用时 ${elapsed}，等你确认下一步`);
        return { ok: true, record };
      }
      if (lastReq?.status === 'cancelled' || record.status === 'cancelled') {
        this.setOutcome(runId, { tone: 'cancelled', kind: step, title: `已取消${subject}生成`, detail: `已用时 ${elapsed}` });
        return { ok: false, record };
      }
      if (!atOf(record)) {
        this.setProblem(runId, problemFor(new Error(record.errorCode ?? record.status)));
      }
      this.#pushBackgroundAlert(runId, displayLabel, 'error', `${subject}未完成`, failedMsg || problemFor(new Error(record.errorCode ?? record.status)).text);
      return { ok: false, record };
    } catch (reason) {
      if (!this.#deleted.has(runId) && (reason instanceof Error ? reason.message : '') !== 'RESKIN_RUN_DELETED') {
        const prob = problemFor(reason);
        this.setProblem(runId, prob);
        this.#pushBackgroundAlert(runId, displayLabel, 'error', `${subject}未完成`, prob.text);
      }
      return { ok: false, record: null };
    } finally {
      this.#setTask(runId, null);
      this.#bumpRuns(runId);
      this.#emit();
    }
  }

  /** Runs first-generation sheets + weapon for one run without blocking other runs. */
  async runGenerateSheets(input: {
    runId: string;
    choice: ReskinModelChoice | null;
    fake: boolean;
    displayLabel: string;
    expectedRequests: number;
    customPrompts?: Readonly<Record<string, string>>;
  }): Promise<ReskinRunRecord | null> {
    const { runId, choice, fake, displayLabel, expectedRequests } = input;
    const effectivePrompts = input.customPrompts ?? this.#draftPrompts[runId];
    if (this.#tasks[runId]) return null;
    const startedAt = Date.now();
    this.clearMessages(runId);
    this.#setTask(runId, {
      runId,
      kind: 'generate',
      runningAt: 'generated',
      startedAt,
      title: `${displayLabel} · 生成部件图`,
      subject: '部件图',
      redraw: false,
      expectedRequests: Math.max(1, expectedRequests),
      fake,
      ...describeGenerationModel(choice, fake),
      progress: { stage: 'generating' },
      autoAdvance: false,
    });

    try {
      const record = await generateReskinRun(runId, choice, (stage, detail) => {
        this.#patchTask(runId, { progress: { stage, detail } });
      }, undefined, effectivePrompts);
      if (this.#deleted.has(runId)) return null;
      const elapsed = formatDurationCompact(Date.now() - startedAt);
      if (atOf(record)) {
        const weaponNote = weaponNoticeOf(record);
        if (weaponNote) this.setNotice(runId, weaponNote);
        if (atOf(record) === 'generated') {
          const sheetKeys = Object.keys(this.#draftPrompts[runId] ?? {}).filter(
            (k) => k.startsWith('sheet:') || k.startsWith('weapon:') || k.startsWith('companion-sheet:') || k.startsWith('phantom-completion:'),
          );
          if (sheetKeys.length) this.clearDraftPrompts(runId, sheetKeys);
          this.setOutcome(runId, {
            tone: 'done',
            kind: 'generate',
            title: '部件图已全部生成并贴回完成',
            detail: `用时 ${elapsed} · 可对照检查结果，直接进入下一步或挑选局部重画`,
          });
          this.#pushBackgroundAlert(runId, displayLabel, 'done', '部件图已贴回完成', `用时 ${elapsed}，点击查看结果`);
        } else if (record.errorCode === 'RESKIN_GENERATION_CANCELLED') {
          this.setOutcome(runId, { tone: 'cancelled', kind: 'generate', title: '已取消部件图生成', detail: `已用时 ${elapsed} · 已经画好的图都已保留` });
        } else if (record.errorCode) {
          this.#pushBackgroundAlert(runId, displayLabel, 'warn', '部分部件版未完成', '已画好的图均保留，点击可继续补发剩下的');
        }
      } else if (record.errorCode === 'RESKIN_RECEIVE_PAUSED') {
        this.setNotice(runId, ERROR_TEXT.RESKIN_RECEIVE_PAUSED);
      } else if (record.status === 'cancelled') {
        this.setNotice(runId, '这次换皮已取消。');
        this.setOutcome(runId, { tone: 'cancelled', kind: 'generate', title: '已取消本次换皮生成', detail: `已用时 ${elapsed}` });
      } else {
        const prob = problemFor(new Error(record.errorCode ?? record.status));
        this.setProblem(runId, prob);
        this.#pushBackgroundAlert(runId, displayLabel, 'error', '部件图生成未完成', prob.text);
      }
      return record;
    } catch (reason) {
      if (!this.#deleted.has(runId) && (reason instanceof Error ? reason.message : '') !== 'RESKIN_RUN_DELETED') {
        const prob = problemFor(reason);
        this.setProblem(runId, prob);
        this.#pushBackgroundAlert(runId, displayLabel, 'error', '部件图生成未完成', prob.text);
      }
      return null;
    } finally {
      this.#setTask(runId, null);
      this.#bumpRuns(runId);
      this.#emit();
    }
  }

  /** Runs selective part repaint for one run without blocking other runs. */
  async runRepaint(input: {
    runId: string;
    where: ReskinAt;
    regions: string[];
    note: string;
    reference: Blob | null;
    partMode: ReskinPartMode;
    choice: ReskinModelChoice | null;
    fake: boolean;
    displayLabel: string;
    expectedRequests: number;
    customPrompts?: Readonly<Record<string, string>>;
  }): Promise<boolean> {
    const { runId, where, regions, note, reference, partMode, choice, fake, displayLabel, expectedRequests, customPrompts } = input;
    if (this.#tasks[runId]) return false;
    const startedAt = Date.now();
    this.clearMessages(runId);
    this.#setTask(runId, {
      runId,
      kind: 'repaint',
      runningAt: where,
      startedAt,
      title: `${displayLabel} · 局部重画`,
      subject: `选中的 ${regions.length} 个部件`,
      redraw: true,
      expectedRequests: Math.max(1, expectedRequests),
      regions: [...regions],
      fake,
      ...describeGenerationModel(choice, fake),
      progress: { stage: 'repainting' },
      autoAdvance: false,
    });

    try {
      const result = await repaintReskinParts(runId, { regions, note, choice, reference, partMode, customPrompts }, (stage, detail) => {
        this.#patchTask(runId, { progress: { stage, detail } });
      });
      if (this.#deleted.has(runId)) return false;
      if (result.errorCode === 'RESKIN_RECEIVE_PAUSED') {
        this.setNotice(runId, ERROR_TEXT.RESKIN_RECEIVE_PAUSED);
        return false;
      }
      const elapsed = formatDurationCompact(Date.now() - startedAt);
      if (result.failedRegions.length) {
        if (result.errorCode) {
          this.setNotice(runId, `有 ${result.failedRegions.length} 个部件没重画成：${result.failedRegions.join('、')}，可以再选它们重画。`);
          this.setProblem(runId, { text: problemFor(new Error(result.errorCode)).text });
          if (result.failedRegions.length < regions.length) {
            this.setOutcome(runId, {
              tone: 'warn', kind: 'repaint',
              title: `部分部件重画完成（成功 ${regions.length - result.failedRegions.length}/${regions.length}）`,
              detail: `用时 ${elapsed} · 未成功的部件保留原版本`,
            });
          }
          this.#pushBackgroundAlert(runId, displayLabel, 'warn', '局部重画部分完成', `有 ${result.failedRegions.length} 个部件未完成`);
        } else {
          this.setNotice(runId, '已取消这次重画，没画完的部件保持原来的版本。');
          this.setOutcome(runId, { tone: 'cancelled', kind: 'repaint', title: '已取消本次重画', detail: `已用时 ${elapsed}` });
        }
      } else {
        this.setOutcome(runId, {
          tone: 'done', kind: 'repaint',
          title: `已重画完成 ${regions.length} 个部件`,
          detail: `用时 ${elapsed} · 新部件已标「新」，不满意可点击撤销`,
        });
        this.#pushBackgroundAlert(runId, displayLabel, 'done', `已重画 ${regions.length} 个部件`, `用时 ${elapsed}，点击查看`);
      }
      return result.failedRegions.length < regions.length;
    } catch (reason) {
      if (!this.#deleted.has(runId) && (reason instanceof Error ? reason.message : '') !== 'RESKIN_RUN_DELETED') {
        this.setProblem(runId, { text: problemFor(reason).text });
      }
      return false;
    } finally {
      this.#setTask(runId, null);
      this.#bumpRuns(runId);
      this.#emit();
    }
  }

  /** Runs standalone exploded sheet generation for one run without blocking other runs. */
  async runExploded(input: {
    runId: string;
    where: ReskinAt;
    note: string;
    extraRef: Blob | null;
    choice: ReskinModelChoice | null;
    fake: boolean;
    displayLabel: string;
    beforeCount: number;
    customPrompt?: string | null;
  }): Promise<boolean> {
    const { runId, where, note, extraRef, choice, fake, displayLabel, beforeCount, customPrompt } = input;
    if (this.#tasks[runId]) return false;
    const startedAt = Date.now();
    this.clearMessages(runId);
    this.#setTask(runId, {
      runId,
      kind: 'exploded',
      runningAt: where,
      startedAt,
      title: `${displayLabel} · 自由拆件图`,
      subject: '自由拆件图',
      redraw: beforeCount > 0,
      expectedRequests: 1,
      fake,
      ...describeGenerationModel(choice, fake),
      progress: { stage: 'generating' },
      autoAdvance: false,
    });

    try {
      const updated = await generateExplodedSheet(runId, note, choice, (stage, detail) => {
        this.#patchTask(runId, { progress: { stage, detail } });
      }, undefined, extraRef, customPrompt);
      if (this.#deleted.has(runId)) return false;
      if (updated.errorCode === 'RESKIN_RECEIVE_PAUSED') {
        this.setNotice(runId, ERROR_TEXT.RESKIN_RECEIVE_PAUSED);
        return false;
      }
      const elapsed = formatDurationCompact(Date.now() - startedAt);
      const afterCount = updated.requests.filter((entry) => entry.kind === 'exploded' && entry.status === 'received').length;
      if (afterCount > beforeCount) {
        this.setOutcome(runId, { tone: 'done', kind: 'exploded', title: '自由拆件图已生成完成', detail: `用时 ${elapsed} · 可切换透明底/原图预览或下载 PNG` });
        this.#pushBackgroundAlert(runId, displayLabel, 'done', '自由拆件图已生成', `用时 ${elapsed}，点击查看`);
      } else {
        const lastExploded = updated.requests.filter((entry) => entry.kind === 'exploded').at(-1);
        if (lastExploded?.status === 'cancelled') {
          this.setOutcome(runId, { tone: 'cancelled', kind: 'exploded', title: '已取消自由拆件图生成', detail: `已用时 ${elapsed}` });
        }
      }
      return afterCount > beforeCount;
    } catch (reason) {
      if (!this.#deleted.has(runId) && (reason instanceof Error ? reason.message : '') !== 'RESKIN_RUN_DELETED') {
        this.setProblem(runId, { text: problemFor(reason).text });
      }
      return false;
    } finally {
      this.#setTask(runId, null);
      this.#bumpRuns(runId);
      this.#emit();
    }
  }

  /** Runs a local edit (step move, version pick, widen, upload, etc.) locked only to `runId`. */
  async runLocalEdit<T>(input: {
    runId: string;
    where: ReskinAt;
    displayLabel: string;
    fake: boolean;
    working?: LocalWorkingHint | null;
    action: () => Promise<T>;
    /** Runs inside the same busy lock after `action` resolves (e.g. loading the next step view); return `true` when the view is already synced to skip a duplicate `runRevisions` reload. */
    afterSuccess?: (value: T) => Promise<boolean | void> | boolean | void;
  }): Promise<{ ok: true; value: T } | { ok: false; error?: ReskinProblem }> {
    const { runId, where, displayLabel, fake, working = null, action, afterSuccess } = input;
    if (this.#tasks[runId]) return { ok: false };
    this.clearMessages(runId);
    this.#setTask(runId, {
      runId,
      kind: 'edit',
      runningAt: where,
      startedAt: Date.now(),
      title: displayLabel,
      subject: '',
      redraw: false,
      expectedRequests: 0,
      fake,
      progress: { stage: 'processing' },
      autoAdvance: false,
      working,
    });
    let viewSynced = false;
    try {
      const value = await action();
      if (afterSuccess && !this.#deleted.has(runId)) {
        viewSynced = (await afterSuccess(value)) === true;
      }
      return { ok: true, value };
    } catch (reason) {
      if (!this.#deleted.has(runId) && (reason instanceof Error ? reason.message : '') !== 'RESKIN_RUN_DELETED') {
        const prob = { text: problemFor(reason).text };
        this.setProblem(runId, prob);
        return { ok: false, error: prob };
      }
      return { ok: false };
    } finally {
      if (runId in this.#tasks) {
        const next = { ...this.#tasks };
        delete next[runId];
        this.#tasks = next;
      }
      this.#bumpRuns(viewSynced ? undefined : runId);
      this.#emit();
    }
  }

  /** 1-click Step 3 budget-cap fallback: switches all `'redesign'` companions on `runId` to `'harmonize'` and re-lays out Stage B sheets locally. */
  async switchCompanionsToHarmonize(runId: string, displayLabel = '切换副主体策略'): Promise<ReskinRunRecord | null> {
    const res = await this.runLocalEdit({
      runId,
      where: 'sheets',
      displayLabel,
      fake: true,
      action: () => switchRunCompanionsToHarmonize(runId),
    });
    if (res.ok) {
      this.setNotice(runId, '已将副主体切换为仅同调换色（0 额外请求），可直接点击开始生成部件图。');
      return res.value;
    }
    return null;
  }

  /** Resumes interrupted runs from IndexedDB inside TaskManager so UI keeps live generating status & refreshes when recovered. */
  resumePendingRuns(deps?: ReskinServiceDeps): Promise<ReskinRunRecord[]> {
    if (this.#resumePromise) return this.#resumePromise;
    const work = resumePendingRuns(deps, {
      onStart: (record) => {
        if (this.#deleted.has(record.runId) || this.#tasks[record.runId]) return;
        this.#setTask(record.runId, describePendingRunTask(record));
        this.setNotice(record.runId, RESUME_NOTICE);
      },
      onProgress: (record, stage, detail) => {
        if (this.#deleted.has(record.runId)) return;
        this.#patchTask(record.runId, {
          ...(detail?.of ? { expectedRequests: detail.of } : {}),
          progress: { stage, detail },
        });
      },
      onFinish: (record, meta) => {
        if (this.#deleted.has(record.runId)) return;
        const prevTask = this.#tasks[record.runId];
        const fallback = describePendingRunTask(record);
        const subject = prevTask?.subject || fallback.subject;
        const kind: Exclude<LiveTaskKind, 'edit'> = prevTask && prevTask.kind !== 'edit'
          ? prevTask.kind
          : (fallback.kind !== 'edit' ? fallback.kind : 'generate');
        const displayLabel = labelOfRecord(record);
        if (record.runId in this.#tasks) {
          const next = { ...this.#tasks };
          delete next[record.runId];
          this.#tasks = next;
        }
        if (this.#notices[record.runId] === RESUME_NOTICE) {
          const nextNotices = { ...this.#notices };
          delete nextNotices[record.runId];
          this.#notices = nextNotices;
        }
        if (record.errorCode === 'RESKIN_RECEIVE_PAUSED') {
          this.setNotice(record.runId, ERROR_TEXT.RESKIN_RECEIVE_PAUSED);
        } else if (meta.recoveredCount > 0) {
          const unsentSuffix = meta.interruptedUnsentCount > 0
            ? `；另有 ${meta.interruptedUnsentCount} 项切换页面前尚未发出，可直接继续补发`
            : '';
          this.setOutcome(record.runId, {
            tone: meta.interruptedUnsentCount > 0 ? 'warn' : 'done',
            kind,
            title: `已自动接回后台生成的${subject}`,
            detail: `未重复发送或扣费${unsentSuffix}`,
          });
          this.#pushBackgroundAlert(record.runId, displayLabel, 'done', `已接回${subject}`, '后台任务已完成，未重复扣费');
        } else if (meta.interruptedUnsentCount > 0 && (record.checkpoint === 'design' || record.checkpoint === 'pose')) {
          this.setNotice(record.runId, '上次切换页面时请求尚未发出（未扣额度），可直接点击按钮重新生成。');
        }
        this.#bumpRuns(record.runId);
        this.#emit();
      },
    }).finally(() => {
      this.#resumePromise = null;
      this.#bumpRuns();
      this.#emit();
    });
    this.#resumePromise = work;
    return work;
  }

  async cancelRun(runId: string): Promise<void> {
    this.#autoPaused.add(runId);
    await cancelReskinRun(runId);
    this.#bumpRuns(runId);
    this.#emit();
  }

  async deleteRun(runId: string): Promise<void> {
    this.#deleted.add(runId);
    this.#autoPaused.add(runId);
    this.#setTask(runId, null);
    this.clearMessages(runId);
    this.clearDraftPrompts(runId);
    this.#alerts = this.#alerts.filter((entry) => entry.runId !== runId);
    this.#emit();
    try {
      await deleteReskinRun(runId);
    } finally {
      this.#deleted.delete(runId);
      this.#autoPaused.delete(runId);
      this.#bumpRuns(runId);
      this.#emit();
    }
  }
}

export const reskinTaskManager = new ReskinTaskManager();

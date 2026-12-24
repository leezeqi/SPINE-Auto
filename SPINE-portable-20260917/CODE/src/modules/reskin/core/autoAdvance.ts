// Pure auto-advance state machine for reskin runs: design -> pose -> sheets -> preview.
// Pure module: no DOM, no bare package imports.

import type { PoseVisualAudit, ReskinCheckpoint, ReskinRunRecord } from './contracts.ts';
import { latestDesign, latestPose, latestSheetGroup } from './revisions.ts';

export type AutoAdvanceStage = 'queued' | 'preparing' | 'generating' | 'processing' | 'repainting' | 'done';
export type AutoAdvanceProgress = { stage: AutoAdvanceStage; detail?: { sheet: number; of: number } };
export type AutoAdvanceStepKind = 'prepare' | 'design' | 'pose' | 'generate';

export type AutoAdvanceDeps<TChoice = unknown> = {
  getRun: (runId: string) => Promise<ReskinRunRecord | undefined>;
  generateDesign: (runId: string, choice: TChoice | null, onProgress: (stage: AutoAdvanceStage, detail?: { sheet: number; of: number }) => void, customPrompt?: string | null) => Promise<ReskinRunRecord>;
  acceptDesign: (runId: string) => Promise<ReskinRunRecord>;
  drawPose: (runId: string, note: string, choice: TChoice | null, onProgress: (stage: AutoAdvanceStage, detail?: { sheet: number; of: number }) => void, customPrompt?: string | null) => Promise<ReskinRunRecord>;
  auditPose?: (runId: string, poseIndex: number) => Promise<PoseVisualAudit | null>;
  acceptPose: (runId: string) => Promise<ReskinRunRecord>;
  generateReskinRun: (runId: string, choice: TChoice | null, onProgress: (stage: AutoAdvanceStage, detail?: { sheet: number; of: number }) => void, customPrompts?: Readonly<Record<string, string>>) => Promise<ReskinRunRecord>;
  setReskinCheckpoint: (runId: string, to: ReskinCheckpoint | 'done') => Promise<ReskinRunRecord>;
  setReskinMeta: (runId: string, patch: { skinName?: string; autoAdvance?: boolean }) => Promise<ReskinRunRecord | undefined>;
};

function hasEarlyFailure(record: ReskinRunRecord, step: 'design' | 'pose'): boolean {
  const last = record.requests.filter((request) => request.kind === step && (step === 'design' || request.design === record.design)).at(-1);
  return Boolean(last && last.status !== 'received' && last.status !== 'cancelled');
}

/**
 * Advances a run from its current checkpoint (`design` / `pose` / `sheets` / `generated`) to `preview`,
 * stopping immediately on failure, cancellation, deletion, or manual pause so paid calls are never wasted.
 */
export async function executeAutoAdvancePipeline<TChoice = unknown>(options: {
  runId: string;
  choice: TChoice | null;
  customPrompts?: Readonly<Record<string, string>>;
  isStopped: () => boolean;
  isDeleted: () => boolean;
  onStepUpdate: (update: {
    kind: AutoAdvanceStepKind;
    runningAt: ReskinCheckpoint | 'done';
    subject: string;
    expectedRequests: number;
    autoStepText: string;
    progress: AutoAdvanceProgress;
  }) => void;
  onRecordChanged: () => void;
  deps: AutoAdvanceDeps<TChoice>;
}): Promise<{
  status: 'reached-preview' | 'paused-manual' | 'paused-budget' | 'paused-pose-qa' | 'cancelled' | 'deleted' | 'paused-network' | 'failed';
  record: ReskinRunRecord | null;
  errorCode: string | null;
  budgetDetail?: { projectedTotal: number; cap: number; paidSoFar: number; pendingWave: number };
  poseQaSummary?: string;
}> {
  const { runId, choice, deps } = options;
  let poseQaRetries = 0;
  let pendingAuditPoseIdx: number | null = null;

  for (let guard = 0; guard < 12; guard += 1) {
    if (options.isDeleted()) return { status: 'deleted', record: null, errorCode: null };
    const record = await deps.getRun(runId);
    if (!record) return { status: 'deleted', record: null, errorCode: null };

    if (options.isStopped()) {
      await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
      options.onRecordChanged();
      return { status: 'paused-manual', record, errorCode: null };
    }

    if (record.status === 'cancelled') {
      await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
      options.onRecordChanged();
      return { status: 'cancelled', record, errorCode: null };
    }
    if (record.errorCode === 'RESKIN_RECEIVE_PAUSED') {
      await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
      options.onRecordChanged();
      return { status: 'paused-network', record, errorCode: 'RESKIN_RECEIVE_PAUSED' };
    }
    if (record.status === 'done' || (record.status === 'waiting' && record.checkpoint === 'preview')) {
      if (record.autoAdvance) await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
      options.onRecordChanged();
      return { status: 'reached-preview', record, errorCode: null };
    }
    if (record.status !== 'waiting') {
      await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
      options.onRecordChanged();
      return { status: 'failed', record, errorCode: record.errorCode ?? record.status };
    }

    if (record.checkpoint === 'design') {
      if (latestDesign(record.requests) === null) {
        options.onStepUpdate({
          kind: 'design', runningAt: 'design', subject: '三视图', expectedRequests: 1,
          autoStepText: '自动直出 · 三视图', progress: { stage: 'generating' },
        });
        const next = await deps.generateDesign(runId, choice, (stage, detail) => {
          options.onStepUpdate({
            kind: 'design', runningAt: 'design', subject: '三视图', expectedRequests: 1,
            autoStepText: '自动直出 · 三视图', progress: { stage, detail },
          });
        }, options.customPrompts?.['design']);
        options.onRecordChanged();
        if (options.isDeleted()) return { status: 'deleted', record: null, errorCode: null };
        if (next.errorCode === 'RESKIN_RECEIVE_PAUSED') {
          await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
          return { status: 'paused-network', record: next, errorCode: 'RESKIN_RECEIVE_PAUSED' };
        }
        if (next.status === 'cancelled') {
          await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
          return { status: 'cancelled', record: next, errorCode: null };
        }
        if (hasEarlyFailure(next, 'design') || latestDesign(next.requests) === null) {
          await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
          return { status: 'failed', record: next, errorCode: next.errorCode ?? 'RESKIN_FAILED' };
        }
      }
      if (options.isStopped()) {
        await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
        options.onRecordChanged();
        return { status: 'paused-manual', record: (await deps.getRun(runId)) ?? record, errorCode: null };
      }
      await deps.acceptDesign(runId);
      options.onRecordChanged();
      continue;
    }

    if (record.checkpoint === 'pose') {
      const hasPose = latestPose(record.requests, record.design) !== null;
      if (!hasPose) {
        options.onStepUpdate({
          kind: 'pose', runningAt: 'pose', subject: '同姿势图', expectedRequests: 1,
          autoStepText: '自动直出 · 同姿势图', progress: { stage: 'generating' },
        });
        const next = await deps.drawPose(runId, '', choice, (stage, detail) => {
          options.onStepUpdate({
            kind: 'pose', runningAt: 'pose', subject: '同姿势图', expectedRequests: 1,
            autoStepText: '自动直出 · 同姿势图', progress: { stage, detail },
          });
        }, options.customPrompts?.['pose']);
        options.onRecordChanged();
        if (options.isDeleted()) return { status: 'deleted', record: null, errorCode: null };
        if (next.errorCode === 'RESKIN_RECEIVE_PAUSED') {
          await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
          return { status: 'paused-network', record: next, errorCode: 'RESKIN_RECEIVE_PAUSED' };
        }
        const lastPose = next.requests.filter((req) => req.kind === 'pose' && req.design === next.design).at(-1);
        if (next.status === 'cancelled' || lastPose?.status === 'cancelled') {
          await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
          return { status: 'cancelled', record: next, errorCode: null };
        }
        const drawnPoseIdx = latestPose(next.requests, next.design);
        if (hasEarlyFailure(next, 'pose') || drawnPoseIdx === null) {
          await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
          return { status: 'failed', record: next, errorCode: next.errorCode ?? 'RESKIN_FAILED' };
        }
        if (deps.auditPose) {
          pendingAuditPoseIdx = drawnPoseIdx;
        }
      }
      if (pendingAuditPoseIdx !== null && deps.auditPose) {
        if (options.isStopped()) {
          await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
          options.onRecordChanged();
          return { status: 'paused-manual', record: (await deps.getRun(runId)) ?? record, errorCode: null };
        }
        options.onStepUpdate({
          kind: 'pose', runningAt: 'pose', subject: '同姿势图', expectedRequests: 0,
          autoStepText: '自动直出 · 视觉AI验收同姿势图', progress: { stage: 'processing' },
        });
        const audit = await deps.auditPose(runId, pendingAuditPoseIdx);
        pendingAuditPoseIdx = null;
        options.onRecordChanged();
        if (options.isDeleted()) return { status: 'deleted', record: null, errorCode: null };
        if (options.isStopped()) {
          await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
          options.onRecordChanged();
          return { status: 'paused-manual', record: (await deps.getRun(runId)) ?? record, errorCode: null };
        }
        if (audit?.status === 'fail') {
          if (poseQaRetries < 1) {
            poseQaRetries += 1;
            const retryNote = (audit.fixPrompt || audit.summary || '').trim();
            options.onStepUpdate({
              kind: 'pose', runningAt: 'pose', subject: '同姿势图', expectedRequests: 1,
              autoStepText: '自动直出 · 质检未过，自动重抽同姿势图', progress: { stage: 'generating' },
            });
            const retried = await deps.drawPose(runId, retryNote, choice, (stage, detail) => {
              options.onStepUpdate({
                kind: 'pose', runningAt: 'pose', subject: '同姿势图', expectedRequests: 1,
                autoStepText: '自动直出 · 质检未过，自动重抽同姿势图', progress: { stage, detail },
              });
            }, null);
            options.onRecordChanged();
            if (options.isDeleted()) return { status: 'deleted', record: null, errorCode: null };
            if (retried.errorCode === 'RESKIN_RECEIVE_PAUSED') {
              await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
              return { status: 'paused-network', record: retried, errorCode: 'RESKIN_RECEIVE_PAUSED' };
            }
            const lastRetry = retried.requests.filter((req) => req.kind === 'pose' && req.design === retried.design).at(-1);
            if (retried.status === 'cancelled' || lastRetry?.status === 'cancelled') {
              await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
              return { status: 'cancelled', record: retried, errorCode: null };
            }
            const retriedPoseIdx = latestPose(retried.requests, retried.design);
            if (hasEarlyFailure(retried, 'pose') || retriedPoseIdx === null) {
              await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
              return { status: 'failed', record: retried, errorCode: retried.errorCode ?? 'RESKIN_FAILED' };
            }
            pendingAuditPoseIdx = retriedPoseIdx;
            continue;
          }
          await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
          options.onRecordChanged();
          return {
            status: 'paused-pose-qa',
            record: (await deps.getRun(runId)) ?? record,
            errorCode: null,
            poseQaSummary: audit.summary,
          };
        }
      }
      if (options.isStopped()) {
        await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
        options.onRecordChanged();
        return { status: 'paused-manual', record: (await deps.getRun(runId)) ?? record, errorCode: null };
      }
      options.onStepUpdate({
        kind: 'prepare', runningAt: 'sheets', subject: '部件版', expectedRequests: 0,
        autoStepText: '自动直出 · 排部件版', progress: { stage: 'preparing' },
      });
      await deps.acceptPose(runId);
      options.onRecordChanged();
      continue;
    }

    if (record.checkpoint === 'sheets') {
      if (options.isStopped()) {
        await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
        options.onRecordChanged();
        return { status: 'paused-manual', record, errorCode: null };
      }
      const activeWave = latestSheetGroup(record.requests);
      const waveSheets = record.requests.filter((req) => req.kind === 'sheet' && req.group === activeWave);
      const waveWeapons = record.requests.filter((req) => req.kind === 'weapon' && req.group === activeWave);
      const pendingSheets = waveSheets.filter((req) => req.status !== 'received').length;
      const pendingWeapons = waveWeapons.filter((req) => req.status === 'pending' || req.status === 'sent').length;
      const expected = Math.max(1, pendingSheets + pendingWeapons || (waveSheets.length + waveWeapons.length));
      const cap = typeof record.autoBudgetCap === 'number' && Number.isFinite(record.autoBudgetCap) && record.autoBudgetCap > 0
        ? Math.floor(record.autoBudgetCap)
        : null;
      if (cap !== null) {
        const paidSoFar = record.requests.filter((req) => (
          !req.uploaded
          && !(req.group === activeWave && (req.kind === 'sheet' || req.kind === 'weapon') && req.status !== 'received')
          && (req.status === 'received' || req.status === 'sent' || (req.status === 'unknown' && Boolean(req.operationId)))
        )).length;
        const pendingUnpaid = waveSheets.filter((req) => !req.uploaded && req.status === 'pending' && !req.operationId).length
          + waveWeapons.filter((req) => !req.uploaded && req.status === 'pending' && !req.operationId).length;
        const projectedTotal = paidSoFar + pendingUnpaid;
        if (pendingUnpaid > 0 && projectedTotal > cap) {
          await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
          options.onRecordChanged();
          return {
            status: 'paused-budget',
            record: (await deps.getRun(runId)) ?? record,
            errorCode: 'RESKIN_BUDGET_CAP_EXCEEDED',
            budgetDetail: { projectedTotal, cap, paidSoFar, pendingWave: pendingUnpaid },
          };
        }
      }
      options.onStepUpdate({
        kind: 'generate', runningAt: 'generated', subject: '部件图', expectedRequests: expected,
        autoStepText: '自动直出 · 部件图', progress: { stage: 'generating' },
      });
      const next = await deps.generateReskinRun(runId, choice, (stage, detail) => {
        options.onStepUpdate({
          kind: 'generate', runningAt: 'generated', subject: '部件图', expectedRequests: expected,
          autoStepText: '自动直出 · 部件图', progress: { stage, detail },
        });
      }, options.customPrompts);
      options.onRecordChanged();
      if (options.isDeleted()) return { status: 'deleted', record: null, errorCode: null };
      if (next.errorCode === 'RESKIN_RECEIVE_PAUSED') {
        await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
        return { status: 'paused-network', record: next, errorCode: 'RESKIN_RECEIVE_PAUSED' };
      }
      if (next.status === 'cancelled' || next.errorCode === 'RESKIN_GENERATION_CANCELLED') {
        await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
        return { status: 'cancelled', record: next, errorCode: null };
      }
      if (next.status !== 'waiting' || next.checkpoint !== 'generated') {
        await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
        return { status: 'failed', record: next, errorCode: next.errorCode ?? next.status };
      }
      continue;
    }

    if (record.checkpoint === 'generated') {
      if (options.isStopped()) {
        await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
        options.onRecordChanged();
        return { status: 'paused-manual', record, errorCode: null };
      }
      const finalRecord = await deps.setReskinCheckpoint(runId, 'preview');
      await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
      options.onRecordChanged();
      return { status: 'reached-preview', record: finalRecord, errorCode: null };
    }

    break;
  }

  return { status: 'failed', record: await deps.getRun(runId) ?? null, errorCode: 'RESKIN_FAILED' };
}

// Pure auto-advance state machine for reskin runs: design -> pose -> sheets -> preview.
// Pure module: no DOM, no bare package imports.

import {
  BUDGET_CAP_EXCEEDED_CODE,
  getBudgetSummary,
  normalizeAutoBudgetCap,
} from '../budgetLedger.ts';
import type { PoseVisualAudit, ReskinCheckpoint, ReskinRunRecord } from './contracts.ts';
import { latestCompanionPose, latestDesign, latestPose, latestSheetGroup } from './revisions.ts';

export type AutoAdvanceStage = 'queued' | 'preparing' | 'generating' | 'processing' | 'repainting' | 'done';
export type AutoAdvanceProgress = { stage: AutoAdvanceStage; detail?: { sheet: number; of: number } };
export type AutoAdvanceStepKind = 'prepare' | 'design' | 'pose' | 'generate';

export type AutoAdvanceDeps<TChoice = unknown> = {
  getRun: (runId: string) => Promise<ReskinRunRecord | undefined>;
  generateDesign: (runId: string, choice: TChoice | null, onProgress: (stage: AutoAdvanceStage, detail?: { sheet: number; of: number }) => void, customPrompt?: string | null) => Promise<ReskinRunRecord>;
  acceptDesign: (runId: string) => Promise<ReskinRunRecord>;
  drawPose: (
    runId: string,
    note: string,
    choice: TChoice | null,
    onProgress: (stage: AutoAdvanceStage, detail?: { sheet: number; of: number }) => void,
    customPrompt?: string | null,
    targetTrackEntityId?: string | null,
    customPrompts?: Readonly<Record<string, string>>,
  ) => Promise<ReskinRunRecord>;
  auditPose?: (runId: string, poseIndex: number) => Promise<PoseVisualAudit | null>;
  acceptPose: (runId: string) => Promise<ReskinRunRecord>;
  generateReskinRun: (runId: string, choice: TChoice | null, onProgress: (stage: AutoAdvanceStage, detail?: { sheet: number; of: number }) => void, customPrompts?: Readonly<Record<string, string>>) => Promise<ReskinRunRecord>;
  setReskinCheckpoint: (runId: string, to: ReskinCheckpoint | 'done') => Promise<ReskinRunRecord>;
  setReskinMeta: (runId: string, patch: { skinName?: string; autoAdvance?: boolean }) => Promise<ReskinRunRecord | undefined>;
};

function extractErrorCode(error: unknown): string {
  if (error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string') {
    return (error as { code: string }).code;
  }
  return error instanceof Error ? error.message : 'RESKIN_FAILED';
}

function expectedRedesignCompanionIdsOf(record: ReskinRunRecord): string[] {
  const policies = record.companionPolicies ?? record.userConfig?.companionPolicies;
  if (record.executionPlan?.activeCompanionIds) {
    return record.executionPlan.activeCompanionIds.filter(
      (id) => !policies || !policies[id] || policies[id] === 'redesign',
    );
  }
  const fromPolicies = policies
    ? Object.entries(policies)
        .filter(([, policy]) => policy === 'redesign')
        .map(([id]) => id)
    : [];
  const fromRequests = [
    ...new Set(
      record.requests
        .filter((r) => r.kind === 'pose' && r.trackRole === 'companion-pose' && Boolean(r.trackEntityId))
        .map((r) => r.trackEntityId!),
    ),
  ];
  const merged = [...new Set([...fromPolicies, ...fromRequests])];
  return merged.filter((id) => !policies || !policies[id] || policies[id] === 'redesign');
}

function hasEarlyFailure(record: ReskinRunRecord, step: 'design' | 'pose', sinceIndex = 0): boolean {
  const relevant = record.requests
    .slice(sinceIndex)
    .filter((request) => request.kind === step && (step === 'design' || (request.design ?? null) === (record.design ?? null)));
  if (relevant.length > 0) {
    return relevant.some((req) => req.status !== 'received' && req.status !== 'cancelled');
  }
  const last = record.requests
    .filter((request) => request.kind === step && (step === 'design' || (request.design ?? null) === (record.design ?? null)))
    .at(-1);
  return Boolean(last && last.status !== 'received' && last.status !== 'cancelled');
}

function hasBudgetCapFailure(record: ReskinRunRecord, sinceIndex = 0): boolean {
  if (record.errorCode === BUDGET_CAP_EXCEEDED_CODE) return true;
  if (sinceIndex > 0 && record.requests.slice(sinceIndex).some((r) => r.errorCode === BUDGET_CAP_EXCEEDED_CODE)) {
    return true;
  }
  const last = record.requests.at(-1);
  return Boolean(last && last.errorCode === BUDGET_CAP_EXCEEDED_CODE);
}

async function resolvePaidQuotaSoFar(record: ReskinRunRecord, activeWaveToExclude?: number): Promise<number> {
  const ledger = await getBudgetSummary({
    runId: record.runId,
    ...(record.batchId ? { batchId: record.batchId } : {}),
    recordRequests: record.requests,
    activeWaveToExclude,
  });
  return ledger.occupied;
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
  const poseQaRetriesByTrack = new Map<string, number>();
  const pendingAuditQueue: Array<{ trackKey: string; targetEntityId: string; poseIndex: number }> = [];
  const queuedAuditPoseIndices = new Set<number>();

  const enqueuePoseAudit = (trackKey: string, targetEntityId: string, poseIndex: number) => {
    if (!deps.auditPose || queuedAuditPoseIndices.has(poseIndex)) return;
    queuedAuditPoseIndices.add(poseIndex);
    pendingAuditQueue.push({ trackKey, targetEntityId, poseIndex });
  };

  const checkPreStepBudget = async (record: ReskinRunRecord, pendingWave: number, activeWaveToExclude?: number) => {
    const cap = normalizeAutoBudgetCap(record.autoBudgetCap);
    if (cap === null || pendingWave <= 0) return null;
    const paidSoFar = await resolvePaidQuotaSoFar(record, activeWaveToExclude);
    const projectedTotal = paidSoFar + pendingWave;
    if (projectedTotal <= cap) return null;
    await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
    options.onRecordChanged();
    return {
      status: 'paused-budget' as const,
      record: (await deps.getRun(runId)) ?? record,
      errorCode: BUDGET_CAP_EXCEEDED_CODE,
      budgetDetail: { projectedTotal, cap, paidSoFar, pendingWave },
    };
  };

  const pauseOnTransportBudgetExceeded = async (next: ReskinRunRecord, pendingWave: number) => {
    const cap = normalizeAutoBudgetCap(next.autoBudgetCap) ?? 1;
    const paidSoFar = await resolvePaidQuotaSoFar(next);
    await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
    options.onRecordChanged();
    return {
      status: 'paused-budget' as const,
      record: next,
      errorCode: BUDGET_CAP_EXCEEDED_CODE,
      budgetDetail: { projectedTotal: paidSoFar + pendingWave, cap, paidSoFar, pendingWave },
    };
  };

  for (let guard = 0; guard < 24; guard += 1) {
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
    if (hasBudgetCapFailure(record)) {
      return pauseOnTransportBudgetExceeded(record, 1);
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
        const budgetPause = await checkPreStepBudget(record, 1);
        if (budgetPause) return budgetPause;

        const beforeCount = record.requests.length;
        options.onStepUpdate({
          kind: 'design', runningAt: 'design', subject: '三视图', expectedRequests: 1,
          autoStepText: '自动直出 · 三视图', progress: { stage: 'generating' },
        });
        let next: ReskinRunRecord;
        try {
          next = await deps.generateDesign(runId, choice, (stage, detail) => {
            options.onStepUpdate({
              kind: 'design', runningAt: 'design', subject: '三视图', expectedRequests: 1,
              autoStepText: '自动直出 · 三视图', progress: { stage, detail },
            });
          }, options.customPrompts?.['design']);
        } catch (err) {
          if (extractErrorCode(err) === BUDGET_CAP_EXCEEDED_CODE) {
            return pauseOnTransportBudgetExceeded((await deps.getRun(runId)) ?? record, 1);
          }
          throw err;
        }
        options.onRecordChanged();
        if (options.isDeleted()) return { status: 'deleted', record: null, errorCode: null };
        if (next.errorCode === 'RESKIN_RECEIVE_PAUSED') {
          await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
          return { status: 'paused-network', record: next, errorCode: 'RESKIN_RECEIVE_PAUSED' };
        }
        if (hasBudgetCapFailure(next, beforeCount)) {
          return pauseOnTransportBudgetExceeded(next, 1);
        }
        if (next.status === 'cancelled') {
          await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
          return { status: 'cancelled', record: next, errorCode: null };
        }
        if (hasEarlyFailure(next, 'design', beforeCount) || latestDesign(next.requests) === null) {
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
      const expectedCompanions = expectedRedesignCompanionIdsOf(record);
      const protPoseIdx = latestPose(record.requests, record.design);
      const missingProtagonist = protPoseIdx === null;
      const missingCompanions = expectedCompanions.filter(
        (compId) => latestCompanionPose(record.requests, record.design, compId) === null,
      );
      const missingPoseTrackCount = (missingProtagonist ? 1 : 0) + missingCompanions.length;

      if (missingPoseTrackCount > 0) {
        const budgetPause = await checkPreStepBudget(record, missingPoseTrackCount);
        if (budgetPause) return budgetPause;

        const runPoseDrawBatch = async (
          targetTrackEntityId: string | null,
          trackCustomPrompt: string | null | undefined,
          expectedReqs: number,
        ): Promise<{ ok: true; next: ReskinRunRecord } | { ok: false; outcome: Awaited<ReturnType<typeof executeAutoAdvancePipeline>> }> => {
          const beforeCount = ((await deps.getRun(runId)) ?? record).requests.length;
          options.onStepUpdate({
            kind: 'pose', runningAt: 'pose', subject: '同姿势图', expectedRequests: expectedReqs,
            autoStepText: '自动直出 · 同姿势图', progress: { stage: 'generating' },
          });
          let next: ReskinRunRecord;
          try {
            next = await deps.drawPose(
              runId,
              '',
              choice,
              (stage, detail) => {
                options.onStepUpdate({
                  kind: 'pose', runningAt: 'pose', subject: '同姿势图', expectedRequests: expectedReqs,
                  autoStepText: '自动直出 · 同姿势图', progress: { stage, detail },
                });
              },
              trackCustomPrompt ?? null,
              targetTrackEntityId,
              options.customPrompts,
            );
          } catch (err) {
            if (extractErrorCode(err) === BUDGET_CAP_EXCEEDED_CODE) {
              return {
                ok: false,
                outcome: await pauseOnTransportBudgetExceeded((await deps.getRun(runId)) ?? record, expectedReqs),
              };
            }
            throw err;
          }
          options.onRecordChanged();
          if (options.isDeleted()) {
            return { ok: false, outcome: { status: 'deleted', record: null, errorCode: null } };
          }
          if (next.errorCode === 'RESKIN_RECEIVE_PAUSED') {
            await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
            return { ok: false, outcome: { status: 'paused-network', record: next, errorCode: 'RESKIN_RECEIVE_PAUSED' } };
          }
          if (hasBudgetCapFailure(next, beforeCount)) {
            return { ok: false, outcome: await pauseOnTransportBudgetExceeded(next, expectedReqs) };
          }
          const batchPoses = next.requests
            .map((req, idx) => ({ req, idx }))
            .slice(beforeCount)
            .filter(({ req }) => req.kind === 'pose' && (req.design ?? null) === (next.design ?? null));
          if (next.status === 'cancelled' || batchPoses.some(({ req }) => req.status === 'cancelled')) {
            await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
            return { ok: false, outcome: { status: 'cancelled', record: next, errorCode: null } };
          }
          const failedEntry = batchPoses.find(({ req }) => req.status !== 'received');
          if (failedEntry || hasEarlyFailure(next, 'pose', beforeCount) || batchPoses.length === 0) {
            await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
            return {
              ok: false,
              outcome: {
                status: 'failed',
                record: next,
                errorCode: failedEntry?.req.errorCode ?? next.errorCode ?? 'RESKIN_FAILED',
              },
            };
          }
          for (const { req, idx } of batchPoses) {
            if (req.trackRole === 'companion-pose' && req.trackEntityId) {
              enqueuePoseAudit(req.trackEntityId, req.trackEntityId, idx);
            } else {
              enqueuePoseAudit('protagonist', 'protagonist', idx);
            }
          }
          return { ok: true, next };
        };

        if (missingProtagonist && missingCompanions.length === expectedCompanions.length) {
          // Initial multi-track batch (`protagonist` + all `'redesign'` companions)
          const batchRes = await runPoseDrawBatch(null, options.customPrompts?.['pose'] ?? null, missingPoseTrackCount);
          if (!batchRes.ok) return batchRes.outcome;
          const afterBatch = batchRes.next;
          const drawnProt = latestPose(afterBatch.requests, afterBatch.design);
          const stillMissingComps = expectedCompanions.filter(
            (compId) => latestCompanionPose(afterBatch.requests, afterBatch.design, compId) === null,
          );
          if (drawnProt === null || stillMissingComps.length > 0) {
            await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
            return { status: 'failed', record: afterBatch, errorCode: afterBatch.errorCode ?? 'RESKIN_FAILED' };
          }
        } else {
          // Partial Step-2 resume: draw ONLY the specific missing track(s) without redrawing completed tracks!
          if (missingProtagonist) {
            const protRes = await runPoseDrawBatch('protagonist', options.customPrompts?.['pose'] ?? null, 1);
            if (!protRes.ok) return protRes.outcome;
            if (latestPose(protRes.next.requests, protRes.next.design) === null) {
              await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
              return { status: 'failed', record: protRes.next, errorCode: protRes.next.errorCode ?? 'RESKIN_FAILED' };
            }
          }
          for (const compId of missingCompanions) {
            if (options.isStopped()) {
              await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
              options.onRecordChanged();
              return { status: 'paused-manual', record: (await deps.getRun(runId)) ?? record, errorCode: null };
            }
            const compPrompt = options.customPrompts?.[`pose:companion:${compId}`]
              ?? options.customPrompts?.[`companion-pose:${compId}`]
              ?? null;
            const compRes = await runPoseDrawBatch(compId, compPrompt, 1);
            if (!compRes.ok) return compRes.outcome;
            if (latestCompanionPose(compRes.next.requests, compRes.next.design, compId) === null) {
              await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
              return { status: 'failed', record: compRes.next, errorCode: compRes.next.errorCode ?? 'RESKIN_FAILED' };
            }
          }
        }
      }

      if (pendingAuditQueue.length > 0 && deps.auditPose) {
        let rerolledATrack = false;
        while (pendingAuditQueue.length > 0) {
          if (options.isStopped()) {
            await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
            options.onRecordChanged();
            return { status: 'paused-manual', record: (await deps.getRun(runId)) ?? record, errorCode: null };
          }
          const item = pendingAuditQueue.shift()!;
          options.onStepUpdate({
            kind: 'pose', runningAt: 'pose', subject: '同姿势图', expectedRequests: 0,
            autoStepText: '自动直出 · 视觉AI验收同姿势图', progress: { stage: 'processing' },
          });
          const audit = await deps.auditPose(runId, item.poseIndex);
          options.onRecordChanged();
          if (options.isDeleted()) return { status: 'deleted', record: null, errorCode: null };
          if (options.isStopped()) {
            await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
            options.onRecordChanged();
            return { status: 'paused-manual', record: (await deps.getRun(runId)) ?? record, errorCode: null };
          }
          if (audit?.status === 'fail') {
            const retriesSoFar = poseQaRetriesByTrack.get(item.trackKey) ?? 0;
            if (retriesSoFar < 1) {
              const latestBeforeRetry = (await deps.getRun(runId)) ?? record;
              const retryBudgetPause = await checkPreStepBudget(latestBeforeRetry, 1);
              if (retryBudgetPause) return retryBudgetPause;

              poseQaRetriesByTrack.set(item.trackKey, retriesSoFar + 1);
              const beforeRetryCount = latestBeforeRetry.requests.length;
              const retryNote = (audit.fixPrompt || audit.summary || '').trim();
              options.onStepUpdate({
                kind: 'pose', runningAt: 'pose', subject: '同姿势图', expectedRequests: 1,
                autoStepText: '自动直出 · 质检未过，自动重抽同姿势图', progress: { stage: 'generating' },
              });
              let retried: ReskinRunRecord;
              try {
                retried = await deps.drawPose(
                  runId,
                  retryNote,
                  choice,
                  (stage, detail) => {
                    options.onStepUpdate({
                      kind: 'pose', runningAt: 'pose', subject: '同姿势图', expectedRequests: 1,
                      autoStepText: '自动直出 · 质检未过，自动重抽同姿势图', progress: { stage, detail },
                    });
                  },
                  null,
                  item.targetEntityId,
                );
              } catch (err) {
                if (extractErrorCode(err) === BUDGET_CAP_EXCEEDED_CODE) {
                  return pauseOnTransportBudgetExceeded((await deps.getRun(runId)) ?? latestBeforeRetry, 1);
                }
                throw err;
              }
              options.onRecordChanged();
              if (options.isDeleted()) return { status: 'deleted', record: null, errorCode: null };
              if (retried.errorCode === 'RESKIN_RECEIVE_PAUSED') {
                await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
                return { status: 'paused-network', record: retried, errorCode: 'RESKIN_RECEIVE_PAUSED' };
              }
              if (hasBudgetCapFailure(retried, beforeRetryCount)) {
                return pauseOnTransportBudgetExceeded(retried, 1);
              }
              const retryBatch = retried.requests
                .map((req, idx) => ({ req, idx }))
                .slice(beforeRetryCount)
                .filter(({ req }) => req.kind === 'pose' && (req.design ?? null) === (retried.design ?? null));
              if (retried.status === 'cancelled' || retryBatch.some(({ req }) => req.status === 'cancelled')) {
                await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
                return { status: 'cancelled', record: retried, errorCode: null };
              }
              const retriedPoseIdx = item.targetEntityId === 'protagonist'
                ? latestPose(retried.requests, retried.design)
                : latestCompanionPose(retried.requests, retried.design, item.targetEntityId);
              if (
                retryBatch.some(({ req }) => req.status !== 'received')
                || hasEarlyFailure(retried, 'pose', beforeRetryCount)
                || retriedPoseIdx === null
              ) {
                await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
                return { status: 'failed', record: retried, errorCode: retried.errorCode ?? 'RESKIN_FAILED' };
              }
              enqueuePoseAudit(item.trackKey, item.targetEntityId, retriedPoseIdx);
              rerolledATrack = true;
              break;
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
        if (rerolledATrack) continue;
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
      const pendingUnpaid = waveSheets.filter((req) => !req.uploaded && req.status === 'pending' && !req.operationId).length
        + waveWeapons.filter((req) => !req.uploaded && req.status === 'pending' && !req.operationId).length;
      const sheetsBudgetPause = await checkPreStepBudget(record, pendingUnpaid, activeWave);
      if (sheetsBudgetPause) return sheetsBudgetPause;

      options.onStepUpdate({
        kind: 'generate', runningAt: 'generated', subject: '部件图', expectedRequests: expected,
        autoStepText: '自动直出 · 部件图', progress: { stage: 'generating' },
      });
      let next: ReskinRunRecord;
      try {
        next = await deps.generateReskinRun(runId, choice, (stage, detail) => {
          options.onStepUpdate({
            kind: 'generate', runningAt: 'generated', subject: '部件图', expectedRequests: expected,
            autoStepText: '自动直出 · 部件图', progress: { stage, detail },
          });
        }, options.customPrompts);
      } catch (err) {
        if (extractErrorCode(err) === BUDGET_CAP_EXCEEDED_CODE) {
          return pauseOnTransportBudgetExceeded((await deps.getRun(runId)) ?? record, Math.max(1, pendingUnpaid));
        }
        throw err;
      }
      options.onRecordChanged();
      if (options.isDeleted()) return { status: 'deleted', record: null, errorCode: null };
      if (next.errorCode === 'RESKIN_RECEIVE_PAUSED') {
        await deps.setReskinMeta(runId, { autoAdvance: false }).catch(() => undefined);
        return { status: 'paused-network', record: next, errorCode: 'RESKIN_RECEIVE_PAUSED' };
      }
      if (hasBudgetCapFailure(next)) {
        return pauseOnTransportBudgetExceeded(next, Math.max(1, pendingUnpaid));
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

// Pure request-recovery & VLM-cache decision helpers extracted from `runner.ts`.
// Keeps restart recovery, idempotency preservation, and VLM cache reuse deterministic and unit-testable.
// Pure module: zero DOM dependencies and zero bare npm specifiers.

import type { WorkflowGenerationReceipt } from '../workflow-generation/contracts.ts';
import type { ReskinRequest, ReskinRunRecord } from './core/contracts.ts';
import { isSheetWaveGroup, latestSheetGroup } from './core/revisions.ts';

export type VlmCacheKeyInput = {
  templateId: string;
  templateVersion: string;
  poseIndex: number;
  designIndex: number | null;
  poseHeadTurned: boolean;
  poseImageHash?: string | null;
  designImageHash?: string | null;
  modelId?: string | null;
};

/** Builds a deterministic cache key so re-laying out the same Pose Master + Design Sheet reuses prior VLM analysis with 0 network requests. */
export function buildVlmAuditCacheKey(input: VlmCacheKeyInput): string {
  return [
    input.templateId,
    input.templateVersion,
    `pose:${input.poseIndex}`,
    `design:${input.designIndex ?? 'none'}`,
    `turn:${input.poseHeadTurned ? 1 : 0}`,
    `ph:${input.poseImageHash ?? ''}`,
    `dh:${input.designImageHash ?? ''}`,
    `model:${input.modelId ?? 'auto'}`,
  ].join('|');
}

export type ReceiptRecoveryDecision =
  | { action: 'receive-available'; complete: boolean }
  | { action: 'restart-before-send'; errorCode: string }
  | { action: 'terminal'; status: 'failed' | 'cancelled' | 'unknown'; errorCode: string | null }
  | { action: 'poll' };

/**
 * Determines how the client should handle a Host generation receipt, including across Host restarts:
 * - If output 0 is already verified and `available === true` on disk (whether `status` is `'complete'`, `'receiving'`,
 *   `'unknown'`, or `'failed'` from partial multi-output interruption), recovers the verified output immediately without re-sending!
 * - If the Host restarted before upstream dispatch (`providerIssued === false`, `WORKFLOW_RESTART_BEFORE_SEND`),
 *   classifies as safe pre-send interruption (0 upstream cost).
 */
export function evaluateReceiptRecovery(receipt: Pick<
  WorkflowGenerationReceipt,
  'status' | 'providerIssued' | 'outputs' | 'errorCode'
>): ReceiptRecoveryDecision {
  const primaryOutput = receipt.outputs.find((entry) => entry.outputIndex === 0);
  if (receipt.status === 'complete') {
    if (primaryOutput?.available) {
      return { action: 'receive-available', complete: true };
    }
    return { action: 'terminal', status: 'failed', errorCode: 'WORKFLOW_OUTPUT_UNRECOVERABLE' };
  }

  // Even if the Host restarted mid-receive (`status === 'unknown'` or `'failed'` on partial multi-output),
  // a hash-verified `outputIndex === 0` on disk is 100% valid and recoverable!
  if (
    primaryOutput?.available
    && (receipt.status === 'unknown' || receipt.status === 'failed' || receipt.status === 'cancelled')
  ) {
    return { action: 'receive-available', complete: false };
  }

  if (
    receipt.status === 'cancelled'
    && !receipt.providerIssued
    && receipt.errorCode === 'WORKFLOW_RESTART_BEFORE_SEND'
  ) {
    return { action: 'restart-before-send', errorCode: 'WORKFLOW_RESTART_BEFORE_SEND' };
  }

  if (receipt.status === 'failed' || receipt.status === 'unknown' || receipt.status === 'cancelled') {
    return { action: 'terminal', status: receipt.status, errorCode: receipt.errorCode ?? null };
  }

  return { action: 'poll' };
}

/**
 * Resets unfinished active-wave requests for retry while preserving `operationId` on `'unknown'` requests
 * so a pre-retry Host probe can still recover late-arriving files before issuing any new paid operationId!
 */
export function prepareWaveForRetryPreservingUnknown(requests: ReskinRequest[]): {
  resetIndexes: number[];
  unknownWithOperationIndexes: number[];
} {
  const activeWave = latestSheetGroup(requests);
  const waveHasSheets = isSheetWaveGroup(requests, activeWave);
  const resetIndexes: number[] = [];
  const unknownWithOperationIndexes: number[] = [];

  requests.forEach((request, index) => {
    if (
      request.status === 'received'
      || request.group !== activeWave
      || !(request.kind === 'sheet' || (request.kind === 'weapon' && waveHasSheets))
    ) {
      return;
    }
    if (request.status === 'unknown' && request.operationId) {
      // Keep `operationId` and `status: 'unknown'` until we verify on the Host right before re-sending!
      unknownWithOperationIndexes.push(index);
      return;
    }
    request.status = 'pending';
    request.operationId = null;
    request.finalPrompt = null;
    request.errorCode = null;
    resetIndexes.push(index);
  });

  return { resetIndexes, unknownWithOperationIndexes };
}

export type UnrecoverableWaveSummary = {
  recoveredCount: number;
  unknownCount: number;
  pendingUnchargedCount: number;
  reRequestCount: number;
  noticeText: string | null;
};

/** Summarizes exact recovery vs re-request scope & cost impact after a server restart or interrupted wave. */
export function summarizeInterruptedWaveRecovery(record: Pick<ReskinRunRecord, 'requests'>): UnrecoverableWaveSummary {
  const activeWave = latestSheetGroup(record.requests);
  const waveHasSheets = isSheetWaveGroup(record.requests, activeWave);
  const relevant = record.requests.filter((req) => (
    req.group === activeWave && (req.kind === 'sheet' || (req.kind === 'weapon' && waveHasSheets))
  ));

  let recoveredCount = 0;
  let unknownCount = 0;
  let pendingUnchargedCount = 0;
  for (const req of relevant) {
    if (req.status === 'received') recoveredCount += 1;
    else if (req.status === 'unknown' && req.operationId) unknownCount += 1;
    else pendingUnchargedCount += 1;
  }

  const reRequestCount = unknownCount + pendingUnchargedCount;
  if (unknownCount === 0) {
    return {
      recoveredCount,
      unknownCount: 0,
      pendingUnchargedCount,
      reRequestCount,
      noticeText: null,
    };
  }

  const keptClause = recoveredCount > 0 ? `已找回并保留 ${recoveredCount} 张有效结果（不会重复计费）；` : '';
  const pendingClause = pendingUnchargedCount > 0 ? `另有 ${pendingUnchargedCount} 张尚未发出；` : '';
  return {
    recoveredCount,
    unknownCount,
    pendingUnchargedCount,
    reRequestCount,
    noticeText: `${keptClause}${pendingClause}有 ${unknownCount} 张在服务重启前已发出但未落盘，无法找回——若点击「开始生成」补发未完成项，将重新发送 ${reRequestCount} 次生图请求（可能对这 ${unknownCount} 张产生二次计费）。`,
  };
}

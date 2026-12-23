import { compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord } from '../workspace-records/roleProductionRecords.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import type { RoleProductionTaskRunV1 } from './taskRunContracts.ts';
import {
  parseProductionTaskResultEvidenceV1,
  productionTaskResultEvidenceEntityId,
  type ProductionTaskResultEvidenceV1,
} from './taskResultEvidenceContracts.ts';

export function commitProductionTaskResultEvidence(kernel: WorkspaceKernel, input: {
  taskRun: RoleProductionTaskRunV1;
  attemptId: string;
  inputRevisions: string[];
  outputRevisions: string[];
  primaryOutputRevision: string;
  now?: string;
}): ProductionTaskResultEvidenceV1 {
  if (input.taskRun.scope.kind !== 'production') throw evidenceError('TASK_RESULT_SCOPE_INVALID');
  const scope = input.taskRun.scope.production;
  if (input.taskRun.currentAttemptId !== input.attemptId) throw evidenceError('TASK_RESULT_ATTEMPT_INVALID');
  const core = {
    schemaVersion: 'production-result-evidence-1' as const,
    evidenceId: productionTaskResultEvidenceEntityId(input.taskRun.taskRunId, input.attemptId),
    projectId: scope.projectId,
    draftId: scope.draftId,
    planBasisRevision: scope.planBasisRevision,
    productionTaskIdHash: workspaceHash(input.taskRun.taskId),
    taskRunId: input.taskRun.taskRunId,
    attemptId: input.attemptId,
    taskRunKind: input.taskRun.taskKind,
    inputHash: input.taskRun.inputHash,
    inputRevisions: [...new Set(input.inputRevisions)].sort(compareUnicodeCodePoints),
    outputRevisions: [...new Set(input.outputRevisions)].sort(compareUnicodeCodePoints),
    primaryOutputRevision: input.primaryOutputRevision,
    createdAt: validTime(input.now),
  };
  const evidence = parseProductionTaskResultEvidenceV1({ ...core, revision: workspaceHash(core) });
  commitRoleProductionRecord(kernel, {
    commandId: `production-result-${evidence.revision.slice(7, 39)}`,
    entityType: 'ProductionTaskResultEvidence',
    entityId: evidence.evidenceId,
    scopeId: evidence.draftId,
    payload: evidence,
    now: evidence.createdAt,
  });
  return evidence;
}

export function readProductionTaskResultEvidence(
  kernel: WorkspaceKernel,
  taskRunId: string,
  attemptId: string,
  draftId: string,
): ProductionTaskResultEvidenceV1 | null {
  const record = readCurrentRoleProductionRecord(kernel, {
    entityType: 'ProductionTaskResultEvidence',
    entityId: productionTaskResultEvidenceEntityId(taskRunId, attemptId),
    scopeId: draftId,
  });
  return record ? parseProductionTaskResultEvidenceV1(record.payload) : null;
}

export function verifyProductionTaskResultEvidence(
  kernel: WorkspaceKernel,
  taskRun: RoleProductionTaskRunV1,
  evidenceRevision: string,
): boolean {
  if (taskRun.scope.kind !== 'production' || !taskRun.currentAttemptId) return false;
  const evidence = readProductionTaskResultEvidence(
    kernel,
    taskRun.taskRunId,
    taskRun.currentAttemptId,
    taskRun.scope.production.draftId,
  );
  return Boolean(
    evidence
    && evidence.revision === evidenceRevision
    && evidence.projectId === taskRun.scope.production.projectId
    && evidence.planBasisRevision === taskRun.scope.production.planBasisRevision
    && evidence.productionTaskIdHash === workspaceHash(taskRun.taskId)
    && evidence.taskRunKind === taskRun.taskKind
    && evidence.inputHash === taskRun.inputHash,
  );
}

function validTime(value?: string): string {
  const time = value ?? new Date().toISOString();
  if (Number.isNaN(Date.parse(time))) throw evidenceError('TASK_RESULT_TIME_INVALID');
  return new Date(time).toISOString();
}

function evidenceError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

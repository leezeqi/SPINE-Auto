import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { arrayOf, enumeration, exactKeys, hash, isoUtc, record, schema, text, uuidV4 } from '../contracts/validation.ts';
import { stableWorkspaceId, workspaceHash } from '../workspace-kernel/contracts.ts';
import { ROLE_PRODUCTION_TASK_KINDS, type RoleProductionTaskKind } from './taskRunContracts.ts';

export type ProductionTaskResultEvidenceV1 = {
  schemaVersion: 'production-result-evidence-1';
  evidenceId: string;
  revision: string;
  projectId: string;
  draftId: string;
  planBasisRevision: string;
  productionTaskIdHash: string;
  taskRunId: string;
  attemptId: string;
  taskRunKind: RoleProductionTaskKind;
  inputHash: string;
  inputRevisions: string[];
  outputRevisions: string[];
  primaryOutputRevision: string;
  createdAt: string;
};

export function productionTaskResultEvidenceEntityId(taskRunId: string, attemptId: string): string {
  return stableWorkspaceId('production-result', [taskRunId, attemptId]);
}

export function parseProductionTaskResultEvidenceV1(value: unknown, path = '$'): ProductionTaskResultEvidenceV1 {
  const source = record(value, path);
  schema(source, 'production-result-evidence-1', path);
  exactKeys(source, [
    'schemaVersion', 'evidenceId', 'revision', 'projectId', 'draftId', 'planBasisRevision',
    'productionTaskIdHash', 'taskRunId', 'attemptId', 'taskRunKind', 'inputHash',
    'inputRevisions', 'outputRevisions', 'primaryOutputRevision', 'createdAt',
  ], path);
  const taskRunId = uuidV4(source.taskRunId, `${path}.taskRunId`);
  const attemptId = uuidV4(source.attemptId, `${path}.attemptId`);
  const inputRevisions = sortedHashes(source.inputRevisions, `${path}.inputRevisions`);
  const outputRevisions = sortedHashes(source.outputRevisions, `${path}.outputRevisions`);
  const primaryOutputRevision = hash(source.primaryOutputRevision, `${path}.primaryOutputRevision`);
  if (!outputRevisions.includes(primaryOutputRevision)) throw evidenceError('TASK_RESULT_PRIMARY_OUTPUT_MISSING');
  const parsed: ProductionTaskResultEvidenceV1 = {
    schemaVersion: 'production-result-evidence-1',
    evidenceId: text(source.evidenceId, `${path}.evidenceId`),
    revision: hash(source.revision, `${path}.revision`),
    projectId: text(source.projectId, `${path}.projectId`),
    draftId: text(source.draftId, `${path}.draftId`),
    planBasisRevision: hash(source.planBasisRevision, `${path}.planBasisRevision`),
    productionTaskIdHash: hash(source.productionTaskIdHash, `${path}.productionTaskIdHash`),
    taskRunId,
    attemptId,
    taskRunKind: enumeration(source.taskRunKind, ROLE_PRODUCTION_TASK_KINDS, `${path}.taskRunKind`),
    inputHash: hash(source.inputHash, `${path}.inputHash`),
    inputRevisions,
    outputRevisions,
    primaryOutputRevision,
    createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  if (parsed.evidenceId !== productionTaskResultEvidenceEntityId(taskRunId, attemptId)) throw evidenceError('TASK_RESULT_EVIDENCE_ID_INVALID');
  const { revision, ...preimage } = parsed;
  if (revision !== workspaceHash(preimage)) throw evidenceError('TASK_RESULT_EVIDENCE_REVISION_INVALID');
  return parsed;
}

function sortedHashes(value: unknown, path: string): string[] {
  const values = arrayOf(value, path, (entry, entryPath) => hash(entry, entryPath));
  const sorted = [...values].sort(compareUnicodeCodePoints);
  if (new Set(values).size !== values.length || canonicalJson(values) !== canonicalJson(sorted)) {
    throw evidenceError('TASK_RESULT_EVIDENCE_REVISION_ORDER_INVALID');
  }
  return values;
}

function evidenceError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

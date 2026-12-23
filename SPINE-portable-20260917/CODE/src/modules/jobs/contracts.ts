import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';
import { arrayOf, enumeration, exactKeys, hash, integer, isoUtc, record, schema, text, uuidOrHash, uuidV4 } from '../contracts/validation.ts';

export type WorkspaceJobState = 'queued' | 'leased' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'unknown';
export type WorkspaceJobV1 = {
  schemaVersion: 'workspace-job-1';
  jobId: string;
  jobType: 'template-index' | 'generate-master' | 'generate-component' | 'preview' | 'export';
  draftId: string | null;
  componentId: string | null;
  idempotencyKey: string;
  inputHashes: string[];
  state: WorkspaceJobState;
  lease: null | { owner: string; expiresAt: string; heartbeatAt: string };
  attempt: number;
  maxAttempts: number;
  outputArtifacts: ArtifactPointer[];
  error: null | { code: string; safeMessageZh: string };
  createdAt: string;
  updatedAt: string;
};

export function parseWorkspaceJobV1(value: unknown): WorkspaceJobV1 {
  const source = record(value, '$');
  schema(source, 'workspace-job-1', '$');
  exactKeys(source, ['schemaVersion', 'jobId', 'jobType', 'draftId', 'componentId', 'idempotencyKey', 'inputHashes', 'state', 'lease', 'attempt', 'maxAttempts', 'outputArtifacts', 'error', 'createdAt', 'updatedAt'], '$');
  const state = enumeration(source.state, ['queued', 'leased', 'running', 'succeeded', 'failed', 'cancelled', 'unknown'] as const, '$.state');
  const attempt = integer(source.attempt, '$.attempt', 0);
  const maxAttempts = integer(source.maxAttempts, '$.maxAttempts', 1);
  if (attempt > maxAttempts) throw new Error('contract-job-attempt-overflow at $.attempt');
  const lease = source.lease === null ? null : parseLease(source.lease, '$.lease');
  if (['leased', 'running'].includes(state) !== Boolean(lease)) throw new Error('contract-job-lease-state-mismatch at $.lease');
  const error = source.error === null ? null : parseJobError(source.error, '$.error');
  if (state === 'failed' && !error) throw new Error('contract-job-failed-error-required at $.error');
  return {
    schemaVersion: 'workspace-job-1',
    jobId: uuidV4(source.jobId, '$.jobId'),
    jobType: enumeration(source.jobType, ['template-index', 'generate-master', 'generate-component', 'preview', 'export'] as const, '$.jobType'),
    draftId: source.draftId === null ? null : uuidV4(source.draftId, '$.draftId'),
    componentId: source.componentId === null ? null : uuidOrHash(source.componentId, '$.componentId'),
    idempotencyKey: text(source.idempotencyKey, '$.idempotencyKey'),
    inputHashes: arrayOf(source.inputHashes, '$.inputHashes', hash),
    state,
    lease,
    attempt,
    maxAttempts,
    outputArtifacts: arrayOf(source.outputArtifacts, '$.outputArtifacts', parseArtifactPointer),
    error,
    createdAt: isoUtc(source.createdAt, '$.createdAt'),
    updatedAt: isoUtc(source.updatedAt, '$.updatedAt'),
  };
}
function parseLease(value: unknown, path: string) {
  const source = record(value, path);
  exactKeys(source, ['owner', 'expiresAt', 'heartbeatAt'], path);
  return { owner: text(source.owner, `${path}.owner`), expiresAt: isoUtc(source.expiresAt, `${path}.expiresAt`), heartbeatAt: isoUtc(source.heartbeatAt, `${path}.heartbeatAt`) };
}
function parseJobError(value: unknown, path: string) {
  const source = record(value, path);
  exactKeys(source, ['code', 'safeMessageZh'], path);
  return { code: text(source.code, `${path}.code`), safeMessageZh: text(source.safeMessageZh, `${path}.safeMessageZh`) };
}

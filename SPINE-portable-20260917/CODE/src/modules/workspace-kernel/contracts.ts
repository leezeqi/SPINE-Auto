import { createHash } from 'node:crypto';
import { canonicalJson } from '../contracts/canonical.ts';

export type WorkspaceOwner = 'template' | 'production' | 'execution' | 'delivery';
export type WorkspaceSha256 = `sha256-${string}`;
export type WorkspaceRecordRef = {
  owner: WorkspaceOwner;
  entityType: string;
  entityId: string;
  revisionId: string;
  sha256: WorkspaceSha256;
};
export type WorkspaceArtifactRef = {
  artifactRef: string;
  sha256: WorkspaceSha256;
  byteLength: number;
  mediaType: string;
};
export type WorkspaceRecordV2 = WorkspaceRecordRef & {
  schemaVersion: 2;
  parentRevisionId: string | null;
  payload: Record<string, unknown>;
  payloadSha256: WorkspaceSha256;
};
export type WorkspaceHeadV2 = {
  schemaVersion: 2;
  owner: WorkspaceOwner;
  aggregateId: string;
  headRevisionId: string;
  entityIndexRevisionId: string;
  parentHeadRevisionId: string | null;
  currentRecordHeads: WorkspaceRecordRef[];
  artifactRefs: WorkspaceArtifactRef[];
  closureSha256: WorkspaceSha256;
};
export type WorkspaceIndexV2 = {
  schemaVersion: 2;
  owner: WorkspaceOwner;
  aggregateId: string;
  entityIndexRevisionId: string;
  recordRefs: WorkspaceRecordRef[];
  currentRecordHeads: WorkspaceRecordRef[];
  artifactRefs: WorkspaceArtifactRef[];
  recordRefsSha256: WorkspaceSha256;
  currentRecordHeadsSha256: WorkspaceSha256;
  artifactRefsSha256: WorkspaceSha256;
};
export type WorkspaceRootV2 = {
  schemaVersion: 2;
  workspaceId: string;
  workspaceRootRevisionId: string;
  parentWorkspaceRootRevisionId: string | null;
  ownerHeads: Array<{
    owner: WorkspaceOwner;
    aggregateId: string;
    headRevisionId: string;
    entityIndexRevisionId: string;
    closureSha256: WorkspaceSha256;
  }>;
  commandReceiptRefs: Array<{ commandId: string; receiptSha256: WorkspaceSha256 }>;
  rootClosureSha256: WorkspaceSha256;
};
export type WorkspaceCurrentV2 = {
  schemaVersion: 2;
  workspaceRootRevisionId: string;
  workspaceRootSha256: WorkspaceSha256;
};
export type WorkspaceCommandReceiptV2 = {
  schemaVersion: 2;
  commandId: string;
  canonicalInputSha256: WorkspaceSha256;
  owner: WorkspaceOwner;
  aggregateId: string;
  committedHeadRevisionId: string;
  committedEntityIndexRevisionId: string;
  committedWorkspaceRootRevisionId: string;
  counts: { workspaceCommits: 1; realOrExternalProviderRequests: 0 };
  result: { recordRefs: WorkspaceRecordRef[]; artifactRefs: WorkspaceArtifactRef[] };
  receiptSha256: WorkspaceSha256;
};

export class WorkspaceContractError extends Error {
  readonly code: string;
  constructor(code: string, message: string) { super(`${code}: ${message}`); this.name = 'WorkspaceContractError'; this.code = code; }
}

export function workspaceHash(value: unknown): WorkspaceSha256 {
  return hashBytes(Buffer.from(canonicalJson(value), 'utf8'));
}

export function hashBytes(bytes: Uint8Array): WorkspaceSha256 {
  return `sha256-${createHash('sha256').update(bytes).digest('hex')}`;
}

export function stableWorkspaceId(tag: string, parts: readonly string[]): string {
  if (!/^[A-Za-z][A-Za-z0-9-]{2,80}$/u.test(tag) || parts.length === 0 || parts.some((part) => !part || part.includes('\0'))) fail('WORKSPACE_STABLE_ID_INPUT_INVALID', tag);
  return `${tag.toLowerCase()}-${createHash('sha256').update([tag, ...parts].join('\0'), 'utf8').digest('hex')}`;
}

export function workspacePathSegment(value: string): string {
  if (!value || value.includes('\0')) fail('WORKSPACE_PATH_SEGMENT_INVALID', value);
  return `id-${createHash('sha256').update(value, 'utf8').digest('hex')}`;
}

export function parseOwner(value: unknown): WorkspaceOwner {
  if (!['template', 'production', 'execution', 'delivery'].includes(String(value))) fail('WORKSPACE_OWNER_INVALID', String(value));
  return value as WorkspaceOwner;
}

export function parseWorkspaceCurrent(value: unknown): WorkspaceCurrentV2 {
  exactObject(value, ['schemaVersion', 'workspaceRootRevisionId', 'workspaceRootSha256'], 'WORKSPACE_CURRENT_SCHEMA_INVALID');
  const source = value as Record<string, unknown>;
  if (source.schemaVersion !== 2) fail('WORKSPACE_CURRENT_SCHEMA_INVALID', 'schemaVersion');
  return { schemaVersion: 2, workspaceRootRevisionId: identifier(source.workspaceRootRevisionId, 'workspaceRootRevisionId'), workspaceRootSha256: sha(source.workspaceRootSha256) };
}

export function parseWorkspaceRoot(value: unknown): WorkspaceRootV2 {
  exactObject(value, ['schemaVersion', 'workspaceId', 'workspaceRootRevisionId', 'parentWorkspaceRootRevisionId', 'ownerHeads', 'commandReceiptRefs', 'rootClosureSha256'], 'WORKSPACE_ROOT_SCHEMA_INVALID');
  const source = value as WorkspaceRootV2;
  if (source.schemaVersion !== 2 || !Array.isArray(source.ownerHeads) || !Array.isArray(source.commandReceiptRefs)) fail('WORKSPACE_ROOT_SCHEMA_INVALID', 'fields');
  identifier(source.workspaceId, 'workspaceId'); identifier(source.workspaceRootRevisionId, 'workspaceRootRevisionId');
  if (source.parentWorkspaceRootRevisionId !== null) identifier(source.parentWorkspaceRootRevisionId, 'parentWorkspaceRootRevisionId');
  for (const entry of source.ownerHeads) {
    exactObject(entry, ['owner', 'aggregateId', 'headRevisionId', 'entityIndexRevisionId', 'closureSha256'], 'WORKSPACE_OWNER_HEAD_SCHEMA_INVALID');
    parseOwner(entry.owner); identifier(entry.aggregateId, 'aggregateId'); identifier(entry.headRevisionId, 'headRevisionId'); identifier(entry.entityIndexRevisionId, 'entityIndexRevisionId'); sha(entry.closureSha256);
  }
  for (const entry of source.commandReceiptRefs) {
    exactObject(entry, ['commandId', 'receiptSha256'], 'WORKSPACE_RECEIPT_REF_SCHEMA_INVALID');
    identifier(entry.commandId, 'commandId'); sha(entry.receiptSha256);
  }
  assertCanonicalSorted(source.ownerHeads, (entry) => `${entry.owner}\0${entry.aggregateId}`, 'WORKSPACE_OWNER_HEADS_NOT_CANONICAL');
  assertCanonicalSorted(source.commandReceiptRefs, (entry) => entry.commandId, 'WORKSPACE_RECEIPTS_NOT_CANONICAL');
  const { rootClosureSha256, ...preimage } = source;
  if (rootClosureSha256 !== workspaceHash(preimage)) fail('WORKSPACE_ROOT_HASH_MISMATCH', source.workspaceRootRevisionId);
  return structuredClone(source);
}

export function parseWorkspaceRecord(value: unknown): WorkspaceRecordV2 {
  exactObject(value, ['schemaVersion', 'owner', 'entityType', 'entityId', 'revisionId', 'sha256', 'parentRevisionId', 'payload', 'payloadSha256'], 'WORKSPACE_RECORD_SCHEMA_INVALID');
  const source = value as WorkspaceRecordV2;
  if (source.schemaVersion !== 2 || !source.payload || typeof source.payload !== 'object' || Array.isArray(source.payload)) fail('WORKSPACE_RECORD_SCHEMA_INVALID', 'payload');
  parseOwner(source.owner); identifier(source.entityType, 'entityType'); identifier(source.entityId, 'entityId'); identifier(source.revisionId, 'revisionId');
  if (source.parentRevisionId !== null) identifier(source.parentRevisionId, 'parentRevisionId');
  if (source.payloadSha256 !== workspaceHash(source.payload)) fail('WORKSPACE_RECORD_PAYLOAD_HASH_MISMATCH', source.revisionId);
  const { sha256, ...preimage } = source;
  if (sha256 !== workspaceHash(preimage)) fail('WORKSPACE_RECORD_HASH_MISMATCH', source.revisionId);
  return structuredClone(source);
}

export function parseWorkspaceIndex(value: unknown): WorkspaceIndexV2 {
  exactObject(value, ['schemaVersion', 'owner', 'aggregateId', 'entityIndexRevisionId', 'recordRefs', 'currentRecordHeads', 'artifactRefs', 'recordRefsSha256', 'currentRecordHeadsSha256', 'artifactRefsSha256'], 'WORKSPACE_INDEX_SCHEMA_INVALID');
  const source = value as WorkspaceIndexV2;
  if (source.schemaVersion !== 2 || !Array.isArray(source.recordRefs) || !Array.isArray(source.currentRecordHeads) || !Array.isArray(source.artifactRefs)) fail('WORKSPACE_INDEX_SCHEMA_INVALID', 'collections');
  parseOwner(source.owner); identifier(source.aggregateId, 'aggregateId'); identifier(source.entityIndexRevisionId, 'entityIndexRevisionId');
  source.recordRefs.forEach(parseRecordRef); source.currentRecordHeads.forEach(parseRecordRef); source.artifactRefs.forEach(parseArtifactRef);
  assertCanonicalSorted(source.recordRefs, recordRefKey, 'WORKSPACE_RECORD_REFS_NOT_CANONICAL');
  assertCanonicalSorted(source.currentRecordHeads, recordRefKey, 'WORKSPACE_CURRENT_HEADS_NOT_CANONICAL');
  assertCanonicalSorted(source.artifactRefs, (entry) => entry.artifactRef, 'WORKSPACE_ARTIFACT_REFS_NOT_CANONICAL');
  const entityKeys = source.currentRecordHeads.map((entry) => `${entry.entityType}\0${entry.entityId}`);
  if (new Set(entityKeys).size !== entityKeys.length) fail('WORKSPACE_CURRENT_HEAD_DUPLICATE', source.entityIndexRevisionId);
  if (source.recordRefsSha256 !== workspaceHash(source.recordRefs) || source.currentRecordHeadsSha256 !== workspaceHash(source.currentRecordHeads) || source.artifactRefsSha256 !== workspaceHash(source.artifactRefs)) fail('WORKSPACE_INDEX_HASH_MISMATCH', source.entityIndexRevisionId);
  return structuredClone(source);
}

export function parseWorkspaceHead(value: unknown): WorkspaceHeadV2 {
  exactObject(value, ['schemaVersion', 'owner', 'aggregateId', 'headRevisionId', 'entityIndexRevisionId', 'parentHeadRevisionId', 'currentRecordHeads', 'artifactRefs', 'closureSha256'], 'WORKSPACE_HEAD_SCHEMA_INVALID');
  const source = value as WorkspaceHeadV2;
  if (source.schemaVersion !== 2 || !Array.isArray(source.currentRecordHeads) || !Array.isArray(source.artifactRefs)) fail('WORKSPACE_HEAD_SCHEMA_INVALID', 'collections');
  parseOwner(source.owner); identifier(source.aggregateId, 'aggregateId'); identifier(source.headRevisionId, 'headRevisionId'); identifier(source.entityIndexRevisionId, 'entityIndexRevisionId');
  if (source.parentHeadRevisionId !== null) identifier(source.parentHeadRevisionId, 'parentHeadRevisionId');
  source.currentRecordHeads.forEach(parseRecordRef); source.artifactRefs.forEach(parseArtifactRef);
  assertCanonicalSorted(source.currentRecordHeads, recordRefKey, 'WORKSPACE_CURRENT_HEADS_NOT_CANONICAL');
  assertCanonicalSorted(source.artifactRefs, (entry) => entry.artifactRef, 'WORKSPACE_ARTIFACT_REFS_NOT_CANONICAL');
  const { closureSha256, ...preimage } = source;
  if (closureSha256 !== workspaceHash(preimage)) fail('WORKSPACE_HEAD_HASH_MISMATCH', source.headRevisionId);
  return structuredClone(source);
}

export function parseCommandReceipt(value: unknown): WorkspaceCommandReceiptV2 {
  exactObject(value, ['schemaVersion', 'commandId', 'canonicalInputSha256', 'owner', 'aggregateId', 'committedHeadRevisionId', 'committedEntityIndexRevisionId', 'committedWorkspaceRootRevisionId', 'counts', 'result', 'receiptSha256'], 'WORKSPACE_RECEIPT_SCHEMA_INVALID');
  const source = value as WorkspaceCommandReceiptV2;
  if (source.schemaVersion !== 2 || !source.counts || !source.result || source.counts.workspaceCommits !== 1 || source.counts.realOrExternalProviderRequests !== 0) fail('WORKSPACE_RECEIPT_COUNTS_INVALID', source.commandId);
  identifier(source.commandId, 'commandId'); sha(source.canonicalInputSha256); parseOwner(source.owner); identifier(source.aggregateId, 'aggregateId');
  identifier(source.committedHeadRevisionId, 'committedHeadRevisionId'); identifier(source.committedEntityIndexRevisionId, 'committedEntityIndexRevisionId'); identifier(source.committedWorkspaceRootRevisionId, 'committedWorkspaceRootRevisionId');
  exactObject(source.counts, ['workspaceCommits', 'realOrExternalProviderRequests'], 'WORKSPACE_RECEIPT_COUNTS_INVALID');
  exactObject(source.result, ['recordRefs', 'artifactRefs'], 'WORKSPACE_RECEIPT_RESULT_INVALID');
  if (!Array.isArray(source.result.recordRefs) || !Array.isArray(source.result.artifactRefs)) fail('WORKSPACE_RECEIPT_RESULT_INVALID', source.commandId);
  source.result.recordRefs.forEach(parseRecordRef); source.result.artifactRefs.forEach(parseArtifactRef);
  const { receiptSha256, ...preimage } = source;
  if (receiptSha256 !== workspaceHash(preimage)) fail('WORKSPACE_RECEIPT_HASH_MISMATCH', source.commandId);
  return structuredClone(source);
}

export function assertNoCredentialMaterial(value: unknown): void {
  const serialized = canonicalJson(value);
  if (/"(?:apiKey|token|authorization|password|secret|credential)"\s*:/iu.test(serialized) || /(?:Bearer\s+[A-Za-z0-9._-]{8,}|(?:^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{12,})/u.test(serialized)) {
    fail('WORKSPACE_CREDENTIAL_MATERIAL_FORBIDDEN', 'credential-like content');
  }
}

export function recordRefKey(ref: WorkspaceRecordRef): string {
  return `${ref.entityType}\0${ref.entityId}\0${ref.revisionId}\0${ref.sha256}`;
}

export function compareCodePoints(left: string, right: string): number {
  const a = Array.from(left, (char) => char.codePointAt(0) ?? 0);
  const b = Array.from(right, (char) => char.codePointAt(0) ?? 0);
  for (let index = 0; index < Math.min(a.length, b.length); index += 1) if (a[index] !== b[index]) return a[index]! - b[index]!;
  return a.length - b.length;
}

function exactObject(value: unknown, fields: string[], code: string) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(code, 'not object');
  const actual = Object.keys(value as object).sort(compareCodePoints);
  const expected = [...fields].sort(compareCodePoints);
  if (canonicalJson(actual) !== canonicalJson(expected)) fail(code, actual.join(','));
}

function assertCanonicalSorted<T>(values: T[], key: (value: T) => string, code: string) {
  const actual = values.map(key);
  const sorted = [...actual].sort(compareCodePoints);
  if (canonicalJson(actual) !== canonicalJson(sorted) || new Set(actual).size !== actual.length) fail(code, actual.join(','));
}

function identifier(value: unknown, field: string): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9:._/-]{2,255}$/u.test(value)) fail('WORKSPACE_IDENTIFIER_INVALID', field);
  return value;
}

function sha(value: unknown): WorkspaceSha256 {
  if (typeof value !== 'string' || !/^sha256-[a-f0-9]{64}$/u.test(value)) fail('WORKSPACE_SHA256_INVALID', String(value));
  return value as WorkspaceSha256;
}

function parseRecordRef(value: unknown): WorkspaceRecordRef {
  exactObject(value, ['owner', 'entityType', 'entityId', 'revisionId', 'sha256'], 'WORKSPACE_RECORD_REF_SCHEMA_INVALID');
  const source = value as WorkspaceRecordRef;
  parseOwner(source.owner); identifier(source.entityType, 'entityType'); identifier(source.entityId, 'entityId'); identifier(source.revisionId, 'revisionId'); sha(source.sha256);
  return source;
}

function parseArtifactRef(value: unknown): WorkspaceArtifactRef {
  exactObject(value, ['artifactRef', 'sha256', 'byteLength', 'mediaType'], 'WORKSPACE_ARTIFACT_REF_SCHEMA_INVALID');
  const source = value as WorkspaceArtifactRef;
  if (source.artifactRef !== `cas:${source.sha256}` || !Number.isSafeInteger(source.byteLength) || source.byteLength < 1 || !/^[-+.a-z0-9]+\/[-+.a-z0-9]+$/u.test(source.mediaType)) fail('WORKSPACE_ARTIFACT_REF_SCHEMA_INVALID', source.artifactRef);
  sha(source.sha256);
  return source;
}

function fail(code: string, message: string): never { throw new WorkspaceContractError(code, message); }

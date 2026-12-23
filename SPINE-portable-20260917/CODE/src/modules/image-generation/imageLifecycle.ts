import { arrayOf, enumeration, exactKeys, hash, integer, isoUtc, record, schema, text } from '../contracts/validation.ts';
import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';
import { compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord } from '../workspace-records/roleProductionRecords.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';

export type ImageLifecycleState = 'active' | 'trashed' | 'purged';

export type ImageLifecycleRevision = {
  schemaVersion: 'image-lifecycle-revision-1'; lifecycleId: string; revision: string; parentRevision: string | null;
  projectId: string; imageKey: string; state: ImageLifecycleState; commandId: string; reason: string; createdAt: string;
};

export type ImageCleanupPlan = {
  schemaVersion: 'image-cleanup-plan-1'; cleanupPlanId: string; revision: string; parentRevision: string | null;
  projectId: string; operation: 'trash' | 'purge'; scope: 'selected' | 'all-project'; imageKeys: string[];
  commandId: string;
  expectedDraftHead: string; expectedProductionHeadRevisionId: string | null; expectedWorkspaceRootRevisionId: string; expectedWorkspaceRootSha256: string;
  lifecycleHeads: Array<{ imageKey: string; revision: string | null; state: ImageLifecycleState }>;
  items: Array<{ imageKey: string; disposition: 'process' | 'retain'; artifactSha256s: string[]; byteLength: number; retentionReasons: string[] }>;
  uniqueByteLength: number; createdAt: string;
};

export type ArtifactRetirementPlan = {
  schemaVersion: 'artifact-retirement-plan-1'; retirementPlanId: string; revision: string; parentRevision: string | null;
  projectId: string; cleanupPlanRevision: string; displayedPlanHash: string; expectedWorkspaceRootSha256: string;
  imageKeys: string[]; artifacts: Array<{ artifact: ArtifactPointer; roles: Array<'raw' | 'normalized' | 'thumbnail'>; sourceRecordRefs: string[]; metadataExceptionRecordRefs: string[]; disposition: 'retire' | 'retain'; retentionReasons: string[] }>;
  createdAt: string;
};

export type ArtifactRetirementReceipt = {
  schemaVersion: 'artifact-retirement-receipt-1'; retirementReceiptId: string; revision: string; projectId: string;
  planRevision: string; workspaceRootBeforeSha256: string; workspaceRootAfterSha256: string; state: 'in-progress' | 'partial' | 'completed';
  entries: Array<{ sha256: string; byteLength: number; state: 'retired' | 'retained' | 'failed'; errorCode: string | null }>;
  actualFreedBytes: number; createdAt: string;
};

export function generatedImageKey(projectId: string, resultId: string, outputIndex: number): string {
  if (!projectId || !resultId || !Number.isSafeInteger(outputIndex) || outputIndex < 0) throw lifecycleError('GENERATED_IMAGE_KEY_INPUT_INVALID');
  return workspaceHash({ projectId, resultId, outputIndex });
}

export function imageLifecycleEntityId(projectId: string, imageKey: string): string {
  return `image-lifecycle-${workspaceHash({ projectId, imageKey }).slice(7, 47)}`;
}

export function imageCleanupPlanEntityId(projectId: string): string { return `image-cleanup-plan-${workspaceHash(projectId).slice(7, 47)}`; }

export function parseImageLifecycleRevision(value: unknown, path = '$'): ImageLifecycleRevision {
  const source = record(value, path); schema(source, 'image-lifecycle-revision-1', path);
  exactKeys(source, ['schemaVersion','lifecycleId','revision','parentRevision','projectId','imageKey','state','commandId','reason','createdAt'], path);
  const parsed: ImageLifecycleRevision = {
    schemaVersion: 'image-lifecycle-revision-1', lifecycleId: text(source.lifecycleId, `${path}.lifecycleId`), revision: hash(source.revision, `${path}.revision`),
    parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`), projectId: text(source.projectId, `${path}.projectId`),
    imageKey: hash(source.imageKey, `${path}.imageKey`), state: enumeration(source.state, ['active','trashed','purged'] as const, `${path}.state`),
    commandId: text(source.commandId, `${path}.commandId`), reason: text(source.reason, `${path}.reason`), createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  if (parsed.lifecycleId !== imageLifecycleEntityId(parsed.projectId, parsed.imageKey)) throw lifecycleError('IMAGE_LIFECYCLE_ID_INVALID');
  return verified(parsed, 'IMAGE_LIFECYCLE_REVISION_INVALID');
}

export function parseImageCleanupPlan(value: unknown, path = '$'): ImageCleanupPlan {
  const source = record(value, path); schema(source, 'image-cleanup-plan-1', path);
  exactKeys(source, ['schemaVersion','cleanupPlanId','revision','parentRevision','projectId','operation','scope','imageKeys','commandId','expectedDraftHead','expectedProductionHeadRevisionId','expectedWorkspaceRootRevisionId','expectedWorkspaceRootSha256','lifecycleHeads','items','uniqueByteLength','createdAt'], path);
  const projectId = text(source.projectId, `${path}.projectId`);
  const imageKeys = sortedUnique(arrayOf(source.imageKeys, `${path}.imageKeys`, (entry, entryPath) => hash(entry, entryPath)), `${path}.imageKeys`);
  const lifecycleHeads = arrayOf(source.lifecycleHeads, `${path}.lifecycleHeads`, (entry, entryPath) => {
    const item = record(entry, entryPath); exactKeys(item, ['imageKey','revision','state'], entryPath);
    return { imageKey: hash(item.imageKey, `${entryPath}.imageKey`), revision: item.revision === null ? null : hash(item.revision, `${entryPath}.revision`), state: enumeration(item.state, ['active','trashed','purged'] as const, `${entryPath}.state`) };
  });
  const items = arrayOf(source.items, `${path}.items`, (entry, entryPath) => {
    const item = record(entry, entryPath); exactKeys(item, ['imageKey','disposition','artifactSha256s','byteLength','retentionReasons'], entryPath);
    const disposition = enumeration(item.disposition, ['process','retain'] as const, `${entryPath}.disposition`);
    const retentionReasons = sortedUnique(arrayOf(item.retentionReasons, `${entryPath}.retentionReasons`, (reason, reasonPath) => text(reason, reasonPath)), `${entryPath}.retentionReasons`);
    if ((disposition === 'retain') !== (retentionReasons.length > 0)) throw lifecycleError('IMAGE_CLEANUP_DECISION_INVALID');
    return { imageKey: hash(item.imageKey, `${entryPath}.imageKey`), disposition, artifactSha256s: sortedUnique(arrayOf(item.artifactSha256s, `${entryPath}.artifactSha256s`, (sha, shaPath) => hash(sha, shaPath)), `${entryPath}.artifactSha256s`), byteLength: integer(item.byteLength, `${entryPath}.byteLength`, 0), retentionReasons };
  });
  if (!imageKeys.length || lifecycleHeads.length !== imageKeys.length || items.length !== imageKeys.length
    || lifecycleHeads.some((entry, index) => entry.imageKey !== imageKeys[index]) || items.some((entry, index) => entry.imageKey !== imageKeys[index])) throw lifecycleError('IMAGE_CLEANUP_PLAN_ORDER_INVALID');
  const uniqueByteLength = integer(source.uniqueByteLength, `${path}.uniqueByteLength`, 0);
  if (uniqueByteLength > items.filter((entry) => entry.disposition === 'process').reduce((sum, entry) => sum + entry.byteLength, 0)) throw lifecycleError('IMAGE_CLEANUP_PLAN_TOTAL_INVALID');
  const parsed: ImageCleanupPlan = { schemaVersion: 'image-cleanup-plan-1', cleanupPlanId: text(source.cleanupPlanId, `${path}.cleanupPlanId`), revision: hash(source.revision, `${path}.revision`), parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`), projectId, operation: enumeration(source.operation, ['trash','purge'] as const, `${path}.operation`), scope: enumeration(source.scope, ['selected','all-project'] as const, `${path}.scope`), imageKeys, commandId: text(source.commandId, `${path}.commandId`), expectedDraftHead: text(source.expectedDraftHead, `${path}.expectedDraftHead`), expectedProductionHeadRevisionId: source.expectedProductionHeadRevisionId === null ? null : text(source.expectedProductionHeadRevisionId, `${path}.expectedProductionHeadRevisionId`), expectedWorkspaceRootRevisionId: text(source.expectedWorkspaceRootRevisionId, `${path}.expectedWorkspaceRootRevisionId`), expectedWorkspaceRootSha256: hash(source.expectedWorkspaceRootSha256, `${path}.expectedWorkspaceRootSha256`), lifecycleHeads, items, uniqueByteLength, createdAt: isoUtc(source.createdAt, `${path}.createdAt`) };
  if (parsed.cleanupPlanId !== imageCleanupPlanEntityId(projectId)) throw lifecycleError('IMAGE_CLEANUP_PLAN_ID_INVALID');
  return verified(parsed, 'IMAGE_CLEANUP_PLAN_REVISION_INVALID');
}

export function parseArtifactRetirementPlan(value: unknown, path = '$'): ArtifactRetirementPlan {
  const source = record(value, path); schema(source, 'artifact-retirement-plan-1', path);
  exactKeys(source, ['schemaVersion','retirementPlanId','revision','parentRevision','projectId','cleanupPlanRevision','displayedPlanHash','expectedWorkspaceRootSha256','imageKeys','artifacts','createdAt'], path);
  const projectId = text(source.projectId, `${path}.projectId`), cleanupPlanRevision = hash(source.cleanupPlanRevision, `${path}.cleanupPlanRevision`);
  const imageKeys = sortedUnique(arrayOf(source.imageKeys, `${path}.imageKeys`, (entry, itemPath) => hash(entry, itemPath)), `${path}.imageKeys`);
  const artifacts = arrayOf(source.artifacts, `${path}.artifacts`, (entry, itemPath) => {
    const item = record(entry, itemPath); exactKeys(item, ['artifact','roles','sourceRecordRefs','metadataExceptionRecordRefs','disposition','retentionReasons'], itemPath);
    const artifact = parseArtifactPointer(item.artifact, `${itemPath}.artifact`);
    if (artifact.artifactRef !== `cas:${artifact.sha256}`) throw lifecycleError('ARTIFACT_RETIREMENT_POINTER_INVALID');
    const roles = sortedUnique(arrayOf(item.roles, `${itemPath}.roles`, (role, rolePath) => enumeration(role, ['raw','normalized','thumbnail'] as const, rolePath)), `${itemPath}.roles`);
    const sourceRecordRefs = sortedUnique(arrayOf(item.sourceRecordRefs, `${itemPath}.sourceRecordRefs`, (ref, refPath) => text(ref, refPath)), `${itemPath}.sourceRecordRefs`);
    const metadataExceptionRecordRefs = sortedUnique(arrayOf(item.metadataExceptionRecordRefs, `${itemPath}.metadataExceptionRecordRefs`, (ref, refPath) => text(ref, refPath)), `${itemPath}.metadataExceptionRecordRefs`);
    const disposition = enumeration(item.disposition, ['retire','retain'] as const, `${itemPath}.disposition`);
    const retentionReasons = sortedUnique(arrayOf(item.retentionReasons, `${itemPath}.retentionReasons`, (reason, reasonPath) => text(reason, reasonPath)), `${itemPath}.retentionReasons`);
    if (!roles.length || !sourceRecordRefs.length || (disposition === 'retire') === (retentionReasons.length > 0)) throw lifecycleError('ARTIFACT_RETIREMENT_DECISION_INVALID');
    return { artifact, roles, sourceRecordRefs, metadataExceptionRecordRefs, disposition, retentionReasons };
  });
  if (!imageKeys.length || new Set(artifacts.map((entry) => entry.artifact.sha256)).size !== artifacts.length || artifacts.some((entry, index) => index > 0 && compareUnicodeCodePoints(artifacts[index - 1].artifact.sha256, entry.artifact.sha256) >= 0)) throw lifecycleError('ARTIFACT_RETIREMENT_PLAN_ORDER_INVALID');
  const parsed: ArtifactRetirementPlan = {
    schemaVersion: 'artifact-retirement-plan-1', retirementPlanId: text(source.retirementPlanId, `${path}.retirementPlanId`), revision: hash(source.revision, `${path}.revision`),
    parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`), projectId, cleanupPlanRevision,
    displayedPlanHash: hash(source.displayedPlanHash, `${path}.displayedPlanHash`), expectedWorkspaceRootSha256: hash(source.expectedWorkspaceRootSha256, `${path}.expectedWorkspaceRootSha256`),
    imageKeys, artifacts, createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  if (parsed.retirementPlanId !== `artifact-retirement-plan-${workspaceHash({ projectId, cleanupPlanRevision }).slice(7, 47)}` || parsed.displayedPlanHash !== cleanupPlanRevision) throw lifecycleError('ARTIFACT_RETIREMENT_PLAN_ID_INVALID');
  return verified(parsed, 'ARTIFACT_RETIREMENT_PLAN_REVISION_INVALID');
}

export function parseArtifactRetirementReceipt(value: unknown, path = '$'): ArtifactRetirementReceipt {
  const source = record(value, path); schema(source, 'artifact-retirement-receipt-1', path);
  exactKeys(source, ['schemaVersion','retirementReceiptId','revision','projectId','planRevision','workspaceRootBeforeSha256','workspaceRootAfterSha256','state','entries','actualFreedBytes','createdAt'], path);
  const projectId = text(source.projectId, `${path}.projectId`), planRevision = hash(source.planRevision, `${path}.planRevision`);
  const entries = arrayOf(source.entries, `${path}.entries`, (entry, itemPath) => { const item = record(entry, itemPath); exactKeys(item, ['sha256','byteLength','state','errorCode'], itemPath); const state = enumeration(item.state, ['retired','retained','failed'] as const, `${itemPath}.state`); const errorCode = item.errorCode === null ? null : text(item.errorCode, `${itemPath}.errorCode`); if ((state === 'failed') !== (errorCode !== null)) throw lifecycleError('ARTIFACT_RETIREMENT_RECEIPT_ENTRY_INVALID'); return { sha256: hash(item.sha256, `${itemPath}.sha256`), byteLength: integer(item.byteLength, `${itemPath}.byteLength`, 0), state, errorCode }; });
  if (new Set(entries.map((entry) => entry.sha256)).size !== entries.length || entries.some((entry, index) => index > 0 && compareUnicodeCodePoints(entries[index - 1].sha256, entry.sha256) >= 0)) throw lifecycleError('ARTIFACT_RETIREMENT_RECEIPT_ORDER_INVALID');
  const state = enumeration(source.state, ['in-progress','partial','completed'] as const, `${path}.state`), actualFreedBytes = integer(source.actualFreedBytes, `${path}.actualFreedBytes`, 0);
  if (actualFreedBytes !== entries.filter((entry) => entry.state === 'retired').reduce((sum, entry) => sum + entry.byteLength, 0) || (state === 'completed' && entries.some((entry) => entry.state === 'failed')) || (state === 'partial' && !entries.some((entry) => entry.state === 'failed'))) throw lifecycleError('ARTIFACT_RETIREMENT_RECEIPT_TOTAL_INVALID');
  const parsed: ArtifactRetirementReceipt = { schemaVersion: 'artifact-retirement-receipt-1', retirementReceiptId: text(source.retirementReceiptId, `${path}.retirementReceiptId`), revision: hash(source.revision, `${path}.revision`), projectId, planRevision, workspaceRootBeforeSha256: hash(source.workspaceRootBeforeSha256, `${path}.workspaceRootBeforeSha256`), workspaceRootAfterSha256: hash(source.workspaceRootAfterSha256, `${path}.workspaceRootAfterSha256`), state, entries, actualFreedBytes, createdAt: isoUtc(source.createdAt, `${path}.createdAt`) };
  if (parsed.retirementReceiptId !== `artifact-retirement-receipt-${workspaceHash({ projectId, planRevision }).slice(7, 47)}`) throw lifecycleError('ARTIFACT_RETIREMENT_RECEIPT_ID_INVALID');
  return verified(parsed, 'ARTIFACT_RETIREMENT_RECEIPT_REVISION_INVALID');
}

export class ImageLifecycleService {
  readonly kernel: WorkspaceKernel;

  constructor(kernel: WorkspaceKernel) { this.kernel = kernel; }

  read(projectId: string, imageKey: string): ImageLifecycleRevision | null {
    const record = readCurrentRoleProductionRecord(this.kernel, { entityType: 'ImageLifecycleRevision', entityId: imageLifecycleEntityId(projectId, imageKey), scopeId: projectId });
    return record ? parseImageLifecycleRevision(record.payload) : null;
  }

  state(projectId: string, imageKey: string): ImageLifecycleState { return this.read(projectId, imageKey)?.state ?? 'active'; }

  transition(input: { projectId: string; imageKey: string; expectedRevision: string | null; state: ImageLifecycleState; commandId: string; reason: string; now?: string }): ImageLifecycleRevision {
    const current = this.read(input.projectId, input.imageKey);
    if ((current?.revision ?? null) !== input.expectedRevision) throw lifecycleError('IMAGE_LIFECYCLE_HEAD_CONFLICT');
    const previous = current?.state ?? 'active';
    if (current?.state === input.state) return current;
    if (!((previous === 'active' && input.state === 'trashed') || (previous === 'trashed' && ['active','purged'].includes(input.state)))) throw lifecycleError(previous === 'purged' ? 'IMAGE_PURGED' : 'IMAGE_LIFECYCLE_TRANSITION_INVALID');
    const core = { schemaVersion: 'image-lifecycle-revision-1' as const, lifecycleId: imageLifecycleEntityId(input.projectId, input.imageKey), parentRevision: current?.revision ?? null, projectId: input.projectId, imageKey: input.imageKey, state: input.state, commandId: input.commandId, reason: input.reason, createdAt: input.now ?? new Date().toISOString() };
    const revision = parseImageLifecycleRevision({ ...core, revision: workspaceHash(core) });
    commitRoleProductionRecord(this.kernel, { commandId: input.commandId, entityType: 'ImageLifecycleRevision', entityId: revision.lifecycleId, scopeId: input.projectId, payload: revision, now: revision.createdAt });
    return revision;
  }
}

function sortedUnique<T>(values: T[], path: string): T[] { if (new Set(values).size !== values.length || values.some((entry, index) => index > 0 && compareUnicodeCodePoints(String(values[index - 1]), String(entry)) >= 0)) throw lifecycleError(`IMAGE_LIFECYCLE_ORDER_INVALID:${path}`); return values; }
function verified<T extends { revision: string }>(value: T, code: string): T { const { revision, ...core } = value; if (revision !== workspaceHash(core)) throw lifecycleError(code); return value; }
function lifecycleError(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }

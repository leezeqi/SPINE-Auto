import { compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';
import { arrayOf, enumeration, exactKeys, hash, integer, isoUtc, record, schema, text } from '../contracts/validation.ts';
import { commitRoleProductionRecord, readCurrentRoleProductionRecord, roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { hashBytes, workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';

export type SpecialAssetArtifactRevision = {
  schemaVersion: 'special-asset-artifact-revision-1';
  artifactRevisionId: string;
  revision: string;
  parentRevision: string | null;
  draftId: string;
  componentId: string;
  pixelOwnerId: string;
  inputHeads: { profileRevision: string; planRevision: string; taskId: string; sourceRevision: string };
  sourceKind: 'template-slot-id' | 'generated-frame-guided' | 'user-import';
  strategyId: string;
  artifact: ArtifactPointer;
  sourceBounds: { x: number; y: number; width: number; height: number };
  evidenceRefs: string[];
  createdAt: string;
};

export function commitSpecialAssetArtifact(kernel: WorkspaceKernel, input: {
  draftId: string; componentId: string; pixelOwnerId: string; profileRevision: string; planRevision: string; taskId: string;
  sourceRevision: string; sourceKind: SpecialAssetArtifactRevision['sourceKind']; strategyId: string; pngBytes: Uint8Array;
  sourceBounds: SpecialAssetArtifactRevision['sourceBounds']; evidenceRefs: string[]; now?: string;
}): SpecialAssetArtifactRevision {
  const prepared = prepareSpecialAssetArtifact(kernel, input);
  commitRoleProductionRecord(kernel, { commandId: `special-asset-artifact-${prepared.revision.revision.slice(7, 39)}`, entityType: 'SpecialAssetArtifactRevision', entityId: prepared.revision.artifactRevisionId, scopeId: input.draftId, payload: prepared.revision, artifacts: [{ bytes: input.pngBytes, mediaType: 'image/png' }], now: input.now });
  return prepared.revision;
}

export function prepareSpecialAssetArtifact(kernel: WorkspaceKernel, input: {
  draftId: string; componentId: string; pixelOwnerId: string; profileRevision: string; planRevision: string; taskId: string;
  sourceRevision: string; sourceKind: SpecialAssetArtifactRevision['sourceKind']; strategyId: string; pngBytes: Uint8Array;
  sourceBounds: SpecialAssetArtifactRevision['sourceBounds']; evidenceRefs: string[]; now?: string;
}): { revision: SpecialAssetArtifactRevision; bytes: Uint8Array } {
  const entityId = artifactEntityId(input.draftId, input.componentId);
  const currentRecord = readCurrentRoleProductionRecord(kernel, { entityType: 'SpecialAssetArtifactRevision', entityId, scopeId: input.draftId });
  const current = currentRecord ? parseSpecialAssetArtifactRevision(currentRecord.payload) : null;
  const sha256 = hashBytes(input.pngBytes);
  const core = {
    schemaVersion: 'special-asset-artifact-revision-1' as const, artifactRevisionId: entityId, parentRevision: current?.revision ?? null,
    draftId: input.draftId, componentId: input.componentId, pixelOwnerId: input.pixelOwnerId,
    inputHeads: { profileRevision: input.profileRevision, planRevision: input.planRevision, taskId: input.taskId, sourceRevision: input.sourceRevision },
    sourceKind: input.sourceKind, strategyId: input.strategyId,
    artifact: { artifactRef: `cas:${sha256}`, sha256, mediaType: 'image/png' as const, byteLength: input.pngBytes.byteLength },
    sourceBounds: input.sourceBounds, evidenceRefs: [...new Set(input.evidenceRefs)].sort(compareUnicodeCodePoints), createdAt: validTime(input.now),
  };
  const revision = parseSpecialAssetArtifactRevision({ ...core, revision: workspaceHash(core) });
  return { revision, bytes: input.pngBytes };
}

export function listSpecialAssetArtifactHistory(kernel: WorkspaceKernel, draftId: string, componentId: string): SpecialAssetArtifactRevision[] {
  const snapshot = kernel.read('production', roleProductionAggregateId('production', draftId));
  return (snapshot.index?.recordRefs ?? []).filter((entry) => entry.entityType === 'SpecialAssetArtifactRevision').map((entry) => parseSpecialAssetArtifactRevision(kernel.readRecord(entry).payload)).filter((entry) => entry.componentId === componentId).sort((left, right) => compareUnicodeCodePoints(left.createdAt, right.createdAt));
}

export function parseSpecialAssetArtifactRevision(value: unknown, path = '$'): SpecialAssetArtifactRevision {
  const source = record(value, path); schema(source, 'special-asset-artifact-revision-1', path);
  exactKeys(source, ['schemaVersion', 'artifactRevisionId', 'revision', 'parentRevision', 'draftId', 'componentId', 'pixelOwnerId', 'inputHeads', 'sourceKind', 'strategyId', 'artifact', 'sourceBounds', 'evidenceRefs', 'createdAt'], path);
  const heads = record(source.inputHeads, `${path}.inputHeads`); exactKeys(heads, ['profileRevision', 'planRevision', 'taskId', 'sourceRevision'], `${path}.inputHeads`);
  const bounds = record(source.sourceBounds, `${path}.sourceBounds`); exactKeys(bounds, ['x', 'y', 'width', 'height'], `${path}.sourceBounds`);
  const artifact = parseArtifactPointer(source.artifact, `${path}.artifact`);
  if (artifact.artifactRef !== `cas:${artifact.sha256}` || artifact.mediaType !== 'image/png') throw artifactError('SPECIAL_ASSET_ARTIFACT_INVALID');
  const evidenceRefs = arrayOf(source.evidenceRefs, `${path}.evidenceRefs`, (entry, entryPath) => text(entry, entryPath));
  if (evidenceRefs.join('\0') !== [...new Set(evidenceRefs)].sort(compareUnicodeCodePoints).join('\0')) throw artifactError('SPECIAL_ASSET_EVIDENCE_ORDER_INVALID');
  const parsed: SpecialAssetArtifactRevision = {
    schemaVersion: 'special-asset-artifact-revision-1', artifactRevisionId: text(source.artifactRevisionId, `${path}.artifactRevisionId`), revision: hash(source.revision, `${path}.revision`), parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`),
    draftId: text(source.draftId, `${path}.draftId`), componentId: text(source.componentId, `${path}.componentId`), pixelOwnerId: hash(source.pixelOwnerId, `${path}.pixelOwnerId`),
    inputHeads: { profileRevision: hash(heads.profileRevision, `${path}.inputHeads.profileRevision`), planRevision: hash(heads.planRevision, `${path}.inputHeads.planRevision`), taskId: text(heads.taskId, `${path}.inputHeads.taskId`), sourceRevision: hash(heads.sourceRevision, `${path}.inputHeads.sourceRevision`) },
    sourceKind: enumeration(source.sourceKind, ['template-slot-id', 'generated-frame-guided', 'user-import'] as const, `${path}.sourceKind`), strategyId: text(source.strategyId, `${path}.strategyId`), artifact,
    sourceBounds: { x: integer(bounds.x, `${path}.sourceBounds.x`, 0), y: integer(bounds.y, `${path}.sourceBounds.y`, 0), width: integer(bounds.width, `${path}.sourceBounds.width`, 1), height: integer(bounds.height, `${path}.sourceBounds.height`, 1) }, evidenceRefs, createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  if (parsed.artifactRevisionId !== artifactEntityId(parsed.draftId, parsed.componentId)) throw artifactError('SPECIAL_ASSET_ENTITY_INVALID');
  const { revision, ...core } = parsed; if (revision !== workspaceHash(core)) throw artifactError('SPECIAL_ASSET_REVISION_INVALID');
  return parsed;
}

function artifactEntityId(draftId: string, componentId: string) { return `special-asset-artifact-${workspaceHash([draftId, componentId]).slice(7, 47)}`; }
function validTime(value?: string) { const time = value ?? new Date().toISOString(); if (Number.isNaN(Date.parse(time))) throw artifactError('SPECIAL_ASSET_TIME_INVALID'); return new Date(time).toISOString(); }
function artifactError(code: string): Error & { code: string } { return Object.assign(new Error(code), { code }); }

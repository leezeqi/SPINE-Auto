import { arrayOf, enumeration, exactKeys, hash, integer, isoUtc, record, schema, text } from '../contracts/validation.ts';
import { parseArtifactPointer, type ArtifactPointer } from '../contracts/domain.ts';
import { workspaceHash } from '../workspace-kernel/contracts.ts';

export type PublishedComponentRevision = {
  schemaVersion: 'published-component-revision-1';
  publicationId: string;
  revision: string;
  parentRevision: string | null;
  draftId: string;
  planRevision: string;
  taskId: string;
  componentId: string;
  pixelOwnerId: string;
  useIds: string[];
  requirement: 'expected' | 'optional' | 'conditional' | 'diagnostic-only';
  sourceHeads: {
    profileRevision: string;
    normalizedImageRevision: string;
    componentMaskRevision: string;
    cropRevision: string;
  };
  outputArtifact: ArtifactPointer;
  geometry: {
    canvasWidth: number;
    canvasHeight: number;
    visibleX: number;
    visibleY: number;
    visibleWidth: number;
    visibleHeight: number;
    anchorX: number;
    anchorY: number;
    coordinateSpace: string;
    attachmentBindingApplied: false;
  };
  technicalChecks: Array<{ checkId: string; status: 'pass'; evidenceValue: string }>;
  acceptedByUserActionId: string;
  replacement: { previousRevision: string | null; staleObjectRefs: string[] };
  contentResponsibility: 'user';
  technical: { contentGateApplied: false; blocksProgress: false };
  createdAt: string;
};

export type ComponentCoverageRevision = {
  schemaVersion: 'component-coverage-revision-1';
  coverageId: string;
  revision: string;
  parentRevision: string | null;
  draftId: string;
  profileRevision: string;
  triggerComponentRevision: string;
  entries: Array<{
    componentId: string;
    requirement: 'expected' | 'optional' | 'conditional' | 'diagnostic-only';
    status: 'available' | 'failed' | 'skipped' | 'missing' | 'stale';
    revisionId: string | null;
  }>;
  counts: { available: number; failed: number; skipped: number; missing: number; stale: number };
  staleObjectRefs: string[];
  createdAt: string;
};

export function parsePublishedComponentRevision(value: unknown, path = '$'): PublishedComponentRevision {
  const source = record(value, path);
  schema(source, 'published-component-revision-1', path);
  exactKeys(source, [
    'schemaVersion', 'publicationId', 'revision', 'parentRevision', 'draftId', 'planRevision', 'taskId',
    'componentId', 'pixelOwnerId', 'useIds', 'requirement', 'sourceHeads', 'outputArtifact', 'geometry',
    'technicalChecks', 'acceptedByUserActionId', 'replacement', 'contentResponsibility', 'technical', 'createdAt',
  ], path);
  const heads = record(source.sourceHeads, `${path}.sourceHeads`);
  exactKeys(heads, ['profileRevision', 'normalizedImageRevision', 'componentMaskRevision', 'cropRevision'], `${path}.sourceHeads`);
  const geometry = record(source.geometry, `${path}.geometry`);
  exactKeys(geometry, ['canvasWidth', 'canvasHeight', 'visibleX', 'visibleY', 'visibleWidth', 'visibleHeight', 'anchorX', 'anchorY', 'coordinateSpace', 'attachmentBindingApplied'], `${path}.geometry`);
  if (geometry.attachmentBindingApplied !== false) throw publicationError('COMPONENT_PUBLICATION_ATTACHMENT_BINDING_FORBIDDEN');
  const artifact = parseArtifactPointer(source.outputArtifact, `${path}.outputArtifact`);
  if (artifact.artifactRef !== `cas:${artifact.sha256}` || artifact.mediaType !== 'image/png') throw publicationError('COMPONENT_PUBLICATION_ARTIFACT_INVALID');
  const checks = arrayOf(source.technicalChecks, `${path}.technicalChecks`, (entry, entryPath) => {
    const check = record(entry, entryPath);
    exactKeys(check, ['checkId', 'status', 'evidenceValue'], entryPath);
    return {
      checkId: text(check.checkId, `${entryPath}.checkId`),
      status: enumeration(check.status, ['pass'] as const, `${entryPath}.status`),
      evidenceValue: text(check.evidenceValue, `${entryPath}.evidenceValue`),
    };
  });
  if (checks.map((entry) => entry.checkId).join('\0') !== [...new Set(checks.map((entry) => entry.checkId))].sort().join('\0')) {
    throw publicationError('COMPONENT_PUBLICATION_CHECK_ORDER_INVALID');
  }
  const replacement = record(source.replacement, `${path}.replacement`);
  exactKeys(replacement, ['previousRevision', 'staleObjectRefs'], `${path}.replacement`);
  const staleObjectRefs = sortedStrings(replacement.staleObjectRefs, `${path}.replacement.staleObjectRefs`);
  const technical = record(source.technical, `${path}.technical`);
  exactKeys(technical, ['contentGateApplied', 'blocksProgress'], `${path}.technical`);
  if (technical.contentGateApplied !== false || technical.blocksProgress !== false) throw publicationError('COMPONENT_PUBLICATION_CONTENT_GATE_FORBIDDEN');
  const useIds = sortedStrings(source.useIds, `${path}.useIds`);
  const parsed: PublishedComponentRevision = {
    schemaVersion: 'published-component-revision-1',
    publicationId: text(source.publicationId, `${path}.publicationId`),
    revision: hash(source.revision, `${path}.revision`),
    parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`),
    draftId: text(source.draftId, `${path}.draftId`),
    planRevision: hash(source.planRevision, `${path}.planRevision`),
    taskId: text(source.taskId, `${path}.taskId`),
    componentId: text(source.componentId, `${path}.componentId`),
    pixelOwnerId: text(source.pixelOwnerId, `${path}.pixelOwnerId`),
    useIds,
    requirement: enumeration(source.requirement, ['expected', 'optional', 'conditional', 'diagnostic-only'] as const, `${path}.requirement`),
    sourceHeads: {
      profileRevision: hash(heads.profileRevision, `${path}.sourceHeads.profileRevision`),
      normalizedImageRevision: hash(heads.normalizedImageRevision, `${path}.sourceHeads.normalizedImageRevision`),
      componentMaskRevision: hash(heads.componentMaskRevision, `${path}.sourceHeads.componentMaskRevision`),
      cropRevision: hash(heads.cropRevision, `${path}.sourceHeads.cropRevision`),
    },
    outputArtifact: artifact,
    geometry: {
      canvasWidth: integer(geometry.canvasWidth, `${path}.geometry.canvasWidth`, 1),
      canvasHeight: integer(geometry.canvasHeight, `${path}.geometry.canvasHeight`, 1),
      visibleX: integer(geometry.visibleX, `${path}.geometry.visibleX`, 0),
      visibleY: integer(geometry.visibleY, `${path}.geometry.visibleY`, 0),
      visibleWidth: integer(geometry.visibleWidth, `${path}.geometry.visibleWidth`, 1),
      visibleHeight: integer(geometry.visibleHeight, `${path}.geometry.visibleHeight`, 1),
      anchorX: finite(geometry.anchorX, `${path}.geometry.anchorX`),
      anchorY: finite(geometry.anchorY, `${path}.geometry.anchorY`),
      coordinateSpace: text(geometry.coordinateSpace, `${path}.geometry.coordinateSpace`),
      attachmentBindingApplied: false,
    },
    technicalChecks: checks,
    acceptedByUserActionId: text(source.acceptedByUserActionId, `${path}.acceptedByUserActionId`),
    replacement: {
      previousRevision: replacement.previousRevision === null ? null : hash(replacement.previousRevision, `${path}.replacement.previousRevision`),
      staleObjectRefs,
    },
    contentResponsibility: enumeration(source.contentResponsibility, ['user'] as const, `${path}.contentResponsibility`),
    technical: { contentGateApplied: false, blocksProgress: false },
    createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  if (
    parsed.geometry.visibleX + parsed.geometry.visibleWidth > parsed.geometry.canvasWidth
    || parsed.geometry.visibleY + parsed.geometry.visibleHeight > parsed.geometry.canvasHeight
    || (parsed.replacement.previousRevision === null) !== (parsed.parentRevision === null)
    || (parsed.replacement.previousRevision !== null && parsed.replacement.previousRevision !== parsed.parentRevision)
    || (parsed.parentRevision === null && parsed.replacement.staleObjectRefs.length !== 0)
    || checks.length < 5
  ) {
    throw publicationError('COMPONENT_PUBLICATION_STATE_INVALID');
  }
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw publicationError('COMPONENT_PUBLICATION_REVISION_INVALID');
  return parsed;
}

export function parseComponentCoverageRevision(value: unknown, path = '$'): ComponentCoverageRevision {
  const source = record(value, path);
  schema(source, 'component-coverage-revision-1', path);
  exactKeys(source, ['schemaVersion', 'coverageId', 'revision', 'parentRevision', 'draftId', 'profileRevision', 'triggerComponentRevision', 'entries', 'counts', 'staleObjectRefs', 'createdAt'], path);
  const entries = arrayOf(source.entries, `${path}.entries`, (entry, entryPath) => {
    const item = record(entry, entryPath);
    exactKeys(item, ['componentId', 'requirement', 'status', 'revisionId'], entryPath);
    const status = enumeration(item.status, ['available', 'failed', 'skipped', 'missing', 'stale'] as const, `${entryPath}.status`);
    const revisionId = item.revisionId === null ? null : hash(item.revisionId, `${entryPath}.revisionId`);
    if ((status === 'missing' && revisionId !== null) || (!['missing', 'skipped'].includes(status) && revisionId === null)) throw publicationError('COMPONENT_COVERAGE_ENTRY_INVALID');
    return {
      componentId: text(item.componentId, `${entryPath}.componentId`),
      requirement: enumeration(item.requirement, ['expected', 'optional', 'conditional', 'diagnostic-only'] as const, `${entryPath}.requirement`),
      status,
      revisionId,
    };
  });
  if (entries.map((entry) => entry.componentId).join('\0') !== [...new Set(entries.map((entry) => entry.componentId))].sort().join('\0')) {
    throw publicationError('COMPONENT_COVERAGE_ENTRY_ORDER_INVALID');
  }
  const countsSource = record(source.counts, `${path}.counts`);
  exactKeys(countsSource, ['available', 'failed', 'skipped', 'missing', 'stale'], `${path}.counts`);
  const counts = {
    available: integer(countsSource.available, `${path}.counts.available`, 0),
    failed: integer(countsSource.failed, `${path}.counts.failed`, 0),
    skipped: integer(countsSource.skipped, `${path}.counts.skipped`, 0),
    missing: integer(countsSource.missing, `${path}.counts.missing`, 0),
    stale: integer(countsSource.stale, `${path}.counts.stale`, 0),
  };
  const parsed: ComponentCoverageRevision = {
    schemaVersion: 'component-coverage-revision-1',
    coverageId: text(source.coverageId, `${path}.coverageId`),
    revision: hash(source.revision, `${path}.revision`),
    parentRevision: source.parentRevision === null ? null : hash(source.parentRevision, `${path}.parentRevision`),
    draftId: text(source.draftId, `${path}.draftId`),
    profileRevision: hash(source.profileRevision, `${path}.profileRevision`),
    triggerComponentRevision: hash(source.triggerComponentRevision, `${path}.triggerComponentRevision`),
    entries,
    counts,
    staleObjectRefs: sortedStrings(source.staleObjectRefs, `${path}.staleObjectRefs`),
    createdAt: isoUtc(source.createdAt, `${path}.createdAt`),
  };
  if (
    counts.available !== entries.filter((entry) => entry.status === 'available').length
    || counts.failed !== entries.filter((entry) => entry.status === 'failed').length
    || counts.skipped !== entries.filter((entry) => entry.status === 'skipped').length
    || counts.missing !== entries.filter((entry) => entry.status === 'missing').length
    || counts.stale !== entries.filter((entry) => entry.status === 'stale').length
  ) {
    throw publicationError('COMPONENT_COVERAGE_COUNTS_INVALID');
  }
  const { revision, ...core } = parsed;
  if (revision !== workspaceHash(core)) throw publicationError('COMPONENT_COVERAGE_REVISION_INVALID');
  return parsed;
}

function sortedStrings(value: unknown, path: string): string[] {
  const values = arrayOf(value, path, (entry, entryPath) => text(entry, entryPath));
  if (values.join('\0') !== [...new Set(values)].sort().join('\0')) throw publicationError('COMPONENT_PUBLICATION_STRING_ORDER_INVALID');
  return values;
}

function finite(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw publicationError(`COMPONENT_PUBLICATION_NUMBER_INVALID:${path}`);
  return value;
}

export function publicationError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

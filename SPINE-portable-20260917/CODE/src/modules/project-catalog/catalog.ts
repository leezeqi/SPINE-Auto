import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import { parseProductionDraft } from '../role-production/contracts/production.ts';
import { roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { workspaceHash, workspacePathSegment, type WorkspaceRecordRef } from '../workspace-kernel/contracts.ts';
import { type WorkspaceKernel } from '../workspace-kernel/kernel.ts';

export type ProjectTaskKey = 'identity' | 'plan' | 'image-tasks' | 'components' | 'special-assets' | 'review-export';
export type ProjectCatalogEntryV1 = {
  projectId: string;
  draftHead: WorkspaceRecordRef;
  templateId: string;
  currentTaskKey: ProjectTaskKey;
  previewRef: null;
  updatedAt: string;
  status: 'active' | 'paused' | 'blocked' | 'exported' | 'cancelled';
  unavailableFields: ['previewRef'];
};
export type ProjectCatalogProjectionV1 = {
  schemaVersion: 'project-catalog-projection-1';
  workspaceRootRevisionId: string;
  queryFingerprint: string;
  entries: ProjectCatalogEntryV1[];
  projectionRevision: string;
};
export type ProjectCatalogListResult = { projection: ProjectCatalogProjectionV1; cacheStatus: 'current' | 'rebuilt' | 'unavailable' };

export class ProjectCatalogError extends Error {
  readonly code: string;
  constructor(code: string, detail: string) { super(`${code}:${detail}`); this.name = 'ProjectCatalogError'; this.code = code; }
}

export class ProjectCatalog {
  protected readonly kernel: WorkspaceKernel;
  readonly projectionPath: string;

  constructor(kernel: WorkspaceKernel) {
    this.kernel = kernel;
    this.projectionPath = path.join(kernel.root, 'projections', 'project-catalog.json');
  }

  list(options: { readOnly?: boolean } = {}): ProjectCatalogListResult {
    const derived = this.derive();
    if (fs.existsSync(this.projectionPath)) {
      try {
        const cached = parseProjectCatalogProjection(readJson(this.projectionPath));
        if (cached.queryFingerprint === derived.queryFingerprint && cached.workspaceRootRevisionId === derived.workspaceRootRevisionId && canonicalJson(cached.entries) === canonicalJson(derived.entries)) {
          return { projection: cached, cacheStatus: 'current' };
        }
      } catch {}
    }
    if (options.readOnly) return { projection: derived, cacheStatus: 'unavailable' };
    try { this.writeProjection(derived); return { projection: derived, cacheStatus: 'rebuilt' }; }
    catch { return { projection: derived, cacheStatus: 'unavailable' }; }
  }

  refresh(): ProjectCatalogProjectionV1 {
    const projection = this.derive();
    this.writeProjection(projection);
    return projection;
  }

  protected writeProjection(projection: ProjectCatalogProjectionV1): void {
    const directory = path.dirname(this.projectionPath);
    fs.mkdirSync(directory, { recursive: true });
    const temporary = path.join(directory, '.project-catalog.tmp');
    try {
      fs.writeFileSync(temporary, `${JSON.stringify(projection, null, 2)}\n`, { encoding: 'utf8', flag: 'w' });
      parseProjectCatalogProjection(readJson(temporary));
      fs.renameSync(temporary, this.projectionPath);
    } finally {
      if (fs.existsSync(temporary)) fs.rmSync(temporary, { force: true });
    }
  }

  private derive(): ProjectCatalogProjectionV1 {
    const rootSnapshot = this.kernel.read('template', 'project-catalog-root-probe');
    const entries: ProjectCatalogEntryV1[] = [];
    for (const ownerHead of rootSnapshot.root.ownerHeads) {
      if (ownerHead.owner !== 'production') continue;
      const snapshot = this.kernel.read('production', ownerHead.aggregateId);
      const draftRefs = (snapshot.index?.currentRecordHeads ?? []).filter((entry) => entry.entityType === 'ProductionDraft');
      if (draftRefs.length === 0) continue;
      if (draftRefs.length !== 1) fail('PROJECT_CATALOG_DRAFT_HEAD_AMBIGUOUS', ownerHead.aggregateId);
      const draftHead = draftRefs[0];
      const draft = parseProductionDraft(this.kernel.readRecord(draftHead).payload);
      if (ownerHead.aggregateId !== roleProductionAggregateId('production', draft.draftId) || draftHead.entityId !== draft.draftId) fail('PROJECT_CATALOG_SCOPE_INVALID', draft.draftId);
      const recordPath = path.join(this.kernel.root, 'entities', draftHead.owner, workspacePathSegment(draftHead.entityId), 'revisions', `${workspacePathSegment(draftHead.revisionId)}.json`);
      const updatedAt = fs.statSync(recordPath).mtime.toISOString();
      entries.push({ projectId: draft.draftId, draftHead, templateId: draft.templateId, currentTaskKey: taskForStage(draft.currentStage), previewRef: null, updatedAt, status: draft.status, unavailableFields: ['previewRef'] });
    }
    entries.sort((left, right) => compareUnicodeCodePoints(left.projectId, right.projectId));
    const queryFingerprint = workspaceHash(entries.map((entry) => ({ projectId: entry.projectId, draftHead: entry.draftHead })));
    const preimage = { schemaVersion: 'project-catalog-projection-1' as const, workspaceRootRevisionId: rootSnapshot.current.workspaceRootRevisionId, queryFingerprint, entries };
    return parseProjectCatalogProjection({ ...preimage, projectionRevision: workspaceHash(preimage) });
  }
}

export function parseProjectCatalogProjection(value: unknown): ProjectCatalogProjectionV1 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('PROJECT_CATALOG_SCHEMA_INVALID', 'not object');
  const source = value as Record<string, unknown>;
  exactKeys(source, ['schemaVersion','workspaceRootRevisionId','queryFingerprint','entries','projectionRevision']);
  if (source.schemaVersion !== 'project-catalog-projection-1' || !isIdentifier(source.workspaceRootRevisionId) || !isSha(source.queryFingerprint) || !isSha(source.projectionRevision) || !Array.isArray(source.entries)) fail('PROJECT_CATALOG_SCHEMA_INVALID', 'header');
  const entries = source.entries.map(parseEntry);
  const sorted = [...entries].sort((left, right) => compareUnicodeCodePoints(left.projectId, right.projectId));
  if (new Set(entries.map((entry) => entry.projectId)).size !== entries.length || canonicalJson(entries) !== canonicalJson(sorted)) fail('PROJECT_CATALOG_ORDER_INVALID', 'entries');
  const parsed: ProjectCatalogProjectionV1 = { schemaVersion: 'project-catalog-projection-1', workspaceRootRevisionId: source.workspaceRootRevisionId, queryFingerprint: source.queryFingerprint, entries, projectionRevision: source.projectionRevision } as ProjectCatalogProjectionV1;
  if (parsed.queryFingerprint !== workspaceHash(entries.map((entry) => ({ projectId: entry.projectId, draftHead: entry.draftHead })))) fail('PROJECT_CATALOG_QUERY_FINGERPRINT_INVALID', parsed.queryFingerprint);
  const { projectionRevision, ...preimage } = parsed;
  if (projectionRevision !== workspaceHash(preimage)) fail('PROJECT_CATALOG_REVISION_INVALID', projectionRevision);
  return structuredClone(parsed);
}

function parseEntry(value: unknown): ProjectCatalogEntryV1 {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('PROJECT_CATALOG_ENTRY_INVALID', 'not object');
  const source = value as Record<string, any>;
  exactKeys(source, ['projectId','draftHead','templateId','currentTaskKey','previewRef','updatedAt','status','unavailableFields']);
  const taskKeys = ['identity','plan','image-tasks','components','special-assets','review-export'];
  const statuses = ['active','paused','blocked','exported','cancelled'];
  if (!isIdentifier(source.projectId) || !isIdentifier(source.templateId) || !taskKeys.includes(source.currentTaskKey) || source.previewRef !== null || typeof source.updatedAt !== 'string' || Number.isNaN(Date.parse(source.updatedAt)) || !statuses.includes(source.status) || canonicalJson(source.unavailableFields) !== canonicalJson(['previewRef'])) fail('PROJECT_CATALOG_ENTRY_INVALID', String(source.projectId));
  const draftHead = parseRecordRef(source.draftHead);
  if (draftHead.owner !== 'production' || draftHead.entityType !== 'ProductionDraft' || draftHead.entityId !== source.projectId) fail('PROJECT_CATALOG_ENTRY_INVALID', source.projectId);
  return { projectId: source.projectId, draftHead, templateId: source.templateId, currentTaskKey: source.currentTaskKey, previewRef: null, updatedAt: new Date(source.updatedAt).toISOString(), status: source.status, unavailableFields: ['previewRef'] };
}

function parseRecordRef(value: unknown): WorkspaceRecordRef {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('PROJECT_CATALOG_RECORD_REF_INVALID', 'not object');
  const source = value as Record<string, any>; exactKeys(source, ['owner','entityType','entityId','revisionId','sha256']);
  if (source.owner !== 'production' || !isIdentifier(source.entityType) || !isIdentifier(source.entityId) || !isIdentifier(source.revisionId) || !isSha(source.sha256)) fail('PROJECT_CATALOG_RECORD_REF_INVALID', canonicalJson(source));
  return { owner: 'production', entityType: source.entityType, entityId: source.entityId, revisionId: source.revisionId, sha256: source.sha256 };
}

function taskForStage(stage: string): ProjectTaskKey {
  if (['created','identity-processing'].includes(stage)) return 'identity';
  if (['identity-resolved','plan-ready'].includes(stage)) return 'plan';
  if (stage === 'producing') return 'image-tasks';
  if (stage === 'processing') return 'components';
  if (stage === 'special-processing') return 'special-assets';
  return 'review-export';
}
function readJson(target: string): unknown { return JSON.parse(fs.readFileSync(target, 'utf8')); }
function exactKeys(source: Record<string, unknown>, expected: string[]): void { if (canonicalJson(Object.keys(source).sort(compareUnicodeCodePoints)) !== canonicalJson([...expected].sort(compareUnicodeCodePoints))) fail('PROJECT_CATALOG_SCHEMA_INVALID', Object.keys(source).join(',')); }
function isIdentifier(value: unknown): value is string { return typeof value === 'string' && /^[A-Za-z0-9\u4e00-\u9fff][A-Za-z0-9\u4e00-\u9fff:._/-]{1,254}$/u.test(value); }
function isSha(value: unknown): value is string { return typeof value === 'string' && /^sha256-[a-f0-9]{64}$/u.test(value); }
function fail(code: string, detail: string): never { throw new ProjectCatalogError(code, detail); }

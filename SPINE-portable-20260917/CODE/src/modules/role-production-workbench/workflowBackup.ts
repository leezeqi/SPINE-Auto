import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import { sha256Bytes } from '../contracts/canonical.ts';
import { decodeBrowserRgbaPng } from '../image-processing/browserPngCodec.ts';
import { projectDb, type ImageBlobRecord, type ImageRecord, type ProjectRecord } from './projectDb.ts';
import { normalizeWorkflow, safeWorkflowMetadata, workflowName } from './workflowRepository.ts';
import { sameSource } from '../component-editor/cutSession.ts';
import { cutoutMetadataSources, validateCutoutDraftMetadata, type CutoutDocument, type CutoutWorkingVersion, type CutoutSplitState } from './cutoutWorkspaceRepository.ts';
import { workingVersionSource } from './sourceResolver.ts';
import type { SourceKey } from '../image-processing/workSource.ts';

const TABLES = ['images', 'projectParts', 'cutDrafts', 'components', 'selections', 'slicePlans', 'exportManifests', 'referenceBoards', 'layoutApplications', 'workflowAutoStates', 'cutoutDocuments', 'cutoutWorkingVersions', 'cutoutSplitStates'] as const;
type TableName = typeof TABLES[number];
type Row = Record<string, unknown>;
interface BackupManifest {
  schemaVersion: 'spine-workflow-backup-1' | 'spine-workflow-backup-2';
  project: ProjectRecord;
  tables: Record<TableName, Row[]>;
  blobs: Array<Omit<ImageBlobRecord, 'blob'> & { path: string; mime: string; hash: string }>;
}
const MAX_BYTES = 256 * 1024 * 1024;
export interface WorkflowBackupInspection {
  valid: boolean;
  projectName: string | null;
  counts: { images: number; components: number; drafts: number; autoStates: number; blobs: number };
  checks: Array<{ id: string; label: string; status: 'passed' | 'failed' | 'skipped'; detail: string }>;
}
function fail(): never { throw new Error('备份文件损坏、来源关系缺失或超出 256 MiB 限制；未写入任何项目。'); }
function blobIds(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach(child => blobIds(child, found));
  else if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) {
    if (/blobId$/i.test(key) && typeof child === 'string') found.add(child);
    else blobIds(child, found);
  }
  return found;
}
export async function createWorkflowBackup(projectId: string): Promise<{ blob: Blob; fileName: string }> {
  const captured = await projectDb.transaction('r', projectDb.tables.filter(table => table.name !== 'workflowReceipts' && table.name !== 'workflowViews'), async () => {
    const project = await projectDb.projects.get(projectId); if (!project) fail();
    const tables = {} as Record<TableName, Row[]>;
    for (const name of TABLES) tables[name] = await projectDb.table(name).filter(row => row.projectId === projectId).toArray() as Row[];
    const ids = blobIds(tables), blobs = await projectDb.imageBlobs.bulkGet([...ids]);
    if (blobs.some(blob => !blob || !blob.blob?.size)) fail();
    return { project: safeWorkflowMetadata(project), tables: safeWorkflowMetadata(tables), blobs: blobs as ImageBlobRecord[] };
  });
  const entries: Record<string, Uint8Array> = {};
  const blobs: BackupManifest['blobs'] = [];
  let total = 0;
  for (const record of captured.blobs) {
    total += record.blob.size; if (total > MAX_BYTES) fail();
    const bytes = new Uint8Array(await record.blob.arrayBuffer()), path = `blobs/${blobs.length}.bin`;
    entries[path] = bytes;
    const { blob, ...metadata } = record;
    blobs.push({ ...metadata, path, mime: blob.type, hash: await sha256Bytes(bytes) });
  }
  const manifest: BackupManifest = { schemaVersion: 'spine-workflow-backup-2', project: captured.project, tables: captured.tables, blobs };
  entries['manifest.json'] = strToU8(JSON.stringify(manifest));
  const bytes = zipSync(entries, { level: 0 });
  return { blob: new Blob([new Uint8Array(bytes)], { type: 'application/zip' }), fileName: '工作流备份.zip' };
}

/** Both inspection and import validate the same immutable file bytes. This function never accesses IndexedDB. */
async function validateWorkflowBackup(file: Blob, inspection?: WorkflowBackupInspection) {
  function passed(id: string, detail: string) { const check = inspection?.checks.find(item => item.id === id); if (check) { check.status = 'passed'; check.detail = detail; } }
  if (!(file instanceof Blob) || !file.size || file.size > MAX_BYTES) fail();
  let expandedBytes = 0;
  const entries = unzipSync(new Uint8Array(await file.arrayBuffer()), { filter: entry => {
    expandedBytes += entry.originalSize;
    if (expandedBytes > MAX_BYTES || !/^(?:manifest\.json|blobs\/\d+\.bin)$/.test(entry.name)) fail();
    return true;
  } });
  if (!entries['manifest.json'] || Object.values(entries).reduce((sum, bytes) => sum + bytes.length, 0) > MAX_BYTES) fail();
  passed('archive', '压缩包路径和展开容量有效。');
  let parsed: unknown;
  try { parsed = JSON.parse(strFromU8(entries['manifest.json'])); } catch { fail(); }
  const manifest = safeWorkflowMetadata(parsed) as BackupManifest;
  if (!['spine-workflow-backup-1', 'spine-workflow-backup-2'].includes(manifest.schemaVersion) || !manifest.project?.projectId || !manifest.tables || !Array.isArray(manifest.blobs)) fail();
  const oldOwner = manifest.project.projectId;
  manifest.tables.workflowAutoStates ??= [];
  if (manifest.schemaVersion === 'spine-workflow-backup-1') {
    manifest.tables.cutoutDocuments ??= []; manifest.tables.cutoutWorkingVersions ??= []; manifest.tables.cutoutSplitStates ??= [];
  }
  for (const name of TABLES) if (!Array.isArray(manifest.tables[name]) || manifest.tables[name].some(row => row.projectId !== oldOwner)) fail();
  if (typeof manifest.project.name !== 'string') fail();
  if (inspection) { inspection.projectName = manifest.project.name; inspection.counts = { images: manifest.tables.images.length, components: manifest.tables.components.length, drafts: manifest.tables.cutDrafts.length, autoStates: manifest.tables.workflowAutoStates.length, blobs: manifest.blobs.length }; }
  passed('schema', '格式、项目归属及素材清单有效；未包含凭据。');
  const images = manifest.tables.images as unknown as ImageRecord[];
  const imageIds = new Set(images.map(image => image.imageId));
  if (imageIds.size !== images.length) fail();
  const storedBlobs = new Map<string, ImageBlobRecord>();
  for (const record of manifest.blobs) {
    const bytes = entries[record.path];
    if (!bytes || storedBlobs.has(record.blobId) || bytes.length !== record.byteLength || await sha256Bytes(bytes) !== record.hash || !imageIds.has(record.imageId)) fail();
    const { path: _path, hash: _hash, mime, ...metadata } = record;
    storedBlobs.set(record.blobId, { ...metadata, blob: new Blob([new Uint8Array(bytes)], { type: mime }) });
  }
  for (const required of blobIds(manifest.tables)) if (!storedBlobs.has(required)) fail();
  passed('blobs', '清单引用的实际文件齐全，长度和 SHA-256 一致。');
  for (const image of images) {
    if (!image.originalBlobId || await sha256Bytes(new Uint8Array(await storedBlobs.get(image.originalBlobId)!.blob.arrayBuffer())) !== image.fileHash) fail();
    for (const related of [image.parentImageId, image.sourceImageId, image.rootImageId, image.characterVersionId]) if (related && !imageIds.has(related)) fail();
    if (image.workingStatus === 'ready') {
      if (!image.source || image.source.kind === 'working-version' || image.source.imageId !== image.imageId || image.source.pixelHash !== image.pixelHash
        || image.source.width !== image.width || image.source.height !== image.height) fail();
      const decoded = decodeBrowserRgbaPng(new Uint8Array(await storedBlobs.get(image.blobId)!.blob.arrayBuffer()));
      if (decoded.width !== image.width || decoded.height !== image.height || await sha256Bytes(new Uint8Array(decoded.rgba)) !== image.pixelHash) fail();
    }
  }
  await validateCutoutRelationships(manifest, storedBlobs);
  passed('pixels', '源图关联完整，原始文件及工作 PNG 像素身份一致。');
  return { manifest, storedBlobs, oldOwner };
}

async function validateCutoutRelationships(manifest: BackupManifest, blobs: Map<string, ImageBlobRecord>): Promise<void> {
  const images = new Map((manifest.tables.images as unknown as ImageRecord[]).map(row => [row.imageId, row]));
  const documents = manifest.tables.cutoutDocuments as unknown as CutoutDocument[];
  const versions = manifest.tables.cutoutWorkingVersions as unknown as CutoutWorkingVersion[];
  const byDocument = new Map(documents.map(row => [row.documentId, row]));
  const byVersion = new Map(versions.map(row => [row.workingVersionId, row]));
  if (byDocument.size !== documents.length || byVersion.size !== versions.length
    || new Set(documents.map(row => JSON.stringify([row.projectId, row.sourceImageId, row.sourcePixelHash]))).size !== documents.length) fail();
  function source(ref: SourceKey): void {
    const image = images.get(ref.imageId);
    if (!image || image.workingStatus !== 'ready') fail();
    if (ref.kind === 'working-version') {
      const version = byVersion.get(ref.workingVersionId);
      if (!version || !sameSource(ref, workingVersionSource(version))) fail();
    } else if (!sameSource(ref, image.source)) fail();
  }
  async function pixels(blobId: string, hash: string, imageId: string, width: number, height: number, roles: string[]) {
    const blob = blobs.get(blobId);
    if (!blob || blob.imageId !== imageId || !roles.includes(blob.role) || !Number.isSafeInteger(width) || !Number.isSafeInteger(height)
      || width < 1 || height < 1 || width * height > 16_000_000) fail();
    const decoded = decodeBrowserRgbaPng(new Uint8Array(await blob.blob.arrayBuffer()));
    if (decoded.width !== width || decoded.height !== height || await sha256Bytes(new Uint8Array(decoded.rgba)) !== hash) fail();
  }
  for (const doc of documents) {
    validateCutoutDraftMetadata(doc);
    if (!doc.documentId || !Number.isSafeInteger(doc.revision) || doc.revision < 0 || (doc.sourceKey as SourceKey)?.kind === 'working-version'
      || doc.sourceImageId !== doc.sourceKey?.imageId || doc.sourcePixelHash !== doc.sourceKey?.pixelHash) fail();
    source(doc.sourceKey);
    if (doc.adoptedWorkingVersionId && byVersion.get(doc.adoptedWorkingVersionId)?.documentId !== doc.documentId) fail();
    if (doc.draftRgbaBlobId) await pixels(doc.draftRgbaBlobId, doc.draftPixelHash!, doc.sourceImageId, doc.sourceKey.width, doc.sourceKey.height, ['cutout-rgba', 'cutout-checkpoint']);
    else if (doc.draftPixelHash !== null) fail();
  }
  for (const version of versions) {
    validateCutoutDraftMetadata(version.metadata);
    const doc = byDocument.get(version.documentId);
    if (!doc || !version.workingVersionId || version.sourceImageId !== doc.sourceImageId || !sameSource(version.sourceKey, doc.sourceKey)
      || version.width !== doc.sourceKey.width || version.height !== doc.sourceKey.height || !version.operationId || !version.operationHash) fail();
    if (version.parentWorkingVersionId) {
      const visited = new Set([version.workingVersionId]); let parentId: string | null = version.parentWorkingVersionId;
      while (parentId) {
        const parent = byVersion.get(parentId);
        if (!parent || parent.documentId !== doc.documentId || visited.has(parentId)) fail();
        visited.add(parentId); parentId = parent.parentWorkingVersionId;
      }
    }
    await pixels(version.rgbaBlobId, version.pixelHash, version.sourceImageId, version.width, version.height, ['cutout-rgba']);
  }
  for (const ref of cutoutMetadataSources({ tables: manifest.tables, project: manifest.project })) source(ref);
  // Every explicit working-version reference in drafts, components and output rows must resolve.
  for (const row of [...manifest.tables.images, ...manifest.tables.cutDrafts, ...manifest.tables.components]) {
    if (row.sourceWorkingVersionId) {
      const version = byVersion.get(String(row.sourceWorkingVersionId));
      if (!version || version.sourceImageId !== row.sourceImageId) fail();
      const frozen = row.source as SourceKey | undefined;
      if (row.componentId || row.draftId) if (!frozen || frozen.kind !== 'working-version' || frozen.workingVersionId !== version.workingVersionId) fail();
    }
  }
  const splitKeys = new Set<string>();
  for (const split of manifest.tables.cutoutSplitStates as unknown as CutoutSplitState[]) {
    const version = byVersion.get(split.workingVersionId), key = JSON.stringify([split.documentId, split.workingVersionId]);
    if (!version || splitKeys.has(key) || split.documentId !== version.documentId || split.imageId !== version.sourceImageId
      || !sameSource(split.sourceKey, workingVersionSource(version)) || !Array.isArray(split.candidates) || split.candidates.length > 4096) fail();
    splitKeys.add(key);
    let total = 0; const candidateIds = new Set<string>();
    for (const candidate of split.candidates) {
      const { rect, mask } = candidate, blob = blobs.get(mask.blobId);
      if (!candidate.id || candidateIds.has(candidate.id) || !sameSource(candidate.sourceKey, split.sourceKey)
        || ![rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) || rect.x < 0 || rect.y < 0 || rect.width < 1 || rect.height < 1
        || rect.x + rect.width > version.width || rect.y + rect.height > version.height || mask.width !== rect.width || mask.height !== rect.height
        || !blob || blob.imageId !== version.sourceImageId || blob.role !== 'selection-geometry' || blob.byteLength !== rect.width * rect.height) fail();
      total += blob.byteLength; candidateIds.add(candidate.id);
    }
    if (total > 64_000_000 || !Array.isArray(split.selectedIds) || split.selectedIds.some(id => !candidateIds.has(id))
      // Saving history can outlive a temporary candidate filter on this same immutable version.
      || !Array.isArray(split.savedIds) || split.savedIds.some(id => typeof id !== 'string' || !id)
      || new Set(split.savedIds).size !== split.savedIds.length) fail();
  }
}

/** A review-only summary. Failure details are controlled text and never echo untrusted archive contents. */
export async function inspectWorkflowBackup(file: Blob): Promise<WorkflowBackupInspection> {
  const inspection: WorkflowBackupInspection = {
    valid: false, projectName: null, counts: { images: 0, components: 0, drafts: 0, autoStates: 0, blobs: 0 },
    checks: [
      { id: 'archive', label: '备份文件与容量', status: 'skipped', detail: '等待检查。' },
      { id: 'schema', label: '项目与素材清单', status: 'skipped', detail: '等待前项通过。' },
      { id: 'blobs', label: '实际文件完整性', status: 'skipped', detail: '等待前项通过。' },
      { id: 'pixels', label: '图片像素与来源关联', status: 'skipped', detail: '等待前项通过。' },
    ],
  };
  try { await validateWorkflowBackup(file, inspection); inspection.valid = true; }
  catch {
    const failed = inspection.checks.find(item => item.status === 'skipped');
    if (failed) { failed.status = 'failed'; failed.detail = failed.id === 'blobs' ? '存在缺失文件、重复文件或长度／摘要不符；不能创建副本。' : failed.id === 'pixels' ? '存在缺失来源或原始文件／工作像素不符；不能创建副本。' : '格式、内容或容量校验失败；不能创建副本。'; }
  }
  return inspection;
}

/** Import is an independent copy. Execution receipts are deliberately absent from this format. */
export async function importWorkflowBackup(file: Blob, name?: string): Promise<ReturnType<typeof normalizeWorkflow>> {
  const { manifest, storedBlobs, oldOwner } = await validateWorkflowBackup(file);
  // These are local relationship fields, not provider generation/request/artifact identities.
  const localFields = new Set(['projectId', 'imageId', 'projectPartId', 'componentId', 'draftId', 'operationId', 'planId', 'layoutId', 'applicationId', 'manifestId', 'documentId', 'workingVersionId']);
  const ids = new Map<string, string>([[oldOwner, `project-${crypto.randomUUID()}`]]);
  function collect(value: unknown): void {
    if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === 'object') for (const [key, child] of Object.entries(value)) {
      if ((localFields.has(key) || /blobId$/i.test(key)) && typeof child === 'string' && !ids.has(child)) ids.set(child, `copy-${crypto.randomUUID()}`);
      if (key !== 'requestSnapshot' && key !== 'request') collect(child);
    }
  }
  collect(manifest.tables); collect(manifest.blobs);
  function rewrite(value: unknown, field = ''): unknown {
    if (typeof value === 'string') {
      if (field === 'candidateId') { const separator = value.indexOf(':'); return separator > 0 ? value.slice(0, separator + 1) + (ids.get(value.slice(separator + 1)) ?? value.slice(separator + 1)) : value; }
      return /(?:Id|Ids)$/.test(field) || field === 'selectedImageIds' || field === 'selectedFrameIds' || field === 'orderedFrameIds' ? ids.get(value) ?? value : value;
    }
    if (Array.isArray(value)) return value.map(child => rewrite(child, field));
    if (!value || typeof value !== 'object') return value;
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [ids.get(key) ?? key, rewrite(child, key)]));
  }
  const now = Date.now();
  const project = normalizeWorkflow({ ...rewrite(manifest.project) as ProjectRecord, name: workflowName(name ?? `${manifest.project.name.slice(0, 115)} 副本`), lifecycle: 'active', trashedAt: null, revision: 1, createdAt: now, updatedAt: now });
  if (project.workflow.forms.generationQueue) {
    project.workflow.forms.historicalGenerationQueue = project.workflow.forms.generationQueue;
    project.workflow.forms.generationQueue = [];
  }
  const tables = rewrite(manifest.tables) as Record<TableName, Row[]>;
  tables.images.forEach(row => { row.historicalExecution = true; });
  const rewrittenBlobs = [...storedBlobs.values()].map(record => ({ ...rewrite({ ...record, blob: undefined }) as Omit<ImageBlobRecord, 'blob'>, blob: record.blob }));
  await projectDb.transaction('rw', projectDb.tables.filter(table => table.name !== 'workflowReceipts' && table.name !== 'workflowViews'), async () => {
    await projectDb.projects.add(project);
    for (const table of TABLES) if (tables[table].length) await projectDb.table(table).bulkAdd(tables[table]);
    await projectDb.imageBlobs.bulkAdd(rewrittenBlobs);
  });
  return project;
}

import { hashCanonical, sha256Bytes } from '../contracts/canonical.ts';
import type { ImageSourceKey, SourceKey } from '../image-processing/workSource.ts';
import { decodeBrowserRgbaPng, encodeBrowserRgbaPng } from '../image-processing/browserPngCodec.ts';
import { sameSource } from '../component-editor/cutSession.ts';
import { projectDb, type ImageBlobRecord } from './projectDb.ts';
import { ProjectRepositoryError } from './projectRepository.ts';
import { requireWritableWorkflow, safeWorkflowMetadata } from './workflowRepository.ts';
import { loadSourcePixels, resolveStoredSource, workingVersionSource } from './sourceResolver.ts';
import type { StoredWorkflowAutoState } from './workflowAutoStateRepository.ts';
import type {StoredBackgroundV2,BackgroundOperationReceipt} from '../background-v2/backgroundStorageTypes.ts';

export { loadSourcePixels, workingVersionSource } from './sourceResolver.ts';
export interface CutoutDraftMetadata {
  backgroundV2?: StoredBackgroundV2;
  stage: 'background' | 'refine' | 'split';
  selectedEngineId: string | null;
  engineParameters: Record<string, unknown>;
  editorPresetId: string | null;
  splitMethodId: string | null;
  /** Full frozen recipe, including presets, stage order, regions and secondSourceKey. */
  recipe: Record<string, unknown>;
  manualEdits: Array<Record<string, unknown>>;
  viewState: Record<string, unknown>;
}
export interface CutoutDocument extends CutoutDraftMetadata {
  backgroundOperations?: BackgroundOperationReceipt[];
  documentId: string; projectId: string; sourceImageId: string; sourcePixelHash: string; sourceKey: ImageSourceKey;
  revision: number; adoptedWorkingVersionId: string | null;
  draftRgbaBlobId: string | null; draftPixelHash: string | null;
  createdAt: number; updatedAt: number;
}
export interface CutoutWorkingVersion {
  workingVersionId: string; documentId: string; projectId: string; sourceImageId: string; sourceKey: ImageSourceKey;
  parentWorkingVersionId: string | null; rgbaBlobId: string; pixelHash: string; width: number; height: number;
  metadata: CutoutDraftMetadata; operationId: string; operationHash: string; createdAt: number;
}
export type CutoutSplitState = StoredWorkflowAutoState & { documentId: string; workingVersionId: string };
export type CutoutDraftInput = Partial<CutoutDraftMetadata> & { rgba?: Uint8ClampedArray | Uint8Array };
export type CutoutAdoptOptions = { expectedDocumentRevision: number; expectedProjectRevision: number; operationId: string; bindSplitSource?: boolean };
export type CutoutDraftPixels = { rgba: Uint8ClampedArray; width: number; height: number; pixelHash: string };

function invalid(message: string): never { throw new ProjectRepositoryError('invalid-input', message); }
function conflict(message: string): never { throw new ProjectRepositoryError('revision-conflict', message); }
function revision(value: number): void { if (!Number.isSafeInteger(value) || value < 0) invalid('必须提供有效预期版本。'); }
async function requireDocument(documentId: string): Promise<CutoutDocument> {
  const document = await projectDb.cutoutDocuments.get(documentId);
  if (!document) throw new ProjectRepositoryError('not-found', '去背景工作稿不存在。');
  return document;
}
function draftMetadata(document: CutoutDraftMetadata, patch: Partial<CutoutDraftMetadata>): CutoutDraftMetadata {
  const result = safeWorkflowMetadata({
    stage: patch.stage ?? document.stage,
    selectedEngineId: patch.selectedEngineId === undefined ? document.selectedEngineId : patch.selectedEngineId,
    engineParameters: patch.engineParameters ?? document.engineParameters,
    editorPresetId: patch.editorPresetId === undefined ? document.editorPresetId : patch.editorPresetId,
    splitMethodId: patch.splitMethodId === undefined ? document.splitMethodId : patch.splitMethodId,
    recipe: patch.recipe ?? document.recipe, manualEdits: patch.manualEdits ?? document.manualEdits, viewState: patch.viewState ?? document.viewState,
    ...((patch.backgroundV2 ?? document.backgroundV2) ? {backgroundV2:patch.backgroundV2 ?? document.backgroundV2} : {}),
  });
  if (!['background', 'refine', 'split'].includes(result.stage)
    || ![result.selectedEngineId, result.editorPresetId, result.splitMethodId].every(v => v === null || typeof v === 'string' && v.length > 0 && v.length <= 160)
    || ![result.recipe, result.engineParameters, result.viewState].every(v => !!v && typeof v === 'object' && !Array.isArray(v))
    || !Array.isArray(result.manualEdits) || result.manualEdits.length > 10_000
    || result.manualEdits.some(v => !v || typeof v !== 'object' || Array.isArray(v))
    || new TextEncoder().encode(JSON.stringify(result)).byteLength > 4_000_000) invalid('工作稿元数据超出预算或格式无效。');
  return result;
}
export function validateCutoutDraftMetadata(value: CutoutDraftMetadata): void { draftMetadata(value, {}); }
/** Finds explicit source keys throughout nested recipes/operations, including both inputs. */
export function cutoutMetadataSources(metadata: unknown): SourceKey[] {
  const found: SourceKey[] = [];
  function visit(value: unknown): void {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== 'object') return;
    const record = value as Record<string, unknown>;
    if (!('workingStatus' in record) && (record.kind === undefined || record.kind === 'image' || record.kind === 'working-version')
      && typeof record.imageId === 'string' && typeof record.pixelHash === 'string' && typeof record.width === 'number' && typeof record.height === 'number') {
      found.push(record as unknown as SourceKey); return;
    }
    Object.values(record).forEach(visit);
  }
  visit(metadata); return found;
}
async function validateMetadataSources(projectId: string, metadata: CutoutDraftMetadata, source: SourceKey): Promise<void> {
  for (const ref of cutoutMetadataSources(metadata)) {
    await resolveStoredSource(projectId, ref);
    if (ref.width !== source.width || ref.height !== source.height) invalid('配方中的输入图必须与完整工作图尺寸一致。');
  }
}
async function preparePixels(document: CutoutDocument, input: Uint8Array | Uint8ClampedArray, role: 'cutout-rgba' | 'cutout-checkpoint') {
  if (!(input instanceof Uint8Array) && !(input instanceof Uint8ClampedArray)) invalid('必须提供完整 RGBA 像素。');
  const { width, height } = document.sourceKey;
  if (width * height > 16_000_000 || input.byteLength !== width * height * 4) invalid('工作稿像素超过 16M 或与原图尺寸不匹配。');
  const rgba = new Uint8ClampedArray(input);
  const pixelHash = await sha256Bytes(new Uint8Array(rgba));
  const bytes = encodeBrowserRgbaPng({ width, height, rgba });
  const blob = new Blob([new Uint8Array(bytes)], { type: 'image/png' });
  const record: ImageBlobRecord = { blobId: `cutout:${crypto.randomUUID()}`, imageId: document.sourceImageId, role, blob, byteLength: blob.size, createdAt: Date.now() };
  return { record, pixelHash, width, height };
}

/** Opening creates an empty, unselected draft only. Existing and legacy pixels are never recomputed. */
export async function openCutoutDocument(projectId: string, imageId: string) {
  return projectDb.transaction('rw', projectDb.tables, async () => {
    const project = await requireWritableWorkflow(projectId);
    const image = await projectDb.images.get(imageId);
    if (!image || image.projectId !== projectId || image.workingStatus !== 'ready' || image.source.kind === 'working-version') invalid('需要当前项目的真实完整原图。');
    await resolveStoredSource(projectId, image.source);
    const existing = await projectDb.cutoutDocuments.where('[projectId+sourceImageId+sourcePixelHash]').equals([projectId, imageId, image.pixelHash]).first();
    if (existing) return { document: existing, project, created: false };
    const now = Date.now();
    const document: CutoutDocument = { documentId: `cutout-document:${crypto.randomUUID()}`, projectId, sourceImageId: imageId,
      sourcePixelHash: image.pixelHash, sourceKey: { ...image.source }, revision: 0, stage: 'background', selectedEngineId: null,
      engineParameters: {}, editorPresetId: null, splitMethodId: null, recipe: {}, manualEdits: [], viewState: {},
      adoptedWorkingVersionId: null, draftRgbaBlobId: null, draftPixelHash: null, createdAt: now, updatedAt: now };
    await projectDb.cutoutDocuments.add(document);
    return { document, project, created: true };
  });
}

export async function loadCutoutDocument(documentId: string) {
  const captured = await projectDb.transaction('r', projectDb.tables, async () => {
    const document = await requireDocument(documentId);
    const workingVersion = document.adoptedWorkingVersionId ? await projectDb.cutoutWorkingVersions.get(document.adoptedWorkingVersionId) : null;
    if (document.adoptedWorkingVersionId && (!workingVersion || workingVersion.documentId !== documentId)) throw new ProjectRepositoryError('storage-failure', '已采用工作版本缺失。');
    const draftBlob = document.draftRgbaBlobId ? await projectDb.imageBlobs.get(document.draftRgbaBlobId) : null;
    if (document.draftRgbaBlobId && (!draftBlob || draftBlob.imageId !== document.sourceImageId || draftBlob.byteLength !== draftBlob.blob.size)) throw new ProjectRepositoryError('storage-failure', '当前精修检查点缺失。');
    return { document, workingVersion: workingVersion ?? null, draftBlob };
  });
  const { document, workingVersion } = captured;
  if(document.backgroundV2||workingVersion?.metadata.backgroundV2){
    const {loadBackgroundDocument}=await import('./backgroundPersistenceRepository.ts');
    if(document.backgroundV2)await loadBackgroundDocument(documentId);
    if(workingVersion?.metadata.backgroundV2)await loadBackgroundDocument(documentId,workingVersion.workingVersionId);
  }
  const sourcePixels = await loadSourcePixels(document.projectId, document.sourceKey);
  const adoptedPixels = workingVersion ? await loadSourcePixels(document.projectId, workingVersionSource(workingVersion)) : null;
  let draftPixels: CutoutDraftPixels | null = null;
  if (captured.draftBlob) {
    const decoded = decodeBrowserRgbaPng(new Uint8Array(await captured.draftBlob.blob.arrayBuffer()));
    const pixelHash = await sha256Bytes(new Uint8Array(decoded.rgba));
    if (pixelHash !== document.draftPixelHash || decoded.width !== document.sourceKey.width || decoded.height !== document.sourceKey.height) throw new ProjectRepositoryError('storage-failure', '精修检查点像素身份不一致。');
    draftPixels = { ...decoded, pixelHash };
  }
  return { document, workingVersion, sourcePixels, adoptedPixels, draftPixels };
}

/** Mandatory row CAS; autosave does not modify the adopted split binding. */
export async function saveCutoutDraft(documentId: string, input: CutoutDraftInput, expectedDocumentRevision: number): Promise<CutoutDocument> {
  revision(expectedDocumentRevision);
  if (input.rgba && input.rgba.byteLength > 64_000_000) invalid('完整工作稿超过 16M 像素预算。');
  const frozen = structuredClone(input);
  const before = await requireDocument(documentId);
  if(before.backgroundV2||frozen.backgroundV2) invalid('新版背景文档必须通过完整 F14 保存入口提交。');
  const metadata = draftMetadata(before, frozen);
  const pixels = frozen.rgba ? await preparePixels(before, frozen.rgba, 'cutout-checkpoint') : null;
  return projectDb.transaction('rw', projectDb.tables, async () => {
    const document = await requireDocument(documentId);
    await requireWritableWorkflow(document.projectId);
    if (document.revision !== expectedDocumentRevision) conflict('工作稿已被另一页面更新，当前修改尚未保存。');
    await resolveStoredSource(document.projectId, document.sourceKey);
    await validateMetadataSources(document.projectId, metadata, document.sourceKey);
    if (pixels) await projectDb.imageBlobs.add(pixels.record);
    const updated: CutoutDocument = { ...document, ...metadata, revision: document.revision + 1, updatedAt: Date.now(),
      draftRgbaBlobId: pixels?.record.blobId ?? document.draftRgbaBlobId, draftPixelHash: pixels?.pixelHash ?? document.draftPixelHash };
    await projectDb.cutoutDocuments.put(updated);
    await pruneReplacedCheckpoint(document.draftRgbaBlobId, updated.draftRgbaBlobId);
    return updated;
  });
}

export async function adoptCutoutWorkingVersion(documentId: string, input: CutoutDraftInput & { rgba: Uint8ClampedArray | Uint8Array; parentWorkingVersionId?: string | null }, options: CutoutAdoptOptions) {
  revision(options.expectedDocumentRevision); revision(options.expectedProjectRevision);
  if (options.bindSplitSource !== undefined && typeof options.bindSplitSource !== 'boolean') invalid('拆分源绑定选项必须为布尔值。');
  if (!options.operationId || options.operationId.length > 200 || options.operationId.includes('\0')) invalid('采用必须提供稳定操作 ID。');
  if (input.rgba?.byteLength > 64_000_000) invalid('完整工作稿超过 16M 像素预算。');
  const frozen = structuredClone(input); options = { ...options };
  const before = await requireDocument(documentId);
  if(before.backgroundV2||frozen.backgroundV2) invalid('新版背景文档必须通过完整 F14 采用入口提交。');
  const metadata = draftMetadata(before, frozen);
  const pixels = await preparePixels(before, frozen.rgba, 'cutout-rgba');
  const retry = await projectDb.cutoutWorkingVersions.where('[projectId+operationId]').equals([before.projectId, options.operationId]).first();
  const parentWorkingVersionId = frozen.parentWorkingVersionId === undefined ? retry ? retry.parentWorkingVersionId : before.adoptedWorkingVersionId : frozen.parentWorkingVersionId;
  const bindSplitSource = options.bindSplitSource !== false;
  // Preserve the existing default-operation hash, while a component-only adoption
  // cannot be retried as an operation that changes the workflow split source.
  const operationHash = await hashCanonical({ documentId, pixelHash: pixels.pixelHash, metadata, parentWorkingVersionId, ...(bindSplitSource ? {} : { bindSplitSource: false }) });
  return projectDb.transaction('rw', projectDb.tables, async () => {
    const document = await requireDocument(documentId);
    const project = await requireWritableWorkflow(document.projectId);
    const previous = await projectDb.cutoutWorkingVersions.where('[projectId+operationId]').equals([document.projectId, options.operationId]).first();
    if (previous) {
      if (previous.documentId !== documentId || previous.operationHash !== operationHash) throw new ProjectRepositoryError('idempotency-conflict', '采用操作 ID 已用于不同工作版本。');
      if (document.adoptedWorkingVersionId !== previous.workingVersionId) conflict('工作稿已采用更后版本；旧采用重试不能重新绑定。');
      if (bindSplitSource && (!project.workflow.forms.splitSourceRef || !sameSource(project.workflow.forms.splitSourceRef, workingVersionSource(previous)))) conflict('工作流已切换拆分源；旧采用重试不能重新绑定。');
      return { document, project, workingVersion: previous, sourceKey: workingVersionSource(previous) };
    }
    if (document.revision !== options.expectedDocumentRevision || project.revision !== options.expectedProjectRevision) conflict('工作稿或工作流已更新，未覆盖另一页面的采用结果。');
    await resolveStoredSource(document.projectId, document.sourceKey);
    await validateMetadataSources(document.projectId, metadata, document.sourceKey);
    if (parentWorkingVersionId) {
      const parent = await projectDb.cutoutWorkingVersions.get(parentWorkingVersionId);
      if (!parent || parent.documentId !== documentId || parent.projectId !== document.projectId) invalid('父工作版本不属于当前原图工作稿。');
    }
    const workingVersion: CutoutWorkingVersion = { workingVersionId: `cutout-version:${crypto.randomUUID()}`, documentId, projectId: document.projectId,
      sourceImageId: document.sourceImageId, sourceKey: { ...document.sourceKey }, parentWorkingVersionId,
      rgbaBlobId: pixels.record.blobId, pixelHash: pixels.pixelHash, width: pixels.width, height: pixels.height,
      metadata, operationId: options.operationId, operationHash, createdAt: Date.now() };
    const sourceKey = workingVersionSource(workingVersion);
    const updated: CutoutDocument = { ...document, ...metadata, adoptedWorkingVersionId: workingVersion.workingVersionId,
      draftRgbaBlobId: pixels.record.blobId, draftPixelHash: pixels.pixelHash, revision: document.revision + 1, updatedAt: Date.now() };
    const projectAfter = { ...project, revision: project.revision + 1, updatedAt: Math.max(Date.now(), project.updatedAt + 1),
      workflow: bindSplitSource ? { ...project.workflow, forms: { ...project.workflow.forms, splitSourceRef: sourceKey, splitSourceImageId: document.sourceImageId } } : project.workflow };
    await projectDb.imageBlobs.add(pixels.record);
    await projectDb.cutoutWorkingVersions.add(workingVersion);
    await projectDb.cutoutDocuments.put(updated);
    await projectDb.projects.put(projectAfter);
    await pruneReplacedCheckpoint(document.draftRgbaBlobId, updated.draftRgbaBlobId);
    return { document: updated, workingVersion, sourceKey, project: projectAfter };
  });
}

/** Restore an immutable adopted version and its separately stored split scene without recomputation. */
export async function selectCutoutWorkingVersion(documentId: string, workingVersionId: string, options: Omit<CutoutAdoptOptions, 'operationId'>) {
  revision(options.expectedDocumentRevision); revision(options.expectedProjectRevision);
  if (options.bindSplitSource !== undefined && typeof options.bindSplitSource !== 'boolean') invalid('拆分源绑定选项必须为布尔值。');
  options = { ...options };
  return projectDb.transaction('rw', projectDb.tables, async () => {
    const document = await requireDocument(documentId), project = await requireWritableWorkflow(document.projectId);
    if (document.revision !== options.expectedDocumentRevision || project.revision !== options.expectedProjectRevision) conflict('工作稿或工作流已更新，未切换工作版本。');
    const version = await projectDb.cutoutWorkingVersions.get(workingVersionId);
    if(document.backgroundV2||version?.metadata.backgroundV2) invalid('新版背景文档必须通过完整 F14 版本入口提交。');
    if (!version || version.documentId !== documentId || version.projectId !== document.projectId) invalid('工作版本不属于当前工作稿。');
    const sourceKey = workingVersionSource(version); await resolveStoredSource(document.projectId, sourceKey);
    const updated: CutoutDocument = { ...document, ...version.metadata, adoptedWorkingVersionId: workingVersionId,
      draftRgbaBlobId: version.rgbaBlobId, draftPixelHash: version.pixelHash, revision: document.revision + 1, updatedAt: Date.now() };
    const projectAfter = { ...project, revision: project.revision + 1, updatedAt: Date.now(), workflow: options.bindSplitSource !== false ? { ...project.workflow,
      forms: { ...project.workflow.forms, splitSourceRef: sourceKey, splitSourceImageId: document.sourceImageId } } : project.workflow };
    await projectDb.cutoutDocuments.put(updated); await projectDb.projects.put(projectAfter);
    return { document: updated, workingVersion: version, sourceKey, project: projectAfter };
  });
}

/** Only our superseded, unreferenced mutable checkpoints are eligible. Versions are never cache. */
async function pruneReplacedCheckpoint(previous: string | null, next: string | null): Promise<void> {
  if (!previous || previous === next) return;
  const blob = await projectDb.imageBlobs.get(previous);
  if (!blob || blob.role !== 'cutout-checkpoint') return;
  let referenced = false;
  function inspect(value: unknown): void {
    if (value === previous) { referenced = true; return; }
    if (Array.isArray(value)) value.forEach(inspect);
    else if (value && typeof value === 'object') Object.values(value).forEach(inspect);
  }
  for (const table of projectDb.tables) if (table.name !== 'imageBlobs' && !referenced) await table.each(inspect);
  if (!referenced) await projectDb.imageBlobs.delete(previous);
}

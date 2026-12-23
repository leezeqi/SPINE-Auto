import { canonicalJson, sha256Bytes } from '../contracts/canonical.ts';
import type { PreparedImageInput } from '../image-processing/workSource.ts';
import type { StaticTemplate } from '../template-index/staticTemplateContracts.ts';
import { decodeBrowserRgbaPng } from '../image-processing/browserPngCodec.ts';
import { exportBaseName } from '../role-production-export/exportNames.ts';
import { projectDb, type ImageRecord, type ProjectRecord, type ReadyImageRecord } from './projectDb.ts';
import { createProject, ProjectRepositoryError, savePreparedImage, snapshotPreparedImage } from './projectRepository.ts';
import type { WorkflowCard, WorkflowCollection, WorkflowCollectionCounts, WorkflowGalleryOwner, WorkflowGenerationSnapshot, WorkflowImageCursor, WorkflowImagePage, WorkflowImageQuery, WorkflowImageSort, WorkflowRecord, WorkflowState, WorkflowViewRecord } from './workflowContracts.ts';
import { getWorkflowTaskStatus, type WorkflowTaskStatus } from './workflowTaskStatus.ts';

function invalid(message: string): never { throw new ProjectRepositoryError('invalid-input', message); }
function id(value: string): string { if (!value?.trim() || value.includes('\0')) invalid('无效的稳定 ID。'); return value; }
export function workflowName(value: string): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 120) invalid('名称须为 1–120 个字符。');
  return value.trim();
}
/** Only JSON, non-secret metadata belongs in a workflow; never stringify Blob references. */
export function safeWorkflowMetadata<T>(value: T): T {
  function inspect(item: unknown): void {
    if (item === null || typeof item === 'boolean' || typeof item === 'number' && Number.isFinite(item)) return;
    if (typeof item === 'string') {
      if (/\bsk-[A-Za-z0-9_-]{16,}\b|\bAIza[0-9A-Za-z_-]{20,}\b|-----BEGIN .*PRIVATE KEY-----|\bBearer\s+\S+/u.test(item)) invalid('检测到疑似凭据，未保存内容。');
      return;
    }
    if (Array.isArray(item)) { item.forEach(inspect); return; }
    if (!item || typeof item !== 'object' || Object.getPrototypeOf(item) !== Object.prototype) invalid('工作流状态只能包含普通 JSON 数据。');
    for (const [key, child] of Object.entries(item)) {
      if (/^(api[_-]?key|access[_-]?token|refresh[_-]?token|authorization|credential|credentials|secret|password|token)$/i.test(key)) invalid('工作流不能保存凭据字段。');
      if (child !== undefined) inspect(child);
    }
  }
  inspect(value);
  return JSON.parse(JSON.stringify(value)) as T;
}

export function normalizeWorkflow(project: ProjectRecord): WorkflowRecord {
  return { ...project, lifecycle: project.lifecycle ?? 'active', trashedAt: project.trashedAt ?? null,
    workflow: { step: 1, description: '', generationConfig: {}, orderedFrameIds: [...(project.selectedFrameIds ?? [])], coreImageId: null, focusedImageId: null, forms: {}, ...project.workflow } };
}
export async function getWorkflow(projectId: string): Promise<WorkflowRecord | null> {
  const record = await projectDb.projects.get(id(projectId)); return record ? normalizeWorkflow(record) : null;
}
async function requireWorkflow(projectId: string): Promise<WorkflowRecord> {
  const record = await getWorkflow(projectId); if (!record) throw new ProjectRepositoryError('not-found', '工作流不存在。'); return record;
}
export async function requireWritableWorkflow(projectId: string): Promise<WorkflowRecord> {
  const record = await requireWorkflow(projectId); if (record.lifecycle === 'trashed') invalid('所属工作流已回收，恢复后才能新增编辑。'); return record;
}
export async function createWorkflow(name: string, options: { mode?: 'new-character' | 'template'; template?: StaticTemplate; runtimeSetId?: string } = {}): Promise<WorkflowRecord> {
  if (options.mode === 'template' && (!options.template || !options.runtimeSetId)) invalid('模板工作流需要实际模板与运行集。');
  const project = await createProject(workflowName(name), options.template && options.runtimeSetId ? { template: options.template, runtimeSetId: options.runtimeSetId } : undefined);
  return normalizeWorkflow(project);
}
export async function updateWorkflow(projectId: string, patch: Partial<WorkflowState>, expectedRevision?: number): Promise<WorkflowRecord> {
  const copied = safeWorkflowMetadata(patch);
  if (copied.step !== undefined && ![1, 2, 3, 4, 5, 6].includes(copied.step)) invalid('工作流步骤无效。');
  if (copied.description !== undefined && typeof copied.description !== 'string') invalid('描述必须为文本。');
  if (copied.orderedFrameIds) copied.orderedFrameIds = [...new Set(copied.orderedFrameIds.map(id))];
  return projectDb.transaction('rw', projectDb.projects, projectDb.images, projectDb.imageBlobs, async () => {
    const current = await requireWritableWorkflow(projectId);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) throw new ProjectRepositoryError('revision-conflict', '工作流已更新，请重新载入后保存。');
    if (copied.coreImageId) await validateCore(projectId, copied.coreImageId);
    if (copied.orderedFrameIds) for (const frameId of copied.orderedFrameIds) {
      const frame = await projectDb.images.get(frameId);
      if (!frame || frame.projectId !== projectId || frame.kind !== 'source-frame' || frame.lifecycle !== 'active') invalid('有序帧必须是本工作流保存的有效实际帧。');
    }
    const updated: WorkflowRecord = { ...current, workflow: { ...current.workflow, ...copied }, selectedFrameIds: copied.orderedFrameIds ?? current.selectedFrameIds,
      revision: current.revision + 1, updatedAt: Math.max(Date.now(), current.updatedAt + 1) };
    await projectDb.projects.put(updated); return updated;
  });
}
async function validateCore(projectId: string, imageId: string): Promise<ReadyImageRecord> {
  const image = await projectDb.images.get(id(imageId));
  if (!image || image.projectId !== projectId || image.lifecycle !== 'active' || image.kind !== 'character' || image.workingStatus !== 'ready') invalid('核心必须是本工作流已保存的完整角色图。');
  const stored = await projectDb.imageBlobs.get(image.blobId);
  if (!stored?.blob?.size || stored.imageId !== image.imageId) invalid('核心角色实际文件缺失。');
  return image;
}
export async function setWorkflowCore(projectId: string, imageId: string | null, expectedRevision?: number): Promise<WorkflowRecord> {
  return updateWorkflow(projectId, { coreImageId: imageId }, expectedRevision);
}
/** Receipt progress only. Recycled owners cannot acquire new operations or requeue cancelled work. */
export async function patchWorkflowReceiptState(projectId: string, patch: { generationQueue: unknown[] }): Promise<WorkflowRecord> {
  const copied = safeWorkflowMetadata(patch.generationQueue) as Array<{ request: { operationId: string; projectId: string }; status: string; error?: string }>;
  if (!Array.isArray(copied)) invalid('任务状态必须是列表。');
  return projectDb.transaction('rw', projectDb.projects, async () => {
    const current = await requireWorkflow(projectId);
    const prior = (current.workflow.forms.generationQueue ?? []) as typeof copied;
    const byId = new Map(prior.map(item => [item.request.operationId, item]));
    const seen = new Set<string>();
    for (const item of copied) {
      if (!item?.request?.operationId || item.request.projectId !== projectId || seen.has(item.request.operationId) || !['queued', 'sending', 'generating', 'saved', 'save-failed', 'failed', 'unknown', 'cancelled'].includes(item.status)) invalid('任务状态归属无效。');
      seen.add(item.request.operationId);
      const previous = byId.get(item.request.operationId);
      if (previous && canonicalJson(previous.request) !== canonicalJson(item.request)) invalid('任务状态不可更改冻结请求。');
      if (!previous || current.lifecycle === 'trashed' && ['queued', 'sending'].includes(item.status) && item.status !== previous.status) invalid('此入口只能更新已有执行记录。');
      if (previous.status === 'cancelled' && item.status === 'queued') invalid('已取消的任务不能自动重新排队。');
    }
    if (prior.some(item => !seen.has(item.request.operationId))) invalid('任务状态更新不能丢弃已有执行记录。');
    const updated = { ...current, workflow: { ...current.workflow, forms: { ...current.workflow.forms, generationQueue: copied } }, revision: current.revision + 1, updatedAt: Math.max(Date.now(), current.updatedAt + 1) };
    await projectDb.projects.put(updated); return updated;
  });
}
export async function renameWorkflow(projectId: string, name: string, expectedRevision?: number): Promise<WorkflowRecord> {
  const normalized = workflowName(name);
  return projectDb.transaction('rw', projectDb.projects, async () => {
    const current = await requireWorkflow(projectId);
    if (expectedRevision !== undefined && current.revision !== expectedRevision) throw new ProjectRepositoryError('revision-conflict', '工作流已更新。');
    const updated = { ...current, name: normalized, revision: current.revision + 1, updatedAt: Math.max(Date.now(), current.updatedAt + 1) };
    await projectDb.projects.put(updated); return updated;
  });
}
/** Does not touch images, frozen requests, or pending receipts. Caller cancels unissued Host items. */
export async function setWorkflowLifecycle(projectId: string, lifecycle: 'active' | 'trashed'): Promise<WorkflowRecord> {
  if (!['active', 'trashed'].includes(lifecycle)) invalid('回收状态无效。');
  return projectDb.transaction('rw', projectDb.projects, async () => {
    const current = await requireWorkflow(projectId);
    const updated = { ...current, lifecycle, trashedAt: lifecycle === 'trashed' ? Date.now() : null, revision: current.revision + 1, updatedAt: Math.max(Date.now(), current.updatedAt + 1) };
    await projectDb.projects.put(updated); return updated;
  });
}
export function workflowImageCollection(image: ImageRecord, images?: Map<string, ImageRecord>): WorkflowCollection | null {
  if (image.resultCollection) return image.resultCollection;
  if (image.kind === 'component-output') return 'components';
  if (image.kind === 'export-components') return 'export';
  if (image.kind === 'whole-image-version') {
    const parent = image.parentImageId && images?.get(image.parentImageId);
    return parent && parent.imageId !== image.imageId && parent.kind !== 'whole-image-version' ? workflowImageCollection(parent, images) ?? 'character-skins' : 'character-skins';
  }
  return ['character', 'character-slice', 'weapon', 'three-view'].includes(image.kind) ? 'character-skins' : null;
}
function imageSortValue(image: ImageRecord, sort: WorkflowImageSort): number | string {
  return sort.startsWith('created-')
    ? image.createdAt
    : (image.displayName ?? image.fileName).trim().toLocaleLowerCase();
}
function comparePrimitive(left: number | string, right: number | string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}
function compareImageSortParts(leftValue: number | string, leftId: string, rightValue: number | string, rightId: string, sort: WorkflowImageSort): number {
  const direction = sort.endsWith('-desc') ? -1 : 1;
  return comparePrimitive(leftValue, rightValue) * direction || comparePrimitive(leftId, rightId) * direction;
}
function compareWorkflowImages(left: ImageRecord, right: ImageRecord, sort: WorkflowImageSort): number {
  return compareImageSortParts(imageSortValue(left, sort), left.imageId, imageSortValue(right, sort), right.imageId, sort);
}
function isAfterImageCursor(image: ImageRecord, cursor: WorkflowImageCursor, sort: WorkflowImageSort): boolean {
  if (cursor.sort && cursor.sort !== sort) invalid('分页游标与当前排序不一致。');
  const cursorValue = cursor.sortValue ?? cursor.createdAt;
  return cursorValue === undefined || compareImageSortParts(imageSortValue(image, sort), image.imageId, cursorValue, cursor.imageId, sort) > 0;
}
function emptyCollectionCounts(): WorkflowCollectionCounts {
  return { all: 0, 'character-skins': 0, export: 0, components: 0 };
}
export async function listWorkflowImagesPage(query: WorkflowImageQuery = {}): Promise<WorkflowImagePage> {
  const limit = query.limit ?? 48; if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) invalid('分页大小须为 1–500。');
  const sort = query.sort ?? 'created-desc';
  const records = query.projectId ? await projectDb.images.where('projectId').equals(query.projectId).toArray() : await projectDb.images.toArray();
  const byId = new Map(records.map(image => [image.imageId, image]));
  const search = query.search?.trim().toLocaleLowerCase();
  const selected = query.selectedImageIds ? new Set(query.selectedImageIds) : null;
  const scoped = records.filter(image => {
    const collection = workflowImageCollection(image, byId);
    return collection && (!query.kind || query.kind === 'all' || query.kind === image.kind)
      && (query.lifecycle === 'all' || image.lifecycle === (query.lifecycle ?? 'active'))
      && (!search || (image.displayName ?? image.fileName).toLocaleLowerCase().includes(search))
      && (query.fromDate === undefined || image.createdAt >= query.fromDate) && (query.toDate === undefined || image.createdAt <= query.toDate)
      && (!selected || selected.has(image.imageId));
  });
  const counts = emptyCollectionCounts();
  for (const image of scoped) {
    const collection = workflowImageCollection(image, byId);
    if (!collection) continue;
    counts.all += 1;
    counts[collection] += 1;
  }
  const filtered = scoped
    .filter(image => !query.collection || query.collection === 'all' || workflowImageCollection(image, byId) === query.collection)
    .sort((left, right) => compareWorkflowImages(left, right, sort));
  const cursorIndex = query.cursor ? filtered.findIndex(image => image.imageId === query.cursor!.imageId) : -1;
  const after = query.cursor
    ? cursorIndex >= 0
      ? filtered.slice(cursorIndex + 1)
      : filtered.filter(image => isAfterImageCursor(image, query.cursor!, sort))
    : filtered;
  const images = after.slice(0, limit), last = images.at(-1);
  const ownerIds = [...new Set(images.map(image => image.projectId))];
  const ownerRows = await projectDb.projects.bulkGet(ownerIds);
  const owners = new Map(ownerRows.filter((owner): owner is ProjectRecord => Boolean(owner)).map(owner => [owner.projectId, owner]));
  const readyImages = images.filter((image): image is ReadyImageRecord => image.workingStatus === 'ready');
  const blobRows = await projectDb.imageBlobs.bulkGet(readyImages.map(image => image.blobId));
  const readableIds = new Set(readyImages.filter((image, index) => {
    const stored = blobRows[index];
    return Boolean(stored?.blob?.size && stored.imageId === image.imageId);
  }).map(image => image.imageId));
  const items = images.map(image => {
    const owner = owners.get(image.projectId);
    return {
      image,
      owner: owner ? { projectId: owner.projectId, name: owner.name, lifecycle: owner.lifecycle ?? 'active' } : null,
      readable: readableIds.has(image.imageId),
    };
  });
  return {
    images,
    items,
    total: filtered.length,
    counts,
    nextCursor: after.length > limit && last
      ? { imageId: last.imageId, sort, sortValue: imageSortValue(last, sort), createdAt: last.createdAt }
      : null,
  };
}
export async function listWorkflowGalleryOwners(): Promise<WorkflowGalleryOwner[]> {
  const projects = await projectDb.projects.toArray();
  return projects.map(project => ({ projectId: project.projectId, name: project.name, lifecycle: project.lifecycle ?? 'active' }))
    .sort((left, right) => comparePrimitive(left.name.toLocaleLowerCase(), right.name.toLocaleLowerCase()) || comparePrimitive(left.projectId, right.projectId));
}
export async function listWorkflowCards(options: { lifecycle?: 'active' | 'trashed' | 'all'; search?: string; status?: WorkflowTaskStatus | 'all'; sort?: 'updated-desc' | 'created-desc' | 'name-asc'; offset?: number; limit?: number } = {}): Promise<WorkflowCard[]> {
  const offset = options.offset ?? 0, limit = options.limit ?? 24;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 500) invalid('分页参数无效。');
  const search = options.search?.trim().toLocaleLowerCase();
  const sort = options.sort ?? 'updated-desc';
  const projects = (await projectDb.projects.toArray())
    .filter(project => (options.lifecycle === 'all' || (project.lifecycle ?? 'active') === (options.lifecycle ?? 'active'))
      && (!search || project.name.toLocaleLowerCase().includes(search))
      && (!options.status || options.status === 'all' || getWorkflowTaskStatus(project) === options.status))
    .sort((left, right) => {
      if (sort === 'name-asc') return comparePrimitive(left.name.toLocaleLowerCase(), right.name.toLocaleLowerCase()) || comparePrimitive(left.projectId, right.projectId);
      const field = sort === 'created-desc' ? 'createdAt' : 'updatedAt';
      return right[field] - left[field] || comparePrimitive(right.projectId, left.projectId);
    })
    .slice(offset, offset + limit);
  return Promise.all(projects.map(async raw => {
    const rows = await projectDb.images.where('projectId').equals(raw.projectId).toArray();
    const byId = new Map(rows.map(image => [image.imageId, image]));
    const counts: Record<WorkflowCollection, number> = { 'character-skins': 0, export: 0, components: 0 };
    const results = rows.filter(image => { const collection = workflowImageCollection(image, byId); if (collection && image.lifecycle === 'active') { counts[collection]++; return true; } return false; }).sort((a, b) => b.createdAt - a.createdAt);
    const project = normalizeWorkflow(raw);
    const ready = results.filter(image => image.workingStatus === 'ready' && image.blobId && image.thumbnailBlobId);
    const cover = ready.find(image => image.imageId === project.workflow.coreImageId && image.kind === 'character')
      ?? ready.find(image => image.kind === 'character')
      ?? ready.find(image => workflowImageCollection(image, byId) !== 'components')
      ?? ready[0];
    // Keep real records and counts; a recent tiny cut must not displace the role identity.
    const thumbnails = cover ? [cover, ...results.filter(image => image.imageId !== cover.imageId)].slice(0, 4) : results.slice(0, 4);
    return { project, resultCount: results.length, counts, thumbnails };
  }));
}
export async function setWorkflowImageLifecycle(imageIds: string[], lifecycle: 'active' | 'trashed'): Promise<{ changed: number; removedSelections: number }> {
  if (!['active', 'trashed'].includes(lifecycle)) invalid('回收状态无效。');
  const ids = [...new Set(imageIds.map(id))];
  return projectDb.transaction('rw', [projectDb.images, projectDb.projects, projectDb.selections, projectDb.workflowViews], async () => {
    const images = await projectDb.images.bulkGet(ids); if (images.some(image => !image)) throw new ProjectRepositoryError('not-found', '所选素材不存在。');
    let changed = 0, removedSelections = 0;
    for (const image of images as ImageRecord[]) {
      if (image.lifecycle === lifecycle) continue;
      await projectDb.images.put({ ...image, lifecycle, trashedAt: lifecycle === 'trashed' ? Date.now() : null }); changed++;
      if (lifecycle === 'trashed') {
        const project = await requireWorkflow(image.projectId);
        if (project.workflow.coreImageId === image.imageId) await projectDb.projects.put({ ...project, workflow: { ...project.workflow, coreImageId: null }, revision: project.revision + 1, updatedAt: Math.max(Date.now(), project.updatedAt + 1) });
        removedSelections += await projectDb.selections.filter(selection => selection.imageId === image.imageId).delete();
      }
    }
    if (lifecycle === 'trashed') {
      const views = await projectDb.workflowViews.toArray(), removed = new Set(ids);
      for (const view of views) {
        const selectedImageIds = view.selectedImageIds.filter(imageId => !removed.has(imageId));
        removedSelections += view.selectedImageIds.length - selectedImageIds.length;
        if (selectedImageIds.length !== view.selectedImageIds.length) await projectDb.workflowViews.put({ ...view, selectedImageIds, revision: view.revision + 1, updatedAt: Date.now() });
      }
    }
    return { changed, removedSelections };
  });
}
export async function getWorkflowView(viewId = 'global'): Promise<WorkflowViewRecord> {
  return await projectDb.workflowViews.get(id(viewId)) ?? { viewId, selectedImageIds: [], query: {}, revision: 0, updatedAt: 0 };
}
export async function setWorkflowSelection(viewId: string, imageIds: string[], selected: boolean, lifecycle: 'active' | 'trashed' = 'active'): Promise<WorkflowViewRecord> {
  if (!['active', 'trashed'].includes(lifecycle)) invalid('所选素材状态无效。');
  const ids = [...new Set(imageIds.map(id))];
  return projectDb.transaction('rw', projectDb.workflowViews, projectDb.images, async () => {
    const current = await getWorkflowView(viewId), selection = new Set(current.selectedImageIds);
    if (selected) for (const imageId of ids) {
      const image = await projectDb.images.get(imageId);
      if (!image || image.lifecycle !== lifecycle) invalid('所选素材不可用。');
      selection.add(imageId);
    } else ids.forEach(imageId => selection.delete(imageId));
    const updated = { ...current, selectedImageIds: [...selection], revision: current.revision + 1, updatedAt: Date.now() };
    await projectDb.workflowViews.put(updated); return updated;
  });
}
export async function saveWorkflowViewQuery(viewId: string, query: Record<string, unknown>, expectedRevision?: number): Promise<WorkflowViewRecord> {
  const copied = safeWorkflowMetadata(query);
  return projectDb.transaction('rw', projectDb.workflowViews, async () => {
    const current = await getWorkflowView(viewId);
    if (expectedRevision !== undefined && expectedRevision !== current.revision) throw new ProjectRepositoryError('revision-conflict', '列表状态已更新。');
    const updated = { ...current, query: copied, revision: current.revision + 1, updatedAt: Date.now() }; await projectDb.workflowViews.put(updated); return updated;
  });
}
export async function renameWorkflowComponent(imageId: string, name: string): Promise<ImageRecord> {
  const displayName = workflowName(name);
  exportBaseName(displayName);
  return projectDb.transaction('rw', [projectDb.projects, projectDb.images, projectDb.components, projectDb.projectParts], async () => {
    const image = await projectDb.images.get(id(imageId));
    if (!image || image.kind !== 'component-output') invalid('所选素材不是已保存组件。');
    await requireWritableWorkflow(image.projectId);
    const component = await projectDb.components.where('imageId').equals(imageId).first();
    if (!component) throw new ProjectRepositoryError('not-found', '组件记录不存在。');
    const updated = { ...image, displayName };
    await projectDb.images.put(updated);
    await projectDb.components.put({ ...component, binding: { ...component.binding, partName: displayName } });
    const part = await projectDb.projectParts.get([image.projectId, component.projectPartId]);
    if (part) await projectDb.projectParts.put({ ...part, partName: displayName, updatedAt: Date.now() });
    return updated;
  });
}
export async function importWorkflowResult(projectId: string, prepared: PreparedImageInput, collection: 'character-skins' | 'export' = 'character-skins', options: { completeCharacter?: boolean; resultKind?: 'character' | 'character-slice' | 'weapon' | 'export-components' } = {}): Promise<ImageRecord> {
  if (!['character-skins', 'export'].includes(collection)) invalid('结果用途无效。');
  const kind = options.resultKind ?? (options.completeCharacter ? 'character' : collection === 'export' ? 'export-components' : 'character-slice');
  if (!['character', 'character-slice', 'weapon', 'export-components'].includes(kind) || (kind === 'export-components') !== (collection === 'export')) invalid('结果类型与集合用途不一致。');
  return projectDb.transaction('rw', projectDb.projects, projectDb.images, projectDb.imageBlobs, async () => {
    const project = await requireWritableWorkflow(projectId);
    const saved = await savePreparedImage(projectId, prepared, { importId: `image-${crypto.randomUUID()}`, expectedRevision: project.revision });
    const image: ImageRecord = { ...saved.image, resultCollection: collection, kind }; await projectDb.images.put(image); return image;
  });
}

/** The sole generated-result writer. Atomic ownership + bytes + dedup, then committed Blob readback. */
export async function saveGeneratedWorkflowImage(projectId: string, generationId: string, outputIndex: number, preparedInput: PreparedImageInput, snapshot: WorkflowGenerationSnapshot): Promise<ReadyImageRecord> {
  id(projectId); id(generationId); if (!Number.isSafeInteger(outputIndex) || outputIndex < 0) invalid('输出序号无效。');
  const input = snapshotPreparedImage(preparedInput), copied = safeWorkflowMetadata(snapshot);
  if (input.kind !== 'ready') invalid('生成结果需要实际可编辑的像素。');
  if (!['character', 'character-slice', 'weapon', 'export-components'].includes(copied.outputKind)) invalid('生成结果类型无效。');
  const actualHash = await sha256Bytes(new Uint8Array(await input.originalBlob.arrayBuffer()));
  if (actualHash !== input.fileHash) invalid('实际输出文件 hash 不匹配。');
  const workingBytes = new Uint8Array(await input.working.png.arrayBuffer());
  const decoded = decodeBrowserRgbaPng(workingBytes);
  if (decoded.width !== input.working.width || decoded.height !== input.working.height || await sha256Bytes(new Uint8Array(decoded.rgba)) !== input.working.pixelHash) invalid('生成 PNG 的实际像素或尺寸不匹配。');
  decodeBrowserRgbaPng(new Uint8Array(await input.working.thumbnail.arrayBuffer()));
  const workingFileHash = await sha256Bytes(workingBytes);
  const fingerprint = await sha256Bytes(new TextEncoder().encode(canonicalJson({ fileHash: input.fileHash, pixelHash: input.working.pixelHash, snapshot: copied })));
  const key: [string, string, number] = [projectId, generationId, outputIndex];
  const result = await projectDb.transaction('rw', [projectDb.projects, projectDb.images, projectDb.imageBlobs, projectDb.workflowReceipts], async () => {
    const owner = await requireWorkflow(projectId);
    const receipt = await projectDb.workflowReceipts.get(key);
    if (receipt) {
      if (receipt.fingerprint !== fingerprint) throw new ProjectRepositoryError('idempotency-conflict', '输出标识已绑定不同的文件或请求。');
      const existing = await projectDb.images.get(receipt.imageId);
      if (!existing || existing.workingStatus !== 'ready') throw new ProjectRepositoryError('storage-failure', '已接收记录缺少实际结果。');
      return existing;
    }
    for (const imageId of [copied.coreImageId, copied.parentImageId, copied.sourceFrameId].filter(Boolean) as string[]) {
      const source = await projectDb.images.get(imageId);
      if (!source || source.projectId !== projectId) invalid('冻结来源不存在于原工作流。');
    }
    const saved = await savePreparedImage(projectId, input, { importId: `image-${crypto.randomUUID()}`, expectedRevision: owner.revision });
    const parent = copied.parentImageId ? await projectDb.images.get(copied.parentImageId) : null;
    const image: ReadyImageRecord = { ...saved.image as ReadyImageRecord, kind: copied.outputKind,
      resultCollection: copied.outputKind === 'export-components' ? 'export' : 'character-skins', generationId,
      generationSnapshot: copied, parentImageId: copied.parentImageId ?? null, sourceImageId: copied.parentImageId ?? copied.coreImageId ?? null,
      rootImageId: parent?.rootImageId ?? saved.image.imageId, characterVersionId: copied.coreImageId ?? (copied.outputKind === 'character' ? saved.image.imageId : null),
      sourceFrameId: copied.sourceFrameId ?? null, templateId: copied.templateId ?? null, templateVersion: copied.templateVersion ?? null };
    await projectDb.images.put(image);
    await projectDb.workflowReceipts.add({ projectId, generationId, outputIndex, imageId: image.imageId, fingerprint, createdAt: Date.now() });
    return image;
  });
  const [original, working, thumbnail] = await projectDb.imageBlobs.bulkGet([result.originalBlobId, result.blobId, result.thumbnailBlobId]);
  if (!original?.blob?.size || !working?.blob?.size || !thumbnail?.blob?.size || await sha256Bytes(new Uint8Array(await original.blob.arrayBuffer())) !== actualHash || await sha256Bytes(new Uint8Array(await working.blob.arrayBuffer())) !== workingFileHash) throw new ProjectRepositoryError('storage-failure', '提交后无法读回实际结果；请仅重试接收。');
  return result;
}

export { projectDb };

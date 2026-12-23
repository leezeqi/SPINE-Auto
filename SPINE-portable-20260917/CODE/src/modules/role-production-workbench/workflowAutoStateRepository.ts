import type { PixelCandidate } from '../workflow-pixels/contracts.ts';
import type { SourceKey } from '../image-processing/workSource.ts';
import { projectDb, type ImageBlobRecord } from './projectDb.ts';
import { ProjectRepositoryError } from './projectRepository.ts';
import { requireWritableWorkflow, safeWorkflowMetadata } from './workflowRepository.ts';
import { sameSource } from '../component-editor/cutSession.ts';
import { resolveStoredSource } from './sourceResolver.ts';
import type { CutoutSplitState } from './cutoutWorkspaceRepository.ts';

export interface WorkflowAutoState {
  sourceKey: SourceKey;
  mode: 'connected' | 'grid' | 'rects';
  parameters: Record<string, unknown>;
  candidates: PixelCandidate[];
  selectedIds: string[];
  adopted: boolean;
  status: string;
  /** Stable candidate IDs already saved; these are not image IDs. */
  savedIds: string[];
}
export type LoadedWorkflowAutoState = WorkflowAutoState & { projectId: string; imageId: string; revision: number; updatedAt: number };
export type StoredWorkflowAutoState = Omit<LoadedWorkflowAutoState, 'candidates'> & {
  candidates: Array<Omit<PixelCandidate, 'mask'> & { mask: { width: number; height: number; blobId: string } }>;
};
function invalid(message: string): never { throw new ProjectRepositoryError('invalid-input', message); }
const equalSource = sameSource;

export async function saveWorkflowAutoState(projectId: string, state: WorkflowAutoState, expectedRevision?: number): Promise<LoadedWorkflowAutoState> {
  if (!state || !Array.isArray(state.candidates) || state.candidates.length > 4096 || state.candidates.reduce((sum, candidate) => sum + (candidate.mask?.data?.byteLength ?? 64_000_001), 0) > 64_000_000) invalid('自动拆分候选超过 4096 项或 64 MB 遮罩预算。');
  const copied = structuredClone(state);
  safeWorkflowMetadata({ ...copied, candidates: copied.candidates.map(({ mask, ...candidate }) => ({ ...candidate, mask: { width: mask.width, height: mask.height } })) });
  if (!copied.sourceKey || copied.sourceKey.width * copied.sourceKey.height > 16_000_000 || !['connected', 'grid', 'rects'].includes(copied.mode) || copied.candidates.length > 4096) invalid('自动拆分现场的源、方式或候选数量无效。');
  const candidateIds = new Set<string>(); let maskBytes = 0;
  for (const candidate of copied.candidates) {
    const { rect, mask } = candidate;
    if (!candidate.id || candidateIds.has(candidate.id) || !equalSource(candidate.sourceKey, copied.sourceKey) || !(mask.data instanceof Uint8Array)
      || ![rect.x, rect.y, rect.width, rect.height].every(Number.isSafeInteger) || rect.x < 0 || rect.y < 0 || rect.width < 1 || rect.height < 1
      || rect.x + rect.width > copied.sourceKey.width || rect.y + rect.height > copied.sourceKey.height
      || mask.width !== rect.width || mask.height !== rect.height || mask.data.length !== rect.width * rect.height) invalid('候选局部遮罩与实际源或矩形不匹配。');
    candidateIds.add(candidate.id); maskBytes += mask.data.byteLength;
  }
  if (maskBytes > 64_000_000 || !Array.isArray(copied.selectedIds) || copied.selectedIds.some(selected => !candidateIds.has(selected)) || new Set(copied.selectedIds).size !== copied.selectedIds.length
    || !Array.isArray(copied.savedIds) || copied.savedIds.some(id => typeof id !== 'string' || !id) || new Set(copied.savedIds).size !== copied.savedIds.length) invalid('候选遮罩超过 64 MB 或选择项无效。');
  const working = copied.sourceKey.kind === 'working-version' ? copied.sourceKey : null;
  if (working && (expectedRevision === undefined || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0)) invalid('工作版本拆分现场必须提供预期行版本。');
  const key = working ? [projectId, working.documentId, working.workingVersionId] : [projectId, copied.sourceKey.imageId];
  const table = projectDb.table<StoredWorkflowAutoState | CutoutSplitState>(working ? 'cutoutSplitStates' : 'workflowAutoStates');
  // Include all metadata stores: publishing a new reference and pruning replaced masks must serialize.
  const stored = await projectDb.transaction('rw', projectDb.tables, async () => {
    await requireWritableWorkflow(projectId);
    const { image } = await resolveStoredSource(projectId, copied.sourceKey);
    const prior = await table.get(key);
    if (expectedRevision !== undefined && expectedRevision !== (prior?.revision ?? 0)) throw new ProjectRepositoryError('revision-conflict', '自动拆分现场已更新，请保留当前修改并重新读取。');
    const now = Date.now();
    const blobs: ImageBlobRecord[] = [];
    const candidates = copied.candidates.map(candidate => {
      // Immutable bytes: a saved draft/component may still reference a prior mask with the same candidate ID.
      const blobId = `auto-mask:${projectId}:${image.imageId}:${crypto.randomUUID()}`;
      const blob = new Blob([new Uint8Array(candidate.mask.data)], { type: 'application/octet-stream' });
      blobs.push({ blobId, imageId: image.imageId, role: 'selection-geometry', blob, byteLength: blob.size, createdAt: now });
      return { ...candidate, mask: { width: candidate.mask.width, height: candidate.mask.height, blobId } };
    });
    const record: StoredWorkflowAutoState | CutoutSplitState = { ...copied, projectId, imageId: image.imageId, candidates, revision: (prior?.revision ?? 0) + 1, updatedAt: now,
      ...(working ? { documentId: working.documentId, workingVersionId: working.workingVersionId } : {}) };
    await projectDb.imageBlobs.bulkPut(blobs);
    await table.put(record);
    const replaced = new Set((prior?.candidates ?? []).map(candidate => candidate.mask.blobId)
      .filter(blobId => blobId.startsWith(`auto-mask:${projectId}:${image.imageId}:`)));
    if (replaced.size) {
      // Only the masks replaced by this transaction are eligible; never sweep unrelated or imported blobs.
      function retainReferences(value: unknown): void {
        if (typeof value === 'string') { replaced.delete(value); return; }
        if (Array.isArray(value)) { value.forEach(retainReferences); return; }
        if (value && typeof value === 'object') Object.values(value).forEach(retainReferences);
      }
      for (const table of projectDb.tables) if (table.name !== 'imageBlobs' && replaced.size) await table.each(retainReferences);
      const obsolete = await projectDb.imageBlobs.bulkGet([...replaced]);
      await projectDb.imageBlobs.bulkDelete(obsolete.filter(blob => blob?.imageId === image.imageId && blob.role === 'selection-geometry').map(blob => blob!.blobId));
    }
    return record;
  });
  return { ...stored, candidates: copied.candidates };
}
export async function getWorkflowAutoState(projectId: string, source?: string | SourceKey): Promise<LoadedWorkflowAutoState | null> {
  const captured = await projectDb.transaction('r', projectDb.tables, async () => {
    const working = typeof source === 'object' && source.kind === 'working-version' ? source : null;
    const imageId = typeof source === 'string' ? source : source?.imageId;
    const record = working ? await projectDb.cutoutSplitStates.get([projectId, working.documentId, working.workingVersionId])
      : imageId ? await projectDb.workflowAutoStates.get([projectId, imageId]) : await projectDb.workflowAutoStates.where('projectId').equals(projectId).sortBy('updatedAt').then(rows => rows.at(-1));
    if (!record) return null;
    await resolveStoredSource(projectId, record.sourceKey);
    if (typeof source === 'object' && !sameSource(record.sourceKey, source)) throw new ProjectRepositoryError('storage-failure', '拆分现场来源不匹配。');
    const blobs = await projectDb.imageBlobs.bulkGet(record.candidates.map(candidate => candidate.mask.blobId));
    return { record, blobs };
  });
  if (!captured) return null;
  const candidates: PixelCandidate[] = [];
  for (let index = 0; index < captured.record.candidates.length; index++) {
    const candidate = captured.record.candidates[index]!, blob = captured.blobs[index];
    if (!blob?.blob?.size || blob.imageId !== captured.record.imageId || blob.role !== 'selection-geometry' || blob.byteLength !== blob.blob.size || blob.byteLength !== candidate.rect.width * candidate.rect.height) throw new ProjectRepositoryError('storage-failure', '自动拆分现场的局部遮罩缺失。');
    candidates.push({ ...candidate, mask: { width: candidate.mask.width, height: candidate.mask.height, data: new Uint8Array(await blob.blob.arrayBuffer()) } });
  }
  return { ...captured.record, candidates };
}

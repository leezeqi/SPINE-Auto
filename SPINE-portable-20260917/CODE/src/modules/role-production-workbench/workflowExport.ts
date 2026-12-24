import { projectDb, type ImageRecord } from './projectDb.ts';
import { assignExportNames, exportBaseName } from '../role-production-export/exportNames.ts';
import { buildBrowserPackage, type BrowserPackageEntry, type BrowserPackageProgress } from '../role-production-export/browserPackage.ts';
import { decodeBrowserRgbaPng } from '../image-processing/browserPngCodec.ts';
import { sha256Bytes } from '../contracts/canonical.ts';

export interface WorkflowExportIssue { imageId: string; message: string }
export interface WorkflowExportItem {
  imageId: string; image?: ImageRecord; ownerName: string; fileName: string;
  entry?: BrowserPackageEntry; error?: string;
}
export interface PreparedWorkflowExport {
  imageIds: string[]; items: WorkflowExportItem[]; entries: BrowserPackageEntry[];
  issues: WorkflowExportIssue[]; complete: boolean;
}
type Progress = (progress: { completed: number; total: number }) => void;
function result(imageIds: string[], items: WorkflowExportItem[]): PreparedWorkflowExport {
  const issues = items.filter(item => item.error).map(item => ({ imageId: item.imageId, message: item.error! }));
  if (!imageIds.length) issues.push({ imageId: '', message: '请先选择素材。' });
  return { imageIds, items, entries: items.flatMap(item => item.entry ? [item.entry] : []), issues, complete: issues.length === 0 };
}
async function validate(item: WorkflowExportItem, blob: Blob | undefined): Promise<WorkflowExportItem> {
  try {
    const image = item.image;
    if (!image || image.lifecycle !== 'active' || image.workingStatus !== 'ready') throw new Error('素材不存在、已回收或尚无可编辑 PNG。');
    if (!blob?.size) throw new Error('实际 PNG 文件缺失。');
    const decoded = await decodeBrowserRgbaPng(new Uint8Array(await blob.arrayBuffer()));
    if (decoded.width !== image.width || decoded.height !== image.height || await sha256Bytes(new Uint8Array(decoded.rgba)) !== image.pixelHash) throw new Error('PNG 损坏或像素版本不一致。');
    return { ...item, error: undefined, entry: { relativePath: item.fileName, blob, expectedImage: { width: image.width, height: image.height, pixelHash: image.pixelHash } } };
  } catch (error) { return { ...item, entry: undefined, error: error instanceof Error ? error.message : '图片读取失败。' }; }
}
/** Freeze selection, metadata, allocated names and immutable bytes in one read snapshot. */
export async function prepareWorkflowSelection(imageIds: readonly string[], options: { onProgress?: Progress } = {}): Promise<PreparedWorkflowExport> {
  const fixed = [...new Set(imageIds)];
  const rows = await projectDb.transaction('r', [projectDb.projects, projectDb.images, projectDb.components, projectDb.imageBlobs], async () => {
    const records = [];
    for (const imageId of fixed) {
      const image = await projectDb.images.get(imageId);
      const owner = image ? await projectDb.projects.get(image.projectId) : undefined;
      const component = image?.kind === 'component-output' ? await projectDb.components.where('imageId').equals(imageId).first() : undefined;
      const raw = component?.binding.original?.originalBaseName ?? image?.displayName ?? component?.binding.partName ?? image?.fileName ?? '不可读素材';
      const name = component?.binding.original ? raw.split(/[\\/]/).at(-1)! : raw;
      const stored = image?.workingStatus === 'ready' ? await projectDb.imageBlobs.get(image.blobId) : undefined;
      records.push({ imageId, image, ownerName: owner?.name || '所属工作流不可读', baseName: exportBaseName(name.replace(/\.(?:png|jpe?g|webp|gif|bmp)$/i, '')), blob: stored?.imageId === imageId ? stored.blob : undefined });
    }
    return records.sort((a, b) => (a.image?.createdAt || 0) - (b.image?.createdAt || 0) || a.imageId.localeCompare(b.imageId));
  });
  // Failed entries reserve their names too, so retrying cannot rename successful entries.
  const names = assignExportNames(rows.map(row => ({ candidateId: row.imageId, baseName: row.baseName })));
  const items: WorkflowExportItem[] = [];
  options.onProgress?.({ completed: 0, total: rows.length });
  for (const row of rows) {
    items.push(await validate({ imageId: row.imageId, image: row.image, ownerName: row.ownerName, fileName: names.get(row.imageId)! }, row.blob));
    options.onProgress?.({ completed: items.length, total: rows.length });
  }
  return result(fixed, items);
}
/** Only failed bytes are re-read. Names, metadata, versions and successful bytes stay frozen. */
export async function retryWorkflowExportFailures(prepared: PreparedWorkflowExport, options: { onProgress?: Progress } = {}): Promise<PreparedWorkflowExport> {
  const failures = prepared.items.filter(item => item.error), replacements = new Map<string, WorkflowExportItem>();
  options.onProgress?.({ completed: 0, total: failures.length });
  for (const item of failures) {
    const image = item.image;
    const stored = image?.workingStatus === 'ready' ? await projectDb.imageBlobs.get(image.blobId) : undefined;
    replacements.set(item.imageId, await validate(item, stored?.imageId === item.imageId ? stored.blob : undefined));
    options.onProgress?.({ completed: replacements.size, total: failures.length });
  }
  return result([...prepared.imageIds], prepared.items.map(item => replacements.get(item.imageId) || item));
}
export async function packageWorkflowSelection(prepared: PreparedWorkflowExport, options: { allowPartial?: boolean; signal?: AbortSignal; onProgress?: (progress: BrowserPackageProgress) => void } = {}): Promise<{ blob: Blob | null; fileName: string | null; complete: boolean; issues: WorkflowExportIssue[]; count: number }> {
  if (!prepared.entries.length || prepared.issues.length && !options.allowPartial) return { blob: null, fileName: null, complete: false, issues: prepared.issues, count: 0 };
  if (options.signal?.aborted) throw new DOMException('导出已取消。', 'AbortError');
  if (prepared.entries.length === 1 && prepared.complete) { options.onProgress?.({ completed: 1, total: 1, processedBytes: prepared.entries[0].blob.size }); return { blob: prepared.entries[0].blob, fileName: prepared.entries[0].relativePath, complete: true, issues: [], count: 1 }; }
  const entries = [...prepared.entries];
  if (!prepared.complete) entries.push({ relativePath: '未导出项.txt', blob: new Blob([prepared.issues.map(issue => `${prepared.items.find(item => item.imageId === issue.imageId)?.fileName || issue.imageId}: ${issue.message}`).join('\n')], { type: 'text/plain' }) });
  const packaged = await buildBrowserPackage(entries, options);
  return { blob: packaged.blob, fileName: prepared.complete ? '所选素材.zip' : '所选素材_部分导出.zip', complete: prepared.complete, issues: prepared.issues, count: prepared.entries.length };
}
export async function exportWorkflowSelection(imageIds: readonly string[], options: { allowPartial?: boolean } = {}) {
  return packageWorkflowSelection(await prepareWorkflowSelection(imageIds), options);
}

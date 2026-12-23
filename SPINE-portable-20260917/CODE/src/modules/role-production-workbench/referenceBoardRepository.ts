import { sameSource, validateOriginalPartBinding, type OriginalPartBinding } from '../component-editor/cutSession.ts';
import { canonicalJson, hashCanonical, stableTaggedId, sha256Bytes } from '../contracts/canonical.ts';
import { compileReferenceBoard, deriveBoardZone } from '../image-generation/referenceBoard.ts';
import { renderReferenceBoardPage } from '../image-generation/referenceBoardRenderer.ts';
import { prepareImageInput, createImageThumbnail } from '../image-processing/browserImageInput.ts';
import { decodeBrowserRgbaPng } from '../image-processing/browserPngCodec.ts';
import { resolveOriginalPart } from '../template-index/staticTemplateRepository.ts';
import { projectDb, type ReadyImageRecord } from './projectDb.ts';
import { ProjectRepositoryError, savePreparedImage, readImageBlob } from './projectRepository.ts';
import type { BoardCompilation, BoardDraft, BoardItem, BoardSide, BoardSource, BoardZone } from '../image-generation/referenceBoardContracts.ts';
import type { SourceKey } from '../image-processing/workSource.ts';
import type { StaticTemplate } from '../template-index/staticTemplateContracts.ts';
import type { ImageRecord, ProjectPartRecord, ProjectRecord, SlicePlanRecord } from './projectDb.ts';

/** EXPORT roots are independent of slice rules. A quantity never renames its root identity. */
export type ExportManifestEntry = {
  entryId: string;
  projectPartId: string;
  partName: string;
  quantity: number;
  original: OriginalPartBinding | null;
  zone: BoardZone;
  side: BoardSide;
  reference: { source: SourceKey } | null;
};
export type ExportManifestDraft = { manifestId: string; entries: ExportManifestEntry[] };
export type ExportManifestRecord = ExportManifestDraft & { projectId: string; version: number; contentHash: string; createdAt: number };
export type ReferenceBoardRecord = BoardDraft & {
  projectId: string;
  version: number;
  compilation: BoardCompilation;
  pageImages: Array<{ pageId: string; imageId: string; source: SourceKey; fileHash: string }>;
  contentHash: string;
  createdAt: number;
};
export type ReferenceBoardEditorState = {
  project: ProjectRecord;
  slicePlan: SlicePlanRecord | null;
  slicePlans: SlicePlanRecord[];
  currentExport: ExportManifestRecord | null;
  exports: ExportManifestRecord[];
  layouts: ReferenceBoardRecord[];
  currentLayouts: { slice: ReferenceBoardRecord | null; export: ReferenceBoardRecord | null };
  /** Historical roots remain available after removal from the current manifest. */
  exportEntryRegistry: ExportManifestEntry[];
  projectParts: ProjectPartRecord[];
  referenceImages: ImageRecord[];
};
export type SaveReferenceBoardOptions = { expectedProjectRevision: number; expectedVersion: number; signal?: AbortSignal };
export type TemplateExportEntryOptions = { zone?: BoardZone; side?: BoardSide; signal?: AbortSignal };
export type ImportBoardReferenceOptions = { expectedProjectRevision: number; importId?: string; signal?: AbortSignal };
export type { BoardDraft, BoardItem, BoardSource, StaticTemplate };

function fail(code: 'invalid-input' | 'not-found' | 'revision-conflict' | 'idempotency-conflict', message: string): never { throw new ProjectRepositoryError(code, message); }
function text(value: string): string { if (typeof value !== 'string' || !value.trim() || /[\u0000-\u001f]/.test(value)) fail('invalid-input', '清单名称与身份不能为空。'); return value; }
function optionsValid(o: SaveReferenceBoardOptions): void {
  if (!Number.isSafeInteger(o.expectedProjectRevision) || o.expectedProjectRevision < 1 || !Number.isSafeInteger(o.expectedVersion) || o.expectedVersion < 0) fail('invalid-input', '项目与版本编号无效。');
}
function storageError(error: unknown): Error {
  if (error instanceof ProjectRepositoryError || error instanceof DOMException && error.name === 'AbortError') return error;
  const quota = error instanceof Error && (error.name === 'QuotaExceededError' || /quota/i.test(error.message));
  return new ProjectRepositoryError(quota ? 'storage-quota' : 'storage-failure', quota ? '浏览器空间不足，本次没有保存；历史版本保持不变。' : '参考板保存失败，历史版本保持不变。', { cause: error });
}
function revision(project: ProjectRecord, expected: number): void { if (project.revision !== expected) fail('revision-conflict', '项目已在其他操作中更新，请读取最新资料后重试。'); }
function zoneValid(zone: BoardZone, side: BoardSide): void { if (!['head', 'torso', 'arm', 'leg', 'outer'].includes(zone) || !['center', 'left', 'right'].includes(side)) fail('invalid-input', '部件分区或侧别无效。'); }
function sourceValid(source: SourceKey): void { if (!source || !/^sha256-[a-f0-9]{64}$/.test(source.pixelHash) || !Number.isSafeInteger(source.width) || source.width < 1 || !Number.isSafeInteger(source.height) || source.height < 1) fail('invalid-input', '参考图像身份无效。'); text(source.imageId); }
function entriesValid(entries: ExportManifestEntry[]): void {
  if (!Array.isArray(entries)) fail('invalid-input', '导出清单无效。');
  const roots = new Set<string>(), parts = new Set<string>(); let total = 0;
  for (const entry of entries) {
    text(entry.entryId); text(entry.projectPartId); text(entry.partName); zoneValid(entry.zone, entry.side);
    if (roots.has(entry.entryId) || parts.has(entry.projectPartId)) fail('invalid-input', '同一根项不可重复加入清单。');
    roots.add(entry.entryId); parts.add(entry.projectPartId);
    if (!Number.isSafeInteger(entry.quantity) || entry.quantity < 1 || entry.quantity > 100) fail('invalid-input', '每项数量必须是 1 至 100。');
    total += entry.quantity;
    if (entry.original !== null) { try { validateOriginalPartBinding(entry.original); } catch { fail('invalid-input', '原件来源不完整。'); } }
    if (entry.reference !== null) sourceValid(entry.reference.source);
  }
  if (total > 2000) fail('invalid-input', '展开后的部件总数不能超过 2000。');
  const expandedEntries = new Set<string>(), expandedParts = new Set<string>();
  for (const entry of entries) for (let ordinal = 1; ordinal <= entry.quantity; ordinal++) {
    const entryId = copyId(entry.entryId, ordinal), partId = copyId(entry.projectPartId, ordinal);
    if (expandedEntries.has(entryId) || expandedParts.has(partId)) fail('invalid-input', '同一项目部件不能同时作为根项和数量复制件重复加入。');
    expandedEntries.add(entryId); expandedParts.add(partId);
  }
}
const copyId = (root: string, ordinal: number) => ordinal === 1 ? root : JSON.stringify(['export-copy', root, ordinal]);
export function exportManifestItems(manifest: ExportManifestDraft): BoardItem[] {
  const entries = structuredClone(manifest.entries); entriesValid(entries);
  return entries.flatMap(entry => Array.from({ length: entry.quantity }, (_, index) => ({
    entryId: copyId(entry.entryId, index + 1), projectPartId: copyId(entry.projectPartId, index + 1), partName: entry.partName,
    original: structuredClone(entry.original), zone: entry.zone, side: entry.side, structurePath: null, reference: structuredClone(entry.reference),
  })));
}
export function slicePlanBoardItems(plan: SlicePlanRecord): BoardItem[] {
  return plan.outputParts.map(part => ({ entryId: part.logicalKey, projectPartId: part.projectPartId, partName: part.partName,
    original: null, side: part.side, structurePath: part.structurePath, reference: null,
    zone: deriveBoardZone(part),
  }));
}
export function createProjectExportEntry(partName: string, options: { zone?: BoardZone; side?: BoardSide } = {}): ExportManifestEntry {
  const root = crypto.randomUUID(); const zone = options.zone ?? 'outer', side = options.side ?? 'center'; zoneValid(zone, side);
  return { entryId: `export-entry-${root}`, projectPartId: `export-part-${root}`, partName: text(partName), quantity: 1, original: null, zone, side, reference: null };
}
export function projectPartExportEntry(part: ProjectPartRecord): ExportManifestEntry {
  return { entryId: `project-part:${text(part.projectPartId)}`, projectPartId: part.projectPartId, partName: text(part.partName), quantity: 1, original: structuredClone(part.original), zone: 'outer', side: 'center', reference: null };
}
export async function templateExportEntry(projectId: string, input: StaticTemplate, runtimeSetId: string, originalPartId: string, options: TemplateExportEntryOptions = {}): Promise<ExportManifestEntry> {
  const template = structuredClone(input), { signal, zone = 'outer', side = 'center' } = options; signal?.throwIfAborted();
  const runtime = template.runtimeSets.find(r => r.runtimeSetId === runtimeSetId);
  const parts = runtime?.parts.filter(p => p.originalPartId === originalPartId);
  if (template.status !== 'ready' || runtime?.status !== 'ready' || parts?.length !== 1) fail('invalid-input', '模板原件不存在或当前不可用。');
  const part = parts[0]!;
  const unique = <T,>(values: T[]): T | null => values.length && values.every(v => v === values[0]) ? values[0]! : null;
  const original: OriginalPartBinding = { templateId: template.templateId, templateVersion: template.version, runtimeSetId,
    originalPartId, originalRelativePath: part.originalRelativePath, originalBaseName: (part.originalRelativePath ?? part.regionName).replace(/\\/g, '/').split('/').at(-1)!, state: null,
    region: part.region, attachmentUses: part.attachmentUses, blendMode: unique(part.attachmentUses.map(u => u.blendMode)), drawOrder: unique(part.attachmentUses.map(u => u.drawOrder)) };
  validateOriginalPartBinding(original);
  const root = await stableTaggedId('export-original-root', text(projectId), template.templateId, template.version, runtimeSetId, originalPartId); signal?.throwIfAborted();
  zoneValid(zone, side);
  return { entryId: `export-entry-${root}`, projectPartId: `export-part-${root}`, partName: part.regionName, quantity: 1, original, zone, side, reference: null };
}
export async function importBoardReference(projectId: string, blob: Blob, fileName: string, options: ImportBoardReferenceOptions): Promise<{ project: ProjectRecord; image: ImageRecord }> {
  const { expectedProjectRevision, importId = `board-reference-${crypto.randomUUID()}`, signal } = options;
  signal?.throwIfAborted(); const prepared = await prepareImageInput(blob, fileName); signal?.throwIfAborted();
  try {
    return await projectDb.transaction('rw', projectDb.projects, projectDb.images, projectDb.imageBlobs, async transaction => {
      const abort = () => transaction.abort(); signal?.addEventListener('abort', abort, { once: true });
      try { signal?.throwIfAborted(); const result = await savePreparedImage(projectId, prepared, { expectedRevision: expectedProjectRevision, importId }); signal?.throwIfAborted(); return result; }
      finally { signal?.removeEventListener('abort', abort); }
    });
  } catch (error) { signal?.throwIfAborted(); throw storageError(error); }
}
export async function prepareTemplateReference(projectId: string, input: StaticTemplate, runtimeSetId: string, originalPartId: string, options: ImportBoardReferenceOptions): Promise<{ project: ProjectRecord; image: ImageRecord }> {
  const template = structuredClone(input), frozenOptions = { ...options };
  const entry = await templateExportEntry(projectId, template, runtimeSetId, originalPartId, { signal: frozenOptions.signal });
  const result = await resolveOriginalPart(template, runtimeSetId, originalPartId, frozenOptions.signal);
  return importBoardReference(projectId, result.blob, entry.original!.originalRelativePath ?? `${entry.original!.originalBaseName}.png`, frozenOptions);
}

/** One snapshot includes source histories; reading never selects a version or rewrites old names. */
export async function loadReferenceBoardEditor(projectId: string, signal?: AbortSignal): Promise<ReferenceBoardEditorState> {
  text(projectId); signal?.throwIfAborted();
  return projectDb.transaction('r', [projectDb.projects, projectDb.exportManifests, projectDb.referenceBoards, projectDb.slicePlans, projectDb.projectParts, projectDb.images], async () => {
    const project = await projectDb.projects.get(projectId); if (!project) fail('not-found', '项目不存在。');
    const exports = await projectDb.exportManifests.where('projectId').equals(projectId).toArray();
    const layouts = await projectDb.referenceBoards.where('projectId').equals(projectId).toArray();
    const slicePlans = await projectDb.slicePlans.where('projectId').equals(projectId).toArray();
    const projectParts = await projectDb.projectParts.where('projectId').equals(projectId).toArray();
    const referenceImages = await projectDb.images.where('[projectId+lifecycle+createdAt+imageId]').between([projectId, 'active', -Infinity, ''], [projectId, 'active', Infinity, '\uffff']).toArray();
    exports.sort((a,b) => b.createdAt - a.createdAt || b.version - a.version); layouts.sort((a,b) => b.createdAt - a.createdAt || b.version - a.version); slicePlans.sort((a,b) => b.createdAt - a.createdAt || b.version - a.version);
    const s = project.selectedSlicePlan, e = project.selectedExportManifest;
    const currentExport = e ? exports.find(m => m.manifestId === e.manifestId && m.version === e.version) ?? null : null;
    const slicePlan = s ? slicePlans.find(p => p.planId === s.planId && p.version === s.version) ?? null : null;
    const current = (kind: 'slice' | 'export') => { const pointer = project.selectedReferenceBoards?.[kind]; return pointer ? layouts.find(l => l.layoutId === pointer.layoutId && l.version === pointer.version) ?? null : null; };
    if (e && !currentExport || s && !slicePlan) fail('not-found', '已选择的源版本缺失。');
    const registry = new Map<string, ExportManifestEntry>(); for (const manifest of exports) for (const entry of manifest.entries) if (!registry.has(entry.entryId)) registry.set(entry.entryId, entry);
    signal?.throwIfAborted(); return { project, exports, layouts, slicePlans, slicePlan, currentExport, currentLayouts: { slice: current('slice'), export: current('export') }, exportEntryRegistry: [...registry.values()], projectParts, referenceImages };
  });
}

async function checkedReference(projectId: string, source: SourceKey): Promise<ReadyImageRecord> {
  sourceValid(source); const image = await projectDb.images.get(source.imageId);
  if (!image || image.projectId !== projectId || image.lifecycle !== 'active' || image.workingStatus !== 'ready' || !sameSource(image.source, source)) fail('invalid-input', '参考图片已变化、不可用或不属于当前项目。');
  return image;
}
function checkOriginalProject(project: ProjectRecord, original: OriginalPartBinding | null): void {
  if (original && (project.templateId !== original.templateId || project.templateVersion !== original.templateVersion || original.runtimeSetId !== undefined && project.runtimeSetId !== original.runtimeSetId)) fail('invalid-input', '原件必须属于当前项目绑定的模板与运行集。');
}
/** Append an immutable EXPORT version, retaining old roots and copies in projectParts. */
export async function saveExportManifest(projectId: string, input: ExportManifestDraft, options: SaveReferenceBoardOptions): Promise<{ project: ProjectRecord; manifest: ExportManifestRecord }> {
  const draft = structuredClone(input), { expectedProjectRevision, expectedVersion, signal } = options;
  optionsValid(options); text(projectId); text(draft.manifestId); entriesValid(draft.entries); signal?.throwIfAborted();
  const contentHash = await hashCanonical(draft); signal?.throwIfAborted();
  try {
    return await projectDb.transaction('rw', projectDb.projects, projectDb.exportManifests, projectDb.projectParts, projectDb.images, async transaction => {
      const abort = () => transaction.abort(); signal?.addEventListener('abort', abort, { once: true });
      try {
        signal?.throwIfAborted(); const project = await projectDb.projects.get(projectId); if (!project) fail('not-found', '项目不存在。');
        const versions = await projectDb.exportManifests.where('[projectId+manifestId]').equals([projectId, draft.manifestId]).toArray();
        const maxVersion = Math.max(0, ...versions.map(v => v.version));
        const replay = versions.find(v => v.version === expectedVersion + 1 && v.contentHash === contentHash);
        if (replay && maxVersion === replay.version && project.selectedExportManifest?.manifestId === replay.manifestId && project.selectedExportManifest.version === replay.version) return { project, manifest: replay };
        revision(project, expectedProjectRevision); if (maxVersion !== expectedVersion) fail('revision-conflict', 'EXPORT 清单已有新版本，请先读取。');
        const history = await projectDb.exportManifests.where('projectId').equals(projectId).toArray();
        for (const entry of draft.entries) {
          checkOriginalProject(project, entry.original);
          for (const previous of history.flatMap(m => m.entries)) {
            if ((previous.entryId === entry.entryId || previous.projectPartId === entry.projectPartId) && (previous.entryId !== entry.entryId || previous.projectPartId !== entry.projectPartId)) fail('idempotency-conflict', '清单根项对应的项目部件身份不能替换。');
          }
          if (entry.reference) await checkedReference(projectId, entry.reference.source);
        }
        const now = Math.max(Date.now(), project.updatedAt + 1), manifest: ExportManifestRecord = { ...draft, projectId, version: expectedVersion + 1, contentHash, createdAt: now };
        const oldParts = await projectDb.projectParts.where('projectId').equals(projectId).toArray(); let sequence = Math.max(0, ...oldParts.map(p => p.sequence));
        for (const item of exportManifestItems(manifest)) {
          const old = oldParts.find(p => p.projectPartId === item.projectPartId);
          // Existing parts (including slice/handcut names) stay independent of EXPORT display names.
          if (old) await projectDb.projectParts.put({ ...old, original: item.original, updatedAt: now });
          else await projectDb.projectParts.add({ projectId, projectPartId: item.projectPartId, sequence: ++sequence, partName: item.partName, state: item.original?.state ?? null, original: item.original, createdAt: now, updatedAt: now });
        }
        await projectDb.exportManifests.add(manifest);
        const saved = { ...project, selectedExportManifest: { manifestId: manifest.manifestId, version: manifest.version }, revision: project.revision + 1, updatedAt: now };
        await projectDb.projects.put(saved); signal?.throwIfAborted(); return { project: saved, manifest };
      } finally { signal?.removeEventListener('abort', abort); }
    });
  } catch (error) { signal?.throwIfAborted(); throw storageError(error); }
}

async function sourceItems(projectId: string, source: BoardSource): Promise<BoardItem[]> {
  if (!source || !Number.isSafeInteger(source.version) || source.version < 1) fail('invalid-input', '请选择已保存的来源版本。');
  if (source.kind === 'export') {
    const manifest = await projectDb.exportManifests.get([projectId, text(source.manifestId), source.version]);
    if (!manifest) fail('not-found', '所选 EXPORT 版本不存在或不属于当前项目。'); return exportManifestItems(manifest);
  }
  if (source.kind === 'slice') {
    const plan = await projectDb.slicePlans.get([projectId, text(source.planId), source.version]);
    if (!plan) fail('not-found', '所选拆分方案版本不存在或不属于当前项目。'); return slicePlanBoardItems(plan);
  }
  fail('invalid-input', '参考板来源无效。');
}
function matchItems(actual: BoardItem[], expected: BoardItem[]): void {
  if (!Array.isArray(actual) || actual.length !== expected.length) fail('invalid-input', '布局必须完整保留该版本的部件清单。');
  const used = new Set<string>();
  for (const item of actual) {
    text(item.partName); zoneValid(item.zone, item.side);
    const prior = expected.find(p => p.entryId === item.entryId);
    if (!prior || used.has(item.entryId) || canonicalJson({ ...item, partName: prior.partName, zone: prior.zone }) !== canonicalJson(prior)) fail('invalid-input', '布局不能替换部件身份、原件来源或参考图片。');
    used.add(item.entryId);
  }
}

/** Render/hash outside the write transaction; recheck all sources and commit every selected PNG together. */
export async function saveReferenceBoard(projectId: string, input: BoardDraft, options: SaveReferenceBoardOptions): Promise<{ project: ProjectRecord; layout: ReferenceBoardRecord }> {
  const draft = structuredClone(input), { expectedProjectRevision, expectedVersion, signal } = options;
  optionsValid(options); text(projectId); text(draft.layoutId); signal?.throwIfAborted();
  try {
    const compilation = compileReferenceBoard(draft);
    if (compilation.issues.length) fail('invalid-input', compilation.issues.map(i => i.message).join('；'));
    if (draft.mode !== 'list-only' && compilation.selectedPageIds.length === 0) fail('invalid-input', '请至少选择一页本次需要保存的参考 PNG。');
    const neededSources = compilation.regions.filter(r => compilation.selectedPageIds.includes(r.pageId) && r.reference).map(r => r.reference!.source);
    const snapshot = await projectDb.transaction('r', projectDb.projects, projectDb.exportManifests, projectDb.slicePlans, projectDb.images, projectDb.imageBlobs, async () => {
      const project = await projectDb.projects.get(projectId); if (!project) fail('not-found', '项目不存在。');
      matchItems(draft.items, await sourceItems(projectId, draft.source));
      const references: Array<{ source: SourceKey; png: Blob; blobId: string; byteLength: number }> = [];
      for (const source of neededSources) if (!references.some(r => sameSource(r.source, source))) {
        const image = await checkedReference(projectId, source), blob = await projectDb.imageBlobs.get(image.blobId);
        if (!blob || blob.imageId !== image.imageId || blob.role !== 'working' || !(blob.blob instanceof Blob) || blob.blob.size !== blob.byteLength) fail('invalid-input', '参考图像像素资料缺失。');
        references.push({ source: { ...image.source }, png: blob.blob, blobId: blob.blobId, byteLength: blob.byteLength });
      }
      return { project, references };
    });
    signal?.throwIfAborted();
    // Idempotent retries compare metadata too; the generated bytes are immutable per saved version.
    const contentHash = await hashCanonical({ draft, compilation });
    const pages: Array<{ pageId: string; png: Blob; thumbnail: Blob; width: number; height: number; pixelHash: string; fileHash: string }> = [];
    if (draft.mode !== 'list-only') for (const pageId of compilation.selectedPageIds) {
      signal?.throwIfAborted(); const rendered = await renderReferenceBoardPage(compilation, pageId, snapshot.references, signal);
      const bytes = new Uint8Array(await rendered.png.arrayBuffer()), decoded = await decodeBrowserRgbaPng(bytes);
      if (decoded.width !== draft.width || decoded.height !== draft.height || rendered.byteLength !== bytes.byteLength || rendered.fileHash !== await sha256Bytes(bytes) || rendered.pixelHash !== await sha256Bytes(new Uint8Array(decoded.rgba))) fail('invalid-input', '排板 PNG 的真实像素与来源哈希不一致。');
      pages.push({ ...rendered, thumbnail: await createImageThumbnail(rendered.png, rendered) });
    }
    signal?.throwIfAborted();
    return await projectDb.transaction('rw', [projectDb.projects, projectDb.exportManifests, projectDb.slicePlans, projectDb.referenceBoards, projectDb.images, projectDb.imageBlobs], async transaction => {
      const abort = () => transaction.abort(); signal?.addEventListener('abort', abort, { once: true });
      try {
        signal?.throwIfAborted(); const project = await projectDb.projects.get(projectId); if (!project) fail('not-found', '项目不存在。');
        const versions = await projectDb.referenceBoards.where('[projectId+layoutId]').equals([projectId, draft.layoutId]).toArray();
        const maximum = Math.max(0, ...versions.map(v => v.version)), selected = project.selectedReferenceBoards?.[draft.source.kind];
        const replay = versions.find(v => v.version === expectedVersion + 1 && v.contentHash === contentHash);
        if (replay && maximum === replay.version && selected?.layoutId === replay.layoutId && selected.version === replay.version) return { project, layout: replay };
        revision(project, expectedProjectRevision); if (maximum !== expectedVersion) fail('revision-conflict', '参考板已有新版本，请读取后重试。');
        if (versions.some(v => v.source.kind !== draft.source.kind)) fail('idempotency-conflict', '同一布局身份不能切换清单类型。');
        matchItems(draft.items, await sourceItems(projectId, draft.source));
        for (const frozen of snapshot.references) {
          const image = await checkedReference(projectId, frozen.source), blob = await projectDb.imageBlobs.get(frozen.blobId);
          if (image.blobId !== frozen.blobId || !blob || blob.imageId !== image.imageId || blob.role !== 'working' || blob.byteLength !== frozen.byteLength || blob.blob.size !== frozen.byteLength) fail('revision-conflict', '准备期间参考图像来源已变化。');
        }
        const now = Math.max(Date.now(), project.updatedAt + 1), version = expectedVersion + 1;
        const pageImages: ReferenceBoardRecord['pageImages'] = [];
        for (const page of pages) {
          signal?.throwIfAborted(); const imageId = `layout-image-${crypto.randomUUID()}`, originalBlobId = `blob-original-${crypto.randomUUID()}`, blobId = `blob-working-${crypto.randomUUID()}`, thumbnailBlobId = `blob-thumbnail-${crypto.randomUUID()}`;
          const source: SourceKey = { imageId, pixelHash: page.pixelHash, width: page.width, height: page.height };
          const image: ReadyImageRecord = {
            imageId, projectId, fileName: `${draft.source.kind === 'slice' ? '切片' : 'EXPORT'}参考板-v${version}-第${compilation.pages.find(p => p.pageId === page.pageId)!.pageIndex + 1}页.png`, mime: 'image/png', kind: 'layout-reference', lifecycle: 'active', trashedAt: null,
            originalBlobId, fileHash: page.fileHash, originalWidth: page.width, originalHeight: page.height,
            workingStatus: 'ready', blobId, source, pixelHash: page.pixelHash, width: page.width, height: page.height, thumbnailBlobId,
            conversion: 'strict-png', normalization: { orientation: 'unchanged', colorSpace: 'unchanged' },
            parentImageId: null, sourceImageId: null, rootImageId: imageId, generationId: null, sourceFrameId: null, characterVersionId: null,
            templateId: project.templateId, templateVersion: project.templateVersion, cutOperationId: null, cutOperationHash: null, cutDraftId: null, cutMaskBlobId: null, cutGeometryMaskBlobId: null, cutBaselineMaskBlobId: null,
            planId: draft.source.kind === 'slice' ? draft.source.planId : null, layoutId: draft.layoutId, sourceExportPageId: page.pageId,
            layoutReference: { layoutId: draft.layoutId, version, pageId: page.pageId, boardSource: draft.source, items: draft.items, regions: compilation.regions.filter(r => r.pageId === page.pageId) }, createdAt: now,
          };
          await projectDb.imageBlobs.add({ blobId: originalBlobId, imageId, role: 'original', blob: page.png, byteLength: page.png.size, createdAt: now });
          await projectDb.imageBlobs.add({ blobId, imageId, role: 'working', blob: page.png, byteLength: page.png.size, createdAt: now });
          await projectDb.imageBlobs.add({ blobId: thumbnailBlobId, imageId, role: 'thumbnail', blob: page.thumbnail, byteLength: page.thumbnail.size, createdAt: now });
          await projectDb.images.add(image); pageImages.push({ pageId: page.pageId, imageId, source, fileHash: page.fileHash });
        }
        const layout: ReferenceBoardRecord = { ...draft, projectId, version, compilation, pageImages, contentHash, createdAt: now };
        await projectDb.referenceBoards.add(layout);
        const saved: ProjectRecord = { ...project, selectedReferenceBoards: { ...project.selectedReferenceBoards, [draft.source.kind]: { layoutId: layout.layoutId, version } }, revision: project.revision + 1, updatedAt: now };
        await projectDb.projects.put(saved); signal?.throwIfAborted(); return { project: saved, layout };
      } finally { signal?.removeEventListener('abort', abort); }
    });
  } catch (error) { signal?.throwIfAborted(); throw storageError(error); }
}

export async function loadBoardPage(input: ReferenceBoardRecord, pageId: string, signal?: AbortSignal): Promise<Blob> {
  const identity = { projectId: input.projectId, layoutId: input.layoutId, version: input.version }; signal?.throwIfAborted();
  const stored = await projectDb.transaction('r', projectDb.referenceBoards, projectDb.images, projectDb.imageBlobs, async () => {
    const layout = await projectDb.referenceBoards.get([identity.projectId, identity.layoutId, identity.version]);
    const page = layout?.pageImages.find(p => p.pageId === pageId); if (!page) fail('not-found', '该历史版本没有保存此页 PNG。');
    const image = await projectDb.images.get(page.imageId);
    if (!image || image.projectId !== identity.projectId || image.workingStatus !== 'ready' || !sameSource(image.source, page.source) || image.fileHash !== page.fileHash) fail('not-found', '已保存的排板图片资料缺失。');
    return { blob: await readImageBlob(image.blobId), page };
  });
  signal?.throwIfAborted();
  const bytes = new Uint8Array(await stored.blob.arrayBuffer());
  try {
    const pixels = decodeBrowserRgbaPng(bytes);
    if (await sha256Bytes(bytes) !== stored.page.fileHash || await sha256Bytes(new Uint8Array(pixels.rgba)) !== stored.page.source.pixelHash || pixels.width !== stored.page.source.width || pixels.height !== stored.page.source.height) fail('invalid-input', '已保存的参考 PNG 校验失败。');
  } catch (error) { signal?.throwIfAborted(); throw new ProjectRepositoryError('storage-failure', '已保存的参考 PNG 已损坏，请恢复该历史版本。', { cause: error }); }
  signal?.throwIfAborted(); return stored.blob;
}

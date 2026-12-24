import { validateCutSnapshot } from '../component-crop/browserMappedCrop.ts';
import {
  cloneCutSnapshot,
  sameSource,
  snapshotForPurpose,
  validateOriginalPartBinding,
  type CutPurpose,
  type CutSnapshot,
  type KeepMask,
  type PartBinding,
  type PartOutput,
  type SourceKey,
} from '../component-editor/cutSession.ts';
import { hashCanonical, sha256Bytes } from '../contracts/canonical.ts';
import { createImageThumbnail } from '../image-processing/browserImageInput.ts';
import { decodeBrowserRgbaPng } from '../image-processing/browserPngCodec.ts';
import {
  projectDb,
  type ComponentRecord,
  type CutDraftRecord,
  type ImageBlobRecord,
  type ProjectPartRecord,
  type ProjectRecord,
  type ReadyImageRecord,
} from './projectDb.ts';
import { ProjectRepositoryError, type ProjectRepositoryErrorCode } from './projectRepository.ts';
import { loadSourcePixels, resolveStoredSource } from './sourceResolver.ts';

export type { ComponentRecord, CutDraftRecord, ProjectPartRecord } from './projectDb.ts';

export interface SaveCutOptions {
  expectedRevision: number;
  operationId: string;
}

export interface SaveCutDraftInput {
  draftId: string;
  snapshot: CutSnapshot;
  baseline: KeepMask;
}

export interface SaveCutResultInput extends SaveCutDraftInput {
  kind: CutPurpose;
  output: PartOutput;
}

type FrozenDraftInput = {
  draftId: string;
  snapshot: CutSnapshot;
  baseline: KeepMask;
};

type FrozenResultInput = FrozenDraftInput & {
  kind: CutPurpose;
  output: PartOutput;
};

const encoder = new TextEncoder();

function fail(code: ProjectRepositoryErrorCode, message: string): never {
  throw new ProjectRepositoryError(code, message);
}

function requiredId(value: string, label: string): string {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0')) {
    fail('invalid-input', `${label} must be a non-empty identifier.`);
  }
  return value;
}

function validRevision(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) fail('invalid-input', 'expectedRevision must be a positive integer.');
  return value;
}

function requireProject(record: ProjectRecord | undefined, projectId: string): ProjectRecord {
  if (!record) fail('not-found', `Project ${projectId} was not found.`);
  return record;
}

function requireExpectedRevision(project: ProjectRecord, expectedRevision: number): void {
  if (project.lifecycle === 'trashed') fail('invalid-input', '所属工作流已回收，恢复后才能保存草稿、编辑版本或组件。');
  if (project.revision !== expectedRevision) {
    fail(
      'revision-conflict',
      `Project revision conflict: expected ${expectedRevision}, current revision is ${project.revision}. Reload the project and retry.`,
    );
  }
}

function nextUpdatedAt(previous: number): number {
  return Math.max(Date.now(), previous + 1);
}

function storageError(error: unknown, action: string): ProjectRepositoryError {
  if (error instanceof ProjectRepositoryError) return error;
  const name = error instanceof Error ? error.name : '';
  const message = error instanceof Error ? error.message : String(error);
  if (name === 'QuotaExceededError' || /quota/i.test(message)) {
    return new ProjectRepositoryError(
      'storage-quota',
      `${action} failed because browser storage is full. Existing project data is unchanged; free storage and retry.`,
      { cause: error },
    );
  }
  return new ProjectRepositoryError(
    'storage-failure',
    `${action} failed in browser storage. Existing project data is unchanged; retry the storage operation.`,
    { cause: error },
  );
}

function snapshotDraftInput(input: SaveCutDraftInput): FrozenDraftInput {
  if (!input || typeof input !== 'object') fail('invalid-input', 'Cut draft input is invalid.');
  const draftId = requiredId(input.draftId, 'Draft ID');
  const snapshot = cloneCutSnapshot(input.snapshot);
  const baseline: KeepMask = {
    source: { ...input.baseline.source },
    kind: input.baseline.kind,
    data: new Uint8Array(input.baseline.data),
  };
  return { draftId, snapshot, baseline };
}

function snapshotResultInput(input: SaveCutResultInput): FrozenResultInput {
  const draft = snapshotDraftInput(input);
  if (input.kind !== 'whole-image' && input.kind !== 'component') fail('invalid-input', 'Cut result purpose is invalid.');
  return { ...draft, kind: input.kind, output: structuredClone(input.output) };
}

function validateBinding(binding: PartBinding | null, projectId: string, label: string): void {
  if (binding === null) return;
  if (!binding || typeof binding !== 'object') fail('invalid-input', `${label} is invalid.`);
  if (binding.projectId !== projectId) fail('invalid-input', `${label} must belong to the saved project.`);
  requiredId(binding.projectPartId, `${label} project part ID`);
  if (typeof binding.partName !== 'string' || !binding.partName.trim()) fail('invalid-input', `${label} part name cannot be empty.`);
  if (binding.original !== null) {
    requiredId(binding.original.templateId, `${label} original template ID`);
    requiredId(binding.original.templateVersion, `${label} original template version`);
    requiredId(binding.original.originalPartId, `${label} original part ID`);
    try { validateOriginalPartBinding(binding.original); } catch { fail('invalid-input', '原件身份或真实图集来源无效。'); }
    requiredId(binding.original.originalBaseName, `${label} original base name`);
    if (binding.original.blendMode != null && !['normal', 'additive', 'multiply', 'screen'].includes(binding.original.blendMode)) fail('invalid-input', 'Original slot blend mode is invalid.');
    if (binding.original.drawOrder != null && (!Number.isSafeInteger(binding.original.drawOrder) || binding.original.drawOrder < 0)) fail('invalid-input', 'Original slot draw order is invalid.');
  }
}

function equalBinding(left: PartBinding | null, right: PartBinding | null): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function validateBaseline(snapshot: CutSnapshot, baseline: KeepMask): void {
  if (!baseline || baseline.kind !== 'retention' || !sameSource(snapshot.source, baseline.source)) {
    fail('invalid-input', 'Cut baseline must be a retention mask for the same work source.');
  }
  const expected = snapshot.source.width * snapshot.source.height;
  if (!(baseline.data instanceof Uint8Array) || baseline.data.length !== expected) {
    fail('invalid-input', 'Cut baseline byte length does not match the work source.');
  }
}

function validateSnapshot(snapshot: CutSnapshot, projectId: string): void {
  try {
    validateCutSnapshot(snapshot);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    fail('invalid-input', `Cut snapshot is invalid: ${message}`);
  }
  validateBinding(snapshot.binding, projectId, 'Cut snapshot binding');
}

function validateResult(snapshot: CutSnapshot, output: PartOutput, projectId: string): void {
  if (!output || typeof output !== 'object' || !(output.png instanceof Blob) || output.png.size < 1) {
    fail('invalid-input', 'Cut output requires a non-empty PNG Blob.');
  }
  if (!sameSource(snapshot.source, output.source)) fail('invalid-input', 'Cut output source does not match the saved snapshot.');
  if (output.editRevision !== snapshot.editRevision) fail('invalid-input', 'Cut output revision does not match the saved snapshot.');
  if (output.cropMode !== snapshot.cropMode || JSON.stringify(output.cropRect) !== JSON.stringify(snapshot.cropRect)) {
    fail('invalid-input', 'Cut output crop metadata does not match the saved snapshot.');
  }
  const cropRect = snapshot.cropRect;
  if (!cropRect) fail('invalid-input', 'A cut output requires a non-empty crop rectangle.');
  if (output.width !== cropRect.width || output.height !== cropRect.height) {
    fail('invalid-input', 'Cut output dimensions do not match its crop rectangle.');
  }
  if (JSON.stringify(output.mappedPart) !== JSON.stringify(snapshot.mappedPart)
    || output.contentReview !== snapshot.contentReview
    || JSON.stringify(output.padding) !== JSON.stringify(snapshot.padding)) {
    fail('invalid-input', 'Cut output review, mapping, or padding metadata does not match the saved snapshot.');
  }
  const expectedMatrix = { a: 1, b: 0, c: 0, d: 1, tx: -cropRect.x, ty: -cropRect.y };
  if (JSON.stringify(output.sourceToOutputMatrix) !== JSON.stringify(expectedMatrix)) {
    fail('invalid-input', 'Cut output sourceToOutputMatrix does not match the saved crop transform.');
  }
  if (output.anchors.length !== 0) {
    fail('invalid-input', 'TASK02 cut outputs cannot contain anchors.');
  }
  if (!equalBinding(snapshot.binding, output.binding) && snapshot.binding !== null && output.binding !== null) {
    fail('invalid-input', 'Cut output binding conflicts with the saved snapshot binding.');
  }
  validateBinding(output.binding, projectId, 'Cut output binding');
}

function rawBlob(data: Uint8Array, type: string): Blob {
  const buffer = new ArrayBuffer(data.byteLength);
  new Uint8Array(buffer).set(data);
  return new Blob([buffer], { type });
}

async function blobBytes(blob: Blob): Promise<Uint8Array> {
  return new Uint8Array(await blob.arrayBuffer());
}

async function operationToken(projectId: string, operationId: string): Promise<string> {
  return (await sha256Bytes(encoder.encode(`${projectId}\0${operationId}`))).slice(7, 39);
}

async function draftToken(projectId: string, draftId: string): Promise<string> {
  return (await sha256Bytes(encoder.encode(`${projectId}\0${draftId}`))).slice(7, 39);
}

async function validateStoredSource(projectId: string, source: SourceKey): Promise<ReadyImageRecord> {
  if (source.kind === 'working-version') {
    const resolved = await resolveStoredSource(projectId, source);
    await loadSourcePixels(projectId, source);
    return structuredClone(resolved.image);
  }
  const image = await projectDb.images.get(source.imageId);
  if (!image) fail('not-found', `Source image ${source.imageId} was not found.`);
  if (image.projectId !== projectId) fail('invalid-input', 'Cut source image must belong to the saved project.');
  if (image.workingStatus !== 'ready') fail('invalid-input', 'Cut source image has no editable work pixels.');
  if (!sameSource(image.source, source)) fail('invalid-input', 'Cut source key does not match the stored work source.');
  const blobRecord = await projectDb.imageBlobs.get(image.blobId);
  if (!blobRecord || !(blobRecord.blob instanceof Blob) || blobRecord.blob.size !== blobRecord.byteLength) {
    fail('storage-failure', `Source image Blob ${image.blobId} is damaged or incomplete.`);
  }
  try {
    const decoded = decodeBrowserRgbaPng(await blobBytes(blobRecord.blob));
    if (decoded.width !== source.width || decoded.height !== source.height) {
      fail('storage-failure', 'Stored source PNG dimensions do not match its SourceKey.');
    }
    const pixelHash = await sha256Bytes(new Uint8Array(decoded.rgba.buffer, decoded.rgba.byteOffset, decoded.rgba.byteLength));
    if (pixelHash !== source.pixelHash) fail('storage-failure', 'Stored source PNG pixels do not match its SourceKey hash.');
  } catch (error) {
    if (error instanceof ProjectRepositoryError) throw error;
    fail('storage-failure', 'Stored source work Blob is not a strict RGBA PNG.');
  }
  return structuredClone(image);
}

async function validateOutputPng(output: PartOutput): Promise<{ fileHash: string; pngBytes: Uint8Array }> {
  try {
    const pngBytes = await blobBytes(output.png);
    const decoded = decodeBrowserRgbaPng(pngBytes);
    if (decoded.width !== output.width || decoded.height !== output.height) {
      fail('invalid-input', 'Cut output PNG dimensions do not match its metadata.');
    }
    const pixelHash = await sha256Bytes(new Uint8Array(decoded.rgba.buffer, decoded.rgba.byteOffset, decoded.rgba.byteLength));
    if (pixelHash !== output.pixelHash) fail('invalid-input', 'Cut output PNG pixels do not match output.pixelHash.');
    return { pngBytes, fileHash: await sha256Bytes(pngBytes) };
  } catch (error) {
    if (error instanceof ProjectRepositoryError) throw error;
    fail('invalid-input', 'Cut output must be a strict RGBA PNG.');
  }
}

async function payloadHash(
  input: FrozenDraftInput,
  output: PartOutput | null,
  kind: CutPurpose | 'draft',
): Promise<string> {
  const [maskHash, geometryHash, baselineHash, pngHash] = await Promise.all([
    sha256Bytes(input.snapshot.mask.data),
    input.snapshot.geometry ? sha256Bytes(input.snapshot.geometry.data) : Promise.resolve(null),
    sha256Bytes(input.baseline.data),
    output ? sha256Bytes(await blobBytes(output.png)) : Promise.resolve(null),
  ]);
  const snapshotWithoutBinding = { ...input.snapshot, binding: null, mask: { ...input.snapshot.mask, data: maskHash }, geometry: input.snapshot.geometry ? { ...input.snapshot.geometry, data: geometryHash } : null };
  const outputWithoutBlobOrBinding = output ? { ...output, binding: null, png: pngHash } : null;
  return hashCanonical(JSON.parse(JSON.stringify({
    kind,
    draftId: input.draftId,
    snapshot: snapshotWithoutBinding,
    baseline: { source: input.baseline.source, kind: input.baseline.kind, data: baselineHash },
    output: outputWithoutBlobOrBinding,
  })));
}

function updatedProject(project: ProjectRecord): ProjectRecord {
  return { ...project, revision: project.revision + 1, updatedAt: nextUpdatedAt(project.updatedAt) };
}

function buildDraftRecord(
  projectId: string,
  input: FrozenDraftInput,
  binding: PartBinding | null,
  operationId: string,
  operationHash: string,
  maskBlobId: string,
  geometryMaskBlobId: string | null,
  baselineMaskBlobId: string,
  updatedAt: number,
  lastOutput: { kind: CutPurpose; editRevision: number } | null,
  previous: CutDraftRecord | null,
): CutDraftRecord {
  const snapshot = input.snapshot;
  return {
    draftId: input.draftId,
    projectId,
    sourceImageId: snapshot.source.imageId,
    sourceWorkingVersionId: snapshot.source.kind === 'working-version' ? snapshot.source.workingVersionId : null,
    source: { ...snapshot.source },
    binding: binding ? structuredClone(binding) : null,
    projectPartId: binding?.projectPartId ?? null,
    cropMode: snapshot.cropMode,
    cropRect: snapshot.cropRect ? { ...snapshot.cropRect } : null,
    editRevision: snapshot.editRevision,
    maskBlobId,
    geometryMaskBlobId,
    baselineMaskBlobId,
    mappedPart: snapshot.mappedPart ? structuredClone(snapshot.mappedPart) : null,
    contentReview: snapshot.contentReview,
    anchors: structuredClone(snapshot.anchors),
    restoreRotation: snapshot.restoreRotation,
    padding: { ...snapshot.padding },
    operationId,
    operationHash,
    lastOutputKind: lastOutput?.kind ?? null,
    lastOutputEditRevision: lastOutput?.editRevision ?? null,
    lastWholeImageEditRevision: lastOutput?.kind === 'whole-image'
      ? lastOutput.editRevision
      : previous?.lastWholeImageEditRevision ?? null,
    lastComponentEditRevision: lastOutput?.kind === 'component'
      ? lastOutput.editRevision
      : previous?.lastComponentEditRevision ?? null,
    updatedAt,
  };
}

function snapshotFromRecord(record: CutDraftRecord, mask: Uint8Array, geometry: Uint8Array | null): CutSnapshot {
  return {
    source: { ...record.source },
    editRevision: record.editRevision,
    binding: record.binding ? structuredClone(record.binding) : null,
    mask: { source: { ...record.source }, kind: 'retention', data: mask },
    cropMode: record.cropMode,
    geometry: geometry ? { source: { ...record.source }, kind: 'selection-geometry', data: geometry } : null,
    cropRect: record.cropRect ? { ...record.cropRect } : null,
    mappedPart: record.mappedPart ? structuredClone(record.mappedPart) : null,
    contentReview: record.contentReview,
    anchors: structuredClone(record.anchors),
    restoreRotation: record.restoreRotation,
    padding: { ...record.padding },
  };
}

async function maskBytes(record: ImageBlobRecord | undefined, expectedLength: number, sourceImageId: string, role: ImageBlobRecord['role'], label: string): Promise<Uint8Array> {
  if (!record || record.imageId !== sourceImageId || record.role !== role) {
    fail('storage-failure', `${label} Blob belongs to a different work source or mask type.`);
  }
  if (!record || !(record.blob instanceof Blob) || record.byteLength !== expectedLength || record.blob.size !== expectedLength) {
    fail('storage-failure', `${label} Blob is missing, damaged, or has the wrong byte length.`);
  }
  return blobBytes(record.blob);
}

function bindingForInput(snapshot: CutSnapshot, output: PartOutput): PartBinding | null {
  return snapshot.binding ?? output.binding;
}

function validateIdempotentBinding(component: ComponentRecord, requested: PartBinding | null): void {
  if (component.bindingAllocated) {
    if (requested !== null && !equalBinding(requested, component.binding)) {
      fail('idempotency-conflict', `Operation ID ${component.operationId} is already associated with another binding.`);
    }
  } else if (!equalBinding(requested, component.binding)) {
    fail('idempotency-conflict', `Operation ID ${component.operationId} is already associated with another binding.`);
  }
}

async function nextPart(
  projectId: string,
  binding: PartBinding | null,
  defaultProjectPartId: string,
  now: number,
): Promise<{ binding: PartBinding; part: ProjectPartRecord; allocated: boolean }> {
  if (binding) {
    const existing = await projectDb.projectParts.get([projectId, binding.projectPartId]);
    if (existing) {
      return {
        binding: structuredClone(binding),
        part: { ...existing, partName: binding.partName.trim(), state: binding.state, original: structuredClone(binding.original), updatedAt: now },
        allocated: false,
      };
    }
  }
  const parts = await projectDb.projectParts.where('projectId').equals(projectId).toArray();
  const sequence = parts.reduce((maximum, part) => Math.max(maximum, part.sequence), 0) + 1;
  const projectPartId = binding?.projectPartId ?? defaultProjectPartId;
  const resolved: PartBinding = binding
    ? { ...structuredClone(binding), partName: binding.partName.trim() }
    : { projectId, projectPartId, partName: `部件${sequence}`, state: null, original: null };
  return {
    binding: resolved,
    part: {
      projectId,
      projectPartId,
      sequence,
      partName: resolved.partName,
      state: resolved.state,
      original: structuredClone(resolved.original),
      createdAt: now,
      updatedAt: now,
    },
    allocated: binding === null,
  };
}

export async function saveCutDraft(
  projectId: string,
  input: SaveCutDraftInput,
  options: SaveCutOptions,
): Promise<{ project: ProjectRecord; draft: CutDraftRecord; snapshot: CutSnapshot }> {
  const storedProjectId = requiredId(projectId, 'Project ID');
  const operationId = requiredId(options.operationId, 'Operation ID');
  const expectedRevision = validRevision(options.expectedRevision);
  const frozen = snapshotDraftInput(input);
  validateSnapshot(frozen.snapshot, storedProjectId);
  validateBaseline(frozen.snapshot, frozen.baseline);

  const [sourceImage, operationHash, token] = await Promise.all([
    validateStoredSource(storedProjectId, frozen.snapshot.source),
    payloadHash(frozen, null, 'draft'),
    draftToken(storedProjectId, frozen.draftId),
  ]);
  const maskBlobId = `blob-cut-mask-${token}`;
  const geometryMaskBlobId = frozen.snapshot.geometry ? `blob-cut-geometry-${token}` : null;
  const baselineMaskBlobId = `blob-cut-baseline-${token}`;
  const now = Date.now();

  try {
    return await projectDb.transaction('rw', projectDb.tables, async () => {
      const existing = await projectDb.cutDrafts.get(frozen.draftId);
      if (existing?.operationId === operationId) {
        if (existing.operationHash !== operationHash || !equalBinding(existing.binding, frozen.snapshot.binding)) {
          fail('idempotency-conflict', `Operation ID ${operationId} is already associated with another cut draft payload.`);
        }
        return { project: requireProject(await projectDb.projects.get(storedProjectId), storedProjectId), draft: existing, snapshot: frozen.snapshot };
      }
      const project = requireProject(await projectDb.projects.get(storedProjectId), storedProjectId);
      requireExpectedRevision(project, expectedRevision);
      const currentSource = await projectDb.images.get(sourceImage.imageId);
      await resolveStoredSource(storedProjectId, frozen.snapshot.source);
      if (!currentSource || currentSource.projectId !== storedProjectId || currentSource.workingStatus !== 'ready' || !sameSource(currentSource.source, sourceImage.source)) {
        fail('revision-conflict', 'The stored work source changed while the cut draft was being validated.');
      }
      if (existing && (existing.projectId !== storedProjectId || !sameSource(existing.source, frozen.snapshot.source))) {
        fail('invalid-input', 'A cut draft cannot be moved to another project or work source.');
      }

      const blobs: ImageBlobRecord[] = [
        { blobId: maskBlobId, imageId: sourceImage.imageId, role: 'retention-mask', blob: rawBlob(frozen.snapshot.mask.data, 'application/octet-stream'), byteLength: frozen.snapshot.mask.data.length, createdAt: now },
        { blobId: baselineMaskBlobId, imageId: sourceImage.imageId, role: 'cut-baseline', blob: rawBlob(frozen.baseline.data, 'application/octet-stream'), byteLength: frozen.baseline.data.length, createdAt: now },
      ];
      if (frozen.snapshot.geometry && geometryMaskBlobId) {
        blobs.push({ blobId: geometryMaskBlobId, imageId: sourceImage.imageId, role: 'selection-geometry', blob: rawBlob(frozen.snapshot.geometry.data, 'application/octet-stream'), byteLength: frozen.snapshot.geometry.data.length, createdAt: now });
      } else if (existing?.geometryMaskBlobId === `blob-cut-geometry-${token}`) {
        await projectDb.imageBlobs.delete(existing.geometryMaskBlobId);
      }
      await projectDb.imageBlobs.bulkPut(blobs);
      const draft = buildDraftRecord(
        storedProjectId,
        frozen,
        frozen.snapshot.binding,
        operationId,
        operationHash,
        maskBlobId,
        geometryMaskBlobId,
        baselineMaskBlobId,
        now,
        existing?.lastOutputKind && existing.lastOutputEditRevision !== null
          ? { kind: existing.lastOutputKind, editRevision: existing.lastOutputEditRevision }
          : null,
        existing ?? null,
      );
      await projectDb.cutDrafts.put(draft);
      const projectAfter = updatedProject(project);
      await projectDb.projects.put(projectAfter);
      return { project: projectAfter, draft, snapshot: frozen.snapshot };
    });
  } catch (error) {
    throw storageError(error, 'Saving the cut draft');
  }
}

export async function saveCutResult(
  projectId: string,
  input: SaveCutResultInput,
  options: SaveCutOptions,
): Promise<{ project: ProjectRecord; image: ReadyImageRecord; draft: CutDraftRecord; snapshot: CutSnapshot; component: ComponentRecord | null }> {
  const storedProjectId = requiredId(projectId, 'Project ID');
  const operationId = requiredId(options.operationId, 'Operation ID');
  const expectedRevision = validRevision(options.expectedRevision);
  const frozen = snapshotResultInput(input);
  validateSnapshot(frozen.snapshot, storedProjectId);
  validateBaseline(frozen.snapshot, frozen.baseline);
  const outputSnapshot = snapshotForPurpose(frozen.snapshot, frozen.kind);
  validateSnapshot(outputSnapshot, storedProjectId);
  validateResult(outputSnapshot, frozen.output, storedProjectId);

  const [sourceImage, verifiedOutput, operationHash, opToken, cutToken] = await Promise.all([
    validateStoredSource(storedProjectId, frozen.snapshot.source),
    validateOutputPng(frozen.output),
    payloadHash(frozen, frozen.output, frozen.kind),
    operationToken(storedProjectId, operationId),
    draftToken(storedProjectId, frozen.draftId),
  ]);
  const thumbnailBlob = await createImageThumbnail(frozen.output.png, { width: frozen.output.width, height: frozen.output.height });
  const imageId = `cut-image-${opToken}`;
  const componentId = frozen.kind === 'component' ? `component-${opToken}` : null;
  const workBlobId = `blob-cut-output-${opToken}`;
  const thumbnailBlobId = `blob-cut-thumbnail-${opToken}`;
  const maskBlobId = `blob-cut-mask-${opToken}`;
  const geometryMaskBlobId = frozen.snapshot.geometry ? `blob-cut-geometry-${opToken}` : null;
  const baselineMaskBlobId = `blob-cut-baseline-${opToken}`;
  const requestedBinding = bindingForInput(frozen.snapshot, frozen.output);

  try {
    return await projectDb.transaction(
      'rw',
      projectDb.tables,
      async () => {
        const existingImage = await projectDb.images.get(imageId);
        if (existingImage) {
          if (existingImage.workingStatus !== 'ready' || existingImage.cutOperationId !== operationId || existingImage.cutOperationHash !== operationHash) {
            fail('idempotency-conflict', `Operation ID ${operationId} is already associated with another cut result payload.`);
          }
          const existingDraft = await projectDb.cutDrafts.get(frozen.draftId);
          if (!existingDraft || existingDraft.operationId !== operationId || existingDraft.operationHash !== operationHash) {
            fail('idempotency-conflict', 'The cut draft advanced after this operation; its older result cannot replace the current draft.');
          }
          let existingComponent: ComponentRecord | null = null;
          if (componentId) {
            existingComponent = await projectDb.components.get(componentId) ?? null;
            if (!existingComponent || existingComponent.operationHash !== operationHash) fail('storage-failure', 'Idempotent cut result is missing its component metadata.');
            validateIdempotentBinding(existingComponent, requestedBinding);
          } else if (requestedBinding !== null) {
            validateBinding(requestedBinding, storedProjectId, 'Whole-image result binding');
          }
          const replaySnapshot = cloneCutSnapshot(frozen.snapshot);
          replaySnapshot.binding = existingComponent?.binding ? structuredClone(existingComponent.binding) : replaySnapshot.binding;
          return {
            project: requireProject(await projectDb.projects.get(storedProjectId), storedProjectId),
            image: existingImage,
            draft: existingDraft,
            snapshot: replaySnapshot,
            component: existingComponent,
          };
        }

        const project = requireProject(await projectDb.projects.get(storedProjectId), storedProjectId);
        requireExpectedRevision(project, expectedRevision);
        const now = nextUpdatedAt(project.updatedAt);
        const currentSource = await projectDb.images.get(sourceImage.imageId);
        await resolveStoredSource(storedProjectId, frozen.snapshot.source);
        if (!currentSource || currentSource.projectId !== storedProjectId || currentSource.workingStatus !== 'ready' || !sameSource(currentSource.source, sourceImage.source) || currentSource.blobId !== sourceImage.blobId) {
          fail('revision-conflict', 'The stored work source changed while the cut result was being validated.');
        }
        const existingDraft = await projectDb.cutDrafts.get(frozen.draftId);
        if (existingDraft && (existingDraft.projectId !== storedProjectId || !sameSource(existingDraft.source, frozen.snapshot.source))) {
          fail('invalid-input', 'A cut draft cannot be moved to another project or work source.');
        }
        const lastSamePurposeRevision = frozen.kind === 'component'
          ? existingDraft?.lastComponentEditRevision
          : existingDraft?.lastWholeImageEditRevision;
        if (lastSamePurposeRevision !== null
          && lastSamePurposeRevision !== undefined
          && lastSamePurposeRevision >= frozen.snapshot.editRevision) {
          fail('invalid-input', 'This cut draft has no newer edit to save for the same output purpose.');
        }

        let finalBinding = requestedBinding ? structuredClone(requestedBinding) : null;
        let part: ProjectPartRecord | null = null;
        let bindingAllocated = false;
        if (frozen.kind === 'component') {
          if (finalBinding === null && existingDraft?.binding) finalBinding = structuredClone(existingDraft.binding);
          const resolved = await nextPart(storedProjectId, finalBinding, `project-part-${cutToken}`, now);
          finalBinding = resolved.binding;
          part = resolved.part;
          bindingAllocated = requestedBinding === null || resolved.allocated;
        }

        const snapshot = cloneCutSnapshot(frozen.snapshot);
        snapshot.binding = finalBinding ? structuredClone(finalBinding) : snapshot.binding;
        const maskBlob = rawBlob(snapshot.mask.data, 'application/octet-stream');
        const baselineBlob = rawBlob(frozen.baseline.data, 'application/octet-stream');
        const outputBlob = rawBlob(verifiedOutput.pngBytes, 'image/png');
        const blobRecords: ImageBlobRecord[] = [
          { blobId: maskBlobId, imageId: sourceImage.imageId, role: 'retention-mask', blob: maskBlob, byteLength: maskBlob.size, createdAt: now },
          { blobId: baselineMaskBlobId, imageId: sourceImage.imageId, role: 'cut-baseline', blob: baselineBlob, byteLength: baselineBlob.size, createdAt: now },
          { blobId: workBlobId, imageId, role: 'working', blob: outputBlob, byteLength: outputBlob.size, createdAt: now },
          { blobId: thumbnailBlobId, imageId, role: 'thumbnail', blob: thumbnailBlob, byteLength: thumbnailBlob.size, createdAt: now },
        ];
        if (snapshot.geometry && geometryMaskBlobId) {
          const geometryBlob = rawBlob(snapshot.geometry.data, 'application/octet-stream');
          blobRecords.push({ blobId: geometryMaskBlobId, imageId: sourceImage.imageId, role: 'selection-geometry', blob: geometryBlob, byteLength: geometryBlob.size, createdAt: now });
        }
        const draftOnlyBlobIds = [
          `blob-cut-mask-${cutToken}`,
          `blob-cut-geometry-${cutToken}`,
          `blob-cut-baseline-${cutToken}`,
        ].filter((blobId) => existingDraft
          && (existingDraft.maskBlobId === blobId || existingDraft.geometryMaskBlobId === blobId || existingDraft.baselineMaskBlobId === blobId));
        if (draftOnlyBlobIds.length) await projectDb.imageBlobs.bulkDelete(draftOnlyBlobIds);
        await projectDb.imageBlobs.bulkPut(blobRecords);

        const outputBinding = finalBinding ?? frozen.output.binding;
        const fileBase = frozen.kind === 'component' ? outputBinding?.partName ?? 'component' : sourceImage.fileName.replace(/\.[^.]+$/u, '') || 'image';
        const image: ReadyImageRecord = {
          imageId,
          projectId: storedProjectId,
          fileName: `${fileBase}.png`,
          mime: 'image/png',
          kind: frozen.kind === 'component' ? 'component-output' : 'whole-image-version',
          resultCollection: frozen.kind === 'component' ? 'components' : sourceImage.resultCollection ?? (sourceImage.kind === 'export-components' ? 'export' : sourceImage.kind === 'component-output' ? 'components' : 'character-skins'),
          lifecycle: 'active',
          trashedAt: null,
          originalBlobId: workBlobId,
          fileHash: verifiedOutput.fileHash,
          originalWidth: frozen.output.width,
          originalHeight: frozen.output.height,
          workingStatus: 'ready',
          blobId: workBlobId,
          source: { imageId, pixelHash: frozen.output.pixelHash, width: frozen.output.width, height: frozen.output.height },
          pixelHash: frozen.output.pixelHash,
          width: frozen.output.width,
          height: frozen.output.height,
          thumbnailBlobId,
          conversion: 'strict-png',
          normalization: { orientation: 'unchanged', colorSpace: 'unchanged' },
          parentImageId: sourceImage.imageId,
          sourceImageId: sourceImage.imageId,
          sourceWorkingVersionId: frozen.snapshot.source.kind === 'working-version' ? frozen.snapshot.source.workingVersionId : null,
          rootImageId: sourceImage.rootImageId,
          generationId: sourceImage.generationId,
          sourceFrameId: sourceImage.sourceFrameId,
          characterVersionId: sourceImage.characterVersionId,
          templateId: sourceImage.templateId,
          templateVersion: sourceImage.templateVersion,
          cutOperationId: operationId,
          cutOperationHash: operationHash,
          cutDraftId: frozen.draftId,
          cutMaskBlobId: maskBlobId,
          cutGeometryMaskBlobId: geometryMaskBlobId,
          cutBaselineMaskBlobId: baselineMaskBlobId,
          planId: sourceImage.planId ?? null,
          layoutId: frozen.output.mappedPart?.layoutId === undefined ? sourceImage.layoutId ?? null : frozen.output.mappedPart.layoutId,
          sourceExportPageId: frozen.output.mappedPart?.pageId === undefined ? sourceImage.sourceExportPageId ?? null : frozen.output.mappedPart.pageId,
          cutOutput: frozen.kind === 'whole-image' ? structuredClone({
            source: frozen.output.source,
            cropMode: frozen.output.cropMode,
            cropRect: frozen.output.cropRect,
            sourceToOutputMatrix: frozen.output.sourceToOutputMatrix,
            padding: frozen.output.padding,
            anchors: frozen.output.anchors,
            mappedPart: frozen.output.mappedPart,
            binding: outputBinding,
          }) : null,
          createdAt: now,
        };
        await projectDb.images.add(image);

        const draft = buildDraftRecord(
          storedProjectId,
          frozen,
          finalBinding,
          operationId,
          operationHash,
          maskBlobId,
          geometryMaskBlobId,
          baselineMaskBlobId,
          now,
          { kind: frozen.kind, editRevision: frozen.snapshot.editRevision },
          existingDraft ?? null,
        );
        await projectDb.cutDrafts.put(draft);
        let component: ComponentRecord | null = null;
        if (componentId && finalBinding && part) {
          await projectDb.projectParts.put(part);
          component = {
            componentId,
            projectId: storedProjectId,
            projectPartId: finalBinding.projectPartId,
            sourceImageId: sourceImage.imageId,
            sourceWorkingVersionId: frozen.snapshot.source.kind === 'working-version' ? frozen.snapshot.source.workingVersionId : null,
            source: { ...frozen.snapshot.source },
            imageId,
            draftId: frozen.draftId,
            binding: structuredClone(finalBinding),
            maskBlobId,
            geometryMaskBlobId,
            baselineMaskBlobId,
            editRevision: frozen.output.editRevision,
            cropMode: frozen.output.cropMode,
            cropRect: { ...frozen.output.cropRect },
            mappedPart: frozen.output.mappedPart ? structuredClone(frozen.output.mappedPart) : null,
            contentReview: frozen.output.contentReview,
            padding: { ...frozen.output.padding },
            sourceToOutputMatrix: { ...frozen.output.sourceToOutputMatrix },
            anchors: structuredClone(frozen.output.anchors),
            operationId,
            operationHash,
            bindingAllocated,
            createdAt: now,
          };
          await projectDb.components.add(component);
        }
        const projectAfter = { ...project, revision: project.revision + 1, updatedAt: now };
        await projectDb.projects.put(projectAfter);
        return { project: projectAfter, image, draft, snapshot, component };
      },
    );
  } catch (error) {
    throw storageError(error, 'Saving the cut result');
  }
}

/** A saved candidate owns its masks and binding; its former draft may already contain a newer candidate. */
export async function loadComponentForEdit(projectId: string, imageId: string): Promise<{
  component: ComponentRecord; sourceImage: ReadyImageRecord; snapshot: CutSnapshot; baseline: KeepMask;
}> {
  const owner = requiredId(projectId, 'Project ID');
  const selectedImageId = requiredId(imageId, 'Image ID');
  const bundle = await projectDb.transaction('r', projectDb.tables, async () => {
    if (!await projectDb.projects.get(owner)) fail('not-found', '所选组件的项目不存在。');
    const image = await projectDb.images.get(selectedImageId);
    if (!image || image.projectId !== owner || image.lifecycle !== 'active' || image.kind !== 'component-output' || image.workingStatus !== 'ready') {
      fail('not-found', '所选组件版本不存在或不属于当前项目。');
    }
    const matches = (await projectDb.components.where('imageId').equals(selectedImageId).toArray()).filter(item => item.projectId === owner);
    if (matches.length !== 1) fail('storage-failure', '所选图片不能唯一对应到当前项目的组件版本。');
    const component = matches[0]!;
    if (!component.componentId || !component.draftId || !component.projectPartId || !component.binding
      || (component.geometryMaskBlobId !== null && (typeof component.geometryMaskBlobId !== 'string' || !component.geometryMaskBlobId))
      || component.mappedPart === undefined || !component.operationId || component.operationId !== image.cutOperationId || !component.operationHash
      || component.operationHash !== image.cutOperationHash || component.draftId !== image.cutDraftId
      || !component.sourceImageId || component.sourceImageId !== image.sourceImageId || component.sourceImageId !== image.parentImageId
      || !component.maskBlobId || component.maskBlobId !== image.cutMaskBlobId
      || component.geometryMaskBlobId !== image.cutGeometryMaskBlobId
      || !component.baselineMaskBlobId || component.baselineMaskBlobId !== image.cutBaselineMaskBlobId
      || component.projectPartId !== component.binding?.projectPartId) {
      fail('storage-failure', '所选组件的版本、来源或冻结遮罩引用不一致。');
    }
    const sourceImage = await projectDb.images.get(component.sourceImageId);
    if (!sourceImage || sourceImage.projectId !== owner || sourceImage.workingStatus !== 'ready') {
      fail('not-found', '所选组件的完整工作源不可用，不能用裁后图片替代。');
    }
    const source = component.source ?? sourceImage.source;
    if ((component.sourceWorkingVersionId ?? null) !== (image.sourceWorkingVersionId ?? null)
      || (component.sourceWorkingVersionId ?? null) !== (source.kind === 'working-version' ? source.workingVersionId : null)) fail('storage-failure', '组件工作版本关联不一致。');
    const resolved = await resolveStoredSource(owner, source);
    if (!image.source || image.source.imageId !== image.imageId || image.source.pixelHash !== image.pixelHash
      || image.source.width !== image.width || image.source.height !== image.height) fail('storage-failure', '所选组件的输出身份资料损坏。');
    const r = component.cropRect, m = component.sourceToOutputMatrix, p = component.padding;
    if (!r || !m || !p || !Array.isArray(component.anchors)) fail('storage-failure', '所选组件缺少冻结的裁切资料。');
    if (m.a !== 1 || m.b !== 0 || m.c !== 0 || m.d !== 1 || m.tx !== -r.x || m.ty !== -r.y
      || p.left !== 0 || p.top !== 0 || p.right !== 0 || p.bottom !== 0 || component.anchors.length !== 0) {
      fail('invalid-input', '此候选含当前编辑器尚不支持的旋转、留边或连接点；原候选保留，可继续按保存结果导出。');
    }
    if (image.width !== r.width || image.height !== r.height) fail('storage-failure', '所选组件的裁框与输出尺寸不一致。');
    const [mask, geometry, baseline, sourceBlob] = await Promise.all([
      projectDb.imageBlobs.get(component.maskBlobId),
      component.geometryMaskBlobId ? projectDb.imageBlobs.get(component.geometryMaskBlobId) : Promise.resolve(undefined),
      projectDb.imageBlobs.get(component.baselineMaskBlobId), Promise.resolve(resolved.blob),
    ]);
    if (!sourceBlob || sourceBlob.imageId !== sourceImage.imageId || sourceBlob.role !== (source.kind === 'working-version' ? 'cutout-rgba' : 'working')
      || !(sourceBlob.blob instanceof Blob) || sourceBlob.blob.size < 1 || sourceBlob.byteLength !== sourceBlob.blob.size) {
      fail('storage-failure', '所选组件的完整工作源文件缺失或损坏。');
    }
    return { component, sourceImage, source, mask, geometry, baseline };
  });
  const { component, sourceImage } = bundle;
  const source = { ...bundle.source }, length = source.width * source.height;
  await loadSourcePixels(owner, source);
  const [mask, geometry, baselineData] = await Promise.all([
    maskBytes(bundle.mask, length, source.imageId, 'retention-mask', 'Candidate retention mask'),
    component.geometryMaskBlobId ? maskBytes(bundle.geometry, length, source.imageId, 'selection-geometry', 'Candidate selection geometry') : Promise.resolve(null),
    maskBytes(bundle.baseline, length, source.imageId, 'cut-baseline', 'Candidate baseline'),
  ]);
  const snapshot: CutSnapshot = {
    source, editRevision: component.editRevision, binding: structuredClone(component.binding),
    mask: { source: { ...source }, kind: 'retention', data: mask },
    geometry: geometry ? { source: { ...source }, kind: 'selection-geometry', data: geometry } : null,
    cropMode: component.cropMode, cropRect: { ...component.cropRect }, mappedPart: structuredClone(component.mappedPart),
    contentReview: component.contentReview, padding: { ...component.padding }, anchors: [], restoreRotation: 0,
  };
  validateSnapshot(snapshot, owner);
  const baseline: KeepMask = { source: { ...source }, kind: 'retention', data: baselineData };
  validateBaseline(snapshot, baseline);
  return { component: structuredClone(component), sourceImage: structuredClone(sourceImage), snapshot, baseline };
}

export async function loadCutDraft(draftId: string): Promise<{ record: CutDraftRecord; snapshot: CutSnapshot; baseline: KeepMask }> {
  const storedDraftId = requiredId(draftId, 'Draft ID');
  const bundle = await projectDb.transaction('r', [projectDb.cutDrafts, projectDb.imageBlobs], async () => {
    const record = await projectDb.cutDrafts.get(storedDraftId);
    if (!record) fail('not-found', `Cut draft ${storedDraftId} was not found.`);
    if (record.sourceImageId !== record.source.imageId) fail('storage-failure', 'Cut draft source identity is inconsistent.');
    const [mask, geometry, baseline] = await Promise.all([
      projectDb.imageBlobs.get(record.maskBlobId),
      record.geometryMaskBlobId ? projectDb.imageBlobs.get(record.geometryMaskBlobId) : Promise.resolve(undefined),
      projectDb.imageBlobs.get(record.baselineMaskBlobId),
    ]);
    return { record, mask, geometry, baseline };
  });
  const { record } = bundle;
  if ((record.sourceWorkingVersionId ?? null) !== (record.source.kind === 'working-version' ? record.source.workingVersionId : null)) fail('storage-failure', '草稿工作版本关联不一致。');
  await loadSourcePixels(record.projectId, record.source);
  const length = record.source.width * record.source.height;
  const [mask, geometry, baselineData] = await Promise.all([
    maskBytes(bundle.mask, length, record.sourceImageId, 'retention-mask', 'Retention mask'),
    record.geometryMaskBlobId ? maskBytes(bundle.geometry, length, record.sourceImageId, 'selection-geometry', 'Selection geometry') : Promise.resolve(null),
    maskBytes(bundle.baseline, length, record.sourceImageId, 'cut-baseline', 'Cut baseline'),
  ]);
  const snapshot = snapshotFromRecord(record, mask, geometry);
  validateSnapshot(snapshot, record.projectId);
  const baseline: KeepMask = { source: { ...record.source }, kind: 'retention', data: baselineData };
  validateBaseline(snapshot, baseline);
  return { record, snapshot, baseline };
}

export async function listCutDrafts(projectId: string, sourceImageId: string): Promise<CutDraftRecord[]> {
  const storedProjectId = requiredId(projectId, 'Project ID');
  const storedSourceImageId = requiredId(sourceImageId, 'Source image ID');
  return projectDb.cutDrafts
    .where('[projectId+sourceImageId]')
    .equals([storedProjectId, storedSourceImageId])
    .sortBy('updatedAt');
}

export async function listSourceComponents(projectId: string, sourceImageId: string): Promise<ComponentRecord[]> {
  const storedProjectId = requiredId(projectId, 'Project ID');
  const storedSourceImageId = requiredId(sourceImageId, 'Source image ID');
  return projectDb.components
    .where('[projectId+sourceImageId]')
    .equals([storedProjectId, storedSourceImageId])
    .sortBy('createdAt');
}

export async function listProjectParts(projectId: string): Promise<ProjectPartRecord[]> {
  return projectDb.projectParts.where('projectId').equals(requiredId(projectId, 'Project ID')).sortBy('sequence');
}

export { projectDb } from './projectDb.ts';

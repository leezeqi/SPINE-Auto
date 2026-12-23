import { renderBrowserMappedCrop } from '../component-crop/browserMappedCrop.ts';
import type { CutSnapshot, CutSource, KeepMask, PartBinding, PartOutput } from '../component-editor/cutSession.ts';
import { sameSource } from '../component-editor/cutSession.ts';
import { createCutSnapshot } from '../component-editor/cutSession.ts';
import type { SourceKey } from '../image-processing/workSource.ts';
import { sha256Bytes } from '../contracts/canonical.ts';
import { decodeBrowserRgbaPng, encodeBrowserRgbaPng } from '../image-processing/browserPngCodec.ts';
import { saveCutResult, type SaveCutOptions } from '../role-production-workbench/cutRepository.ts';
import { projectDb, type ReadyImageRecord } from '../role-production-workbench/projectDb.ts';
import { loadSourcePixels } from '../role-production-workbench/sourceResolver.ts';
export { loadSourcePixels } from '../role-production-workbench/sourceResolver.ts';
import { cropPixelCandidate, expandCandidateMask } from './engine.ts';
import { workflowPixelsError, type PixelCandidate, type PixelCandidateAdoption, type PixelCrop, type PixelSource } from './contracts.ts';

export type ExportedPixelCandidate = PixelCrop & {
  png: Blob;
  pixelHash: string;
};

export async function loadStoredReadyImagePixels(image: ReadyImageRecord): Promise<PixelSource> {
  const record = await projectDb.imageBlobs.get(image.blobId);
  if (!record || record.imageId !== image.imageId || record.role !== 'working' || !(record.blob instanceof Blob)
    || record.byteLength !== record.blob.size || record.blob.size < 1) {
    throw workflowPixelsError('WORKFLOW_PIXELS_STORED_SOURCE_INVALID');
  }
  return loadReadyImagePixels(image, record.blob);
}

export async function loadReadyImagePixels(image: ReadyImageRecord, workingPng: Blob): Promise<PixelSource> {
  if (!image || image.workingStatus !== 'ready' || !(workingPng instanceof Blob) || workingPng.size < 1
    || image.source.imageId !== image.imageId || image.source.pixelHash !== image.pixelHash
    || image.source.width !== image.width || image.source.height !== image.height) {
    throw workflowPixelsError('WORKFLOW_PIXELS_READY_IMAGE_INVALID');
  }
  let decoded: ReturnType<typeof decodeBrowserRgbaPng>;
  try {
    decoded = decodeBrowserRgbaPng(new Uint8Array(await workingPng.arrayBuffer()));
  } catch (error) {
    throw workflowPixelsError('WORKFLOW_PIXELS_READY_IMAGE_DECODE_FAILED', error instanceof Error ? error.message : String(error));
  }
  if (decoded.width !== image.width || decoded.height !== image.height) throw workflowPixelsError('WORKFLOW_PIXELS_READY_IMAGE_DIMENSIONS_MISMATCH');
  const pixelHash = await sha256Bytes(new Uint8Array(decoded.rgba.buffer, decoded.rgba.byteOffset, decoded.rgba.byteLength));
  if (pixelHash !== image.pixelHash) throw workflowPixelsError('WORKFLOW_PIXELS_READY_IMAGE_HASH_MISMATCH');
  return { sourceKey: { ...image.source }, rgba: decoded.rgba };
}

export async function exportPixelCandidate(source: PixelSource, candidate: PixelCandidate): Promise<ExportedPixelCandidate> {
  const crop = cropPixelCandidate(source, candidate);
  const pngBytes = encodeBrowserRgbaPng({ width: crop.width, height: crop.height, rgba: crop.rgba });
  const pixelHash = await sha256Bytes(new Uint8Array(crop.rgba.buffer, crop.rgba.byteOffset, crop.rgba.byteLength));
  return { ...crop, png: new Blob([ownedBuffer(pngBytes)], { type: 'image/png' }), pixelHash };
}

export function candidateToCutSnapshot(
  candidate: PixelCandidate,
  adoption: PixelCandidateAdoption,
): { snapshot: CutSnapshot; baseline: KeepMask } {
  if (!adoption || typeof adoption.draftId !== 'string' || !adoption.draftId
    || !Number.isSafeInteger(adoption.editRevision) || adoption.editRevision < 0) {
    throw workflowPixelsError('WORKFLOW_PIXELS_ADOPTION_INVALID');
  }
  const source = { ...candidate.sourceKey };
  const expanded = expandCandidateMask(candidate);
  const baseline: KeepMask = { source: { ...source }, kind: 'retention', data: new Uint8Array(expanded) };
  const rectangular = candidate.kind === 'grid-cell' || candidate.kind === 'position-rect';
  const binding: PartBinding | null = adoption.binding ? structuredClone(adoption.binding) : null;
  const snapshot: CutSnapshot = {
    source,
    editRevision: adoption.editRevision,
    binding,
    mask: { source: { ...source }, kind: 'retention', data: expanded },
    cropMode: rectangular ? 'rect' : 'selection',
    geometry: rectangular ? null : {
      source: { ...source },
      kind: 'selection-geometry',
      data: binaryGeometry(expanded),
    },
    cropRect: { ...candidate.rect },
    mappedPart: null,
    contentReview: 'unreviewed',
    anchors: [],
    restoreRotation: 0,
    padding: { left: 0, top: 0, right: 0, bottom: 0 },
  };
  return { snapshot, baseline };
}

export async function renderPixelCandidateForRepository(
  source: PixelSource,
  candidate: PixelCandidate,
  adoption: PixelCandidateAdoption,
): Promise<{ draftId: string; snapshot: CutSnapshot; baseline: KeepMask; output: PartOutput }> {
  const prepared = candidateToCutSnapshot(candidate, adoption);
  if (!sameSource(source.sourceKey, prepared.snapshot.source)) throw workflowPixelsError('WORKFLOW_PIXELS_SOURCE_MISMATCH');
  const cutSource: CutSource = {
    key: { ...source.sourceKey },
    rgba: source.rgba instanceof Uint8ClampedArray ? new Uint8ClampedArray(source.rgba) : new Uint8ClampedArray(source.rgba),
    alphaMode: 'straight',
  };
  const result = await renderBrowserMappedCrop(cutSource, prepared.snapshot);
  if (result.kind !== 'output') throw workflowPixelsError('WORKFLOW_PIXELS_CANDIDATE_EMPTY');
  return { draftId: adoption.draftId, ...prepared, output: result.output };
}

export async function savePixelCandidateWithCutRepository(input: {
  projectId: string;
  image: ReadyImageRecord;
  candidate: PixelCandidate;
  adoption: PixelCandidateAdoption;
  options: SaveCutOptions;
}): Promise<Awaited<ReturnType<typeof saveCutResult>>> {
  input = structuredClone(input);
  if (input.image.imageId !== input.candidate.sourceKey.imageId || input.image.projectId !== input.projectId) throw workflowPixelsError('WORKFLOW_PIXELS_SOURCE_MISMATCH');
  const source = await loadSourcePixels(input.projectId, input.candidate.sourceKey);
  const rendered = await renderPixelCandidateForRepository(source, input.candidate, input.adoption);
  return saveCutResult(input.projectId, { ...rendered, kind: 'component' }, input.options);
}

/** Explicit visible-asset save, separate from working-version adoption. */
export async function saveCutoutWholeImageVersion(projectId: string, sourceKey: SourceKey, options: SaveCutOptions) {
  if (sourceKey.kind !== 'working-version') throw workflowPixelsError('WORKFLOW_PIXELS_WORKING_VERSION_REQUIRED');
  const source = await loadSourcePixels(projectId, sourceKey);
  const snapshot = createCutSnapshot(sourceKey, 'whole-image');
  const baseline: KeepMask = { source: { ...sourceKey }, kind: 'retention', data: new Uint8Array(snapshot.mask.data) };
  const result = await renderBrowserMappedCrop({ key: sourceKey, rgba: new Uint8ClampedArray(source.rgba), alphaMode: 'straight' }, snapshot);
  if (result.kind !== 'output') throw workflowPixelsError('WORKFLOW_PIXELS_CANDIDATE_EMPTY');
  return saveCutResult(projectId, { draftId: `cutout-whole:${sourceKey.workingVersionId}`, snapshot, baseline, output: result.output, kind: 'whole-image' }, options);
}

function binaryGeometry(mask: Uint8Array): Uint8Array {
  const geometry = new Uint8Array(mask.length);
  for (let index = 0; index < mask.length; index += 1) geometry[index] = mask[index]! > 0 ? 255 : 0;
  return geometry;
}

function ownedBuffer(bytes: Uint8Array): ArrayBuffer {
  const buffer = new ArrayBuffer(bytes.byteLength);
  new Uint8Array(buffer).set(bytes);
  return buffer;
}

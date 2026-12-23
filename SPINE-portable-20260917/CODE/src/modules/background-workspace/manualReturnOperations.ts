// IO glue for the F12 baked return: store the returned RGBA as a durable source, then compile the clean branch.
import { encodeBrowserRgbaPng } from '../image-processing/browserPngCodec.ts';
import { prepareImageInput } from '../image-processing/browserImageInput.ts';
import { projectDb } from '../role-production-workbench/projectDb.ts';
import { savePreparedImage } from '../role-production-workbench/projectRepository.ts';
import { loadSourcePixels } from '../role-production-workbench/sourceResolver.ts';
import { SnapshotStore } from '../background-v2/snapshots.ts';
import { validateBackgroundDocument } from '../background-v2/documentValidation.ts';
import { compileBackgroundPlan, preparePipelineInput } from '../background-v2/planCompiler.ts';
import { captureHistoryResources, type HistoryResourceBundle } from '../background-v2/historyResources.ts';
import { classifyInput } from '../background-v2/inputClassification.ts';
import { sourceKeyIdentity, type DocumentResourceResolver } from '../background-v2/documentResources.ts';
import { assertBakedBranchCleared, bakedRgbaHash, assertReturnBinding, assertReturnRequirements, buildBakedBranchDocument, returnRequirementFields, type ManualReturnBaked } from '../background-v2/manualReturn.ts';
import type { BackgroundSaveInput } from '../background-v2/backgroundStorageTypes.ts';
import type { BackgroundDocumentV2, Snapshot } from '../background-v2/documentTypes.ts';
import type { HistoryCompute } from '../background-v2/historyRenderer.ts';
import type { SourceKey } from '../image-processing/workSource.ts';
import type { Raster } from '../cutout-processing/types.ts';
import * as v from '../background-v2/validationPrimitives.ts';

export type PreparedBakedBranch = {
  branchDocumentId: string; newSnapshotId: string; newSourceImageId: string; newSourceKey: SourceKey;
  storage: BackgroundSaveInput; projectRevision: number;
};

async function branchFileName(sourceImageId: string): Promise<string> {
  const image = await projectDb.images.get(sourceImageId);
  const base = (image?.fileName || '背景处理').replace(/\.png$/i, '');
  return `${base}-手工编辑烘焙.png`;
}

/**
 * Stores the returned RGBA as a durable project image, so the branch can be reopened and verified later.
 * The branch document only carries the new snapshot; every old operation stays with the parent version.
 */
export async function prepareBakedBranchReturn(input: {
  projectId: string; parent: BackgroundDocumentV2; payload: ManualReturnBaked; compute: HistoryCompute;
  expectedProjectRevision: number; signal?: AbortSignal;
}): Promise<PreparedBakedBranch> {
  const parentSnapshot = input.parent.snapshots.find(s => s.snapshotId === input.parent.sourceSnapshotId);
  if (!parentSnapshot) v.invalid('BG_RETURN_SOURCE_SNAPSHOT', 'manualReturn.baked');
  assertReturnBinding(input.parent, parentSnapshot, input.payload);
  const rgba = new Uint8ClampedArray(input.payload.rgba);
  const rgbaSha256 = await bakedRgbaHash(parentSnapshot, input.payload.width, input.payload.height, rgba);
  assertReturnRequirements('baked', returnRequirementFields(input.payload, { rgbaSha256 }));
  const branchDocumentId = 'bg-document:' + rgbaSha256.slice(7);
  const png = encodeBrowserRgbaPng({ width: input.payload.width, height: input.payload.height, rgba });
  const preparedImage = await prepareImageInput(new Blob([new Uint8Array(png)], { type: 'image/png' }), await branchFileName(parentSnapshot.rootSourceKey.imageId));
  const imported = await savePreparedImage(input.projectId, preparedImage, { importId: 'bg-branch-' + crypto.randomUUID(), expectedRevision: input.expectedProjectRevision });
  const key = imported.image.source;
  if (!key) v.invalid('BG_RETURN_SOURCE_KEY', 'manualReturn.baked');
  // Resolve exactly the way a reload will, so an unresolvable branch source never enters the document.
  const pixels = await loadSourcePixels(input.projectId, key);
  const raster: Raster = { width: key.width, height: key.height, rgba: new Uint8ClampedArray(pixels.rgba) };
  if (raster.width !== input.payload.width || raster.height !== input.payload.height) v.invalid('BG_RETURN_DIMENSIONS', 'manualReturn.baked');
  for (let index = 0; index < rgba.length; index += 1) if (raster.rgba[index] !== rgba[index]) v.invalid('BG_RETURN_PIXELS_CHANGED', 'manualReturn.baked');
  const store = new SnapshotStore();
  const snapshot = await store.createSource({
    snapshotId: input.payload.newSnapshotId, coordinateFrameId: parentSnapshot.coordinateFrameId, rootSourceKey: key,
    raster, pngBytes: png, semantics: { alphaSemantics: 'authored', rgbSemantics: 'unknown' },
  }) as unknown as Snapshot;
  const document = buildBakedBranchDocument({ documentId: branchDocumentId, snapshot: structuredClone(snapshot), parent: input.parent, classification: classifyInput(raster) });
  assertBakedBranchCleared(document);
  const resolver: DocumentResourceResolver = {
    readBlob: id => id === snapshot.rgba.blobId ? new Uint8Array(rgba) : undefined,
    readPng: id => id === input.payload.newSnapshotId ? store.readPng(input.payload.newSnapshotId) : undefined,
    readSource: value => sourceKeyIdentity(value) === sourceKeyIdentity(key) ? { width: raster.width, height: raster.height, rgba: new Uint8ClampedArray(rgba) } : undefined,
  };
  const validated = await validateBackgroundDocument(document, resolver, { purpose: 'recompute' });
  const plan = await compileBackgroundPlan(validated);
  const pipeline = await input.compute(await preparePipelineInput(plan, validated), input.signal ?? new AbortController().signal);
  const resources: HistoryResourceBundle = await captureHistoryResources(validated, resolver);
  // strength 0 with no operation still compiles a real plan, so the branch stores its own result.
  return {
    branchDocumentId, newSnapshotId: input.payload.newSnapshotId, newSourceImageId: key.imageId, newSourceKey: key,
    storage: { document: validated.document, resources, pipeline, generation: 0 }, projectRevision: imported.project.revision,
  };
}

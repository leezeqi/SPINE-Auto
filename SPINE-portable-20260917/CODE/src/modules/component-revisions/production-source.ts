import { canonicalJson } from '../contracts/canonical.ts';
import type { ArtifactPointer } from '../contracts/domain.ts';
import { parseComponentCropRevision } from '../component-crop/contracts.ts';
import { parseComponentMaskRevision } from '../component-segmentation/contracts.ts';
import { parseComponentDetectionRevision } from '../component-detection/contracts.ts';
import { parseSpatialRegistrationRevision } from '../spatial-registration/contracts.ts';
import { parseVerifiedMaskRevision } from '../background-removal/contracts.ts';
import { generationBackgroundPrompt } from '../background-removal/generationBackground.ts';
import { parseNormalizedProductionImage } from '../image-processing/normalizedProductionImage.ts';
import { decodeStrictRgbaPng } from '../image-processing/pngCodec.ts';
import { parseImageExecutionRequest, parseImageTaskResult, parseProductionImage } from '../image-generation/contracts.ts';
import { parseProductionPlan } from '../production-planner/contracts.ts';
import { readPlanFrameCapture, resolvePlanFrameInput } from '../production-planner/frame-inputs.ts';
import { parseCharacterIdentityMaster } from '../role-production/contracts/production.ts';
import { parseStyleLock } from '../style-lock/contracts.ts';
import { parseGenerationFrameReferences } from '../frame-capture/generationReferences.ts';
import { roleProductionAggregateId } from '../workspace-records/roleProductionRecords.ts';
import { hashBytes, workspaceHash } from '../workspace-kernel/contracts.ts';
import type { WorkspaceKernel } from '../workspace-kernel/kernel.ts';
import { parsePublishedComponentRevision, publicationError } from './contracts.ts';
import { parseProducedComponentSource, type ProducedComponentSource } from './production-source-contracts.ts';

export type ProducedComponentInput = { draftId: string; planRevision: string; publishTaskId: string; publishedRevision: string };

// Reconstruct from immutable records, never from whichever image/mask is current.
// This verifies provenance, not whether the pixels depict the intended body part.
export function readProducedComponentSource(kernel: WorkspaceKernel, input: ProducedComponentInput): ProducedComponentSource {
  const snapshot = kernel.read('production', roleProductionAggregateId('production', input.draftId));
  const read = <T>(entityType: string, revision: string, parser: (value: unknown) => T, revisionKey = 'revision'): T => {
    for (const ref of snapshot.index?.recordRefs ?? []) {
      if (ref.entityType !== entityType) continue;
      const record = kernel.readRecord(ref);
      if (record.payload[revisionKey] === revision) return parser(record.payload);
    }
    throw publicationError(`COMPONENT_SOURCE_RECORD_MISSING:${entityType}`);
  };
  const plan = read('ProductionPlan', input.planRevision, parseProductionPlan, 'planRevision');
  const published = read('PublishedComponentRevision', input.publishedRevision, parsePublishedComponentRevision);
  const task = plan.tasks.find((entry) => entry.task.taskId === input.publishTaskId);
  if (plan.schemaVersion === 'production-plan-2' || plan.draftId !== input.draftId || plan.projectId !== input.draftId
    || !task || task.task.kind !== 'publish' || task.task.status === 'skipped' || !task.targetComponentIds.includes(published.componentId)) throw publicationError('COMPONENT_SOURCE_PLAN_MISMATCH');
  const ownedRequirementIds = new Set(plan.schemaVersion === 'production-plan-4'
    ? plan.requirementOwners!.filter((entry) => entry.taskId === input.publishTaskId).map((entry) => entry.requirementId)
    : []);
  const componentStructureRevisions = new Set(plan.schemaVersion === 'production-plan-4'
    ? plan.requirementInputs!.filter((entry) => ownedRequirementIds.has(entry.requirement.requirementId) && entry.requirement.componentId === published.componentId)
      .flatMap((entry) => entry.inputPins.componentStructureRevision ? [entry.inputPins.componentStructureRevision] : [])
    : []);
  if (componentStructureRevisions.size > 1) throw publicationError('COMPONENT_SOURCE_STRUCTURE_PIN_CONFLICT');
  const componentStructureRevision = [...componentStructureRevisions][0];
  const ancestors = new Set<string>();
  const visit = (id: string) => { if (ancestors.has(id)) return; ancestors.add(id); const node = plan.tasks.find((entry) => entry.task.taskId === id); if (!node) throw publicationError('COMPONENT_SOURCE_TASK_MISSING'); node.task.dependencyIds.forEach(visit); };
  visit(task.task.taskId);
  const images = plan.tasks.filter((entry) => ancestors.has(entry.task.taskId) && entry.task.kind === 'image-generation');
  if (images.length !== 1 || images[0].task.taskId !== published.taskId) throw publicationError('COMPONENT_SOURCE_IMAGE_LINEAGE_MISMATCH');
  const imageTask = images[0];
  const binding = resolvePlanFrameInput(plan, task.task.taskId)!;
  const capture = readPlanFrameCapture(kernel, plan, task.task.taskId);
  const crop = read('ComponentCropRevision', published.sourceHeads.cropRevision, parseComponentCropRevision);
  const mask = read('ComponentMaskRevision', crop.inputHeads.componentMaskRevision, parseComponentMaskRevision);
  const normalized = read('NormalizedProductionImage', crop.inputHeads.normalizedImageRevision, parseNormalizedProductionImage);
  if (!mask.inputHeads.detectionRevision || !mask.inputHeads.foregroundMaskRevision) throw publicationError('COMPONENT_SOURCE_MANUAL_TARGET_REQUIRED');
  const detection = read('ComponentDetectionRevision', mask.inputHeads.detectionRevision, parseComponentDetectionRevision);
  const foreground = read('MaskRevision', mask.inputHeads.foregroundMaskRevision, parseVerifiedMaskRevision);
  const image = read('ProductionImage', normalized.inputHead.productionImageRevision, parseProductionImage);
  const result = read('ImageTaskResult', image.resultRevision, parseImageTaskResult, 'resultRevision');
  const request = read('ImageExecutionRequest', result.requestRevision, parseImageExecutionRequest, 'requestRevision');
  for (const value of [published, crop, mask, normalized, detection, foreground, image, result, request]) {
    if (value.draftId !== input.draftId || value.planRevision !== plan.planRevision || value.taskId !== imageTask.task.taskId) throw publicationError('COMPONENT_SOURCE_SCOPE_MISMATCH');
  }
  if (published.componentId !== crop.componentId || mask.componentId !== crop.componentId || published.pixelOwnerId !== crop.pixelOwnerId || mask.pixelOwnerId !== crop.pixelOwnerId
    || [published.sourceHeads.profileRevision, crop.inputHeads.profileRevision, mask.inputHeads.profileRevision, detection.inputHeads.profileRevision].some((ref) => ref !== plan.profileRevision)
    || published.sourceHeads.normalizedImageRevision !== normalized.revision || published.sourceHeads.componentMaskRevision !== mask.revision
    || detection.inputHeads.normalizedImageRevision !== normalized.revision || detection.inputHeads.maskRevision !== foreground.revision
    || foreground.inputHead.normalizedImageRevision !== normalized.revision || foreground.inputHead.normalizedArtifactSha256 !== normalized.normalizedArtifact.sha256
    || !detection.expectedComponentIds.includes(crop.componentId) || crop.decision.status !== 'accepted'
    || canonicalJson(published.outputArtifact) !== canonicalJson(crop.outputArtifact)) throw publicationError('COMPONENT_SOURCE_PROCESSING_MISMATCH');
  const registration = mask.inputHeads.registrationRevision ? read('SpatialRegistrationRevision', mask.inputHeads.registrationRevision, parseSpatialRegistrationRevision) : null;
  if (registration && (registration.draftId !== input.draftId || registration.planRevision !== plan.planRevision || registration.taskId !== imageTask.task.taskId
    || registration.componentId !== crop.componentId || registration.inputHeads.profileRevision !== plan.profileRevision || registration.inputHeads.detectionRevision !== detection.revision
    || registration.inputHeads.framePresetId !== binding.framePresetId || registration.sourceSpace !== `template:${plan.templateId}:${binding.framePresetId}` || registration.targetSpace !== `production-image:${imageTask.task.taskId}`)) throw publicationError('COMPONENT_SOURCE_REGISTRATION_MISMATCH');
  if (result.status !== 'succeeded' || !result.rawArtifact || result.taskRunId !== image.taskRunId || result.attemptId !== image.currentAttemptId
    || image.source !== result.source || request.source !== result.source || request.source !== imageTask.imageTaskSpec?.execution
    || canonicalJson(result.rawArtifact) !== canonicalJson(image.rawArtifact) || canonicalJson(image.rawArtifact) !== canonicalJson(normalized.sourceArtifact)
    || request.imageTaskSpecHash !== workspaceHash(imageTask.imageTaskSpec) || request.promptHash !== hashBytes(new TextEncoder().encode(request.prompt))) throw publicationError('COMPONENT_SOURCE_GENERATION_MISMATCH');
  if (!['provider', 'offline-test-adapter', 'local-import'].includes(request.source) || (request.source !== 'local-import' && request.operation !== 'image-edit')) throw publicationError('COMPONENT_SOURCE_KIND_UNVERIFIED');
  if (plan.generationContext && (request.source !== plan.generationContext.execution || request.selectionRevision !== plan.generationContext.providerSelectionRevision)) throw publicationError('COMPONENT_SOURCE_GENERATION_CONTEXT_MISMATCH');
  const generationReferences = binding.generationReferences ? read('GenerationFrameReferences', binding.generationReferences.revision, parseGenerationFrameReferences) : null;
  if (generationReferences) {
    if (canonicalJson(generationReferences) !== canonicalJson(binding.generationReferences)) throw publicationError('COMPONENT_SOURCE_GENERATION_REFERENCE_MISMATCH');
    kernel.readPinnedArtifact(generationReferences.character.artifact);
    kernel.readPinnedArtifact(generationReferences.evidence);
  }
  const poseArtifact = generationReferences?.character.artifact ?? capture.artifacts.color;
  const poseRevision = generationReferences?.revision ?? capture.revision;
  const expectedRefs = [poseArtifact.artifactRef];
  if (plan.identityRevision) {
    const identity = read('CharacterIdentityMaster', plan.identityRevision, parseCharacterIdentityMaster);
    if (!imageTask.task.inputRefs.includes(`identity:${identity.revision}`)) throw publicationError('COMPONENT_SOURCE_IDENTITY_MISMATCH');
    if (identity.normalizedArtifact && imageTask.imageTaskSpec!.referenceCount > 1) expectedRefs.push(identity.normalizedArtifact.artifactRef);
  }
  if (plan.styleLockRevision) {
    const styleLock = read('StyleLock', plan.styleLockRevision, parseStyleLock);
    expectedRefs.push(...styleLock.referenceRefs.map((entry) => entry.artifactRef));
  }
  const verifiesReferenceBindings = request.schemaVersion === 'image-execution-request-2' || request.source === 'provider';
  const uniqueExpectedRefs = [...new Set(expectedRefs)];
  if (verifiesReferenceBindings && request.source !== 'local-import' && (canonicalJson([...uniqueExpectedRefs].sort()) !== canonicalJson([...request.referenceArtifactRefs].sort()) || request.referenceArtifactRefs.length !== imageTask.imageTaskSpec!.referenceCount)) throw publicationError('COMPONENT_SOURCE_FRAME_REFERENCE_MISMATCH');
  if (request.schemaVersion === 'image-execution-request-2' && request.source !== 'local-import' && (!request.referenceBindings.some((entry) => ['pose-structure','pose-structure-style'].includes(entry.role) && entry.sha256 === poseArtifact.sha256 && entry.sourceRevision === poseRevision) || request.outputKind !== 'full-character-frame' || request.sourceKind !== 'frame-full')) throw publicationError('COMPONENT_SOURCE_FULL_FRAME_BINDING_MISMATCH');
  if (request.source === 'offline-test-adapter') {
    const adapterId = result.responseMetadata.adapterId;
    if (adapterId === 'spine-frame-offline-test-v1' && result.rawArtifact.sha256 !== capture.artifacts.color.sha256) throw publicationError('COMPONENT_SOURCE_OFFLINE_FRAME_MISMATCH');
    if (adapterId === 'spine-frame-offline-test-v2' && result.rawArtifact.sha256 === capture.artifacts.color.sha256) throw publicationError('COMPONENT_SOURCE_OFFLINE_GENERATION_UNCHANGED');
  }
  const background = plan.generationBackground ?? 'auto';
  const backgroundPrompt = generationBackgroundPrompt(background);
  if (backgroundPrompt && !request.prompt.includes(backgroundPrompt)) throw publicationError('COMPONENT_SOURCE_BACKGROUND_REQUEST_MISMATCH');
  const rawBytes = kernel.readPinnedArtifact(result.rawArtifact);
  if (hashBytes(rawBytes) !== result.rawArtifact.sha256) throw publicationError('COMPONENT_SOURCE_ARTIFACT_HASH_MISMATCH');
  if (result.rawArtifact.mediaType === 'image/png') {
    const raw = png(kernel, result.rawArtifact, { width: result.technical.width!, height: result.technical.height! });
    if (raw.rgbaHash !== result.technical.pixelHash) throw publicationError('COMPONENT_SOURCE_RAW_PIXELS_MISMATCH');
  }
  const normalizedPixels = png(kernel, normalized.normalizedArtifact, normalized.geometry);
  if (normalizedPixels.rgbaHash !== normalized.pixels.rgbaHash) throw publicationError('COMPONENT_SOURCE_NORMALIZED_PIXELS_MISMATCH');
  for (const entry of [mask, foreground]) {
    if (canonicalJson(entry.geometry) !== canonicalJson(normalized.geometry)) throw publicationError('COMPONENT_SOURCE_MASK_SPACE_MISMATCH');
    const pixels = png(kernel, entry.maskArtifact, normalized.geometry);
    const alpha = new Uint8Array(pixels.width * pixels.height);
    for (let index = 0; index < alpha.length; index++) alpha[index] = pixels.rgba[index * 4 + 3];
    if (hashBytes(alpha) !== entry.alphaStats.alphaHash) throw publicationError('COMPONENT_SOURCE_MASK_PIXELS_MISMATCH');
  }
  const componentPixels = png(kernel, crop.outputArtifact, crop.canvas);
  if (componentPixels.rgbaHash !== crop.output.rgbaHash) throw publicationError('COMPONENT_SOURCE_CROP_PIXELS_MISMATCH');
  const core = {
    schemaVersion: 'produced-component-source-1' as const, draftId: input.draftId, componentId: crop.componentId, pixelOwnerId: crop.pixelOwnerId,
    planRevision: plan.planRevision, publishTaskId: input.publishTaskId, imageTaskId: imageTask.task.taskId,
    inputPins: { profileRevision: plan.profileRevision, identityRevision: plan.identityRevision, frameCaptureRevision: capture.revision, styleLockRevision: plan.styleLockRevision ?? null, generationBackground: background, ...(plan.generationContext ? { generationContextRevision: workspaceHash(plan.generationContext) } : {}), ...(componentStructureRevision ? { componentStructureRevision } : {}) },
    framePresetId: binding.framePresetId, frameColorSha256: capture.artifacts.color.sha256,
    imageRequestRevision: request.requestRevision, imageResultRevision: result.resultRevision, productionImageRevision: image.revision,
    normalizedImageRevision: normalized.revision, normalizedArtifactSha256: normalized.normalizedArtifact.sha256,
    foregroundMaskRevision: foreground.revision, detectionRevision: detection.revision, registrationRevision: registration?.revision ?? null,
    componentMaskRevision: mask.revision, componentMaskSha256: mask.maskArtifact.sha256, cropRevision: crop.revision, publishedRevision: published.revision,
    sourceKind: 'frame-full' as const, imageSource: request.source as 'provider' | 'offline-test-adapter' | 'local-import',
    maskCoordinateSpace: 'normalized-image-pixel' as const, cropCoordinateSpace: crop.geometryPolicy.coordinateSpace, styleLockStatus: request.schemaVersion === 'image-execution-request-2' ? request.promptSnapshot.styleLockStatus : 'missing' as const,
  };
  return parseProducedComponentSource({ ...core, revision: workspaceHash(core) });
}

function png(kernel: WorkspaceKernel, artifact: ArtifactPointer, size: { width: number; height: number }) {
  const bytes = kernel.readPinnedArtifact(artifact);
  if (hashBytes(bytes) !== artifact.sha256 || bytes.byteLength !== artifact.byteLength) throw publicationError('COMPONENT_SOURCE_ARTIFACT_HASH_MISMATCH');
  const decoded = decodeStrictRgbaPng(bytes, { alphaMode: 'straight', rejectColorInterpretationMetadata: true });
  if (decoded.width !== size.width || decoded.height !== size.height) throw publicationError('COMPONENT_SOURCE_PIXEL_SIZE_MISMATCH');
  return decoded;
}

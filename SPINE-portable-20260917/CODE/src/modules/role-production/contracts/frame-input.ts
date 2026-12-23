import { enumeration, exactKeys, hash, record, text } from '../../contracts/validation.ts';
import { parseProjectFrameCaptureRevisionV2, parseTemplateFrameCaptureRevisionV2, type FrameCaptureRevisionV2 } from '../../frame-capture/persistenceContracts.ts';
import { parseGenerationFrameReferences, type GenerationFrameReferences } from '../../frame-capture/generationReferences.ts';

// A source-frame pin is not a visibility or segmentation quality certificate.
export type ExactFrameInput = {
  framePresetId: string;
  profileRevision: string;
  origin: 'template' | 'system-project' | 'manual-project';
  sourceKind: 'frame-full';
  capture: FrameCaptureRevisionV2;
  generationReferences?: GenerationFrameReferences;
};

export function parseExactFrameInput(value: unknown, path = '$'): ExactFrameInput {
  const source = record(value, path);
  const hasGenerationReferences = Object.hasOwn(source, 'generationReferences');
  exactKeys(source, ['framePresetId', 'profileRevision', 'origin', 'sourceKind', 'capture', ...(hasGenerationReferences ? ['generationReferences'] : [])], path);
  const origin = enumeration(source.origin, ['template', 'system-project', 'manual-project'] as const, `${path}.origin`);
  const capture = origin === 'template'
    ? parseTemplateFrameCaptureRevisionV2(source.capture, `${path}.capture`)
    : parseProjectFrameCaptureRevisionV2(source.capture, `${path}.capture`);
  const spec = capture.captureSpec;
  if (spec.visibilityMode !== 'full-frame' || spec.isolationTarget !== null || spec.hiddenSlotIndices.length > 0) throw frameInputError('PLAN_FULL_FRAME_REQUIRED');
  if (!spec.assetFingerprints.length || !spec.requiredArtifacts.includes('color')) throw frameInputError('PLAN_FRAME_SOURCE_INCOMPLETE');
  for (const artifact of Object.values(capture.artifacts)) {
    if (artifact && artifact.artifactRef !== `cas:${artifact.sha256}`) throw frameInputError('PLAN_FRAME_ARTIFACT_REF_INVALID');
  }
  const generationReferences = hasGenerationReferences ? parseGenerationFrameReferences(source.generationReferences, `${path}.generationReferences`) : undefined;
  if (generationReferences && (generationReferences.sourceCaptureRevision !== capture.revision || generationReferences.sourceColorSha256 !== capture.artifacts.color.sha256 || generationReferences.profileRevision !== source.profileRevision || generationReferences.templateId !== spec.templateId)) throw frameInputError('PLAN_GENERATION_REFERENCE_SOURCE_MISMATCH');
  return {
    framePresetId: text(source.framePresetId, `${path}.framePresetId`),
    profileRevision: hash(source.profileRevision, `${path}.profileRevision`),
    origin,
    sourceKind: enumeration(source.sourceKind, ['frame-full'] as const, `${path}.sourceKind`),
    capture,
    ...(generationReferences ? { generationReferences } : {}),
  };
}

function frameInputError(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

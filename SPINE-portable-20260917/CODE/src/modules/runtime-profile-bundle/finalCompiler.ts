import { canonicalJson, compareUnicodeCodePoints } from '../contracts/canonical.ts';
import {
  parseCaptureSpecV2,
  parseFrameCaptureIndexV1,
  parseFrameCaptureValidationRevisionV1,
  parseProfileFrameBindingRevisionV1,
  parseTemplateCaptureRunReceiptV1,
  parseTemplateFrameCaptureRevisionV2,
  type FrameCaptureArtifactRef,
  type FrameCaptureRevisionV2,
  type FrameCaptureValidationRevisionV1,
  type TemplateCaptureRunReceiptV1,
} from '../frame-capture/persistenceContracts.ts';
import {
  candidateManifestEntityId,
  frameCaptureIndexEntityId,
  frameCaptureRevisionEntityId,
  frameCaptureValidationEntityId,
  profileFrameBindingEntityId,
  templateAnalysisManifestEntityId,
  templateCaptureRunReceiptEntityId,
  templatePreparationTaskScopeKey,
} from '../role-production/identifiers.ts';
import type { TemplateProductionProfile } from '../role-production/contracts/profile.ts';
import { parseTemplateAnalysisManifestV1 } from '../template-profiles/analysisManifest.ts';
import { parseCandidateManifestV1 } from '../template-profiles/candidateManifest.ts';
import { hashBytes, stableWorkspaceId, workspaceHash, type WorkspaceArtifactRef } from '../workspace-kernel/contracts.ts';
import { compileFoundationRuntimeProfileBundle, type CompiledRuntimeProfileBundle, type RuntimeProfileEvidenceArtifact, type RuntimeProfileSourceArtifact } from './compiler.ts';
import { parseRuntimeProfileBundle, RuntimeProfileBundleError } from './contracts.ts';

const FINALIZATION_COMPILER_VERSION = 'runtime-profile-finalization-compiler-1';
const COMPLETED_A = '2026-08-30T08:00:00.000Z';
const COMPLETED_B = '2026-08-30T08:00:01.000Z';

type CaptureSummary = {
  captureHash: string;
  colorSha256: string;
  alphaSha256: string;
  slotIdSha256: string;
  rgbaSha256: string;
  alphaPixels: number;
  edgePixels: number;
  requestedTimeMicros: number;
  effectiveTimeMicros: number;
};

type CaptureArtifactSource = {
  relativePath: string;
  sha256: string;
  byteLength: number;
  mediaType: 'image/png';
};

type CaptureSource = {
  schemaVersion: 'template-finalization-capture-source-1';
  captureAlgorithmVersion: string;
  foundationGateRevision: string;
  frameCoverageCatalogRevision: string;
  environment: { pixiVersion: string; webglVersion: string };
  templates: Array<{
    templateId: string;
    profileRevision: string;
    assetFingerprint: string;
    captures: Array<{
      framePresetId: string;
      captureSpec: unknown;
      screening: CaptureSummary;
      runA: CaptureSummary;
      runB: CaptureSummary;
      artifacts: { color: CaptureArtifactSource; alpha: CaptureArtifactSource; slotId: CaptureArtifactSource };
      generationReferences: null | {
        structure: PreparedReferenceCapture;
        character: PreparedReferenceCapture;
        weapons: Array<{ object: unknown; missingComponentIds: string[]; capture: PreparedReferenceCapture | null }>;
      };
    }>;
    manualFrames: Array<{ framePresetId: string; captureSpec: unknown; reason: 'runtime-manual-isolation' | 'source-fallback' }>;
  }>;
  summary: { templates: number; runtimeFrames: number; manualOnlyFrames: number; independentCaptureRuns: number; preparedGenerationReferences: number; externalRequests: number; realOrExternalProviderRequests: number };
  sourceRevision: string;
};

type PreparedReferenceCapture = Record<string, unknown> & {
  captureHash: string;
  color: CaptureArtifactSource;
  alpha: CaptureArtifactSource;
  slotId: CaptureArtifactSource;
};

export type CaptureArtifactBytes = { sha256: string; bytes: Uint8Array; mediaType: 'image/png' };

export type TemplateCaptureInstallBatch = {
  templateId: string;
  captureSpecHash: string;
  runA: { capture: FrameCaptureRevisionV2; receipt: TemplateCaptureRunReceiptV1 };
  runB: { capture: FrameCaptureRevisionV2; receipt: TemplateCaptureRunReceiptV1; validation: FrameCaptureValidationRevisionV1 };
  artifacts: RuntimeProfileEvidenceArtifact[];
};

export type CompiledFinalRuntimeProfileBundle = CompiledRuntimeProfileBundle & {
  captureBatches: TemplateCaptureInstallBatch[];
  analysisManifests: ReturnType<typeof parseTemplateAnalysisManifestV1>[];
  candidateManifests: ReturnType<typeof parseCandidateManifestV1>[];
  frameCaptureIndexes: ReturnType<typeof parseFrameCaptureIndexV1>[];
  profileFrameBindings: ReturnType<typeof parseProfileFrameBindingRevisionV1>[];
  closure: { unresolved: number; primaryFrames: number; manualOnlyFrames: number; specialRules: number; weaponRules: number; effectRules: number };
};

export function compileFinalRuntimeProfileBundle(input: {
  foundationGate: unknown;
  profileArtifacts: RuntimeProfileSourceArtifact[];
  captureSource: unknown;
  captureArtifacts: CaptureArtifactBytes[];
  unavailableCaptureHashes?: string[];
}): CompiledFinalRuntimeProfileBundle {
  const foundation = compileFoundationRuntimeProfileBundle({ foundationGate: input.foundationGate, profileArtifacts: input.profileArtifacts });
  const source = parseCaptureSource(input.captureSource);
  if (source.foundationGateRevision !== foundation.bundle.foundationGateRevision) fail('BUNDLE_FINALIZATION_GATE_STALE', source.foundationGateRevision);
  const artifactBytes = validateCaptureArtifacts(input.captureArtifacts);
  const unavailable = new Set(input.unavailableCaptureHashes ?? []);
  const sourceHashes = new Set(source.templates.flatMap((template) => template.captures.flatMap((capture) => Object.values(capture.artifacts).map((artifact) => artifact.sha256))));
  if ([...unavailable].some((sha256) => !sourceHashes.has(sha256) || artifactBytes.has(sha256))) fail('BUNDLE_UNAVAILABLE_CAPTURE_SET_INVALID', 'only absent declared base captures');
  const profileByTemplate = new Map(foundation.profiles.map((profile) => [profile.templateId, profile]));
  const sourceByTemplate = new Map(source.templates.map((entry) => [entry.templateId, entry]));
  if (sourceByTemplate.size !== 16 || [...profileByTemplate.keys()].some((templateId) => !sourceByTemplate.has(templateId))) fail('BUNDLE_FINALIZATION_TEMPLATE_SET_INVALID', String(sourceByTemplate.size));

  const analysisManifests = [];
  const candidateManifests = [];
  const frameCaptureIndexes = [];
  const profileFrameBindings = [];
  const captureBatches: TemplateCaptureInstallBatch[] = [];
  const finalArtifacts = new Map<string, RuntimeProfileEvidenceArtifact>();
  let primaryFrames = 0;
  let manualOnlyFrames = 0;
  let specialRules = 0;
  let weaponRules = 0;
  let effectRules = 0;

  for (const profile of foundation.profiles) {
    const templateSource = sourceByTemplate.get(profile.templateId)!;
    validateTemplateSource(profile, templateSource);
    const profileContentHash = workspaceHash(profile);
    const analysis = compileAnalysisManifest(profile);
    const validations = new Map<string, FrameCaptureValidationRevisionV1>();
    const indexEntries = [];
    const bindingEntries = [];
    const candidateEntries = [];

    for (const captureSource of templateSource.captures) {
      const frame = requiredFrame(profile, captureSource.framePresetId);
      const spec = parseCaptureSpecV2(captureSource.captureSpec);
      validateCaptureFrame(profile, frame, captureSource, spec.captureSpecHash);
      if (Object.values(captureSource.artifacts).some((artifact) => unavailable.has(artifact.sha256))) {
        const screeningRef = addScreeningEvidence(finalArtifacts, profile, frame, spec.captureSpecHash, null, 'resource-unavailable');
        candidateEntries.push(candidateEntry(frame, spec.captureSpecHash, screeningRef.artifactRef, null, 'resource-unavailable', 'excluded'));
        continue;
      }
      const refs = artifactRefs(captureSource.artifacts, artifactBytes, finalArtifacts);
      const batch = compileCaptureBatch(profile.templateId, spec, captureSource, refs, finalArtifacts);
      captureBatches.push(batch);
      validations.set(spec.captureSpecHash, batch.runB.validation);
      indexEntries.push({ captureSpecHash: spec.captureSpecHash, validationRevision: batch.runB.validation.revision, selectedCaptureRevision: batch.runB.capture.revision });
      bindingEntries.push({ framePresetId: frame.framePresetId, captureSpecHash: spec.captureSpecHash, validationRevision: batch.runB.validation.revision, selectedCaptureRevision: batch.runB.capture.revision });
      const screeningRef = addScreeningEvidence(finalArtifacts, profile, frame, spec.captureSpecHash, captureSource.screening, null);
      candidateEntries.push(candidateEntry(frame, spec.captureSpecHash, screeningRef.artifactRef, batch.runB.validation.revision, null, 'selected'));
      primaryFrames += 1;
    }

    for (const manual of templateSource.manualFrames) {
      const frame = requiredFrame(profile, manual.framePresetId);
      const spec = parseCaptureSpecV2(manual.captureSpec);
      if (frame.visibility === 'visible' || spec.templateId !== profile.templateId || spec.timeMicros !== frame.timeMicros || spec.animationName !== frame.animation) fail('BUNDLE_MANUAL_FRAME_INVALID', `${profile.templateId}:${frame.framePresetId}`);
      const screeningRef = addScreeningEvidence(finalArtifacts, profile, frame, spec.captureSpecHash, null, manual.reason);
      candidateEntries.push(candidateEntry(frame, spec.captureSpecHash, screeningRef.artifactRef, null, manual.reason, 'manual-only'));
      manualOnlyFrames += 1;
    }
    if (candidateEntries.length !== profile.framePresets.length) fail('BUNDLE_CANDIDATE_COVERAGE_INCOMPLETE', profile.templateId);

    indexEntries.sort((left, right) => compareUnicodeCodePoints(left.captureSpecHash, right.captureSpecHash));
    const indexCore = { schemaVersion: 'frame-capture-index-1' as const, indexId: frameCaptureIndexEntityId(profile.templateId), templateId: profile.templateId, entries: indexEntries };
    const index = parseFrameCaptureIndexV1({ ...indexCore, revision: workspaceHash(indexCore) });
    bindingEntries.sort((left, right) => compareUnicodeCodePoints(left.framePresetId, right.framePresetId));
    const bindingCore = { schemaVersion: 'profile-frame-binding-revision-1' as const, bindingId: profileFrameBindingEntityId(profile.templateId, profile.profileRevision), templateId: profile.templateId, profileRevision: profile.profileRevision, profileContentHash, frameCaptureIndexRevision: index.revision, entries: bindingEntries };
    const binding = parseProfileFrameBindingRevisionV1({ ...bindingCore, revision: workspaceHash(bindingCore) });
    candidateEntries.sort((left, right) => compareUnicodeCodePoints(left.candidateId, right.candidateId));
    const candidateCore = {
      schemaVersion: 'candidate-manifest-1' as const,
      manifestId: candidateManifestEntityId(profile.templateId),
      templateId: profile.templateId,
      assetFingerprint: profile.assetFingerprint.fingerprint,
      profileRevision: profile.profileRevision,
      profileContentHash,
      compilerVersion: FINALIZATION_COMPILER_VERSION,
      compilerFingerprint: workspaceHash({ compilerVersion: FINALIZATION_COMPILER_VERSION, captureAlgorithmVersion: source.captureAlgorithmVersion, foundationGateRevision: source.foundationGateRevision }),
      candidates: candidateEntries,
      status: 'final' as const,
    };
    const candidate = parseCandidateManifestV1({ ...candidateCore, revision: workspaceHash(candidateCore) });
    analysisManifests.push(analysis);
    candidateManifests.push(candidate);
    frameCaptureIndexes.push(index);
    profileFrameBindings.push(binding);
    specialRules += profile.specialPartRules.rules.length;
    weaponRules += profile.weaponProfiles.length;
    effectRules += profile.effectRules.length;
  }

  const finalization = analysisManifests.map((analysis) => {
    const candidate = candidateManifests.find((entry) => entry.templateId === analysis.templateId)!;
    const index = frameCaptureIndexes.find((entry) => entry.templateId === analysis.templateId)!;
    const binding = profileFrameBindings.find((entry) => entry.templateId === analysis.templateId)!;
    return { templateId: analysis.templateId, analysisManifestRevision: analysis.revision, candidateManifestRevision: candidate.revision, frameCaptureIndexRevision: index.revision, profileFrameBindingRevision: binding.revision };
  }).sort((left, right) => compareUnicodeCodePoints(left.templateId, right.templateId));
  const finalizationArtifacts = [...finalArtifacts.values()].map((entry) => artifactRef(entry.bytes, entry.mediaType)).sort((left, right) => compareUnicodeCodePoints(left.artifactRef, right.artifactRef));
  const bundleId = stableWorkspaceId('runtime-profile-bundle', [foundation.bundle.foundationGateRevision, 'final']);
  const bundleCore = {
    ...foundation.bundle,
    bundleId,
    bundleKind: 'final' as const,
    finalization,
    finalizationArtifacts,
  };
  delete (bundleCore as Partial<typeof bundleCore>).bundleRevision;
  const bundle = parseRuntimeProfileBundle({ ...bundleCore, bundleRevision: workspaceHash(bundleCore) });
  const finalizationRecords = [
    ...analysisManifests.map((payload) => ({ entityType: 'TemplateAnalysisManifest' as const, entityId: payload.manifestId, payload })),
    ...candidateManifests.map((payload) => ({ entityType: 'CandidateManifest' as const, entityId: payload.manifestId, payload })),
    ...frameCaptureIndexes.map((payload) => ({ entityType: 'FrameCaptureIndex' as const, entityId: payload.indexId, payload })),
    ...profileFrameBindings.map((payload) => ({ entityType: 'ProfileFrameBindingRevision' as const, entityId: payload.bindingId, payload })),
  ];
  return {
    ...foundation,
    bundle,
    finalizationArtifacts: [...finalArtifacts.values()],
    finalizationRecords,
    captureBatches,
    analysisManifests,
    candidateManifests,
    frameCaptureIndexes,
    profileFrameBindings,
    closure: { unresolved: candidateManifests.reduce((sum, manifest) => sum + manifest.candidates.filter((entry) => entry.noAbReason === 'resource-unavailable').length, 0), primaryFrames, manualOnlyFrames, specialRules, weaponRules, effectRules },
  };
}

function compileAnalysisManifest(profile: TemplateProductionProfile) {
  const core = {
    schemaVersion: 'template-analysis-manifest-1' as const,
    manifestId: templateAnalysisManifestEntityId(profile.templateId),
    templateId: profile.templateId,
    assetFingerprint: profile.assetFingerprint.fingerprint,
    algorithmVersion: FINALIZATION_COMPILER_VERSION,
    componentSemanticsHash: workspaceHash(profile.deliveryComponents),
    sourcePriorityHash: workspaceHash({ assets: profile.assetFingerprint.entries, evidence: profile.evidenceCatalog }),
    candidateRulesHash: workspaceHash(profile.framePresets),
    specialLogicHash: workspaceHash(profile.specialPartRules),
    weaponLogicHash: workspaceHash(profile.weaponProfiles),
    effectLogicHash: workspaceHash(profile.effectRules),
    status: 'final' as const,
  };
  return parseTemplateAnalysisManifestV1({ ...core, revision: workspaceHash(core) });
}

function compileCaptureBatch(templateId: string, spec: ReturnType<typeof parseCaptureSpecV2>, source: CaptureSource['templates'][number]['captures'][number], refs: { color: FrameCaptureArtifactRef; alpha: FrameCaptureArtifactRef; slotId: FrameCaptureArtifactRef }, artifactBytes: Map<string, RuntimeProfileEvidenceArtifact>) {
  const captureRevisionId = frameCaptureRevisionEntityId('template', templateId, spec.captureSpecHash);
  const runA = compileCaptureRun(templateId, spec, source.runA, refs, 'A', COMPLETED_A, captureRevisionId);
  const runB = compileCaptureRun(templateId, spec, source.runB, refs, 'B', COMPLETED_B, captureRevisionId);
  const evidenceRefs = [refs.alpha.artifactRef, refs.color.artifactRef, refs.slotId.artifactRef].sort(compareUnicodeCodePoints);
  const validationCore = {
    schemaVersion: 'frame-capture-validation-revision-1' as const,
    validationId: frameCaptureValidationEntityId(templateId, spec.captureSpecHash),
    templateId,
    captureSpecHash: spec.captureSpecHash,
    runAReceiptRevision: runA.receipt.revision,
    runBReceiptRevision: runB.receipt.revision,
    captureARevision: runA.capture.revision,
    captureBRevision: runB.capture.revision,
    stableCaptureHash: source.runA.captureHash,
    boundaryChecks: [
      { checkId: 'alpha-nonempty', passed: source.runA.alphaPixels > 0 && source.runB.alphaPixels > 0, evidenceRefs },
      { checkId: 'edge-clear', passed: source.runA.edgePixels === 0 && source.runB.edgePixels === 0, evidenceRefs },
      { checkId: 'exact-time-micros', passed: source.runA.requestedTimeMicros === spec.timeMicros && source.runB.requestedTimeMicros === spec.timeMicros && source.runA.effectiveTimeMicros === spec.timeMicros && source.runB.effectiveTimeMicros === spec.timeMicros, evidenceRefs },
      { checkId: 'stable-content', passed: stableCapture(source.runA, source.runB), evidenceRefs },
    ],
    status: 'passed' as const,
  };
  const validation = parseFrameCaptureValidationRevisionV1({ ...validationCore, revision: workspaceHash(validationCore) });
  return {
    templateId,
    captureSpecHash: spec.captureSpecHash,
    runA,
    runB: { ...runB, validation },
    artifacts: [refs.color, refs.alpha, refs.slotId].map((ref) => {
      const value = artifactBytes.get(ref.sha256);
      if (!value) fail('BUNDLE_CAPTURE_ARTIFACT_DRIFT', ref.sha256);
      return value;
    }),
  };
}

function compileCaptureRun(templateId: string, spec: ReturnType<typeof parseCaptureSpecV2>, summary: CaptureSummary, refs: { color: FrameCaptureArtifactRef; alpha: FrameCaptureArtifactRef; slotId: FrameCaptureArtifactRef }, validationPass: 'A' | 'B', completedAt: string, captureRevisionId: string) {
  const taskRunScopeKey = templatePreparationTaskScopeKey({ templateId, captureSpecHash: spec.captureSpecHash, validationPass, algorithmVersion: spec.captureAlgorithmVersion });
  const captureCore = {
    schemaVersion: 'frame-capture-revision-2' as const,
    captureRevisionId,
    ownerKind: 'template' as const,
    scopeId: templateId,
    captureSpec: spec,
    taskRunScopeKey,
    validationPass,
    attemptId: deterministicUuid(spec.captureSpecHash, validationPass),
    artifacts: { color: refs.color, alpha: refs.alpha, slotId: refs.slotId, targetAlpha: null },
    pixelEvidence: { rgbaSha256: summary.rgbaSha256, alphaPixels: summary.alphaPixels, edgePixels: summary.edgePixels },
    completedAt,
  };
  const capture = parseTemplateFrameCaptureRevisionV2({ ...captureCore, revision: workspaceHash(captureCore) });
  const artifacts = [refs.alpha, refs.color, refs.slotId].sort((left, right) => compareUnicodeCodePoints(left.artifactRef, right.artifactRef));
  const receiptCore = {
    schemaVersion: 'template-capture-run-receipt-1' as const,
    receiptId: templateCaptureRunReceiptEntityId(taskRunScopeKey),
    templateId,
    taskRunScopeKey,
    validationPass,
    attemptId: capture.attemptId,
    captureRevisionId: capture.captureRevisionId,
    captureRevisionHash: capture.revision,
    artifacts,
    status: 'completed' as const,
    completedAt,
  };
  const receipt = parseTemplateCaptureRunReceiptV1({ ...receiptCore, revision: workspaceHash(receiptCore) });
  return { capture, receipt };
}

function artifactRefs(sources: { color: CaptureArtifactSource; alpha: CaptureArtifactSource; slotId: CaptureArtifactSource }, bytesByHash: Map<string, Buffer>, finalArtifacts: Map<string, RuntimeProfileEvidenceArtifact>) {
  const result = {} as { color: FrameCaptureArtifactRef; alpha: FrameCaptureArtifactRef; slotId: FrameCaptureArtifactRef };
  for (const kind of ['color','alpha','slotId'] as const) {
    const source = sources[kind];
    const bytes = bytesByHash.get(source.sha256);
    if (!bytes || bytes.length !== source.byteLength || hashBytes(bytes) !== source.sha256) fail('BUNDLE_CAPTURE_ARTIFACT_DRIFT', source.sha256);
    finalArtifacts.set(source.sha256, { bytes, mediaType: 'image/png' });
    result[kind] = { artifactRef: `cas:${source.sha256}`, sha256: source.sha256, byteLength: source.byteLength, mediaType: 'image/png' };
  }
  return result;
}

function addScreeningEvidence(artifacts: Map<string, RuntimeProfileEvidenceArtifact>, profile: TemplateProductionProfile, frame: TemplateProductionProfile['framePresets'][number], captureSpecHash: string, capture: CaptureSummary | null, manualReason: string | null): WorkspaceArtifactRef {
  const evidence = {
    schemaVersion: 'candidate-screening-evidence-1',
    templateId: profile.templateId,
    candidateId: frame.framePresetId,
    profileRevision: profile.profileRevision,
    captureSpecHash,
    renderHash: frame.renderHash,
    capture,
    manualReason,
  };
  const bytes = Buffer.from(`${canonicalJson(evidence)}\n`, 'utf8');
  const ref = artifactRef(bytes, 'application/json');
  artifacts.set(ref.sha256, { bytes, mediaType: 'application/json' });
  return ref;
}

function candidateEntry(frame: TemplateProductionProfile['framePresets'][number], captureSpecHash: string, screeningEvidenceRef: string, validationRevision: string | null, noAbReason: 'runtime-manual-isolation' | 'source-fallback' | 'resource-unavailable' | null, decision: 'selected' | 'manual-only' | 'excluded') {
  return {
    candidateId: frame.framePresetId,
    framePresetId: frame.framePresetId,
    captureSpecHash,
    targetComponentIds: frame.targetComponentIds,
    scoreInput: { ...frame.scoreEvidence },
    screeningEvidenceRef,
    validationRevision,
    noAbReason,
    decision,
  };
}

function validateTemplateSource(profile: TemplateProductionProfile, source: CaptureSource['templates'][number]) {
  if (source.templateId !== profile.templateId || source.profileRevision !== profile.profileRevision || source.assetFingerprint !== profile.assetFingerprint.fingerprint) fail('BUNDLE_FINALIZATION_PROFILE_STALE', profile.templateId);
  const ids = [...source.captures.map((entry) => entry.framePresetId), ...source.manualFrames.map((entry) => entry.framePresetId)];
  if (ids.length !== profile.framePresets.length || new Set(ids).size !== ids.length || profile.framePresets.some((frame) => !ids.includes(frame.framePresetId))) fail('BUNDLE_CANDIDATE_COVERAGE_INCOMPLETE', profile.templateId);
}

function validateCaptureFrame(profile: TemplateProductionProfile, frame: TemplateProductionProfile['framePresets'][number], source: CaptureSource['templates'][number]['captures'][number], captureSpecHash: string) {
  const spec = parseCaptureSpecV2(source.captureSpec);
  if (frame.visibility !== 'visible' || spec.templateId !== profile.templateId || spec.animationName !== frame.animation || spec.timeMicros !== frame.timeMicros || spec.captureSpecHash !== captureSpecHash) fail('BUNDLE_CAPTURE_FRAME_MISMATCH', `${profile.templateId}:${frame.framePresetId}`);
  if (!stableCapture(source.runA, source.runB)) fail('BUNDLE_CAPTURE_AB_DRIFT', `${profile.templateId}:${frame.framePresetId}`);
  if (source.generationReferences) {
    const prepared = source.generationReferences;
    if (!prepared.structure || !prepared.character || !Array.isArray(prepared.weapons)
      || prepared.structure.color.sha256 !== source.artifacts.color.sha256
      || prepared.structure.slotId.sha256 !== source.artifacts.slotId.sha256) fail('BUNDLE_PREPARED_REFERENCE_SOURCE_MISMATCH', `${profile.templateId}:${frame.framePresetId}`);
  }
}

function stableCapture(left: CaptureSummary, right: CaptureSummary) {
  return left.captureHash === right.captureHash && left.colorSha256 === right.colorSha256 && left.alphaSha256 === right.alphaSha256 && left.slotIdSha256 === right.slotIdSha256 && left.rgbaSha256 === right.rgbaSha256;
}

function requiredFrame(profile: TemplateProductionProfile, framePresetId: string) {
  const frame = profile.framePresets.find((entry) => entry.framePresetId === framePresetId);
  if (!frame) fail('BUNDLE_CANDIDATE_FRAME_UNKNOWN', `${profile.templateId}:${framePresetId}`);
  return frame;
}

function validateCaptureArtifacts(values: CaptureArtifactBytes[]) {
  const result = new Map<string, Buffer>();
  for (const value of values) {
    const bytes = Buffer.from(value.bytes);
    if (value.mediaType !== 'image/png' || hashBytes(bytes) !== value.sha256 || result.has(value.sha256)) fail('BUNDLE_CAPTURE_ARTIFACT_DRIFT', value.sha256);
    result.set(value.sha256, bytes);
  }
  return result;
}

function parseCaptureSource(value: unknown): CaptureSource {
  const source = value as CaptureSource;
  if (!source || source.schemaVersion !== 'template-finalization-capture-source-1' || !/^sha256-[a-f0-9]{64}$/u.test(source.frameCoverageCatalogRevision)
    || !Array.isArray(source.templates) || source.templates.length !== 16 || source.summary?.templates !== 16
    || source.summary.preparedGenerationReferences !== source.templates.reduce((sum, entry) => sum + entry.captures.filter((capture) => capture.generationReferences).length, 0)
    || source.summary.realOrExternalProviderRequests !== 0 || source.summary.externalRequests !== 0) fail('BUNDLE_CAPTURE_SOURCE_INVALID', 'shape');
  const { sourceRevision, ...core } = source;
  if (workspaceHash(core) !== sourceRevision) fail('BUNDLE_CAPTURE_SOURCE_INVALID', 'revision');
  return structuredClone(source);
}

function artifactRef(bytes: Uint8Array, mediaType: 'application/json' | 'image/png'): WorkspaceArtifactRef {
  const body = Buffer.from(bytes);
  const sha256 = hashBytes(body);
  return { artifactRef: `cas:${sha256}`, sha256, byteLength: body.length, mediaType };
}

function deterministicUuid(hash: string, salt: string) {
  const hex = workspaceHash([hash, salt]).slice('sha256-'.length).slice(0, 32).split('');
  hex[12] = '4';
  hex[16] = '8';
  const value = hex.join('');
  return `${value.slice(0, 8)}-${value.slice(8, 12)}-${value.slice(12, 16)}-${value.slice(16, 20)}-${value.slice(20)}`;
}

function fail(code: string, detail: string): never {
  throw new RuntimeProfileBundleError(code, detail);
}
